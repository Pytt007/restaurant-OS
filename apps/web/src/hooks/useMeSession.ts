"use client";

import { ApiClientError, fetchMe } from "@/lib/api-client";
import type { MeResponseData } from "@ros/contracts";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

let cachedMeSession: MeResponseData | null = null;
let cachedMeAt = 0;
let inflightMePromise: Promise<MeResponseData> | null = null;
const sessionListeners = new Set<(next: MeResponseData | null) => void>();

const SESSION_SOFT_TTL_MS = 5000;

export function getCachedMeSession(): MeResponseData | null {
  return cachedMeSession;
}

export function setCachedMeSession(next: MeResponseData | null): void {
  cachedMeSession = next;
  cachedMeAt = next ? Date.now() : 0;
  for (const listener of sessionListeners) {
    listener(next);
  }
}

export function clearCachedMeSession(): void {
  inflightMePromise = null;
  setCachedMeSession(null);
}

export function useMeSession() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(() => cachedMeSession);
  const [loading, setLoading] = useState<boolean>(() => cachedMeSession === null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onSessionUpdate = (next: MeResponseData | null) => {
      setMe(next);
      if (next) {
        setLoading(false);
      }
    };
    sessionListeners.add(onSessionUpdate);
    if (cachedMeSession && me !== cachedMeSession) {
      setMe(cachedMeSession);
      setLoading(false);
    }
    return () => {
      sessionListeners.delete(onSessionUpdate);
    };
  }, [me]);

  const reload = useCallback(
    async (options?: { force?: boolean }) => {
      const force = options?.force ?? true;
      setError(null);

      if (
        !force &&
        cachedMeSession !== null &&
        Date.now() - cachedMeAt < SESSION_SOFT_TTL_MS
      ) {
        setMe(cachedMeSession);
        setLoading(false);
        return cachedMeSession;
      }

      if (cachedMeSession === null) {
        setLoading(true);
      }

      try {
        let promise = !force ? inflightMePromise : null;
        if (!promise) {
          promise = fetchMe();
          inflightMePromise = promise;
        }
        const data = await promise;
        if (inflightMePromise === promise) {
          inflightMePromise = null;
        }
        setCachedMeSession(data);
        return data;
      } catch (err) {
        inflightMePromise = null;
        if (err instanceof ApiClientError && err.status === 401) {
          clearCachedMeSession();
          router.push("/connexion");
          return null;
        }
        setError(err instanceof Error ? err.message : "Impossible de charger votre session.");
        return null;
      } finally {
        setLoading(false);
      }
    },
    [router],
  );

  useEffect(() => {
    void reload({ force: false });
  }, [reload]);

  const activeRestaurant =
    me?.restaurants.find((r) => r.id === me.activeRestaurantId) ?? null;

  return { me, activeRestaurant, loading, error, reload };
}
