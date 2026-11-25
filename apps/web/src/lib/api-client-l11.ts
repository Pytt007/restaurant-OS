"use client";

import { ApiClientError, apiRequest } from "@/lib/api-client";
import type {
  CommitImportJobBody,
  CreateExportDownloadLinkBody,
  CreateExportJobBody,
  CreateImportJobBody,
  ExportDownloadLinkDto,
  ExportJobDto,
  ExportJobsListDto,
  ImportJobDto,
  ImportJobsListDto,
  ImportResultsPageDto,
  PreviewImportJobBody,
  PutImportMappingBody,
} from "@ros/contracts";

/**
 * Client HTTP dédié Lot 11 (Portabilité Import/Export V4.2 — 04_Contrats §K).
 * Isole tous les appels `fetch()` hors des composants UI (Phase P1).
 */

export async function fetchImportJobs(restaurantId: string): Promise<ImportJobsListDto> {
  return apiRequest<ImportJobsListDto>(`/api/v1/restaurants/${restaurantId}/data/imports`);
}

export async function createImportJob(
  restaurantId: string,
  body: CreateImportJobBody,
): Promise<{ job: ImportJobDto }> {
  return apiRequest<{ job: ImportJobDto }>(`/api/v1/restaurants/${restaurantId}/data/imports`, {
    method: "POST",
    body,
  });
}

export async function fetchImportJob(
  restaurantId: string,
  jobId: string,
): Promise<{ job: ImportJobDto }> {
  return apiRequest<{ job: ImportJobDto }>(
    `/api/v1/restaurants/${restaurantId}/data/imports/${jobId}`,
  );
}

export async function uploadImportSourceFile(
  restaurantId: string,
  jobId: string,
  file: File,
): Promise<{ job: ImportJobDto }> {
  const form = new FormData();
  form.append("file", file, file.name);

  const res = await fetch(
    `/api/v1/restaurants/${restaurantId}/data/imports/${jobId}/source`,
    {
      method: "PUT",
      cache: "no-store",
      body: form,
    },
  );
  const json = (await res.json().catch(() => ({}))) as {
    data?: { job: ImportJobDto };
    error?: { code?: string; message?: string };
  };
  if (!res.ok || !json.data) {
    throw new ApiClientError(
      res.status,
      json.error?.code ?? "HTTP_ERROR",
      json.error?.message ?? `Erreur serveur (${res.status}).`,
    );
  }
  return json.data;
}

export async function uploadImportSourceText(
  restaurantId: string,
  jobId: string,
  filename: string,
  content: string,
): Promise<{ job: ImportJobDto }> {
  return apiRequest<{ job: ImportJobDto }>(
    `/api/v1/restaurants/${restaurantId}/data/imports/${jobId}/source`,
    {
      method: "PUT",
      body: {
        filename,
        mimeType: "text/csv",
        encoding: "utf8",
        content,
      },
    },
  );
}

export async function saveImportMapping(
  restaurantId: string,
  jobId: string,
  body: PutImportMappingBody,
): Promise<{ job: ImportJobDto }> {
  return apiRequest<{ job: ImportJobDto }>(
    `/api/v1/restaurants/${restaurantId}/data/imports/${jobId}/mapping`,
    {
      method: "PUT",
      body,
    },
  );
}

export async function previewImportJob(
  restaurantId: string,
  jobId: string,
  body?: PreviewImportJobBody,
): Promise<{ job: ImportJobDto }> {
  return apiRequest<{ job: ImportJobDto }>(
    `/api/v1/restaurants/${restaurantId}/data/imports/${jobId}/preview`,
    {
      method: "POST",
      body: body ?? {},
    },
  );
}

export async function commitImportJob(
  restaurantId: string,
  jobId: string,
  body: CommitImportJobBody,
  idempotencyKey: string,
): Promise<{ idempotentReplay: boolean; job: ImportJobDto }> {
  return apiRequest<{ idempotentReplay: boolean; job: ImportJobDto }>(
    `/api/v1/restaurants/${restaurantId}/data/imports/${jobId}/commit`,
    {
      method: "POST",
      body,
      idempotencyKey,
    },
  );
}

export async function fetchImportResults(
  restaurantId: string,
  jobId: string,
  options?: { cursor?: string | null | undefined; limit?: number | undefined },
): Promise<ImportResultsPageDto> {
  const qs = new URLSearchParams();
  if (options?.cursor) qs.set("cursor", options.cursor);
  if (options?.limit) qs.set("limit", String(options.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiRequest<ImportResultsPageDto>(
    `/api/v1/restaurants/${restaurantId}/data/imports/${jobId}/results${suffix}`,
  );
}

export async function fetchExportJobs(restaurantId: string): Promise<ExportJobsListDto> {
  return apiRequest<ExportJobsListDto>(`/api/v1/restaurants/${restaurantId}/data/exports`);
}

export async function createExportJob(
  restaurantId: string,
  body?: CreateExportJobBody,
): Promise<{ job: ExportJobDto }> {
  return apiRequest<{ job: ExportJobDto }>(`/api/v1/restaurants/${restaurantId}/data/exports`, {
    method: "POST",
    body: body ?? {},
  });
}

export async function createExportDownloadLink(
  restaurantId: string,
  jobId: string,
  body?: CreateExportDownloadLinkBody,
): Promise<ExportDownloadLinkDto> {
  return apiRequest<ExportDownloadLinkDto>(
    `/api/v1/restaurants/${restaurantId}/data/exports/${jobId}/download-link`,
    {
      method: "POST",
      body: body ?? {},
    },
  );
}
