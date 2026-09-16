import { describe, expect, it } from "vitest";
import { ANALYTICS_EVENT_PARAMS } from "./analytics";
import { CUSTOM_DIMENSIONS, EVENTS, KEY_EVENTS } from "../../analytics/config.mjs";

// task_111: the provisioning config and the code's event map drifted — swap_idle was emitted for
// weeks into a dataLayer nothing listened to. This holds the two to each other, both ways.
describe("analytics provisioning matches the code", () => {
  const configured = Object.fromEntries(EVENTS.map((e) => [e.name, [...e.params].sort()]));
  const emitted = Object.fromEntries(Object.entries(ANALYTICS_EVENT_PARAMS).map(([k, v]) => [k, [...v].sort()]));

  it("provisions every event the code can emit, and nothing the code cannot", () => {
    expect(Object.keys(configured).sort()).toEqual(Object.keys(emitted).sort());
  });

  it("provisions every param each event carries", () => {
    expect(configured).toEqual(emitted);
  });

  it("keeps key events a subset of real events, without swap_idle", () => {
    for (const k of KEY_EVENTS) expect(emitted).toHaveProperty(k);
    expect(KEY_EVENTS).not.toContain("swap_idle");
  });

  it("has a custom dimension for every string param that is not a metric", () => {
    const dims = new Set(CUSTOM_DIMENSIONS.map((d) => d.parameterName));
    for (const p of ["chain_id", "connector", "mode", "kind", "token", "fee_bps"]) expect(dims.has(p)).toBe(true);
  });
});
