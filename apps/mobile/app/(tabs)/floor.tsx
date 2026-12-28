import { useFocusEffect, useRouter } from "expo-router";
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
import { DateBar } from "../../src/components/DateBar";
import { EmptyState } from "../../src/components/EmptyState";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import { ApiClientError, type TablesFloorResponseData } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import {
  formatLocalDate,
  getTableStatusMeta,
  type FloorTableStatus,
} from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING, type RosMobilePalette } from "../../src/theme/tokens";

export default function FloorScreen() {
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
  const [selectedServiceId, setSelectedServiceId] = useState<string | undefined>(undefined);

  const [floor, setFloor] = useState<TablesFloorResponseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    setSelectedDate(formatLocalDate(new Date(), timeZone));
    setSelectedZoneId("all");
    setSelectedServiceId(undefined);
  }, [activeRestaurant?.id, timeZone]);

  const loadFloor = useCallback(
    async (isRefresh = false) => {
      if (!activeRestaurant) {
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setErrorText(null);
      try {
        const res = await api.getTablesWithOccupancy(activeRestaurant.id, {
          date: selectedDate,
          ...(selectedServiceId ? { serviceId: selectedServiceId } : {}),
        });
        setFloor(res);
      } catch (err) {
        setErrorText(
          err instanceof ApiClientError || err instanceof Error
            ? err.message
            : "Impossible de charger le plan de salle.",
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [api, activeRestaurant, selectedDate, selectedServiceId],
  );

  useFocusEffect(
    useCallback(() => {
      void loadFloor(false);
    }, [loadFloor]),
  );

  const tableStatuses = floor?.occupancy?.tableStatuses ?? {};

  const summary = useMemo(() => {
    const counts: Record<FloorTableStatus, number> = {
      free: 0,
      pending: 0,
      occupied: 0,
      blocked: 0,
      inactive: 0,
    };
    for (const t of floor?.tables ?? []) {
      if (selectedZoneId !== "all" && t.zoneId !== selectedZoneId) continue;
      const status = tableStatuses[t.id]?.status ?? (t.isActive ? "free" : "inactive");
      counts[status] += 1;
    }
    return counts;
  }, [floor, tableStatuses, selectedZoneId]);

  const visibleTables = useMemo(() => {
    return (floor?.tables ?? []).filter(
      (t) => selectedZoneId === "all" || t.zoneId === selectedZoneId,
    );
  }, [floor, selectedZoneId]);

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "Live floor" : "Salle en direct"}
        subtitle={
          floor?.occupancy?.serviceName
            ? `${floor.occupancy.serviceName} · ${floor.restaurant.name}`
            : activeRestaurant?.name ?? (isEn ? "Zones & Tables" : "Zones & Tables")
        }
        logoUri={activeLogoUri}
      />

      <View style={styles.body}>
        <View style={styles.controls}>
          <DateBar
            date={selectedDate}
            todayDate={todayDate}
            onChangeDate={(next) => {
              setSelectedDate(next);
              setSelectedServiceId(undefined);
            }}
          />

          {floor?.occupancy?.services && floor.occupancy.services.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipRow}
            >
              <Pressable
                onPress={() => setSelectedServiceId(undefined)}
                style={[styles.chip, !selectedServiceId ? styles.chipActive : null]}
              >
                <Text
                  style={[styles.chipText, !selectedServiceId ? styles.chipTextActive : null]}
                >
                  {isEn ? "All services" : "Tous services"}
                </Text>
              </Pressable>
              {floor.occupancy.services.map((srv) => {
                const active = selectedServiceId === srv.id;
                return (
                  <Pressable
                    key={srv.id}
                    onPress={() => setSelectedServiceId(srv.id)}
                    style={[styles.chip, active ? styles.chipActive : null]}
                  >
                    <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>
                      {srv.serviceName} ({srv.localStart})
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}

          {floor && floor.zones.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipRow}
            >
              <Pressable
                onPress={() => setSelectedZoneId("all")}
                style={[styles.chip, selectedZoneId === "all" ? styles.chipActive : null]}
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
              {floor.zones.map((z) => {
                const active = selectedZoneId === z.id;
                return (
                  <Pressable
                    key={z.id}
                    onPress={() => setSelectedZoneId(z.id)}
                    style={[styles.chip, active ? styles.chipActive : null]}
                  >
                    <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>
                      {z.name}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}

          <View style={styles.summaryRow}>
            {(["free", "pending", "occupied", "blocked"] as const).map((statusKey) => {
              const meta = getTableStatusMeta(statusKey, tokens, locale);
              return (
                <View
                  key={statusKey}
                  style={[
                    styles.summaryPill,
                    { backgroundColor: meta.bgColor, borderColor: meta.borderColor },
                  ]}
                >
                  <Text style={[styles.summaryNum, { color: meta.color }]}>
                    {summary[statusKey]}
                  </Text>
                  <Text style={[styles.summaryLbl, { color: meta.color }]}>{meta.label}</Text>
                </View>
              );
            })}
          </View>
        </View>

        <ScrollView
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => void loadFloor(true)} />
          }
        >
          {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}

          {loading && !floor ? (
            <View style={styles.loaderBox}>
              <ActivityIndicator size="large" color={tokens.brandPrimary} />
            </View>
          ) : visibleTables.length === 0 ? (
            <EmptyState
              icon="grid-outline"
              title={isEn ? "No tables in this zone" : "Aucune table dans cette zone"}
              description={
                isEn
                  ? "Configure your zones and tables from the web app or change filter."
                  : "Configurez vos zones et tables depuis l'application web ou changez de filtre."
              }
            />
          ) : (
            visibleTables.map((t) => {
              const entry = tableStatuses[t.id];
              const stKey: FloorTableStatus = entry?.status ?? (t.isActive ? "free" : "inactive");
              const meta = getTableStatusMeta(stKey, tokens, locale);
              const res = entry?.reservation ?? null;
              const blk = entry?.block ?? null;

              return (
                <Pressable
                  key={t.id}
                  disabled={!res}
                  onPress={() => {
                    if (res) router.push(`/reservations/${res.id}`);
                  }}
                  style={styles.tableCard}
                >
                  <View style={styles.tableTop}>
                    <View style={styles.tableInfo}>
                      <Text style={styles.tableLabel}>{t.label}</Text>
                      <Text style={styles.tableSub}>
                        {t.zoneName} · {t.minCapacity}–{t.maxCapacity}{" "}
                        {isEn ? "seats" : "places"}
                      </Text>
                    </View>
                    <StatusBadge
                      label={meta.label}
                      color={meta.color}
                      bgColor={meta.bgColor}
                      borderColor={meta.borderColor}
                    />
                  </View>

                  {res ? (
                    <View style={styles.linkedResBox}>
                      <Text style={styles.linkedResTitle}>
                        {res.customerName} ({res.partySize} {isEn ? "guests" : "couverts"}) ·{" "}
                        {res.localStartTime}–{res.localEndTime}
                      </Text>
                      <Text style={styles.linkedResRef}>
                        {isEn ? "Ref" : "Réf"} {res.publicReference} ·{" "}
                        {isEn ? "Tap to manage →" : "Toucher pour gérer →"}
                      </Text>
                    </View>
                  ) : blk ? (
                    <Text style={styles.blockReason}>
                      {isEn ? "Blocked" : "Blocage"} :{" "}
                      {blk.reason ||
                        (isEn ? "Maintenance / manual block" : "Maintenance / occupation manuelle")}
                    </Text>
                  ) : null}
                </Pressable>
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
    safeArea: {
      flex: 1,
      backgroundColor: tokens.shellBg,
    },
    body: {
      flex: 1,
      backgroundColor: tokens.bg,
      borderTopLeftRadius: ROS_RADIUS.xl,
      borderTopRightRadius: ROS_RADIUS.xl,
      overflow: "hidden",
    },
    controls: {
      padding: ROS_SPACING.lg,
      paddingBottom: ROS_SPACING.sm,
      gap: ROS_SPACING.sm,
    },
    chipRow: {
      gap: ROS_SPACING.sm,
    },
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
    chipText: {
      fontSize: 12,
      fontWeight: "700",
      color: tokens.textMuted,
    },
    chipTextActive: {
      color: "#111111",
    },
    summaryRow: {
      flexDirection: "row",
      gap: ROS_SPACING.xs,
    },
    summaryPill: {
      flex: 1,
      borderWidth: 1,
      borderRadius: ROS_RADIUS.md,
      paddingVertical: 6,
      alignItems: "center",
    },
    summaryNum: {
      fontSize: 15,
      fontWeight: "800",
    },
    summaryLbl: {
      fontSize: 10,
      fontWeight: "700",
    },
    listContent: {
      paddingHorizontal: ROS_SPACING.lg,
      paddingBottom: 32,
      gap: ROS_SPACING.sm,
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
    tableInfo: {
      flex: 1,
    },
    tableLabel: {
      fontSize: 16,
      fontWeight: "800",
      color: tokens.ink,
    },
    tableSub: {
      fontSize: 12,
      color: tokens.textMuted,
      marginTop: 2,
    },
    linkedResBox: {
      backgroundColor: tokens.surfaceSubtle,
      borderWidth: 1,
      borderColor: tokens.borderSubtle,
      borderRadius: ROS_RADIUS.sm,
      padding: ROS_SPACING.sm,
    },
    linkedResTitle: {
      fontSize: 13,
      fontWeight: "700",
      color: tokens.ink,
    },
    linkedResRef: {
      fontSize: 11,
      fontWeight: "700",
      color: tokens.brandPrimary,
      marginTop: 2,
    },
    blockReason: {
      fontSize: 12,
      color: tokens.danger,
      fontWeight: "600",
    },
  });
}
