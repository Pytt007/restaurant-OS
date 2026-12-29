import type {
  CreateStaffReservationBody,
  CreateWalkInBody,
  DashboardResponseData,
  GroupConsolidatedOverviewDto,
  GroupOverviewPeriodDto,
  GuestFeedbackReviewItemDto,
  LiveServiceSnapshotData,
  MeResponseData,
  MenuItemDto,
  OperationalReservationItem,
  QuickCheckInCodeBody,
  RecordStaffPosBillBody,
  RescheduleReservationBody,
  ReservationDepositSummaryDto,
  ReservationEventDto,
  SmartReviewSettingsDto,
  StaffDigitalMenuOverviewData,
  StaffManageDepositBody,
  StaffReviewActionBody,
  StaffWhatsAppConversationActionBody,
  WhatsAppConversationSummaryDto,
  WhatsAppMessageItemDto,
} from "@ros/contracts";
import {
  generateIdempotencyKey,
  type FloorTableStatus,
  type ReservationActionId,
} from "./reservation-helpers";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface SignInOutcome {
  status: "authenticated" | "two_factor_required";
  token: string | null;
  challengeCookie: string | null;
}

export interface ReservationsListResponseData {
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

export interface ReservationDetailResponseData {
  reservation: OperationalReservationItem;
  events: ReservationEventDto[];
}

export interface AvailabilitySlotDto {
  serviceId: string;
  serviceName: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  available: boolean;
  crossesMidnight: boolean;
  candidateCount: number;
  bestAllocation: {
    kind: "single" | "combination";
    combinationId: string | null;
    tableIds: string[];
    zoneIds: string[];
    capacity: number;
    waste: number;
  } | null;
}

export interface AvailabilityResponseData {
  restaurantId: string;
  timezone: string;
  date: string;
  partySize: number;
  withinBookingWindow: boolean;
  reasonIfOutsideWindow: string | null;
  slots: AvailabilitySlotDto[];
}

export interface FloorZoneDto {
  id: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
}

export interface FloorTableDto {
  id: string;
  zoneId: string;
  zoneName: string;
  zoneIsActive: boolean;
  label: string;
  minCapacity: number;
  maxCapacity: number;
  isActive: boolean;
}

export interface FloorTableOccupancyEntryDto {
  status: FloorTableStatus;
  overlappingReservationCount: number;
  block: {
    id: string;
    startsAt: string;
    endsAt: string;
    reason: string | null;
  } | null;
  reservation: {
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
  } | null;
}

export interface TablesFloorResponseData {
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
    canReadReservations: boolean;
    canReassign: boolean;
    canSeat: boolean;
    actorPermissions: string[];
  };
  zones: FloorZoneDto[];
  tables: FloorTableDto[];
  occupancy?: {
    date: string;
    timeZone: string;
    serviceId: string | null;
    serviceName: string | null;
    time: string | null;
    services: Array<{
      id: string;
      serviceName: string;
      localStart: string;
      localEnd: string;
      crossesMidnight: boolean;
    }>;
    tableStatuses: Record<string, FloorTableOccupancyEntryDto>;
  };
}

export interface HealthResponseData {
  status: string;
  appEnv?: string;
}

export interface QuickCheckInOutcomeDto {
  kind: "event_ticket" | "day_pass" | "reservation";
  code: string;
  guestName: string;
  partySize: number;
  resultingState: string;
  message: string;
}

export interface CreatedWalkInOutcomeDto {
  reservationId: string;
  publicReference: string;
  tableId: string;
  tableLabel: string;
  guestName: string;
  partySize: number;
}

export interface StaffReviewsOverviewResponseData {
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
}

export interface ApiClientDeps {
  getBaseUrl: () => string;
  getToken: () => Promise<string | null> | string | null;
  fetchImpl?: typeof fetch;
}

function buildQueryString(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && String(v).length > 0) {
      qs.set(k, String(v));
    }
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : "";
}

function extractSetCookieHeader(headers: Headers): string | null {
  const raw = headers.get("set-cookie");
  if (!raw) return null;
  const parts = raw
    .split(/,(?=[^;]+=[^;]+)/g)
    .map((segment) => segment.split(";")[0]?.trim())
    .filter((v): v is string => Boolean(v));
  return parts.length > 0 ? parts.join("; ") : null;
}

export function createRestaurantOsApiClient(deps: ApiClientDeps) {
  const fetchFn = deps.fetchImpl ?? fetch;

  async function requestRaw(
    pathname: string,
    options: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
      skipAuth?: boolean;
    } = {},
  ): Promise<Response> {
    const baseUrl = deps.getBaseUrl().replace(/\/+$/, "");
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...options.headers,
    };

    if (!options.skipAuth) {
      const token = await deps.getToken();
      if (token && !headers.Authorization && !headers.authorization) {
        headers.Authorization = `Bearer ${token}`;
      }
    }

    let serializedBody: string | undefined;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      serializedBody = JSON.stringify(options.body);
    }

    const init: RequestInit = {
      method: options.method ?? "GET",
      headers,
    };
    if (serializedBody !== undefined) {
      init.body = serializedBody;
    }

    try {
      return await fetchFn(`${baseUrl}${pathname}`, init);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Réseau inaccessible";
      throw new ApiClientError(
        0,
        "NETWORK_ERROR",
        `Impossible de joindre le serveur (${baseUrl}) : ${detail}`,
      );
    }
  }

  async function parseEnvelope<T>(res: Response): Promise<T> {
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      if (!res.ok) {
        throw new ApiClientError(
          res.status,
          "HTTP_ERROR",
          `Erreur HTTP ${res.status} du serveur.`,
        );
      }
      throw new ApiClientError(res.status, "INVALID_RESPONSE", "Réponse serveur invalide.");
    }

    const obj = json as {
      data?: T;
      error?: { code?: string; message?: string; details?: unknown };
      code?: string;
      message?: string;
    };

    if (!res.ok) {
      const code = obj.error?.code ?? obj.code ?? "HTTP_ERROR";
      const message =
        obj.error?.message ?? obj.message ?? `La requête a échoué (HTTP ${res.status}).`;
      throw new ApiClientError(res.status, code, message, obj.error?.details);
    }

    if (obj && typeof obj === "object" && "data" in obj && obj.data !== undefined) {
      return obj.data;
    }
    return json as T;
  }

  return {
    async checkHealth(): Promise<HealthResponseData> {
      const res = await requestRaw("/api/v1/health", { skipAuth: true });
      return parseEnvelope<HealthResponseData>(res);
    },

    async signInWithEmail(email: string, password: string): Promise<SignInOutcome> {
      const res = await requestRaw("/api/auth/sign-in/email", {
        method: "POST",
        skipAuth: true,
        body: { email: email.trim(), password },
      });
      const payload = (await res.json().catch(() => null)) as {
        twoFactorRedirect?: boolean;
        message?: string;
        code?: string;
      } | null;

      if (!res.ok) {
        throw new ApiClientError(
          res.status,
          payload?.code ?? "AUTH_FAILED",
          payload?.message ?? "Identifiants invalides.",
        );
      }

      const token = res.headers.get("set-auth-token")?.trim() || null;
      if (payload?.twoFactorRedirect || !token) {
        return {
          status: "two_factor_required",
          token: null,
          challengeCookie: extractSetCookieHeader(res.headers),
        };
      }

      return {
        status: "authenticated",
        token,
        challengeCookie: null,
      };
    },

    async verifyTwoFactorTotp(code: string, challengeCookie: string | null): Promise<string> {
      const headers: Record<string, string> = {};
      if (challengeCookie) {
        headers.Cookie = challengeCookie;
      }
      const res = await requestRaw("/api/auth/two-factor/verify-totp", {
        method: "POST",
        skipAuth: true,
        headers,
        body: { code: code.trim() },
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { message?: string; code?: string } | null;
        throw new ApiClientError(
          res.status,
          err?.code ?? "INVALID_TOTP",
          err?.message ?? "Code TOTP invalide ou expiré.",
        );
      }
      const token = res.headers.get("set-auth-token")?.trim();
      if (!token) {
        throw new ApiClientError(
          500,
          "TOKEN_MISSING",
          "Jeton de session Bearer absent après validation 2FA.",
        );
      }
      return token;
    },

    async verifyTwoFactorBackupCode(
      code: string,
      challengeCookie: string | null,
    ): Promise<string> {
      const headers: Record<string, string> = {};
      if (challengeCookie) {
        headers.Cookie = challengeCookie;
      }
      const res = await requestRaw("/api/auth/two-factor/verify-backup-code", {
        method: "POST",
        skipAuth: true,
        headers,
        body: { code: code.trim() },
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { message?: string; code?: string } | null;
        throw new ApiClientError(
          res.status,
          err?.code ?? "INVALID_BACKUP_CODE",
          err?.message ?? "Code de secours invalide.",
        );
      }
      const token = res.headers.get("set-auth-token")?.trim();
      if (!token) {
        throw new ApiClientError(
          500,
          "TOKEN_MISSING",
          "Jeton de session Bearer absent après validation 2FA.",
        );
      }
      return token;
    },

    async signOut(): Promise<void> {
      try {
        await requestRaw("/api/auth/sign-out", {
          method: "POST",
          body: {},
        });
      } catch {
        // Toujours purger la session locale même si le réseau est hors ligne
      }
    },

    async getMe(): Promise<MeResponseData> {
      const res = await requestRaw("/api/v1/me");
      return parseEnvelope<MeResponseData>(res);
    },

    async setActiveRestaurant(restaurantId: string): Promise<void> {
      const res = await requestRaw("/api/v1/me/active-restaurant", {
        method: "POST",
        body: { restaurantId },
      });
      await parseEnvelope<unknown>(res);
    },

    async getDashboard(
      restaurantId: string,
      query: { date?: string; serviceId?: string; range?: "day" | "week" } = {},
    ): Promise<DashboardResponseData> {
      const qs = buildQueryString(query);
      const res = await requestRaw(`/api/v1/restaurants/${restaurantId}/dashboard${qs}`);
      return parseEnvelope<DashboardResponseData>(res);
    },

    async listReservations(
      restaurantId: string,
      query: {
        date?: string;
        state?: string;
        zoneId?: string;
        search?: string;
        limit?: number;
      } = {},
    ): Promise<ReservationsListResponseData> {
      const qs = buildQueryString(query);
      const res = await requestRaw(`/api/v1/restaurants/${restaurantId}/reservations${qs}`);
      return parseEnvelope<ReservationsListResponseData>(res);
    },

    async getReservationDetail(
      restaurantId: string,
      reservationId: string,
    ): Promise<ReservationDetailResponseData> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}`,
      );
      return parseEnvelope<ReservationDetailResponseData>(res);
    },

    async getAvailability(
      restaurantId: string,
      query: {
        date: string;
        partySize: number;
        serviceId?: string;
        zoneId?: string;
        excludeReservationId?: string;
      },
    ): Promise<AvailabilityResponseData> {
      const qs = buildQueryString(query);
      const res = await requestRaw(`/api/v1/restaurants/${restaurantId}/availability${qs}`);
      return parseEnvelope<AvailabilityResponseData>(res);
    },

    async createStaffReservation(
      restaurantId: string,
      body: CreateStaffReservationBody,
      idempotencyKey = generateIdempotencyKey("mob-create"),
    ): Promise<{ reservation: OperationalReservationItem; idempotentReplay?: boolean }> {
      const res = await requestRaw(`/api/v1/restaurants/${restaurantId}/reservations`, {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body,
      });
      return parseEnvelope<{ reservation: OperationalReservationItem; idempotentReplay?: boolean }>(
        res,
      );
    },

    async runReservationAction(
      restaurantId: string,
      reservationId: string,
      action: ReservationActionId,
      body: { expectedVersion: number; reason?: string; tableId?: string },
    ): Promise<{ reservation: OperationalReservationItem }> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}/${action}`,
        {
          method: "POST",
          body,
        },
      );
      return parseEnvelope<{ reservation: OperationalReservationItem }>(res);
    },

    async rescheduleReservation(
      restaurantId: string,
      reservationId: string,
      body: RescheduleReservationBody,
      idempotencyKey = generateIdempotencyKey("mob-resched"),
    ): Promise<{ reservation: OperationalReservationItem; idempotentReplay?: boolean }> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}/reschedule`,
        {
          method: "POST",
          headers: { "Idempotency-Key": idempotencyKey },
          body,
        },
      );
      return parseEnvelope<{ reservation: OperationalReservationItem; idempotentReplay?: boolean }>(
        res,
      );
    },

    async getTablesWithOccupancy(
      restaurantId: string,
      query: { date?: string; serviceId?: string; time?: string } = {},
    ): Promise<TablesFloorResponseData> {
      const qs = buildQueryString({ includeOccupancy: "true", ...query });
      const res = await requestRaw(`/api/v1/restaurants/${restaurantId}/tables${qs}`);
      return parseEnvelope<TablesFloorResponseData>(res);
    },

    // --- Vague 4 : Mode Salle « Live Service », Walk-in 1-tap, Check-in QR & Carte 86 ---

    async getLiveService(
      restaurantId: string,
      query: { date?: string } = {},
    ): Promise<LiveServiceSnapshotData> {
      const qs = buildQueryString(query);
      const res = await requestRaw(`/api/v1/restaurants/${restaurantId}/live-service${qs}`);
      return parseEnvelope<LiveServiceSnapshotData>(res);
    },

    async quickCheckInByCode(
      restaurantId: string,
      body: QuickCheckInCodeBody,
    ): Promise<QuickCheckInOutcomeDto> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/live-service/check-in-code`,
        {
          method: "POST",
          body,
        },
      );
      return parseEnvelope<QuickCheckInOutcomeDto>(res);
    },

    async createWalkIn(
      restaurantId: string,
      body: CreateWalkInBody,
    ): Promise<CreatedWalkInOutcomeDto> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/live-service/walk-in`,
        {
          method: "POST",
          body,
        },
      );
      return parseEnvelope<CreatedWalkInOutcomeDto>(res);
    },

    async getDigitalMenu(restaurantId: string): Promise<StaffDigitalMenuOverviewData> {
      const res = await requestRaw(`/api/v1/restaurants/${restaurantId}/menu`);
      return parseEnvelope<StaffDigitalMenuOverviewData>(res);
    },

    async toggleMenuItemAvailability(
      restaurantId: string,
      itemId: string,
      isAvailable: boolean,
    ): Promise<{ item: MenuItemDto }> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/menu/items/${itemId}`,
        {
          method: "PATCH",
          body: { isAvailable },
        },
      );
      return parseEnvelope<{ item: MenuItemDto }>(res);
    },

    // --- Vagues 2 & 5 : Acomptes Mobile Money, Empreinte CB & Clôture d'addition POS ---

    async getReservationDeposit(
      restaurantId: string,
      reservationId: string,
    ): Promise<{ deposit: ReservationDepositSummaryDto | null }> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}/deposit`,
      );
      return parseEnvelope<{ deposit: ReservationDepositSummaryDto | null }>(res);
    },

    async manageReservationDeposit(
      restaurantId: string,
      reservationId: string,
      body: StaffManageDepositBody,
    ): Promise<{ deposit: ReservationDepositSummaryDto }> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}/deposit`,
        {
          method: "POST",
          body,
        },
      );
      return parseEnvelope<{ deposit: ReservationDepositSummaryDto }>(res);
    },

    async recordPosBill(
      restaurantId: string,
      body: RecordStaffPosBillBody,
    ): Promise<{ transactionId: string; amountXof: number }> {
      const res = await requestRaw(`/api/v1/restaurants/${restaurantId}/pos-bills`, {
        method: "POST",
        body,
      });
      return parseEnvelope<{ transactionId: string; amountXof: number }>(res);
    },

    // --- Vague 3 : Boîte de réception WhatsApp & Reprise en main Agent IA ---

    async listWhatsAppConversations(
      restaurantId: string,
    ): Promise<{ migrationReady: boolean; conversations: WhatsAppConversationSummaryDto[] }> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/whatsapp-conversations`,
      );
      return parseEnvelope<{
        migrationReady: boolean;
        conversations: WhatsAppConversationSummaryDto[];
      }>(res);
    },

    async getWhatsAppThread(
      restaurantId: string,
      conversationId: string,
    ): Promise<{
      conversation: WhatsAppConversationSummaryDto;
      messages: WhatsAppMessageItemDto[];
    }> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/whatsapp-conversations/${conversationId}`,
      );
      return parseEnvelope<{
        conversation: WhatsAppConversationSummaryDto;
        messages: WhatsAppMessageItemDto[];
      }>(res);
    },

    async actOnWhatsAppConversation(
      restaurantId: string,
      conversationId: string,
      body: StaffWhatsAppConversationActionBody,
    ): Promise<{
      conversation: WhatsAppConversationSummaryDto;
      messages: WhatsAppMessageItemDto[];
    }> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/whatsapp-conversations/${conversationId}`,
        {
          method: "POST",
          body,
        },
      );
      return parseEnvelope<{
        conversation: WhatsAppConversationSummaryDto;
        messages: WhatsAppMessageItemDto[];
      }>(res);
    },

    // --- Vague 6 : Filtre Satisfaction 1–5 ★ & Réponses IA + Dashboard Groupe ---

    async getReviewsOverview(
      restaurantId: string,
    ): Promise<StaffReviewsOverviewResponseData> {
      const res = await requestRaw(`/api/v1/restaurants/${restaurantId}/reviews`);
      return parseEnvelope<StaffReviewsOverviewResponseData>(res);
    },

    async actOnReview(
      restaurantId: string,
      reviewId: string,
      body: StaffReviewActionBody,
    ): Promise<{ review: GuestFeedbackReviewItemDto; emailSent: boolean }> {
      const res = await requestRaw(
        `/api/v1/restaurants/${restaurantId}/reviews/${reviewId}`,
        {
          method: "POST",
          body,
        },
      );
      return parseEnvelope<{ review: GuestFeedbackReviewItemDto; emailSent: boolean }>(res);
    },

    async getGroupOverview(
      period: GroupOverviewPeriodDto = "30d",
    ): Promise<GroupConsolidatedOverviewDto> {
      const qs = buildQueryString({ period });
      const res = await requestRaw(`/api/v1/group/overview${qs}`);
      return parseEnvelope<GroupConsolidatedOverviewDto>(res);
    },
  };
}

export type RestaurantOsApiClient = ReturnType<typeof createRestaurantOsApiClient>;
