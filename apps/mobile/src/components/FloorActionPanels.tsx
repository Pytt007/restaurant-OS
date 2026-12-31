import { Ionicons } from "@expo/vector-icons";
import type {
  LiveFloorTableItemDto,
  LiveServiceReservationCardDto,
  LiveServiceSnapshotData,
  PosPaymentChannelDto,
} from "@ros/contracts";
import React, { useMemo } from "react";
import {
  Linking,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { formatLocalTime } from "../lib/reservation-helpers";
import { useMobilePreferences } from "../theme/preferences-context";
import {
  ROS_FONTS,
  ROS_RADIUS,
  ROS_SPACING,
  type RosMobilePalette,
} from "../theme/tokens";
import { AppPressable } from "./AppPressable";

export function LiveFloorKpiStrip({
  kpis,
}: {
  kpis: LiveServiceSnapshotData["kpis"];
}) {
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);

  const items = [
    {
      key: "seatedGuests",
      label: isEn ? "Covers" : "Couverts",
      value: kpis.seatedGuests,
      color: tokens.brandPrimary,
    },
    {
      key: "seatedTables",
      label: isEn ? "Occupied" : "Occupées",
      value: kpis.seatedTables,
      color: tokens.ink,
    },
    {
      key: "freeTables",
      label: isEn ? "Free" : "Libres",
      value: kpis.freeTables,
      color: tokens.success,
    },
    {
      key: "upcomingArrivals",
      label: isEn ? "Expected" : "Attendues",
      value: kpis.upcomingArrivals,
      color: tokens.info,
    },
    {
      key: "vipOrAllergyAlerts",
      label: isEn ? "VIP/Allergy" : "VIP/Allerg.",
      value: kpis.vipOrAllergyAlerts,
      color: kpis.vipOrAllergyAlerts > 0 ? tokens.danger : tokens.textMuted,
    },
    {
      key: "waitingListCount",
      label: isEn ? "Waitlist" : "Attente",
      value: kpis.waitingListCount,
      color: tokens.ink,
    },
  ];

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.kpiStripRow}
    >
      {items.map((it) => (
        <View key={it.key} style={styles.kpiPill}>
          <Text style={[styles.kpiPillVal, { color: it.color }]}>{it.value}</Text>
          <Text style={styles.kpiPillLbl}>{it.label}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

export function UpcomingArrivalsPanel({
  reservations,
  timeZone,
  canReassign,
  hasFreeTables,
  canCheckIn,
  canSeat,
  busyKey,
  onClose,
  onOpenDetail,
  onStartMove,
  onQuickTransition,
}: {
  reservations: LiveServiceReservationCardDto[];
  timeZone: string;
  canReassign: boolean;
  hasFreeTables: boolean;
  canCheckIn: boolean;
  canSeat: boolean;
  busyKey: string | null;
  onClose: () => void;
  onOpenDetail: (id: string) => void;
  onStartMove: (r: LiveServiceReservationCardDto) => void;
  onQuickTransition: (
    r: LiveServiceReservationCardDto,
    action: "confirm" | "check-in" | "seat",
  ) => void;
}) {
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);

  return (
    <View style={styles.actionPanel}>
      <View style={styles.panelHeader}>
        <Text style={styles.panelTitle}>
          {isEn
            ? `Upcoming arrivals (${reservations.length})`
            : `Prochaines arrivées (${reservations.length})`}
        </Text>
        <AppPressable
          accessibilityRole="button"
          accessibilityLabel={isEn ? "Close panel" : "Fermer le panneau"}
          onPress={onClose}
          style={styles.panelCloseBtn}
        >
          <Ionicons name="close" size={20} color={tokens.textMuted} />
        </AppPressable>
      </View>

      {reservations.map((r) => {
        const hasAssignedTable = r.tableIds.length > 0;
        const rowBusy = busyKey?.startsWith(`${r.id}:`) ?? false;
        return (
          <View key={r.id} style={styles.linkedResBox}>
            <View style={styles.panelHeader}>
              <Text style={styles.linkedResTitle} numberOfLines={1}>
                {formatLocalTime(r.startsAt, timeZone)} · {r.guestName} ({r.partySize}p)
              </Text>
              <Text style={styles.tableSub}>
                {hasAssignedTable
                  ? r.tableLabels.join("+")
                  : isEn
                    ? "Unassigned"
                    : "Sans table"}
              </Text>
            </View>
            {r.crmTags.length > 0 || r.dietaryNotes || r.preorderSummary || r.notes ? (
              <Text style={styles.preorderNote} numberOfLines={2}>
                {r.crmTags.includes("vip") ? "VIP · " : ""}
                {r.dietaryNotes ? `${isEn ? "Allergy" : "Allergie"}: ${r.dietaryNotes} · ` : ""}
                {r.preorderSummary ? `${r.preorderSummary} · ` : ""}
                {r.notes ?? ""}
              </Text>
            ) : null}
            <View style={styles.cardBtnRow}>
              <AppPressable
                accessibilityRole="button"
                onPress={() => onOpenDetail(r.id)}
                style={styles.secondarySmallBtn}
              >
                <Text style={styles.secondarySmallText}>
                  {isEn ? "Open" : "Fiche"}
                </Text>
              </AppPressable>

              {r.guestPhone ? (
                <AppPressable
                  accessibilityRole="button"
                  accessibilityLabel={isEn ? `Call ${r.guestName}` : `Appeler ${r.guestName}`}
                  onPress={() => void Linking.openURL(`tel:${r.guestPhone}`)}
                  style={styles.secondarySmallBtn}
                >
                  <Ionicons name="call-outline" size={14} color={tokens.ink} />
                </AppPressable>
              ) : null}

              {r.state === "confirmed" && canCheckIn ? (
                <AppPressable
                  accessibilityRole="button"
                  disabled={rowBusy}
                  onPress={() => onQuickTransition(r, "check-in")}
                  style={styles.secondarySmallBtn}
                >
                  <Text style={styles.secondarySmallText}>
                    {busyKey === `${r.id}:check-in`
                      ? "..."
                      : isEn
                        ? "Check in"
                        : "Arrivée"}
                  </Text>
                </AppPressable>
              ) : null}

              {(r.state === "confirmed" || r.state === "checked_in") &&
              hasAssignedTable &&
              canSeat ? (
                <AppPressable
                  accessibilityRole="button"
                  disabled={rowBusy}
                  onPress={() => onQuickTransition(r, "seat")}
                  style={styles.primarySmallBtn}
                >
                  <Text style={styles.primarySmallText}>
                    {busyKey === `${r.id}:seat`
                      ? "..."
                      : isEn
                        ? "Seat"
                        : "Installer"}
                  </Text>
                </AppPressable>
              ) : null}

              {canReassign && hasFreeTables ? (
                <AppPressable
                  accessibilityRole="button"
                  onPress={() => onStartMove(r)}
                  style={styles.secondarySmallBtn}
                >
                  <Text style={styles.secondarySmallText}>
                    {isEn ? "Assign Table" : "Placer table"}
                  </Text>
                </AppPressable>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function WalkInPanel({
  table,
  partySize,
  durationMinutes,
  guestName,
  guestPhone,
  submitting,
  onChangePartySize,
  onChangeDuration,
  onChangeGuestName,
  onChangeGuestPhone,
  onSubmit,
  onClose,
}: {
  table: LiveFloorTableItemDto;
  partySize: number;
  durationMinutes: number;
  guestName: string;
  guestPhone: string;
  submitting: boolean;
  onChangePartySize: (n: number) => void;
  onChangeDuration: (d: number) => void;
  onChangeGuestName: (s: string) => void;
  onChangeGuestPhone: (s: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const exceedsCapacity = partySize > table.maxCapacity;

  return (
    <View style={styles.actionPanel}>
      <View style={styles.panelHeader}>
        <Text style={styles.panelTitle}>
          {isEn
            ? `Seat Walk-in · Table ${table.label} (${table.maxCapacity}p)`
            : `Installer un passage · Table ${table.label} (${table.maxCapacity}p)`}
        </Text>
        <AppPressable
          accessibilityRole="button"
          accessibilityLabel={isEn ? "Close panel" : "Fermer le panneau"}
          onPress={onClose}
          style={styles.panelCloseBtn}
        >
          <Ionicons name="close" size={20} color={tokens.textMuted} />
        </AppPressable>
      </View>

      <View style={styles.stepperRow}>
        <Text style={styles.tableSub}>{isEn ? "Guests:" : "Couverts :"}</Text>
        <View style={styles.stepper}>
          <AppPressable
            accessibilityRole="button"
            accessibilityLabel={isEn ? "Decrease guests" : "Retirer un couvert"}
            onPress={() => onChangePartySize(Math.max(1, partySize - 1))}
            style={styles.stepBtn}
          >
            <Ionicons name="remove" size={16} color={tokens.ink} />
          </AppPressable>
          <Text style={styles.stepperVal}>{partySize}</Text>
          <AppPressable
            accessibilityRole="button"
            accessibilityLabel={isEn ? "Increase guests" : "Ajouter un couvert"}
            onPress={() => onChangePartySize(Math.min(50, partySize + 1))}
            style={styles.stepBtn}
          >
            <Ionicons name="add" size={16} color={tokens.ink} />
          </AppPressable>
        </View>
      </View>

      {exceedsCapacity ? (
        <Text style={styles.capacityAlertText}>
          {isEn
            ? `Note: ${partySize} guests exceeds nominal capacity (${table.maxCapacity} seats).`
            : `Attention : ${partySize} couverts dépassent la capacité nominale (${table.maxCapacity} places).`}
        </Text>
      ) : null}

      <View style={styles.partyRow}>
        {[1, 2, 3, 4, 6, 8].map((n) => (
          <AppPressable
            key={n}
            accessibilityRole="button"
            accessibilityState={{ selected: partySize === n }}
            onPress={() => onChangePartySize(n)}
            style={[
              styles.partyPill,
              partySize === n ? styles.partyPillActive : null,
            ]}
          >
            <Text
              style={[
                styles.partyPillText,
                partySize === n ? styles.partyPillTextActive : null,
              ]}
            >
              {n}p
            </Text>
          </AppPressable>
        ))}
      </View>

      <View style={styles.partyRow}>
        {[60, 90, 120].map((dur) => (
          <AppPressable
            key={dur}
            accessibilityRole="button"
            accessibilityState={{ selected: durationMinutes === dur }}
            onPress={() => onChangeDuration(dur)}
            style={[
              styles.partyPill,
              durationMinutes === dur ? styles.partyPillActive : null,
            ]}
          >
            <Text
              style={[
                styles.partyPillText,
                durationMinutes === dur ? styles.partyPillTextActive : null,
              ]}
            >
              {dur} min
            </Text>
          </AppPressable>
        ))}
      </View>

      <TextInput
        accessibilityLabel={isEn ? "Guest name (optional)" : "Nom du client (optionnel)"}
        value={guestName}
        onChangeText={onChangeGuestName}
        placeholder={isEn ? "Guest name (optional)" : "Nom du client (optionnel)"}
        placeholderTextColor={tokens.textMuted}
        style={styles.input}
      />

      <TextInput
        accessibilityLabel={isEn ? "Guest phone (optional)" : "Téléphone client (optionnel)"}
        value={guestPhone}
        onChangeText={onChangeGuestPhone}
        placeholder={
          isEn ? "Phone for CRM (optional, e.g. +225…)" : "Téléphone CRM (optionnel, ex. 07…)"
        }
        placeholderTextColor={tokens.textMuted}
        keyboardType="phone-pad"
        returnKeyType="done"
        onSubmitEditing={onSubmit}
        style={styles.input}
      />

      <AppPressable
        accessibilityRole="button"
        accessibilityState={{ disabled: submitting, busy: submitting }}
        disabled={submitting}
        onPress={onSubmit}
        style={styles.primaryBtn}
      >
        <Text style={styles.primaryBtnText}>
          {submitting
            ? "..."
            : isEn
              ? "Seat immediately ✓"
              : "Installer maintenant ✓"}
        </Text>
      </AppPressable>
    </View>
  );
}

export function PosBillClosePanel({
  guestName,
  tableLabel,
  amountText,
  channel,
  submitting,
  onChangeAmount,
  onChangeChannel,
  onSubmit,
  onClose,
}: {
  guestName: string;
  tableLabel: string;
  amountText: string;
  channel: PosPaymentChannelDto;
  submitting: boolean;
  onChangeAmount: (s: string) => void;
  onChangeChannel: (c: PosPaymentChannelDto) => void;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);

  return (
    <View style={styles.actionPanel}>
      <View style={styles.panelHeader}>
        <Text style={styles.panelTitle}>
          {isEn
            ? `Close Bill · ${guestName} (${tableLabel})`
            : `Clôturer l'addition · ${guestName} (${tableLabel})`}
        </Text>
        <AppPressable
          accessibilityRole="button"
          accessibilityLabel={isEn ? "Close panel" : "Fermer le panneau"}
          onPress={onClose}
          style={styles.panelCloseBtn}
        >
          <Ionicons name="close" size={20} color={tokens.textMuted} />
        </AppPressable>
      </View>

      <TextInput
        accessibilityLabel={isEn ? "Bill amount in FCFA" : "Montant de l'addition en FCFA"}
        value={amountText}
        onChangeText={onChangeAmount}
        placeholder={
          isEn
            ? "Amount in FCFA (e.g. 45000 or 45,000)"
            : "Montant en FCFA (ex. 45000 ou 45 000)"
        }
        placeholderTextColor={tokens.textMuted}
        keyboardType="number-pad"
        returnKeyType="done"
        onSubmitEditing={onSubmit}
        style={styles.input}
      />

      <View style={styles.partyRow}>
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
            accessibilityState={{ selected: channel === ch.id }}
            onPress={() => onChangeChannel(ch.id)}
            style={[
              styles.partyPill,
              channel === ch.id ? styles.partyPillActive : null,
            ]}
          >
            <Text
              style={[
                styles.partyPillText,
                channel === ch.id ? styles.partyPillTextActive : null,
              ]}
            >
              {ch.label}
            </Text>
          </AppPressable>
        ))}
      </View>

      <AppPressable
        accessibilityRole="button"
        accessibilityState={{ disabled: submitting, busy: submitting }}
        disabled={submitting}
        onPress={onSubmit}
        style={styles.primaryBtn}
      >
        <Text style={styles.primaryBtnText}>
          {submitting
            ? "..."
            : isEn
              ? "Record Revenue & Free Table ✓"
              : "Enregistrer CA & Libérer la table ✓"}
        </Text>
      </AppPressable>
    </View>
  );
}

export function SeatImmediatelySwitchRow({
  value,
  onChange,
  label,
}: {
  value: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  const { tokens } = useMobilePreferences();
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  return (
    <View style={styles.switchInlineRow}>
      <Text style={styles.tableSub}>{label}</Text>
      <Switch
        accessibilityLabel={label}
        accessibilityState={{ checked: value }}
        value={value}
        onValueChange={onChange}
        thumbColor={value ? tokens.onPrimary : tokens.surface}
        trackColor={{ false: tokens.border, true: tokens.brandAccent }}
      />
    </View>
  );
}

function createStyles(tokens: RosMobilePalette) {
  return StyleSheet.create({
    kpiStripRow: {
      gap: 6,
      paddingVertical: 2,
    },
    kpiPill: {
      minWidth: 74,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
      alignItems: "center",
    },
    kpiPillVal: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 15,
    },
    kpiPillLbl: {
      fontFamily: ROS_FONTS.semibold,
      fontSize: 10,
      color: tokens.textMuted,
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
      minWidth: 28,
      textAlign: "center",
    },
    capacityAlertText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.pending,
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
    tableSub: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 12,
      color: tokens.textMuted,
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
    preorderNote: {
      fontFamily: ROS_FONTS.semibold,
      fontSize: 12,
      color: tokens.brandPrimary,
    },
    cardBtnRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 2 },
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
  });
}
