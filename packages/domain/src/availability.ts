import { PLAN_ENTITLEMENTS_V42, type PlanCode } from "./index";

/**
 * Règles figées V4.2 pour les horaires, créneaux et disponibilités (DEC-062, DEC-063, DEC-064,
 * 01_PRD_et_regles_metier.md §6). Aucune nouvelle valeur inventée.
 */
export const AVAILABILITY_POLICY_V42 = {
  slotStepMinutes: 15,
  defaultDurationMinutes: 90,
  allowedDurationsMinutes: [60, 90, 120, 150, 180] as const,
  bookingHorizonDays: 90,
  minNoticeMinutes: 30,
  defaultTimeZone: "Africa/Abidjan",
} as const;

export type AllowedDurationMinutes =
  (typeof AVAILABILITY_POLICY_V42.allowedDurationsMinutes)[number];

export interface ServiceScheduleRule {
  id: string;
  weekday: number; // 0 = Dimanche .. 6 = Samedi
  serviceName: string;
  localStart: string; // HH:MM or HH:MM:SS
  localEnd: string; // HH:MM or HH:MM:SS (if <= localStart, crosses midnight to J+1)
  durationMinutes: AllowedDurationMinutes;
  slotStepMinutes: number;
  isActive: boolean;
}

export interface ScheduleExceptionRule {
  id: string;
  localDate: string; // YYYY-MM-DD
  serviceId: string | null; // null => toute la journée
  closed: boolean;
  overrideStart: string | null;
  overrideEnd: string | null;
  reason: string | null;
}

export interface DiningTableSpec {
  id: string;
  zoneId: string;
  label: string;
  minCapacity: number;
  maxCapacity: number;
  isActive: boolean;
  zoneIsActive: boolean;
}

export interface TableCombinationSpec {
  id: string;
  name: string;
  minCapacity: number;
  totalCapacity: number;
  isActive: boolean;
  memberTableIds: string[];
}

export interface ActiveOccupancyInterval {
  tableId: string;
  startsAtUtc: Date;
  endsAtUtc: Date;
}

export interface EffectiveServiceWindow {
  serviceId: string;
  serviceName: string;
  localDate: string;
  windowStartUtc: Date;
  windowEndUtc: Date;
  durationMinutes: AllowedDurationMinutes;
  slotStepMinutes: number;
  crossesMidnight: boolean;
}

export interface TableAllocationCandidate {
  kind: "single" | "combination";
  combinationId: string | null;
  tableIds: string[];
  zoneIds: string[];
  capacity: number;
  waste: number;
}

export interface AvailabilitySlotResult {
  serviceId: string;
  serviceName: string;
  startsAt: string; // ISO 8601 UTC
  endsAt: string; // ISO 8601 UTC
  durationMinutes: AllowedDurationMinutes;
  available: boolean;
  crossesMidnight: boolean;
  candidateCount: number;
  bestAllocation: TableAllocationCandidate | null;
}

const LOCAL_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

export function normalizeEntityName(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function isValidIanaTimeZone(timeZone: string): boolean {
  const trimmed = timeZone.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function parseTimeToMinutes(localTime: string): number {
  const match = LOCAL_TIME_REGEX.exec(localTime.trim());
  if (!match) {
    throw new Error(`Heure locale invalide (attendu HH:MM) : ${localTime}`);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

export function normalizeLocalTime(localTime: string): string {
  const match = LOCAL_TIME_REGEX.exec(localTime.trim());
  if (!match) {
    throw new Error(`Heure locale invalide (attendu HH:MM) : ${localTime}`);
  }
  return `${match[1]}:${match[2]}`;
}

export function isOvernightService(localStart: string, localEnd: string): boolean {
  const startMin = parseTimeToMinutes(localStart);
  const endMin = parseTimeToMinutes(localEnd);
  return endMin < startMin;
}

export function parseLocalDateParts(localDate: string): { year: number; month: number; day: number } {
  const match = LOCAL_DATE_REGEX.exec(localDate.trim());
  if (!match) {
    throw new Error(`Date locale invalide (attendu YYYY-MM-DD) : ${localDate}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Date calendaire inexistante : ${localDate}`);
  }
  return { year, month, day };
}

export function addDaysToLocalDate(localDate: string, days: number): string {
  const { year, month, day } = parseLocalDateParts(localDate);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  const y = String(next.getUTCFullYear()).padStart(4, "0");
  const m = String(next.getUTCMonth() + 1).padStart(2, "0");
  const d = String(next.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getWeekdayOfLocalDate(localDate: string): number {
  const { year, month, day } = parseLocalDateParts(localDate);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/**
 * Convertit une date/heure locale dans un fuseau IANA valide vers un instant UTC exact
 * sans dépendance externe (100 % compatible Node 24 et Cloudflare Workers workerd).
 */
export function localDateTimeToUtc(
  localDate: string,
  localTime: string,
  timeZone: string,
): Date {
  if (!isValidIanaTimeZone(timeZone)) {
    throw new Error(`Fuseau horaire IANA invalide : ${timeZone}`);
  }
  const { year, month, day } = parseLocalDateParts(localDate);
  const tMatch = LOCAL_TIME_REGEX.exec(localTime.trim());
  if (!tMatch) {
    throw new Error(`Heure locale invalide : ${localTime}`);
  }
  const hour = Number(tMatch[1]);
  const minute = Number(tMatch[2]);
  const second = Number(tMatch[3] ?? "0");

  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  function readZoneAsUtcMs(candidateMs: number): number {
    const parts = dtf.formatToParts(new Date(candidateMs));
    const map: Record<string, number> = {};
    for (const part of parts) {
      if (part.type !== "literal") {
        map[part.type] = Number(part.value);
      }
    }
    const h = map.hour === 24 ? 0 : (map.hour ?? 0);
    return Date.UTC(
      map.year ?? year,
      (map.month ?? month) - 1,
      map.day ?? day,
      h,
      map.minute ?? minute,
      map.second ?? second,
    );
  }

  // 2 itérations convergent exactement même sur les transitions DST
  let guess = targetAsUtcMs;
  for (let i = 0; i < 3; i += 1) {
    const observed = readZoneAsUtcMs(guess);
    const diff = targetAsUtcMs - observed;
    if (diff === 0) break;
    guess += diff;
  }

  return new Date(guess);
}

/**
 * Vérifie si deux intervalles semi-ouverts `[startA, endA)` et `[startB, endB)` se chevauchent (DEC-064).
 * Deux créneaux adjacents `[19:00, 20:30)` et `[20:30, 22:00)` ne se chevauchent PAS.
 */
export function intervalsOverlap(
  startA: Date,
  endA: Date,
  startB: Date,
  endB: Date,
): boolean {
  return startA.getTime() < endB.getTime() && endA.getTime() > startB.getTime();
}

/**
 * Contrôle entitlement Starter / Pro / Premium sur le nombre maximal de zones actives (01_PRD §3).
 */
export function canAddActiveZone(planCode: PlanCode, currentActiveZonesCount: number): boolean {
  const maxActive = PLAN_ENTITLEMENTS_V42[planCode].maxActiveZones;
  if (maxActive === null) return true;
  return currentActiveZonesCount < maxActive;
}

export function canUseFloorPlan2D(planCode: PlanCode): boolean {
  return PLAN_ENTITLEMENTS_V42[planCode].floorPlan2D;
}

/**
 * Résout les fenêtres de service effectives pour une date locale donnée en appliquant :
 * 1. Les exceptions journée entière (fermeture complète ou horaire dérogatoire)
 * 2. Les exceptions par service (fermeture ou override start/end)
 * 3. Les services traversant minuit (`localEnd < localStart` -> clôture à `localDate + 1`)
 */
export function resolveEffectiveServiceWindows(
  localDate: string,
  timeZone: string,
  schedules: readonly ServiceScheduleRule[],
  exceptions: readonly ScheduleExceptionRule[],
): EffectiveServiceWindow[] {
  const weekday = getWeekdayOfLocalDate(localDate);
  const dayExceptions = exceptions.filter((e) => e.localDate === localDate);
  const wholeDayException = dayExceptions.find((e) => e.serviceId === null) ?? null;

  if (wholeDayException?.closed) {
    return [];
  }

  const daySchedules = schedules.filter((s) => s.isActive && s.weekday === weekday);
  const windows: EffectiveServiceWindow[] = [];

  for (const schedule of daySchedules) {
    const serviceEx = dayExceptions.find((e) => e.serviceId === schedule.id) ?? null;
    if (serviceEx?.closed) {
      continue;
    }

    const effectiveStart =
      serviceEx?.overrideStart ?? wholeDayException?.overrideStart ?? schedule.localStart;
    const effectiveEnd =
      serviceEx?.overrideEnd ?? wholeDayException?.overrideEnd ?? schedule.localEnd;

    if (normalizeLocalTime(effectiveStart) === normalizeLocalTime(effectiveEnd)) {
      continue;
    }

    const crossesMidnight = isOvernightService(effectiveStart, effectiveEnd);
    const endLocalDate = crossesMidnight ? addDaysToLocalDate(localDate, 1) : localDate;

    const windowStartUtc = localDateTimeToUtc(localDate, effectiveStart, timeZone);
    const windowEndUtc = localDateTimeToUtc(endLocalDate, effectiveEnd, timeZone);

    if (windowEndUtc.getTime() <= windowStartUtc.getTime()) {
      continue;
    }

    windows.push({
      serviceId: schedule.id,
      serviceName: schedule.serviceName,
      localDate,
      windowStartUtc,
      windowEndUtc,
      durationMinutes: schedule.durationMinutes,
      slotStepMinutes: schedule.slotStepMinutes || AVAILABILITY_POLICY_V42.slotStepMinutes,
      crossesMidnight,
    });
  }

  // Si aucune plage hebdomadaire active ce jour-là mais une exception d'ouverture dérogatoire journée entière existe
  if (
    windows.length === 0 &&
    wholeDayException &&
    !wholeDayException.closed &&
    wholeDayException.overrideStart &&
    wholeDayException.overrideEnd
  ) {
    const crossesMidnight = isOvernightService(
      wholeDayException.overrideStart,
      wholeDayException.overrideEnd,
    );
    const endLocalDate = crossesMidnight ? addDaysToLocalDate(localDate, 1) : localDate;
    const windowStartUtc = localDateTimeToUtc(localDate, wholeDayException.overrideStart, timeZone);
    const windowEndUtc = localDateTimeToUtc(endLocalDate, wholeDayException.overrideEnd, timeZone);
    if (windowEndUtc.getTime() > windowStartUtc.getTime()) {
      windows.push({
        serviceId: wholeDayException.id,
        serviceName: wholeDayException.reason?.trim() || "Service exceptionnel",
        localDate,
        windowStartUtc,
        windowEndUtc,
        durationMinutes: AVAILABILITY_POLICY_V42.defaultDurationMinutes,
        slotStepMinutes: AVAILABILITY_POLICY_V42.slotStepMinutes,
        crossesMidnight,
      });
    }
  }

  windows.sort((a, b) => a.windowStartUtc.getTime() - b.windowStartUtc.getTime());
  return windows;
}

/**
 * Calcule les allocations admissibles (tables simples et combinaisons explicites actives)
 * pour un groupe `partySize` sur l'intervalle semi-ouvert `[slotStartUtc, slotEndUtc)`
 * et retourne la meilleure allocation minimisant le gâchis de couverts (01_PRD §6, DEC-063, RES-002).
 */
export function evaluateTableAllocations(params: {
  partySize: number;
  slotStartUtc: Date;
  slotEndUtc: Date;
  tables: readonly DiningTableSpec[];
  combinations: readonly TableCombinationSpec[];
  activeBlocks: readonly ActiveOccupancyInterval[];
  preferredZoneId?: string | null | undefined;
}): { candidates: TableAllocationCandidate[]; best: TableAllocationCandidate | null } {
  const { partySize, slotStartUtc, slotEndUtc, tables, combinations, activeBlocks, preferredZoneId } =
    params;

  if (partySize < 1 || slotEndUtc.getTime() <= slotStartUtc.getTime()) {
    return { candidates: [], best: null };
  }

  const busyTableIds = new Set<string>();
  for (const block of activeBlocks) {
    if (intervalsOverlap(slotStartUtc, slotEndUtc, block.startsAtUtc, block.endsAtUtc)) {
      busyTableIds.add(block.tableId);
    }
  }

  const freeTablesById = new Map<string, DiningTableSpec>();
  for (const t of tables) {
    if (!t.isActive || !t.zoneIsActive) continue;
    if (preferredZoneId && t.zoneId !== preferredZoneId) continue;
    if (busyTableIds.has(t.id)) continue;
    freeTablesById.set(t.id, t);
  }

  const candidates: TableAllocationCandidate[] = [];

  // 1. Tables simples libres
  for (const table of freeTablesById.values()) {
    if (partySize >= table.minCapacity && partySize <= table.maxCapacity) {
      candidates.push({
        kind: "single",
        combinationId: null,
        tableIds: [table.id],
        zoneIds: [table.zoneId],
        capacity: table.maxCapacity,
        waste: table.maxCapacity - partySize,
      });
    }
  }

  // 2. Combinaisons explicites actives dont TOUTES les tables membres sont libres et actives (RES-002)
  for (const combo of combinations) {
    if (!combo.isActive || combo.memberTableIds.length < 2) continue;
    if (partySize < combo.minCapacity || partySize > combo.totalCapacity) continue;

    const resolvedMembers: DiningTableSpec[] = [];
    let allFree = true;
    for (const memberId of combo.memberTableIds) {
      const table = freeTablesById.get(memberId);
      if (!table) {
        allFree = false;
        break;
      }
      resolvedMembers.push(table);
    }

    if (allFree) {
      const zoneIds = Array.from(new Set(resolvedMembers.map((m) => m.zoneId))).sort();
      candidates.push({
        kind: "combination",
        combinationId: combo.id,
        tableIds: [...combo.memberTableIds].sort(),
        zoneIds,
        capacity: combo.totalCapacity,
        waste: combo.totalCapacity - partySize,
      });
    }
  }

  // Classement : moindre gâchis -> table simple avant combinaison -> moins de tables -> déterministe
  candidates.sort((a, b) => {
    if (a.waste !== b.waste) return a.waste - b.waste;
    if (a.kind !== b.kind) return a.kind === "single" ? -1 : 1;
    if (a.tableIds.length !== b.tableIds.length) return a.tableIds.length - b.tableIds.length;
    return a.tableIds.join(",").localeCompare(b.tableIds.join(","));
  });

  return {
    candidates,
    best: candidates[0] ?? null,
  };
}

/**
 * Calcule tous les créneaux réservables d'une date locale pour un nombre de couverts donné.
 * Applique strictement DEC-062 (pas 15min, durées 60..180min, préavis 30min, horizon 90j)
 * et RES-003 (créneau proposé uniquement si l'occupation complète [début, fin) tient dans le service).
 */
export function computeAvailabilitySlots(params: {
  localDate: string;
  timeZone: string;
  partySize: number;
  nowUtc: Date;
  schedules: readonly ServiceScheduleRule[];
  exceptions: readonly ScheduleExceptionRule[];
  tables: readonly DiningTableSpec[];
  combinations: readonly TableCombinationSpec[];
  activeBlocks: readonly ActiveOccupancyInterval[];
  serviceId?: string | null | undefined;
  zoneId?: string | null | undefined;
  onlineBookingPausedUntilUtc?: Date | null | undefined;
}): {
  withinBookingWindow: boolean;
  reasonIfOutsideWindow: "PAST_OR_NOTICE" | "HORIZON_EXCEEDED" | null;
  slots: AvailabilitySlotResult[];
} {
  const {
    localDate,
    timeZone,
    partySize,
    nowUtc,
    schedules,
    exceptions,
    tables,
    combinations,
    activeBlocks,
    serviceId,
    zoneId,
    onlineBookingPausedUntilUtc,
  } = params;

  const activePauseUntilMs =
    onlineBookingPausedUntilUtc &&
    Number.isFinite(onlineBookingPausedUntilUtc.getTime()) &&
    onlineBookingPausedUntilUtc.getTime() > nowUtc.getTime()
      ? onlineBookingPausedUntilUtc.getTime()
      : null;

  const minAllowedStartMs =
    nowUtc.getTime() + AVAILABILITY_POLICY_V42.minNoticeMinutes * 60 * 1000;
  const maxAllowedStartMs =
    nowUtc.getTime() + AVAILABILITY_POLICY_V42.bookingHorizonDays * 24 * 60 * 60 * 1000;

  // Vérification rapide horizon 90 jours
  const dayStartUtc = localDateTimeToUtc(localDate, "00:00", timeZone);
  if (dayStartUtc.getTime() > maxAllowedStartMs) {
    return {
      withinBookingWindow: false,
      reasonIfOutsideWindow: "HORIZON_EXCEEDED",
      slots: [],
    };
  }

  let windows = resolveEffectiveServiceWindows(localDate, timeZone, schedules, exceptions);
  if (serviceId) {
    windows = windows.filter((w) => w.serviceId === serviceId);
  }

  const slots: AvailabilitySlotResult[] = [];
  let sawAnyInService = false;

  for (const win of windows) {
    const durationMs = win.durationMinutes * 60 * 1000;
    const stepMs = win.slotStepMinutes * 60 * 1000;

    for (
      let cursorMs = win.windowStartUtc.getTime();
      cursorMs + durationMs <= win.windowEndUtc.getTime(); // RES-003 strict
      cursorMs += stepMs
    ) {
      sawAnyInService = true;
      if (cursorMs < minAllowedStartMs) continue;
      if (cursorMs > maxAllowedStartMs) continue;

      const slotStartUtc = new Date(cursorMs);
      const slotEndUtc = new Date(cursorMs + durationMs);
      const isPausedOnline = activePauseUntilMs !== null && cursorMs < activePauseUntilMs;
      const evaluation = isPausedOnline
        ? { candidates: [], best: null }
        : evaluateTableAllocations({
            partySize,
            slotStartUtc,
            slotEndUtc,
            tables,
            combinations,
            activeBlocks,
            preferredZoneId: zoneId,
          });

      slots.push({
        serviceId: win.serviceId,
        serviceName: win.serviceName,
        startsAt: slotStartUtc.toISOString(),
        endsAt: slotEndUtc.toISOString(),
        durationMinutes: win.durationMinutes,
        available: evaluation.best !== null,
        crossesMidnight: win.crossesMidnight,
        candidateCount: evaluation.candidates.length,
        bestAllocation: evaluation.best,
      });
    }
  }

  slots.sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  if (sawAnyInService && slots.length === 0) {
    return {
      withinBookingWindow: false,
      reasonIfOutsideWindow: "PAST_OR_NOTICE",
      slots: [],
    };
  }

  return {
    withinBookingWindow: true,
    reasonIfOutsideWindow: null,
    slots,
  };
}
