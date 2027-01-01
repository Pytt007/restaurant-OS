"use client";

import type {
  ActivateRestaurantResponseData,
  AdminFinancialResolutionsListData,
  CreateRenewalOrderResponseData,
  CreateUpgradeOrderResponseData,
  DashboardResponseData,
  DowngradeOverviewData,
  FinancialResolutionActionKindDto,
  FinancialResolutionCaseTypeDto,
  FinancialResolutionDto,
  MeResponseData,
  OperationalReservationItem,
  OrderDetailData,
  OrderDto,
  OrdersListData,
  PlanChangeRequestDto,
  ReservationEventDto,
  ScheduleDowngradeResponseData,
  SubscriptionCyclesResponseData,
  SubscriptionOverviewData,
  TenantFinancialResolutionsListData,
} from "@ros/contracts";

import {
  extractDetailedApiErrorMessage,
  type ApiValidationDetail,
} from "@/lib/phone-validation";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: readonly ApiValidationDetail[];

  constructor(
    status: number,
    code: string,
    message: string,
    details: readonly ApiValidationDetail[] = [],
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface ApiEnvelope<T> {
  data?: T;
  error?: {
    code?: string;
    message?: string;
    details?: ApiValidationDetail[];
  };
}

const DEFAULT_API_TIMEOUT_MS = 15_000;
const TRANSIENT_GATEWAY_STATUSES = new Set([502, 503, 504]);

function isTransientStatus(status: number): boolean {
  return TRANSIENT_GATEWAY_STATUSES.has(status);
}

function buildFallbackStatusMessage(status: number): string {
  if (isTransientStatus(status)) {
    return `Service temporairement indisponible (${status}). Veuillez réessayer dans quelques secondes.`;
  }
  return `Erreur serveur (${status}).`;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Client HTTP centralisé Restaurant OS (architecture Phase P1 / Lot 6).
 * Isole tous les appels `fetch()` hors des composants de page, impose `cache: "no-store"`,
 * borne la durée réseau (`timeoutMs`) et réessaie une fois les lectures (`GET` ou requêtes idempotentes)
 * en cas d'erreur passerelle transitoire Cloudflare `502`/`503`/`504` (ex. erreur 1102).
 */
export async function apiRequest<T>(
  path: string,
  options?: {
    method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    body?: unknown;
    idempotencyKey?: string;
    timeoutMs?: number;
  },
): Promise<T> {
  const method = options?.method ?? "GET";
  const timeoutMs = options?.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const canRetryTransient = method === "GET" || Boolean(options?.idempotencyKey);
  const maxAttempts = canRetryTransient ? 2 : 1;

  const headers: Record<string, string> = {};
  if (options?.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (options?.idempotencyKey) {
    headers["idempotency-key"] = options.idempotencyKey;
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const init: RequestInit = {
        method,
        cache: "no-store",
        credentials: "include",
        headers,
        signal: controller.signal,
      };
      if (options?.body !== undefined) {
        init.body = JSON.stringify(options.body);
      }

      const res = await fetch(path, init);
      if (attempt < maxAttempts && isTransientStatus(res.status)) {
        await waitMs(350);
        continue;
      }

      const json = (await res.json().catch(() => ({}))) as ApiEnvelope<T>;
      if (!res.ok || json.data === undefined) {
        const detailedMessage = extractDetailedApiErrorMessage(
          json.error,
          buildFallbackStatusMessage(res.status),
        );
        throw new ApiClientError(
          res.status,
          json.error?.code ?? "HTTP_ERROR",
          detailedMessage,
          json.error?.details ?? [],
        );
      }
      return json.data;
    } catch (err) {
      if (err instanceof ApiClientError) {
        throw err;
      }
      const isAbort =
        err instanceof Error &&
        (err.name === "AbortError" || /aborted/i.test(err.message));
      if (attempt < maxAttempts && !isAbort) {
        await waitMs(350);
        continue;
      }
      if (isAbort) {
        throw new ApiClientError(
          504,
          "REQUEST_TIMEOUT",
          "Délai d'attente dépassé lors du chargement. Veuillez réessayer.",
        );
      }
      throw new ApiClientError(
        503,
        "NETWORK_ERROR",
        err instanceof Error && err.message
          ? err.message
          : "Connexion au serveur interrompue. Veuillez réessayer.",
      );
    } finally {
      clearTimeout(timer);
    }
  }

  throw new ApiClientError(503, "NETWORK_ERROR", "Service temporairement indisponible.");
}

export async function fetchMe(): Promise<MeResponseData> {
  return apiRequest<MeResponseData>("/api/v1/me");
}

export async function fetchDashboard(
  restaurantId: string,
  params?: { date?: string | undefined; serviceId?: string | undefined; range?: "day" | "week" | undefined },
): Promise<DashboardResponseData> {
  const search = new URLSearchParams();
  if (params?.date) search.set("date", params.date);
  if (params?.serviceId) search.set("serviceId", params.serviceId);
  if (params?.range) search.set("range", params.range);
  const qs = search.toString();
  return apiRequest<DashboardResponseData>(
    `/api/v1/restaurants/${restaurantId}/dashboard${qs ? `?${qs}` : ""}`,
  );
}

export interface ReservationsListPayload {
  restaurant: {
    id: string;
    name: string;
    timezone: string;
    planCode: "starter" | "pro" | "premium";
    confirmationMode: "auto" | "manual";
    pendingTtlMinutes: number;
    selfCancelCutoffHours: number;
  };
  quota: {
    planCode: "starter" | "pro" | "premium";
    maxPerCycle: number | null;
    usedUnits: number;
    remainingUnits: number | null;
    cycleKey: string;
  };
  actorPermissions: string[];
  reservations: OperationalReservationItem[];
}

export async function fetchReservationsList(
  restaurantId: string,
  params?: {
    date?: string | undefined;
    dateFrom?: string | undefined;
    dateTo?: string | undefined;
    serviceId?: string | undefined;
    zoneId?: string | undefined;
    state?: string | undefined;
    search?: string | undefined;
    limit?: number | undefined;
  },
): Promise<ReservationsListPayload> {
  const search = new URLSearchParams();
  if (params?.date) search.set("date", params.date);
  if (params?.dateFrom) search.set("dateFrom", params.dateFrom);
  if (params?.dateTo) search.set("dateTo", params.dateTo);
  if (params?.serviceId) search.set("serviceId", params.serviceId);
  if (params?.zoneId) search.set("zoneId", params.zoneId);
  if (params?.state && params.state !== "all") search.set("state", params.state);
  if (params?.search?.trim()) search.set("search", params.search.trim());
  if (params?.limit) search.set("limit", String(params.limit));
  const qs = search.toString();
  return apiRequest<ReservationsListPayload>(
    `/api/v1/restaurants/${restaurantId}/reservations${qs ? `?${qs}` : ""}`,
  );
}

export interface ReservationDetailPayload {
  reservation: OperationalReservationItem;
  events: ReservationEventDto[];
}

export async function fetchReservationDetail(
  restaurantId: string,
  reservationId: string,
): Promise<ReservationDetailPayload> {
  return apiRequest<ReservationDetailPayload>(
    `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}`,
  );
}

export async function createStaffReservation(
  restaurantId: string,
  payload: {
    name: string;
    phone?: string;
    email?: string;
    notes?: string;
    partySize: number;
    startsAt: string;
    preferredZoneId?: string;
    preferredTableId?: string;
  },
): Promise<{ reservation: OperationalReservationItem; privateToken?: string }> {
  return apiRequest<{ reservation: OperationalReservationItem; privateToken?: string }>(
    `/api/v1/restaurants/${restaurantId}/reservations`,
    {
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body: {
        ...payload,
        source: "staff",
      },
    },
  );
}

export type ReservationTransitionAction =
  | "confirm"
  | "reject"
  | "cancel"
  | "check-in"
  | "seat"
  | "complete"
  | "no-show";

export async function transitionReservation(
  restaurantId: string,
  reservationId: string,
  action: ReservationTransitionAction,
  body: { expectedVersion: number; reason?: string | undefined; tableId?: string | undefined },
): Promise<OperationalReservationItem> {
  return apiRequest<OperationalReservationItem>(
    `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}/${action}`,
    {
      method: "POST",
      body,
    },
  );
}

export async function reassignReservation(
  restaurantId: string,
  reservationId: string,
  body: {
    expectedVersion: number;
    destinationZoneId?: string | undefined;
    tableId?: string | undefined;
  },
): Promise<OperationalReservationItem> {
  return apiRequest<OperationalReservationItem>(
    `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}/reassign`,
    {
      method: "POST",
      body,
    },
  );
}

export async function patchReservation(
  restaurantId: string,
  reservationId: string,
  body: {
    expectedVersion: number;
    partySize?: number | undefined;
    preferredZoneId?: string | undefined;
    preferredTableId?: string | undefined;
    notes?: string | null | undefined;
  },
): Promise<OperationalReservationItem> {
  return apiRequest<OperationalReservationItem>(
    `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}`,
    {
      method: "PATCH",
      body,
    },
  );
}

export interface StaffAvailabilitySlot {
  serviceId: string;
  serviceName: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  available: boolean;
}

export interface StaffAvailabilityPayload {
  restaurantId: string;
  timezone: string;
  date: string;
  partySize: number;
  withinBookingWindow: boolean;
  reasonIfOutsideWindow: string | null;
  slots: StaffAvailabilitySlot[];
}

export async function fetchStaffAvailability(
  restaurantId: string,
  params: {
    date: string;
    partySize: number;
    serviceId?: string | undefined;
    zoneId?: string | undefined;
    excludeReservationId?: string | undefined;
  },
): Promise<StaffAvailabilityPayload> {
  const sp = new URLSearchParams();
  sp.set("date", params.date);
  sp.set("partySize", String(params.partySize));
  if (params.serviceId) sp.set("serviceId", params.serviceId);
  if (params.zoneId) sp.set("zoneId", params.zoneId);
  if (params.excludeReservationId) sp.set("excludeReservationId", params.excludeReservationId);
  return apiRequest<StaffAvailabilityPayload>(
    `/api/v1/restaurants/${restaurantId}/availability?${sp.toString()}`,
  );
}

export interface RescheduleReservationResponse {
  reservation: OperationalReservationItem;
  previousStartsAt: string;
  previousEndsAt: string;
  previousServiceName: string;
  previousTableLabels: string[];
  idempotentReplay: boolean;
}

export async function rescheduleReservation(
  restaurantId: string,
  reservationId: string,
  body: {
    expectedVersion: number;
    startsAt: string;
    partySize?: number | undefined;
    preferredZoneId?: string | undefined;
    preferredTableId?: string | undefined;
    reason?: string | undefined;
  },
  idempotencyKey?: string,
): Promise<RescheduleReservationResponse> {
  const key =
    idempotencyKey ??
    (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? `reschedule-${crypto.randomUUID()}`
      : `reschedule-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  return apiRequest<RescheduleReservationResponse>(
    `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}/reschedule`,
    {
      method: "POST",
      idempotencyKey: key,
      body,
    },
  );
}

export interface SchedulesSummaryPayload {
  restaurant: {
    id: string;
    name: string;
    timezone: string;
    planCode: "starter" | "pro" | "premium";
  };
  services: Array<{
    id: string;
    weekday: number;
    serviceName: string;
    localStart: string;
    localEnd: string;
    crossesMidnight: boolean;
    durationMinutes: number;
    slotStepMinutes: number;
    isActive: boolean;
  }>;
}

export async function fetchSchedulesSummary(
  restaurantId: string,
): Promise<SchedulesSummaryPayload> {
  return apiRequest<SchedulesSummaryPayload>(
    `/api/v1/restaurants/${restaurantId}/schedules`,
  );
}

export interface FloorOccupancyReservationSummary {
  id: string;
  publicReference: string;
  customerName: string;
  partySize: number;
  startsAt: string;
  endsAt: string;
  localStartTime: string;
  localEndTime: string;
  state: OperationalReservationItem["state"];
  version: number;
  tableIds: string[];
  tableLabels: string[];
  expiresAt: string | null;
}

export type FloorElementKind =
  | "wall"
  | "partition"
  | "door"
  | "window"
  | "counter"
  | "bench"
  | "plant"
  | "lighting";

export interface FloorElementItem {
  id: string;
  zoneId: string;
  kind: FloorElementKind;
  label: string;
  posX: number;
  posY: number;
  width: number;
  height: number;
  rotation: number;
  isLocked: boolean;
  zIndex: number;
}

export interface FloorPayload {
  restaurant: {
    id: string;
    name: string;
    timezone: string;
    planCode: "starter" | "pro" | "premium";
  };
  entitlements: {
    maxActiveZones: number | null;
    floorPlan2D: boolean;
  };
  permissions: {
    canWriteTables: boolean;
    canWriteZones: boolean;
    canReadReservations?: boolean;
    canReassign?: boolean;
    canSeat?: boolean;
    actorPermissions?: string[];
  };
  zones: Array<{
    id: string;
    name: string;
    isActive: boolean;
    sortOrder: number;
    layoutVersion?: number;
    planWidth?: number;
    planHeight?: number;
  }>;
  tables: Array<{
    id: string;
    zoneId: string;
    zoneName: string;
    zoneIsActive: boolean;
    label: string;
    minCapacity: number;
    maxCapacity: number;
    isActive: boolean;
    layout2d: {
      shape?: "square" | "rectangle" | "round";
      posX: number | null;
      posY: number | null;
      width: number | null;
      height: number | null;
      rotation: number | null;
      isLocked?: boolean;
    } | null;
  }>;
  floorElements?: FloorElementItem[];
  combinations: Array<{
    id: string;
    name: string;
    minCapacity: number;
    totalCapacity: number;
    isActive: boolean;
    tableIds: string[];
    tableLabels: string[];
  }>;
  occupancyBlocks: Array<{
    id: string;
    tableId: string;
    tableLabel: string;
    startsAt: string;
    endsAt: string;
    reason: string;
    blockKind: string;
    active: boolean;
  }>;
  occupancy?: {
    date: string;
    timeZone: string;
    serviceId: string | null;
    serviceName: string | null;
    time: string | null;
    windowStartUtc: string;
    windowEndUtc: string;
    crossesMidnight: boolean;
    services: Array<{
      id: string;
      serviceName: string;
      localStart: string;
      localEnd: string;
      crossesMidnight: boolean;
    }>;
    tableStatuses: Record<
      string,
      {
        status: "inactive" | "blocked" | "occupied" | "pending" | "free";
        overlappingReservationCount: number;
        block: {
          id: string;
          startsAt: string;
          endsAt: string;
          reason: string;
        } | null;
        reservation: FloorOccupancyReservationSummary | null;
      }
    >;
    activeReservations: FloorOccupancyReservationSummary[];
  };
}

export async function fetchTablesFloor(
  restaurantId: string,
  params?: {
    includeOccupancy?: boolean | undefined;
    date?: string | undefined;
    serviceId?: string | undefined;
    time?: string | undefined;
  },
): Promise<FloorPayload> {
  const search = new URLSearchParams();
  if (params?.includeOccupancy) search.set("includeOccupancy", "true");
  if (params?.date) search.set("date", params.date);
  if (params?.serviceId) search.set("serviceId", params.serviceId);
  if (params?.time) search.set("time", params.time);
  const qs = search.toString();
  return apiRequest<FloorPayload>(
    `/api/v1/restaurants/${restaurantId}/tables${qs ? `?${qs}` : ""}`,
  );
}

export async function createZone(restaurantId: string, name: string) {
  return apiRequest(`/api/v1/restaurants/${restaurantId}/zones`, {
    method: "POST",
    body: { name, isActive: true },
  });
}

export async function toggleZoneActive(restaurantId: string, zoneId: string, isActive: boolean) {
  return apiRequest(`/api/v1/restaurants/${restaurantId}/zones/${zoneId}`, {
    method: "PATCH",
    body: { isActive },
  });
}

export async function createDiningTable(restaurantId: string, body: Record<string, unknown>) {
  return apiRequest(`/api/v1/restaurants/${restaurantId}/tables`, {
    method: "POST",
    body,
  });
}

export async function updateDiningTable(
  restaurantId: string,
  tableId: string,
  body: Record<string, unknown>,
) {
  return apiRequest(`/api/v1/restaurants/${restaurantId}/tables/${tableId}`, {
    method: "PATCH",
    body,
  });
}

export async function deleteDiningTable(
  restaurantId: string,
  tableId: string,
): Promise<{ id: string; label: string; mode: "deleted" | "deactivated" }> {
  return apiRequest<{ id: string; label: string; mode: "deleted" | "deactivated" }>(
    `/api/v1/restaurants/${restaurantId}/tables/${tableId}`,
    {
      method: "DELETE",
    },
  );
}

export interface SaveZoneFloorLayoutPayload {
  expectedLayoutVersion?: number | undefined;
  planWidth?: number | undefined;
  planHeight?: number | undefined;
  tables: Array<{
    id?: string | undefined;
    label: string;
    minCapacity: number;
    maxCapacity: number;
    isActive: boolean;
    shape: "square" | "rectangle" | "round";
    posX: number;
    posY: number;
    width: number;
    height: number;
    rotation: number;
    isLocked: boolean;
  }>;
  elements: Array<{
    id?: string | undefined;
    kind: FloorElementKind;
    label: string;
    posX: number;
    posY: number;
    width: number;
    height: number;
    rotation: number;
    isLocked: boolean;
    zIndex?: number | undefined;
  }>;
  deletedTableIds?: string[] | undefined;
}

export async function saveZoneFloorLayout(
  restaurantId: string,
  zoneId: string,
  body: SaveZoneFloorLayoutPayload,
): Promise<{
  zoneId: string;
  zoneName: string;
  layoutVersion?: number;
  planWidth?: number;
  planHeight?: number;
  savedTableIds: string[];
  savedElementIds: string[];
  deactivatedTableIds: string[];
  deletedTableIds: string[];
}> {
  return apiRequest(
    `/api/v1/restaurants/${restaurantId}/zones/${zoneId}/floor-layout`,
    {
      method: "PUT",
      body,
    },
  );
}

export async function createTableCombination(
  restaurantId: string,
  body: {
    name: string;
    tableIds: string[];
    minCapacity: number;
    totalCapacity: number;
    isActive: boolean;
  },
) {
  return apiRequest(`/api/v1/restaurants/${restaurantId}/table-combinations`, {
    method: "POST",
    body,
  });
}

export async function createOccupancyBlock(
  restaurantId: string,
  body: { tableId: string; startsAt: string; endsAt: string; reason: string },
) {
  return apiRequest(`/api/v1/restaurants/${restaurantId}/occupancy-blocks`, {
    method: "POST",
    body,
  });
}

export async function releaseOccupancyBlock(restaurantId: string, blockId: string) {
  return apiRequest(`/api/v1/restaurants/${restaurantId}/occupancy-blocks/${blockId}`, {
    method: "DELETE",
  });
}

export async function fetchSubscriptionOverview(
  restaurantId: string,
): Promise<SubscriptionOverviewData> {
  return apiRequest<SubscriptionOverviewData>(`/api/v1/restaurants/${restaurantId}/subscription`);
}

export async function fetchSubscriptionCycles(
  restaurantId: string,
): Promise<SubscriptionCyclesResponseData> {
  return apiRequest<SubscriptionCyclesResponseData>(
    `/api/v1/restaurants/${restaurantId}/subscription/cycles`,
  );
}

export async function activateRestaurant(
  restaurantId: string,
): Promise<ActivateRestaurantResponseData> {
  return apiRequest<ActivateRestaurantResponseData>(
    `/api/v1/restaurants/${restaurantId}/activate`,
    {
      method: "POST",
      body: {},
    },
  );
}

export async function fetchOrdersList(restaurantId: string): Promise<OrdersListData> {
  return apiRequest<OrdersListData>(`/api/v1/restaurants/${restaurantId}/orders`);
}

export async function fetchOrderDetail(
  restaurantId: string,
  orderId: string,
  reconcile = false,
): Promise<OrderDetailData> {
  const qs = reconcile ? "?reconcile=true" : "";
  return apiRequest<OrderDetailData>(`/api/v1/restaurants/${restaurantId}/orders/${orderId}${qs}`);
}

export async function createRenewalOrder(
  restaurantId: string,
  body: { planCode?: "starter" | "pro" | "premium" | undefined; clientAcknowledged: true },
): Promise<CreateRenewalOrderResponseData> {
  return apiRequest<CreateRenewalOrderResponseData>(
    `/api/v1/restaurants/${restaurantId}/subscription/renewal-order`,
    {
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
    },
  );
}

export async function cancelOrder(
  restaurantId: string,
  orderId: string,
  reason?: string,
): Promise<OrderDto> {
  return apiRequest<OrderDto>(`/api/v1/restaurants/${restaurantId}/orders/${orderId}/cancel`, {
    method: "POST",
    body: reason ? { reason } : {},
  });
}

// --- Lot 9 (L09) : Changements de formule & Super Administration Financière SaaS ---

export async function fetchDowngradeOverview(
  restaurantId: string,
): Promise<DowngradeOverviewData> {
  return apiRequest<DowngradeOverviewData>(
    `/api/v1/restaurants/${restaurantId}/subscription/downgrade-request`,
  );
}

export async function scheduleDowngrade(
  restaurantId: string,
  body: {
    targetPlanCode: "starter" | "pro" | "premium";
    retainMemberIds: string[];
    retainZoneIds: string[];
    clientAcknowledged: true;
  },
): Promise<ScheduleDowngradeResponseData> {
  return apiRequest<ScheduleDowngradeResponseData>(
    `/api/v1/restaurants/${restaurantId}/subscription/downgrade-request`,
    {
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
    },
  );
}

export async function cancelScheduledDowngrade(
  restaurantId: string,
  reason?: string,
): Promise<{ request: PlanChangeRequestDto }> {
  return apiRequest<{ request: PlanChangeRequestDto }>(
    `/api/v1/restaurants/${restaurantId}/subscription/downgrade-request/cancel`,
    {
      method: "POST",
      body: reason ? { reason } : {},
    },
  );
}

export async function createUpgradeOrder(
  restaurantId: string,
  body: { targetPlanCode: "starter" | "pro" | "premium"; clientAcknowledged: true },
): Promise<CreateUpgradeOrderResponseData> {
  return apiRequest<CreateUpgradeOrderResponseData>(
    `/api/v1/restaurants/${restaurantId}/subscription/upgrade-order`,
    {
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
    },
  );
}

export async function createAdminRegularizationOrder(
  restaurantId: string,
  body: { financialResolutionId: string; clientAcknowledged: true },
): Promise<CreateRenewalOrderResponseData> {
  return apiRequest<CreateRenewalOrderResponseData>(
    `/api/v1/restaurants/${restaurantId}/subscription/regularization-order`,
    {
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
    },
  );
}

export async function fetchTenantFinancialResolutions(
  restaurantId: string,
): Promise<TenantFinancialResolutionsListData> {
  return apiRequest<TenantFinancialResolutionsListData>(
    `/api/v1/restaurants/${restaurantId}/financial-resolutions`,
  );
}

export async function acknowledgeTenantFinancialResolution(
  restaurantId: string,
  resolutionId: string,
): Promise<{ resolution: FinancialResolutionDto }> {
  return apiRequest<{ resolution: FinancialResolutionDto }>(
    `/api/v1/restaurants/${restaurantId}/financial-resolutions/${resolutionId}/acknowledge`,
    {
      method: "POST",
      body: { clientAcknowledged: true },
    },
  );
}

export async function fetchAdminFinancialResolutions(): Promise<AdminFinancialResolutionsListData> {
  return apiRequest<AdminFinancialResolutionsListData>(`/api/v1/admin/financial-resolutions`);
}

export async function openAdminFinancialResolution(body: {
  restaurantId: string;
  caseType: FinancialResolutionCaseTypeDto;
  justification: string;
  relatedCycles?: string[];
}): Promise<{ resolution: FinancialResolutionDto }> {
  return apiRequest<{ resolution: FinancialResolutionDto }>(`/api/v1/admin/financial-resolutions`, {
    method: "POST",
    body,
  });
}

export async function proposeAdminFinancialResolution(
  resolutionId: string,
  body: {
    actionKind: FinancialResolutionActionKindDto;
    targetPlanCode: "starter" | "pro" | "premium";
    summary: string;
    noRetroactiveBillingConfirmed: true;
    noAutoRefundOrProrataConfirmed: true;
  },
): Promise<{ resolution: FinancialResolutionDto }> {
  return apiRequest<{ resolution: FinancialResolutionDto }>(
    `/api/v1/admin/financial-resolutions/${resolutionId}/propose`,
    {
      method: "POST",
      body,
    },
  );
}

export async function closeAdminFinancialResolution(
  resolutionId: string,
  body: { outcome: "closed_resolved" | "closed_rejected"; reason: string },
): Promise<{ resolution: FinancialResolutionDto }> {
  return apiRequest<{ resolution: FinancialResolutionDto }>(
    `/api/v1/admin/financial-resolutions/${resolutionId}/close`,
    {
      method: "POST",
      body,
    },
  );
}
