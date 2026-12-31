import { Ionicons } from "@expo/vector-icons";
import type {
  GuestFeedbackReviewItemDto,
  WhatsAppConversationSummaryDto,
  WhatsAppMessageItemDto,
} from "@ros/contracts";
import { useFocusEffect } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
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
import { OfflineBanner } from "../../src/components/OfflineBanner";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import { type StaffReviewsOverviewResponseData } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { resolveRestaurantLogoUri } from "../../src/lib/config";
import {
  canActOnWhatsApp,
  canManageReviewsFallback,
} from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import {
  ROS_FONTS,
  ROS_RADIUS,
  ROS_SPACING,
  type RosMobilePalette,
} from "../../src/theme/tokens";

export default function InboxAndReviewsScreen() {
  const { api, activeRestaurant, apiBaseUrl } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const [section, setSection] = useState<"whatsapp" | "reviews">("reviews");
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reviewsError, setReviewsError] = useState<string | null>(null);
  const [waError, setWaError] = useState<string | null>(null);
  const [waMigrationReady, setWaMigrationReady] = useState(true);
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

  const loadSeqRef = useRef(0);
  const threadSeqRef = useRef(0);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  // Reset complet lors d'un changement d'établissement (évite toute fuite cross-tenant)
  useEffect(() => {
    setReviewsData(null);
    setReplyDrafts({});
    setConversations([]);
    setSelectedConvId(null);
    setActiveConv(null);
    setMessages([]);
    setStaffReplyText("");
    setReviewsError(null);
    setWaError(null);
    setFeedbackText(null);
    setWaMigrationReady(true);
  }, [activeRestaurant?.id]);

  function showSuccess(msg: string) {
    setFeedbackText(msg);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }

  const loadAll = useCallback(
    async (isRefresh = false) => {
      if (!activeRestaurant) {
        setLoading(false);
        return;
      }
      const seq = ++loadSeqRef.current;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setReviewsError(null);
      setWaError(null);
      try {
        const [revSettled, waSettled] = await Promise.allSettled([
          api.getReviewsOverview(activeRestaurant.id),
          api.listWhatsAppConversations(activeRestaurant.id),
        ]);
        if (seq !== loadSeqRef.current) return;

        if (revSettled.status === "fulfilled") {
          const revRes = revSettled.value;
          setReviewsData(revRes);
          // Préserve les brouillons en cours d'édition par l'équipe
          setReplyDrafts((prev) => {
            const next = { ...prev };
            for (const r of revRes.reviews) {
              if (next[r.id] === undefined) {
                next[r.id] = r.staffReply ?? r.aiDraftReply ?? "";
              }
            }
            return next;
          });
        } else {
          const err = revSettled.reason;
          setReviewsError(
            err instanceof Error
              ? err.message
              : isEn
                ? "Unable to load guest reviews."
                : "Impossible de charger les avis clients.",
          );
        }

        if (waSettled.status === "fulfilled") {
          const waRes = waSettled.value;
          setWaMigrationReady(waRes.migrationReady);
          setConversations(waRes.conversations);
        } else {
          const err = waSettled.reason;
          setWaError(
            err instanceof Error
              ? err.message
              : isEn
                ? "Unable to load WhatsApp conversations."
                : "Impossible de charger les conversations WhatsApp.",
          );
        }
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [api, activeRestaurant, isEn],
  );

  useFocusEffect(
    useCallback(() => {
      void loadAll(false);
    }, [loadAll]),
  );

  async function openWhatsAppThread(convId: string) {
    if (!activeRestaurant) return;
    const seq = ++threadSeqRef.current;
    setSelectedConvId(convId);
    setLoadingThread(true);
    setWaError(null);
    try {
      const thread = await api.getWhatsAppThread(activeRestaurant.id, convId);
      if (seq !== threadSeqRef.current) return;
      setActiveConv(thread.conversation);
      setMessages(thread.messages);
    } catch (err) {
      if (seq !== threadSeqRef.current) return;
      setWaError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to open conversation."
            : "Impossible d'ouvrir la conversation.",
      );
    } finally {
      if (seq === threadSeqRef.current) {
        setLoadingThread(false);
      }
    }
  }

  async function handleToggleWaPause(paused: boolean) {
    if (!activeRestaurant || !selectedConvId) return;
    setBusyWa(true);
    setWaError(null);
    try {
      const updated = await api.actOnWhatsAppConversation(
        activeRestaurant.id,
        selectedConvId,
        { action: "toggle_ai_pause", paused },
      );
      setActiveConv(updated.conversation);
      setMessages(updated.messages);
      showSuccess(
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
      setWaError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to update AI status."
            : "Action impossible.",
      );
    } finally {
      setBusyWa(false);
    }
  }

  async function handleSendWaStaffReply() {
    if (!activeRestaurant || !selectedConvId || !staffReplyText.trim()) return;
    setBusyWa(true);
    setWaError(null);
    try {
      const updated = await api.actOnWhatsAppConversation(
        activeRestaurant.id,
        selectedConvId,
        { action: "send_staff_reply", message: staffReplyText.trim() },
      );
      setStaffReplyText("");
      setActiveConv(updated.conversation);
      setMessages(updated.messages);
      showSuccess(isEn ? "Reply sent ✓" : "Réponse envoyée ✓");
      void loadAll(true);
    } catch (err) {
      setWaError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to send reply."
            : "Envoi impossible.",
      );
    } finally {
      setBusyWa(false);
    }
  }

  async function handleRegenerateAiReply(reviewId: string) {
    if (!activeRestaurant) return;
    setBusyReviewId(reviewId);
    setReviewsError(null);
    try {
      const out = await api.actOnReview(activeRestaurant.id, reviewId, {
        action: "generate_ai_reply",
        locale: isEn ? "en" : "fr",
      });
      setReplyDrafts((prev) => ({
        ...prev,
        [reviewId]: out.review.aiDraftReply ?? "",
      }));
      showSuccess(isEn ? "AI reply draft generated ✓" : "Réponse IA générée ✓");
    } catch (err) {
      setReviewsError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to generate AI draft."
            : "Erreur lors de la génération IA.",
      );
    } finally {
      setBusyReviewId(null);
    }
  }

  async function handleSendReviewReply(review: GuestFeedbackReviewItemDto) {
    if (!activeRestaurant) return;
    const text = (replyDrafts[review.id] ?? "").trim();
    if (text.length < 3) return;
    setBusyReviewId(review.id);
    setReviewsError(null);
    try {
      const out = await api.actOnReview(activeRestaurant.id, review.id, {
        action: "send_reply",
        replyText: text,
        sendEmailToGuest: review.hasGuestEmail,
        markResolved: true,
      });
      // Synchronise le brouillon sauvegardé
      setReplyDrafts((prev) => ({ ...prev, [review.id]: text }));
      showSuccess(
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
      setReviewsError(
        err instanceof Error
          ? err.message
          : isEn
            ? "Unable to send review reply."
            : "Envoi impossible.",
      );
    } finally {
      setBusyReviewId(null);
    }
  }

  const permissions = activeRestaurant?.permissions ?? [];
  const isPrimaryOwner = Boolean(activeRestaurant?.isPrimaryOwner);
  const canManageReviews =
    reviewsData?.permissions.canManage ??
    canManageReviewsFallback(permissions, isPrimaryOwner);
  const allowWhatsAppActions = canActOnWhatsApp(permissions, isPrimaryOwner);

  const openAlertsCount = reviewsData?.kpis.privateAlertsOpen ?? 0;
  const visibleReviews = useMemo(() => {
    const all = reviewsData?.reviews ?? [];
    return reviewFilter === "alerts" ? all.filter((r) => r.rating <= 3) : all;
  }, [reviewsData, reviewFilter]);

  const activeError = section === "reviews" ? reviewsError : waError;

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <ScreenHeader
        title={isEn ? "WhatsApp & Reviews" : "WhatsApp & Avis IA"}
        subtitle={
          activeRestaurant
            ? `${activeRestaurant.name}${
                openAlertsCount > 0
                  ? isEn
                    ? ` · ${openAlertsCount} alert(s) 1–3★`
                    : ` · ${openAlertsCount} alerte(s) 1–3★`
                  : ""
              }`
            : ""
        }
        logoUri={activeLogoUri}
      />

      <KeyboardAvoidingView
        style={styles.body}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.topTabs}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: section === "reviews" }}
            onPress={() => setSection("reviews")}
            style={[
              styles.tabPill,
              section === "reviews" ? styles.tabPillActive : null,
            ]}
          >
            <Ionicons
              name="star"
              size={14}
              color={section === "reviews" ? tokens.onBrandAccent : tokens.textMuted}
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
            accessibilityRole="button"
            accessibilityState={{ selected: section === "whatsapp" }}
            onPress={() => setSection("whatsapp")}
            style={[
              styles.tabPill,
              section === "whatsapp" ? styles.tabPillActive : null,
            ]}
          >
            <Ionicons
              name="logo-whatsapp"
              size={14}
              color={section === "whatsapp" ? tokens.onBrandAccent : tokens.textMuted}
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
          ref={scrollRef}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadAll(true)}
              tintColor={tokens.brandPrimary}
              colors={[tokens.brandAccent]}
              progressBackgroundColor={tokens.surface}
            />
          }
        >
          <OfflineBanner timeZone={activeRestaurant?.timezone ?? "Africa/Abidjan"} />

          {activeError ? (
            <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
              {activeError}
            </Text>
          ) : null}
          {feedbackText ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isEn ? "Dismiss message" : "Fermer le message"}
              onPress={() => setFeedbackText(null)}
            >
              <Text accessibilityLiveRegion="polite" style={styles.successBox}>
                {feedbackText}
              </Text>
            </Pressable>
          ) : null}

          {loading ? (
            <View style={styles.loaderBox}>
              <ActivityIndicator size="large" color={tokens.brandPrimary} />
            </View>
          ) : section === "reviews" ? (
            reviewsData && !reviewsData.migrationReady ? (
              <EmptyState
                icon="construct-outline"
                title={isEn ? "Module not activated" : "Module avis non activé"}
                description={
                  isEn
                    ? "The Smart Reviews module requires database activation on this server."
                    : "Le module Avis Intelligents n'est pas encore activé sur cet environnement."
                }
              />
            ) : (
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
                    accessibilityRole="button"
                    accessibilityState={{ selected: reviewFilter === "all" }}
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
                    accessibilityRole="button"
                    accessibilityState={{ selected: reviewFilter === "alerts" }}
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

                {!reviewsError && visibleReviews.length === 0 ? (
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
                    const isResolved =
                      rev.status === "resolved" || rev.status === "replied";
                    const draft = replyDrafts[rev.id] ?? "";
                    const busy = busyReviewId === rev.id;

                    const badgeLabel = isResolved
                      ? isEn
                        ? "Replied ✓"
                        : "Répondu ✓"
                      : isAlert
                        ? isEn
                          ? "Private alert"
                          : "Intercepté privé"
                        : rev.redirectedToGoogle
                          ? "Google Maps"
                          : isEn
                            ? "Positive 4–5★"
                            : "Positif 4–5★";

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
                            label={badgeLabel}
                            color={
                              isResolved
                                ? tokens.success
                                : isAlert
                                  ? tokens.danger
                                  : tokens.info
                            }
                            bgColor={
                              isResolved
                                ? tokens.successBg
                                : isAlert
                                  ? tokens.dangerBg
                                  : tokens.infoBg
                            }
                            borderColor={
                              isResolved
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

                        {canManageReviews ? (
                          <>
                            <TextInput
                              multiline
                              value={draft}
                              onChangeText={(txt) =>
                                setReplyDrafts((prev) => ({ ...prev, [rev.id]: txt }))
                              }
                              placeholder={
                                isEn
                                  ? "Management reply..."
                                  : "Réponse de la direction..."
                              }
                              placeholderTextColor={tokens.textMuted}
                              style={styles.replyInput}
                            />

                            <View style={styles.actionRow}>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityState={{ disabled: busy, busy }}
                                disabled={busy}
                                onPress={() => void handleRegenerateAiReply(rev.id)}
                                style={styles.secondaryBtn}
                              >
                                <Text style={styles.secondaryBtnText}>
                                  {isEn ? "✨ AI Draft" : "✨ Brouillon IA"}
                                </Text>
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityState={{
                                  disabled: busy || draft.trim().length < 3,
                                  busy,
                                }}
                                disabled={busy || draft.trim().length < 3}
                                onPress={() => void handleSendReviewReply(rev)}
                                style={[
                                  styles.primaryBtn,
                                  busy || draft.trim().length < 3
                                    ? styles.disabledBtn
                                    : null,
                                ]}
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
                          </>
                        ) : rev.staffReply ? (
                          <Text style={styles.previewText}>{rev.staffReply}</Text>
                        ) : null}
                      </View>
                    );
                  })
                )}
              </>
            )
          ) : !waMigrationReady ? (
            <EmptyState
              icon="construct-outline"
              title={isEn ? "WhatsApp AI not activated" : "WhatsApp IA non activé"}
              description={
                isEn
                  ? "The WhatsApp AI module requires database activation on this server."
                  : "Le module Concierge IA WhatsApp n'est pas encore activé sur cet environnement."
              }
            />
          ) : selectedConvId && activeConv ? (
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isEn ? "Back to conversations" : "Retour aux conversations"}
                  onPress={() => {
                    setSelectedConvId(null);
                    setActiveConv(null);
                    setMessages([]);
                  }}
                  style={styles.backBtn}
                >
                  <Ionicons name="arrow-back" size={20} color={tokens.ink} />
                  <Text style={styles.backBtnText} numberOfLines={1}>
                    {activeConv.guestName || activeConv.guestPhoneE164}
                  </Text>
                </Pressable>

                {allowWhatsAppActions ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled: busyWa, busy: busyWa }}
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
                ) : null}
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
                        <Text
                          style={[
                            styles.msgSender,
                            {
                              color: inbound
                                ? tokens.textMuted
                                : tokens.onBrandAccent,
                            },
                          ]}
                        >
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
                            !inbound ? { color: tokens.onBrandAccent } : null,
                          ]}
                        >
                          {m.bodyText}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              )}

              {allowWhatsAppActions ? (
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
                    returnKeyType="send"
                    onSubmitEditing={() => void handleSendWaStaffReply()}
                    style={[styles.replyBarInput, styles.flexOne]}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={isEn ? "Send reply" : "Envoyer la réponse"}
                    accessibilityState={{
                      disabled: busyWa || !staffReplyText.trim(),
                      busy: busyWa,
                    }}
                    disabled={busyWa || !staffReplyText.trim()}
                    onPress={() => void handleSendWaStaffReply()}
                    style={[
                      styles.sendIconBtn,
                      busyWa || !staffReplyText.trim() ? styles.disabledBtn : null,
                    ]}
                  >
                    <Ionicons name="send" size={16} color={tokens.onBrandAccent} />
                  </Pressable>
                </View>
              ) : null}
            </View>
          ) : (
            <>
              {!waError && conversations.length === 0 ? (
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
                    accessibilityRole="button"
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
      </KeyboardAvoidingView>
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
      minHeight: 42,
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
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 12,
      color: tokens.textMuted,
    },
    tabPillTextActive: { color: tokens.onBrandAccent },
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
      fontFamily: ROS_FONTS.semibold,
      fontSize: 13,
    },
    successBox: {
      backgroundColor: tokens.successBg,
      borderColor: tokens.successBorder,
      borderWidth: 1,
      color: tokens.success,
      padding: ROS_SPACING.md,
      borderRadius: ROS_RADIUS.md,
      fontFamily: ROS_FONTS.bold,
      fontSize: 13,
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
    kpiMiniVal: { fontFamily: ROS_FONTS.extrabold, fontSize: 17, color: tokens.ink },
    kpiMiniLbl: {
      fontFamily: ROS_FONTS.semibold,
      fontSize: 11,
      color: tokens.textMuted,
    },
    filterRow: { flexDirection: "row", gap: ROS_SPACING.sm },
    filterChip: {
      minHeight: 38,
      justifyContent: "center",
      paddingHorizontal: 14,
      paddingVertical: 7,
      borderRadius: ROS_RADIUS.pill,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surface,
    },
    filterChipActive: {
      backgroundColor: tokens.brandAccent,
      borderColor: tokens.brandAccent,
    },
    filterChipText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.textMuted,
    },
    filterChipTextActive: { color: tokens.onBrandAccent },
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
    guestName: { fontFamily: ROS_FONTS.extrabold, fontSize: 15, color: tokens.ink },
    metaText: {
      fontFamily: ROS_FONTS.bold,
      fontSize: 12,
      color: tokens.brandPrimary,
    },
    previewText: {
      fontFamily: ROS_FONTS.regular,
      fontSize: 13,
      color: tokens.textMuted,
    },
    commentBox: {
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.sm,
      padding: ROS_SPACING.sm,
      fontFamily: ROS_FONTS.regular,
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
      fontFamily: ROS_FONTS.regular,
      fontSize: 13,
      color: tokens.ink,
      textAlignVertical: "top",
    },
    actionRow: { flexDirection: "row", gap: ROS_SPACING.sm },
    primaryBtn: {
      flex: 1,
      minHeight: 42,
      backgroundColor: tokens.brandAccent,
      borderRadius: ROS_RADIUS.sm,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 10,
    },
    primaryBtnText: {
      fontFamily: ROS_FONTS.extrabold,
      color: tokens.onBrandAccent,
      fontSize: 12,
    },
    secondaryBtn: {
      minHeight: 42,
      borderWidth: 1,
      borderColor: tokens.border,
      backgroundColor: tokens.surfaceSubtle,
      borderRadius: ROS_RADIUS.sm,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 12,
    },
    secondaryBtnText: {
      fontFamily: ROS_FONTS.bold,
      color: tokens.ink,
      fontSize: 12,
    },
    disabledBtn: { opacity: 0.5 },
    backBtn: {
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      flex: 1,
    },
    backBtnText: { fontFamily: ROS_FONTS.extrabold, fontSize: 15, color: tokens.ink, flex: 1 },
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
    msgSender: { fontFamily: ROS_FONTS.extrabold, fontSize: 10, opacity: 0.78 },
    msgBody: { fontFamily: ROS_FONTS.regular, fontSize: 13, color: tokens.ink },
    replyBar: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingTop: 6,
    },
    replyBarInput: {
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
    sendIconBtn: {
      width: 44,
      height: 44,
      borderRadius: ROS_RADIUS.md,
      backgroundColor: tokens.brandAccent,
      alignItems: "center",
      justifyContent: "center",
    },
  });
}
