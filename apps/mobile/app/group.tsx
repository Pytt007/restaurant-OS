import { Ionicons } from "@expo/vector-icons";
import type {
  GroupConsolidatedOverviewDto,
  GroupOverviewPeriodDto,
} from "@ros/contracts";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AppPressable } from "../src/components/AppPressable";
import { EmptyState } from "../src/components/EmptyState";
import { KpiCard } from "../src/components/KpiCard";
import { OfflineBanner } from "../src/components/OfflineBanner";
import { ScreenHeader } from "../src/components/ScreenHeader";
import { StatusBadge } from "../src/components/StatusBadge";
import { useAuth } from "../src/lib/auth-context";
import { resolveRestaurantLogoUri } from "../src/lib/config";
import { safeNavigateBack } from "../src/lib/navigation";
import {
  loadOfflineSnapshot,
  saveOfflineSnapshot,
} from "../src/lib/offline-snapshot-cache";
import { formatXofMobile } from "../src/lib/qr-code-parser";
import { useMobilePreferences } from "../src/theme/preferences-context";
import {
  ROS_FONTS,
  ROS_RADIUS,
  ROS_SPACING,
  type RosMobilePalette,
} from "../src/theme/tokens";

export default function GroupConsolidatedMobileScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const isTablet = windowWidth >= 768;
  const { api, me, activeRestaurant, apiBaseUrl, switchRestaurant } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const hasMultipleVenues = (me?.restaurants.length ?? 0) > 1;
  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const [period, setPeriod] = useState<GroupOverviewPeriodDto>("30d");
  const [data, setData] = useState<GroupConsolidatedOverviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [offlineCachedAtIso, setOfflineCachedAtIso] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const loadGroup = useCallback(
    async (isRefresh = false) => {
      if (!hasMultipleVenues) {
        setLoading(false);
        setRefreshing(false);
        return;
      }
      const seq = ++reqSeqRef.current;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setErrorText(null);
      try {
        const res = await api.getGroupOverview(period);
        if (seq !== reqSeqRef.current) return;
        setData(res);
        setOfflineCachedAtIso(null);
        void saveOfflineSnapshot("group_overview", period, res);
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        const cached = await loadOfflineSnapshot<GroupConsolidatedOverviewDto>(
          "group_overview",
          period,
        );
        if (cached) {
          setData(cached.payload);
          setOfflineCachedAtIso(cached.cachedAtIso);
          setErrorText(null);
        } else {
          setErrorText(
            err instanceof Error
              ? err.message
              : isEn
                ? "Unable to load Group overview."
                : "Impossible de charger la vue Groupe.",
          );
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [api, period, isEn, hasMultipleVenues],
  );

  useFocusEffect(
    useCallback(() => {
      void loadGroup(false);
    }, [loadGroup]),
  );

  async function handleOpenVenue(restaurantId: string) {
    setSwitchingId(restaurantId);
    try {
      if (restaurantId !== activeRestaurant?.id) {
        await switchRestaurant(restaurantId);
      }
      router.replace("/(tabs)");
    } catch (err) {
      setErrorText(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to switch venue."
            : "Bascule impossible.",
      );
    } finally {
      setSwitchingId(null);
    }
  }

  function formatPeriodLabel(p: GroupOverviewPeriodDto): string {
    if (p === "today") return "24h";
    return isEn ? p : p.replace("d", "j");
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "Group Overview" : "Vue Groupe Multi-Lieux"}
        subtitle={
          isEn
            ? "Consolidated KPIs & Cross-venue VIPs"
            : "KPI consolidés & Clients VIP inter-établissements"
        }
        logoUri={activeLogoUri}
        rightSlot={
          <AppPressable
            accessibilityRole="button"
            accessibilityLabel={isEn ? "Close" : "Fermer"}
            onPress={() => safeNavigateBack(router)}
            style={styles.closeBtn}
          >
            <Ionicons name="close" size={20} color={tokens.brandGold} />
          </AppPressable>
        }
      />

      <ScrollView
        style={styles.body}
        contentContainerStyle={[
          styles.content,
          isTablet ? styles.contentTablet : null,
          { paddingBottom: Math.max(insets.bottom, 16) + 28 },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadGroup(true)}
            tintColor={tokens.brandPrimary}
            colors={[tokens.brandAccent]}
            progressBackgroundColor={tokens.surface}
          />
        }
      >
        <OfflineBanner
          cachedAtIso={offlineCachedAtIso}
          timeZone={activeRestaurant?.timezone ?? "Africa/Abidjan"}
        />

        {!hasMultipleVenues ? (
          <EmptyState
            icon="business-outline"
            title={
              isEn
                ? "Single venue account"
                : "Compte mono-établissement"
            }
            description={
              isEn
                ? "The consolidated Group dashboard is unlocked when your account manages 2 or more venues."
                : "Le dashboard consolidé Groupe s'active dès que votre compte gère au moins 2 établissements."
            }
          />
        ) : (
          <>
            <View style={styles.periodRow}>
              {(["today", "7d", "30d", "90d"] as const).map((p) => {
                const active = period === p;
                return (
                  <AppPressable
                    key={p}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => setPeriod(p)}
                    style={[styles.periodChip, active ? styles.periodChipActive : null]}
                  >
                    <Text
                      style={[
                        styles.periodChipText,
                        active ? styles.periodChipTextActive : null,
                      ]}
                    >
                      {formatPeriodLabel(p)}
                    </Text>
                  </AppPressable>
                );
              })}
            </View>

            {loading && data ? (
              <View style={styles.inlineLoadingRow}>
                <ActivityIndicator size="small" color={tokens.brandPrimary} />
                <Text style={styles.inlineLoadingText}>
                  {isEn
                    ? `Updating ${formatPeriodLabel(period)} period…`
                    : `Mise à jour de la période ${formatPeriodLabel(period)}…`}
                </Text>
              </View>
            ) : null}

            {errorText ? (
              <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
                {errorText}
              </Text>
            ) : null}

            {loading && !data ? (
              <View style={styles.loaderBox}>
                <ActivityIndicator size="large" color={tokens.brandPrimary} />
              </View>
            ) : data ? (
              <>
                <View style={styles.kpiGrid}>
                  <KpiCard
                    label={isEn ? "Venues" : "Établissements"}
                    value={data.totals.venuesCount}
                    hint={
                      isEn
                        ? `Today: ${data.totals.todayCovers} covers`
                        : `Auj. : ${data.totals.todayCovers} couverts`
                    }
                  />
                  <KpiCard
                    label={isEn ? "Period covers" : "Couverts période"}
                    value={data.totals.periodCovers}
                    hint={
                      isEn
                        ? `${data.totals.periodBookings} bookings`
                        : `${data.totals.periodBookings} résa`
                    }
                  />
                  <KpiCard
                    label={isEn ? "POS Revenue" : "CA Additions POS"}
                    value={formatXofMobile(data.totals.posRevenueXof, locale)}
                    hint={
                      isEn
                        ? `+ ${formatXofMobile(data.totals.depositsCollectedXof, locale)} deposits`
                        : `+ ${formatXofMobile(data.totals.depositsCollectedXof, locale)} acomptes`
                    }
                    accentColor={tokens.brandPrimary}
                  />
                  <KpiCard
                    label={isEn ? "Group Rating" : "Satisfaction Groupe"}
                    value={
                      data.totals.averageRating !== null
                        ? `${data.totals.averageRating.toFixed(2)} ★`
                        : "—"
                    }
                    hint={`No-Show: ${data.totals.noShowRatePct}%`}
                    accentColor={tokens.success}
                  />
                </View>

                <Text style={styles.sectionTitle}>
                  {isEn ? "Performance by venue" : "Comparatif par établissement"}
                </Text>
                {data.venues.map((v) => (
                  <AppPressable
                    key={v.restaurantId}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: switchingId === v.restaurantId }}
                    disabled={switchingId === v.restaurantId}
                    onPress={() => void handleOpenVenue(v.restaurantId)}
                    style={styles.card}
                  >
                    <View style={styles.rowBetween}>
                      <View style={styles.flexOne}>
                        <Text style={styles.venueName}>{v.name}</Text>
                        <Text style={styles.venueMeta}>
                          {v.planCode.toUpperCase()} · {v.todayCovers}{" "}
                          {isEn ? "covers today" : "couverts auj."}
                        </Text>
                      </View>
                      <StatusBadge
                        label={`No-Show ${v.noShowRatePct}%`}
                        color={v.noShowRatePct > 10 ? tokens.danger : tokens.success}
                        bgColor={
                          v.noShowRatePct > 10 ? tokens.dangerBg : tokens.successBg
                        }
                        borderColor={
                          v.noShowRatePct > 10
                            ? tokens.dangerBorder
                            : tokens.successBorder
                        }
                      />
                    </View>
                    <View style={styles.rowBetween}>
                      <Text style={styles.revText}>
                        {isEn ? "Rev:" : "CA :"}{" "}
                        {formatXofMobile(v.posRevenueXof, locale)}
                      </Text>
                      <Text style={styles.openLink}>
                        {switchingId === v.restaurantId
                          ? "..."
                          : isEn
                            ? "Switch & Open →"
                            : "Ouvrir →"}
                      </Text>
                    </View>
                  </AppPressable>
                ))}

                {data.crossVenueGuests.length > 0 ? (
                  <>
                    <Text style={styles.sectionTitle}>
                      {isEn
                        ? "Cross-venue VIP guests"
                        : "Clients VIP Multi-Établissements"}
                    </Text>
                    {data.crossVenueGuests.map((g) => (
                      <View key={g.identityKey} style={styles.card}>
                        <View style={styles.rowBetween}>
                          <Text style={styles.venueName}>
                            {g.displayName} {g.isVipTagged ? "★" : ""}
                          </Text>
                          <Text style={styles.revText}>
                            {formatXofMobile(g.totalSpendAcrossGroupXof, locale)}
                          </Text>
                        </View>
                        <Text style={styles.venueMeta}>
                          {g.venuesCount} {isEn ? "venues" : "lieux"} ({g.venueNames.join(" · ")}) ·{" "}
                          {g.totalVisitsAcrossGroup} {isEn ? "visits" : "visites"}
                        </Text>
                      </View>
                    ))}
                  </>
                ) : null}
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
    safeArea: { flex: 1, backgroundColor: tokens.shellBg },
    body: {
      flex: 1,
      backgroundColor: tokens.bg,
      borderTopLeftRadius: ROS_RADIUS.xl,
      borderTopRightRadius: ROS_RADIUS.xl,
    },
    content: { padding: ROS_SPACING.lg, gap: ROS_SPACING.md },
    contentTablet: {
      width: "100%",
      maxWidth: 920,
      alignSelf: "center",
    },
    closeBtn: {
      width: 44,
      height: 44,
      borderRadius: ROS_RADIUS.pill,
      backgroundColor: tokens.shellSurface,
      alignItems: "center",
      justifyContent: "center",
    },
    periodRow: { flexDirection: "row", gap: ROS_SPACING.sm },
    periodChip: {
      flex: 1,
      minHeight: 40,
      justifyContent: "center",
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
      alignItems: "center",
    },
    periodChipActive: {
      backgroundColor: tokens.brandAccent,
      borderColor: tokens.brandAccent,
    },
    periodChipText: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 12,
      color: tokens.textMuted,
    },
    periodChipTextActive: { color: tokens.onBrandAccent },
    inlineLoadingRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      paddingVertical: 2,
    },
    inlineLoadingText: {
      fontFamily: ROS_FONTS.semibold,
      fontSize: 12,
      color: tokens.textMuted,
    },
    loaderBox: { paddingVertical: 48, alignItems: "center" },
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
    kpiGrid: { flexDirection: "row", flexWrap: "wrap", gap: ROS_SPACING.sm },
    sectionTitle: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 15,
      color: tokens.ink,
      marginTop: 4,
    },
    card: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.md,
      gap: 6,
    },
    rowBetween: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: ROS_SPACING.sm,
    },
    flexOne: { flex: 1 },
    venueName: { fontFamily: ROS_FONTS.extrabold, fontSize: 15, color: tokens.ink },
    venueMeta: { fontFamily: ROS_FONTS.regular, fontSize: 12, color: tokens.textMuted },
    revText: { fontFamily: ROS_FONTS.extrabold, fontSize: 13, color: tokens.ink },
    openLink: { fontFamily: ROS_FONTS.extrabold, fontSize: 13, color: tokens.brandPrimary },
  });
}
