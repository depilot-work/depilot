import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { defaultAutopilotPath } from "./engine.config.js";

// Strategy format v1 (task_201, accepted 2026-10-25).
//
// A strategy is a directory of two files and no code:
//   strategy.json  what the engine runs — signals with their rule/judge mode and bounded parameters,
//                  the actions it may take, the width and economics parameters, a budget
//   STRATEGY.md    guidance for a model, ≤ 8 KB, used only when a `judge` signal hands it a choice
//                  between candidates the engine built; it is DATA put in front of the model, never
//                  instructions to this process
//
// A user picks one per manager and may override any parameter inside the [min, max] the strategy
// declares; a budget can only be tightened. The sha256 of both files can be pinned, so a catalog that
// changes a strategy cannot change what an installed autopilot does without the user re-pinning it.

export const SIGNALS = [
  "out_of_range",
  "width_off_target",
  "idle_above",
  "fees_over_gas",
  "recenter_churn",
  "apr_gap",
  "oracle_stale",
  "heartbeat",
] as const;
export type SignalName = (typeof SIGNALS)[number];

export const ACTIONS = ["recenter", "allocate_idle", "reinvest", "claim", "move", "notify", "hold"] as const;
export type ActionName = (typeof ACTIONS)[number];

/** The parameters each signal is read with; a strategy that enables a signal must declare them. */
export const SIGNAL_PARAMS: Record<SignalName, readonly string[]> = {
  out_of_range: ["hysteresisFrac", "dwellMin"],
  width_off_target: ["ratioAbove", "ratioBelow"],
  idle_above: ["minUsd"],
  fees_over_gas: ["multiple"],
  recenter_churn: ["perDay"],
  apr_gap: ["minGainPts"],
  oracle_stale: [],
  heartbeat: ["hours"],
};

/** Width parameters a strategy that recenters must declare. */
export const WIDTH_PARAMS = ["sigmas", "volWindowHours", "horizonHours", "minSpacings", "maxPct"] as const;

export const GUIDANCE_MAX_BYTES = 8192;

const Param = z
  .object({ default: z.number(), min: z.number(), max: z.number() })
  .strict()
  .refine((p) => p.min <= p.default && p.default <= p.max, "needs min ≤ default ≤ max");
export type Param = z.infer<typeof Param>;

const Params = z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/), Param);

const Signal = z
  .object({
    mode: z.enum(["rule", "judge"]),
    /** `envelop-signals` is reserved for the hosted signal server (x402); v1 engines run `local` only. */
    source: z.enum(["local", "envelop-signals"]).default("local"),
    params: Params.default({}),
  })
  .strict();

export const StrategySchema = z
  .object({
    schema: z.literal("envelop.strategy/1"),
    id: z.string().regex(/^[a-z0-9-]+\/[a-z0-9-]+$/, "publisher/name"),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    publisher: z.string().min(1).max(64),
    title: z.string().min(1).max(80),
    requires: z
      .object({
        "envelop-mcp-lp": z.string().min(1),
        managerTypes: z.array(z.enum(["stable", "volatile"])).min(1),
      })
      .strict(),
    appliesTo: z.object({ chains: z.array(z.number().int().positive()).optional() }).strict().optional(),
    objective: z
      .object({ kind: z.enum(["follow_price", "compound", "yield_seek", "custom"]), text: z.string().max(600) })
      .strict(),
    signals: z.partialRecord(z.enum(SIGNALS), Signal),
    actions: z.array(z.enum(ACTIONS)).min(1),
    width: Params.optional(),
    economics: Params.default({}),
    budget: z
      .object({
        opsPerDay: z.number().int().positive(),
        gasUsdPerDay: z.record(z.string().regex(/^\d+$/), z.number().nonnegative()).default({}),
      })
      .strict(),
    escalate: z.array(z.enum(["firstOpOnChain", "breaker", "budgetExhausted"])).default([]),
    guidance: z.literal("STRATEGY.md"),
  })
  .strict()
  .superRefine((s, ctx) => {
    for (const [name, sig] of Object.entries(s.signals) as [SignalName, z.infer<typeof Signal>][]) {
      for (const p of SIGNAL_PARAMS[name]) {
        if (!sig.params[p]) ctx.addIssue({ code: "custom", path: ["signals", name, "params", p], message: `signal ${name} needs parameter ${p}` });
      }
      if (sig.source !== "local") {
        ctx.addIssue({ code: "custom", path: ["signals", name, "source"], message: "only local signals run in v1; envelop-signals is reserved" });
      }
    }
    if (s.actions.includes("recenter")) {
      for (const p of WIDTH_PARAMS) {
        if (!s.width?.[p]) ctx.addIssue({ code: "custom", path: ["width", p], message: `recenter needs width parameter ${p}` });
      }
    }
    if (!s.actions.includes("hold")) ctx.addIssue({ code: "custom", path: ["actions"], message: "every strategy must allow hold" });
  });
export type StrategyFile = z.infer<typeof StrategySchema>;

// ---- semver, the subset a `requires` range needs ----

const parseVersion = (v: string) => {
  const m = v.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) throw new Error(`not a version: ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])] as const;
};
const cmp = (a: readonly number[], b: readonly number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** `>=1.6.0 <2.0.0`, `^1.6.0`, `~1.6.0`, `1.6.0`, `*` — space-separated, all must hold. */
export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version);
  return range
    .trim()
    .split(/\s+/)
    .every((c) => {
      if (c === "*" || c === "") return true;
      const m = c.match(/^(>=|<=|>|<|=|\^|~)?(.+)$/)!;
      const op = m[1] ?? "=";
      const r = parseVersion(m[2]);
      const d = cmp(v, r);
      switch (op) {
        case ">=":
          return d >= 0;
        case "<=":
          return d <= 0;
        case ">":
          return d > 0;
        case "<":
          return d < 0;
        case "=":
          return d === 0;
        case "^":
          return d >= 0 && (r[0] > 0 ? v[0] === r[0] : v[0] === 0 && v[1] === r[1]);
        case "~":
          return d >= 0 && v[0] === r[0] && v[1] === r[1];
      }
      return false;
    });
}

// ---- loading ----

const here = dirname(fileURLToPath(import.meta.url));
/** Bundled strategies: next to server.ts from source, one level up from dist/server.mjs. */
export const bundledStrategiesDir: string | null =
  [join(here, "strategies"), join(here, "..", "strategies")].find((d) => existsSync(join(d, "envelop"))) ?? null;

export type ResolvedStrategy = {
  id: string;
  version: string;
  title: string;
  /** Where it was read from. */
  dir: string;
  /** sha256 over strategy.json, a 0 byte, and STRATEGY.md — what a user pins. */
  sha256: string;
  file: StrategyFile;
  guidance: string;
  objective: StrategyFile["objective"];
  actions: ReadonlySet<ActionName>;
  /** Enabled signals with their resolved parameter values. */
  signals: Partial<Record<SignalName, { mode: "rule" | "judge"; params: Record<string, number> }>>;
  width: Record<string, number>;
  economics: Record<string, number>;
  budget: { opsPerDay: number; gasUsdPerDay: Record<string, number> };
  escalate: ReadonlySet<string>;
  /** Overrides that were outside [min, max] and were clamped, for the journal. */
  clamped: string[];
  /** A catalogue strategy's origin and pools (`source.json`), when it was installed with `strategy add`. */
  source?: StrategySource;
};

export type LoadOptions = {
  /** This package's version, checked against `requires`. */
  packageVersion: string;
  managerType: "stable" | "volatile";
  chainId?: number;
  /** Refuse unless the files hash to this. */
  sha256?: string;
  /** `signals.<name>.<param>`, `width.<param>` or `economics.<param>` → value. */
  set?: Record<string, number>;
  /** The user's own budget; the result is the tighter of the two. */
  budget?: { opsPerDay?: number; gasUsdPerDay?: Record<string, number> };
  /** Directory for bundled ids; defaults to the package's own. */
  bundledDir?: string | null;
  /** Directory for installed catalogue strategies; defaults to {@link userStrategiesDir}. */
  userDir?: string;
};

export class StrategyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StrategyError";
  }
}

/**
 * Where `strategy add` puts strategies fetched from a catalogue (task_230): next to autopilot.json, as
 * `strategies/think-tank/<slug>/`. ENVELOP_STRATEGIES_DIR overrides it.
 */
export function userStrategiesDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return env.ENVELOP_STRATEGIES_DIR || join(dirname(defaultAutopilotPath(env, platform)), "strategies");
}

/** `think-tank/<slug>` — a Think Tank strategy installed with `strategy add`. */
export const THINK_TANK_REF = /^think-tank\/[a-z0-9][a-z0-9-]{0,199}$/;

/**
 * What `strategy add` records next to the two files (`source.json`): where they came from and the pools
 * the factory's manager template names. Not part of the hash — the hash covers what the engine runs.
 */
export const StrategySourceSchema = z.object({
  schema: z.literal("envelop-mcp-lp.strategy-source/1"),
  id: z.string(),
  version: z.string().nullable(),
  chainId: z.number().int().positive(),
  managerType: z.enum(["stable", "volatile"]),
  pools: z.array(z.string().regex(/^0x[0-9a-fA-F]{64}$/)).min(1),
  operatorRequired: z.boolean(),
  sha256: z.string(),
  card: z.string().optional(),
  page: z.string().optional(),
  expiresAt: z.string().nullable().optional(),
  fetchedAt: z.string(),
});
export type StrategySource = z.infer<typeof StrategySourceSchema>;

function readSource(dir: string): StrategySource | undefined {
  const f = join(dir, "source.json");
  if (!existsSync(f)) return undefined;
  try {
    const r = StrategySourceSchema.safeParse(JSON.parse(readFileSync(f, "utf8")));
    return r.success ? r.data : undefined;
  } catch {
    return undefined;
  }
}

/** A bundled id (`envelop/follow-price`), an installed `think-tank/<slug>`, or a path to a strategy directory. */
export function strategyDir(ref: string, bundledDir: string | null = bundledStrategiesDir, userDir: string = userStrategiesDir()): string {
  if (THINK_TANK_REF.test(ref) && !existsSync(ref)) {
    const dir = join(userDir, ref);
    if (!existsSync(join(dir, "strategy.json"))) {
      throw new StrategyError(`strategy ${ref} is not installed — run \`depilot-operator strategy add ${ref}\` first`);
    }
    return dir;
  }
  if (/^[a-z0-9-]+\/[a-z0-9-]+$/.test(ref) && !existsSync(ref)) {
    if (!bundledDir) throw new StrategyError(`bundled strategies not found next to this package; cannot resolve ${ref}`);
    const dir = join(bundledDir, ref);
    if (!existsSync(join(dir, "strategy.json"))) throw new StrategyError(`no bundled strategy ${ref}`);
    return dir;
  }
  return ref;
}

export function hashStrategy(json: Buffer, md: Buffer): string {
  return createHash("sha256").update(json).update(Buffer.from([0])).update(md).digest("hex");
}

const values = (p: Record<string, Param> | undefined) => Object.fromEntries(Object.entries(p ?? {}).map(([k, v]) => [k, v.default]));

export function loadStrategy(ref: string, opts: LoadOptions): ResolvedStrategy {
  const dir = strategyDir(ref, opts.bundledDir === undefined ? bundledStrategiesDir : opts.bundledDir, opts.userDir ?? userStrategiesDir());
  let json: Buffer;
  let md: Buffer;
  try {
    json = readFileSync(join(dir, "strategy.json"));
    md = readFileSync(join(dir, "STRATEGY.md"));
  } catch (e) {
    throw new StrategyError(`strategy ${ref}: ${(e as Error).message}`);
  }
  if (md.length > GUIDANCE_MAX_BYTES) throw new StrategyError(`strategy ${ref}: STRATEGY.md is ${md.length} bytes, the limit is ${GUIDANCE_MAX_BYTES}`);
  const sha256 = hashStrategy(json, md);
  if (opts.sha256 && opts.sha256.toLowerCase() !== sha256) {
    throw new StrategyError(`strategy ${ref} changed: its files hash to ${sha256}, the config pins ${opts.sha256}. Review it and pin the new hash.`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(json.toString("utf8"));
  } catch (e) {
    throw new StrategyError(`strategy ${ref}: strategy.json is not JSON (${(e as Error).message})`);
  }
  const parsed = StrategySchema.safeParse(raw);
  if (!parsed.success) {
    const why = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new StrategyError(`strategy ${ref} is invalid: ${why}`);
  }
  const file = parsed.data;

  if (!satisfies(opts.packageVersion, file.requires["envelop-mcp-lp"])) {
    throw new StrategyError(`strategy ${file.id} ${file.version} needs envelop-mcp-lp ${file.requires["envelop-mcp-lp"]}; this is ${opts.packageVersion}`);
  }
  if (!file.requires.managerTypes.includes(opts.managerType)) {
    throw new StrategyError(`strategy ${file.id} is for ${file.requires.managerTypes.join("/")} managers, not ${opts.managerType}`);
  }
  if (opts.chainId !== undefined && file.appliesTo?.chains && !file.appliesTo.chains.includes(opts.chainId)) {
    throw new StrategyError(`strategy ${file.id} does not apply to chain ${opts.chainId}`);
  }

  const source = readSource(dir);
  if (source && opts.chainId !== undefined && source.chainId !== opts.chainId) {
    throw new StrategyError(`strategy ${file.id} runs on chain ${source.chainId}, not ${opts.chainId}`);
  }

  const signals: ResolvedStrategy["signals"] = {};
  for (const [name, sig] of Object.entries(file.signals) as [SignalName, NonNullable<StrategyFile["signals"][SignalName]>][]) {
    signals[name] = { mode: sig.mode, params: values(sig.params) };
  }
  const width = values(file.width);
  const economics = values(file.economics);

  const clamped: string[] = [];
  for (const [key, value] of Object.entries(opts.set ?? {})) {
    const parts = key.split(".");
    let spec: Param | undefined;
    let target: Record<string, number> | undefined;
    let pname: string | undefined;
    if (parts[0] === "signals" && parts.length === 3) {
      spec = file.signals[parts[1] as SignalName]?.params[parts[2]];
      target = signals[parts[1] as SignalName]?.params;
      pname = parts[2];
    } else if ((parts[0] === "width" || parts[0] === "economics") && parts.length === 2) {
      spec = (parts[0] === "width" ? file.width : file.economics)?.[parts[1]];
      target = parts[0] === "width" ? width : economics;
      pname = parts[1];
    }
    if (!spec || !target || !pname) throw new StrategyError(`strategy ${file.id} has no parameter ${key}`);
    if (!Number.isFinite(value)) throw new StrategyError(`${key} must be a number`);
    const v = Math.min(spec.max, Math.max(spec.min, value));
    if (v !== value) clamped.push(`${key} ${value} → ${v} (allowed ${spec.min}…${spec.max})`);
    target[pname] = v;
  }

  const gas: Record<string, number> = { ...file.budget.gasUsdPerDay };
  for (const [chain, usd] of Object.entries(opts.budget?.gasUsdPerDay ?? {})) gas[chain] = gas[chain] === undefined ? usd : Math.min(gas[chain], usd);

  return {
    id: file.id,
    version: file.version,
    title: file.title,
    dir,
    sha256,
    file,
    guidance: md.toString("utf8"),
    objective: file.objective,
    actions: new Set(file.actions),
    signals,
    width,
    economics,
    budget: {
      opsPerDay: Math.min(file.budget.opsPerDay, opts.budget?.opsPerDay ?? Infinity),
      gasUsdPerDay: gas,
    },
    escalate: new Set(file.escalate),
    clamped,
    ...(source ? { source } : {}),
  };
}
