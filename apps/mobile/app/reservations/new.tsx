import { Ionicons } from "@expo/vector-icons";
import { createStaffReservationBodySchema } from "@ros/contracts";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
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
import { DateBar } from "../../src/components/DateBar";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { ApiClientError, type AvailabilitySlotDto } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { formatLocalDate, formatLocalTime } from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING, type RosMobilePalette } from "../../src/theme/tokens";

export default function NewReservationScreen() {
  const router = useRouter();
  const { api, activeRestaurant } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = React.useMemo(() => createStyles(tokens), [tokens]);

  const timeZone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayDate = formatLocalDate(new Date(), timeZone);

  const [selectedDate, setSelectedDate] = useState(todayDate);
  const [partySize, setPartySize] = useState(2);
  const [slots, setSlots] = useState<AvailabilitySlotDto[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(true);
  const [selectedSlotIso, setSelectedSlotIso] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("+225");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const loadSlots = useCallback(async () => {
    if (!activeRestaurant) {
      setLoadingSlots(false);
      return;
    }
    setLoadingSlots(true);
    setSelectedSlotIso(null);
    setErrorText(null);
    try {
      const res = await api.getAvailability(activeRestaurant.id, {
        date: selectedDate,
        partySize,
      });
      const availableSlots = res.slots.filter((s) => s.available);
      setSlots(availableSlots);
      if (availableSlots[0]) {
        setSelectedSlotIso(availableSlots[0].startsAt);
      }
    } catch (err) {
      setErrorText(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : "Impossible de charger les disponibilités.",
      );
    } finally {
      setLoadingSlots(false);
    }
  }, [api, activeRestaurant, selectedDate, partySize]);

  useEffect(() => {
    void loadSlots();
  }, [loadSlots]);

  async function handleSubmit() {
    if (!activeRestaurant || !selectedSlotIso) {
      setErrorText("Sélectionnez d'abord un créneau horaire disponible.");
      return;
    }

    const candidate = {
      name: name.trim(),
      phone: phone.trim().length > 4 ? phone.trim() : undefined,
      email: email.trim().length > 0 ? email.trim() : undefined,
      notes: notes.trim().length > 0 ? notes.trim() : undefined,
      startsAt: selectedSlotIso,
      partySize,
      source: "staff" as const,
    };

    const parsed = createStaffReservationBodySchema.safeParse(candidate);
    if (!parsed.success) {
      setErrorText(parsed.error.issues[0]?.message ?? "Données de réservation invalides.");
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
        rightSlot={
          <Pressable onPress={() => router.back()} style={styles.backBtn}>
            <Ionicons name="close" size={18} color={tokens.brandGold} />
            <Text style={styles.backText}>{isEn ? "Close" : "Fermer"}</Text>
          </Pressable>
        }
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          style={styles.body}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}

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
                <Pressable
                  onPress={() => setPartySize((p) => Math.max(1, p - 1))}
                  style={styles.stepBtn}
                >
                  <Ionicons name="remove" size={18} color={tokens.ink} />
                </Pressable>
                <Text style={styles.partyValue}>{partySize}</Text>
                <Pressable
                  onPress={() => setPartySize((p) => Math.min(50, p + 1))}
                  style={styles.stepBtn}
                >
                  <Ionicons name="add" size={18} color={tokens.ink} />
                </Pressable>
              </View>
            </View>

            {loadingSlots ? (
              <ActivityIndicator color={tokens.brandPrimary} />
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
                    <Pressable
                      key={sl.startsAt}
                      onPress={() => setSelectedSlotIso(sl.startsAt)}
                      style={[styles.slotChip, active ? styles.slotChipActive : null]}
                    >
                      <Text style={[styles.slotText, active ? styles.slotTextActive : null]}>
                        {formatLocalTime(sl.startsAt, timeZone)} · {sl.serviceName}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>
              {isEn ? "2. Guest details" : "2. Coordonnées client"}
            </Text>

            <Text style={styles.inputLabel}>{isEn ? "Full name *" : "Nom complet *"}</Text>
            <TextInput
              style={styles.input}
              value={name}
              onChangeText={setName}
              placeholder="Ex. Awa Koné"
              placeholderTextColor={tokens.textMuted}
            />

            <Text style={styles.inputLabel}>
              {isEn ? "International phone (E.164)" : "Téléphone international (E.164)"}
            </Text>
            <TextInput
              style={styles.input}
              value={phone}
              onChangeText={setPhone}
              placeholder="+2250701020304"
              placeholderTextColor={tokens.textMuted}
              keyboardType="phone-pad"
              autoCapitalize="none"
            />

            <Text style={styles.inputLabel}>
              {isEn ? "Email (optional if phone provided)" : "E-mail (optionnel si téléphone fourni)"}
            </Text>
            <TextInput
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              placeholder="client@exemple.ci"
              placeholderTextColor={tokens.textMuted}
              keyboardType="email-address"
              autoCapitalize="none"
            />

            <Text style={styles.inputLabel}>
              {isEn ? "Service notes (optional)" : "Notes de service (optionnel)"}
            </Text>
            <TextInput
              style={styles.input}
              value={notes}
              onChangeText={setNotes}
              placeholder={
                isEn ? "Terrace, birthday, high chair..." : "Terrasse, anniversaire, chaise haute..."
              }
              placeholderTextColor={tokens.textMuted}
            />
          </View>

          <Pressable
            disabled={submitting || !selectedSlotIso}
            onPress={() => void handleSubmit()}
            style={[
              styles.submitBtn,
              submitting || !selectedSlotIso ? styles.disabledBtn : null,
            ]}
          >
            {submitting ? (
              <ActivityIndicator color="#111111" />
            ) : (
              <Text style={styles.submitBtnText}>
                {isEn ? "Create booking" : "Créer la réservation"}
              </Text>
            )}
          </Pressable>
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
      paddingBottom: 40,
    },
    backBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: ROS_RADIUS.pill,
      backgroundColor: tokens.shellSurface,
    },
    backText: {
      color: tokens.brandGold,
      fontSize: 13,
      fontWeight: "700",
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
    partyRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingVertical: ROS_SPACING.xs,
    },
    partyLabel: {
      fontSize: 14,
      fontWeight: "700",
      color: tokens.ink,
    },
    stepper: {
      flexDirection: "row",
      alignItems: "center",
      gap: ROS_SPACING.md,
    },
    stepBtn: {
      width: 40,
      height: 40,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      alignItems: "center",
      justifyContent: "center",
    },
    partyValue: {
      fontSize: 17,
      fontWeight: "800",
      color: tokens.ink,
      minWidth: 28,
      textAlign: "center",
    },
    slotsWrap: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: ROS_SPACING.sm,
    },
    slotChip: {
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
      fontSize: 12,
      fontWeight: "700",
      color: tokens.ink,
    },
    slotTextActive: {
      color: "#111111",
    },
    emptySlots: {
      fontSize: 13,
      color: tokens.textMuted,
    },
    inputLabel: {
      fontSize: 13,
      fontWeight: "700",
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
      color: "#111111",
      fontSize: 15,
      fontWeight: "800",
    },
  });
}
