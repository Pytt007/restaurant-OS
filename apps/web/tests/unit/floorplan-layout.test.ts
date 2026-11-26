import { describe, expect, it } from "vitest";
import {
  computeFloorPlanLayout,
  detectFloorPlanCoordinateMode,
  formatSavedTableCoordinates,
} from "../../src/components/l06/floorplan-layout";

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
});
