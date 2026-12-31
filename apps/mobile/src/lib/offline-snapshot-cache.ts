import type { MeResponseData, OperationalReservationItem } from "@ros/contracts";
import type { SecureStorageAdapter } from "./token-storage";

export interface CachedMobileSnapshot<T> {
  cachedAtIso: string;
  payload: T;
}

/**
 * Limite stricte en OCTETS UTF-8 (inférieure aux 2 048 octets d'`expo-secure-store`),
 * garantissant qu'aucun caractère accentué ou emoji multi-octets ne fait déborder un segment.
 */
const CHUNK_BYTE_LIMIT = 1750;
const MAX_CHUNKS = 24;
const REGISTRY_KEY = "ros_off_registry_v1";
const REGISTRY_BYTE_LIMIT = 1750;
const MAX_KEY_SEGMENT_LEN = 72;

const sessionCache = new Map<string, CachedMobileSnapshot<unknown>>();
const writtenBaseKeys = new Map<string, number>();

// File séquentielle empêchant les courses concurrentes sur `ros_off_registry_v1`
let storageMutationChain: Promise<void> = Promise.resolve();

function enqueueStorageMutation<T>(task: () => Promise<T>): Promise<T> {
  const next = storageMutationChain.then(task, task);
  storageMutationChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Construit un segment de clé compatible `expo-secure-store` (`[A-Za-z0-9._-]`) SANS collision :
 * - Préserve intégralement les clés jusqu'à 72 caractères (ex. `${uuid}_${yyyy-mm-dd}_${stateFilter}` = 55–58 car.).
 * - Si la clé brute dépasse 72 caractères ou contient des caractères spéciaux remplacés, ajoute une empreinte FNV-1a 8 hex déterministe.
 */
function sanitizeKeySegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (cleaned === raw && cleaned.length <= MAX_KEY_SEGMENT_LEN) {
    return cleaned;
  }
  const hash = fnv1aHex(raw);
  return `${cleaned.slice(0, MAX_KEY_SEGMENT_LEN - 9)}_${hash}`;
}

export function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // Paire de substitution UTF-16 (emoji 4 octets UTF-8)
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Découpe une chaîne en segments ne dépassant jamais `maxBytes` octets UTF-8,
 * sans jamais couper au milieu d'une paire de substitution UTF-16 (emoji).
 */
export function splitIntoUtf8SafeChunks(str: string, maxBytes = CHUNK_BYTE_LIMIT): string[] {
  if (!str) return [""];
  const chunks: string[] = [];
  let chunkStart = 0;
  let currentBytes = 0;

  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    const isHighSurrogate = code >= 0xd800 && code <= 0xdbff && i + 1 < str.length;
    const charBytes =
      code <= 0x7f ? 1 : code <= 0x7ff ? 2 : isHighSurrogate ? 4 : 3;
    const charUnits = isHighSurrogate ? 2 : 1;

    if (currentBytes + charBytes > maxBytes && i > chunkStart) {
      chunks.push(str.slice(chunkStart, i));
      chunkStart = i;
      currentBytes = 0;
    }

    currentBytes += charBytes;
    if (charUnits === 2) {
      i += 1;
    }
  }

  if (chunkStart < str.length) {
    chunks.push(str.slice(chunkStart));
  }
  return chunks;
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

async function registerBaseKeyInternal(
  targetStorage: SecureStorageAdapter,
  baseKey: string,
  chunks: number,
): Promise<void> {
  writtenBaseKeys.set(baseKey, chunks);
  try {
    const raw = await targetStorage.getItem(REGISTRY_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    delete map[baseKey];
    map[baseKey] = chunks;

    while (
      Object.keys(map).length > 16 ||
      utf8ByteLength(JSON.stringify(map)) > REGISTRY_BYTE_LIMIT
    ) {
      const oldest = Object.keys(map)[0];
      if (!oldest || oldest === baseKey) break;
      const oldChunks = Number(map[oldest] ?? 0);
      delete map[oldest];
      await removeChunks(targetStorage, oldest, oldChunks);
    }

    const serialized = JSON.stringify(map);
    if (utf8ByteLength(serialized) <= REGISTRY_BYTE_LIMIT) {
      await targetStorage.setItem(REGISTRY_KEY, serialized);
    }
  } catch {
    // `writtenBaseKeys` assure tout de même le nettoyage en session
  }
}

/**
 * Sauvegarde un snapshot opérationnel en mémoire vive + stockage chiffré multi-segments
 * compatible `expo-secure-store` (strictement <= 1 750 octets UTF-8 par clé, écritures sérialisées).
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

  await enqueueStorageMutation(async () => {
    try {
      const targetStorage = await resolveDefaultStorage(storage);
      const serialized = JSON.stringify(entry);
      const slices = splitIntoUtf8SafeChunks(serialized, CHUNK_BYTE_LIMIT);
      const totalChunks = slices.length;
      if (totalChunks > MAX_CHUNKS) {
        return;
      }

      const prevMetaRaw = await targetStorage.getItem(`${baseKey}_meta`);
      const prevChunks = prevMetaRaw
        ? Number((JSON.parse(prevMetaRaw) as { chunks?: number }).chunks ?? 0)
        : 0;

      for (let idx = 0; idx < totalChunks; idx += 1) {
        await targetStorage.setItem(`${baseKey}_c${idx}`, slices[idx]!);
      }
      for (let idx = totalChunks; idx < prevChunks; idx += 1) {
        await targetStorage.removeItem(`${baseKey}_c${idx}`).catch(() => undefined);
      }

      await targetStorage.setItem(
        `${baseKey}_meta`,
        JSON.stringify({ chunks: totalChunks, cachedAtIso: entry.cachedAtIso }),
      );
      await registerBaseKeyInternal(targetStorage, baseKey, totalChunks);
    } catch {
      // Stockage persistant indisponible -> le cache mémoire de session reste actif
    }
  });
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
  await enqueueStorageMutation(async () => {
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
  });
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
