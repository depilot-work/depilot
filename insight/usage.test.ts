import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeUsage } from "./usage.js";

const at = (iso: string) => () => Date.parse(iso);

describe("usage", () => {
  it("counts initialize by client, tool calls by name, resource reads by uri", () => {
    const u = makeUsage({ now: at("2026-10-14T12:00:00Z") });
    u.record({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "claude-code", version: "2.1.0" } } });
    u.record({ jsonrpc: "2.0", method: "notifications/initialized" });
    u.record([
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "rank_pools", arguments: { manager: "0xabc" } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "rank_pools" } },
    ]);
    u.record({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "envelop-lp-insight://skill/SKILL.md" } });
    const [d] = u.recent();
    expect(d).toEqual({
      date: "2026-10-14",
      requests: 5,
      initialize: { "claude-code@2.1.0": 1 },
      tools: { rank_pools: 2 },
      resources: { "envelop-lp-insight://skill/SKILL.md": 1 },
    });
  });

  it("never stores tool arguments", () => {
    const u = makeUsage({ now: at("2026-10-14T12:00:00Z") });
    u.record({ method: "tools/call", params: { name: "get_position_history", arguments: { manager: "0x3d536d021f75a96F46f2f07A5Ef6F59014D6dBDe" } } });
    expect(JSON.stringify(u.recent())).not.toContain("0x3d53");
  });

  it("bounds client-chosen strings and the number of distinct names", () => {
    const u = makeUsage({ now: at("2026-10-14T12:00:00Z") });
    u.record({ method: "initialize", params: { clientInfo: { name: "<script>" + "x".repeat(200), version: 7 } } });
    for (let i = 0; i < 250; i++) u.record({ method: "tools/call", params: { name: `t${i}` } });
    const [d] = u.recent();
    const [client] = Object.keys(d.initialize);
    expect(client).toMatch(/^_script_x+@unknown$/);
    expect(client.length).toBeLessThanOrEqual(48 + 1 + 7);
    expect(Object.keys(d.tools)).toHaveLength(201);
    expect(d.tools.other).toBe(50);
  });

  it("buckets by UTC day and persists across restarts", () => {
    const file = join(mkdtempSync(join(tmpdir(), "usage-")), "usage.json");
    let t = "2026-10-13T23:59:00Z";
    const now = () => Date.parse(t);
    const u = makeUsage({ file, now });
    u.record({ method: "tools/call", params: { name: "a" } });
    t = "2026-10-14T00:01:00Z";
    u.record({ method: "tools/call", params: { name: "b" } });
    u.flush();
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")))).toEqual(["2026-10-13", "2026-10-14"]);
    const again = makeUsage({ file, now });
    expect(again.recent().map((d) => d.date)).toEqual(["2026-10-14", "2026-10-13"]);
  });
});
