"use client";

import { ApiClientError } from "@/lib/api-client";
import {
  commitImportJob,
  createImportJob,
  fetchImportJobs,
  fetchImportResults,
  previewImportJob,
  saveImportMapping,
  uploadImportSourceFile,
  uploadImportSourceText,
} from "@/lib/api-client-l11";
import type {
  ImportColumnMappingEntryDto,
  ImportEntityKindDto,
  ImportJobDto,
  ImportJobsListDto,
  ImportResultsPageDto,
} from "@ros/contracts";
import { useCallback, useEffect, useState } from "react";

export function useDataImport(restaurantId: string | null) {
  const [listData, setListData] = useState<ImportJobsListDto | null>(null);
  const [activeJob, setActiveJob] = useState<ImportJobDto | null>(null);
  const [resultsPage, setResultsPage] = useState<ImportResultsPageDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const refreshList = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const data = await fetchImportJobs(restaurantId);
      setListData(data);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : "Erreur de chargement des imports.");
      }
    } finally {
      setLoading(false);
    }
  }, [restaurantId]);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  const loadJobResults = useCallback(
    async (jobId: string, cursor?: string | null) => {
      if (!restaurantId) return;
      try {
        const page = await fetchImportResults(restaurantId, jobId, { cursor, limit: 50 });
        setResultsPage(page);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Impossible de lire le rapport de lignes.");
      }
    },
    [restaurantId],
  );

  const handleStartAndUpload = useCallback(
    async (params: {
      sourceLabel: string;
      entityKind: ImportEntityKindDto;
      sourceTimezone: string;
      file?: File | null;
      pastedCsv?: string;
    }) => {
      if (!restaurantId) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const created = await createImportJob(restaurantId, {
          sourceLabel: params.sourceLabel.trim() || "Import CSV/XLSX",
          entityKind: params.entityKind,
          sourceTimezone: params.sourceTimezone,
        });
        let uploaded: { job: ImportJobDto };
        if (params.file) {
          uploaded = await uploadImportSourceFile(restaurantId, created.job.id, params.file);
        } else if (params.pastedCsv && params.pastedCsv.trim().length > 0) {
          uploaded = await uploadImportSourceText(
            restaurantId,
            created.job.id,
            `${params.entityKind}.csv`,
            params.pastedCsv,
          );
        } else {
          throw new Error("Sélectionnez un fichier CSV/XLSX ou collez un contenu CSV UTF-8.");
        }
        setActiveJob(uploaded.job);
        setResultsPage(null);
        setFeedback(
          `Fichier analysé (${uploaded.job.totalRows} ligne(s), ${uploaded.job.detectedHeaders.length} colonne(s)).`,
        );
        await refreshList();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Échec de l'envoi du fichier.");
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refreshList],
  );

  const handleSaveMappingAndPreview = useCallback(
    async (params: {
      entityKind: ImportEntityKindDto;
      sourceTimezone: string;
      includeOrdinaryNotes: boolean;
      mappings: ImportColumnMappingEntryDto[];
      excludeRowNumbers?: number[];
    }) => {
      if (!restaurantId || !activeJob) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        await saveImportMapping(restaurantId, activeJob.id, {
          entityKind: params.entityKind,
          sourceTimezone: params.sourceTimezone,
          includeOrdinaryNotes: params.includeOrdinaryNotes,
          mappings: params.mappings,
        });
        const previewed = await previewImportJob(restaurantId, activeJob.id, {
          excludeRowNumbers: params.excludeRowNumbers,
        });
        setActiveJob(previewed.job);
        await loadJobResults(previewed.job.id);
        setFeedback("Prévisualisation à blanc calculée sans aucune écriture métier.");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Erreur lors de la prévisualisation.");
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, activeJob, loadJobResults],
  );

  const handleRePreview = useCallback(
    async (excludeRowNumbers: number[]) => {
      if (!restaurantId || !activeJob) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const previewed = await previewImportJob(restaurantId, activeJob.id, {
          excludeRowNumbers,
        });
        setActiveJob(previewed.job);
        await loadJobResults(previewed.job.id);
        setFeedback("Nouvelle prévisualisation recalculée après exclusion des anomalies.");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Erreur lors du recalcul de prévisualisation.");
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, activeJob, loadJobResults],
  );

  const handleCommit = useCallback(
    async (params: {
      selectedRowNumbers: number[];
      currentPassword?: string;
    }) => {
      if (!restaurantId || !activeJob || !activeJob.previewVersion) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const idemKey = `l11-ui-${activeJob.id.slice(0, 12)}-${activeJob.previewVersion.slice(0, 12)}`;
        const result = await commitImportJob(
          restaurantId,
          activeJob.id,
          {
            previewVersion: activeJob.previewVersion,
            selectedRowNumbers: params.selectedRowNumbers,
            confirmNoNotifications: true,
            confirmOwnerResponsibility: true,
            ...(params.currentPassword?.trim()
              ? { currentPassword: params.currentPassword.trim() }
              : {}),
          },
          idemKey,
        );
        setActiveJob(result.job);
        await loadJobResults(result.job.id);
        await refreshList();
        setFeedback(
          `Import finalisé : ${result.job.commitSummary?.importedCount ?? 0} ligne(s) importée(s), 0 notification automatique envoyée.`,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : "Échec du commit transactionnel.");
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, activeJob, loadJobResults, refreshList],
  );

  const handleSelectExistingJob = useCallback(
    async (job: ImportJobDto) => {
      setActiveJob(job);
      setError(null);
      setFeedback(null);
      if (job.status === "previewed" || job.status === "completed") {
        await loadJobResults(job.id);
      } else {
        setResultsPage(null);
      }
    },
    [loadJobResults],
  );

  const handleResetWizard = useCallback(() => {
    setActiveJob(null);
    setResultsPage(null);
    setError(null);
    setFeedback(null);
  }, []);

  return {
    listData,
    activeJob,
    resultsPage,
    loading,
    submitting,
    forbidden,
    error,
    feedback,
    refreshList,
    loadJobResults,
    handleStartAndUpload,
    handleSaveMappingAndPreview,
    handleRePreview,
    handleCommit,
    handleSelectExistingJob,
    handleResetWizard,
  };
}
