import "server-only";
import { randomUUID } from "node:crypto";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { getActiveEmailProvider } from "@/lib/email-provider";
import {
  decryptMerchantSecret,
  encryptMerchantSecret,
} from "@/lib/merchant-secret-crypto";
import {
  computeEffectiveMonthlyMessagingCap,
  deriveRestaurantSmsSenderId,
  getPlatformMessagingPlanLimits,
  isWhiteLabelGuestMessagingEnabled,
  normalizePlanCode,
} from "@/lib/platform-messaging-quota";
import { actorHasPermission, type TenantActor } from "@/lib/rbac";
import {
  checkAndConsumeMonthlyWhatsAppQuotaInTx,
  hasWhatsAppAiSchemaInTx,
  resolvePlatformWhatsAppConfigFromEnv,
} from "@/lib/whatsapp-ai-engine";
import type {
  CampaignAudiencePreviewDto,
  CampaignSegmentFilterDto,
  CreateAndSendCampaignBody,
  CrmCampaignItemDto,
  PutSmsSettingsBody,
  SmsActiveTransportDto,
  SmsSettingsData,
} from "@ros/contracts";
import { withTenantTransaction, type Pool, type PoolClient } from "@ros/db";
import {
  evaluateNotificationChannelPolicy,
  maskEmailForDisplay,
  maskPhoneForDisplay,
} from "@ros/domain";
import {
  BrevoSmsProvider,
  HttpByokSmsProvider,
  LocalSmsSimulator,
  WhatsAppCloudProvider,
  type SmsProviderPort,
} from "@ros/providers";

export class CampaignsSmsEngineError extends Error {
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
    code: CampaignsSmsEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "CampaignsSmsEngineError";
    this.status = status;
    this.code = code;
  }
}

const CLEAR_SECRET_SENTINEL = "__CLEAR__";
const sharedSmsSimulator = new LocalSmsSimulator();

export interface PlatformSmsConfig {
  kind: "brevo" | "http_byok";
  apiUrl: string;
  apiKey: string;
  senderId: string | null;
}

/**
 * Fallback plateforme centralisé SMS (optionnel, 0 clé requise côté restaurant).
 * - Mode Brevo SMS (`PLATFORM_SMS_PROVIDER=brevo`) : réutilise directement `BREVO_API_BASE_URL` + `BREVO_API_KEY`.
 * - Mode HTTP générique : utilise `PLATFORM_SMS_API_URL` + `PLATFORM_SMS_API_KEY`.
 */
export function resolvePlatformSmsConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): PlatformSmsConfig | null {
  const senderId =
    env.PLATFORM_SMS_SENDER_ID?.trim().replace(/[^A-Za-z0-9 ]/g, "").slice(0, 11) || null;
  const providerMode = env.PLATFORM_SMS_PROVIDER?.trim().toLowerCase() ?? "";

  if (providerMode === "brevo") {
    const brevoBase = env.BREVO_API_BASE_URL?.trim() ?? "";
    const brevoKey = env.BREVO_API_KEY?.trim() ?? "";
    if (!brevoBase || !brevoKey) return null;
    return {
      kind: "brevo",
      apiUrl: brevoBase,
      apiKey: brevoKey,
      senderId: senderId ?? "DJIDEDI",
    };
  }

  const apiUrl = env.PLATFORM_SMS_API_URL?.trim() ?? "";
  const apiKey = env.PLATFORM_SMS_API_KEY?.trim() ?? "";
  if (!apiUrl || !apiKey) return null;
  return { kind: "http_byok", apiUrl, apiKey, senderId };
}

export function resolveEffectiveSmsTransport(
  row: {
    sms_provider: string;
    sms_api_url: string | null;
    sms_api_key_enc: string | null;
    current_plan_code?: string | null;
  },
  env: Record<string, string | undefined> = process.env,
): SmsActiveTransportDto {
  if (row.sms_provider === "http_byok" && row.sms_api_url && row.sms_api_key_enc) {
    return "restaurant_byok";
  }
  const limits = getPlatformMessagingPlanLimits(row.current_plan_code);
  if (resolvePlatformSmsConfigFromEnv(env) !== null && limits.smsPlatformMonthlyCap > 0) {
    return "platform_shared";
  }
  return "simulator";
}

function computeMonthKey(nowUtc: Date = new Date()): string {
  return nowUtc.toISOString().slice(0, 7);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildCampaignEmailHtml(params: {
  restaurantName: string;
  subject: string;
  bodyText: string;
  ctaUrl: string | null;
  whiteLabel: boolean;
}): string {
  const paragraphs = escapeHtml(params.bodyText)
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map(
      (line) =>
        `<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#222226;">${line}</p>`,
    )
    .join("");
  const ctaHtml = params.ctaUrl
    ? `<div style="margin:24px 0 8px;">
         <a href="${escapeHtml(params.ctaUrl)}" style="display:inline-block;background:#181818;color:#FFA33A;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:11px;">
           Réserver maintenant →
         </a>
       </div>`
    : "";
  const footerText = params.whiteLabel
    ? `Vous recevez ce message suite à votre visite ou réservation chez ${escapeHtml(params.restaurantName)}.`
    : `Vous recevez ce message suite à votre visite ou réservation chez ${escapeHtml(params.restaurantName)} · Propulsé par DJI'DÈDI.`;

  return `<!doctype html>
<html lang="fr">
<body style="margin:0;padding:24px;background:#F7F7F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E8E8EB;border-radius:15px;overflow:hidden;">
    <div style="background:#0F0F10;padding:20px 24px;color:#FFFFFF;">
      <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#FFA33A;">
        ${escapeHtml(params.restaurantName)}
      </div>
      <h1 style="margin:6px 0 0;font-size:20px;line-height:1.3;color:#FFFFFF;">
        ${escapeHtml(params.subject)}
      </h1>
    </div>
    <div style="padding:24px;">
      ${paragraphs}
      ${ctaHtml}
    </div>
    <div style="padding:14px 24px;background:#F7F7F8;border-top:1px solid #E8E8EB;font-size:11px;color:#5E5E66;">
      ${footerText}
    </div>
  </div>
</body>
</html>`;
}

export function canReadCampaignsAndSms(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "customer:read") ||
    actorHasPermission(actor, "dashboard:read")
  );
}

export function canManageCampaignsAndSms(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "customer:write") ||
    actorHasPermission(actor, "schedule:write")
  );
}

export async function hasVague5CampaignsSmsSchemaInTx(
  client: PoolClient,
): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT (
       to_regclass('public.crm_campaigns') IS NOT NULL
       AND to_regclass('public.crm_campaign_deliveries') IS NOT NULL
       AND to_regclass('public.sms_usage_monthly') IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM pg_attribute
         WHERE attrelid = to_regclass('public.restaurants')
           AND attname = 'sms_enabled'
           AND NOT attisdropped
       )
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

export async function checkAndConsumeMonthlySmsQuotaInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    monthlyCap: number;
    nowUtc?: Date | undefined;
  },
): Promise<{ allowed: boolean; used: number; cap: number; monthKey: string }> {
  const cap = Math.max(0, Math.round(params.monthlyCap));
  const monthKey = computeMonthKey(params.nowUtc);
  if (cap <= 0) {
    return { allowed: false, used: 0, cap: 0, monthKey };
  }

  const upd = await client.query<{ outbound_count: number }>(
    `INSERT INTO sms_usage_monthly (restaurant_id, month_key, outbound_count, updated_at)
     VALUES ($1, $2, 1, now())
     ON CONFLICT (restaurant_id, month_key) DO UPDATE
       SET outbound_count = sms_usage_monthly.outbound_count + 1,
           updated_at = now()
     WHERE sms_usage_monthly.outbound_count < $3
     RETURNING outbound_count`,
    [params.restaurantId, monthKey, cap],
  );
  if (upd.rows[0]) {
    return {
      allowed: true,
      used: Number(upd.rows[0].outbound_count),
      cap,
      monthKey,
    };
  }

  const cur = await client.query<{ outbound_count: number }>(
    `SELECT outbound_count FROM sms_usage_monthly WHERE restaurant_id = $1 AND month_key = $2 LIMIT 1`,
    [params.restaurantId, monthKey],
  );
  return {
    allowed: false,
    used: Number(cur.rows[0]?.outbound_count ?? cap),
    cap,
    monthKey,
  };
}

export async function getSmsSettingsInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
): Promise<SmsSettingsData> {
  if (!canReadCampaignsAndSms(actor)) {
    throw new CampaignsSmsEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const migrationReady = await hasVague5CampaignsSmsSchemaInTx(client);
  const monthKey = computeMonthKey();
  const platformSmsAvailable = resolvePlatformSmsConfigFromEnv() !== null;

  if (!migrationReady) {
    return {
      restaurantId,
      smsEnabled: false,
      smsProvider: "simulator",
      smsSenderId: null,
      smsApiUrl: null,
      hasSmsApiKey: false,
      smsMonthlyCap: 300,
      usageThisMonth: { monthKey, outboundCount: 0 },
      platformSmsAvailable,
      activeTransport: platformSmsAvailable ? "platform_shared" : "simulator",
      migrationReady: false,
    };
  }

  const res = await client.query<{
    current_plan_code: string;
    sms_enabled: boolean;
    sms_provider: "simulator" | "http_byok";
    sms_sender_id: string | null;
    sms_api_url: string | null;
    sms_api_key_enc: string | null;
    sms_monthly_cap: number;
  }>(
    `SELECT current_plan_code, sms_enabled, sms_provider, sms_sender_id, sms_api_url, sms_api_key_enc, sms_monthly_cap
     FROM restaurants
     WHERE id = $1
     LIMIT 1`,
    [restaurantId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new CampaignsSmsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const usageRes = await client.query<{ outbound_count: number }>(
    `SELECT outbound_count
     FROM sms_usage_monthly
     WHERE restaurant_id = $1 AND month_key = $2
     LIMIT 1`,
    [restaurantId, monthKey],
  );

  const planCode = normalizePlanCode(row.current_plan_code);
  const planLimits = getPlatformMessagingPlanLimits(planCode);
  const activeTransport = resolveEffectiveSmsTransport(row);
  const configuredCap = Number(row.sms_monthly_cap ?? 300);
  const effectiveMonthlyCap = computeEffectiveMonthlyMessagingCap({
    requestedCap: configuredCap,
    usingPlatformShared: activeTransport === "platform_shared",
    channel: "sms",
    planCode,
  });

  return {
    restaurantId,
    smsEnabled: Boolean(row.sms_enabled),
    smsProvider: row.sms_provider === "http_byok" ? "http_byok" : "simulator",
    smsSenderId: row.sms_sender_id,
    smsApiUrl: row.sms_api_url,
    hasSmsApiKey: Boolean(row.sms_api_key_enc),
    smsMonthlyCap: configuredCap,
    usageThisMonth: {
      monthKey,
      outboundCount: Number(usageRes.rows[0]?.outbound_count ?? 0),
    },
    platformSmsAvailable: platformSmsAvailable && planLimits.smsPlatformMonthlyCap > 0,
    activeTransport,
    currentPlanCode: planCode,
    platformSmsPlanCap: planLimits.smsPlatformMonthlyCap,
    effectiveMonthlyCap,
    migrationReady: true,
  };
}

export async function updateSmsSettingsInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: PutSmsSettingsBody,
): Promise<SmsSettingsData> {
  if (!canManageCampaignsAndSms(actor)) {
    throw new CampaignsSmsEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  if (!(await hasVague5CampaignsSmsSchemaInTx(client))) {
    throw new CampaignsSmsEngineError(
      409,
      "BUSINESS_RULE",
      "La migration SQL 0023 (Vague 5) doit être appliquée.",
    );
  }

  const curRes = await client.query<{ sms_api_key_enc: string | null }>(
    `SELECT sms_api_key_enc FROM restaurants WHERE id = $1 FOR UPDATE`,
    [restaurantId],
  );
  const cur = curRes.rows[0];
  if (!cur) {
    throw new CampaignsSmsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  let nextKeyEnc = cur.sms_api_key_enc;
  if (body.smsApiKey === CLEAR_SECRET_SENTINEL) {
    nextKeyEnc = null;
  } else if (body.smsApiKey && body.smsApiKey.trim().length > 0) {
    nextKeyEnc = encryptMerchantSecret(body.smsApiKey.trim());
  }

  const cleanSender = body.smsSenderId?.trim()
    ? body.smsSenderId.trim().replace(/[^A-Za-z0-9 ]/g, "").slice(0, 11)
    : null;
  const cleanUrl = body.smsApiUrl?.trim() ? body.smsApiUrl.trim() : null;

  if (body.smsProvider === "http_byok" && body.smsEnabled && (!cleanUrl || !nextKeyEnc)) {
    throw new CampaignsSmsEngineError(
      400,
      "INVALID_INPUT",
      "Fournissez l'URL d'API SMS et la clé API pour activer le mode passerelle HTTP BYOK.",
    );
  }

  await client.query(
    `UPDATE restaurants
     SET sms_enabled = $2,
         sms_provider = $3,
         sms_sender_id = $4,
         sms_api_url = $5,
         sms_api_key_enc = $6,
         sms_monthly_cap = $7,
         updated_at = now()
     WHERE id = $1`,
    [
      restaurantId,
      body.smsEnabled,
      body.smsProvider,
      cleanSender,
      cleanUrl,
      nextKeyEnc,
      body.smsMonthlyCap,
    ],
  );

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId,
    actorUserId: actor.userId,
    actorKind: actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "sensitive_settings",
    action: "sms_settings_updated",
    objectKind: "restaurant",
    objectId: restaurantId,
    diff: {
      smsEnabled: body.smsEnabled,
      smsProvider: body.smsProvider,
      smsMonthlyCap: body.smsMonthlyCap,
    },
  });

  return getSmsSettingsInTx(client, restaurantId, actor);
}

interface AudienceCustomerRow {
  id: string;
  name: string;
  email_normalized: string | null;
  phone_e164: string | null;
  tags: string[] | null;
  last_visit_at: Date | null;
  created_at: Date;
}

async function loadAllAudienceCustomersInTx(
  client: PoolClient,
  restaurantId: string,
): Promise<AudienceCustomerRow[]> {
  const hasTagsRes = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_attribute
       WHERE attrelid = to_regclass('public.customers')
         AND attname = 'tags'
         AND NOT attisdropped
     ) AS ok`,
  );
  const hasTags = Boolean(hasTagsRes.rows[0]?.ok);

  const res = await client.query<AudienceCustomerRow>(
    hasTags
      ? `SELECT c.id, c.name, c.email_normalized, c.phone_e164, c.tags, c.created_at,
                (
                  SELECT MAX(r.service_start)
                  FROM reservations r
                  WHERE r.restaurant_id = c.restaurant_id
                    AND r.customer_id = c.id
                    AND r.state IN ('completed', 'seated', 'checked_in')
                ) AS last_visit_at
         FROM customers c
         WHERE c.restaurant_id = $1
         ORDER BY c.created_at DESC
         LIMIT 1000`
      : `SELECT c.id, c.name, c.email_normalized, c.phone_e164,
                ARRAY[]::text[] AS tags, c.created_at,
                (
                  SELECT MAX(r.service_start)
                  FROM reservations r
                  WHERE r.restaurant_id = c.restaurant_id
                    AND r.customer_id = c.id
                    AND r.state IN ('completed', 'seated', 'checked_in')
                ) AS last_visit_at
         FROM customers c
         WHERE c.restaurant_id = $1
         ORDER BY c.created_at DESC
         LIMIT 1000`,
    [restaurantId],
  );
  return res.rows;
}

function matchesSegment(
  customer: AudienceCustomerRow,
  segment: CampaignSegmentFilterDto,
  nowMs: number,
): boolean {
  if (segment === "all") return true;
  const tags = Array.isArray(customer.tags) ? customer.tags : [];
  if (segment === "inactive_60d") {
    const sixtyDaysMs = 60 * 86_400_000;
    const refDate = customer.last_visit_at
      ? new Date(customer.last_visit_at).getTime()
      : new Date(customer.created_at).getTime();
    return nowMs - refDate >= sixtyDaysMs;
  }
  return tags.includes(segment);
}

export async function getCampaignsOverviewInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
): Promise<{
  migrationReady: boolean;
  restaurantSlug: string;
  restaurantName: string;
  permissions: { canManage: boolean };
  smsSettings: SmsSettingsData;
  audiences: CampaignAudiencePreviewDto[];
  campaigns: CrmCampaignItemDto[];
}> {
  if (!canReadCampaignsAndSms(actor)) {
    throw new CampaignsSmsEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const restRes = await client.query<{ name: string; slug: string }>(
    `SELECT name, slug FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new CampaignsSmsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const smsSettings = await getSmsSettingsInTx(client, restaurantId, actor);
  const allCustomers = await loadAllAudienceCustomersInTx(client, restaurantId);
  const nowMs = Date.now();

  const segments: CampaignSegmentFilterDto[] = [
    "all",
    "vip",
    "regular",
    "anniversary",
    "corporate",
    "inactive_60d",
  ];
  const audiences: CampaignAudiencePreviewDto[] = segments.map((seg) => {
    const matched = allCustomers.filter((c) => matchesSegment(c, seg, nowMs));
    return {
      segment: seg,
      totalCustomers: matched.length,
      reachableEmail: matched.filter((c) => Boolean(c.email_normalized)).length,
      reachablePhone: matched.filter((c) => Boolean(c.phone_e164)).length,
    };
  });

  if (!smsSettings.migrationReady) {
    return {
      migrationReady: false,
      restaurantSlug: rest.slug,
      restaurantName: rest.name,
      permissions: { canManage: canManageCampaignsAndSms(actor) },
      smsSettings,
      audiences,
      campaigns: [],
    };
  }

  const campRes = await client.query<{
    id: string;
    name: string;
    channel: "email" | "sms" | "whatsapp";
    segment_filter: CampaignSegmentFilterDto;
    subject: string | null;
    body_text: string;
    cta_url: string | null;
    state: "draft" | "sending" | "completed" | "failed";
    targeted_count: number;
    sent_count: number;
    failed_count: number;
    sent_at: Date | null;
    created_at: Date;
  }>(
    `SELECT id, name, channel, segment_filter, subject, body_text, cta_url,
            state, targeted_count, sent_count, failed_count, sent_at, created_at
     FROM crm_campaigns
     WHERE restaurant_id = $1
     ORDER BY created_at DESC
     LIMIT 50`,
    [restaurantId],
  );

  const campaigns: CrmCampaignItemDto[] = campRes.rows.map((c) => ({
    id: c.id,
    name: c.name,
    channel: c.channel,
    segmentFilter: c.segment_filter,
    subject: c.subject,
    bodyText: c.body_text,
    ctaUrl: c.cta_url,
    state: c.state,
    targetedCount: Number(c.targeted_count),
    sentCount: Number(c.sent_count),
    failedCount: Number(c.failed_count),
    sentAt: c.sent_at ? new Date(c.sent_at).toISOString() : null,
    createdAt: new Date(c.created_at).toISOString(),
  }));

  return {
    migrationReady: true,
    restaurantSlug: rest.slug,
    restaurantName: rest.name,
    permissions: { canManage: canManageCampaignsAndSms(actor) },
    smsSettings,
    audiences,
    campaigns,
  };
}

function buildSmsProviderFromRow(
  row: {
    name?: string | null;
    current_plan_code?: string | null;
    sms_provider: string;
    sms_sender_id: string | null;
    sms_api_url: string | null;
    sms_api_key_enc: string | null;
  },
  env: Record<string, string | undefined> = process.env,
): {
  provider: SmsProviderPort;
  effectiveSenderId: string | null;
  transport: SmsActiveTransportDto;
} {
  const whiteLabel = isWhiteLabelGuestMessagingEnabled(row.current_plan_code);
  const resolvedRestaurantSender =
    row.sms_sender_id?.trim() ||
    (whiteLabel ? deriveRestaurantSmsSenderId(row.name) : null);

  if (row.sms_provider === "http_byok" && row.sms_api_url && row.sms_api_key_enc) {
    const apiKey = decryptMerchantSecret(row.sms_api_key_enc);
    if (apiKey) {
      return {
        provider: new HttpByokSmsProvider({
          apiUrl: row.sms_api_url,
          apiKey,
          defaultSenderId: resolvedRestaurantSender,
          allowInsecureHttp: env.APP_ENV === "local",
        }),
        effectiveSenderId: resolvedRestaurantSender,
        transport: "restaurant_byok",
      };
    }
  }
  const platform = resolvePlatformSmsConfigFromEnv(env);
  const planLimits = getPlatformMessagingPlanLimits(row.current_plan_code);
  if (platform && planLimits.smsPlatformMonthlyCap > 0) {
    // Pro & Premium : marque blanche 100 % au nom du restaurant (jamais DJIDEDI)
    const sender = resolvedRestaurantSender || platform.senderId;
    return {
      provider:
        platform.kind === "brevo"
          ? new BrevoSmsProvider({
              apiBaseUrl: platform.apiUrl,
              apiKey: platform.apiKey,
              defaultSenderId: sender,
              allowInsecureHttp: env.APP_ENV === "local",
            })
          : new HttpByokSmsProvider({
              apiUrl: platform.apiUrl,
              apiKey: platform.apiKey,
              defaultSenderId: sender,
              allowInsecureHttp: env.APP_ENV === "local",
            }),
      effectiveSenderId: sender,
      transport: "platform_shared",
    };
  }
  return {
    provider: sharedSmsSimulator,
    effectiveSenderId: resolvedRestaurantSender,
    transport: "simulator",
  };
}

export async function sendTestSmsForRestaurant(
  pool: Pool,
  params: {
    restaurantId: string;
    userId: string;
    toPhoneE164: string;
  },
): Promise<{ status: "sent" | "simulated" | "failed"; providerRef?: string | undefined }> {
  const prep = await withTenantTransaction(
    pool,
    params.restaurantId,
    async (client) => {
      const actor = await (await import("@/lib/rbac")).resolveTenantActor(
        client,
        params.restaurantId,
        params.userId,
      );
      if (!actor || !canManageCampaignsAndSms(actor)) {
        throw new CampaignsSmsEngineError(403, "FORBIDDEN", "Droits insuffisants.");
      }
      if (!(await hasVague5CampaignsSmsSchemaInTx(client))) {
        throw new CampaignsSmsEngineError(
          409,
          "BUSINESS_RULE",
          "Migration SQL 0023 requise.",
        );
      }

      const rRes = await client.query<{
        name: string;
        slug: string;
        current_plan_code: string;
        sms_provider: string;
        sms_sender_id: string | null;
        sms_api_url: string | null;
        sms_api_key_enc: string | null;
        sms_monthly_cap: number;
      }>(
        `SELECT name, slug, current_plan_code, sms_provider, sms_sender_id, sms_api_url, sms_api_key_enc, sms_monthly_cap
         FROM restaurants WHERE id = $1 LIMIT 1`,
        [params.restaurantId],
      );
      const rest = rRes.rows[0];
      if (!rest) {
        throw new CampaignsSmsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
      }

      const activeTransport = resolveEffectiveSmsTransport(rest);
      const effectiveCap = computeEffectiveMonthlyMessagingCap({
        requestedCap: Number(rest.sms_monthly_cap ?? 300),
        usingPlatformShared: activeTransport === "platform_shared",
        channel: "sms",
        planCode: rest.current_plan_code,
      });

      const quota = await checkAndConsumeMonthlySmsQuotaInTx(client, {
        restaurantId: params.restaurantId,
        monthlyCap: effectiveCap,
      });
      if (!quota.allowed) {
        throw new CampaignsSmsEngineError(
          409,
          "BUSINESS_RULE",
          `Plafond mensuel SMS atteint (${quota.used}/${quota.cap}).`,
        );
      }

      return rest;
    },
    { userId: params.userId },
  );

  const { provider, effectiveSenderId } = buildSmsProviderFromRow(prep);
  const whiteLabel = isWhiteLabelGuestMessagingEnabled(prep.current_plan_code);
  return provider.sendSms({
    idempotencyKey: `sms-test-${randomUUID()}`,
    toPhoneE164: params.toPhoneE164,
    senderId: effectiveSenderId,
    textBody: whiteLabel
      ? `[${prep.name}] Test SMS réussi — Vos rappels et campagnes SMS sont prêts.`
      : `[${prep.name}] Test SMS DJI'DÈDI réussi — Vos rappels et campagnes SMS sont prêts.`,
  });
}

export async function createAndDispatchCrmCampaign(
  pool: Pool,
  params: {
    restaurantId: string;
    userId: string;
    body: CreateAndSendCampaignBody;
  },
): Promise<CrmCampaignItemDto> {
  // 1. Prépare la campagne et la liste des destinataires sous RLS
  const prep = await withTenantTransaction(
    pool,
    params.restaurantId,
    async (client) => {
      const { resolveTenantActor } = await import("@/lib/rbac");
      const actor = await resolveTenantActor(client, params.restaurantId, params.userId);
      if (!actor || !canManageCampaignsAndSms(actor)) {
        throw new CampaignsSmsEngineError(
          403,
          "FORBIDDEN",
          "Permission customer:write requise pour diffuser une campagne.",
        );
      }
      if (!(await hasVague5CampaignsSmsSchemaInTx(client))) {
        throw new CampaignsSmsEngineError(
          409,
          "BUSINESS_RULE",
          "La migration SQL 0023 (Vague 5) doit être appliquée.",
        );
      }

      const hasWa = await hasWhatsAppAiSchemaInTx(client);
      const restRes = await client.query<{
        name: string;
        slug: string;
        current_plan_code: string;
        sms_enabled: boolean;
        sms_provider: string;
        sms_sender_id: string | null;
        sms_api_url: string | null;
        sms_api_key_enc: string | null;
        sms_monthly_cap: number;
        whatsapp_notifications_enabled?: boolean;
        whatsapp_phone_number_id?: string | null;
        whatsapp_access_token_enc?: string | null;
        whatsapp_monthly_msg_cap?: number;
      }>(
        hasWa
          ? `SELECT name, slug, current_plan_code,
                    sms_enabled, sms_provider, sms_sender_id, sms_api_url, sms_api_key_enc, sms_monthly_cap,
                    whatsapp_notifications_enabled, whatsapp_phone_number_id, whatsapp_access_token_enc, whatsapp_monthly_msg_cap
             FROM restaurants WHERE id = $1 LIMIT 1`
          : `SELECT name, slug, current_plan_code,
                    sms_enabled, sms_provider, sms_sender_id, sms_api_url, sms_api_key_enc, sms_monthly_cap
             FROM restaurants WHERE id = $1 LIMIT 1`,
        [params.restaurantId],
      );
      const rest = restRes.rows[0];
      if (!rest) {
        throw new CampaignsSmsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
      }

      const allCustomers = await loadAllAudienceCustomersInTx(client, params.restaurantId);
      const nowMs = Date.now();
      const filtered = allCustomers.filter((c) =>
        matchesSegment(c, params.body.segmentFilter, nowMs),
      );
      const reachable = filtered
        .filter((c) =>
          params.body.channel === "email"
            ? Boolean(c.email_normalized)
            : Boolean(c.phone_e164),
        )
        .slice(0, 250);

      const cleanSubject =
        params.body.subject?.trim() || `${rest.name} — ${params.body.name.trim()}`;
      const cleanCta = params.body.ctaUrl?.trim() || null;

      const campIns = await client.query<{ id: string; created_at: Date }>(
        `INSERT INTO crm_campaigns (
           restaurant_id, name, channel, segment_filter, subject, body_text,
           cta_url, state, targeted_count, created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'sending', $8, $9)
         RETURNING id, created_at`,
        [
          params.restaurantId,
          params.body.name.trim(),
          params.body.channel,
          params.body.segmentFilter,
          params.body.channel === "email" ? cleanSubject : null,
          params.body.bodyText.trim(),
          cleanCta,
          reachable.length,
          params.userId,
        ],
      );

      await recordAuditEventNonBlockingInTx(client, {
        restaurantId: params.restaurantId,
        actorUserId: params.userId,
        actorKind: actor.isPrimaryOwner ? "owner" : "staff",
        eventFamily: "crm",
        action: "crm_campaign_dispatched",
        objectKind: "crm_campaign",
        objectId: campIns.rows[0]!.id,
        diff: {
          channel: params.body.channel,
          segment: params.body.segmentFilter,
          targetedCount: reachable.length,
        },
      });

      return {
        campaignId: campIns.rows[0]!.id,
        createdAtIso: new Date(campIns.rows[0]!.created_at).toISOString(),
        rest,
        hasWa,
        cleanSubject,
        cleanCta,
        reachable,
      };
    },
    { userId: params.userId },
  );

  // 2. Diffusion canal par destinataire (hors transaction longue pour ne jamais bloquer PostgreSQL)
  const deliveries: Array<{
    customerId: string;
    recipientMasked: string;
    deliveryState: "sent" | "simulated" | "skipped_quota" | "failed";
    providerRef: string | null;
  }> = [];

  const fullTextWithCta = prep.cleanCta
    ? `${params.body.bodyText.trim()}\n\n${prep.cleanCta}`
    : params.body.bodyText.trim();

  if (params.body.channel === "email") {
    let emailProvider;
    try {
      emailProvider = getActiveEmailProvider();
    } catch {
      throw new CampaignsSmsEngineError(
        503,
        "PROVIDER_UNAVAILABLE",
        "Fournisseur e-mail Brevo non configuré sur cet environnement serveur (vérifiez BREVO_API_KEY et BREVO_API_BASE_URL).",
      );
    }
    const htmlBody = buildCampaignEmailHtml({
      restaurantName: prep.rest.name,
      subject: prep.cleanSubject,
      bodyText: params.body.bodyText.trim(),
      ctaUrl: prep.cleanCta,
      whiteLabel: isWhiteLabelGuestMessagingEnabled(prep.rest.current_plan_code),
    });

    for (const c of prep.reachable) {
      if (!c.email_normalized) continue;
      const personalizedText = fullTextWithCta.replace(/\{nom\}|\{name\}/gi, c.name);
      const res = await emailProvider.send({
        idempotencyKey: `camp-${prep.campaignId}-${c.id}`,
        to: c.email_normalized,
        subject: prep.cleanSubject,
        textBody: personalizedText,
        htmlBody,
      });
      deliveries.push({
        customerId: c.id,
        recipientMasked: maskEmailForDisplay(c.email_normalized) ?? "***",
        deliveryState: res.status === "accepted" ? "sent" : "failed",
        providerRef: res.providerRef ?? null,
      });
    }
  } else if (params.body.channel === "sms") {
    const {
      provider: smsProvider,
      effectiveSenderId,
      transport: smsTransport,
    } = buildSmsProviderFromRow(prep.rest);
    const effectiveSmsCap = computeEffectiveMonthlyMessagingCap({
      requestedCap: Number(prep.rest.sms_monthly_cap ?? 300),
      usingPlatformShared: smsTransport === "platform_shared",
      channel: "sms",
      planCode: prep.rest.current_plan_code,
    });
    for (const c of prep.reachable) {
      if (!c.phone_e164) continue;
      const quota = await withTenantTransaction(pool, params.restaurantId, (client) =>
        checkAndConsumeMonthlySmsQuotaInTx(client, {
          restaurantId: params.restaurantId,
          monthlyCap: effectiveSmsCap,
        }),
      );
      if (!quota.allowed) {
        deliveries.push({
          customerId: c.id,
          recipientMasked: maskPhoneForDisplay(c.phone_e164) ?? "***",
          deliveryState: "skipped_quota",
          providerRef: null,
        });
        continue;
      }
      const personalized = `[${prep.rest.name}] ${fullTextWithCta.replace(
        /\{nom\}|\{name\}/gi,
        c.name,
      )}`;
      const res = await smsProvider.sendSms({
        idempotencyKey: `camp-sms-${prep.campaignId}-${c.id}`,
        toPhoneE164: c.phone_e164,
        senderId: effectiveSenderId,
        textBody: personalized,
      });
      deliveries.push({
        customerId: c.id,
        recipientMasked: maskPhoneForDisplay(c.phone_e164) ?? "***",
        deliveryState:
          res.status === "sent"
            ? "sent"
            : res.status === "simulated"
              ? "simulated"
              : "failed",
        providerRef: res.providerRef ?? null,
      });
    }
  } else {
    // Canal WhatsApp : BYOK restaurant prioritaire, sinon fallback plateforme centralisé DJI'DÈDI, sinon simulateur.
    // Le lancement explicite d'une campagne par le staff vaut opt-in pour cette diffusion.
    const waPolicy = evaluateNotificationChannelPolicy({
      channel: "whatsapp",
      whatsappOptInPaidEnabled: Boolean(prep.rest.whatsapp_notifications_enabled),
    });
    const waApiBase = process.env.WHATSAPP_API_BASE_URL?.trim() ?? "";
    const waToken = prep.rest.whatsapp_access_token_enc
      ? decryptMerchantSecret(prep.rest.whatsapp_access_token_enc)
      : null;
    const platformWa = resolvePlatformWhatsAppConfigFromEnv();
    const waPlanLimits = getPlatformMessagingPlanLimits(prep.rest.current_plan_code);
    const hasRestaurantByokWa = Boolean(
      waPolicy.allowed &&
        waApiBase &&
        prep.rest.whatsapp_phone_number_id &&
        waToken,
    );
    const usingPlatformSharedWa =
      !hasRestaurantByokWa &&
      platformWa !== null &&
      waPlanLimits.whatsappPlatformMonthlyCap > 0;
    const liveWaProvider = hasRestaurantByokWa
      ? new WhatsAppCloudProvider({
          apiBaseUrl: waApiBase,
          phoneNumberId: prep.rest.whatsapp_phone_number_id!,
          accessToken: waToken!,
          allowInsecureHttp: process.env.APP_ENV === "local",
        })
      : usingPlatformSharedWa
        ? new WhatsAppCloudProvider({
            apiBaseUrl: platformWa!.apiBaseUrl,
            phoneNumberId: platformWa!.phoneNumberId,
            accessToken: platformWa!.accessToken,
            allowInsecureHttp: process.env.APP_ENV === "local",
          })
        : null;
    const effectiveWaCap = computeEffectiveMonthlyMessagingCap({
      requestedCap: Number(prep.rest.whatsapp_monthly_msg_cap ?? 500),
      usingPlatformShared: usingPlatformSharedWa,
      channel: "whatsapp",
      planCode: prep.rest.current_plan_code,
    });

    for (const c of prep.reachable) {
      if (!c.phone_e164) continue;
      if (prep.hasWa) {
        const quota = await withTenantTransaction(pool, params.restaurantId, (client) =>
          checkAndConsumeMonthlyWhatsAppQuotaInTx(client, {
            restaurantId: params.restaurantId,
            kind: "notification",
            monthlyCap: effectiveWaCap,
          }),
        );
        if (!quota.allowed) {
          deliveries.push({
            customerId: c.id,
            recipientMasked: maskPhoneForDisplay(c.phone_e164) ?? "***",
            deliveryState: "skipped_quota",
            providerRef: null,
          });
          continue;
        }
      }

      const personalized = `*${prep.rest.name}*\n${fullTextWithCta.replace(
        /\{nom\}|\{name\}/gi,
        c.name,
      )}`;
      if (liveWaProvider) {
        const sent = await liveWaProvider.sendText({
          toPhoneE164: c.phone_e164,
          bodyText: personalized,
          idempotencyKey: `camp-wa-${prep.campaignId}-${c.id}`,
        });
        deliveries.push({
          customerId: c.id,
          recipientMasked: maskPhoneForDisplay(c.phone_e164) ?? "***",
          deliveryState: sent.status === "sent" ? "sent" : "failed",
          providerRef: sent.providerMessageId ?? null,
        });
      } else {
        deliveries.push({
          customerId: c.id,
          recipientMasked: maskPhoneForDisplay(c.phone_e164) ?? "***",
          deliveryState: "simulated",
          providerRef: `sim-wa-${randomUUID()}`,
        });
      }
    }
  }

  // 3. Enregistrement final des statuts d'envoi
  return withTenantTransaction(
    pool,
    params.restaurantId,
    async (client) => {
      let sentCount = 0;
      let failedCount = 0;
      for (const d of deliveries) {
        if (d.deliveryState === "sent" || d.deliveryState === "simulated") {
          sentCount += 1;
        } else {
          failedCount += 1;
        }
        await client.query(
          `INSERT INTO crm_campaign_deliveries (
             restaurant_id, campaign_id, customer_id, channel,
             recipient_masked, delivery_state, provider_ref
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            params.restaurantId,
            prep.campaignId,
            d.customerId,
            params.body.channel,
            d.recipientMasked,
            d.deliveryState,
            d.providerRef,
          ],
        );
      }

      const nowIso = new Date().toISOString();
      await client.query(
        `UPDATE crm_campaigns
         SET state = 'completed',
             sent_count = $3,
             failed_count = $4,
             sent_at = $5::timestamptz,
             updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, prep.campaignId, sentCount, failedCount, nowIso],
      );

      return {
        id: prep.campaignId,
        name: params.body.name.trim(),
        channel: params.body.channel,
        segmentFilter: params.body.segmentFilter,
        subject: params.body.channel === "email" ? prep.cleanSubject : null,
        bodyText: params.body.bodyText.trim(),
        ctaUrl: prep.cleanCta,
        state: "completed",
        targetedCount: prep.reachable.length,
        sentCount,
        failedCount,
        sentAt: nowIso,
        createdAt: prep.createdAtIso,
      };
    },
    { userId: params.userId },
  );
}

/**
 * Envoi SMS transactionnel best-effort lors d'une réservation, d'un billet d'événement ou d'un Day-Pass
 * lorsque l'établissement a activé `sms_enabled = true` et dispose de quota mensuel.
 * Ne bloque jamais une réservation client.
 */
export async function sendOptInSmsBookingNotificationBestEffort(
  pool: Pool,
  params: {
    restaurantId: string;
    toPhoneE164: string;
    bodyText: string;
  },
): Promise<void> {
  const cleanPhone = params.toPhoneE164.trim().replace(/[\s().-]+/g, "");
  if (!/^\+[1-9][0-9]{6,15}$/.test(cleanPhone)) return;

  try {
    const prep = await withTenantTransaction(pool, params.restaurantId, async (client) => {
      if (!(await hasVague5CampaignsSmsSchemaInTx(client))) return null;

      const rRes = await client.query<{
        name: string;
        current_plan_code: string;
        sms_enabled: boolean;
        sms_provider: string;
        sms_sender_id: string | null;
        sms_api_url: string | null;
        sms_api_key_enc: string | null;
        sms_monthly_cap: number;
      }>(
        `SELECT name, current_plan_code, sms_enabled, sms_provider, sms_sender_id, sms_api_url, sms_api_key_enc, sms_monthly_cap
         FROM restaurants
         WHERE id = $1
         LIMIT 1`,
        [params.restaurantId],
      );
      const rest = rRes.rows[0];
      if (!rest || !rest.sms_enabled) return null;

      const activeTransport = resolveEffectiveSmsTransport(rest);
      const effectiveCap = computeEffectiveMonthlyMessagingCap({
        requestedCap: Number(rest.sms_monthly_cap ?? 300),
        usingPlatformShared: activeTransport === "platform_shared",
        channel: "sms",
        planCode: rest.current_plan_code,
      });

      const quota = await checkAndConsumeMonthlySmsQuotaInTx(client, {
        restaurantId: params.restaurantId,
        monthlyCap: effectiveCap,
      });
      if (!quota.allowed) return null;

      return rest;
    });

    if (!prep) return;
    const { provider, effectiveSenderId } = buildSmsProviderFromRow(prep);
    await provider.sendSms({
      idempotencyKey: `sms-notif-${randomUUID()}`,
      toPhoneE164: cleanPhone,
      senderId: effectiveSenderId,
      textBody: params.bodyText.slice(0, 480),
    });
  } catch {
    // Non-bloquant par conception
  }
}
