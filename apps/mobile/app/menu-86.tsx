import { Ionicons } from "@expo/vector-icons";
import type { StaffDigitalMenuOverviewData } from "@ros/contracts";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AppPressable } from "../src/components/AppPressable";
import { EmptyState } from "../src/components/EmptyState";
import { OfflineBanner } from "../src/components/OfflineBanner";
import { RestaurantStatusBanner } from "../src/components/RestaurantStatusBanner";
import { ScreenHeader } from "../src/components/ScreenHeader";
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

export default function MenuSoldOutQuickScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const isTablet = windowWidth >= 768;
  const { api, activeRestaurant, apiBaseUrl } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const [menu, setMenu] = useState<StaffDigitalMenuOverviewData | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [offlineCachedAtIso, setOfflineCachedAtIso] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const loadMenu = useCallback(
    async (isRefresh = false) => {
      if (!activeRestaurant) {
        setLoading(false);
        setRefreshing(false);
        return;
      }
      const seq = ++reqSeqRef.current;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setErrorText(null);
      try {
        const res = await api.getDigitalMenu(activeRestaurant.id);
        if (seq !== reqSeqRef.current) return;
        setMenu(res);
        setOfflineCachedAtIso(null);
        void saveOfflineSnapshot("digital_menu", activeRestaurant.id, res);
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        const cached = await loadOfflineSnapshot<StaffDigitalMenuOverviewData>(
          "digital_menu",
          activeRestaurant.id,
        );
        if (cached) {
          setMenu(cached.payload);
          setOfflineCachedAtIso(cached.cachedAtIso);
          setErrorText(null);
        } else {
          setErrorText(
            err instanceof Error
              ? err.message
              : isEn
                ? "Unable to load QR menu."
                : "Impossible de charger la carte QR.",
          );
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [api, activeRestaurant, isEn],
  );

  useFocusEffect(
    useCallback(() => {
      void loadMenu(false);
    }, [loadMenu]),
  );

  async function handleToggleItem(itemId: string, nextAvailable: boolean) {
    if (!activeRestaurant) return;
    setTogglingId(itemId);
    setErrorText(null);
    try {
      const out = await api.toggleMenuItemAvailability(
        activeRestaurant.id,
        itemId,
        nextAvailable,
      );
      setMenu((prev) => {
        if (!prev) return prev;
        const nextMenu: StaffDigitalMenuOverviewData = {
          ...prev,
          categories: prev.categories.map((cat) => ({
            ...cat,
            items: cat.items.map((it) =>
              it.id === itemId ? { ...it, isAvailable: out.item.isAvailable } : it,
            ),
          })),
        };
        void saveOfflineSnapshot("digital_menu", activeRestaurant.id, nextMenu);
        return nextMenu;
      });
    } catch (err) {
      setErrorText(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to update dish availability."
            : "Mise à jour impossible.",
      );
    } finally {
      setTogglingId(null);
    }
  }

  const filteredCategories = useMemo(() => {
    if (!menu) return [];
    const needle = searchQuery.trim().toLowerCase();
    if (!needle) return menu.categories;
    return menu.categories
      .map((cat) => ({
        ...cat,
        items: cat.items.filter((item) => {
          const hay = `${item.nameFr} ${item.nameEn ?? ""} ${cat.nameFr} ${cat.nameEn ?? ""}`.toLowerCase();
          return hay.includes(needle);
        }),
      }))
      .filter((cat) => cat.items.length > 0);
  }, [menu, searchQuery]);

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "QR Menu & 86 Toggle" : "Carte QR & Ruptures (86)"}
        subtitle={
          isEn
            ? "1-tap sold-out syncs live QR menu & WhatsApp AI"
            : "Rupture 1-tap synchronisée avec le Menu QR & l'IA WhatsApp"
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
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadMenu(true)}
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
                ? "Select an active venue before managing dish availability."
                : "Sélectionnez un établissement actif avant de gérer les ruptures de carte."
            }
          />
        ) : (
          <>
            <RestaurantStatusBanner />
            <OfflineBanner
              cachedAtIso={offlineCachedAtIso}
              timeZone={activeRestaurant.timezone ?? "Africa/Abidjan"}
            />

            {errorText ? (
              <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
                {errorText}
              </Text>
            ) : null}

            {menu && !menu.permissions.canWrite ? (
              <View style={styles.readOnlyBanner}>
                <Ionicons name="information-circle-outline" size={17} color={tokens.info} />
                <Text style={styles.readOnlyText}>
                  {isEn
                    ? "Read-only view — table & menu edit permission is required to toggle 86 items."
                    : "Consultation seule — le droit de gestion tables & carte est requis pour basculer une rupture (86)."}
                </Text>
              </View>
            ) : null}

            {menu && menu.categories.length > 0 ? (
              <View style={styles.searchBox}>
                <Ionicons name="search-outline" size={18} color={tokens.textMuted} />
                <TextInput
                  accessibilityLabel={
                    isEn ? "Search dish or category" : "Rechercher un plat ou une catégorie"
                  }
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholder={
                    isEn ? "Filter dish or category…" : "Filtrer un plat ou une catégorie…"
                  }
                  placeholderTextColor={tokens.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                  style={styles.searchInput}
                />
                {searchQuery.length > 0 ? (
                  <AppPressable
                    accessibilityRole="button"
                    accessibilityLabel={isEn ? "Clear search" : "Effacer la recherche"}
                    onPress={() => setSearchQuery("")}
                    style={styles.clearBtn}
                  >
                    <Ionicons name="close-circle" size={20} color={tokens.textMuted} />
                  </AppPressable>
                ) : null}
              </View>
            ) : null}

            {loading && !menu ? (
              <View style={styles.loaderBox}>
                <ActivityIndicator size="large" color={tokens.brandPrimary} />
              </View>
            ) : !menu || menu.categories.length === 0 ? (
              <EmptyState
                icon="restaurant-outline"
                title={isEn ? "No dishes configured yet" : "Aucun plat dans la carte QR"}
                description={
                  isEn
                    ? "Add your categories and dishes from /app/carte on the web app to toggle sold-out status from mobile."
                    : "Ajoutez vos catégories et plats depuis /app/carte sur le Web pour gérer les ruptures en 1 tap depuis la cuisine ou la salle."
                }
              />
            ) : filteredCategories.length === 0 ? (
              <EmptyState
                icon="search-outline"
                title={isEn ? "No matching dish" : "Aucun plat correspondant"}
                description={
                  isEn
                    ? "Try a different keyword or clear the search filter."
                    : "Essayez un autre mot-clé ou effacez le filtre de recherche."
                }
              />
            ) : (
              filteredCategories.map((cat) => (
                <View key={cat.id} style={styles.card}>
                  <Text style={styles.catTitle}>
                    {isEn && cat.nameEn ? cat.nameEn : cat.nameFr}
                  </Text>
                  {cat.items.map((item) => {
                    const busy = togglingId === item.id;
                    const itemName = isEn && item.nameEn ? item.nameEn : item.nameFr;
                    return (
                      <View key={item.id} style={styles.itemRow}>
                        <View style={styles.itemInfo}>
                          <Text
                            style={[
                              styles.itemName,
                              !item.isAvailable ? styles.itemSoldOut : null,
                            ]}
                          >
                            {itemName}
                          </Text>
                          <Text style={styles.itemMeta}>
                            {formatXofMobile(item.priceXof, locale)} ·{" "}
                            {item.isAvailable
                              ? isEn
                                ? "Available"
                                : "Disponible"
                              : isEn
                                ? "SOLD OUT (86)"
                                : "ÉPUISÉ (86)"}
                          </Text>
                        </View>
                        {busy ? (
                          <ActivityIndicator size="small" color={tokens.brandPrimary} />
                        ) : (
                          <Switch
                            accessibilityLabel={
                              isEn
                                ? `Toggle availability for ${itemName}`
                                : `Basculer la disponibilité de ${itemName}`
                            }
                            accessibilityState={{
                              checked: item.isAvailable,
                              disabled: !menu.permissions.canWrite,
                            }}
                            value={item.isAvailable}
                            disabled={!menu.permissions.canWrite}
                            onValueChange={(next) =>
                              void handleToggleItem(item.id, next)
                            }
                            thumbColor={
                              item.isAvailable ? tokens.onBrandAccent : tokens.surface
                            }
                            trackColor={{
                              false: tokens.dangerBorder,
                              true: tokens.brandAccent,
                            }}
                          />
                        )}
                      </View>
                    );
                  })}
                </View>
              ))
            )}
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
      maxWidth: 860,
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
    readOnlyBanner: {
      flexDirection: "row",
      alignItems: "center",
      gap: ROS_SPACING.sm,
      backgroundColor: tokens.infoBg,
      borderColor: tokens.infoBorder,
      borderWidth: 1,
      borderRadius: ROS_RADIUS.md,
      paddingVertical: 9,
      paddingHorizontal: ROS_SPACING.md,
    },
    readOnlyText: {
      flex: 1,
      fontFamily: ROS_FONTS.semibold,
      fontSize: 12,
      color: tokens.info,
      lineHeight: 17,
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
      paddingLeft: ROS_SPACING.md,
      paddingRight: 4,
    },
    searchInput: {
      flex: 1,
      fontFamily: ROS_FONTS.regular,
      fontSize: 14,
      color: tokens.ink,
      paddingVertical: 8,
    },
    clearBtn: {
      width: 40,
      height: 40,
      alignItems: "center",
      justifyContent: "center",
    },
    card: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.md,
      gap: ROS_SPACING.sm,
    },
    catTitle: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 14,
      color: tokens.brandPrimary,
      textTransform: "uppercase",
    },
    itemRow: {
      minHeight: 48,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: ROS_SPACING.sm,
      paddingVertical: 6,
      borderTopWidth: 1,
      borderTopColor: tokens.borderSubtle,
    },
    itemInfo: { flex: 1 },
    itemName: { fontFamily: ROS_FONTS.bold, fontSize: 15, color: tokens.ink },
    itemSoldOut: { textDecorationLine: "line-through", color: tokens.danger },
    itemMeta: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 12,
      color: tokens.textMuted,
      marginTop: 2,
    },
  });
}
