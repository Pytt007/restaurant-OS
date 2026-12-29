import "server-only";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { loadRestaurantAvailabilitySnapshot } from "@/lib/availability-db";
import {
  computeRequiredDepositAmountXof,
  loadPublicDepositPolicyInTx,
} from "@/lib/deposit-policy-db";
import { buildConciergeMenuSummaryInTx } from "@/lib/digital-menu-engine";
import {
  decryptMerchantSecret,
  encryptMerchantSecret,
  maskMerchantIdentifier,
} from "@/lib/merchant-secret-crypto";
import {
  computeEffectiveMonthlyMessagingCap,
  getPlatformMessagingPlanLimits,
  normalizePlanCode,
} from "@/lib/platform-messaging-quota";
import { actorHasPermission, type TenantActor } from "@/lib/rbac";
import {
  ReservationEngineError,
  createReservationInTransaction,
  hashRequestPayload,
} from "@/lib/reservation-engine";
import { WaitlistEngineError, createWaitlistEntryInTx } from "@/lib/waitlist-engine";
import type {
  PutWhatsAppAiSettingsBody,
  StaffWhatsAppConversationActionBody,
  WhatsAppAiSettingsData,
  WhatsAppConversationSummaryDto,
  WhatsAppMessageItemDto,
} from "@ros/contracts";
import { withTenantTransaction, type Pool, type PoolClient } from "@ros/db";
import {
  addDaysToLocalDate,
  computeAvailabilitySlots,
  evaluateNotificationChannelPolicy,
  normalizeCrmPhoneE164,
  utcToLocalDateString,
} from "@ros/domain";
import {
  WhatsAppCloudProvider,
  WhatsAppProviderBlockedError,
  parseMetaWhatsAppWebhookMessages,
  resolveConciergeIntentWithGeminiOrFallback,
  type ConciergeContext,
  type GeminiConciergeConfig,
} from "@ros/providers";

export class WhatsAppAiEngineError extends Error {
  readonly status: number;
  readonly code:
    | "INVALID_INPUT"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "CONFLICT"
    | "BUSINESS_RULE"
    | "PROVIDER_UNAVAILABLE";

  constructor(
    status: number,
    code: WhatsAppAiEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "WhatsAppAiEngineError";
    this.status = status;
    this.code = code;
  }
}

const MAX_AI_REPLIES_PER_CONVERSATION_PER_HOUR = 15;
const CLEAR_SECRET_SENTINEL = "__CLEAR__";

function resolveAppBaseUrl(): string {
  return (
    process.env.APP_URL?.trim().replace(/\/+$/, "") ||
    process.env.BETTER_AUTH_URL?.trim().replace(/\/+$/, "") ||
    "http://localhost:3000"
  );
}

export function buildRestaurantWhatsAppWebhookUrl(restaurantId: string): string {
  return `${resolveAppBaseUrl()}/api/v1/providers/whatsapp/${restaurantId}/webhook`;
}

export interface PlatformWhatsAppConfig {
  apiBaseUrl: string;
  phoneNumberId: string;
  accessToken: string;
  displayPhone: string | null;
}

/**
 * Fallback plateforme centralisé WhatsApp (optionnel, 0 clé requise côté restaurant).
 * Activé dès que `WHATSAPP_API_BASE_URL`, `PLATFORM_WHATSAPP_PHONE_NUMBER_ID`
 * et `PLATFORM_WHATSAPP_ACCESS_TOKEN` sont présents dans les secrets serveur.
 */
export function resolvePlatformWhatsAppConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): PlatformWhatsAppConfig | null {
  const apiBaseUrl = env.WHATSAPP_API_BASE_URL?.trim() ?? "";
  const phoneNumberId = env.PLATFORM_WHATSAPP_PHONE_NUMBER_ID?.trim() ?? "";
  const accessToken = env.PLATFORM_WHATSAPP_ACCESS_TOKEN?.trim() ?? "";
  if (!apiBaseUrl || !phoneNumberId || !accessToken) return null;
  const displayPhone = env.PLATFORM_WHATSAPP_DISPLAY_PHONE?.trim() || null;
  return { apiBaseUrl, phoneNumberId, accessToken, displayPhone };
}

function resolveGeminiConfigFromEnv(): GeminiConciergeConfig | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? "";
  const apiBaseUrl = process.env.GEMINI_API_BASE_URL?.trim() ?? "";
  if (!apiKey || !apiBaseUrl) return null;
  const model = process.env.GEMINI_CONCIERGE_MODEL?.trim() ?? "";
  return {
    apiKey,
    apiBaseUrl,
    ...(model ? { model } : {}),
  };
}

function computeMonthKey(nowUtc: Date = new Date()): string {
  return nowUtc.toISOString().slice(0, 7);
}

function detectQuickLocale(text: string): "fr" | "en" {
  const lower = text.toLowerCase();
  const en =
    /\b(hello|hi|book|table for|tonight|tomorrow|guests|people|available|availability|please|thank|hours)\b/.test(
      lower,
    );
  const fr =
    /\b(bonjour|bonsoir|salut|réserver|reserver|table pour|demain|ce soir|personnes|couverts|disponible|horaires|merci)\b/.test(
      lower,
    );
  return en && !fr ? "en" : "fr";
}

function formatLocalSlotTime(isoUtc: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(isoUtc));
  } catch {
    return isoUtc.slice(11, 16);
  }
}

function constantTimeStringEquals(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

export async function hasWhatsAppAiSchemaInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT (
       to_regclass('public.whatsapp_conversations') IS NOT NULL
       AND to_regclass('public.whatsapp_messages') IS NOT NULL
       AND to_regclass('public.whatsapp_usage_monthly') IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM pg_attribute
         WHERE attrelid = to_regclass('public.restaurants')
           AND attname = 'whatsapp_ai_agent_enabled'
           AND NOT attisdropped
       )
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

interface ConversationRow {
  id: string;
  guest_phone_e164: string;
  guest_name: string | null;
  locale: string;
  channel_source: "whatsapp" | "sandbox";
  ai_paused_by_staff: boolean;
  last_message_at: Date;
  last_message_preview?: string | null;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  direction: "inbound" | "outbound";
  sender_kind: "guest" | "ai_agent" | "staff" | "system_notification";
  body_text: string;
  delivery_state: "received" | "queued" | "sent" | "delivered" | "failed" | "simulated";
  linked_reservation_id: string | null;
  created_at: Date;
}

function mapConversationSummary(row: ConversationRow): WhatsAppConversationSummaryDto {
  return {
    id: row.id,
    guestPhoneE164: row.guest_phone_e164,
    guestName: row.guest_name,
    locale: row.locale === "en" ? "en" : "fr",
    channelSource: row.channel_source === "sandbox" ? "sandbox" : "whatsapp",
    aiPausedByStaff: Boolean(row.ai_paused_by_staff),
    lastMessageAt: new Date(row.last_message_at).toISOString(),
    lastMessagePreview: row.last_message_preview ?? null,
  };
}

function mapMessageItem(row: MessageRow): WhatsAppMessageItemDto {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    direction: row.direction,
    senderKind: row.sender_kind,
    bodyText: row.body_text,
    deliveryState: row.delivery_state,
    linkedReservationId: row.linked_reservation_id,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/**
 * Consommation mensuelle atomique anti-abus (zéro dépassement de plafond même sous rafale concurrente).
 */
export async function checkAndConsumeMonthlyWhatsAppQuotaInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    kind: "notification" | "ai_reply";
    monthlyCap: number;
    nowUtc?: Date;
  },
): Promise<{ allowed: boolean; used: number; cap: number; monthKey: string }> {
  const cap = Math.max(0, Math.round(params.monthlyCap));
  const monthKey = computeMonthKey(params.nowUtc);
  if (cap <= 0) {
    return { allowed: false, used: 0, cap: 0, monthKey };
  }
  const notifDelta = params.kind === "notification" ? 1 : 0;
  const aiDelta = params.kind === "ai_reply" ? 1 : 0;

  const upd = await client.query<{
    outbound_notifications_count: number;
    ai_replies_count: number;
  }>(
    `INSERT INTO whatsapp_usage_monthly (
       restaurant_id, month_key, outbound_notifications_count, ai_replies_count, updated_at
     )
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (restaurant_id, month_key) DO UPDATE
       SET outbound_notifications_count = whatsapp_usage_monthly.outbound_notifications_count + $3,
           ai_replies_count = whatsapp_usage_monthly.ai_replies_count + $4,
           updated_at = now()
     WHERE (
       whatsapp_usage_monthly.outbound_notifications_count +
       whatsapp_usage_monthly.ai_replies_count
     ) < $5
     RETURNING outbound_notifications_count, ai_replies_count`,
    [params.restaurantId, monthKey, notifDelta, aiDelta, cap],
  );

  const row = upd.rows[0];
  if (row) {
    return {
      allowed: true,
      used: Number(row.outbound_notifications_count) + Number(row.ai_replies_count),
      cap,
      monthKey,
    };
  }

  const cur = await client.query<{
    outbound_notifications_count: number;
    ai_replies_count: number;
  }>(
    `SELECT outbound_notifications_count, ai_replies_count
     FROM whatsapp_usage_monthly
     WHERE restaurant_id = $1 AND month_key = $2
     LIMIT 1`,
    [params.restaurantId, monthKey],
  );
  const used =
    Number(cur.rows[0]?.outbound_notifications_count ?? 0) +
    Number(cur.rows[0]?.ai_replies_count ?? 0);
  return { allowed: false, used, cap, monthKey };
}

export async function getWhatsAppAiSettingsInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
): Promise<WhatsAppAiSettingsData> {
  if (
    !actor.isPrimaryOwner &&
    !actorHasPermission(actor, "reservation:read") &&
    !actorHasPermission(actor, "dashboard:read") &&
    !actorHasPermission(actor, "schedule:write")
  ) {
    throw new WhatsAppAiEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const migrationReady = await hasWhatsAppAiSchemaInTx(client);
  const webhookUrl = buildRestaurantWhatsAppWebhookUrl(restaurantId);
  const geminiActive = resolveGeminiConfigFromEnv() !== null;
  const platformWa = resolvePlatformWhatsAppConfigFromEnv();
  const monthKey = computeMonthKey();

  if (!migrationReady) {
    return {
      restaurantId,
      whatsappNotificationsEnabled: false,
      whatsappAiAgentEnabled: false,
      whatsappPhoneNumberIdMasked: null,
      whatsappDisplayPhone: null,
      hasAccessToken: false,
      hasAppSecret: false,
      hasVerifyToken: false,
      whatsappAiCustomInstructions: null,
      whatsappMonthlyMsgCap: 500,
      usageThisMonth: {
        monthKey,
        outboundNotificationsCount: 0,
        aiRepliesCount: 0,
        totalUsed: 0,
      },
      webhookUrl,
      geminiActive,
      platformWhatsAppAvailable: platformWa !== null,
      platformWhatsAppDisplayPhone: platformWa?.displayPhone ?? null,
      migrationReady: false,
    };
  }

  const res = await client.query<{
    current_plan_code: string;
    whatsapp_notifications_enabled: boolean;
    whatsapp_ai_agent_enabled: boolean;
    whatsapp_phone_number_id: string | null;
    whatsapp_display_phone: string | null;
    whatsapp_access_token_enc: string | null;
    whatsapp_app_secret_enc: string | null;
    whatsapp_verify_token_enc: string | null;
    whatsapp_ai_custom_instructions: string | null;
    whatsapp_monthly_msg_cap: number;
  }>(
    `SELECT current_plan_code,
            whatsapp_notifications_enabled,
            whatsapp_ai_agent_enabled,
            whatsapp_phone_number_id,
            whatsapp_display_phone,
            whatsapp_access_token_enc,
            whatsapp_app_secret_enc,
            whatsapp_verify_token_enc,
            whatsapp_ai_custom_instructions,
            whatsapp_monthly_msg_cap
     FROM restaurants
     WHERE id = $1
     LIMIT 1`,
    [restaurantId],
  );

  const row = res.rows[0];
  if (!row) {
    throw new WhatsAppAiEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const usageRes = await client.query<{
    outbound_notifications_count: number;
    ai_replies_count: number;
  }>(
    `SELECT outbound_notifications_count, ai_replies_count
     FROM whatsapp_usage_monthly
     WHERE restaurant_id = $1 AND month_key = $2
     LIMIT 1`,
    [restaurantId, monthKey],
  );

  const outboundCount = Number(usageRes.rows[0]?.outbound_notifications_count ?? 0);
  const aiCount = Number(usageRes.rows[0]?.ai_replies_count ?? 0);
  const planCode = normalizePlanCode(row.current_plan_code);
  const planLimits = getPlatformMessagingPlanLimits(planCode);
  const hasRestaurantByok = Boolean(
    row.whatsapp_phone_number_id && row.whatsapp_access_token_enc,
  );
  const usingPlatformShared =
    !hasRestaurantByok &&
    platformWa !== null &&
    planLimits.whatsappPlatformMonthlyCap > 0;
  const configuredCap = Number(row.whatsapp_monthly_msg_cap ?? 500);
  const effectiveMonthlyCap = computeEffectiveMonthlyMessagingCap({
    requestedCap: configuredCap,
    usingPlatformShared,
    channel: "whatsapp",
    planCode,
  });

  return {
    restaurantId,
    whatsappNotificationsEnabled: Boolean(row.whatsapp_notifications_enabled),
    whatsappAiAgentEnabled: Boolean(row.whatsapp_ai_agent_enabled),
    whatsappPhoneNumberIdMasked: maskMerchantIdentifier(row.whatsapp_phone_number_id),
    whatsappDisplayPhone: row.whatsapp_display_phone,
    hasAccessToken: Boolean(row.whatsapp_access_token_enc),
    hasAppSecret: Boolean(row.whatsapp_app_secret_enc),
    hasVerifyToken: Boolean(row.whatsapp_verify_token_enc),
    whatsappAiCustomInstructions: row.whatsapp_ai_custom_instructions,
    whatsappMonthlyMsgCap: configuredCap,
    usageThisMonth: {
      monthKey,
      outboundNotificationsCount: outboundCount,
      aiRepliesCount: aiCount,
      totalUsed: outboundCount + aiCount,
    },
    webhookUrl,
    geminiActive,
    platformWhatsAppAvailable:
      platformWa !== null && planLimits.whatsappPlatformMonthlyCap > 0,
    platformWhatsAppDisplayPhone: platformWa?.displayPhone ?? null,
    currentPlanCode: planCode,
    platformWhatsAppPlanCap: planLimits.whatsappPlatformMonthlyCap,
    effectiveMonthlyCap,
    migrationReady: true,
  };
}

export async function updateWhatsAppAiSettingsInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: PutWhatsAppAiSettingsBody,
): Promise<WhatsAppAiSettingsData> {
  const canManageConfig =
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "schedule:write") ||
    actorHasPermission(actor, "billing:change") ||
    actorHasPermission(actor, "payment_method:manage");
  if (!canManageConfig) {
    throw new WhatsAppAiEngineError(
      403,
      "FORBIDDEN",
      "Permission insuffisante pour modifier la configuration WhatsApp & Agent IA.",
    );
  }

  const touchesSecrets = Boolean(
    body.whatsappPhoneNumberId !== undefined ||
      (body.whatsappAccessToken && body.whatsappAccessToken.length > 0) ||
      (body.whatsappAppSecret && body.whatsappAppSecret.length > 0) ||
      (body.whatsappVerifyToken && body.whatsappVerifyToken.length > 0),
  );
  const canManageSecrets =
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "billing:change") ||
    actorHasPermission(actor, "payment_method:manage");

  if (touchesSecrets && !canManageSecrets) {
    throw new WhatsAppAiEngineError(
      403,
      "FORBIDDEN",
      "Seul le propriétaire ou un responsable facturation peut modifier les clés Meta Cloud API.",
    );
  }

  const migrationReady = await hasWhatsAppAiSchemaInTx(client);
  if (!migrationReady) {
    throw new WhatsAppAiEngineError(
      422,
      "BUSINESS_RULE",
      "Le module WhatsApp & Agent IA sera modifiable dès l'application de la migration SQL 0021.",
    );
  }

  const existingRes = await client.query<{
    whatsapp_phone_number_id: string | null;
    whatsapp_display_phone: string | null;
    whatsapp_access_token_enc: string | null;
    whatsapp_app_secret_enc: string | null;
    whatsapp_verify_token_enc: string | null;
  }>(
    `SELECT whatsapp_phone_number_id,
            whatsapp_display_phone,
            whatsapp_access_token_enc,
            whatsapp_app_secret_enc,
            whatsapp_verify_token_enc
     FROM restaurants
     WHERE id = $1
     FOR UPDATE`,
    [restaurantId],
  );
  const cur = existingRes.rows[0];
  if (!cur) {
    throw new WhatsAppAiEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  let nextPhoneNumberId = cur.whatsapp_phone_number_id;
  if (body.whatsappPhoneNumberId === CLEAR_SECRET_SENTINEL) {
    nextPhoneNumberId = null;
  } else if (typeof body.whatsappPhoneNumberId === "string" && body.whatsappPhoneNumberId.trim()) {
    nextPhoneNumberId = body.whatsappPhoneNumberId.trim();
  }

  const nextDisplayPhone =
    body.whatsappDisplayPhone === undefined
      ? cur.whatsapp_display_phone
      : body.whatsappDisplayPhone?.trim() || null;

  function resolveNextEncrypted(
    incoming: string | null | undefined,
    previousEnc: string | null,
  ): string | null {
    if (incoming === CLEAR_SECRET_SENTINEL) return null;
    if (typeof incoming === "string" && incoming.trim().length > 0) {
      return encryptMerchantSecret(incoming.trim());
    }
    return previousEnc;
  }

  const nextAccessTokenEnc = resolveNextEncrypted(
    body.whatsappAccessToken,
    cur.whatsapp_access_token_enc,
  );
  const nextAppSecretEnc = resolveNextEncrypted(
    body.whatsappAppSecret,
    cur.whatsapp_app_secret_enc,
  );
  const nextVerifyTokenEnc = resolveNextEncrypted(
    body.whatsappVerifyToken,
    cur.whatsapp_verify_token_enc,
  );

  const nextInstructions =
    body.whatsappAiCustomInstructions === undefined
      ? null
      : body.whatsappAiCustomInstructions?.trim() || null;

  const nextCap = Math.min(50_000, Math.max(50, Math.round(body.whatsappMonthlyMsgCap)));

  await client.query(
    `UPDATE restaurants
     SET whatsapp_notifications_enabled = $2,
         whatsapp_ai_agent_enabled = $3,
         whatsapp_phone_number_id = $4,
         whatsapp_display_phone = $5,
         whatsapp_access_token_enc = $6,
         whatsapp_app_secret_enc = $7,
         whatsapp_verify_token_enc = $8,
         whatsapp_ai_custom_instructions = $9,
         whatsapp_monthly_msg_cap = $10,
         updated_at = now()
     WHERE id = $1`,
    [
      restaurantId,
      body.whatsappNotificationsEnabled,
      body.whatsappAiAgentEnabled,
      nextPhoneNumberId,
      nextDisplayPhone,
      nextAccessTokenEnc,
      nextAppSecretEnc,
      nextVerifyTokenEnc,
      nextInstructions,
      nextCap,
    ],
  );

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId,
    actorUserId: actor.userId,
    actorKind: "staff",
    eventFamily: "sensitive_settings",
    action: "whatsapp_ai_settings_updated",
    objectKind: "restaurant",
    objectId: restaurantId,
    diff: {
      whatsappNotificationsEnabled: body.whatsappNotificationsEnabled,
      whatsappAiAgentEnabled: body.whatsappAiAgentEnabled,
      whatsappMonthlyMsgCap: nextCap,
      hasAccessToken: Boolean(nextAccessTokenEnc),
      hasAppSecret: Boolean(nextAppSecretEnc),
      hasVerifyToken: Boolean(nextVerifyTokenEnc),
    },
  });

  return getWhatsAppAiSettingsInTx(client, restaurantId, actor);
}

const WEEKDAY_NAMES_FR = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];

async function loadConciergeScheduleSummaryInTx(
  client: PoolClient,
  restaurantId: string,
): Promise<string> {
  const res = await client.query<{
    weekday: number;
    service_name: string;
    local_start: string;
    local_end: string;
  }>(
    `SELECT weekday, service_name, local_start::text, local_end::text
     FROM service_schedules
     WHERE restaurant_id = $1 AND is_active = true
     ORDER BY weekday ASC, local_start ASC`,
    [restaurantId],
  );
  if (res.rows.length === 0) {
    return "Horaires sur demande";
  }

  const byDay = new Map<number, string[]>();
  for (const r of res.rows) {
    const label = `${r.service_name} ${r.local_start.slice(0, 5)}-${r.local_end.slice(0, 5)}`;
    const list = byDay.get(r.weekday) ?? [];
    list.push(label);
    byDay.set(r.weekday, list);
  }

  const parts: string[] = [];
  for (const [day, slots] of byDay.entries()) {
    parts.push(`${WEEKDAY_NAMES_FR[day] ?? `J${day}`}: ${slots.join(", ")}`);
  }
  return parts.join(" · ");
}

async function buildDepositPolicySummaryInTx(
  client: PoolClient,
  restaurantId: string,
  locale: "fr" | "en",
): Promise<string | null> {
  const policy = await loadPublicDepositPolicyInTx(client, restaurantId);
  if (!policy || !policy.enabled) return null;
  if (locale === "en") {
    const unitLabel =
      policy.mode === "per_guest"
        ? `${policy.amountXof.toLocaleString("en-US")} FCFA/guest`
        : `${policy.amountXof.toLocaleString("en-US")} FCFA flat`;
    return `Mobile Money deposit (${unitLabel}) required for parties of ${policy.minPartySize}+ guests.`;
  }
  const unitLabel =
    policy.mode === "per_guest"
      ? `${policy.amountXof.toLocaleString("fr-FR")} FCFA/couvert`
      : `${policy.amountXof.toLocaleString("fr-FR")} FCFA fixe`;
  return `Acompte Mobile Money (${unitLabel}) requis à partir de ${policy.minPartySize} couverts.`;
}

async function loadConciergeUpcomingEventsSummaryInTx(
  client: PoolClient,
  restaurantId: string,
  timeZone: string,
  locale: "fr" | "en",
): Promise<string | null> {
  const schemaCheck = await client.query<{ ok: boolean }>(
    `SELECT (to_regclass('public.restaurant_events') IS NOT NULL) AS ok`,
  );
  if (!schemaCheck.rows[0]?.ok) return null;

  const evRes = await client.query<{
    title_fr: string;
    title_en: string | null;
    starts_at: Date;
    price_per_guest_xof: number;
    capacity_seats: number;
    booked_seats: number;
  }>(
    `SELECT e.title_fr, e.title_en, e.starts_at, e.price_per_guest_xof, e.capacity_seats,
            COALESCE((
              SELECT SUM(eb.seats_count)::int
              FROM event_bookings eb
              WHERE eb.restaurant_id = e.restaurant_id
                AND eb.event_id = e.id
                AND eb.ticket_state <> 'canceled'
            ), 0) AS booked_seats
     FROM restaurant_events e
     WHERE e.restaurant_id = $1
       AND e.is_published = true
       AND e.ends_at >= now()
     ORDER BY e.starts_at ASC
     LIMIT 4`,
    [restaurantId],
  );
  if (evRes.rows.length === 0) return null;

  const isEn = locale === "en";
  return evRes.rows
    .map((ev) => {
      const title = isEn && ev.title_en ? ev.title_en : ev.title_fr;
      const dt = new Intl.DateTimeFormat(isEn ? "en-GB" : "fr-FR", {
        timeZone,
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(ev.starts_at));
      const price =
        Number(ev.price_per_guest_xof) > 0
          ? `${Number(ev.price_per_guest_xof).toLocaleString("fr-FR")} FCFA/pers.`
          : isEn
            ? "Free entry"
            : "Entrée libre";
      const rem = Math.max(0, Number(ev.capacity_seats) - Number(ev.booked_seats));
      return `• ${title} (${dt}) — ${price} (${rem} ${isEn ? "seats left" : "places restantes"})`;
    })
    .join("\n");
}

function selectSuggestedTimes(
  openTimes: string[],
  preferredTime?: string | null,
  maxItems = 6,
): string[] {
  const unique = Array.from(new Set(openTimes));
  if (unique.length <= maxItems) return unique;
  if (preferredTime && /^\d{2}:\d{2}$/.test(preferredTime)) {
    const prefMin =
      Number.parseInt(preferredTime.slice(0, 2), 10) * 60 +
      Number.parseInt(preferredTime.slice(3, 5), 10);
    return [...unique]
      .sort((a, b) => {
        const aMin = Number.parseInt(a.slice(0, 2), 10) * 60 + Number.parseInt(a.slice(3, 5), 10);
        const bMin = Number.parseInt(b.slice(0, 2), 10) * 60 + Number.parseInt(b.slice(3, 5), 10);
        return Math.abs(aMin - prefMin) - Math.abs(bMin - prefMin);
      })
      .slice(0, maxItems)
      .sort();
  }
  return unique.slice(0, maxItems);
}

export interface InboundConciergeProcessResult {
  readonly status:
    | "replied"
    | "duplicate"
    | "stored_ai_disabled"
    | "stored_human_handover"
    | "rate_limited"
    | "monthly_cap_reached"
    | "schema_not_ready";
  readonly conversationId: string | null;
  readonly replyText: string | null;
  readonly linkedReservationId: string | null;
  readonly messages: WhatsAppMessageItemDto[];
}

/**
 * Traite un message client entrant (depuis le webhook Meta Cloud API ou le simulateur interactif `/app/whatsapp-ia`),
 * exécute l'Agent IA Concierge connecté aux vraies disponibilités/réservations/liste d'attente du restaurant,
 * et expédie la réponse WhatsApp si le canal est `whatsapp`.
 */
export async function processInboundWhatsAppOrSandboxMessage(
  pool: Pool,
  params: {
    restaurantId: string;
    channelSource: "whatsapp" | "sandbox";
    fromPhoneE164: string;
    guestName?: string | null | undefined;
    bodyText: string;
    providerMessageId?: string | null | undefined;
    resetConversation?: boolean | undefined;
    actorUserId?: string | null | undefined;
  },
): Promise<InboundConciergeProcessResult> {
  const cleanBody = params.bodyText.trim().slice(0, 2000);
  if (!cleanBody) {
    throw new WhatsAppAiEngineError(400, "INVALID_INPUT", "Message vide.");
  }

  const normalizedPhone =
    normalizeCrmPhoneE164(params.fromPhoneE164) ??
    (params.channelSource === "sandbox" ? "+2250700000000" : null);
  if (!normalizedPhone) {
    throw new WhatsAppAiEngineError(400, "INVALID_INPUT", "Numéro client E.164 invalide.");
  }

  const txResult = await withTenantTransaction(
    pool,
    params.restaurantId,
    async (client) => {
      const ready = await hasWhatsAppAiSchemaInTx(client);
      if (!ready) {
        if (params.channelSource === "sandbox") {
          throw new WhatsAppAiEngineError(
            422,
            "BUSINESS_RULE",
            "Le simulateur WhatsApp IA sera actif dès l'application de la migration SQL 0021 sur PostgreSQL.",
          );
        }
        return {
          status: "schema_not_ready" as const,
          conversationId: null,
          replyText: null,
          linkedReservationId: null,
          outboundMsgId: null,
          cloudConfig: null,
          messages: [] as WhatsAppMessageItemDto[],
        };
      }

      const restRes = await client.query<{
        id: string;
        name: string;
        slug: string;
        status: "draft" | "active" | "suspended" | "closed";
        timezone: string;
        whatsapp_ai_agent_enabled: boolean;
        whatsapp_phone_number_id: string | null;
        whatsapp_access_token_enc: string | null;
        whatsapp_ai_custom_instructions: string | null;
        whatsapp_monthly_msg_cap: number;
      }>(
        `SELECT id, name, slug, status, timezone,
                whatsapp_ai_agent_enabled,
                whatsapp_phone_number_id,
                whatsapp_access_token_enc,
                whatsapp_ai_custom_instructions,
                whatsapp_monthly_msg_cap
         FROM restaurants
         WHERE id = $1
         LIMIT 1`,
        [params.restaurantId],
      );
      const restaurant = restRes.rows[0];
      if (!restaurant) {
        throw new WhatsAppAiEngineError(404, "NOT_FOUND", "Établissement introuvable.");
      }

      if (params.providerMessageId) {
        const dupRes = await client.query<{ id: string; conversation_id: string }>(
          `SELECT id, conversation_id
           FROM whatsapp_messages
           WHERE restaurant_id = $1 AND provider_message_id = $2
           LIMIT 1`,
          [params.restaurantId, params.providerMessageId],
        );
        if (dupRes.rows[0]) {
          return {
            status: "duplicate" as const,
            conversationId: dupRes.rows[0].conversation_id,
            replyText: null,
            linkedReservationId: null,
            outboundMsgId: null,
            cloudConfig: null,
            messages: [] as WhatsAppMessageItemDto[],
          };
        }
      }

      if (params.resetConversation && params.channelSource === "sandbox") {
        await client.query(
          `DELETE FROM whatsapp_conversations
           WHERE restaurant_id = $1 AND guest_phone_e164 = $2 AND channel_source = 'sandbox'`,
          [params.restaurantId, normalizedPhone],
        );
      }

      const detectedLocale = detectQuickLocale(cleanBody);
      const cleanGuestName = params.guestName?.trim() ? params.guestName.trim().slice(0, 120) : null;

      const convRes = await client.query<ConversationRow>(
        `INSERT INTO whatsapp_conversations (
           restaurant_id, guest_phone_e164, guest_name, locale, channel_source, last_message_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, now(), now())
         ON CONFLICT (restaurant_id, guest_phone_e164, channel_source) DO UPDATE
           SET guest_name = COALESCE(EXCLUDED.guest_name, whatsapp_conversations.guest_name),
               locale = EXCLUDED.locale,
               last_message_at = now(),
               updated_at = now()
         RETURNING id, guest_phone_e164, guest_name, locale, channel_source, ai_paused_by_staff, last_message_at`,
        [params.restaurantId, normalizedPhone, cleanGuestName, detectedLocale, params.channelSource],
      );
      const conv = convRes.rows[0]!;

      const inboundIns = await client.query<MessageRow>(
        `INSERT INTO whatsapp_messages (
           restaurant_id, conversation_id, direction, sender_kind, body_text,
           provider_message_id, delivery_state
         )
         VALUES ($1, $2, 'inbound', 'guest', $3, $4, 'received')
         RETURNING id, conversation_id, direction, sender_kind, body_text,
                   delivery_state, linked_reservation_id, created_at`,
        [params.restaurantId, conv.id, cleanBody, params.providerMessageId ?? null],
      );

      const nowUtc = new Date();

      if (params.channelSource === "whatsapp") {
        if (!restaurant.whatsapp_ai_agent_enabled) {
          return {
            status: "stored_ai_disabled" as const,
            conversationId: conv.id,
            replyText: null,
            linkedReservationId: null,
            outboundMsgId: null,
            cloudConfig: null,
            messages: [mapMessageItem(inboundIns.rows[0]!)],
          };
        }

        if (conv.ai_paused_by_staff) {
          return {
            status: "stored_human_handover" as const,
            conversationId: conv.id,
            replyText: null,
            linkedReservationId: null,
            outboundMsgId: null,
            cloudConfig: null,
            messages: [mapMessageItem(inboundIns.rows[0]!)],
          };
        }

        const hourlyRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt
           FROM whatsapp_messages
           WHERE restaurant_id = $1
             AND conversation_id = $2
             AND sender_kind = 'ai_agent'
             AND created_at >= now() - interval '1 hour'`,
          [params.restaurantId, conv.id],
        );
        if (Number(hourlyRes.rows[0]?.cnt ?? 0) >= MAX_AI_REPLIES_PER_CONVERSATION_PER_HOUR) {
          return {
            status: "rate_limited" as const,
            conversationId: conv.id,
            replyText: null,
            linkedReservationId: null,
            outboundMsgId: null,
            cloudConfig: null,
            messages: [mapMessageItem(inboundIns.rows[0]!)],
          };
        }

        const quota = await checkAndConsumeMonthlyWhatsAppQuotaInTx(client, {
          restaurantId: params.restaurantId,
          kind: "ai_reply",
          monthlyCap: restaurant.whatsapp_monthly_msg_cap,
          nowUtc,
        });
        if (!quota.allowed) {
          return {
            status: "monthly_cap_reached" as const,
            conversationId: conv.id,
            replyText: null,
            linkedReservationId: null,
            outboundMsgId: null,
            cloudConfig: null,
            messages: [mapMessageItem(inboundIns.rows[0]!)],
          };
        }
      }

      const histRes = await client.query<{
        sender_kind: string;
        body_text: string;
      }>(
        `SELECT sender_kind, body_text
         FROM whatsapp_messages
         WHERE restaurant_id = $1
           AND conversation_id = $2
           AND id <> $3
         ORDER BY created_at DESC
         LIMIT 8`,
        [params.restaurantId, conv.id, inboundIns.rows[0]!.id],
      );
      const recentHistory = [...histRes.rows].reverse().map((r) => ({
        role: (r.sender_kind === "guest" ? "guest" : "assistant") as "guest" | "assistant",
        text: r.body_text,
      }));

      const todayLocalDate = utcToLocalDateString(nowUtc, restaurant.timezone);
      const tomorrowLocalDate = addDaysToLocalDate(todayLocalDate, 1);
      const scheduleSummary = await loadConciergeScheduleSummaryInTx(client, params.restaurantId);
      const depositPolicySummary = await buildDepositPolicySummaryInTx(
        client,
        params.restaurantId,
        detectedLocale,
      );
      const menuSummary = await buildConciergeMenuSummaryInTx(
        client,
        params.restaurantId,
        detectedLocale,
      );
      const upcomingEventsSummary = await loadConciergeUpcomingEventsSummaryInTx(
        client,
        params.restaurantId,
        restaurant.timezone,
        detectedLocale,
      );
      const publicBookingUrl = `${resolveAppBaseUrl()}/r/${restaurant.slug}`;
      const publicMenuUrl = `${resolveAppBaseUrl()}/r/${restaurant.slug}/carte`;

      const conciergeCtx: ConciergeContext = {
        restaurantName: restaurant.name,
        timezone: restaurant.timezone,
        todayLocalDate,
        tomorrowLocalDate,
        publicBookingUrl,
        publicMenuUrl,
        customInstructions: restaurant.whatsapp_ai_custom_instructions,
        scheduleSummary,
        depositPolicySummary,
        menuSummary,
        upcomingEventsSummary,
        guestName: conv.guest_name,
        guestPhoneE164: normalizedPhone,
        recentHistory,
        latestGuestMessage: cleanBody,
      };

      const intent = await resolveConciergeIntentWithGeminiOrFallback(
        conciergeCtx,
        resolveGeminiConfigFromEnv(),
      );

      const isEn = detectedLocale === "en";
      let replyText = "";
      let linkedReservationId: string | null = null;

      if (intent.action === "reply_only") {
        replyText = intent.replyText;
      } else if (intent.action === "check_availability") {
        const snapshot = await loadRestaurantAvailabilitySnapshot(
          client,
          params.restaurantId,
          intent.date,
        );
        if (!snapshot) {
          replyText = isEn
            ? `Sorry, I couldn't check availability right now. You can also book directly at ${publicBookingUrl}`
            : `Désolé, impossible de consulter le planning à l'instant. Vous pouvez aussi réserver sur ${publicBookingUrl}`;
        } else {
          const computed = computeAvailabilitySlots({
            localDate: intent.date,
            timeZone: restaurant.timezone,
            partySize: intent.partySize,
            nowUtc,
            schedules: snapshot.schedules,
            exceptions: snapshot.exceptions,
            tables: snapshot.tables,
            combinations: snapshot.combinations,
            activeBlocks: snapshot.activeBlocks,
          });
          const openTimes = computed.slots
            .filter((s) => s.available)
            .map((s) => formatLocalSlotTime(s.startsAt, restaurant.timezone));

          if (openTimes.length === 0) {
            replyText = isEn
              ? `We currently have no open online slots on *${intent.date}* for *${intent.partySize} guests*. Would you like me to add you to our *waitlist* so you're alerted immediately if a table opens up? Just reply *"Waitlist + your name"*.`
              : `Aucun créneau n'est libre en ligne le *${intent.date}* pour *${intent.partySize} personnes*. Souhaitez-vous rejoindre notre *liste d'attente* pour être prévenu dès qu'une table se libère ? Répondez simplement *« Liste d'attente + votre nom »*.`;
          } else {
            const picks = selectSuggestedTimes(openTimes, intent.preferredTime, 6);
            replyText = isEn
              ? `Great news! On *${intent.date}* for *${intent.partySize} guests*, we have tables available at:\n• *${picks.join("*\n• *")}*\n\nReply with your chosen *time* and *your name* to confirm your table right away!`
              : `Bonne nouvelle ! Le *${intent.date}* pour *${intent.partySize} personnes*, nous avons de la disponibilité à :\n• *${picks.join("*\n• *")}*\n\nRépondez avec l'*heure choisie* et *votre nom* pour bloquer votre table immédiatement !`;
          }
        }
      } else if (intent.action === "create_reservation") {
        const snapshot = await loadRestaurantAvailabilitySnapshot(
          client,
          params.restaurantId,
          intent.date,
        );
        const computed = snapshot
          ? computeAvailabilitySlots({
              localDate: intent.date,
              timeZone: restaurant.timezone,
              partySize: intent.partySize,
              nowUtc,
              schedules: snapshot.schedules,
              exceptions: snapshot.exceptions,
              tables: snapshot.tables,
              combinations: snapshot.combinations,
              activeBlocks: snapshot.activeBlocks,
            })
          : null;

        const openSlots = computed ? computed.slots.filter((s) => s.available) : [];
        const matchedSlot = openSlots.find(
          (s) => formatLocalSlotTime(s.startsAt, restaurant.timezone) === intent.time,
        );

        if (!matchedSlot) {
          if (openSlots.length === 0) {
            replyText = isEn
              ? `Unfortunately we have no open tables on *${intent.date}* for *${intent.partySize} guests*. Reply *"Waitlist + ${intent.guestName}"* if you'd like me to put you on the priority waitlist!`
              : `Malheureusement nous sommes complets le *${intent.date}* pour *${intent.partySize} personnes*. Répondez *« Liste d'attente + ${intent.guestName} »* si vous souhaitez être inscrit en priorité !`;
          } else {
            const openTimes = openSlots.map((s) =>
              formatLocalSlotTime(s.startsAt, restaurant.timezone),
            );
            const alternatives = selectSuggestedTimes(openTimes, intent.time, 5);
            replyText = isEn
              ? `The *${intent.time}* slot on *${intent.date}* isn't available for ${intent.partySize} guests, but we do have:\n• *${alternatives.join("*\n• *")}*\n\nWhich of these times works best for you, ${intent.guestName}?`
              : `Le créneau de *${intent.time}* le *${intent.date}* n'est pas disponible pour ${intent.partySize} personnes, mais voici les horaires proches libres :\n• *${alternatives.join("*\n• *")}*\n\nLequel vous conviendrait le mieux, ${intent.guestName} ?`;
          }
        } else {
          const bookingSource =
            params.channelSource === "sandbox" && restaurant.status !== "active"
              ? "staff"
              : "public";
          const idemKey = `wa-ai-${randomUUID()}`;
          const payloadForHash = {
            date: intent.date,
            time: intent.time,
            partySize: intent.partySize,
            guestName: intent.guestName,
            phone: normalizedPhone,
          };

          await client.query("SAVEPOINT sp_wa_ai_create_res");
          try {
            const created = await createReservationInTransaction(client, {
              restaurantId: params.restaurantId,
              actorUserId: bookingSource === "staff" ? (params.actorUserId ?? null) : null,
              actorKind: bookingSource === "staff" ? "staff" : "guest",
              actorScope: `whatsapp:${normalizedPhone}`,
              idempotencyKey: idemKey,
              requestHash: hashRequestPayload(payloadForHash),
              startsAtUtc: new Date(matchedSlot.startsAt),
              partySize: intent.partySize,
              source: bookingSource,
              customer: {
                name: intent.guestName,
                phone: normalizedPhone,
                ...(intent.notes ? { notes: intent.notes } : {}),
              },
              locale: detectedLocale,
              nowUtc,
            });
            await client.query("RELEASE SAVEPOINT sp_wa_ai_create_res");

            linkedReservationId = created.data.reservation.id;

            await client.query(
              `UPDATE whatsapp_conversations
               SET guest_name = $3, updated_at = now()
               WHERE restaurant_id = $1 AND id = $2`,
              [params.restaurantId, conv.id, intent.guestName],
            );

            const resObj = created.data.reservation;
            const fullPrivateUrl = created.data.privateLink
              ? `${resolveAppBaseUrl()}${created.data.privateLink}`
              : publicBookingUrl;
            const dep = created.data.deposit;

            if (dep && dep.state === "pending") {
              replyText = isEn
                ? `Your table request at *${restaurant.name}* is pre-reserved!\n• Ref: *${resObj.publicReference}*\n• Date: *${intent.date}* at *${intent.time}* (${intent.partySize} guests)\n• Required deposit: *${dep.amountXof.toLocaleString("en-US")} FCFA* (Wave / Orange / MTN / Moov / Djamo)\n\nComplete your deposit here to confirm your table:\n${fullPrivateUrl}`
                : `Votre table chez *${restaurant.name}* est pré-réservée !\n• Réf : *${resObj.publicReference}*\n• Date : *${intent.date}* à *${intent.time}* (${intent.partySize} couverts)\n• Acompte requis : *${dep.amountXof.toLocaleString("fr-FR")} FCFA* (Wave / Orange / MTN / Moov / Djamo)\n\nRéglez votre acompte en 1 clic pour confirmer la table :\n${fullPrivateUrl}`;
            } else if (resObj.state === "confirmed") {
              replyText = isEn
                ? `Confirmed! Your table at *${restaurant.name}* is booked:\n• Ref: *${resObj.publicReference}*\n• Guest: *${intent.guestName}*\n• Date: *${intent.date}* at *${intent.time}* (${intent.partySize} guests)\n\nView or manage your booking anytime:\n${fullPrivateUrl}`
                : `C'est confirmé ! Votre table chez *${restaurant.name}* est réservée :\n• Réf : *${resObj.publicReference}*\n• Nom : *${intent.guestName}*\n• Date : *${intent.date}* à *${intent.time}* (${intent.partySize} couverts)\n\nConsultez ou gérez votre réservation à tout moment :\n${fullPrivateUrl}`;
            } else {
              replyText = isEn
                ? `Your booking request at *${restaurant.name}* has been registered!\n• Ref: *${resObj.publicReference}*\n• Date: *${intent.date}* at *${intent.time}* (${intent.partySize} guests)\n\nTrack your confirmation here:\n${fullPrivateUrl}`
                : `Votre demande de réservation chez *${restaurant.name}* est bien enregistrée !\n• Réf : *${resObj.publicReference}*\n• Date : *${intent.date}* à *${intent.time}* (${intent.partySize} couverts)\n\nSuivez votre confirmation ici :\n${fullPrivateUrl}`;
            }
          } catch (err) {
            await client
              .query("ROLLBACK TO SAVEPOINT sp_wa_ai_create_res")
              .catch(() => undefined);
            const reason =
              err instanceof ReservationEngineError
                ? err.message
                : isEn
                  ? "This slot was just taken."
                  : "Ce créneau vient tout juste d'être pris.";
            replyText = isEn
              ? `I couldn't finalize that exact slot (${reason}). You can pick another time right here or book at ${publicBookingUrl}`
              : `Je n'ai pas pu finaliser ce créneau précis (${reason}). Indiquez-moi un autre horaire ou réservez sur ${publicBookingUrl}`;
          }
        }
      } else if (intent.action === "join_waitlist") {
        await client.query("SAVEPOINT sp_wa_ai_waitlist");
        try {
          const wlSource =
            params.channelSource === "sandbox" && restaurant.status !== "active"
              ? "staff"
              : "public";
          const entry = await createWaitlistEntryInTx(client, {
            restaurantId: params.restaurantId,
            actorUserId: wlSource === "staff" ? (params.actorUserId ?? null) : null,
            actorKind: wlSource === "staff" ? "staff" : "guest",
            requestedDate: intent.date,
            partySize: intent.partySize,
            preferredTimeLabel: intent.preferredTime ?? null,
            name: intent.guestName,
            phone: normalizedPhone,
            source: wlSource,
            locale: detectedLocale,
            nowUtc,
          });
          await client.query("RELEASE SAVEPOINT sp_wa_ai_waitlist");

          replyText = isEn
            ? `You're on the priority waitlist at *${restaurant.name}*!\n• Ref: *${entry.publicReference}*\n• Date: *${intent.date}* (${intent.partySize} guests)\nWe'll notify you as soon as a table opens up.`
            : `Vous êtes inscrit(e) sur la liste d'attente prioritaire de *${restaurant.name}* !\n• Réf : *${entry.publicReference}*\n• Date : *${intent.date}* (${intent.partySize} couverts)\nNous vous préviendrons dès qu'une table se libère.`;
        } catch (err) {
          await client.query("ROLLBACK TO SAVEPOINT sp_wa_ai_waitlist").catch(() => undefined);
          const msg =
            err instanceof WaitlistEngineError
              ? err.message
              : isEn
                ? "Waitlist unavailable right now."
                : "Liste d'attente indisponible pour le moment.";
          replyText = msg;
        }
      }

      const initialDeliveryState = params.channelSource === "sandbox" ? "simulated" : "queued";
      const outboundIns = await client.query<MessageRow>(
        `INSERT INTO whatsapp_messages (
           restaurant_id, conversation_id, direction, sender_kind, body_text,
           delivery_state, linked_reservation_id
         )
         VALUES ($1, $2, 'outbound', 'ai_agent', $3, $4, $5)
         RETURNING id, conversation_id, direction, sender_kind, body_text,
                   delivery_state, linked_reservation_id, created_at`,
        [params.restaurantId, conv.id, replyText, initialDeliveryState, linkedReservationId],
      );

      await client.query(
        `UPDATE whatsapp_conversations
         SET last_message_at = now(), updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, conv.id],
      );

      const allMsgsRes = await client.query<MessageRow>(
        `SELECT id, conversation_id, direction, sender_kind, body_text,
                delivery_state, linked_reservation_id, created_at
         FROM whatsapp_messages
         WHERE restaurant_id = $1 AND conversation_id = $2
         ORDER BY created_at ASC
         LIMIT 60`,
        [params.restaurantId, conv.id],
      );

      const apiBaseUrl = process.env.WHATSAPP_API_BASE_URL?.trim() ?? "";
      const cloudConfig =
        params.channelSource === "whatsapp" &&
        apiBaseUrl &&
        restaurant.whatsapp_phone_number_id &&
        restaurant.whatsapp_access_token_enc
          ? {
              apiBaseUrl,
              phoneNumberId: restaurant.whatsapp_phone_number_id,
              accessTokenEnc: restaurant.whatsapp_access_token_enc,
            }
          : null;

      return {
        status: "replied" as const,
        conversationId: conv.id,
        replyText,
        linkedReservationId,
        outboundMsgId: outboundIns.rows[0]!.id,
        cloudConfig,
        messages: allMsgsRes.rows.map(mapMessageItem),
      };
    },
    params.actorUserId ? { userId: params.actorUserId } : {},
  );

  if (
    txResult.status === "replied" &&
    params.channelSource === "whatsapp" &&
    txResult.outboundMsgId
  ) {
    let deliveryState: "sent" | "failed" = "failed";
    let providerMessageId: string | null = null;

    if (txResult.cloudConfig) {
      try {
        const accessToken = decryptMerchantSecret(txResult.cloudConfig.accessTokenEnc);
        const provider = new WhatsAppCloudProvider({
          apiBaseUrl: txResult.cloudConfig.apiBaseUrl,
          phoneNumberId: txResult.cloudConfig.phoneNumberId,
          accessToken,
        });
        const sent = await provider.sendText({
          toPhoneE164: normalizedPhone,
          bodyText: txResult.replyText ?? "",
        });
        if (sent.status === "sent") {
          deliveryState = "sent";
          providerMessageId = sent.providerMessageId;
        }
      } catch {
        deliveryState = "failed";
      }
    }

    await withTenantTransaction(pool, params.restaurantId, async (client) => {
      await client.query(
        `UPDATE whatsapp_messages
         SET delivery_state = $3,
             provider_message_id = COALESCE($4, provider_message_id)
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, txResult.outboundMsgId, deliveryState, providerMessageId],
      );
    }).catch(() => undefined);
  }

  return {
    status: txResult.status,
    conversationId: txResult.conversationId,
    replyText: txResult.replyText,
    linkedReservationId: txResult.linkedReservationId,
    messages: txResult.messages,
  };
}

/**
 * Vérifie le challenge GET (`hub.mode=subscribe`, `hub.verify_token`, `hub.challenge`)
 * lors de l'enregistrement du webhook dans la console Meta.
 */
export async function verifyRestaurantWhatsAppWebhookChallenge(params: {
  pool: Pool;
  restaurantId: string;
  mode: string | null;
  verifyToken: string | null;
  challenge: string | null;
}): Promise<{ verified: boolean; challenge: string }> {
  if (params.mode !== "subscribe" || !params.verifyToken || !params.challenge) {
    return { verified: false, challenge: "" };
  }

  return withTenantTransaction(
    params.pool,
    params.restaurantId,
    async (client) => {
      const ready = await hasWhatsAppAiSchemaInTx(client);
      if (!ready) return { verified: false, challenge: "" };

      const res = await client.query<{ whatsapp_verify_token_enc: string | null }>(
        `SELECT whatsapp_verify_token_enc
         FROM restaurants
         WHERE id = $1
         LIMIT 1`,
        [params.restaurantId],
      );
      const enc = res.rows[0]?.whatsapp_verify_token_enc;
      if (!enc) return { verified: false, challenge: "" };

      let expected = "";
      try {
        expected = decryptMerchantSecret(enc);
      } catch {
        return { verified: false, challenge: "" };
      }

      if (!expected || !constantTimeStringEquals(expected, params.verifyToken!)) {
        return { verified: false, challenge: "" };
      }

      return { verified: true, challenge: params.challenge! };
    },
    { readOnly: true },
  );
}

/**
 * Vérifie la signature HMAC-SHA256 `X-Hub-Signature-256` et traite les messages entrants Meta Cloud API.
 */
export async function processRestaurantWhatsAppWebhookPost(params: {
  pool: Pool;
  restaurantId: string;
  rawBody: string;
  signatureHeader: string | null;
}): Promise<{ processedCount: number }> {
  const secretCheck = await withTenantTransaction(
    params.pool,
    params.restaurantId,
    async (client) => {
      const ready = await hasWhatsAppAiSchemaInTx(client);
      if (!ready) return { kind: "schema_not_ready" as const };

      const res = await client.query<{
        whatsapp_phone_number_id: string | null;
        whatsapp_access_token_enc: string | null;
        whatsapp_app_secret_enc: string | null;
      }>(
        `SELECT whatsapp_phone_number_id,
                whatsapp_access_token_enc,
                whatsapp_app_secret_enc
         FROM restaurants
         WHERE id = $1
         LIMIT 1`,
        [params.restaurantId],
      );
      const row = res.rows[0];
      if (!row) return { kind: "not_found" as const };
      if (!row.whatsapp_app_secret_enc) return { kind: "missing_secret" as const };

      let appSecret = "";
      try {
        appSecret = decryptMerchantSecret(row.whatsapp_app_secret_enc);
      } catch {
        return { kind: "invalid_secret" as const };
      }

      const verifier = new WhatsAppCloudProvider({
        apiBaseUrl: "https://placeholder.invalid",
        phoneNumberId: row.whatsapp_phone_number_id || "0",
        accessToken: "verify-only",
        appSecret,
      });
      const valid = verifier.verifyWebhookSignature(params.rawBody, params.signatureHeader);
      return valid ? { kind: "ok" as const } : { kind: "bad_signature" as const };
    },
    { readOnly: true },
  );

  if (secretCheck.kind === "schema_not_ready") {
    return { processedCount: 0 };
  }
  if (secretCheck.kind === "not_found") {
    throw new WhatsAppAiEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }
  if (secretCheck.kind !== "ok") {
    throw new WhatsAppAiEngineError(
      401,
      "FORBIDDEN",
      "Signature HMAC-SHA256 du webhook Meta invalide ou secret manquant.",
    );
  }

  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(params.rawBody);
  } catch {
    throw new WhatsAppAiEngineError(400, "INVALID_INPUT", "Corps JSON webhook invalide.");
  }

  const inboundMessages = parseMetaWhatsAppWebhookMessages(parsedPayload);
  let processedCount = 0;

  for (const msg of inboundMessages) {
    await processInboundWhatsAppOrSandboxMessage(params.pool, {
      restaurantId: params.restaurantId,
      channelSource: "whatsapp",
      fromPhoneE164: msg.fromPhoneE164,
      guestName: msg.profileName,
      bodyText: msg.bodyText,
      providerMessageId: msg.providerMessageId,
    });
    processedCount += 1;
  }

  return { processedCount };
}

export async function listWhatsAppConversationsInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
): Promise<{
  migrationReady: boolean;
  conversations: WhatsAppConversationSummaryDto[];
}> {
  if (
    !actor.isPrimaryOwner &&
    !actorHasPermission(actor, "reservation:read") &&
    !actorHasPermission(actor, "dashboard:read")
  ) {
    throw new WhatsAppAiEngineError(403, "FORBIDDEN", "Permission reservation:read requise.");
  }

  const migrationReady = await hasWhatsAppAiSchemaInTx(client);
  if (!migrationReady) {
    return { migrationReady: false, conversations: [] };
  }

  const res = await client.query<ConversationRow>(
    `SELECT c.id,
            c.guest_phone_e164,
            c.guest_name,
            c.locale,
            c.channel_source,
            c.ai_paused_by_staff,
            c.last_message_at,
            lm.body_text AS last_message_preview
     FROM whatsapp_conversations c
     LEFT JOIN LATERAL (
       SELECT m.body_text
       FROM whatsapp_messages m
       WHERE m.restaurant_id = c.restaurant_id
         AND m.conversation_id = c.id
       ORDER BY m.created_at DESC
       LIMIT 1
     ) lm ON true
     WHERE c.restaurant_id = $1
     ORDER BY c.last_message_at DESC
     LIMIT 50`,
    [restaurantId],
  );

  return {
    migrationReady: true,
    conversations: res.rows.map(mapConversationSummary),
  };
}

export async function getWhatsAppConversationThreadInTx(
  client: PoolClient,
  restaurantId: string,
  conversationId: string,
  actor: TenantActor,
): Promise<{
  conversation: WhatsAppConversationSummaryDto;
  messages: WhatsAppMessageItemDto[];
}> {
  if (
    !actor.isPrimaryOwner &&
    !actorHasPermission(actor, "reservation:read") &&
    !actorHasPermission(actor, "dashboard:read")
  ) {
    throw new WhatsAppAiEngineError(403, "FORBIDDEN", "Permission reservation:read requise.");
  }

  const ready = await hasWhatsAppAiSchemaInTx(client);
  if (!ready) {
    throw new WhatsAppAiEngineError(404, "NOT_FOUND", "Conversation introuvable.");
  }

  const convRes = await client.query<ConversationRow>(
    `SELECT id, guest_phone_e164, guest_name, locale, channel_source,
            ai_paused_by_staff, last_message_at
     FROM whatsapp_conversations
     WHERE restaurant_id = $1 AND id = $2
     LIMIT 1`,
    [restaurantId, conversationId],
  );
  const conv = convRes.rows[0];
  if (!conv) {
    throw new WhatsAppAiEngineError(404, "NOT_FOUND", "Conversation introuvable.");
  }

  const msgRes = await client.query<MessageRow>(
    `SELECT id, conversation_id, direction, sender_kind, body_text,
            delivery_state, linked_reservation_id, created_at
     FROM whatsapp_messages
     WHERE restaurant_id = $1 AND conversation_id = $2
     ORDER BY created_at ASC
     LIMIT 100`,
    [restaurantId, conversationId],
  );

  return {
    conversation: mapConversationSummary(conv),
    messages: msgRes.rows.map(mapMessageItem),
  };
}

export async function staffActOnWhatsAppConversation(params: {
  pool: Pool;
  restaurantId: string;
  conversationId: string;
  userId: string;
  resolveActor: (client: PoolClient) => Promise<TenantActor | null>;
  body: StaffWhatsAppConversationActionBody;
}): Promise<{
  conversation: WhatsAppConversationSummaryDto;
  messages: WhatsAppMessageItemDto[];
}> {
  const txOut = await withTenantTransaction(
    params.pool,
    params.restaurantId,
    async (client) => {
      const actor = await params.resolveActor(client);
      if (!actor) {
        throw new WhatsAppAiEngineError(404, "NOT_FOUND", "Établissement introuvable.");
      }
      if (
        !actor.isPrimaryOwner &&
        !actorHasPermission(actor, "reservation:confirm") &&
        !actorHasPermission(actor, "reservation:create")
      ) {
        throw new WhatsAppAiEngineError(
          403,
          "FORBIDDEN",
          "Droits insuffisants pour intervenir sur une conversation WhatsApp.",
        );
      }

      const ready = await hasWhatsAppAiSchemaInTx(client);
      if (!ready) {
        throw new WhatsAppAiEngineError(
          422,
          "BUSINESS_RULE",
          "Migration SQL 0021 requise.",
        );
      }

      const convRes = await client.query<ConversationRow>(
        `SELECT id, guest_phone_e164, guest_name, locale, channel_source,
                ai_paused_by_staff, last_message_at
         FROM whatsapp_conversations
         WHERE restaurant_id = $1 AND id = $2
         FOR UPDATE`,
        [params.restaurantId, params.conversationId],
      );
      const conv = convRes.rows[0];
      if (!conv) {
        throw new WhatsAppAiEngineError(404, "NOT_FOUND", "Conversation introuvable.");
      }

      if (params.body.action === "toggle_ai_pause") {
        await client.query(
          `UPDATE whatsapp_conversations
           SET ai_paused_by_staff = $3, updated_at = now()
           WHERE restaurant_id = $1 AND id = $2`,
          [params.restaurantId, params.conversationId, params.body.paused],
        );

        await recordAuditEventNonBlockingInTx(client, {
          restaurantId: params.restaurantId,
          actorUserId: actor.userId,
          actorKind: "staff",
          eventFamily: "reservation",
          action: params.body.paused ? "whatsapp_ai_paused" : "whatsapp_ai_resumed",
          objectKind: "whatsapp_conversation",
          objectId: params.conversationId,
          diff: { aiPausedByStaff: params.body.paused },
        });

        const thread = await getWhatsAppConversationThreadInTx(
          client,
          params.restaurantId,
          params.conversationId,
          actor,
        );
        return {
          ...thread,
          outboundDispatch: null,
        };
      }

      // action === "send_staff_reply"
      const restRes = await client.query<{
        current_plan_code: string;
        whatsapp_phone_number_id: string | null;
        whatsapp_access_token_enc: string | null;
        whatsapp_monthly_msg_cap: number;
      }>(
        `SELECT current_plan_code,
                whatsapp_phone_number_id,
                whatsapp_access_token_enc,
                whatsapp_monthly_msg_cap
         FROM restaurants
         WHERE id = $1
         LIMIT 1`,
        [params.restaurantId],
      );
      const rest = restRes.rows[0]!;
      const apiBaseUrl = process.env.WHATSAPP_API_BASE_URL?.trim() ?? "";
      const platformWa = resolvePlatformWhatsAppConfigFromEnv();
      const planLimits = getPlatformMessagingPlanLimits(rest.current_plan_code);
      const hasRestaurantByok = Boolean(
        apiBaseUrl && rest.whatsapp_phone_number_id && rest.whatsapp_access_token_enc,
      );
      const canUsePlatformShared =
        !hasRestaurantByok &&
        platformWa !== null &&
        planLimits.whatsappPlatformMonthlyCap > 0;
      const effectiveCap = computeEffectiveMonthlyMessagingCap({
        requestedCap: Number(rest.whatsapp_monthly_msg_cap ?? 500),
        usingPlatformShared: canUsePlatformShared,
        channel: "whatsapp",
        planCode: rest.current_plan_code,
      });

      if (conv.channel_source === "whatsapp") {
        const quota = await checkAndConsumeMonthlyWhatsAppQuotaInTx(client, {
          restaurantId: params.restaurantId,
          kind: "ai_reply",
          monthlyCap: effectiveCap,
        });
        if (!quota.allowed) {
          throw new WhatsAppAiEngineError(
            422,
            "BUSINESS_RULE",
            `Plafond mensuel WhatsApp atteint (${quota.used}/${quota.cap}). Augmentez le plafond dans l'onglet Configuration.`,
          );
        }
      }

      const initialState = conv.channel_source === "sandbox" ? "simulated" : "queued";
      const msgIns = await client.query<MessageRow>(
        `INSERT INTO whatsapp_messages (
           restaurant_id, conversation_id, direction, sender_kind, body_text, delivery_state
         )
         VALUES ($1, $2, 'outbound', 'staff', $3, $4)
         RETURNING id, conversation_id, direction, sender_kind, body_text,
                   delivery_state, linked_reservation_id, created_at`,
        [params.restaurantId, params.conversationId, params.body.message.trim(), initialState],
      );

      // Pause automatiquement l'IA lorsqu'un membre de l'équipe prend la parole manuellement
      await client.query(
        `UPDATE whatsapp_conversations
         SET ai_paused_by_staff = true, last_message_at = now(), updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, params.conversationId],
      );

      const thread = await getWhatsAppConversationThreadInTx(
        client,
        params.restaurantId,
        params.conversationId,
        actor,
      );

      const outboundDispatch =
        conv.channel_source === "whatsapp" && (hasRestaurantByok || canUsePlatformShared)
          ? {
              messageId: msgIns.rows[0]!.id,
              toPhoneE164: conv.guest_phone_e164,
              bodyText: params.body.message.trim(),
              apiBaseUrl: hasRestaurantByok ? apiBaseUrl : platformWa!.apiBaseUrl,
              phoneNumberId: hasRestaurantByok
                ? rest.whatsapp_phone_number_id!
                : platformWa!.phoneNumberId,
              accessTokenEnc: hasRestaurantByok ? rest.whatsapp_access_token_enc! : null,
              platformAccessToken: hasRestaurantByok ? null : platformWa!.accessToken,
            }
          : null;

      return {
        ...thread,
        outboundDispatch,
      };
    },
    { userId: params.userId },
  );

  if (txOut.outboundDispatch) {
    let deliveryState: "sent" | "failed" = "failed";
    let providerMessageId: string | null = null;
    try {
      const accessToken = txOut.outboundDispatch.accessTokenEnc
        ? decryptMerchantSecret(txOut.outboundDispatch.accessTokenEnc)
        : (txOut.outboundDispatch.platformAccessToken ?? "");
      const provider = new WhatsAppCloudProvider({
        apiBaseUrl: txOut.outboundDispatch.apiBaseUrl,
        phoneNumberId: txOut.outboundDispatch.phoneNumberId,
        accessToken,
      });
      const sent = await provider.sendText({
        toPhoneE164: txOut.outboundDispatch.toPhoneE164,
        bodyText: txOut.outboundDispatch.bodyText,
      });
      if (sent.status === "sent") {
        deliveryState = "sent";
        providerMessageId = sent.providerMessageId;
      }
    } catch (err) {
      if (err instanceof WhatsAppProviderBlockedError) {
        deliveryState = "failed";
      }
    }

    await withTenantTransaction(params.pool, params.restaurantId, async (client) => {
      await client.query(
        `UPDATE whatsapp_messages
         SET delivery_state = $3,
             provider_message_id = COALESCE($4, provider_message_id)
         WHERE restaurant_id = $1 AND id = $2`,
        [
          params.restaurantId,
          txOut.outboundDispatch!.messageId,
          deliveryState,
          providerMessageId,
        ],
      );
    }).catch(() => undefined);
  }

  return {
    conversation: txOut.conversation,
    messages: txOut.messages,
  };
}

/**
 * Envoi sortant WhatsApp best-effort strictement conditionné par DEC-071 (`whatsapp_notifications_enabled = true`)
 * et par le quota mensuel du restaurant. Ne bloque jamais une transaction de réservation.
 */
export async function sendOptInWhatsAppBookingNotificationBestEffort(
  pool: Pool,
  params: {
    restaurantId: string;
    toPhoneE164: string;
    guestName: string;
    locale: "fr" | "en";
    bodyText: string;
    linkedReservationId?: string | null;
  },
): Promise<void> {
  const normalizedPhone = normalizeCrmPhoneE164(params.toPhoneE164);
  const apiBaseUrl = process.env.WHATSAPP_API_BASE_URL?.trim() ?? "";
  const platformWa = resolvePlatformWhatsAppConfigFromEnv();
  if (!normalizedPhone || (!apiBaseUrl && !platformWa)) return;

  try {
    const prep = await withTenantTransaction(pool, params.restaurantId, async (client) => {
      const ready = await hasWhatsAppAiSchemaInTx(client);
      if (!ready) return null;

      const restRes = await client.query<{
        current_plan_code: string;
        whatsapp_notifications_enabled: boolean;
        whatsapp_phone_number_id: string | null;
        whatsapp_access_token_enc: string | null;
        whatsapp_monthly_msg_cap: number;
      }>(
        `SELECT current_plan_code,
                whatsapp_notifications_enabled,
                whatsapp_phone_number_id,
                whatsapp_access_token_enc,
                whatsapp_monthly_msg_cap
         FROM restaurants
         WHERE id = $1
         LIMIT 1`,
        [params.restaurantId],
      );
      const rest = restRes.rows[0];
      if (!rest) return null;

      const policy = evaluateNotificationChannelPolicy({
        channel: "whatsapp",
        whatsappOptInPaidEnabled: Boolean(rest.whatsapp_notifications_enabled),
      });
      const planLimits = getPlatformMessagingPlanLimits(rest.current_plan_code);
      const hasRestaurantByok = Boolean(
        apiBaseUrl && rest.whatsapp_phone_number_id && rest.whatsapp_access_token_enc,
      );
      const canUsePlatformShared =
        !hasRestaurantByok &&
        platformWa !== null &&
        planLimits.whatsappPlatformMonthlyCap > 0;
      if (!policy.allowed || (!hasRestaurantByok && !canUsePlatformShared)) {
        return null;
      }

      const effectiveCap = computeEffectiveMonthlyMessagingCap({
        requestedCap: Number(rest.whatsapp_monthly_msg_cap ?? 500),
        usingPlatformShared: canUsePlatformShared,
        channel: "whatsapp",
        planCode: rest.current_plan_code,
      });

      const quota = await checkAndConsumeMonthlyWhatsAppQuotaInTx(client, {
        restaurantId: params.restaurantId,
        kind: "notification",
        monthlyCap: effectiveCap,
      });
      if (!quota.allowed) return null;

      const convRes = await client.query<{ id: string }>(
        `INSERT INTO whatsapp_conversations (
           restaurant_id, guest_phone_e164, guest_name, locale, channel_source, last_message_at, updated_at
         )
         VALUES ($1, $2, $3, $4, 'whatsapp', now(), now())
         ON CONFLICT (restaurant_id, guest_phone_e164, channel_source) DO UPDATE
           SET guest_name = COALESCE(EXCLUDED.guest_name, whatsapp_conversations.guest_name),
               last_message_at = now(),
               updated_at = now()
         RETURNING id`,
        [params.restaurantId, normalizedPhone, params.guestName.slice(0, 120), params.locale],
      );
      const convId = convRes.rows[0]!.id;

      const msgIns = await client.query<{ id: string }>(
        `INSERT INTO whatsapp_messages (
           restaurant_id, conversation_id, direction, sender_kind, body_text,
           delivery_state, linked_reservation_id
         )
         VALUES ($1, $2, 'outbound', 'system_notification', $3, 'queued', $4)
         RETURNING id`,
        [
          params.restaurantId,
          convId,
          params.bodyText.slice(0, 4096),
          params.linkedReservationId ?? null,
        ],
      );

      return {
        messageId: msgIns.rows[0]!.id,
        apiBaseUrl: hasRestaurantByok ? apiBaseUrl : platformWa!.apiBaseUrl,
        phoneNumberId: hasRestaurantByok
          ? rest.whatsapp_phone_number_id!
          : platformWa!.phoneNumberId,
        accessTokenEnc: hasRestaurantByok ? rest.whatsapp_access_token_enc! : null,
        platformAccessToken: hasRestaurantByok ? null : platformWa!.accessToken,
      };
    });

    if (!prep) return;

    const accessToken = prep.accessTokenEnc
      ? decryptMerchantSecret(prep.accessTokenEnc)
      : (prep.platformAccessToken ?? "");
    const provider = new WhatsAppCloudProvider({
      apiBaseUrl: prep.apiBaseUrl,
      phoneNumberId: prep.phoneNumberId,
      accessToken,
    });
    const sent = await provider.sendText({
      toPhoneE164: normalizedPhone,
      bodyText: params.bodyText,
    });

    await withTenantTransaction(pool, params.restaurantId, async (client) => {
      await client.query(
        `UPDATE whatsapp_messages
         SET delivery_state = $3,
             provider_message_id = $4
         WHERE restaurant_id = $1 AND id = $2`,
        [
          params.restaurantId,
          prep.messageId,
          sent.status === "sent" ? "sent" : "failed",
          sent.providerMessageId,
        ],
      );
    });
  } catch {
    // Non-bloquant par conception (DEC-071 : e-mail reste le canal primaire garanti par outbox).
  }
}

export { computeRequiredDepositAmountXof };
