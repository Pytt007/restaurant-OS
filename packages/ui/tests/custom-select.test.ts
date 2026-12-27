import { createElement, Fragment } from "react";
import { describe, expect, it } from "vitest";
import { parseSelectOptionsFromChildren } from "../src/custom-select";

describe("Custom FieldSelect — extraction des options & optgroup", () => {
  it("extrait proprement les balises <option>, <optgroup> et fragments", () => {
    const children = [
      createElement("option", { key: "1", value: "starter" }, "Starter — 15 000 FCFA"),
      createElement(
        "optgroup",
        { key: "g1", label: "Offres avancées" },
        createElement("option", { key: "2", value: "pro" }, "Pro"),
        createElement("option", { key: "3", value: "premium", disabled: true }, "Premium"),
      ),
      createElement(
        Fragment,
        { key: "f1" },
        createElement("option", { key: "4", value: "custom" }, "Zone ", 2),
      ),
    ];

    expect(parseSelectOptionsFromChildren(children)).toEqual([
      { value: "starter", label: "Starter — 15 000 FCFA", disabled: false, group: null },
      { value: "pro", label: "Pro", disabled: false, group: "Offres avancées" },
      { value: "premium", label: "Premium", disabled: true, group: "Offres avancées" },
      { value: "custom", label: "Zone 2", disabled: false, group: null },
    ]);
  });
});
