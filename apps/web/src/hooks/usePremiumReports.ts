"use client";

import {
  ApiClientError,
  copySavedReport,
  createSavedReport,
  exportReportCsv,
  fetchReportsOverview,
  revokeReportShare,
  shareSavedReport,
  updateSavedReport,
} from "@/lib/api-client-l12";
import type { ReportConfigDto, ReportsOverviewData } from "@ros/contracts";
import { useCallback, useEffect, useState } from "react";

export function usePremiumReports(restaurantId: string | null) {
  const [data, setData] = useState<ReportsOverviewData | null>(null);
  const [activeTab, setActiveTab] = useState<"own" | "shared_with_me" | "archive">("own");
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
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
      const res = await fetchReportsOverview(restaurantId);
      setData(res);
      setSelectedReportId((prev) => {
        if (prev && res.reports.some((r) => r.id === prev)) return prev;
        return res.reports[0]?.id ?? null;
      });
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
        setError(err.message);
      } else {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Impossible de charger les rapports analytiques.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, [restaurantId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleCreateReport = useCallback(
    async (title: string, config: ReportConfigDto) => {
      if (!restaurantId) return false;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await createSavedReport(restaurantId, { title, config });
        setFeedback(`Rapport privé « ${res.report.title} » créé.`);
        setActiveTab("own");
        setSelectedReportId(res.report.id);
        await refresh();
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : "Échec de création du rapport.");
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh],
  );

  const handleUpdateReport = useCallback(
    async (
      reportId: string,
      input: { title?: string; config?: ReportConfigDto; expectedVersion: number },
    ) => {
      if (!restaurantId) return false;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await updateSavedReport(restaurantId, reportId, input);
        setFeedback(`Rapport « ${res.report.title} » mis à jour (v${res.report.version}).`);
        await refresh();
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : "Échec de modification du rapport.");
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh],
  );

  const handleShareReport = useCallback(
    async (reportId: string, recipientMembershipId: string) => {
      if (!restaurantId) return false;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await shareSavedReport(restaurantId, reportId, recipientMembershipId);
        setFeedback(`Rapport partagé en lecture seule avec ${res.share.recipientName}.`);
        await refresh();
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : "Échec du partage.");
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh],
  );

  const handleRevokeShare = useCallback(
    async (reportId: string, shareId: string) => {
      if (!restaurantId) return false;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        await revokeReportShare(restaurantId, reportId, shareId);
        setFeedback("Partage révoqué immédiatement côté serveur.");
        await refresh();
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : "Échec de révocation du partage.");
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh],
  );

  const handleCopyReport = useCallback(
    async (reportId: string, title?: string) => {
      if (!restaurantId) return false;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await copySavedReport(restaurantId, reportId, title);
        setFeedback(`Copie modifiable « ${res.report.title} » créée.`);
        setActiveTab("own");
        setSelectedReportId(res.report.id);
        await refresh();
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : "Échec de copie du rapport.");
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh],
  );

  const handleExportCsv = useCallback(
    async (reportId: string) => {
      if (!restaurantId) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const { filename, csv } = await exportReportCsv(restaurantId, reportId, ";");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        setFeedback(`Export CSV sécurisé téléchargé (${filename}).`);
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : "Échec de l'export CSV.");
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId],
  );

  return {
    data,
    activeTab,
    setActiveTab,
    selectedReportId,
    setSelectedReportId,
    loading,
    submitting,
    forbidden,
    error,
    feedback,
    refresh,
    handleCreateReport,
    handleUpdateReport,
    handleShareReport,
    handleRevokeShare,
    handleCopyReport,
    handleExportCsv,
  };
}
