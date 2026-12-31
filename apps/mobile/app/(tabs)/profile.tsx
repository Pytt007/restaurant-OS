import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AppPressable } from "../../src/components/AppPressable";
import { OfflineBanner } from "../../src/components/OfflineBanner";
import { RestaurantStatusBanner } from "../../src/components/RestaurantStatusBanner";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import { ApiClientError } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import {
  assertSecureRemoteApiUrl,
  CLOUD_API_PRESETS,
  resolveRestaurantLogoUri,
} from "../../src/lib/config";
import { confirmAction } from "../../src/lib/confirm-action";
import {
  canAccessQrScanner,
  formatPermissionLabel,
  formatRoleLabel,
  getRestaurantStatusMeta,
} from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import {
  ROS_FONTS,
  ROS_RADIUS,
  ROS_SPACING,
  type RosMobilePalette,
} from "../../src/theme/tokens";

export default function ProfileScreen() {
  const router = useRouter();
  const { width: windowWidth } = useWindowDimensions();
  const isTablet = windowWidth >= 768;
  const {
    api,
    me,
    activeRestaurant,
    apiBaseUrl,
    setApiBaseUrl,
    switchRestaurant,
    refreshMe,
    signOut,
  } = useAuth();
  const { theme, setTheme, locale, setLocale, tokens } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const hasMultipleVenues = (me?.restaurants.length ?? 0) > 1;
  const allowQrScanner = canAccessQrScanner(
    activeRestaurant?.permissions ?? [],
    Boolean(activeRestaurant?.isPrimaryOwner),
  );

  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [refreshingProfile, setRefreshingProfile] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [editingApi, setEditingApi] = useState(false);
  const [apiDraft, setApiDraft] = useState(apiBaseUrl);
  const [apiHealthMsg, setApiHealthMsg] = useState<string | null>(null);
  const [apiHealthOk, setApiHealthOk] = useState<boolean>(true);
  const [testingApi, setTestingApi] = useState(false);

  useEffect(() => {
    setApiDraft(apiBaseUrl);
  }, [apiBaseUrl]);

  async function handleRefreshProfile() {
    setRefreshingProfile(true);
    setErrorText(null);
    try {
      await refreshMe();
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Unable to refresh account."
            : "Impossible d'actualiser le profil.",
      );
    } finally {
      setRefreshingProfile(false);
    }
  }

  async function handleSaveAndTestApi() {
    let secured: string;
    try {
      secured = assertSecureRemoteApiUrl(apiDraft, locale);
    } catch (err) {
      setApiHealthOk(false);
      setApiHealthMsg(
        err instanceof Error
          ? err.message
          : isEn
            ? "Invalid API URL."
            : "URL API invalide.",
      );
      return;
    }

    // Étape 1 : sonde `/api/v1/health` sur l'URL cible AVANT toute modification de session ou de cache
    setTestingApi(true);
    setApiHealthMsg(null);
    try {
      const health = await api.checkHealthAtUrl(secured);
      const statusSummary = isEn
        ? `Server OK (${health.status}${health.appEnv ? ` · ${health.appEnv}` : ""})`
        : `Serveur joignable (${health.status}${health.appEnv ? ` · ${health.appEnv}` : ""})`;

      if (secured === apiBaseUrl) {
        const saved = await setApiBaseUrl(secured);
        setApiDraft(saved);
        setApiHealthOk(true);
        setApiHealthMsg(statusSummary);
        return;
      }

      // Étape 2 : le serveur cible répond bien -> demander confirmation avant de basculer et déconnecter
      confirmAction({
        title: isEn ? "Change API server?" : "Changer de serveur API ?",
        message: isEn
          ? `${statusSummary}.\nSwitching environments will sign you out and clear the local offline cache.`
          : `${statusSummary}.\nChanger d'environnement va vous déconnecter et effacer le cache hors-ligne local.`,
        confirmLabel: isEn ? "Switch & sign out" : "Changer & déconnecter",
        cancelLabel: isEn ? "Cancel" : "Annuler",
        destructive: true,
        onConfirm: () => {
          void setApiBaseUrl(secured)
            .then((saved) => {
              setApiDraft(saved);
              setApiHealthOk(true);
              setApiHealthMsg(statusSummary);
            })
            .catch((applyErr) => {
              setApiHealthOk(false);
              setApiHealthMsg(
                applyErr instanceof Error
                  ? applyErr.message
                  : isEn
                    ? "Unable to save API URL."
                    : "Impossible d'enregistrer l'URL API.",
              );
            });
        },
      });
    } catch (err) {
      setApiHealthOk(false);
      setApiHealthMsg(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to reach API server — current session preserved."
            : "Serveur API injoignable — votre session actuelle est préservée.",
      );
    } finally {
      setTestingApi(false);
    }
  }

  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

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

  function confirmSignOut() {
    confirmAction({
      title: isEn ? "Sign out?" : "Se déconnecter ?",
      message: isEn
        ? "This will clear the offline cache stored on this device."
        : "Le cache hors-ligne stocké sur cet appareil sera effacé.",
      confirmLabel: isEn ? "Sign out" : "Se déconnecter",
      cancelLabel: isEn ? "Cancel" : "Annuler",
      destructive: true,
      onConfirm: () => {
        setSigningOut(true);
        void signOut().finally(() => setSigningOut(false));
      },
    });
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "Venue & Account" : "Établissement & Compte"}
        subtitle={me?.user.email ?? ""}
        logoUri={activeLogoUri}
        rightSlot={
          <AppPressable
            accessibilityRole="button"
            accessibilityLabel={isEn ? "Refresh account" : "Actualiser le profil"}
            accessibilityState={{ disabled: refreshingProfile, busy: refreshingProfile }}
            disabled={refreshingProfile}
            onPress={() => void handleRefreshProfile()}
            style={styles.refreshBtn}
          >
            {refreshingProfile ? (
              <ActivityIndicator size="small" color={tokens.brandGold} />
            ) : (
              <Ionicons name="refresh" size={18} color={tokens.brandGold} />
            )}
          </AppPressable>
        }
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          style={styles.body}
          contentContainerStyle={[
            styles.content,
            isTablet ? styles.contentTablet : null,
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <RestaurantStatusBanner />
          <OfflineBanner timeZone={activeRestaurant?.timezone ?? "Africa/Abidjan"} />

          {errorText ? (
            <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
              {errorText}
            </Text>
          ) : null}

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>
              {isEn ? "Operations & Multi-Venue Hub" : "Outils Salle & Direction Groupe"}
            </Text>
            {allowQrScanner ? (
              <AppPressable
                accessibilityRole="button"
                onPress={() => router.push("/scanner")}
                style={styles.restRow}
              >
                <View style={styles.restInfo}>
                  <Text style={styles.restName}>
                    {isEn ? "QR & Ticket Check-in" : "Check-in QR, Billets & Day-Pass"}
                  </Text>
                  <Text style={styles.restMeta}>ROS-… · EVT-… · PASS-…</Text>
                </View>
                <Ionicons name="qr-code-outline" size={20} color={tokens.brandPrimary} />
              </AppPressable>
            ) : null}
            <AppPressable
              accessibilityRole="button"
              onPress={() => router.push("/menu-86")}
              style={styles.restRow}
            >
              <View style={styles.restInfo}>
                <Text style={styles.restName}>
                  {isEn ? "QR Menu & 1-Tap Sold-Out (86)" : "Carte QR & Ruptures 1-Tap (86)"}
                </Text>
                <Text style={styles.restMeta}>
                  {isEn ? "Live sync with QR menu & AI" : "Synchronisé avec Menu QR & IA"}
                </Text>
              </View>
              <Ionicons name="restaurant-outline" size={20} color={tokens.brandPrimary} />
            </AppPressable>
            {hasMultipleVenues ? (
              <AppPressable
                accessibilityRole="button"
                onPress={() => router.push("/group")}
                style={styles.restRow}
              >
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
              </AppPressable>
            ) : null}
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>
              {isEn ? "Appearance & Language" : "Apparence & Langue"}
            </Text>
            <View style={styles.prefRow}>
              <Text style={styles.prefLabel}>{isEn ? "Theme" : "Thème"}</Text>
              <View style={styles.segment}>
                <AppPressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: theme === "light" }}
                  onPress={() => setTheme("light")}
                  style={[styles.segmentBtn, theme === "light" ? styles.segmentBtnActive : null]}
                >
                  <Ionicons
                    name="sunny-outline"
                    size={14}
                    color={theme === "light" ? tokens.onBrandAccent : tokens.textMuted}
                  />
                  <Text
                    style={[
                      styles.segmentText,
                      theme === "light" ? styles.segmentTextActive : null,
                    ]}
                  >
                    {isEn ? "Light" : "Clair"}
                  </Text>
                </AppPressable>
                <AppPressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: theme === "dark" }}
                  onPress={() => setTheme("dark")}
                  style={[styles.segmentBtn, theme === "dark" ? styles.segmentBtnActive : null]}
                >
                  <Ionicons
                    name="moon-outline"
                    size={14}
                    color={theme === "dark" ? tokens.onBrandAccent : tokens.textMuted}
                  />
                  <Text
                    style={[
                      styles.segmentText,
                      theme === "dark" ? styles.segmentTextActive : null,
                    ]}
                  >
                    {isEn ? "Dark" : "Sombre"}
                  </Text>
                </AppPressable>
              </View>
            </View>

            <View style={styles.prefRow}>
              <Text style={styles.prefLabel}>{isEn ? "Language" : "Langue"}</Text>
              <View style={styles.segment}>
                <AppPressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: locale === "fr" }}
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
                </AppPressable>
                <AppPressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: locale === "en" }}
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
                </AppPressable>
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
                borderColor={
                  me?.user.twoFactorEnabled ? tokens.successBorder : tokens.pendingBorder
                }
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
              const statusMeta = getRestaurantStatusMeta(rest.status, tokens, locale);
              return (
                <AppPressable
                  key={rest.id}
                  accessibilityRole="button"
                  accessibilityState={{
                    selected: isCurrent,
                    disabled: isCurrent || Boolean(switchingId),
                  }}
                  disabled={isCurrent || Boolean(switchingId)}
                  onPress={() => void handleSwitchRestaurant(rest.id)}
                  style={[styles.restRow, isCurrent ? styles.restRowActive : null]}
                >
                  <View style={styles.restInfo}>
                    <View style={styles.restTitleRow}>
                      <Text style={styles.restName} numberOfLines={1}>
                        {rest.name}
                      </Text>
                      {rest.status !== "active" ? (
                        <StatusBadge
                          label={statusMeta.label}
                          color={statusMeta.color}
                          bgColor={statusMeta.bgColor}
                          borderColor={statusMeta.borderColor}
                        />
                      ) : null}
                    </View>
                    <Text style={styles.restMeta}>
                      {rest.currentPlanCode.toUpperCase()} ·{" "}
                      {formatRoleLabel(rest.roleCode, locale)} · {rest.timezone}
                    </Text>
                  </View>
                  {isSwitching ? (
                    <ActivityIndicator size="small" color={tokens.brandPrimary} />
                  ) : isCurrent ? (
                    <Ionicons name="checkmark-circle" size={22} color={tokens.success} />
                  ) : (
                    <Text style={styles.switchLink}>{isEn ? "Switch" : "Basculer"}</Text>
                  )}
                </AppPressable>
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
                    <Text style={styles.permText}>
                      {formatPermissionLabel(perm, locale)}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          <View style={styles.card}>
            <View style={styles.prefRow}>
              <Text style={styles.sectionTitle}>
                {isEn ? "API Environment" : "Environnement API"}
              </Text>
              <AppPressable
                accessibilityRole="button"
                onPress={() => {
                  setApiDraft(apiBaseUrl);
                  setEditingApi((prev) => !prev);
                  setApiHealthMsg(null);
                }}
                style={styles.inlineLinkBtn}
              >
                <Text style={styles.switchLink}>
                  {editingApi
                    ? isEn
                      ? "Close"
                      : "Fermer"
                    : isEn
                      ? "Test / Edit"
                      : "Tester / Modifier"}
                </Text>
              </AppPressable>
            </View>
            <Text style={styles.apiUrl}>{apiBaseUrl}</Text>
            <Text style={styles.apiHint}>
              {isEn
                ? "Encrypted Bearer mode (Keychain / Keystore). HTTPS enforced on remote URLs."
                : "Mode Bearer chiffré (Keychain / Keystore). HTTPS imposé sur toute URL distante."}
            </Text>

            {editingApi ? (
              <View style={styles.apiEditBox}>
                <View style={styles.badgeRow}>
                  <AppPressable
                    accessibilityRole="button"
                    onPress={() => setApiDraft(CLOUD_API_PRESETS.staging)}
                    style={styles.presetChip}
                  >
                    <Text style={styles.permText}>Staging Cloud</Text>
                  </AppPressable>
                  <AppPressable
                    accessibilityRole="button"
                    onPress={() => setApiDraft(CLOUD_API_PRESETS.production)}
                    style={styles.presetChip}
                  >
                    <Text style={styles.permText}>Production Cloud</Text>
                  </AppPressable>
                </View>
                <TextInput
                  accessibilityLabel={
                    isEn ? "API server base URL" : "URL de base du serveur API"
                  }
                  value={apiDraft}
                  onChangeText={setApiDraft}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  returnKeyType="done"
                  onSubmitEditing={() => void handleSaveAndTestApi()}
                  placeholder="https://..."
                  placeholderTextColor={tokens.textMuted}
                  style={styles.apiInput}
                />
                <AppPressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: testingApi, busy: testingApi }}
                  onPress={() => void handleSaveAndTestApi()}
                  disabled={testingApi}
                  style={styles.apiTestBtn}
                >
                  {testingApi ? (
                    <ActivityIndicator size="small" color={tokens.onBrandAccent} />
                  ) : (
                    <Text style={styles.apiTestBtnText}>
                      {isEn ? "Test /health & Save" : "Tester /health & Enregistrer"}
                    </Text>
                  )}
                </AppPressable>
                {apiHealthMsg ? (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={[
                      styles.apiHealthStatus,
                      { color: apiHealthOk ? tokens.success : tokens.danger },
                    ]}
                  >
                    {apiHealthMsg}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>

          <AppPressable
            accessibilityRole="button"
            accessibilityState={{ disabled: signingOut, busy: signingOut }}
            onPress={confirmSignOut}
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
          </AppPressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function createStyles(tokens: RosMobilePalette) {
  return StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: tokens.shellBg,
    },
    flex: {
      flex: 1,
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
    contentTablet: {
      width: "100%",
      maxWidth: 860,
      alignSelf: "center",
    },
    refreshBtn: {
      width: 44,
      height: 44,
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
      fontFamily: ROS_FONTS.semibold,
      fontSize: 13,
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
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 13,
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
      fontFamily: ROS_FONTS.bold,
      fontSize: 14,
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
      minHeight: 38,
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
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.textMuted,
    },
    segmentTextActive: {
      color: tokens.onBrandAccent,
    },
    userName: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 18,
      color: tokens.ink,
    },
    userEmail: {
      fontFamily: ROS_FONTS.regular,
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
      minHeight: 54,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: ROS_SPACING.sm,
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
    restTitleRow: {
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      gap: 6,
    },
    restName: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 15,
      color: tokens.ink,
    },
    restMeta: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 12,
      color: tokens.textMuted,
    },
    inlineLinkBtn: {
      minHeight: 36,
      justifyContent: "center",
      paddingHorizontal: 4,
    },
    switchLink: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 13,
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
      paddingHorizontal: 9,
      paddingVertical: 5,
    },
    presetChip: {
      minHeight: 40,
      justifyContent: "center",
      backgroundColor: tokens.surfaceSubtle,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.sm,
      paddingHorizontal: 12,
      paddingVertical: 6,
    },
    permText: {
      fontFamily: ROS_FONTS.semibold,
      fontSize: 11,
      color: tokens.ink,
    },
    apiUrl: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.ink,
    },
    apiHint: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 12,
      color: tokens.textMuted,
      lineHeight: 17,
    },
    apiHealthStatus: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      lineHeight: 17,
    },
    apiEditBox: {
      gap: ROS_SPACING.sm,
      marginTop: 4,
      paddingTop: ROS_SPACING.sm,
      borderTopWidth: 1,
      borderTopColor: tokens.borderSubtle,
    },
    apiInput: {
      minHeight: 44,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.md,
      paddingHorizontal: 12,
      fontFamily: ROS_FONTS.regular,
      fontSize: 13,
      color: tokens.ink,
    },
    apiTestBtn: {
      minHeight: 44,
      borderRadius: ROS_RADIUS.md,
      backgroundColor: tokens.brandAccent,
      alignItems: "center",
      justifyContent: "center",
    },
    apiTestBtnText: {
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onBrandAccent,
      fontSize: 13,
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
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onDanger,
      fontSize: 15,
    },
  });
}
