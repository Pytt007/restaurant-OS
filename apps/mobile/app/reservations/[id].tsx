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
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AppPressable } from "../../src/components/AppPressable";
import { DateBar } from "../../src/components/DateBar";
import { OfflineBanner } from "../../src/components/OfflineBanner";
import { RestaurantStatusBanner } from "../../src/components/RestaurantStatusBanner";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import {
  ApiClientError,
  type AvailabilitySlotDto,
  type ReservationDetailResponseData,
} from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { resolveRestaurantLogoUri } from "../../src/lib/config";
import { confirmAction } from "../../src/lib/confirm-action";
import { safeNavigateBack } from "../../src/lib/navigation";
import {
  formatXofMobile,
  parseStrictXofAmount,
} from "../../src/lib/qr-code-parser";
import {
  canClosePosBill,
  canEditReservationDetails,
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
import { useCurrentLocalDate } from "../../src/lib/use-current-local-date";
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
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isTablet = width >= 768;
  const { api, activeRestaurant, apiBaseUrl } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = React.useMemo(() => createStyles(tokens), [tokens]);
  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const timeZone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayDate = useCurrentLocalDate(timeZone);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const detailSeqRef = useRef(0);
  const slotsSeqRef = useRef(0);

  const [detail, setDetail] = useState<ReservationDetailResponseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [depositWarnText, setDepositWarnText] = useState<string | null>(null);
  const [feedbackText, setFeedbackText] = useState<string | null>(null);

  const [reasonAction, setReasonAction] = useState<"reject" | "cancel" | null>(null);
  const [reasonText, setReasonText] = useState("");

  // Édition rapide couverts & notes (`PATCH /reservations/{id}`)
  const [showEditDetails, setShowEditDetails] = useState(false);
  const [editPartySize, setEditPartySize] = useState(2);
  const [editNotes, setEditNotes] = useState("");

  // Panneau de replanification atomique
  const [showReschedule, setShowReschedule] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState(todayDate);
  const [slots, setSlots] = useState<AvailabilitySlotDto[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlotIso, setSelectedSlotIso] = useState<string | null>(null);
  const [rescheduleReason, setRescheduleReason] = useState("");

  // Acompte & Addition POS (protection anti-doublon sur réservation terminée)
  const [deposit, setDeposit] = useState<ReservationDepositSummaryDto | null>(null);
  const [posAmountText, setPosAmountText] = useState("");
  const [posChannel, setPosChannel] = useState<PosPaymentChannelDto>("mobile_money");
  const [recordedBillXof, setRecordedBillXof] = useState<number | null>(null);
  const [unlockCompletedPosForm, setUnlockCompletedPosForm] = useState(false);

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
    setDepositWarnText(null);
    try {
      const [res, depSettled] = await Promise.all([
        api.getReservationDetail(activeRestaurant.id, String(id)),
        api
          .getReservationDeposit(activeRestaurant.id, String(id))
          .then((d) => ({ ok: true as const, deposit: d.deposit }))
          .catch((err) => ({ ok: false as const, err })),
      ]);
      if (seq !== detailSeqRef.current) return;
      setDetail(res);
      setEditPartySize(res.reservation.partySize);
      setEditNotes(res.reservation.notes ?? "");
      if (depSettled.ok) {
        setDeposit(depSettled.deposit);
      } else {
        setDeposit(null);
        // N'affiche un avertissement que si l'erreur n'est pas un simple 404 sans acompte
        const status =
          depSettled.err instanceof ApiClientError ? depSettled.err.status : 0;
        if (status !== 404) {
          setDepositWarnText(
            isEn
              ? "Deposit status temporarily unavailable."
              : "État de l'acompte temporairement indisponible.",
          );
        }
      }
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

  function handleSelectAction(action: ReservationActionId) {
    if (action === "no-show") {
      confirmAction({
        title: isEn ? "Mark as No-show?" : "Marquer No-show ?",
        message: isEn
          ? "This releases the table and records a no-show on the guest profile."
          : "Cette action libère la table et enregistre une absence sur la fiche client.",
        cancelLabel: isEn ? "Cancel" : "Annuler",
        confirmLabel: isEn ? "Confirm No-show" : "Confirmer No-show",
        destructive: true,
        onConfirm: () => void executeAction("no-show"),
      });
      return;
    }
    void executeAction(action);
  }

  async function handleSaveEditedDetails() {
    if (!activeRestaurant || !detail) return;
    setBusyAction("edit-details");
    setErrorText(null);
    setFeedbackText(null);
    try {
      await api.updateReservation(activeRestaurant.id, detail.reservation.id, {
        expectedVersion: detail.reservation.version,
        partySize: editPartySize,
        notes: editNotes.trim().length > 0 ? editNotes.trim() : null,
      });
      setShowEditDetails(false);
      showSuccess(
        isEn ? "Booking details updated ✓" : "Couverts et notes mis à jour ✓",
      );
      await loadDetail();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        await loadDetail();
      }
      showError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to update booking."
            : "Modification impossible.",
      );
    } finally {
      setBusyAction(null);
    }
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
      confirmAction({
        title: isEn ? "Capture No-Show Fee?" : "Capturer la pénalité No-Show ?",
        message: isEn
          ? "The held bank card amount will be charged to the guest."
          : "Le montant de l'empreinte bancaire sera prélevé sur la carte du client.",
        cancelLabel: isEn ? "Cancel" : "Annuler",
        confirmLabel: isEn ? "Capture" : "Capturer",
        destructive: true,
        onConfirm: () => void executeDepositAction("capture_hold"),
      });
      return;
    }
    if (action === "waive") {
      confirmAction({
        title: isEn ? "Waive Deposit?" : "Exonérer cet acompte ?",
        message: isEn
          ? "The guest will no longer be required to pay this deposit."
          : "Le client ne sera plus tenu de régler cet acompte.",
        cancelLabel: isEn ? "Cancel" : "Annuler",
        confirmLabel: isEn ? "Waive" : "Exonérer",
        destructive: true,
        onConfirm: () => void executeDepositAction("waive"),
      });
      return;
    }
    if (action === "mark_refunded") {
      confirmAction({
        title: isEn ? "Mark Deposit Refunded?" : "Marquer l'acompte remboursé ?",
        message: isEn
          ? "Confirm that the guest has been refunded for this deposit."
          : "Confirmez que cet acompte a bien été remboursé au client.",
        cancelLabel: isEn ? "Cancel" : "Annuler",
        confirmLabel: isEn ? "Mark refunded" : "Confirmer remboursement",
        destructive: true,
        onConfirm: () => void executeDepositAction("mark_refunded"),
      });
      return;
    }
    void executeDepositAction(action);
  }

  async function executeRecordPosBill(parsed: number) {
    if (!activeRestaurant || !detail) return;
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
      setRecordedBillXof(parsed);
      setUnlockCompletedPosForm(false);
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

  function handleRecordPosBill() {
    if (!activeRestaurant || !detail) return;
    const parsed = parseStrictXofAmount(posAmountText);
    if (parsed === null) {
      showError(
        isEn
          ? "Enter a valid whole FCFA amount (e.g. 55000 or 55,000)."
          : "Saisissez un montant entier FCFA valide (ex. 55000 ou 55 000).",
      );
      return;
    }

    const isAlreadyCompleted = detail.reservation.state === "completed";
    if (isAlreadyCompleted || parsed === 0) {
      confirmAction({
        title: isAlreadyCompleted
          ? isEn
            ? "Add bill on completed visit?"
            : "Ajouter une addition sur visite déjà terminée ?"
          : isEn
            ? "Record 0 FCFA bill?"
            : "Enregistrer une addition à 0 FCFA ?",
        message: isAlreadyCompleted
          ? isEn
            ? `This visit is already completed. Confirm recording ${formatXofMobile(parsed, locale)} in POS revenue (avoid duplicate entry)?`
            : `Cette visite est déjà clôturée. Confirmez-vous l'ajout de ${formatXofMobile(parsed, locale)} au chiffre d'affaires (évitez toute double saisie) ?`
          : isEn
            ? "Confirm closing with 0 FCFA?"
            : "Confirmez-vous une addition à 0 FCFA ?",
        cancelLabel: isEn ? "Cancel" : "Annuler",
        confirmLabel: isEn ? "Confirm" : "Confirmer",
        onConfirm: () => void executeRecordPosBill(parsed),
      });
      return;
    }

    void executeRecordPosBill(parsed);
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
  const allowEditDetails = reservation
    ? canEditReservationDetails(reservation.state, permissions, isPrimaryOwner)
    : false;
  const allowManageDeposit = canManageDeposit(permissions, isPrimaryOwner);
  const allowPosBill = canClosePosBill(permissions, isPrimaryOwner);
  const meta = reservation ? getReservationStateMeta(reservation.state, tokens, locale) : null;
  const depositMeta = deposit ? getDepositStateMeta(deposit.state, tokens, locale) : null;
  const isCompletedVisit = reservation?.state === "completed";

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={reservation ? reservation.publicReference : isEn ? "Booking detail" : "Détail réservation"}
        subtitle={activeRestaurant?.name ?? ""}
        logoUri={activeLogoUri}
        rightSlot={
          <AppPressable
            accessibilityRole="button"
            accessibilityLabel={isEn ? "Go back" : "Retour"}
            onPress={() => safeNavigateBack(router)}
            style={styles.backBtn}
          >
            <Ionicons name="arrow-back" size={20} color={tokens.brandGold} />
          </AppPressable>
        }
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={Platform.OS === "ios" ? 88 : 0}
      >
        <ScrollView
          ref={scrollRef}
          style={styles.body}
          contentContainerStyle={[
            styles.content,
            { paddingBottom: Math.max(insets.bottom, 16) + 28 },
            isTablet ? styles.tabletMax : null,
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <OfflineBanner timeZone={timeZone} />
          <RestaurantStatusBanner />
          {errorText ? (
            <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
              {errorText}
            </Text>
          ) : null}
          {depositWarnText ? (
            <Text accessibilityLiveRegion="polite" style={styles.warnBox}>
              {depositWarnText}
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
                    <View style={styles.contactRow}>
                      <Text style={styles.infoLine}>
                        <Text style={styles.infoKey}>{isEn ? "Phone: " : "Téléphone : "}</Text>
                        {reservation.customer.phone}
                      </Text>
                      <AppPressable
                        accessibilityRole="button"
                        accessibilityLabel={
                          isEn
                            ? `Call ${reservation.customer.name}`
                            : `Appeler ${reservation.customer.name}`
                        }
                        onPress={() =>
                          void Linking.openURL(`tel:${reservation.customer.phone}`)
                        }
                        style={styles.contactPill}
                      >
                        <Ionicons name="call-outline" size={14} color={tokens.brandPrimary} />
                        <Text style={styles.contactPillText}>
                          {isEn ? "Call" : "Appeler"}
                        </Text>
                      </AppPressable>
                    </View>
                  ) : null}
                  {reservation.customer.email ? (
                    <View style={styles.contactRow}>
                      <Text style={[styles.infoLine, styles.flex]} numberOfLines={1}>
                        <Text style={styles.infoKey}>{isEn ? "Email: " : "E-mail : "}</Text>
                        {reservation.customer.email}
                      </Text>
                      <AppPressable
                        accessibilityRole="button"
                        accessibilityLabel={
                          isEn
                            ? `Email ${reservation.customer.name}`
                            : `Envoyer un e-mail à ${reservation.customer.name}`
                        }
                        onPress={() =>
                          void Linking.openURL(`mailto:${reservation.customer.email}`)
                        }
                        style={styles.contactPill}
                      >
                        <Ionicons name="mail-outline" size={14} color={tokens.brandPrimary} />
                      </AppPressable>
                    </View>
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

              {actions.length > 0 || allowReschedule || allowEditDetails ? (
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
                        <AppPressable
                          key={act.action}
                          accessibilityRole="button"
                          accessibilityState={{ disabled: Boolean(busyAction), busy: isBusy }}
                          disabled={Boolean(busyAction)}
                          onPress={() => {
                            if (
                              act.requiresReason &&
                              (act.action === "reject" || act.action === "cancel")
                            ) {
                              setShowReschedule(false);
                              setShowEditDetails(false);
                              setReasonAction(act.action);
                              setReasonText("");
                            } else {
                              handleSelectAction(act.action);
                            }
                          }}
                          style={[styles.actionBtn, btnStyle]}
                        >
                          <Text style={txtStyle}>{isBusy ? "..." : act.label}</Text>
                        </AppPressable>
                      );
                    })}

                    {allowEditDetails ? (
                      <AppPressable
                        accessibilityRole="button"
                        accessibilityState={{
                          expanded: showEditDetails,
                          disabled: Boolean(busyAction),
                        }}
                        disabled={Boolean(busyAction)}
                        onPress={() => {
                          setReasonAction(null);
                          setShowReschedule(false);
                          setShowEditDetails((prev) => !prev);
                        }}
                        style={[styles.actionBtn, styles.btnSecondary]}
                      >
                        <Text style={styles.btnSecondaryText}>
                          {showEditDetails
                            ? isEn
                              ? "Close edit"
                              : "Fermer édition"
                            : isEn
                              ? "Edit guests / notes"
                              : "Couverts / Notes"}
                        </Text>
                      </AppPressable>
                    ) : null}

                    {allowReschedule ? (
                      <AppPressable
                        accessibilityRole="button"
                        accessibilityState={{
                          expanded: showReschedule,
                          disabled: Boolean(busyAction),
                        }}
                        disabled={Boolean(busyAction)}
                        onPress={() => {
                          setReasonAction(null);
                          setShowEditDetails(false);
                          setShowReschedule((prev) => !prev);
                        }}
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
                      </AppPressable>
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
                        accessibilityLabel={
                          isEn ? "Cancellation or decline reason" : "Motif du refus ou de l'annulation"
                        }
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
                        <AppPressable
                          accessibilityRole="button"
                          onPress={() => setReasonAction(null)}
                          style={[styles.actionBtn, styles.btnSecondary]}
                        >
                          <Text style={styles.btnSecondaryText}>
                            {isEn ? "Cancel" : "Annuler"}
                          </Text>
                        </AppPressable>
                        <AppPressable
                          accessibilityRole="button"
                          accessibilityState={{ disabled: Boolean(busyAction) }}
                          disabled={Boolean(busyAction)}
                          onPress={() => void executeAction(reasonAction, reasonText)}
                          style={[styles.actionBtn, styles.btnDanger]}
                        >
                          <Text style={styles.btnDangerText}>
                            {isEn ? "Confirm" : "Confirmer"}
                          </Text>
                        </AppPressable>
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}

              {showEditDetails ? (
                <View style={styles.card}>
                  <Text style={styles.sectionTitle}>
                    {isEn ? "Edit guests & notes" : "Modifier couverts & notes"}
                  </Text>
                  <View style={styles.stepperRow}>
                    <Text style={styles.reasonTitle}>
                      {isEn ? "Number of guests" : "Nombre de couverts"}
                    </Text>
                    <View style={styles.stepper}>
                      <AppPressable
                        accessibilityRole="button"
                        accessibilityLabel={isEn ? "Decrease guests" : "Retirer un couvert"}
                        onPress={() => setEditPartySize((p) => Math.max(1, p - 1))}
                        style={styles.stepBtn}
                      >
                        <Ionicons name="remove" size={16} color={tokens.ink} />
                      </AppPressable>
                      <Text style={styles.stepperVal}>{editPartySize}</Text>
                      <AppPressable
                        accessibilityRole="button"
                        accessibilityLabel={isEn ? "Increase guests" : "Ajouter un couvert"}
                        onPress={() => setEditPartySize((p) => Math.min(200, p + 1))}
                        style={styles.stepBtn}
                      >
                        <Ionicons name="add" size={16} color={tokens.ink} />
                      </AppPressable>
                    </View>
                  </View>

                  <TextInput
                    accessibilityLabel={isEn ? "Service notes" : "Notes de service"}
                    style={styles.input}
                    value={editNotes}
                    onChangeText={setEditNotes}
                    placeholder={
                      isEn ? "Terrace, allergy, VIP note..." : "Terrasse, allergie, note VIP..."
                    }
                    placeholderTextColor={tokens.textMuted}
                  />

                  <AppPressable
                    accessibilityRole="button"
                    disabled={Boolean(busyAction)}
                    onPress={() => void handleSaveEditedDetails()}
                    style={styles.confirmReschedBtn}
                  >
                    <Text style={styles.btnPrimaryText}>
                      {busyAction === "edit-details"
                        ? "..."
                        : isEn
                          ? "Save changes"
                          : "Enregistrer les modifications"}
                    </Text>
                  </AppPressable>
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
                          <AppPressable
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
                          </AppPressable>
                        );
                      })}
                    </View>
                  )}

                  <TextInput
                    accessibilityLabel={isEn ? "Reschedule reason" : "Motif du report"}
                    style={styles.input}
                    value={rescheduleReason}
                    onChangeText={setRescheduleReason}
                    placeholder={
                      isEn ? "Reschedule reason (optional)" : "Motif du report (optionnel)"
                    }
                    placeholderTextColor={tokens.textMuted}
                  />

                  <AppPressable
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
                  </AppPressable>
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
                          <AppPressable
                            accessibilityRole="button"
                            disabled={Boolean(busyAction)}
                            onPress={() => handleDepositAction("capture_hold")}
                            style={[styles.actionBtn, styles.btnDanger]}
                          >
                            <Text style={styles.btnDangerText}>
                              {isEn ? "Capture No-Show" : "Capturer No-Show"}
                            </Text>
                          </AppPressable>
                          <AppPressable
                            accessibilityRole="button"
                            disabled={Boolean(busyAction)}
                            onPress={() => handleDepositAction("release_hold")}
                            style={[styles.actionBtn, styles.btnSecondary]}
                          >
                            <Text style={styles.btnSecondaryText}>
                              {isEn ? "Release Hold" : "Libérer empreinte"}
                            </Text>
                          </AppPressable>
                        </>
                      ) : null}

                      {deposit.state === "pending" ? (
                        <>
                          <AppPressable
                            accessibilityRole="button"
                            disabled={Boolean(busyAction)}
                            onPress={() => handleDepositAction("mark_paid")}
                            style={[styles.actionBtn, styles.btnPrimary]}
                          >
                            <Text style={styles.btnPrimaryText}>
                              {isEn ? "Mark Paid" : "Marquer payé"}
                            </Text>
                          </AppPressable>
                          <AppPressable
                            accessibilityRole="button"
                            disabled={Boolean(busyAction)}
                            onPress={() => handleDepositAction("waive")}
                            style={[styles.actionBtn, styles.btnSecondary]}
                          >
                            <Text style={styles.btnSecondaryText}>
                              {isEn ? "Waive" : "Exonérer"}
                            </Text>
                          </AppPressable>
                        </>
                      ) : null}

                      {deposit.state === "paid" ? (
                        <AppPressable
                          accessibilityRole="button"
                          disabled={Boolean(busyAction)}
                          onPress={() => handleDepositAction("mark_refunded")}
                          style={[styles.actionBtn, styles.btnSecondary]}
                        >
                          <Text style={styles.btnSecondaryText}>
                            {isEn ? "Mark Refunded" : "Marquer remboursé"}
                          </Text>
                        </AppPressable>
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

                  {recordedBillXof !== null ? (
                    <Text style={styles.recordedNote}>
                      {isEn
                        ? `Recorded in this session: ${formatXofMobile(recordedBillXof, locale)} ✓`
                        : `Addition enregistrée pendant cette session : ${formatXofMobile(recordedBillXof, locale)} ✓`}
                    </Text>
                  ) : null}

                  {isCompletedVisit && !unlockCompletedPosForm ? (
                    <AppPressable
                      accessibilityRole="button"
                      onPress={() => setUnlockCompletedPosForm(true)}
                      style={[styles.actionBtn, styles.btnSecondary]}
                    >
                      <Text style={styles.btnSecondaryText}>
                        {isEn
                          ? "+ Record a missed / supplemental POS bill"
                          : "+ Saisir une addition oubliée ou complémentaire"}
                      </Text>
                    </AppPressable>
                  ) : (
                    <>
                      <TextInput
                        accessibilityLabel={
                          isEn ? "Bill amount in FCFA" : "Montant de l'addition en FCFA"
                        }
                        style={styles.input}
                        value={posAmountText}
                        onChangeText={setPosAmountText}
                        keyboardType="number-pad"
                        returnKeyType="done"
                        onSubmitEditing={handleRecordPosBill}
                        placeholder={
                          isEn
                            ? "Amount in FCFA (e.g. 55000 or 55,000)"
                            : "Montant addition FCFA (ex. 55000 ou 55 000)"
                        }
                        placeholderTextColor={tokens.textMuted}
                      />
                      <View style={styles.slotsWrap}>
                        {(
                          [
                            { id: "mobile_money", label: "Mobile Money" },
                            { id: "card", label: isEn ? "Card" : "Carte CB" },
                            { id: "cash", label: isEn ? "Cash" : "Espèces" },
                            { id: "mixed", label: isEn ? "Mixed" : "Mixte" },
                          ] as const
                        ).map((ch) => (
                          <AppPressable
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
                          </AppPressable>
                        ))}
                      </View>
                      <AppPressable
                        accessibilityRole="button"
                        accessibilityState={{
                          disabled: Boolean(busyAction) || !posAmountText.trim(),
                          busy: busyAction === "pos-bill",
                        }}
                        disabled={Boolean(busyAction) || !posAmountText.trim()}
                        onPress={handleRecordPosBill}
                        style={[
                          styles.confirmReschedBtn,
                          !posAmountText.trim() ? styles.disabledBtn : null,
                        ]}
                      >
                        <Text style={styles.btnPrimaryText}>
                          {busyAction === "pos-bill"
                            ? "..."
                            : isCompletedVisit
                              ? isEn
                                ? "Save POS Bill ✓"
                                : "Enregistrer l'addition ✓"
                              : isEn
                                ? "Save Bill & Complete Visit ✓"
                                : "Enregistrer l'addition & Clôturer ✓"}
                        </Text>
                      </AppPressable>
                    </>
                  )}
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
    tabletMax: {
      maxWidth: 860,
      width: "100%",
      alignSelf: "center",
    },
    content: {
      padding: ROS_SPACING.lg,
      gap: ROS_SPACING.md,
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
    warnBox: {
      backgroundColor: tokens.pendingBg,
      borderColor: tokens.pendingBorder,
      borderWidth: 1,
      color: tokens.pending,
      padding: ROS_SPACING.md,
      borderRadius: ROS_RADIUS.md,
      fontFamily: ROS_FONTS.semibold,
      fontSize: 12,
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
    recordedNote: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.success,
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
    contactRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: ROS_SPACING.sm,
    },
    contactPill: {
      minHeight: 36,
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: ROS_RADIUS.pill,
      borderWidth: 1,
      borderColor: tokens.pendingBorder,
      backgroundColor: tokens.brandCream,
    },
    contactPillText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.brandPrimary,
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
      width: 42,
      height: 42,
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
      minWidth: 30,
      textAlign: "center",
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
      minHeight: 42,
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
