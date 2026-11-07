import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import liveShelf from "@/lib/data/__fixtures__/think-tank-shelf-live.json";
import { addThinkTankStrategy, bindManager } from "./thinkTank.js";
import { loadStrategy, StrategyError, strategyDir } from "./strategy.js";
import { AutopilotSchema } from "./engine.config.js";
import { inScope, scopeFor } from "./engine.observe.js";

// task_230. The factory's real files of 2026-11-07 for one strategy (its sha256 is the one the shelf
// fixture carries), the shelf fixture, and the strategy's real manager.json from the app's fixtures.

const SLUG = "eth-usdc-fee500-wide-recenter--eth-usdc-fee-500-ts-10";
const REF = `think-tank/${SLUG}`;
const FILES = join(__dirname, "__fixtures__", "think-tank", SLUG);
const MANAGER_JSON = join(__dirname, "..", "src", "lib", "data", "__fixtures__", "think-tank-managers", `${SLUG}.json`);
const NOW = Date.parse("2026-11-07T12:00:00Z");
const POOL = "0x864abca0a6202dba5b8868772308da953ff125b0f95015adbf89aaf579e903a8";

type Over = { shelf?: unknown; strategyJson?: string; md?: string; status?: number };
function fakeFetch(o: Over = {}): typeof fetch {
  return (async (url: string) => {
    const body = (b: string | object, status = 200) =>
      new Response(typeof b === "string" ? b : JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.endsWith("shelf.json")) return body(o.shelf ?? liveShelf, o.status ?? 200);
    if (url.endsWith("/strategy.json")) return body(o.strategyJson ?? readFileSync(join(FILES, "strategy.json"), "utf8"));
    if (url.endsWith("/STRATEGY.md")) return body(o.md ?? readFileSync(join(FILES, "STRATEGY.md"), "utf8"));
    if (url.endsWith("manager.json")) return body(readFileSync(MANAGER_JSON, "utf8"));
    return body("not found", 404);
  }) as typeof fetch;
}

const add = (o: Over = {}, userDir = mkdtempSync(join(tmpdir(), "tt-"))) =>
  addThinkTankStrategy({ ref: REF, packageVersion: "1.7.0", shelfUrl: "https://x/shelf.json", userDir, fetchFn: fakeFetch(o), now: NOW }).then((a) => ({ ...a, userDir }));

describe("strategy add think-tank/<slug>", () => {
  it("installs the factory's files, checked, with the template's pools, and the engine loads them", async () => {
    const a = await add();
    expect(a.source).toMatchObject({ id: REF, chainId: 42161, managerType: "volatile", pools: [POOL], operatorRequired: true });
    expect(a.source.sha256).toMatch(/^2d4a9324/);
    expect(a.actions).toEqual(["recenter", "notify", "hold"]);
    const s = loadStrategy(REF, { packageVersion: "1.7.0", managerType: "volatile", chainId: 42161, sha256: a.source.sha256, bundledDir: null, userDir: a.userDir });
    expect(s.source?.pools).toEqual([POOL]);
    expect(s.width.sigmas).toBe(0.5);
    expect(() => loadStrategy(REF, { packageVersion: "1.7.0", managerType: "volatile", chainId: 1, bundledDir: null, userDir: a.userDir })).toThrow(/chain/);
  });

  it("refuses files that do not hash to the shelf's sha256, and installs nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tt-"));
    await expect(add({ md: "changed" }, dir)).rejects.toThrow(/hash to .* the shelf says/);
    expect(existsSync(join(dir, REF))).toBe(false);
  });

  it("refuses a strategy the factory stopped, an unknown one, and a shelf that does not load", async () => {
    const stopped = structuredClone(liveShelf) as { strategies: { id: string; paper?: { verdict?: string } }[] };
    const s = stopped.strategies.find((x) => x.id === REF)!;
    s.paper = { ...(s.paper ?? {}), verdict: "stop" };
    await expect(add({ shelf: stopped })).rejects.toThrow(/stopped/);
    await expect(addThinkTankStrategy({ ref: "think-tank/nope", packageVersion: "1.7.0", userDir: mkdtempSync(join(tmpdir(), "tt-")), fetchFn: fakeFetch(), now: NOW })).rejects.toThrow(/not on the Think Tank shelf/);
    await expect(add({ status: 503 })).rejects.toThrow(/HTTP 503/);
    await expect(addThinkTankStrategy({ ref: "../etc", packageVersion: "1.7.0", fetchFn: fakeFetch() })).rejects.toThrow(StrategyError);
  });

  it("refuses an older package than the strategy requires", async () => {
    await expect(addThinkTankStrategy({ ref: REF, packageVersion: "1.5.0", userDir: mkdtempSync(join(tmpdir(), "tt-")), fetchFn: fakeFetch(), now: NOW })).rejects.toThrow(/needs envelop-mcp-lp/);
  });

  it("an installed ref resolves under the user dir; a missing one says how to install it", () => {
    const dir = mkdtempSync(join(tmpdir(), "tt-"));
    expect(() => strategyDir(REF, null, dir)).toThrow(/strategy add think-tank/);
  });
});

describe("bindManager", () => {
  const base = { chainId: 42161, address: "0xd9c9b719a2ce51ac71996109c6f08d3e37597de8", strategy: REF, sha256: "a".repeat(64) };

  it("creates the file in propose mode, and the result parses as autopilot settings", () => {
    const f = join(mkdtempSync(join(tmpdir(), "ap-")), "sub", "autopilot.json");
    expect(bindManager(f, { ...base, scope: { pools: [POOL], salts: [`0x${"aa".repeat(32)}`] } })).toEqual({ replaced: false });
    const s = AutopilotSchema.parse(JSON.parse(readFileSync(f, "utf8")));
    expect(s.mode).toBe("propose");
    expect(s.managers[0].scope).toEqual({ pools: [POOL], salts: [`0x${"aa".repeat(32)}`] });
  });

  it("replaces the same manager's entry, keeps the rest of the file, and drops overrides of another strategy", () => {
    const f = join(mkdtempSync(join(tmpdir(), "ap-")), "autopilot.json");
    const other = { chainId: 1, address: "0x66607df8a51965c7c2fc7dda8bef1b8b95c85991", strategy: "envelop/follow-price" };
    writeFileSync(
      f,
      JSON.stringify({ mode: "live", brain: { kind: "session" }, managers: [other, { chainId: 42161, address: base.address.toUpperCase().replace("0X", "0x"), strategy: "envelop/follow-price", set: { "width.sigmas": 2 }, label: "arb", scope: { pools: [POOL] } }] }),
    );
    expect(bindManager(f, base)).toEqual({ replaced: true });
    const raw = JSON.parse(readFileSync(f, "utf8"));
    expect(raw.mode).toBe("live");
    expect(raw.brain).toEqual({ kind: "session" });
    expect(raw.managers).toHaveLength(2);
    expect(raw.managers[0]).toEqual(other);
    expect(raw.managers[1]).toEqual({ chainId: 42161, address: base.address, strategy: REF, sha256: base.sha256, label: "arb" });
  });
});

describe("scope", () => {
  const strat = { source: { pools: [POOL.toUpperCase().replace("0X", "0x")] } } as never;
  it("the config's scope wins; else a catalogue strategy's pools; else the whole manager", () => {
    const salt = `0x${"bb".repeat(32)}`;
    expect(scopeFor({ scope: { pools: [POOL], salts: [salt] } }, strat)).toEqual({ pools: [POOL], salts: [salt], from: "config" });
    expect(scopeFor({}, strat)).toEqual({ pools: [POOL], from: "strategy" });
    expect(scopeFor({}, {} as never)).toBeUndefined();
  });
  it("inScope: pool, then salt", () => {
    const sc = { pools: [POOL], salts: [`0x${"bb".repeat(32)}`], from: "config" as const };
    expect(inScope(sc, POOL.toUpperCase().replace("0X", "0x"), `0x${"BB".repeat(32)}`)).toBe(true);
    expect(inScope(sc, POOL, `0x${"cc".repeat(32)}`)).toBe(false);
    expect(inScope({ ...sc, salts: undefined }, POOL, `0x${"cc".repeat(32)}`)).toBe(true);
    expect(inScope(sc, `0x${"11".repeat(32)}`, `0x${"bb".repeat(32)}`)).toBe(false);
    expect(inScope(undefined, `0x${"11".repeat(32)}`, "0x")).toBe(true);
  });
});
