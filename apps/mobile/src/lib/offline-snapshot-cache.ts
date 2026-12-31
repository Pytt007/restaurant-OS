import type { MeResponseData, OperationalReservationItem } from "@ros/contracts";
import type { SecureStorageAdapter } from "./token-storage";

export interface CachedMobileSnapshot<T> {
  cachedAtIso: string;
  payload: T;
}

const CHUNK_CHAR_LIMIT = 1750;
const MAX_CHUNKS = 24;
const REGISTRY_KEY = "ros_off_registry_v1";
const REGISTRY_CHAR_LIMIT = 1750;
const sessionCache = new Map<string, CachedMobileSnapshot<unknown>>();
const writtenBaseKeys = new Map<string, number>();

function sanitizeKeySegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
}

async function resolveDefaultStorage(
  storage?: SecureStorageAdapter,
): Promise<SecureStorageAdapter> {
  if (storage) return storage;
  const mod = await import("./token-storage");
  return mod.mobileSecureStorage;
}

async function removeChunks(
  targetStorage: SecureStorageAdapter,
  baseKey: string,
  count: number,
): Promise<void> {
  const safeCount = Math.min(MAX_CHUNKS, Math.max(0, Number(count) || 0));
  await targetStorage.removeItem(`${baseKey}_meta`).catch(() => undefined);
  for (let idx = 0; idx < safeCount; idx += 1) {
    await targetStorage.removeItem(`${baseKey}_c${idx}`).catch(() => undefined);
  }
  writtenBaseKeys.delete(baseKey);
}

async function registerBaseKey(
  targetStorage: SecureStorageAdapter,
  baseKey: string,
  chunks: number,
): Promise<void> {
  writtenBaseKeys.set(baseKey, chunks);
  try {
    const raw = await targetStorage.getItem(REGISTRY_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    // Réinsère en fin de map pour garder un ordre LRU simple
    delete map[baseKey];
    map[baseKey] = chunks;

    // Éviction par nombre ET par taille réelle (limite 2 048 octets d'expo-secure-store)
    while (Object.keys(map).length > 16 || JSON.stringify(map).length > REGISTRY_CHAR_LIMIT) {
      const oldest = Object.keys(map)[0];
      if (!oldest || oldest === baseKey) break;
      const oldChunks = Number(map[oldest] ?? 0);
      delete map[oldest];
      await removeChunks(targetStorage, oldest, oldChunks);
    }

    const serialized = JSON.stringify(map);
    if (serialized.length <= REGISTRY_CHAR_LIMIT) {
      await targetStorage.setItem(REGISTRY_KEY, serialized);
    }
  } catch {
    // Ignore erreur d'indexation ; `writtenBaseKeys` assure le nettoyage en session
  }
}

/**
 * Sauvegarde un snapshot opérationnel (profil `/me`, liste des réservations ou état de la salle)
 * en mémoire vive + stockage chiffré multi-segments compatible `expo-secure-store` (limite 2 Ko/clé).
 */
export async function saveOfflineSnapshot<T>(
  namespace: string,
  key: string,
  payload: T,
  storage?: SecureStorageAdapter,
  now = new Date(),
): Promise<void> {
  const baseKey = `ros_off_${sanitizeKeySegment(namespace)}_${sanitizeKeySegment(key)}`;
  const entry: CachedMobileSnapshot<T> = {
    cachedAtIso: now.toISOString(),
    payload,
  };
  sessionCache.set(baseKey, entry);

  try {
    const targetStorage = await resolveDefaultStorage(storage);
    const serialized = JSON.stringify(entry);
    const totalChunks = Math.ceil(serialized.length / CHUNK_CHAR_LIMIT);
    if (totalChunks > MAX_CHUNKS) {
      return;
    }

    const prevMetaRaw = await targetStorage.getItem(`${baseKey}_meta`);
    const prevChunks = prevMetaRaw
      ? Number((JSON.parse(prevMetaRaw) as { chunks?: number }).chunks ?? 0)
      : 0;

    for (let idx = 0; idx < totalChunks; idx += 1) {
      const slice = serialized.slice(idx * CHUNK_CHAR_LIMIT, (idx + 1) * CHUNK_CHAR_LIMIT);
      await targetStorage.setItem(`${baseKey}_c${idx}`, slice);
    }
    for (let idx = totalChunks; idx < prevChunks; idx += 1) {
      await targetStorage.removeItem(`${baseKey}_c${idx}`).catch(() => undefined);
    }

    await targetStorage.setItem(
      `${baseKey}_meta`,
      JSON.stringify({ chunks: totalChunks, cachedAtIso: entry.cachedAtIso }),
    );
    await registerBaseKey(targetStorage, baseKey, totalChunks);
  } catch {
    // Stockage persistant indisponible -> le cache mémoire de session reste actif
  }
}

export async function loadOfflineSnapshot<T>(
  namespace: string,
  key: string,
  storage?: SecureStorageAdapter,
): Promise<CachedMobileSnapshot<T> | null> {
  const baseKey = `ros_off_${sanitizeKeySegment(namespace)}_${sanitizeKeySegment(key)}`;
  const mem = sessionCache.get(baseKey);
  if (mem) {
    return mem as CachedMobileSnapshot<T>;
  }

  try {
    const targetStorage = await resolveDefaultStorage(storage);
    const metaRaw = await targetStorage.getItem(`${baseKey}_meta`);
    if (!metaRaw) return null;
    const meta = JSON.parse(metaRaw) as { chunks?: number };
    const totalChunks = Number(meta.chunks ?? 0);
    if (!Number.isInteger(totalChunks) || totalChunks <= 0 || totalChunks > MAX_CHUNKS) {
      return null;
    }

    const parts: string[] = [];
    for (let idx = 0; idx < totalChunks; idx += 1) {
      const part = await targetStorage.getItem(`${baseKey}_c${idx}`);
      if (part === null) return null;
      parts.push(part);
    }

    const parsed = JSON.parse(parts.join("")) as CachedMobileSnapshot<T>;
    if (!parsed || typeof parsed.cachedAtIso !== "string") {
      return null;
    }
    sessionCache.set(baseKey, parsed);
    writtenBaseKeys.set(baseKey, totalChunks);
    return parsed;
  } catch {
    return null;
  }
}

export function clearOfflineSessionMemory(): void {
  sessionCache.clear();
}

/**
 * Purge intégralement tous les snapshots hors-ligne (mémoire vive + registre + clés connues en session
 * dans `expo-secure-store`) lors d'une déconnexion ou d'un changement d'environnement API.
 */
export async function purgeAllOfflineSnapshots(
  storage?: SecureStorageAdapter,
): Promise<void> {
  sessionCache.clear();
  const keysToClean = new Map<string, number>(writtenBaseKeys);
  writtenBaseKeys.clear();
  try {
    const targetStorage = await resolveDefaultStorage(storage);
    const raw = await targetStorage.getItem(REGISTRY_KEY);
    if (raw) {
      const map = JSON.parse(raw) as Record<string, number>;
      for (const [baseKey, count] of Object.entries(map)) {
        const existing = keysToClean.get(baseKey) ?? 0;
        keysToClean.set(baseKey, Math.max(existing, Number(count) || 0));
      }
    }
    for (const [baseKey, count] of keysToClean.entries()) {
      await removeChunks(targetStorage, baseKey, count);
    }
    await targetStorage.removeItem(REGISTRY_KEY).catch(() => undefined);
  } catch {
    // Ignore erreur de nettoyage
  }
}

export async function saveOfflineMeProfile(
  me: MeResponseData,
  storage?: SecureStorageAdapter,
): Promise<void> {
  await saveOfflineSnapshot("auth_me", "current", me, storage);
}

export async function loadOfflineMeProfile(
  storage?: SecureStorageAdapter,
): Promise<CachedMobileSnapshot<MeResponseData> | null> {
  return loadOfflineSnapshot<MeResponseData>("auth_me", "current", storage);
}

/**
 * Filtre localement la liste des réservations mises en cache hors-ligne par statut et recherche texte.
 */
export function filterOfflineReservations(
  items: ReadonlyArray<OperationalReservationItem>,
  options: { stateFilter: string; searchText: string },
): OperationalReservationItem[] {
  const needle = options.searchText.trim().toLowerCase();
  const activeStates = new Set<OperationalReservationItem["state"]>([
    "pending",
    "confirmed",
    "checked_in",
    "seated",
  ]);

  return items.filter((item) => {
    if (options.stateFilter === "active") {
      if (!activeStates.has(item.state)) return false;
    } else if (options.stateFilter !== "all" && item.state !== options.stateFilter) {
      return false;
    }

    if (!needle) return true;
    const haystack = [
      item.customer.name,
      item.customer.phone ?? "",
      item.publicReference,
      item.serviceName,
      item.tableLabels.join(" "),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}
