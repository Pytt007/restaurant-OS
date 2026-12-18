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
  RESERVATION_STATE_META,
  formatLocalDate,
  formatLocalTime,
} from "../../src/lib/reservation-helpers";
import { ROS_RADIUS, ROS_SPACING, ROS_TOKENS } from "../../src/theme/tokens";

const STATE_FILTERS = [
  { key: "active", label: "Actives" },
  { key: "pending", label: "En attente" },
  { key: "confirmed", label: "Confirmées" },
  { key: "seated", label: "Installées" },
  { key: "all", label: "Toutes" },
] as const;

export default function ReservationsListScreen() {
  const router = useRouter();
  const { api, activeRestaurant, hasPermission } = useAuth();

  const timeZone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayDate = formatLocalDate(new Date(), timeZone);
  const [selectedDate, setSelectedDate] = useState(todayDate);
  const [stateFilter, setStateFilter] = useState<string>("active");
  const [searchText, setSearchText] = useState("");

  const [items, setItems] = useState<OperationalReservationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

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
      } catch (err) {
        setErrorText(
          err instanceof ApiClientError || err instanceof Error
            ? err.message
            : "Impossible de charger les réservations.",
        );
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
        title="Réservations"
        subtitle={activeRestaurant?.name ?? "Liste opérationnelle"}
        rightSlot={
          hasPermission("reservation:create") ? (
            <Pressable
              onPress={() => router.push("/reservations/new")}
              style={styles.newBtn}
            >
              <Ionicons name="add" size={18} color={ROS_TOKENS.shellBg} />
              <Text style={styles.newBtnText}>Nouvelle</Text>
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
            <Ionicons name="search-outline" size={18} color={ROS_TOKENS.textMuted} />
            <TextInput
              style={styles.searchInput}
              value={searchText}
              onChangeText={setSearchText}
              placeholder="Rechercher client, référence ROS-…"
              placeholderTextColor={ROS_TOKENS.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => void loadReservations(false)}
            />
            {searchText.length > 0 ? (
              <Pressable onPress={() => setSearchText("")}>
                <Ionicons name="close-circle" size={18} color={ROS_TOKENS.textMuted} />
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
                    {f.label}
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
          {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}

          {loading && items.length === 0 ? (
            <View style={styles.loaderBox}>
              <ActivityIndicator size="large" color={ROS_TOKENS.brandPrimary} />
            </View>
          ) : items.length === 0 ? (
            <EmptyState
              title="Aucune réservation correspondante"
              description="Ajustez la date, le filtre d'état ou créez une réservation staff."
            />
          ) : (
            items.map((item) => {
              const meta = RESERVATION_STATE_META[item.state];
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
                        {item.partySize} couverts · {item.serviceName}
                        {item.tableLabels.length > 0
                          ? ` · Table ${item.tableLabels.join("+")}`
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
    backgroundColor: ROS_TOKENS.bg,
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
  searchBox: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: ROS_SPACING.sm,
    backgroundColor: ROS_TOKENS.surface,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
    borderRadius: ROS_RADIUS.md,
    paddingHorizontal: ROS_SPACING.md,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: ROS_TOKENS.ink,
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
    borderColor: ROS_TOKENS.border,
    backgroundColor: ROS_TOKENS.surface,
  },
  filterChipActive: {
    backgroundColor: ROS_TOKENS.shellBg,
    borderColor: ROS_TOKENS.shellBg,
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: "700",
    color: ROS_TOKENS.textMuted,
  },
  filterChipTextActive: {
    color: ROS_TOKENS.brandGold,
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
  card: {
    backgroundColor: ROS_TOKENS.surface,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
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
    color: ROS_TOKENS.brandPrimary,
  },
  cardName: {
    fontSize: 16,
    fontWeight: "800",
    color: ROS_TOKENS.ink,
  },
  cardMeta: {
    fontSize: 12,
    color: ROS_TOKENS.textMuted,
  },
});
