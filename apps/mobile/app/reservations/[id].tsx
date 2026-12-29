import { Ionicons } from "@expo/vector-icons";
import type {
  PosPaymentChannelDto,
  ReservationDepositSummaryDto,
  StaffManageDepositBody,
} from "@ros/contracts";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { DateBar } from "../../src/components/DateBar";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import {
  ApiClientError,
  type AvailabilitySlotDto,
  type ReservationDetailResponseData,
} from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { formatXofMobile } from "../../src/lib/qr-code-parser";
import {
  canRescheduleReservation,
  formatLocalDate,
  formatLocalTime,
  getAvailableReservationActions,
  getReservationStateMeta,
  type ReservationActionId,
} from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING, type RosMobilePalette } from "../../src/theme/tokens";

export default function ReservationDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { api, activeRestaurant } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = React.useMemo(() => createStyles(tokens), [tokens]);

  const timeZone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayDate = formatLocalDate(new Date(), timeZone);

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

  // Acompte Mobile Money / Empreinte CB & Clôture d'addition POS (Vagues 2 & 5)
  const [deposit, setDeposit] = useState<ReservationDepositSummaryDto | null>(null);
  const [posAmountText, setPosAmountText] = useState("");
  const [posChannel, setPosChannel] = useState<PosPaymentChannelDto>("mobile_money");

  const loadDetail = useCallback(async () => {
    if (!activeRestaurant || !id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorText(null);
    try {
      const [res, depRes] = await Promise.all([
        api.getReservationDetail(activeRestaurant.id, String(id)),
        api
          .getReservationDeposit(activeRestaurant.id, String(id))
          .catch(() => ({ deposit: null })),
      ]);
      setDetail(res);
      setDeposit(depRes.deposit);
      setRescheduleDate(formatLocalDate(new Date(res.reservation.startsAt), timeZone));
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : "Impossible de charger la réservation.",
      );
    } finally {
      setLoading(false);
    }
  }, [api, activeRestaurant, id, timeZone]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const loadRescheduleAvailability = useCallback(async () => {
    if (!activeRestaurant || !detail || !showReschedule) return;
    setLoadingSlots(true);
    setSelectedSlotIso(null);
    try {
      const av = await api.getAvailability(activeRestaurant.id, {
        date: rescheduleDate,
        partySize: detail.reservation.partySize,
        excludeReservationId: detail.reservation.id,
      });
      setSlots(av.slots.filter((s) => s.available));
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : "Impossible de calculer les créneaux disponibles.",
      );
    } finally {
      setLoadingSlots(false);
    }
  }, [api, activeRestaurant, detail, showReschedule, rescheduleDate]);

  useEffect(() => {
    void loadRescheduleAvailability();
  }, [loadRescheduleAvailability]);

  async function executeAction(action: ReservationActionId, reason?: string) {
    if (!activeRestaurant || !detail) return;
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
      setFeedbackText(isEn ? "Status updated." : "Statut mis à jour.");
      await loadDetail();
    } catch (err) {
      setErrorText(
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

  async function handleDepositAction(action: StaffManageDepositBody["action"]) {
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
      setFeedbackText(
        isEn ? "Deposit / card hold updated ✓" : "Acompte / empreinte CB mis à jour ✓",
      );
      await loadDetail();
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "Action sur l'acompte impossible.",
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRecordPosBill() {
    if (!activeRestaurant || !detail) return;
    const parsed = Number.parseInt(posAmountText.replace(/\s+/g, ""), 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setErrorText(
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
      setFeedbackText(
        isEn
          ? `Bill recorded (${formatXofMobile(parsed, locale)}) ✓`
          : `Addition enregistrée (${formatXofMobile(parsed, locale)}) ✓`,
      );
      await loadDetail();
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "Enregistrement addition impossible.",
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
      setFeedbackText(
        isEn ? "Booking rescheduled successfully." : "Réservation replanifiée avec succès.",
      );
      await loadDetail();
    } catch (err) {
      setErrorText(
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
  const actions = reservation
    ? getAvailableReservationActions(reservation.state, permissions, locale)
    : [];
  const allowReschedule = reservation
    ? canRescheduleReservation(reservation.state, permissions)
    : false;
  const meta = reservation ? getReservationStateMeta(reservation.state, tokens, locale) : null;

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={reservation ? reservation.publicReference : isEn ? "Booking detail" : "Détail réservation"}
        subtitle={activeRestaurant?.name ?? ""}
        rightSlot={
          <Pressable onPress={() => router.back()} style={styles.backBtn}>
            <Ionicons name="arrow-back" size={18} color={tokens.brandGold} />
            <Text style={styles.backText}>{isEn ? "Back" : "Retour"}</Text>
          </Pressable>
        }
      />

      <ScrollView style={styles.body} contentContainerStyle={styles.content}>
        {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}
        {feedbackText ? <Text style={styles.successBox}>{feedbackText}</Text> : null}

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
                        disabled={Boolean(busyAction)}
                        onPress={() => {
                          if (act.requiresReason && (act.action === "reject" || act.action === "cancel")) {
                            setReasonAction(act.action);
                            setReasonText("");
                          } else {
                            void executeAction(act.action);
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
                          ? "Decline reason"
                          : "Motif du refus"
                        : isEn
                          ? "Cancellation reason"
                          : "Motif d'annulation"}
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
                    />
                    <View style={styles.reasonRow}>
                      <Pressable
                        onPress={() => setReasonAction(null)}
                        style={[styles.actionBtn, styles.btnSecondary]}
                      >
                        <Text style={styles.btnSecondaryText}>
                          {isEn ? "Cancel" : "Annuler"}
                        </Text>
                      </Pressable>
                      <Pressable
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

            {deposit ? (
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
                      {deposit.depositReference} · {deposit.paymentMethod.toUpperCase()}
                    </Text>
                  </View>
                  <StatusBadge
                    label={deposit.state.toUpperCase()}
                    color={
                      deposit.state === "paid" || deposit.state === "authorized_hold"
                        ? tokens.success
                        : tokens.pending
                    }
                    bgColor={
                      deposit.state === "paid" || deposit.state === "authorized_hold"
                        ? tokens.successBg
                        : tokens.pendingBg
                    }
                    borderColor={
                      deposit.state === "paid" || deposit.state === "authorized_hold"
                        ? tokens.successBorder
                        : tokens.pendingBorder
                    }
                  />
                </View>

                <View style={styles.actionsGrid}>
                  {deposit.state === "authorized_hold" ? (
                    <>
                      <Pressable
                        disabled={Boolean(busyAction)}
                        onPress={() => void handleDepositAction("capture_hold")}
                        style={[styles.actionBtn, styles.btnDanger]}
                      >
                        <Text style={styles.btnDangerText}>
                          {isEn ? "Capture No-Show" : "Capturer No-Show"}
                        </Text>
                      </Pressable>
                      <Pressable
                        disabled={Boolean(busyAction)}
                        onPress={() => void handleDepositAction("release_hold")}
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
                        disabled={Boolean(busyAction)}
                        onPress={() => void handleDepositAction("mark_paid")}
                        style={[styles.actionBtn, styles.btnPrimary]}
                      >
                        <Text style={styles.btnPrimaryText}>
                          {isEn ? "Mark Paid" : "Marquer payé"}
                        </Text>
                      </Pressable>
                      <Pressable
                        disabled={Boolean(busyAction)}
                        onPress={() => void handleDepositAction("waive")}
                        style={[styles.actionBtn, styles.btnSecondary]}
                      >
                        <Text style={styles.btnSecondaryText}>
                          {isEn ? "Waive" : "Exonérer"}
                        </Text>
                      </Pressable>
                    </>
                  ) : null}
                </View>
              </View>
            ) : null}

            {detail?.reservation &&
            (detail.reservation.state === "seated" ||
              detail.reservation.state === "checked_in" ||
              detail.reservation.state === "completed") ? (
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
              {(detail?.events ?? []).map((ev) => (
                <View key={ev.id} style={styles.eventRow}>
                  <Text style={styles.eventTitle}>
                    {ev.eventType} ({ev.fromState ?? "init"} → {ev.toState})
                  </Text>
                  <Text style={styles.eventMeta}>
                    {ev.actorKind} · {formatLocalDate(new Date(ev.occurredAt), timeZone)}{" "}
                    {formatLocalTime(ev.occurredAt, timeZone)}
                  </Text>
                </View>
              ))}
            </View>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function createStyles(tokens: RosMobilePalette) {
  return StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: tokens.shellBg,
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
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: ROS_RADIUS.pill,
      backgroundColor: tokens.shellSurface,
    },
    backText: {
      color: tokens.brandGold,
      fontSize: 13,
      fontWeight: "700",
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
      fontSize: 13,
      fontWeight: "600",
    },
    successBox: {
      backgroundColor: tokens.successBg,
      borderColor: tokens.successBorder,
      borderWidth: 1,
      color: tokens.success,
      padding: ROS_SPACING.md,
      borderRadius: ROS_RADIUS.md,
      fontSize: 13,
      fontWeight: "700",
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
    flex: {
      flex: 1,
    },
    customerName: {
      fontSize: 20,
      fontWeight: "800",
      color: tokens.ink,
    },
    subInfo: {
      fontSize: 13,
      fontWeight: "700",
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
      fontSize: 14,
      color: tokens.ink,
      lineHeight: 20,
    },
    infoKey: {
      fontWeight: "700",
      color: tokens.textMuted,
    },
    sectionTitle: {
      fontSize: 13,
      fontWeight: "800",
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
      color: "#111111",
      fontSize: 13,
      fontWeight: "800",
    },
    btnSecondary: {
      backgroundColor: tokens.surfaceSubtle,
      borderWidth: 1,
      borderColor: tokens.border,
    },
    btnSecondaryText: {
      color: tokens.ink,
      fontSize: 13,
      fontWeight: "700",
    },
    btnDanger: {
      backgroundColor: tokens.danger,
    },
    btnDangerText: {
      color: tokens.onDanger,
      fontSize: 13,
      fontWeight: "800",
    },
    reasonBox: {
      marginTop: ROS_SPACING.sm,
      paddingTop: ROS_SPACING.sm,
      borderTopWidth: 1,
      borderTopColor: tokens.borderSubtle,
      gap: ROS_SPACING.sm,
    },
    reasonTitle: {
      fontSize: 13,
      fontWeight: "700",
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
      fontSize: 14,
      color: tokens.ink,
    },
    slotsWrap: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: ROS_SPACING.sm,
    },
    slotChip: {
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
      fontSize: 12,
      fontWeight: "700",
      color: tokens.ink,
    },
    slotTextActive: {
      color: "#111111",
    },
    emptySlots: {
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
      fontSize: 13,
      fontWeight: "700",
      color: tokens.ink,
    },
    eventMeta: {
      fontSize: 11,
      color: tokens.textMuted,
      marginTop: 2,
    },
  });
}
