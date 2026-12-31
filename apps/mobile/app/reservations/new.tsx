import { Ionicons } from "@expo/vector-icons";
import { createStaffReservationBodySchema } from "@ros/contracts";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AppPressable } from "../../src/components/AppPressable";
import { DateBar } from "../../src/components/DateBar";
import { EmptyState } from "../../src/components/EmptyState";
import { OfflineBanner } from "../../src/components/OfflineBanner";
import { RestaurantStatusBanner } from "../../src/components/RestaurantStatusBanner";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { ApiClientError, type AvailabilitySlotDto } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { resolveRestaurantLogoUri } from "../../src/lib/config";
import { safeNavigateBack } from "../../src/lib/navigation";
import {
  formatLocalTime,
  normalizeStaffPhoneInput,
} from "../../src/lib/reservation-helpers";
import { useCurrentLocalDate } from "../../src/lib/use-current-local-date";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import {
  ROS_FONTS,
  ROS_RADIUS,
  ROS_SPACING,
  type RosMobilePalette,
} from "../../src/theme/tokens";

export default function NewReservationScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isTablet = width >= 768;
  const { api, activeRestaurant, apiBaseUrl } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = React.useMemo(() => createStyles(tokens), [tokens]);
  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const timeZone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayDate = useCurrentLocalDate(timeZone);

  const [selectedDate, setSelectedDate] = useState(todayDate);
  const [partySize, setPartySize] = useState(2);
  const [slots, setSlots] = useState<AvailabilitySlotDto[]>([]);
  const [outsideWindowReason, setOutsideWindowReason] = useState<string | null>(null);
  const [loadingSlots, setLoadingSlots] = useState(true);
  const [selectedSlotIso, setSelectedSlotIso] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const phoneRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const emailRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const notesRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  const loadSlots = useCallback(async () => {
    if (!activeRestaurant) {
      setLoadingSlots(false);
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoadingSlots(true);
    setSelectedSlotIso(null);
    setOutsideWindowReason(null);
    setErrorText(null);
    try {
      const res = await api.getAvailability(activeRestaurant.id, {
        date: selectedDate,
        partySize,
      });
      if (seq !== reqSeqRef.current) return;
      if (!res.withinBookingWindow) {
        setSlots([]);
        setOutsideWindowReason(
          res.reasonIfOutsideWindow ||
            (isEn
              ? "This date is outside the booking window."
              : "Cette date est hors de la fenêtre de réservation."),
        );
        return;
      }
      const availableSlots = res.slots.filter((s) => s.available);
      setSlots(availableSlots);
      if (availableSlots[0]) {
        setSelectedSlotIso(availableSlots[0].startsAt);
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Unable to load availability."
            : "Impossible de charger les disponibilités.",
      );
    } finally {
      if (seq === reqSeqRef.current) {
        setLoadingSlots(false);
      }
    }
  }, [api, activeRestaurant, selectedDate, partySize, isEn]);

  useEffect(() => {
    void loadSlots();
  }, [loadSlots]);

  async function handleSubmit() {
    if (!activeRestaurant || !selectedSlotIso) {
      setErrorText(
        isEn
          ? "Please select an available time slot first."
          : "Sélectionnez d'abord un créneau horaire disponible.",
      );
      return;
    }

    const cleanName = name.trim();
    if (!cleanName) {
      setErrorText(
        isEn ? "Guest full name is required." : "Le nom complet du client est requis.",
      );
      return;
    }

    const normalizedPhone = normalizeStaffPhoneInput(phone);
    const cleanEmail = email.trim().length > 0 ? email.trim() : undefined;
    if (!normalizedPhone && !cleanEmail) {
      setErrorText(
        isEn
          ? "Provide at least an international phone number or an email address."
          : "Un numéro de téléphone ou une adresse e-mail est requis.",
      );
      return;
    }

    const candidate = {
      name: cleanName,
      phone: normalizedPhone,
      email: cleanEmail,
      notes: notes.trim().length > 0 ? notes.trim() : undefined,
      startsAt: selectedSlotIso,
      partySize,
      source: "staff" as const,
    };

    const parsed = createStaffReservationBodySchema.safeParse(candidate);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path[0];
      if (isEn) {
        if (field === "phone") {
          setErrorText("Enter a valid international phone number (e.g. +2250701020304).");
        } else if (field === "email") {
          setErrorText("Enter a valid email address.");
        } else {
          setErrorText("Invalid booking details. Please check your inputs.");
        }
      } else {
        setErrorText(issue?.message ?? "Données de réservation invalides.");
      }
      return;
    }

    setSubmitting(true);
    setErrorText(null);
    try {
      const created = await api.createStaffReservation(activeRestaurant.id, parsed.data);
      router.replace(`/reservations/${created.reservation.id}`);
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : isEn
            ? "Unable to create booking."
            : "Impossible de créer la réservation.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "New booking" : "Nouvelle réservation"}
        subtitle={activeRestaurant?.name ?? ""}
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

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={Platform.OS === "ios" ? 88 : 0}
      >
        <ScrollView
          style={styles.body}
          contentContainerStyle={[
            styles.content,
            { paddingBottom: Math.max(insets.bottom, 16) + 32 },
            isTablet ? styles.tabletMax : null,
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <OfflineBanner timeZone={timeZone} />
          <RestaurantStatusBanner />

          {!activeRestaurant ? (
            <EmptyState
              icon="storefront-outline"
              title={isEn ? "No active venue" : "Aucun établissement actif"}
              description={
                isEn
                  ? "Select or activate a venue before creating a booking."
                  : "Sélectionnez ou activez un établissement avant de créer une réservation."
              }
            />
          ) : (
            <>
              {errorText ? (
                <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
                  {errorText}
                </Text>
              ) : null}

              <View style={styles.card}>
                <Text style={styles.sectionTitle}>
                  {isEn ? "1. Date, guests & time slot" : "1. Date, couverts & créneau"}
                </Text>
                <DateBar
                  date={selectedDate}
                  todayDate={todayDate}
                  onChangeDate={setSelectedDate}
                />

                <View style={styles.partyRow}>
                  <Text style={styles.partyLabel}>
                    {isEn ? "Number of guests" : "Nombre de couverts"}
                  </Text>
                  <View style={styles.stepper}>
                    <AppPressable
                      accessibilityRole="button"
                      accessibilityLabel={isEn ? "Decrease guests" : "Retirer un couvert"}
                      onPress={() => setPartySize((p) => Math.max(1, p - 1))}
                      style={styles.stepBtn}
                    >
                      <Ionicons name="remove" size={18} color={tokens.ink} />
                    </AppPressable>
                    <Text style={styles.partyValue}>{partySize}</Text>
                    <AppPressable
                      accessibilityRole="button"
                      accessibilityLabel={isEn ? "Increase guests" : "Ajouter un couvert"}
                      onPress={() => setPartySize((p) => Math.min(200, p + 1))}
                      style={styles.stepBtn}
                    >
                      <Ionicons name="add" size={18} color={tokens.ink} />
                    </AppPressable>
                  </View>
                </View>

                <View style={styles.slotsWrap}>
                  {[2, 4, 6, 8, 12, 20].map((preset) => (
                    <AppPressable
                      key={preset}
                      accessibilityRole="button"
                      accessibilityState={{ selected: partySize === preset }}
                      onPress={() => setPartySize(preset)}
                      style={[
                        styles.presetChip,
                        partySize === preset ? styles.slotChipActive : null,
                      ]}
                    >
                      <Text
                        style={[
                          styles.slotText,
                          partySize === preset ? styles.slotTextActive : null,
                        ]}
                      >
                        {preset}p
                      </Text>
                    </AppPressable>
                  ))}
                </View>

                {loadingSlots ? (
                  <ActivityIndicator color={tokens.brandPrimary} />
                ) : outsideWindowReason ? (
                  <Text style={styles.emptySlots}>{outsideWindowReason}</Text>
                ) : slots.length === 0 ? (
                  <Text style={styles.emptySlots}>
                    {isEn
                      ? `No time slot available for ${partySize} guests on this date.`
                      : `Aucun créneau disponible pour ${partySize} couverts à cette date.`}
                  </Text>
                ) : (
                  <View style={styles.slotsWrap}>
                    {slots.map((sl) => {
                      const active = selectedSlotIso === sl.startsAt;
                      return (
                        <AppPressable
                          key={sl.startsAt}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => setSelectedSlotIso(sl.startsAt)}
                          style={[styles.slotChip, active ? styles.slotChipActive : null]}
                        >
                          <Text style={[styles.slotText, active ? styles.slotTextActive : null]}>
                            {formatLocalTime(sl.startsAt, timeZone)} · {sl.serviceName}
                          </Text>
                        </AppPressable>
                      );
                    })}
                  </View>
                )}
              </View>

              <View style={styles.card}>
                <Text style={styles.sectionTitle}>
                  {isEn ? "2. Guest details" : "2. Coordonnées client"}
                </Text>
                <Text style={styles.helperText}>
                  {isEn
                    ? "Provide at least a phone number or an email address."
                    : "Renseignez au moins un numéro de téléphone ou une adresse e-mail."}
                </Text>

                <Text style={styles.inputLabel}>{isEn ? "Full name *" : "Nom complet *"}</Text>
                <TextInput
                  accessibilityLabel={isEn ? "Full name" : "Nom complet"}
                  style={styles.input}
                  value={name}
                  onChangeText={setName}
                  placeholder="Ex. Awa Koné"
                  placeholderTextColor={tokens.textMuted}
                  returnKeyType="next"
                  onSubmitEditing={() => phoneRef.current?.focus()}
                />

                <Text style={styles.inputLabel}>
                  {isEn
                    ? "Phone (local CI or international E.164)"
                    : "Téléphone (local 07… ou international +225…)"}
                </Text>
                <TextInput
                  ref={phoneRef}
                  accessibilityLabel={isEn ? "Phone number" : "Numéro de téléphone"}
                  style={styles.input}
                  value={phone}
                  onChangeText={setPhone}
                  placeholder="+225 07 01 02 03 04"
                  placeholderTextColor={tokens.textMuted}
                  keyboardType="phone-pad"
                  autoCapitalize="none"
                  returnKeyType="next"
                  onSubmitEditing={() => emailRef.current?.focus()}
                />

                <Text style={styles.inputLabel}>
                  {isEn
                    ? "Email (optional if phone provided)"
                    : "E-mail (optionnel si téléphone fourni)"}
                </Text>
                <TextInput
                  ref={emailRef}
                  accessibilityLabel={isEn ? "Email address" : "Adresse e-mail"}
                  style={styles.input}
                  value={email}
                  onChangeText={setEmail}
                  placeholder={isEn ? "guest@example.com" : "client@exemple.ci"}
                  placeholderTextColor={tokens.textMuted}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  returnKeyType="next"
                  onSubmitEditing={() => notesRef.current?.focus()}
                />

                <Text style={styles.inputLabel}>
                  {isEn ? "Service notes (optional)" : "Notes de service (optionnel)"}
                </Text>
                <TextInput
                  ref={notesRef}
                  accessibilityLabel={isEn ? "Service notes" : "Notes de service"}
                  style={styles.input}
                  value={notes}
                  onChangeText={setNotes}
                  placeholder={
                    isEn
                      ? "Terrace, birthday, high chair..."
                      : "Terrasse, anniversaire, chaise haute..."
                  }
                  placeholderTextColor={tokens.textMuted}
                  returnKeyType="done"
                  onSubmitEditing={() => void handleSubmit()}
                />
              </View>

              <AppPressable
                accessibilityRole="button"
                accessibilityState={{
                  disabled: submitting || !selectedSlotIso,
                  busy: submitting,
                }}
                disabled={submitting || !selectedSlotIso}
                onPress={() => void handleSubmit()}
                style={[
                  styles.submitBtn,
                  submitting || !selectedSlotIso ? styles.disabledBtn : null,
                ]}
              >
                {submitting ? (
                  <ActivityIndicator color={tokens.onBrandAccent} />
                ) : (
                  <Text style={styles.submitBtnText}>
                    {isEn ? "Create booking" : "Créer la réservation"}
                  </Text>
                )}
              </AppPressable>
            </>
          )}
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
    tabletMax: {
      maxWidth: 860,
      width: "100%",
      alignSelf: "center",
    },
    content: {
      padding: ROS_SPACING.lg,
      gap: ROS_SPACING.md,
    },
    closeBtn: {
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
    helperText: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 12,
      color: tokens.textMuted,
    },
    partyRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingVertical: ROS_SPACING.xs,
    },
    partyLabel: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 14,
      color: tokens.ink,
    },
    stepper: {
      flexDirection: "row",
      alignItems: "center",
      gap: ROS_SPACING.md,
    },
    stepBtn: {
      width: 44,
      height: 44,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      alignItems: "center",
      justifyContent: "center",
    },
    partyValue: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 17,
      color: tokens.ink,
      minWidth: 32,
      textAlign: "center",
    },
    slotsWrap: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: ROS_SPACING.sm,
    },
    presetChip: {
      minHeight: 38,
      justifyContent: "center",
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: ROS_RADIUS.pill,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
    },
    slotChip: {
      minHeight: 42,
      justifyContent: "center",
      paddingHorizontal: ROS_SPACING.md,
      paddingVertical: 9,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
    },
    slotChipActive: {
      backgroundColor: tokens.brandAccent,
      borderColor: tokens.brandAccent,
    },
    slotText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.ink,
    },
    slotTextActive: {
      color: tokens.onBrandAccent,
    },
    emptySlots: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 13,
      color: tokens.textMuted,
    },
    inputLabel: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
      color: tokens.ink,
      marginTop: 2,
    },
    input: {
      minHeight: 44,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.md,
      paddingHorizontal: ROS_SPACING.md,
      fontFamily: ROS_FONTS.regular,
      fontSize: 14,
      color: tokens.ink,
    },
    submitBtn: {
      minHeight: 48,
      borderRadius: ROS_RADIUS.md,
      backgroundColor: tokens.brandAccent,
      alignItems: "center",
      justifyContent: "center",
    },
    disabledBtn: {
      opacity: 0.5,
    },
    submitBtnText: {
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onBrandAccent,
      fontSize: 15,
    },
  });
}
