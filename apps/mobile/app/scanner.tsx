import { Ionicons } from "@expo/vector-icons";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ScreenHeader } from "../src/components/ScreenHeader";
import { StatusBadge } from "../src/components/StatusBadge";
import {
  ApiClientError,
  type QuickCheckInOutcomeDto,
} from "../src/lib/api-client";
import { useAuth } from "../src/lib/auth-context";
import { extractCheckInCodeFromQrPayload } from "../src/lib/qr-code-parser";
import { useMobilePreferences } from "../src/theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING, type RosMobilePalette } from "../src/theme/tokens";

export default function QrAndTicketCheckInScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ code?: string }>();
  const { api, activeRestaurant } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);

  const [permission, requestPermission] = useCameraPermissions();
  const [cameraActive, setCameraActive] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const scanLockRef = useRef(false);

  const [rawInput, setRawInput] = useState("");
  const [seatImmediately, setSeatImmediately] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [history, setHistory] = useState<QuickCheckInOutcomeDto[]>([]);

  useEffect(() => {
    if (params.code && typeof params.code === "string") {
      const parsed = extractCheckInCodeFromQrPayload(params.code);
      if (parsed) {
        setRawInput(parsed);
      }
    }
  }, [params.code]);

  async function handleToggleCamera() {
    setErrorText(null);
    if (cameraActive) {
      setCameraActive(false);
      setTorchOn(false);
      return;
    }
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        setErrorText(
          isEn
            ? "Camera permission is required to scan guest QR codes."
            : "Autorisez l'accès à la caméra dans les réglages pour scanner les QR Codes clients.",
        );
        return;
      }
    }
    scanLockRef.current = false;
    setCameraActive(true);
  }

  async function handleValidateCode(overrideInput?: string) {
    if (!activeRestaurant) return;
    const candidate = extractCheckInCodeFromQrPayload(overrideInput ?? rawInput);
    if (!candidate) {
      setErrorText(
        isEn
          ? "Enter or scan a valid ROS-…, EVT-…, or PASS-… code."
          : "Saisissez ou scannez un code valide (ROS-…, EVT-… ou PASS-…).",
      );
      return;
    }

    setSubmitting(true);
    setErrorText(null);
    try {
      const res = await api.quickCheckInByCode(activeRestaurant.id, {
        code: candidate,
        seatImmediately,
      });
      setHistory((prev) => [res, ...prev.slice(0, 9)]);
      setRawInput("");
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Check-in failed."
            : "Validation impossible.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  function handleBarcodeScanned(result: BarcodeScanningResult) {
    if (scanLockRef.current || submitting) return;
    const extracted = extractCheckInCodeFromQrPayload(result.data ?? "");
    if (!extracted) return;

    scanLockRef.current = true;
    setCameraActive(false);
    setTorchOn(false);
    setRawInput(extracted);
    void handleValidateCode(extracted).finally(() => {
      setTimeout(() => {
        scanLockRef.current = false;
      }, 1200);
    });
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "QR & Ticket Check-in" : "Check-in QR & Billets"}
        subtitle={
          isEn
            ? "Bookings (ROS-…), Events (EVT-…) & Day-Pass (PASS-…)"
            : "Réservations (ROS-…), Événements (EVT-…) & Day-Pass (PASS-…)"
        }
        rightSlot={
          <Pressable onPress={() => router.back()} style={styles.closeBtn}>
            <Ionicons name="close" size={20} color={tokens.brandGold} />
          </Pressable>
        }
      />

      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.card}>
          <View style={styles.iconBanner}>
            <Ionicons name="qr-code-outline" size={34} color={tokens.brandAccent} />
            <View style={styles.flexOne}>
              <Text style={styles.cardTitle}>
                {isEn
                  ? "Instant Hostess & Door Check-in"
                  : "Contrôle d'accès Accueil & Entrée"}
              </Text>
              <Text style={styles.cardDesc}>
                {isEn
                  ? "Open the live camera scanner or enter a guest reference below."
                  : "Ouvrez la caméra QR directe ou saisissez le code du client ci-dessous."}
              </Text>
            </View>
          </View>

          {/* Bouton Caméra QR Directe + Lampe torche pour salle tamisée */}
          <View style={styles.cameraActionsRow}>
            <Pressable
              onPress={() => void handleToggleCamera()}
              style={[
                styles.cameraToggleBtn,
                cameraActive ? styles.cameraToggleBtnActive : null,
              ]}
            >
              <Ionicons
                name={cameraActive ? "videocam-off-outline" : "camera-outline"}
                size={19}
                color={cameraActive ? "#FFFFFF" : "#111111"}
              />
              <Text
                style={[
                  styles.cameraToggleText,
                  cameraActive ? styles.cameraToggleTextActive : null,
                ]}
              >
                {cameraActive
                  ? isEn
                    ? "Close Camera"
                    : "Fermer la caméra"
                  : isEn
                    ? "Scan QR with Camera"
                    : "Scanner un QR par Caméra"}
              </Text>
            </Pressable>

            {cameraActive ? (
              <Pressable
                onPress={() => setTorchOn((prev) => !prev)}
                style={[styles.torchBtn, torchOn ? styles.torchBtnActive : null]}
              >
                <Ionicons
                  name={torchOn ? "flashlight" : "flashlight-outline"}
                  size={18}
                  color={torchOn ? "#111111" : tokens.ink}
                />
              </Pressable>
            ) : null}
          </View>

          {cameraActive ? (
            <View style={styles.cameraFrameWrap}>
              <CameraView
                style={styles.cameraView}
                facing="back"
                enableTorch={torchOn}
                barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                onBarcodeScanned={handleBarcodeScanned}
              />
              <View pointerEvents="none" style={styles.cameraTargetBox} />
              <Text style={styles.cameraHintText}>
                {isEn
                  ? "Align ROS-… / EVT-… / PASS-… QR inside the frame"
                  : "Visez le QR Code ROS-… / EVT-… / PASS-…"}
              </Text>
            </View>
          ) : null}

          <View style={styles.prefixRow}>
            {(["ROS-", "EVT-", "PASS-"] as const).map((prefix) => (
              <Pressable
                key={prefix}
                onPress={() => setRawInput(prefix)}
                style={styles.prefixChip}
              >
                <Text style={styles.prefixChipText}>{prefix}…</Text>
              </Pressable>
            ))}
          </View>

          <TextInput
            value={rawInput}
            onChangeText={setRawInput}
            placeholder="Ex. ROS-AB12CD34 · EVT-9K3M · PASS-7P2Q"
            placeholderTextColor={tokens.textMuted}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={() => void handleValidateCode()}
            style={styles.codeInput}
          />

          <View style={styles.switchRow}>
            <View style={styles.flexOne}>
              <Text style={styles.switchTitle}>
                {isEn ? "Seat immediately at table" : "Installer immédiatement à table"}
              </Text>
              <Text style={styles.switchSub}>
                {isEn
                  ? "Starts the table occupancy timer right away"
                  : "Démarre tout de suite le chronomètre de table en salle"}
              </Text>
            </View>
            <Switch
              value={seatImmediately}
              onValueChange={setSeatImmediately}
              trackColor={{ false: tokens.border, true: tokens.brandAccent }}
            />
          </View>

          {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}

          <Pressable
            disabled={submitting || !rawInput.trim()}
            onPress={() => void handleValidateCode()}
            style={[
              styles.primaryBtn,
              submitting || !rawInput.trim() ? styles.disabledBtn : null,
            ]}
          >
            {submitting ? (
              <ActivityIndicator color="#111111" />
            ) : (
              <>
                <Ionicons name="checkmark-circle" size={18} color="#111111" />
                <Text style={styles.primaryBtnText}>
                  {isEn ? "Validate Check-in" : "Valider l'entrée"}
                </Text>
              </>
            )}
          </Pressable>
        </View>

        {history.length > 0 ? (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>
              {isEn ? "Validated in this session" : "Entrées validées pendant ce service"}
            </Text>
            {history.map((h, idx) => (
              <View key={`${h.code}-${idx}`} style={styles.historyRow}>
                <View style={styles.flexOne}>
                  <Text style={styles.historyGuest}>
                    {h.guestName} ({h.partySize} {isEn ? "guests" : "pers."})
                  </Text>
                  <Text style={styles.historyMsg}>{h.message}</Text>
                </View>
                <StatusBadge
                  label={h.code}
                  color={tokens.success}
                  bgColor={tokens.successBg}
                  borderColor={tokens.successBorder}
                />
              </View>
            ))}
          </View>
        ) : null}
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
      width: 36,
      height: 36,
      borderRadius: ROS_RADIUS.pill,
      backgroundColor: tokens.shellSurface,
      alignItems: "center",
      justifyContent: "center",
    },
    card: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.lg,
      gap: ROS_SPACING.md,
    },
    iconBanner: { flexDirection: "row", alignItems: "center", gap: ROS_SPACING.md },
    flexOne: { flex: 1 },
    cardTitle: { fontSize: 16, fontWeight: "800", color: tokens.ink },
    cardDesc: { fontSize: 12, color: tokens.textMuted, marginTop: 2, lineHeight: 17 },
    cameraActionsRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: ROS_SPACING.sm,
    },
    cameraToggleBtn: {
      flex: 1,
      minHeight: 46,
      borderRadius: ROS_RADIUS.md,
      backgroundColor: tokens.brandAccent,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
    },
    cameraToggleBtnActive: {
      backgroundColor: "#0F0F10",
      borderWidth: 1,
      borderColor: tokens.border,
    },
    cameraToggleText: {
      fontSize: 14,
      fontWeight: "800",
      color: "#111111",
    },
    cameraToggleTextActive: {
      color: "#FFFFFF",
    },
    torchBtn: {
      width: 46,
      height: 46,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      alignItems: "center",
      justifyContent: "center",
    },
    torchBtnActive: {
      backgroundColor: tokens.brandGold,
      borderColor: tokens.brandAccent,
    },
    cameraFrameWrap: {
      height: 240,
      borderRadius: ROS_RADIUS.lg,
      overflow: "hidden",
      backgroundColor: "#0F0F10",
      borderWidth: 1,
      borderColor: tokens.border,
      position: "relative",
      justifyContent: "flex-end",
    },
    cameraView: {
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    },
    cameraTargetBox: {
      position: "absolute",
      top: 32,
      bottom: 42,
      left: 48,
      right: 48,
      borderWidth: 2,
      borderColor: "#FF8604",
      borderRadius: ROS_RADIUS.md,
    },
    cameraHintText: {
      textAlign: "center",
      color: "#FFFFFF",
      fontSize: 11,
      fontWeight: "700",
      backgroundColor: "rgba(15,15,16,0.72)",
      paddingVertical: 6,
      paddingHorizontal: 10,
    },
    prefixRow: { flexDirection: "row", gap: ROS_SPACING.sm },
    prefixChip: {
      flex: 1,
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      alignItems: "center",
    },
    prefixChipText: { fontSize: 13, fontWeight: "800", color: tokens.brandPrimary },
    codeInput: {
      minHeight: 50,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.md,
      paddingHorizontal: ROS_SPACING.md,
      fontSize: 16,
      fontWeight: "700",
      color: tokens.ink,
    },
    switchRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: ROS_SPACING.sm,
    },
    switchTitle: { fontSize: 14, fontWeight: "700", color: tokens.ink },
    switchSub: { fontSize: 11, color: tokens.textMuted },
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
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
    },
    disabledBtn: { opacity: 0.55 },
    primaryBtnText: { color: "#111111", fontSize: 15, fontWeight: "800" },
    sectionTitle: {
      fontSize: 13,
      fontWeight: "800",
      color: tokens.textMuted,
      textTransform: "uppercase",
    },
    historyRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: ROS_SPACING.sm,
      paddingTop: ROS_SPACING.sm,
      borderTopWidth: 1,
      borderTopColor: tokens.borderSubtle,
    },
    historyGuest: { fontSize: 14, fontWeight: "800", color: tokens.ink },
    historyMsg: { fontSize: 12, color: tokens.textMuted, marginTop: 2 },
  });
}
