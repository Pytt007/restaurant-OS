"use client";

import type {
  AdminIncidentsListData,
  AdminOrganizationsListData,
  AdminRestaurantsListData,
  AuditEventFamilyDto,
  CrmCustomerItemDto,
  CrmCustomerTagDto,
  CrmCustomersListData,
  PremiumAuditListData,
  ReportConfigDto,
  ReportShareItemDto,
  ReportsOverviewData,
  SavedReportItemDto,
} from "@ros/contracts";
import { ApiClientError, apiRequest } from "./api-client";

export { ApiClientError };

// ==============================================================================
// 1. CRM CLIENTS (L12)
// ==============================================================================

export async function fetchCrmCustomers(
  restaurantId: string,
  params?: {
    search?: string | undefined;
    period?: "all" | "30d" | "90d" | "365d" | undefined;
    tag?: "all" | CrmCustomerTagDto | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
  },
): Promise<CrmCustomersListData> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set("search", params.search);
  if (params?.period) qs.set("period", params.period);
  if (params?.tag && params.tag !== "all") qs.set("tag", params.tag);
  if (params?.cursor) qs.set("cursor", params.cursor);
  if (params?.limit) qs.set("limit", String(params.limit));
  const query = qs.toString();
  return apiRequest<CrmCustomersListData>(
    `/api/v1/restaurants/${restaurantId}/customers${query ? `?${query}` : ""}`,
  );
}

export interface CrmCustomerDetailPayload {
  customer: CrmCustomerItemDto;
  recentReservations: Array<{
    id: string;
    publicReference: string;
    serviceName: string;
    serviceStart: string;
    partySize: number;
    state: string;
    source: string;
  }>;
}

export async function fetchCrmCustomerDetail(
  restaurantId: string,
  customerId: string,
): Promise<CrmCustomerDetailPayload> {
  return apiRequest<CrmCustomerDetailPayload>(
    `/api/v1/restaurants/${restaurantId}/customers/${customerId}`,
  );
}

export async function createCrmCustomer(
  restaurantId: string,
  body: {
    name: string;
    phoneE164?: string | null;
    email?: string | null;
    notesRedacted?: string | null;
    tags?: CrmCustomerTagDto[];
    dietaryNotes?: string | null;
  },
): Promise<{ customer: CrmCustomerItemDto }> {
  return apiRequest<{ customer: CrmCustomerItemDto }>(
    `/api/v1/restaurants/${restaurantId}/customers`,
    { method: "POST", body },
  );
}

export async function updateCrmCustomer(
  restaurantId: string,
  customerId: string,
  body: {
    name?: string;
    phoneE164?: string | null;
    email?: string | null;
    notesRedacted?: string | null;
    tags?: CrmCustomerTagDto[];
    dietaryNotes?: string | null;
  },
): Promise<{ customer: CrmCustomerItemDto }> {
  return apiRequest<{ customer: CrmCustomerItemDto }>(
    `/api/v1/restaurants/${restaurantId}/customers/${customerId}`,
    { method: "PATCH", body },
  );
}

// ==============================================================================
// 2. RAPPORTS PREMIUM PARTAGÉS / READONLY (L12)
// ==============================================================================

export async function fetchReportsOverview(
  restaurantId: string,
): Promise<ReportsOverviewData> {
  return apiRequest<ReportsOverviewData>(`/api/v1/restaurants/${restaurantId}/reports`);
}

export async function createSavedReport(
  restaurantId: string,
  body: { title: string; config: ReportConfigDto },
): Promise<{ report: SavedReportItemDto }> {
  return apiRequest<{ report: SavedReportItemDto }>(
    `/api/v1/restaurants/${restaurantId}/reports`,
    { method: "POST", body },
  );
}

export async function updateSavedReport(
  restaurantId: string,
  reportId: string,
  body: { title?: string; config?: ReportConfigDto; expectedVersion: number },
): Promise<{ report: SavedReportItemDto }> {
  return apiRequest<{ report: SavedReportItemDto }>(
    `/api/v1/restaurants/${restaurantId}/reports/${reportId}`,
    { method: "PATCH", body },
  );
}

export async function shareSavedReport(
  restaurantId: string,
  reportId: string,
  recipientMembershipId: string,
): Promise<{ share: ReportShareItemDto }> {
  return apiRequest<{ share: ReportShareItemDto }>(
    `/api/v1/restaurants/${restaurantId}/reports/${reportId}/shares`,
    { method: "POST", body: { recipientMembershipId } },
  );
}

export async function revokeReportShare(
  restaurantId: string,
  reportId: string,
  shareId: string,
): Promise<{ shareId: string; revokedAt: string }> {
  return apiRequest<{ shareId: string; revokedAt: string }>(
    `/api/v1/restaurants/${restaurantId}/reports/${reportId}/shares/${shareId}`,
    { method: "DELETE" },
  );
}

export async function copySavedReport(
  restaurantId: string,
  reportId: string,
  title?: string,
): Promise<{ report: SavedReportItemDto }> {
  return apiRequest<{ report: SavedReportItemDto }>(
    `/api/v1/restaurants/${restaurantId}/reports/${reportId}/copy`,
    { method: "POST", body: title ? { title } : {} },
  );
}

export async function exportReportCsv(
  restaurantId: string,
  reportId: string,
  delimiter: "," | ";" = ";",
): Promise<{ filename: string; csv: string }> {
  const res = await fetch(`/api/v1/restaurants/${restaurantId}/reports/${reportId}/export`, {
    method: "POST",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ delimiter }),
  });

  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string };
    };
    throw new ApiClientError(
      res.status,
      json.error?.code ?? "HTTP_ERROR",
      json.error?.message ?? `Erreur export CSV (${res.status}).`,
    );
  }

  const disposition = res.headers.get("content-disposition") ?? "";
  const match = disposition.match(/filename="([^"]+)"/i);
  const filename = match?.[1] ?? "rapport-activite.csv";
  const csv = await res.text();
  return { filename, csv };
}

// ==============================================================================
// 3. JOURNAL D'AUDIT PREMIUM & SUPER ADMIN LECTURE SEULE (L12)
// ==============================================================================

export async function fetchPremiumAudit(
  restaurantId: string,
  params?: {
    family?: "all" | AuditEventFamilyDto | undefined;
    actorUserId?: string | undefined;
    dateFrom?: string | undefined;
    dateTo?: string | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
  },
): Promise<PremiumAuditListData> {
  const qs = new URLSearchParams();
  if (params?.family) qs.set("family", params.family);
  if (params?.actorUserId) qs.set("actorUserId", params.actorUserId);
  if (params?.dateFrom) qs.set("dateFrom", params.dateFrom);
  if (params?.dateTo) qs.set("dateTo", params.dateTo);
  if (params?.cursor) qs.set("cursor", params.cursor);
  if (params?.limit) qs.set("limit", String(params.limit));
  const query = qs.toString();
  return apiRequest<PremiumAuditListData>(
    `/api/v1/restaurants/${restaurantId}/audit${query ? `?${query}` : ""}`,
  );
}

export async function fetchAdminOrganizations(): Promise<AdminOrganizationsListData> {
  return apiRequest<AdminOrganizationsListData>("/api/v1/admin/organizations");
}

export async function fetchAdminRestaurants(): Promise<AdminRestaurantsListData> {
  return apiRequest<AdminRestaurantsListData>("/api/v1/admin/restaurants");
}

export async function fetchAdminIncidents(): Promise<AdminIncidentsListData> {
  return apiRequest<AdminIncidentsListData>("/api/v1/admin/incidents");
}
