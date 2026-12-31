import { Ionicons } from "@expo/vector-icons";
import type {
  LiveFloorTableItemDto,
  LiveServiceReservationCardDto,
  LiveServiceSnapshotData,
  PosPaymentChannelDto,
  SetOnlineBookingPauseBody,
} from "@ros/contracts";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  KeyboardAvoidingView,
  Linking,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AppPressable } from "../../src/components/AppPressable";
import { DateBar } from "../../src/components/DateBar";
import { EmptyState } from "../../src/components/EmptyState";
import {
  LiveFloorKpiStrip,
  PosBillClosePanel,
  SeatImmediatelySwitchRow,
  UpcomingArrivalsPanel,
  WalkInPanel,
} from "../../src/components/FloorActionPanels";
import { OfflineBanner } from "../../src/components/OfflineBanner";
import { RestaurantStatusBanner } from "../../src/components/RestaurantStatusBanner";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import { ApiClientError } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { resolveRestaurantLogoUri } from "../../src/lib/config";
import { confirmAction } from "../../src/lib/confirm-action";
import {
  loadOfflineSnapshot,
  saveOfflineSnapshot,
} from "../../src/lib/offline-snapshot-cache";
import {
  formatXofMobile,
  parseStrictXofAmount,
} from "../../src/lib/qr-code-parser";
import {
  canAccessQrScanner,
  canClosePosBill,
  formatLocalTime,
  normalizeStaffPhoneInput,
  type ReservationActionId,
} from "../../src/lib/reservation-helpers";
import { useCurrentLocalDate } from "../../src/lib/use-current-local-date";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import {
  ROS_FONTS,
  ROS_RADIUS,
  ROS_SPACING,
  type RosMobilePalette,
} from "../../src/theme/tokens";

export default function LiveFloorMobileScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isTablet = width >= 768;
  const { api, activeRestaurant, apiBaseUrl, hasPermission } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const timeZone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayDate = useCurrentLocalDate(timeZone);
  const [selectedDate, setSelectedDate] = useState(todayDate);
  const [selectedZoneId, setSelectedZoneId] = useState<string>("all");
  const isViewingToday = selectedDate === todayDate;

  const [live, setLive] = useState<LiveServiceSnapshotData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyPause, setBusyPause] = useState(false);
  const [busyTransitionKey, setBusyTransitionKey] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [feedbackText, setFeedbackText] = useState<string | null>(null);
  const [offlineCachedAtIso, setOfflineCachedAtIso] = useState<string | null>(null);

  // Panneau Walk-in 1-tap
  const [walkInTable, setWalkInTable] = useState<LiveFloorTableItemDto | null>(null);
  const [walkInPartySize, setWalkInPartySize] = useState<number>(2);
  const [walkInDuration, setWalkInDuration] = useState<number>(90);
  const [walkInGuestName, setWalkInGuestName] = useState("");
  const [walkInGuestPhone, setWalkInGuestPhone] = useState("");
  const [submittingWalkIn, setSubmittingWalkIn] = useState(false);

  // Panneau Affectation / Changement de table
  const [assigningToTable, setAssigningToTable] =
    useState<LiveFloorTableItemDto | null>(null);
  const [movingReservation, setMovingReservation] =
    useState<LiveServiceReservationCardDto | null>(null);
  const [seatAfterAssign, setSeatAfterAssign] = useState<boolean>(false);
  const [submittingAssign, setSubmittingAssign] = useState<boolean>(false);
  const [showUpcomingStrip, setShowUpcomingStrip] = useState<boolean>(false);

  // Panneau Clôture d'addition POS en FCFA
  const [closingRes, setClosingRes] = useState<{
    reservation: LiveServiceReservationCardDto;
    tableLabel: string;
  } | null>(null);
  const [billAmountText, setBillAmountText] = useState("");
  const [billChannel, setBillChannel] = useState<PosPaymentChannelDto>("mobile_money");
  const [submittingBill, setSubmittingBill] = useState(false);

  const reqSeqRef = useRef(0);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  const closeAllPanels = useCallback(() => {
    setWalkInTable(null);
    setAssigningToTable(null);
    setMovingReservation(null);
    setClosingRes(null);
    setShowUpcomingStrip(false);
  }, []);

  const hasOpenPanel = Boolean(
    walkInTable ||
      assigningToTable ||
      movingReservation ||
      closingRes ||
      showUpcomingStrip,
  );

  // Bouton Retour matériel Android : referme le panneau contextuel ouvert avant de quitter l'onglet
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android" || !hasOpenPanel) return undefined;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        closeAllPanels();
        return true;
      });
      return () => sub.remove();
    }, [hasOpenPanel, closeAllPanels]),
  );

  function showError(msg: string) {
    setErrorText(msg);
    setFeedbackText(null);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }

  function showSuccess(msg: string) {
    setFeedbackText(msg);
    setErrorText(null);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }

  useEffect(() => {
    setSelectedDate(todayDate);
  }, [todayDate]);

  useEffect(() => {
    setSelectedZoneId("all");
    setLive(null);
    setOfflineCachedAtIso(null);
    closeAllPanels();
  }, [activeRestaurant?.id, closeAllPanels]);

  const loadLiveFloor = useCallback(
    async (mode: "initial" | "refresh" | "silent" = "initial") => {
      if (!activeRestaurant) {
        setLoading(false);
        return;
      }
      const seq = ++reqSeqRef.current;
      if (mode === "refresh") setRefreshing(true);
      else if (mode === "initial") setLoading(true);
      if (mode !== "silent") setErrorText(null);
      try {
        const res = await api.getLiveService(activeRestaurant.id, {
          date: selectedDate,
        });
        if (seq !== reqSeqRef.current) return;
        setLive(res);
        setOfflineCachedAtIso(null);
        void saveOfflineSnapshot(
          "live_floor",
          `${activeRestaurant.id}_${selectedDate}`,
          res,
        );
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        const cached = await loadOfflineSnapshot<LiveServiceSnapshotData>(
          "live_floor",
          `${activeRestaurant.id}_${selectedDate}`,
        );
        if (cached) {
          setLive(cached.payload);
          setOfflineCachedAtIso(cached.cachedAtIso);
          if (mode !== "silent") setErrorText(null);
        } else if (mode !== "silent") {
          setErrorText(
            err instanceof ApiClientError || err instanceof Error
              ? err.message
              : isEn
                ? "Unable to load live floor."
                : "Impossible de charger la salle en direct.",
          );
        }
      } finally {
        if (seq === reqSeqRef.current) {
          if (mode === "initial") setLoading(false);
          if (mode === "refresh") setRefreshing(false);
        }
      }
    },
    [api, activeRestaurant, selectedDate, isEn],
  );

  useFocusEffect(
    useCallback(() => {
      void loadLiveFloor("initial");
      let isActive = AppState.currentState === "active";
      const sub = AppState.addEventListener("change", (nextState) => {
        const becameActive = !isActive && nextState === "active";
        isActive = nextState === "active";
        if (becameActive) {
          void loadLiveFloor("silent");
        }
      });
      const timer = setInterval(() => {
        if (isActive) {
          void loadLiveFloor("silent");
        }
      }, 10_000);
      return () => {
        clearInterval(timer);
        sub.remove();
      };
    }, [loadLiveFloor]),
  );

  const reservationsById = useMemo(() => {
    const map = new Map<string, LiveServiceReservationCardDto>();
    for (const r of live?.reservations ?? []) {
      map.set(r.id, r);
    }
    return map;
  }, [live]);

  const upcomingReservations = useMemo(
    () =>
      (live?.reservations ?? []).filter(
        (r) =>
          r.state === "confirmed" ||
          r.state === "checked_in" ||
          r.state === "pending",
      ),
    [live],
  );

  const freeTables = useMemo(
    () => (live?.tables ?? []).filter((t) => t.liveStatus === "free"),
    [live],
  );

  const sortedTargetTables = useMemo(() => {
    if (!movingReservation) return freeTables;
    return [...freeTables].sort((a, b) => {
      const aFits = a.maxCapacity >= movingReservation.partySize ? 0 : 1;
      const bFits = b.maxCapacity >= movingReservation.partySize ? 0 : 1;
      if (aFits !== bFits) return aFits - bFits;
      return a.maxCapacity - b.maxCapacity;
    });
  }, [freeTables, movingReservation]);

  const visibleTables = useMemo(() => {
    return (live?.tables ?? []).filter(
      (t) => selectedZoneId === "all" || t.zoneId === selectedZoneId,
    );
  }, [live, selectedZoneId]);

  const permissions = activeRestaurant?.permissions ?? [];
  const isPrimaryOwner = Boolean(activeRestaurant?.isPrimaryOwner);
  const canReassignTable = hasPermission("reservation:reassign");
  const canCheckIn = hasPermission("reservation:checkin");
  const canSeat = hasPermission("reservation:seat");
  const canComplete = hasPermission("reservation:complete");
  const allowQrScanner =
    live?.permissions.canSeatAndCheckIn ??
    canAccessQrScanner(permissions, isPrimaryOwner);
  const allowPosBill = canClosePosBill(permissions, isPrimaryOwner);
  const canManagePause =
    live?.permissions.canManageOnlinePause ??
    (hasPermission("schedule:write") ||
      hasPermission("table:write") ||
      hasPermission("reservation:seat"));

  function getLiveTableBadge(table: LiveFloorTableItemDto) {
    switch (table.liveStatus) {
      case "free":
        return {
          label: table.nextReservationAt
            ? `${isEn ? "Free →" : "Libre →"} ${formatLocalTime(table.nextReservationAt, timeZone)}`
            : isEn
              ? "Free"
              : "Libre",
          color: tokens.success,
          bg: tokens.successBg,
          border: tokens.successBorder,
        };
      case "upcoming":
        return {
          label: isEn ? "Upcoming" : "Attendue",
          color: tokens.info,
          bg: tokens.infoBg,
          border: tokens.infoBorder,
        };
      case "checked_in":
        return {
          label: isEn ? "Checked in" : "Arrivée",
          color: tokens.info,
          bg: tokens.infoBg,
          border: tokens.infoBorder,
        };
      case "seated":
        return {
          label:
            table.elapsedSeatedMinutes !== null
              ? `${isEn ? "Seated" : "Installée"} · ${table.elapsedSeatedMinutes}m`
              : isEn
                ? "Seated"
                : "Installée",
          color: tokens.brandPrimary,
          bg: tokens.brandCream,
          border: tokens.pendingBorder,
        };
      case "blocked":
      default:
        return {
          label: isEn ? "Blocked" : "Bloquée",
          color: tokens.danger,
          bg: tokens.dangerBg,
          border: tokens.dangerBorder,
        };
    }
  }

  async function handleQuickTableTransition(
    reservation: LiveServiceReservationCardDto,
    action: Extract<ReservationActionId, "confirm" | "check-in" | "seat" | "complete">,
  ) {
    if (!activeRestaurant) return;
    const key = `${reservation.id}:${action}`;
    setBusyTransitionKey(key);
    setErrorText(null);
    try {
      await api.runReservationAction(activeRestaurant.id, reservation.id, action, {
        expectedVersion: reservation.version,
      });
      showSuccess(
        action === "seat"
          ? isEn
            ? `${reservation.guestName} seated ✓`
            : `${reservation.guestName} installé(e) ✓`
          : action === "complete"
            ? isEn
              ? "Table released ✓"
              : "Table libérée ✓"
            : isEn
              ? "Status updated ✓"
              : "Statut mis à jour ✓",
      );
      await loadLiveFloor("refresh");
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        await loadLiveFloor("refresh");
      }
      showError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to update table status."
            : "Impossible de mettre à jour la table.",
      );
    } finally {
      setBusyTransitionKey(null);
    }
  }

  async function executeSetOnlinePause(mode: SetOnlineBookingPauseBody["mode"]) {
    if (!activeRestaurant) return;
    setBusyPause(true);
    setErrorText(null);
    try {
      const res = await api.setOnlineBookingPause(activeRestaurant.id, { mode });
      showSuccess(
        res.active && res.pausedUntil
          ? isEn
            ? `Online bookings paused until ${formatLocalTime(res.pausedUntil, timeZone)} ✓`
            : `Réservations en ligne en pause jusqu'à ${formatLocalTime(res.pausedUntil, timeZone)} ✓`
          : isEn
            ? "Online bookings resumed ✓"
            : "Réservations en ligne rouvertes ✓",
      );
      await loadLiveFloor("refresh");
    } catch (err) {
      showError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to update online booking pause."
            : "Impossible de modifier la pause en ligne.",
      );
    } finally {
      setBusyPause(false);
    }
  }

  function handleSetOnlinePause(mode: SetOnlineBookingPauseBody["mode"]) {
    if (mode === "pause_end_of_day") {
      confirmAction({
        title: isEn
          ? "Pause online bookings all night?"
          : "Couper les réservations en ligne ce soir ?",
        message: isEn
          ? "Guests won't be able to book online for the rest of today."
          : "Les clients ne pourront plus réserver en ligne jusqu'à la fin de la journée.",
        cancelLabel: isEn ? "Cancel" : "Annuler",
        confirmLabel: isEn ? "Pause tonight" : "Couper ce soir",
        destructive: true,
        onConfirm: () => void executeSetOnlinePause(mode),
      });
      return;
    }
    void executeSetOnlinePause(mode);
  }

  async function handleAssignReservationToTable(
    reservation: LiveServiceReservationCardDto,
    targetTable: LiveFloorTableItemDto,
  ) {
    if (!activeRestaurant) return;
    if (reservation.state === "pending" && !hasPermission("reservation:confirm")) {
      showError(
        isEn
          ? "Confirm permission is required before assigning a pending request."
          : "Le droit de confirmation est requis avant de placer une demande en attente.",
      );
      return;
    }

    setSubmittingAssign(true);
    setErrorText(null);
    let mutated = false;
    try {
      let currentVersion = reservation.version;
      let currentState = reservation.state;

      if (currentState === "pending") {
        const confirmed = await api.runReservationAction(
          activeRestaurant.id,
          reservation.id,
          "confirm",
          { expectedVersion: currentVersion },
        );
        mutated = true;
        currentVersion = confirmed.reservation.version;
        currentState = confirmed.reservation.state;
      }

      const alreadyAssigned =
        reservation.tableIds.length === 1 &&
        reservation.tableIds[0] === targetTable.id;

      if (!alreadyAssigned) {
        const reassigned = await api.reassignReservation(
          activeRestaurant.id,
          reservation.id,
          {
            expectedVersion: currentVersion,
            tableId: targetTable.id,
          },
        );
        mutated = true;
        currentVersion = reassigned.version;
      }

      if (
        seatAfterAssign &&
        (currentState === "confirmed" || currentState === "checked_in") &&
        canSeat
      ) {
        await api.runReservationAction(
          activeRestaurant.id,
          reservation.id,
          "seat",
          { expectedVersion: currentVersion },
        );
      }

      closeAllPanels();
      showSuccess(
        seatAfterAssign
          ? isEn
            ? `${reservation.guestName} seated at ${targetTable.label} ✓`
            : `${reservation.guestName} installé(e) sur ${targetTable.label} ✓`
          : isEn
            ? `${reservation.guestName} assigned to ${targetTable.label} ✓`
            : `${reservation.guestName} affecté(e) à ${targetTable.label} ✓`,
      );
      await loadLiveFloor("refresh");
    } catch (err) {
      if (mutated || (err instanceof ApiClientError && err.status === 409)) {
        await loadLiveFloor("refresh");
      }
      showError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Table assignment failed."
            : "Affectation à cette table impossible.",
      );
    } finally {
      setSubmittingAssign(false);
    }
  }

  async function handleConfirmWalkIn() {
    if (!activeRestaurant || !walkInTable) return;
    setSubmittingWalkIn(true);
    setErrorText(null);
    try {
      const normalizedPhone = normalizeStaffPhoneInput(walkInGuestPhone);
      const created = await api.createWalkIn(activeRestaurant.id, {
        partySize: walkInPartySize,
        tableId: walkInTable.id,
        ...(walkInGuestName.trim() ? { guestName: walkInGuestName.trim() } : {}),
        ...(normalizedPhone ? { guestPhone: normalizedPhone } : {}),
        durationMinutes: walkInDuration,
      });
      closeAllPanels();
      setWalkInGuestName("");
      setWalkInGuestPhone("");
      showSuccess(
        isEn
          ? `Walk-in seated at ${created.tableLabel} (${created.partySize} guests) ✓`
          : `Passage installé Table ${created.tableLabel} (${created.partySize} couv.) ✓`,
      );
      await loadLiveFloor("refresh");
    } catch (err) {
      showError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to seat walk-in."
            : "Installation Walk-in impossible.",
      );
    } finally {
      setSubmittingWalkIn(false);
    }
  }

  async function executeClosePosBill(parsedAmount: number) {
    if (!activeRestaurant || !closingRes) return;
    setSubmittingBill(true);
    setErrorText(null);
    try {
      await api.recordPosBill(activeRestaurant.id, {
        reservationId: closingRes.reservation.id,
        amountXof: parsedAmount,
        paymentChannel: billChannel,
        tableLabel: closingRes.tableLabel,
        completeReservation: true,
      });
      closeAllPanels();
      setBillAmountText("");
      showSuccess(
        isEn
          ? `Bill closed (${formatXofMobile(parsedAmount, locale)}) & table freed ✓`
          : `Addition clôturée (${formatXofMobile(parsedAmount, locale)}) & table libérée ✓`,
      );
      await loadLiveFloor("refresh");
    } catch (err) {
      showError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to close bill."
            : "Impossible de clôturer l'addition.",
      );
    } finally {
      setSubmittingBill(false);
    }
  }

  function handleClosePosBill() {
    if (!activeRestaurant || !closingRes) return;
    const parsedAmount = parseStrictXofAmount(billAmountText);
    if (parsedAmount === null) {
      showError(
        isEn
          ? "Enter a valid whole FCFA amount (e.g. 45000 or 45,000)."
          : "Saisissez un montant entier FCFA valide (ex. 45000 ou 45 000).",
      );
      return;
    }

    if (parsedAmount === 0) {
      confirmAction({
        title: isEn ? "Close with 0 FCFA?" : "Clôturer avec 0 FCFA ?",
        message: isEn
          ? "Confirm recording a 0 FCFA bill and freeing this table?"
          : "Confirmez-vous une addition à 0 FCFA et la libération de la table ?",
        cancelLabel: isEn ? "Cancel" : "Annuler",
        confirmLabel: isEn ? "Confirm 0 FCFA" : "Confirmer 0 FCFA",
        onConfirm: () => void executeClosePosBill(0),
      });
      return;
    }

    void executeClosePosBill(parsedAmount);
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "Live Service Floor" : "Salle & Live Service"}
        subtitle={
          live
            ? `${live.kpis.seatedGuests} ${isEn ? "seated" : "en salle"} · ${live.kpis.freeTables} ${isEn ? "free" : "libres"} · ${offlineCachedAtIso ? (isEn ? "offline" : "hors-ligne") : "10s"}`
            : activeRestaurant?.name ?? ""
        }
        logoUri={activeLogoUri}
        rightSlot={
          allowQrScanner ? (
            <AppPressable
              accessibilityRole="button"
              accessibilityLabel={isEn ? "Open QR scanner" : "Ouvrir le scanner QR"}
              onPress={() => router.push("/scanner")}
              style={styles.qrBtn}
            >
              <Ionicons name="qr-code-outline" size={16} color={tokens.onBrandAccent} />
              <Text style={styles.qrBtnText}>QR</Text>
            </AppPressable>
          ) : null
        }
      />

      <KeyboardAvoidingView
        style={styles.body}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={Platform.OS === "ios" ? 88 : 0}
      >
        <View style={[styles.controls, isTablet ? styles.tabletMax : null]}>
          <DateBar
            date={selectedDate}
            todayDate={todayDate}
            onChangeDate={setSelectedDate}
          />

          {live ? <LiveFloorKpiStrip kpis={live.kpis} /> : null}

          {live && canManagePause && isViewingToday ? (
            <View
              style={[
                styles.pauseBar,
                live.onlineBookingPause?.active ? styles.pauseBarActive : null,
              ]}
            >
              <View style={styles.pauseHeader}>
                <View
                  style={[
                    styles.pauseDot,
                    {
                      backgroundColor: live.onlineBookingPause?.active
                        ? tokens.brandAccent
                        : tokens.success,
                    },
                  ]}
                />
                <Text style={styles.pauseLabel} numberOfLines={1}>
                  {live.onlineBookingPause?.active &&
                  live.onlineBookingPause.pausedUntil
                    ? isEn
                      ? `Online paused → ${formatLocalTime(live.onlineBookingPause.pausedUntil, timeZone)}`
                      : `En ligne en pause → ${formatLocalTime(live.onlineBookingPause.pausedUntil, timeZone)}`
                    : isEn
                      ? "Online bookings open"
                      : "En ligne ouvert"}
                </Text>
              </View>

              <View style={styles.pauseBtnsRow}>
                {live.onlineBookingPause?.active ? (
                  <>
                    <AppPressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busyPause }}
                      disabled={busyPause}
                      onPress={() => handleSetOnlinePause("resume")}
                      style={styles.pauseResumeBtn}
                    >
                      <Ionicons name="play" size={11} color={tokens.onBrandAccent} />
                      <Text style={styles.pauseResumeText}>
                        {isEn ? "Resume" : "Rouvrir"}
                      </Text>
                    </AppPressable>
                    <AppPressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busyPause }}
                      disabled={busyPause}
                      onPress={() => handleSetOnlinePause("pause_end_of_day")}
                      style={styles.pauseChip}
                    >
                      <Text style={styles.pauseChipText}>
                        {isEn ? "Night" : "Soirée"}
                      </Text>
                    </AppPressable>
                  </>
                ) : (
                  <>
                    <AppPressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busyPause }}
                      disabled={busyPause}
                      onPress={() => handleSetOnlinePause("pause_30m")}
                      style={styles.pauseChip}
                    >
                      <Text style={styles.pauseChipText}>30m</Text>
                    </AppPressable>
                    <AppPressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busyPause }}
                      disabled={busyPause}
                      onPress={() => handleSetOnlinePause("pause_60m")}
                      style={styles.pauseChip}
                    >
                      <Text style={styles.pauseChipText}>1h</Text>
                    </AppPressable>
                    <AppPressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busyPause }}
                      disabled={busyPause}
                      onPress={() => handleSetOnlinePause("pause_end_of_day")}
                      style={styles.pauseChip}
                    >
                      <Text style={styles.pauseChipText}>
                        {isEn ? "Night" : "Soirée"}
                      </Text>
                    </AppPressable>
                  </>
                )}
              </View>
            </View>
          ) : null}

          <View style={styles.filterBarRow}>
            {live && live.zones.length > 1 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chipRow}
                style={styles.flexOne}
              >
                <AppPressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: selectedZoneId === "all" }}
                  onPress={() => setSelectedZoneId("all")}
                  style={[
                    styles.chip,
                    selectedZoneId === "all" ? styles.chipActive : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      selectedZoneId === "all" ? styles.chipTextActive : null,
                    ]}
                  >
                    {isEn ? "All zones" : "Toutes zones"}
                  </Text>
                </AppPressable>
                {live.zones.map((z) => {
                  const active = selectedZoneId === z.id;
                  return (
                    <AppPressable
                      key={z.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => setSelectedZoneId(z.id)}
                      style={[styles.chip, active ? styles.chipActive : null]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          active ? styles.chipTextActive : null,
                        ]}
                      >
                        {z.name}
                      </Text>
                    </AppPressable>
                  );
                })}
              </ScrollView>
            ) : (
              <View style={styles.flexOne} />
            )}

            {upcomingReservations.length > 0 ? (
              <AppPressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showUpcomingStrip }}
                onPress={() => {
                  const next = !showUpcomingStrip;
                  closeAllPanels();
                  setShowUpcomingStrip(next);
                  if (next) scrollRef.current?.scrollTo({ y: 0, animated: true });
                }}
                style={[
                  styles.chip,
                  showUpcomingStrip ? styles.chipActive : null,
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    showUpcomingStrip ? styles.chipTextActive : null,
                  ]}
                >
                  {isEn
                    ? `Arrivals (${upcomingReservations.length})`
                    : `Arrivées (${upcomingReservations.length})`}
                </Text>
              </AppPressable>
            ) : null}
          </View>
        </View>

        <ScrollView
          ref={scrollRef}
          contentContainerStyle={[styles.listContent, isTablet ? styles.tabletMax : null]}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadLiveFloor("refresh")}
              tintColor={tokens.brandPrimary}
              colors={[tokens.brandAccent]}
              progressBackgroundColor={tokens.surface}
            />
          }
        >
          <OfflineBanner cachedAtIso={offlineCachedAtIso} timeZone={timeZone} />
          <RestaurantStatusBanner />

          {!isViewingToday ? (
            <Text style={styles.dateHintBanner}>
              {isEn
                ? "Viewing another date — live walk-in and rush pause are only available today."
                : "Vue d'une autre date — le Walk-in et la pause coup de feu sont actifs uniquement aujourd'hui."}
            </Text>
          ) : null}
          {errorText ? (
            <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
              {errorText}
            </Text>
          ) : null}
          {feedbackText ? (
            <AppPressable
              accessibilityRole="button"
              accessibilityLabel={isEn ? "Dismiss message" : "Fermer le message"}
              onPress={() => setFeedbackText(null)}
            >
              <Text accessibilityLiveRegion="polite" style={styles.successBox}>
                {feedbackText}
              </Text>
            </AppPressable>
          ) : null}

          {showUpcomingStrip && upcomingReservations.length > 0 ? (
            <UpcomingArrivalsPanel
              reservations={upcomingReservations}
              timeZone={timeZone}
              canReassign={canReassignTable}
              hasFreeTables={freeTables.length > 0}
              canCheckIn={canCheckIn}
              canSeat={canSeat}
              busyKey={busyTransitionKey}
              onClose={() => setShowUpcomingStrip(false)}
              onOpenDetail={(rid) => router.push(`/reservations/${rid}`)}
              onStartMove={(r) => {
                closeAllPanels();
                setMovingReservation(r);
              }}
              onQuickTransition={(r, act) => void handleQuickTableTransition(r, act)}
            />
          ) : null}

          {assigningToTable ? (
            <View style={styles.actionPanel}>
              <View style={styles.panelHeader}>
                <Text style={styles.panelTitle}>
                  {isEn
                    ? `Assign booking → Table ${assigningToTable.label} (${assigningToTable.maxCapacity}p)`
                    : `Affecter une résa → Table ${assigningToTable.label} (${assigningToTable.maxCapacity}p)`}
                </Text>
                <AppPressable
                  accessibilityRole="button"
                  accessibilityLabel={isEn ? "Close panel" : "Fermer le panneau"}
                  onPress={() => setAssigningToTable(null)}
                  style={styles.panelCloseBtn}
                >
                  <Ionicons name="close" size={20} color={tokens.textMuted} />
                </AppPressable>
              </View>
              <SeatImmediatelySwitchRow
                value={seatAfterAssign}
                onChange={setSeatAfterAssign}
                label={
                  isEn
                    ? "Seat immediately upon assignment"
                    : "Installer à table immédiatement"
                }
              />
              {upcomingReservations.map((r) => {
                const tooSmall = assigningToTable.maxCapacity < r.partySize;
                return (
                  <AppPressable
                    key={r.id}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: submittingAssign }}
                    disabled={submittingAssign}
                    onPress={() =>
                      void handleAssignReservationToTable(r, assigningToTable)
                    }
                    style={[
                      styles.linkedResBox,
                      tooSmall ? styles.capacityWarnBox : null,
                    ]}
                  >
                    <Text style={styles.linkedResTitle}>
                      {formatLocalTime(r.startsAt, timeZone)} · {r.guestName} (
                      {r.partySize}p)
                    </Text>
                    <Text style={styles.tableSub}>
                      {r.publicReference} ·{" "}
                      {r.tableLabels.length > 0
                        ? `${isEn ? "Currently" : "Actuellement"} ${r.tableLabels.join("+")}`
                        : isEn
                          ? "Unassigned"
                          : "Sans table"}
                      {tooSmall
                        ? isEn
                          ? ` · Tight capacity (${assigningToTable.maxCapacity} seats)`
                          : ` · Capacité inférieure (${assigningToTable.maxCapacity} pl.)`
                        : ""}
                    </Text>
                  </AppPressable>
                );
              })}
            </View>
          ) : null}

          {movingReservation ? (
            <View style={styles.actionPanel}>
              <View style={styles.panelHeader}>
                <Text style={styles.panelTitle}>
                  {isEn
                    ? `Move ${movingReservation.guestName} (${movingReservation.partySize}p)`
                    : `Placer ${movingReservation.guestName} (${movingReservation.partySize}p)`}
                </Text>
                <AppPressable
                  accessibilityRole="button"
                  accessibilityLabel={isEn ? "Close panel" : "Fermer le panneau"}
                  onPress={() => setMovingReservation(null)}
                  style={styles.panelCloseBtn}
                >
                  <Ionicons name="close" size={20} color={tokens.textMuted} />
                </AppPressable>
              </View>
              <SeatImmediatelySwitchRow
                value={seatAfterAssign}
                onChange={setSeatAfterAssign}
                label={isEn ? "Seat immediately" : "Installer immédiatement"}
              />
              <View style={styles.partyRow}>
                {sortedTargetTables.map((ft) => {
                  const tooSmall = ft.maxCapacity < movingReservation.partySize;
                  return (
                    <AppPressable
                      key={ft.id}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: submittingAssign }}
                      disabled={submittingAssign}
                      onPress={() =>
                        void handleAssignReservationToTable(movingReservation, ft)
                      }
                      style={[
                        styles.partyPill,
                        tooSmall ? styles.capacityWarnBox : null,
                      ]}
                    >
                      <Text style={styles.partyPillText}>
                        {ft.label} ({ft.maxCapacity}p)
                      </Text>
                    </AppPressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {walkInTable ? (
            <WalkInPanel
              table={walkInTable}
              partySize={walkInPartySize}
              durationMinutes={walkInDuration}
              guestName={walkInGuestName}
              guestPhone={walkInGuestPhone}
              submitting={submittingWalkIn}
              onChangePartySize={setWalkInPartySize}
              onChangeDuration={setWalkInDuration}
              onChangeGuestName={setWalkInGuestName}
              onChangeGuestPhone={setWalkInGuestPhone}
              onSubmit={() => void handleConfirmWalkIn()}
              onClose={() => setWalkInTable(null)}
            />
          ) : null}

          {closingRes ? (
            <PosBillClosePanel
              guestName={closingRes.reservation.guestName}
              tableLabel={closingRes.tableLabel}
              amountText={billAmountText}
              channel={billChannel}
              submitting={submittingBill}
              onChangeAmount={setBillAmountText}
              onChangeChannel={setBillChannel}
              onSubmit={handleClosePosBill}
              onClose={() => setClosingRes(null)}
            />
          ) : null}

          {loading && !live ? (
            <View style={styles.loaderBox}>
              <ActivityIndicator size="large" color={tokens.brandPrimary} />
            </View>
          ) : visibleTables.length === 0 ? (
            <EmptyState
              icon="grid-outline"
              title={isEn ? "No tables in this zone" : "Aucune table dans cette zone"}
              description={
                isEn
                  ? "Configure your zones and tables from the web app."
                  : "Configurez vos zones et tables depuis l'application web."
              }
            />
          ) : (
            visibleTables.map((t) => {
              const badge = getLiveTableBadge(t);
              const res = t.activeReservationId
                ? (reservationsById.get(t.activeReservationId) ?? null)
                : null;
              const isVip = res?.crmTags.includes("vip") ?? false;
              const rowBusy = res
                ? (busyTransitionKey?.startsWith(`${res.id}:`) ?? false)
                : false;

              return (
                <View key={t.id} style={styles.tableCard}>
                  <View style={styles.tableTop}>
                    <View style={styles.tableInfo}>
                      <View style={styles.tableTitleRow}>
                        <Text style={styles.tableLabel}>{t.label}</Text>
                        {isVip ? (
                          <View style={styles.vipTag}>
                            <Ionicons name="star" size={11} color={tokens.brandPrimary} />
                            <Text style={styles.vipTagText}>VIP</Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={styles.tableSub}>
                        {t.zoneName} · {t.minCapacity}–{t.maxCapacity}{" "}
                        {isEn ? "seats" : "places"}
                        {t.nextReservationPartySize && t.liveStatus === "free"
                          ? ` · ${isEn ? "Next" : "Suiv."} ${t.nextReservationPartySize}p`
                          : ""}
                      </Text>
                    </View>
                    <StatusBadge
                      label={badge.label}
                      color={badge.color}
                      bgColor={badge.bg}
                      borderColor={badge.border}
                    />
                  </View>

                  {res ? (
                    <View style={styles.linkedResBox}>
                      <View style={styles.panelHeader}>
                        <Text style={styles.linkedResTitle}>
                          {res.guestName} ({res.partySize}{" "}
                          {isEn ? "guests" : "couverts"}) · {res.publicReference}
                        </Text>
                        {res.guestPhone ? (
                          <AppPressable
                            accessibilityRole="button"
                            accessibilityLabel={
                              isEn ? `Call ${res.guestName}` : `Appeler ${res.guestName}`
                            }
                            onPress={() => void Linking.openURL(`tel:${res.guestPhone}`)}
                            style={styles.phoneIconBtn}
                          >
                            <Ionicons
                              name="call-outline"
                              size={15}
                              color={tokens.brandPrimary}
                            />
                          </AppPressable>
                        ) : null}
                      </View>

                      {res.dietaryNotes ? (
                        <Text style={styles.alertNote}>
                          {isEn ? "Allergy / Diet: " : "Allergie / Régime : "}
                          {res.dietaryNotes}
                        </Text>
                      ) : null}
                      {res.preorderSummary ? (
                        <Text style={styles.preorderNote}>
                          {isEn ? "Pre-order: " : "Précommande : "}
                          {res.preorderSummary}
                        </Text>
                      ) : null}
                      {res.notes ? (
                        <Text style={styles.tableSub}>{res.notes}</Text>
                      ) : null}
                      {res.eventTitle || res.depositState ? (
                        <Text style={styles.tableSub}>
                          {res.eventTitle ? `${res.eventTitle} ` : ""}
                          {res.depositState
                            ? `· ${isEn ? "Deposit" : "Acompte"}: ${res.depositState}`
                            : ""}
                        </Text>
                      ) : null}

                      <View style={styles.cardBtnRow}>
                        <AppPressable
                          accessibilityRole="button"
                          onPress={() => router.push(`/reservations/${res.id}`)}
                          style={styles.secondarySmallBtn}
                        >
                          <Text style={styles.secondarySmallText}>
                            {isEn ? "Details" : "Fiche"}
                          </Text>
                        </AppPressable>

                        {res.state === "confirmed" && canCheckIn ? (
                          <AppPressable
                            accessibilityRole="button"
                            disabled={rowBusy}
                            onPress={() => void handleQuickTableTransition(res, "check-in")}
                            style={styles.secondarySmallBtn}
                          >
                            <Text style={styles.secondarySmallText}>
                              {busyTransitionKey === `${res.id}:check-in`
                                ? "..."
                                : isEn
                                  ? "Check in"
                                  : "Arrivée"}
                            </Text>
                          </AppPressable>
                        ) : null}

                        {(res.state === "confirmed" || res.state === "checked_in") &&
                        canSeat ? (
                          <AppPressable
                            accessibilityRole="button"
                            disabled={rowBusy}
                            onPress={() => void handleQuickTableTransition(res, "seat")}
                            style={styles.primarySmallBtn}
                          >
                            <Text style={styles.primarySmallText}>
                              {busyTransitionKey === `${res.id}:seat`
                                ? "..."
                                : isEn
                                  ? "Seat"
                                  : "Installer"}
                            </Text>
                          </AppPressable>
                        ) : null}

                        {canReassignTable &&
                        freeTables.length > 0 &&
                        (res.state === "confirmed" || res.state === "checked_in") ? (
                          <AppPressable
                            accessibilityRole="button"
                            onPress={() => {
                              closeAllPanels();
                              setMovingReservation(res);
                              scrollRef.current?.scrollTo({ y: 0, animated: true });
                            }}
                            style={styles.secondarySmallBtn}
                          >
                            <Ionicons
                              name="swap-horizontal-outline"
                              size={15}
                              color={tokens.ink}
                            />
                          </AppPressable>
                        ) : null}

                        {t.liveStatus === "seated" && canComplete && !allowPosBill ? (
                          <AppPressable
                            accessibilityRole="button"
                            disabled={rowBusy}
                            onPress={() => void handleQuickTableTransition(res, "complete")}
                            style={styles.primarySmallBtn}
                          >
                            <Text style={styles.primarySmallText}>
                              {busyTransitionKey === `${res.id}:complete`
                                ? "..."
                                : isEn
                                  ? "Release Table"
                                  : "Libérer table"}
                            </Text>
                          </AppPressable>
                        ) : null}

                        {t.liveStatus === "seated" && allowPosBill ? (
                          <>
                            {canComplete ? (
                              <AppPressable
                                accessibilityRole="button"
                                disabled={rowBusy}
                                onPress={() =>
                                  void handleQuickTableTransition(res, "complete")
                                }
                                style={styles.secondarySmallBtn}
                              >
                                <Text style={styles.secondarySmallText}>
                                  {busyTransitionKey === `${res.id}:complete`
                                    ? "..."
                                    : isEn
                                      ? "Free"
                                      : "Libérer"}
                                </Text>
                              </AppPressable>
                            ) : null}
                            <AppPressable
                              accessibilityRole="button"
                              onPress={() => {
                                closeAllPanels();
                                setClosingRes({
                                  reservation: res,
                                  tableLabel: t.label,
                                });
                                setBillAmountText("");
                                scrollRef.current?.scrollTo({ y: 0, animated: true });
                              }}
                              style={styles.primarySmallBtn}
                            >
                              <Text style={styles.primarySmallText}>
                                {isEn ? "Close Bill (FCFA)" : "Clôturer addition"}
                              </Text>
                            </AppPressable>
                          </>
                        ) : null}
                      </View>
                    </View>
                  ) : t.liveStatus === "free" ? (
                    <View style={styles.freeActionsRow}>
                      {isViewingToday && live?.permissions.canCreateWalkIn ? (
                        <AppPressable
                          accessibilityRole="button"
                          onPress={() => {
                            closeAllPanels();
                            setWalkInTable(t);
                            setWalkInPartySize(Math.min(4, t.maxCapacity));
                            scrollRef.current?.scrollTo({ y: 0, animated: true });
                          }}
                          style={[styles.walkInBtn, styles.flexOne]}
                        >
                          <Ionicons
                            name="person-add-outline"
                            size={15}
                            color={tokens.brandPrimary}
                          />
                          <Text style={styles.walkInBtnText}>
                            {isEn ? "+ Walk-in" : "+ Passage (1-tap)"}
                          </Text>
                        </AppPressable>
                      ) : null}
                      {canReassignTable && upcomingReservations.length > 0 ? (
                        <AppPressable
                          accessibilityRole="button"
                          onPress={() => {
                            closeAllPanels();
                            setAssigningToTable(t);
                            scrollRef.current?.scrollTo({ y: 0, animated: true });
                          }}
                          style={styles.secondarySmallBtn}
                        >
                          <Text style={styles.secondarySmallText}>
                            {isEn ? "Assign" : "Affecter résa"}
                          </Text>
                        </AppPressable>
                      ) : null}
                    </View>
                  ) : t.blockReason ? (
                    <Text style={styles.blockReason}>{t.blockReason}</Text>
                  ) : null}
                </View>
              );
            })
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function createStyles(tokens: RosMobilePalette) {
  return StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: tokens.shellBg },
    body: {
      flex: 1,
      backgroundColor: tokens.bg,
      borderTopLeftRadius: ROS_RADIUS.xl,
      borderTopRightRadius: ROS_RADIUS.xl,
      overflow: "hidden",
    },
    tabletMax: {
      maxWidth: 920,
      width: "100%",
      alignSelf: "center",
    },
    flexOne: { flex: 1 },
    qrBtn: {
      minHeight: 42,
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      backgroundColor: tokens.brandAccent,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.pill,
    },
    qrBtnText: {
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onBrandAccent,
      fontSize: 12,
    },
    controls: {
      padding: ROS_SPACING.lg,
      paddingBottom: ROS_SPACING.sm,
      gap: ROS_SPACING.sm,
    },
    pauseBar: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      flexWrap: "wrap",
      gap: 6,
      paddingVertical: 8,
      paddingHorizontal: 10,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
    },
    pauseBarActive: {
      borderColor: tokens.brandAccent,
      backgroundColor: tokens.brandCream,
    },
    pauseHeader: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      flexShrink: 1,
    },
    pauseDot: {
      width: 8,
      height: 8,
      borderRadius: 99,
    },
    pauseLabel: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 12,
      color: tokens.ink,
    },
    pauseBtnsRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
    },
    pauseChip: {
      minHeight: 40,
      justifyContent: "center",
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: ROS_RADIUS.sm,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
    },
    pauseChipText: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 11,
      color: tokens.ink,
    },
    pauseResumeBtn: {
      minHeight: 40,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      justifyContent: "center",
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: ROS_RADIUS.sm,
      backgroundColor: tokens.brandAccent,
    },
    pauseResumeText: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 11,
      color: tokens.onBrandAccent,
    },
    filterBarRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: ROS_SPACING.sm,
    },
    chipRow: { gap: ROS_SPACING.sm },
    chip: {
      minHeight: 40,
      justifyContent: "center",
      paddingHorizontal: ROS_SPACING.md,
      paddingVertical: 7,
      borderRadius: ROS_RADIUS.pill,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
    },
    chipActive: {
      backgroundColor: tokens.brandAccent,
      borderColor: tokens.brandAccent,
    },
    chipText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.textMuted,
    },
    chipTextActive: { color: tokens.onBrandAccent },
    listContent: {
      paddingHorizontal: ROS_SPACING.lg,
      paddingBottom: 36,
      gap: ROS_SPACING.sm,
    },
    loaderBox: { paddingVertical: 48, alignItems: "center" },
    dateHintBanner: {
      backgroundColor: tokens.infoBg,
      borderColor: tokens.infoBorder,
      borderWidth: 1,
      color: tokens.info,
      paddingVertical: 8,
      paddingHorizontal: ROS_SPACING.md,
      borderRadius: ROS_RADIUS.md,
      fontFamily: ROS_FONTS.semibold,
      fontSize: 12,
    },
    errorBox: {
      backgroundColor: tokens.dangerBg,
      borderColor: tokens.dangerBorder,
      borderWidth: 1,
      color: tokens.danger,
      padding: ROS_SPACING.md,
      borderRadius: ROS_RADIUS.md,
      fontFamily: ROS_FONTS.semibold,
      fontSize: 13,
    },
    successBox: {
      backgroundColor: tokens.successBg,
      borderColor: tokens.successBorder,
      borderWidth: 1,
      color: tokens.success,
      padding: ROS_SPACING.md,
      borderRadius: ROS_RADIUS.md,
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
    },
    actionPanel: {
      backgroundColor: tokens.surface,
      borderWidth: 2,
      borderColor: tokens.brandAccent,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.md,
      gap: ROS_SPACING.sm,
    },
    panelHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 6,
    },
    panelTitle: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 15,
      color: tokens.ink,
      flex: 1,
    },
    panelCloseBtn: {
      width: 44,
      height: 44,
      alignItems: "center",
      justifyContent: "center",
    },
    partyRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    partyPill: {
      minHeight: 42,
      justifyContent: "center",
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
    },
    partyPillText: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 13,
      color: tokens.ink,
    },
    capacityWarnBox: {
      borderColor: tokens.pendingBorder,
      backgroundColor: tokens.pendingBg,
    },
    tableCard: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.md,
      gap: ROS_SPACING.sm,
    },
    tableTop: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      gap: ROS_SPACING.sm,
    },
    tableInfo: { flex: 1 },
    tableTitleRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    tableLabel: { fontFamily: ROS_FONTS.extrabold, fontSize: 16, color: tokens.ink },
    vipTag: {
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: ROS_RADIUS.pill,
      backgroundColor: tokens.brandCream,
      borderWidth: 1,
      borderColor: tokens.pendingBorder,
    },
    vipTagText: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 10,
      color: tokens.brandPrimary,
    },
    tableSub: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 12,
      color: tokens.textMuted,
      marginTop: 2,
    },
    linkedResBox: {
      backgroundColor: tokens.surfaceSubtle,
      borderWidth: 1,
      borderColor: tokens.borderSubtle,
      borderRadius: ROS_RADIUS.sm,
      padding: ROS_SPACING.sm,
      gap: 6,
    },
    linkedResTitle: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.ink,
      flex: 1,
    },
    phoneIconBtn: {
      width: 38,
      height: 38,
      borderRadius: ROS_RADIUS.pill,
      borderWidth: 1,
      borderColor: tokens.pendingBorder,
      backgroundColor: tokens.brandCream,
      alignItems: "center",
      justifyContent: "center",
    },
    alertNote: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.danger,
    },
    preorderNote: {
      fontFamily: ROS_FONTS.semibold,
      fontSize: 12,
      color: tokens.brandPrimary,
    },
    cardBtnRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 2 },
    freeActionsRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    secondarySmallBtn: {
      minHeight: 42,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.sm,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
      alignItems: "center",
      justifyContent: "center",
    },
    secondarySmallText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.ink,
    },
    primarySmallBtn: {
      flex: 1,
      minHeight: 42,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.sm,
      backgroundColor: tokens.brandAccent,
      alignItems: "center",
      justifyContent: "center",
    },
    primarySmallText: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 12,
      color: tokens.onBrandAccent,
    },
    walkInBtn: {
      minHeight: 42,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 8,
      paddingHorizontal: 10,
      borderRadius: ROS_RADIUS.sm,
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: tokens.pendingBorder,
      backgroundColor: tokens.brandCream,
    },
    walkInBtnText: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 12,
      color: tokens.brandPrimary,
    },
    blockReason: {
      fontFamily: ROS_FONTS.semibold,
      fontSize: 12,
      color: tokens.danger,
    },
  });
}
