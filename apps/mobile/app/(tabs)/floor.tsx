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
  TABLE_STATUS_META,
  formatLocalDate,
  type FloorTableStatus,
} from "../../src/lib/reservation-helpers";
import { ROS_RADIUS, ROS_SPACING, ROS_TOKENS } from "../../src/theme/tokens";

export default function FloorScreen() {
  const router = useRouter();
  const { api, activeRestaurant } = useAuth();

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
        title="Salle en direct"
        subtitle={
          floor?.occupancy?.serviceName
            ? `${floor.occupancy.serviceName} · ${floor.restaurant.name}`
            : activeRestaurant?.name ?? "Zones & Tables"
        }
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
                  Tous services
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
                  Toutes zones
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
              const meta = TABLE_STATUS_META[statusKey];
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
              <ActivityIndicator size="large" color={ROS_TOKENS.brandPrimary} />
            </View>
          ) : visibleTables.length === 0 ? (
            <EmptyState
              icon="grid-outline"
              title="Aucune table dans cette zone"
              description="Configurez vos zones et tables depuis l'application web ou changez de filtre."
            />
          ) : (
            visibleTables.map((t) => {
              const entry = tableStatuses[t.id];
              const stKey: FloorTableStatus = entry?.status ?? (t.isActive ? "free" : "inactive");
              const meta = TABLE_STATUS_META[stKey];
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
                        {t.zoneName} · {t.minCapacity}–{t.maxCapacity} places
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
                        {res.customerName} ({res.partySize} couverts) · {res.localStartTime}–
                        {res.localEndTime}
                      </Text>
                      <Text style={styles.linkedResRef}>
                        Réf {res.publicReference} · Toucher pour gérer →
                      </Text>
                    </View>
                  ) : blk ? (
                    <Text style={styles.blockReason}>
                      Blocage : {blk.reason || "Maintenance / occupation manuelle"}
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
    borderColor: ROS_TOKENS.border,
    backgroundColor: ROS_TOKENS.surface,
  },
  chipActive: {
    backgroundColor: ROS_TOKENS.shellBg,
    borderColor: ROS_TOKENS.shellBg,
  },
  chipText: {
    fontSize: 12,
    fontWeight: "700",
    color: ROS_TOKENS.textMuted,
  },
  chipTextActive: {
    color: ROS_TOKENS.brandGold,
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
    backgroundColor: ROS_TOKENS.dangerBg,
    borderColor: ROS_TOKENS.dangerBorder,
    borderWidth: 1,
    color: ROS_TOKENS.danger,
    padding: ROS_SPACING.md,
    borderRadius: ROS_RADIUS.md,
    fontSize: 13,
    fontWeight: "600",
  },
  tableCard: {
    backgroundColor: ROS_TOKENS.surface,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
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
    color: ROS_TOKENS.ink,
  },
  tableSub: {
    fontSize: 12,
    color: ROS_TOKENS.textMuted,
    marginTop: 2,
  },
  linkedResBox: {
    backgroundColor: ROS_TOKENS.surfaceSubtle,
    borderWidth: 1,
    borderColor: ROS_TOKENS.borderSubtle,
    borderRadius: ROS_RADIUS.sm,
    padding: ROS_SPACING.sm,
  },
  linkedResTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: ROS_TOKENS.ink,
  },
  linkedResRef: {
    fontSize: 11,
    fontWeight: "700",
    color: ROS_TOKENS.brandPrimary,
    marginTop: 2,
  },
  blockReason: {
    fontSize: 12,
    color: ROS_TOKENS.danger,
    fontWeight: "600",
  },
});
