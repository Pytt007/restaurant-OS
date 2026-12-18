import { Ionicons } from "@expo/vector-icons";
import React, { useState } from "react";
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
import { ROS_RADIUS, ROS_SPACING, ROS_TOKENS } from "../../src/theme/tokens";

export default function ProfileScreen() {
  const { me, activeRestaurant, apiBaseUrl, switchRestaurant, refreshMe, signOut } = useAuth();
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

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
        title="Établissement & Compte"
        subtitle={me?.user.email ?? ""}
        rightSlot={
          <Pressable onPress={() => void refreshMe()} style={styles.refreshBtn}>
            <Ionicons name="refresh" size={18} color={ROS_TOKENS.brandGold} />
          </Pressable>
        }
      />

      <ScrollView style={styles.body} contentContainerStyle={styles.content}>
        {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Collaborateur connecté</Text>
          <Text style={styles.userName}>{me?.user.name ?? "Utilisateur"}</Text>
          <Text style={styles.userEmail}>{me?.user.email ?? "—"}</Text>
          <View style={styles.badgeRow}>
            <StatusBadge
              label={me?.user.twoFactorEnabled ? "2FA TOTP active" : "2FA non activée"}
              color={me?.user.twoFactorEnabled ? ROS_TOKENS.success : ROS_TOKENS.pending}
              bgColor={me?.user.twoFactorEnabled ? ROS_TOKENS.successBg : ROS_TOKENS.pendingBg}
              borderColor={
                me?.user.twoFactorEnabled ? ROS_TOKENS.successBorder : ROS_TOKENS.pendingBorder
              }
            />
            {me?.isSaasAdmin ? (
              <StatusBadge
                label="Super Admin SaaS"
                color={ROS_TOKENS.info}
                bgColor={ROS_TOKENS.infoBg}
                borderColor={ROS_TOKENS.infoBorder}
              />
            ) : null}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>
            Établissements accessibles ({me?.restaurants.length ?? 0})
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
                    {rest.currentPlanCode.toUpperCase()} · Rôle {rest.roleCode} · {rest.timezone}
                  </Text>
                </View>
                {isSwitching ? (
                  <ActivityIndicator size="small" color={ROS_TOKENS.brandPrimary} />
                ) : isCurrent ? (
                  <Ionicons name="checkmark-circle" size={22} color={ROS_TOKENS.success} />
                ) : (
                  <Text style={styles.switchLink}>Basculer</Text>
                )}
              </Pressable>
            );
          })}
        </View>

        {activeRestaurant ? (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Droits effectifs ({activeRestaurant.name})</Text>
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
          <Text style={styles.sectionTitle}>Environnement API</Text>
          <Text style={styles.apiUrl}>{apiBaseUrl}</Text>
          <Text style={styles.apiHint}>
            Mode Bearer sécurisé (Keychain / Keystore). L&apos;URL API peut être modifiée depuis
            l&apos;écran de connexion.
          </Text>
        </View>

        <Pressable
          onPress={() => void handleSignOut()}
          disabled={signingOut}
          style={styles.logoutBtn}
        >
          {signingOut ? (
            <ActivityIndicator color={ROS_TOKENS.onDanger} />
          ) : (
            <>
              <Ionicons name="log-out-outline" size={18} color={ROS_TOKENS.onDanger} />
              <Text style={styles.logoutText}>Se déconnecter</Text>
            </>
          )}
        </Pressable>
      </ScrollView>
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
    backgroundColor: ROS_TOKENS.shellSurface,
    alignItems: "center",
    justifyContent: "center",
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
    padding: ROS_SPACING.lg,
    gap: ROS_SPACING.sm,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: ROS_TOKENS.textMuted,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  userName: {
    fontSize: 18,
    fontWeight: "800",
    color: ROS_TOKENS.ink,
  },
  userEmail: {
    fontSize: 14,
    color: ROS_TOKENS.textMuted,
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
    borderColor: ROS_TOKENS.border,
    backgroundColor: ROS_TOKENS.surfaceSubtle,
  },
  restRowActive: {
    borderColor: ROS_TOKENS.successBorder,
    backgroundColor: ROS_TOKENS.successBg,
  },
  restInfo: {
    flex: 1,
    gap: 2,
  },
  restName: {
    fontSize: 15,
    fontWeight: "800",
    color: ROS_TOKENS.ink,
  },
  restMeta: {
    fontSize: 12,
    color: ROS_TOKENS.textMuted,
  },
  switchLink: {
    fontSize: 13,
    fontWeight: "800",
    color: ROS_TOKENS.brandPrimary,
  },
  permList: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  permChip: {
    backgroundColor: ROS_TOKENS.surfaceSubtle,
    borderWidth: 1,
    borderColor: ROS_TOKENS.border,
    borderRadius: ROS_RADIUS.sm,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  permText: {
    fontSize: 11,
    fontWeight: "600",
    color: ROS_TOKENS.ink,
  },
  apiUrl: {
    fontSize: 13,
    fontWeight: "700",
    color: ROS_TOKENS.ink,
  },
  apiHint: {
    fontSize: 12,
    color: ROS_TOKENS.textMuted,
    lineHeight: 17,
  },
  logoutBtn: {
    minHeight: 48,
    borderRadius: ROS_RADIUS.md,
    backgroundColor: ROS_TOKENS.danger,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  logoutText: {
    color: ROS_TOKENS.onDanger,
    fontSize: 15,
    fontWeight: "800",
  },
});
