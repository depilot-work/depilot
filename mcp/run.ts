import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform as osPlatform, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expandHome, findConfigPath, loadConfig, type McpConfig } from "./config.js";
import { resolveOperatorAccount } from "./signer.js";
import { Runtime } from "./runtime.js";
import { redactUrls } from "./json.js";
import { openEngineStore, managerKey } from "./engine.store.js";
import { defaultAutopilotPath, loadAutopilotSettings, type AutopilotSettings } from "./engine.config.js";
import { InsightClient } from "./engine.observe.js";
import { runPass, rulesBrain, sessionBrain, type Brain } from "./engine.run.js";
import { apiBrain } from "./engine.brain.js";
import { pickActiveFile, walletDir } from "./wallet.js";
import { backendFor, writeSecret } from "./secrets.js";
import { addThinkTankStrategy, bindManager } from "./thinkTank.js";
import { StrategySourceSchema, userStrategiesDir } from "./strategy.js";

// The executor's command line (task_203). Same package, same bundle as the MCP server:
//
//   depilot-operator run [--once | --loop] [--summary] [--autopilot <file>] [--config <mcp.json>] [--rpc-env <file>]
//   depilot-operator autopilot install [--interval <min>] | uninstall | status | password | unfreeze <chainId> <manager> | reset-nonce <chainId>
//   depilot-operator strategy add think-tank/<slug> [--manager <0x…> [--salts <0x…,0x…>] [--mode propose|live]] | list
//
// `run --once` is what a timer starts; `--loop` is for a terminal or a container. The MCP config says
// what the key may do, autopilot.json what the autopilot wants to do (engine.config.ts).

const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
}

/** KEY=VALUE lines into process.env (quotes stripped; existing variables win). For RPC keys under a timer. */
export function loadEnvFile(path: string, env: NodeJS.ProcessEnv = process.env) {
  for (const line of readFileSync(expandHome(path), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || env[m[1]] !== undefined) continue;
    env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

export function telegramNotifier(s: AutopilotSettings, env: NodeJS.ProcessEnv = process.env, fetchFn: typeof fetch = fetch) {
  const t = s.notify.telegram;
  if (!t) return async (_text: string) => {};
  let token = env[t.tokenEnv];
  let chat = env[t.chatEnv];
  if (t.envFile) {
    try {
      for (const line of readFileSync(expandHome(t.envFile), "utf8").split("\n")) {
        const m = line.match(/^\s*([A-Z_]+)=["']?([^"'\s]+)/);
        if (m?.[1] === t.tokenEnv) token = m[2];
        if (m?.[1] === t.chatEnv) chat = m[2];
      }
    } catch {
      /* no file → journal only */
    }
  }
  return async (text: string) => {
    if (!token || !chat) return;
    try {
      await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chat, text: text.slice(0, 4000), disable_web_page_preview: true }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      /* best effort: the journal has it */
    }
  };
}

function brainFor(s: AutopilotSettings, notify: (t: string) => Promise<void>): Brain {
  if (s.brain.kind === "session") return sessionBrain;
  if (s.brain.kind === "api") return apiBrain(s.brain, { notify });
  return rulesBrain;
}

async function runCommand(argv: string[], version: string) {
  // Not `--env-file`: Node 20 takes that flag for itself even after the script name, and fails on it.
  const envFile = flag(argv, "--rpc-env");
  if (envFile) loadEnvFile(envFile);
  const settingsPath = expandHome(flag(argv, "--autopilot") ?? defaultAutopilotPath());
  const settings = loadAutopilotSettings(settingsPath);
  const mcp = loadConfig(argv);
  if (!mcp) throw new Error(`No MCP config (looked in ${findConfigPath(argv).searched.join(", ")}).`);
  const store = openEngineStore(mcp, "run");
  if (!store) throw new Error("The engine is disabled in the MCP config (engine.enabled: false); the executor needs its state.");
  // The keystore is unlocked BEFORE any lock is taken: scrypt blocks the event loop for a second or more.
  const { account, source, warnings } = resolveOperatorAccount(mcp);
  for (const w of warnings) log(`warning: ${w}`);
  const runtime = new Runtime(mcp, account, source, store);
  const notify = telegramNotifier(settings);
  const brain = brainFor(settings, notify);
  const insight = new InsightClient(settings.insight.origin);

  const once = async () => {
    const r = await runPass({ settings, mcp, runtime, store, insight, notify, brain, packageVersion: version, now: Date.now(), log, summary: argv.includes("--summary") });
    log(
      `pass done (${settings.mode}): ` +
        r.managers.map((m) => `${m.label} ${m.inRange}/${m.positions} in range${m.sent ? ` SENT ${m.sent}` : ""}${m.blocked ? ` [${m.blocked}]` : ""}${m.error ? ` ERROR ${m.error}` : ""}`).join("; "),
    );
  };
  if (!argv.includes("--loop")) return once();
  for (;;) {
    try {
      await once();
    } catch (e) {
      log(`pass failed: ${redactUrls((e as Error).message)}`);
    }
    await new Promise((r) => setTimeout(r, settings.intervalMin * 60_000));
  }
}

// ---- install ----

export type InstallPlan = { files: { path: string; content: string }[]; commands: string[][]; notes: string[] };

const LABEL = "is.envelop.mcp-lp.autopilot";
// Timer, task and log names keep the pre-rebrand id (task_322): uninstall and status find installed ones by it.
const UNIT = "envelop-mcp-lp-autopilot";

/** systemd --user service + timer (Linux). */
export function systemdUnits(args: { node: string; bundle: string; runArgs: string[]; intervalMin: number; home: string }): InstallPlan {
  const dir = join(args.home, ".config", "systemd", "user");
  const q = (s: string) => (/[\s"\\]/.test(s) ? `"${s.replace(/(["\\])/g, "\\$1")}"` : s);
  return {
    files: [
      {
        path: join(dir, `${UNIT}.service`),
        content: [
          "[Unit]",
          "Description=envelop-mcp-lp autopilot: one pass",
          "After=network-online.target",
          "",
          "[Service]",
          "Type=oneshot",
          `ExecStart=${[args.node, args.bundle, "run", "--once", ...args.runArgs].map(q).join(" ")}`,
          // Long enough to wait out the send lock and a slow receipt, short enough to free the next tick.
          "TimeoutStartSec=15min",
          "",
        ].join("\n"),
      },
      {
        path: join(dir, `${UNIT}.timer`),
        content: [
          "[Unit]",
          `Description=envelop-mcp-lp autopilot every ${args.intervalMin} min`,
          "",
          "[Timer]",
          `OnCalendar=*:0/${args.intervalMin}`,
          "Persistent=true",
          "RandomizedDelaySec=30",
          "",
          "[Install]",
          "WantedBy=timers.target",
          "",
        ].join("\n"),
      },
    ],
    commands: [
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", "--now", `${UNIT}.timer`],
    ],
    notes: [
      "A user timer runs only while you are logged in unless lingering is on: `loginctl enable-linger $USER` (may need sudo).",
      `Logs: journalctl --user -u ${UNIT}.service`,
    ],
  };
}

/** A LaunchAgent with StartInterval (macOS). */
export function launchdPlist(args: { node: string; bundle: string; runArgs: string[]; intervalMin: number; home: string; uid: number }): InstallPlan {
  const path = join(args.home, "Library", "LaunchAgents", `${LABEL}.plist`);
  const logDir = join(args.home, "Library", "Logs", "envelop-mcp-lp");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const argsXml = [args.node, args.bundle, "run", "--once", ...args.runArgs].map((a) => `    <string>${esc(a)}</string>`).join("\n");
  return {
    files: [
      {
        path,
        content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argsXml}
  </array>
  <key>StartInterval</key><integer>${args.intervalMin * 60}</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${esc(join(logDir, "autopilot.log"))}</string>
  <key>StandardErrorPath</key><string>${esc(join(logDir, "autopilot.log"))}</string>
</dict>
</plist>
`,
      },
    ],
    commands: [
      ["mkdir", "-p", logDir],
      ["launchctl", "bootout", `gui/${args.uid}/${LABEL}`],
      ["launchctl", "bootstrap", `gui/${args.uid}`, path],
    ],
    notes: ["Runs while you are logged in (the login keychain is available then). A sleeping Mac skips intervals and runs once on wake."],
  };
}

/** A Task Scheduler task from XML (Windows): no battery limits, one instance at a time. */
export function windowsTask(args: { node: string; bundle: string; runArgs: string[]; intervalMin: number; xmlPath: string; user: string }): InstallPlan {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const argStr = [args.bundle, "run", "--once", ...args.runArgs].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");
  const xml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>envelop-mcp-lp autopilot: one pass every ${args.intervalMin} min</Description></RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
      <Repetition><Interval>PT${args.intervalMin}M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
    </TimeTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>${esc(args.user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT15M</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author"><Exec><Command>${esc(args.node)}</Command><Arguments>${esc(argStr)}</Arguments></Exec></Actions>
</Task>
`;
  return {
    files: [{ path: args.xmlPath, content: xml }],
    commands: [["schtasks", "/Create", "/XML", args.xmlPath, "/TN", "envelop-mcp-lp autopilot", "/F"]],
    notes: [
      "The task runs while you are logged on (InteractiveToken) — that is also what lets it read a DPAPI-stored password.",
    ],
  };
}

function stableHome(): string {
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "envelop-mcp-lp", "app");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "envelop-mcp-lp", "app");
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "envelop-mcp-lp", "app");
}

/**
 * Copy the running package (dist/, plugin/, strategies/) out of wherever it runs from — an npx cache is
 * wiped without notice — into a per-user directory the unit can point at for good.
 */
function installCopy(): string {
  const bundle = fileURLToPath(import.meta.url);
  if (!bundle.endsWith(".mjs")) throw new Error("autopilot install runs from the published bundle (npx @envelop/mcp-lp autopilot install), not from source.");
  const pkgRoot = resolve(dirname(bundle), "..");
  const dest = stableHome();
  rmSync(dest, { recursive: true, force: true });
  for (const d of ["dist", "plugin", "strategies"]) if (existsSync(join(pkgRoot, d))) cpSync(join(pkgRoot, d), join(dest, d), { recursive: true });
  for (const f of ["package.json", "README.md"]) if (existsSync(join(pkgRoot, f))) cpSync(join(pkgRoot, f), join(dest, f));
  return join(dest, "dist", basename(bundle));
}

function installPlan(argv: string[]): InstallPlan {
  const intervalMin = Number(flag(argv, "--interval") ?? 10);
  if (!(intervalMin >= 1 && intervalMin <= 60)) throw new Error("--interval must be 1…60 minutes");
  const runArgs: string[] = [];
  const cfg = findConfigPath(argv);
  runArgs.push("--config", cfg.path);
  runArgs.push("--autopilot", expandHome(flag(argv, "--autopilot") ?? defaultAutopilotPath()));
  const envFile = flag(argv, "--rpc-env");
  if (envFile) runArgs.push("--rpc-env", resolve(expandHome(envFile)));
  const bundle = argv.includes("--dry") ? fileURLToPath(import.meta.url) : installCopy();
  const node = process.execPath;
  if (process.platform === "linux") return systemdUnits({ node, bundle, runArgs, intervalMin, home: homedir() });
  if (process.platform === "darwin") return launchdPlist({ node, bundle, runArgs, intervalMin, home: homedir(), uid: userInfo().uid });
  if (process.platform === "win32") {
    return windowsTask({ node, bundle, runArgs, intervalMin, xmlPath: join(stableHome(), "..", "autopilot-task.xml"), user: `${process.env.USERDOMAIN ?? ""}\\${userInfo().username}` });
  }
  throw new Error(`No scheduler support for ${process.platform}; run \`depilot-operator run --loop\` under your own supervisor.`);
}

function applyPlan(plan: InstallPlan, dry: boolean) {
  for (const f of plan.files) {
    console.log(`${dry ? "would write" : "write"} ${f.path}`);
    if (dry) console.log(f.content);
    else {
      mkdirSync(dirname(f.path), { recursive: true });
      // Windows Task Scheduler reads the XML as UTF-16 (it says so in its own header).
      writeFileSync(f.path, f.path.endsWith(".xml") ? Buffer.from(`\ufeff${f.content}`, "utf16le") : f.content);
    }
  }
  for (const c of plan.commands) {
    console.log(`${dry ? "would run" : "run"}: ${c.join(" ")}`);
    if (dry) continue;
    try {
      execFileSync(c[0], c.slice(1), { stdio: "inherit", timeout: 60_000 });
    } catch (e) {
      // `launchctl bootout` of a job that is not loaded fails, and that is fine.
      if (!(c[0] === "launchctl" && c[1] === "bootout")) throw e;
    }
  }
  for (const n of plan.notes) console.log(`note: ${n}`);
}

async function readLine(prompt: string): Promise<string> {
  process.stderr.write(prompt);
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) {
    chunks.push(c as Buffer);
    if (Buffer.concat(chunks).includes(10)) break;
  }
  return Buffer.concat(chunks).toString("utf8").split(/\r?\n/)[0];
}

async function autopilotCommand(argv: string[]) {
  const [sub, ...rest] = argv;
  const dry = rest.includes("--dry");
  switch (sub) {
    case "install":
      return applyPlan(installPlan(rest), dry);
    case "uninstall": {
      if (process.platform === "linux") {
        applyPlan({ files: [], commands: [["systemctl", "--user", "disable", "--now", `${UNIT}.timer`]], notes: [] }, dry);
        for (const f of [`${UNIT}.service`, `${UNIT}.timer`]) rmSync(join(homedir(), ".config", "systemd", "user", f), { force: true });
      } else if (process.platform === "darwin") {
        applyPlan({ files: [], commands: [["launchctl", "bootout", `gui/${userInfo().uid}/${LABEL}`]], notes: [] }, dry);
        rmSync(join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`), { force: true });
      } else if (process.platform === "win32") {
        applyPlan({ files: [], commands: [["schtasks", "/Delete", "/TN", "envelop-mcp-lp autopilot", "/F"]], notes: [] }, dry);
      }
      return;
    }
    case "status": {
      const mcp = loadConfig(rest);
      const store = mcp && openEngineStore(mcp, "cli");
      if (!store) throw new Error("No MCP config or the engine is disabled.");
      const s = store.read();
      console.log(`state: ${store.dir}`);
      console.log(`last pass: ${s.heartbeat ? new Date(s.heartbeat).toISOString() : "never"}`);
      for (const [k, m] of Object.entries(s.managers)) {
        console.log(`${k}: ${m.ops.filter((t) => Date.now() - t < 86_400_000).length} ops in 24 h${m.frozen ? `, FROZEN: ${m.frozen.reason}` : ""}`);
      }
      for (const [k, u] of Object.entries(s.unconfirmed)) {
        console.log(`${k}: send ${u.tx} (${u.action}) not confirmed since ${new Date(u.at).toISOString()} — the next pass settles it`);
      }
      for (const e of store.journal(Math.max(0, s.journalSeq - 15), 15).events) {
        console.log(`#${e.seq} ${new Date(e.t).toISOString()} ${e.kind} ${e.action ?? ""} ${e.reason ?? e.error ?? e.tx ?? ""}`.slice(0, 220));
      }
      return;
    }
    case "unfreeze": {
      const [chainId, manager] = rest.filter((a) => !a.startsWith("--"));
      const mcp = loadConfig(rest.slice(2));
      const store = mcp && openEngineStore(mcp, "cli");
      if (!store || !chainId || !manager) throw new Error("usage: autopilot unfreeze <chainId> <manager>");
      await store.update((s) => {
        const m = s.managers[managerKey(Number(chainId), manager)];
        if (m) {
          delete m.frozen;
          m.failures = 0;
        }
      });
      await store.append([{ kind: "notify", chainId: Number(chainId), manager, reason: "unfrozen by hand" }]);
      console.log("unfrozen");
      return;
    }
    case "reset-nonce": {
      // task_211: forget the nonces this key recorded on a chain (and an unsettled send there), so the
      // next send takes the node's pending count. For a hole the executor could not settle on its own.
      const [chainId] = rest.filter((a) => !a.startsWith("--"));
      const mcp = loadConfig(rest.slice(1));
      const store = mcp && openEngineStore(mcp, "cli");
      if (!store || !chainId || !/^\d+$/.test(chainId)) throw new Error("usage: autopilot reset-nonce <chainId>");
      const dropped = await store.update((s) => {
        const keys = Object.keys(s.nonces).filter((k) => k.startsWith(`${chainId}:`));
        for (const k of keys) store.forgetNonce(s, Number(chainId), k.slice(chainId.length + 1));
        for (const k of Object.keys(s.unconfirmed)) if (k.startsWith(`${chainId}:`)) delete s.unconfirmed[k];
        return keys;
      });
      await store.append([{ kind: "notify", chainId: Number(chainId), reason: "nonce record reset by hand" }]);
      console.log(dropped.length ? `reset: ${dropped.join(", ")}` : "no nonce recorded on that chain");
      return;
    }
    case "password": {
      const mcp = loadConfig(rest) as McpConfig | null;
      if (!mcp) throw new Error("No MCP config.");
      const file = pickActiveFile(mcp);
      if (!file) throw new Error(`No active keystore in ${walletDir(mcp)}.`);
      const backend = backendFor();
      if (!backend) throw new Error(`No OS secret store on ${osPlatform()}; use wallet.passwordFile (chmod 600).`);
      const password = process.env.OPERATOR_KEYSTORE_PASSWORD ?? (await readLine(`Password for ${basename(file)} (stored in ${backend}): `));
      writeSecret(basename(file), password, { dir: walletDir(mcp) });
      console.log(`stored in ${backend}. Set "wallet": { "passwordStore": "os" } in ${mcp.configPath}.`);
      return;
    }
    default:
      throw new Error("usage: depilot-operator autopilot install [--interval 10] [--rpc-env f] [--dry] | uninstall | status | password | unfreeze <chainId> <manager> | reset-nonce <chainId>");
  }
}

const STRATEGY_USAGE =
  "usage: depilot-operator strategy add think-tank/<slug> [--manager <0x…> [--salts <0x…,0x…>] [--mode propose|live]] [--autopilot <file>] | list";

/**
 * `strategy add` (task_230): install an Envelop Think Tank strategy, checked against the shelf's hash;
 * with --manager, also write the manager's autopilot.json entry — the strategy, the pinned hash, and the
 * positions it runs (the strategy's pools, or only --salts in them). `strategy list`: what is installed.
 */
export async function strategyCommand(argv: string[], version: string, out: (s: string) => void = console.log): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub === "list") {
    const root = join(userStrategiesDir(), "think-tank");
    const dirs = existsSync(root) ? readdirSync(root).filter((d) => !d.includes(".tmp-")).sort() : [];
    if (!dirs.length) return out(`No catalogue strategies installed (${root}).`);
    for (const d of dirs) {
      try {
        const src = StrategySourceSchema.parse(JSON.parse(readFileSync(join(root, d, "source.json"), "utf8")));
        out(`think-tank/${d}  chain ${src.chainId}  ${src.managerType}  sha256 ${src.sha256}  fetched ${src.fetchedAt}${src.expiresAt ? `  expires ${src.expiresAt}` : ""}`);
      } catch {
        out(`think-tank/${d}  (no readable source.json)`);
      }
    }
    return;
  }
  if (sub !== "add" || !rest[0] || rest[0].startsWith("--")) throw new Error(STRATEGY_USAGE);
  const manager = flag(rest, "--manager");
  const saltsArg = flag(rest, "--salts");
  const mode = flag(rest, "--mode");
  if (manager !== undefined && !/^0x[0-9a-fA-F]{40}$/.test(manager)) throw new Error(`--manager: not an address (${manager})`);
  if (mode !== undefined && mode !== "propose" && mode !== "live") throw new Error("--mode is propose or live");
  const salts = saltsArg?.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (salts?.some((x) => !/^0x[0-9a-f]{64}$/.test(x))) throw new Error("--salts: comma-separated 32-byte hex salts");
  if ((salts || mode) && !manager) throw new Error("--salts and --mode need --manager");

  const a = await addThinkTankStrategy({ ref: rest[0], packageVersion: version });
  out(`Installed ${a.ref} — ${a.title}`);
  out(`  ${a.dir}`);
  out(`  chain ${a.source.chainId}, ${a.source.managerType} manager, pools ${a.source.pools.join(", ")}`);
  out(`  actions: ${a.actions.join(", ")}${a.source.operatorRequired ? " — needs this key set as the manager's operator" : ""}`);
  out(`  sha256 ${a.source.sha256}`);
  const entry = {
    chainId: a.source.chainId,
    address: manager ?? "<your manager>",
    strategy: a.ref,
    sha256: a.source.sha256,
    ...(salts ? { scope: { pools: a.source.pools, salts } } : {}),
    ...(mode ? { mode: mode as "propose" | "live" } : {}),
  };
  if (!manager) {
    out("Add the manager to autopilot.json (or re-run with --manager <0x…>):");
    out(JSON.stringify(entry, null, 2));
    return;
  }
  const path = expandHome(flag(rest, "--autopilot") ?? defaultAutopilotPath());
  const { replaced } = bindManager(path, entry);
  out(`${replaced ? "Replaced" : "Added"} ${manager} on chain ${a.source.chainId} in ${path}:`);
  out(`  runs ${salts ? `positions ${salts.join(", ")}` : "every position"} in the strategy's pool${a.source.pools.length === 1 ? "" : "s"}; other positions of the manager are left alone.`);
  out(`  mode: ${mode ?? "the file's (propose unless you changed it)"}. The manager must also be whitelisted in the MCP config.`);
}

/** Entry from server.ts for the non-server subcommands. */
export async function cli(argv: string[], version: string): Promise<boolean> {
  if (argv[0] === "run") {
    await runCommand(argv.slice(1), version);
    return true;
  }
  if (argv[0] === "autopilot") {
    await autopilotCommand(argv.slice(1));
    return true;
  }
  if (argv[0] === "strategy") {
    await strategyCommand(argv.slice(1), version);
    return true;
  }
  return false;
}
