import {
  addDaysToLocalDate,
  getWeekdayOfLocalDate,
  intervalsOverlap,
  localDateTimeToUtc,
  resolveEffectiveServiceWindows,
  type DiningTableSpec,
  type EffectiveServiceWindow,
  type ScheduleExceptionRule,
  type ServiceScheduleRule,
} from "./availability";
import {
  ACTIVE_OCCUPANCY_RESERVATION_STATES,
  utcToLocalDateString,
  type ReservationState,
} from "./reservations";

/**
 * Restaurant OS — Logique métier pure Lot 6 (L06) :
 * - Fenêtres opérationnelles avec fuseau horaire IANA et services traversant minuit
 * - Agrégation des indicateurs autorisés V4.2 du dashboard (07_Parcours_UX §4, maquettes 01 & 10)
 * - Calcul déterministe d'occupation des tables pour le plan de salle 2D / vue liste
 * Aucun KPI inventé, zéro dépendance Node/Next (compatible Node 24 & Cloudflare workerd).
 */

export type DashboardRangeMode = "day" | "week";

export type OperationalReservationSource = "public" | "widget" | "staff" | "imported";

export interface OperationalReservationRecord {
  id: string;
  publicReference: string;
  customerName: string;
  partySize: number;
  serviceId: string | null;
  serviceName: string;
  startsAtUtc: Date;
  endsAtUtc: Date;
  state: ReservationState;
  source?: OperationalReservationSource | undefined;
  expiresAtUtc: Date | null;
  version: number;
  tableIds: string[];
  tableLabels: string[];
}

export interface OperationalBlockRecord {
  id: string;
  tableId: string;
  startsAtUtc: Date;
  endsAtUtc: Date;
  reason: string;
  blockKind: string;
}

export interface OperationalDateWindow {
  date: string;
  range: DashboardRangeMode;
  startLocalDate: string;
  endLocalDate: string;
  queryStartUtc: Date;
  queryEndUtc: Date;
  effectiveWindows: EffectiveServiceWindow[];
  crossesMidnight: boolean;
}

export interface DashboardTimelineBucket {
  label: string;
  startsAtUtc: string;
  endsAtUtc: string;
  reservationsCount: number;
  coversCount: number;
  isPeak: boolean;
}

export interface DashboardOverviewComputation {
  kpis: {
    reservationsTotal: number;
    confirmedCount: number;
    pendingCount: number;
    checkedInCount: number;
    seatedCount: number;
    completedCount: number;
    canceledCount: number;
    rejectedCount: number;
    expiredCount: number;
    noShowCount: number;
    expectedCovers: number;
  };
  occupancy: {
    assignedCovers: number;
    totalActiveCapacity: number;
    ratioPercent: number;
    activeTablesCount: number;
  };
  sourceBreakdown: {
    public: number;
    widget: number;
    staff: number;
    imported: number;
  };
  timeline: DashboardTimelineBucket[];
  nextPendingExpiresAt: string | null;
  upcomingReservationIds: string[];
}

export type FloorTableOperationalStatus =
  | "inactive"
  | "blocked"
  | "occupied"
  | "pending"
  | "free";

export interface FloorTableOccupancyResult {
  tableId: string;
  status: FloorTableOperationalStatus;
  reservationId: string | null;
  blockId: string | null;
  overlappingReservationCount: number;
}

/**
 * Formate un instant UTC en heure locale `HH:MM` dans un fuseau IANA valide.
 */
export function utcToLocalTimeString(utcDate: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(utcDate);
  const hour = parts.find((p) => p.type === "hour")?.value ?? "00";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${hour === "24" ? "00" : hour}:${minute}`;
}

/**
 * Calcule le lundi de la semaine ISO contenant `localDate` (`YYYY-MM-DD`).
 */
export function getWeekStartMonday(localDate: string): string {
  const weekday = getWeekdayOfLocalDate(localDate); // 0 = Dimanche .. 6 = Samedi
  const deltaToMonday = weekday === 0 ? -6 : 1 - weekday;
  return addDaysToLocalDate(localDate, deltaToMonday);
}

/**
 * Résout la fenêtre temporelle UTC exacte couvrant une journée opérationnelle (`day`)
 * ou une semaine complète (`week`, lundi..dimanche) dans `timeZone`, en intégrant les
 * services traversant minuit (ex. 20:00 -> 02:00 le lendemain).
 */
export function resolveOperationalDateWindow(params: {
  localDate: string;
  range: DashboardRangeMode;
  timeZone: string;
  schedules: readonly ServiceScheduleRule[];
  exceptions: readonly ScheduleExceptionRule[];
  serviceId?: string | null | undefined;
}): OperationalDateWindow {
  const { localDate, range, timeZone, schedules, exceptions, serviceId } = params;
  const startLocalDate = range === "week" ? getWeekStartMonday(localDate) : localDate;
  const dayCount = range === "week" ? 7 : 1;
  const endLocalDate = addDaysToLocalDate(startLocalDate, dayCount - 1);

  const effectiveWindows: EffectiveServiceWindow[] = [];
  for (let i = 0; i < dayCount; i += 1) {
    const d = addDaysToLocalDate(startLocalDate, i);
    const dayWins = resolveEffectiveServiceWindows(d, timeZone, schedules, exceptions);
    for (const w of dayWins) {
      if (serviceId && w.serviceId !== serviceId) continue;
      effectiveWindows.push(w);
    }
  }

  const baseStartUtc = localDateTimeToUtc(startLocalDate, "00:00", timeZone);
  const baseEndUtc = localDateTimeToUtc(addDaysToLocalDate(endLocalDate, 1), "00:00", timeZone);

  let queryStartUtc = baseStartUtc;
  let queryEndUtc = baseEndUtc;
  let crossesMidnight = false;

  for (const w of effectiveWindows) {
    if (w.crossesMidnight) crossesMidnight = true;
    if (w.windowStartUtc.getTime() < queryStartUtc.getTime()) {
      queryStartUtc = w.windowStartUtc;
    }
    if (w.windowEndUtc.getTime() > queryEndUtc.getTime()) {
      queryEndUtc = w.windowEndUtc;
    }
  }

  return {
    date: localDate,
    range,
    startLocalDate,
    endLocalDate,
    queryStartUtc,
    queryEndUtc,
    effectiveWindows,
    crossesMidnight,
  };
}

/**
 * Détermine si une réservation appartient à la fenêtre opérationnelle demandée,
 * en rattachant un créneau post-minuit (ex. 00:30) au service nocturne de la veille
 * lorsqu'un service traversant minuit est défini.
 */
export function reservationBelongsToOperationalWindow(params: {
  reservation: Pick<OperationalReservationRecord, "startsAtUtc" | "serviceId">;
  window: OperationalDateWindow;
  timeZone: string;
  serviceIdFilter?: string | null | undefined;
  prevDayOvernightWindows?: readonly EffectiveServiceWindow[] | undefined;
}): boolean {
  const { reservation, window, timeZone, serviceIdFilter, prevDayOvernightWindows } = params;

  if (serviceIdFilter && reservation.serviceId !== serviceIdFilter) {
    return false;
  }

  const startMs = reservation.startsAtUtc.getTime();

  // 1. Si la réservation tombe dans une fenêtre de service effective de la période (y compris post-minuit J+1), elle appartient à cette période
  for (const w of window.effectiveWindows) {
    if (startMs >= w.windowStartUtc.getTime() && startMs < w.windowEndUtc.getTime()) {
      if (!serviceIdFilter || w.serviceId === serviceIdFilter || reservation.serviceId === serviceIdFilter) {
        return true;
      }
    }
  }

  // 2. Exclut les réservations post-minuit qui appartenaient en réalité à un service nocturne de la veille (J-1)
  if (prevDayOvernightWindows && prevDayOvernightWindows.length > 0) {
    for (const prev of prevDayOvernightWindows) {
      if (
        prev.crossesMidnight &&
        startMs >= prev.windowStartUtc.getTime() &&
        startMs < prev.windowEndUtc.getTime()
      ) {
        return false;
      }
    }
  }

  // 3. Repli calendaire local (cas d'horaire modifié après création ou hors plage)
  const localDay = utcToLocalDateString(reservation.startsAtUtc, timeZone);
  return localDay >= window.startLocalDate && localDay <= window.endLocalDate;
}

const EXPECTED_COVERS_STATES: ReadonlySet<ReservationState> = new Set([
  "pending",
  "confirmed",
  "checked_in",
  "seated",
  "completed",
]);

/**
 * Calcule uniquement les KPIs officiels V4.2 pour `/app/vue-ensemble`
 * (`07_Parcours_UX_et_design_system.md §4` & maquettes 01 / 10).
 * Aucune formule inventée.
 */
export function computeDashboardOverview(params: {
  reservations: readonly OperationalReservationRecord[];
  tables: readonly DiningTableSpec[];
  window: OperationalDateWindow;
  timeZone: string;
  nowUtc: Date;
}): DashboardOverviewComputation {
  const { reservations, tables, window, timeZone, nowUtc } = params;

  let confirmedCount = 0;
  let pendingCount = 0;
  let checkedInCount = 0;
  let seatedCount = 0;
  let completedCount = 0;
  let canceledCount = 0;
  let rejectedCount = 0;
  let expiredCount = 0;
  let noShowCount = 0;
  let expectedCovers = 0;
  let assignedCovers = 0;
  let nextPendingExpiresMs: number | null = null;
  const sourceBreakdown = {
    public: 0,
    widget: 0,
    staff: 0,
    imported: 0,
  };

  for (const r of reservations) {
    switch (r.state) {
      case "confirmed":
        confirmedCount += 1;
        break;
      case "pending":
        pendingCount += 1;
        if (r.expiresAtUtc) {
          const expMs = r.expiresAtUtc.getTime();
          if (nextPendingExpiresMs === null || expMs < nextPendingExpiresMs) {
            nextPendingExpiresMs = expMs;
          }
        }
        break;
      case "checked_in":
        checkedInCount += 1;
        break;
      case "seated":
        seatedCount += 1;
        break;
      case "completed":
        completedCount += 1;
        break;
      case "canceled":
        canceledCount += 1;
        break;
      case "rejected":
        rejectedCount += 1;
        break;
      case "expired":
        expiredCount += 1;
        break;
      case "no_show":
        noShowCount += 1;
        break;
    }

    if (EXPECTED_COVERS_STATES.has(r.state)) {
      expectedCovers += r.partySize;
      if (r.source && r.source in sourceBreakdown) {
        sourceBreakdown[r.source] += 1;
      }
    }
    if (ACTIVE_OCCUPANCY_RESERVATION_STATES.has(r.state)) {
      assignedCovers += r.partySize;
    }
  }

  // Total des réservations du service (hors refusées/expirées/annulées ? Non : on compte les réservations prévues actives+clôturées)
  const reservationsTotal =
    pendingCount + confirmedCount + checkedInCount + seatedCount + completedCount;

  const activeTables = tables.filter((t) => t.isActive && t.zoneIsActive);
  const totalActiveCapacity = activeTables.reduce((sum, t) => sum + t.maxCapacity, 0);
  const ratioPercent =
    totalActiveCapacity > 0
      ? Math.min(100, Math.round((assignedCovers / totalActiveCapacity) * 1000) / 10)
      : 0;

  // Timeline d'arrivées (tranches de 60 min sur la vue jour, ou 1 tranche par jour sur la vue semaine)
  const timeline: DashboardTimelineBucket[] = [];
  if (window.range === "week") {
    for (let i = 0; i < 7; i += 1) {
      const day = addDaysToLocalDate(window.startLocalDate, i);
      const bucketStart = localDateTimeToUtc(day, "00:00", timeZone);
      const bucketEnd = localDateTimeToUtc(addDaysToLocalDate(day, 1), "00:00", timeZone);
      let count = 0;
      let covers = 0;
      for (const r of reservations) {
        if (!EXPECTED_COVERS_STATES.has(r.state)) continue;
        if (utcToLocalDateString(r.startsAtUtc, timeZone) === day) {
          count += 1;
          covers += r.partySize;
        }
      }
      timeline.push({
        label: day.slice(5), // MM-DD
        startsAtUtc: bucketStart.toISOString(),
        endsAtUtc: bucketEnd.toISOString(),
        reservationsCount: count,
        coversCount: covers,
        isPeak: false,
      });
    }
  } else {
    // Vue jour : borne de départ = début du premier service (ou 11:00 par défaut), fin = fin du dernier service (ou 23:00)
    const activeExpected = reservations.filter((r) => EXPECTED_COVERS_STATES.has(r.state));
    let spanStartMs =
      window.effectiveWindows.length > 0
        ? Math.min(...window.effectiveWindows.map((w) => w.windowStartUtc.getTime()))
        : localDateTimeToUtc(window.startLocalDate, "11:00", timeZone).getTime();
    let spanEndMs =
      window.effectiveWindows.length > 0
        ? Math.max(...window.effectiveWindows.map((w) => w.windowEndUtc.getTime()))
        : localDateTimeToUtc(window.startLocalDate, "23:00", timeZone).getTime();

    for (const r of activeExpected) {
      if (r.startsAtUtc.getTime() < spanStartMs) spanStartMs = r.startsAtUtc.getTime();
      if (r.startsAtUtc.getTime() + 30 * 60 * 1000 > spanEndMs) {
        spanEndMs = r.startsAtUtc.getTime() + 60 * 60 * 1000;
      }
    }

    // Aligne sur des tranches de 60 minutes (max 24 tranches)
    const stepMs = 60 * 60 * 1000;
    const alignedStartMs = Math.floor(spanStartMs / stepMs) * stepMs;
    const maxBuckets = 24;
    for (
      let cursor = alignedStartMs, idx = 0;
      cursor < spanEndMs && idx < maxBuckets;
      cursor += stepMs, idx += 1
    ) {
      const bStart = new Date(cursor);
      const bEnd = new Date(cursor + stepMs);
      let count = 0;
      let covers = 0;
      for (const r of activeExpected) {
        const ms = r.startsAtUtc.getTime();
        if (ms >= cursor && ms < cursor + stepMs) {
          count += 1;
          covers += r.partySize;
        }
      }
      timeline.push({
        label: utcToLocalTimeString(bStart, timeZone),
        startsAtUtc: bStart.toISOString(),
        endsAtUtc: bEnd.toISOString(),
        reservationsCount: count,
        coversCount: covers,
        isPeak: false,
      });
    }
  }

  const maxCovers = timeline.reduce((m, b) => Math.max(m, b.coversCount), 0);
  if (maxCovers > 0) {
    for (const b of timeline) {
      b.isPeak = b.coversCount === maxCovers;
    }
  }

  // Prochaines arrivées triées chronologiquement (réservations actives à venir ou en cours)
  const upcoming = reservations
    .filter((r) => ACTIVE_OCCUPANCY_RESERVATION_STATES.has(r.state))
    .sort((a, b) => {
      const aPast = a.endsAtUtc.getTime() < nowUtc.getTime() ? 1 : 0;
      const bPast = b.endsAtUtc.getTime() < nowUtc.getTime() ? 1 : 0;
      if (aPast !== bPast) return aPast - bPast;
      return a.startsAtUtc.getTime() - b.startsAtUtc.getTime();
    });

  return {
    kpis: {
      reservationsTotal,
      confirmedCount,
      pendingCount,
      checkedInCount,
      seatedCount,
      completedCount,
      canceledCount,
      rejectedCount,
      expiredCount,
      noShowCount,
      expectedCovers,
    },
    occupancy: {
      assignedCovers,
      totalActiveCapacity,
      ratioPercent,
      activeTablesCount: activeTables.length,
    },
    sourceBreakdown,
    timeline,
    nextPendingExpiresAt:
      nextPendingExpiresMs !== null ? new Date(nextPendingExpiresMs).toISOString() : null,
    upcomingReservationIds: upcoming.slice(0, 12).map((r) => r.id),
  };
}

/**
 * Calcule le statut d'occupation réel de chaque table sur un créneau / une fenêtre `[windowStartUtc, windowEndUtc)`.
 * Priorité déterministe : inactive > blocked > occupied (confirmed/checked_in/seated) > pending > free.
 */
export function computeFloorPlanTableStatuses(params: {
  tables: readonly DiningTableSpec[];
  reservations: readonly OperationalReservationRecord[];
  occupancyBlocks: readonly OperationalBlockRecord[];
  windowStartUtc: Date;
  windowEndUtc: Date;
}): FloorTableOccupancyResult[] {
  const { tables, reservations, occupancyBlocks, windowStartUtc, windowEndUtc } = params;

  const results: FloorTableOccupancyResult[] = [];
  for (const table of tables) {
    if (!table.isActive || !table.zoneIsActive) {
      results.push({
        tableId: table.id,
        status: "inactive",
        reservationId: null,
        blockId: null,
        overlappingReservationCount: 0,
      });
      continue;
    }

    const overlappingBlock = occupancyBlocks.find(
      (b) =>
        b.tableId === table.id &&
        intervalsOverlap(windowStartUtc, windowEndUtc, b.startsAtUtc, b.endsAtUtc),
    );

    const overlappingRes = reservations
      .filter(
        (r) =>
          ACTIVE_OCCUPANCY_RESERVATION_STATES.has(r.state) &&
          r.tableIds.includes(table.id) &&
          intervalsOverlap(windowStartUtc, windowEndUtc, r.startsAtUtc, r.endsAtUtc),
      )
      .sort((a, b) => a.startsAtUtc.getTime() - b.startsAtUtc.getTime());

    if (overlappingBlock) {
      results.push({
        tableId: table.id,
        status: "blocked",
        reservationId: overlappingRes[0]?.id ?? null,
        blockId: overlappingBlock.id,
        overlappingReservationCount: overlappingRes.length,
      });
      continue;
    }

    const confirmedOrSeated = overlappingRes.find((r) => r.state !== "pending");
    if (confirmedOrSeated) {
      results.push({
        tableId: table.id,
        status: "occupied",
        reservationId: confirmedOrSeated.id,
        blockId: null,
        overlappingReservationCount: overlappingRes.length,
      });
      continue;
    }

    const pendingRes = overlappingRes.find((r) => r.state === "pending");
    if (pendingRes) {
      results.push({
        tableId: table.id,
        status: "pending",
        reservationId: pendingRes.id,
        blockId: null,
        overlappingReservationCount: overlappingRes.length,
      });
      continue;
    }

    results.push({
      tableId: table.id,
      status: "free",
      reservationId: null,
      blockId: null,
      overlappingReservationCount: 0,
    });
  }

  return results;
}
