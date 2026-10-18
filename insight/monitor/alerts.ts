import type { Condition, Kind } from "./checks.js";

/**
 * The alert state machine: which conditions are worth a message this cycle.
 *
 * The same shape as `ops/monitoring/unisafe-synthetic.sh`, per key instead of per host: silent until a
 * condition has held for its dwell, one 🔴 when it crosses it, a reminder no more often than
 * `renotifySec` while it lasts, one ✅ when it goes away. A steady state — good or bad — says nothing.
 *
 * The one rule that is not in the synthetic: a condition is only resolved by a cycle that LOOKED. A
 * chain whose RPC failed produced no conditions at all, and reading that as "everything on it is fine"
 * would send a ✅ for every open problem on the chain and a fresh 🔴 for each when the RPC came back.
 * `observed` says which keys this cycle actually had eyes on; the rest are carried over untouched.
 *
 * And two rules against flapping. A notified condition is resolved only after it has been gone for
 * `clearSec`, which can differ per kind. And a `sustain` condition (checks.ts: past the clear bar, short
 * of the fire bar) counts as present for a condition already reported, and as absent otherwise.
 *
 * The flapping is real and slow: a pool at 0.47% from the oracle against a 0.45% bound crossed it every
 * few cycles in the first live run, but ETH/UNI on Arbitrum swung across it with a period of about an
 * hour, 30–40 minutes on the good side (task_174: 14 🔴 and 10 ✅ in a day). A 15-minute clear alone
 * cannot hold that; hysteresis on the value plus an hour's clear for market kinds does.
 */

export type Entry = {
  kind: Kind;
  text: string;
  firstSeen: number;
  /** Set once a 🔴 went out; a condition that resolves before that never produces any message. */
  notifiedAt?: number;
  lastNotified?: number;
  /** When a notified condition stopped being seen; it is resolved once that is `clearSec` old. */
  absentSince?: number;
  /** Pool-keyed entries: the managers behind it, lowercase (see `observedBy` in checks.ts). */
  managers?: string[];
};

export type Open = Record<string, Entry>;

export type Step = {
  next: Open;
  fired: (Entry & { key: string })[];
  reminders: (Entry & { key: string })[];
  resolved: (Entry & { key: string; resolvedAt: number })[];
};

export function step(
  prev: Open,
  current: readonly Condition[],
  observed: (key: string) => boolean,
  now: number,
  renotifySec: number,
  clearSec: number | ((kind: Kind) => number) = 0,
): Step {
  const clearOf = typeof clearSec === "number" ? () => clearSec : clearSec;
  const next: Open = {};
  const fired: Step["fired"] = [];
  const reminders: Step["reminders"] = [];
  const resolved: Step["resolved"] = [];
  const seen = new Set<string>();

  for (const c of current) {
    if (seen.has(c.key)) continue;
    const was = prev[c.key];
    // Hysteresis: near the edge on the good side keeps a reported problem open, and nothing else.
    if (c.sustain && was?.notifiedAt === undefined) continue;
    seen.add(c.key);
    const e: Entry = { ...(was ?? { firstSeen: now }), kind: c.kind, text: c.text, absentSince: undefined, managers: c.managers };
    if (e.managers === undefined) delete e.managers;
    if (e.notifiedAt === undefined) {
      if (now - e.firstSeen >= c.dwellSec) {
        e.notifiedAt = now;
        e.lastNotified = now;
        fired.push({ key: c.key, ...e });
      }
    } else if (now - (e.lastNotified ?? e.notifiedAt) >= renotifySec) {
      e.lastNotified = now;
      reminders.push({ key: c.key, ...e });
    }
    next[c.key] = e;
  }

  for (const [key, e] of Object.entries(prev)) {
    if (seen.has(key)) continue;
    if (!observed(key)) {
      next[key] = e;
      continue;
    }
    if (e.notifiedAt === undefined) continue;
    const since = e.absentSince ?? now;
    if (now - since >= clearOf(e.kind)) resolved.push({ key, ...e, resolvedAt: now });
    else next[key] = { ...e, absentSince: since };
  }

  return { next, fired, reminders, resolved };
}

/**
 * State files written before task_174 key spot/oracle per manager (`<chain>:<manager>:<poolId>:<kind>`).
 * Re-key them by pool and merge what several managers had open, keeping the earliest start and the
 * notification, so the first cycle on the new keys neither ✅s the old ones nor 🔴s the same pools again.
 */
export function migrateOpen(open: Open): Open {
  const out: Open = {};
  const legacy: [string, Entry][] = [];
  for (const [key, e] of Object.entries(open)) {
    const p = key.split(":");
    if (p.length === 4 && (p[3] === "spot" || p[3] === "oracle")) legacy.push([key, e]);
    else out[key] = e;
  }
  for (const [key, e] of legacy) {
    const [chain, manager, poolId, kind] = key.split(":");
    const nk = `${chain}:${poolId}:${kind}`;
    const had = out[nk];
    const managers = [...new Set([...(had?.managers ?? []), manager])];
    if (!had) {
      out[nk] = { ...e, managers };
      continue;
    }
    const min = (a?: number, b?: number) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));
    const max = (a?: number, b?: number) => (a === undefined ? b : b === undefined ? a : Math.max(a, b));
    out[nk] = {
      ...had,
      firstSeen: Math.min(had.firstSeen, e.firstSeen),
      notifiedAt: min(had.notifiedAt, e.notifiedAt),
      lastNotified: max(had.lastNotified, e.lastNotified),
      // Still seen by either manager ⇒ still seen.
      absentSince: had.absentSince === undefined || e.absentSince === undefined ? undefined : Math.max(had.absentSince, e.absentSince),
      managers,
    };
  }
  return out;
}

const ago = (sec: number) => {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} ч ${m % 60} мин` : `${Math.floor(h / 24)} дн ${h % 24} ч`;
};

/**
 * One message per cycle, not one per condition: a market move can push a dozen positions out of range
 * in the same five minutes, and a group chat starts throttling a bot at about twenty messages a minute.
 * Split only where Telegram forces it (4096 characters), on line boundaries.
 */
export function render(s: Step, now: number, title = "unisafe · позиции"): string[] {
  const lines: string[] = [];
  if (s.fired.length) {
    lines.push(`🔴 ${title}: ${s.fired.length} новых`);
    for (const e of s.fired) lines.push(`• ${e.text}${now - e.firstSeen >= 60 ? ` — уже ${ago(now - e.firstSeen)}` : ""}`);
  }
  if (s.reminders.length) {
    if (lines.length) lines.push("");
    lines.push(`🔁 ${title}: всё ещё ${s.reminders.length}`);
    for (const e of s.reminders) lines.push(`• ${e.text} — ${ago(now - e.firstSeen)}`);
  }
  if (s.resolved.length) {
    if (lines.length) lines.push("");
    lines.push(`✅ ${title}: ушло ${s.resolved.length}`);
    for (const e of s.resolved) lines.push(`• ${e.text} — длилось ${ago(now - e.firstSeen)}`);
  }
  return chunk(lines, 4000);
}

export function chunk(lines: readonly string[], max: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const raw of lines) {
    const l = raw.length > max ? `${raw.slice(0, max - 1)}…` : raw;
    if (cur && cur.length + 1 + l.length > max) {
      out.push(cur);
      cur = l;
    } else {
      cur = cur ? `${cur}\n${l}` : l;
    }
  }
  if (cur) out.push(cur);
  return out;
}
