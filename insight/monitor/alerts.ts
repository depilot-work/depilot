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
 * And one rule against flapping: a notified condition is resolved only after it has been gone for
 * `clearSec`. A pool sitting at 0.47% from the oracle against a 0.45% bound crosses it back and forth
 * every few cycles (the first live run had three such), and each crossing would otherwise be a ✅ and,
 * after the dwell, another 🔴.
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
  clearSec = 0,
): Step {
  const next: Open = {};
  const fired: Step["fired"] = [];
  const reminders: Step["reminders"] = [];
  const resolved: Step["resolved"] = [];
  const seen = new Set<string>();

  for (const c of current) {
    if (seen.has(c.key)) continue;
    seen.add(c.key);
    const was = prev[c.key];
    const e: Entry = { ...(was ?? { firstSeen: now }), kind: c.kind, text: c.text, absentSince: undefined };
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
    if (now - since >= clearSec) resolved.push({ key, ...e, resolvedAt: now });
    else next[key] = { ...e, absentSince: since };
  }

  return { next, fired, reminders, resolved };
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
