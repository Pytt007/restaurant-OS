import { z } from "zod";

const localDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date locale invalide (format attendu YYYY-MM-DD).");

const localTimeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure locale invalide (format attendu HH:MM).");

export const reservationStateFilterSchema = z.enum([
  "all",
  "active",
  "pending",
  "confirmed",
  "rejected",
  "expired",
  "canceled",
  "checked_in",
  "seated",
  "completed",
  "no_show",
]);

export const dashboardQuerySchema = z.object({
  date: localDateSchema.optional(),
  serviceId: z.string().uuid().optional(),
  range: z.enum(["day", "week"]).default("day"),
});

export const reservationsListQuerySchema = z.object({
  date: localDateSchema.optional(),
  dateFrom: localDateSchema.optional(),
  dateTo: localDateSchema.optional(),
  serviceId: z.string().uuid().optional(),
  zoneId: z.string().uuid().optional(),
  state: reservationStateFilterSchema.optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const tablesOccupancyQuerySchema = z.object({
  includeOccupancy: z
    .union([z.literal("true"), z.literal("1"), z.literal("false"), z.literal("0")])
    .optional(),
  date: localDateSchema.optional(),
  serviceId: z.string().uuid().optional(),
  time: localTimeSchema.optional(),
});

export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;
export type ReservationsListQuery = z.infer<typeof reservationsListQuerySchema>;
export type TablesOccupancyQuery = z.infer<typeof tablesOccupancyQuerySchema>;

export interface OperationalReservationItem {
  id: string;
  publicReference: string;
  restaurantId: string;
  customer: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
  };
  partySize: number;
  serviceId: string | null;
  serviceName: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  state:
    | "pending"
    | "confirmed"
    | "rejected"
    | "expired"
    | "canceled"
    | "checked_in"
    | "seated"
    | "completed"
    | "no_show";
  confirmationMode: "auto" | "manual";
  expiresAt: string | null;
  source: "public" | "widget" | "staff" | "imported";
  notes: string | null;
  canceledAt: string | null;
  cancelReason: string | null;
  version: number;
  tableIds: string[];
  tableLabels: string[];
  zoneIds?: string[];
  zoneNames?: string[];
  createdAt: string;
}

export interface ReservationEventDto {
  id: string;
  actorKind: "staff" | "guest" | "system";
  fromState: string | null;
  toState: string;
  eventType: string;
  metadataRedacted?: Record<string, unknown>;
  occurredAt: string;
}

export interface DashboardResponseData {
  restaurant: {
    id: string;
    name: string;
    timezone: string;
    planCode: "starter" | "pro" | "premium";
    confirmationMode: "auto" | "manual";
    pendingTtlMinutes: number;
  };
  period: {
    date: string;
    range: "day" | "week";
    startLocalDate: string;
    endLocalDate: string;
    serviceId: string | null;
    crossesMidnight: boolean;
  };
  services: Array<{
    id: string;
    serviceName: string;
    localDate: string;
    localStart: string;
    localEnd: string;
    crossesMidnight: boolean;
  }>;
  kpis: {
    reservationsTotal: number;
    confirmedCount: number;
    pendingCount: number;
    checkedInCount: number;
    seatedCount: number;
    completedCount: number;
    canceledCount: number;
    rejectedCount: number;
    expiredCount: number;
    noShowCount: number;
    expectedCovers: number;
  };
  occupancy: {
    assignedCovers: number;
    totalActiveCapacity: number;
    ratioPercent: number;
    activeTablesCount: number;
  };
  sourceBreakdown?: {
    public: number;
    widget: number;
    staff: number;
    imported: number;
  };
  quota: {
    planCode: "starter" | "pro" | "premium";
    maxPerCycle: number | null;
    usedUnits: number;
    remainingUnits: number | null;
    cycleKey: string;
  };
  timeline: Array<{
    label: string;
    startsAtUtc: string;
    endsAtUtc: string;
    reservationsCount: number;
    coversCount: number;
    isPeak: boolean;
  }>;
  nextPendingExpiresAt: string | null;
  canReadReservations: boolean;
  canCreateReservations: boolean;
  canReadTables: boolean;
  upcomingArrivals: Array<{
    id: string;
    publicReference: string;
    customerName: string;
    partySize: number;
    serviceName: string;
    startsAt: string;
    endsAt: string;
    localStartTime: string;
    localEndTime: string;
    state: OperationalReservationItem["state"];
    expiresAt: string | null;
    version: number;
    tableLabels: string[];
  }>;
  generatedAt: string;
}
