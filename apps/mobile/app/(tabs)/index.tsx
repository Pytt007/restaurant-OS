import { Ionicons } from "@expo/vector-icons";
import type { DashboardResponseData } from "@ros/contracts";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AppPressable } from "../../src/components/AppPressable";
import { DateBar } from "../../src/components/DateBar";
import { EmptyState } from "../../src/components/EmptyState";
import { KpiCard } from "../../src/components/KpiCard";
import { OfflineBanner } from "../../src/components/OfflineBanner";
import { RestaurantStatusBanner } from "../../src/components/RestaurantStatusBanner";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import { ApiClientError } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { resolveRestaurantLogoUri } from "../../src/lib/config";
import {
  loadOfflineSnapshot,
  saveOfflineSnapshot,
} from "../../src/lib/offline-snapshot-cache";
import {
  canAccessQrScanner,
  canReadDashboardTab,
  canReadLiveFloorTab,
  canReadReservationsTab,
  formatLocalDate,
  formatRoleLabel,
  getReservationStateMeta,
  resolveFirstPermittedTabRoute,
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

export default function ServiceDashboardScreen() {
  const router = useRouter();
  const { width: windowWidth } = useWindowDimensions();
  const isTablet = windowWidth >= 768;
  const { api, me, activeRestaurant, apiBaseUrl, hasPermission } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = React.useMemo(() => createStyles(tokens), [tokens]);
  const hasMultipleVenues = (me?.restaurants.length ?? 0) > 1;

  const permissions = activeRestaurant?.permissions ?? [];
  const isPrimaryOwner = Boolean(activeRestaurant?.isPrimaryOwner);
  const allowDashboard = canReadDashboardTab(permissions, isPrimaryOwner);
  const allowReservations = canReadReservationsTab(permissions, isPrimaryOwner);
  const allowLiveFloor = canReadLiveFloorTab(permissions, isPrimaryOwner);
  const allowQrScanner = canAccessQrScanner(permissions, isPrimaryOwner);

  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const timeZone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayDate = useCurrentLocalDate(timeZone);
  const [selectedDate, setSelectedDate] = useState(todayDate);
  const prevTodayRef = useRef(todayDate);

  const [dashboard, setDashboard] = useState<DashboardResponseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [offlineCachedAtIso, setOfflineCachedAtIso] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  // Redirection RBAC automatique si le rôle personnalisé n'a pas `dashboard:read`
  useEffect(() => {
    if (activeRestaurant && !allowDashboard) {
      router.replace(resolveFirstPermittedTabRoute(permissions, isPrimaryOwner));
    }
  }, [activeRestaurant, allowDashboard, permissions, isPrimaryOwner, router]);

  // Bascule automatique à minuit si l'opérateur consultait la date du jour
  useEffect(() => {
    if (prevTodayRef.current !== todayDate) {
      const previousToday = prevTodayRef.current;
      prevTodayRef.current = todayDate;
      setSelectedDate((current) => (current === previousToday ? todayDate : current));
    }
  }, [todayDate]);

  useEffect(() => {
    setSelectedDate(formatLocalDate(new Date(), timeZone));
    setDashboard(null);
    setOfflineCachedAtIso(null);
  }, [activeRestaurant?.id, timeZone]);

  const loadDashboard = useCallback(
    async (isRefresh = false) => {
      if (!activeRestaurant || !allowDashboard) {
        setLoading(false);
        setRefreshing(false);
        return;
      }
      const seq = ++reqSeqRef.current;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setErrorText(null);
      try {
        const res = await api.getDashboard(activeRestaurant.id, {
          date: selectedDate,
          range: "day",
        });
        if (seq !== reqSeqRef.current) return;
        setDashboard(res);
        setOfflineCachedAtIso(null);
        void saveOfflineSnapshot(
          "dashboard",
          `${activeRestaurant.id}_${selectedDate}`,
          res,
        );
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        const cached = await loadOfflineSnapshot<DashboardResponseData>(
          "dashboard",
          `${activeRestaurant.id}_${selectedDate}`,
        );
        if (cached) {
          setDashboard(cached.payload);
          setOfflineCachedAtIso(cached.cachedAtIso);
          setErrorText(null);
        } else {
          setErrorText(
            err instanceof ApiClientError || err instanceof Error
              ? err.message
              : isEn
                ? "Unable to load today's service."
                : "Erreur lors du chargement du service.",
          );
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [api, activeRestaurant, allowDashboard, selectedDate, isEn],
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
    const actionKey = `${reservationId}:${action}`;
    setBusyActionKey(actionKey);
    setErrorText(null);
    try {
      await api.runReservationAction(activeRestaurant.id, reservationId, action, {
        expectedVersion: version,
      });
      await loadDashboard(true);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        await loadDashboard(true);
      }
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Unable to run this action."
            : "Impossible d'exécuter l'action.",
      );
    } finally {
      setBusyActionKey(null);
    }
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={activeRestaurant?.name ?? (isEn ? "Today's service" : "Service du jour")}
        subtitle={
          activeRestaurant
            ? `${activeRestaurant.currentPlanCode.toUpperCase()} · ${formatRoleLabel(activeRestaurant.roleCode, locale)}`
            : isEn
              ? "No active venue"
              : "Aucun établissement actif"
        }
        logoUri={activeLogoUri}
        rightSlot={
          hasPermission("reservation:create") ? (
            <AppPressable
              accessibilityRole="button"
              accessibilityLabel={isEn ? "Create new booking" : "Créer une réservation"}
              onPress={() => router.push("/reservations/new")}
              style={styles.newBtn}
            >
              <Ionicons name="add" size={18} color={tokens.onBrandAccent} />
              <Text style={styles.newBtnText}>{isEn ? "Book" : "Réserver"}</Text>
            </AppPressable>
          ) : null
        }
      />

      <ScrollView
        style={styles.body}
        contentContainerStyle={[
          styles.content,
          isTablet ? styles.contentTablet : null,
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadDashboard(true)}
            tintColor={tokens.brandPrimary}
            colors={[tokens.brandAccent]}
            progressBackgroundColor={tokens.surface}
          />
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
              {allowQrScanner ? (
                <AppPressable
                  accessibilityRole="button"
                  onPress={() => router.push("/scanner")}
                  style={styles.toolPillPrimary}
                >
                  <Ionicons name="qr-code-outline" size={15} color={tokens.onBrandAccent} />
                  <Text style={styles.toolPillPrimaryText}>
                    {isEn ? "QR Check-in" : "Check-in QR"}
                  </Text>
                </AppPressable>
              ) : null}
              <AppPressable
                accessibilityRole="button"
                onPress={() => router.push("/menu-86")}
                style={styles.toolPill}
              >
                <Ionicons name="restaurant-outline" size={15} color={tokens.ink} />
                <Text style={styles.toolPillText}>
                  {isEn ? "86 Menu" : "Carte (86)"}
                </Text>
              </AppPressable>
              {hasMultipleVenues ? (
                <AppPressable
                  accessibilityRole="button"
                  onPress={() => router.push("/group")}
                  style={styles.toolPill}
                >
                  <Ionicons name="business-outline" size={15} color={tokens.ink} />
                  <Text style={styles.toolPillText}>
                    {isEn ? "Group" : "Groupe"}
                  </Text>
                </AppPressable>
              ) : allowLiveFloor ? (
                <AppPressable
                  accessibilityRole="button"
                  onPress={() => router.push("/(tabs)/floor")}
                  style={styles.toolPill}
                >
                  <Ionicons name="grid-outline" size={15} color={tokens.ink} />
                  <Text style={styles.toolPillText}>
                    {isEn ? "Live Floor" : "Salle Direct"}
                  </Text>
                </AppPressable>
              ) : null}
            </View>

            <DateBar
              date={selectedDate}
              todayDate={todayDate}
              onChangeDate={setSelectedDate}
            />

            <RestaurantStatusBanner />
            <OfflineBanner cachedAtIso={offlineCachedAtIso} timeZone={timeZone} />
            {errorText ? (
              <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
                {errorText}
              </Text>
            ) : null}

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
                    accentColor={tokens.info}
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
                  {allowReservations ? (
                    <AppPressable
                      accessibilityRole="button"
                      onPress={() => router.push("/(tabs)/reservations")}
                      style={styles.inlineLinkBtn}
                    >
                      <Text style={styles.sectionAction}>{isEn ? "See all" : "Tout voir"}</Text>
                    </AppPressable>
                  ) : null}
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
                      const rowBusy = busyActionKey?.startsWith(`${item.id}:`) ?? false;
                      const canCheckIn =
                        item.state === "confirmed" && hasPermission("reservation:checkin");
                      const canSeat =
                        (item.state === "confirmed" || item.state === "checked_in") &&
                        hasPermission("reservation:seat");
                      const canConfirm =
                        item.state === "pending" && hasPermission("reservation:confirm");

                      return (
                        <AppPressable
                          key={item.id}
                          accessibilityRole="button"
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
                                <AppPressable
                                  accessibilityRole="button"
                                  accessibilityState={{
                                    disabled: rowBusy,
                                    busy: busyActionKey === `${item.id}:confirm`,
                                  }}
                                  disabled={rowBusy}
                                  onPress={() =>
                                    void handleQuickAction(item.id, item.version, "confirm")
                                  }
                                  style={styles.quickBtnPrimary}
                                >
                                  <Text style={styles.quickBtnPrimaryText}>
                                    {busyActionKey === `${item.id}:confirm`
                                      ? "..."
                                      : isEn
                                        ? "Confirm"
                                        : "Confirmer"}
                                  </Text>
                                </AppPressable>
                              ) : null}
                              {canCheckIn ? (
                                <AppPressable
                                  accessibilityRole="button"
                                  accessibilityState={{
                                    disabled: rowBusy,
                                    busy: busyActionKey === `${item.id}:check-in`,
                                  }}
                                  disabled={rowBusy}
                                  onPress={() =>
                                    void handleQuickAction(item.id, item.version, "check-in")
                                  }
                                  style={styles.quickBtnSecondary}
                                >
                                  <Text style={styles.quickBtnSecondaryText}>
                                    {busyActionKey === `${item.id}:check-in`
                                      ? "..."
                                      : isEn
                                        ? "Check in"
                                        : "Arrivée"}
                                  </Text>
                                </AppPressable>
                              ) : null}
                              {canSeat ? (
                                <AppPressable
                                  accessibilityRole="button"
                                  accessibilityState={{
                                    disabled: rowBusy,
                                    busy: busyActionKey === `${item.id}:seat`,
                                  }}
                                  disabled={rowBusy}
                                  onPress={() =>
                                    void handleQuickAction(item.id, item.version, "seat")
                                  }
                                  style={styles.quickBtnPrimary}
                                >
                                  <Text style={styles.quickBtnPrimaryText}>
                                    {busyActionKey === `${item.id}:seat`
                                      ? "..."
                                      : isEn
                                        ? "Seat"
                                        : "Installer"}
                                  </Text>
                                </AppPressable>
                              ) : null}
                            </View>
                          ) : null}
                        </AppPressable>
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
    contentTablet: {
      width: "100%",
      maxWidth: 860,
      alignSelf: "center",
    },
    toolsRow: {
      flexDirection: "row",
      gap: ROS_SPACING.sm,
    },
    toolPillPrimary: {
      flex: 1,
      minHeight: 42,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 10,
      borderRadius: ROS_RADIUS.md,
      backgroundColor: tokens.brandAccent,
    },
    toolPillPrimaryText: {
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onBrandAccent,
      fontSize: 12,
    },
    toolPill: {
      flex: 1,
      minHeight: 42,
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
      fontFamily: ROS_FONTS.bold,
      color: tokens.ink,
      fontSize: 12,
    },
    newBtn: {
      minHeight: 40,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      backgroundColor: tokens.brandAccent,
      paddingHorizontal: ROS_SPACING.md,
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.pill,
    },
    newBtnText: {
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onBrandAccent,
      fontSize: 13,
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
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.ink,
    },
    quotaCount: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 13,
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
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 16,
      color: tokens.ink,
    },
    inlineLinkBtn: {
      minHeight: 36,
      justifyContent: "center",
      paddingHorizontal: 4,
    },
    sectionAction: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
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
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 12,
      color: tokens.brandPrimary,
    },
    arrivalName: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 16,
      color: tokens.ink,
    },
    arrivalMeta: {
      fontFamily: ROS_FONTS.regular,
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
      minHeight: 42,
      backgroundColor: tokens.brandAccent,
      borderRadius: ROS_RADIUS.sm,
      alignItems: "center",
      justifyContent: "center",
    },
    quickBtnPrimaryText: {
      fontFamily: ROS_FONTS.bold,
      color: tokens.onBrandAccent,
      fontSize: 13,
    },
    quickBtnSecondary: {
      flex: 1,
      minHeight: 42,
      backgroundColor: tokens.surfaceSubtle,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.sm,
      alignItems: "center",
      justifyContent: "center",
    },
    quickBtnSecondaryText: {
      fontFamily: ROS_FONTS.bold,
      color: tokens.ink,
      fontSize: 13,
    },
  });
}
