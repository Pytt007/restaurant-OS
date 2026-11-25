"use client";

import {
  ApiClientError,
  activateRestaurant,
  fetchSubscriptionCycles,
  fetchSubscriptionOverview,
} from "@/lib/api-client";
import type {
  ActivateRestaurantResponseData,
  SubscriptionCyclesResponseData,
  SubscriptionOverviewData,
} from "@ros/contracts";
import { useCallback, useEffect, useState } from "react";

export function useSubscription(restaurantId: string | null) {
  const [overview, setOverview] = useState<SubscriptionOverviewData | null>(null);
  const [cyclesData, setCyclesData] = useState<SubscriptionCyclesResponseData | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [activating, setActivating] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState<boolean>(false);

  const refresh = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const sub = await fetchSubscriptionOverview(restaurantId);
      setOverview(sub);

      if (sub.permissions.canReadCycles) {
        const cycles = await fetchSubscriptionCycles(restaurantId);
        setCyclesData(cycles);
      } else {
        setCyclesData(null);
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
        setError(err.message);
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Impossible de charger les données d'abonnement.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, [restaurantId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleActivate = useCallback(async (): Promise<ActivateRestaurantResponseData | null> => {
    if (!restaurantId) return null;
    setActivating(true);
    setError(null);
    setFeedback(null);
    try {
      const result = await activateRestaurant(restaurantId);
      setFeedback(
        result.trialGranted
          ? "Établissement activé : essai gratuit Pro de 14 jours démarré sans carte bancaire."
          : "Établissement activé en mode restreint : l'essai Pro de 14 jours a déjà été consommé par votre organisation.",
      );
      await refresh();
      return result;
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Impossible d'activer l'établissement.",
      );
      return null;
    } finally {
      setActivating(false);
    }
  }, [restaurantId, refresh]);

  return {
    overview,
    cyclesData,
    loading,
    activating,
    error,
    feedback,
    forbidden,
    refresh,
    handleActivate,
  };
}
