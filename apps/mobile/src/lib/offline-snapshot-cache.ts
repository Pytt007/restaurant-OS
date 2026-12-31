import type { OperationalReservationItem } from "@ros/contracts";
import type { SecureStorageAdapter } from "./token-storage";

export interface CachedMobileSnapshot<T> {
  cachedAtIso: string;
  payload: T;
}

const CHUNK_CHAR_LIMIT = 1750;
const MAX_CHUNKS = 18;
const sessionCache = new Map<string, CachedMobileSnapshot<unknown>>();

function sanitizeKeySegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48);
}

async function resolveDefaultStorage(
  explicit?: SecureStorageAdapter,
): Promise<SecureStorageAdapter> {
  if (explicit) return explicit;
  const mod = await import("./token-storage");
  return mod.mobileSecureStorage;
}

/**
 * Sauvegarde un snapshot opérationnel (liste des réservations du jour ou état de la salle)
 * en mémoire vive + stockage chiffré multi-segments compatible `expo-secure-store` (limite 2 Ko/clé),
 * afin de permettre à l'hôtesse à l'entrée de consulter les arrivées même lors d'une coupure 4G.
 */
export async function saveOfflineSnapshot<T>(
  namespace: string,
  scopeKey: string,
  payload: T,
  storage?: SecureStorageAdapter,
  nowUtc: Date = new Date(),
): Promise<void> {
  const baseKey = `ros_off_${sanitizeKeySegment(namespace)}_${sanitizeKeySegment(scopeKey)}`;
  const entry: CachedMobileSnapshot<T> = {
    cachedAtIso: nowUtc.toISOString(),
    payload,
  };
  sessionCache.set(baseKey, entry as CachedMobileSnapshot<unknown>);

  try {
    const targetStorage = await resolveDefaultStorage(storage);
    const serialized = JSON.stringify(entry);
    const totalChunks = Math.ceil(serialized.length / CHUNK_CHAR_LIMIT);
    if (totalChunks > MAX_CHUNKS) {
      // Garde uniquement le cache mémoire de session si le volume dépasse 31 Ko
      return;
    }

    for (let idx = 0; idx < totalChunks; idx += 1) {
      const slice = serialized.slice(
        idx * CHUNK_CHAR_LIMIT,
        (idx + 1) * CHUNK_CHAR_LIMIT,
      );
      await targetStorage.setItem(`${baseKey}_c${idx}`, slice);
    }
    await targetStorage.setItem(
      `${baseKey}_meta`,
      JSON.stringify({ chunks: totalChunks, cachedAtIso: entry.cachedAtIso }),
    );
  } catch {
    // Stockage persistant indisponible -> le cache mémoire de session reste actif
  }
}

export async function loadOfflineSnapshot<T>(
  namespace: string,
  scopeKey: string,
  storage?: SecureStorageAdapter,
): Promise<CachedMobileSnapshot<T> | null> {
  const baseKey = `ros_off_${sanitizeKeySegment(namespace)}_${sanitizeKeySegment(scopeKey)}`;
  const mem = sessionCache.get(baseKey);
  if (mem) {
    return mem as CachedMobileSnapshot<T>;
  }

  try {
    const targetStorage = await resolveDefaultStorage(storage);
    const metaRaw = await targetStorage.getItem(`${baseKey}_meta`);
    if (!metaRaw) return null;
    const meta = JSON.parse(metaRaw) as { chunks?: number };
    const chunks = Number(meta.chunks ?? 0);
    if (!Number.isInteger(chunks) || chunks <= 0 || chunks > MAX_CHUNKS) {
      return null;
    }

    let combined = "";
    for (let idx = 0; idx < chunks; idx += 1) {
      const part = await targetStorage.getItem(`${baseKey}_c${idx}`);
      if (part === null) return null;
      combined += part;
    }

    const parsed = JSON.parse(combined) as CachedMobileSnapshot<T>;
    if (!parsed || typeof parsed.cachedAtIso !== "string" || !("payload" in parsed)) {
      return null;
    }
    sessionCache.set(baseKey, parsed as CachedMobileSnapshot<unknown>);
    return parsed;
  } catch {
    return null;
  }
}

export function clearOfflineSessionMemory(): void {
  sessionCache.clear();
}

/**
 * Filtre localement la liste des réservations mises en cache hors-ligne par statut et recherche texte
 * (nom client, téléphone ou référence ROS-…).
 */
export function filterOfflineReservations(
  items: ReadonlyArray<OperationalReservationItem>,
  options: { stateFilter: string; searchText: string },
): OperationalReservationItem[] {
  const q = options.searchText.trim().toLowerCase();
  return items.filter((item) => {
    if (options.stateFilter === "active") {
      if (
        item.state !== "pending" &&
        item.state !== "confirmed" &&
        item.state !== "checked_in" &&
        item.state !== "seated"
      ) {
        return false;
      }
    } else if (options.stateFilter !== "all" && item.state !== options.stateFilter) {
      return false;
    }

    if (!q) return true;
    const haystack = [
      item.publicReference,
      item.customer.name,
      item.customer.phone ?? "",
      item.tableLabels.join(" "),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}
