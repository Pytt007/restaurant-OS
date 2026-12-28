"use client";

import type {
  FloorOccupancyReservationSummary,
  FloorPayload,
  ReservationTransitionAction,
  SaveZoneFloorLayoutPayload,
} from "@/lib/api-client";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  EmptyState,
  FieldInput,
  FieldSelect,
  NeutralBadge,
  SegmentedTabs,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent,
} from "react";
import {
  FLOORPLAN_ZOOM_MAX,
  FLOORPLAN_ZOOM_MIN,
  computePinchDistanceAndCenter,
  computePinchZoomTransform,
  formatSavedTableCoordinates,
  type PinchPoint,
} from "./floorplan-layout";
import {
  FLOOR_EDITOR_LIBRARY,
  FloorEditorVectorIcon,
  LibraryThumbnailSvg,
  SvgDecorElementNode,
  SvgTableElementNode,
  buildInitialZoneTableDrafts,
  computeZoneAutoFitTransform,
  type EditorDecorDraft,
  type EditorTableDraft,
  type LibraryCatalogItem,
  type TableShapeKind,
} from "./floorplan-svg-geometry";
import { reservationStateLabel, reservationStateVariant } from "./reservation-format";
import { normalizeEntityName } from "@ros/domain";

const PERSISTED_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface FloorPlan2DBoardProps {
  data: FloorPayload;
  selectedZoneId: string;
  onSelectZone: (zoneId: string) => void;
  selectedTableId: string | null;
  onSelectTable: (tableId: string) => void;
  busy: boolean;
  workspaceMode?: "exploitation" | "edition";
  onWorkspaceModeChange?: (mode: "exploitation" | "edition") => void;
  onSaveZoneLayout?: (zoneId: string, payload: SaveZoneFloorLayoutPayload) => Promise<boolean>;
  onAddZone?: (name: string) => Promise<boolean>;
  onTransition: (
    reservation: FloorOccupancyReservationSummary,
    action: ReservationTransitionAction,
  ) => Promise<boolean>;
  onAssignToTable: (
    reservation: FloorOccupancyReservationSummary,
    tableId: string,
    tableLabel: string,
  ) => Promise<boolean>;
}

interface EditorSnapshot {
  readonly tables: EditorTableDraft[];
  readonly decor: EditorDecorDraft[];
  readonly deletedTableIds: string[];
}

interface SnapGuideLine {
  readonly type: "v" | "h";
  readonly pos: number;
}

function statusPillInfo(status: "inactive" | "blocked" | "occupied" | "pending" | "free"): {
  label: string;
  variant: "success" | "pending" | "danger";
} {
  switch (status) {
    case "free":
      return { label: "Libre", variant: "success" };
    case "pending":
      return { label: "En attente", variant: "pending" };
    case "occupied":
      return { label: "Occupée", variant: "danger" };
    case "blocked":
      return { label: "Bloquée", variant: "danger" };
    default:
      return { label: "Inactive", variant: "pending" };
  }
}

function snapCoord(value: number, enabled: boolean, step = 20): number {
  if (!enabled) return Math.round(value);
  return Math.round(value / step) * step;
}

export function FloorPlan2DBoard({
  data,
  selectedZoneId,
  onSelectZone,
  selectedTableId,
  onSelectTable,
  busy,
  workspaceMode: controlledWorkspaceMode,
  onWorkspaceModeChange,
  onSaveZoneLayout,
  onAddZone,
  onTransition,
  onAssignToTable,
}: FloorPlan2DBoardProps) {
  const [internalWorkspaceMode, setInternalWorkspaceMode] = useState<"exploitation" | "edition">(
    "exploitation",
  );
  const workspaceMode = controlledWorkspaceMode ?? internalWorkspaceMode;
  const setWorkspaceMode = useCallback(
    (next: "exploitation" | "edition") => {
      setInternalWorkspaceMode(next);
      onWorkspaceModeChange?.(next);
    },
    [onWorkspaceModeChange],
  );

  const [displayMode, setDisplayMode] = useState<"map" | "list">("map");
  const userToggledModeRef = useRef(false);
  const [selectedReservationToPlace, setSelectedReservationToPlace] = useState<string>("");
  const [reassignTargetTableId, setReassignTargetTableId] = useState<string>("");

  // État repliable des panneaux latéraux en Mode Édition (pour agrandir la surface centrale)
  const [leftLibraryCollapsed, setLeftLibraryCollapsed] = useState(false);
  const [rightInspectorCollapsed, setRightInspectorCollapsed] = useState(false);
  const [showInlineAddZone, setShowInlineAddZone] = useState(false);
  const [inlineZoneName, setInlineZoneName] = useState("");

  // État de l'éditeur graphique 2D par zone
  const [draftTables, setDraftTables] = useState<EditorTableDraft[]>([]);
  const [draftDecor, setDraftDecor] = useState<EditorDecorDraft[]>([]);
  const [deletedTableIds, setDeletedTableIds] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [multiSelectToggle, setMultiSelectToggle] = useState(false);
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDirty, setIsDirty] = useState(false);
  const [undoStack, setUndoStack] = useState<EditorSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<EditorSnapshot[]>([]);
  const [snapGuides, setSnapGuides] = useState<SnapGuideLine[]>([]);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const transformGroupRef = useRef<SVGGElement | null>(null);
  const activeTouchPointersRef = useRef<Map<number, PinchPoint>>(new Map());
  const pinchStateRef = useRef<{
    startDistance: number;
    startSvgCenter: PinchPoint;
    startZoom: number;
    startPan: PinchPoint;
  } | null>(null);
  const dragStateRef = useRef<
    | {
        kind: "move";
        startPt: { x: number; y: number };
        items: Array<{ id: string; isTable: boolean; startX: number; startY: number }>;
      }
    | {
        kind: "rotate";
        id: string;
        isTable: boolean;
        centerX: number;
        centerY: number;
      }
    | {
        kind: "resize";
        id: string;
        isTable: boolean;
        handle: string;
        startPt: { x: number; y: number };
        startW: number;
        startH: number;
      }
    | {
        kind: "pan";
        startClientX: number;
        startClientY: number;
        startPanX: number;
        startPanY: number;
      }
    | null
  >(null);

  // Vue liste par défaut sur smartphone (< 640px) en Mode Exploitation
  useEffect(() => {
    if (typeof window === "undefined" || userToggledModeRef.current) return;
    if (window.matchMedia?.("(max-width: 639px)").matches) {
      setDisplayMode("list");
    }
  }, []);

  const allow2D = data.entitlements.floorPlan2D;
  const canEdit2D = Boolean(allow2D && data.permissions.canWriteTables);
  const isEditMode = canEdit2D && workspaceMode === "edition";
  const effectiveDisplayMode = allow2D ? (isEditMode ? "map" : displayMode) : "list";

  // En Mode Édition, une zone spécifique est toujours active (jamais "all")
  const activeEditorZoneId = useMemo(() => {
    if (selectedZoneId !== "all" && data.zones.some((z) => z.id === selectedZoneId)) {
      return selectedZoneId;
    }
    return data.zones[0]?.id ?? "";
  }, [selectedZoneId, data.zones]);

  useEffect(() => {
    if (isEditMode && selectedZoneId === "all" && activeEditorZoneId) {
      onSelectZone(activeEditorZoneId);
    }
  }, [isEditMode, selectedZoneId, activeEditorZoneId, onSelectZone]);

  // Synchronise les brouillons 2D depuis `data` lorsque les données serveur changent
  const lastFittedZoneRef = useRef<string>("");

  useEffect(() => {
    const activeServerTables = data.tables.filter((t) => t.isActive);
    const initialTables = buildInitialZoneTableDrafts(
      activeServerTables.length > 0 ? data.tables : data.tables,
    );
    const initialDecor: EditorDecorDraft[] = (data.floorElements ?? []).map((el) => ({
      id: el.id,
      zoneId: el.zoneId,
      kind: el.kind,
      label: el.label,
      posX: Math.round(el.posX),
      posY: Math.round(el.posY),
      width: Math.round(el.width),
      height: Math.round(el.height),
      rotation: Math.round(el.rotation),
      isLocked: Boolean(el.isLocked),
      zIndex: el.zIndex,
    }));
    setDraftTables(initialTables);
    setDraftDecor(initialDecor);
    setDeletedTableIds([]);
    setUndoStack([]);
    setRedoStack([]);
    setIsDirty(false);
  }, [data.tables, data.floorElements]);

  // Cadrage automatique intelligent lors du chargement initial ou du changement de zone active
  const targetFitZoneId = useMemo(() => {
    if (isEditMode) return activeEditorZoneId;
    if (selectedZoneId !== "all") return selectedZoneId;
    return data.zones[0]?.id ?? "";
  }, [isEditMode, activeEditorZoneId, selectedZoneId, data.zones]);

  const handleAutoFitZone = useCallback(
    (zoneIdToFit?: string) => {
      const zId = zoneIdToFit ?? targetFitZoneId;
      if (!zId) return;
      const zObj = data.zones.find((z) => z.id === zId);
      const canvasWidth = zObj?.planWidth ?? 1000;
      const canvasHeight = 580;
      const zTables = draftTables.filter((t) => t.zoneId === zId);
      const zDecor = draftDecor.filter((d) => d.zoneId === zId);
      if (zTables.length === 0 && zDecor.length === 0) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
        return;
      }
      const fit = computeZoneAutoFitTransform({
        tables: zTables,
        decor: zDecor,
        canvasWidth,
        canvasHeight,
      });
      setZoom(fit.zoom);
      setPan(fit.pan);
    },
    [targetFitZoneId, data.zones, draftTables, draftDecor],
  );

  useEffect(() => {
    if (!targetFitZoneId || draftTables.length === 0) return;
    const fitKey = `${targetFitZoneId}:${data.tables.length}:${(data.floorElements ?? []).length}`;
    if (lastFittedZoneRef.current === fitKey) return;
    lastFittedZoneRef.current = fitKey;
    handleAutoFitZone(targetFitZoneId);
  }, [targetFitZoneId, draftTables.length, data.tables.length, data.floorElements, handleAutoFitZone]);

  // Synchronise la sélection principale avec `selectedTableId`
  useEffect(() => {
    if (selectedTableId && selectedIds.length === 0) {
      setSelectedIds([selectedTableId]);
    }
  }, [selectedTableId, selectedIds.length]);

  const pushUndoSnapshot = useCallback(() => {
    setUndoStack((prev) => [
      ...prev.slice(-39),
      {
        tables: draftTables.map((t) => ({ ...t })),
        decor: draftDecor.map((d) => ({ ...d })),
        deletedTableIds: [...deletedTableIds],
      },
    ]);
    setRedoStack([]);
    setIsDirty(true);
  }, [draftTables, draftDecor, deletedTableIds]);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      setRedoStack((rPrev) => [
        ...rPrev,
        {
          tables: draftTables.map((t) => ({ ...t })),
          decor: draftDecor.map((d) => ({ ...d })),
          deletedTableIds: [...deletedTableIds],
        },
      ]);
      setDraftTables(last.tables);
      setDraftDecor(last.decor);
      setDeletedTableIds(last.deletedTableIds);
      return prev.slice(0, -1);
    });
  }, [draftTables, draftDecor, deletedTableIds]);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1]!;
      setUndoStack((uPrev) => [
        ...uPrev,
        {
          tables: draftTables.map((t) => ({ ...t })),
          decor: draftDecor.map((d) => ({ ...d })),
          deletedTableIds: [...deletedTableIds],
        },
      ]);
      setDraftTables(next.tables);
      setDraftDecor(next.decor);
      setDeletedTableIds(next.deletedTableIds);
      return prev.slice(0, -1);
    });
  }, [draftTables, draftDecor, deletedTableIds]);

  const clientToViewportSvgPoint = useCallback(
    (svg: SVGSVGElement | null, clientX: number, clientY: number): PinchPoint => {
      if (!svg) return { x: clientX, y: clientY };
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const ctm = svg.getScreenCTM();
      if (!ctm) return { x: clientX, y: clientY };
      const transformed = pt.matrixTransform(ctm.inverse());
      return { x: transformed.x, y: transformed.y };
    },
    [],
  );

  const clientToSvgPoint = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current;
    const g = transformGroupRef.current;
    if (!svg || !g) return { x: 400, y: 260 };
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = g.getScreenCTM();
    if (!ctm) return { x: 400, y: 260 };
    const transformed = pt.matrixTransform(ctm.inverse());
    return { x: transformed.x, y: transformed.y };
  }, []);

  // Ajout d'un élément depuis la bibliothèque (clic ou drop)
  const addLibraryItemAt = useCallback(
    (item: LibraryCatalogItem, targetX?: number, targetY?: number) => {
      if (!activeEditorZoneId) return;
      pushUndoSnapshot();

      const zoneTables = draftTables.filter((t) => t.zoneId === activeEditorZoneId);
      const offset = (zoneTables.length % 5) * 24;
      const posX = snapCoord(targetX ?? 340 + offset, snapToGrid);
      const posY = snapCoord(targetY ?? 260 + offset, snapToGrid);

      if (item.itemType === "table") {
        let nextNum = zoneTables.length + 1;
        const existingNormLabels = new Set([
          ...draftTables.map((t) => normalizeEntityName(t.label)),
          ...data.tables.filter((t) => t.isActive).map((t) => normalizeEntityName(t.label)),
        ]);
        let candidateLabel = `${item.defaultLabel}${String(nextNum).padStart(2, "0")}`;
        while (existingNormLabels.has(normalizeEntityName(candidateLabel))) {
          nextNum += 1;
          candidateLabel = `${item.defaultLabel}${String(nextNum).padStart(2, "0")}`;
        }

        const newId = `new-tbl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const newTable: EditorTableDraft = {
          id: newId,
          isNew: true,
          zoneId: activeEditorZoneId,
          label: candidateLabel,
          shape: item.shape ?? "square",
          minCapacity: item.minCapacity ?? 2,
          maxCapacity: item.maxCapacity ?? 4,
          isActive: true,
          posX: Math.max(60, Math.min(940, posX)),
          posY: Math.max(60, Math.min(520, posY)),
          width: item.width,
          height: item.height,
          rotation: 0,
          isLocked: false,
        };
        setDraftTables((prev) => [...prev, newTable]);
        setSelectedIds([newId]);
        onSelectTable(newId);
      } else if (item.decorKind) {
        const newId = `new-dec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const newDecor: EditorDecorDraft = {
          id: newId,
          zoneId: activeEditorZoneId,
          kind: item.decorKind,
          label: item.defaultLabel,
          posX: Math.max(30, Math.min(970, posX)),
          posY: Math.max(24, Math.min(550, posY)),
          width: item.width,
          height: item.height,
          rotation: 0,
          isLocked: false,
          zIndex: draftDecor.length,
        };
        setDraftDecor((prev) => [...prev, newDecor]);
        setSelectedIds([newId]);
      }
    },
    [activeEditorZoneId, draftTables, draftDecor.length, onSelectTable, pushUndoSnapshot, snapToGrid],
  );

  // Actions d'édition : Rotation, Duplication, Alignement, Répartition, Verrouillage, Suppression
  const rotateSelectedBy = useCallback(
    (deltaDeg: number) => {
      if (selectedIds.length === 0) return;
      pushUndoSnapshot();
      const idSet = new Set(selectedIds);
      setDraftTables((prev) =>
        prev.map((t) => {
          if (!idSet.has(t.id) || t.isLocked) return t;
          let next = ((t.rotation || 0) + deltaDeg) % 360;
          if (next > 180) next -= 360;
          if (next < -180) next += 360;
          return { ...t, rotation: next };
        }),
      );
      setDraftDecor((prev) =>
        prev.map((d) => {
          if (!idSet.has(d.id) || d.isLocked) return d;
          let next = ((d.rotation || 0) + deltaDeg) % 360;
          if (next > 180) next -= 360;
          if (next < -180) next += 360;
          return { ...d, rotation: next };
        }),
      );
    },
    [selectedIds, pushUndoSnapshot],
  );

  const duplicateSelected = useCallback(() => {
    if (selectedIds.length === 0) return;
    pushUndoSnapshot();
    const idSet = new Set(selectedIds);
    const newIds: string[] = [];
    const existingNormLabels = new Set([
      ...draftTables.map((t) => normalizeEntityName(t.label)),
      ...data.tables.filter((t) => t.isActive).map((t) => normalizeEntityName(t.label)),
    ]);

    const duplicatedTables: EditorTableDraft[] = [];
    for (const t of draftTables) {
      if (!idSet.has(t.id)) continue;
      let suffix = 2;
      let nextLabel = `${t.label}-${suffix}`;
      while (existingNormLabels.has(normalizeEntityName(nextLabel))) {
        suffix += 1;
        nextLabel = `${t.label}-${suffix}`;
      }
      existingNormLabels.add(normalizeEntityName(nextLabel));
      const newId = `new-tbl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      newIds.push(newId);
      duplicatedTables.push({
        ...t,
        id: newId,
        isNew: true,
        label: nextLabel,
        posX: Math.min(930, t.posX + 40),
        posY: Math.min(520, t.posY + 40),
        isLocked: false,
      });
    }

    const duplicatedDecor: EditorDecorDraft[] = [];
    for (const d of draftDecor) {
      if (!idSet.has(d.id)) continue;
      const newId = `new-dec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      newIds.push(newId);
      duplicatedDecor.push({
        ...d,
        id: newId,
        label: `${d.label} (copie)`,
        posX: Math.min(950, d.posX + 40),
        posY: Math.min(540, d.posY + 40),
        isLocked: false,
      });
    }

    if (duplicatedTables.length > 0) {
      setDraftTables((prev) => [...prev, ...duplicatedTables]);
    }
    if (duplicatedDecor.length > 0) {
      setDraftDecor((prev) => [...prev, ...duplicatedDecor]);
    }
    if (newIds.length > 0) {
      setSelectedIds(newIds);
    }
  }, [selectedIds, draftTables, draftDecor, pushUndoSnapshot]);

  const alignSelected = useCallback(
    (mode: "left" | "centerX" | "right" | "top" | "centerY" | "bottom" | "distributeX" | "distributeY") => {
      if (selectedIds.length < 2) return;
      const idSet = new Set(selectedIds);
      const allSelected = [
        ...draftTables.filter((t) => idSet.has(t.id)),
        ...draftDecor.filter((d) => idSet.has(d.id)),
      ];
      if (allSelected.length < 2) return;
      pushUndoSnapshot();

      const coordsById = new Map<string, { posX: number; posY: number }>();
      for (const item of allSelected) {
        coordsById.set(item.id, { posX: item.posX, posY: item.posY });
      }

      if (mode === "left") {
        const minX = Math.min(...allSelected.map((i) => i.posX));
        allSelected.forEach((i) => coordsById.set(i.id, { posX: minX, posY: i.posY }));
      } else if (mode === "right") {
        const maxX = Math.max(...allSelected.map((i) => i.posX));
        allSelected.forEach((i) => coordsById.set(i.id, { posX: maxX, posY: i.posY }));
      } else if (mode === "centerX") {
        const avgX = Math.round(allSelected.reduce((a, i) => a + i.posX, 0) / allSelected.length);
        allSelected.forEach((i) => coordsById.set(i.id, { posX: avgX, posY: i.posY }));
      } else if (mode === "top") {
        const minY = Math.min(...allSelected.map((i) => i.posY));
        allSelected.forEach((i) => coordsById.set(i.id, { posX: i.posX, posY: minY }));
      } else if (mode === "bottom") {
        const maxY = Math.max(...allSelected.map((i) => i.posY));
        allSelected.forEach((i) => coordsById.set(i.id, { posX: i.posX, posY: maxY }));
      } else if (mode === "centerY") {
        const avgY = Math.round(allSelected.reduce((a, i) => a + i.posY, 0) / allSelected.length);
        allSelected.forEach((i) => coordsById.set(i.id, { posX: i.posX, posY: avgY }));
      } else if (mode === "distributeX") {
        const sorted = [...allSelected].sort((a, b) => a.posX - b.posX);
        const minX = sorted[0]!.posX;
        const maxX = sorted[sorted.length - 1]!.posX;
        const step = (maxX - minX) / (sorted.length - 1 || 1);
        sorted.forEach((item, idx) => {
          coordsById.set(item.id, { posX: Math.round(minX + idx * step), posY: item.posY });
        });
      } else if (mode === "distributeY") {
        const sorted = [...allSelected].sort((a, b) => a.posY - b.posY);
        const minY = sorted[0]!.posY;
        const maxY = sorted[sorted.length - 1]!.posY;
        const step = (maxY - minY) / (sorted.length - 1 || 1);
        sorted.forEach((item, idx) => {
          coordsById.set(item.id, { posX: item.posX, posY: Math.round(minY + idx * step) });
        });
      }

      setDraftTables((prev) =>
        prev.map((t) => {
          const next = coordsById.get(t.id);
          return next && !t.isLocked ? { ...t, posX: next.posX, posY: next.posY } : t;
        }),
      );
      setDraftDecor((prev) =>
        prev.map((d) => {
          const next = coordsById.get(d.id);
          return next && !d.isLocked ? { ...d, posX: next.posX, posY: next.posY } : d;
        }),
      );
    },
    [selectedIds, draftTables, draftDecor, pushUndoSnapshot],
  );

  const toggleLockSelected = useCallback(() => {
    if (selectedIds.length === 0) return;
    pushUndoSnapshot();
    const idSet = new Set(selectedIds);
    setDraftTables((prev) =>
      prev.map((t) => (idSet.has(t.id) ? { ...t, isLocked: !t.isLocked } : t)),
    );
    setDraftDecor((prev) =>
      prev.map((d) => (idSet.has(d.id) ? { ...d, isLocked: !d.isLocked } : d)),
    );
  }, [selectedIds, pushUndoSnapshot]);

  const groupSelected = useCallback(() => {
    if (selectedIds.length < 2) return;
    pushUndoSnapshot();
    const idSet = new Set(selectedIds);
    const groupId = `grp-${Date.now()}`;
    setDraftTables((prev) =>
      prev.map((t) => (idSet.has(t.id) ? { ...t, groupId } : t)),
    );
    setDraftDecor((prev) =>
      prev.map((d) => (idSet.has(d.id) ? { ...d, groupId } : d)),
    );
  }, [selectedIds, pushUndoSnapshot]);

  const deleteSelected = useCallback(() => {
    if (selectedIds.length === 0) return;
    pushUndoSnapshot();
    const idSet = new Set(selectedIds);
    const removedPersistedTableIds = draftTables
      .filter((t) => idSet.has(t.id) && !t.isNew && !t.id.startsWith("new-tbl-"))
      .map((t) => t.id);

    if (removedPersistedTableIds.length > 0) {
      setDeletedTableIds((prev) => Array.from(new Set([...prev, ...removedPersistedTableIds])));
    }
    setDraftTables((prev) => prev.filter((t) => !idSet.has(t.id)));
    setDraftDecor((prev) => prev.filter((d) => !idSet.has(d.id)));
    setSelectedIds([]);
  }, [selectedIds, draftTables, pushUndoSnapshot]);

  const handleSaveCurrentZone = useCallback(async () => {
    if (!onSaveZoneLayout || !activeEditorZoneId) return;
    const activeZone = data.zones.find((z) => z.id === activeEditorZoneId);
    const zoneTables = draftTables.filter((t) => t.zoneId === activeEditorZoneId);
    const zoneDecor = draftDecor.filter((d) => d.zoneId === activeEditorZoneId);
    const serverZoneTableIds = new Set(
      data.tables.filter((t) => t.zoneId === activeEditorZoneId).map((t) => t.id),
    );
    const scopedDeletedIds = deletedTableIds.filter(
      (id) => serverZoneTableIds.has(id) && PERSISTED_UUID_RE.test(id),
    );

    const payload: SaveZoneFloorLayoutPayload = {
      ...(activeZone?.layoutVersion !== undefined
        ? { expectedLayoutVersion: activeZone.layoutVersion }
        : {}),
      planWidth: activeZone?.planWidth ?? 1000,
      planHeight: activeZone?.planHeight ?? 620,
      tables: zoneTables.map((t, idx) => {
        const minCap = Math.max(1, Math.min(100, Math.round(Number(t.minCapacity) || 1)));
        const maxCap = Math.max(minCap, Math.min(100, Math.round(Number(t.maxCapacity) || minCap)));
        const cleanLabel = t.label.trim() || `T${String(idx + 1).padStart(2, "0")}`;
        const hasPersistedUuid =
          !t.isNew && !t.id.startsWith("new-tbl-") && PERSISTED_UUID_RE.test(t.id);
        return {
          ...(hasPersistedUuid ? { id: t.id } : {}),
          label: cleanLabel.slice(0, 40),
          minCapacity: minCap,
          maxCapacity: maxCap,
          isActive: Boolean(t.isActive),
          shape: t.shape,
          posX: Math.max(0, Math.min(5000, Math.round(Number(t.posX) || 0))),
          posY: Math.max(0, Math.min(5000, Math.round(Number(t.posY) || 0))),
          width: Math.max(24, Math.min(2000, Math.round(Number(t.width) || 96))),
          height: Math.max(24, Math.min(2000, Math.round(Number(t.height) || 96))),
          rotation: Math.max(-360, Math.min(360, Math.round(Number(t.rotation) || 0))),
          isLocked: Boolean(t.isLocked),
        };
      }),
      elements: zoneDecor.map((d, idx) => {
        const cleanLabel = d.label.trim() || "Élément";
        const hasPersistedUuid = !d.id.startsWith("new-dec-") && PERSISTED_UUID_RE.test(d.id);
        return {
          ...(hasPersistedUuid ? { id: d.id } : {}),
          kind: d.kind,
          label: cleanLabel.slice(0, 80),
          posX: Math.max(0, Math.min(5000, Math.round(Number(d.posX) || 0))),
          posY: Math.max(0, Math.min(5000, Math.round(Number(d.posY) || 0))),
          width: Math.max(8, Math.min(3000, Math.round(Number(d.width) || 40))),
          height: Math.max(8, Math.min(3000, Math.round(Number(d.height) || 20))),
          rotation: Math.max(-360, Math.min(360, Math.round(Number(d.rotation) || 0))),
          isLocked: Boolean(d.isLocked),
          zIndex: idx,
        };
      }),
      deletedTableIds: scopedDeletedIds,
    };

    const ok = await onSaveZoneLayout(activeEditorZoneId, payload);
    if (ok) {
      setIsDirty(false);
      setDeletedTableIds((prev) => prev.filter((id) => !serverZoneTableIds.has(id)));
    }
  }, [onSaveZoneLayout, activeEditorZoneId, data.zones, data.tables, draftTables, draftDecor, deletedTableIds]);

  // Gestionnaires Pointer Events sur le Canvas SVG (déplacement, rotation, redimensionnement, pan)
  const handleItemPointerDown = useCallback(
    (e: ReactPointerEvent<SVGGElement>, itemId: string, isTable: boolean) => {
      if (e.pointerType === "touch" && activeTouchPointersRef.current.size >= 2) {
        return;
      }
      e.stopPropagation();
      if (isTable) {
        onSelectTable(itemId);
      }

      if (!isEditMode) {
        setSelectedIds([itemId]);
        return;
      }

      const isMulti = e.shiftKey || multiSelectToggle;
      if (isMulti) {
        setSelectedIds((prev) =>
          prev.includes(itemId) ? prev.filter((id) => id !== itemId) : [...prev, itemId],
        );
        return;
      }

      // Détermine la sélection effective (incluant les membres d'un même groupe si groupé)
      const clickedTable = draftTables.find((t) => t.id === itemId);
      const clickedDecor = draftDecor.find((d) => d.id === itemId);
      const clickedGroupId = clickedTable?.groupId ?? clickedDecor?.groupId ?? null;

      let nextSelection = selectedIds.includes(itemId) ? selectedIds : [itemId];
      if (clickedGroupId && !selectedIds.includes(itemId)) {
        const groupMemberIds = [
          ...draftTables.filter((t) => t.groupId === clickedGroupId).map((t) => t.id),
          ...draftDecor.filter((d) => d.groupId === clickedGroupId).map((d) => d.id),
        ];
        nextSelection = Array.from(new Set([itemId, ...groupMemberIds]));
      }
      setSelectedIds(nextSelection);

      // Alt + Glisser : duplication rapide à la volée (ergonomie inspirée de Canva)
      let activeMovingIds = nextSelection;
      let currentTables = draftTables;
      let currentDecor = draftDecor;

      if (e.altKey) {
        pushUndoSnapshot();
        const existingNormLabels = new Set([
          ...draftTables.map((t) => normalizeEntityName(t.label)),
          ...data.tables.filter((t) => t.isActive).map((t) => normalizeEntityName(t.label)),
        ]);
        const clonedTables: EditorTableDraft[] = [];
        const clonedDecor: EditorDecorDraft[] = [];
        const clonedIds: string[] = [];

        for (const id of nextSelection) {
          const t = draftTables.find((x) => x.id === id);
          if (t) {
            let suffix = 2;
            let nextLabel = `${t.label}-${suffix}`;
            while (existingNormLabels.has(normalizeEntityName(nextLabel))) {
              suffix += 1;
              nextLabel = `${t.label}-${suffix}`;
            }
            existingNormLabels.add(normalizeEntityName(nextLabel));
            const newId = `new-tbl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            clonedIds.push(newId);
            clonedTables.push({ ...t, id: newId, isNew: true, label: nextLabel, isLocked: false });
          }
          const d = draftDecor.find((x) => x.id === id);
          if (d) {
            const newId = `new-dec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            clonedIds.push(newId);
            clonedDecor.push({ ...d, id: newId, isLocked: false });
          }
        }
        currentTables = [...draftTables, ...clonedTables];
        currentDecor = [...draftDecor, ...clonedDecor];
        setDraftTables(currentTables);
        setDraftDecor(currentDecor);
        setSelectedIds(clonedIds);
        activeMovingIds = clonedIds;
      } else {
        pushUndoSnapshot();
      }

      const startPt = clientToSvgPoint(e.clientX, e.clientY);
      const movingItems: Array<{ id: string; isTable: boolean; startX: number; startY: number }> =
        [];

      for (const id of activeMovingIds) {
        const t = currentTables.find((x) => x.id === id);
        if (t && !t.isLocked) {
          movingItems.push({ id: t.id, isTable: true, startX: t.posX, startY: t.posY });
        }
        const d = currentDecor.find((x) => x.id === id);
        if (d && !d.isLocked) {
          movingItems.push({ id: d.id, isTable: false, startX: d.posX, startY: d.posY });
        }
      }

      if (movingItems.length > 0) {
        dragStateRef.current = {
          kind: "move",
          startPt,
          items: movingItems,
        };
      }
    },
    [
      isEditMode,
      multiSelectToggle,
      selectedIds,
      draftTables,
      draftDecor,
      onSelectTable,
      pushUndoSnapshot,
      clientToSvgPoint,
    ],
  );

  const handleCanvasPointerMove = useCallback(
    (e: ReactPointerEvent<SVGSVGElement>) => {
      if (e.pointerType === "touch" && activeTouchPointersRef.current.has(e.pointerId)) {
        const ptSvg = clientToViewportSvgPoint(e.currentTarget, e.clientX, e.clientY);
        activeTouchPointersRef.current.set(e.pointerId, ptSvg);
        if (activeTouchPointersRef.current.size >= 2 && pinchStateRef.current) {
          const pts = Array.from(activeTouchPointersRef.current.values());
          const { distance, center } = computePinchDistanceAndCenter(pts[0]!, pts[1]!);
          const nextTransform = computePinchZoomTransform({
            startZoom: pinchStateRef.current.startZoom,
            startPan: pinchStateRef.current.startPan,
            startDistance: pinchStateRef.current.startDistance,
            startCenter: pinchStateRef.current.startSvgCenter,
            currentDistance: distance,
            currentCenter: center,
            minZoom: FLOORPLAN_ZOOM_MIN,
            maxZoom: FLOORPLAN_ZOOM_MAX,
          });
          setZoom(nextTransform.zoom);
          setPan(nextTransform.pan);
          return;
        }
      }

      const drag = dragStateRef.current;
      if (!drag) return;

      if (drag.kind === "pan") {
        setPan({
          x: drag.startPanX + (e.clientX - drag.startClientX),
          y: drag.startPanY + (e.clientY - drag.startClientY),
        });
        return;
      }

      const pt = clientToSvgPoint(e.clientX, e.clientY);

      if (drag.kind === "move") {
        const dx = pt.x - drag.startPt.x;
        const dy = pt.y - drag.startPt.y;
        const movingIds = new Set(drag.items.map((i) => i.id));
        const guides: SnapGuideLine[] = [];

        const nextPosById = new Map<string, { posX: number; posY: number }>();
        for (const item of drag.items) {
          let nextX = Math.max(40, Math.min(960, snapCoord(item.startX + dx, snapToGrid)));
          let nextY = Math.max(30, Math.min(550, snapCoord(item.startY + dy, snapToGrid)));

          const otherTables = draftTables.filter(
            (t) => t.zoneId === activeEditorZoneId && !movingIds.has(t.id),
          );
          for (const other of otherTables) {
            if (Math.abs(other.posX - nextX) <= 7) {
              nextX = other.posX;
              guides.push({ type: "v", pos: other.posX });
            }
            if (Math.abs(other.posY - nextY) <= 7) {
              nextY = other.posY;
              guides.push({ type: "h", pos: other.posY });
            }
          }
          nextPosById.set(item.id, { posX: nextX, posY: nextY });
        }

        setSnapGuides(guides);
        setDraftTables((prev) =>
          prev.map((t) => {
            const p = nextPosById.get(t.id);
            return p ? { ...t, posX: p.posX, posY: p.posY } : t;
          }),
        );
        setDraftDecor((prev) =>
          prev.map((d) => {
            const p = nextPosById.get(d.id);
            return p ? { ...d, posX: p.posX, posY: p.posY } : d;
          }),
        );
        return;
      }

      if (drag.kind === "rotate") {
        const angleRad = Math.atan2(pt.y - drag.centerY, pt.x - drag.centerX);
        let angleDeg = Math.round((angleRad * 180) / Math.PI + 90);
        if (snapToGrid) {
          angleDeg = Math.round(angleDeg / 15) * 15;
        }
        if (angleDeg > 180) angleDeg -= 360;
        if (angleDeg < -180) angleDeg += 360;

        if (drag.isTable) {
          setDraftTables((prev) =>
            prev.map((t) => (t.id === drag.id ? { ...t, rotation: angleDeg } : t)),
          );
        } else {
          setDraftDecor((prev) =>
            prev.map((d) => (d.id === drag.id ? { ...d, rotation: angleDeg } : d)),
          );
        }
        return;
      }

      if (drag.kind === "resize") {
        const dx = pt.x - drag.startPt.x;
        const dy = pt.y - drag.startPt.y;
        const factorX = drag.handle.includes("w") ? -1.6 : 1.6;
        const factorY = drag.handle.includes("n") ? -1.6 : 1.6;

        if (drag.isTable) {
          setDraftTables((prev) =>
            prev.map((t) => {
              if (t.id !== drag.id) return t;
              const nextW = Math.max(54, Math.min(420, snapCoord(drag.startW + dx * factorX, snapToGrid, 10)));
              const nextH =
                t.shape === "round" || t.shape === "square"
                  ? nextW
                  : Math.max(54, Math.min(340, snapCoord(drag.startH + dy * factorY, snapToGrid, 10)));
              return { ...t, width: nextW, height: nextH };
            }),
          );
        } else {
          setDraftDecor((prev) =>
            prev.map((d) => {
              if (d.id !== drag.id) return d;
              const nextW = Math.max(12, Math.min(900, snapCoord(drag.startW + dx * factorX, snapToGrid, 10)));
              const nextH = Math.max(10, Math.min(400, snapCoord(drag.startH + dy * factorY, snapToGrid, 10)));
              return { ...d, width: nextW, height: nextH };
            }),
          );
        }
      }
    },
    [clientToSvgPoint, clientToViewportSvgPoint, snapToGrid, draftTables, activeEditorZoneId],
  );

  const handleCanvasPointerUp = useCallback((e?: ReactPointerEvent<SVGSVGElement>) => {
    if (e?.pointerType === "touch") {
      activeTouchPointersRef.current.delete(e.pointerId);
      if (activeTouchPointersRef.current.size < 2) {
        pinchStateRef.current = null;
      }
    }
    if (dragStateRef.current) {
      dragStateRef.current = null;
      setSnapGuides([]);
    }
  }, []);

  const handleCanvasWheel = useCallback((e: WheelEvent<SVGSVGElement>) => {
    if (!e.ctrlKey && !e.metaKey && !e.altKey) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.1 : -0.1;
    setZoom((prev) =>
      Math.min(FLOORPLAN_ZOOM_MAX, Math.max(FLOORPLAN_ZOOM_MIN, Math.round((prev + delta) * 100) / 100)),
    );
  }, []);

  const handleLibraryDragStart = useCallback((e: DragEvent<HTMLButtonElement>, item: LibraryCatalogItem) => {
    e.dataTransfer.setData("application/x-ros-floor-item", item.id);
    e.dataTransfer.effectAllowed = "copy";
  }, []);

  const handleCanvasDrop = useCallback(
    (e: DragEvent<SVGSVGElement>) => {
      e.preventDefault();
      const itemId = e.dataTransfer.getData("application/x-ros-floor-item");
      const item = FLOOR_EDITOR_LIBRARY.find((x) => x.id === itemId);
      if (!item) return;
      const pt = clientToSvgPoint(e.clientX, e.clientY);
      addLibraryItemAt(item, pt.x, pt.y);
    },
    [clientToSvgPoint, addLibraryItemAt],
  );

  // Raccourcis clavier en Mode Édition (Ctrl+Z, Ctrl+Y, Ctrl+D, Delete)
  useEffect(() => {
    if (!isEditMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "SELECT" ||
          target.tagName === "TEXTAREA")
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        duplicateSelected();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isEditMode, handleUndo, handleRedo, duplicateSelected, deleteSelected]);

  const occupancy = data.occupancy;
  const effectiveZoneFilter = isEditMode ? activeEditorZoneId : selectedZoneId;

  const visibleDraftTables = useMemo(
    () =>
      draftTables.filter(
        (t) => effectiveZoneFilter === "all" || t.zoneId === effectiveZoneFilter,
      ),
    [draftTables, effectiveZoneFilter],
  );

  const zoneGroupsForRender = useMemo(() => {
    if (isEditMode) {
      const z = data.zones.find((x) => x.id === activeEditorZoneId);
      return z
        ? [
            {
              zoneId: z.id,
              zoneName: z.name,
              planWidth: z.planWidth ?? 1000,
              planHeight: z.planHeight ?? 580,
              tables: draftTables.filter((t) => t.zoneId === z.id),
              decor: draftDecor.filter((d) => d.zoneId === z.id),
            },
          ]
        : [];
    }
    const targetZones =
      selectedZoneId === "all"
        ? data.zones
        : data.zones.filter((z) => z.id === selectedZoneId);
    return targetZones.map((z) => ({
      zoneId: z.id,
      zoneName: z.name,
      planWidth: z.planWidth ?? 1000,
      planHeight: z.planHeight ?? 580,
      tables: draftTables.filter((t) => t.zoneId === z.id),
      decor: draftDecor.filter((d) => d.zoneId === z.id),
    }));
  }, [isEditMode, data.zones, activeEditorZoneId, selectedZoneId, draftTables, draftDecor]);

  const activeSelectedTable = useMemo(() => {
    const firstTableId = selectedIds.find((id) => draftTables.some((t) => t.id === id));
    const targetId = firstTableId ?? selectedTableId;
    return (
      visibleDraftTables.find((t) => t.id === targetId) ??
      visibleDraftTables[0] ??
      null
    );
  }, [selectedIds, draftTables, selectedTableId, visibleDraftTables]);

  const activeSelectedDecor = useMemo(() => {
    if (selectedIds.length !== 1) return null;
    return draftDecor.find((d) => d.id === selectedIds[0]) ?? null;
  }, [selectedIds, draftDecor]);

  const singleSelectedItem = useMemo(() => {
    if (selectedIds.length !== 1) return null;
    const id = selectedIds[0]!;
    const t = draftTables.find((x) => x.id === id);
    if (t) return { kind: "table" as const, item: t };
    const d = draftDecor.find((x) => x.id === id);
    if (d) return { kind: "decor" as const, item: d };
    return null;
  }, [selectedIds, draftTables, draftDecor]);

  const selectedServerTable = useMemo(
    () =>
      activeSelectedTable
        ? data.tables.find((t) => t.id === activeSelectedTable.id) ?? null
        : null,
    [activeSelectedTable, data.tables],
  );

  const selectedStatus = activeSelectedTable
    ? occupancy?.tableStatuses[activeSelectedTable.id] ?? {
        status:
          activeSelectedTable.isActive &&
          (selectedServerTable?.zoneIsActive ?? true)
            ? ("free" as const)
            : ("inactive" as const),
        overlappingReservationCount: 0,
        block: null,
        reservation: null,
      }
    : null;

  const actorPerms = data.permissions.actorPermissions ?? [];
  const hasPerm = (code: string) => actorPerms.includes(code);
  const canOperateTablePlacement = Boolean(
    data.permissions.canReassign || data.permissions.canSeat,
  );
  const activeReservations = occupancy?.activeReservations ?? [];
  const freeOtherTables = data.tables.filter((t) => {
    if (!t.isActive || !t.zoneIsActive) return false;
    if (activeSelectedTable && t.id === activeSelectedTable.id) return false;
    const st = occupancy?.tableStatuses[t.id]?.status ?? "free";
    return st === "free";
  });

  async function handleAssignSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeSelectedTable || !selectedReservationToPlace) return;
    const resObj = activeReservations.find((r) => r.id === selectedReservationToPlace);
    if (!resObj) return;
    const ok = await onAssignToTable(resObj, activeSelectedTable.id, activeSelectedTable.label);
    if (ok) {
      setSelectedReservationToPlace("");
    }
  }

  async function handleReassignFromTable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedStatus?.reservation || !reassignTargetTableId) return;
    const targetTable = data.tables.find((t) => t.id === reassignTargetTableId);
    if (!targetTable) return;
    const ok = await onAssignToTable(
      selectedStatus.reservation,
      targetTable.id,
      targetTable.label,
    );
    if (ok) {
      setReassignTargetTableId("");
    }
  }

  async function handleInlineAddZoneSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onAddZone || !inlineZoneName.trim()) return;
    const ok = await onAddZone(inlineZoneName.trim());
    if (ok) {
      setInlineZoneName("");
      setShowInlineAddZone(false);
    }
  }

  function updateSingleTableDraft(patch: Partial<EditorTableDraft>) {
    if (!singleSelectedItem || singleSelectedItem.kind !== "table") return;
    const targetId = singleSelectedItem.item.id;
    setIsDirty(true);
    setDraftTables((prev) =>
      prev.map((t) => {
        if (t.id !== targetId) return t;
        const next = { ...t, ...patch };
        if (next.maxCapacity < next.minCapacity) {
          next.maxCapacity = next.minCapacity;
        }
        return next;
      }),
    );
  }

  function updateSingleDecorDraft(patch: Partial<EditorDecorDraft>) {
    if (!singleSelectedItem || singleSelectedItem.kind !== "decor") return;
    const targetId = singleSelectedItem.item.id;
    setIsDirty(true);
    setDraftDecor((prev) =>
      prev.map((d) => (d.id === targetId ? { ...d, ...patch } : d)),
    );
  }

  function changeSingleTableShape(nextShape: TableShapeKind) {
    if (!singleSelectedItem || singleSelectedItem.kind !== "table") return;
    pushUndoSnapshot();
    const cur = singleSelectedItem.item;
    let nextW = cur.width;
    let nextH = cur.height;
    if (nextShape === "round" || nextShape === "square") {
      const side = Math.max(76, Math.min(132, Math.round((cur.width + cur.height) / 2)));
      nextW = side;
      nextH = side;
    } else if (nextShape === "rectangle" && cur.width === cur.height) {
      nextW = Math.round(cur.height * 1.48);
    }
    updateSingleTableDraft({ shape: nextShape, width: nextW, height: nextH });
  }

  // Calcul de la grille CSS selon l'état replié des panneaux latéraux
  const editorGridClass = isEditMode
    ? leftLibraryCollapsed && rightInspectorCollapsed
      ? "grid-cols-1"
      : leftLibraryCollapsed
        ? "grid-cols-1 lg:grid-cols-[minmax(0,1fr)_296px]"
        : rightInspectorCollapsed
          ? "grid-cols-1 lg:grid-cols-[224px_minmax(0,1fr)]"
          : "grid-cols-1 lg:grid-cols-[216px_minmax(0,1fr)_288px] xl:grid-cols-[228px_minmax(0,1fr)_300px]"
    : rightInspectorCollapsed
      ? "grid-cols-1"
      : "grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px]";

  return (
    <div className="flex flex-col gap-4">
      {/* Barre supérieure : Bascule Mode Exploitation / Mode Édition (Pro & Premium) + Enregistrement */}
      {allow2D ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Mode du plan de salle"
            className="inline-flex flex-wrap items-center gap-1.5 rounded-full border border-[var(--ros-border)] bg-[var(--ros-bg)] p-1.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={!isEditMode}
              title="Basculer en mode Exploitation (suivi en temps réel)"
              onClick={() => setWorkspaceMode("exploitation")}
              className={`inline-flex min-h-[36px] items-center gap-2 rounded-full px-4 py-1.5 text-xs font-bold transition-colors ${
                !isEditMode
                  ? "bg-[var(--ros-action-primary-bg)] text-[var(--ros-action-primary-text)] shadow-xs"
                  : "text-[var(--ros-text-muted)] hover:text-[var(--ros-ink)]"
              }`}
            >
              <FloorEditorVectorIcon name="modeExploitation" size={14} />
              <span>Mode Exploitation</span>
            </button>
            {canEdit2D ? (
              <button
                type="button"
                role="tab"
                aria-selected={isEditMode}
                title="Basculer en mode Édition (aménagement 2D de la salle)"
                onClick={() => setWorkspaceMode("edition")}
                className={`inline-flex min-h-[36px] items-center gap-2 rounded-full px-4 py-1.5 text-xs font-bold transition-colors ${
                  isEditMode
                    ? "bg-[var(--ros-action-primary-bg)] text-[var(--ros-action-primary-text)] shadow-xs"
                    : "text-[var(--ros-text-muted)] hover:text-[var(--ros-ink)]"
                }`}
              >
                <FloorEditorVectorIcon name="modeEdition" size={14} />
                <span>Mode Édition (Aménagement 2D)</span>
              </button>
            ) : null}
          </div>

          {isEditMode ? (
            <div className="flex flex-wrap items-center gap-2.5">
              <StatusBadge variant={isDirty ? "pending" : "success"}>
                {isDirty ? "Modifications non enregistrées" : "Disposition synchronisée"}
              </StatusBadge>
              <ActionButton
                variant="accent"
                disabled={busy}
                title="Enregistrer la disposition 2D de la zone active"
                onClick={() => void handleSaveCurrentZone()}
              >
                <span className="inline-flex items-center gap-1.5">
                  <FloorEditorVectorIcon name="save" size={14} />
                  <span>Enregistrer la disposition</span>
                </span>
              </ActionButton>
            </div>
          ) : (
            <SegmentedTabs
              ariaLabel="Mode d'affichage de la salle"
              value={displayMode}
              onChange={(next) => {
                userToggledModeRef.current = true;
                setDisplayMode(next);
              }}
              options={[
                { value: "map", label: "Plan 2D" },
                { value: "list", label: "Vue liste (mobile)" },
              ]}
            />
          )}
        </div>
      ) : null}

      {/* Barre des zones + bouton + Ajouter une zone */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--ros-radius-card)] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {!isEditMode ? (
            <button
              type="button"
              title="Afficher simultanément toutes les zones du restaurant"
              onClick={() => onSelectZone("all")}
              className={`min-h-[36px] rounded-[10px] border px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                selectedZoneId === "all"
                  ? "border-[#181818] bg-[#181818] text-[var(--ros-brand-gold)]"
                  : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)] hover:bg-[var(--ros-bg)]"
              }`}
            >
              Toutes zones ({data.tables.length})
            </button>
          ) : null}
          {data.zones.map((z) => {
            const zTables = draftTables.filter((t) => t.zoneId === z.id);
            const zPlaces = zTables.reduce(
              (acc, t) => acc + (t.isActive ? t.maxCapacity : 0),
              0,
            );
            const isZoneSelected =
              (isEditMode ? activeEditorZoneId : selectedZoneId) === z.id;
            return (
              <button
                key={z.id}
                type="button"
                title={`Sélectionner la zone ${z.name} (${zTables.length} tables · ${zPlaces} places)`}
                onClick={() => onSelectZone(z.id)}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-[10px] border px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  isZoneSelected
                    ? "border-[#181818] bg-[#181818] text-[var(--ros-brand-gold)]"
                    : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)] hover:bg-[var(--ros-bg)]"
                }`}
              >
                <span>{z.name}</span>
                <span className="opacity-80">
                  ({zTables.length} tables · {zPlaces} pl.)
                </span>
              </button>
            );
          })}
        </div>

        {allow2D ? (
          data.permissions.canWriteZones && onAddZone ? (
            showInlineAddZone ? (
              <form onSubmit={handleInlineAddZoneSubmit} className="flex items-center gap-2">
                <input
                  type="text"
                  required
                  minLength={2}
                  value={inlineZoneName}
                  onChange={(e) => setInlineZoneName(e.target.value)}
                  placeholder="Nom de la nouvelle zone..."
                  aria-label="Nom de la nouvelle zone"
                  className="h-9 rounded-[9px] border border-[var(--ros-border)] bg-white px-3 text-xs text-[var(--ros-ink)]"
                />
                <ActionButton
                  type="submit"
                  variant="primary"
                  disabled={busy}
                  title="Valider la création de la nouvelle zone"
                >
                  Créer
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="secondary"
                  title="Annuler la création de la zone"
                  onClick={() => setShowInlineAddZone(false)}
                >
                  Annuler
                </ActionButton>
              </form>
            ) : (
              <button
                type="button"
                title="Créer une nouvelle zone de salle"
                onClick={() => setShowInlineAddZone(true)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[10px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3.5 py-1.5 text-xs font-semibold text-[var(--ros-ink)] hover:bg-[var(--ros-bg)]"
              >
                <FloorEditorVectorIcon name="plus" size={13} />
                <span>Ajouter une zone</span>
              </button>
            )
          ) : null
        ) : (
          <NeutralBadge>STARTER · Vue liste uniquement</NeutralBadge>
        )}
      </div>

      {/* Barre d'outils compacte sombre Obsidian en Mode Édition (sur une seule ligne lorsque la largeur le permet, icônes vectorielles et infobulles) */}
      {isEditMode ? (
        <div
          role="toolbar"
          aria-label="Barre d'outils de l'éditeur du plan de salle"
          className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-1.5 overflow-x-auto rounded-[14px] border border-white/10 bg-[#181819] px-2.5 py-2 text-[#E4E4E7] shadow-md"
        >
          <div className="flex flex-wrap xl:flex-nowrap items-center gap-1">
            <button
              type="button"
              onClick={handleUndo}
              disabled={undoStack.length === 0}
              title="Annuler la dernière action (Ctrl+Z)"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border border-white/10 bg-[#252527] px-2 py-1 text-xs font-semibold whitespace-nowrap hover:bg-[#323235] disabled:opacity-40"
            >
              <FloorEditorVectorIcon name="undo" size={13} />
              <span>Annuler</span>
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={redoStack.length === 0}
              title="Rétablir l'action annulée (Ctrl+Y)"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border border-white/10 bg-[#252527] px-2 py-1 text-xs font-semibold whitespace-nowrap hover:bg-[#323235] disabled:opacity-40"
            >
              <FloorEditorVectorIcon name="redo" size={13} />
              <span>Rétablir</span>
            </button>
            <button
              type="button"
              onClick={() => rotateSelectedBy(15)}
              disabled={selectedIds.length === 0}
              title="Pivoter la sélection de +15°"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border border-white/10 bg-[#252527] px-2 py-1 text-xs font-semibold whitespace-nowrap hover:bg-[#323235] disabled:opacity-40"
            >
              <FloorEditorVectorIcon name="rotate" size={13} />
              <span>Rotation</span>
            </button>
            <button
              type="button"
              onClick={duplicateSelected}
              disabled={selectedIds.length === 0}
              title="Dupliquer les éléments sélectionnés (Ctrl+D)"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border border-white/10 bg-[#252527] px-2 py-1 text-xs font-semibold whitespace-nowrap hover:bg-[#323235] disabled:opacity-40"
            >
              <FloorEditorVectorIcon name="duplicate" size={13} />
              <span>Dupliquer</span>
            </button>
            <button
              type="button"
              onClick={deleteSelected}
              disabled={selectedIds.length === 0}
              title="Supprimer ou désactiver la sélection (Suppr)"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border border-[#A9354C]/40 bg-[#A9354C]/20 px-2 py-1 text-xs font-semibold whitespace-nowrap text-[#FDA4AF] hover:bg-[#A9354C]/30 disabled:opacity-40"
            >
              <FloorEditorVectorIcon name="trash" size={13} />
              <span>Supprimer</span>
            </button>

            <span aria-hidden="true" className="mx-0.5 h-5 w-px shrink-0 bg-white/15" />

            <button
              type="button"
              onClick={() => alignSelected("left")}
              disabled={selectedIds.length < 2}
              title="Aligner les éléments sélectionnés sur le bord gauche"
              aria-label="Aligner à gauche"
              className="inline-flex min-h-[32px] min-w-[30px] shrink-0 items-center justify-center rounded-[8px] border border-white/10 bg-[#252527] px-2 py-1 text-xs font-semibold hover:bg-[#323235] disabled:opacity-40"
            >
              <FloorEditorVectorIcon name="alignLeft" size={14} />
            </button>
            <button
              type="button"
              onClick={() => alignSelected("centerX")}
              disabled={selectedIds.length < 2}
              title="Centrer horizontalement les éléments sélectionnés"
              aria-label="Centrer horizontalement"
              className="inline-flex min-h-[32px] min-w-[30px] shrink-0 items-center justify-center rounded-[8px] border border-white/10 bg-[#252527] px-2 py-1 text-xs font-semibold hover:bg-[#323235] disabled:opacity-40"
            >
              <FloorEditorVectorIcon name="alignCenterX" size={14} />
            </button>
            <button
              type="button"
              onClick={() => alignSelected("right")}
              disabled={selectedIds.length < 2}
              title="Aligner les éléments sélectionnés sur le bord droit"
              aria-label="Aligner à droite"
              className="inline-flex min-h-[32px] min-w-[30px] shrink-0 items-center justify-center rounded-[8px] border border-white/10 bg-[#252527] px-2 py-1 text-xs font-semibold hover:bg-[#323235] disabled:opacity-40"
            >
              <FloorEditorVectorIcon name="alignRight" size={14} />
            </button>
            <button
              type="button"
              onClick={() => alignSelected("distributeX")}
              disabled={selectedIds.length < 2}
              title="Répartir horizontalement les éléments sélectionnés"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border border-white/10 bg-[#252527] px-2 py-1 text-xs font-semibold whitespace-nowrap hover:bg-[#323235] disabled:opacity-40"
            >
              <FloorEditorVectorIcon name="distributeX" size={14} />
              <span>Distribuer</span>
            </button>

            <button
              type="button"
              onClick={() => setSnapToGrid((prev) => !prev)}
              title="Activer ou désactiver la grille magnétique (20 px)"
              className={`inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border px-2 py-1 text-xs font-semibold whitespace-nowrap ${
                snapToGrid
                  ? "border-[var(--ros-brand-accent)] bg-[#FF8604]/20 text-[var(--ros-brand-gold)]"
                  : "border-white/10 bg-[#252527] text-[#E4E4E7]"
              }`}
            >
              <FloorEditorVectorIcon name="grid" size={13} />
              <span>Grille {snapToGrid ? "ON" : "OFF"}</span>
            </button>

            <button
              type="button"
              onClick={() => setMultiSelectToggle((prev) => !prev)}
              title="Activer la sélection multiple au clic (sans touche Shift)"
              className={`inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border px-2 py-1 text-xs font-semibold whitespace-nowrap ${
                multiSelectToggle
                  ? "border-[var(--ros-brand-accent)] bg-[#FF8604]/20 text-[var(--ros-brand-gold)]"
                  : "border-white/10 bg-[#252527] text-[#E4E4E7]"
              }`}
            >
              <FloorEditorVectorIcon name="multiSelect" size={13} />
              <span>Multi</span>
            </button>
          </div>

          <div className="flex flex-wrap xl:flex-nowrap items-center gap-1">
            <button
              type="button"
              onClick={() => setLeftLibraryCollapsed((prev) => !prev)}
              title={
                leftLibraryCollapsed
                  ? "Afficher la bibliothèque d'éléments à gauche"
                  : "Masquer la bibliothèque d'éléments pour agrandir le plan"
              }
              aria-pressed={!leftLibraryCollapsed}
              className={`inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border px-2 py-1 text-[11px] font-semibold whitespace-nowrap transition-colors ${
                !leftLibraryCollapsed
                  ? "border-white/20 bg-[#2D2D30] text-white hover:bg-[#38383C]"
                  : "border-white/10 bg-[#202022] text-[#A1A1AA] hover:bg-[#2C2C2F] hover:text-white"
              }`}
            >
              <FloorEditorVectorIcon name="panelLeft" size={13} />
              <span>Bibliothèque</span>
            </button>
            <button
              type="button"
              onClick={() => setRightInspectorCollapsed((prev) => !prev)}
              title={
                rightInspectorCollapsed
                  ? "Afficher le panneau de propriétés à droite"
                  : "Masquer le panneau de propriétés pour agrandir le plan"
              }
              aria-pressed={!rightInspectorCollapsed}
              className={`inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border px-2 py-1 text-[11px] font-semibold whitespace-nowrap transition-colors ${
                !rightInspectorCollapsed
                  ? "border-white/20 bg-[#2D2D30] text-white hover:bg-[#38383C]"
                  : "border-white/10 bg-[#202022] text-[#A1A1AA] hover:bg-[#2C2C2F] hover:text-white"
              }`}
            >
              <FloorEditorVectorIcon name="panelRight" size={13} />
              <span>Propriétés</span>
            </button>

            <span aria-hidden="true" className="mx-0.5 h-5 w-px shrink-0 bg-white/15" />

            <button
              type="button"
              title="Ajuster et centrer automatiquement le plan de la zone"
              aria-label="Ajuster le cadrage du plan"
              onClick={() => handleAutoFitZone()}
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-[8px] border border-white/10 bg-[#252527] px-2 py-1 text-[11px] font-semibold whitespace-nowrap hover:bg-[#323235]"
            >
              <FloorEditorVectorIcon name="autoFit" size={13} />
              <span>Ajuster</span>
            </button>

            <button
              type="button"
              aria-label="Zoom arrière"
              title="Zoom arrière"
              onClick={() =>
                setZoom((prev) =>
                  Math.max(FLOORPLAN_ZOOM_MIN, Math.round((prev - 0.15) * 100) / 100),
                )
              }
              className="inline-flex min-h-[32px] min-w-[28px] shrink-0 items-center justify-center rounded-[8px] border border-white/10 bg-[#252527] px-1.5 text-xs font-bold hover:bg-[#323235]"
            >
              <FloorEditorVectorIcon name="zoomOut" size={13} />
            </button>
            <button
              type="button"
              title="Réinitialiser le zoom et le cadrage à 100 %"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              className="min-w-[46px] shrink-0 text-center text-xs font-bold whitespace-nowrap text-white"
            >
              {Math.round(zoom * 100)} %
            </button>
            <button
              type="button"
              aria-label="Zoom avant"
              title="Zoom avant"
              onClick={() =>
                setZoom((prev) =>
                  Math.min(FLOORPLAN_ZOOM_MAX, Math.round((prev + 0.15) * 100) / 100),
                )
              }
              className="inline-flex min-h-[32px] min-w-[28px] shrink-0 items-center justify-center rounded-[8px] border border-white/10 bg-[#252527] px-1.5 text-xs font-bold hover:bg-[#323235]"
            >
              <FloorEditorVectorIcon name="zoomIn" size={13} />
            </button>
          </div>
        </div>
      ) : null}

      {/* Grille principale : Bibliothèque (Édition) + Surface 2D / Liste + Panneau Propriétés / Exploitation */}
      <div className={`grid gap-4 items-start ${editorGridClass}`}>
        {/* Colonne Gauche : Bibliothèque d'éléments avec miniatures SVG (Mode Édition) */}
        {isEditMode && !leftLibraryCollapsed ? (
          <Card
            data-ros-static-card="true"
            aria-label="Bibliothèque d'éléments"
            className="ros-anim-slide-left flex flex-col gap-3.5 p-3.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-extrabold text-[var(--ros-ink)]">
                  Bibliothèque d&apos;éléments
                </h2>
                <p className="mt-0.5 text-[11px] leading-snug text-[var(--ros-text-muted)]">
                  Glissez un élément sur le plan ou cliquez pour l&apos;ajouter à la salle.
                </p>
              </div>
              <button
                type="button"
                title="Réduire la bibliothèque d'éléments"
                aria-label="Réduire la bibliothèque d'éléments"
                onClick={() => setLeftLibraryCollapsed(true)}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] text-[var(--ros-text-muted)] transition-colors hover:border-[var(--ros-brand-accent)] hover:text-[var(--ros-ink)]"
              >
                <FloorEditorVectorIcon name="panelLeft" size={13} />
              </button>
            </div>

            {(
              [
                { key: "tables", title: "Tables (réservables)" },
                { key: "architecture", title: "Architecture & ouvertures" },
                { key: "furniture", title: "Mobilier & décor" },
              ] as const
            ).map((section) => (
              <div key={section.key} className="flex flex-col gap-2">
                <p className="text-[11px] font-bold tracking-wide text-[var(--ros-ink)]">
                  {section.title}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {FLOOR_EDITOR_LIBRARY.filter((x) => x.category === section.key).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      draggable
                      title={`Ajouter ${item.label} au plan de la zone`}
                      onDragStart={(e) => handleLibraryDragStart(e, item)}
                      onClick={() => addLibraryItemAt(item)}
                      className="flex flex-col items-center justify-center gap-1.5 rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] p-2 text-center transition-all hover:border-[var(--ros-brand-accent)] hover:bg-[var(--ros-brand-cream)]"
                    >
                      <LibraryThumbnailSvg itemId={item.id} />
                      <span className="text-[11px] font-semibold leading-tight text-[var(--ros-ink)]">
                        {item.label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </Card>
        ) : null}

        {/* Colonne Centrale : Surface 2D Vectorielle SVG ou Vue Liste */}
        <Card data-ros-static-card="true" className="min-w-0 p-4">
          {effectiveDisplayMode === "map" ? (
            <div className="flex flex-col gap-4">
              {zoneGroupsForRender.map((group) => {
                const groupPlaces = group.tables.reduce(
                  (acc, t) => acc + (t.isActive ? t.maxCapacity : 0),
                  0,
                );
                const groupPlanWidth = group.planWidth || 1000;
                return (
                  <section
                    key={group.zoneId}
                    aria-label={`Plan 2D — ${group.zoneName}`}
                    className="flex flex-col gap-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-base font-extrabold text-[var(--ros-ink)]">
                          Zone : {group.zoneName}
                        </h2>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                          {isEditMode ? (
                            <>
                              <StatusBadge variant="info">
                                Tables : teinte neutre · Sélection : Ambre
                              </StatusBadge>
                              <NeutralBadge>
                                Grille {snapToGrid ? "20 px active" : "libre"}
                              </NeutralBadge>
                            </>
                          ) : (
                            <>
                              <StatusBadge variant="success">Libre</StatusBadge>
                              <StatusBadge variant="pending">En attente</StatusBadge>
                              <StatusBadge variant="danger">Occupée / Bloquée</StatusBadge>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <NeutralBadge>
                          {group.tables.length} tables · {groupPlaces} places
                        </NeutralBadge>
                        {!isEditMode ? (
                          <>
                            <button
                              type="button"
                              title="Ajuster et centrer automatiquement le cadrage du plan"
                              onClick={() => handleAutoFitZone(group.zoneId)}
                              className="inline-flex min-h-[30px] items-center gap-1.5 rounded-[8px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] px-2.5 py-1 text-xs font-semibold text-[var(--ros-ink)] transition-colors hover:border-[var(--ros-brand-accent)] hover:bg-[var(--ros-brand-cream)]"
                            >
                              <FloorEditorVectorIcon name="autoFit" size={13} />
                              <span>Ajuster</span>
                            </button>
                            <button
                              type="button"
                              title={
                                rightInspectorCollapsed
                                  ? "Afficher le panneau latéral de détail"
                                  : "Masquer le panneau latéral pour agrandir le plan"
                              }
                              aria-pressed={!rightInspectorCollapsed}
                              onClick={() => setRightInspectorCollapsed((prev) => !prev)}
                              className="inline-flex min-h-[30px] items-center gap-1.5 rounded-[8px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] px-2.5 py-1 text-xs font-semibold text-[var(--ros-ink)] transition-colors hover:border-[var(--ros-brand-accent)] hover:bg-[var(--ros-brand-cream)]"
                            >
                              <FloorEditorVectorIcon name="panelRight" size={13} />
                              <span>{rightInspectorCollapsed ? "Afficher détail" : "Plein plan"}</span>
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>

                    {group.tables.length === 0 && group.decor.length === 0 ? (
                      <EmptyState
                        title="Aucune table dans cette zone"
                        description={
                          isEditMode
                            ? "Glissez ou cliquez sur un élément de la bibliothèque à gauche pour aménager cette zone."
                            : "Passez en Mode Édition pour aménager les tables et le mobilier de cette zone."
                        }
                      />
                    ) : null}

                    <div
                      role="region"
                      tabIndex={0}
                      aria-label={`Plan de salle 2D — ${group.zoneName}`}
                      data-floorplan-zone={group.zoneName}
                      className="relative overflow-x-auto overflow-y-hidden rounded-[14px] border border-[var(--ros-border)] bg-[#F7F6F2]"
                      style={{
                        height: isEditMode
                          ? "580px"
                          : zoneGroupsForRender.length > 1
                            ? "480px"
                            : "540px",
                      }}
                    >
                      <svg
                        ref={group.zoneId === activeEditorZoneId ? svgRef : undefined}
                        viewBox={`0 0 ${groupPlanWidth} 580`}
                        className="h-full w-full select-none"
                        style={{ touchAction: "none" }}
                        onPointerDownCapture={(e) => {
                          if (e.pointerType === "touch") {
                            const ptSvg = clientToViewportSvgPoint(
                              e.currentTarget,
                              e.clientX,
                              e.clientY,
                            );
                            activeTouchPointersRef.current.set(e.pointerId, ptSvg);
                            if (activeTouchPointersRef.current.size === 2) {
                              dragStateRef.current = null;
                              setSnapGuides([]);
                              const pts = Array.from(activeTouchPointersRef.current.values());
                              const { distance, center } = computePinchDistanceAndCenter(
                                pts[0]!,
                                pts[1]!,
                              );
                              pinchStateRef.current = {
                                startDistance: distance,
                                startSvgCenter: center,
                                startZoom: zoom,
                                startPan: { ...pan },
                              };
                            }
                          }
                        }}
                        onPointerDown={(e) => {
                          if (e.pointerType === "touch" && activeTouchPointersRef.current.size >= 2) {
                            return;
                          }
                          const target = e.target as Element;
                          if (
                            target.tagName.toLowerCase() === "svg" ||
                            target.getAttribute("data-canvas-bg") === "true"
                          ) {
                            if (isEditMode && !e.shiftKey) {
                              setSelectedIds([]);
                            }
                            dragStateRef.current = {
                              kind: "pan",
                              startClientX: e.clientX,
                              startClientY: e.clientY,
                              startPanX: pan.x,
                              startPanY: pan.y,
                            };
                          }
                        }}
                        onPointerMove={handleCanvasPointerMove}
                        onPointerUp={handleCanvasPointerUp}
                        onPointerCancel={handleCanvasPointerUp}
                        onWheel={handleCanvasWheel}
                        onDragOver={(e) => {
                          if (!isEditMode) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "copy";
                        }}
                        onDrop={isEditMode ? handleCanvasDrop : undefined}
                      >
                        <defs>
                          <pattern
                            id={`ros-grid-minor-${group.zoneId}`}
                            width="20"
                            height="20"
                            patternUnits="userSpaceOnUse"
                          >
                            <circle cx="2" cy="2" r="0.95" fill="#D6D3CB" />
                          </pattern>
                          <pattern
                            id={`ros-grid-major-${group.zoneId}`}
                            width="100"
                            height="100"
                            patternUnits="userSpaceOnUse"
                          >
                            <rect
                              width="100"
                              height="100"
                              fill={`url(#ros-grid-minor-${group.zoneId})`}
                            />
                            <path
                              d="M 100 0 L 0 0 0 100"
                              fill="none"
                              stroke="#E4E1D8"
                              strokeWidth="1"
                            />
                          </pattern>
                          <filter
                            id="ros-floor-shadow"
                            x="-18%"
                            y="-18%"
                            width="136%"
                            height="136%"
                          >
                            <feDropShadow
                              dx="0"
                              dy="4"
                              stdDeviation="4.5"
                              floodColor="#111111"
                              floodOpacity="0.07"
                            />
                          </filter>
                        </defs>

                        <g
                          ref={
                            group.zoneId === activeEditorZoneId
                              ? transformGroupRef
                              : undefined
                          }
                          transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}
                        >
                          <rect
                            data-canvas-bg="true"
                            x={0}
                            y={0}
                            width={groupPlanWidth}
                            height={580}
                            fill={`url(#ros-grid-major-${group.zoneId})`}
                          />

                          {/* Calque 1 : Éléments architecturaux & mobilier/décor */}
                          {group.decor.map((el) => (
                            <SvgDecorElementNode
                              key={el.id}
                              element={el}
                              isSelected={isEditMode && selectedIds.includes(el.id)}
                              isEditMode={isEditMode}
                              onPointerDown={(e) => handleItemPointerDown(e, el.id, false)}
                            />
                          ))}

                          {/* Calque 2 : Guides d'alignement magnétiques */}
                          {isEditMode
                            ? snapGuides.map((gLine, idx) =>
                                gLine.type === "v" ? (
                                  <line
                                    key={`g-${idx}`}
                                    x1={gLine.pos}
                                    y1={0}
                                    x2={gLine.pos}
                                    y2={580}
                                    stroke="#FF8604"
                                    strokeWidth={1.5}
                                    strokeDasharray="6 4"
                                  />
                                ) : (
                                  <line
                                    key={`g-${idx}`}
                                    x1={0}
                                    y1={gLine.pos}
                                    x2={groupPlanWidth}
                                    y2={gLine.pos}
                                    stroke="#FF8604"
                                    strokeWidth={1.5}
                                    strokeDasharray="6 4"
                                  />
                                ),
                              )
                            : null}

                          {/* Calque 3 : Tables et chaises vue de dessus */}
                          {group.tables.map((t) => {
                            const st =
                              occupancy?.tableStatuses[t.id]?.status ??
                              (t.isActive ? "free" : "inactive");
                            const pill = statusPillInfo(st);
                            const resName =
                              occupancy?.tableStatuses[t.id]?.reservation?.customerName ??
                              null;
                            const isSelected = isEditMode
                              ? selectedIds.includes(t.id)
                              : activeSelectedTable?.id === t.id;

                            return (
                              <SvgTableElementNode
                                key={t.id}
                                table={t}
                                mode={isEditMode ? "edition" : "exploitation"}
                                status={st}
                                statusLabel={pill.label}
                                customerName={resName}
                                isSelected={isSelected}
                                onPointerDown={(e) => handleItemPointerDown(e, t.id, true)}
                                onSelect={() => {
                                  onSelectTable(t.id);
                                  if (!isEditMode) {
                                    setSelectedIds([t.id]);
                                  }
                                }}
                              />
                            );
                          })}

                          {/* Calque 4 : Cadre de sélection Ambre, poignées de redimensionnement et poignée de rotation */}
                          {isEditMode && singleSelectedItem && !singleSelectedItem.item.isLocked ? (
                            (() => {
                              const sel = singleSelectedItem.item;
                              if (sel.zoneId !== group.zoneId) return null;
                              const isTbl = singleSelectedItem.kind === "table";
                              const hw = sel.width / 2 + (isTbl ? 16 : 6);
                              const hh = sel.height / 2 + (isTbl ? 16 : 6);
                              return (
                                <g
                                  transform={`translate(${sel.posX}, ${sel.posY}) rotate(${sel.rotation || 0})`}
                                  data-selection-handles={sel.id}
                                >
                                  <rect
                                    x={-hw}
                                    y={-hh}
                                    width={hw * 2}
                                    height={hh * 2}
                                    rx={6}
                                    fill="none"
                                    stroke="#FF8604"
                                    strokeWidth={1.6}
                                    strokeDasharray="5 3"
                                    pointerEvents="none"
                                  />
                                  {/* Poignée circulaire Orange DJI' de rotation en haut à droite */}
                                  <line
                                    x1={hw}
                                    y1={-hh}
                                    x2={hw + 14}
                                    y2={-hh - 14}
                                    stroke="#FF8604"
                                    strokeWidth={1.8}
                                  />
                                  <g
                                    transform={`translate(${hw + 18}, ${-hh - 18})`}
                                    style={{ cursor: "grab" }}
                                    data-handle="rotate"
                                    onPointerDown={(e) => {
                                      e.stopPropagation();
                                      pushUndoSnapshot();
                                      dragStateRef.current = {
                                        kind: "rotate",
                                        id: sel.id,
                                        isTable: isTbl,
                                        centerX: sel.posX,
                                        centerY: sel.posY,
                                      };
                                    }}
                                  >
                                    <circle
                                      cx={0}
                                      cy={0}
                                      r={11}
                                      fill="#FF8604"
                                      stroke="#FFFFFF"
                                      strokeWidth={2}
                                    />
                                    <path
                                      d="M 4 -1.5 A 4.5 4.5 0 1 0 2.5 3.6 M 4 -5 L 4.5 -1 L 0.6 -1.5"
                                      fill="none"
                                      stroke="#FFFFFF"
                                      strokeWidth={1.7}
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  </g>

                                  {/* Poignées carrées de redimensionnement aux coins et milieux */}
                                  {(
                                    [
                                      { key: "nw", x: -hw, y: -hh },
                                      { key: "n", x: 0, y: -hh },
                                      { key: "sw", x: -hw, y: hh },
                                      { key: "s", x: 0, y: hh },
                                      { key: "se", x: hw, y: hh },
                                      { key: "e", x: hw, y: 0 },
                                      { key: "w", x: -hw, y: 0 },
                                    ] as const
                                  ).map((hPt) => (
                                    <rect
                                      key={hPt.key}
                                      data-handle={`resize-${hPt.key}`}
                                      x={hPt.x - 5}
                                      y={hPt.y - 5}
                                      width={10}
                                      height={10}
                                      rx={2}
                                      fill="#FFF6EB"
                                      stroke="#D96B00"
                                      strokeWidth={1.8}
                                      style={{ cursor: "nwse-resize" }}
                                      onPointerDown={(e) => {
                                        e.stopPropagation();
                                        pushUndoSnapshot();
                                        dragStateRef.current = {
                                          kind: "resize",
                                          id: sel.id,
                                          isTable: isTbl,
                                          handle: hPt.key,
                                          startPt: clientToSvgPoint(e.clientX, e.clientY),
                                          startW: sel.width,
                                          startH: sel.height,
                                        };
                                      }}
                                    />
                                  ))}
                                </g>
                              );
                            })()
                          ) : null}
                        </g>
                      </svg>
                    </div>
                  </section>
                );
              })}

              <div className="flex items-center gap-2 rounded-[10px] border border-[var(--ros-border-subtle)] bg-[var(--ros-surface-subtle)] px-3.5 py-2 text-xs text-[var(--ros-text-muted)]">
                <FloorEditorVectorIcon
                  name="sparkle"
                  size={15}
                  className="shrink-0 text-[var(--ros-brand-accent)]"
                />
                <span>
                  <strong>Astuce :</strong> Maintenez <strong>Shift</strong> pour une sélection
                  multiple, <strong>Alt</strong> pour dupliquer rapidement, et utilisez{" "}
                  <strong>Ajuster</strong>, <strong>− / +</strong> ou <strong>Ctrl + molette</strong>{" "}
                  pour cadrer et zoomer.
                </span>
              </div>
            </div>
          ) : (
            /* Vue Liste (Starter ou Mode Liste mobile Pro/Premium) */
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                    Occupation des tables (vue liste)
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                    {visibleDraftTables.length} table(s) ·{" "}
                    {visibleDraftTables.reduce(
                      (acc, t) => acc + (t.isActive ? t.maxCapacity : 0),
                      0,
                    )}{" "}
                    places actives
                  </p>
                </div>
                <NeutralBadge>{allow2D ? "Pro / Premium" : "Starter"}</NeutralBadge>
              </div>

              {visibleDraftTables.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="Aucune table dans cette zone"
                    description="Créez une table dans les réglages ou sélectionnez une autre zone."
                  />
                </div>
              ) : (
                <>
                  {/* Vue cartes mobile (< 640px) */}
                  <div
                    className="mt-4 flex flex-col gap-2.5 sm:hidden"
                    aria-label="Occupation des tables"
                  >
                    {visibleDraftTables.map((t) => {
                      const serverTbl = data.tables.find((x) => x.id === t.id);
                      const st =
                        occupancy?.tableStatuses[t.id]?.status ??
                        (t.isActive && (serverTbl?.zoneIsActive ?? true)
                          ? "free"
                          : "inactive");
                      const pill = statusPillInfo(st);
                      const resObj = occupancy?.tableStatuses[t.id]?.reservation ?? null;
                      const isSelected = activeSelectedTable?.id === t.id;
                      return (
                        <div
                          key={t.id}
                          className={`rounded-[var(--ros-radius-control)] border p-3 text-xs ${
                            isSelected
                              ? "border-[var(--ros-brand-primary)] bg-[var(--ros-neutral-badge-bg)]"
                              : "border-[var(--ros-border)] bg-[var(--ros-bg)]"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-semibold text-[var(--ros-ink)]">
                                {t.label}
                              </p>
                              <p className="text-[var(--ros-text-muted)]">
                                {serverTbl?.zoneName ?? ""} · {t.minCapacity}–{t.maxCapacity} places
                              </p>
                            </div>
                            <StatusBadge variant={pill.variant}>{pill.label}</StatusBadge>
                          </div>
                          {resObj ? (
                            <p className="mt-1.5 text-[var(--ros-ink)]">
                              {resObj.localStartTime} · {resObj.customerName} ({resObj.partySize}p)
                            </p>
                          ) : null}
                          <div className="mt-2.5">
                            <ActionButton
                              variant={isSelected ? "primary" : "secondary"}
                              onClick={() => onSelectTable(t.id)}
                              className="w-full"
                            >
                              {isSelected ? "Sélectionnée" : "Inspecter"}
                            </ActionButton>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Vue tableau desktop/tablette (>= 640px) */}
                  <div className="hidden sm:block">
                    <DataTable
                      ariaLabel="État opérationnel des tables en liste"
                      minWidthClass="min-w-[520px]"
                    >
                      <thead>
                        <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                          <th scope="col" className="py-2.5 pr-3">
                            Table
                          </th>
                          <th scope="col" className="py-2.5 pr-3">
                            Zone
                          </th>
                          <th scope="col" className="py-2.5 pr-3">
                            Places
                          </th>
                          <th scope="col" className="py-2.5 pr-3">
                            Occupation
                          </th>
                          <th scope="col" className="py-2.5 text-right">
                            Détail
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleDraftTables.map((t) => {
                          const serverTbl = data.tables.find((x) => x.id === t.id);
                          const st =
                            occupancy?.tableStatuses[t.id]?.status ??
                            (t.isActive && (serverTbl?.zoneIsActive ?? true)
                              ? "free"
                              : "inactive");
                          const pill = statusPillInfo(st);
                          const resObj = occupancy?.tableStatuses[t.id]?.reservation ?? null;
                          const isSelected = activeSelectedTable?.id === t.id;
                          return (
                            <tr
                              key={t.id}
                              className={`border-b border-[var(--ros-border)] last:border-b-0 ${
                                isSelected ? "bg-[var(--ros-bg)]" : ""
                              }`}
                            >
                              <td className="py-3 pr-3 font-semibold text-[var(--ros-ink)]">
                                {t.label}
                              </td>
                              <td className="py-3 pr-3 text-xs text-[var(--ros-text-muted)]">
                                {serverTbl?.zoneName ?? ""}
                              </td>
                              <td className="py-3 pr-3 text-xs text-[var(--ros-ink)]">
                                {t.minCapacity}–{t.maxCapacity}
                              </td>
                              <td className="py-3 pr-3">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <StatusBadge variant={pill.variant}>{pill.label}</StatusBadge>
                                  {resObj ? (
                                    <span className="text-xs text-[var(--ros-text-muted)]">
                                      {resObj.localStartTime} · {resObj.customerName} (
                                      {resObj.partySize}p)
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td className="py-3 text-right">
                                <ActionButton
                                  variant={isSelected ? "primary" : "secondary"}
                                  onClick={() => onSelectTable(t.id)}
                                >
                                  {isSelected ? "Sélectionnée" : "Inspecter"}
                                </ActionButton>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </DataTable>
                  </div>
                </>
              )}
            </>
          )}
        </Card>

        {/* Colonne Droite : Panneau de Propriétés Contextuel (Mode Édition) ou Détail Opérationnel (Exploitation) */}
        {!rightInspectorCollapsed ? (
          <div className="ros-anim-slide-right flex min-w-0 flex-col gap-4">
            <Card data-ros-static-card="true" className="flex flex-col gap-4">
              {isEditMode ? (
                /* --- PANNEAU CONTEXTUEL MODE ÉDITION --- */
                selectedIds.length > 1 ? (
                  <div className="ros-anim-panel-swap flex flex-col gap-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-base font-extrabold text-[var(--ros-ink)]">
                          Sélection multiple ({selectedIds.length})
                        </h3>
                        <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                          Déplacez, alignez ou distribuez l&apos;ensemble des éléments sélectionnés.
                        </p>
                      </div>
                      <button
                        type="button"
                        title="Réduire le panneau de propriétés"
                        aria-label="Réduire le panneau de propriétés"
                        onClick={() => setRightInspectorCollapsed(true)}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] text-[var(--ros-text-muted)] transition-colors hover:border-[var(--ros-brand-accent)] hover:text-[var(--ros-ink)]"
                      >
                        <FloorEditorVectorIcon name="panelRight" size={13} />
                      </button>
                    </div>

                    <div className="flex flex-col gap-2 border-t border-[var(--ros-border-subtle)] pt-3">
                      <p className="text-xs font-bold text-[var(--ros-brand-primary)]">
                        Alignement rapide
                      </p>
                      <div className="grid grid-cols-3 gap-2">
                        {(
                          [
                            { mode: "left", icon: "alignLeft" as const, label: "Gauche" },
                            { mode: "centerX", icon: "alignCenterX" as const, label: "Centre" },
                            { mode: "right", icon: "alignRight" as const, label: "Droite" },
                            { mode: "top", icon: "alignTop" as const, label: "Haut" },
                            { mode: "centerY", icon: "alignCenterY" as const, label: "Milieu" },
                            { mode: "bottom", icon: "alignBottom" as const, label: "Bas" },
                          ] as const
                        ).map((btn) => (
                          <button
                            key={btn.mode}
                            type="button"
                            title={`Aligner la sélection : ${btn.label}`}
                            onClick={() => alignSelected(btn.mode)}
                            className="flex flex-col items-center justify-center gap-1 rounded-[10px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] py-2 text-xs font-semibold text-[var(--ros-ink)] hover:border-[var(--ros-brand-accent)] hover:bg-[var(--ros-brand-cream)]"
                          >
                            <FloorEditorVectorIcon name={btn.icon} size={14} />
                            <span className="text-[11px]">{btn.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-col gap-2 border-t border-[var(--ros-border-subtle)] pt-3">
                      <p className="text-xs font-bold text-[var(--ros-brand-primary)]">
                        Répartition
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          title="Répartir équitablement l'espacement horizontal"
                          onClick={() => alignSelected("distributeX")}
                          className="flex items-center justify-center gap-1.5 rounded-[10px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] px-2.5 py-2 text-[11px] font-semibold text-[var(--ros-ink)] hover:border-[var(--ros-brand-accent)]"
                        >
                          <FloorEditorVectorIcon name="distributeX" size={14} />
                          <span>Répartir horiz.</span>
                        </button>
                        <button
                          type="button"
                          title="Répartir équitablement l'espacement vertical"
                          onClick={() => alignSelected("distributeY")}
                          className="flex items-center justify-center gap-1.5 rounded-[10px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] px-2.5 py-2 text-[11px] font-semibold text-[var(--ros-ink)] hover:border-[var(--ros-brand-accent)]"
                        >
                          <FloorEditorVectorIcon name="distributeY" size={14} />
                          <span>Répartir vert.</span>
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2 border-t border-[var(--ros-border-subtle)] pt-3">
                      <p className="text-xs font-bold text-[var(--ros-brand-primary)]">
                        Actions sur la sélection
                      </p>
                      <ActionButton
                        variant="secondary"
                        title="Dupliquer l'ensemble des éléments sélectionnés"
                        onClick={duplicateSelected}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <FloorEditorVectorIcon name="duplicate" size={14} />
                          <span>Dupliquer la sélection</span>
                        </span>
                      </ActionButton>
                      <ActionButton
                        variant="secondary"
                        title="Verrouiller ou déverrouiller la position des éléments sélectionnés"
                        onClick={toggleLockSelected}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <FloorEditorVectorIcon name="lock" size={14} />
                          <span>Verrouiller / Déverrouiller la position</span>
                        </span>
                      </ActionButton>
                      <ActionButton
                        variant="secondary"
                        title="Regrouper visuellement les éléments sélectionnés"
                        onClick={groupSelected}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <FloorEditorVectorIcon name="group" size={14} />
                          <span>Grouper la sélection</span>
                        </span>
                      </ActionButton>
                      <ActionButton
                        variant="danger"
                        title="Supprimer ou désactiver les éléments sélectionnés"
                        onClick={deleteSelected}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <FloorEditorVectorIcon name="trash" size={14} />
                          <span>Supprimer / Désactiver</span>
                        </span>
                      </ActionButton>
                    </div>

                    <div className="rounded-[11px] border border-[var(--ros-pending-border)] bg-[var(--ros-pending-bg)] p-3 text-xs text-[var(--ros-pending)]">
                      <strong className="inline-flex items-center gap-1.5">
                        <FloorEditorVectorIcon name="info" size={13} />
                        <span>{selectedIds.length} éléments sélectionnés</span>
                      </strong>
                      <p className="mt-0.5 text-[11px]">
                        {[
                          ...draftTables
                            .filter((t) => selectedIds.includes(t.id))
                            .map((t) => t.label),
                          ...draftDecor
                            .filter((d) => selectedIds.includes(d.id))
                            .map((d) => d.label),
                        ].join(", ")}
                      </p>
                    </div>
                  </div>
                ) : singleSelectedItem?.kind === "table" ? (
                  <div
                    key={singleSelectedItem.item.id}
                    className="ros-anim-panel-swap flex flex-col gap-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[10px] font-bold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                          Propriétés de la table
                        </p>
                        <h3 className="text-base font-extrabold text-[var(--ros-ink)]">
                          Table {singleSelectedItem.item.label}
                        </h3>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <NeutralBadge>
                          {singleSelectedItem.item.maxCapacity} chaises
                        </NeutralBadge>
                        <button
                          type="button"
                          title="Réduire le panneau de propriétés"
                          aria-label="Réduire le panneau de propriétés"
                          onClick={() => setRightInspectorCollapsed(true)}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] text-[var(--ros-text-muted)] transition-colors hover:border-[var(--ros-brand-accent)] hover:text-[var(--ros-ink)]"
                        >
                          <FloorEditorVectorIcon name="panelRight" size={13} />
                        </button>
                      </div>
                    </div>

                    <div className="rounded-[10px] border border-dashed border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2 text-[11px] text-[var(--ros-text-muted)]">
                      {singleSelectedItem.item.isNew ? (
                        <span>Nouvelle table prête à être enregistrée dans cette zone.</span>
                      ) : (
                        <span>
                          <strong>UUID préservé :</strong> les réservations et historiques liés à{" "}
                          <strong>{singleSelectedItem.item.label}</strong> restent intacts.
                        </span>
                      )}
                    </div>

                    <div className="flex flex-col gap-2.5 border-t border-[var(--ros-border-subtle)] pt-3">
                      <p className="text-[11px] font-bold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                        1. Capacité réelle &amp; Métier
                      </p>
                      <div className="grid grid-cols-2 gap-2.5">
                        <FieldInput
                          id="editor-table-label"
                          label="Libellé"
                          value={singleSelectedItem.item.label}
                          onChange={(e) =>
                            updateSingleTableDraft({ label: e.target.value })
                          }
                        />
                        <FieldSelect
                          id="editor-table-active"
                          label="Statut"
                          value={singleSelectedItem.item.isActive ? "true" : "false"}
                          onChange={(e) =>
                            updateSingleTableDraft({
                              isActive: e.target.value === "true",
                            })
                          }
                        >
                          <option value="true">Active</option>
                          <option value="false">Inactive</option>
                        </FieldSelect>
                      </div>
                      <div className="grid grid-cols-2 gap-2.5">
                        <FieldInput
                          id="editor-table-min"
                          label="Capacité min."
                          type="number"
                          min={1}
                          max={100}
                          value={String(singleSelectedItem.item.minCapacity)}
                          onChange={(e) =>
                            updateSingleTableDraft({
                              minCapacity: Math.max(1, Math.min(100, Number(e.target.value) || 1)),
                            })
                          }
                        />
                        <FieldInput
                          id="editor-table-max"
                          label="Capacité max. (chaises)"
                          type="number"
                          min={1}
                          max={100}
                          value={String(singleSelectedItem.item.maxCapacity)}
                          onChange={(e) =>
                            updateSingleTableDraft({
                              maxCapacity: Math.max(
                                singleSelectedItem.item.minCapacity,
                                Math.min(100, Number(e.target.value) || 2),
                              ),
                            })
                          }
                        />
                      </div>
                    </div>

                    <div className="flex flex-col gap-2.5 border-t border-[var(--ros-border-subtle)] pt-3">
                      <p className="text-[11px] font-bold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                        2. Forme &amp; Dimensions 2D (Graphique)
                      </p>
                      <div
                        role="group"
                        aria-label="Forme de la table"
                        className="grid grid-cols-3 gap-1.5"
                      >
                        {(
                          [
                            { shape: "square", icon: "shapeSquare" as const, label: "Carrée" },
                            { shape: "round", icon: "shapeRound" as const, label: "Ronde" },
                            { shape: "rectangle", icon: "shapeRect" as const, label: "Rectangle" },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.shape}
                            type="button"
                            title={`Appliquer la forme ${opt.label.toLowerCase()}`}
                            onClick={() => changeSingleTableShape(opt.shape)}
                            className={`inline-flex items-center justify-center gap-1.5 rounded-[9px] border px-2 py-2 text-[11px] font-semibold transition-colors ${
                              singleSelectedItem.item.shape === opt.shape
                                ? "border-[var(--ros-brand-primary)] bg-[var(--ros-brand-cream)] text-[var(--ros-brand-primary)]"
                                : "border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] text-[var(--ros-ink)]"
                            }`}
                          >
                            <FloorEditorVectorIcon name={opt.icon} size={13} />
                            <span>{opt.label}</span>
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <FieldInput
                          id="editor-table-x"
                          label="Position X (px)"
                          type="number"
                          min={0}
                          max={5000}
                          value={String(Math.round(singleSelectedItem.item.posX))}
                          onChange={(e) =>
                            updateSingleTableDraft({ posX: Number(e.target.value) || 0 })
                          }
                        />
                        <FieldInput
                          id="editor-table-y"
                          label="Position Y (px)"
                          type="number"
                          min={0}
                          max={5000}
                          value={String(Math.round(singleSelectedItem.item.posY))}
                          onChange={(e) =>
                            updateSingleTableDraft({ posY: Number(e.target.value) || 0 })
                          }
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <FieldInput
                          id="editor-table-w"
                          label="Largeur (px)"
                          type="number"
                          min={48}
                          max={420}
                          value={String(Math.round(singleSelectedItem.item.width))}
                          onChange={(e) => {
                            const w = Math.max(48, Number(e.target.value) || 80);
                            updateSingleTableDraft(
                              singleSelectedItem.item.shape === "round" ||
                                singleSelectedItem.item.shape === "square"
                                ? { width: w, height: w }
                                : { width: w },
                            );
                          }}
                        />
                        <FieldInput
                          id="editor-table-h"
                          label="Hauteur (px)"
                          type="number"
                          min={48}
                          max={420}
                          value={String(Math.round(singleSelectedItem.item.height))}
                          onChange={(e) => {
                            const h = Math.max(48, Number(e.target.value) || 80);
                            updateSingleTableDraft(
                              singleSelectedItem.item.shape === "round" ||
                                singleSelectedItem.item.shape === "square"
                                ? { width: h, height: h }
                                : { height: h },
                            );
                          }}
                        />
                      </div>

                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor="editor-table-rot"
                          className="text-xs font-semibold text-[var(--ros-ink)]"
                        >
                          Rotation : {singleSelectedItem.item.rotation || 0}°
                        </label>
                        <input
                          id="editor-table-rot"
                          type="range"
                          min={-180}
                          max={180}
                          step={15}
                          value={singleSelectedItem.item.rotation || 0}
                          onChange={(e) =>
                            updateSingleTableDraft({ rotation: Number(e.target.value) || 0 })
                          }
                        />
                      </div>
                    </div>

                    <div className="flex flex-col gap-2 border-t border-[var(--ros-border-subtle)] pt-3">
                      <ActionButton
                        variant="secondary"
                        title={
                          singleSelectedItem.item.isLocked
                            ? "Déverrouiller la table pour permettre son déplacement"
                            : "Verrouiller la position de la table sur le plan"
                        }
                        onClick={toggleLockSelected}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <FloorEditorVectorIcon
                            name={singleSelectedItem.item.isLocked ? "unlock" : "lock"}
                            size={14}
                          />
                          <span>
                            {singleSelectedItem.item.isLocked
                              ? "Déverrouiller la position"
                              : "Verrouiller la position"}
                          </span>
                        </span>
                      </ActionButton>
                      <div className="grid grid-cols-2 gap-2">
                        <ActionButton
                          variant="secondary"
                          title="Dupliquer cette table (Ctrl+D)"
                          onClick={duplicateSelected}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <FloorEditorVectorIcon name="duplicate" size={14} />
                            <span>Dupliquer</span>
                          </span>
                        </ActionButton>
                        <ActionButton
                          variant="danger"
                          title="Supprimer ou désactiver cette table (Suppr)"
                          onClick={deleteSelected}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <FloorEditorVectorIcon name="trash" size={14} />
                            <span>Supprimer</span>
                          </span>
                        </ActionButton>
                      </div>
                    </div>
                  </div>
                ) : activeSelectedDecor ? (
                  <div
                    key={activeSelectedDecor.id}
                    className="ros-anim-panel-swap flex flex-col gap-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[10px] font-bold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                          Élément d&apos;aménagement
                        </p>
                        <h3 className="text-base font-extrabold text-[var(--ros-ink)]">
                          {activeSelectedDecor.label}
                        </h3>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <NeutralBadge>Décor 2D</NeutralBadge>
                        <button
                          type="button"
                          title="Réduire le panneau de propriétés"
                          aria-label="Réduire le panneau de propriétés"
                          onClick={() => setRightInspectorCollapsed(true)}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] text-[var(--ros-text-muted)] transition-colors hover:border-[var(--ros-brand-accent)] hover:text-[var(--ros-ink)]"
                        >
                          <FloorEditorVectorIcon name="panelRight" size={13} />
                        </button>
                      </div>
                    </div>

                    <FieldInput
                      id="editor-decor-label"
                      label="Libellé"
                      value={activeSelectedDecor.label}
                      onChange={(e) => updateSingleDecorDraft({ label: e.target.value })}
                    />

                    <div className="grid grid-cols-2 gap-2.5">
                      <FieldInput
                        id="editor-decor-x"
                        label="Position X (px)"
                        type="number"
                        value={String(Math.round(activeSelectedDecor.posX))}
                        onChange={(e) =>
                          updateSingleDecorDraft({ posX: Number(e.target.value) || 0 })
                        }
                      />
                      <FieldInput
                        id="editor-decor-y"
                        label="Position Y (px)"
                        type="number"
                        value={String(Math.round(activeSelectedDecor.posY))}
                        onChange={(e) =>
                          updateSingleDecorDraft({ posY: Number(e.target.value) || 0 })
                        }
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <FieldInput
                        id="editor-decor-w"
                        label="Largeur (px)"
                        type="number"
                        min={10}
                        max={900}
                        value={String(Math.round(activeSelectedDecor.width))}
                        onChange={(e) =>
                          updateSingleDecorDraft({
                            width: Math.max(10, Number(e.target.value) || 20),
                          })
                        }
                      />
                      <FieldInput
                        id="editor-decor-h"
                        label="Hauteur (px)"
                        type="number"
                        min={10}
                        max={400}
                        value={String(Math.round(activeSelectedDecor.height))}
                        onChange={(e) =>
                          updateSingleDecorDraft({
                            height: Math.max(10, Number(e.target.value) || 14),
                          })
                        }
                      />
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor="editor-decor-rot"
                        className="text-xs font-semibold text-[var(--ros-ink)]"
                      >
                        Orientation : {activeSelectedDecor.rotation || 0}°
                      </label>
                      <input
                        id="editor-decor-rot"
                        type="range"
                        min={-180}
                        max={180}
                        step={15}
                        value={activeSelectedDecor.rotation || 0}
                        onChange={(e) =>
                          updateSingleDecorDraft({ rotation: Number(e.target.value) || 0 })
                        }
                      />
                    </div>

                    <div className="flex flex-col gap-2 border-t border-[var(--ros-border-subtle)] pt-3">
                      <ActionButton
                        variant="secondary"
                        title={
                          activeSelectedDecor.isLocked
                            ? "Déverrouiller l'élément pour permettre son déplacement"
                            : "Verrouiller la position de l'élément sur le plan"
                        }
                        onClick={toggleLockSelected}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <FloorEditorVectorIcon
                            name={activeSelectedDecor.isLocked ? "unlock" : "lock"}
                            size={14}
                          />
                          <span>
                            {activeSelectedDecor.isLocked
                              ? "Déverrouiller la position"
                              : "Verrouiller la position"}
                          </span>
                        </span>
                      </ActionButton>
                      <div className="grid grid-cols-2 gap-2">
                        <ActionButton
                          variant="secondary"
                          title="Dupliquer cet élément (Ctrl+D)"
                          onClick={duplicateSelected}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <FloorEditorVectorIcon name="duplicate" size={14} />
                            <span>Dupliquer</span>
                          </span>
                        </ActionButton>
                        <ActionButton
                          variant="danger"
                          title="Supprimer cet élément (Suppr)"
                          onClick={deleteSelected}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <FloorEditorVectorIcon name="trash" size={14} />
                            <span>Supprimer</span>
                          </span>
                        </ActionButton>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[11px] font-bold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                        Propriétés
                      </p>
                      <button
                        type="button"
                        title="Réduire le panneau de propriétés"
                        aria-label="Réduire le panneau de propriétés"
                        onClick={() => setRightInspectorCollapsed(true)}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] text-[var(--ros-text-muted)] transition-colors hover:border-[var(--ros-brand-accent)] hover:text-[var(--ros-ink)]"
                      >
                        <FloorEditorVectorIcon name="panelRight" size={13} />
                      </button>
                    </div>
                    <EmptyState
                      title="Aucun élément sélectionné"
                      description="Cliquez sur une table ou un élément d'aménagement (ou maintenez Shift pour une sélection multiple)."
                    />
                  </div>
                )
              ) : /* --- PANNEAU LATÉRAL MODE EXPLOITATION --- */
              activeSelectedTable && selectedStatus ? (
                <div
                  key={activeSelectedTable.id}
                  className="ros-anim-panel-swap flex flex-col gap-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-base font-semibold text-[var(--ros-ink)]">
                        Table {activeSelectedTable.label}
                      </h3>
                      <p className="text-xs text-[var(--ros-text-muted)]">
                        {activeSelectedTable.minCapacity}–{activeSelectedTable.maxCapacity} places ·{" "}
                        {selectedServerTable?.zoneName ?? ""}
                        {allow2D
                          ? ` · ${formatSavedTableCoordinates(activeSelectedTable.posX, activeSelectedTable.posY)}`
                          : ""}
                      </p>
                    </div>
                    <StatusBadge variant={statusPillInfo(selectedStatus.status).variant}>
                      {statusPillInfo(selectedStatus.status).label}
                    </StatusBadge>
                  </div>

                  {selectedStatus.block ? (
                    <AlertBanner variant="danger" title="Bloc d'occupation actif">
                      {selectedStatus.block.reason}
                    </AlertBanner>
                  ) : null}

                  {selectedStatus.reservation ? (
                    <div className="flex flex-col gap-3">
                      <dl className="divide-y divide-[var(--ros-border)] text-xs">
                        <div className="flex justify-between py-2">
                          <dt className="text-[var(--ros-text-muted)]">Réservation</dt>
                          <dd className="font-mono font-semibold text-[var(--ros-ink)]">
                            {selectedStatus.reservation.publicReference}
                          </dd>
                        </div>
                        <div className="flex justify-between py-2">
                          <dt className="text-[var(--ros-text-muted)]">Client</dt>
                          <dd className="font-semibold text-[var(--ros-ink)]">
                            {selectedStatus.reservation.customerName}
                          </dd>
                        </div>
                        <div className="flex justify-between py-2">
                          <dt className="text-[var(--ros-text-muted)]">Couverts</dt>
                          <dd className="font-semibold text-[var(--ros-ink)]">
                            {selectedStatus.reservation.partySize}
                          </dd>
                        </div>
                        <div className="flex justify-between py-2">
                          <dt className="text-[var(--ros-text-muted)]">Horaire</dt>
                          <dd className="font-semibold text-[var(--ros-ink)]">
                            {selectedStatus.reservation.localStartTime} →{" "}
                            {selectedStatus.reservation.localEndTime}
                          </dd>
                        </div>
                        <div className="flex justify-between py-2">
                          <dt className="text-[var(--ros-text-muted)]">Statut</dt>
                          <dd>
                            <StatusBadge
                              variant={reservationStateVariant(
                                selectedStatus.reservation.state,
                              )}
                            >
                              {reservationStateLabel(selectedStatus.reservation.state)}
                            </StatusBadge>
                          </dd>
                        </div>
                      </dl>

                      <div className="flex flex-wrap gap-2">
                        {selectedStatus.reservation.state === "pending" &&
                        hasPerm("reservation:confirm") ? (
                          <ActionButton
                            variant="primary"
                            disabled={busy}
                            onClick={() =>
                              void onTransition(selectedStatus.reservation!, "confirm")
                            }
                          >
                            Confirmer
                          </ActionButton>
                        ) : null}
                        {selectedStatus.reservation.state === "pending" &&
                        hasPerm("reservation:reject") ? (
                          <ActionButton
                            variant="danger"
                            disabled={busy}
                            onClick={() =>
                              void onTransition(selectedStatus.reservation!, "reject")
                            }
                          >
                            Refuser
                          </ActionButton>
                        ) : null}
                        {selectedStatus.reservation.state === "confirmed" &&
                        hasPerm("reservation:checkin") ? (
                          <ActionButton
                            variant="primary"
                            disabled={busy}
                            onClick={() =>
                              void onTransition(selectedStatus.reservation!, "check-in")
                            }
                          >
                            Arrivée
                          </ActionButton>
                        ) : null}
                        {selectedStatus.reservation.state === "checked_in" &&
                        hasPerm("reservation:seat") ? (
                          <ActionButton
                            variant="primary"
                            disabled={busy}
                            onClick={() =>
                              void onTransition(selectedStatus.reservation!, "seat")
                            }
                          >
                            Placer
                          </ActionButton>
                        ) : null}
                        {selectedStatus.reservation.state === "seated" &&
                        hasPerm("reservation:complete") ? (
                          <ActionButton
                            variant="secondary"
                            disabled={busy}
                            onClick={() =>
                              void onTransition(selectedStatus.reservation!, "complete")
                            }
                          >
                            Clôturer
                          </ActionButton>
                        ) : null}
                      </div>

                      {hasPerm("reservation:reassign") && freeOtherTables.length > 0 ? (
                        <form
                          onSubmit={handleReassignFromTable}
                          className="flex flex-col gap-2 border-t border-[var(--ros-border)] pt-3"
                        >
                          <FieldSelect
                            id="floor-reassign-target"
                            label="Déplacer vers une autre table libre"
                            labelSize="xs"
                            value={reassignTargetTableId}
                            onChange={(e) => setReassignTargetTableId(e.target.value)}
                          >
                            <option value="">Choisir une table...</option>
                            {freeOtherTables.map((ft) => (
                              <option key={ft.id} value={ft.id}>
                                {ft.label} · {ft.zoneName} ({ft.minCapacity}–{ft.maxCapacity} pl.)
                              </option>
                            ))}
                          </FieldSelect>
                          <ActionButton
                            type="submit"
                            variant="secondary"
                            disabled={busy || !reassignTargetTableId}
                          >
                            Réaffecter (contrôle serveur)
                          </ActionButton>
                        </form>
                      ) : null}

                      <div className="flex flex-wrap gap-2 border-t border-[var(--ros-border)] pt-3">
                        <Link
                          href={`/app/reservations?reservationId=${selectedStatus.reservation.id}`}
                          className={getActionButtonClassName("secondary", "flex-1")}
                        >
                          Consulter la fiche
                        </Link>
                        <Link
                          href="/app/calendrier"
                          className={getActionButtonClassName("secondary", "flex-1")}
                        >
                          Calendrier
                        </Link>
                      </div>
                    </div>
                  ) : selectedStatus.status === "free" ? (
                    <div className="flex flex-col gap-3">
                      <p className="text-xs text-[var(--ros-text-muted)]">
                        Table libre sur la fenêtre sélectionnée.
                      </p>
                      {canOperateTablePlacement && activeReservations.length > 0 ? (
                        <form onSubmit={handleAssignSubmit} className="flex flex-col gap-2">
                          <FieldSelect
                            id="floor-place-reservation"
                            label="Placer ou réaffecter une réservation ici"
                            labelSize="xs"
                            value={selectedReservationToPlace}
                            onChange={(e) => setSelectedReservationToPlace(e.target.value)}
                          >
                            <option value="">Sélectionner une réservation active...</option>
                            {activeReservations.map((resItem) => (
                              <option key={resItem.id} value={resItem.id}>
                                {resItem.localStartTime} · {resItem.customerName} (
                                {resItem.partySize}p ·{" "}
                                {resItem.tableLabels.join("+") || "sans table"})
                              </option>
                            ))}
                          </FieldSelect>
                          <ActionButton
                            type="submit"
                            variant="primary"
                            disabled={busy || !selectedReservationToPlace}
                          >
                            Affecter sur {activeSelectedTable.label}
                          </ActionButton>
                        </form>
                      ) : (
                        <Link
                          href="/app/reservations"
                          className={getActionButtonClassName("secondary")}
                        >
                          Ouvrir les réservations
                        </Link>
                      )}
                    </div>
                  ) : !data.permissions.canReadReservations &&
                    (selectedStatus.status === "occupied" ||
                      selectedStatus.status === "pending") ? (
                    <p className="text-xs text-[var(--ros-text-muted)]">
                      Table réservée sur ce créneau. Les coordonnées client sont masquées faute de
                      permission <code className="font-mono">reservation:read</code>.
                    </p>
                  ) : null}
                </div>
              ) : (
                <EmptyState
                  title="Aucune table sélectionnée"
                  description="Cliquez sur une table du plan ou de la liste pour consulter son occupation."
                />
              )}
            </Card>

            {!isEditMode ? (
              <AlertBanner variant="pending" title="Attribution sécurisée des tables">
                Chaque placement vérifie automatiquement le nombre de places et empêche toute double
                réservation sur la même table.
              </AlertBanner>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
