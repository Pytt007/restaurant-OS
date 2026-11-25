"use client";

import {
  ApiClientError,
  closeAdminFinancialResolution,
  fetchAdminFinancialResolutions,
  openAdminFinancialResolution,
  proposeAdminFinancialResolution,
} from "@/lib/api-client";
import type {
  AdminFinancialResolutionsListData,
  FinancialResolutionActionKindDto,
  FinancialResolutionCaseTypeDto,
} from "@ros/contracts";
import { useCallback, useEffect, useState } from "react";

export function useAdminFinance(enabled: boolean) {
  const [data, setData] = useState<AdminFinancialResolutionsListData | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const res = await fetchAdminFinancialResolutions();
      setData(res);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
        setError(err.message);
      } else {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Impossible de charger la console Super Administration Financière SaaS.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleOpenResolution = useCallback(
    async (params: {
      restaurantId: string;
      caseType: FinancialResolutionCaseTypeDto;
      justification: string;
      relatedCycles: string[];
    }) => {
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await openAdminFinancialResolution(params);
        setFeedback(`Dossier financier ${res.resolution.caseReference} ouvert.`);
        await refresh();
      } catch (err) {
        setError(
          err instanceof ApiClientError ? err.message : "Échec de l'ouverture du dossier.",
        );
      } finally {
        setSubmitting(false);
      }
    },
    [refresh],
  );

  const handlePropose = useCallback(
    async (
      resolutionId: string,
      params: {
        actionKind: FinancialResolutionActionKindDto;
        targetPlanCode: "starter" | "pro" | "premium";
        summary: string;
      },
    ) => {
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await proposeAdminFinancialResolution(resolutionId, {
          ...params,
          noRetroactiveBillingConfirmed: true,
          noAutoRefundOrProrataConfirmed: true,
        });
        setFeedback(
          `Proposition enregistrée sur ${res.resolution.caseReference}. En attente de l'accord explicite du propriétaire (DEC-059).`,
        );
        await refresh();
      } catch (err) {
        setError(
          err instanceof ApiClientError ? err.message : "Échec de l'enregistrement de la proposition.",
        );
      } finally {
        setSubmitting(false);
      }
    },
    [refresh],
  );

  const handleClose = useCallback(
    async (
      resolutionId: string,
      outcome: "closed_resolved" | "closed_rejected",
      reason: string,
    ) => {
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await closeAdminFinancialResolution(resolutionId, { outcome, reason });
        setFeedback(`Dossier ${res.resolution.caseReference} clôturé (${res.resolution.status}).`);
        await refresh();
      } catch (err) {
        setError(
          err instanceof ApiClientError ? err.message : "Échec de la clôture du dossier.",
        );
      } finally {
        setSubmitting(false);
      }
    },
    [refresh],
  );

  return {
    data,
    loading,
    submitting,
    forbidden,
    error,
    feedback,
    refresh,
    handleOpenResolution,
    handlePropose,
    handleClose,
  };
}
