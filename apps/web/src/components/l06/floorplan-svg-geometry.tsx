"use client";

import type { FloorElementKind } from "@/lib/api-client";

export type TableShapeKind = "square" | "rectangle" | "round";

export interface ChairPlacement2D {
  readonly cx: number;
  readonly cy: number;
  readonly angleDeg: number;
}

export interface EditorTableDraft {
  id: string;
  isNew?: boolean;
  zoneId: string;
  label: string;
  shape: TableShapeKind;
  minCapacity: number;
  maxCapacity: number;
  isActive: boolean;
  posX: number;
  posY: number;
  width: number;
  height: number;
  rotation: number;
  isLocked: boolean;
  groupId?: string | null;
}

export interface EditorDecorDraft {
  id: string;
  zoneId: string;
  kind: FloorElementKind;
  label: string;
  posX: number;
  posY: number;
  width: number;
  height: number;
  rotation: number;
  isLocked: boolean;
  zIndex: number;
  groupId?: string | null;
}

export interface LibraryCatalogItem {
  readonly id: string;
  readonly category: "tables" | "architecture" | "furniture";
  readonly label: string;
  readonly itemType: "table" | "decor";
  readonly shape?: TableShapeKind;
  readonly minCapacity?: number;
  readonly maxCapacity?: number;
  readonly decorKind?: FloorElementKind;
  readonly defaultLabel: string;
  readonly width: number;
  readonly height: number;
}

export const FLOOR_EDITOR_LIBRARY: readonly LibraryCatalogItem[] = [
  // 1. Tables (réservables)
  {
    id: "lib-table-square",
    category: "tables",
    label: "Table carrée",
    itemType: "table",
    shape: "square",
    minCapacity: 2,
    maxCapacity: 4,
    defaultLabel: "T",
    width: 94,
    height: 94,
  },
  {
    id: "lib-table-round",
    category: "tables",
    label: "Table ronde",
    itemType: "table",
    shape: "round",
    minCapacity: 2,
    maxCapacity: 4,
    defaultLabel: "T",
    width: 102,
    height: 102,
  },
  {
    id: "lib-table-rectangle",
    category: "tables",
    label: "Table rectangulaire",
    itemType: "table",
    shape: "rectangle",
    minCapacity: 4,
    maxCapacity: 6,
    defaultLabel: "T",
    width: 138,
    height: 88,
  },
  {
    id: "lib-table-banquet",
    category: "tables",
    label: "Table banquet",
    itemType: "table",
    shape: "rectangle",
    minCapacity: 6,
    maxCapacity: 8,
    defaultLabel: "T",
    width: 176,
    height: 94,
  },
  // 2. Architecture & ouvertures
  {
    id: "lib-arch-wall",
    category: "architecture",
    label: "Mur",
    itemType: "decor",
    decorKind: "wall",
    defaultLabel: "Mur porteur",
    width: 220,
    height: 14,
  },
  {
    id: "lib-arch-partition",
    category: "architecture",
    label: "Cloison",
    itemType: "decor",
    decorKind: "partition",
    defaultLabel: "Cloison bois",
    width: 150,
    height: 14,
  },
  {
    id: "lib-arch-door",
    category: "architecture",
    label: "Porte",
    itemType: "decor",
    decorKind: "door",
    defaultLabel: "Porte",
    width: 84,
    height: 18,
  },
  {
    id: "lib-arch-window",
    category: "architecture",
    label: "Fenêtre",
    itemType: "decor",
    decorKind: "window",
    defaultLabel: "Baie vitrée",
    width: 170,
    height: 14,
  },
  // 3. Mobilier & décor
  {
    id: "lib-furn-counter",
    category: "furniture",
    label: "Comptoir / Bar",
    itemType: "decor",
    decorKind: "counter",
    defaultLabel: "Comptoir & Accueil",
    width: 184,
    height: 54,
  },
  {
    id: "lib-furn-bench",
    category: "furniture",
    label: "Banquette",
    itemType: "decor",
    decorKind: "bench",
    defaultLabel: "Banquette Velours",
    width: 240,
    height: 36,
  },
  {
    id: "lib-furn-plant",
    category: "furniture",
    label: "Plante",
    itemType: "decor",
    decorKind: "plant",
    defaultLabel: "Plante tropicale",
    width: 52,
    height: 52,
  },
  {
    id: "lib-furn-lighting",
    category: "furniture",
    label: "Éclairage",
    itemType: "decor",
    decorKind: "lighting",
    defaultLabel: "Suspension Ambre",
    width: 56,
    height: 56,
  },
] as const;

/**
 * Calcule la disposition géométrique vue de dessus des chaises autour d'une table
 * en fonction de sa capacité maximale réelle (`maxCapacity`), indépendamment de ses
 * dimensions graphiques (`width`, `height`).
 */
export function computeChairsAroundTable(params: {
  shape: TableShapeKind;
  width: number;
  height: number;
  maxCapacity: number;
}): ChairPlacement2D[] {
  const count = Math.max(1, Math.min(16, Math.round(params.maxCapacity || 4)));
  const w = Math.max(48, params.width);
  const h = Math.max(48, params.height);
  const chairs: ChairPlacement2D[] = [];

  if (params.shape === "round") {
    const rx = w / 2 + 11;
    const ry = h / 2 + 11;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
      chairs.push({
        cx: Math.cos(angle) * rx,
        cy: Math.sin(angle) * ry,
        angleDeg: (angle * 180) / Math.PI + 90,
      });
    }
    return chairs;
  }

  if (params.shape === "square" && count <= 4) {
    const candidates: ChairPlacement2D[] = [
      { cx: 0, cy: -h / 2 - 10, angleDeg: 0 },
      { cx: 0, cy: h / 2 + 10, angleDeg: 180 },
      { cx: -w / 2 - 10, cy: 0, angleDeg: -90 },
      { cx: w / 2 + 10, cy: 0, angleDeg: 90 },
    ];
    return candidates.slice(0, count);
  }

  // Table rectangulaire (ou carrée > 4 places) : 1 chaise en bout gauche + 1 en bout droit dès 4 places, le reste réparti en haut/bas
  const hasEnds = count >= 4;
  const endCount = hasEnds ? 2 : 0;
  const remaining = Math.max(0, count - endCount);
  const topCount = Math.ceil(remaining / 2);
  const bottomCount = remaining - topCount;

  for (let i = 0; i < topCount; i++) {
    const ratio = (i + 1) / (topCount + 1);
    chairs.push({
      cx: -w / 2 + ratio * w,
      cy: -h / 2 - 10,
      angleDeg: 0,
    });
  }
  for (let i = 0; i < bottomCount; i++) {
    const ratio = (i + 1) / (bottomCount + 1);
    chairs.push({
      cx: -w / 2 + ratio * w,
      cy: h / 2 + 10,
      angleDeg: 180,
    });
  }
  if (hasEnds) {
    chairs.push({ cx: -w / 2 - 10, cy: 0, angleDeg: -90 });
    chairs.push({ cx: w / 2 + 10, cy: 0, angleDeg: 90 });
  }

  return chairs;
}

/**
 * Miniature SVG haute fidélité en vue de dessus pour chaque élément de la Bibliothèque.
 */
export function LibraryThumbnailSvg({ itemId }: { itemId: string }) {
  switch (itemId) {
    case "lib-table-square":
      return (
        <svg viewBox="0 0 80 56" className="h-11 w-16" aria-hidden="true">
          {/* 4 chaises vue de dessus */}
          <rect x="31" y="4" width="18" height="6" rx="3" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="31" y="46" width="18" height="6" rx="3" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="13" y="19" width="6" height="18" rx="3" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="61" y="19" width="6" height="18" rx="3" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          {/* Plateau carré */}
          <rect x="21" y="12" width="38" height="32" rx="7" fill="#F3DEC3" stroke="#8D5B2B" strokeWidth="1.6" />
          <rect x="24" y="15" width="32" height="26" rx="5" fill="none" stroke="#D4B08C" strokeWidth="1" />
        </svg>
      );
    case "lib-table-round":
      return (
        <svg viewBox="0 0 80 56" className="h-11 w-16" aria-hidden="true">
          <rect x="32" y="3" width="16" height="5.5" rx="2.7" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="32" y="47.5" width="16" height="5.5" rx="2.7" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="16" y="20" width="5.5" height="16" rx="2.7" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="58.5" y="20" width="5.5" height="16" rx="2.7" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <circle cx="40" cy="28" r="17" fill="#F3DEC3" stroke="#8D5B2B" strokeWidth="1.6" />
          <circle cx="40" cy="28" r="13.5" fill="none" stroke="#D4B08C" strokeWidth="1" />
        </svg>
      );
    case "lib-table-rectangle":
      return (
        <svg viewBox="0 0 80 56" className="h-11 w-16" aria-hidden="true">
          <rect x="21" y="5" width="15" height="5.5" rx="2.7" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="44" y="5" width="15" height="5.5" rx="2.7" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="21" y="45.5" width="15" height="5.5" rx="2.7" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="44" y="45.5" width="15" height="5.5" rx="2.7" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="7" y="20" width="5.5" height="16" rx="2.7" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="67.5" y="20" width="5.5" height="16" rx="2.7" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.3" />
          <rect x="14" y="13" width="52" height="30" rx="7" fill="#F3DEC3" stroke="#8D5B2B" strokeWidth="1.6" />
          <rect x="17" y="16" width="46" height="24" rx="5" fill="none" stroke="#D4B08C" strokeWidth="1" />
        </svg>
      );
    case "lib-table-banquet":
      return (
        <svg viewBox="0 0 80 56" className="h-11 w-16" aria-hidden="true">
          <rect x="15" y="5" width="13" height="5" rx="2.5" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.2" />
          <rect x="33.5" y="5" width="13" height="5" rx="2.5" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.2" />
          <rect x="52" y="5" width="13" height="5" rx="2.5" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.2" />
          <rect x="15" y="46" width="13" height="5" rx="2.5" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.2" />
          <rect x="33.5" y="46" width="13" height="5" rx="2.5" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.2" />
          <rect x="52" y="46" width="13" height="5" rx="2.5" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.2" />
          <rect x="4" y="20" width="5" height="16" rx="2.5" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.2" />
          <rect x="71" y="20" width="5" height="16" rx="2.5" fill="#E6CCB2" stroke="#8D5B2B" strokeWidth="1.2" />
          <rect x="11" y="13" width="58" height="30" rx="7" fill="#EED2B3" stroke="#8D5B2B" strokeWidth="1.6" />
          <rect x="14" y="16" width="52" height="24" rx="5" fill="none" stroke="#CBA37B" strokeWidth="1" />
        </svg>
      );
    case "lib-arch-wall":
      return (
        <svg viewBox="0 0 80 34" className="h-8 w-16" aria-hidden="true">
          <rect x="10" y="12" width="60" height="10" rx="3" fill="#3F3F46" stroke="#18181B" strokeWidth="1.5" />
          <line x1="16" y1="17" x2="64" y2="17" stroke="#71717A" strokeWidth="1" />
        </svg>
      );
    case "lib-arch-partition":
      return (
        <svg viewBox="0 0 80 34" className="h-8 w-16" aria-hidden="true">
          <line
            x1="12"
            y1="17"
            x2="68"
            y2="17"
            stroke="#52525B"
            strokeWidth="4"
            strokeDasharray="7 4"
            strokeLinecap="round"
          />
        </svg>
      );
    case "lib-arch-door":
      return (
        <svg viewBox="0 0 80 42" className="h-9 w-16" aria-hidden="true">
          <path d="M 24 34 A 22 22 0 0 1 46 12" fill="none" stroke="#71717A" strokeWidth="1.4" strokeDasharray="3 2" />
          <line x1="46" y1="12" x2="46" y2="34" stroke="#3F3F46" strokeWidth="2.5" strokeLinecap="round" />
          <line x1="16" y1="34" x2="60" y2="34" stroke="#A1A1AA" strokeWidth="2" />
        </svg>
      );
    case "lib-arch-window":
      return (
        <svg viewBox="0 0 80 34" className="h-8 w-16" aria-hidden="true">
          <rect x="12" y="12" width="56" height="10" rx="3" fill="#E0F2FE" stroke="#38BDF8" strokeWidth="1.6" />
          <line x1="16" y1="17" x2="64" y2="17" stroke="#0284C7" strokeWidth="1.5" />
        </svg>
      );
    case "lib-furn-counter":
      return (
        <svg viewBox="0 0 80 46" className="h-10 w-16" aria-hidden="true">
          <rect x="12" y="8" width="56" height="18" rx="4" fill="#9A5B25" stroke="#5C3411" strokeWidth="1.5" />
          <rect x="15" y="11" width="50" height="5" rx="2" fill="#C68346" />
          <circle cx="24" cy="34" r="4.5" fill="#D4D4D8" stroke="#52525B" strokeWidth="1.3" />
          <circle cx="40" cy="34" r="4.5" fill="#D4D4D8" stroke="#52525B" strokeWidth="1.3" />
          <circle cx="56" cy="34" r="4.5" fill="#D4D4D8" stroke="#52525B" strokeWidth="1.3" />
        </svg>
      );
    case "lib-furn-bench":
      return (
        <svg viewBox="0 0 80 46" className="h-10 w-16" aria-hidden="true">
          <rect x="12" y="12" width="56" height="22" rx="6" fill="#A47551" stroke="#5C3A21" strokeWidth="1.5" />
          <rect x="14" y="14" width="52" height="7" rx="3" fill="#82583A" />
        </svg>
      );
    case "lib-furn-plant":
      return (
        <svg viewBox="0 0 80 50" className="h-10 w-16" aria-hidden="true">
          <rect x="33" y="32" width="14" height="12" rx="2.5" fill="#B45309" stroke="#78350F" strokeWidth="1.2" />
          <circle cx="40" cy="20" r="11" fill="#4ADE80" stroke="#15803D" strokeWidth="1.3" />
          <circle cx="33" cy="23" r="7" fill="#22C55E" stroke="#15803D" strokeWidth="1.1" />
          <circle cx="47" cy="23" r="7" fill="#22C55E" stroke="#15803D" strokeWidth="1.1" />
          <circle cx="40" cy="14" r="6" fill="#86EFAC" />
        </svg>
      );
    case "lib-furn-lighting":
      return (
        <svg viewBox="0 0 80 50" className="h-10 w-16" aria-hidden="true">
          <polygon points="24,42 56,42 47,24 33,24" fill="#FDE68A" fillOpacity="0.65" />
          <line x1="40" y1="4" x2="40" y2="16" stroke="#52525B" strokeWidth="1.6" />
          <path d="M 29 24 Q 40 12 51 24 Z" fill="#44403C" stroke="#1C1917" strokeWidth="1.4" />
          <circle cx="40" cy="25" r="3.5" fill="#F59E0B" />
        </svg>
      );
    default:
      return null;
  }
}

export function resolveDefaultTableShape(
  rawShape: string | undefined | null,
  maxCapacity: number,
  index: number,
): TableShapeKind {
  if (rawShape === "square" || rawShape === "rectangle" || rawShape === "round") {
    return rawShape;
  }
  if (maxCapacity <= 2) return "square";
  if (maxCapacity === 4) return index % 2 === 1 ? "round" : "square";
  return "rectangle";
}

export function resolveDefaultTableDimensions(
  shape: TableShapeKind,
  maxCapacity: number,
  savedWidth: number | null | undefined,
  savedHeight: number | null | undefined,
): { width: number; height: number } {
  if (
    savedWidth !== null &&
    savedWidth !== undefined &&
    savedWidth >= 40 &&
    savedHeight !== null &&
    savedHeight !== undefined &&
    savedHeight >= 40
  ) {
    return { width: Math.round(savedWidth), height: Math.round(savedHeight) };
  }
  if (shape === "round") {
    const d = maxCapacity >= 6 ? 118 : 98;
    return { width: d, height: d };
  }
  if (shape === "square") {
    const s = maxCapacity <= 2 ? 88 : 94;
    return { width: s, height: s };
  }
  if (maxCapacity >= 8) {
    return { width: 176, height: 94 };
  }
  return { width: 138, height: 88 };
}

/**
 * Construit les brouillons 2D initiaux des tables de chaque zone à partir des données serveur.
 * - Évalue le mode legacy (0..95) et la grille de placement par défaut *par zone* (et non sur l'index global),
 *   afin que les tables d'une 2e ou 3e zone (ex. Salon VIP Ébrié) soient toujours cadrées dans le repère de la zone.
 */
export function buildInitialZoneTableDrafts(
  tables: ReadonlyArray<{
    id: string;
    zoneId: string;
    label: string;
    minCapacity: number;
    maxCapacity: number;
    isActive: boolean;
    layout2d: {
      shape?: "square" | "rectangle" | "round";
      posX: number | null;
      posY: number | null;
      width?: number | null;
      height?: number | null;
      rotation?: number | null;
      isLocked?: boolean;
    } | null;
  }>,
): EditorTableDraft[] {
  const tablesByZone = new Map<string, typeof tables[number][]>();
  for (const t of tables) {
    const list = tablesByZone.get(t.zoneId) ?? [];
    list.push(t);
    tablesByZone.set(t.zoneId, list);
  }

  const legacySmallZones = new Set<string>();
  for (const [zId, zTables] of tablesByZone.entries()) {
    const withCoords = zTables.filter(
      (t) =>
        t.layout2d?.posX !== null &&
        t.layout2d?.posX !== undefined &&
        t.layout2d?.posY !== null &&
        t.layout2d?.posY !== undefined,
    );
    if (
      withCoords.length > 0 &&
      withCoords.every((t) => (t.layout2d?.posX ?? 0) <= 95 && (t.layout2d?.posY ?? 0) <= 95)
    ) {
      legacySmallZones.add(zId);
    }
  }

  const zoneIndexCounters = new Map<string, number>();

  return tables.map((t) => {
    const zoneIdx = zoneIndexCounters.get(t.zoneId) ?? 0;
    zoneIndexCounters.set(t.zoneId, zoneIdx + 1);

    const shape = resolveDefaultTableShape(t.layout2d?.shape, t.maxCapacity, zoneIdx);
    const dims = resolveDefaultTableDimensions(
      shape,
      t.maxCapacity,
      t.layout2d?.width,
      t.layout2d?.height,
    );

    const col = zoneIdx % 3;
    const row = Math.floor(zoneIdx / 3);
    const defaultX = 210 + col * 260;
    const defaultY = 175 + row * 190;

    let posX = defaultX;
    let posY = defaultY;

    if (
      t.layout2d?.posX !== null &&
      t.layout2d?.posX !== undefined &&
      t.layout2d?.posY !== null &&
      t.layout2d?.posY !== undefined
    ) {
      if (legacySmallZones.has(t.zoneId)) {
        posX = Math.round(160 + (t.layout2d.posX / 100) * 660);
        posY = Math.round(140 + (t.layout2d.posY / 100) * 340);
      } else {
        posX = Math.max(60, Math.min(4800, Math.round(t.layout2d.posX)));
        posY = Math.max(60, Math.min(4800, Math.round(t.layout2d.posY)));
      }
    }

    return {
      id: t.id,
      zoneId: t.zoneId,
      label: t.label,
      shape,
      minCapacity: t.minCapacity,
      maxCapacity: t.maxCapacity,
      isActive: t.isActive,
      posX,
      posY,
      width: dims.width,
      height: dims.height,
      rotation: Math.round(t.layout2d?.rotation ?? 0),
      isLocked: Boolean(t.layout2d?.isLocked),
    };
  });
}

/**
 * Calcule le cadrage automatique optimal (`zoom` et `pan`) d'une zone afin que l'ensemble
 * des tables (avec leurs chaises) et des éléments d'aménagement soit centré et occupe
 * harmonieusement la surface de travail disponible.
 */
export function computeZoneAutoFitTransform(params: {
  tables: ReadonlyArray<Pick<EditorTableDraft, "posX" | "posY" | "width" | "height">>;
  decor?: ReadonlyArray<Pick<EditorDecorDraft, "posX" | "posY" | "width" | "height">>;
  canvasWidth?: number;
  canvasHeight?: number;
}): { zoom: number; pan: { x: number; y: number } } {
  const canvasW = params.canvasWidth ?? 1000;
  const canvasH = params.canvasHeight ?? 580;
  const decorList = params.decor ?? [];

  if (params.tables.length === 0 && decorList.length === 0) {
    return { zoom: 1, pan: { x: 0, y: 0 } };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const t of params.tables) {
    const padX = t.width / 2 + 34;
    const padY = t.height / 2 + 34;
    minX = Math.min(minX, t.posX - padX);
    minY = Math.min(minY, t.posY - padY);
    maxX = Math.max(maxX, t.posX + padX);
    maxY = Math.max(maxY, t.posY + padY);
  }

  for (const d of decorList) {
    const padX = d.width / 2 + 18;
    const padY = d.height / 2 + 18;
    minX = Math.min(minX, d.posX - padX);
    minY = Math.min(minY, d.posY - padY);
    maxX = Math.max(maxX, d.posX + padX);
    maxY = Math.max(maxY, d.posY + padY);
  }

  const contentW = Math.max(220, maxX - minX);
  const contentH = Math.max(180, maxY - minY);
  const marginX = 64;
  const marginY = 56;
  const availW = Math.max(200, canvasW - marginX * 2);
  const availH = Math.max(160, canvasH - marginY * 2);

  const rawZoom = Math.min(availW / contentW, availH / contentH);
  const zoom = Math.round(Math.max(0.68, Math.min(1.28, rawZoom)) * 100) / 100;

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const panX = Math.round(canvasW / 2 - centerX * zoom);
  const panY = Math.round(canvasH / 2 - centerY * zoom);

  return {
    zoom,
    pan: { x: panX, y: panY },
  };
}

export type FloorEditorIconName =
  | "play"
  | "modeExploitation"
  | "edit"
  | "modeEdition"
  | "save"
  | "undo"
  | "redo"
  | "rotate"
  | "duplicate"
  | "trash"
  | "align-left"
  | "alignLeft"
  | "align-center-x"
  | "alignCenterX"
  | "align-right"
  | "alignRight"
  | "align-top"
  | "alignTop"
  | "align-center-y"
  | "alignCenterY"
  | "align-bottom"
  | "alignBottom"
  | "distribute-x"
  | "distributeX"
  | "distribute-y"
  | "distributeY"
  | "grid"
  | "multi-select"
  | "multiSelect"
  | "panel-left"
  | "panelLeft"
  | "panel-right"
  | "panelRight"
  | "fit"
  | "autoFit"
  | "zoom-in"
  | "zoomIn"
  | "zoom-out"
  | "zoomOut"
  | "lock"
  | "unlock"
  | "group"
  | "shape-square"
  | "shapeSquare"
  | "shape-round"
  | "shapeRound"
  | "shape-rectangle"
  | "shapeRect"
  | "plus"
  | "info"
  | "bulb"
  | "sparkle";

/**
 * Icônes vectorielles SVG cohérentes avec le design system Obsidian & Ambre
 * pour toutes les commandes de l'éditeur et du plan de salle 2D (zéro caractère approximatif).
 */
export function FloorEditorVectorIcon({
  name,
  size,
  className = "h-3.5 w-3.5 shrink-0",
}: {
  name: FloorEditorIconName;
  size?: number;
  className?: string;
}) {
  const common = {
    viewBox: "0 0 24 24",
    width: size ?? 14,
    height: size ?? 14,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className,
    "aria-hidden": true as const,
  };

  switch (name) {
    case "play":
    case "modeExploitation":
      return (
        <svg {...common}>
          <polygon points="6 4 20 12 6 20 6 4" fill="currentColor" fillOpacity={0.18} />
        </svg>
      );
    case "edit":
    case "modeEdition":
      return (
        <svg {...common}>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
      );
    case "save":
      return (
        <svg {...common}>
          <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
          <polyline points="17 21 17 13 7 13 7 21" />
          <polyline points="7 3 7 8 15 8" />
        </svg>
      );
    case "undo":
      return (
        <svg {...common}>
          <path d="M3 7v6h6" />
          <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
        </svg>
      );
    case "redo":
      return (
        <svg {...common}>
          <path d="M21 7v6h-6" />
          <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13" />
        </svg>
      );
    case "rotate":
      return (
        <svg {...common}>
          <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      );
    case "duplicate":
      return (
        <svg {...common}>
          <rect x="9" y="9" width="13" height="13" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      );
    case "trash":
      return (
        <svg {...common}>
          <path d="M3 6h18" />
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
          <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          <line x1="10" y1="11" x2="10" y2="17" />
          <line x1="14" y1="11" x2="14" y2="17" />
        </svg>
      );
    case "align-left":
    case "alignLeft":
      return (
        <svg {...common}>
          <line x1="4" y1="4" x2="4" y2="20" />
          <rect x="8" y="6" width="12" height="4" rx="1" />
          <rect x="8" y="14" width="8" height="4" rx="1" />
        </svg>
      );
    case "align-center-x":
    case "alignCenterX":
      return (
        <svg {...common}>
          <line x1="12" y1="3" x2="12" y2="21" />
          <rect x="5" y="6" width="14" height="4" rx="1" />
          <rect x="7" y="14" width="10" height="4" rx="1" />
        </svg>
      );
    case "align-right":
    case "alignRight":
      return (
        <svg {...common}>
          <line x1="20" y1="4" x2="20" y2="20" />
          <rect x="4" y="6" width="12" height="4" rx="1" />
          <rect x="8" y="14" width="8" height="4" rx="1" />
        </svg>
      );
    case "align-top":
    case "alignTop":
      return (
        <svg {...common}>
          <line x1="4" y1="4" x2="20" y2="4" />
          <rect x="6" y="8" width="4" height="12" rx="1" />
          <rect x="14" y="8" width="4" height="8" rx="1" />
        </svg>
      );
    case "align-center-y":
    case "alignCenterY":
      return (
        <svg {...common}>
          <line x1="3" y1="12" x2="21" y2="12" />
          <rect x="6" y="5" width="4" height="14" rx="1" />
          <rect x="14" y="7" width="4" height="10" rx="1" />
        </svg>
      );
    case "align-bottom":
    case "alignBottom":
      return (
        <svg {...common}>
          <line x1="4" y1="20" x2="20" y2="20" />
          <rect x="6" y="4" width="4" height="12" rx="1" />
          <rect x="14" y="8" width="4" height="8" rx="1" />
        </svg>
      );
    case "distribute-x":
    case "distributeX":
      return (
        <svg {...common}>
          <line x1="4" y1="4" x2="4" y2="20" />
          <line x1="20" y1="4" x2="20" y2="20" />
          <rect x="9" y="7" width="6" height="10" rx="1" />
        </svg>
      );
    case "distribute-y":
    case "distributeY":
      return (
        <svg {...common}>
          <line x1="4" y1="4" x2="20" y2="4" />
          <line x1="4" y1="20" x2="20" y2="20" />
          <rect x="7" y="9" width="10" height="6" rx="1" />
        </svg>
      );
    case "grid":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <line x1="3" y1="9" x2="21" y2="9" />
          <line x1="3" y1="15" x2="21" y2="15" />
          <line x1="9" y1="3" x2="9" y2="21" />
          <line x1="15" y1="3" x2="15" y2="21" />
        </svg>
      );
    case "multi-select":
    case "multiSelect":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="13" height="13" rx="2" />
          <path d="m7 9.5 2 2 4-4" />
          <path d="M19 8h2v11a2 2 0 0 1-2 2H8v-2" />
        </svg>
      );
    case "panel-left":
    case "panelLeft":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <line x1="9" y1="4" x2="9" y2="20" />
        </svg>
      );
    case "panel-right":
    case "panelRight":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <line x1="15" y1="4" x2="15" y2="20" />
        </svg>
      );
    case "fit":
    case "autoFit":
      return (
        <svg {...common}>
          <path d="M15 3h6v6" />
          <path d="M9 21H3v-6" />
          <path d="M21 3l-7 7" />
          <path d="M3 21l7-7" />
        </svg>
      );
    case "zoom-in":
    case "zoomIn":
      return (
        <svg {...common}>
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      );
    case "zoom-out":
    case "zoomOut":
      return (
        <svg {...common}>
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      );
    case "lock":
      return (
        <svg {...common}>
          <rect x="4" y="11" width="16" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      );
    case "unlock":
      return (
        <svg {...common}>
          <rect x="4" y="11" width="16" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 7.8-1" />
        </svg>
      );
    case "group":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
        </svg>
      );
    case "shape-square":
    case "shapeSquare":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="16" height="16" rx="3" />
        </svg>
      );
    case "shape-round":
    case "shapeRound":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8" />
        </svg>
      );
    case "shape-rectangle":
    case "shapeRect":
      return (
        <svg {...common}>
          <rect x="2" y="6" width="20" height="12" rx="3" />
        </svg>
      );
    case "plus":
      return (
        <svg {...common}>
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      );
    case "bulb":
    case "sparkle":
      return (
        <svg {...common}>
          <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
          <path d="M9 18h6" />
          <path d="M10 22h4" />
        </svg>
      );
    case "info":
    default:
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <line x1="12" y1="16" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12.01" y2="8" />
        </svg>
      );
  }
}

export function SvgDecorElementNode({
  element,
  isSelected,
  isEditMode,
  onPointerDown,
}: {
  element: EditorDecorDraft;
  isSelected: boolean;
  isEditMode: boolean;
  onPointerDown?: (e: React.PointerEvent<SVGGElement>) => void;
}) {
  const hw = element.width / 2;
  const hh = element.height / 2;

  return (
    <g
      transform={`translate(${element.posX}, ${element.posY}) rotate(${element.rotation || 0})`}
      data-decor-id={element.id}
      data-decor-kind={element.kind}
      onPointerDown={isEditMode ? onPointerDown : undefined}
      style={{ cursor: isEditMode ? (element.isLocked ? "not-allowed" : "move") : "default" }}
    >
      {element.kind === "wall" ? (
        <rect
          x={-hw}
          y={-hh}
          width={element.width}
          height={element.height}
          rx={4}
          fill="#323236"
          stroke="#18181B"
          strokeWidth={1.5}
        />
      ) : element.kind === "window" ? (
        <g>
          <rect
            x={-hw}
            y={-hh}
            width={element.width}
            height={element.height}
            rx={3}
            fill="#E0F2FE"
            stroke="#38BDF8"
            strokeWidth={2}
          />
          <line
            x1={-hw + 6}
            y1={0}
            x2={hw - 6}
            y2={0}
            stroke="#0284C7"
            strokeWidth={1.6}
          />
        </g>
      ) : element.kind === "partition" ? (
        <g>
          <rect
            x={-hw}
            y={-hh}
            width={element.width}
            height={element.height}
            rx={4}
            fill="#8B5A2B"
            stroke="#5C3A1B"
            strokeWidth={1.5}
          />
          <line
            x1={-hw + 8}
            y1={0}
            x2={hw - 8}
            y2={0}
            stroke="#D2A679"
            strokeWidth={1.4}
            strokeDasharray="8 5"
          />
        </g>
      ) : element.kind === "door" ? (
        <g>
          <path
            d={`M ${-hw} ${-hh} A ${Math.round(element.width * 0.62)} ${Math.round(element.width * 0.62)} 0 0 1 ${Math.round(hw * 0.28)} ${Math.round(-hh - element.width * 0.48)}`}
            fill="none"
            stroke="#B45309"
            strokeWidth={1.6}
            strokeDasharray="4 3"
          />
          <rect
            x={-hw}
            y={-hh}
            width={element.width}
            height={element.height}
            rx={3.5}
            fill="#F3DEC3"
            stroke="#92400E"
            strokeWidth={1.8}
          />
        </g>
      ) : element.kind === "bench" ? (
        <g filter="url(#ros-floor-shadow)">
          <rect
            x={-hw}
            y={-hh}
            width={element.width}
            height={element.height}
            rx={10}
            fill="#7C431E"
            stroke="#4A250D"
            strokeWidth={1.6}
          />
          <line
            x1={-hw + 12}
            y1={-hh + 7}
            x2={hw - 12}
            y2={-hh + 7}
            stroke="#B0754B"
            strokeWidth={2}
            strokeLinecap="round"
          />
          <text
            x={0}
            y={4}
            textAnchor="middle"
            fill="#FFF8EB"
            fontSize={11}
            fontWeight={700}
          >
            {element.label}
          </text>
        </g>
      ) : element.kind === "counter" ? (
        <g filter="url(#ros-floor-shadow)">
          <rect
            x={-hw}
            y={-hh}
            width={element.width}
            height={element.height}
            rx={11}
            fill="#1E1E20"
            stroke="#F59E0B"
            strokeWidth={2}
          />
          <rect
            x={-hw + 8}
            y={-hh + 6}
            width={Math.max(12, element.width - 16)}
            height={4}
            rx={2}
            fill="#F59E0B"
            fillOpacity={0.35}
          />
          <text
            x={0}
            y={6}
            textAnchor="middle"
            fill="#FBBF24"
            fontSize={11.5}
            fontWeight={700}
          >
            {element.label}
          </text>
        </g>
      ) : element.kind === "plant" ? (
        <g filter="url(#ros-floor-shadow)">
          <circle
            cx={0}
            cy={0}
            r={Math.min(hw, hh)}
            fill="#DCFCE7"
            stroke="#22C55E"
            strokeWidth={1.6}
          />
          {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
            <ellipse
              key={deg}
              cx={0}
              cy={-Math.min(hw, hh) * 0.44}
              rx={Math.min(hw, hh) * 0.25}
              ry={Math.min(hw, hh) * 0.44}
              transform={`rotate(${deg})`}
              fill={deg % 90 === 0 ? "#22C55E" : "#4ADE80"}
              stroke="#15803D"
              strokeWidth={1}
            />
          ))}
          <circle cx={0} cy={0} r={Math.min(hw, hh) * 0.22} fill="#15803D" />
        </g>
      ) : (
        /* lighting */
        <g>
          <circle
            cx={0}
            cy={0}
            r={Math.min(hw, hh)}
            fill="#FDE68A"
            fillOpacity={0.38}
            stroke="#F59E0B"
            strokeWidth={1.2}
            strokeDasharray="3 3"
          />
          <circle cx={0} cy={0} r={8} fill="#272522" stroke="#FBBF24" strokeWidth={2} />
          <circle cx={0} cy={0} r={3.5} fill="#FBBF24" />
        </g>
      )}

      {isSelected && isEditMode ? (
        <rect
          x={-hw - 5}
          y={-hh - 5}
          width={element.width + 10}
          height={element.height + 10}
          rx={7}
          fill="none"
          stroke="#F59E0B"
          strokeWidth={2}
          strokeDasharray="5 3"
        />
      ) : null}
    </g>
  );
}

export function SvgTableElementNode({
  table,
  mode,
  status,
  statusLabel,
  customerName,
  isSelected,
  onPointerDown,
  onSelect,
}: {
  table: EditorTableDraft;
  mode: "exploitation" | "edition";
  status: "free" | "pending" | "occupied" | "blocked" | "inactive";
  statusLabel: string;
  customerName?: string | null;
  isSelected: boolean;
  onPointerDown: (e: React.PointerEvent<SVGGElement>) => void;
  onSelect: () => void;
}) {
  const hw = table.width / 2;
  const hh = table.height / 2;
  const chairs = computeChairsAroundTable({
    shape: table.shape,
    width: table.width,
    height: table.height,
    maxCapacity: table.maxCapacity,
  });

  // Palette : En mode édition, couleurs neutres et élégantes pour les tables + ambre pour la sélection.
  // En mode exploitation, couleurs sémantiques de statut (libre, en attente, occupée, bloquée).
  let fill = "#F5F2EB";
  let innerStroke = "#E2DCD0";
  let outerStroke = "#8C857B";
  let chairFill = "#EAE4D8";
  let chairStroke = "#8C857B";
  let subTextColor = "#57534E";

  if (!table.isActive || status === "inactive") {
    fill = "#F4F4F5";
    innerStroke = "#E4E4E7";
    outerStroke = "#A1A1AA";
    chairFill = "#E4E4E7";
    chairStroke = "#A1A1AA";
    subTextColor = "#71717A";
  } else if (mode === "edition") {
    if (isSelected) {
      fill = "#FFF8EB";
      innerStroke = "#FDE68A";
      outerStroke = "#F59E0B";
      chairFill = "#FEF3C7";
      chairStroke = "#D97706";
      subTextColor = "#92400E";
    }
  } else {
    // Mode exploitation
    if (status === "occupied") {
      fill = "#FDEDEF";
      innerStroke = "#FECDD3";
      outerStroke = "#A9354C";
      chairFill = "#FFFFFF";
      chairStroke = "#A9354C";
      subTextColor = "#881337";
    } else if (status === "blocked") {
      fill = "#FDEDEF";
      innerStroke = "#FECDD3";
      outerStroke = "#9F1239";
      chairFill = "#FFFFFF";
      chairStroke = "#9F1239";
      subTextColor = "#881337";
    } else if (status === "pending") {
      fill = "#FFF4DF";
      innerStroke = "#FDE68A";
      outerStroke = "#D97706";
      chairFill = "#FFFFFF";
      chairStroke = "#D97706";
      subTextColor = "#965000";
    } else {
      fill = "#EAF7F1";
      innerStroke = "#A7F3D0";
      outerStroke = "#14794B";
      chairFill = "#FFFFFF";
      chairStroke = "#14794B";
      subTextColor = "#065F46";
    }
  }

  const showGuestInTile = mode === "exploitation" && Boolean(customerName);

  return (
    <g
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      aria-label={`Table ${table.label}, ${table.maxCapacity} places, ${statusLabel}, X : ${Math.round(table.posX)} · Y : ${Math.round(table.posY)}`}
      data-table-id={table.id}
      data-table-shape={table.shape}
      data-saved-x={Math.round(table.posX)}
      data-saved-y={Math.round(table.posY)}
      transform={`translate(${table.posX}, ${table.posY}) rotate(${table.rotation || 0})`}
      onPointerDown={onPointerDown}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      style={{
        cursor: mode === "edition" ? (table.isLocked ? "not-allowed" : "move") : "pointer",
        outline: "none",
      }}
    >
      {/* Chaises élégantes vue de dessus avec dossier incurvé */}
      {chairs.map((c, idx) => (
        <g
          key={idx}
          data-chair-index={idx}
          transform={`translate(${c.cx.toFixed(1)}, ${c.cy.toFixed(1)}) rotate(${c.angleDeg.toFixed(1)})`}
        >
          <rect
            x={-11}
            y={-5}
            width={22}
            height={10}
            rx={4.5}
            fill={chairFill}
            stroke={chairStroke}
            strokeWidth={1.8}
          />
          <line
            x1={-6}
            y1={-2.5}
            x2={6}
            y2={-2.5}
            stroke={chairStroke}
            strokeWidth={1}
            strokeOpacity={0.55}
            strokeLinecap="round"
          />
        </g>
      ))}

      {/* Plateau de table double contour en vue de dessus */}
      {table.shape === "round" ? (
        <>
          <ellipse
            cx={0}
            cy={0}
            rx={hw}
            ry={hh}
            fill={fill}
            stroke={isSelected ? "#F59E0B" : outerStroke}
            strokeWidth={isSelected ? 3 : 2.2}
            filter="url(#ros-floor-shadow)"
          />
          <ellipse
            cx={0}
            cy={0}
            rx={Math.max(12, hw - 6)}
            ry={Math.max(12, hh - 6)}
            fill="none"
            stroke={innerStroke}
            strokeWidth={1.3}
          />
        </>
      ) : (
        <>
          <rect
            x={-hw}
            y={-hh}
            width={table.width}
            height={table.height}
            rx={18}
            fill={fill}
            stroke={isSelected ? "#F59E0B" : outerStroke}
            strokeWidth={isSelected ? 3 : 2.2}
            filter="url(#ros-floor-shadow)"
          />
          <rect
            x={-hw + 5}
            y={-hh + 5}
            width={Math.max(16, table.width - 10)}
            height={Math.max(16, table.height - 10)}
            rx={14}
            fill="none"
            stroke={innerStroke}
            strokeWidth={1.3}
          />
        </>
      )}

      {/* Texte central toujours horizontal pour une lisibilité maximale : Libellé + capsule de capacité + statut/client */}
      <g transform={`rotate(${-(table.rotation || 0)})`}>
        <text
          x={0}
          y={showGuestInTile ? -11 : -6}
          textAnchor="middle"
          fill="#111111"
          stroke="rgba(255,255,255,0.88)"
          strokeWidth={2.5}
          strokeLinejoin="round"
          style={{ paintOrder: "stroke" }}
          fontSize={15}
          fontWeight={800}
          letterSpacing="-0.02em"
        >
          {table.label}
        </text>

        {/* Capsule de capacité haute lisibilité */}
        {(() => {
          const capText =
            table.minCapacity === table.maxCapacity
              ? `${table.maxCapacity} places`
              : `${table.minCapacity}–${table.maxCapacity} pl.`;
          const pillW = Math.min(Math.max(54, capText.length * 6.4 + 12), Math.max(58, table.width - 10));
          const pillY = showGuestInTile ? -4 : 1;
          return (
            <g transform={`translate(0, ${pillY})`}>
              <rect
                x={-pillW / 2}
                y={0}
                width={pillW}
                height={16}
                rx={8}
                fill="#FFFFFF"
                fillOpacity={0.92}
                stroke={isSelected ? "#F59E0B" : innerStroke}
                strokeWidth={1.1}
              />
              <text
                x={0}
                y={11.5}
                textAnchor="middle"
                fill={subTextColor}
                fontSize={10.5}
                fontWeight={800}
              >
                {capText}
              </text>
            </g>
          );
        })()}

        {mode === "exploitation" ? (
          <text
            x={0}
            y={showGuestInTile ? 24 : 28}
            textAnchor="middle"
            fill={showGuestInTile ? "#111111" : subTextColor}
            stroke="rgba(255,255,255,0.85)"
            strokeWidth={2}
            strokeLinejoin="round"
            style={{ paintOrder: "stroke" }}
            fontSize={10}
            fontWeight={700}
          >
            {showGuestInTile && customerName ? customerName.slice(0, 15) : statusLabel}
          </text>
        ) : null}
      </g>

      {table.isLocked && mode === "edition" ? (
        <g transform={`translate(${hw - 13}, ${-hh + 13})`} aria-label="Position verrouillée">
          <circle cx={0} cy={0} r={9} fill="#181819" stroke="#F59E0B" strokeWidth={1.4} />
          <rect x={-3.5} y={-0.5} width={7} height={5.5} rx={1.2} fill="#FBBF24" />
          <path
            d="M -2.2 -0.5 V -2.5 a 2.2 2.2 0 0 1 4.4 0 V -0.5"
            fill="none"
            stroke="#FBBF24"
            strokeWidth={1.3}
          />
        </g>
      ) : null}
    </g>
  );
}
