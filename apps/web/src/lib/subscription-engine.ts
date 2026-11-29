import "server-only";
import type {
  ActivateRestaurantResponseData,
  EffectiveSubscriptionAccessDto,
  PlanCatalogItemDto,
  SubscriptionCycleDto,
  SubscriptionSnapshotDto,
} from "@ros/contracts";
import type { PoolClient } from "@ros/db";
import {
  PLAN_ENTITLEMENTS_V42,
  PLAN_VERSION_IDS_V1,
  computeMonthlyCycleKey,
  computeTrialEndsAtUtc,
  evaluateEffectiveSubscriptionAccess,
  evaluateSubscriptionClockTransition,
  formatUtcCycleKey,
  requiresAdminRegularizationForMissedCycles,
  type CyclePaidState,
  type PlanCode,
  type PlanEntitlementSpec,
  type SubscriptionPaymentStatus,
  type SubscriptionState,
} from "@ros/domain";

export class SubscriptionEngineError extends Error {
  readonly status: number;
  readonly code: "INVALID_INPUT" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" | "BUSINESS_RULE";

  constructor(
    status: number,
    code: SubscriptionEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "SubscriptionEngineError";
    this.status = status;
    this.code = code;
  }
}

interface RestaurantRow {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  status: "draft" | "active" | "suspended" | "closed";
  current_plan_code: PlanCode;
  quota_cycle_anchor_day: number;
  activated_at: Date | null;
}

interface SubscriptionRow {
  id: string;
  restaurant_id: string;
  current_plan_version_id: string;
  current_plan_code: PlanCode;
  scheduled_plan_version_id: string | null;
  scheduled_plan_code: PlanCode | null;
  billing_anchor_day: number;
  state: SubscriptionState;
  payment_status: SubscriptionPaymentStatus;
  trial_started_at: Date | null;
  trial_ends_at: Date | null;
  current_cycle_id: string | null;
  next_prepaid_cycle_id: string | null;
  version: number;
}

interface CycleRow {
  id: string;
  restaurant_id: string;
  subscription_id: string;
  plan_version_id: string;
  plan_code: PlanCode;
  cycle_key: string;
  starts_at: Date;
  ends_at: Date;
  paid_state: CyclePaidState;
  paid_at: Date | null;
  grace_ends_at: Date | null;
  is_prepaid_future: boolean;
}

export function mapCycleRowToDto(row: CycleRow): SubscriptionCycleDto {
  return {
    id: row.id,
    planCode: row.plan_code,
    planVersionId: row.plan_version_id,
    cycleKey: row.cycle_key,
    startsAt: new Date(row.starts_at).toISOString(),
    endsAt: new Date(row.ends_at).toISOString(),
    paidState: row.paid_state,
    paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
    graceEndsAt: row.grace_ends_at ? new Date(row.grace_ends_at).toISOString() : null,
    isPrepaidFuture: row.is_prepaid_future,
  };
}

export interface SyncedSubscriptionResult {
  restaurant: {
    id: string;
    organizationId: string;
    name: string;
    slug: string;
    status: "draft" | "active" | "suspended" | "closed";
    currentPlanCode: PlanCode;
    quotaCycleAnchorDay: number;
    activatedAt: string | null;
  };
  /** Null tant que le restaurant en brouillon n'a pas encore été activé (`PLAN-001`). */
  subscription: SubscriptionSnapshotDto | null;
  effectivePlanCode: PlanCode;
  access: EffectiveSubscriptionAccessDto;
}

async function loadCycleById(
  client: PoolClient,
  restaurantId: string,
  cycleId: string | null,
): Promise<CycleRow | null> {
  if (!cycleId) return null;
  const res = await client.query<CycleRow>(
    `SELECT id, restaurant_id, subscription_id, plan_version_id, plan_code, cycle_key,
            starts_at, ends_at, paid_state, paid_at, grace_ends_at, is_prepaid_future
     FROM subscription_cycles
     WHERE restaurant_id = $1 AND id = $2
     LIMIT 1`,
    [restaurantId, cycleId],
  );
  return res.rows[0] ?? null;
}

async function loadNextPrepaidCycle(
  client: PoolClient,
  restaurantId: string,
  subscriptionId: string,
  hintCycleId: string | null,
): Promise<CycleRow | null> {
  if (hintCycleId) {
    const hinted = await loadCycleById(client, restaurantId, hintCycleId);
    if (hinted && hinted.is_prepaid_future) return hinted;
  }
  const res = await client.query<CycleRow>(
    `SELECT id, restaurant_id, subscription_id, plan_version_id, plan_code, cycle_key,
            starts_at, ends_at, paid_state, paid_at, grace_ends_at, is_prepaid_future
     FROM subscription_cycles
     WHERE restaurant_id = $1
       AND subscription_id = $2
       AND is_prepaid_future = true
     LIMIT 1`,
    [restaurantId, subscriptionId],
  );
  return res.rows[0] ?? null;
}

/**
 * Synchronise inline l'horloge serveur de l'abonnement dans une transaction tenant (`withTenantTransaction`),
 * puis renvoie les droits commerciaux effectifs (`05_Machines_a_etats.md §3 & §10`, `08_Paiement §4`).
 *
 * - Si aucun abonnement n'existe encore (restaurant en brouillon avant `/activate`, `PLAN-001`),
 *   conserve la compatibilité ascendante L01-L06 sans démarrer l'essai prématurément.
 * - Si un abonnement existe, applique de façon atomique et idempotente :
 *   * `trial` expiré -> `restricted` (`PLAN-004`, `DEC-006`)
 *   * `active` échu avec cycle futur prépayé -> activation du cycle futur (`DEC-026`, `DEC-048`)
 *   * `active` échu sans paiement -> `grace` 72h avec application immédiate du plan de descente (`DEC-052`, `PLAN-006`)
 *   * `grace` expirée -> `restricted` (`PLAN-007`, `DEC-017`)
 *   * Synchronise `restaurants.current_plan_code` et journalise `subscription_events`.
 */
export async function syncAndLoadRestaurantSubscriptionInTx(
  client: PoolClient,
  restaurantId: string,
  options?: { nowUtc?: Date | undefined; lockRestaurant?: boolean | undefined },
): Promise<SyncedSubscriptionResult | null> {
  const nowUtc = options?.nowUtc ?? new Date();
  const lockClause = options?.lockRestaurant === false ? "" : " FOR UPDATE";

  const restRes = await client.query<RestaurantRow>(
    `SELECT id, organization_id, name, slug, status, current_plan_code,
            quota_cycle_anchor_day, activated_at
     FROM restaurants
     WHERE id = $1${lockClause}`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) return null;

  const subRes = await client.query<SubscriptionRow>(
    `SELECT id, restaurant_id, current_plan_version_id, current_plan_code,
            scheduled_plan_version_id, scheduled_plan_code, billing_anchor_day,
            state, payment_status, trial_started_at, trial_ends_at,
            current_cycle_id, next_prepaid_cycle_id, version
     FROM subscriptions
     WHERE restaurant_id = $1
     FOR UPDATE`,
    [restaurantId],
  );
  const initialSub = subRes.rows[0];

  // Restaurant en brouillon (essai non encore démarré — PLAN-001) : non-bloquant pour la pré-configuration L01-L06
  if (!initialSub) {
    const cycleKey = computeMonthlyCycleKey(nowUtc, Number(rest.quota_cycle_anchor_day));
    const entitlements = PLAN_ENTITLEMENTS_V42[rest.current_plan_code];
    return {
      restaurant: {
        id: rest.id,
        organizationId: rest.organization_id,
        name: rest.name,
        slug: rest.slug,
        status: rest.status,
        currentPlanCode: rest.current_plan_code,
        quotaCycleAnchorDay: Number(rest.quota_cycle_anchor_day),
        activatedAt: rest.activated_at ? new Date(rest.activated_at).toISOString() : null,
      },
      subscription: null,
      effectivePlanCode: rest.current_plan_code,
      access: {
        effectivePlanCode: rest.current_plan_code,
        entitlements,
        canCreateNewReservations: rest.status !== "closed" && rest.status !== "suspended",
        canManageExistingReservations: rest.status !== "closed",
        quotaMode: entitlements.maxReservationsPerCycle === null ? "unlimited" : "current_cycle",
        quotaCycleKey: cycleKey,
      },
    };
  }

  let sub: SubscriptionRow = initialSub;

  let currentCycle = await loadCycleById(client, restaurantId, sub.current_cycle_id);
  let nextPrepaidCycle = await loadNextPrepaidCycle(
    client,
    restaurantId,
    sub.id,
    sub.next_prepaid_cycle_id,
  );

  // Boucle bornée (max 3 itérations) pour gérer un saut d'horloge (ex. cycle prépayé -> active -> grace -> restricted)
  for (let step = 0; step < 3; step += 1) {
    const clockEval = evaluateSubscriptionClockTransition(
      {
        state: sub.state,
        paymentStatus: sub.payment_status,
        currentPlanCode: sub.current_plan_code,
        scheduledPlanCode: sub.scheduled_plan_code,
        trialEndsAtUtc: sub.trial_ends_at ? new Date(sub.trial_ends_at) : null,
        currentCycle: currentCycle
          ? {
              id: currentCycle.id,
              planCode: currentCycle.plan_code,
              cycleKey: currentCycle.cycle_key,
              startsAtUtc: new Date(currentCycle.starts_at),
              endsAtUtc: new Date(currentCycle.ends_at),
              paidState: currentCycle.paid_state,
              graceEndsAtUtc: currentCycle.grace_ends_at
                ? new Date(currentCycle.grace_ends_at)
                : null,
            }
          : null,
        nextPrepaidCycle: nextPrepaidCycle
          ? {
              id: nextPrepaidCycle.id,
              planCode: nextPrepaidCycle.plan_code,
              cycleKey: nextPrepaidCycle.cycle_key,
              startsAtUtc: new Date(nextPrepaidCycle.starts_at),
              endsAtUtc: new Date(nextPrepaidCycle.ends_at),
            }
          : null,
      },
      nowUtc,
    );

    if (!clockEval.changed || !clockEval.eventType) {
      break;
    }

    const fromState = sub.state;
    const nextPlanVersionId = PLAN_VERSION_IDS_V1[clockEval.nextEffectivePlanCode];

    if (clockEval.activatePrepaidCycleId && nextPrepaidCycle) {
      // Bascule atomique sur le cycle futur prépayé (DEC-026, DEC-048)
      await client.query(
        `UPDATE subscription_cycles
         SET is_prepaid_future = false, paid_state = 'paid', updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [restaurantId, nextPrepaidCycle.id],
      );

      const updSub = await client.query<SubscriptionRow>(
        `UPDATE subscriptions
         SET state = 'active',
             payment_status = 'paid',
             current_plan_code = $3,
             current_plan_version_id = $4,
             scheduled_plan_code = NULL,
             scheduled_plan_version_id = NULL,
             current_cycle_id = $5,
             next_prepaid_cycle_id = NULL,
             version = version + 1,
             updated_at = now()
         WHERE restaurant_id = $1 AND id = $2
         RETURNING id, restaurant_id, current_plan_version_id, current_plan_code,
                   scheduled_plan_version_id, scheduled_plan_code, billing_anchor_day,
                   state, payment_status, trial_started_at, trial_ends_at,
                   current_cycle_id, next_prepaid_cycle_id, version`,
        [
          restaurantId,
          sub.id,
          clockEval.nextEffectivePlanCode,
          nextPlanVersionId,
          nextPrepaidCycle.id,
        ],
      );
      sub = updSub.rows[0]!;
    } else if (clockEval.nextState === "grace") {
      if (currentCycle && clockEval.enterGraceEndsAtUtc) {
        await client.query(
          `UPDATE subscription_cycles
           SET paid_state = 'grace',
               grace_ends_at = $3::timestamptz,
               updated_at = now()
           WHERE restaurant_id = $1 AND id = $2`,
          [restaurantId, currentCycle.id, clockEval.enterGraceEndsAtUtc.toISOString()],
        );
      }

      const updSub = await client.query<SubscriptionRow>(
        `UPDATE subscriptions
         SET state = 'grace',
             payment_status = 'grace',
             current_plan_code = $3,
             current_plan_version_id = $4,
             scheduled_plan_code = CASE WHEN $5::boolean THEN NULL ELSE scheduled_plan_code END,
             scheduled_plan_version_id = CASE WHEN $5::boolean THEN NULL ELSE scheduled_plan_version_id END,
             version = version + 1,
             updated_at = now()
         WHERE restaurant_id = $1 AND id = $2
         RETURNING id, restaurant_id, current_plan_version_id, current_plan_code,
                   scheduled_plan_version_id, scheduled_plan_code, billing_anchor_day,
                   state, payment_status, trial_started_at, trial_ends_at,
                   current_cycle_id, next_prepaid_cycle_id, version`,
        [
          restaurantId,
          sub.id,
          clockEval.nextEffectivePlanCode,
          nextPlanVersionId,
          clockEval.clearScheduledPlan,
        ],
      );
      sub = updSub.rows[0]!;
    } else if (clockEval.nextState === "restricted") {
      if (currentCycle) {
        await client.query(
          `UPDATE subscription_cycles
           SET paid_state = 'unpaid',
               grace_ends_at = COALESCE(grace_ends_at, $3::timestamptz),
               updated_at = now()
           WHERE restaurant_id = $1 AND id = $2`,
          [
            restaurantId,
            currentCycle.id,
            clockEval.enterGraceEndsAtUtc ? clockEval.enterGraceEndsAtUtc.toISOString() : null,
          ],
        );
      }

      const updSub = await client.query<SubscriptionRow>(
        `UPDATE subscriptions
         SET state = 'restricted',
             payment_status = 'unpaid',
             current_plan_code = $3,
             current_plan_version_id = $4,
             scheduled_plan_code = CASE WHEN $5::boolean THEN NULL ELSE scheduled_plan_code END,
             scheduled_plan_version_id = CASE WHEN $5::boolean THEN NULL ELSE scheduled_plan_version_id END,
             version = version + 1,
             updated_at = now()
         WHERE restaurant_id = $1 AND id = $2
         RETURNING id, restaurant_id, current_plan_version_id, current_plan_code,
                   scheduled_plan_version_id, scheduled_plan_code, billing_anchor_day,
                   state, payment_status, trial_started_at, trial_ends_at,
                   current_cycle_id, next_prepaid_cycle_id, version`,
        [
          restaurantId,
          sub.id,
          clockEval.nextEffectivePlanCode,
          nextPlanVersionId,
          clockEval.clearScheduledPlan,
        ],
      );
      sub = updSub.rows[0]!;
    }

    // Réconciliation atomique d'une descente programmée arrivée à échéance (L09 : DEC-029, DEC-036, DEC-052, DEC-053, PLAN-014)
    if (clockEval.clearScheduledPlan) {
      const { applyDueScheduledDowngradeInTx } = await import("./plan-change-engine");
      await applyDueScheduledDowngradeInTx(client, {
        restaurantId,
        subscriptionId: sub.id,
        nowUtc,
      });
    }

    // Synchronisation de la projection restaurants.current_plan_code & quota_cycle_anchor_day
    if (
      rest.current_plan_code !== sub.current_plan_code ||
      Number(rest.quota_cycle_anchor_day) !== Number(sub.billing_anchor_day)
    ) {
      await client.query(
        `UPDATE restaurants
         SET current_plan_code = $2,
             quota_cycle_anchor_day = $3,
             updated_at = now()
         WHERE id = $1`,
        [restaurantId, sub.current_plan_code, sub.billing_anchor_day],
      );
      rest.current_plan_code = sub.current_plan_code;
      rest.quota_cycle_anchor_day = Number(sub.billing_anchor_day);
    }

    await client.query(
      `INSERT INTO subscription_events (
         restaurant_id, subscription_id, actor_user_id, actor_kind,
         from_state, to_state, event_type, metadata_redacted
       )
       VALUES ($1, $2, NULL, 'system', $3, $4, $5, $6::jsonb)`,
      [
        restaurantId,
        sub.id,
        fromState,
        sub.state,
        clockEval.eventType,
        JSON.stringify({
          effectivePlanCode: sub.current_plan_code,
          evaluatedAt: nowUtc.toISOString(),
          activatedPrepaidCycleId: clockEval.activatePrepaidCycleId,
        }),
      ],
    );

    currentCycle = await loadCycleById(client, restaurantId, sub.current_cycle_id);
    nextPrepaidCycle = await loadNextPrepaidCycle(
      client,
      restaurantId,
      sub.id,
      sub.next_prepaid_cycle_id,
    );
  }

  // Toujours maintenir restaurants.current_plan_code aligné avec l'abonnement autoritaire
  if (rest.current_plan_code !== sub.current_plan_code) {
    await client.query(
      `UPDATE restaurants
       SET current_plan_code = $2, updated_at = now()
       WHERE id = $1`,
      [restaurantId, sub.current_plan_code],
    );
    rest.current_plan_code = sub.current_plan_code;
  }

  const fallbackCycleKey = computeMonthlyCycleKey(nowUtc, Number(sub.billing_anchor_day));
  const effectiveAccess = evaluateEffectiveSubscriptionAccess({
    state: sub.state,
    paymentStatus: sub.payment_status,
    effectivePlanCode: sub.current_plan_code,
    currentCycleKey: currentCycle?.cycle_key ?? fallbackCycleKey,
    currentCycleEndsAtUtc: currentCycle ? new Date(currentCycle.ends_at) : null,
  });

  const needsAdminReg =
    sub.state === "restricted" && currentCycle
      ? requiresAdminRegularizationForMissedCycles(
          new Date(currentCycle.ends_at),
          Number(sub.billing_anchor_day),
          nowUtc,
        )
      : false;

  const snapshot: SubscriptionSnapshotDto = {
    id: sub.id,
    state: sub.state,
    paymentStatus: sub.payment_status,
    currentPlanCode: sub.current_plan_code,
    scheduledPlanCode: sub.scheduled_plan_code,
    billingAnchorDay: Number(sub.billing_anchor_day),
    trialStartedAt: sub.trial_started_at ? new Date(sub.trial_started_at).toISOString() : null,
    trialEndsAt: sub.trial_ends_at ? new Date(sub.trial_ends_at).toISOString() : null,
    graceEndsAt: currentCycle?.grace_ends_at
      ? new Date(currentCycle.grace_ends_at).toISOString()
      : null,
    currentCycle: currentCycle ? mapCycleRowToDto(currentCycle) : null,
    nextPrepaidCycle: nextPrepaidCycle ? mapCycleRowToDto(nextPrepaidCycle) : null,
    requiresAdminRegularization: needsAdminReg,
    version: Number(sub.version),
  };

  return {
    restaurant: {
      id: rest.id,
      organizationId: rest.organization_id,
      name: rest.name,
      slug: rest.slug,
      status: rest.status,
      currentPlanCode: sub.current_plan_code,
      quotaCycleAnchorDay: Number(sub.billing_anchor_day),
      activatedAt: rest.activated_at ? new Date(rest.activated_at).toISOString() : null,
    },
    subscription: snapshot,
    effectivePlanCode: sub.current_plan_code,
    access: {
      effectivePlanCode: effectiveAccess.effectivePlanCode,
      entitlements: effectiveAccess.entitlements,
      canCreateNewReservations:
        effectiveAccess.canCreateNewReservations &&
        rest.status !== "suspended" &&
        rest.status !== "closed",
      canManageExistingReservations:
        effectiveAccess.canManageExistingReservations && rest.status !== "closed",
      quotaMode: effectiveAccess.quotaMode,
      quotaCycleKey: effectiveAccess.quotaCycleKey,
    },
  };
}

/**
 * Évalue la préparation minimale d'un restaurant avant activation (`PLAN-001`, `DEC-003`) :
 * au moins 1 service actif, 1 zone active et 1 table active dans une zone active.
 */
export async function loadRestaurantActivationReadiness(
  client: PoolClient,
  restaurantId: string,
): Promise<{
  isConfiguredForActivation: boolean;
  activeSchedulesCount: number;
  activeZonesCount: number;
  activeTablesCount: number;
  missingSteps: string[];
}> {
  const res = await client.query<{
    active_schedules: number;
    active_zones: number;
    active_tables: number;
  }>(
    `SELECT
       (SELECT count(*)::int FROM service_schedules WHERE restaurant_id = $1 AND is_active = true) AS active_schedules,
       (SELECT count(*)::int FROM zones WHERE restaurant_id = $1 AND is_active = true) AS active_zones,
       (SELECT count(*)::int
        FROM dining_tables t
        INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
        WHERE t.restaurant_id = $1 AND t.is_active = true AND z.is_active = true) AS active_tables`,
    [restaurantId],
  );

  const row = res.rows[0] ?? { active_schedules: 0, active_zones: 0, active_tables: 0 };
  const activeSchedulesCount = Number(row.active_schedules);
  const activeZonesCount = Number(row.active_zones);
  const activeTablesCount = Number(row.active_tables);

  const missingSteps: string[] = [];
  if (activeSchedulesCount < 1) {
    missingSteps.push("Configurer au moins un service actif (horaires d'ouverture).");
  }
  if (activeZonesCount < 1) {
    missingSteps.push("Créer au moins une zone de salle active.");
  }
  if (activeTablesCount < 1) {
    missingSteps.push("Créer au moins une table active rattachée à une zone active.");
  }

  return {
    isConfiguredForActivation: missingSteps.length === 0,
    activeSchedulesCount,
    activeZonesCount,
    activeTablesCount,
    missingSteps,
  };
}

/**
 * Activation transactionnelle atomique d'un établissement (`PLAN-001`, `PLAN-002`, `PLAN-003`, `DEC-003`, `DEC-016`).
 * Ordre canonique des verrous anti-course & anti-deadlock (`05_Machines_a_etats.md §10`) :
 *   1. `organizations FOR UPDATE` (garantit strictement 1 seul essai Pro 14j par organisation même en concurrence)
 *   2. `restaurants FOR UPDATE`
 *   3. Création atomique de `subscriptions` + `subscription_cycles` + `subscription_events`.
 */
export async function activateRestaurantWithTrialCheckInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actorUserId: string;
    nowUtc?: Date | undefined;
  },
): Promise<ActivateRestaurantResponseData> {
  const nowUtc = params.nowUtc ?? new Date();

  // Résout l'organization_id avant verrouillage dans l'ordre canonique organizations -> restaurants
  const preRes = await client.query<{ organization_id: string }>(
    `SELECT organization_id FROM restaurants WHERE id = $1`,
    [params.restaurantId],
  );
  const orgId = preRes.rows[0]?.organization_id;
  if (!orgId) {
    throw new SubscriptionEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  // 1. Verrou atomique sur l'organisation (DEC-016 : 1 seul essai automatique par organisation)
  const orgRes = await client.query<{
    id: string;
    name: string;
    trial_claimed_at: Date | null;
  }>(
    `SELECT id, name, trial_claimed_at
     FROM organizations
     WHERE id = $1
     FOR UPDATE`,
    [orgId],
  );
  const org = orgRes.rows[0];
  if (!org) {
    throw new SubscriptionEngineError(404, "NOT_FOUND", "Organisation introuvable.");
  }

  // 2. Verrou sur le restaurant
  const restRes = await client.query<RestaurantRow>(
    `SELECT id, organization_id, name, slug, status, current_plan_code,
            quota_cycle_anchor_day, activated_at
     FROM restaurants
     WHERE id = $1
     FOR UPDATE`,
    [params.restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new SubscriptionEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const existingSub = await client.query<{ id: string }>(
    `SELECT id FROM subscriptions WHERE restaurant_id = $1 LIMIT 1`,
    [params.restaurantId],
  );
  if (existingSub.rows[0] || rest.status !== "draft") {
    throw new SubscriptionEngineError(
      409,
      "CONFLICT",
      "Cet établissement est déjà activé et dispose déjà d'un état commercial.",
    );
  }

  // 3. Vérification stricte de la configuration minimale avant démarrage d'essai (PLAN-001, DEC-003)
  const readiness = await loadRestaurantActivationReadiness(client, params.restaurantId);
  if (!readiness.isConfiguredForActivation) {
    throw new SubscriptionEngineError(
      422,
      "BUSINESS_RULE",
      `Configuration incomplète avant activation : ${readiness.missingSteps.join(" ")}`,
    );
  }

  const anchorDay = nowUtc.getUTCDate();
  const trialGranted = org.trial_claimed_at === null;

  if (trialGranted) {
    // PLAN-002 : premier restaurant de l'organisation -> essai Pro 14 jours sans carte bancaire
    const trialEndsAt = computeTrialEndsAtUtc(nowUtc);
    const trialCycleKey = formatUtcCycleKey(nowUtc);

    await client.query(
      `UPDATE organizations
       SET trial_claimed_at = $2::timestamptz,
           updated_at = now()
       WHERE id = $1`,
      [org.id, nowUtc.toISOString()],
    );

    const subIns = await client.query<{ id: string }>(
      `INSERT INTO subscriptions (
         restaurant_id, current_plan_version_id, current_plan_code,
         billing_anchor_day, state, payment_status,
         trial_started_at, trial_ends_at, version
       )
       VALUES ($1, $2, 'pro', $3, 'trial', 'trial', $4::timestamptz, $5::timestamptz, 1)
       RETURNING id`,
      [
        params.restaurantId,
        PLAN_VERSION_IDS_V1.pro,
        anchorDay,
        nowUtc.toISOString(),
        trialEndsAt.toISOString(),
      ],
    );
    const subId = subIns.rows[0]!.id;

    const cycleIns = await client.query<{ id: string }>(
      `INSERT INTO subscription_cycles (
         restaurant_id, subscription_id, plan_version_id, plan_code,
         cycle_key, starts_at, ends_at, paid_state, is_prepaid_future
       )
       VALUES ($1, $2, $3, 'pro', $4, $5::timestamptz, $6::timestamptz, 'trial', false)
       RETURNING id`,
      [
        params.restaurantId,
        subId,
        PLAN_VERSION_IDS_V1.pro,
        trialCycleKey,
        nowUtc.toISOString(),
        trialEndsAt.toISOString(),
      ],
    );
    const cycleId = cycleIns.rows[0]!.id;

    await client.query(
      `UPDATE subscriptions
       SET current_cycle_id = $3, updated_at = now()
       WHERE restaurant_id = $1 AND id = $2`,
      [params.restaurantId, subId, cycleId],
    );

    await client.query(
      `UPDATE restaurants
       SET status = 'active',
           current_plan_code = 'pro',
           quota_cycle_anchor_day = $2,
           activated_at = $3::timestamptz,
           updated_at = now()
       WHERE id = $1`,
      [params.restaurantId, anchorDay, nowUtc.toISOString()],
    );

    await client.query(
      `INSERT INTO subscription_events (
         restaurant_id, subscription_id, actor_user_id, actor_kind,
         from_state, to_state, event_type, metadata_redacted
       )
       VALUES ($1, $2, $3, 'staff', NULL, 'trial', 'trial_started_on_activation', $4::jsonb)`,
      [
        params.restaurantId,
        subId,
        params.actorUserId,
        JSON.stringify({
          trialDurationDays: 14,
          trialEndsAt: trialEndsAt.toISOString(),
          organizationId: org.id,
        }),
      ],
    );
  } else {
    // PLAN-003 (DEC-016) : l'organisation a déjà consommé son essai automatique -> aucun nouvel essai -> restricted
    const targetPlan = rest.current_plan_code;
    const subIns = await client.query<{ id: string }>(
      `INSERT INTO subscriptions (
         restaurant_id, current_plan_version_id, current_plan_code,
         billing_anchor_day, state, payment_status,
         trial_started_at, trial_ends_at, version
       )
       VALUES ($1, $2, $3, $4, 'restricted', 'unpaid', NULL, NULL, 1)
       RETURNING id`,
      [params.restaurantId, PLAN_VERSION_IDS_V1[targetPlan], targetPlan, anchorDay],
    );
    const subId = subIns.rows[0]!.id;

    await client.query(
      `UPDATE restaurants
       SET status = 'active',
           quota_cycle_anchor_day = $2,
           activated_at = $3::timestamptz,
           updated_at = now()
       WHERE id = $1`,
      [params.restaurantId, anchorDay, nowUtc.toISOString()],
    );

    await client.query(
      `INSERT INTO subscription_events (
         restaurant_id, subscription_id, actor_user_id, actor_kind,
         from_state, to_state, event_type, metadata_redacted
       )
       VALUES ($1, $2, $3, 'staff', NULL, 'restricted', 'activated_without_trial_restricted', $4::jsonb)`,
      [
        params.restaurantId,
        subId,
        params.actorUserId,
        JSON.stringify({
          organizationId: org.id,
          trialClaimedAt: org.trial_claimed_at ? new Date(org.trial_claimed_at).toISOString() : null,
        }),
      ],
    );
  }

  await client.query(
    `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
     VALUES ($1, $2, 'restaurant_activated', 'medium', 'success', $3::jsonb)`,
    [
      params.restaurantId,
      params.actorUserId,
      JSON.stringify({ trialGranted, organizationId: org.id }),
    ],
  );

  const synced = await syncAndLoadRestaurantSubscriptionInTx(client, params.restaurantId, {
    nowUtc,
    lockRestaurant: false,
  });
  if (!synced || !synced.subscription) {
    throw new SubscriptionEngineError(404, "NOT_FOUND", "Abonnement introuvable après activation.");
  }

  return {
    restaurantId: params.restaurantId,
    status: "active",
    activatedAt: synced.restaurant.activatedAt ?? nowUtc.toISOString(),
    trialGranted,
    reason: trialGranted
      ? "pro_trial_14d_granted"
      : "organization_trial_already_used_restricted",
    subscription: synced.subscription,
    effectiveAccess: synced.access,
  };
}

/**
 * Charge le catalogue officiel des 3 plans depuis PostgreSQL (`plans` + `plan_versions`).
 * Garantit DEC-076 : `priceAmount = null`, `priceApproved = false` tant que non validé.
 */
export async function loadPlansCatalogFromDb(client: PoolClient): Promise<PlanCatalogItemDto[]> {
  const res = await client.query<{
    code: PlanCode;
    label: string;
    version: number;
    entitlements: PlanEntitlementSpec;
    price_amount: number | null;
    currency: "XOF";
    price_approved: boolean;
  }>(
    `SELECT p.code, p.label, pv.version, pv.entitlements, pv.price_amount, pv.currency, pv.price_approved
     FROM plans p
     INNER JOIN LATERAL (
       SELECT version, entitlements, price_amount, currency, price_approved
       FROM plan_versions
       WHERE plan_id = p.id
       ORDER BY version DESC
       LIMIT 1
     ) pv ON true
     WHERE p.is_active = true
     ORDER BY CASE p.code WHEN 'starter' THEN 1 WHEN 'pro' THEN 2 ELSE 3 END ASC`,
  );

  return res.rows.map((r) => ({
    code: r.code,
    label: r.label,
    version: Number(r.version),
    priceAmount: r.price_amount !== null ? Number(r.price_amount) : null,
    currency: r.currency,
    priceApproved: r.price_approved,
    entitlements: r.entitlements,
  }));
}
