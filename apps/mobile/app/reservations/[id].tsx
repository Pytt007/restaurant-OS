import { Ionicons } from "@expo/vector-icons";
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
import {
  RESERVATION_STATE_META,
  canRescheduleReservation,
  formatLocalDate,
  formatLocalTime,
  getAvailableReservationActions,
  type ReservationActionId,
} from "../../src/lib/reservation-helpers";
import { ROS_RADIUS, ROS_SPACING, ROS_TOKENS } from "../../src/theme/tokens";

export default function ReservationDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { api, activeRestaurant } = useAuth();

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

  const loadDetail = useCallback(async () => {
    if (!activeRestaurant || !id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorText(null);
    try {
      const res = await api.getReservationDetail(activeRestaurant.id, String(id));
      setDetail(res);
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
      setFeedbackText("Statut mis à jour.");
      await loadDetail();
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : "Impossible d'exécuter cette transition.",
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
      setFeedbackText("Réservation replanifiée avec succès.");
      await loadDetail();
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : "Impossible de replanifier la réservation.",
      );
    } finally {
      setBusyAction(null);
    }
  }

  const reservation = detail?.reservation ?? null;
  const permissions = activeRestaurant?.permissions ?? [];
  const actions = reservation
    ? getAvailableReservationActions(reservation.state, permissions)
    : [];
  const allowReschedule = reservation
    ? canRescheduleReservation(reservation.state, permissions)
    : false;
  const meta = reservation ? RESERVATION_STATE_META[reservation.state] : null;

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={reservation ? reservation.publicReference : "Détail réservation"}
        subtitle={activeRestaurant?.name ?? ""}
        rightSlot={
          <Pressable onPress={() => router.back()} style={styles.backBtn}>
            <Ionicons name="arrow-back" size={18} color={ROS_TOKENS.brandGold} />
            <Text style={styles.backText}>Retour</Text>
          </Pressable>
        }
      />

      <ScrollView style={styles.body} contentContainerStyle={styles.content}>
        {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}
        {feedbackText ? <Text style={styles.successBox}>{feedbackText}</Text> : null}

        {loading && !reservation ? (
          <View style={styles.loaderBox}>
            <ActivityIndicator size="large" color={ROS_TOKENS.brandPrimary} />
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
                  <Text style={styles.infoKey}>Couverts : </Text>
                  {reservation.partySize} personne(s)
                </Text>
                <Text style={styles.infoLine}>
                  <Text style={styles.infoKey}>Service : </Text>
                  {reservation.serviceName}
                </Text>
                <Text style={styles.infoLine}>
                  <Text style={styles.infoKey}>Tables : </Text>
                  {reservation.tableLabels.length > 0
                    ? `${reservation.tableLabels.join(" + ")} (${reservation.zoneNames?.join(", ") ?? ""})`
                    : "Aucune table affectée"}
                </Text>
                {reservation.customer.phone ? (
                  <Text style={styles.infoLine}>
                    <Text style={styles.infoKey}>Téléphone : </Text>
                    {reservation.customer.phone}
                  </Text>
                ) : null}
                {reservation.customer.email ? (
                  <Text style={styles.infoLine}>
                    <Text style={styles.infoKey}>E-mail : </Text>
                    {reservation.customer.email}
                  </Text>
                ) : null}
                {reservation.notes ? (
                  <Text style={styles.infoLine}>
                    <Text style={styles.infoKey}>Notes : </Text>
                    {reservation.notes}
                  </Text>
                ) : null}
                {reservation.cancelReason ? (
                  <Text style={styles.infoLine}>
                    <Text style={styles.infoKey}>Motif : </Text>
                    {reservation.cancelReason}
                  </Text>
                ) : null}
              </View>
            </View>

            {actions.length > 0 || allowReschedule ? (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Actions service</Text>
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
                        {showReschedule ? "Fermer replanification" : "Déplacer / Replanifier"}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>

                {reasonAction ? (
                  <View style={styles.reasonBox}>
                    <Text style={styles.reasonTitle}>
                      {reasonAction === "reject" ? "Motif du refus" : "Motif d'annulation"}
                    </Text>
                    <TextInput
                      style={styles.input}
                      value={reasonText}
                      onChangeText={setReasonText}
                      placeholder="Ex. demande client, table indisponible..."
                      placeholderTextColor={ROS_TOKENS.textMuted}
                    />
                    <View style={styles.reasonRow}>
                      <Pressable
                        onPress={() => setReasonAction(null)}
                        style={[styles.actionBtn, styles.btnSecondary]}
                      >
                        <Text style={styles.btnSecondaryText}>Annuler</Text>
                      </Pressable>
                      <Pressable
                        disabled={Boolean(busyAction)}
                        onPress={() => void executeAction(reasonAction, reasonText)}
                        style={[styles.actionBtn, styles.btnDanger]}
                      >
                        <Text style={styles.btnDangerText}>Confirmer</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}
              </View>
            ) : null}

            {showReschedule ? (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Replanification atomique</Text>
                <DateBar
                  date={rescheduleDate}
                  todayDate={todayDate}
                  onChangeDate={setRescheduleDate}
                />

                {loadingSlots ? (
                  <ActivityIndicator color={ROS_TOKENS.brandPrimary} />
                ) : slots.length === 0 ? (
                  <Text style={styles.emptySlots}>
                    Aucun créneau disponible pour {reservation.partySize} couverts ce jour.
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
                  placeholder="Motif du report (optionnel)"
                  placeholderTextColor={ROS_TOKENS.textMuted}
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
                      ? "Replanification..."
                      : "Valider le nouvel horaire"}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>
                Historique ({detail?.events.length ?? 0})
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

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: ROS_TOKENS.shellBg,
  },
  body: {
    flex: 1,
    backgroundColor: ROS_TOKENS.bg,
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
    backgroundColor: ROS_TOKENS.shellSurface,
  },
  backText: {
    color: ROS_TOKENS.brandGold,
    fontSize: 13,
    fontWeight: "700",
  },
  loaderBox: {
    paddingVertical: 48,
    alignItems: "center",
  },
  errorBox: {
    backgroundColor: ROS_TOKENS.dangerBg,
    borderColor: ROS_TOKENS.dangerBorder,
    borderWidth: 1,
    color: ROS_TOKENS.danger,
    padding: ROS_SPACING.md,
    borderRadius: ROS_RADIUS.md,
    fontSize: 13,
    fontWeight: "600",
  },
  successBox: {
    backgroundColor: ROS_TOKENS.successBg,
    borderColor: ROS_TOKENS.successBorder,
    borderWidth: 1,
    color: ROS_TOKENS.success,
    padding: ROS_SPACING.md,
    borderRadius: ROS_RADIUS.md,
    fontSize: 13,
    fontWeight: "700",
  },
  card: {
    backgroundColor: ROS_TOKENS.surface,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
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
    color: ROS_TOKENS.ink,
  },
  subInfo: {
    fontSize: 13,
    fontWeight: "700",
    color: ROS_TOKENS.brandPrimary,
    marginTop: 2,
  },
  infoGrid: {
    gap: 6,
    paddingTop: ROS_SPACING.xs,
    borderTopWidth: 1,
    borderTopColor: ROS_TOKENS.borderSubtle,
  },
  infoLine: {
    fontSize: 14,
    color: ROS_TOKENS.ink,
    lineHeight: 20,
  },
  infoKey: {
    fontWeight: "700",
    color: ROS_TOKENS.textMuted,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: ROS_TOKENS.textMuted,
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
    backgroundColor: ROS_TOKENS.shellBg,
  },
  btnPrimaryText: {
    color: ROS_TOKENS.brandGold,
    fontSize: 13,
    fontWeight: "800",
  },
  btnSecondary: {
    backgroundColor: ROS_TOKENS.surfaceSubtle,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
  },
  btnSecondaryText: {
    color: ROS_TOKENS.ink,
    fontSize: 13,
    fontWeight: "700",
  },
  btnDanger: {
    backgroundColor: ROS_TOKENS.danger,
  },
  btnDangerText: {
    color: ROS_TOKENS.onDanger,
    fontSize: 13,
    fontWeight: "800",
  },
  reasonBox: {
    marginTop: ROS_SPACING.sm,
    paddingTop: ROS_SPACING.sm,
    borderTopWidth: 1,
    borderTopColor: ROS_TOKENS.borderSubtle,
    gap: ROS_SPACING.sm,
  },
  reasonTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: ROS_TOKENS.ink,
  },
  reasonRow: {
    flexDirection: "row",
    gap: ROS_SPACING.sm,
  },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
    backgroundColor: ROS_TOKENS.surfaceSubtle,
    borderRadius: ROS_RADIUS.md,
    paddingHorizontal: ROS_SPACING.md,
    fontSize: 14,
    color: ROS_TOKENS.ink,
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
    borderColor: ROS_TOKENS.border,
    backgroundColor: ROS_TOKENS.surfaceSubtle,
  },
  slotChipActive: {
    backgroundColor: ROS_TOKENS.shellBg,
    borderColor: ROS_TOKENS.shellBg,
  },
  slotText: {
    fontSize: 12,
    fontWeight: "700",
    color: ROS_TOKENS.ink,
  },
  slotTextActive: {
    color: ROS_TOKENS.brandGold,
  },
  emptySlots: {
    fontSize: 13,
    color: ROS_TOKENS.textMuted,
  },
  confirmReschedBtn: {
    minHeight: 46,
    borderRadius: ROS_RADIUS.md,
    backgroundColor: ROS_TOKENS.shellBg,
    alignItems: "center",
    justifyContent: "center",
  },
  disabledBtn: {
    opacity: 0.45,
  },
  eventRow: {
    paddingVertical: 6,
    borderTopWidth: 1,
    borderTopColor: ROS_TOKENS.borderSubtle,
  },
  eventTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: ROS_TOKENS.ink,
  },
  eventMeta: {
    fontSize: 11,
    color: ROS_TOKENS.textMuted,
    marginTop: 2,
  },
});
