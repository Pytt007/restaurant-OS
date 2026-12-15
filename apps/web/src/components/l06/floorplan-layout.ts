/**
 * Calcul déterministe et responsive des positions 2D du plan de salle (FIX-01).
 *
 * Cohérence avec le contrat officiel V4.2 (`packages/contracts/src/l03.ts`) :
 * - L'API accepte `posX` et `posY` dans `[0..5000]`.
 * - Les données déjà enregistrées peuvent contenir :
 *   1. Des coordonnées en unités canvas (`0..5000`, ex. x=100, 250, 450 ou 4800),
 *   2. D'anciennes coordonnées normalisées (`0..95`) issues du premier formulaire UI,
 *   3. Des tables sans coordonnées (`null`) placées automatiquement sans chevauchement.
 *
 * Ce module projette proportionnellement chaque table dans une zone sûre du canvas
 * responsive (`leftPercent`, `topPercent`) sans jamais écraser/empiler les coordonnées > 100
 * ni rogner les tuiles sur les bords (360px, 390px, 768px, 1440px).
 */

export const FLOORPLAN_COORD_MIN = 0;
export const FLOORPLAN_COORD_MAX = 5000;
export const FLOORPLAN_ZOOM_MIN = 0.55;
export const FLOORPLAN_ZOOM_MAX = 1.8;

export interface PinchPoint {
  readonly x: number;
  readonly y: number;
}

export interface PinchTransformState {
  readonly zoom: number;
  readonly pan: PinchPoint;
}

const SAFE_MIN_LEFT_PCT = 3;
const SAFE_MAX_LEFT_PCT = 72;
const SAFE_MIN_TOP_PCT = 8;
const SAFE_MAX_TOP_PCT = 66;

const BASE_CANVAS_MIN_WIDTH_PX = 480;
const SINGLE_ROW_CANVAS_HEIGHT_PX = 210;
const MULTI_ROW_CANVAS_HEIGHT_PX = 340;

export type FloorPlanCoordinateMode = "canvas_units" | "percent_legacy" | "auto";

export interface FloorPlanLayoutInputTable {
  readonly id: string;
  readonly posX: number | null;
  readonly posY: number | null;
}

export interface ComputedTablePlacement {
  readonly id: string;
  readonly leftPercent: number;
  readonly topPercent: number;
  readonly isAutoPlaced: boolean;
  readonly savedX: number | null;
  readonly savedY: number | null;
}

export interface FloorPlanLayoutResult {
  readonly mode: FloorPlanCoordinateMode;
  readonly canvasMinWidthPx: number;
  readonly canvasHeightPx: number;
  readonly placementsById: Record<string, ComputedTablePlacement>;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function hasValidCoords(
  t: FloorPlanLayoutInputTable,
): t is { readonly id: string; readonly posX: number; readonly posY: number } {
  return (
    t.posX !== null &&
    t.posY !== null &&
    Number.isFinite(t.posX) &&
    Number.isFinite(t.posY)
  );
}

/**
 * Détecte si les tables positionnées d'une zone relèvent de l'ancien repère normalisé (0..95)
 * ou du repère contractuel API en unités canvas (0..5000).
 */
export function detectFloorPlanCoordinateMode(
  tables: readonly FloorPlanLayoutInputTable[],
): FloorPlanCoordinateMode {
  const positioned = tables.filter(hasValidCoords);
  if (positioned.length === 0) return "auto";
  const allLegacyPercent = positioned.every(
    (t) => t.posX >= 0 && t.posX <= 95 && t.posY >= 0 && t.posY <= 95,
  );
  return allLegacyPercent ? "percent_legacy" : "canvas_units";
}

export function computeFloorPlanLayout(
  tables: readonly FloorPlanLayoutInputTable[],
): FloorPlanLayoutResult {
  const mode = detectFloorPlanCoordinateMode(tables);
  const positioned = tables.filter(hasValidCoords);
  const unpositioned = tables.filter((t) => !hasValidCoords(t));
  const placementsById: Record<string, ComputedTablePlacement> = {};

  if (mode === "auto") {
    const cols = Math.min(4, Math.max(1, tables.length));
    const rows = Math.max(1, Math.ceil(tables.length / cols));
    const canvasMinWidthPx = Math.max(BASE_CANVAS_MIN_WIDTH_PX, cols * 130);
    const canvasHeightPx =
      rows === 1
        ? SINGLE_ROW_CANVAS_HEIGHT_PX
        : clamp(rows * 120 + 40, MULTI_ROW_CANVAS_HEIGHT_PX, 720);

    tables.forEach((t, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const leftPercent =
        cols === 1
          ? 38
          : round2(
              SAFE_MIN_LEFT_PCT +
                (col / (cols - 1)) * (SAFE_MAX_LEFT_PCT - SAFE_MIN_LEFT_PCT),
            );
      const topPercent =
        rows === 1
          ? 28
          : round2(
              SAFE_MIN_TOP_PCT +
                (row / (rows - 1)) * (SAFE_MAX_TOP_PCT - SAFE_MIN_TOP_PCT),
            );
      placementsById[t.id] = {
        id: t.id,
        leftPercent,
        topPercent,
        isAutoPlaced: true,
        savedX: null,
        savedY: null,
      };
    });

    return { mode, canvasMinWidthPx, canvasHeightPx, placementsById };
  }

  let maxPositionedTopPct = SAFE_MIN_TOP_PCT;

  if (mode === "percent_legacy") {
    for (const t of positioned) {
      const normX = clamp(t.posX, 0, 100) / 100;
      const normY = clamp(t.posY, 0, 100) / 100;
      const leftPercent = round2(
        SAFE_MIN_LEFT_PCT + normX * (SAFE_MAX_LEFT_PCT - SAFE_MIN_LEFT_PCT),
      );
      const topPercent = round2(
        SAFE_MIN_TOP_PCT + normY * (SAFE_MAX_TOP_PCT - SAFE_MIN_TOP_PCT),
      );
      maxPositionedTopPct = Math.max(maxPositionedTopPct, topPercent);
      placementsById[t.id] = {
        id: t.id,
        leftPercent,
        topPercent,
        isAutoPlaced: false,
        savedX: t.posX,
        savedY: t.posY,
      };
    }
  } else {
    // Repère API contractuel 0..5000 : projection proportionnelle sur la boîte englobante réelle
    const xs = positioned.map((t) => clamp(t.posX, FLOORPLAN_COORD_MIN, FLOORPLAN_COORD_MAX));
    const ys = positioned.map((t) => clamp(t.posY, FLOORPLAN_COORD_MIN, FLOORPLAN_COORD_MAX));
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spanX = maxX - minX;
    const spanY = maxY - minY;

    const minInnerLeft = SAFE_MIN_LEFT_PCT + 1;
    const maxInnerLeft = SAFE_MAX_LEFT_PCT;
    const minInnerTop = SAFE_MIN_TOP_PCT;
    const maxInnerTop = SAFE_MAX_TOP_PCT;

    const effectiveSpanX = Math.max(spanX, 200);
    const centerX = (minX + maxX) / 2;
    const worldMinX = centerX - effectiveSpanX / 2;

    const effectiveSpanY = Math.max(spanY, 140);
    const centerY = (minY + maxY) / 2;
    const worldMinY = centerY - effectiveSpanY / 2;

    for (const t of positioned) {
      const cx = clamp(t.posX, FLOORPLAN_COORD_MIN, FLOORPLAN_COORD_MAX);
      const cy = clamp(t.posY, FLOORPLAN_COORD_MIN, FLOORPLAN_COORD_MAX);

      const normX =
        spanX === 0
          ? clamp(cx / FLOORPLAN_COORD_MAX, 0.08, 0.85)
          : clamp((cx - worldMinX) / effectiveSpanX, 0, 1);
      const normY =
        spanY === 0
          ? 0.35
          : clamp((cy - worldMinY) / effectiveSpanY, 0, 1);

      const leftPercent = round2(minInnerLeft + normX * (maxInnerLeft - minInnerLeft));
      const topPercent = round2(minInnerTop + normY * (maxInnerTop - minInnerTop));
      maxPositionedTopPct = Math.max(maxPositionedTopPct, topPercent);

      placementsById[t.id] = {
        id: t.id,
        leftPercent,
        topPercent,
        isAutoPlaced: false,
        savedX: t.posX,
        savedY: t.posY,
      };
    }
  }

  // Placement non chevauchant des tables sans coordonnées enregistrées dans une zone mixte
  let extraUnpositionedHeight = 0;
  if (unpositioned.length > 0) {
    const cols = Math.min(4, Math.max(2, unpositioned.length));
    const extraRows = Math.ceil(unpositioned.length / cols);
    const baseTop = Math.min(SAFE_MAX_TOP_PCT, Math.max(52, maxPositionedTopPct + 20));
    if (maxPositionedTopPct > 50) {
      extraUnpositionedHeight = extraRows * 110;
    }
    unpositioned.forEach((t, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const leftPercent = round2(
        SAFE_MIN_LEFT_PCT + (col / (cols - 1)) * (SAFE_MAX_LEFT_PCT - SAFE_MIN_LEFT_PCT),
      );
      const topPercent = round2(
        clamp(baseTop + row * 18, SAFE_MIN_TOP_PCT, SAFE_MAX_TOP_PCT),
      );
      placementsById[t.id] = {
        id: t.id,
        leftPercent,
        topPercent,
        isAutoPlaced: true,
        savedX: null,
        savedY: null,
      };
    });
  }

  const distinctCols = new Set(
    Object.values(placementsById).map((p) => Math.round(p.leftPercent / 18)),
  ).size;
  const distinctRows = new Set(
    Object.values(placementsById).map((p) => Math.round(p.topPercent / 22)),
  ).size;

  const canvasMinWidthPx = clamp(
    Math.max(BASE_CANVAS_MIN_WIDTH_PX, distinctCols * 135),
    BASE_CANVAS_MIN_WIDTH_PX,
    960,
  );
  const baseHeight =
    distinctRows <= 1 ? SINGLE_ROW_CANVAS_HEIGHT_PX : MULTI_ROW_CANVAS_HEIGHT_PX;
  const canvasHeightPx = clamp(
    Math.max(baseHeight + extraUnpositionedHeight, distinctRows * 135 + 40),
    SINGLE_ROW_CANVAS_HEIGHT_PX,
    720,
  );

  return { mode, canvasMinWidthPx, canvasHeightPx, placementsById };
}

export function formatSavedTableCoordinates(
  posX: number | null | undefined,
  posY: number | null | undefined,
): string {
  if (
    posX === null ||
    posX === undefined ||
    posY === null ||
    posY === undefined ||
    !Number.isFinite(posX) ||
    !Number.isFinite(posY)
  ) {
    return "Placement auto";
  }
  return `X : ${Math.round(posX)} · Y : ${Math.round(posY)}`;
}

/**
 * Calcule la distance euclidienne et le centre géométrique entre deux doigts (RES-02).
 */
export function computePinchDistanceAndCenter(
  p1: PinchPoint,
  p2: PinchPoint,
): { distance: number; center: PinchPoint } {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  return {
    distance: Math.hypot(dx, dy),
    center: {
      x: (p1.x + p2.x) / 2,
      y: (p1.y + p2.y) / 2,
    },
  };
}

/**
 * Calcule le nouveau zoom et la translation `pan` lors d'un geste pinch-to-zoom à deux doigts,
 * en maintenant ancré le point du plan situé sous le centre initial du pincement (RES-02).
 */
export function computePinchZoomTransform(params: {
  startZoom: number;
  startPan: PinchPoint;
  startDistance: number;
  startCenter: PinchPoint;
  currentDistance: number;
  currentCenter: PinchPoint;
  minZoom?: number;
  maxZoom?: number;
}): PinchTransformState {
  const minZoom = params.minZoom ?? FLOORPLAN_ZOOM_MIN;
  const maxZoom = params.maxZoom ?? FLOORPLAN_ZOOM_MAX;

  if (
    !Number.isFinite(params.startDistance) ||
    !Number.isFinite(params.currentDistance) ||
    params.startDistance <= 0 ||
    params.currentDistance <= 0 ||
    !Number.isFinite(params.startZoom) ||
    params.startZoom <= 0
  ) {
    return {
      zoom: params.startZoom,
      pan: { x: params.startPan.x, y: params.startPan.y },
    };
  }

  const nextZoom = round2(
    clamp(params.startZoom * (params.currentDistance / params.startDistance), minZoom, maxZoom),
  );
  const wx = (params.startCenter.x - params.startPan.x) / params.startZoom;
  const wy = (params.startCenter.y - params.startPan.y) / params.startZoom;

  return {
    zoom: nextZoom,
    pan: {
      x: round2(params.currentCenter.x - wx * nextZoom),
      y: round2(params.currentCenter.y - wy * nextZoom),
    },
  };
}
