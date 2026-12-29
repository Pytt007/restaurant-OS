import { Ionicons } from "@expo/vector-icons";
import type {
  GuestFeedbackReviewItemDto,
  WhatsAppConversationSummaryDto,
  WhatsAppMessageItemDto,
} from "@ros/contracts";
import { useFocusEffect } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { EmptyState } from "../../src/components/EmptyState";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import {
  ApiClientError,
  type StaffReviewsOverviewResponseData,
} from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import { ROS_RADIUS, ROS_SPACING, type RosMobilePalette } from "../../src/theme/tokens";

export default function InboxAndReviewsScreen() {
  const { api, activeRestaurant, apiBaseUrl } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);

  const activeLogoUri = activeRestaurant?.logoUrl
    ? activeRestaurant.logoUrl.startsWith("http")
      ? activeRestaurant.logoUrl
      : `${apiBaseUrl.replace(/\/+$/, "")}${activeRestaurant.logoUrl}`
    : null;

  const [section, setSection] = useState<"whatsapp" | "reviews">("reviews");
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [feedbackText, setFeedbackText] = useState<string | null>(null);

  // --- État Avis 1–5 ★ & IA ---
  const [reviewsData, setReviewsData] =
    useState<StaffReviewsOverviewResponseData | null>(null);
  const [reviewFilter, setReviewFilter] = useState<"all" | "alerts">("all");
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busyReviewId, setBusyReviewId] = useState<string | null>(null);

  // --- État WhatsApp & Concierge IA ---
  const [conversations, setConversations] = useState<
    WhatsAppConversationSummaryDto[]
  >([]);
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [activeConv, setActiveConv] =
    useState<WhatsAppConversationSummaryDto | null>(null);
  const [messages, setMessages] = useState<WhatsAppMessageItemDto[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [staffReplyText, setStaffReplyText] = useState("");
  const [busyWa, setBusyWa] = useState(false);

  const loadAll = useCallback(
    async (isRefresh = false) => {
      if (!activeRestaurant) {
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setErrorText(null);
      try {
        const [revRes, waRes] = await Promise.all([
          api.getReviewsOverview(activeRestaurant.id).catch(() => null),
          api.listWhatsAppConversations(activeRestaurant.id).catch(() => null),
        ]);

        if (revRes) {
          setReviewsData(revRes);
          const nextDrafts: Record<string, string> = {};
          for (const r of revRes.reviews) {
            nextDrafts[r.id] = r.staffReply ?? r.aiDraftReply ?? "";
          }
          setReplyDrafts(nextDrafts);
        }
        if (waRes) {
          setConversations(waRes.conversations);
        }
      } catch (err) {
        setErrorText(
          err instanceof ApiClientError || err instanceof Error
            ? err.message
            : "Impossible de charger les messages et avis.",
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [api, activeRestaurant],
  );

  useFocusEffect(
    useCallback(() => {
      void loadAll(false);
    }, [loadAll]),
  );

  async function openWhatsAppThread(convId: string) {
    if (!activeRestaurant) return;
    setSelectedConvId(convId);
    setLoadingThread(true);
    setErrorText(null);
    try {
      const thread = await api.getWhatsAppThread(activeRestaurant.id, convId);
      setActiveConv(thread.conversation);
      setMessages(thread.messages);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "Impossible d'ouvrir la conversation.",
      );
    } finally {
      setLoadingThread(false);
    }
  }

  async function handleToggleWaPause(paused: boolean) {
    if (!activeRestaurant || !selectedConvId) return;
    setBusyWa(true);
    setErrorText(null);
    try {
      const updated = await api.actOnWhatsAppConversation(
        activeRestaurant.id,
        selectedConvId,
        { action: "toggle_ai_pause", paused },
      );
      setActiveConv(updated.conversation);
      setMessages(updated.messages);
      setFeedbackText(
        paused
          ? isEn
            ? "AI paused — manual handover active."
            : "IA en pause — vous avez la main."
          : isEn
            ? "24/7 AI Concierge resumed."
            : "Concierge IA 24h/24 réactivé.",
      );
      void loadAll(true);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Action impossible.");
    } finally {
      setBusyWa(false);
    }
  }

  async function handleSendWaStaffReply() {
    if (!activeRestaurant || !selectedConvId || !staffReplyText.trim()) return;
    setBusyWa(true);
    setErrorText(null);
    try {
      const updated = await api.actOnWhatsAppConversation(
        activeRestaurant.id,
        selectedConvId,
        { action: "send_staff_reply", message: staffReplyText.trim() },
      );
      setStaffReplyText("");
      setActiveConv(updated.conversation);
      setMessages(updated.messages);
      setFeedbackText(isEn ? "Reply sent ✓" : "Réponse envoyée ✓");
      void loadAll(true);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Envoi impossible.");
    } finally {
      setBusyWa(false);
    }
  }

  async function handleRegenerateAiReply(reviewId: string) {
    if (!activeRestaurant) return;
    setBusyReviewId(reviewId);
    setErrorText(null);
    try {
      const out = await api.actOnReview(activeRestaurant.id, reviewId, {
        action: "generate_ai_reply",
        locale: isEn ? "en" : "fr",
      });
      setReplyDrafts((prev) => ({
        ...prev,
        [reviewId]: out.review.aiDraftReply ?? "",
      }));
      setFeedbackText(
        isEn ? "AI reply draft generated ✓" : "Réponse IA générée ✓",
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Erreur IA.");
    } finally {
      setBusyReviewId(null);
    }
  }

  async function handleSendReviewReply(review: GuestFeedbackReviewItemDto) {
    if (!activeRestaurant) return;
    const text = (replyDrafts[review.id] ?? "").trim();
    if (text.length < 3) return;
    setBusyReviewId(review.id);
    setErrorText(null);
    try {
      const out = await api.actOnReview(activeRestaurant.id, review.id, {
        action: "send_reply",
        replyText: text,
        sendEmailToGuest: review.hasGuestEmail,
        markResolved: true,
      });
      setFeedbackText(
        out.emailSent
          ? isEn
            ? "Reply emailed to guest & resolved ✓"
            : "Réponse envoyée par e-mail & résolue ✓"
          : isEn
            ? "Reply saved & resolved ✓"
            : "Réponse enregistrée & résolue ✓",
      );
      await loadAll(true);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Envoi impossible.");
    } finally {
      setBusyReviewId(null);
    }
  }

  const openAlertsCount = reviewsData?.kpis.privateAlertsOpen ?? 0;
  const visibleReviews = useMemo(() => {
    const all = reviewsData?.reviews ?? [];
    return reviewFilter === "alerts" ? all.filter((r) => r.rating <= 3) : all;
  }, [reviewsData, reviewFilter]);

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "WhatsApp & Reviews" : "WhatsApp & Avis IA"}
        subtitle={
          activeRestaurant
            ? `${activeRestaurant.name}${openAlertsCount > 0 ? ` · ${openAlertsCount} alerte(s) 1–3★` : ""}`
            : ""
        }
        logoUri={activeLogoUri}
      />

      <View style={styles.body}>
        <View style={styles.topTabs}>
          <Pressable
            onPress={() => setSection("reviews")}
            style={[
              styles.tabPill,
              section === "reviews" ? styles.tabPillActive : null,
            ]}
          >
            <Ionicons
              name="star"
              size={14}
              color={section === "reviews" ? "#111111" : tokens.textMuted}
            />
            <Text
              style={[
                styles.tabPillText,
                section === "reviews" ? styles.tabPillTextActive : null,
              ]}
            >
              {isEn ? "Reviews & 1–5★" : "Avis 1–5★ & IA"}
              {openAlertsCount > 0 ? ` (${openAlertsCount})` : ""}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => setSection("whatsapp")}
            style={[
              styles.tabPill,
              section === "whatsapp" ? styles.tabPillActive : null,
            ]}
          >
            <Ionicons
              name="logo-whatsapp"
              size={14}
              color={section === "whatsapp" ? "#111111" : tokens.textMuted}
            />
            <Text
              style={[
                styles.tabPillText,
                section === "whatsapp" ? styles.tabPillTextActive : null,
              ]}
            >
              WhatsApp IA ({conversations.length})
            </Text>
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadAll(true)}
            />
          }
        >
          {errorText ? <Text style={styles.errorBox}>{errorText}</Text> : null}
          {feedbackText ? (
            <Pressable onPress={() => setFeedbackText(null)}>
              <Text style={styles.successBox}>{feedbackText}</Text>
            </Pressable>
          ) : null}

          {loading ? (
            <View style={styles.loaderBox}>
              <ActivityIndicator size="large" color={tokens.brandPrimary} />
            </View>
          ) : section === "reviews" ? (
            /* SECTION 1 : AVIS CLIENTS 1–5 ★ & RÉPONSES IA */
            <>
              {reviewsData ? (
                <View style={styles.kpiRow}>
                  <View style={styles.kpiMini}>
                    <Text style={styles.kpiMiniVal}>
                      {reviewsData.kpis.averageRating !== null
                        ? `${reviewsData.kpis.averageRating.toFixed(1)} ★`
                        : "—"}
                    </Text>
                    <Text style={styles.kpiMiniLbl}>
                      {reviewsData.kpis.totalReviews} {isEn ? "reviews" : "avis"}
                    </Text>
                  </View>
                  <View style={styles.kpiMini}>
                    <Text style={[styles.kpiMiniVal, { color: tokens.success }]}>
                      {reviewsData.kpis.redirectedToGoogleCount}
                    </Text>
                    <Text style={styles.kpiMiniLbl}>Google Maps</Text>
                  </View>
                  <View style={styles.kpiMini}>
                    <Text
                      style={[
                        styles.kpiMiniVal,
                        {
                          color:
                            openAlertsCount > 0 ? tokens.danger : tokens.ink,
                        },
                      ]}
                    >
                      {openAlertsCount}
                    </Text>
                    <Text style={styles.kpiMiniLbl}>
                      {isEn ? "Alerts 1–3★" : "Alertes 1–3★"}
                    </Text>
                  </View>
                </View>
              ) : null}

              <View style={styles.filterRow}>
                <Pressable
                  onPress={() => setReviewFilter("all")}
                  style={[
                    styles.filterChip,
                    reviewFilter === "all" ? styles.filterChipActive : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.filterChipText,
                      reviewFilter === "all"
                        ? styles.filterChipTextActive
                        : null,
                    ]}
                  >
                    {isEn ? "All reviews" : "Tous les avis"}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setReviewFilter("alerts")}
                  style={[
                    styles.filterChip,
                    reviewFilter === "alerts" ? styles.filterChipActive : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.filterChipText,
                      reviewFilter === "alerts"
                        ? styles.filterChipTextActive
                        : null,
                    ]}
                  >
                    {isEn ? "Private alerts (1–3★)" : "Alertes privées (1–3★)"}
                  </Text>
                </Pressable>
              </View>

              {visibleReviews.length === 0 ? (
                <EmptyState
                  icon="star-outline"
                  title={isEn ? "No reviews yet" : "Aucun avis dans cette vue"}
                  description={
                    isEn
                      ? "1–3★ private alerts and 4–5★ promoters appear here in real time."
                      : "Les alertes privées 1–3★ et avis 4–5★ apparaissent ici avec réponse IA."
                  }
                />
              ) : (
                visibleReviews.map((rev) => {
                  const isAlert = rev.rating <= 3;
                  const draft = replyDrafts[rev.id] ?? "";
                  const busy = busyReviewId === rev.id;
                  return (
                    <View key={rev.id} style={styles.card}>
                      <View style={styles.cardHeader}>
                        <View style={styles.flexOne}>
                          <Text style={styles.guestName}>{rev.guestName}</Text>
                          <Text style={styles.metaText}>
                            {"★".repeat(rev.rating)} ({rev.rating}/5)
                            {rev.reservationReference
                              ? ` · ${rev.reservationReference}`
                              : ""}
                          </Text>
                        </View>
                        <StatusBadge
                          label={
                            rev.status === "resolved" || rev.status === "replied"
                              ? isEn
                                ? "Replied ✓"
                                : "Répondu ✓"
                              : isAlert
                                ? isEn
                                  ? "Private alert"
                                  : "Intercepté privé"
                                : "Google Maps"
                          }
                          color={
                            rev.status === "resolved" || rev.status === "replied"
                              ? tokens.success
                              : isAlert
                                ? tokens.danger
                                : tokens.info
                          }
                          bgColor={
                            rev.status === "resolved" || rev.status === "replied"
                              ? tokens.successBg
                              : isAlert
                                ? tokens.dangerBg
                                : tokens.infoBg
                          }
                          borderColor={
                            rev.status === "resolved" || rev.status === "replied"
                              ? tokens.successBorder
                              : isAlert
                                ? tokens.dangerBorder
                                : tokens.infoBorder
                          }
                        />
                      </View>

                      {rev.comment ? (
                        <Text style={styles.commentBox}>« {rev.comment} »</Text>
                      ) : null}

                      <TextInput
                        multiline
                        value={draft}
                        onChangeText={(txt) =>
                          setReplyDrafts((prev) => ({ ...prev, [rev.id]: txt }))
                        }
                        placeholder={
                          isEn ? "Management reply..." : "Réponse de la direction..."
                        }
                        placeholderTextColor={tokens.textMuted}
                        style={styles.replyInput}
                      />

                      <View style={styles.actionRow}>
                        <Pressable
                          disabled={busy}
                          onPress={() => void handleRegenerateAiReply(rev.id)}
                          style={styles.secondaryBtn}
                        >
                          <Text style={styles.secondaryBtnText}>
                            {isEn ? "✨ AI Draft" : "✨ Brouillon IA"}
                          </Text>
                        </Pressable>
                        <Pressable
                          disabled={busy || draft.trim().length < 3}
                          onPress={() => void handleSendReviewReply(rev)}
                          style={styles.primaryBtn}
                        >
                          <Text style={styles.primaryBtnText}>
                            {busy
                              ? "..."
                              : rev.hasGuestEmail
                                ? isEn
                                  ? "Email & Resolve"
                                  : "Envoyer & Résoudre"
                                : isEn
                                  ? "Save & Resolve"
                                  : "Valider & Résoudre"}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })
              )}
            </>
          ) : selectedConvId && activeConv ? (
            /* SECTION 2B : FIL DE CONVERSATION WHATSAPP & REPRISE EN MAIN */
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <Pressable
                  onPress={() => {
                    setSelectedConvId(null);
                    setActiveConv(null);
                  }}
                  style={styles.backBtn}
                >
                  <Ionicons name="arrow-back" size={18} color={tokens.ink} />
                  <Text style={styles.backBtnText}>
                    {activeConv.guestName || activeConv.guestPhoneE164}
                  </Text>
                </Pressable>

                <Pressable
                  disabled={busyWa}
                  onPress={() =>
                    void handleToggleWaPause(!activeConv.aiPausedByStaff)
                  }
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryBtnText}>
                    {activeConv.aiPausedByStaff
                      ? isEn
                        ? "Resume AI"
                        : "Réactiver IA"
                      : isEn
                        ? "Pause AI"
                        : "Pause IA"}
                  </Text>
                </Pressable>
              </View>

              {loadingThread ? (
                <ActivityIndicator color={tokens.brandPrimary} />
              ) : (
                <View style={styles.msgList}>
                  {messages.map((m) => {
                    const inbound = m.direction === "inbound";
                    return (
                      <View
                        key={m.id}
                        style={[
                          styles.msgBubble,
                          inbound ? styles.msgInbound : styles.msgOutbound,
                        ]}
                      >
                        <Text style={styles.msgSender}>
                          {m.senderKind === "guest"
                            ? isEn
                              ? "Guest"
                              : "Client"
                            : m.senderKind === "staff"
                              ? isEn
                                ? "Staff"
                                : "Équipe"
                              : "IA 24/7"}
                        </Text>
                        <Text
                          style={[
                            styles.msgBody,
                            !inbound ? { color: "#111111" } : null,
                          ]}
                        >
                          {m.bodyText}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              )}

              <View style={styles.replyBar}>
                <TextInput
                  value={staffReplyText}
                  onChangeText={setStaffReplyText}
                  placeholder={
                    isEn
                      ? "Reply manually (pauses AI)..."
                      : "Répondre manuellement (met l'IA en pause)..."
                  }
                  placeholderTextColor={tokens.textMuted}
                  style={[styles.replyBarInput, styles.flexOne]}
                />
                <Pressable
                  disabled={busyWa || !staffReplyText.trim()}
                  onPress={() => void handleSendWaStaffReply()}
                  style={styles.sendIconBtn}
                >
                  <Ionicons name="send" size={16} color="#111111" />
                </Pressable>
              </View>
            </View>
          ) : (
            /* SECTION 2A : LISTE DES CONVERSATIONS WHATSAPP */
            <>
              {conversations.length === 0 ? (
                <EmptyState
                  icon="chatbubbles-outline"
                  title={
                    isEn
                      ? "No WhatsApp threads yet"
                      : "Aucune conversation WhatsApp"
                  }
                  description={
                    isEn
                      ? "Guest chats with your 24/7 AI Concierge will appear here for live monitoring and manual handover."
                      : "Les échanges clients avec votre Concierge IA 24h/24 apparaissent ici avec reprise en main en 1 tap."
                  }
                />
              ) : (
                conversations.map((c) => (
                  <Pressable
                    key={c.id}
                    onPress={() => void openWhatsAppThread(c.id)}
                    style={styles.card}
                  >
                    <View style={styles.cardHeader}>
                      <View style={styles.flexOne}>
                        <Text style={styles.guestName}>
                          {c.guestName || c.guestPhoneE164}
                        </Text>
                        <Text style={styles.metaText}>{c.guestPhoneE164}</Text>
                      </View>
                      <StatusBadge
                        label={
                          c.aiPausedByStaff
                            ? isEn
                              ? "Manual"
                              : "Manuel (Équipe)"
                            : "IA 24/7"
                        }
                        color={c.aiPausedByStaff ? tokens.pending : tokens.success}
                        bgColor={
                          c.aiPausedByStaff ? tokens.pendingBg : tokens.successBg
                        }
                        borderColor={
                          c.aiPausedByStaff
                            ? tokens.pendingBorder
                            : tokens.successBorder
                        }
                      />
                    </View>
                    {c.lastMessagePreview ? (
                      <Text style={styles.previewText} numberOfLines={2}>
                        {c.lastMessagePreview}
                      </Text>
                    ) : null}
                  </Pressable>
                ))
              )}
            </>
          )}
        </ScrollView>
      </View>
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
      overflow: "hidden",
    },
    topTabs: {
      flexDirection: "row",
      padding: ROS_SPACING.md,
      paddingBottom: ROS_SPACING.xs,
      gap: ROS_SPACING.sm,
    },
    tabPill: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 10,
      borderRadius: ROS_RADIUS.md,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
    },
    tabPillActive: {
      backgroundColor: tokens.brandAccent,
      borderColor: tokens.brandAccent,
    },
    tabPillText: {
      fontSize: 12,
      fontWeight: "800",
      color: tokens.textMuted,
    },
    tabPillTextActive: { color: "#111111" },
    content: {
      padding: ROS_SPACING.lg,
      gap: ROS_SPACING.sm,
      paddingBottom: 36,
    },
    loaderBox: { paddingVertical: 48, alignItems: "center" },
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
    successBox: {
      backgroundColor: tokens.successBg,
      borderColor: tokens.successBorder,
      borderWidth: 1,
      color: tokens.success,
      padding: ROS_SPACING.md,
      borderRadius: ROS_RADIUS.md,
      fontSize: 13,
      fontWeight: "700",
    },
    kpiRow: { flexDirection: "row", gap: ROS_SPACING.sm },
    kpiMini: {
      flex: 1,
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.md,
      padding: ROS_SPACING.sm,
      alignItems: "center",
    },
    kpiMiniVal: { fontSize: 17, fontWeight: "800", color: tokens.ink },
    kpiMiniLbl: { fontSize: 11, color: tokens.textMuted, fontWeight: "600" },
    filterRow: { flexDirection: "row", gap: ROS_SPACING.sm },
    filterChip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: ROS_RADIUS.pill,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
    },
    filterChipActive: {
      backgroundColor: tokens.ink,
      borderColor: tokens.ink,
    },
    filterChipText: { fontSize: 12, fontWeight: "700", color: tokens.textMuted },
    filterChipTextActive: { color: tokens.surface },
    card: {
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.border,
      borderRadius: ROS_RADIUS.lg,
      padding: ROS_SPACING.md,
      gap: ROS_SPACING.sm,
    },
    cardHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: ROS_SPACING.sm,
    },
    flexOne: { flex: 1 },
    guestName: { fontSize: 15, fontWeight: "800", color: tokens.ink },
    metaText: { fontSize: 12, color: tokens.brandPrimary, fontWeight: "700" },
    previewText: { fontSize: 13, color: tokens.textMuted },
    commentBox: {
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.sm,
      padding: ROS_SPACING.sm,
      fontSize: 13,
      color: tokens.ink,
    },
    replyInput: {
      minHeight: 68,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.sm,
      padding: ROS_SPACING.sm,
      fontSize: 12,
      color: tokens.ink,
      textAlignVertical: "top",
    },
    actionRow: { flexDirection: "row", gap: ROS_SPACING.sm },
    primaryBtn: {
      flex: 1,
      minHeight: 38,
      backgroundColor: tokens.brandAccent,
      borderRadius: ROS_RADIUS.sm,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 10,
    },
    primaryBtnText: { color: "#111111", fontSize: 12, fontWeight: "800" },
    secondaryBtn: {
      minHeight: 38,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.sm,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 12,
    },
    secondaryBtnText: { color: tokens.ink, fontSize: 12, fontWeight: "700" },
    backBtn: { flexDirection: "row", alignItems: "center", gap: 6, flex: 1 },
    backBtnText: { fontSize: 15, fontWeight: "800", color: tokens.ink },
    msgList: { gap: 8, paddingVertical: 4 },
    msgBubble: {
      maxWidth: "88%",
      borderRadius: ROS_RADIUS.md,
      padding: 10,
      gap: 2,
    },
    msgInbound: {
      alignSelf: "flex-start",
      backgroundColor: tokens.surfaceSubtle,
      borderWidth: 1,
      borderColor: tokens.border,
    },
    msgOutbound: {
      alignSelf: "flex-end",
      backgroundColor: tokens.brandAccent,
    },
    msgSender: { fontSize: 10, fontWeight: "800", opacity: 0.75 },
    msgBody: { fontSize: 13, color: tokens.ink },
    replyBar: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingTop: 6,
    },
    replyBarInput: {
      minHeight: 42,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.md,
      paddingHorizontal: 12,
      fontSize: 13,
      color: tokens.ink,
    },
    sendIconBtn: {
      width: 42,
      height: 42,
      borderRadius: ROS_RADIUS.md,
      backgroundColor: tokens.brandAccent,
      alignItems: "center",
      justifyContent: "center",
    },
  });
}
