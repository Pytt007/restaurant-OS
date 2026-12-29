import "server-only";
import { randomUUID } from "node:crypto";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { getActiveEmailProvider } from "@/lib/email-provider";
import { isWhiteLabelGuestMessagingEnabled } from "@/lib/platform-messaging-quota";
import { actorHasPermission, resolveTenantActor, type TenantActor } from "@/lib/rbac";
import type {
  GuestFeedbackReviewItemDto,
  GuestFeedbackStatusDto,
  PutSmartReviewSettingsBody,
  ReviewFilterMinStarsDto,
  SmartReviewSettingsDto,
  StaffReviewActionBody,
  SubmitPublicGuestReviewBody,
} from "@ros/contracts";
import { withTenantTransaction, type Pool, type PoolClient } from "@ros/db";

export class SmartReviewsEngineError extends Error {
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
    code: SmartReviewsEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "SmartReviewsEngineError";
    this.status = status;
    this.code = code;
  }
}

function resolveAppBaseUrl(): string {
  return (
    process.env.APP_URL?.trim().replace(/\/+$/, "") ||
    process.env.BETTER_AUTH_URL?.trim().replace(/\/+$/, "") ||
    "http://localhost:3000"
  );
}

export function buildPublicFeedbackUrl(slug: string, reservationReference?: string | null): string {
  const base = `${resolveAppBaseUrl()}/r/${encodeURIComponent(slug)}/avis`;
  if (reservationReference && reservationReference.trim()) {
    return `${base}?ref=${encodeURIComponent(reservationReference.trim())}`;
  }
  return base;
}

export function canReadReviews(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "customer:read") ||
    actorHasPermission(actor, "reservation:read") ||
    actorHasPermission(actor, "dashboard:read")
  );
}

export function canManageReviews(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "customer:write") ||
    actorHasPermission(actor, "schedule:write")
  );
}

/**
 * Décision pure du filtre intelligent de satisfaction post-visite (1–5 ★) :
 * - Si `reviewFilterEnabled` est actif et `rating < reviewFilterMinStars` (ex. 1 à 3 ★) :
 *   on intercepte en privé pour la direction (0 redirection Google Maps).
 * - Si `rating >= reviewFilterMinStars` (ex. 4 ou 5 ★) et qu'une URL Google Maps est configurée :
 *   on invite le client à publier son avis sur Google Maps en 1 clic.
 */
export function evaluateSmartReviewRouting(params: {
  rating: number;
  reviewFilterEnabled: boolean;
  reviewFilterMinStars: ReviewFilterMinStarsDto;
  googleReviewUrl: string | null;
}): {
  shouldRedirectToGoogle: boolean;
  isPrivateRecoveryAlert: boolean;
  targetGoogleUrl: string | null;
} {
  const cleanGoogleUrl =
    params.googleReviewUrl && /^https:\/\/\S+$/i.test(params.googleReviewUrl.trim())
      ? params.googleReviewUrl.trim()
      : null;

  if (params.reviewFilterEnabled && params.rating < params.reviewFilterMinStars) {
    return {
      shouldRedirectToGoogle: false,
      isPrivateRecoveryAlert: true,
      targetGoogleUrl: null,
    };
  }

  return {
    shouldRedirectToGoogle: cleanGoogleUrl !== null,
    isPrivateRecoveryAlert: params.rating <= 3,
    targetGoogleUrl: cleanGoogleUrl,
  };
}

export interface AiReviewReplyParams {
  restaurantName: string;
  guestName: string;
  rating: number;
  foodRating?: number | null;
  serviceRating?: number | null;
  ambianceRating?: number | null;
  comment?: string | null;
  locale?: "fr" | "en";
}

/**
 * Générateur déterministe bilingue FR/EN (0 FCFA, instantané, utilisé par défaut ou en fallback Gemini).
 */
export function buildDeterministicAiReviewReply(params: AiReviewReplyParams): string {
  const isEn = params.locale === "en";
  const firstName = params.guestName.trim().split(/\s+/)[0] || params.guestName.trim();
  const commentLower = (params.comment ?? "").toLowerCase();

  const mentionsWait =
    /\b(attente|lent|long|retard|wait|slow|delay|late)\b/.test(commentLower) ||
    (typeof params.serviceRating === "number" && params.serviceRating <= 2);
  const mentionsFoodIssue =
    /\b(froid|salé|cuit|plat|cuisine|portion|cold|overcooked|dish|food)\b/.test(commentLower) ||
    (typeof params.foodRating === "number" && params.foodRating <= 2);
  const praisesFood =
    /\b(délicieux|excellent|savoureux|chef|plat|delicious|amazing|tasty)\b/.test(commentLower) ||
    (typeof params.foodRating === "number" && params.foodRating >= 5);
  const praisesAmbiance =
    /\b(ambiance|cadre|musique|décor|terrasse|vibe|atmosphere|music)\b/.test(commentLower) ||
    (typeof params.ambianceRating === "number" && params.ambianceRating >= 5);

  if (params.rating >= 5) {
    if (isEn) {
      const extra = praisesFood
        ? " Our Chef and kitchen team will be thrilled by your kind words about the food."
        : praisesAmbiance
          ? " We are delighted that you loved the atmosphere."
          : "";
      return `Dear ${firstName}, thank you so much for your 5-star review!${extra} Welcoming you at ${params.restaurantName} was a true pleasure, and we look forward to hosting you again very soon.\n— Management Team, ${params.restaurantName}`;
    }
    const extra = praisesFood
      ? " Notre Chef et toute la brigade seront ravis de lire votre retour sur la cuisine."
      : praisesAmbiance
        ? " Nous sommes ravis que le cadre et l'ambiance vous aient plu."
        : "";
    return `Bonjour ${firstName}, un grand merci pour vos 5 étoiles !${extra} Ce fut un réel plaisir de vous accueillir chez ${params.restaurantName} et nous avons hâte de vous recevoir à nouveau très bientôt.\n— La Direction, ${params.restaurantName}`;
  }

  if (params.rating === 4) {
    if (isEn) {
      return `Hello ${firstName}, thank you warmly for your 4-star feedback after visiting ${params.restaurantName}! Your note helps our team keep raising the bar toward a full 5-star experience on your next visit.\n— Management Team, ${params.restaurantName}`;
    }
    return `Bonjour ${firstName}, merci chaleureusement pour votre belle note de 4 étoiles suite à votre venue chez ${params.restaurantName} ! Vos remarques nous aident à viser l'excellence pour mériter la 5e étoile lors de votre prochaine visite.\n— La Direction, ${params.restaurantName}`;
  }

  if (params.rating === 3) {
    const specificFr = mentionsWait
      ? " Nous avons bien noté votre remarque concernant le temps d'attente en salle et faisons le point avec notre équipe."
      : mentionsFoodIssue
        ? " Nous prenons très au sérieux votre retour sur l'assiette et le transmettons immédiatement à notre Chef."
        : " Votre retour a été partagé avec toute notre équipe afin d'améliorer immédiatement ces points.";
    const specificEn = mentionsWait
      ? " We took close note of your feedback regarding service timing and are addressing it with our floor team."
      : mentionsFoodIssue
        ? " We take your feedback on the kitchen very seriously and have shared it directly with our Chef."
        : " Your comments have been shared with our team so we can improve right away.";

    if (isEn) {
      return `Hello ${firstName}, thank you for taking the time to share your honest feedback with us.${specificEn} We would love the opportunity to offer you a much better experience on your next visit to ${params.restaurantName}.\n— Management Team, ${params.restaurantName}`;
    }
    return `Bonjour ${firstName}, merci d'avoir pris le temps de nous partager votre ressenti en toute franchise.${specificFr} Nous serions ravis de vous accueillir à nouveau chez ${params.restaurantName} pour vous offrir une expérience pleinement à la hauteur.\n— La Direction, ${params.restaurantName}`;
  }

  // 1 ou 2 étoiles : réponse empathique de rattrapage client VIP
  const apologyFr = mentionsWait
    ? " Nous sommes sincèrement désolés pour l'attente inhabituelle rencontrée lors de votre service."
    : mentionsFoodIssue
      ? " Nous vous présentons nos excuses les plus sincères concernant votre expérience culinaire, qui ne reflète pas nos standards habituels."
      : " Nous vous présentons toutes nos excuses pour cette expérience qui n'a pas été à la hauteur de nos standards.";
  const apologyEn = mentionsWait
    ? " We sincerely apologize for the unusual wait you experienced during service."
    : mentionsFoodIssue
      ? " Please accept our sincere apologies regarding the dish quality, which fell short of our standards."
      : " Please accept our sincere apologies that your visit did not meet our usual hospitality standards.";

  if (isEn) {
    return `Dear ${firstName}, thank you for alerting us directly.${apologyEn} As manager of ${params.restaurantName}, I am personally reviewing what happened with our team and would be honored to welcome you back personally to make this right.\n— Management Team, ${params.restaurantName}`;
  }
  return `Bonjour ${firstName}, merci d'avoir pris le temps de nous alerter directement en privé.${apologyFr} En tant que responsable de ${params.restaurantName}, je fais immédiatement le point avec l'équipe et souhaiterais vous accueillir personnellement lors d'une prochaine visite afin de regagner toute votre confiance.\n— La Direction, ${params.restaurantName}`;
}

/**
 * Génère une réponse IA contextuelle (utilise Gemini 2.5 Flash si `GEMINI_API_KEY` + `GEMINI_API_BASE_URL`
 * sont configurés sur le serveur, sinon bascule automatiquement sur le générateur bilingue à 0 FCFA).
 */
export async function generateSmartAiReviewReply(
  params: AiReviewReplyParams,
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? "";
  const apiBaseUrl = process.env.GEMINI_API_BASE_URL?.trim().replace(/\/+$/, "") ?? "";
  const model = process.env.GEMINI_CONCIERGE_MODEL?.trim() || "gemini-2.5-flash";

  if (apiKey && apiBaseUrl) {
    try {
      const langLabel = params.locale === "en" ? "English" : "French";
      const prompt = [
        `You are the manager of restaurant "${params.restaurantName}".`,
        `Write a warm, professional, concise reply in ${langLabel} (max 420 characters, no markdown, no mention of any software platform) to guest "${params.guestName}".`,
        `Overall rating: ${params.rating}/5.`,
        params.foodRating ? `Food: ${params.foodRating}/5.` : "",
        params.serviceRating ? `Service: ${params.serviceRating}/5.` : "",
        params.ambianceRating ? `Ambiance: ${params.ambianceRating}/5.` : "",
        params.comment ? `Guest comment: "${params.comment}"` : "",
      ]
        .filter(Boolean)
        .join(" ");

      const res = await fetch(
        `${apiBaseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.4, maxOutputTokens: 220 },
          }),
          signal: AbortSignal.timeout(6_000),
        },
      );
      if (res.ok) {
        const json = (await res.json().catch(() => null)) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        } | null;
        const text = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text && text.length >= 20) {
          return text.slice(0, 2000);
        }
      }
    } catch {
      // Fallback déterministe immédiat 0 FCFA
    }
  }

  return buildDeterministicAiReviewReply(params);
}

export async function hasVague6ReviewsSchemaInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT (
       to_regclass('public.guest_feedback_reviews') IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM pg_attribute
         WHERE attrelid = to_regclass('public.restaurants')
           AND attname = 'review_filter_enabled'
           AND NOT attisdropped
       )
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildReviewReplyEmailHtml(params: {
  restaurantName: string;
  guestName: string;
  replyText: string;
  whiteLabel: boolean;
}): string {
  const paragraphs = escapeHtml(params.replyText)
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map(
      (line) =>
        `<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#222226;">${line}</p>`,
    )
    .join("");
  const footer = params.whiteLabel
    ? `Message personnel de l'équipe ${escapeHtml(params.restaurantName)}.`
    : `Message de ${escapeHtml(params.restaurantName)} · Propulsé par DJI'DÈDI.`;

  return `<!doctype html>
<html lang="fr">
<body style="margin:0;padding:24px;background:#F5F2EC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E8E1D6;border-radius:14px;overflow:hidden;">
    <div style="background:#181411;padding:20px 24px;color:#FFFFFF;">
      <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#FF8604;">
        ${escapeHtml(params.restaurantName)}
      </div>
      <h1 style="margin:6px 0 0;font-size:19px;line-height:1.3;color:#FFFFFF;">
        Suite à votre retour d'expérience, ${escapeHtml(params.guestName)}
      </h1>
    </div>
    <div style="height:3px;background:#FF8604;"></div>
    <div style="padding:24px;">
      ${paragraphs}
    </div>
    <div style="padding:14px 24px;background:#FAF8F5;border-top:1px solid #ECE6DC;font-size:11px;color:#78716C;">
      ${footer}
    </div>
  </div>
</body>
</html>`;
}

export async function loadPublicReviewFormInfoInTx(
  client: PoolClient,
  restaurantId: string,
  reservationReference?: string | null,
): Promise<{
  restaurantName: string;
  restaurantSlug: string;
  reviewFilterEnabled: boolean;
  reviewFilterMinStars: ReviewFilterMinStarsDto;
  hasGoogleReviewUrl: boolean;
  prefilledGuestName: string | null;
  alreadySubmitted: boolean;
} | null> {
  const ready = await hasVague6ReviewsSchemaInTx(client);
  const restRes = await client.query<{
    name: string;
    slug: string;
    google_review_url?: string | null;
    review_filter_enabled?: boolean;
    review_filter_min_stars?: number;
  }>(
    ready
      ? `SELECT name, slug, google_review_url, review_filter_enabled, review_filter_min_stars
         FROM restaurants WHERE id = $1 LIMIT 1`
      : `SELECT name, slug FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) return null;

  let prefilledGuestName: string | null = null;
  let alreadySubmitted = false;
  const cleanRef = reservationReference?.trim().toUpperCase() || null;

  if (cleanRef && /^ROS-[A-Z0-9]{4,16}$/.test(cleanRef)) {
    const resLookup = await client.query<{
      reservation_id: string;
      customer_name: string;
    }>(
      `SELECT r.id AS reservation_id, c.name AS customer_name
       FROM reservations r
       INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
       WHERE r.restaurant_id = $1 AND r.public_reference = $2
       LIMIT 1`,
      [restaurantId, cleanRef],
    );
    const found = resLookup.rows[0];
    if (found) {
      prefilledGuestName = found.customer_name.trim().split(/\s+/)[0] ?? found.customer_name;
      if (ready) {
        const existing = await client.query<{ id: string }>(
          `SELECT id FROM guest_feedback_reviews
           WHERE restaurant_id = $1 AND reservation_id = $2
           LIMIT 1`,
          [restaurantId, found.reservation_id],
        );
        alreadySubmitted = Boolean(existing.rows[0]);
      }
    }
  }

  return {
    restaurantName: rest.name,
    restaurantSlug: rest.slug,
    reviewFilterEnabled: rest.review_filter_enabled ?? true,
    reviewFilterMinStars: rest.review_filter_min_stars === 5 ? 5 : 4,
    hasGoogleReviewUrl: Boolean(
      rest.google_review_url && /^https:\/\/\S+$/i.test(rest.google_review_url.trim()),
    ),
    prefilledGuestName,
    alreadySubmitted,
  };
}

export async function submitPublicGuestReviewInTx(
  client: PoolClient,
  restaurantId: string,
  body: SubmitPublicGuestReviewBody,
): Promise<{
  reviewId: string;
  rating: number;
  shouldRedirectToGoogle: boolean;
  isPrivateRecoveryAlert: boolean;
  googleReviewUrl: string | null;
}> {
  if (!(await hasVague6ReviewsSchemaInTx(client))) {
    throw new SmartReviewsEngineError(
      409,
      "BUSINESS_RULE",
      "La migration SQL 0024 (Vague 6) doit être appliquée.",
    );
  }

  const restRes = await client.query<{
    name: string;
    google_review_url: string | null;
    review_filter_enabled: boolean;
    review_filter_min_stars: number;
  }>(
    `SELECT name, google_review_url, review_filter_enabled, review_filter_min_stars
     FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new SmartReviewsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  let reservationId: string | null = null;
  let customerId: string | null = null;
  let resolvedEmail: string | null =
    body.guestEmail && body.guestEmail.trim() ? body.guestEmail.trim().toLowerCase() : null;
  const cleanRef = body.reservationReference?.trim().toUpperCase() || null;

  if (cleanRef && /^ROS-[A-Z0-9]{4,16}$/.test(cleanRef)) {
    const rLookup = await client.query<{
      id: string;
      customer_id: string;
      email_normalized: string | null;
    }>(
      `SELECT r.id, r.customer_id, c.email_normalized
       FROM reservations r
       INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
       WHERE r.restaurant_id = $1 AND r.public_reference = $2
       LIMIT 1`,
      [restaurantId, cleanRef],
    );
    const rRow = rLookup.rows[0];
    if (rRow) {
      reservationId = rRow.id;
      customerId = rRow.customer_id;
      if (!resolvedEmail && rRow.email_normalized) {
        resolvedEmail = rRow.email_normalized;
      }
    }
  }

  const minStars: ReviewFilterMinStarsDto = rest.review_filter_min_stars === 5 ? 5 : 4;
  const routing = evaluateSmartReviewRouting({
    rating: body.rating,
    reviewFilterEnabled: Boolean(rest.review_filter_enabled),
    reviewFilterMinStars: minStars,
    googleReviewUrl: rest.google_review_url,
  });

  // Pré-génère immédiatement un brouillon de réponse IA déterministe (0 latence dans la transaction)
  const aiDraft = buildDeterministicAiReviewReply({
    restaurantName: rest.name,
    guestName: body.guestName,
    rating: body.rating,
    foodRating: body.foodRating ?? null,
    serviceRating: body.serviceRating ?? null,
    ambianceRating: body.ambianceRating ?? null,
    comment: body.comment ?? null,
    ...(body.locale ? { locale: body.locale } : {}),
  });

  let reviewId: string;
  if (reservationId) {
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM guest_feedback_reviews
       WHERE restaurant_id = $1 AND reservation_id = $2
       LIMIT 1`,
      [restaurantId, reservationId],
    );
    if (existing.rows[0]) {
      reviewId = existing.rows[0].id;
      await client.query(
        `UPDATE guest_feedback_reviews
         SET guest_name = $3,
             guest_email = COALESCE($4, guest_email),
             rating = $5,
             food_rating = $6,
             service_rating = $7,
             ambiance_rating = $8,
             comment = $9,
             redirected_to_google = $10,
             ai_draft_reply = $11,
             updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [
          restaurantId,
          reviewId,
          body.guestName.trim(),
          resolvedEmail,
          body.rating,
          body.foodRating ?? null,
          body.serviceRating ?? null,
          body.ambianceRating ?? null,
          body.comment?.trim() || null,
          routing.shouldRedirectToGoogle,
          aiDraft,
        ],
      );
      return {
        reviewId,
        rating: body.rating,
        shouldRedirectToGoogle: routing.shouldRedirectToGoogle,
        isPrivateRecoveryAlert: routing.isPrivateRecoveryAlert,
        googleReviewUrl: routing.targetGoogleUrl,
      };
    }
  }

  const ins = await client.query<{ id: string }>(
    `INSERT INTO guest_feedback_reviews (
       restaurant_id, reservation_id, customer_id, reservation_reference,
       guest_name, guest_email, rating, food_rating, service_rating, ambiance_rating,
       comment, redirected_to_google, status, ai_draft_reply
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'new', $13)
     RETURNING id`,
    [
      restaurantId,
      reservationId,
      customerId,
      reservationId ? cleanRef : null,
      body.guestName.trim(),
      resolvedEmail,
      body.rating,
      body.foodRating ?? null,
      body.serviceRating ?? null,
      body.ambianceRating ?? null,
      body.comment?.trim() || null,
      routing.shouldRedirectToGoogle,
      aiDraft,
    ],
  );

  return {
    reviewId: ins.rows[0]!.id,
    rating: body.rating,
    shouldRedirectToGoogle: routing.shouldRedirectToGoogle,
    isPrivateRecoveryAlert: routing.isPrivateRecoveryAlert,
    googleReviewUrl: routing.targetGoogleUrl,
  };
}

interface ReviewDbRow {
  id: string;
  reservation_id: string | null;
  reservation_reference: string | null;
  customer_id: string | null;
  guest_name: string;
  guest_email: string | null;
  rating: number;
  food_rating: number | null;
  service_rating: number | null;
  ambiance_rating: number | null;
  comment: string | null;
  redirected_to_google: boolean;
  status: GuestFeedbackStatusDto;
  ai_draft_reply: string | null;
  staff_reply: string | null;
  replied_at: Date | null;
  created_at: Date;
}

function mapReviewRow(row: ReviewDbRow): GuestFeedbackReviewItemDto {
  return {
    id: row.id,
    reservationId: row.reservation_id,
    reservationReference: row.reservation_reference,
    customerId: row.customer_id,
    guestName: row.guest_name,
    hasGuestEmail: Boolean(row.guest_email),
    rating: Number(row.rating),
    foodRating: row.food_rating !== null ? Number(row.food_rating) : null,
    serviceRating: row.service_rating !== null ? Number(row.service_rating) : null,
    ambianceRating: row.ambiance_rating !== null ? Number(row.ambiance_rating) : null,
    comment: row.comment,
    redirectedToGoogle: Boolean(row.redirected_to_google),
    status: row.status,
    aiDraftReply: row.ai_draft_reply,
    staffReply: row.staff_reply,
    repliedAt: row.replied_at ? new Date(row.replied_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function getStaffReviewsOverviewInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
): Promise<{
  migrationReady: boolean;
  permissions: { canManage: boolean };
  settings: SmartReviewSettingsDto;
  kpis: {
    totalReviews: number;
    averageRating: number | null;
    promotersCount: number;
    privateAlertsTotal: number;
    privateAlertsOpen: number;
    redirectedToGoogleCount: number;
    positiveRatePct: number;
  };
  reviews: GuestFeedbackReviewItemDto[];
}> {
  if (!canReadReviews(actor)) {
    throw new SmartReviewsEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const ready = await hasVague6ReviewsSchemaInTx(client);
  const restRes = await client.query<{
    name: string;
    slug: string;
    google_review_enabled?: boolean;
    google_review_url?: string | null;
    google_review_delay_hours?: number;
    review_filter_enabled?: boolean;
    review_filter_min_stars?: number;
  }>(
    ready
      ? `SELECT name, slug, google_review_enabled, google_review_url, google_review_delay_hours,
                review_filter_enabled, review_filter_min_stars
         FROM restaurants WHERE id = $1 LIMIT 1`
      : `SELECT name, slug FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new SmartReviewsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const delayRaw = Number(rest.google_review_delay_hours ?? 2);
  const safeDelay: 0 | 1 | 2 | 4 | 24 =
    delayRaw === 0 || delayRaw === 1 || delayRaw === 2 || delayRaw === 4 || delayRaw === 24
      ? delayRaw
      : 2;

  const settings: SmartReviewSettingsDto = {
    restaurantId,
    restaurantSlug: rest.slug,
    restaurantName: rest.name,
    googleReviewEnabled: Boolean(rest.google_review_enabled),
    googleReviewUrl: rest.google_review_url ?? null,
    googleReviewDelayHours: safeDelay,
    reviewFilterEnabled: rest.review_filter_enabled ?? true,
    reviewFilterMinStars: rest.review_filter_min_stars === 5 ? 5 : 4,
    publicFeedbackUrl: buildPublicFeedbackUrl(rest.slug),
    migrationReady: ready,
  };

  if (!ready) {
    return {
      migrationReady: false,
      permissions: { canManage: canManageReviews(actor) },
      settings,
      kpis: {
        totalReviews: 0,
        averageRating: null,
        promotersCount: 0,
        privateAlertsTotal: 0,
        privateAlertsOpen: 0,
        redirectedToGoogleCount: 0,
        positiveRatePct: 0,
      },
      reviews: [],
    };
  }

  const statsRes = await client.query<{
    total_count: string;
    avg_rating: string | null;
    promoters_count: string;
    private_alerts_total: string;
    private_alerts_open: string;
    redirected_count: string;
  }>(
    `SELECT COUNT(*)::text AS total_count,
            ROUND(AVG(rating)::numeric, 2)::text AS avg_rating,
            COUNT(*) FILTER (WHERE rating >= 4)::text AS promoters_count,
            COUNT(*) FILTER (WHERE rating <= 3)::text AS private_alerts_total,
            COUNT(*) FILTER (WHERE rating <= 3 AND status IN ('new', 'acknowledged'))::text AS private_alerts_open,
            COUNT(*) FILTER (WHERE redirected_to_google = true)::text AS redirected_count
     FROM guest_feedback_reviews
     WHERE restaurant_id = $1`,
    [restaurantId],
  );
  const st = statsRes.rows[0];
  const totalReviews = Number(st?.total_count ?? 0);
  const promotersCount = Number(st?.promoters_count ?? 0);

  const listRes = await client.query<ReviewDbRow>(
    `SELECT g.id, g.reservation_id, g.reservation_reference, g.customer_id,
            g.guest_name, COALESCE(g.guest_email, c.email_normalized) AS guest_email,
            g.rating, g.food_rating, g.service_rating, g.ambiance_rating,
            g.comment, g.redirected_to_google, g.status, g.ai_draft_reply,
            g.staff_reply, g.replied_at, g.created_at
     FROM guest_feedback_reviews g
     LEFT JOIN customers c ON c.id = g.customer_id AND c.restaurant_id = g.restaurant_id
     WHERE g.restaurant_id = $1
     ORDER BY
       CASE WHEN g.rating <= 3 AND g.status = 'new' THEN 0 ELSE 1 END ASC,
       g.created_at DESC
     LIMIT 100`,
    [restaurantId],
  );

  return {
    migrationReady: true,
    permissions: { canManage: canManageReviews(actor) },
    settings,
    kpis: {
      totalReviews,
      averageRating: st?.avg_rating ? Number(st.avg_rating) : null,
      promotersCount,
      privateAlertsTotal: Number(st?.private_alerts_total ?? 0),
      privateAlertsOpen: Number(st?.private_alerts_open ?? 0),
      redirectedToGoogleCount: Number(st?.redirected_count ?? 0),
      positiveRatePct:
        totalReviews > 0 ? Math.round((promotersCount / totalReviews) * 1000) / 10 : 0,
    },
    reviews: listRes.rows.map(mapReviewRow),
  };
}

export async function updateSmartReviewSettingsInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: PutSmartReviewSettingsBody,
): Promise<SmartReviewSettingsDto> {
  if (!canManageReviews(actor)) {
    throw new SmartReviewsEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  if (!(await hasVague6ReviewsSchemaInTx(client))) {
    throw new SmartReviewsEngineError(
      409,
      "BUSINESS_RULE",
      "La migration SQL 0024 (Vague 6) doit être appliquée.",
    );
  }

  const cleanUrl = body.googleReviewUrl?.trim() ? body.googleReviewUrl.trim() : null;
  if (body.googleReviewEnabled && !body.reviewFilterEnabled && !cleanUrl) {
    throw new SmartReviewsEngineError(
      400,
      "INVALID_INPUT",
      "Renseignez le lien Google Maps (https://...) ou activez le filtre de satisfaction interne.",
    );
  }

  await client.query(
    `UPDATE restaurants
     SET google_review_enabled = $2,
         google_review_url = $3,
         google_review_delay_hours = $4,
         review_filter_enabled = $5,
         review_filter_min_stars = $6,
         updated_at = now()
     WHERE id = $1`,
    [
      restaurantId,
      body.googleReviewEnabled,
      cleanUrl,
      body.googleReviewDelayHours,
      body.reviewFilterEnabled,
      body.reviewFilterMinStars,
    ],
  );

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId,
    actorUserId: actor.userId,
    actorKind: actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "sensitive_settings",
    action: "smart_review_settings_updated",
    objectKind: "restaurant",
    objectId: restaurantId,
    diff: {
      googleReviewEnabled: body.googleReviewEnabled,
      reviewFilterEnabled: body.reviewFilterEnabled,
      reviewFilterMinStars: body.reviewFilterMinStars,
    },
  });

  const overview = await getStaffReviewsOverviewInTx(client, restaurantId, actor);
  return overview.settings;
}

export async function performStaffReviewAction(
  pool: Pool,
  params: {
    restaurantId: string;
    reviewId: string;
    userId: string;
    body: StaffReviewActionBody;
  },
): Promise<{ review: GuestFeedbackReviewItemDto; emailSent: boolean }> {
  const loaded = await withTenantTransaction(
    pool,
    params.restaurantId,
    async (client) => {
      const actor = await resolveTenantActor(client, params.restaurantId, params.userId);
      if (!actor || !canManageReviews(actor)) {
        throw new SmartReviewsEngineError(403, "FORBIDDEN", "Droits insuffisants.");
      }
      if (!(await hasVague6ReviewsSchemaInTx(client))) {
        throw new SmartReviewsEngineError(409, "BUSINESS_RULE", "Migration SQL 0024 requise.");
      }

      const rowRes = await client.query<
        ReviewDbRow & {
          restaurant_name: string;
          current_plan_code: string;
        }
      >(
        `SELECT g.id, g.reservation_id, g.reservation_reference, g.customer_id,
                g.guest_name, COALESCE(g.guest_email, c.email_normalized) AS guest_email,
                g.rating, g.food_rating, g.service_rating, g.ambiance_rating,
                g.comment, g.redirected_to_google, g.status, g.ai_draft_reply,
                g.staff_reply, g.replied_at, g.created_at,
                r.name AS restaurant_name, r.current_plan_code
         FROM guest_feedback_reviews g
         INNER JOIN restaurants r ON r.id = g.restaurant_id
         LEFT JOIN customers c ON c.id = g.customer_id AND c.restaurant_id = g.restaurant_id
         WHERE g.restaurant_id = $1 AND g.id = $2
         LIMIT 1`,
        [params.restaurantId, params.reviewId],
      );
      const row = rowRes.rows[0];
      if (!row) {
        throw new SmartReviewsEngineError(404, "NOT_FOUND", "Avis client introuvable.");
      }
      return { row, isOwner: actor.isPrimaryOwner };
    },
    { userId: params.userId, readOnly: true },
  );

  if (params.body.action === "generate_ai_reply") {
    const aiText = await generateSmartAiReviewReply({
      restaurantName: loaded.row.restaurant_name,
      guestName: loaded.row.guest_name,
      rating: Number(loaded.row.rating),
      foodRating: loaded.row.food_rating,
      serviceRating: loaded.row.service_rating,
      ambianceRating: loaded.row.ambiance_rating,
      comment: loaded.row.comment,
      locale: params.body.locale,
    });

    const updated = await withTenantTransaction(
      pool,
      params.restaurantId,
      async (client) => {
        const upd = await client.query<ReviewDbRow>(
          `UPDATE guest_feedback_reviews
           SET ai_draft_reply = $3,
               updated_at = now()
           WHERE restaurant_id = $1 AND id = $2
           RETURNING id, reservation_id, reservation_reference, customer_id,
                     guest_name, guest_email, rating, food_rating, service_rating,
                     ambiance_rating, comment, redirected_to_google, status,
                     ai_draft_reply, staff_reply, replied_at, created_at`,
          [params.restaurantId, params.reviewId, aiText],
        );
        return mapReviewRow({
          ...upd.rows[0]!,
          guest_email: loaded.row.guest_email,
        });
      },
      { userId: params.userId },
    );

    return { review: updated, emailSent: false };
  }

  if (params.body.action === "update_status") {
    const nextStatus = params.body.status;
    const updated = await withTenantTransaction(
      pool,
      params.restaurantId,
      async (client) => {
        const upd = await client.query<ReviewDbRow>(
          `UPDATE guest_feedback_reviews
           SET status = $3,
               updated_at = now()
           WHERE restaurant_id = $1 AND id = $2
           RETURNING id, reservation_id, reservation_reference, customer_id,
                     guest_name, guest_email, rating, food_rating, service_rating,
                     ambiance_rating, comment, redirected_to_google, status,
                     ai_draft_reply, staff_reply, replied_at, created_at`,
          [params.restaurantId, params.reviewId, nextStatus],
        );
        return mapReviewRow({
          ...upd.rows[0]!,
          guest_email: loaded.row.guest_email,
        });
      },
      { userId: params.userId },
    );
    return { review: updated, emailSent: false };
  }

  // action === "send_reply"
  const replyText = params.body.replyText.trim();
  const nextStatus: GuestFeedbackStatusDto = params.body.markResolved ? "resolved" : "replied";
  let emailSent = false;

  if (params.body.sendEmailToGuest && loaded.row.guest_email) {
    try {
      const emailProvider = getActiveEmailProvider();
      const whiteLabel = isWhiteLabelGuestMessagingEnabled(loaded.row.current_plan_code);
      const sent = await emailProvider.send({
        idempotencyKey: `review-reply-${params.reviewId}-${randomUUID()}`,
        to: loaded.row.guest_email,
        subject: `[${loaded.row.restaurant_name}] Réponse de la direction suite à votre visite`,
        textBody: replyText,
        htmlBody: buildReviewReplyEmailHtml({
          restaurantName: loaded.row.restaurant_name,
          guestName: loaded.row.guest_name,
          replyText,
          whiteLabel,
        }),
      });
      emailSent = sent.status === "accepted";
    } catch {
      // Non-bloquant : la réponse reste enregistrée dans le CRM d'avis
    }
  }

  const updated = await withTenantTransaction(
    pool,
    params.restaurantId,
    async (client) => {
      const upd = await client.query<ReviewDbRow>(
        `UPDATE guest_feedback_reviews
         SET staff_reply = $3,
             status = $4,
             replied_by_user_id = $5,
             replied_at = now(),
             updated_at = now()
         WHERE restaurant_id = $1 AND id = $2
         RETURNING id, reservation_id, reservation_reference, customer_id,
                   guest_name, guest_email, rating, food_rating, service_rating,
                   ambiance_rating, comment, redirected_to_google, status,
                   ai_draft_reply, staff_reply, replied_at, created_at`,
        [params.restaurantId, params.reviewId, replyText, nextStatus, params.userId],
      );

      await recordAuditEventNonBlockingInTx(client, {
        restaurantId: params.restaurantId,
        actorUserId: params.userId,
        actorKind: loaded.isOwner ? "owner" : "staff",
        eventFamily: "crm",
        action: "guest_review_replied",
        objectKind: "guest_feedback_review",
        objectId: params.reviewId,
        diff: { status: nextStatus, emailSent },
      });

      return mapReviewRow({
        ...upd.rows[0]!,
        guest_email: loaded.row.guest_email,
      });
    },
    { userId: params.userId },
  );

  return { review: updated, emailSent };
}
