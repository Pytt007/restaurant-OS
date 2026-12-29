import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import { ApiClientError } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING, type RosMobilePalette } from "../../src/theme/tokens";

export default function ProfileScreen() {
  const router = useRouter();
  const { me, activeRestaurant, apiBaseUrl, switchRestaurant, refreshMe, signOut } = useAuth();
  const { theme, setTheme, locale, setLocale, tokens } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);

  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const activeLogoUri = activeRestaurant?.logoUrl
    ? activeRestaurant.logoUrl.startsWith("http")
      ? activeRestaurant.logoUrl
      : `${apiBaseUrl.replace(/\/+$/, "")}${activeRestaurant.logoUrl}`
    : null;

  async function handleSwitchRestaurant(restaurantId: string) {
    if (restaurantId === activeRestaurant?.id) return;
    setSwitchingId(restaurantId);
    setErrorText(null);
    try {
      await switchRestaurant(restaurantId);
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Unable to switch venue."
            : "Impossible de changer d'établissement.",
      );
    } finally {
      setSwitchingId(null);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    await signOut();
    setSigningOut(false);
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "Venue & Account" : "Établissement & Compte"}
        subtitle={me?.user.email ?? ""}
        logoUri={activeLogoUri}
        rightSlot={
          <Pressable onPress={() => void refreshMe()} style={styles.refreshBtn}>
            <Ionicons name="refresh" size={18} color={tokens.brandGold} />
          </Pressable>
        }
      />

      <ScrollView style={styles.body} contentContainerStyle={styles.content}>
        {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>
            {isEn ? "Operations & Multi-Venue Hub" : "Outils Salle & Direction Groupe"}
          </Text>
          <Pressable onPress={() => router.push("/scanner")} style={styles.restRow}>
            <View style={styles.restInfo}>
              <Text style={styles.restName}>
                {isEn ? "QR & Ticket Check-in" : "Check-in QR, Billets & Day-Pass"}
              </Text>
              <Text style={styles.restMeta}>ROS-… · EVT-… · PASS-…</Text>
            </View>
            <Ionicons name="qr-code-outline" size={20} color={tokens.brandPrimary} />
          </Pressable>
          <Pressable onPress={() => router.push("/menu-86")} style={styles.restRow}>
            <View style={styles.restInfo}>
              <Text style={styles.restName}>
                {isEn ? "QR Menu & 1-Tap Sold-Out (86)" : "Carte QR & Ruptures 1-Tap (86)"}
              </Text>
              <Text style={styles.restMeta}>
                {isEn ? "Live sync with QR menu & AI" : "Synchronisé avec Menu QR & IA"}
              </Text>
            </View>
            <Ionicons name="restaurant-outline" size={20} color={tokens.brandPrimary} />
          </Pressable>
          <Pressable onPress={() => router.push("/group")} style={styles.restRow}>
            <View style={styles.restInfo}>
              <Text style={styles.restName}>
                {isEn
                  ? "Multi-Venue Consolidated Group"
                  : "Dashboard Consolidé Groupe & Hôtels"}
              </Text>
              <Text style={styles.restMeta}>
                {isEn
                  ? "Group revenue, covers & cross-venue VIPs"
                  : "CA cumulé, couverts & clients VIP multi-lieux"}
              </Text>
            </View>
            <Ionicons name="business-outline" size={20} color={tokens.brandPrimary} />
          </Pressable>
        </View>

        {/* Apparence (Clair / Sombre) & Langue (FR / EN) */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>
            {isEn ? "Appearance & Language" : "Apparence & Langue"}
          </Text>
          <View style={styles.prefRow}>
            <Text style={styles.prefLabel}>{isEn ? "Theme" : "Thème"}</Text>
            <View style={styles.segment}>
              <Pressable
                onPress={() => setTheme("light")}
                style={[styles.segmentBtn, theme === "light" ? styles.segmentBtnActive : null]}
              >
                <Ionicons
                  name="sunny-outline"
                  size={14}
                  color={theme === "light" ? "#111111" : tokens.textMuted}
                />
                <Text
                  style={[
                    styles.segmentText,
                    theme === "light" ? styles.segmentTextActive : null,
                  ]}
                >
                  {isEn ? "Light" : "Clair"}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setTheme("dark")}
                style={[styles.segmentBtn, theme === "dark" ? styles.segmentBtnActive : null]}
              >
                <Ionicons
                  name="moon-outline"
                  size={14}
                  color={theme === "dark" ? "#111111" : tokens.textMuted}
                />
                <Text
                  style={[
                    styles.segmentText,
                    theme === "dark" ? styles.segmentTextActive : null,
                  ]}
                >
                  {isEn ? "Dark" : "Sombre"}
                </Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.prefRow}>
            <Text style={styles.prefLabel}>{isEn ? "Language" : "Langue"}</Text>
            <View style={styles.segment}>
              <Pressable
                onPress={() => setLocale("fr")}
                style={[styles.segmentBtn, locale === "fr" ? styles.segmentBtnActive : null]}
              >
                <Text
                  style={[
                    styles.segmentText,
                    locale === "fr" ? styles.segmentTextActive : null,
                  ]}
                >
                  Français
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setLocale("en")}
                style={[styles.segmentBtn, locale === "en" ? styles.segmentBtnActive : null]}
              >
                <Text
                  style={[
                    styles.segmentText,
                    locale === "en" ? styles.segmentTextActive : null,
                  ]}
                >
                  English
                </Text>
              </Pressable>
            </View>
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>
            {isEn ? "Signed-in staff member" : "Collaborateur connecté"}
          </Text>
          <Text style={styles.userName}>{me?.user.name ?? (isEn ? "User" : "Utilisateur")}</Text>
          <Text style={styles.userEmail}>{me?.user.email ?? "—"}</Text>
          <View style={styles.badgeRow}>
            <StatusBadge
              label={
                me?.user.twoFactorEnabled
                  ? isEn
                    ? "2FA TOTP enabled"
                    : "2FA TOTP active"
                  : isEn
                    ? "2FA disabled"
                    : "2FA non activée"
              }
              color={me?.user.twoFactorEnabled ? tokens.success : tokens.pending}
              bgColor={me?.user.twoFactorEnabled ? tokens.successBg : tokens.pendingBg}
              borderColor={me?.user.twoFactorEnabled ? tokens.successBorder : tokens.pendingBorder}
            />
            {me?.isSaasAdmin ? (
              <StatusBadge
                label="Super Admin SaaS"
                color={tokens.info}
                bgColor={tokens.infoBg}
                borderColor={tokens.infoBorder}
              />
            ) : null}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>
            {isEn
              ? `Accessible venues (${me?.restaurants.length ?? 0})`
              : `Établissements accessibles (${me?.restaurants.length ?? 0})`}
          </Text>
          {(me?.restaurants ?? []).map((rest) => {
            const isCurrent = rest.id === activeRestaurant?.id;
            const isSwitching = switchingId === rest.id;
            return (
              <Pressable
                key={rest.id}
                disabled={isCurrent || Boolean(switchingId)}
                onPress={() => void handleSwitchRestaurant(rest.id)}
                style={[styles.restRow, isCurrent ? styles.restRowActive : null]}
              >
                <View style={styles.restInfo}>
                  <Text style={styles.restName}>{rest.name}</Text>
                  <Text style={styles.restMeta}>
                    {rest.currentPlanCode.toUpperCase()} · {isEn ? "Role" : "Rôle"} {rest.roleCode}{" "}
                    · {rest.timezone}
                  </Text>
                </View>
                {isSwitching ? (
                  <ActivityIndicator size="small" color={tokens.brandPrimary} />
                ) : isCurrent ? (
                  <Ionicons name="checkmark-circle" size={22} color={tokens.success} />
                ) : (
                  <Text style={styles.switchLink}>{isEn ? "Switch" : "Basculer"}</Text>
                )}
              </Pressable>
            );
          })}
        </View>

        {activeRestaurant ? (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>
              {isEn
                ? `Effective permissions (${activeRestaurant.name})`
                : `Droits effectifs (${activeRestaurant.name})`}
            </Text>
            <View style={styles.permList}>
              {activeRestaurant.permissions.map((perm) => (
                <View key={perm} style={styles.permChip}>
                  <Text style={styles.permText}>{perm}</Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{isEn ? "API Environment" : "Environnement API"}</Text>
          <Text style={styles.apiUrl}>{apiBaseUrl}</Text>
          <Text style={styles.apiHint}>
            {isEn
              ? "Secure Bearer mode (Keychain / Keystore). API URL can be edited from the sign-in screen."
              : "Mode Bearer sécurisé (Keychain / Keystore). L'URL API peut être modifiée depuis l'écran de connexion."}
          </Text>
        </View>

        <Pressable
          onPress={() => void handleSignOut()}
          disabled={signingOut}
          style={styles.logoutBtn}
        >
          {signingOut ? (
            <ActivityIndicator color={tokens.onDanger} />
          ) : (
            <>
              <Ionicons name="log-out-outline" size={18} color={tokens.onDanger} />
              <Text style={styles.logoutText}>{isEn ? "Sign out" : "Se déconnecter"}</Text>
            </>
          )}
        </Pressable>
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
      paddingBottom: 36,
    },
    refreshBtn: {
      width: 38,
      height: 38,
      borderRadius: ROS_RADIUS.pill,
      backgroundColor: tokens.shellSurface,
      alignItems: "center",
      justifyContent: "center",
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
    card: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.lg,
      gap: ROS_SPACING.sm,
    },
    sectionTitle: {
      fontSize: 13,
      fontWeight: "800",
      color: tokens.textMuted,
      textTransform: "uppercase",
      letterSpacing: 0.4,
    },
    prefRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: ROS_SPACING.sm,
      paddingTop: 4,
    },
    prefLabel: {
      fontSize: 14,
      fontWeight: "700",
      color: tokens.ink,
    },
    segment: {
      flexDirection: "row",
      gap: 4,
      padding: 3,
      borderRadius: ROS_RADIUS.md,
      backgroundColor: tokens.surfaceSubtle,
      borderWidth: 1,
      borderColor: tokens.border,
    },
    segmentBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: ROS_RADIUS.sm,
    },
    segmentBtnActive: {
      backgroundColor: tokens.brandAccent,
    },
    segmentText: {
      fontSize: 12,
      fontWeight: "700",
      color: tokens.textMuted,
    },
    segmentTextActive: {
      color: "#111111",
    },
    userName: {
      fontSize: 18,
      fontWeight: "800",
      color: tokens.ink,
    },
    userEmail: {
      fontSize: 14,
      color: tokens.textMuted,
    },
    badgeRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: ROS_SPACING.sm,
      marginTop: 4,
    },
    restRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      padding: ROS_SPACING.md,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
    },
    restRowActive: {
      borderColor: tokens.successBorder,
      backgroundColor: tokens.successBg,
    },
    restInfo: {
      flex: 1,
      gap: 2,
    },
    restName: {
      fontSize: 15,
      fontWeight: "800",
      color: tokens.ink,
    },
    restMeta: {
      fontSize: 12,
      color: tokens.textMuted,
    },
    switchLink: {
      fontSize: 13,
      fontWeight: "800",
      color: tokens.brandPrimary,
    },
    permList: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 6,
    },
    permChip: {
      backgroundColor: tokens.surfaceSubtle,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.sm,
      paddingHorizontal: 8,
      paddingVertical: 4,
    },
    permText: {
      fontSize: 11,
      fontWeight: "600",
      color: tokens.ink,
    },
    apiUrl: {
      fontSize: 13,
      fontWeight: "700",
      color: tokens.ink,
    },
    apiHint: {
      fontSize: 12,
      color: tokens.textMuted,
      lineHeight: 17,
    },
    logoutBtn: {
      minHeight: 48,
      borderRadius: ROS_RADIUS.md,
      backgroundColor: tokens.danger,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
    },
    logoutText: {
      color: tokens.onDanger,
      fontSize: 15,
      fontWeight: "800",
    },
  });
}
