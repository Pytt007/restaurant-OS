"use client";

import {
  ApiClientError,
  createCrmCustomer,
  fetchCrmCustomerDetail,
  fetchCrmCustomers,
  updateCrmCustomer,
  type CrmCustomerDetailPayload,
} from "@/lib/api-client-l12";
import type { CrmCustomerTagDto, CrmCustomersListData } from "@ros/contracts";
import { useCallback, useEffect, useState } from "react";

export function useCrmCustomers(restaurantId: string | null) {
  const [data, setData] = useState<CrmCustomersListData | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<CrmCustomerDetailPayload | null>(null);
  const [search, setSearch] = useState("");
  const [period, setPeriod] = useState<"all" | "30d" | "90d" | "365d">("all");
  const [tag, setTag] = useState<"all" | CrmCustomerTagDto>("all");
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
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
      const res = await fetchCrmCustomers(restaurantId, {
        search: search.trim() || undefined,
        period,
        tag,
      });
      setData(res);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
        setError(err.message);
      } else {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Impossible de charger le répertoire clients.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, [restaurantId, search, period, tag]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const selectCustomer = useCallback(
    async (customerId: string) => {
      if (!restaurantId) return;
      setDetailLoading(true);
      setError(null);
      try {
        const detail = await fetchCrmCustomerDetail(restaurantId, customerId);
        setSelectedDetail(detail);
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Impossible de consulter cette fiche client.",
        );
      } finally {
        setDetailLoading(false);
      }
    },
    [restaurantId],
  );

  const handleCreateCustomer = useCallback(
    async (input: {
      name: string;
      phoneE164?: string | null;
      email?: string | null;
      notesRedacted?: string | null;
      tags?: CrmCustomerTagDto[];
      dietaryNotes?: string | null;
    }) => {
      if (!restaurantId) return false;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await createCrmCustomer(restaurantId, input);
        setFeedback(`Fiche client « ${res.customer.name} » créée.`);
        await refresh();
        return true;
      } catch (err) {
        setError(
          err instanceof ApiClientError ? err.message : "Échec de création de la fiche client.",
        );
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh],
  );

  const handleUpdateCustomer = useCallback(
    async (
      customerId: string,
      input: {
        name?: string;
        phoneE164?: string | null;
        email?: string | null;
        notesRedacted?: string | null;
        tags?: CrmCustomerTagDto[];
        dietaryNotes?: string | null;
      },
    ) => {
      if (!restaurantId) return false;
      setSubmitting(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await updateCrmCustomer(restaurantId, customerId, input);
        setFeedback(`Fiche client « ${res.customer.name} » mise à jour.`);
        await refresh();
        await selectCustomer(customerId);
        return true;
      } catch (err) {
        setError(
          err instanceof ApiClientError ? err.message : "Échec de mise à jour de la fiche client.",
        );
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [restaurantId, refresh, selectCustomer],
  );

  return {
    data,
    selectedDetail,
    setSelectedDetail,
    search,
    setSearch,
    period,
    setPeriod,
    tag,
    setTag,
    loading,
    detailLoading,
    submitting,
    forbidden,
    error,
    feedback,
    refresh,
    selectCustomer,
    handleCreateCustomer,
    handleUpdateCustomer,
  };
}
