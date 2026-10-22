import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { AprSample } from "./autopilot.decide.js";

// Autopilot settings and the state it carries between runs (task_193). The timer starts a fresh
// process every few minutes, so anything that has to span runs — how long a position has been out of
// range, cooldowns, ops and gas already spent today, the APR samples a move waits for, the circuit
// breaker — lives in one JSON file. PolicyGuard's ops/hour window is in memory and resets per run;
// the daily budgets here are what actually limits the bot.

export const AutopilotConfigSchema = z.object({
  /** dry-run decides, simulates and reports, never sends. live sends. */
  mode: z.enum(["dry-run", "live"]).default("dry-run"),
  stateFile: z.string().default("~/.local/state/envelop-autopilot/state.json"),
  /** Present ⇒ the run exits at once. `touch` it to stop the bot without touching systemd. */
  stopFile: z.string().default("~/.config/envelop-mcp-lp/autopilot.stop"),
  /** TG_TOKEN / TG_CHAT, the same file the duty wrapper uses. */
  telegramEnv: z.string().default("/home/devops/monitor/telegram.env"),
  /** Where token prices and pool APRs come from: the unisafe app and its hosted insight. */
  origin: z.string().default("https://unisafe.envelop.is"),
  /** UTC hour of the daily summary. */
  summaryHourUtc: z.number().int().min(0).max(23).default(8),
  recenter: z
    .object({
      dwellMin: z.number().default(45),
      hysteresisFrac: z.number().default(0.1),
      cooldownHours: z.number().default(4),
      maxPerPositionPerDay: z.number().int().default(3),
      horizonDays: z.number().default(3),
      gasCoverMultiple: z.number().default(2),
      noAprValueMultiple: z.number().default(50),
      gasUnits: z.number().int().default(500_000),
    })
    .prefault({}),
  reinvest: z
    .object({
      feesOverGasMultiple: z.number().default(5),
      cooldownHours: z.number().default(24),
      gasUnits: z.number().int().default(300_000),
    })
    .prefault({}),
  move: z
    .object({
      enabled: z.boolean().default(true),
      minGainPts: z.number().default(5),
      samplesRequired: z.number().int().default(3),
      sampleEveryHours: z.number().default(20),
      horizonDays: z.number().default(7),
      costCoverMultiple: z.number().default(3),
      cooldownDays: z.number().default(5),
      impactFrac: z.number().default(0.001),
      gasUnits: z.number().int().default(700_000),
    })
    .prefault({}),
  limits: z
    .object({
      maxOpsPerManagerPerDay: z.number().int().default(10),
      /** chainId → USD of gas a day across all managers on that chain. */
      maxGasUsdPerChainPerDay: z.record(z.string(), z.number()).default({ "1": 30, "130": 3, "8453": 3, "42161": 5 }),
      /** chainId → gwei above which the run only observes. */
      maxGasGwei: z.record(z.string(), z.number()).default({ "1": 15, "130": 1, "8453": 1, "42161": 1 }),
      /** Consecutive failed sends on one manager before the bot freezes it. */
      breakerFailures: z.number().int().default(2),
    })
    .prefault({}),
});
export type AutopilotConfig = z.infer<typeof AutopilotConfigSchema>;

export type JournalEntry = {
  t: number;
  chainId: number;
  manager: string;
  salt?: string;
  action: string;
  mode: "dry-run" | "live" | "observe";
  reason: string;
  tx?: string;
  error?: string;
};

export type PositionState = { outSince?: number; recenters: number[]; reinvestAt?: number; movedAt?: number };
export type ManagerState = {
  ops: number[];
  movedAt?: number;
  failures: number;
  frozen?: { at: number; reason: string };
  samples: AprSample[];
};

export type AutopilotState = {
  version: 1;
  heartbeat?: number;
  lastSummaryDay?: string;
  /** Note key → when it last went to Telegram (repeating dry-run/observe notes are throttled). */
  noted?: Record<string, number>;
  managers: Record<string, ManagerState>;
  positions: Record<string, PositionState>;
  gas: Record<string, { t: number; usd: number }[]>;
  journal: JournalEntry[];
};

const DAY = 86_400_000;

export const emptyState = (): AutopilotState => ({ version: 1, managers: {}, positions: {}, gas: {}, journal: [] });

export function loadState(path: string): AutopilotState {
  try {
    const s = JSON.parse(readFileSync(path, "utf8")) as AutopilotState;
    return s.version === 1 ? s : emptyState();
  } catch {
    return emptyState();
  }
}

/** Write-then-rename: a run killed mid-write must not leave a half file that resets every cooldown. */
export function saveState(path: string, s: AutopilotState) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 1));
  renameSync(tmp, path);
}

export const managerKey = (chainId: number, manager: string) => `${chainId}:${manager.toLowerCase()}`;
export const positionKey = (chainId: number, manager: string, salt: string) => `${managerKey(chainId, manager)}:${salt.toLowerCase()}`;

export function managerState(s: AutopilotState, key: string): ManagerState {
  return (s.managers[key] ??= { ops: [], failures: 0, samples: [] });
}

export function positionState(s: AutopilotState, key: string): PositionState {
  return (s.positions[key] ??= { recenters: [] });
}

/** Drop what no rule looks at any more, so the file does not grow forever. */
export function prune(s: AutopilotState, now: number, openPositions: ReadonlySet<string>) {
  for (const m of Object.values(s.managers)) {
    m.ops = m.ops.filter((t) => now - t < DAY);
    m.samples = m.samples.sort((a, b) => b.t - a.t).slice(0, 10);
  }
  for (const [k, p] of Object.entries(s.positions)) {
    p.recenters = p.recenters.filter((t) => now - t < 7 * DAY);
    // A closed position's cooldowns matter for a week (a move closes the source salt); then it goes.
    if (!openPositions.has(k) && !p.recenters.length && !(p.movedAt && now - p.movedAt < 7 * DAY)) delete s.positions[k];
  }
  for (const k of Object.keys(s.gas)) s.gas[k] = s.gas[k].filter((g) => now - g.t < DAY);
  s.journal = s.journal.slice(-300);
}
