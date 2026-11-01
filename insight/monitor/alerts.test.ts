import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { getSqrtRatioAtTick } from "@/lib/planner/allocate";
import { chunk, html, migrateOpen, pick, POSITION_KINDS, render, step, type Open } from "./alerts.js";
import { evaluateManager, mergeConditions, observedBy, type CheckConfig, type Condition, type Kind, type ManagerSnap, type TokenInfo } from "./checks.js";

const c = (key: string, dwellSec = 600, text = key): Condition => ({ key, kind: "range", dwellSec, text });
const all = () => true;
const RENOTIFY = 6 * 3600;

describe("step", () => {
  it("waits out the dwell, fires once, then stays quiet until the reminder is due", () => {
    let open: Open = {};
    let s = step(open, [c("a")], all, 1000, RENOTIFY);
    expect(s.fired).toEqual([]);
    open = s.next;
    s = step(open, [c("a")], all, 1599, RENOTIFY);
    expect(s.fired).toEqual([]);
    s = step(s.next, [c("a")], all, 1600, RENOTIFY);
    expect(s.fired.map((f) => f.key)).toEqual(["a"]);
    s = step(s.next, [c("a")], all, 1600 + RENOTIFY - 1, RENOTIFY);
    expect(s.fired).toEqual([]);
    expect(s.reminders).toEqual([]);
    s = step(s.next, [c("a")], all, 1600 + RENOTIFY, RENOTIFY);
    expect(s.reminders.map((f) => f.key)).toEqual(["a"]);
  });

  it("fires on the first sight when the dwell is zero", () => {
    expect(step({}, [c("seq", 0)], all, 5, RENOTIFY).fired).toHaveLength(1);
  });

  it("resolves a notified condition, and forgets an unnotified one silently", () => {
    const fired = step({}, [c("a", 0), c("b", 600)], all, 0, RENOTIFY).next;
    const s = step(fired, [], all, 60, RENOTIFY);
    expect(s.resolved.map((r) => r.key)).toEqual(["a"]);
    expect(s.next).toEqual({});
  });

  it("resolves only after the condition has been gone for clearSec, and a return cancels it", () => {
    let open = step({}, [c("a", 0)], all, 0, RENOTIFY, 900).next;
    let s = step(open, [], all, 300, RENOTIFY, 900);
    expect(s.resolved).toEqual([]);
    expect(s.next.a.absentSince).toBe(300);
    s = step(s.next, [c("a", 0)], all, 600, RENOTIFY, 900); // back before the clear window
    expect(s.fired).toEqual([]);
    expect(s.next.a.absentSince).toBeUndefined();
    open = step(s.next, [], all, 900, RENOTIFY, 900).next;
    expect(step(open, [], all, 1799, RENOTIFY, 900).resolved).toEqual([]);
    expect(step(open, [], all, 1800, RENOTIFY, 900).resolved.map((r) => r.key)).toEqual(["a"]);
  });

  it("does not resolve what this cycle did not look at", () => {
    const fired = step({}, [c("42161:0xm:0xs:range", 0)], all, 0, RENOTIFY).next;
    const s = step(fired, [], () => false, 60, RENOTIFY);
    expect(s.resolved).toEqual([]);
    expect(s.next).toEqual(fired);
  });

  it("a sustain condition holds a notified entry, and is ignored for anything else", () => {
    const sus = (key: string): Condition => ({ ...c(key, 0), sustain: true });
    const fired = step({}, [c("a", 0)], all, 0, RENOTIFY, 900).next;
    let s = step(fired, [sus("a"), sus("b")], all, 5000, RENOTIFY, 900);
    expect(s.resolved).toEqual([]);
    expect(s.fired).toEqual([]);
    expect(Object.keys(s.next)).toEqual(["a"]);
    expect(s.next.a.absentSince).toBeUndefined();
    // In dwell, not yet notified: a sustain drops it, so the dwell starts over.
    s = step(step({}, [c("d", 600)], all, 0, RENOTIFY).next, [sus("d")], all, 300, RENOTIFY);
    expect(s.next).toEqual({});
  });

  it("clears per kind when given a function", () => {
    const k = (key: string, kind: Kind): Condition => ({ key, kind, dwellSec: 0, text: key });
    const open = step({}, [k("r", "rpc"), k("s", "spot")], all, 0, RENOTIFY).next;
    const clear = (kind: Kind) => (kind === "spot" ? 3600 : 900);
    let s = step(open, [], all, 100, RENOTIFY, clear);
    s = step(s.next, [], all, 1000, RENOTIFY, clear);
    expect(s.resolved.map((r) => r.key)).toEqual(["r"]);
    s = step(s.next, [], all, 3700, RENOTIFY, clear);
    expect(s.resolved.map((r) => r.key)).toEqual(["s"]);
  });

  it("refreshes the text but keeps when it started", () => {
    const first = step({}, [c("a", 0, "1%")], all, 0, RENOTIFY).next;
    const s = step(first, [c("a", 0, "3%")], all, 300, RENOTIFY);
    expect(s.next.a).toMatchObject({ text: "3%", firstSeen: 0, notifiedAt: 0 });
  });
});

// ───────── task_174: hourly flapping, end to end through checks → merge → step ─────────

const USDC = "0x00000000000000000000000000000000000000c1" as Address;
const WETH = "0x00000000000000000000000000000000000000e1" as Address;
const tokens = new Map<string, TokenInfo>([
  [USDC.toLowerCase(), { symbol: "USDC", decimals: 6, usd: 1 }],
  [WETH.toLowerCase(), { symbol: "WETH", decimals: 18, usd: 2000 }],
]);
const cfg: CheckConfig = { rangeDwellSec: 1800, oracleDwellSec: 900, idleDwellSec: 21600, idleMinUsd: 10, minPositionUsd: 1, spotClearRatio: 0.8, rangeClearFraction: 0.1 };
const MGR_A = "0xd07e000000000000000000000000000000000bad";
const MGR_B = "0x0dc6000000000000000000000000000000000be2";
const POOL = ("0x" + "22".repeat(32)) as Hex;
const snap = (manager: string, over: { tick?: number; tickExact?: number } = {}): ManagerSnap => ({
  chainId: 42161,
  chainName: "Arbitrum One",
  manager: manager as Address,
  product: "volatile",
  oracleWired: true,
  idle: [],
  positions: [
    {
      salt: ("0x" + "11".repeat(32)) as Hex,
      poolId: POOL,
      currency0: USDC,
      currency1: WETH,
      tickLower: -100,
      tickUpper: 100,
      liquidity: 10n ** 12n,
      sqrtPriceX96: getSqrtRatioAtTick(over.tick ?? 0),
      amount0: 50_000_000n,
      amount1: 0n,
      ref: { missing: [], stale: [], tickExact: over.tickExact ?? 0, maxSpotDeviationBps: 45 },
    },
  ],
});
const MARKET_CLEAR = 3600;
const clearOf = (k: Kind) => (k === "spot" || k === "range" ? MARKET_CLEAR : 900);

/** Run the monitor's cycle logic every 300 s over a series; count what it would have sent. */
function run(series: ManagerSnap[][], open: Open = {}, t0 = 0) {
  const sent = { fired: 0, resolved: 0, reminders: 0 };
  let now = t0;
  for (const snaps of series) {
    const cs = mergeConditions(snaps.flatMap((s) => evaluateManager(s, tokens, cfg)));
    const managers = new Set(snaps.map((s) => `42161:${s.manager.toLowerCase()}`));
    const s = step(open, cs, observedBy(new Set([42161]), managers, open), now, RENOTIFY, clearOf);
    sent.fired += s.fired.length;
    sent.resolved += s.resolved.length;
    sent.reminders += s.reminders.length;
    open = s.next;
    now += 300;
  }
  return { sent, open, now };
}
const repeat = <T>(minutes: number, x: T): T[] => Array.from({ length: minutes / 5 }, () => x);

describe("hourly flapping (task_174)", () => {
  // tickExact −62 ⇒ pool 0.62% off the oracle; −40 ⇒ 0.40%; −30 ⇒ 0.30%. Bound 0.45%, clear at 0.36%.
  const off = (tickExact: number) => [snap(MGR_A, { tickExact })];

  it("spot swinging across the bound hourly: one 🔴, no ✅; then a real return: one ✅", () => {
    const swing = [...repeat(20, off(-62)), ...repeat(35, off(-40)), ...repeat(20, off(-62)), ...repeat(35, off(-40))];
    const a = run(swing);
    expect(a.sent).toEqual({ fired: 1, resolved: 0, reminders: 0 });
    const b = run(repeat(MARKET_CLEAR / 60 + 5, off(-30)), a.open, a.now);
    expect(b.sent).toEqual({ fired: 0, resolved: 1, reminders: 0 });
  });

  it("the same swing without hysteresis is what flapped in prod", () => {
    const flat = { ...cfg, spotClearRatio: 1 };
    let open: Open = {};
    let fired = 0;
    let resolved = 0;
    let now = 0;
    for (const s of [...repeat(20, off(-62)), ...repeat(35, off(-40)), ...repeat(20, off(-62))]) {
      const st = step(open, evaluateManager(s[0], tokens, flat), () => true, now, RENOTIFY, 900);
      fired += st.fired.length;
      resolved += st.resolved.length;
      open = st.next;
      now += 300;
    }
    expect({ fired, resolved }).toEqual({ fired: 2, resolved: 1 });
  });

  it("a spot that never reached the bound is never reported, however long it sits near it", () => {
    expect(run(repeat(240, off(-40))).sent).toEqual({ fired: 0, resolved: 0, reminders: 0 });
  });

  it("range ±1 tick around the lower edge for an hour: one 🔴, no ✅", () => {
    // The oracle follows the pool here: this is about the range alone.
    const below = [snap(MGR_A, { tick: -101, tickExact: -101 })];
    const inside = [snap(MGR_A, { tick: -99, tickExact: -99 })];
    const series = [...repeat(35, below), ...Array.from({ length: 12 }, (_, i) => (i % 2 ? below : inside))];
    const r = run(series);
    expect(r.sent).toEqual({ fired: 1, resolved: 0, reminders: 0 });
    // Well inside for longer than the market clear: one ✅.
    expect(run(repeat(65, [snap(MGR_A, { tick: 0, tickExact: 0 })]), r.open, r.now).sent).toEqual({ fired: 0, resolved: 1, reminders: 0 });
  });

  it("two managers in one pool: one condition, one line with both", () => {
    const both = [snap(MGR_A, { tickExact: -62 }), snap(MGR_B, { tickExact: -62 })];
    const r = run(repeat(20, both));
    expect(r.sent.fired).toBe(1);
    expect(Object.keys(r.open)).toEqual([`42161:${POOL}:spot`]);
    expect(r.open[`42161:${POOL}:spot`].managers).toEqual([MGR_A, MGR_B]);
    expect(r.open[`42161:${POOL}:spot`].text).toContain("менеджеров 2: volatile 0xd07e…0bad, volatile 0x0dc6…0be2");
  });

  it("a pool alert is carried over while one of its managers could not be read", () => {
    const r = run(repeat(20, [snap(MGR_A, { tickExact: -62 }), snap(MGR_B, { tickExact: -62 })]));
    const only = run(repeat(120, [snap(MGR_A, { tickExact: 0 })]), r.open, r.now); // B failed every cycle
    expect(only.sent.resolved).toBe(0);
  });

  it("migrates pre-task_174 per-manager keys: no ✅ for them, no fresh 🔴 for the same pool", () => {
    const legacy: Open = {
      [`42161:${MGR_A}:${POOL}:spot`]: { kind: "spot", text: "old A", firstSeen: 100, notifiedAt: 1000, lastNotified: 1000 },
      [`42161:${MGR_B}:${POOL}:spot`]: { kind: "spot", text: "old B", firstSeen: 50, notifiedAt: 1100, lastNotified: 1100, absentSince: 1200 },
      [`42161:${MGR_A}:${"0x" + "11".repeat(32)}:range`]: { kind: "range", text: "r", firstSeen: 0 },
    };
    const open = migrateOpen(legacy);
    expect(Object.keys(open).sort()).toEqual([`42161:${MGR_A}:${"0x" + "11".repeat(32)}:range`, `42161:${POOL}:spot`].sort());
    expect(open[`42161:${POOL}:spot`]).toMatchObject({ firstSeen: 50, notifiedAt: 1000, lastNotified: 1100, absentSince: undefined, managers: [MGR_A, MGR_B] });
    const near = run([[snap(MGR_A, { tickExact: -40 }), snap(MGR_B, { tickExact: -40 })]], open, 1500);
    expect(near.sent).toEqual({ fired: 0, resolved: 0, reminders: 0 });
    const out = run([[snap(MGR_A, { tickExact: -62 }), snap(MGR_B, { tickExact: -62 })]], open, 1500);
    expect(out.sent).toEqual({ fired: 0, resolved: 0, reminders: 0 });
  });

  it("migration keeps the later absence when both legacy keys were already absent", () => {
    const open = migrateOpen({
      [`1:${MGR_A}:${POOL}:oracle`]: { kind: "oracle", text: "", firstSeen: 5, absentSince: 10 },
      [`1:${MGR_B}:${POOL}:oracle`]: { kind: "oracle", text: "", firstSeen: 7, absentSince: 20 },
    });
    expect(open[`1:${POOL}:oracle`]).toMatchObject({ firstSeen: 5, absentSince: 20, notifiedAt: undefined, managers: [MGR_A, MGR_B] });
  });
});

describe("render", () => {
  it("is one message for the whole cycle, nothing when nothing changed", () => {
    const s = step({}, [c("a", 0, "pos A"), c("b", 0, "pos B")], all, 0, RENOTIFY);
    const msgs = render(s, 0);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatch(/^🔴 .*2 новых\n• pos A\n• pos B$/);
    expect(render(step(s.next, [c("a", 0), c("b", 0)], all, 60, RENOTIFY), 60)).toEqual([]);
  });
});

describe("chunk", () => {
  it("splits on line boundaries under the limit and clips a single overlong line", () => {
    expect(chunk(["aaaa", "bbbb", "cc"], 9)).toEqual(["aaaa\nbbbb", "cc"]);
    expect(chunk(["x".repeat(20)], 10)[0]).toHaveLength(10);
  });
});

describe("html (task_175)", () => {
  it("escapes the text and links each manager label to its page", () => {
    const out = html({
      text: "Arbitrum · volatile 0xd07E…BabD · <T>&co/USDC — вне диапазона",
      links: { "0xd07E…BabD": "https://unisafe.envelop.is/manager/42161/0xd07Eabc0000000000000000000000000000BabD" },
    });
    expect(out).toBe(
      'Arbitrum · volatile <a href="https://unisafe.envelop.is/manager/42161/0xd07Eabc0000000000000000000000000000BabD">0xd07E…BabD</a> · &lt;T&gt;&amp;co/USDC — вне диапазона',
    );
  });

  it("renders an entry without links (an older state file) as plain escaped text", () => {
    expect(html({ text: "a < b" })).toBe("a &lt; b");
  });
});

describe("streams (2026-11-01: position states are not duty alerts)", () => {
  it("position kinds and duty kinds split, rendered under their own titles", () => {
    const mk = (key: string, kind: Kind): Condition => ({ key, kind, dwellSec: 0, text: key });
    const s = step({}, [mk("o", "oracle"), mk("r", "range"), mk("rpc", "rpc"), mk("seq", "sequencer")], () => true, 0, 3600);
    const duty = pick(s, (e) => !POSITION_KINDS.has(e.kind));
    const pos = pick(s, (e) => POSITION_KINDS.has(e.kind));
    expect(duty.fired.map((e) => e.key).sort()).toEqual(["rpc", "seq"]);
    expect(pos.fired.map((e) => e.key).sort()).toEqual(["o", "r"]);
    expect(render(pos, 0, "unisafe · позиции (к сведению)")[0]).toMatch(/^🔴 unisafe · позиции \(к сведению\): 2 новых/);
    expect(render(duty, 0, "unisafe · монитор")[0]).toBe("🔴 unisafe · монитор: 2 новых\n• rpc\n• seq");
  });
});
