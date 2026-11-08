import type { Hex } from "viem";
import { SITE_URL } from "@config/app";
import { advicePath, type WatchAdvice, type WatchStrategyAction } from "@/lib/watch";
import type { Condition } from "../monitor/checks.js";
import { positionUsd, rangeDepth, rangeVerdict, short, tokenLabel, type ManagerSnap, type TokenInfo } from "../monitor/checks.js";
import { chunk, html, type Entry, type Open, type Step } from "../monitor/alerts.js";
import type { Watch } from "./store.js";
import type { WatchStrategy } from "./strategies.js";

/**
 * What the Watcher sees in one snapshot of a watched manager (task_232). Pure.
 *
 * One rule, the strategy's own: a position out of range for the strategy's `dwellMin` is due a
 * recenter. The condition rides the monitor's alert machine (`step` in alerts.ts) — dwell, one message
 * when it crosses, a reminder while it lasts, one when it goes away — with the strategy's wait as the
 * dwell instead of the monitor's half hour.
 *
 * A `notify` strategy (static: it never moves the range) says the same thing as its own notice — out of
 * range for its wait, earning nothing until the price is back — with a link to the manager and nothing to
 * sign.
 *
 * In `agent` mode the owner's own agent is meant to act at that point, so the Watcher waits a grace
 * period longer and then says the agent did not.
 *
 * The key carries the range (`<watch>|<salt>|<lower>:<upper>`): a recenter keeps the salt and moves the
 * range, so the old condition goes away and a new range starts its own wait. Whether a condition went
 * away because of a recenter, a closed position or the price coming back is read off the next snapshot
 * when the message is written (`resolution`).
 */

export const watchKey = (watchId: string, salt: string, lower: number, upper: number) => `${watchId}|${salt.toLowerCase()}|${lower}:${upper}`;

export function parseWatchKey(key: string): { watchId: string; salt: string; lower: number; upper: number } | undefined {
  const [watchId, salt, range] = key.split("|");
  const [lo, up] = (range ?? "").split(":").map(Number);
  if (!watchId || !salt || !Number.isFinite(lo) || !Number.isFinite(up)) return undefined;
  return { watchId, salt, lower: lo, upper: up };
}

const hours = (sec: number) => (sec % 3600 === 0 ? `${sec / 3600}h` : `${Math.round(sec / 60)} min`);
const fmtPct = (bps: number) => `${(Math.abs(bps) / 100).toFixed(2)}%`;
const feeLabel = (fee: number | undefined) => (fee === undefined ? "" : ` ${(fee / 10_000).toFixed(4).replace(/\.?0+$/, "")}%`);

export function watchConditions(
  w: Watch,
  s: WatchStrategy,
  snap: ManagerSnap,
  tokens: ReadonlyMap<string, TokenInfo>,
  agentGraceSec: number,
  fees?: ReadonlyMap<string, number>,
): Condition[] {
  const out: Condition[] = [];
  const wanted = new Set(w.positions.map((x) => x.toLowerCase()));
  const wait = waitOf(w, s, agentGraceSec);
  for (const p of snap.positions) {
    if (!wanted.has(p.salt.toLowerCase()) || p.liquidity === 0n) continue;
    const pair = `${tokenLabel(tokens, p.currency0)}/${tokenLabel(tokens, p.currency1)}${feeLabel(fees?.get(p.salt.toLowerCase()))}`;
    const usd = positionUsd(tokens, p);
    const key = watchKey(w.id, p.salt, p.tickLower, p.tickUpper);
    const r = rangeVerdict(p);
    const link = `${SITE_URL}${advicePath(w.chainId, w.manager, s.action, p.salt)}`;
    if (!r.inRange) {
      const where = `price ${fmtPct(r.bps)} ${r.side === "below" ? "below the lower" : "above the upper"} edge`;
      const text =
        s.action === "notify"
          ? `${pair} (${short(w.manager)}) — out of range, ${where}. It earns no fees until the price is back. The strategy keeps its range: nothing to sign, the choice is yours. Open the manager`
          : w.mode === "agent"
            ? `${pair} (${short(w.manager)}) — out of range, ${where}. The strategy recenters after ${hours(s.dwellSec)}; your agent has not. Recenter now`
            : `${pair} (${short(w.manager)}) — out of range, ${where}. The strategy says recenter. Recenter now`;
      out.push({
        key,
        kind: "range",
        dwellSec: wait,
        text: `${text}${usd === undefined ? "" : ` · $${usd < 100 ? usd.toFixed(2) : Math.round(usd).toLocaleString("en-US")}`}`,
        links: s.action === "notify" ? { "Open the manager": link } : { "Recenter now": link },
      });
    } else if (s.hysteresisFrac > 0 && rangeDepth(p) < s.hysteresisFrac) {
      out.push({ key, kind: "range", dwellSec: wait, text: `${pair} — at the edge`, sustain: true });
    }
  }
  return out;
}

/** The strategy's wait, plus the agent grace in `agent` mode (a `notify` strategy has nothing for an agent to do). */
export const waitOf = (w: Pick<Watch, "mode">, s: Pick<WatchStrategy, "dwellSec" | "action">, agentGraceSec: number) =>
  s.dwellSec + (w.mode === "agent" && s.action === "recenter" ? agentGraceSec : 0);

/** How a watch's condition ended, read off the snapshot that no longer has it. */
export function resolution(key: string, snap: ManagerSnap | undefined): string {
  const k = parseWatchKey(key);
  const p = k && snap?.positions.find((x) => x.salt.toLowerCase() === k.salt);
  if (!k || !snap) return "no longer watched";
  if (!p || p.liquidity === 0n) return "position closed";
  if (p.tickLower !== k.lower || p.tickUpper !== k.upper) return "recentered";
  return "back in range";
}

/** The advice `GET /v2/watch/...` serves for one watch: everything currently open, due or still waiting. */
export function adviceOf(w: Watch, open: Open, now: number, waitSec: number, action: WatchStrategyAction = "recenter"): WatchAdvice[] {
  const out: WatchAdvice[] = [];
  for (const [key, e] of Object.entries(open)) {
    const k = parseWatchKey(key);
    if (!k || k.watchId !== w.id) continue;
    out.push(adviceEntry(w, k.salt as Hex, e, now, waitSec, action));
  }
  return out.sort((a, b) => (a.state === b.state ? b.outForSec - a.outForSec : a.state === "due" ? -1 : 1));
}

function adviceEntry(w: Watch, salt: Hex, e: Entry, now: number, waitSec: number, action: WatchStrategyAction): WatchAdvice {
  const label = e.text.split(" — ")[0] ?? "";
  return {
    salt,
    poolLabel: label.replace(/\s*\(0x[0-9a-fA-F…]+\)$/, ""),
    action,
    state: e.notifiedAt !== undefined ? "due" : "waiting",
    outForSec: now - e.firstSeen,
    waitSec,
    text: e.text,
    path: advicePath(w.chainId, w.manager, action, salt),
  };
}

/** The step's entries, grouped by watch id — each watch goes to its own chat. */
export function byWatch(s: Step): Map<string, Step> {
  const out = new Map<string, Step>();
  const of = (key: string) => {
    const id = parseWatchKey(key)?.watchId ?? "";
    let g = out.get(id);
    if (!g) out.set(id, (g = { next: s.next, fired: [], reminders: [], resolved: [] }));
    return g;
  };
  for (const e of s.fired) of(e.key).fired.push(e);
  for (const e of s.reminders) of(e.key).reminders.push(e);
  for (const e of s.resolved) of(e.key).resolved.push(e);
  return out;
}

const ago = (sec: number) => {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
};

/** One watch's step as Telegram HTML, for the owner (English, like the app). */
export function renderWatch(s: Step, now: number): string[] {
  const lines: string[] = [];
  for (const e of s.fired) lines.push(`🛡 Watcher · ${html(e)} (out ${ago(now - e.firstSeen)})`);
  for (const e of s.reminders) lines.push(`🛡 Watcher · still: ${html(e)} (out ${ago(now - e.firstSeen)})`);
  for (const e of s.resolved) lines.push(`✅ Watcher · ${html(e)} after ${ago(now - e.firstSeen)}`);
  return chunk(lines, 4000);
}
