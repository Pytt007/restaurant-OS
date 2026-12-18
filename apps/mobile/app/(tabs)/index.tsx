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
  RESERVATION_STATE_META,
  formatLocalDate,
  type ReservationActionId,
} from "../../src/lib/reservation-helpers";
import { ROS_RADIUS, ROS_SPACING, ROS_TOKENS } from "../../src/theme/tokens";

export default function ServiceDashboardScreen() {
  const router = useRouter();
  const { api, activeRestaurant, hasPermission } = useAuth();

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
        title={activeRestaurant?.name ?? "Service du jour"}
        subtitle={
          activeRestaurant
            ? `${activeRestaurant.currentPlanCode.toUpperCase()} · ${activeRestaurant.roleCode}`
            : "Aucun établissement actif"
        }
        rightSlot={
          hasPermission("reservation:create") ? (
            <Pressable
              onPress={() => router.push("/reservations/new")}
              style={styles.newBtn}
            >
              <Ionicons name="add" size={18} color={ROS_TOKENS.shellBg} />
              <Text style={styles.newBtnText}>Réserver</Text>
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
            title="Aucun établissement rattaché"
            description="Créez ou rejoignez un établissement depuis le web pour démarrer le service mobile."
          />
        ) : (
          <>
            <DateBar
              date={selectedDate}
              todayDate={todayDate}
              onChangeDate={setSelectedDate}
            />

            {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}

            {loading && !dashboard ? (
              <View style={styles.loaderBox}>
                <ActivityIndicator size="large" color={ROS_TOKENS.brandPrimary} />
              </View>
            ) : dashboard ? (
              <>
                <View style={styles.kpiGrid}>
                  <KpiCard
                    label="Couverts prévus"
                    value={dashboard.kpis.expectedCovers}
                    hint={`${dashboard.kpis.reservationsTotal} réservation(s)`}
                  />
                  <KpiCard
                    label="Occupation salle"
                    value={`${dashboard.occupancy.ratioPercent} %`}
                    hint={`${dashboard.occupancy.assignedCovers}/${dashboard.occupancy.totalActiveCapacity} places`}
                    accentColor={ROS_TOKENS.brandPrimary}
                  />
                  <KpiCard
                    label="À confirmer"
                    value={dashboard.kpis.pendingCount}
                    accentColor={
                      dashboard.kpis.pendingCount > 0 ? ROS_TOKENS.pending : ROS_TOKENS.ink
                    }
                  />
                  <KpiCard
                    label="En salle (installés)"
                    value={dashboard.kpis.seatedCount}
                    hint={`${dashboard.kpis.checkedInCount} arrivée(s)`}
                    accentColor={ROS_TOKENS.success}
                  />
                </View>

                {dashboard.quota.maxPerCycle !== null ? (
                  <View style={styles.quotaCard}>
                    <View style={styles.quotaHeader}>
                      <Text style={styles.quotaTitle}>Quota Starter mensuel</Text>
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
                  <Text style={styles.sectionTitle}>Prochaines arrivées</Text>
                  <Pressable onPress={() => router.push("/(tabs)/reservations")}>
                    <Text style={styles.sectionAction}>Tout voir</Text>
                  </Pressable>
                </View>

                {dashboard.upcomingArrivals.length === 0 ? (
                  <EmptyState
                    icon="checkmark-done-outline"
                    title="Aucune arrivée imminente"
                    description="Les réservations confirmées, en attente ou arrivées du jour apparaîtront ici."
                  />
                ) : (
                  <View style={styles.arrivalsList}>
                    {dashboard.upcomingArrivals.map((item) => {
                      const meta = RESERVATION_STATE_META[item.state];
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
                                {item.partySize} couverts · {item.serviceName}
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
                                    {isBusy ? "..." : "Confirmer"}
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
                                    {isBusy ? "..." : "Arrivée"}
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
                                    {isBusy ? "..." : "Installer"}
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
    paddingBottom: 32,
  },
  newBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: ROS_TOKENS.brandGold,
    paddingHorizontal: ROS_SPACING.md,
    paddingVertical: 8,
    borderRadius: ROS_RADIUS.pill,
  },
  newBtnText: {
    color: ROS_TOKENS.shellBg,
    fontSize: 13,
    fontWeight: "800",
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
  kpiGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: ROS_SPACING.sm,
  },
  quotaCard: {
    backgroundColor: ROS_TOKENS.surface,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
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
    color: ROS_TOKENS.ink,
  },
  quotaCount: {
    fontSize: 13,
    fontWeight: "800",
    color: ROS_TOKENS.brandPrimary,
  },
  quotaTrack: {
    height: 8,
    backgroundColor: ROS_TOKENS.borderSubtle,
    borderRadius: ROS_RADIUS.pill,
    overflow: "hidden",
  },
  quotaFill: {
    height: "100%",
    backgroundColor: ROS_TOKENS.brandAccent,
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
    color: ROS_TOKENS.ink,
  },
  sectionAction: {
    fontSize: 13,
    fontWeight: "700",
    color: ROS_TOKENS.brandPrimary,
  },
  arrivalsList: {
    gap: ROS_SPACING.sm,
  },
  arrivalCard: {
    backgroundColor: ROS_TOKENS.surface,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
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
    color: ROS_TOKENS.brandPrimary,
  },
  arrivalName: {
    fontSize: 16,
    fontWeight: "800",
    color: ROS_TOKENS.ink,
  },
  arrivalMeta: {
    fontSize: 12,
    color: ROS_TOKENS.textMuted,
  },
  quickRow: {
    flexDirection: "row",
    gap: ROS_SPACING.sm,
    paddingTop: ROS_SPACING.xs,
    borderTopWidth: 1,
    borderTopColor: ROS_TOKENS.borderSubtle,
  },
  quickBtnPrimary: {
    flex: 1,
    minHeight: 40,
    backgroundColor: ROS_TOKENS.shellBg,
    borderRadius: ROS_RADIUS.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  quickBtnPrimaryText: {
    color: ROS_TOKENS.brandGold,
    fontSize: 13,
    fontWeight: "700",
  },
  quickBtnSecondary: {
    flex: 1,
    minHeight: 40,
    backgroundColor: ROS_TOKENS.surfaceSubtle,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
    borderRadius: ROS_RADIUS.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  quickBtnSecondaryText: {
    color: ROS_TOKENS.ink,
    fontSize: 13,
    fontWeight: "700",
  },
});
