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
  Alert,
  AppState,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { DateBar } from "../../src/components/DateBar";
import { EmptyState } from "../../src/components/EmptyState";
import { OfflineBanner } from "../../src/components/OfflineBanner";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import { ApiClientError } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { resolveRestaurantLogoUri } from "../../src/lib/config";
import {
  loadOfflineSnapshot,
  saveOfflineSnapshot,
} from "../../src/lib/offline-snapshot-cache";
import { formatXofMobile } from "../../src/lib/qr-code-parser";
import {
  canAccessQrScanner,
  canClosePosBill,
  formatLocalDate,
  formatLocalTime,
} from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import {
  ROS_FONTS,
  ROS_RADIUS,
  ROS_SPACING,
  type RosMobilePalette,
} from "../../src/theme/tokens";

export default function LiveFloorMobileScreen() {
  const router = useRouter();
  const { api, activeRestaurant, apiBaseUrl, hasPermission } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const timeZone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayDate = formatLocalDate(new Date(), timeZone);
  const [selectedDate, setSelectedDate] = useState(todayDate);
  const [selectedZoneId, setSelectedZoneId] = useState<string>("all");
  const isViewingToday = selectedDate === todayDate;

  const [live, setLive] = useState<LiveServiceSnapshotData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyPause, setBusyPause] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [feedbackText, setFeedbackText] = useState<string | null>(null);
  const [offlineCachedAtIso, setOfflineCachedAtIso] = useState<string | null>(null);

  // Panneau Walk-in 1-tap sur une table libre
  const [walkInTable, setWalkInTable] = useState<LiveFloorTableItemDto | null>(null);
  const [walkInPartySize, setWalkInPartySize] = useState<number>(2);
  const [walkInDuration, setWalkInDuration] = useState<number>(90);
  const [walkInGuestName, setWalkInGuestName] = useState("");
  const [submittingWalkIn, setSubmittingWalkIn] = useState(false);

  // Panneau Affectation / Changement de table d'une réservation en direct
  const [assigningToTable, setAssigningToTable] =
    useState<LiveFloorTableItemDto | null>(null);
  const [movingReservation, setMovingReservation] =
    useState<LiveServiceReservationCardDto | null>(null);
  const [seatAfterAssign, setSeatAfterAssign] = useState<boolean>(false);
  const [submittingAssign, setSubmittingAssign] = useState<boolean>(false);
  const [showUpcomingStrip, setShowUpcomingStrip] = useState<boolean>(false);

  // Panneau Clôture d'addition POS en FCFA sur une table occupée
  const [closingRes, setClosingRes] = useState<{
    reservation: LiveServiceReservationCardDto;
    tableLabel: string;
  } | null>(null);
  const [billAmountText, setBillAmountText] = useState("");
  const [billChannel, setBillChannel] = useState<PosPaymentChannelDto>("mobile_money");
  const [submittingBill, setSubmittingBill] = useState(false);

  const reqSeqRef = useRef(0);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  function closeAllPanels() {
    setWalkInTable(null);
    setAssigningToTable(null);
    setMovingReservation(null);
    setClosingRes(null);
    setShowUpcomingStrip(false);
  }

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
    setSelectedDate(formatLocalDate(new Date(), timeZone));
    setSelectedZoneId("all");
    setLive(null);
    setOfflineCachedAtIso(null);
    closeAllPanels();
  }, [activeRestaurant?.id, timeZone]);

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

  // Polling 10s suspendu automatiquement quand l'application passe en arrière-plan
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
  const allowQrScanner = canAccessQrScanner(permissions, isPrimaryOwner);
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

  async function executeSetOnlinePause(mode: SetOnlineBookingPauseBody["mode"]) {
    if (!activeRestaurant) return;
    setBusyPause(true);
    setErrorText(null);
    try {
      const res = await api.setOnlineBookingPause(activeRestaurant.id, { mode });
      showSuccess(
        res.active && res.pausedUntil
          ? isEn
            ? `⏸ Online bookings paused until ${formatLocalTime(res.pausedUntil, timeZone)} ✓`
            : `⏸ Réservations en ligne en pause jusqu'à ${formatLocalTime(res.pausedUntil, timeZone)} ✓`
          : isEn
            ? "▶ Online bookings resumed ✓"
            : "▶ Réservations en ligne rouvertes ✓",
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
      Alert.alert(
        isEn ? "Pause online bookings all night?" : "Couper les réservations en ligne ce soir ?",
        isEn
          ? "Guests won't be able to book online for the rest of today."
          : "Les clients ne pourront plus réserver en ligne jusqu'à la fin de la journée.",
        [
          { text: isEn ? "Cancel" : "Annuler", style: "cancel" },
          {
            text: isEn ? "Pause tonight" : "Couper ce soir",
            style: "destructive",
            onPress: () => void executeSetOnlinePause(mode),
          },
        ],
      );
      return;
    }
    void executeSetOnlinePause(mode);
  }

  async function handleAssignReservationToTable(
    reservation: LiveServiceReservationCardDto,
    targetTable: LiveFloorTableItemDto,
  ) {
    if (!activeRestaurant) return;
    setSubmittingAssign(true);
    setErrorText(null);
    let mutated = false;
    try {
      let currentVersion = reservation.version;
      let currentState = reservation.state;

      if (currentState === "pending" && hasPermission("reservation:confirm")) {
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
        hasPermission("reservation:seat")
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
      // Si confirm ou reassign a réussi avant l'échec de l'étape suivante, resynchronise les versions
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
      const created = await api.createWalkIn(activeRestaurant.id, {
        partySize: walkInPartySize,
        tableId: walkInTable.id,
        ...(walkInGuestName.trim() ? { guestName: walkInGuestName.trim() } : {}),
        durationMinutes: walkInDuration,
      });
      closeAllPanels();
      setWalkInGuestName("");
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

  async function handleClosePosBill() {
    if (!activeRestaurant || !closingRes) return;
    const parsedAmount = Number.parseInt(billAmountText.replace(/\s+/g, ""), 10);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      showError(
        isEn ? "Enter a valid FCFA amount." : "Saisissez un montant FCFA valide.",
      );
      return;
    }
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

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "Live Service Floor" : "Salle & Live Service"}
        subtitle={
          live
            ? `${live.kpis.seatedGuests} ${isEn ? "seated" : "en salle"} · ${live.kpis.freeTables} ${isEn ? "free" : "libres"} · ● 10s`
            : activeRestaurant?.name ?? ""
        }
        logoUri={activeLogoUri}
        rightSlot={
          allowQrScanner ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isEn ? "Open QR scanner" : "Ouvrir le scanner QR"}
              onPress={() => router.push("/scanner")}
              style={styles.qrBtn}
            >
              <Ionicons name="qr-code-outline" size={16} color={tokens.onBrandAccent} />
              <Text style={styles.qrBtnText}>QR</Text>
            </Pressable>
          ) : null
        }
      />

      <KeyboardAvoidingView
        style={styles.body}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.controls}>
          <DateBar
            date={selectedDate}
            todayDate={todayDate}
            onChangeDate={setSelectedDate}
          />

          {/* Barre Coup de feu : Pause réservations en ligne (affichée uniquement sur aujourd'hui) */}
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
                      ? "Online bookings open (now)"
                      : "En ligne ouvert (maintenant)"}
                </Text>
              </View>

              <View style={styles.pauseBtnsRow}>
                {live.onlineBookingPause?.active ? (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busyPause }}
                      disabled={busyPause}
                      onPress={() => handleSetOnlinePause("resume")}
                      style={styles.pauseResumeBtn}
                    >
                      <Text style={styles.pauseResumeText}>
                        {isEn ? "▶ Resume" : "▶ Rouvrir"}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busyPause }}
                      disabled={busyPause}
                      onPress={() => handleSetOnlinePause("pause_end_of_day")}
                      style={styles.pauseChip}
                    >
                      <Text style={styles.pauseChipText}>
                        {isEn ? "⛔ Night" : "⛔ Soirée"}
                      </Text>
                    </Pressable>
                  </>
                ) : (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busyPause }}
                      disabled={busyPause}
                      onPress={() => handleSetOnlinePause("pause_30m")}
                      style={styles.pauseChip}
                    >
                      <Text style={styles.pauseChipText}>⏸ 30m</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busyPause }}
                      disabled={busyPause}
                      onPress={() => handleSetOnlinePause("pause_60m")}
                      style={styles.pauseChip}
                    >
                      <Text style={styles.pauseChipText}>⏸ 1h</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busyPause }}
                      disabled={busyPause}
                      onPress={() => handleSetOnlinePause("pause_end_of_day")}
                      style={styles.pauseChip}
                    >
                      <Text style={styles.pauseChipText}>
                        {isEn ? "⛔ Night" : "⛔ Soirée"}
                      </Text>
                    </Pressable>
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
                <Pressable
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
                </Pressable>
                {live.zones.map((z) => {
                  const active = selectedZoneId === z.id;
                  return (
                    <Pressable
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
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : (
              <View style={styles.flexOne} />
            )}

            {upcomingReservations.length > 0 ? (
              <Pressable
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
              </Pressable>
            ) : null}
          </View>
        </View>

        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.listContent}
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
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isEn ? "Dismiss message" : "Fermer le message"}
              onPress={() => setFeedbackText(null)}
            >
              <Text accessibilityLiveRegion="polite" style={styles.successBox}>
                {feedbackText}
              </Text>
            </Pressable>
          ) : null}

          {/* Bandeau dépliable des Prochaines arrivées */}
          {showUpcomingStrip && upcomingReservations.length > 0 ? (
            <View style={styles.actionPanel}>
              <View style={styles.panelHeader}>
                <Text style={styles.panelTitle}>
                  {isEn
                    ? `Upcoming arrivals (${upcomingReservations.length})`
                    : `Prochaines arrivées (${upcomingReservations.length})`}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isEn ? "Close panel" : "Fermer le panneau"}
                  onPress={() => setShowUpcomingStrip(false)}
                  style={styles.panelCloseBtn}
                >
                  <Ionicons name="close" size={20} color={tokens.textMuted} />
                </Pressable>
              </View>
              {upcomingReservations.map((r) => (
                <View key={r.id} style={styles.linkedResBox}>
                  <View style={styles.panelHeader}>
                    <Text style={styles.linkedResTitle} numberOfLines={1}>
                      {formatLocalTime(r.startsAt, timeZone)} · {r.guestName} (
                      {r.partySize}p)
                    </Text>
                    <Text style={styles.tableSub}>
                      {r.tableLabels.length > 0
                        ? r.tableLabels.join("+")
                        : isEn
                          ? "Unassigned"
                          : "Sans table"}
                    </Text>
                  </View>
                  {r.crmTags.length > 0 || r.dietaryNotes || r.preorderSummary ? (
                    <Text style={styles.preorderNote} numberOfLines={1}>
                      {r.crmTags.includes("vip") ? "★ VIP " : ""}
                      {r.dietaryNotes ? `⚠ ${r.dietaryNotes} ` : ""}
                      {r.preorderSummary ? `🍽 ${r.preorderSummary}` : ""}
                    </Text>
                  ) : null}
                  <View style={styles.cardBtnRow}>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => router.push(`/reservations/${r.id}`)}
                      style={styles.secondarySmallBtn}
                    >
                      <Text style={styles.secondarySmallText}>
                        {isEn ? "Open →" : "Fiche →"}
                      </Text>
                    </Pressable>
                    {canReassignTable && freeTables.length > 0 ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          closeAllPanels();
                          setMovingReservation(r);
                        }}
                        style={styles.primarySmallBtn}
                      >
                        <Text style={styles.primarySmallText}>
                          {isEn ? "⇄ Assign Table" : "⇄ Placer sur table"}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              ))}
            </View>
          ) : null}

          {/* Panneau : Affecter une réservation existante à une table libre choisie */}
          {assigningToTable ? (
            <View style={styles.actionPanel}>
              <View style={styles.panelHeader}>
                <Text style={styles.panelTitle}>
                  {isEn
                    ? `Assign booking → Table ${assigningToTable.label} (${assigningToTable.maxCapacity}p)`
                    : `Affecter une résa → Table ${assigningToTable.label} (${assigningToTable.maxCapacity}p)`}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isEn ? "Close panel" : "Fermer le panneau"}
                  onPress={() => setAssigningToTable(null)}
                  style={styles.panelCloseBtn}
                >
                  <Ionicons name="close" size={20} color={tokens.textMuted} />
                </Pressable>
              </View>
              <View style={styles.switchInlineRow}>
                <Text style={styles.tableSub}>
                  {isEn
                    ? "Seat immediately upon assignment"
                    : "Installer à table immédiatement"}
                </Text>
                <Switch
                  accessibilityLabel={
                    isEn
                      ? "Seat immediately upon assignment"
                      : "Installer à table immédiatement"
                  }
                  value={seatAfterAssign}
                  onValueChange={setSeatAfterAssign}
                  trackColor={{ false: tokens.border, true: tokens.brandAccent }}
                />
              </View>
              {upcomingReservations.map((r) => {
                const tooSmall = assigningToTable.maxCapacity < r.partySize;
                return (
                  <Pressable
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
                      {r.partySize}p){tooSmall ? " ⚠️" : ""}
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
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {/* Panneau : Déplacer une réservation choisie vers une autre table libre */}
          {movingReservation ? (
            <View style={styles.actionPanel}>
              <View style={styles.panelHeader}>
                <Text style={styles.panelTitle}>
                  {isEn
                    ? `Move ${movingReservation.guestName} (${movingReservation.partySize}p)`
                    : `Placer ${movingReservation.guestName} (${movingReservation.partySize}p)`}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isEn ? "Close panel" : "Fermer le panneau"}
                  onPress={() => setMovingReservation(null)}
                  style={styles.panelCloseBtn}
                >
                  <Ionicons name="close" size={20} color={tokens.textMuted} />
                </Pressable>
              </View>
              <View style={styles.switchInlineRow}>
                <Text style={styles.tableSub}>
                  {isEn ? "Seat immediately" : "Installer immédiatement"}
                </Text>
                <Switch
                  accessibilityLabel={
                    isEn ? "Seat immediately" : "Installer immédiatement"
                  }
                  value={seatAfterAssign}
                  onValueChange={setSeatAfterAssign}
                  trackColor={{ false: tokens.border, true: tokens.brandAccent }}
                />
              </View>
              <View style={styles.partyRow}>
                {sortedTargetTables.map((ft) => {
                  const tooSmall = ft.maxCapacity < movingReservation.partySize;
                  return (
                    <Pressable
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
                        {ft.label} ({ft.maxCapacity}p){tooSmall ? " ⚠️" : ""}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {/* Panneau Walk-in 1-tap */}
          {walkInTable ? (
            <View style={styles.actionPanel}>
              <View style={styles.panelHeader}>
                <Text style={styles.panelTitle}>
                  {isEn
                    ? `Seat Walk-in · Table ${walkInTable.label}`
                    : `Installer un passage · Table ${walkInTable.label}`}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isEn ? "Close panel" : "Fermer le panneau"}
                  onPress={() => setWalkInTable(null)}
                  style={styles.panelCloseBtn}
                >
                  <Ionicons name="close" size={20} color={tokens.textMuted} />
                </Pressable>
              </View>
              <View style={styles.stepperRow}>
                <Text style={styles.tableSub}>
                  {isEn ? "Guests:" : "Couverts :"}
                </Text>
                <View style={styles.stepper}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={isEn ? "Decrease guests" : "Retirer un couvert"}
                    onPress={() => setWalkInPartySize((p) => Math.max(1, p - 1))}
                    style={styles.stepBtn}
                  >
                    <Ionicons name="remove" size={16} color={tokens.ink} />
                  </Pressable>
                  <Text style={styles.stepperVal}>{walkInPartySize}</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={isEn ? "Increase guests" : "Ajouter un couvert"}
                    onPress={() => setWalkInPartySize((p) => Math.min(50, p + 1))}
                    style={styles.stepBtn}
                  >
                    <Ionicons name="add" size={16} color={tokens.ink} />
                  </Pressable>
                </View>
              </View>
              <View style={styles.partyRow}>
                {[1, 2, 3, 4, 6, 8].map((n) => (
                  <Pressable
                    key={n}
                    accessibilityRole="button"
                    accessibilityState={{ selected: walkInPartySize === n }}
                    onPress={() => setWalkInPartySize(n)}
                    style={[
                      styles.partyPill,
                      walkInPartySize === n ? styles.partyPillActive : null,
                    ]}
                  >
                    <Text
                      style={[
                        styles.partyPillText,
                        walkInPartySize === n ? styles.partyPillTextActive : null,
                      ]}
                    >
                      {n}p
                    </Text>
                  </Pressable>
                ))}
              </View>
              <View style={styles.partyRow}>
                {[60, 90, 120].map((dur) => (
                  <Pressable
                    key={dur}
                    accessibilityRole="button"
                    accessibilityState={{ selected: walkInDuration === dur }}
                    onPress={() => setWalkInDuration(dur)}
                    style={[
                      styles.partyPill,
                      walkInDuration === dur ? styles.partyPillActive : null,
                    ]}
                  >
                    <Text
                      style={[
                        styles.partyPillText,
                        walkInDuration === dur ? styles.partyPillTextActive : null,
                      ]}
                    >
                      {dur} min
                    </Text>
                  </Pressable>
                ))}
              </View>
              <TextInput
                value={walkInGuestName}
                onChangeText={setWalkInGuestName}
                placeholder={
                  isEn ? "Guest name (optional)" : "Nom du client (optionnel)"
                }
                placeholderTextColor={tokens.textMuted}
                returnKeyType="done"
                onSubmitEditing={() => void handleConfirmWalkIn()}
                style={styles.input}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: submittingWalkIn, busy: submittingWalkIn }}
                disabled={submittingWalkIn}
                onPress={() => void handleConfirmWalkIn()}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>
                  {submittingWalkIn
                    ? "..."
                    : isEn
                      ? "Seat immediately ✓"
                      : "Installer maintenant ✓"}
                </Text>
              </Pressable>
            </View>
          ) : null}

          {/* Panneau Clôture d'addition POS FCFA */}
          {closingRes ? (
            <View style={styles.actionPanel}>
              <View style={styles.panelHeader}>
                <Text style={styles.panelTitle}>
                  {isEn
                    ? `Close Bill · ${closingRes.reservation.guestName}`
                    : `Clôturer l'addition · ${closingRes.reservation.guestName}`}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isEn ? "Close panel" : "Fermer le panneau"}
                  onPress={() => setClosingRes(null)}
                  style={styles.panelCloseBtn}
                >
                  <Ionicons name="close" size={20} color={tokens.textMuted} />
                </Pressable>
              </View>
              <TextInput
                value={billAmountText}
                onChangeText={setBillAmountText}
                placeholder={
                  isEn
                    ? "Bill amount in FCFA (e.g. 45000)"
                    : "Montant addition en FCFA (ex. 45000)"
                }
                placeholderTextColor={tokens.textMuted}
                keyboardType="number-pad"
                returnKeyType="done"
                onSubmitEditing={() => void handleClosePosBill()}
                style={styles.input}
              />
              <View style={styles.partyRow}>
                {(
                  [
                    { id: "mobile_money", label: "Mobile Money" },
                    { id: "card", label: isEn ? "Card" : "Carte CB" },
                    { id: "cash", label: isEn ? "Cash" : "Espèces" },
                  ] as const
                ).map((ch) => (
                  <Pressable
                    key={ch.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: billChannel === ch.id }}
                    onPress={() => setBillChannel(ch.id)}
                    style={[
                      styles.partyPill,
                      billChannel === ch.id ? styles.partyPillActive : null,
                    ]}
                  >
                    <Text
                      style={[
                        styles.partyPillText,
                        billChannel === ch.id ? styles.partyPillTextActive : null,
                      ]}
                    >
                      {ch.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: submittingBill, busy: submittingBill }}
                disabled={submittingBill}
                onPress={() => void handleClosePosBill()}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>
                  {submittingBill
                    ? "..."
                    : isEn
                      ? "Record Revenue & Free Table ✓"
                      : "Enregistrer CA & Libérer la table ✓"}
                </Text>
              </Pressable>
            </View>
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

              return (
                <View key={t.id} style={styles.tableCard}>
                  <View style={styles.tableTop}>
                    <View style={styles.tableInfo}>
                      <Text style={styles.tableLabel}>
                        {t.label} {isVip ? "★ VIP" : ""}
                      </Text>
                      <Text style={styles.tableSub}>
                        {t.zoneName} · {t.minCapacity}–{t.maxCapacity}{" "}
                        {isEn ? "seats" : "places"}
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
                      <Text style={styles.linkedResTitle}>
                        {res.guestName} ({res.partySize}{" "}
                        {isEn ? "guests" : "couverts"}) · {res.publicReference}
                      </Text>
                      {res.dietaryNotes ? (
                        <Text style={styles.alertNote}>
                          ⚠️ {res.dietaryNotes}
                        </Text>
                      ) : null}
                      {res.preorderSummary ? (
                        <Text style={styles.preorderNote}>
                          🍽️ {res.preorderSummary}
                        </Text>
                      ) : null}
                      <View style={styles.cardBtnRow}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => router.push(`/reservations/${res.id}`)}
                          style={styles.secondarySmallBtn}
                        >
                          <Text style={styles.secondarySmallText}>
                            {isEn ? "Details →" : "Fiche →"}
                          </Text>
                        </Pressable>
                        {canReassignTable &&
                        freeTables.length > 0 &&
                        (res.state === "confirmed" ||
                          res.state === "checked_in") ? (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              closeAllPanels();
                              setMovingReservation(res);
                              scrollRef.current?.scrollTo({ y: 0, animated: true });
                            }}
                            style={styles.secondarySmallBtn}
                          >
                            <Text style={styles.secondarySmallText}>
                              {isEn ? "⇄ Move" : "⇄ Table"}
                            </Text>
                          </Pressable>
                        ) : null}
                        {allowPosBill && t.liveStatus === "seated" ? (
                          <Pressable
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
                          </Pressable>
                        ) : null}
                      </View>
                    </View>
                  ) : t.liveStatus === "free" ? (
                    <View style={styles.freeActionsRow}>
                      {isViewingToday && live?.permissions.canCreateWalkIn ? (
                        <Pressable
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
                            size={14}
                            color={tokens.brandPrimary}
                          />
                          <Text style={styles.walkInBtnText}>
                            {isEn ? "+ Walk-in" : "+ Passage (1-tap)"}
                          </Text>
                        </Pressable>
                      ) : null}
                      {canReassignTable && upcomingReservations.length > 0 ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            closeAllPanels();
                            setAssigningToTable(t);
                            scrollRef.current?.scrollTo({ y: 0, animated: true });
                          }}
                          style={styles.secondarySmallBtn}
                        >
                          <Text style={styles.secondarySmallText}>
                            {isEn ? "⇄ Assign" : "⇄ Affecter résa"}
                          </Text>
                        </Pressable>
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
    flexOne: { flex: 1 },
    qrBtn: {
      minHeight: 40,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      backgroundColor: tokens.brandAccent,
      paddingHorizontal: 12,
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
      minHeight: 36,
      justifyContent: "center",
      paddingHorizontal: 10,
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
      minHeight: 36,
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
      minHeight: 38,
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
      width: 40,
      height: 40,
      alignItems: "center",
      justifyContent: "center",
    },
    switchInlineRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    stepperRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    stepper: {
      flexDirection: "row",
      alignItems: "center",
      gap: ROS_SPACING.sm,
    },
    stepBtn: {
      width: 40,
      height: 40,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      alignItems: "center",
      justifyContent: "center",
    },
    stepperVal: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 16,
      color: tokens.ink,
      minWidth: 28,
      textAlign: "center",
    },
    partyRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    partyPill: {
      minHeight: 40,
      justifyContent: "center",
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
    },
    partyPillActive: {
      backgroundColor: tokens.brandAccent,
      borderColor: tokens.brandAccent,
    },
    partyPillText: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 13,
      color: tokens.ink,
    },
    partyPillTextActive: { color: tokens.onBrandAccent },
    capacityWarnBox: {
      borderColor: tokens.pendingBorder,
      backgroundColor: tokens.pendingBg,
    },
    input: {
      minHeight: 44,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.md,
      paddingHorizontal: 12,
      fontFamily: ROS_FONTS.regular,
      fontSize: 14,
      color: tokens.ink,
    },
    primaryBtn: {
      minHeight: 46,
      backgroundColor: tokens.brandAccent,
      borderRadius: ROS_RADIUS.md,
      alignItems: "center",
      justifyContent: "center",
    },
    primaryBtnText: {
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onBrandAccent,
      fontSize: 14,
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
    tableLabel: { fontFamily: ROS_FONTS.extrabold, fontSize: 16, color: tokens.ink },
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
      minHeight: 40,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.sm,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
      justifyContent: "center",
    },
    secondarySmallText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.ink,
    },
    primarySmallBtn: {
      flex: 1,
      minHeight: 40,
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
      minHeight: 40,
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
