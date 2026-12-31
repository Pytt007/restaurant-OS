import { Ionicons } from "@expo/vector-icons";
import {
  CameraView,
  useCameraPermissions,
  type BarcodeScanningResult,
} from "expo-camera";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Linking,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  Vibration,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AppPressable } from "../src/components/AppPressable";
import { EmptyState } from "../src/components/EmptyState";
import { OfflineBanner } from "../src/components/OfflineBanner";
import { RestaurantStatusBanner } from "../src/components/RestaurantStatusBanner";
import { ScreenHeader } from "../src/components/ScreenHeader";
import { StatusBadge } from "../src/components/StatusBadge";
import {
  ApiClientError,
  type QuickCheckInOutcomeDto,
} from "../src/lib/api-client";
import { useAuth } from "../src/lib/auth-context";
import { resolveRestaurantLogoUri } from "../src/lib/config";
import { safeNavigateBack } from "../src/lib/navigation";
import { extractCheckInCodeFromQrPayload } from "../src/lib/qr-code-parser";
import { canAccessQrScanner } from "../src/lib/reservation-helpers";
import { useMobilePreferences } from "../src/theme/preferences-context";
import {
  ROS_FONTS,
  ROS_RADIUS,
  ROS_SPACING,
  type RosMobilePalette,
} from "../src/theme/tokens";

export default function QrAndTicketCheckInScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const isTablet = windowWidth >= 768;
  const params = useLocalSearchParams<{ code?: string }>();
  const { api, activeRestaurant, apiBaseUrl } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const allowScanner = canAccessQrScanner(
    activeRestaurant?.permissions ?? [],
    Boolean(activeRestaurant?.isPrimaryOwner),
  );

  const [permission, requestPermission] = useCameraPermissions();
  const [cameraActive, setCameraActive] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const scanLockRef = useRef(false);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const [rawInput, setRawInput] = useState("");
  const [seatImmediately, setSeatImmediately] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [lastFlash, setLastFlash] = useState<"ok" | "err" | null>(null);
  const [history, setHistory] = useState<QuickCheckInOutcomeDto[]>([]);

  const scheduleTimer = useCallback((fn: () => void, delayMs: number) => {
    const timerId = setTimeout(() => {
      timersRef.current = timersRef.current.filter((id) => id !== timerId);
      fn();
    }, delayMs);
    timersRef.current.push(timerId);
  }, []);

  useEffect(() => {
    return () => {
      for (const timerId of timersRef.current) {
        clearTimeout(timerId);
      }
      timersRef.current = [];
    };
  }, []);

  // Bouton retour physique Android : referme d'abord le flux caméra actif
  useEffect(() => {
    if (!cameraActive) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      setCameraActive(false);
      setTorchOn(false);
      return true;
    });
    return () => sub.remove();
  }, [cameraActive]);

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
      setLastFlash("err");
      setErrorText(
        isEn
          ? "Enter or scan a valid ROS-…, EVT-…, or PASS-… code."
          : "Saisissez ou scannez un code valide (ROS-…, EVT-… ou PASS-…).",
      );
      scheduleTimer(() => setLastFlash(null), 1500);
      return;
    }

    setSubmitting(true);
    setErrorText(null);
    try {
      const res = await api.quickCheckInByCode(activeRestaurant.id, {
        code: candidate,
        seatImmediately,
      });
      setLastFlash("ok");
      setHistory((prev) => [res, ...prev.slice(0, 9)]);
      setRawInput("");
    } catch (err) {
      setLastFlash("err");
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Check-in failed."
            : "Validation impossible.",
      );
    } finally {
      setSubmitting(false);
      scheduleTimer(() => setLastFlash(null), 1500);
    }
  }

  function handleBarcodeScanned(result: BarcodeScanningResult) {
    if (scanLockRef.current || submitting) return;
    const rawData = result.data ?? "";
    const extracted = extractCheckInCodeFromQrPayload(rawData);
    if (!extracted) {
      scanLockRef.current = true;
      setLastFlash("err");
      setErrorText(
        isEn
          ? "Unrecognized QR code (expected ROS-…, EVT-…, or PASS-…)."
          : "QR Code non reconnu (format attendu : ROS-…, EVT-… ou PASS-…).",
      );
      scheduleTimer(() => {
        scanLockRef.current = false;
        setLastFlash(null);
      }, 1500);
      return;
    }

    // Retour haptique discret + fermeture automatique de la caméra après détection d'un QR valide
    try {
      Vibration.vibrate(40);
    } catch {
      // Ignoré sur les plateformes sans moteur vibrant (ex. Web desktop)
    }

    scanLockRef.current = true;
    setCameraActive(false);
    setTorchOn(false);
    setRawInput(extracted);
    void handleValidateCode(extracted).finally(() => {
      scheduleTimer(() => {
        scanLockRef.current = false;
      }, 1200);
    });
  }

  const cameraDeniedForever =
    permission !== null && !permission.granted && !permission.canAskAgain;

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "QR & Ticket Check-in" : "Check-in QR & Billets"}
        subtitle={
          isEn
            ? "Bookings (ROS-…), Events (EVT-…) & Day-Pass (PASS-…)"
            : "Réservations (ROS-…), Événements (EVT-…) & Day-Pass (PASS-…)"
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
      >
        {!activeRestaurant ? (
          <EmptyState
            icon="storefront-outline"
            title={isEn ? "No linked venue" : "Aucun établissement rattaché"}
            description={
              isEn
                ? "Select an active venue before scanning guest passes."
                : "Sélectionnez un établissement actif avant de scanner des QR clients."
            }
          />
        ) : !allowScanner ? (
          <EmptyState
            icon="lock-closed-outline"
            title={isEn ? "Access restricted" : "Accès réservé"}
            description={
              isEn
                ? "Your role does not include check-in, seating, or table completion permissions."
                : "Votre rôle ne dispose pas des droits d'arrivée, d'installation ou de clôture salle."
            }
          />
        ) : (
          <>
            <RestaurantStatusBanner />
            <OfflineBanner timeZone={activeRestaurant.timezone ?? "Africa/Abidjan"} />

            <View
              style={[
                styles.card,
                lastFlash === "ok" ? styles.cardFlashOk : null,
                lastFlash === "err" ? styles.cardFlashErr : null,
              ]}
            >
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

              <View style={styles.cameraActionsRow}>
                <AppPressable
                  accessibilityRole="button"
                  onPress={() => void handleToggleCamera()}
                  style={[
                    styles.cameraToggleBtn,
                    cameraActive ? styles.cameraToggleBtnActive : null,
                  ]}
                >
                  <Ionicons
                    name={cameraActive ? "videocam-off-outline" : "camera-outline"}
                    size={19}
                    color={cameraActive ? tokens.onCamera : tokens.onBrandAccent}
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
                </AppPressable>

                {cameraActive ? (
                  <AppPressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      torchOn
                        ? isEn
                          ? "Turn off flashlight"
                          : "Éteindre la lampe torche"
                        : isEn
                          ? "Turn on flashlight"
                          : "Allumer la lampe torche"
                    }
                    accessibilityState={{ selected: torchOn }}
                    onPress={() => setTorchOn((prev) => !prev)}
                    style={[styles.torchBtn, torchOn ? styles.torchBtnActive : null]}
                  >
                    <Ionicons
                      name={torchOn ? "flashlight" : "flashlight-outline"}
                      size={18}
                      color={torchOn ? tokens.onBrandAccent : tokens.ink}
                    />
                  </AppPressable>
                ) : null}
              </View>

              {cameraDeniedForever ? (
                <AppPressable
                  accessibilityRole="button"
                  onPress={() => void Linking.openSettings()}
                  style={styles.settingsBtn}
                >
                  <Ionicons name="settings-outline" size={16} color={tokens.brandPrimary} />
                  <Text style={styles.settingsBtnText}>
                    {isEn ? "Open app settings to enable camera" : "Ouvrir les réglages caméra"}
                  </Text>
                </AppPressable>
              ) : null}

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
                  <AppPressable
                    key={prefix}
                    accessibilityRole="button"
                    onPress={() => setRawInput(prefix)}
                    style={styles.prefixChip}
                  >
                    <Text style={styles.prefixChipText}>{prefix}…</Text>
                  </AppPressable>
                ))}
              </View>

              <TextInput
                accessibilityLabel={
                  isEn
                    ? "Reservation, event ticket, or day-pass code"
                    : "Code réservation, billet événement ou day-pass"
                }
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
                      ? "Applies to ROS-… bookings with an assigned table (starts occupancy timer)"
                      : "S'applique aux réservations ROS-… avec table attribuée (lance le chrono salle)"}
                  </Text>
                </View>
                <Switch
                  accessibilityLabel={
                    isEn ? "Seat immediately at table" : "Installer immédiatement à table"
                  }
                  accessibilityState={{ checked: seatImmediately }}
                  value={seatImmediately}
                  onValueChange={setSeatImmediately}
                  thumbColor={seatImmediately ? tokens.onBrandAccent : tokens.surface}
                  trackColor={{ false: tokens.border, true: tokens.brandAccent }}
                />
              </View>

              {errorText ? (
                <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
                  {errorText}
                </Text>
              ) : null}

              <AppPressable
                accessibilityRole="button"
                accessibilityState={{
                  disabled: submitting || !rawInput.trim(),
                  busy: submitting,
                }}
                disabled={submitting || !rawInput.trim()}
                onPress={() => void handleValidateCode()}
                style={[
                  styles.primaryBtn,
                  submitting || !rawInput.trim() ? styles.disabledBtn : null,
                ]}
              >
                {submitting ? (
                  <ActivityIndicator color={tokens.onBrandAccent} />
                ) : (
                  <>
                    <Ionicons
                      name="checkmark-circle"
                      size={18}
                      color={tokens.onBrandAccent}
                    />
                    <Text style={styles.primaryBtnText}>
                      {isEn ? "Validate Check-in" : "Valider l'entrée"}
                    </Text>
                  </>
                )}
              </AppPressable>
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
      maxWidth: 720,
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
    card: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.lg,
      gap: ROS_SPACING.md,
    },
    cardFlashOk: {
      borderWidth: 2,
      borderColor: tokens.success,
    },
    cardFlashErr: {
      borderWidth: 2,
      borderColor: tokens.danger,
    },
    iconBanner: { flexDirection: "row", alignItems: "center", gap: ROS_SPACING.md },
    flexOne: { flex: 1 },
    cardTitle: { fontFamily: ROS_FONTS.extrabold, fontSize: 16, color: tokens.ink },
    cardDesc: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 12,
      color: tokens.textMuted,
      marginTop: 2,
      lineHeight: 17,
    },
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
      backgroundColor: tokens.shellBg,
      borderWidth: 1,
      borderColor: tokens.border,
    },
    cameraToggleText: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 14,
      color: tokens.onBrandAccent,
    },
    cameraToggleTextActive: {
      color: tokens.onCamera,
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
    settingsBtn: {
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.pendingBorder,
      backgroundColor: tokens.brandCream,
      paddingHorizontal: ROS_SPACING.md,
    },
    settingsBtnText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.brandPrimary,
    },
    cameraFrameWrap: {
      height: 240,
      borderRadius: ROS_RADIUS.lg,
      overflow: "hidden",
      backgroundColor: tokens.shellBg,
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
      borderColor: tokens.brandAccent,
      borderRadius: ROS_RADIUS.md,
    },
    cameraHintText: {
      textAlign: "center",
      color: tokens.onCamera,
      fontFamily: ROS_FONTS.bold,
      fontSize: 11,
      backgroundColor: tokens.cameraOverlay,
      paddingVertical: 6,
      paddingHorizontal: 10,
    },
    prefixRow: { flexDirection: "row", gap: ROS_SPACING.sm },
    prefixChip: {
      flex: 1,
      minHeight: 40,
      justifyContent: "center",
      paddingVertical: 8,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      alignItems: "center",
    },
    prefixChipText: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 13,
      color: tokens.brandPrimary,
    },
    codeInput: {
      minHeight: 50,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.md,
      paddingHorizontal: ROS_SPACING.md,
      fontFamily: ROS_FONTS.bold,
      fontSize: 16,
      color: tokens.ink,
    },
    switchRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: ROS_SPACING.sm,
    },
    switchTitle: { fontFamily: ROS_FONTS.bold, fontSize: 14, color: tokens.ink },
    switchSub: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 11,
      color: tokens.textMuted,
      lineHeight: 15,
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
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
    },
    disabledBtn: { opacity: 0.55 },
    primaryBtnText: {
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onBrandAccent,
      fontSize: 15,
    },
    sectionTitle: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 13,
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
    historyGuest: { fontFamily: ROS_FONTS.extrabold, fontSize: 14, color: tokens.ink },
    historyMsg: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 12,
      color: tokens.textMuted,
      marginTop: 2,
    },
  });
}
