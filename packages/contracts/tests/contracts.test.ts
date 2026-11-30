import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  API_ERROR_CODES,
  isDelegableToCustomRole,
  PROTECTED_PERMISSION_CODES,
} from "../src/index";

describe("@ros/contracts — invariants RBAC et codes d'erreur V4.2", () => {
  it("empêche strictement la délégation des droits protégés (DEC-039) et de la portabilité (DEC-081)", () => {
    expect(isDelegableToCustomRole("ownership:transfer")).toBe(false);
    expect(isDelegableToCustomRole("billing:change")).toBe(false);
    expect(isDelegableToCustomRole("payment_method:manage")).toBe(false);
    expect(isDelegableToCustomRole("integration_secret:manage")).toBe(false);
    expect(isDelegableToCustomRole("protected_rights:admin")).toBe(false);
    expect(isDelegableToCustomRole("data:export")).toBe(false);
    expect(isDelegableToCustomRole("data:import:commit")).toBe(false);
  });

  it("sépare data:export (portabilité universelle protégée) de report:export (rapport analytique)", () => {
    expect(PROTECTED_PERMISSION_CODES.has("data:export")).toBe(true);
    expect(PROTECTED_PERMISSION_CODES.has("report:export")).toBe(false);
    expect(isDelegableToCustomRole("report:export")).toBe(true);
  });

  it("inclut les codes d'erreur socle V4.1 et portabilité V4.2", () => {
    expect(API_ERROR_CODES).toContain("CONFLICT");
    expect(API_ERROR_CODES).toContain("LINK_EXPIRED");
    expect(API_ERROR_CODES).toContain("STARTER_QUOTA_EXCEEDED");
    expect(API_ERROR_CODES).toContain("IMPORT_PREVIEW_STALE");
    expect(API_ERROR_CODES).toContain("DATA_PORTABILITY_FORBIDDEN");
  });

  it("expose intégralement les routes, filtres, permissions et schémas L06 dans docs/openapi/openapi.v1.json", () => {
    const specPath = path.resolve(import.meta.dirname, "../../../docs/openapi/openapi.v1.json");
    const spec = JSON.parse(readFileSync(specPath, "utf8")) as {
      openapi: string;
      info: { version: string };
      paths: Record<string, Record<string, { parameters?: Array<{ name: string }>; responses?: Record<string, unknown>; "x-required-permissions"?: string[] }>>;
      components: { schemas: Record<string, unknown> };
    };

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.version).toBe("1.14.0-web-audit-freeze");

    // UX-02 : enregistrement versionné du plan de salle 2D (permission, formules, conflit 409)
    const floorLayoutPut = spec.paths["/restaurants/{restaurantId}/zones/{zoneId}/floor-layout"]?.put;
    expect(floorLayoutPut?.["x-required-permissions"]).toEqual(["table:write"]);
    expect(Object.keys(floorLayoutPut?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "401", "403", "404", "409"]),
    );

    // UAT : replanification atomique des réservations (permission, conflit 409, état non éligible 422)
    const reschedulePost =
      spec.paths["/restaurants/{restaurantId}/reservations/{reservationId}/reschedule"]?.post;
    expect(reschedulePost?.["x-required-permissions"]).toEqual(["reservation:update"]);
    expect(Object.keys(reschedulePost?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "403", "409", "422"]),
    );

    const dashGet = spec.paths["/restaurants/{restaurantId}/dashboard"]?.get;
    expect(dashGet).toBeDefined();
    expect(dashGet?.["x-required-permissions"]).toContain("dashboard:read");
    expect(dashGet?.parameters?.map((p) => p.name)).toEqual(
      expect.arrayContaining(["restaurantId", "date", "serviceId", "range"]),
    );
    expect(Object.keys(dashGet?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "400", "401", "403", "404"]),
    );

    const resListGet = spec.paths["/restaurants/{restaurantId}/reservations"]?.get;
    expect(resListGet?.parameters?.map((p) => p.name)).toEqual(
      expect.arrayContaining([
        "date",
        "dateFrom",
        "dateTo",
        "serviceId",
        "zoneId",
        "state",
        "search",
        "limit",
      ]),
    );

    const resDetailGet = spec.paths["/restaurants/{restaurantId}/reservations/{reservationId}"]?.get;
    expect(resDetailGet?.["x-required-permissions"]).toContain("reservation:read");

    const tablesGet = spec.paths["/restaurants/{restaurantId}/tables"]?.get;
    expect(tablesGet?.parameters?.map((p) => p.name)).toEqual(
      expect.arrayContaining(["includeOccupancy", "date", "serviceId", "time"]),
    );

    expect(spec.components.schemas).toHaveProperty("DashboardResponse");
    expect(spec.components.schemas).toHaveProperty("ReservationsListResponse");
    expect(spec.components.schemas).toHaveProperty("ReservationDetailResponse");
    expect(spec.components.schemas).toHaveProperty("ReservationEvent");
    expect(spec.components.schemas).toHaveProperty("TablesFloorResponse");
    expect(spec.components.schemas).toHaveProperty("FloorTableOccupancyStatus");

    // Contrats L07 — Abonnements, cycles et activation
    const subGet = spec.paths["/restaurants/{restaurantId}/subscription"]?.get;
    expect(subGet).toBeDefined();
    expect(subGet?.["x-required-permissions"]).toEqual(
      expect.arrayContaining(["dashboard:read", "billing:change"]),
    );

    const cyclesGet = spec.paths["/restaurants/{restaurantId}/subscription/cycles"]?.get;
    expect(cyclesGet).toBeDefined();
    expect(cyclesGet?.["x-required-permissions"]).toEqual(["billing:change"]);

    const activatePost = spec.paths["/restaurants/{restaurantId}/activate"]?.post;
    expect(activatePost).toBeDefined();
    expect(activatePost?.["x-required-permissions"]).toEqual(["billing:change"]);
    expect(Object.keys(activatePost?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "401", "403", "404", "409", "422"]),
    );

    expect(spec.components.schemas).toHaveProperty("SubscriptionState");
    expect(spec.components.schemas).toHaveProperty("SubscriptionCycle");
    expect(spec.components.schemas).toHaveProperty("SubscriptionEvent");
    expect(spec.components.schemas).toHaveProperty("SubscriptionOverviewResponse");
    expect(spec.components.schemas).toHaveProperty("SubscriptionCyclesResponse");
    expect(spec.components.schemas).toHaveProperty("ActivateRestaurantResponse");

    // Contrats L08 — Commandes, paiements, webhooks signés & facturation
    const renewalPost = spec.paths["/restaurants/{restaurantId}/subscription/renewal-order"]?.post;
    expect(renewalPost).toBeDefined();
    expect(renewalPost?.["x-required-permissions"]).toEqual(["billing:change"]);
    expect(Object.keys(renewalPost?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "201", "400", "401", "403", "404", "409", "422"]),
    );

    const ordersGet = spec.paths["/restaurants/{restaurantId}/orders"]?.get;
    expect(ordersGet?.["x-required-permissions"]).toEqual(["billing:change"]);

    const orderDetailGet = spec.paths["/restaurants/{restaurantId}/orders/{orderId}"]?.get;
    expect(orderDetailGet?.["x-required-permissions"]).toEqual(["billing:change"]);

    const orderCancelPost = spec.paths["/restaurants/{restaurantId}/orders/{orderId}/cancel"]?.post;
    expect(orderCancelPost?.["x-required-permissions"]).toEqual(["billing:change"]);

    const webhookPost = spec.paths["/providers/jeko/webhook"]?.post;
    expect(webhookPost).toBeDefined();
    expect(Object.keys(webhookPost?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "400", "401", "404", "409"]),
    );

    expect(spec.components.schemas).toHaveProperty("OrderState");
    expect(spec.components.schemas).toHaveProperty("OrderItem");
    expect(spec.components.schemas).toHaveProperty("BillingDocumentItem");
    expect(spec.components.schemas).toHaveProperty("CreateRenewalOrderResponse");
    expect(spec.components.schemas).toHaveProperty("OrdersListResponse");
    expect(spec.components.schemas).toHaveProperty("OrderDetailResponse");
    expect(spec.components.schemas).toHaveProperty("WebhookProcessResponse");

    // Contrats L09 — Upgrades, Downgrades programmés & Super Administration Financière SaaS
    const upgradePost = spec.paths["/restaurants/{restaurantId}/subscription/upgrade-order"]?.post;
    expect(upgradePost?.["x-required-permissions"]).toEqual(["billing:change"]);
    expect(Object.keys(upgradePost?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "201", "401", "403", "409", "422", "503"]),
    );

    const regOrderPost =
      spec.paths["/restaurants/{restaurantId}/subscription/regularization-order"]?.post;
    expect(regOrderPost?.["x-required-permissions"]).toEqual(["billing:change"]);

    const downgradeGet =
      spec.paths["/restaurants/{restaurantId}/subscription/downgrade-request"]?.get;
    const downgradePost =
      spec.paths["/restaurants/{restaurantId}/subscription/downgrade-request"]?.post;
    expect(downgradeGet?.["x-required-permissions"]).toEqual(["billing:change"]);
    expect(downgradePost?.["x-required-permissions"]).toEqual(["billing:change"]);
    expect(Object.keys(downgradePost?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "201", "401", "403", "409", "422"]),
    );

    const downgradeCancel =
      spec.paths["/restaurants/{restaurantId}/subscription/downgrade-request/cancel"]?.post;
    expect(downgradeCancel?.["x-required-permissions"]).toEqual(["billing:change"]);

    const tenantFinGet = spec.paths["/restaurants/{restaurantId}/financial-resolutions"]?.get;
    expect(tenantFinGet?.["x-required-permissions"]).toEqual(["billing:change"]);

    const tenantFinAck =
      spec.paths["/restaurants/{restaurantId}/financial-resolutions/{resolutionId}/acknowledge"]
        ?.post;
    expect(tenantFinAck?.["x-required-permissions"]).toEqual(["billing:change"]);

    const adminFinGet = spec.paths["/admin/financial-resolutions"]?.get;
    const adminFinPost = spec.paths["/admin/financial-resolutions"]?.post;
    const adminFinPropose = spec.paths["/admin/financial-resolutions/{resolutionId}/propose"]?.post;
    const adminFinClose = spec.paths["/admin/financial-resolutions/{resolutionId}/close"]?.post;
    expect(adminFinGet?.["x-required-permissions"]).toEqual(["saas_admin"]);
    expect(adminFinPost?.["x-required-permissions"]).toEqual(["saas_admin"]);
    expect(adminFinPropose?.["x-required-permissions"]).toEqual(["saas_admin"]);
    expect(adminFinClose?.["x-required-permissions"]).toEqual(["saas_admin"]);

    expect(spec.components.schemas).toHaveProperty("PlanChangeRequestItem");
    expect(spec.components.schemas).toHaveProperty("DowngradeOverviewResponse");
    expect(spec.components.schemas).toHaveProperty("ScheduleDowngradeResponse");
    expect(spec.components.schemas).toHaveProperty("FinancialResolutionItem");
    expect(spec.components.schemas).toHaveProperty("FinancialResolutionsListResponse");
    expect(spec.components.schemas).toHaveProperty("AdminFinancialResolutionsResponse");

    // Contrats L10 — Notifications, Outbox transactionnelle & Rappels uniques
    const notifGet = spec.paths["/restaurants/{restaurantId}/notifications"]?.get;
    expect(notifGet?.["x-required-permissions"]).toEqual(["dashboard:read"]);
    const notifProcessPost = spec.paths["/restaurants/{restaurantId}/notifications/process"]?.post;
    expect(notifProcessPost?.["x-required-permissions"]).toEqual(["schedule:write"]);
    expect(Object.keys(notifProcessPost?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "401", "403", "503"]),
    );
    const reminderSchedulePost =
      spec.paths["/restaurants/{restaurantId}/notifications/reminders/{reservationId}/schedule"]
        ?.post;
    expect(reminderSchedulePost?.["x-required-permissions"]).toEqual(["schedule:write"]);
    expect(Object.keys(reminderSchedulePost?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "201", "401", "403", "404", "422"]),
    );

    expect(spec.components.schemas).toHaveProperty("NotificationOutboxItem");
    expect(spec.components.schemas).toHaveProperty("ReminderIntentItem");
    expect(spec.components.schemas).toHaveProperty("NotificationsOverviewResponse");
    expect(spec.components.schemas).toHaveProperty("ProcessNotificationsResponse");
    expect(spec.components.schemas).toHaveProperty("ScheduleReminderResponse");

    // Contrats L11 — Portabilité Import/Export (DEC-081..090)
    expect(spec.paths["/restaurants/{restaurantId}/data/imports"]?.get?.["x-required-permissions"]).toEqual(["data:import"]);
    expect(spec.paths["/restaurants/{restaurantId}/data/imports"]?.post?.["x-required-permissions"]).toEqual(["data:import"]);
    expect(spec.paths["/restaurants/{restaurantId}/data/imports/{jobId}/preview"]?.post?.["x-required-permissions"]).toEqual(["data:import"]);
    expect(spec.paths["/restaurants/{restaurantId}/data/imports/{jobId}/commit"]?.post?.["x-required-permissions"]).toEqual(["data:import:commit"]);
    expect(spec.paths["/restaurants/{restaurantId}/data/exports"]?.post?.["x-required-permissions"]).toEqual(["data:export"]);
    expect(spec.paths["/restaurants/{restaurantId}/data/exports/{jobId}/download-link"]?.post?.["x-required-permissions"]).toEqual(["data:export:download"]);

    // Contrats L12 — CRM, Rapports Premium, Audit & Super Administration
    expect(spec.paths["/restaurants/{restaurantId}/customers"]?.get?.["x-required-permissions"]).toEqual(["customer:read"]);
    expect(spec.paths["/restaurants/{restaurantId}/reports"]?.get?.["x-required-permissions"]).toEqual(["report:read"]);
    expect(spec.paths["/restaurants/{restaurantId}/reports/{reportId}/shares"]?.post?.["x-required-permissions"]).toEqual(["report:share"]);
    expect(spec.paths["/restaurants/{restaurantId}/reports/{reportId}/export"]?.post?.["x-required-permissions"]).toEqual(["report:export"]);
    expect(spec.paths["/restaurants/{restaurantId}/audit"]?.get?.["x-required-permissions"]).toEqual(["audit:read"]);
    expect(spec.paths["/admin/organizations"]?.get?.["x-required-permissions"]).toEqual(["saas_admin"]);
    expect(spec.paths["/admin/restaurants"]?.get?.["x-required-permissions"]).toEqual(["saas_admin"]);
    expect(spec.paths["/admin/incidents"]?.get?.["x-required-permissions"]).toEqual(["saas_admin"]);
  });
});
