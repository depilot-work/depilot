import { existsSync, readFileSync } from "node:fs";
import { erc20Abi, formatUnits, zeroAddress, type Address, type Hex } from "viem";
import { WETH_BY_CHAIN } from "@config/tokens";
import { tickFromSqrtPriceX96 } from "@/lib/format";
import { poolIdOf } from "@/lib/planner/allocate";
import { expandHome, loadConfig, type ManagerEntry } from "./config.js";
import { resolveOperatorAccount } from "./signer.js";
import { Runtime, type ChainRuntime } from "./runtime.js";
import { redactUrls } from "./json.js";
import {
  decideMove,
  decideRecenter,
  decideReinvest,
  gasUsdToday,
  inRangeTick,
  opsToday,
  type AprSample,
} from "./autopilot.decide.js";
import {
  AutopilotConfigSchema,
  loadState,
  managerKey,
  managerState,
  positionKey,
  positionState,
  prune,
  saveState,
  type AutopilotConfig,
  type AutopilotState,
  type JournalEntry,
} from "./autopilot.state.js";

// LP autopilot (task_193): one pass over every manager in the MCP config, run by a systemd timer.
//
//   Volatile: recenter a position that has stayed out of range past the margin; move a position to a
//             pool of the same manager that has paid clearly more for several samples in a row.
//   Stable:   reinvest fees once they pay for the gas several times over.
//
// No LLM in the loop: the rules are autopilot.decide.ts, the transactions are the MCP's own
// propose → simulate → execute path (same planner, same policy, same oracle guard). The contract is
// the outer fence: an operator cannot withdraw, and its swaps are checked against the price oracle.
//
// Usage: AUTOPILOT_CONFIG=~/.config/envelop-mcp-lp/autopilot.json MCP_CONFIG=… tsx autopilot.ts [--once-summary]

type Prices = Record<string, number>;
type Seen = { label: string; positions: number; authorized: boolean; blocked?: string; valueUsd?: number; feesUsd?: number; inRange: number };
type Ctx = {
  cfg: AutopilotConfig;
  state: AutopilotState;
  now: number;
  notes: { key: string; text: string }[];
  open: Set<string>;
};

const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

function loadAutopilotConfig(): AutopilotConfig {
  const path = expandHome(process.env.AUTOPILOT_CONFIG ?? "~/.config/envelop-mcp-lp/autopilot.json");
  const raw = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  return AutopilotConfigSchema.parse(raw);
}

// ---- Telegram ----

function telegram(cfg: AutopilotConfig) {
  let token: string | undefined;
  let chat: string | undefined;
  try {
    for (const line of readFileSync(expandHome(cfg.telegramEnv), "utf8").split("\n")) {
      const m = line.match(/^\s*(TG_TOKEN|TG_CHAT)=["']?([^"'\s]+)/);
      if (m?.[1] === "TG_TOKEN") token = m[2];
      if (m?.[1] === "TG_CHAT") chat = m[2];
    }
  } catch {
    /* no file → messages go to the journal only */
  }
  return async (text: string) => {
    if (!token || !chat) return;
    try {
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chat, text: text.slice(0, 4000), disable_web_page_preview: true }),
      });
    } catch {
      /* best effort: the journal still has it */
    }
  };
}

// ---- off-chain inputs ----

async function getJson<T>(url: string): Promise<T | undefined> {
  try {
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    return res.ok ? ((await res.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}

async function fetchPrices(origin: string, chainId: number): Promise<Prices> {
  const d = await getJson<{ prices?: Prices }>(`${origin}/api/prices/${chainId}`);
  const out: Prices = {};
  for (const [k, v] of Object.entries(d?.prices ?? {})) out[k.toLowerCase()] = v;
  const weth = WETH_BY_CHAIN[chainId]?.toLowerCase();
  if (weth && out[weth] !== undefined) out[zeroAddress] = out[weth];
  return out;
}

type Ranked = { poolId: string; feeAprPct?: number; fee: number; tick?: number };
async function fetchRanking(origin: string, chainId: number, manager: Address): Promise<Ranked[] | undefined> {
  const d = await getJson<{ ranked?: Ranked[] }>(`${origin}/v2/managers/${chainId}/${manager}/pools`);
  return d?.ranked;
}

type MoveSuggestion = { move?: { toPoolId: Hex; tickLower: number; tickUpper: number; bridge?: { poolId?: string } }; holdReason?: string };
/** The hosted insight's suggest_move: the same reachability (shared currency or a bridge) the MCP offers. */
async function suggestMove(origin: string, chainId: number, manager: Address, salt: Hex, minGainPct: number) {
  try {
    const res = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "suggest_move", arguments: { chainId, manager, salt, minGainPct } } }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5);
    const body = JSON.parse(json) as { result?: { isError?: boolean; structuredContent?: unknown; content?: { text: string }[] } };
    if (!body.result || body.result.isError) return undefined;
    return (body.result.structuredContent ?? JSON.parse(body.result.content?.[0]?.text ?? "{}")) as MoveSuggestion;
  } catch {
    return undefined;
  }
}

// ---- valuation ----

const decimalsCache = new Map<string, number>();
async function decimalsOf(rt: ChainRuntime, token: Address): Promise<number | undefined> {
  if (token === zeroAddress) return 18;
  const k = `${rt.chain.chainId}:${token.toLowerCase()}`;
  if (!decimalsCache.has(k)) {
    try {
      decimalsCache.set(k, Number(await rt.clients.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" })));
    } catch {
      return undefined;
    }
  }
  return decimalsCache.get(k);
}

async function usdOf(rt: ChainRuntime, prices: Prices, token: Address, amount: bigint): Promise<number | undefined> {
  if (amount === 0n) return 0;
  const price = prices[token.toLowerCase()];
  const dec = await decimalsOf(rt, token);
  if (price === undefined || dec === undefined) return undefined;
  return Number(formatUnits(amount, dec)) * price;
}

const sum = (a?: number, b?: number) => (a === undefined || b === undefined ? undefined : a + b);

// ---- one manager ----

async function runManager(ctx: Ctx, rt: ChainRuntime, entry: ManagerEntry, prices: Prices, gasPrice: bigint, notify: (t: string) => Promise<void>) {
  const { cfg, state, now } = ctx;
  const chainId = rt.chain.chainId;
  const manager = entry.address as Address;
  const mKey = managerKey(chainId, manager);
  const ms = managerState(state, mKey);
  const label = `${entry.label ?? manager.slice(0, 10)} (${chainId})`;

  const authorized = rt.authStatus.find((a) => a.manager.toLowerCase() === manager.toLowerCase())?.authorized ?? false;
  const gwei = Number(gasPrice) / 1e9;
  const gasCeiling = cfg.limits.maxGasGwei[String(chainId)];
  const ethUsd = prices[zeroAddress];
  const gasUsdFor = (units: number) => (ethUsd === undefined ? undefined : (Number(gasPrice) * units * ethUsd) / 1e18);

  // Why this run cannot send, if it cannot. Decisions are still made and reported.
  const blocked =
    cfg.mode !== "live"
      ? undefined // dry-run: mode says it
      : !authorized
        ? "our operator is not set on this manager"
        : !rt.chain.execute
          ? `execute is off for chain ${chainId} in the MCP config`
          : ms.frozen
            ? `frozen since ${new Date(ms.frozen.at).toISOString()}: ${ms.frozen.reason}`
            : gasCeiling !== undefined && gwei > gasCeiling
              ? `gas ${gwei.toFixed(2)} gwei over the ${gasCeiling} ceiling`
              : undefined;

  const positions = await rt.reader.listPositions(manager);
  const ranking = entry.type === "volatile" && cfg.move.enabled ? await fetchRanking(cfg.origin, chainId, manager) : undefined;
  const aprOf = (poolId: string) => ranking?.find((r) => r.poolId.toLowerCase() === poolId.toLowerCase())?.feeAprPct;

  // One APR sample per manager per `sampleEveryHours`: moves wait for several in a row.
  if (ranking?.length) {
    const last = ms.samples.reduce((a, s) => Math.max(a, s.t), 0);
    if (now - last >= cfg.move.sampleEveryHours * 3_600_000) {
      const aprs: AprSample["aprs"] = {};
      for (const r of ranking) if (r.feeAprPct !== undefined) aprs[r.poolId.toLowerCase()] = r.feeAprPct;
      ms.samples.push({ t: now, aprs });
    }
  }

  const act = async (
    action: "recenter" | "reinvest" | "move",
    salt: Hex,
    reason: string,
    gasUsd: number | undefined,
    propose: () => Promise<{ intentId: string; estimatedGas?: unknown }>,
    after: () => void,
  ) => {
    const base: Omit<JournalEntry, "mode"> = { t: now, chainId, manager, salt, action, reason };
    const chainGas = (state.gas[String(chainId)] ??= []);
    const budget = cfg.limits.maxGasUsdPerChainPerDay[String(chainId)];
    const guard =
      blocked ??
      (opsToday(ms.ops, now) >= cfg.limits.maxOpsPerManagerPerDay
        ? `${cfg.limits.maxOpsPerManagerPerDay} ops on this manager in 24 h`
        : budget !== undefined && gasUsd !== undefined && gasUsdToday(chainGas, now) + gasUsd > budget
          ? `chain gas budget $${budget}/day would be exceeded`
          : undefined);

    if (!authorized) {
      // Simulating needs the operator's rights; without them a proposal only proves NotAuthorized.
      state.journal.push({ ...base, mode: "observe", reason: `${reason} — not sent: our operator is not set on this manager` });
      ctx.notes.push({ key: `${mKey}:${salt}:${action}:observe`, text: `👀 ${label} would ${action} ${salt.slice(0, 10)}: ${reason}` });
      return;
    }
    let intent: { intentId: string };
    try {
      intent = await propose();
    } catch (e) {
      const error = redactUrls((e as Error).message).slice(0, 400);
      state.journal.push({ ...base, mode: cfg.mode, error });
      ctx.notes.push({ key: `${mKey}:${salt}:${action}:refused`, text: `⚠️ ${label} ${action} ${salt.slice(0, 10)} refused at proposal: ${error}` });
      return;
    }
    if (cfg.mode !== "live" || guard) {
      state.journal.push({ ...base, mode: cfg.mode === "live" ? "observe" : "dry-run", reason: guard ? `${reason} — not sent: ${guard}` : reason });
      ctx.notes.push({ key: `${mKey}:${salt}:${action}:simulated`, text: `🧪 ${label} ${action} ${salt.slice(0, 10)} simulated OK${guard ? `, not sent: ${guard}` : " (dry-run)"} — ${reason}` });
      return;
    }
    try {
      const res = (await rt.writer.execute(intent.intentId, action === "reinvest" ? "reinvest" : action)) as { txHash: Hex; status?: string; gasUsed?: bigint };
      const spent = res.gasUsed !== undefined && ethUsd !== undefined ? (Number(res.gasUsed) * Number(gasPrice) * ethUsd) / 1e18 : gasUsd;
      if (spent !== undefined) chainGas.push({ t: now, usd: spent });
      ms.ops.push(now);
      if (res.status === "reverted") throw new Error(`transaction ${res.txHash} reverted`);
      ms.failures = 0;
      after();
      state.journal.push({ ...base, mode: "live", tx: res.txHash });
      await notify(`✅ ${label}: ${action} ${salt.slice(0, 10)}\n${reason}\ntx ${res.txHash}${spent !== undefined ? ` · gas $${spent.toFixed(2)}` : ""}`);
    } catch (e) {
      const error = redactUrls((e as Error).message).slice(0, 400);
      ms.failures += 1;
      state.journal.push({ ...base, mode: "live", error });
      let text = `❌ ${label}: ${action} ${salt.slice(0, 10)} failed (${ms.failures} in a row)\n${error}`;
      if (ms.failures >= cfg.limits.breakerFailures) {
        ms.frozen = { at: now, reason: `${ms.failures} failed sends in a row, last: ${error.slice(0, 120)}` };
        text += `\n🧊 Manager frozen. Clear "frozen" for ${mKey} in the state file to resume.`;
      }
      await notify(text);
    }
  };

  const totals = { valueUsd: 0 as number | undefined, feesUsd: 0 as number | undefined, inRange: 0 };
  for (const p of positions) {
    const pKey = positionKey(chainId, manager, p.salt);
    ctx.open.add(pKey);
    const ps = positionState(state, pKey);
    const tick = tickFromSqrtPriceX96(p.sqrtPriceX96);
    const valueUsd = sum(await usdOf(rt, prices, p.key.currency0, p.amount0), await usdOf(rt, prices, p.key.currency1, p.amount1));

    const feesUsd = sum(await usdOf(rt, prices, p.key.currency0, p.fees0), await usdOf(rt, prices, p.key.currency1, p.fees1));
    totals.valueUsd = sum(totals.valueUsd, valueUsd);
    totals.feesUsd = sum(totals.feesUsd, feesUsd);
    if (inRangeTick(tick, p.tickLower, p.tickUpper)) {
      delete ps.outSince;
      totals.inRange += 1;
    } else ps.outSince ??= now;

    if (entry.type === "stable") {
      const gasUsd = gasUsdFor(cfg.reinvest.gasUnits);
      const d = decideReinvest({ feesUsd, gasUsd, lastAt: ps.reinvestAt, now }, cfg.reinvest);
      if (d.action === "reinvest") {
        await act("reinvest", p.salt, d.reason, gasUsd, () => rt.writer.proposeReinvest({ manager, salt: p.salt }), () => (ps.reinvestAt = now));
      }
      continue;
    }

    const poolId = poolIdOf(p.key);
    const rGas = gasUsdFor(cfg.recenter.gasUnits);
    const rc = decideRecenter(
      { tick, tickLower: p.tickLower, tickUpper: p.tickUpper, valueUsd, aprPct: aprOf(poolId), gasUsd: rGas, outSince: ps.outSince, recenters: ps.recenters, now },
      cfg.recenter,
    );
    if (rc.action === "recenter") {
      await act("recenter", p.salt, rc.reason, rGas, () => rt.writer.proposeRecenter({ manager, salt: p.salt, autoBalance: true }), () => ps.recenters.push(now));
      continue;
    }
    // A move is weighed only for a position that is earning where it is: one out of range is the
    // recenter rule's business, and moving it would compare a dead position's pool with a live one.
    if (!ranking?.length || !inRangeTick(tick, p.tickLower, p.tickUpper)) continue;
    const here = aprOf(poolId);
    const better = ranking.some((r) => r.feeAprPct !== undefined && here !== undefined && r.feeAprPct - here >= cfg.move.minGainPts);
    if (!better) continue;
    const s = await suggestMove(cfg.origin, chainId, manager, p.salt, cfg.move.minGainPts);
    if (!s?.move) continue;
    const to = s.move;
    const swapPool = ranking.find((r) => r.poolId.toLowerCase() === (to.bridge?.poolId ?? to.toPoolId).toLowerCase());
    const mGas = gasUsdFor(cfg.move.gasUnits);
    const mv = decideMove(
      {
        fromPoolId: poolId,
        toPoolId: to.toPoolId,
        valueUsd,
        gasUsd: mGas,
        swapFeePips: swapPool?.fee ?? 3000,
        samples: ms.samples,
        positionMovedAt: ps.movedAt,
        managerMovedAt: ms.movedAt,
        now,
      },
      cfg.move,
    );
    if (mv.action !== "move") {
      if (!/samples for both pools so far/.test(mv.reason)) log(label, p.salt.slice(0, 10), "move held:", mv.reason);
      continue;
    }
    await act(
      "move",
      p.salt,
      `${mv.reason} → ${to.toPoolId.slice(0, 10)}`,
      mGas,
      () => rt.writer.proposeMove({ manager, salt: p.salt, toPoolId: to.toPoolId, tickLower: to.tickLower, tickUpper: to.tickUpper, autoBalance: true }),
      () => {
        ps.movedAt = now;
        ms.movedAt = now;
      },
    );
  }
  return { label, positions: positions.length, authorized, blocked, ...totals };
}

// ---- daily summary ----

const money = (n?: number) => (n === undefined ? "$?" : `$${n.toFixed(2)}`);

function summary(state: AutopilotState, now: number, managers: Seen[], mode: string) {
  const day = state.journal.filter((j) => now - j.t < 86_400_000);
  const sent = day.filter((j) => j.tx);
  const failed = day.filter((j) => j.error);
  const would = day.filter((j) => !j.tx && !j.error);
  const lines = [
    `📊 LP autopilot (${mode}), last 24 h: ${sent.length} sent, ${would.length} decided but not sent, ${failed.length} failed`,
    ...managers.map(
      (m) =>
        `• ${m.label}: ${m.inRange}/${m.positions} in range, ${money(m.valueUsd)} in positions, ${money(m.feesUsd)} unclaimed fees` +
        `${m.authorized ? "" : " — operator NOT set"}${m.blocked ? ` — ${m.blocked}` : ""}`,
    ),
    ...sent.slice(-10).map((j) => `✅ ${j.action} ${j.salt?.slice(0, 10)} ${j.tx}`),
  ];
  const gas = Object.entries(state.gas)
    .map(([c, g]) => `${c}: $${gasUsdToday(g, now).toFixed(2)}`)
    .join(", ");
  if (gas) lines.push(`Gas: ${gas}`);
  return lines.join("\n");
}

// ---- main ----

async function main() {
  const cfg = loadAutopilotConfig();
  const stop = expandHome(cfg.stopFile);
  if (existsSync(stop)) {
    log(`stop file ${stop} present — not running`);
    return;
  }
  const mcp = loadConfig();
  if (!mcp) throw new Error("No MCP config (set MCP_CONFIG).");
  const { account, source } = resolveOperatorAccount(mcp);
  const runtime = new Runtime(mcp, account, source);

  const statePath = expandHome(cfg.stateFile);
  const state = loadState(statePath);
  const now = Date.now();
  const ctx: Ctx = { cfg, state, now, notes: [], open: new Set() };
  const notify = telegram(cfg);
  const seen: Seen[] = [];

  for (const chainId of runtime.chainIds) {
    let rt: ChainRuntime;
    try {
      rt = await runtime.get(chainId);
    } catch (e) {
      ctx.notes.push({ key: `chain:${chainId}`, text: `⚠️ chain ${chainId}: ${redactUrls((e as Error).message).slice(0, 200)}` });
      continue;
    }
    if (!rt.chain.managers.length) continue;
    const [prices, gasPrice] = await Promise.all([fetchPrices(cfg.origin, chainId), rt.clients.publicClient.getGasPrice()]);
    for (const entry of rt.chain.managers) {
      try {
        seen.push(await runManager(ctx, rt, entry, prices, gasPrice, notify));
      } catch (e) {
        ctx.notes.push({ key: `err:${managerKey(chainId, entry.address)}`, text: `⚠️ ${entry.label ?? entry.address} (${chainId}): ${redactUrls((e as Error).message).slice(0, 300)}` });
      }
    }
  }

  // Dry-run, observe-only and error notes repeat every run while their condition holds; each goes to
  // Telegram once per 6 hours. Live sends and failures are not throttled — they are sent as they happen.
  const noted = (state.noted ??= {});
  const fresh = ctx.notes.filter((n) => !(noted[n.key] && now - noted[n.key] < 6 * 3_600_000));
  for (const n of fresh) noted[n.key] = now;
  for (const [k, t] of Object.entries(noted)) if (now - t > 86_400_000) delete noted[k];
  if (fresh.length) await notify(`LP autopilot (${cfg.mode})\n${fresh.map((n) => n.text).join("\n")}`);
  for (const n of ctx.notes) log(n.text);

  const today = new Date(now).toISOString().slice(0, 10);
  if (process.argv.includes("--once-summary") || (new Date(now).getUTCHours() >= cfg.summaryHourUtc && state.lastSummaryDay !== today)) {
    await notify(summary(state, now, seen, cfg.mode));
    state.lastSummaryDay = today;
  }

  prune(state, now, ctx.open);
  state.heartbeat = now;
  saveState(statePath, state);
  log(`done: ${seen.map((m) => `${m.label} ${m.inRange}/${m.positions} in range ${money(m.valueUsd)} fees ${money(m.feesUsd)}${m.authorized ? "" : " (no operator)"}`).join(", ")}`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(redactUrls((e as Error).stack ?? String(e)));
    process.exit(1);
  },
);
