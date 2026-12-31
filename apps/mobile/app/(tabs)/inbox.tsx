import { Ionicons } from "@expo/vector-icons";
import type {
  GuestFeedbackReviewItemDto,
  WhatsAppConversationSummaryDto,
  WhatsAppMessageItemDto,
} from "@ros/contracts";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Linking,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AppPressable } from "../../src/components/AppPressable";
import { EmptyState } from "../../src/components/EmptyState";
import { OfflineBanner } from "../../src/components/OfflineBanner";
import { RestaurantStatusBanner } from "../../src/components/RestaurantStatusBanner";
import { ScreenHeader } from "../../src/components/ScreenHeader";
import { StatusBadge } from "../../src/components/StatusBadge";
import { type StaffReviewsOverviewResponseData } from "../../src/lib/api-client";
import { useAuth } from "../../src/lib/auth-context";
import { resolveRestaurantLogoUri } from "../../src/lib/config";
import { confirmAction } from "../../src/lib/confirm-action";
import {
  loadOfflineSnapshot,
  saveOfflineSnapshot,
} from "../../src/lib/offline-snapshot-cache";
import {
  canActOnWhatsApp,
  canManageReviewsFallback,
  canReadInboxTab,
  resolveFirstPermittedTabRoute,
} from "../../src/lib/reservation-helpers";
import { useMobilePreferences } from "../../src/theme/preferences-context";
import {
  ROS_FONTS,
  ROS_RADIUS,
  ROS_SPACING,
  type RosMobilePalette,
} from "../../src/theme/tokens";

const REVIEW_REPLY_MAX_LENGTH = 2500;
const WA_REPLY_MAX_LENGTH = 2000;

export default function InboxAndReviewsScreen() {
  const router = useRouter();
  const { width: windowWidth } = useWindowDimensions();
  const isTablet = windowWidth >= 768;
  const { api, activeRestaurant, apiBaseUrl } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const activeLogoUri = resolveRestaurantLogoUri(activeRestaurant?.logoUrl, apiBaseUrl);

  const permissions = activeRestaurant?.permissions ?? [];
  const isPrimaryOwner = Boolean(activeRestaurant?.isPrimaryOwner);
  const allowInbox = canReadInboxTab(permissions, isPrimaryOwner);

  const [section, setSection] = useState<"whatsapp" | "reviews">("reviews");
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reviewsError, setReviewsError] = useState<string | null>(null);
  const [waError, setWaError] = useState<string | null>(null);
  const [waMigrationReady, setWaMigrationReady] = useState(true);
  const [feedbackText, setFeedbackText] = useState<string | null>(null);
  const [offlineCachedAtIso, setOfflineCachedAtIso] = useState<string | null>(null);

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

  useEffect(() => {
    if (activeRestaurant && !allowInbox) {
      router.replace(resolveFirstPermittedTabRoute(permissions, isPrimaryOwner));
    }
  }, [activeRestaurant, allowInbox, permissions, isPrimaryOwner, router]);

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
    setOfflineCachedAtIso(null);
    setWaMigrationReady(true);
  }, [activeRestaurant?.id]);

  const closeWhatsAppThread = useCallback(() => {
    setSelectedConvId(null);
    setActiveConv(null);
    setMessages([]);
  }, []);

  // Bouton retour physique Android : referme le fil WhatsApp ouvert avant de quitter l'onglet
  useEffect(() => {
    if (section !== "whatsapp" || !selectedConvId) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      closeWhatsAppThread();
      return true;
    });
    return () => sub.remove();
  }, [section, selectedConvId, closeWhatsAppThread]);

  // Défilement automatique vers le dernier message WhatsApp à l'ouverture ou à l'envoi
  useEffect(() => {
    if (
      section === "whatsapp" &&
      selectedConvId &&
      !loadingThread &&
      messages.length > 0
    ) {
      const frame = requestAnimationFrame(() => {
        scrollRef.current?.scrollToEnd({ animated: true });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [section, selectedConvId, loadingThread, messages.length]);

  function showSuccess(msg: string, keepThreadBottom = false) {
    setFeedbackText(msg);
    if (keepThreadBottom) {
      scrollRef.current?.scrollToEnd({ animated: true });
    } else {
      scrollRef.current?.scrollTo({ y: 0, animated: true });
    }
  }

  const loadAll = useCallback(
    async (isRefresh = false) => {
      if (!activeRestaurant || !allowInbox) {
        setLoading(false);
        setRefreshing(false);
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

        let usedOfflineIso: string | null = null;

        if (revSettled.status === "fulfilled") {
          const revRes = revSettled.value;
          setReviewsData(revRes);
          void saveOfflineSnapshot("reviews", activeRestaurant.id, revRes);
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
          const cachedRev =
            await loadOfflineSnapshot<StaffReviewsOverviewResponseData>(
              "reviews",
              activeRestaurant.id,
            );
          if (cachedRev) {
            setReviewsData(cachedRev.payload);
            usedOfflineIso = cachedRev.cachedAtIso;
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
        }

        if (waSettled.status === "fulfilled") {
          const waRes = waSettled.value;
          setWaMigrationReady(waRes.migrationReady);
          setConversations(waRes.conversations);
          void saveOfflineSnapshot("wa_convs", activeRestaurant.id, waRes);
        } else {
          const cachedWa = await loadOfflineSnapshot<{
            migrationReady: boolean;
            conversations: WhatsAppConversationSummaryDto[];
          }>("wa_convs", activeRestaurant.id);
          if (cachedWa) {
            setWaMigrationReady(cachedWa.payload.migrationReady);
            setConversations(cachedWa.payload.conversations);
            usedOfflineIso = usedOfflineIso ?? cachedWa.cachedAtIso;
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
        }

        setOfflineCachedAtIso(usedOfflineIso);
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [api, activeRestaurant, allowInbox, isEn],
  );

  useFocusEffect(
    useCallback(() => {
      void loadAll(false);
    }, [loadAll]),
  );

  const openWhatsAppThread = useCallback(
    async (convId: string, silent = false) => {
      if (!activeRestaurant) return;
      const seq = ++threadSeqRef.current;
      setSelectedConvId(convId);
      if (!silent) setLoadingThread(true);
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
        if (seq === threadSeqRef.current && !silent) {
          setLoadingThread(false);
        }
      }
    },
    [api, activeRestaurant, isEn],
  );

  const handlePullRefresh = useCallback(async () => {
    if (section === "whatsapp" && selectedConvId) {
      await Promise.all([
        loadAll(true),
        openWhatsAppThread(selectedConvId, true),
      ]);
      return;
    }
    await loadAll(true);
  }, [section, selectedConvId, loadAll, openWhatsAppThread]);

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
        true,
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
      showSuccess(isEn ? "Reply sent ✓" : "Réponse envoyée ✓", true);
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

  function requestRegenerateAiReply(rev: GuestFeedbackReviewItemDto) {
    const currentDraft = (replyDrafts[rev.id] ?? "").trim();
    const aiDraft = (rev.aiDraftReply ?? "").trim();
    if (currentDraft.length > 0 && currentDraft !== aiDraft) {
      confirmAction({
        title: isEn ? "Replace current draft?" : "Remplacer votre brouillon ?",
        message: isEn
          ? "Generating a new AI draft will overwrite the reply text currently in the box."
          : "Générer un nouveau brouillon IA remplacera le texte actuellement saisi.",
        confirmLabel: isEn ? "Replace" : "Remplacer",
        cancelLabel: isEn ? "Cancel" : "Annuler",
        destructive: true,
        onConfirm: () => void handleRegenerateAiReply(rev.id),
      });
      return;
    }
    void handleRegenerateAiReply(rev.id);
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
  const showDockedWaReplyBar = Boolean(
    activeRestaurant &&
      section === "whatsapp" &&
      waMigrationReady &&
      selectedConvId &&
      activeConv &&
      allowWhatsAppActions,
  );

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
        keyboardVerticalOffset={Platform.OS === "ios" ? 88 : 0}
      >
        <View style={[styles.topTabs, isTablet ? styles.contentTablet : null]}>
          <AppPressable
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
          </AppPressable>

          <AppPressable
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
          </AppPressable>
        </View>

        <ScrollView
          ref={scrollRef}
          style={styles.flexOne}
          contentContainerStyle={[
            styles.content,
            isTablet ? styles.contentTablet : null,
          ]}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void handlePullRefresh()}
              tintColor={tokens.brandPrimary}
              colors={[tokens.brandAccent]}
              progressBackgroundColor={tokens.surface}
            />
          }
        >
          {!activeRestaurant ? (
            <EmptyState
              icon="storefront-outline"
              title={isEn ? "No linked venue" : "Aucun établissement rattaché"}
              description={
                isEn
                  ? "Select or join a venue from the web dashboard."
                  : "Sélectionnez ou rejoignez un établissement depuis le dashboard Web."
              }
            />
          ) : (
            <>
              <RestaurantStatusBanner />
              <OfflineBanner
                cachedAtIso={offlineCachedAtIso}
                timeZone={activeRestaurant.timezone ?? "Africa/Abidjan"}
              />

              {activeError ? (
                <Text accessibilityLiveRegion="polite" style={styles.errorBox}>
                  {activeError}
                </Text>
              ) : null}
              {feedbackText ? (
                <AppPressable
                  accessibilityRole="button"
                  accessibilityLabel={isEn ? "Dismiss message" : "Fermer le message"}
                  onPress={() => setFeedbackText(null)}
                >
                  <Text accessibilityLiveRegion="polite" style={styles.successBox}>
                    {feedbackText}
                  </Text>
                </AppPressable>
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
                      <AppPressable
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
                      </AppPressable>
                      <AppPressable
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
                      </AppPressable>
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
                                  accessibilityLabel={
                                    isEn
                                      ? `Reply to ${rev.guestName}`
                                      : `Réponse à ${rev.guestName}`
                                  }
                                  multiline
                                  maxLength={REVIEW_REPLY_MAX_LENGTH}
                                  value={draft}
                                  onChangeText={(txt) =>
                                    setReplyDrafts((prev) => ({
                                      ...prev,
                                      [rev.id]: txt,
                                    }))
                                  }
                                  placeholder={
                                    isEn
                                      ? "Management reply..."
                                      : "Réponse de la direction..."
                                  }
                                  placeholderTextColor={tokens.textMuted}
                                  style={styles.replyInput}
                                />
                                <Text style={styles.charCounter}>
                                  {draft.length}/{REVIEW_REPLY_MAX_LENGTH}
                                </Text>

                                <View style={styles.actionRow}>
                                  <AppPressable
                                    accessibilityRole="button"
                                    accessibilityState={{ disabled: busy, busy }}
                                    disabled={busy}
                                    onPress={() => requestRegenerateAiReply(rev)}
                                    style={styles.secondaryBtn}
                                  >
                                    <Text style={styles.secondaryBtnText}>
                                      {isEn ? "✨ AI Draft" : "✨ Brouillon IA"}
                                    </Text>
                                  </AppPressable>
                                  <AppPressable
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
                                  </AppPressable>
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
                    <AppPressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        isEn ? "Back to conversations" : "Retour aux conversations"
                      }
                      onPress={closeWhatsAppThread}
                      style={styles.backBtn}
                    >
                      <Ionicons name="arrow-back" size={20} color={tokens.ink} />
                      <View style={styles.flexOne}>
                        <Text style={styles.backBtnText} numberOfLines={1}>
                          {activeConv.guestName || activeConv.guestPhoneE164}
                        </Text>
                        {activeConv.guestName ? (
                          <Text style={styles.metaText} numberOfLines={1}>
                            {activeConv.guestPhoneE164}
                          </Text>
                        ) : null}
                      </View>
                    </AppPressable>

                    {activeConv.guestPhoneE164 ? (
                      <AppPressable
                        accessibilityRole="button"
                        accessibilityLabel={
                          isEn
                            ? `Call ${activeConv.guestPhoneE164}`
                            : `Appeler ${activeConv.guestPhoneE164}`
                        }
                        onPress={() =>
                          void Linking.openURL(`tel:${activeConv.guestPhoneE164}`).catch(
                            () => undefined,
                          )
                        }
                        style={styles.callIconBtn}
                      >
                        <Ionicons name="call-outline" size={18} color={tokens.brandPrimary} />
                      </AppPressable>
                    ) : null}

                    {allowWhatsAppActions ? (
                      <AppPressable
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
                      </AppPressable>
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
                      <AppPressable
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
                      </AppPressable>
                    ))
                  )}
                </>
              )}
            </>
          )}
        </ScrollView>

        {showDockedWaReplyBar ? (
          <View style={styles.dockedReplyOuter}>
            <View
              style={[
                styles.replyBar,
                isTablet ? styles.contentTablet : null,
              ]}
            >
              <TextInput
                accessibilityLabel={
                  isEn
                    ? "Manual WhatsApp reply"
                    : "Réponse WhatsApp manuelle"
                }
                value={staffReplyText}
                onChangeText={setStaffReplyText}
                maxLength={WA_REPLY_MAX_LENGTH}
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
              <AppPressable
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
              </AppPressable>
            </View>
          </View>
        ) : null}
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
    contentTablet: {
      width: "100%",
      maxWidth: 860,
      alignSelf: "center",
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
      paddingBottom: 28,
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
      minHeight: 72,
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
    charCounter: {
      alignSelf: "flex-end",
      fontFamily: ROS_FONTS.regular,
      fontSize: 11,
      color: tokens.textMuted,
      marginTop: -4,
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
    callIconBtn: {
      width: 42,
      height: 42,
      borderRadius: ROS_RADIUS.sm,
      borderWidth: 1,
      borderColor: tokens.pendingBorder,
      backgroundColor: tokens.brandCream,
      alignItems: "center",
      justifyContent: "center",
    },
    disabledBtn: { opacity: 0.5 },
    backBtn: {
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      flex: 1,
    },
    backBtnText: {
      fontFamily: ROS_FONTS.extrabold,
      fontSize: 15,
      color: tokens.ink,
    },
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
    dockedReplyOuter: {
      borderTopWidth: 1,
      borderTopColor: tokens.border,
      backgroundColor: tokens.surface,
      paddingHorizontal: ROS_SPACING.lg,
      paddingVertical: ROS_SPACING.sm,
    },
    replyBar: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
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
