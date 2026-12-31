import { Ionicons } from "@expo/vector-icons";
import type { OperationalReservationItem } from "@ros/contracts";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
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
  filterOfflineReservations,
  loadOfflineSnapshot,
  saveOfflineSnapshot,
} from "../../src/lib/offline-snapshot-cache";
import {
  formatLocalDate,
  formatLocalTime,
  getReservationStateMeta,
} from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING, type RosMobilePalette } from "../../src/theme/tokens";

const STATE_FILTERS = [
  { key: "active", fr: "Actives", en: "Active" },
  { key: "pending", fr: "En attente", en: "Pending" },
  { key: "confirmed", fr: "Confirmées", en: "Confirmed" },
  { key: "seated", fr: "Installées", en: "Seated" },
  { key: "all", fr: "Toutes", en: "All" },
] as const;

export default function ReservationsListScreen() {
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
  const [stateFilter, setStateFilter] = useState<string>("active");
  const [searchText, setSearchText] = useState("");

  const [items, setItems] = useState<OperationalReservationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [offlineCachedAtIso, setOfflineCachedAtIso] = useState<string | null>(null);

  useEffect(() => {
    setSelectedDate(formatLocalDate(new Date(), timeZone));
  }, [activeRestaurant?.id, timeZone]);

  const loadReservations = useCallback(
    async (isRefresh = false) => {
      if (!activeRestaurant) {
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setErrorText(null);
      try {
        const query: { date: string; state: string; limit: number; search?: string } = {
          date: selectedDate,
          state: stateFilter,
          limit: 100,
        };
        const trimmedSearch = searchText.trim();
        if (trimmedSearch.length > 0) {
          query.search = trimmedSearch;
        }
        const res = await api.listReservations(activeRestaurant.id, query);
        setItems(res.reservations);
        setOfflineCachedAtIso(null);
        if (trimmedSearch.length === 0) {
          void saveOfflineSnapshot(
            "reservations",
            `${activeRestaurant.id}_${selectedDate}_${stateFilter}`,
            res.reservations,
          );
          if (stateFilter === "active" || stateFilter === "all") {
            void saveOfflineSnapshot(
              "reservations_base",
              `${activeRestaurant.id}_${selectedDate}`,
              res.reservations,
            );
          }
        }
      } catch (err) {
        const exactCached = await loadOfflineSnapshot<OperationalReservationItem[]>(
          "reservations",
          `${activeRestaurant.id}_${selectedDate}_${stateFilter}`,
        );
        const baseCached =
          exactCached ??
          (await loadOfflineSnapshot<OperationalReservationItem[]>(
            "reservations_base",
            `${activeRestaurant.id}_${selectedDate}`,
          ));
        if (baseCached) {
          setItems(
            filterOfflineReservations(baseCached.payload, {
              stateFilter,
              searchText,
            }),
          );
          setOfflineCachedAtIso(baseCached.cachedAtIso);
          setErrorText(null);
        } else {
          setErrorText(
            err instanceof ApiClientError || err instanceof Error
              ? err.message
              : "Impossible de charger les réservations.",
          );
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [api, activeRestaurant, selectedDate, stateFilter, searchText],
  );

  useFocusEffect(
    useCallback(() => {
      void loadReservations(false);
    }, [loadReservations]),
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "Bookings" : "Réservations"}
        subtitle={activeRestaurant?.name ?? (isEn ? "Operations list" : "Liste opérationnelle")}
        logoUri={activeLogoUri}
        rightSlot={
          hasPermission("reservation:create") ? (
            <Pressable
              onPress={() => router.push("/reservations/new")}
              style={styles.newBtn}
            >
              <Ionicons name="add" size={18} color="#111111" />
              <Text style={styles.newBtnText}>{isEn ? "New" : "Nouvelle"}</Text>
            </Pressable>
          ) : null
        }
      />

      <View style={styles.body}>
        <View style={styles.controls}>
          <DateBar
            date={selectedDate}
            todayDate={todayDate}
            onChangeDate={setSelectedDate}
          />

          <View style={styles.searchBox}>
            <Ionicons name="search-outline" size={18} color={tokens.textMuted} />
            <TextInput
              style={styles.searchInput}
              value={searchText}
              onChangeText={setSearchText}
              placeholder={
                isEn ? "Search guest, ROS- reference…" : "Rechercher client, référence ROS-…"
              }
              placeholderTextColor={tokens.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => void loadReservations(false)}
            />
            {searchText.length > 0 ? (
              <Pressable onPress={() => setSearchText("")}>
                <Ionicons name="close-circle" size={18} color={tokens.textMuted} />
              </Pressable>
            ) : null}
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterRow}
          >
            {STATE_FILTERS.map((f) => {
              const selected = stateFilter === f.key;
              return (
                <Pressable
                  key={f.key}
                  onPress={() => setStateFilter(f.key)}
                  style={[styles.filterChip, selected ? styles.filterChipActive : null]}
                >
                  <Text
                    style={[
                      styles.filterChipText,
                      selected ? styles.filterChipTextActive : null,
                    ]}
                  >
                    {isEn ? f.en : f.fr}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        <ScrollView
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadReservations(true)}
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

          {loading && items.length === 0 ? (
            <View style={styles.loaderBox}>
              <ActivityIndicator size="large" color={tokens.brandPrimary} />
            </View>
          ) : items.length === 0 ? (
            <EmptyState
              title={isEn ? "No matching bookings" : "Aucune réservation correspondante"}
              description={
                isEn
                  ? "Adjust the date, status filter, or create a staff booking."
                  : "Ajustez la date, le filtre d'état ou créez une réservation staff."
              }
            />
          ) : (
            items.map((item) => {
              const meta = getReservationStateMeta(item.state, tokens, locale);
              return (
                <Pressable
                  key={item.id}
                  onPress={() => router.push(`/reservations/${item.id}`)}
                  style={styles.card}
                >
                  <View style={styles.cardTop}>
                    <View style={styles.cardLeft}>
                      <Text style={styles.cardTime}>
                        {formatLocalTime(item.startsAt, timeZone)} –{" "}
                        {formatLocalTime(item.endsAt, timeZone)} · {item.publicReference}
                      </Text>
                      <Text style={styles.cardName} numberOfLines={1}>
                        {item.customer.name}
                      </Text>
                      <Text style={styles.cardMeta}>
                        {item.partySize} {isEn ? "guests" : "couverts"} · {item.serviceName}
                        {item.tableLabels.length > 0
                          ? ` · Table ${item.tableLabels.join("+")}`
                          : isEn
                            ? " · Unassigned"
                            : " · Sans table"}
                      </Text>
                    </View>
                    <StatusBadge
                      label={meta.label}
                      color={meta.color}
                      bgColor={meta.bgColor}
                      borderColor={meta.borderColor}
                    />
                  </View>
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
      backgroundColor: tokens.bg,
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
    searchBox: {
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      gap: ROS_SPACING.sm,
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.md,
      paddingHorizontal: ROS_SPACING.md,
    },
    searchInput: {
      flex: 1,
      fontSize: 14,
      color: tokens.ink,
      paddingVertical: 8,
    },
    filterRow: {
      gap: ROS_SPACING.sm,
      paddingVertical: 2,
    },
    filterChip: {
      paddingHorizontal: ROS_SPACING.md,
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.pill,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
    },
    filterChipActive: {
      backgroundColor: tokens.brandAccent,
      borderColor: tokens.brandAccent,
    },
    filterChipText: {
      fontSize: 12,
      fontWeight: "700",
      color: tokens.textMuted,
    },
    filterChipTextActive: {
      color: "#111111",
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
    card: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.md,
    },
    cardTop: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "flex-start",
      gap: ROS_SPACING.sm,
    },
    cardLeft: {
      flex: 1,
      gap: 2,
    },
    cardTime: {
      fontSize: 12,
      fontWeight: "800",
      color: tokens.brandPrimary,
    },
    cardName: {
      fontSize: 16,
      fontWeight: "800",
      color: tokens.ink,
    },
    cardMeta: {
      fontSize: 12,
      color: tokens.textMuted,
    },
  });
}
