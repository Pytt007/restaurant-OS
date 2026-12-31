import { Ionicons } from "@expo/vector-icons";
import React, { useEffect, useMemo, useRef, useState } from "react";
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
import { BrandLogo } from "../../src/components/BrandLogo";
import { ApiClientError } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import {
  assertSecureRemoteApiUrl,
  CLOUD_API_PRESETS,
  isLocalDevelopmentApiUrl,
} from "../../src/lib/config";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import {
  ROS_FONTS,
  ROS_RADIUS,
  ROS_SPACING,
  type RosMobilePalette,
} from "../../src/theme/tokens";

const IS_DEV_BUILD = typeof __DEV__ !== "undefined" ? __DEV__ : false;

const LOCAL_DEMO_ACCOUNTS = IS_DEV_BUILD
  ? ([
      {
        labelFr: "Propriétaire Premium",
        labelEn: "Premium Owner",
        email: "demo.premium@restaurant-os.local",
        password: "DemoRestaurant#2026!",
      },
      {
        labelFr: "Manager Premium",
        labelEn: "Premium Manager",
        email: "demo.manager@restaurant-os.local",
        password: "DemoRestaurant#2026!",
      },
      {
        labelFr: "Propriétaire Starter",
        labelEn: "Starter Owner",
        email: "demo.starter@restaurant-os.local",
        password: "DemoRestaurant#2026!",
      },
    ] as const)
  : ([] as const);

export default function LoginScreen() {
  const { width: windowWidth } = useWindowDimensions();
  const isTablet = windowWidth >= 768;
  const {
    status,
    api,
    apiBaseUrl,
    errorMessage,
    setApiBaseUrl,
    signIn,
    verifyTotp,
    verifyBackupCode,
    cancelTwoFactor,
  } = useAuth();

  const { theme, toggleTheme, locale, toggleLocale, tokens } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const passwordInputRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [useBackupCode, setUseBackupCode] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [showServerConfig, setShowServerConfig] = useState(false);
  const [serverDraft, setServerDraft] = useState(apiBaseUrl);
  const [healthFeedback, setHealthFeedback] = useState<string | null>(null);
  const [healthOk, setHealthOk] = useState<boolean>(true);
  const [testingHealth, setTestingHealth] = useState(false);

  useEffect(() => {
    setServerDraft(apiBaseUrl);
  }, [apiBaseUrl]);

  const isLocalServer = isLocalDevelopmentApiUrl(apiBaseUrl);
  const visibleError = errorText ?? errorMessage;

  async function handleSignIn() {
    if (!email.trim() || !password) {
      setErrorText(
        isEn
          ? "Please enter your work email and password."
          : "Veuillez saisir votre e-mail et votre mot de passe.",
      );
      return;
    }
    setSubmitting(true);
    setErrorText(null);
    try {
      await signIn(email, password);
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Unable to sign in."
            : "Impossible de se connecter.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerifyTwoFactor() {
    if (!totpCode.trim()) {
      setErrorText(
        isEn
          ? "Please enter the verification code."
          : "Veuillez saisir le code de vérification.",
      );
      return;
    }
    setSubmitting(true);
    setErrorText(null);
    try {
      if (useBackupCode) {
        await verifyBackupCode(totpCode);
      } else {
        await verifyTotp(totpCode);
      }
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "2FA verification failed."
            : "Vérification 2FA échouée.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSaveAndTestServer() {
    setTestingHealth(true);
    setHealthFeedback(null);
    try {
      // Valide et sonde `/api/v1/health` AVANT d'écraser l'URL active enregistrée
      const secured = assertSecureRemoteApiUrl(serverDraft, locale);
      const health = await api.checkHealthAtUrl(secured);
      const normalized = await setApiBaseUrl(secured);
      setServerDraft(normalized);
      setHealthOk(true);
      setHealthFeedback(
        isEn
          ? `Server reachable (${health.status}${health.appEnv ? ` · ${health.appEnv}` : ""})`
          : `Serveur joignable (${health.status}${health.appEnv ? ` · ${health.appEnv}` : ""})`,
      );
    } catch (err) {
      setHealthOk(false);
      setHealthFeedback(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to reach API server."
            : "Échec de connexion au serveur API.",
      );
    } finally {
      setTestingHealth(false);
    }
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["top", "bottom"]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={[
            styles.scroll,
            isTablet ? styles.scrollTablet : null,
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.prefBar}>
            <AppPressable
              accessibilityRole="button"
              accessibilityLabel={
                isEn ? "Switch language to French" : "Passer la langue en anglais"
              }
              onPress={toggleLocale}
              style={styles.prefPill}
            >
              <Text style={styles.prefPillText}>
                {locale === "fr" ? "FR / EN" : "EN / FR"}
              </Text>
            </AppPressable>
            <AppPressable
              accessibilityRole="button"
              accessibilityLabel={
                theme === "dark"
                  ? isEn
                    ? "Switch to light mode"
                    : "Passer en mode clair"
                  : isEn
                    ? "Switch to dark mode"
                    : "Passer en mode sombre"
              }
              onPress={toggleTheme}
              style={styles.prefPill}
            >
              <Ionicons
                name={theme === "dark" ? "sunny-outline" : "moon-outline"}
                size={15}
                color={tokens.brandGold}
              />
              <Text style={styles.prefPillText}>
                {theme === "dark"
                  ? isEn
                    ? "Light"
                    : "Clair"
                  : isEn
                    ? "Dark"
                    : "Sombre"}
              </Text>
            </AppPressable>
          </View>

          <View style={styles.brandBlock}>
            <BrandLogo tone="light" height={36} />
            <Text style={styles.brandSubtitle}>
              {isEn ? "Staff & Floor App" : "Application Équipe & Salle"}
            </Text>
          </View>

          <View style={styles.card}>
            {status === "two_factor_required" ? (
              <>
                <Text accessibilityRole="header" style={styles.cardTitle}>
                  {isEn ? "Two-factor authentication (2FA)" : "Double authentification (2FA)"}
                </Text>
                <Text style={styles.cardDesc}>
                  {useBackupCode
                    ? isEn
                      ? "Enter one of your 10-character backup codes."
                      : "Saisissez l'un de vos codes de secours à 10 caractères."
                    : isEn
                      ? "Enter the 6-digit TOTP code from your authenticator app."
                      : "Saisissez le code TOTP à 6 chiffres généré par votre application d'authentification."}
                </Text>

                <Text style={styles.inputLabel}>
                  {useBackupCode
                    ? isEn
                      ? "Backup code"
                      : "Code de secours"
                    : isEn
                      ? "TOTP code (6 digits)"
                      : "Code TOTP (6 chiffres)"}
                </Text>
                <TextInput
                  accessibilityLabel={
                    useBackupCode
                      ? isEn
                        ? "Backup verification code"
                        : "Code de secours 2FA"
                      : isEn
                        ? "6-digit TOTP verification code"
                        : "Code de vérification TOTP à 6 chiffres"
                  }
                  style={styles.input}
                  value={totpCode}
                  onChangeText={setTotpCode}
                  placeholder={useBackupCode ? "ex. A1B2C3D4E5" : "000000"}
                  placeholderTextColor={tokens.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="one-time-code"
                  textContentType="oneTimeCode"
                  keyboardType={useBackupCode ? "default" : "number-pad"}
                  returnKeyType="done"
                  onSubmitEditing={() => void handleVerifyTwoFactor()}
                  maxLength={16}
                />

                {visibleError ? (
                  <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
                    {visibleError}
                  </Text>
                ) : null}

                <AppPressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: submitting, busy: submitting }}
                  onPress={() => void handleVerifyTwoFactor()}
                  disabled={submitting}
                  style={[styles.primaryBtn, submitting ? styles.disabledBtn : null]}
                >
                  {submitting ? (
                    <ActivityIndicator color={tokens.onBrandAccent} />
                  ) : (
                    <Text style={styles.primaryBtnText}>
                      {isEn ? "Verify & sign in" : "Valider la connexion"}
                    </Text>
                  )}
                </AppPressable>

                <View style={styles.rowLinks}>
                  <AppPressable
                    accessibilityRole="button"
                    onPress={() => {
                      setUseBackupCode((prev) => !prev);
                      setTotpCode("");
                      setErrorText(null);
                    }}
                    style={styles.linkBtn}
                  >
                    <Text style={styles.linkText}>
                      {useBackupCode
                        ? isEn
                          ? "Use a TOTP code"
                          : "Utiliser un code TOTP"
                        : isEn
                          ? "Use a backup code"
                          : "Utiliser un code de secours"}
                    </Text>
                  </AppPressable>

                  <AppPressable
                    accessibilityRole="button"
                    onPress={() => {
                      cancelTwoFactor();
                      setTotpCode("");
                      setErrorText(null);
                    }}
                    style={styles.linkBtn}
                  >
                    <Text style={styles.linkMuted}>{isEn ? "Back" : "Retour"}</Text>
                  </AppPressable>
                </View>
              </>
            ) : (
              <>
                <Text accessibilityRole="header" style={styles.cardTitle}>
                  {isEn ? "Staff sign-in" : "Connexion collaborateur"}
                </Text>
                <Text style={styles.cardDesc}>
                  {isEn
                    ? "Access today's service, bookings, and live floor status."
                    : "Accédez au service du jour, aux réservations et au suivi des tables en direct."}
                </Text>

                <Text style={styles.inputLabel}>
                  {isEn ? "Work email" : "E-mail professionnel"}
                </Text>
                <TextInput
                  accessibilityLabel={isEn ? "Work email" : "E-mail professionnel"}
                  style={styles.input}
                  value={email}
                  onChangeText={setEmail}
                  placeholder={isEn ? "staff@restaurant.com" : "equipe@restaurant.ci"}
                  placeholderTextColor={tokens.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="email"
                  textContentType="emailAddress"
                  keyboardType="email-address"
                  returnKeyType="next"
                  onSubmitEditing={() => passwordInputRef.current?.focus()}
                />

                <Text style={styles.inputLabel}>{isEn ? "Password" : "Mot de passe"}</Text>
                <View style={styles.passwordWrap}>
                  <TextInput
                    ref={passwordInputRef}
                    accessibilityLabel={isEn ? "Password" : "Mot de passe"}
                    style={[styles.input, styles.passwordInput]}
                    value={password}
                    onChangeText={setPassword}
                    placeholder="••••••••••"
                    placeholderTextColor={tokens.textMuted}
                    secureTextEntry={!showPassword}
                    autoCapitalize="none"
                    autoComplete="password"
                    textContentType="password"
                    returnKeyType="done"
                    onSubmitEditing={() => void handleSignIn()}
                  />
                  <AppPressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      showPassword
                        ? isEn
                          ? "Hide password"
                          : "Masquer le mot de passe"
                        : isEn
                          ? "Show password"
                          : "Afficher le mot de passe"
                    }
                    onPress={() => setShowPassword((prev) => !prev)}
                    style={styles.eyeBtn}
                  >
                    <Ionicons
                      name={showPassword ? "eye-off-outline" : "eye-outline"}
                      size={20}
                      color={tokens.textMuted}
                    />
                  </AppPressable>
                </View>

                {visibleError ? (
                  <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
                    {visibleError}
                  </Text>
                ) : null}

                <AppPressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: submitting, busy: submitting }}
                  onPress={() => void handleSignIn()}
                  disabled={submitting}
                  style={[styles.primaryBtn, submitting ? styles.disabledBtn : null]}
                >
                  {submitting ? (
                    <ActivityIndicator color={tokens.onBrandAccent} />
                  ) : (
                    <Text style={styles.primaryBtnText}>
                      {isEn ? "Sign in" : "Se connecter"}
                    </Text>
                  )}
                </AppPressable>

                {isLocalServer && LOCAL_DEMO_ACCOUNTS.length > 0 ? (
                  <View style={styles.demoBox}>
                    <Text style={styles.demoTitle}>
                      {isEn
                        ? "Local demo accounts (dev only)"
                        : "Comptes démo locaux (développement uniquement)"}
                    </Text>
                    <View style={styles.demoList}>
                      {LOCAL_DEMO_ACCOUNTS.map((acc) => (
                        <AppPressable
                          key={acc.email}
                          accessibilityRole="button"
                          onPress={() => {
                            setEmail(acc.email);
                            setPassword(acc.password);
                            setErrorText(null);
                          }}
                          style={styles.demoChip}
                        >
                          <Text style={styles.demoChipText}>
                            {isEn ? acc.labelEn : acc.labelFr}
                          </Text>
                        </AppPressable>
                      ))}
                    </View>
                  </View>
                ) : null}
              </>
            )}
          </View>

          <AppPressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showServerConfig }}
            onPress={() => setShowServerConfig((prev) => !prev)}
            style={styles.serverToggle}
          >
            <Ionicons name="server-outline" size={16} color={tokens.shellMuted} />
            <Text style={styles.serverToggleText} numberOfLines={1}>
              {isEn ? "API Server" : "Serveur API"} : {apiBaseUrl}
            </Text>
            <Ionicons
              name={showServerConfig ? "chevron-up" : "chevron-down"}
              size={16}
              color={tokens.shellMuted}
            />
          </AppPressable>

          {showServerConfig ? (
            <View style={styles.serverCard}>
              <Text style={styles.serverHint}>
                {isEn
                  ? "1-tap DJI' Cloud environments or custom URL:"
                  : "Environnements Cloud DJI' en 1 tap ou URL personnalisée :"}
              </Text>
              <View style={styles.demoList}>
                <AppPressable
                  accessibilityRole="button"
                  onPress={() => setServerDraft(CLOUD_API_PRESETS.staging)}
                  style={styles.demoChip}
                >
                  <Text style={styles.demoChipText}>Staging Cloud (Test)</Text>
                </AppPressable>
                <AppPressable
                  accessibilityRole="button"
                  onPress={() => setServerDraft(CLOUD_API_PRESETS.production)}
                  style={styles.demoChip}
                >
                  <Text style={styles.demoChipText}>Production Cloud</Text>
                </AppPressable>
              </View>
              <TextInput
                accessibilityLabel={
                  isEn ? "API server base URL" : "URL de base du serveur API"
                }
                style={styles.input}
                value={serverDraft}
                onChangeText={setServerDraft}
                placeholder="https://..."
                placeholderTextColor={tokens.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="done"
                onSubmitEditing={() => void handleSaveAndTestServer()}
              />
              <AppPressable
                accessibilityRole="button"
                accessibilityState={{ disabled: testingHealth, busy: testingHealth }}
                onPress={() => void handleSaveAndTestServer()}
                disabled={testingHealth}
                style={styles.secondaryBtn}
              >
                {testingHealth ? (
                  <ActivityIndicator size="small" color={tokens.ink} />
                ) : (
                  <Text style={styles.secondaryBtnText}>
                    {isEn ? "Test /health & Save" : "Tester /health & Enregistrer"}
                  </Text>
                )}
              </AppPressable>
              {healthFeedback ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={[
                    styles.healthFeedback,
                    { color: healthOk ? tokens.success : tokens.danger },
                  ]}
                >
                  {healthFeedback}
                </Text>
              ) : null}
            </View>
          ) : null}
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
    scroll: {
      padding: ROS_SPACING.xl,
      paddingBottom: 40,
      gap: ROS_SPACING.lg,
    },
    scrollTablet: {
      width: "100%",
      maxWidth: 520,
      alignSelf: "center",
    },
    prefBar: {
      flexDirection: "row",
      justifyContent: "flex-end",
      gap: ROS_SPACING.sm,
    },
    prefPill: {
      minHeight: 40,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.pill,
      backgroundColor: tokens.shellSurface,
      borderWidth: 1,
      borderColor: tokens.shellBorder,
    },
    prefPillText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.shellText,
    },
    brandBlock: {
      alignItems: "center",
      gap: 8,
      marginTop: ROS_SPACING.sm,
      marginBottom: ROS_SPACING.xs,
    },
    brandSubtitle: {
      fontFamily: ROS_FONTS.semibold,
      fontSize: 13,
      color: tokens.brandGold,
    },
    card: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.xl,
      padding: ROS_SPACING.xl,
      gap: ROS_SPACING.md,
    },
    cardTitle: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 19,
      color: tokens.ink,
    },
    cardDesc: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 13,
      color: tokens.textMuted,
      lineHeight: 19,
    },
    inputLabel: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.ink,
      marginTop: 2,
    },
    input: {
      minHeight: 46,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.md,
      paddingHorizontal: ROS_SPACING.md,
      fontFamily: ROS_FONTS.regular,
      fontSize: 15,
      color: tokens.ink,
    },
    passwordWrap: {
      position: "relative",
      justifyContent: "center",
    },
    passwordInput: {
      paddingRight: 48,
    },
    eyeBtn: {
      position: "absolute",
      right: 2,
      width: 44,
      height: 44,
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
    primaryBtn: {
      minHeight: 48,
      backgroundColor: tokens.brandAccent,
      borderRadius: ROS_RADIUS.md,
      alignItems: "center",
      justifyContent: "center",
      marginTop: ROS_SPACING.xs,
    },
    disabledBtn: {
      opacity: 0.65,
    },
    primaryBtnText: {
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onBrandAccent,
      fontSize: 15,
    },
    rowLinks: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingTop: ROS_SPACING.xs,
    },
    linkBtn: {
      minHeight: 44,
      justifyContent: "center",
      paddingHorizontal: 4,
    },
    linkText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.brandPrimary,
    },
    linkMuted: {
      fontFamily: ROS_FONTS.semibold,
      fontSize: 13,
      color: tokens.textMuted,
    },
    demoBox: {
      marginTop: ROS_SPACING.xs,
      paddingTop: ROS_SPACING.md,
      borderTopWidth: 1,
      borderTopColor: tokens.borderSubtle,
      gap: ROS_SPACING.sm,
    },
    demoTitle: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.textMuted,
    },
    demoList: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: ROS_SPACING.sm,
    },
    demoChip: {
      minHeight: 40,
      justifyContent: "center",
      backgroundColor: tokens.brandCream,
      borderColor: tokens.pendingBorder,
      borderWidth: 1,
      borderRadius: ROS_RADIUS.pill,
      paddingHorizontal: ROS_SPACING.md,
      paddingVertical: 8,
    },
    demoChipText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.brandPrimary,
    },
    serverToggle: {
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      paddingVertical: ROS_SPACING.sm,
    },
    serverToggleText: {
      flexShrink: 1,
      fontFamily: ROS_FONTS.semibold,
      fontSize: 12,
      color: tokens.shellMuted,
    },
    serverCard: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.lg,
      gap: ROS_SPACING.sm,
    },
    serverHint: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 12,
      color: tokens.textMuted,
      lineHeight: 17,
    },
    secondaryBtn: {
      minHeight: 44,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.md,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: tokens.surfaceSubtle,
    },
    secondaryBtnText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.ink,
    },
    healthFeedback: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
    },
  });
}
