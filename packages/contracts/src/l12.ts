import { z } from "zod";

/**
 * Contrats Zod & DTOs Lot 12 (L12) :
 * - CRM Clients (`04_Contrats_API.md §D`, `13_crm_clients.html`)
 * - Rapports Premium Partagés/Readonly & Export CSV sécurisé (`04_Contrats_API.md §G`, `05_rapports_premium.html`)
 * - Journal d'Audit Premium (`04_Contrats_API.md §G`, `14_supervision_premium.html`)
 * - Super Administration Opérationnelle lecture seule (`04_Contrats_API.md §H`)
 */

export const l12PlanCodeSchema = z.enum(["starter", "pro", "premium"]);
export type L12PlanCodeDto = z.infer<typeof l12PlanCodeSchema>;

// ==============================================================================
// 1. CRM CLIENTS (04_Contrats_API.md §D — customer:read / customer:write)
// ==============================================================================

export const CRM_CUSTOMER_TAG_CODES = [
  "vip",
  "regular",
  "allergies",
  "anniversary",
  "corporate",
  "watch_no_show",
] as const;

export const crmCustomerTagSchema = z.enum(CRM_CUSTOMER_TAG_CODES);
export type CrmCustomerTagDto = z.infer<typeof crmCustomerTagSchema>;

export const crmCustomersQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  period: z.enum(["all", "30d", "90d", "365d"]).default("all"),
  tag: z.union([z.literal("all"), crmCustomerTagSchema]).default("all"),
  cursor: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

const crmPhoneE164Schema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s().-]+/g, ""))
  .refine((v) => /^\+[1-9][0-9]{6,15}$/.test(v), {
    message:
      "Numéro de téléphone international requis (ex. +2250701020304 ou +33612345678). Pour un numéro local ivoirien (07…), ajoutez l'indicatif +225.",
  });

export const createCrmCustomerBodySchema = z
  .object({
    name: z.string().trim().min(1, "Nom client requis.").max(120),
    phoneE164: crmPhoneE164Schema.nullable().optional(),
    email: z.string().trim().email("Adresse e-mail invalide.").max(254).nullable().optional(),
    notesRedacted: z.string().trim().max(500).nullable().optional(),
    tags: z.array(crmCustomerTagSchema).max(10).optional(),
    dietaryNotes: z.string().trim().max(300).nullable().optional(),
  })
  .refine((val) => Boolean(val.phoneE164 || val.email), {
    message: "Fournissez au moins un téléphone international (+225…) ou un e-mail valide pour éviter toute fusion ambiguë.",
    path: ["phoneE164"],
  });

export const updateCrmCustomerBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    phoneE164: crmPhoneE164Schema.nullable().optional(),
    email: z.string().trim().email("Adresse e-mail invalide.").max(254).nullable().optional(),
    notesRedacted: z.string().trim().max(500).nullable().optional(),
    tags: z.array(crmCustomerTagSchema).max(10).optional(),
    dietaryNotes: z.string().trim().max(300).nullable().optional(),
  })
  .refine(
    (val) =>
      val.name !== undefined ||
      val.phoneE164 !== undefined ||
      val.email !== undefined ||
      val.notesRedacted !== undefined ||
      val.tags !== undefined ||
      val.dietaryNotes !== undefined,
    { message: "Au moins un champ à mettre à jour est requis." },
  );

export const crmCustomerItemSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  phoneMasked: z.string().nullable(),
  emailMasked: z.string().nullable(),
  phoneE164: z.string().nullable(),
  emailNormalized: z.string().nullable(),
  notesRedacted: z.string().nullable(),
  tags: z.array(crmCustomerTagSchema).default([]),
  dietaryNotes: z.string().nullable().default(null),
  lastVisitAt: z.string().datetime().nullable(),
  completedVisitsCount: z.number().int().nonnegative(),
  totalReservationsCount: z.number().int().nonnegative(),
  noShowCount: z.number().int().nonnegative(),
  totalSpendXof: z.number().int().nonnegative().optional(),
  averageTicketXof: z.number().int().nonnegative().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type CrmCustomerItemDto = z.infer<typeof crmCustomerItemSchema>;

export const crmCustomersListDataSchema = z.object({
  restaurant: z.object({
    id: z.string().uuid(),
    name: z.string(),
    timezone: z.string(),
    planCode: l12PlanCodeSchema,
  }),
  kpis: z.object({
    uniqueCustomers: z.number().int().nonnegative(),
    visitsThisMonth: z.number().int().nonnegative(),
    recurringCustomers: z.number().int().nonnegative(),
  }),
  permissions: z.object({
    canWrite: z.boolean(),
    canExportReports: z.boolean(),
  }),
  customers: z.array(crmCustomerItemSchema),
  pagination: z.object({
    nextCursor: z.string().nullable(),
    limit: z.number().int().positive(),
  }),
});

export type CrmCustomersListData = z.infer<typeof crmCustomersListDataSchema>;

// ==============================================================================
// 2. RAPPORTS PREMIUM PARTAGÉS / READONLY (REPORT-001..005, DEC-040/045/047/050)
// ==============================================================================

export const reportConfigSchema = z.object({
  periodDays: z.union([z.literal(7), z.literal(14), z.literal(30), z.literal(90)]).default(7),
  dateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  dateTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  serviceName: z.string().trim().max(80).nullable().optional(),
  zoneId: z.string().uuid().nullable().optional(),
  stateFilter: z
    .enum([
      "all",
      "active",
      "pending",
      "confirmed",
      "checked_in",
      "seated",
      "completed",
      "canceled",
      "no_show",
      "rejected",
      "expired",
    ])
    .default("all"),
  groupBy: z.enum(["day", "service", "source"]).default("day"),
});

export type ReportConfigDto = z.infer<typeof reportConfigSchema>;

export const createSavedReportBodySchema = z.object({
  title: z.string().trim().min(2, "Titre requis (2 à 120 caractères).").max(120),
  config: reportConfigSchema.default({ periodDays: 7, stateFilter: "all", groupBy: "day" }),
});

export const updateSavedReportBodySchema = z
  .object({
    title: z.string().trim().min(2).max(120).optional(),
    config: reportConfigSchema.optional(),
    expectedVersion: z.number().int().min(1),
  })
  .refine((v) => v.title !== undefined || v.config !== undefined, {
    message: "Indiquez au moins un titre ou une configuration à modifier.",
  });

export const shareReportBodySchema = z.object({
  recipientMembershipId: z.string().uuid("Identifiant de membre destinataire invalide."),
});

export const copySavedReportBodySchema = z.object({
  title: z.string().trim().min(2).max(120).optional(),
});

export const exportReportBodySchema = z.object({
  delimiter: z.enum([",", ";"]).default(","),
  config: reportConfigSchema.optional(),
});

export const reportShareItemSchema = z.object({
  id: z.string().uuid(),
  reportId: z.string().uuid(),
  recipientMembershipId: z.string().uuid(),
  recipientUserId: z.string(),
  recipientName: z.string(),
  recipientRoleLabel: z.string(),
  grantedByUserId: z.string(),
  grantedAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable(),
});

export type ReportShareItemDto = z.infer<typeof reportShareItemSchema>;

export const reportAnalyticsSnapshotSchema = z.object({
  periodLabel: z.string(),
  totalReservations: z.number().int().nonnegative(),
  totalCovers: z.number().int().nonnegative(),
  confirmedOrCompleted: z.number().int().nonnegative(),
  cancellations: z.number().int().nonnegative(),
  noShows: z.number().int().nonnegative(),
  buckets: z.array(
    z.object({
      label: z.string(),
      reservations: z.number().int().nonnegative(),
      covers: z.number().int().nonnegative(),
      cancellations: z.number().int().nonnegative(),
    }),
  ),
});

export type ReportAnalyticsSnapshotDto = z.infer<typeof reportAnalyticsSnapshotSchema>;

export const savedReportItemSchema = z.object({
  id: z.string().uuid(),
  restaurantId: z.string().uuid(),
  creatorUserId: z.string(),
  creatorName: z.string(),
  creatorStatus: z.enum(["active", "suspended", "left", "missing"]),
  title: z.string(),
  config: reportConfigSchema,
  visibility: z.literal("private"),
  historicalReadonly: z.boolean(),
  originalReportId: z.string().uuid().nullable(),
  version: z.number().int().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  scope: z.enum(["own", "shared_with_me", "archive"]),
  shares: z.array(reportShareItemSchema),
  capabilities: z.object({
    canEdit: z.boolean(),
    canShare: z.boolean(),
    canRevokeShare: z.boolean(),
    canCopy: z.boolean(),
    canExport: z.boolean(),
  }),
  analytics: reportAnalyticsSnapshotSchema,
});

export type SavedReportItemDto = z.infer<typeof savedReportItemSchema>;

export const shareableMemberSchema = z.object({
  membershipId: z.string().uuid(),
  userId: z.string(),
  name: z.string(),
  roleLabel: z.string(),
});

export type ShareableMemberDto = z.infer<typeof shareableMemberSchema>;

export const reportsOverviewDataSchema = z.object({
  restaurant: z.object({
    id: z.string().uuid(),
    name: z.string(),
    timezone: z.string(),
    planCode: l12PlanCodeSchema,
  }),
  entitlements: z.object({
    advancedReportsAndExport: z.boolean(),
    savedAndSharedReports: z.boolean(),
  }),
  permissions: z.object({
    canCreate: z.boolean(),
    canEditOwn: z.boolean(),
    canShare: z.boolean(),
    canExport: z.boolean(),
    isPrimaryOwner: z.boolean(),
  }),
  liveAnalytics: reportAnalyticsSnapshotSchema,
  reports: z.array(savedReportItemSchema),
  shareableMembers: z.array(shareableMemberSchema),
  zones: z.array(z.object({ id: z.string().uuid(), name: z.string() })),
});

export type ReportsOverviewData = z.infer<typeof reportsOverviewDataSchema>;

// ==============================================================================
// 3. JOURNAL D'AUDIT PREMIUM (AUDIT-001..002, DEC-041/051/073)
// ==============================================================================

export const auditEventFamilySchema = z.enum([
  "reservation",
  "reassignment",
  "staff",
  "permissions",
  "sensitive_settings",
  "reports",
  "crm",
  "saas_admin",
]);

export type AuditEventFamilyDto = z.infer<typeof auditEventFamilySchema>;

export const auditQuerySchema = z.object({
  family: z.union([z.literal("all"), auditEventFamilySchema]).default("all"),
  actorUserId: z.string().trim().max(128).optional(),
  dateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  dateTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  cursor: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const auditEventItemSchema = z.object({
  id: z.string().uuid(),
  restaurantId: z.string().uuid().nullable(),
  actorUserId: z.string().nullable(),
  actorName: z.string(),
  actorKind: z.enum(["staff", "owner", "guest", "system", "saas_admin"]),
  eventFamily: auditEventFamilySchema,
  action: z.string(),
  objectKind: z.string(),
  objectId: z.string().nullable(),
  diffRedacted: z.record(z.unknown()),
  occurredAt: z.string().datetime(),
});

export type AuditEventItemDto = z.infer<typeof auditEventItemSchema>;

export const premiumAuditListDataSchema = z.object({
  restaurant: z.object({
    id: z.string().uuid(),
    name: z.string(),
    timezone: z.string(),
    planCode: l12PlanCodeSchema,
  }),
  kpis: z.object({
    actionsToday: z.number().int().nonnegative(),
    reservationActions: z.number().int().nonnegative(),
    reassignmentActions: z.number().int().nonnegative(),
    permissionActions: z.number().int().nonnegative(),
  }),
  events: z.array(auditEventItemSchema),
  actors: z.array(z.object({ userId: z.string(), name: z.string() })),
  pagination: z.object({
    nextCursor: z.string().nullable(),
    limit: z.number().int().positive(),
  }),
});

export type PremiumAuditListData = z.infer<typeof premiumAuditListDataSchema>;

// ==============================================================================
// 4. SUPER ADMINISTRATION OPÉRATIONNELLE LECTURE SEULE (04_Contrats_API.md §H)
// ==============================================================================

export const adminListQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.string().trim().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const adminOrganizationItemSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  status: z.enum(["active", "suspended", "closed"]),
  trialClaimedAt: z.string().datetime().nullable(),
  restaurantsCount: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
});

export type AdminOrganizationItemDto = z.infer<typeof adminOrganizationItemSchema>;

export const adminOrganizationsListDataSchema = z.object({
  totalCount: z.number().int().nonnegative(),
  organizations: z.array(adminOrganizationItemSchema),
});

export type AdminOrganizationsListData = z.infer<typeof adminOrganizationsListDataSchema>;

export const adminRestaurantItemSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  organizationName: z.string(),
  slug: z.string(),
  name: z.string(),
  timezone: z.string(),
  status: z.enum(["draft", "active", "suspended", "closed"]),
  currentPlanCode: l12PlanCodeSchema,
  subscriptionState: z.enum(["trial", "active", "grace", "restricted", "closed"]).nullable(),
  paymentStatus: z.enum(["trial", "paid", "grace", "unpaid"]).nullable(),
  activatedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});

export type AdminRestaurantItemDto = z.infer<typeof adminRestaurantItemSchema>;

export const adminRestaurantsListDataSchema = z.object({
  totalCount: z.number().int().nonnegative(),
  restaurants: z.array(adminRestaurantItemSchema),
});

export type AdminRestaurantsListData = z.infer<typeof adminRestaurantsListDataSchema>;

export const adminIncidentItemSchema = z.object({
  id: z.string(),
  category: z.enum([
    "financial_resolution",
    "payment_webhook",
    "security_event",
    "ownership_recovery",
  ]),
  severity: z.enum(["medium", "high", "critical"]),
  restaurantId: z.string().uuid().nullable(),
  restaurantName: z.string().nullable(),
  summary: z.string(),
  status: z.string(),
  occurredAt: z.string().datetime(),
});

export type AdminIncidentItemDto = z.infer<typeof adminIncidentItemSchema>;

export const adminIncidentsListDataSchema = z.object({
  totalCount: z.number().int().nonnegative(),
  summary: z.object({
    openFinancialResolutions: z.number().int().nonnegative(),
    paymentWebhookAnomalies: z.number().int().nonnegative(),
    highRiskSecurityEvents: z.number().int().nonnegative(),
    openOwnershipRecoveries: z.number().int().nonnegative(),
  }),
  incidents: z.array(adminIncidentItemSchema),
  policyNotice: z.string(),
});

export type AdminIncidentsListData = z.infer<typeof adminIncidentsListDataSchema>;
