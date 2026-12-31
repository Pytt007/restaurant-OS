import { Ionicons } from "@expo/vector-icons";
import React, { useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../lib/auth-context";
import { formatLocalTime } from "../lib/reservation-helpers";
import { useMobilePreferences } from "../theme/preferences-context";
import { ROS_FONTS, ROS_RADIUS, ROS_SPACING } from "../theme/tokens";
import { AppPressable } from "./AppPressable";

export function OfflineBanner({
  cachedAtIso,
  timeZone = "Africa/Abidjan",
}: {
  cachedAtIso?: string | null;
  timeZone?: string;
}) {
  const { isOfflineBoot, refreshMe } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const [retrying, setRetrying] = useState(false);

  if (!cachedAtIso && !isOfflineBoot) return null;

  async function handleRetry() {
    setRetrying(true);
    try {
      await refreshMe();
    } catch {
      // Reste en mode hors-ligne
    } finally {
      setRetrying(false);
    }
  }

  const label = cachedAtIso
    ? isEn
      ? `Offline cache · Last sync ${formatLocalTime(cachedAtIso, timeZone)}`
      : `Mode hors-ligne · Dernière synchro ${formatLocalTime(cachedAtIso, timeZone)}`
    : isEn
      ? "Offline session · Permissions loaded from cache"
      : "Session hors-ligne · Droits chargés depuis le cache";

  return (
    <View
      accessibilityLiveRegion="polite"
      style={[
        styles.banner,
        {
          backgroundColor: tokens.brandCream,
          borderColor: tokens.pendingBorder,
        },
      ]}
    >
      <Ionicons name="flash-outline" size={16} color={tokens.brandPrimary} />
      <Text style={[styles.text, { color: tokens.brandPrimary }]} numberOfLines={2}>
        {label}
      </Text>
      {isOfflineBoot ? (
        <AppPressable
          accessibilityRole="button"
          accessibilityLabel={isEn ? "Retry connection" : "Réessayer la connexion"}
          disabled={retrying}
          onPress={() => void handleRetry()}
          style={[
            styles.retryBtn,
            { backgroundColor: tokens.surface, borderColor: tokens.pendingBorder },
          ]}
        >
          {retrying ? (
            <ActivityIndicator size="small" color={tokens.brandPrimary} />
          ) : (
            <Text style={[styles.retryText, { color: tokens.brandPrimary }]}>
              {isEn ? "Retry" : "Réessayer"}
            </Text>
          )}
        </AppPressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: ROS_SPACING.sm,
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: ROS_SPACING.md,
    borderRadius: ROS_RADIUS.md,
  },
  text: {
    flex: 1,
    fontFamily: ROS_FONTS.bold,
    fontSize: 12,
  },
  retryBtn: {
    minHeight: 40,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderRadius: ROS_RADIUS.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  retryText: {
    fontFamily: ROS_FONTS.extrabold,
    fontSize: 12,
  },
});
