import { Ionicons } from "@expo/vector-icons";
import type {
  LiveFloorTableItemDto,
  LiveServiceReservationCardDto,
  LiveServiceSnapshotData,
  PosPaymentChannelDto,
} from "@ros/contracts";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { DateBar } from "../../src/components/DateBar";
import { EmptyState } from "../../src/components/EmptyState";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import { ApiClientError } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import {
  loadOfflineSnapshot,
  saveOfflineSnapshot,
} from "../../src/lib/offline-snapshot-cache";
import { formatXofMobile } from "../../src/lib/qr-code-parser";
import { formatLocalDate, formatLocalTime } from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING, type RosMobilePalette } from "../../src/theme/tokens";

export default function LiveFloorMobileScreen() {
  const router = useRouter();
  const { api, activeRestaurant, apiBaseUrl } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const activeLogoUri = activeRestaurant?.logoUrl
    ? activeRestaurant.logoUrl.startsWith("http")
      ? activeRestaurant.logoUrl
      : `${apiBaseUrl.replace(/\/+$/, "")}${activeRestaurant.logoUrl}`
    : null;

  const timeZone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayDate = formatLocalDate(new Date(), timeZone);
  const [selectedDate, setSelectedDate] = useState(todayDate);
  const [selectedZoneId, setSelectedZoneId] = useState<string>("all");

  const [live, setLive] = useState<LiveServiceSnapshotData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [feedbackText, setFeedbackText] = useState<string | null>(null);
  const [offlineCachedAtIso, setOfflineCachedAtIso] = useState<string | null>(null);

  // Panneau Walk-in 1-tap sur une table libre
  const [walkInTable, setWalkInTable] = useState<LiveFloorTableItemDto | null>(null);
  const [walkInPartySize, setWalkInPartySize] = useState<number>(2);
  const [walkInGuestName, setWalkInGuestName] = useState("");
  const [submittingWalkIn, setSubmittingWalkIn] = useState(false);

  // Panneau Clôture d'addition POS en FCFA sur une table occupée
  const [closingRes, setClosingRes] = useState<{
    reservation: LiveServiceReservationCardDto;
    tableLabel: string;
  } | null>(null);
  const [billAmountText, setBillAmountText] = useState("");
  const [billChannel, setBillChannel] = useState<PosPaymentChannelDto>("mobile_money");
  const [submittingBill, setSubmittingBill] = useState(false);

  useEffect(() => {
    setSelectedDate(formatLocalDate(new Date(), timeZone));
    setSelectedZoneId("all");
  }, [activeRestaurant?.id, timeZone]);

  const loadLiveFloor = useCallback(
    async (isRefresh = false) => {
      if (!activeRestaurant) {
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setErrorText(null);
      try {
        const res = await api.getLiveService(activeRestaurant.id, {
          date: selectedDate,
        });
        setLive(res);
        setOfflineCachedAtIso(null);
        void saveOfflineSnapshot(
          "live_floor",
          `${activeRestaurant.id}_${selectedDate}`,
          res,
        );
      } catch (err) {
        const cached = await loadOfflineSnapshot<LiveServiceSnapshotData>(
          "live_floor",
          `${activeRestaurant.id}_${selectedDate}`,
        );
        if (cached) {
          setLive(cached.payload);
          setOfflineCachedAtIso(cached.cachedAtIso);
          setErrorText(null);
        } else {
          setErrorText(
            err instanceof ApiClientError || err instanceof Error
              ? err.message
              : "Impossible de charger la salle en direct.",
          );
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [api, activeRestaurant, selectedDate],
  );

  useFocusEffect(
    useCallback(() => {
      void loadLiveFloor(false);
    }, [loadLiveFloor]),
  );

  const reservationsById = useMemo(() => {
    const map = new Map<string, LiveServiceReservationCardDto>();
    for (const r of live?.reservations ?? []) {
      map.set(r.id, r);
    }
    return map;
  }, [live]);

  const visibleTables = useMemo(() => {
    return (live?.tables ?? []).filter(
      (t) => selectedZoneId === "all" || t.zoneId === selectedZoneId,
    );
  }, [live, selectedZoneId]);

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
          label: isEn ? "Upcoming" : "À venir",
          color: tokens.pending,
          bg: tokens.pendingBg,
          border: tokens.pendingBorder,
        };
      case "checked_in":
        return {
          label: isEn ? "Checked in" : "Arrivé",
          color: tokens.info,
          bg: tokens.infoBg,
          border: tokens.infoBorder,
        };
      case "seated":
        return {
          label:
            table.elapsedSeatedMinutes !== null
              ? `${isEn ? "Seated" : "En salle"} · ${table.elapsedSeatedMinutes}m`
              : isEn
                ? "Seated"
                : "En salle",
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

  async function handleConfirmWalkIn() {
    if (!activeRestaurant || !walkInTable) return;
    setSubmittingWalkIn(true);
    setErrorText(null);
    try {
      const created = await api.createWalkIn(activeRestaurant.id, {
        partySize: walkInPartySize,
        tableId: walkInTable.id,
        ...(walkInGuestName.trim() ? { guestName: walkInGuestName.trim() } : {}),
        durationMinutes: 90,
      });
      setFeedbackText(
        isEn
          ? `Walk-in seated at ${created.tableLabel} (${created.partySize} guests) ✓`
          : `Passage installé Table ${created.tableLabel} (${created.partySize} couv.) ✓`,
      );
      setWalkInTable(null);
      setWalkInGuestName("");
      await loadLiveFloor(true);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "Installation Walk-in impossible.",
      );
    } finally {
      setSubmittingWalkIn(false);
    }
  }

  async function handleClosePosBill() {
    if (!activeRestaurant || !closingRes) return;
    const parsedAmount = Number.parseInt(billAmountText.replace(/\s+/g, ""), 10);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      setErrorText(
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
      setFeedbackText(
        isEn
          ? `Bill closed (${formatXofMobile(parsedAmount, locale)}) & table freed ✓`
          : `Addition clôturée (${formatXofMobile(parsedAmount, locale)}) & table libérée ✓`,
      );
      setClosingRes(null);
      setBillAmountText("");
      await loadLiveFloor(true);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "Impossible de clôturer l'addition.",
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
            ? `${live.kpis.seatedGuests} ${isEn ? "seated" : "en salle"} · ${live.kpis.freeTables} ${isEn ? "free tables" : "tables libres"}`
            : activeRestaurant?.name ?? ""
        }
        logoUri={activeLogoUri}
        rightSlot={
          <Pressable
            onPress={() => router.push("/scanner")}
            style={styles.qrBtn}
          >
            <Ionicons name="qr-code-outline" size={16} color="#111111" />
            <Text style={styles.qrBtnText}>QR</Text>
          </Pressable>
        }
      />

      <View style={styles.body}>
        <View style={styles.controls}>
          <DateBar
            date={selectedDate}
            todayDate={todayDate}
            onChangeDate={setSelectedDate}
          />

          {live && live.zones.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipRow}
            >
              <Pressable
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
          ) : null}
        </View>

        <ScrollView
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadLiveFloor(true)}
            />
          }
        >
          {offlineCachedAtIso ? (
            <Text style={styles.offlineBanner}>
              {isEn
                ? `⚡ Offline cache · Last sync ${formatLocalTime(offlineCachedAtIso, timeZone)}`
                : `⚡ Mode hors-ligne · Dernière synchro ${formatLocalTime(offlineCachedAtIso, timeZone)}`}
            </Text>
          ) : null}
          {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}
          {feedbackText ? (
            <Pressable onPress={() => setFeedbackText(null)}>
              <Text style={styles.successBox}>{feedbackText}</Text>
            </Pressable>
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
                <Pressable onPress={() => setWalkInTable(null)}>
                  <Ionicons name="close" size={20} color={tokens.textMuted} />
                </Pressable>
              </View>
              <View style={styles.partyRow}>
                {[1, 2, 3, 4, 6, 8].map((n) => (
                  <Pressable
                    key={n}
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
              <TextInput
                value={walkInGuestName}
                onChangeText={setWalkInGuestName}
                placeholder={
                  isEn ? "Guest name (optional)" : "Nom du client (optionnel)"
                }
                placeholderTextColor={tokens.textMuted}
                style={styles.input}
              />
              <Pressable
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
                <Pressable onPress={() => setClosingRes(null)}>
                  <Ionicons name="close" size={20} color={tokens.textMuted} />
                </Pressable>
              </View>
              <TextInput
                value={billAmountText}
                onChangeText={setBillAmountText}
                placeholder="Montant addition en FCFA (ex. 45000)"
                placeholderTextColor={tokens.textMuted}
                keyboardType="number-pad"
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
                          onPress={() => router.push(`/reservations/${res.id}`)}
                          style={styles.secondarySmallBtn}
                        >
                          <Text style={styles.secondarySmallText}>
                            {isEn ? "Details →" : "Fiche →"}
                          </Text>
                        </Pressable>
                        {t.liveStatus === "seated" ? (
                          <Pressable
                            onPress={() => {
                              setClosingRes({
                                reservation: res,
                                tableLabel: t.label,
                              });
                              setBillAmountText("");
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
                  ) : t.liveStatus === "free" &&
                    live?.permissions.canCreateWalkIn ? (
                    <Pressable
                      onPress={() => {
                        setWalkInTable(t);
                        setWalkInPartySize(Math.min(4, t.maxCapacity));
                      }}
                      style={styles.walkInBtn}
                    >
                      <Ionicons
                        name="person-add-outline"
                        size={14}
                        color={tokens.brandPrimary}
                      />
                      <Text style={styles.walkInBtnText}>
                        {isEn
                          ? "+ Seat Walk-in (1-tap)"
                          : "+ Installer un passage (1-tap)"}
                      </Text>
                    </Pressable>
                  ) : t.blockReason ? (
                    <Text style={styles.blockReason}>{t.blockReason}</Text>
                  ) : null}
                </View>
              );
            })
          )}
        </ScrollView>
      </View>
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
    qrBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      backgroundColor: tokens.brandAccent,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: ROS_RADIUS.pill,
    },
    qrBtnText: { color: "#111111", fontSize: 12, fontWeight: "800" },
    controls: {
      padding: ROS_SPACING.lg,
      paddingBottom: ROS_SPACING.sm,
      gap: ROS_SPACING.sm,
    },
    chipRow: { gap: ROS_SPACING.sm },
    chip: {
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
    chipText: { fontSize: 12, fontWeight: "700", color: tokens.textMuted },
    chipTextActive: { color: "#111111" },
    listContent: {
      paddingHorizontal: ROS_SPACING.lg,
      paddingBottom: 32,
      gap: ROS_SPACING.sm,
    },
    loaderBox: { paddingVertical: 48, alignItems: "center" },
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
    },
    panelTitle: { fontSize: 15, fontWeight: "800", color: tokens.ink },
    partyRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    partyPill: {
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
    partyPillText: { fontSize: 13, fontWeight: "800", color: tokens.ink },
    partyPillTextActive: { color: "#111111" },
    input: {
      minHeight: 42,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.md,
      paddingHorizontal: 12,
      fontSize: 14,
      color: tokens.ink,
    },
    primaryBtn: {
      minHeight: 44,
      backgroundColor: tokens.brandAccent,
      borderRadius: ROS_RADIUS.md,
      alignItems: "center",
      justifyContent: "center",
    },
    primaryBtnText: { color: "#111111", fontSize: 14, fontWeight: "800" },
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
    tableLabel: { fontSize: 16, fontWeight: "800", color: tokens.ink },
    tableSub: { fontSize: 12, color: tokens.textMuted, marginTop: 2 },
    linkedResBox: {
      backgroundColor: tokens.surfaceSubtle,
      borderWidth: 1,
      borderColor: tokens.borderSubtle,
      borderRadius: ROS_RADIUS.sm,
      padding: ROS_SPACING.sm,
      gap: 6,
    },
    linkedResTitle: { fontSize: 13, fontWeight: "700", color: tokens.ink },
    alertNote: { fontSize: 12, fontWeight: "700", color: tokens.danger },
    preorderNote: { fontSize: 12, fontWeight: "600", color: tokens.brandPrimary },
    cardBtnRow: { flexDirection: "row", gap: 8, marginTop: 2 },
    secondarySmallBtn: {
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: ROS_RADIUS.sm,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
    },
    secondarySmallText: { fontSize: 12, fontWeight: "700", color: tokens.ink },
    primarySmallBtn: {
      flex: 1,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: ROS_RADIUS.sm,
      backgroundColor: tokens.brandAccent,
      alignItems: "center",
    },
    primarySmallText: { fontSize: 12, fontWeight: "800", color: "#111111" },
    walkInBtn: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.sm,
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: tokens.pendingBorder,
      backgroundColor: tokens.brandCream,
    },
    walkInBtnText: {
      fontSize: 12,
      fontWeight: "800",
      color: tokens.brandPrimary,
    },
    blockReason: { fontSize: 12, color: tokens.danger, fontWeight: "600" },
    offlineBanner: {
      backgroundColor: tokens.brandCream,
      borderColor: tokens.pendingBorder,
      borderWidth: 1,
      color: tokens.brandPrimary,
      paddingVertical: 8,
      paddingHorizontal: ROS_SPACING.md,
      borderRadius: ROS_RADIUS.md,
      fontSize: 12,
      fontWeight: "700",
    },
  });
}
