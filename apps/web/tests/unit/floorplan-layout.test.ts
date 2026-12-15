import { describe, expect, it } from "vitest";
import { saveZoneFloorLayoutBodySchema } from "@ros/contracts";
import {
  FLOORPLAN_ZOOM_MAX,
  FLOORPLAN_ZOOM_MIN,
  computeFloorPlanLayout,
  computePinchDistanceAndCenter,
  computePinchZoomTransform,
  detectFloorPlanCoordinateMode,
  formatSavedTableCoordinates,
} from "../../src/components/l06/floorplan-layout";
import {
  FLOOR_EDITOR_LIBRARY,
  buildInitialZoneTableDrafts,
  computeChairsAroundTable,
  computeZoneAutoFitTransform,
} from "../../src/components/l06/floorplan-svg-geometry";

describe("Plan de salle 2D — projection responsive des coordonnées (FIX-01)", () => {
  it("sépare distinctement les tables enregistrées en coordonnées API 0..5000 (x=100, 250, 450)", () => {
    const tables = [
      { id: "t1", posX: 100, posY: 100 },
      { id: "t2", posX: 250, posY: 100 },
      { id: "t3", posX: 450, posY: 100 },
      { id: "t4", posX: 100, posY: 270 },
      { id: "t5", posX: 250, posY: 270 },
    ];

    const layout = computeFloorPlanLayout(tables);
    expect(layout.mode).toBe("canvas_units");

    const p1 = layout.placementsById.t1!;
    const p2 = layout.placementsById.t2!;
    const p3 = layout.placementsById.t3!;
    const p4 = layout.placementsById.t4!;

    // Ordre géométrique strictement préservé sans empilement à droite
    expect(p1.leftPercent).toBeLessThan(p2.leftPercent);
    expect(p2.leftPercent).toBeLessThan(p3.leftPercent);
    expect(p2.leftPercent - p1.leftPercent).toBeGreaterThanOrEqual(20);
    expect(p3.leftPercent - p2.leftPercent).toBeGreaterThanOrEqual(25);

    // Deuxième rangée distincte verticalement sans rognage bas
    expect(p1.topPercent).toBeLessThan(p4.topPercent);
    expect(p4.topPercent - p1.topPercent).toBeGreaterThanOrEqual(30);

    for (const placement of Object.values(layout.placementsById)) {
      expect(placement.leftPercent).toBeGreaterThanOrEqual(3);
      expect(placement.leftPercent).toBeLessThanOrEqual(72);
      expect(placement.topPercent).toBeGreaterThanOrEqual(8);
      expect(placement.topPercent).toBeLessThanOrEqual(66);
      expect(placement.isAutoPlaced).toBe(false);
    }
  });

  it("gère les coordonnées limites du contrat API (0 et 5000) sans rognage de bord", () => {
    const layout = computeFloorPlanLayout([
      { id: "origin", posX: 0, posY: 0 },
      { id: "mid", posX: 2500, posY: 2500 },
      { id: "max", posX: 5000, posY: 5000 },
    ]);

    expect(layout.mode).toBe("canvas_units");
    expect(layout.placementsById.origin!.leftPercent).toBeGreaterThanOrEqual(3);
    expect(layout.placementsById.origin!.topPercent).toBeGreaterThanOrEqual(8);
    expect(layout.placementsById.max!.leftPercent).toBeLessThanOrEqual(72);
    expect(layout.placementsById.max!.topPercent).toBeLessThanOrEqual(66);
    expect(layout.placementsById.mid!.leftPercent).toBeGreaterThan(
      layout.placementsById.origin!.leftPercent,
    );
    expect(layout.placementsById.mid!.leftPercent).toBeLessThan(
      layout.placementsById.max!.leftPercent,
    );
  });

  it("préserve les anciennes coordonnées normalisées (0..95) enregistrées avant stabilisation", () => {
    const tables = [
      { id: "a", posX: 12, posY: 20 },
      { id: "b", posX: 60, posY: 70 },
    ];
    expect(detectFloorPlanCoordinateMode(tables)).toBe("percent_legacy");

    const layout = computeFloorPlanLayout(tables);
    expect(layout.mode).toBe("percent_legacy");
    expect(layout.placementsById.a!.leftPercent).toBeLessThan(layout.placementsById.b!.leftPercent);
    expect(layout.placementsById.a!.topPercent).toBeLessThan(layout.placementsById.b!.topPercent);
  });

  it("positionne proprement les tables sans coordonnées (null) sur une grille automatique", () => {
    const layout = computeFloorPlanLayout([
      { id: "u1", posX: null, posY: null },
      { id: "u2", posX: null, posY: null },
      { id: "u3", posX: null, posY: null },
    ]);
    expect(layout.mode).toBe("auto");
    expect(layout.placementsById.u1!.isAutoPlaced).toBe(true);
    expect(layout.placementsById.u1!.leftPercent).not.toBe(layout.placementsById.u2!.leftPercent);
    expect(layout.placementsById.u2!.leftPercent).not.toBe(layout.placementsById.u3!.leftPercent);
  });

  it("formate les coordonnées enregistrées sans unité % trompeuse", () => {
    expect(formatSavedTableCoordinates(250, 100)).toBe("X : 250 · Y : 100");
    expect(formatSavedTableCoordinates(null, null)).toBe("Placement auto");
  });

  it("UX-02 : calcule exactement le nombre de chaises selon maxCapacity, indépendamment des dimensions graphiques", () => {
    const chairsRound4 = computeChairsAroundTable({
      shape: "round",
      width: 96,
      height: 96,
      maxCapacity: 4,
    });
    const chairsRound8 = computeChairsAroundTable({
      shape: "round",
      width: 96,
      height: 96,
      maxCapacity: 8,
    });
    expect(chairsRound4).toHaveLength(4);
    expect(chairsRound8).toHaveLength(8);

    const chairsRect6 = computeChairsAroundTable({
      shape: "rectangle",
      width: 240,
      height: 110,
      maxCapacity: 6,
    });
    expect(chairsRect6).toHaveLength(6);

    const chairsSquare2 = computeChairsAroundTable({
      shape: "square",
      width: 140,
      height: 140,
      maxCapacity: 2,
    });
    expect(chairsSquare2).toHaveLength(2);
  });

  it("UX-02 : valide la bibliothèque d'éléments (12 éléments : tables, architecture, mobilier) et le contrat Zod saveZoneFloorLayoutBodySchema", () => {
    expect(FLOOR_EDITOR_LIBRARY).toHaveLength(12);
    const drafts = buildInitialZoneTableDrafts([
      {
        id: "00000000-0000-4000-8000-000000000011",
        zoneId: "00000000-0000-4000-8000-000000000099",
        label: "T01",
        minCapacity: 2,
        maxCapacity: 4,
        isActive: true,
        layout2d: {
          shape: "round",
          posX: 220,
          posY: 180,
          width: 100,
          height: 100,
          rotation: 15,
          isLocked: false,
        },
      },
    ]);
    expect(drafts[0]?.shape).toBe("round");
    expect(drafts[0]?.rotation).toBe(15);

    const parsed = saveZoneFloorLayoutBodySchema.safeParse({
      tables: [
        {
          id: "00000000-0000-4000-8000-000000000011",
          label: "T01",
          minCapacity: 2,
          maxCapacity: 4,
          isActive: true,
          shape: "round",
          posX: 220,
          posY: 180,
          width: 100,
          height: 100,
          rotation: 15,
          isLocked: false,
        },
      ],
      elements: [
        {
          kind: "counter",
          label: "Comptoir & Accueil",
          posX: 780,
          posY: 120,
          width: 190,
          height: 52,
          rotation: 0,
          isLocked: false,
        },
      ],
      deletedTableIds: [],
      expectedLayoutVersion: 3,
      planWidth: 1000,
      planHeight: 580,
    });
    expect(parsed.success).toBe(true);
  });

  it("UX-02 : isole le mode de coordonnées et l'index de grille par zone dans buildInitialZoneTableDrafts", () => {
    const drafts = buildInitialZoneTableDrafts([
      {
        id: "00000000-0000-0000-0000-000000000001",
        zoneId: "zone-1",
        label: "GS-1",
        minCapacity: 2,
        maxCapacity: 4,
        isActive: true,
        layout2d: { posX: 250, posY: 180 },
      },
      {
        id: "00000000-0000-0000-0000-000000000002",
        zoneId: "zone-1",
        label: "GS-2",
        minCapacity: 2,
        maxCapacity: 4,
        isActive: true,
        layout2d: { posX: 450, posY: 180 },
      },
      {
        id: "00000000-0000-0000-0000-000000000003",
        zoneId: "zone-1",
        label: "GS-3",
        minCapacity: 2,
        maxCapacity: 4,
        isActive: true,
        layout2d: { posX: 650, posY: 180 },
      },
      {
        id: "00000000-0000-0000-0000-000000000004",
        zoneId: "zone-2",
        label: "VIP-1",
        minCapacity: 4,
        maxCapacity: 8,
        isActive: true,
        layout2d: null,
      },
      {
        id: "00000000-0000-0000-0000-000000000005",
        zoneId: "zone-2",
        label: "VIP-2",
        minCapacity: 6,
        maxCapacity: 12,
        isActive: true,
        layout2d: null,
      },
    ]);

    const vip1 = drafts.find((t) => t.label === "VIP-1")!;
    const vip2 = drafts.find((t) => t.label === "VIP-2")!;
    // La première table de la zone 2 redémarre à la première rangée (Y=175, X=210)
    expect(vip1.posX).toBe(210);
    expect(vip1.posY).toBe(175);
    expect(vip2.posX).toBe(470);
    expect(vip2.posY).toBe(175);
  });

  it("UX-02 : calcule un cadrage automatique centré (computeZoneAutoFitTransform)", () => {
    const drafts = buildInitialZoneTableDrafts([
      {
        id: "00000000-0000-0000-0000-000000000010",
        zoneId: "zone-vip",
        label: "VIP-1",
        minCapacity: 4,
        maxCapacity: 8,
        isActive: true,
        layout2d: { posX: 150, posY: 140, width: 148, height: 90, shape: "rectangle" },
      },
      {
        id: "00000000-0000-0000-0000-000000000020",
        zoneId: "zone-vip",
        label: "VIP-2",
        minCapacity: 6,
        maxCapacity: 10,
        isActive: true,
        layout2d: { posX: 350, posY: 140, width: 148, height: 90, shape: "rectangle" },
      },
    ]);

    const fit = computeZoneAutoFitTransform({
      tables: drafts,
      decor: [],
      canvasWidth: 1000,
      canvasHeight: 580,
    });
    expect(fit.zoom).toBeGreaterThanOrEqual(0.58);
    expect(fit.zoom).toBeLessThanOrEqual(1.28);
    // Le groupe décalé en haut à gauche (cx=250, cy=140) est recentré vers (500, 290)
    expect(fit.pan.x).toBeGreaterThan(150);
    expect(fit.pan.y).toBeGreaterThan(80);
  });

  it("RES-02 : calcule le zoom et le pan d'un pincement à deux doigts en conservant le point focal", () => {
    const start = computePinchDistanceAndCenter({ x: 200, y: 200 }, { x: 400, y: 200 });
    expect(start.distance).toBe(200);
    expect(start.center).toEqual({ x: 300, y: 200 });

    // Écartement ×1,5 + déplacement du centre de (300, 200) vers (330, 220)
    const current = computePinchDistanceAndCenter({ x: 180, y: 220 }, { x: 480, y: 220 });
    expect(current.distance).toBe(300);
    expect(current.center).toEqual({ x: 330, y: 220 });

    const zoomedIn = computePinchZoomTransform({
      startZoom: 1,
      startPan: { x: 0, y: 0 },
      startDistance: start.distance,
      startCenter: start.center,
      currentDistance: current.distance,
      currentCenter: current.center,
    });
    expect(zoomedIn.zoom).toBe(1.5);
    // Le point monde (300, 200) doit rester projeté exactement sous le nouveau centre (330, 220)
    expect(300 * zoomedIn.zoom + zoomedIn.pan.x).toBeCloseTo(330, 1);
    expect(200 * zoomedIn.zoom + zoomedIn.pan.y).toBeCloseTo(220, 1);

    // Respect des bornes FLOORPLAN_ZOOM_MIN et FLOORPLAN_ZOOM_MAX
    const clampedMax = computePinchZoomTransform({
      startZoom: 1.5,
      startPan: { x: 10, y: 20 },
      startDistance: 100,
      startCenter: { x: 300, y: 200 },
      currentDistance: 400,
      currentCenter: { x: 300, y: 200 },
    });
    expect(clampedMax.zoom).toBe(FLOORPLAN_ZOOM_MAX);

    const clampedMin = computePinchZoomTransform({
      startZoom: 1,
      startPan: { x: 0, y: 0 },
      startDistance: 300,
      startCenter: { x: 300, y: 200 },
      currentDistance: 50,
      currentCenter: { x: 300, y: 200 },
    });
    expect(clampedMin.zoom).toBe(FLOORPLAN_ZOOM_MIN);

    // Garde sur distance nulle
    const zeroGuard = computePinchZoomTransform({
      startZoom: 1.2,
      startPan: { x: 25, y: -15 },
      startDistance: 0,
      startCenter: { x: 100, y: 100 },
      currentDistance: 100,
      currentCenter: { x: 100, y: 100 },
    });
    expect(zeroGuard).toEqual({ zoom: 1.2, pan: { x: 25, y: -15 } });
  });
});
