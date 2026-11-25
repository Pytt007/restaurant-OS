"use client";

import { ApiClientError, fetchMe } from "@/lib/api-client";
import type { MeResponseData } from "@ros/contracts";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

export function useMeSession() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const data = await fetchMe();
      setMe(data);
      return data;
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        router.push("/connexion");
        return null;
      }
      setError(err instanceof Error ? err.message : "Impossible de charger votre session.");
      return null;
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const activeRestaurant =
    me?.restaurants.find((r) => r.id === me.activeRestaurantId) ?? null;

  return { me, activeRestaurant, loading, error, reload };
}
