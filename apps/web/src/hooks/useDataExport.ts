"use client";

import { ApiClientError } from "@/lib/api-client";
import {
  createExportDownloadLink,
  createExportJob,
  fetchExportJobs,
} from "@/lib/api-client-l11";
import type { ExportDownloadLinkDto, ExportJobsListDto } from "@ros/contracts";
import { useCallback, useEffect, useState } from "react";

export function useDataExport(restaurantId: string | null) {
  const [listData, setListData] = useState<ExportJobsListDto | null>(null);
  const [latestLink, setLatestLink] = useState<ExportDownloadLinkDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const data = await fetchExportJobs(restaurantId);
      setListData(data);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : "Erreur de chargement des exports.");
      }
    } finally {
      setLoading(false);
    }
  }, [restaurantId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleCreateExport = useCallback(
    async (params?: { label?: string; currentPassword?: string }) => {
      if (!restaurantId) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const created = await createExportJob(restaurantId, {
          ...(params?.label?.trim() ? { label: params.label.trim() } : {}),
          ...(params?.currentPassword?.trim()
            ? { currentPassword: params.currentPassword.trim() }
            : {}),
        });
        setFeedback(
          `Archive ZIP générée (${created.job.byteSize ?? 0} octets). Générez maintenant un lien éphémère (15 min) pour la télécharger.`,
        );
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Impossible de générer l'archive ZIP.");
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh],
  );

  const handleIssueDownloadLink = useCallback(
    async (jobId: string, currentPassword?: string) => {
      if (!restaurantId) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const link = await createExportDownloadLink(restaurantId, jobId, {
          ...(currentPassword?.trim() ? { currentPassword: currentPassword.trim() } : {}),
        });
        setLatestLink(link);
        setFeedback(
          `Lien éphémère sécurisé généré (valable ${link.ttlMinutes} minutes, accès propriétaire authentifié uniquement).`,
        );
        await refresh();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Impossible de générer le lien de téléchargement.",
        );
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh],
  );

  return {
    listData,
    latestLink,
    loading,
    submitting,
    forbidden,
    error,
    feedback,
    refresh,
    handleCreateExport,
    handleIssueDownloadLink,
  };
}
