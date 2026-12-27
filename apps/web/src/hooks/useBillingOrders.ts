"use client";

import {
  cancelOrder,
  createRenewalOrder,
  fetchOrderDetail,
  fetchOrdersList,
} from "@/lib/api-client";
import type {
  CreateRenewalOrderResponseData,
  OrderDetailData,
  OrdersListData,
} from "@ros/contracts";
import { useCallback, useEffect, useState } from "react";

export function useBillingOrders(
  restaurantId: string | null,
  canChangeBilling: boolean,
  onSubscriptionChanged?: () => void,
) {
  const [ordersData, setOrdersData] = useState<OrdersListData | null>(null);
  const [returnedOrderDetail, setReturnedOrderDetail] = useState<OrderDetailData | null>(null);
  const [checkoutReturnHint, setCheckoutReturnHint] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!restaurantId || !canChangeBilling) {
      setOrdersData(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await fetchOrdersList(restaurantId);
      setOrdersData(list);

      if (typeof window !== "undefined") {
        const params = new URLSearchParams(window.location.search);
        const returnFlag = params.get("checkout");
        const orderId = params.get("orderId");
        if (returnFlag && orderId) {
          setCheckoutReturnHint(returnFlag);
          try {
            // PAY-004 : relit l'état autoritaire côté serveur sans jamais activer depuis l'URL
            const detail = await fetchOrderDetail(restaurantId, orderId, true);
            setReturnedOrderDetail(detail);
          } catch {
            setReturnedOrderDetail(null);
          }
        }
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Impossible de charger l'historique des commandes et factures.",
      );
    } finally {
      setLoading(false);
    }
  }, [restaurantId, canChangeBilling]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleCreateRenewalOrder = useCallback(
    async (
      planCode?: "starter" | "pro" | "premium",
    ): Promise<CreateRenewalOrderResponseData | null> => {
      if (!restaurantId) return null;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const created = await createRenewalOrder(restaurantId, {
          ...(planCode ? { planCode } : {}),
          clientAcknowledged: true,
        });
        const isLiveCheckout =
          created.attempt.provider === "jeko" &&
          created.attempt.checkoutUrl.startsWith("https://");
        if (isLiveCheckout && typeof window !== "undefined") {
          setFeedback(
            `Commande ${created.order.orderReference} créée. Redirection vers la page de paiement sécurisée Jèko...`,
          );
          window.location.assign(created.attempt.checkoutUrl);
          return created;
        }
        setFeedback(
          `Commande ${created.order.orderReference} initialisée en attente. Aucune activation n'intervient avant confirmation serveur.`,
        );
        await refresh();
        onSubscriptionChanged?.();
        return created;
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Impossible de créer la commande de renouvellement.",
        );
        return null;
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh, onSubscriptionChanged],
  );

  const handleCancelOrder = useCallback(
    async (orderId: string) => {
      if (!restaurantId) return;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const canceled = await cancelOrder(restaurantId, orderId, "Annulation demandée par le propriétaire");
        setFeedback(`Commande ${canceled.orderReference} annulée.`);
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Impossible d'annuler la commande.");
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh],
  );

  return {
    ordersData,
    returnedOrderDetail,
    checkoutReturnHint,
    loading,
    submitting,
    error,
    feedback,
    refresh,
    handleCreateRenewalOrder,
    handleCancelOrder,
  };
}
