import { Ionicons } from "@expo/vector-icons";
import React, { useState } from "react";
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
import { ROS_RADIUS, ROS_SPACING, ROS_TOKENS } from "../../src/theme/tokens";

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
          <View style={styles.brandBlock}>
            <View style={styles.logoBadge}>
              <Ionicons name="restaurant" size={24} color={ROS_TOKENS.brandGold} />
            </View>
            <Text style={styles.brandTitle}>Restaurant OS</Text>
            <Text style={styles.brandSubtitle}>Application Équipe & Salle</Text>
          </View>

          <View style={styles.card}>
            {status === "two_factor_required" ? (
              <>
                <Text style={styles.cardTitle}>Double authentification (2FA)</Text>
                <Text style={styles.cardDesc}>
                  {useBackupCode
                    ? "Saisissez l'un de vos codes de secours à 10 caractères."
                    : "Saisissez le code TOTP à 6 chiffres généré par votre application d'authentification."}
                </Text>

                <Text style={styles.inputLabel}>
                  {useBackupCode ? "Code de secours" : "Code TOTP (6 chiffres)"}
                </Text>
                <TextInput
                  style={styles.input}
                  value={totpCode}
                  onChangeText={setTotpCode}
                  placeholder={useBackupCode ? "ex. A1B2C3D4E5" : "000000"}
                  placeholderTextColor={ROS_TOKENS.textMuted}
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
                    <ActivityIndicator color={ROS_TOKENS.brandGold} />
                  ) : (
                    <Text style={styles.primaryBtnText}>Valider la connexion</Text>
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
                      {useBackupCode ? "Utiliser un code TOTP" : "Utiliser un code de secours"}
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
                    <Text style={styles.linkMuted}>Retour</Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <>
                <Text style={styles.cardTitle}>Connexion collaborateur</Text>
                <Text style={styles.cardDesc}>
                  Accédez au service du jour, aux réservations et au suivi des tables en direct.
                </Text>

                <Text style={styles.inputLabel}>E-mail professionnel</Text>
                <TextInput
                  style={styles.input}
                  value={email}
                  onChangeText={setEmail}
                  placeholder="equipe@restaurant.ci"
                  placeholderTextColor={ROS_TOKENS.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="email-address"
                />

                <Text style={styles.inputLabel}>Mot de passe</Text>
                <TextInput
                  style={styles.input}
                  value={password}
                  onChangeText={setPassword}
                  placeholder="••••••••••"
                  placeholderTextColor={ROS_TOKENS.textMuted}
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
                    <ActivityIndicator color={ROS_TOKENS.brandGold} />
                  ) : (
                    <Text style={styles.primaryBtnText}>Se connecter</Text>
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
            <Ionicons name="server-outline" size={16} color={ROS_TOKENS.shellMuted} />
            <Text style={styles.serverToggleText}>
              Serveur API : {apiBaseUrl}
            </Text>
            <Ionicons
              name={showServerConfig ? "chevron-up" : "chevron-down"}
              size={16}
              color={ROS_TOKENS.shellMuted}
            />
          </Pressable>

          {showServerConfig ? (
            <View style={styles.serverCard}>
              <Text style={styles.serverHint}>
                Émulateur Android : http://10.0.2.2:3000 · iOS/Web : http://localhost:3000 ·
                Téléphone Wi-Fi : http://&lt;IP-PC&gt;:3000
              </Text>
              <TextInput
                style={styles.input}
                value={serverDraft}
                onChangeText={setServerDraft}
                placeholder="http://10.0.2.2:3000"
                placeholderTextColor={ROS_TOKENS.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <Pressable
                onPress={handleSaveAndTestServer}
                disabled={testingHealth}
                style={styles.secondaryBtn}
              >
                {testingHealth ? (
                  <ActivityIndicator size="small" color={ROS_TOKENS.ink} />
                ) : (
                  <Text style={styles.secondaryBtnText}>Enregistrer &amp; tester /health</Text>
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

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: ROS_TOKENS.shellBg,
  },
  flex: {
    flex: 1,
  },
  scroll: {
    padding: ROS_SPACING.xl,
    paddingBottom: 40,
    gap: ROS_SPACING.lg,
  },
  brandBlock: {
    alignItems: "center",
    marginTop: ROS_SPACING.md,
    marginBottom: ROS_SPACING.xs,
  },
  logoBadge: {
    width: 52,
    height: 52,
    borderRadius: ROS_RADIUS.lg,
    backgroundColor: ROS_TOKENS.shellSurface,
    borderWidth: 1,
    borderColor: ROS_TOKENS.shellBorder,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: ROS_SPACING.sm,
  },
  brandTitle: {
    fontSize: 24,
    fontWeight: "800",
    color: ROS_TOKENS.onPrimary,
  },
  brandSubtitle: {
    fontSize: 13,
    color: ROS_TOKENS.brandGold,
    fontWeight: "600",
    marginTop: 2,
  },
  card: {
    backgroundColor: ROS_TOKENS.surface,
    borderRadius: ROS_RADIUS.xl,
    padding: ROS_SPACING.xl,
    gap: ROS_SPACING.md,
  },
  cardTitle: {
    fontSize: 19,
    fontWeight: "800",
    color: ROS_TOKENS.ink,
  },
  cardDesc: {
    fontSize: 13,
    color: ROS_TOKENS.textMuted,
    lineHeight: 19,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: "700",
    color: ROS_TOKENS.ink,
    marginTop: 2,
  },
  input: {
    minHeight: 46,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
    backgroundColor: ROS_TOKENS.surfaceSubtle,
    borderRadius: ROS_RADIUS.md,
    paddingHorizontal: ROS_SPACING.md,
    fontSize: 15,
    color: ROS_TOKENS.ink,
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
  primaryBtn: {
    minHeight: 48,
    backgroundColor: ROS_TOKENS.shellBg,
    borderRadius: ROS_RADIUS.md,
    alignItems: "center",
    justifyContent: "center",
    marginTop: ROS_SPACING.xs,
  },
  disabledBtn: {
    opacity: 0.65,
  },
  primaryBtnText: {
    color: ROS_TOKENS.brandGold,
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
    color: ROS_TOKENS.brandPrimary,
  },
  linkMuted: {
    fontSize: 13,
    fontWeight: "600",
    color: ROS_TOKENS.textMuted,
  },
  demoBox: {
    marginTop: ROS_SPACING.xs,
    paddingTop: ROS_SPACING.md,
    borderTopWidth: 1,
    borderTopColor: ROS_TOKENS.borderSubtle,
    gap: ROS_SPACING.sm,
  },
  demoTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: ROS_TOKENS.textMuted,
  },
  demoList: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: ROS_SPACING.sm,
  },
  demoChip: {
    backgroundColor: ROS_TOKENS.brandCream,
    borderColor: ROS_TOKENS.pendingBorder,
    borderWidth: 1,
    borderRadius: ROS_RADIUS.pill,
    paddingHorizontal: ROS_SPACING.md,
    paddingVertical: 7,
  },
  demoChipText: {
    fontSize: 12,
    fontWeight: "700",
    color: ROS_TOKENS.brandPrimary,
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
    color: ROS_TOKENS.shellMuted,
    fontWeight: "600",
  },
  serverCard: {
    backgroundColor: ROS_TOKENS.surface,
    borderRadius: ROS_RADIUS.lg,
    padding: ROS_SPACING.lg,
    gap: ROS_SPACING.sm,
  },
  serverHint: {
    fontSize: 12,
    color: ROS_TOKENS.textMuted,
    lineHeight: 17,
  },
  secondaryBtn: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
    borderRadius: ROS_RADIUS.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: ROS_TOKENS.surfaceSubtle,
  },
  secondaryBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: ROS_TOKENS.ink,
  },
  healthFeedback: {
    fontSize: 12,
    fontWeight: "600",
    color: ROS_TOKENS.info,
  },
});
