import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

  // task_179: on a plain `{}` these names read inherited members, and `+ 1` turned a count into a string.
  const PROTO = ["constructor", "toString", "valueOf", "__proto__", "hasOwnProperty", "isPrototypeOf"];

  it("counts prototype-named tools, clients and resources as plain numbers", () => {
    const u = makeUsage({ now: at("2026-10-19T12:00:00Z") });
    for (const name of PROTO) u.record({ method: "tools/call", params: { name } });
    u.record({ method: "tools/call", params: { name: "constructor" } });
    u.record({ method: "initialize", params: { clientInfo: { name: "constructor", version: "__proto__" } } });
    u.record({ method: "resources/read", params: { uri: "__proto__" } });
    u.record({ method: "resources/read", params: { uri: "toString" } });
    const [d] = u.recent(1);
    expect(Object.keys(d.tools).sort()).toEqual([...PROTO].sort());
    for (const name of PROTO) {
      expect(typeof d.tools[name]).toBe("number");
      expect(d.tools[name]).toBe(name === "constructor" ? 2 : 1);
    }
    expect(Object.entries(d.initialize)).toEqual([["constructor@__proto__", 1]]);
    expect(Object.entries(d.resources)).toEqual([
      ["__proto__", 1],
      ["toString", 1],
    ]);
    // What /v2/usage serves: the JSON round trip keeps every key and every count.
    expect(Object.entries(JSON.parse(JSON.stringify(d.tools)) as Record<string, number>).sort()).toEqual(
      PROTO.map((n) => [n, n === "constructor" ? 2 : 1]).sort(),
    );
  });

  it("survives a flush and restart with prototype-named keys", () => {
    const file = join(mkdtempSync(join(tmpdir(), "usage-")), "usage.json");
    const now = at("2026-10-19T12:00:00Z");
    const u = makeUsage({ file, now });
    for (const name of PROTO) u.record({ method: "tools/call", params: { name } });
    u.flush();
    const again = makeUsage({ file, now });
    again.record({ method: "tools/call", params: { name: "__proto__" } });
    const [d] = again.recent(1);
    expect(Object.keys(d.tools)).toHaveLength(PROTO.length);
    expect(d.tools["__proto__"]).toBe(2);
    expect(Object.values(d.tools).every((n) => typeof n === "number")).toBe(true);
  });

  it("drops non-numeric counts and malformed days from a persisted file", () => {
    const file = join(mkdtempSync(join(tmpdir(), "usage-")), "usage.json");
    writeFileSync(
      file,
      JSON.stringify({
        "2026-10-19": {
          requests: 3,
          initialize: {},
          tools: { constructor: "function Object() { [native code] }1", rank_pools: 2, bad: null, neg: -1 },
          resources: [],
        },
        "2026-10-18": { requests: "x", tools: "nope" },
        "not-a-day": { requests: 1, initialize: {}, tools: {}, resources: {} },
      }),
    );
    const u = makeUsage({ file, now: at("2026-10-19T12:00:00Z") });
    expect(u.recent()).toEqual([
      { date: "2026-10-19", requests: 3, initialize: {}, tools: { rank_pools: 2 }, resources: {} },
      { date: "2026-10-18", requests: 0, initialize: {}, tools: {}, resources: {} },
    ]);
    u.record({ method: "tools/call", params: { name: "constructor" } });
    expect(u.recent(1)[0].tools).toEqual({ rank_pools: 2, constructor: 1 });
  });

  it("starts from zero on a file that is not a day map", () => {
    const file = join(mkdtempSync(join(tmpdir(), "usage-")), "usage.json");
    writeFileSync(file, "[1,2,3]");
    expect(makeUsage({ file }).recent()).toEqual([]);
    writeFileSync(file, "{not json");
    expect(makeUsage({ file }).recent()).toEqual([]);
  });
});
