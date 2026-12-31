import { Ionicons } from "@expo/vector-icons";
import type {
  PosPaymentChannelDto,
  ReservationDepositSummaryDto,
  StaffManageDepositBody,
} from "@ros/contracts";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { DateBar } from "../../src/components/DateBar";
import { OfflineBanner } from "../../src/components/OfflineBanner";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import {
  ApiClientError,
  type AvailabilitySlotDto,
  type ReservationDetailResponseData,
} from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { resolveRestaurantLogoUri } from "../../src/lib/config";
import { formatXofMobile } from "../../src/lib/qr-code-parser";
import {
  canClosePosBill,
  canManageDeposit,
  canRescheduleReservation,
  formatDepositMethodLabel,
  formatLocalDate,
  formatLocalTime,
  formatReservationEventLabel,
  getAvailableReservationActions,
  getDepositStateMeta,
  getReservationStateMeta,
  type ReservationActionId,
} from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import {
  ROS_FONTS,
  ROS_RADIUS,
  ROS_SPACING,
  type RosMobilePalette,
} from "../../src/theme/tokens";

export default function ReservationDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { api, activeRestaurant, apiBaseUrl } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = React.useMemo(() => createStyles(tokens), [tokens]);
  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const timeZone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayDate = formatLocalDate(new Date(), timeZone);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const detailSeqRef = useRef(0);
  const slotsSeqRef = useRef(0);

  const [detail, setDetail] = useState<ReservationDetailResponseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [feedbackText, setFeedbackText] = useState<string | null>(null);

  const [reasonAction, setReasonAction] = useState<"reject" | "cancel" | null>(null);
  const [reasonText, setReasonText] = useState("");

  // Panneau de replanification atomique
  const [showReschedule, setShowReschedule] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState(todayDate);
  const [slots, setSlots] = useState<AvailabilitySlotDto[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlotIso, setSelectedSlotIso] = useState<string | null>(null);
  const [rescheduleReason, setRescheduleReason] = useState("");

  // Acompte Mobile Money / Empreinte CB & Clôture d'addition POS
  const [deposit, setDeposit] = useState<ReservationDepositSummaryDto | null>(null);
  const [posAmountText, setPosAmountText] = useState("");
  const [posChannel, setPosChannel] = useState<PosPaymentChannelDto>("mobile_money");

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

  const loadDetail = useCallback(async () => {
    if (!activeRestaurant || !id) {
      setLoading(false);
      return;
    }
    const seq = ++detailSeqRef.current;
    setLoading(true);
    setErrorText(null);
    try {
      const [res, depRes] = await Promise.all([
        api.getReservationDetail(activeRestaurant.id, String(id)),
        api
          .getReservationDeposit(activeRestaurant.id, String(id))
          .catch(() => ({ deposit: null })),
      ]);
      if (seq !== detailSeqRef.current) return;
      setDetail(res);
      setDeposit(depRes.deposit);
      setRescheduleDate(formatLocalDate(new Date(res.reservation.startsAt), timeZone));
    } catch (err) {
      if (seq !== detailSeqRef.current) return;
      showError(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Unable to load booking."
            : "Impossible de charger la réservation.",
      );
    } finally {
      if (seq === detailSeqRef.current) {
        setLoading(false);
      }
    }
  }, [api, activeRestaurant, id, timeZone, isEn]);

  useFocusEffect(
    useCallback(() => {
      void loadDetail();
    }, [loadDetail]),
  );

  const loadRescheduleAvailability = useCallback(async () => {
    if (!activeRestaurant || !detail || !showReschedule) return;
    const seq = ++slotsSeqRef.current;
    setLoadingSlots(true);
    setSelectedSlotIso(null);
    try {
      const av = await api.getAvailability(activeRestaurant.id, {
        date: rescheduleDate,
        partySize: detail.reservation.partySize,
        excludeReservationId: detail.reservation.id,
      });
      if (seq !== slotsSeqRef.current) return;
      setSlots(av.slots.filter((s) => s.available));
    } catch (err) {
      if (seq !== slotsSeqRef.current) return;
      showError(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Unable to compute available time slots."
            : "Impossible de calculer les créneaux disponibles.",
      );
    } finally {
      if (seq === slotsSeqRef.current) {
        setLoadingSlots(false);
      }
    }
  }, [api, activeRestaurant, detail, showReschedule, rescheduleDate, isEn]);

  useEffect(() => {
    void loadRescheduleAvailability();
  }, [loadRescheduleAvailability]);

  async function executeAction(action: ReservationActionId, reason?: string) {
    if (!activeRestaurant || !detail) return;
    if ((action === "reject" || action === "cancel") && (!reason || reason.trim().length < 2)) {
      showError(
        isEn
          ? "Please enter a brief reason before confirming."
          : "Veuillez saisir un motif avant de confirmer.",
      );
      return;
    }

    setBusyAction(action);
    setErrorText(null);
    setFeedbackText(null);
    try {
      const body: { expectedVersion: number; reason?: string } = {
        expectedVersion: detail.reservation.version,
      };
      if (reason && reason.trim().length > 0) {
        body.reason = reason.trim();
      }
      await api.runReservationAction(
        activeRestaurant.id,
        detail.reservation.id,
        action,
        body,
      );
      setReasonAction(null);
      setReasonText("");
      showSuccess(isEn ? "Status updated." : "Statut mis à jour.");
      await loadDetail();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        await loadDetail();
      }
      showError(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Unable to run this transition."
            : "Impossible d'exécuter cette transition.",
      );
    } finally {
      setBusyAction(null);
    }
  }

  function confirmAction(action: ReservationActionId) {
    if (action === "no-show") {
      Alert.alert(
        isEn ? "Mark as No-show?" : "Marquer No-show ?",
        isEn
          ? "This releases the table and records a no-show on the guest profile."
          : "Cette action libère la table et enregistre une absence sur la fiche client.",
        [
          { text: isEn ? "Cancel" : "Annuler", style: "cancel" },
          {
            text: isEn ? "Confirm No-show" : "Confirmer No-show",
            style: "destructive",
            onPress: () => void executeAction("no-show"),
          },
        ],
      );
      return;
    }
    void executeAction(action);
  }

  async function executeDepositAction(action: StaffManageDepositBody["action"]) {
    if (!activeRestaurant || !detail) return;
    setBusyAction(`dep-${action}`);
    setErrorText(null);
    setFeedbackText(null);
    try {
      const out = await api.manageReservationDeposit(
        activeRestaurant.id,
        detail.reservation.id,
        { action },
      );
      setDeposit(out.deposit);
      showSuccess(
        isEn ? "Deposit / card hold updated ✓" : "Acompte / empreinte CB mis à jour ✓",
      );
      await loadDetail();
    } catch (err) {
      showError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to update deposit."
            : "Action sur l'acompte impossible.",
      );
    } finally {
      setBusyAction(null);
    }
  }

  function handleDepositAction(action: StaffManageDepositBody["action"]) {
    if (action === "capture_hold") {
      Alert.alert(
        isEn ? "Capture No-Show Fee?" : "Capturer la pénalité No-Show ?",
        isEn
          ? "The held bank card amount will be charged to the guest."
          : "Le montant de l'empreinte bancaire sera prélevé sur la carte du client.",
        [
          { text: isEn ? "Cancel" : "Annuler", style: "cancel" },
          {
            text: isEn ? "Capture" : "Capturer",
            style: "destructive",
            onPress: () => void executeDepositAction("capture_hold"),
          },
        ],
      );
      return;
    }
    if (action === "waive") {
      Alert.alert(
        isEn ? "Waive Deposit?" : "Exonérer cet acompte ?",
        isEn
          ? "The guest will no longer be required to pay this deposit."
          : "Le client ne sera plus tenu de régler cet acompte.",
        [
          { text: isEn ? "Cancel" : "Annuler", style: "cancel" },
          {
            text: isEn ? "Waive" : "Exonérer",
            style: "destructive",
            onPress: () => void executeDepositAction("waive"),
          },
        ],
      );
      return;
    }
    void executeDepositAction(action);
  }

  async function handleRecordPosBill() {
    if (!activeRestaurant || !detail) return;
    const parsed = Number.parseInt(posAmountText.replace(/\s+/g, ""), 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      showError(
        isEn ? "Enter a valid FCFA amount." : "Saisissez un montant FCFA valide.",
      );
      return;
    }
    setBusyAction("pos-bill");
    setErrorText(null);
    setFeedbackText(null);
    try {
      await api.recordPosBill(activeRestaurant.id, {
        reservationId: detail.reservation.id,
        amountXof: parsed,
        paymentChannel: posChannel,
        tableLabel: detail.reservation.tableLabels[0] ?? null,
        completeReservation:
          detail.reservation.state === "seated" ||
          detail.reservation.state === "checked_in",
      });
      setPosAmountText("");
      showSuccess(
        isEn
          ? `Bill recorded (${formatXofMobile(parsed, locale)}) ✓`
          : `Addition enregistrée (${formatXofMobile(parsed, locale)}) ✓`,
      );
      await loadDetail();
    } catch (err) {
      showError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to save bill."
            : "Enregistrement addition impossible.",
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function executeReschedule() {
    if (!activeRestaurant || !detail || !selectedSlotIso) return;
    setBusyAction("reschedule");
    setErrorText(null);
    setFeedbackText(null);
    try {
      const body: {
        expectedVersion: number;
        startsAt: string;
        reason?: string;
      } = {
        expectedVersion: detail.reservation.version,
        startsAt: selectedSlotIso,
      };
      if (rescheduleReason.trim().length > 0) {
        body.reason = rescheduleReason.trim();
      }
      await api.rescheduleReservation(activeRestaurant.id, detail.reservation.id, body);
      setShowReschedule(false);
      setSelectedSlotIso(null);
      setRescheduleReason("");
      showSuccess(
        isEn ? "Booking rescheduled successfully." : "Réservation replanifiée avec succès.",
      );
      await loadDetail();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        await loadDetail();
      }
      showError(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Unable to reschedule this booking."
            : "Impossible de replanifier la réservation.",
      );
    } finally {
      setBusyAction(null);
    }
  }

  const reservation = detail?.reservation ?? null;
  const permissions = activeRestaurant?.permissions ?? [];
  const isPrimaryOwner = Boolean(activeRestaurant?.isPrimaryOwner);
  const actions = reservation
    ? getAvailableReservationActions(
        reservation.state,
        permissions,
        locale,
        isPrimaryOwner,
      )
    : [];
  const allowReschedule = reservation
    ? canRescheduleReservation(reservation.state, permissions, isPrimaryOwner)
    : false;
  const allowManageDeposit = canManageDeposit(permissions, isPrimaryOwner);
  const allowPosBill = canClosePosBill(permissions, isPrimaryOwner);
  const meta = reservation ? getReservationStateMeta(reservation.state, tokens, locale) : null;
  const depositMeta = deposit ? getDepositStateMeta(deposit.state, tokens, locale) : null;

  return (
    <SafeAreaView style={styles.safeArea} edges={["top", "bottom"]}>
      <ScreenHeader
        title={reservation ? reservation.publicReference : isEn ? "Booking detail" : "Détail réservation"}
        subtitle={activeRestaurant?.name ?? ""}
        logoUri={activeLogoUri}
        rightSlot={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isEn ? "Go back" : "Retour"}
            onPress={() => router.back()}
            style={styles.backBtn}
          >
            <Ionicons name="arrow-back" size={20} color={tokens.brandGold} />
          </Pressable>
        }
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          ref={scrollRef}
          style={styles.body}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <OfflineBanner timeZone={timeZone} />
          {errorText ? (
            <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
              {errorText}
            </Text>
          ) : null}
          {feedbackText ? (
            <Text accessibilityLiveRegion="polite" style={styles.successBox}>
              {feedbackText}
            </Text>
          ) : null}

          {loading && !reservation ? (
            <View style={styles.loaderBox}>
              <ActivityIndicator size="large" color={tokens.brandPrimary} />
            </View>
          ) : reservation && meta ? (
            <>
              <View style={styles.card}>
                <View style={styles.headerRow}>
                  <View style={styles.flex}>
                    <Text style={styles.customerName}>{reservation.customer.name}</Text>
                    <Text style={styles.subInfo}>
                      {formatLocalDate(new Date(reservation.startsAt), timeZone)} ·{" "}
                      {formatLocalTime(reservation.startsAt, timeZone)}–
                      {formatLocalTime(reservation.endsAt, timeZone)}
                    </Text>
                  </View>
                  <StatusBadge
                    label={meta.label}
                    color={meta.color}
                    bgColor={meta.bgColor}
                    borderColor={meta.borderColor}
                  />
                </View>

                <View style={styles.infoGrid}>
                  <Text style={styles.infoLine}>
                    <Text style={styles.infoKey}>{isEn ? "Guests: " : "Couverts : "}</Text>
                    {isEn
                      ? `${reservation.partySize} guest${reservation.partySize > 1 ? "s" : ""}`
                      : `${reservation.partySize} personne(s)`}
                  </Text>
                  <Text style={styles.infoLine}>
                    <Text style={styles.infoKey}>{isEn ? "Service: " : "Service : "}</Text>
                    {reservation.serviceName}
                  </Text>
                  <Text style={styles.infoLine}>
                    <Text style={styles.infoKey}>{isEn ? "Tables: " : "Tables : "}</Text>
                    {reservation.tableLabels.length > 0
                      ? `${reservation.tableLabels.join(" + ")} (${reservation.zoneNames?.join(", ") ?? ""})`
                      : isEn
                        ? "No table assigned"
                        : "Aucune table affectée"}
                  </Text>
                  {reservation.customer.phone ? (
                    <Text style={styles.infoLine}>
                      <Text style={styles.infoKey}>{isEn ? "Phone: " : "Téléphone : "}</Text>
                      {reservation.customer.phone}
                    </Text>
                  ) : null}
                  {reservation.customer.email ? (
                    <Text style={styles.infoLine}>
                      <Text style={styles.infoKey}>{isEn ? "Email: " : "E-mail : "}</Text>
                      {reservation.customer.email}
                    </Text>
                  ) : null}
                  {reservation.notes ? (
                    <Text style={styles.infoLine}>
                      <Text style={styles.infoKey}>{isEn ? "Notes: " : "Notes : "}</Text>
                      {reservation.notes}
                    </Text>
                  ) : null}
                  {reservation.cancelReason ? (
                    <Text style={styles.infoLine}>
                      <Text style={styles.infoKey}>{isEn ? "Reason: " : "Motif : "}</Text>
                      {reservation.cancelReason}
                    </Text>
                  ) : null}
                </View>
              </View>

              {actions.length > 0 || allowReschedule ? (
                <View style={styles.card}>
                  <Text style={styles.sectionTitle}>
                    {isEn ? "Service actions" : "Actions service"}
                  </Text>
                  <View style={styles.actionsGrid}>
                    {actions.map((act) => {
                      const isBusy = busyAction === act.action;
                      const btnStyle =
                        act.tone === "primary"
                          ? styles.btnPrimary
                          : act.tone === "danger"
                            ? styles.btnDanger
                            : styles.btnSecondary;
                      const txtStyle =
                        act.tone === "primary"
                          ? styles.btnPrimaryText
                          : act.tone === "danger"
                            ? styles.btnDangerText
                            : styles.btnSecondaryText;
                      return (
                        <Pressable
                          key={act.action}
                          accessibilityRole="button"
                          accessibilityState={{ disabled: Boolean(busyAction), busy: isBusy }}
                          disabled={Boolean(busyAction)}
                          onPress={() => {
                            if (
                              act.requiresReason &&
                              (act.action === "reject" || act.action === "cancel")
                            ) {
                              setReasonAction(act.action);
                              setReasonText("");
                            } else {
                              confirmAction(act.action);
                            }
                          }}
                          style={[styles.actionBtn, btnStyle]}
                        >
                          <Text style={txtStyle}>{isBusy ? "..." : act.label}</Text>
                        </Pressable>
                      );
                    })}

                    {allowReschedule ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: showReschedule, disabled: Boolean(busyAction) }}
                        disabled={Boolean(busyAction)}
                        onPress={() => setShowReschedule((prev) => !prev)}
                        style={[styles.actionBtn, styles.btnSecondary]}
                      >
                        <Text style={styles.btnSecondaryText}>
                          {showReschedule
                            ? isEn
                              ? "Close reschedule"
                              : "Fermer replanification"
                            : isEn
                              ? "Move / Reschedule"
                              : "Déplacer / Replanifier"}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>

                  {reasonAction ? (
                    <View style={styles.reasonBox}>
                      <Text style={styles.reasonTitle}>
                        {reasonAction === "reject"
                          ? isEn
                            ? "Decline reason *"
                            : "Motif du refus *"
                          : isEn
                            ? "Cancellation reason *"
                            : "Motif d'annulation *"}
                      </Text>
                      <TextInput
                        style={styles.input}
                        value={reasonText}
                        onChangeText={setReasonText}
                        placeholder={
                          isEn
                            ? "E.g. guest request, table unavailable..."
                            : "Ex. demande client, table indisponible..."
                        }
                        placeholderTextColor={tokens.textMuted}
                        returnKeyType="done"
                        onSubmitEditing={() => void executeAction(reasonAction, reasonText)}
                      />
                      <View style={styles.reasonRow}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setReasonAction(null)}
                          style={[styles.actionBtn, styles.btnSecondary]}
                        >
                          <Text style={styles.btnSecondaryText}>
                            {isEn ? "Cancel" : "Annuler"}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ disabled: Boolean(busyAction) }}
                          disabled={Boolean(busyAction)}
                          onPress={() => void executeAction(reasonAction, reasonText)}
                          style={[styles.actionBtn, styles.btnDanger]}
                        >
                          <Text style={styles.btnDangerText}>
                            {isEn ? "Confirm" : "Confirmer"}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}

              {showReschedule ? (
                <View style={styles.card}>
                  <Text style={styles.sectionTitle}>
                    {isEn ? "Atomic reschedule" : "Replanification atomique"}
                  </Text>
                  <DateBar
                    date={rescheduleDate}
                    todayDate={todayDate}
                    onChangeDate={setRescheduleDate}
                  />

                  {loadingSlots ? (
                    <ActivityIndicator color={tokens.brandPrimary} />
                  ) : slots.length === 0 ? (
                    <Text style={styles.emptySlots}>
                      {isEn
                        ? `No time slot available for ${reservation.partySize} guests on this date.`
                        : `Aucun créneau disponible pour ${reservation.partySize} couverts ce jour.`}
                    </Text>
                  ) : (
                    <View style={styles.slotsWrap}>
                      {slots.map((sl) => {
                        const active = selectedSlotIso === sl.startsAt;
                        return (
                          <Pressable
                            key={sl.startsAt}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            onPress={() => setSelectedSlotIso(sl.startsAt)}
                            style={[styles.slotChip, active ? styles.slotChipActive : null]}
                          >
                            <Text
                              style={[styles.slotText, active ? styles.slotTextActive : null]}
                            >
                              {formatLocalTime(sl.startsAt, timeZone)} · {sl.serviceName}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  )}

                  <TextInput
                    style={styles.input}
                    value={rescheduleReason}
                    onChangeText={setRescheduleReason}
                    placeholder={
                      isEn ? "Reschedule reason (optional)" : "Motif du report (optionnel)"
                    }
                    placeholderTextColor={tokens.textMuted}
                  />

                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{
                      disabled: !selectedSlotIso || Boolean(busyAction),
                      busy: busyAction === "reschedule",
                    }}
                    disabled={!selectedSlotIso || Boolean(busyAction)}
                    onPress={() => void executeReschedule()}
                    style={[
                      styles.confirmReschedBtn,
                      !selectedSlotIso ? styles.disabledBtn : null,
                    ]}
                  >
                    <Text style={styles.btnPrimaryText}>
                      {busyAction === "reschedule"
                        ? isEn
                          ? "Rescheduling..."
                          : "Replanification..."
                        : isEn
                          ? "Confirm new time"
                          : "Valider le nouvel horaire"}
                    </Text>
                  </Pressable>
                </View>
              ) : null}

              {deposit && depositMeta ? (
                <View style={styles.card}>
                  <View style={styles.headerRow}>
                    <View style={styles.flex}>
                      <Text style={styles.sectionTitle}>
                        {isEn
                          ? "Deposit & Bank Card Hold"
                          : "Acompte & Empreinte Carte CB"}
                      </Text>
                      <Text style={styles.customerName}>
                        {formatXofMobile(deposit.amountXof, locale)}
                      </Text>
                      <Text style={styles.eventMeta}>
                        {deposit.depositReference} ·{" "}
                        {formatDepositMethodLabel(deposit.paymentMethod, locale)}
                      </Text>
                    </View>
                    <StatusBadge
                      label={depositMeta.label}
                      color={depositMeta.color}
                      bgColor={depositMeta.bgColor}
                      borderColor={depositMeta.borderColor}
                    />
                  </View>

                  {allowManageDeposit ? (
                    <View style={styles.actionsGrid}>
                      {deposit.state === "authorized_hold" ? (
                        <>
                          <Pressable
                            accessibilityRole="button"
                            disabled={Boolean(busyAction)}
                            onPress={() => handleDepositAction("capture_hold")}
                            style={[styles.actionBtn, styles.btnDanger]}
                          >
                            <Text style={styles.btnDangerText}>
                              {isEn ? "Capture No-Show" : "Capturer No-Show"}
                            </Text>
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            disabled={Boolean(busyAction)}
                            onPress={() => handleDepositAction("release_hold")}
                            style={[styles.actionBtn, styles.btnSecondary]}
                          >
                            <Text style={styles.btnSecondaryText}>
                              {isEn ? "Release Hold" : "Libérer empreinte"}
                            </Text>
                          </Pressable>
                        </>
                      ) : null}

                      {deposit.state === "pending" ? (
                        <>
                          <Pressable
                            accessibilityRole="button"
                            disabled={Boolean(busyAction)}
                            onPress={() => handleDepositAction("mark_paid")}
                            style={[styles.actionBtn, styles.btnPrimary]}
                          >
                            <Text style={styles.btnPrimaryText}>
                              {isEn ? "Mark Paid" : "Marquer payé"}
                            </Text>
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            disabled={Boolean(busyAction)}
                            onPress={() => handleDepositAction("waive")}
                            style={[styles.actionBtn, styles.btnSecondary]}
                          >
                            <Text style={styles.btnSecondaryText}>
                              {isEn ? "Waive" : "Exonérer"}
                            </Text>
                          </Pressable>
                        </>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ) : null}

              {allowPosBill &&
              (reservation.state === "seated" ||
                reservation.state === "checked_in" ||
                reservation.state === "completed") ? (
                <View style={styles.card}>
                  <Text style={styles.sectionTitle}>
                    {isEn
                      ? "POS Bill & Guest Spend (FCFA)"
                      : "Addition Caisse & Ticket Moyen CRM (FCFA)"}
                  </Text>
                  <TextInput
                    style={styles.input}
                    value={posAmountText}
                    onChangeText={setPosAmountText}
                    keyboardType="number-pad"
                    returnKeyType="done"
                    onSubmitEditing={() => void handleRecordPosBill()}
                    placeholder={
                      isEn ? "Bill amount in FCFA (e.g. 55000)" : "Montant addition FCFA (ex. 55000)"
                    }
                    placeholderTextColor={tokens.textMuted}
                  />
                  <View style={styles.slotsWrap}>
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
                        accessibilityState={{ selected: posChannel === ch.id }}
                        onPress={() => setPosChannel(ch.id)}
                        style={[
                          styles.slotChip,
                          posChannel === ch.id ? styles.slotChipActive : null,
                        ]}
                      >
                        <Text
                          style={[
                            styles.slotText,
                            posChannel === ch.id ? styles.slotTextActive : null,
                          ]}
                        >
                          {ch.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{
                      disabled: Boolean(busyAction) || !posAmountText.trim(),
                      busy: busyAction === "pos-bill",
                    }}
                    disabled={Boolean(busyAction) || !posAmountText.trim()}
                    onPress={() => void handleRecordPosBill()}
                    style={[
                      styles.confirmReschedBtn,
                      !posAmountText.trim() ? styles.disabledBtn : null,
                    ]}
                  >
                    <Text style={styles.btnPrimaryText}>
                      {busyAction === "pos-bill"
                        ? "..."
                        : isEn
                          ? "Save Bill & Complete Visit ✓"
                          : "Enregistrer l'addition & Clôturer ✓"}
                    </Text>
                  </Pressable>
                </View>
              ) : null}

              <View style={styles.card}>
                <Text style={styles.sectionTitle}>
                  {isEn ? "History" : "Historique"} ({detail?.events.length ?? 0})
                </Text>
                {(detail?.events ?? []).map((ev) => {
                  const { title, actorLabel } = formatReservationEventLabel(
                    ev.eventType,
                    ev.fromState,
                    ev.toState,
                    ev.actorKind,
                    locale,
                  );
                  return (
                    <View key={ev.id} style={styles.eventRow}>
                      <Text style={styles.eventTitle}>{title}</Text>
                      <Text style={styles.eventMeta}>
                        {actorLabel} · {formatLocalDate(new Date(ev.occurredAt), timeZone)}{" "}
                        {formatLocalTime(ev.occurredAt, timeZone)}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function createStyles(tokens: RosMobilePalette) {
  return StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: tokens.shellBg,
    },
    flex: {
      flex: 1,
    },
    body: {
      flex: 1,
      backgroundColor: tokens.bg,
      borderTopLeftRadius: ROS_RADIUS.xl,
      borderTopRightRadius: ROS_RADIUS.xl,
    },
    content: {
      padding: ROS_SPACING.lg,
      gap: ROS_SPACING.md,
      paddingBottom: 36,
    },
    backBtn: {
      width: 44,
      height: 44,
      borderRadius: ROS_RADIUS.pill,
      backgroundColor: tokens.shellSurface,
      alignItems: "center",
      justifyContent: "center",
    },
    loaderBox: {
      paddingVertical: 48,
      alignItems: "center",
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
    card: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.lg,
      gap: ROS_SPACING.sm,
    },
    headerRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "flex-start",
      gap: ROS_SPACING.sm,
    },
    customerName: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 20,
      color: tokens.ink,
    },
    subInfo: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.brandPrimary,
      marginTop: 2,
    },
    infoGrid: {
      gap: 6,
      paddingTop: ROS_SPACING.xs,
      borderTopWidth: 1,
      borderTopColor: tokens.borderSubtle,
    },
    infoLine: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 14,
      color: tokens.ink,
      lineHeight: 20,
    },
    infoKey: {
      fontFamily: ROS_FONTS.bold,
      color: tokens.textMuted,
    },
    sectionTitle: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 13,
      color: tokens.textMuted,
      textTransform: "uppercase",
      letterSpacing: 0.4,
    },
    actionsGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: ROS_SPACING.sm,
    },
    actionBtn: {
      minHeight: 44,
      paddingHorizontal: ROS_SPACING.md,
      borderRadius: ROS_RADIUS.md,
      alignItems: "center",
      justifyContent: "center",
      minWidth: "46%",
      flex: 1,
    },
    btnPrimary: {
      backgroundColor: tokens.brandAccent,
    },
    btnPrimaryText: {
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onBrandAccent,
      fontSize: 13,
    },
    btnSecondary: {
      backgroundColor: tokens.surfaceSubtle,
      borderWidth: 1,
      borderColor: tokens.border,
    },
    btnSecondaryText: {
      fontFamily: ROS_FONTS.bold,
      color: tokens.ink,
      fontSize: 13,
    },
    btnDanger: {
      backgroundColor: tokens.danger,
    },
    btnDangerText: {
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onDanger,
      fontSize: 13,
    },
    reasonBox: {
      marginTop: ROS_SPACING.sm,
      paddingTop: ROS_SPACING.sm,
      borderTopWidth: 1,
      borderTopColor: tokens.borderSubtle,
      gap: ROS_SPACING.sm,
    },
    reasonTitle: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.ink,
    },
    reasonRow: {
      flexDirection: "row",
      gap: ROS_SPACING.sm,
    },
    input: {
      minHeight: 44,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.md,
      paddingHorizontal: ROS_SPACING.md,
      fontFamily: ROS_FONTS.regular,
      fontSize: 14,
      color: tokens.ink,
    },
    slotsWrap: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: ROS_SPACING.sm,
    },
    slotChip: {
      minHeight: 40,
      justifyContent: "center",
      paddingHorizontal: ROS_SPACING.md,
      paddingVertical: 9,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
    },
    slotChipActive: {
      backgroundColor: tokens.brandAccent,
      borderColor: tokens.brandAccent,
    },
    slotText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.ink,
    },
    slotTextActive: {
      color: tokens.onBrandAccent,
    },
    emptySlots: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 13,
      color: tokens.textMuted,
    },
    confirmReschedBtn: {
      minHeight: 46,
      borderRadius: ROS_RADIUS.md,
      backgroundColor: tokens.brandAccent,
      alignItems: "center",
      justifyContent: "center",
    },
    disabledBtn: {
      opacity: 0.45,
    },
    eventRow: {
      paddingVertical: 6,
      borderTopWidth: 1,
      borderTopColor: tokens.borderSubtle,
    },
    eventTitle: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.ink,
    },
    eventMeta: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 11,
      color: tokens.textMuted,
      marginTop: 2,
    },
  });
}
