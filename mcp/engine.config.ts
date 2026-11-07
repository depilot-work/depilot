import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAddress, type Address } from "viem";
import { z } from "zod";

// The autopilot's own settings (task_201): which managers it runs, with which strategy, in which mode,
// who decides a `judge` signal, and where notifications go. Separate from the MCP config on purpose:
// that one says what this key MAY do (chains, RPCs, whitelist, execute on/off, policy); this one says
// what the autopilot WANTS to do. A manager missing from the MCP whitelist is refused here too.

const Address_ = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((s) => getAddress(s) as Address);

const Hex32 = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((s) => s.toLowerCase());

const Brain = z.discriminatedUnion("kind", [
  /** The strategy's rules decide; a `judge` signal holds and notifies. The default. */
  z.object({ kind: z.literal("rules") }),
  /** An open Claude Code session tails the journal (Monitor) and decides through execute_candidate. */
  z.object({ kind: z.literal("session"), holdAfterMin: z.number().positive().default(60) }),
  /** A model behind an API key decides `judge` signals (task_206). */
  z.object({
    kind: z.literal("api"),
    provider: z.enum(["anthropic"]).default("anthropic"),
    model: z.string().default("claude-haiku-5-5"),
    apiKeyEnv: z.string().default("ANTHROPIC_API_KEY"),
    maxCallsPerDay: z.number().int().positive().default(24),
    baseUrl: z.url().default("https://api.anthropic.com"),
  }),
]);
export type BrainConfig = z.infer<typeof Brain>;

const ManagerRun = z.object({
  chainId: z.number().int().positive(),
  address: Address_,
  /** A bundled id (`envelop/follow-price`) or a path to a strategy directory. */
  strategy: z.string().min(1),
  /** Pin: refuse to run if the strategy's files no longer hash to this. */
  sha256: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .optional(),
  /** Parameter overrides, clamped to the strategy's bounds: `signals.out_of_range.dwellMin`, `width.sigmas`… */
  set: z.record(z.string(), z.number()).default({}),
  /** Overrides the global mode for this manager. */
  mode: z.enum(["propose", "live"]).optional(),
  label: z.string().max(40).optional(),
  /**
   * The positions this strategy runs (task_230): those in `pools`, and of them only `salts` when given.
   * Every other position of the manager is left alone — the owner may run other pools, or other
   * positions in the same pool, by hand. Absent: a catalogue strategy's own pools (source.json), or,
   * for a bundled strategy, the whole manager as before. A recenter keeps a position's salt, so a list
   * of salts stays true.
   */
  scope: z
    .object({
      pools: z.array(Hex32).min(1),
      salts: z.array(Hex32).min(1).optional(),
    })
    .strict()
    .optional(),
});
export type ManagerRun = z.infer<typeof ManagerRun>;

export const AutopilotSchema = z.object({
  /** propose: decide and simulate, never send. live: send. */
  mode: z.enum(["propose", "live"]).default("propose"),
  /** Minutes between passes when `run` loops (`--loop`); a timer sets its own. */
  intervalMin: z.number().positive().default(10),
  /** Present ⇒ a pass exits at once. */
  stopFile: z.string().optional(),
  /** The hosted insight: USD prices, gas, position history. */
  insight: z.object({ origin: z.url().default("https://unisafe.envelop.is") }).prefault({}),
  brain: Brain.default({ kind: "rules" }),
  notify: z
    .object({
      telegram: z
        .object({
          /** A file with TG_TOKEN=… and TG_CHAT=… lines (0600); or the two env vars. */
          envFile: z.string().optional(),
          tokenEnv: z.string().default("TG_TOKEN"),
          chatEnv: z.string().default("TG_CHAT"),
        })
        .optional(),
      /** Repeating notes (a held candidate, a refusal) go out once per this many hours. */
      throttleHours: z.number().positive().default(6),
      summaryHourUtc: z.number().int().min(0).max(23).default(8),
    })
    .prefault({}),
  limits: z
    .object({
      /** The user's budget; the effective one is the tighter of this and each strategy's. */
      opsPerDay: z.number().int().positive().optional(),
      gasUsdPerDay: z.record(z.string(), z.number().nonnegative()).default({}),
      /** chainId → gwei above which a pass only observes. */
      maxGasGwei: z.record(z.string(), z.number().positive()).default({ "1": 15, "130": 1, "8453": 1, "42161": 1 }),
      /** Consecutive failed sends on one manager before it is frozen. */
      breakerFailures: z.number().int().positive().default(2),
    })
    .prefault({}),
  managers: z.array(ManagerRun).default([]),
});
export type AutopilotSettings = z.infer<typeof AutopilotSchema>;

export function defaultAutopilotPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.ENVELOP_AUTOPILOT_CONFIG) return env.ENVELOP_AUTOPILOT_CONFIG;
  if (platform === "win32") return join(env.APPDATA || join(homedir(), "AppData", "Roaming"), "envelop-mcp-lp", "autopilot.json");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "envelop-mcp-lp", "autopilot.json");
}

export function loadAutopilotSettings(path: string): AutopilotSettings {
  if (!existsSync(path)) throw new Error(`No autopilot config at ${path}. Create one (see /setup-autopilot or the skill's references/autopilot.md).`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`${path} is not JSON: ${(e as Error).message}`);
  }
  const parsed = AutopilotSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${path} is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}
