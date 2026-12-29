import { Ionicons } from "@expo/vector-icons";
import type { DashboardResponseData } from "@ros/contracts";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { DateBar } from "../../src/components/DateBar";
import { EmptyState } from "../../src/components/EmptyState";
import { KpiCard } from "../../src/components/KpiCard";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import { ApiClientError } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import {
  formatLocalDate,
  getReservationStateMeta,
  type ReservationActionId,
} from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING, type RosMobilePalette } from "../../src/theme/tokens";

export default function ServiceDashboardScreen() {
  const router = useRouter();
  const { api, activeRestaurant, apiBaseUrl, hasPermission } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = React.useMemo(() => createStyles(tokens), [tokens]);

  const activeLogoUri = activeRestaurant?.logoUrl
    ? activeRestaurant.logoUrl.startsWith("http")
      ? activeRestaurant.logoUrl
      : `${apiBaseUrl.replace(/\/+$/, "")}${activeRestaurant.logoUrl}`
    : null;

  const timeZone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayDate = formatLocalDate(new Date(), timeZone);
  const [selectedDate, setSelectedDate] = useState(todayDate);

  const [dashboard, setDashboard] = useState<DashboardResponseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyReservationId, setBusyReservationId] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    setSelectedDate(formatLocalDate(new Date(), timeZone));
  }, [activeRestaurant?.id, timeZone]);

  const loadDashboard = useCallback(
    async (isRefresh = false) => {
      if (!activeRestaurant) {
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setErrorText(null);
      try {
        const res = await api.getDashboard(activeRestaurant.id, {
          date: selectedDate,
          range: "day",
        });
        setDashboard(res);
      } catch (err) {
        setErrorText(
          err instanceof ApiClientError || err instanceof Error
            ? err.message
            : "Erreur lors du chargement du service.",
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [api, activeRestaurant, selectedDate],
  );

  useFocusEffect(
    useCallback(() => {
      void loadDashboard(false);
    }, [loadDashboard]),
  );

  async function handleQuickAction(
    reservationId: string,
    version: number,
    action: ReservationActionId,
  ) {
    if (!activeRestaurant) return;
    setBusyReservationId(reservationId);
    setErrorText(null);
    try {
      await api.runReservationAction(activeRestaurant.id, reservationId, action, {
        expectedVersion: version,
      });
      await loadDashboard(true);
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : "Impossible d'exécuter l'action.",
      );
    } finally {
      setBusyReservationId(null);
    }
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={activeRestaurant?.name ?? (isEn ? "Today's service" : "Service du jour")}
        subtitle={
          activeRestaurant
            ? `${activeRestaurant.currentPlanCode.toUpperCase()} · ${activeRestaurant.roleCode}`
            : isEn
              ? "No active venue"
              : "Aucun établissement actif"
        }
        logoUri={activeLogoUri}
        rightSlot={
          hasPermission("reservation:create") ? (
            <Pressable
              onPress={() => router.push("/reservations/new")}
              style={styles.newBtn}
            >
              <Ionicons name="add" size={18} color="#111111" />
              <Text style={styles.newBtnText}>{isEn ? "Book" : "Réserver"}</Text>
            </Pressable>
          ) : null
        }
      />

      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void loadDashboard(true)} />
        }
      >
        {!activeRestaurant ? (
          <EmptyState
            icon="storefront-outline"
            title={isEn ? "No linked venue" : "Aucun établissement rattaché"}
            description={
              isEn
                ? "Create or join a venue from the web app to start mobile service."
                : "Créez ou rejoignez un établissement depuis le web pour démarrer le service mobile."
            }
          />
        ) : (
          <>
            <View style={styles.toolsRow}>
              <Pressable
                onPress={() => router.push("/scanner")}
                style={styles.toolPillPrimary}
              >
                <Ionicons name="qr-code-outline" size={15} color="#111111" />
                <Text style={styles.toolPillPrimaryText}>
                  {isEn ? "QR Check-in" : "Check-in QR"}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => router.push("/menu-86")}
                style={styles.toolPill}
              >
                <Ionicons name="restaurant-outline" size={15} color={tokens.ink} />
                <Text style={styles.toolPillText}>
                  {isEn ? "86 Menu" : "Carte (86)"}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => router.push("/group")}
                style={styles.toolPill}
              >
                <Ionicons name="business-outline" size={15} color={tokens.ink} />
                <Text style={styles.toolPillText}>
                  {isEn ? "Group" : "Groupe"}
                </Text>
              </Pressable>
            </View>

            <DateBar
              date={selectedDate}
              todayDate={todayDate}
              onChangeDate={setSelectedDate}
            />

            {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}

            {loading && !dashboard ? (
              <View style={styles.loaderBox}>
                <ActivityIndicator size="large" color={tokens.brandPrimary} />
              </View>
            ) : dashboard ? (
              <>
                <View style={styles.kpiGrid}>
                  <KpiCard
                    label={isEn ? "Expected covers" : "Couverts prévus"}
                    value={dashboard.kpis.expectedCovers}
                    hint={
                      isEn
                        ? `${dashboard.kpis.reservationsTotal} booking(s)`
                        : `${dashboard.kpis.reservationsTotal} réservation(s)`
                    }
                  />
                  <KpiCard
                    label={isEn ? "Floor occupancy" : "Occupation salle"}
                    value={`${dashboard.occupancy.ratioPercent} %`}
                    hint={
                      isEn
                        ? `${dashboard.occupancy.assignedCovers}/${dashboard.occupancy.totalActiveCapacity} seats`
                        : `${dashboard.occupancy.assignedCovers}/${dashboard.occupancy.totalActiveCapacity} places`
                    }
                    accentColor={tokens.brandPrimary}
                  />
                  <KpiCard
                    label={isEn ? "Pending approval" : "À confirmer"}
                    value={dashboard.kpis.pendingCount}
                    accentColor={
                      dashboard.kpis.pendingCount > 0 ? tokens.pending : tokens.ink
                    }
                  />
                  <KpiCard
                    label={isEn ? "Seated" : "En salle (installés)"}
                    value={dashboard.kpis.seatedCount}
                    hint={
                      isEn
                        ? `${dashboard.kpis.checkedInCount} checked in`
                        : `${dashboard.kpis.checkedInCount} arrivée(s)`
                    }
                    accentColor={tokens.success}
                  />
                </View>

                {dashboard.quota.maxPerCycle !== null ? (
                  <View style={styles.quotaCard}>
                    <View style={styles.quotaHeader}>
                      <Text style={styles.quotaTitle}>
                        {isEn ? "Monthly Starter quota" : "Quota Starter mensuel"}
                      </Text>
                      <Text style={styles.quotaCount}>
                        {dashboard.quota.usedUnits} / {dashboard.quota.maxPerCycle}
                      </Text>
                    </View>
                    <View style={styles.quotaTrack}>
                      <View
                        style={[
                          styles.quotaFill,
                          {
                            width: `${Math.min(
                              100,
                              Math.round(
                                (dashboard.quota.usedUnits / dashboard.quota.maxPerCycle) * 100,
                              ),
                            )}%`,
                          },
                        ]}
                      />
                    </View>
                  </View>
                ) : null}

                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>
                    {isEn ? "Upcoming arrivals" : "Prochaines arrivées"}
                  </Text>
                  <Pressable onPress={() => router.push("/(tabs)/reservations")}>
                    <Text style={styles.sectionAction}>{isEn ? "See all" : "Tout voir"}</Text>
                  </Pressable>
                </View>

                {dashboard.upcomingArrivals.length === 0 ? (
                  <EmptyState
                    icon="checkmark-done-outline"
                    title={isEn ? "No upcoming arrivals" : "Aucune arrivée imminente"}
                    description={
                      isEn
                        ? "Confirmed, pending, and checked-in bookings for the day will appear here."
                        : "Les réservations confirmées, en attente ou arrivées du jour apparaîtront ici."
                    }
                  />
                ) : (
                  <View style={styles.arrivalsList}>
                    {dashboard.upcomingArrivals.map((item) => {
                      const meta = getReservationStateMeta(item.state, tokens, locale);
                      const isBusy = busyReservationId === item.id;
                      const canCheckIn =
                        item.state === "confirmed" && hasPermission("reservation:check_in");
                      const canSeat =
                        (item.state === "confirmed" || item.state === "checked_in") &&
                        hasPermission("reservation:seat");
                      const canConfirm =
                        item.state === "pending" && hasPermission("reservation:confirm");

                      return (
                        <Pressable
                          key={item.id}
                          onPress={() => router.push(`/reservations/${item.id}`)}
                          style={styles.arrivalCard}
                        >
                          <View style={styles.arrivalTop}>
                            <View style={styles.arrivalLeft}>
                              <Text style={styles.arrivalTime}>
                                {item.localStartTime} – {item.localEndTime}
                              </Text>
                              <Text style={styles.arrivalName} numberOfLines={1}>
                                {item.customerName}
                              </Text>
                              <Text style={styles.arrivalMeta}>
                                {item.partySize} {isEn ? "guests" : "couverts"} · {item.serviceName}
                                {item.tableLabels.length > 0
                                  ? ` · Table ${item.tableLabels.join("+")}`
                                  : ""}
                              </Text>
                            </View>
                            <StatusBadge
                              label={meta.label}
                              color={meta.color}
                              bgColor={meta.bgColor}
                              borderColor={meta.borderColor}
                            />
                          </View>

                          {canConfirm || canCheckIn || canSeat ? (
                            <View style={styles.quickRow}>
                              {canConfirm ? (
                                <Pressable
                                  disabled={isBusy}
                                  onPress={() =>
                                    void handleQuickAction(item.id, item.version, "confirm")
                                  }
                                  style={styles.quickBtnPrimary}
                                >
                                  <Text style={styles.quickBtnPrimaryText}>
                                    {isBusy ? "..." : isEn ? "Confirm" : "Confirmer"}
                                  </Text>
                                </Pressable>
                              ) : null}
                              {canCheckIn ? (
                                <Pressable
                                  disabled={isBusy}
                                  onPress={() =>
                                    void handleQuickAction(item.id, item.version, "check-in")
                                  }
                                  style={styles.quickBtnSecondary}
                                >
                                  <Text style={styles.quickBtnSecondaryText}>
                                    {isBusy ? "..." : isEn ? "Check in" : "Arrivée"}
                                  </Text>
                                </Pressable>
                              ) : null}
                              {canSeat ? (
                                <Pressable
                                  disabled={isBusy}
                                  onPress={() =>
                                    void handleQuickAction(item.id, item.version, "seat")
                                  }
                                  style={styles.quickBtnPrimary}
                                >
                                  <Text style={styles.quickBtnPrimaryText}>
                                    {isBusy ? "..." : isEn ? "Seat" : "Installer"}
                                  </Text>
                                </Pressable>
                              ) : null}
                            </View>
                          ) : null}
                        </Pressable>
                      );
                    })}
                  </View>
                )}
              </>
            ) : null}
          </>
        )}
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
      paddingBottom: 32,
    },
    toolsRow: {
      flexDirection: "row",
      gap: ROS_SPACING.sm,
    },
    toolPillPrimary: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 10,
      borderRadius: ROS_RADIUS.md,
      backgroundColor: tokens.brandAccent,
    },
    toolPillPrimaryText: {
      color: "#111111",
      fontSize: 12,
      fontWeight: "800",
    },
    toolPill: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 10,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
    },
    toolPillText: {
      color: tokens.ink,
      fontSize: 12,
      fontWeight: "700",
    },
    newBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      backgroundColor: tokens.brandAccent,
      paddingHorizontal: ROS_SPACING.md,
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.pill,
    },
    newBtnText: {
      color: "#111111",
      fontSize: 13,
      fontWeight: "800",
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
    kpiGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: ROS_SPACING.sm,
    },
    quotaCard: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.md,
      padding: ROS_SPACING.md,
      gap: ROS_SPACING.sm,
    },
    quotaHeader: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
    },
    quotaTitle: {
      fontSize: 13,
      fontWeight: "700",
      color: tokens.ink,
    },
    quotaCount: {
      fontSize: 13,
      fontWeight: "800",
      color: tokens.brandPrimary,
    },
    quotaTrack: {
      height: 8,
      backgroundColor: tokens.borderSubtle,
      borderRadius: ROS_RADIUS.pill,
      overflow: "hidden",
    },
    quotaFill: {
      height: "100%",
      backgroundColor: tokens.brandAccent,
      borderRadius: ROS_RADIUS.pill,
    },
    sectionHeader: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      marginTop: ROS_SPACING.xs,
    },
    sectionTitle: {
      fontSize: 16,
      fontWeight: "800",
      color: tokens.ink,
    },
    sectionAction: {
      fontSize: 13,
      fontWeight: "700",
      color: tokens.brandPrimary,
    },
    arrivalsList: {
      gap: ROS_SPACING.sm,
    },
    arrivalCard: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.md,
      gap: ROS_SPACING.sm,
    },
    arrivalTop: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "flex-start",
      gap: ROS_SPACING.sm,
    },
    arrivalLeft: {
      flex: 1,
      gap: 2,
    },
    arrivalTime: {
      fontSize: 12,
      fontWeight: "800",
      color: tokens.brandPrimary,
    },
    arrivalName: {
      fontSize: 16,
      fontWeight: "800",
      color: tokens.ink,
    },
    arrivalMeta: {
      fontSize: 12,
      color: tokens.textMuted,
    },
    quickRow: {
      flexDirection: "row",
      gap: ROS_SPACING.sm,
      paddingTop: ROS_SPACING.xs,
      borderTopWidth: 1,
      borderTopColor: tokens.borderSubtle,
    },
    quickBtnPrimary: {
      flex: 1,
      minHeight: 40,
      backgroundColor: tokens.brandAccent,
      borderRadius: ROS_RADIUS.sm,
      alignItems: "center",
      justifyContent: "center",
    },
    quickBtnPrimaryText: {
      color: "#111111",
      fontSize: 13,
      fontWeight: "700",
    },
    quickBtnSecondary: {
      flex: 1,
      minHeight: 40,
      backgroundColor: tokens.surfaceSubtle,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.sm,
      alignItems: "center",
      justifyContent: "center",
    },
    quickBtnSecondaryText: {
      color: tokens.ink,
      fontSize: 13,
      fontWeight: "700",
    },
  });
}
