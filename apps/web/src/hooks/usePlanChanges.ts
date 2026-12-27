"use client";

import {
  acknowledgeTenantFinancialResolution,
  ApiClientError,
  cancelScheduledDowngrade,
  createAdminRegularizationOrder,
  createUpgradeOrder,
  fetchDowngradeOverview,
  fetchTenantFinancialResolutions,
  scheduleDowngrade,
} from "@/lib/api-client";
import type { DowngradeOverviewData, FinancialResolutionDto } from "@ros/contracts";
import { useCallback, useEffect, useState } from "react";

export function usePlanChanges(
  restaurantId: string | null,
  enabled: boolean,
  onMutated?: () => void,
) {
  const [overview, setOverview] = useState<DowngradeOverviewData | null>(null);
  const [resolutions, setResolutions] = useState<FinancialResolutionDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!restaurantId || !enabled) {
      setOverview(null);
      setResolutions([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [downRes, finRes] = await Promise.all([
        fetchDowngradeOverview(restaurantId).catch((err) => {
          if (err instanceof ApiClientError && err.status === 422) {
            return null;
          }
          throw err;
        }),
        fetchTenantFinancialResolutions(restaurantId),
      ]);
      setOverview(downRes);
      setResolutions(finRes.resolutions);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Impossible de charger les options de changement de formule.",
      );
    } finally {
      setLoading(false);
    }
  }, [restaurantId, enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleCreateUpgradeOrder = useCallback(
    async (targetPlanCode: "starter" | "pro" | "premium") => {
      if (!restaurantId) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await createUpgradeOrder(restaurantId, {
          targetPlanCode,
          clientAcknowledged: true,
        });
        const isLiveCheckout =
          res.attempt.provider === "jeko" &&
          res.attempt.checkoutUrl.startsWith("https://");
        if (isLiveCheckout && typeof window !== "undefined") {
          setFeedback(
            `Commande d'upgrade ${res.order.orderReference} créée. Redirection vers la page de paiement sécurisée Jèko...`,
          );
          window.location.assign(res.attempt.checkoutUrl);
          return;
        }
        setFeedback(
          `Commande d'upgrade ${res.order.orderReference} créée en attente serveur (${res.attempt.providerRef}). Aucune activation avant webhook vérifié.`,
        );
        await refresh();
        onMutated?.();
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Erreur lors de la création de la commande d'upgrade.",
        );
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh, onMutated],
  );

  const handleScheduleDowngrade = useCallback(
    async (params: {
      targetPlanCode: "starter" | "pro" | "premium";
      retainMemberIds: string[];
      retainZoneIds: string[];
    }) => {
      if (!restaurantId) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await scheduleDowngrade(restaurantId, {
          ...params,
          clientAcknowledged: true,
        });
        setFeedback(
          `Descente vers ${res.request.targetPlanCode.toUpperCase()} programmée pour le ${new Date(
            res.request.effectiveAt,
          ).toLocaleDateString("fr-FR")}. Vos données et historiques seront intégralement préservés.`,
        );
        await refresh();
        onMutated?.();
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Impossible de programmer la descente de formule.",
        );
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh, onMutated],
  );

  const handleCancelDowngrade = useCallback(async () => {
    if (!restaurantId) return;
    setSubmitting(true);
    setError(null);
    setFeedback(null);
    try {
      await cancelScheduledDowngrade(restaurantId, "Annulé depuis l'espace abonnement");
      setFeedback("La descente programmée a été annulée avant son échéance.");
      await refresh();
      onMutated?.();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Impossible d'annuler la descente programmée.",
      );
    } finally {
      setSubmitting(false);
    }
  }, [restaurantId, refresh, onMutated]);

  const handleAcknowledgeResolution = useCallback(
    async (resolutionId: string) => {
      if (!restaurantId) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await acknowledgeTenantFinancialResolution(restaurantId, resolutionId);
        setFeedback(
          `Accord propriétaire enregistré sur le dossier ${res.resolution.caseReference}.`,
        );
        await refresh();
        onMutated?.();
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Impossible d'enregistrer votre accord sur ce dossier.",
        );
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh, onMutated],
  );

  const handleStartRegularizationOrder = useCallback(
    async (financialResolutionId: string) => {
      if (!restaurantId) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await createAdminRegularizationOrder(restaurantId, {
          financialResolutionId,
          clientAcknowledged: true,
        });
        const isLiveCheckout =
          res.attempt.provider === "jeko" &&
          res.attempt.checkoutUrl.startsWith("https://");
        if (isLiveCheckout && typeof window !== "undefined") {
          setFeedback(
            `Commande de reprise ${res.order.orderReference} créée. Redirection vers la page de paiement sécurisée Jèko...`,
          );
          window.location.assign(res.attempt.checkoutUrl);
          return;
        }
        setFeedback(
          `Commande de reprise ${res.order.orderReference} initialisée en attente de confirmation webhook.`,
        );
        await refresh();
        onMutated?.();
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Impossible d'initier la commande de reprise.",
        );
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh, onMutated],
  );

  return {
    overview,
    resolutions,
    loading,
    submitting,
    error,
    feedback,
    refresh,
    handleCreateUpgradeOrder,
    handleScheduleDowngrade,
    handleCancelDowngrade,
    handleAcknowledgeResolution,
    handleStartRegularizationOrder,
  };
}
