import { Ionicons } from "@expo/vector-icons";
import type {
  GroupConsolidatedOverviewDto,
  GroupOverviewPeriodDto,
} from "@ros/contracts";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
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
import { KpiCard } from "../src/components/KpiCard";
import { ScreenHeader } from "../src/components/ScreenHeader";
import { StatusBadge } from "../src/components/StatusBadge";
import { useAuth } from "../src/lib/auth-context";
import { formatXofMobile } from "../src/lib/qr-code-parser";
import { useMobilePreferences } from "../src/theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING, type RosMobilePalette } from "../src/theme/tokens";

export default function GroupConsolidatedMobileScreen() {
  const router = useRouter();
  const { api, activeRestaurant, switchRestaurant } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);

  const [period, setPeriod] = useState<GroupOverviewPeriodDto>("30d");
  const [data, setData] = useState<GroupConsolidatedOverviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const loadGroup = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setErrorText(null);
      try {
        const res = await api.getGroupOverview(period);
        setData(res);
      } catch (err) {
        setErrorText(
          err instanceof Error
            ? err.message
            : "Impossible de charger la vue Groupe.",
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [api, period],
  );

  useEffect(() => {
    void loadGroup(false);
  }, [loadGroup]);

  async function handleOpenVenue(restaurantId: string) {
    setSwitchingId(restaurantId);
    try {
      if (restaurantId !== activeRestaurant?.id) {
        await switchRestaurant(restaurantId);
      }
      router.replace("/(tabs)");
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Bascule impossible.");
    } finally {
      setSwitchingId(null);
    }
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
        rightSlot={
          <Pressable onPress={() => router.back()} style={styles.closeBtn}>
            <Ionicons name="close" size={20} color={tokens.brandGold} />
          </Pressable>
        }
      />

      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadGroup(true)}
          />
        }
      >
        <View style={styles.periodRow}>
          {(["today", "7d", "30d", "90d"] as const).map((p) => {
            const active = period === p;
            return (
              <Pressable
                key={p}
                onPress={() => setPeriod(p)}
                style={[styles.periodChip, active ? styles.periodChipActive : null]}
              >
                <Text
                  style={[
                    styles.periodChipText,
                    active ? styles.periodChipTextActive : null,
                  ]}
                >
                  {p === "today" ? "24h" : p}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}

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
                hint={`${data.totals.periodBookings} résa`}
              />
              <KpiCard
                label={isEn ? "POS Revenue" : "CA Additions POS"}
                value={formatXofMobile(data.totals.posRevenueXof, locale)}
                hint={`+ ${formatXofMobile(data.totals.depositsCollectedXof, locale)} acomptes`}
                accentColor={tokens.brandPrimary}
              />
              <KpiCard
                label={isEn ? "Group Rating" : "Satisfaction Groupe"}
                value={
                  data.totals.averageRating !== null
                    ? `${data.totals.averageRating.toFixed(2)} ★`
                    : "—"
                }
                hint={`No-Show : ${data.totals.noShowRatePct}%`}
                accentColor={tokens.success}
              />
            </View>

            <Text style={styles.sectionTitle}>
              {isEn ? "Performance by venue" : "Comparatif par établissement"}
            </Text>
            {data.venues.map((v) => (
              <Pressable
                key={v.restaurantId}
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
                    CA : {formatXofMobile(v.posRevenueXof, locale)}
                  </Text>
                  <Text style={styles.openLink}>
                    {switchingId === v.restaurantId
                      ? "..."
                      : isEn
                        ? "Switch & Open →"
                        : "Ouvrir →"}
                  </Text>
                </View>
              </Pressable>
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
    content: { padding: ROS_SPACING.lg, gap: ROS_SPACING.md, paddingBottom: 36 },
    closeBtn: {
      width: 36,
      height: 36,
      borderRadius: ROS_RADIUS.pill,
      backgroundColor: tokens.shellSurface,
      alignItems: "center",
      justifyContent: "center",
    },
    periodRow: { flexDirection: "row", gap: ROS_SPACING.sm },
    periodChip: {
      flex: 1,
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
    periodChipText: { fontSize: 12, fontWeight: "800", color: tokens.textMuted },
    periodChipTextActive: { color: "#111111" },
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
    kpiGrid: { flexDirection: "row", flexWrap: "wrap", gap: ROS_SPACING.sm },
    sectionTitle: {
      fontSize: 15,
      fontWeight: "800",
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
    venueName: { fontSize: 15, fontWeight: "800", color: tokens.ink },
    venueMeta: { fontSize: 12, color: tokens.textMuted },
    revText: { fontSize: 13, fontWeight: "800", color: tokens.ink },
    openLink: { fontSize: 13, fontWeight: "800", color: tokens.brandPrimary },
  });
}
