import { Ionicons } from "@expo/vector-icons";
import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ApiClientError } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { isLocalDevelopmentApiUrl } from "../../src/lib/config";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING, type RosMobilePalette } from "../../src/theme/tokens";

const DEMO_ACCOUNTS = [
  {
    label: "Propriétaire Premium",
    email: "demo.premium@restaurant-os.local",
    password: "DemoRestaurant#2026!",
  },
  {
    label: "Manager Premium",
    email: "demo.manager@restaurant-os.local",
    password: "DemoRestaurant#2026!",
  },
  {
    label: "Propriétaire Starter",
    email: "demo.starter@restaurant-os.local",
    password: "DemoRestaurant#2026!",
  },
] as const;

export default function LoginScreen() {
  const {
    status,
    api,
    apiBaseUrl,
    setApiBaseUrl,
    signIn,
    verifyTotp,
    verifyBackupCode,
    cancelTwoFactor,
  } = useAuth();

  const { theme, toggleTheme, locale, toggleLocale, tokens } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [useBackupCode, setUseBackupCode] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [showServerConfig, setShowServerConfig] = useState(false);
  const [serverDraft, setServerDraft] = useState(apiBaseUrl);
  const [healthFeedback, setHealthFeedback] = useState<string | null>(null);
  const [testingHealth, setTestingHealth] = useState(false);

  const isLocalServer = isLocalDevelopmentApiUrl(apiBaseUrl);

  async function handleSignIn() {
    if (!email.trim() || !password) {
      setErrorText("Veuillez saisir votre e-mail et votre mot de passe.");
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
          : "Impossible de se connecter.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerifyTwoFactor() {
    if (!totpCode.trim()) {
      setErrorText("Veuillez saisir le code de vérification.");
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
      const normalized = await setApiBaseUrl(serverDraft);
      setServerDraft(normalized);
      const health = await api.checkHealth();
      setHealthFeedback(
        `Serveur joignable (${health.status}${health.appEnv ? ` · ${health.appEnv}` : ""})`,
      );
    } catch (err) {
      setHealthFeedback(
        err instanceof Error ? err.message : "Échec de connexion au serveur API.",
      );
    } finally {
      setTestingHealth(false);
    }
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.prefBar}>
            <Pressable onPress={toggleLocale} style={styles.prefPill}>
              <Text style={styles.prefPillText}>
                {locale === "fr" ? "FR / EN" : "EN / FR"}
              </Text>
            </Pressable>
            <Pressable
              onPress={toggleTheme}
              accessibilityLabel={theme === "dark" ? "Light mode" : "Dark mode"}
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
            </Pressable>
          </View>

          <View style={styles.brandBlock}>
            <View style={styles.logoBadge}>
              <Ionicons name="restaurant" size={24} color={tokens.brandAccent} />
            </View>
            <Text style={styles.brandTitle}>
              DJI<Text style={styles.brandApostrophe}>&apos;</Text>
            </Text>
            <Text style={styles.brandSubtitle}>
              {isEn ? "Staff & Floor App" : "Application Équipe & Salle"}
            </Text>
          </View>

          <View style={styles.card}>
            {status === "two_factor_required" ? (
              <>
                <Text style={styles.cardTitle}>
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
                  style={styles.input}
                  value={totpCode}
                  onChangeText={setTotpCode}
                  placeholder={useBackupCode ? "ex. A1B2C3D4E5" : "000000"}
                  placeholderTextColor={tokens.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType={useBackupCode ? "default" : "number-pad"}
                  maxLength={16}
                />

                {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}

                <Pressable
                  onPress={handleVerifyTwoFactor}
                  disabled={submitting}
                  style={[styles.primaryBtn, submitting ? styles.disabledBtn : null]}
                >
                  {submitting ? (
                    <ActivityIndicator color="#111111" />
                  ) : (
                    <Text style={styles.primaryBtnText}>
                      {isEn ? "Verify & sign in" : "Valider la connexion"}
                    </Text>
                  )}
                </Pressable>

                <View style={styles.rowLinks}>
                  <Pressable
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
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      cancelTwoFactor();
                      setTotpCode("");
                      setErrorText(null);
                    }}
                    style={styles.linkBtn}
                  >
                    <Text style={styles.linkMuted}>{isEn ? "Back" : "Retour"}</Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <>
                <Text style={styles.cardTitle}>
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
                  style={styles.input}
                  value={email}
                  onChangeText={setEmail}
                  placeholder={isEn ? "staff@restaurant.com" : "equipe@restaurant.ci"}
                  placeholderTextColor={tokens.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="email-address"
                />

                <Text style={styles.inputLabel}>{isEn ? "Password" : "Mot de passe"}</Text>
                <TextInput
                  style={styles.input}
                  value={password}
                  onChangeText={setPassword}
                  placeholder="••••••••••"
                  placeholderTextColor={tokens.textMuted}
                  secureTextEntry
                  autoCapitalize="none"
                />

                {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}

                <Pressable
                  onPress={handleSignIn}
                  disabled={submitting}
                  style={[styles.primaryBtn, submitting ? styles.disabledBtn : null]}
                >
                  {submitting ? (
                    <ActivityIndicator color="#111111" />
                  ) : (
                    <Text style={styles.primaryBtnText}>
                      {isEn ? "Sign in" : "Se connecter"}
                    </Text>
                  )}
                </Pressable>

                {isLocalServer ? (
                  <View style={styles.demoBox}>
                    <Text style={styles.demoTitle}>Comptes démo locaux (db:seed:demo)</Text>
                    <View style={styles.demoList}>
                      {DEMO_ACCOUNTS.map((acc) => (
                        <Pressable
                          key={acc.email}
                          onPress={() => {
                            setEmail(acc.email);
                            setPassword(acc.password);
                            setErrorText(null);
                          }}
                          style={styles.demoChip}
                        >
                          <Text style={styles.demoChipText}>{acc.label}</Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ) : null}
              </>
            )}
          </View>

          <Pressable
            onPress={() => setShowServerConfig((prev) => !prev)}
            style={styles.serverToggle}
          >
            <Ionicons name="server-outline" size={16} color={tokens.shellMuted} />
            <Text style={styles.serverToggleText}>
              {isEn ? "API Server" : "Serveur API"} : {apiBaseUrl}
            </Text>
            <Ionicons
              name={showServerConfig ? "chevron-up" : "chevron-down"}
              size={16}
              color={tokens.shellMuted}
            />
          </Pressable>

          {showServerConfig ? (
            <View style={styles.serverCard}>
              <Text style={styles.serverHint}>
                {isEn
                  ? "1-tap DJI' Cloud environments or custom URL:"
                  : "Environnements Cloud DJI' en 1 tap ou URL personnalisée :"}
              </Text>
              <View style={styles.demoList}>
                <Pressable
                  onPress={() =>
                    setServerDraft(
                      "https://restaurant-os-web-staging.cyborgaagence.workers.dev",
                    )
                  }
                  style={styles.demoChip}
                >
                  <Text style={styles.demoChipText}>Staging Cloud (Test 0 FCFA)</Text>
                </Pressable>
                <Pressable
                  onPress={() =>
                    setServerDraft(
                      "https://restaurant-os-web-prod.cyborgaagence.workers.dev",
                    )
                  }
                  style={styles.demoChip}
                >
                  <Text style={styles.demoChipText}>Production Cloud</Text>
                </Pressable>
              </View>
              <TextInput
                style={styles.input}
                value={serverDraft}
                onChangeText={setServerDraft}
                placeholder="http://10.0.2.2:3000"
                placeholderTextColor={tokens.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <Pressable
                onPress={handleSaveAndTestServer}
                disabled={testingHealth}
                style={styles.secondaryBtn}
              >
                {testingHealth ? (
                  <ActivityIndicator size="small" color={tokens.ink} />
                ) : (
                  <Text style={styles.secondaryBtnText}>
                    {isEn ? "Save & test /health" : "Enregistrer & tester /health"}
                  </Text>
                )}
              </Pressable>
              {healthFeedback ? <Text style={styles.healthFeedback}>{healthFeedback}</Text> : null}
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
    prefBar: {
      flexDirection: "row",
      justifyContent: "flex-end",
      gap: ROS_SPACING.sm,
    },
    prefPill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: ROS_RADIUS.pill,
      backgroundColor: tokens.shellSurface,
      borderWidth: 1,
      borderColor: tokens.shellBorder,
    },
    prefPillText: {
      fontSize: 12,
      fontWeight: "700",
      color: tokens.shellText,
    },
    brandBlock: {
      alignItems: "center",
      marginTop: ROS_SPACING.xs,
      marginBottom: ROS_SPACING.xs,
    },
    logoBadge: {
      width: 52,
      height: 52,
      borderRadius: ROS_RADIUS.lg,
      backgroundColor: tokens.shellSurface,
      borderWidth: 1,
      borderColor: tokens.shellBorder,
      alignItems: "center",
      justifyContent: "center",
      marginBottom: ROS_SPACING.sm,
    },
    brandTitle: {
      fontSize: 26,
      fontWeight: "800",
      letterSpacing: 1,
      color: tokens.onPrimary,
    },
    brandApostrophe: {
      color: tokens.brandAccent,
    },
    brandSubtitle: {
      fontSize: 13,
      color: tokens.brandGold,
      fontWeight: "600",
      marginTop: 2,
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
      fontSize: 19,
      fontWeight: "800",
      color: tokens.ink,
    },
    cardDesc: {
      fontSize: 13,
      color: tokens.textMuted,
      lineHeight: 19,
    },
    inputLabel: {
      fontSize: 13,
      fontWeight: "700",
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
      fontSize: 15,
      color: tokens.ink,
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
      color: "#111111",
      fontSize: 15,
      fontWeight: "800",
    },
    rowLinks: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingTop: ROS_SPACING.xs,
    },
    linkBtn: {
      minHeight: 36,
      justifyContent: "center",
    },
    linkText: {
      fontSize: 13,
      fontWeight: "700",
      color: tokens.brandPrimary,
    },
    linkMuted: {
      fontSize: 13,
      fontWeight: "600",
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
      fontSize: 12,
      fontWeight: "700",
      color: tokens.textMuted,
    },
    demoList: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: ROS_SPACING.sm,
    },
    demoChip: {
      backgroundColor: tokens.brandCream,
      borderColor: tokens.pendingBorder,
      borderWidth: 1,
      borderRadius: ROS_RADIUS.pill,
      paddingHorizontal: ROS_SPACING.md,
      paddingVertical: 7,
    },
    demoChipText: {
      fontSize: 12,
      fontWeight: "700",
      color: tokens.brandPrimary,
    },
    serverToggle: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      paddingVertical: ROS_SPACING.sm,
    },
    serverToggleText: {
      fontSize: 12,
      color: tokens.shellMuted,
      fontWeight: "600",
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
      fontSize: 13,
      fontWeight: "700",
      color: tokens.ink,
    },
    healthFeedback: {
      fontSize: 12,
      fontWeight: "600",
      color: tokens.info,
    },
  });
}
