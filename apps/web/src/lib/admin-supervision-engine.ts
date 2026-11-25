import "server-only";
import type {
  AdminIncidentItemDto,
  AdminIncidentsListData,
  AdminOrganizationsListData,
  AdminRestaurantsListData,
} from "@ros/contracts";
import type { Pool, PoolClient } from "@ros/db";

/**
 * Vérifie côté serveur que l'utilisateur est un administrateur SaaS ACTIF dans `saas_admins`.
 * Un utilisateur non-admin ou suspendu reçoit systématiquement `false` -> `403 FORBIDDEN`.
 */
export async function isActiveSaasAdmin(pool: Pool, userId: string): Promise<boolean> {
  const res = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM saas_admins WHERE user_id = $1 AND status = 'active' LIMIT 1`,
    [userId],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Super Administration Opérationnelle — Lecture seule des organisations (04_Contrats_API.md §H).
 * Exécutée exclusivement sous `withSaasAdminTransaction` (politique SELECT FOR SELECT uniquement).
 */
export async function listAdminOrganizationsInTx(
  client: PoolClient,
  params: { search?: string | undefined; status?: string | undefined; limit: number },
): Promise<AdminOrganizationsListData> {
  const conditions: string[] = ["1=1"];
  const values: unknown[] = [];
  let idx = 1;

  if (params.search && params.search.trim().length > 0) {
    conditions.push(`o.name ILIKE $${idx++}`);
    values.push(`%${params.search.trim()}%`);
  }
  if (params.status && ["active", "suspended", "closed"].includes(params.status)) {
    conditions.push(`o.status = $${idx++}`);
    values.push(params.status);
  }

  const limit = Math.min(Math.max(params.limit, 1), 100);
  values.push(limit);

  const res = await client.query<{
    id: string;
    name: string;
    status: "active" | "suspended" | "closed";
    trial_claimed_at: Date | null;
    restaurants_count: number;
    created_at: Date;
  }>(
    `SELECT o.id,
            o.name,
            o.status,
            o.trial_claimed_at,
            count(r.id)::int AS restaurants_count,
            o.created_at
     FROM organizations o
     LEFT JOIN restaurants r ON r.organization_id = o.id
     WHERE ${conditions.join(" AND ")}
     GROUP BY o.id
     ORDER BY o.created_at DESC
     LIMIT $${idx}`,
    values,
  );

  const totalRes = await client.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM organizations`,
  );

  return {
    totalCount: totalRes.rows[0]?.total ?? res.rows.length,
    organizations: res.rows.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      trialClaimedAt: row.trial_claimed_at ? new Date(row.trial_claimed_at).toISOString() : null,
      restaurantsCount: row.restaurants_count,
      createdAt: new Date(row.created_at).toISOString(),
    })),
  };
}

/**
 * Super Administration Opérationnelle — Lecture seule des restaurants & états commerciaux (04_Contrats_API.md §H).
 */
export async function listAdminRestaurantsInTx(
  client: PoolClient,
  params: { search?: string | undefined; status?: string | undefined; limit: number },
): Promise<AdminRestaurantsListData> {
  const conditions: string[] = ["1=1"];
  const values: unknown[] = [];
  let idx = 1;

  if (params.search && params.search.trim().length > 0) {
    conditions.push(`(r.name ILIKE $${idx} OR r.slug ILIKE $${idx} OR o.name ILIKE $${idx})`);
    values.push(`%${params.search.trim()}%`);
    idx++;
  }
  if (params.status && ["draft", "active", "suspended", "closed"].includes(params.status)) {
    conditions.push(`r.status = $${idx++}`);
    values.push(params.status);
  }

  const limit = Math.min(Math.max(params.limit, 1), 100);
  values.push(limit);

  const res = await client.query<{
    id: string;
    organization_id: string;
    organization_name: string;
    slug: string;
    name: string;
    timezone: string;
    status: "draft" | "active" | "suspended" | "closed";
    current_plan_code: "starter" | "pro" | "premium";
    subscription_state: "trial" | "active" | "grace" | "restricted" | "closed" | null;
    payment_status: "trial" | "paid" | "grace" | "unpaid" | null;
    activated_at: Date | null;
    created_at: Date;
  }>(
    `SELECT r.id,
            r.organization_id,
            o.name AS organization_name,
            r.slug,
            r.name,
            r.timezone,
            r.status,
            r.current_plan_code,
            s.state AS subscription_state,
            s.payment_status,
            r.activated_at,
            r.created_at
     FROM restaurants r
     INNER JOIN organizations o ON o.id = r.organization_id
     LEFT JOIN subscriptions s ON s.restaurant_id = r.id
     WHERE ${conditions.join(" AND ")}
     ORDER BY r.created_at DESC
     LIMIT $${idx}`,
    values,
  );

  const totalRes = await client.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM restaurants`,
  );

  return {
    totalCount: totalRes.rows[0]?.total ?? res.rows.length,
    restaurants: res.rows.map((row) => ({
      id: row.id,
      organizationId: row.organization_id,
      organizationName: row.organization_name,
      slug: row.slug,
      name: row.name,
      timezone: row.timezone,
      status: row.status,
      currentPlanCode: row.current_plan_code,
      subscriptionState: row.subscription_state,
      paymentStatus: row.payment_status,
      activatedAt: row.activated_at ? new Date(row.activated_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
    })),
  };
}

/**
 * Super Administration Opérationnelle — Flux consolidé lecture seule des incidents plateforme (04_Contrats_API.md §H).
 * Aucun contournement financier, aucune activation directe ni marquage payé manuel.
 */
export async function listAdminIncidentsInTx(
  client: PoolClient,
  params: { limit: number },
): Promise<AdminIncidentsListData> {
  const limit = Math.min(Math.max(params.limit, 1), 100);

  const finRes = await client.query<{
    id: string;
    restaurant_id: string;
    restaurant_name: string | null;
    case_reference: string;
    case_type: string;
    status: string;
    created_at: Date;
  }>(
    `SELECT fr.id, fr.restaurant_id, r.name AS restaurant_name,
            fr.case_reference, fr.case_type, fr.status, fr.created_at
     FROM financial_resolutions fr
     LEFT JOIN restaurants r ON r.id = fr.restaurant_id
     WHERE fr.status IN ('open', 'proposed', 'owner_acknowledged')
     ORDER BY fr.created_at DESC
     LIMIT 30`,
  );

  const payRes = await client.query<{
    id: string;
    restaurant_id: string | null;
    restaurant_name: string | null;
    provider: string;
    process_status: string;
    signature_valid: boolean;
    received_at: Date;
  }>(
    `SELECT pe.id, pe.restaurant_id, r.name AS restaurant_name,
            pe.provider, pe.process_status, pe.signature_valid, pe.received_at
     FROM payment_events pe
     LEFT JOIN restaurants r ON r.id = pe.restaurant_id
     WHERE pe.signature_valid = false
        OR pe.process_status NOT IN ('processed', 'duplicate_ignored')
     ORDER BY pe.received_at DESC
     LIMIT 30`,
  );

  const secRes = await client.query<{
    id: string;
    restaurant_id: string | null;
    restaurant_name: string | null;
    event_type: string;
    risk_level: string;
    outcome: string;
    created_at: Date;
  }>(
    `SELECT se.id, se.restaurant_id, r.name AS restaurant_name,
            se.event_type, se.risk_level, se.outcome, se.created_at
     FROM security_events se
     LEFT JOIN restaurants r ON r.id = se.restaurant_id
     WHERE se.risk_level IN ('high', 'critical') OR se.outcome IN ('denied', 'failed')
     ORDER BY se.created_at DESC
     LIMIT 30`,
  );

  const ownRes = await client.query<{
    id: string;
    restaurant_id: string;
    restaurant_name: string | null;
    state: string;
    created_at: Date;
  }>(
    `SELECT orc.id, orc.restaurant_id, r.name AS restaurant_name,
            orc.state, orc.created_at
     FROM ownership_recovery_cases orc
     LEFT JOIN restaurants r ON r.id = orc.restaurant_id
     WHERE orc.state IN ('open', 'first_approved')
     ORDER BY orc.created_at DESC
     LIMIT 20`,
  );

  const incidents: AdminIncidentItemDto[] = [
    ...finRes.rows.map((r) => ({
      id: `fin:${r.id}`,
      category: "financial_resolution" as const,
      severity: "high" as const,
      restaurantId: r.restaurant_id,
      restaurantName: r.restaurant_name,
      summary: `Dossier financier ${r.case_reference} (${r.case_type})`,
      status: r.status,
      occurredAt: new Date(r.created_at).toISOString(),
    })),
    ...payRes.rows.map((r) => ({
      id: `pay:${r.id}`,
      category: "payment_webhook" as const,
      severity: r.signature_valid ? ("high" as const) : ("critical" as const),
      restaurantId: r.restaurant_id,
      restaurantName: r.restaurant_name,
      summary: `Webhook ${r.provider} : ${r.signature_valid ? r.process_status : "signature HMAC invalide"}`,
      status: r.process_status,
      occurredAt: new Date(r.received_at).toISOString(),
    })),
    ...secRes.rows.map((r) => ({
      id: `sec:${r.id}`,
      category: "security_event" as const,
      severity: r.risk_level === "critical" ? ("critical" as const) : ("high" as const),
      restaurantId: r.restaurant_id,
      restaurantName: r.restaurant_name,
      summary: `Événement sécurité ${r.event_type} (${r.outcome})`,
      status: r.outcome,
      occurredAt: new Date(r.created_at).toISOString(),
    })),
    ...ownRes.rows.map((r) => ({
      id: `own:${r.id}`,
      category: "ownership_recovery" as const,
      severity: "high" as const,
      restaurantId: r.restaurant_id,
      restaurantName: r.restaurant_name,
      summary: `Dossier transfert exceptionnel double contrôle`,
      status: r.state,
      occurredAt: new Date(r.created_at).toISOString(),
    })),
  ]
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
    .slice(0, limit);

  return {
    totalCount: incidents.length,
    summary: {
      openFinancialResolutions: finRes.rows.length,
      paymentWebhookAnomalies: payRes.rows.length,
      highRiskSecurityEvents: secRes.rows.length,
      openOwnershipRecoveries: ownRes.rows.length,
    },
    incidents,
    policyNotice:
      "Consultation strictement en lecture seule : aucun contournement financier, aucune activation directe ni marquage payé manuel sans preuve webhook vérifiée (DEC-027, DEC-028, DEC-059).",
  };
}
