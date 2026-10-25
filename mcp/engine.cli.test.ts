import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import { apiBrain, buildRequest } from "./engine.brain.js";
import { AutopilotSchema } from "./engine.config.js";
import { launchdPlist, loadEnvFile, systemdUnits, telegramNotifier, windowsTask } from "./run.js";
import { readSecret, writeSecret } from "./secrets.js";
import { loadStrategy } from "./strategy.js";
import type { BrainInput } from "./engine.run.js";
import type { Candidate } from "./engine.decide.js";

const MANAGER = "0xd9c9b719a2ce51ac71996109c6f08d3e37597de8" as Address;
const SALT = `0x${"aa".repeat(32)}` as Hex;
const FP = loadStrategy("envelop/follow-price", { packageVersion: "1.6.0", managerType: "volatile" });
const cand = (id: string): Candidate => ({
  id,
  spec: { action: "recenter", chainId: 42161, manager: MANAGER, salt: SALT, tickLower: 0, tickUpper: 1200 },
  signal: "out_of_range",
  reason: "out 60 min",
  costUsd: 0.1,
  gainUsdPerDay: 0.2,
  judge: "recenter_churn",
});
const input = (cands: Candidate[]): BrainInput => ({
  manager: { chainId: 42161, manager: MANAGER, type: "volatile", label: "arb", positions: [], idle: [], rec: { ops: [], failures: 0 }, now: 0 },
  strategy: FP,
  candidates: cands,
  asked: ["recenter_churn: 3 recenters in 24 h"],
});
const cfg = AutopilotSchema.parse({ brain: { kind: "api" } }).brain as Extract<ReturnType<typeof AutopilotSchema.parse>["brain"], { kind: "api" }>;

function reply(body: unknown, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}
const text = (o: unknown) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(o) }] });

describe("brain C (API)", () => {
  it("offers opaque labels plus hold, and the guidance as quoted data", () => {
    const { body, labels } = buildRequest(cfg, input([cand("c_a"), cand("c_b")]));
    expect(labels).toEqual(["c1", "c2"]);
    expect(body.output_config.format.schema.properties.decision.enum).toEqual(["c1", "c2", "hold"]);
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.messages[0].content).toMatch(/<strategy_guidance>[\s\S]*Follow the price[\s\S]*<\/strategy_guidance>/);
  });
  it("maps a label back to the candidate id", async () => {
    const fetchFn = reply(text({ decision: "c2", reason: "cheaper" }));
    const b = apiBrain(cfg, { fetchFn, env: { ANTHROPIC_API_KEY: "k" } });
    expect(await b.decide(input([cand("c_a"), cand("c_b")]))).toEqual({ choice: "c_b", why: "cheaper" });
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("k");
  });
  it("holds on anything it was not offered, an error, a refusal, no key, the cap", async () => {
    const env = { ANTHROPIC_API_KEY: "k" };
    expect((await apiBrain(cfg, { fetchFn: reply(text({ decision: "c9", reason: "x" })), env }).decide(input([cand("c_a")])))?.choice).toBe("hold");
    expect(await apiBrain(cfg, { fetchFn: reply({}, 529), env }).decide(input([cand("c_a")]))).toBeUndefined();
    expect((await apiBrain(cfg, { fetchFn: reply({ stop_reason: "refusal", content: [] }), env }).decide(input([cand("c_a")])))?.choice).toBe("hold");
    expect(await apiBrain(cfg, { fetchFn: reply({}), env: {} }).decide(input([cand("c_a")]))).toBeUndefined();
    const capped = apiBrain({ ...cfg, maxCallsPerDay: 1 }, { fetchFn: reply(text({ decision: "c1", reason: "x" })), env });
    await capped.decide(input([cand("c_a")]));
    expect((await capped.decide(input([cand("c_a")])))?.why).toMatch(/daily cap/);
  });
});

describe("autopilot install units", () => {
  const base = { node: "/usr/bin/node", bundle: "/home/u/.local/share/envelop-mcp-lp/app/dist/server.mjs", runArgs: ["--config", "/home/u/my cfg.json"], intervalMin: 10 };
  it("systemd: oneshot service, timer every N minutes, quoted paths", () => {
    const p = systemdUnits({ ...base, home: "/home/u" });
    expect(p.files[0].path).toBe("/home/u/.config/systemd/user/envelop-mcp-lp-autopilot.service");
    expect(p.files[0].content).toMatch(/ExecStart=\/usr\/bin\/node \S+server\.mjs run --once --config "\/home\/u\/my cfg\.json"/);
    expect(p.files[1].content).toMatch(/OnCalendar=\*:0\/10/);
    expect(p.notes.join()).toMatch(/enable-linger/);
  });
  it("launchd: StartInterval in seconds, bootstrap into the GUI domain", () => {
    const p = launchdPlist({ ...base, home: "/Users/u", uid: 501 });
    expect(p.files[0].content).toMatch(/<integer>600<\/integer>/);
    expect(p.commands.at(-1)).toEqual(["launchctl", "bootstrap", "gui/501", "/Users/u/Library/LaunchAgents/is.envelop.mcp-lp.autopilot.plist"]);
  });
  it("Windows: XML task with no battery limits and one instance", () => {
    const p = windowsTask({ ...base, node: "C:\\node\\node.exe", xmlPath: "C:\\t.xml", user: "PC\\u" });
    expect(p.files[0].content).toMatch(/<DisallowStartIfOnBatteries>false/);
    expect(p.files[0].content).toMatch(/<MultipleInstancesPolicy>IgnoreNew/);
    expect(p.files[0].content).toMatch(/<Interval>PT10M<\/Interval>/);
    expect(p.commands[0]).toContain("/XML");
  });
});

describe("env file, Telegram, OS secret store", () => {
  it("loads KEY=VALUE without overriding what is set", () => {
    const f = join(mkdtempSync(join(tmpdir(), "env-")), ".env");
    writeFileSync(f, 'ARBITRUM_RPC_URL="https://x"\nexport MAINNET_RPC_URL=https://y\n# c\nKEEP=new\n');
    const env: NodeJS.ProcessEnv = { KEEP: "old" };
    loadEnvFile(f, env);
    expect(env).toEqual({ KEEP: "old", ARBITRUM_RPC_URL: "https://x", MAINNET_RPC_URL: "https://y" });
  });
  it("Telegram reads the token from a file and sends nothing without one", async () => {
    const f = join(mkdtempSync(join(tmpdir(), "tg-")), "tg.env");
    writeFileSync(f, "TG_TOKEN=123:abc\nTG_CHAT=-100\n");
    const fetchFn = vi.fn(async () => new Response("{}"));
    await telegramNotifier(AutopilotSchema.parse({ notify: { telegram: { envFile: f } } }), {}, fetchFn)("hi");
    expect((fetchFn.mock.calls[0] as unknown as [string])[0]).toBe("https://api.telegram.org/bot123:abc/sendMessage");
    const none = vi.fn();
    await telegramNotifier(AutopilotSchema.parse({ notify: { telegram: {} } }), {}, none)("hi");
    expect(none).not.toHaveBeenCalled();
  });
  it("passes the secret on stdin, never in argv", () => {
    const calls: { cmd: string; args: string[]; input?: string }[] = [];
    const run = (cmd: string, args: string[], input?: string) => (calls.push({ cmd, args, input }), "s3cret\n");
    writeSecret("op.json", "s3cret", { dir: "/tmp", platform: "darwin", run });
    writeSecret("op.json", "s3cret", { dir: "/tmp", platform: "linux", run });
    for (const c of calls) expect(c.args.join(" ")).not.toContain("s3cret");
    expect(readSecret("op.json", { dir: "/tmp", platform: "darwin", run })).toBe("s3cret");
    expect(readSecret("op.json", { dir: "/tmp", platform: "linux", run: () => "" })).toBeUndefined();
    expect(readSecret("op.json", { dir: "/tmp", platform: "linux", run: () => { throw new Error("no dbus"); } })).toBeUndefined();
  });
});
