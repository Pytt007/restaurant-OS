import { Ionicons } from "@expo/vector-icons";
import type { StaffDigitalMenuOverviewData } from "@ros/contracts";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { EmptyState } from "../src/components/EmptyState";
import { OfflineBanner } from "../src/components/OfflineBanner";
import { ScreenHeader } from "../src/components/ScreenHeader";
import { useAuth } from "../src/lib/auth-context";
import { resolveRestaurantLogoUri } from "../src/lib/config";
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
  const { api, activeRestaurant, apiBaseUrl } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const [menu, setMenu] = useState<StaffDigitalMenuOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const loadMenu = useCallback(
    async (isRefresh = false) => {
      if (!activeRestaurant) {
        setLoading(false);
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
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        setErrorText(
          err instanceof Error
            ? err.message
            : isEn
              ? "Unable to load QR menu."
              : "Impossible de charger la carte QR.",
        );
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
      await api.toggleMenuItemAvailability(
        activeRestaurant.id,
        itemId,
        nextAvailable,
      );
      await loadMenu(true);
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

  return (
    <SafeAreaView style={styles.safeArea} edges={["top", "bottom"]}>
      <ScreenHeader
        title={isEn ? "QR Menu & 86 Toggle" : "Carte QR & Ruptures (86)"}
        subtitle={
          isEn
            ? "1-tap sold-out syncs live QR menu & WhatsApp AI"
            : "Rupture 1-tap synchronisée avec le Menu QR & l'IA WhatsApp"
        }
        logoUri={activeLogoUri}
        rightSlot={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isEn ? "Close" : "Fermer"}
            onPress={() => router.back()}
            style={styles.closeBtn}
          >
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
            onRefresh={() => void loadMenu(true)}
            tintColor={tokens.brandPrimary}
            colors={[tokens.brandAccent]}
            progressBackgroundColor={tokens.surface}
          />
        }
      >
        <OfflineBanner timeZone={activeRestaurant?.timezone ?? "Africa/Abidjan"} />

        {errorText ? (
          <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
            {errorText}
          </Text>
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
        ) : (
          menu.categories.map((cat) => (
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
                        value={item.isAvailable}
                        disabled={!menu.permissions.canWrite}
                        onValueChange={(next) =>
                          void handleToggleItem(item.id, next)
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
