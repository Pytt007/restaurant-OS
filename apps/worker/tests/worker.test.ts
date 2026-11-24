import { describe, expect, it } from "vitest";
import { FixedClock } from "@ros/providers";
import { runWorkerHealthTick } from "../src/index";

describe("@ros/worker — squelette technique Lot 0", () => {
  it("exécute un tick déterministe sans effet de bord métier", async () => {
    const clock = new FixedClock(new Date("2026-11-24T15:00:00.000Z"));
    const result = await runWorkerHealthTick(clock);
    expect(result).toEqual({
      status: "idle",
      tickAtUtc: "2026-11-24T15:00:00.000Z",
      processedJobs: 0,
    });
  });
});
