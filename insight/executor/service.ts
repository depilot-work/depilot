import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { getAddress, type Address, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { StableLPManagerAbi } from "@abi/index";
import { knownImpls } from "@/lib/contracts";
import { implFromProxyCode } from "@/lib/moveSupport";
import { MANDATE_MAX_OPS_PER_DAY, MANDATE_TYPES, REVOKE_TYPES, executorDomain } from "@/lib/executor";
import type { McpConfig } from "../../mcp/config.js";
import { Runtime } from "../../mcp/runtime.js";
import { EngineStore } from "../../mcp/engine.store.js";
import { AutopilotSchema } from "../../mcp/engine.config.js";

import { runPass, rulesBrain, type Brain } from "../../mcp/engine.run.js";
import { InsightClient } from "../../mcp/engine.observe.js";
import { loadStrategy, StrategyError } from "../../mcp/strategy.js";
import { addThinkTankStrategy } from "../../mcp/thinkTank.js";
import type { SendGuard } from "../../mcp/write.js";
import { AuthError } from "../watch/auth.js";
import type { PaymentResult } from "../watch/service.js";
import type { X402Gate } from "../watch/payment.js";
import { errText, ethUsd, type RelayerClient } from "../relayer/price.js";
import { peekAuthorization, type Answer } from "../relayer/service.js";
import type { NonceWorker } from "../relayer/worker.js";
import { EXECUTOR_CHAINS, MIN_OP_USDC, chargeOf, guardedAccount, isExecutorChain, mandateProblem, releasePending, settlePending, type GuardCtx } from "./guard.js";
import { checkFreshExec, parseMandate, parseRevoke, STRATEGY_REF, verifyExecutorOwner, type VerifyClient } from "./mandate.js";
import { addCredit, creditOf, execKey, pruneExecutor, spentToday, type ExecutorState, type MandateRec } from "./store.js";

/**
 * The cloud executor (task_273): the relayer's key runs managers on a strategy for owners who signed a
 * Mandate and allowed the relayer as their operator, paid from prepaid credit (x402 top-ups).
 *
 * One pass per `intervalMin`: re-check every mandate against the chain (owner, operator, strategy), settle
 * the reserves of last pass's sends against their receipts, then run mcp's engine (`runPass`) for each
 * running manager — live with credit, propose (observe only) without. The engine's Writer signs through
 * {@link guardedAccount}; its sends go through the chain's NonceWorker queue so a creation and an operation
 * never race for a nonce.
 */

export type ExecClient = RelayerClient &
  VerifyClient & {
    /** viem's: resolves the transaction while a node knows it, throws `TransactionNotFoundError` once it does not. */
    getTransaction(args: { hash: Hex }): Promise<unknown>;
  };

export type ExecutorLimits = {
  markup: number;
  minTopupUsdc: number;
  maxTopupUsdc: number;
  defaultMaxOpsPerDay: number;
  defaultMaxUsdcPerDay: number;
  defaultDays: number;
  intervalMin: number;
  /** A reserve with no hash this old was never sent: it goes back. */
  releaseAfterSec: number;
};

export const DEFAULT_EXECUTOR_LIMITS: ExecutorLimits = {
  markup: 1.5,
  minTopupUsdc: 2,
  maxTopupUsdc: 200,
  defaultMaxOpsPerDay: 6,
  defaultMaxUsdcPerDay: 2,
  defaultDays: 90,
  intervalMin: 10,
  releaseAfterSec: 900,
};

export type ExecutorDeps = {
  account: PrivateKeyAccount;
  clients: Map<number, ExecClient>;
  /** Primary RPC per chain and its reserve (`<VAR>_FALLBACK`, task_282). */
  rpcUrls: Map<number, { url: string; fallback?: string }>;
  workers: Map<number, NonceWorker>;
  state: ExecutorState;
  save: () => void;
  gate?: X402Gate;
  payTo?: Address;
  paymentNetworks: string[];
  publicBase: string;
  /** Root for the engine's per-manager stores and installed strategies. */
  dataDir: string;
  insightOrigin: string;
  packageVersion: string;
  /**
   * The judge for what the strategy's rules leave to judgement, built per manager with that manager's note
   * sink; absent or returning null = rules only (judged cases hold).
   */
  makeJudge?: (notify: (t: string) => Promise<void>) => Brain | null;
  /** Bundled strategies (envelop/*); null in tests without them. */
  bundledStrategiesDir?: string | null;
  ethUsdFallback?: (chainId: number) => Promise<number | undefined>;
  maxFeeCeiling?: (chainId: number) => bigint;
  limits?: Partial<ExecutorLimits>;
  /** True while a key rotation runs. */
  frozen?: () => string | undefined;
  now?: () => number;
  log?: (s: string) => void;
  /** lp-monitor, whose Watcher bot carries the executor's notes (its /v2/watch/terms names the bot). */
  monitorUrl?: string;
  /** Test seams. */
  fetchFn?: typeof fetch;
  runPassFn?: typeof runPass;
};

type ManagerType = "stable" | "volatile";
const usdc = (atomic: bigint | string) => Number(BigInt(atomic)) / 1e6;
const NOTES_KEEP = 50;

export class Executor {
  readonly limits: ExecutorLimits;
  /** Per manager: the last notes the engine produced (shown in executor_status). */
  private readonly notes = new Map<string, { t: number; text: string }[]>();
  private running = false;
  private readonly lowCreditToldAt = new Map<string, number>();
  private readonly guardCtx: GuardCtx;

  constructor(private readonly d: ExecutorDeps) {
    this.limits = { ...DEFAULT_EXECUTOR_LIMITS, ...d.limits };
    this.guardCtx = {
      state: d.state,
      save: () => d.save(),
      nowSec: () => this.now(),
      ethUsd: async (chainId) => {
        const c = d.clients.get(chainId);
        if (!c) throw new Error(`no RPC for chain ${chainId}`);
        return (await ethUsd(c, chainId, this.now(), d.ethUsdFallback ? () => d.ethUsdFallback!(chainId) : undefined)).usd;
      },
      markup: this.limits.markup,
      maxFeeCeiling: d.maxFeeCeiling,
      newId: () => `r_${randomBytes(12).toString("hex")}`,
    };
  }

  get address(): Address {
    return this.d.account.address;
  }
  private now() {
    return (this.d.now ?? (() => Math.floor(Date.now() / 1000)))();
  }
  private log(s: string) {
    (this.d.log ?? console.log)(`[executor] ${s}`);
  }
  private get state() {
    return this.d.state;
  }
  private client(chainId: number): ExecClient {
    const c = this.d.clients.get(chainId);
    if (!c) throw new AuthError(`the executor has no RPC for chain ${chainId} right now`, 503);
    return c;
  }

  // ─────────────────────────── reads ───────────────────────────

  terms() {
    const L = this.limits;
    return {
      operator: this.address,
      chains: EXECUTOR_CHAINS.filter((c) => this.d.clients.has(c)),
      pricing: {
        perOperation: `gas × ${L.markup}, at least ${Object.entries(MIN_OP_USDC)
          .map(([c, v]) => `${usdc(v)} USDC on ${c}`)
          .join(", ")}`,
        markup: L.markup,
        minOperationUsdc: Object.fromEntries(Object.entries(MIN_OP_USDC).map(([c, v]) => [c, usdc(v)])),
      },
      topup: { minUsdc: L.minTopupUsdc, maxUsdc: L.maxTopupUsdc, networks: this.d.paymentNetworks, payTo: this.d.payTo ?? null },
      mandateDefaults: { maxOpsPerDay: L.defaultMaxOpsPerDay, maxUsdcPerDay: L.defaultMaxUsdcPerDay, days: L.defaultDays, maxOpsPerDayCap: MANDATE_MAX_OPS_PER_DAY },
      intervalMin: L.intervalMin,
      conditions: [
        "Credit belongs to the manager it was paid for and is spent only on that manager's operations; unused credit is not refunded.",
        "The executor acts only as the manager's operator: it can allocate, recenter, move, claim and reinvest, never withdraw. Revoke it any time with setOperator(operator, false).",
        "Each sent operation is charged its actual gas × markup (at least the chain's minimum); a reverted send is charged too.",
        "Without credit the executor only observes and reports.",
      ],
    };
  }

  /** stable / volatile, from the implementation the clone points at. */
  async managerType(chainId: number, manager: Address): Promise<ManagerType> {
    const code = await this.client(chainId).getCode({ address: manager });
    const impl = code ? implFromProxyCode(code) : null;
    if (!impl) throw new AuthError(`${manager} is not an unisafe manager on chain ${chainId}`, 404);
    const k = knownImpls(chainId);
    if (k.stable.some((a) => a.toLowerCase() === impl.toLowerCase())) return "stable";
    if (k.volatile.some((a) => a.toLowerCase() === impl.toLowerCase())) return "volatile";
    throw new AuthError(`${manager} is not an unisafe manager on chain ${chainId} (unknown implementation)`, 404);
  }

  async isOperator(chainId: number, manager: Address): Promise<boolean> {
    return (await this.client(chainId).readContract({ address: manager, abi: StableLPManagerAbi, functionName: "operators", args: [this.address] })) === true;
  }

  private strategiesDir() {
    return join(this.d.dataDir, "strategies");
  }

  /** Load (installing a Think Tank one first if needed) the strategy for a manager of `type`. */
  async strategyFor(ref: string, type: ManagerType, chainId: number, sha256?: string) {
    if (!STRATEGY_REF.test(ref)) throw new AuthError("strategy: envelop/<id> or think-tank/<slug>");
    const opts = { packageVersion: this.d.packageVersion, managerType: type, chainId, sha256, bundledDir: this.d.bundledStrategiesDir, userDir: this.strategiesDir() };
    try {
      return loadStrategy(ref, opts);
    } catch (e) {
      if (!ref.startsWith("think-tank/")) throw new AuthError(`strategy ${ref}: ${(e as Error).message}`, 422);
    }
    try {
      await addThinkTankStrategy({ ref, packageVersion: this.d.packageVersion, userDir: this.strategiesDir(), fetchFn: this.d.fetchFn });
      return loadStrategy(ref, opts);
    } catch (e) {
      throw new AuthError(`strategy ${ref}: ${(e as Error).message}`, e instanceof StrategyError ? 422 : 502);
    }
  }

  async prepare(a: { chainId: number; manager: Address; strategy: string; maxOpsPerDay?: number; maxUsdcPerDay?: number; days?: number }) {
    if (!isExecutorChain(a.chainId)) throw new AuthError(`chain ${a.chainId}: the executor runs on ${EXECUTOR_CHAINS.join(", ")}`);
    const manager = getAddress(a.manager);
    const type = await this.managerType(a.chainId, manager);
    const s = await this.strategyFor(a.strategy, type, a.chainId);
    const now = this.now();
    const L = this.limits;
    const days = Math.min(Math.max(1, a.days ?? L.defaultDays), 366);
    const message = {
      manager,
      strategy: a.strategy,
      strategySha256: `0x${s.sha256}`,
      maxOpsPerDay: Math.min(Math.max(1, a.maxOpsPerDay ?? Math.min(L.defaultMaxOpsPerDay, s.budget.opsPerDay)), MANDATE_MAX_OPS_PER_DAY),
      maxUsdcPerDay: String(Math.round((a.maxUsdcPerDay ?? L.defaultMaxUsdcPerDay) * 1e6)),
      expiresAt: String(now + days * 86_400),
      issuedAt: String(now),
    };
    const operator = await this.isOperator(a.chainId, manager).catch(() => false);
    return {
      typedData: { domain: executorDomain(a.chainId), types: MANDATE_TYPES, primaryType: "Mandate", message },
      managerType: type,
      strategy: { id: s.id, title: s.title, version: s.version, sha256: s.sha256, opsPerDay: s.budget.opsPerDay },
      operator: { address: this.address, authorized: operator },
      next: [
        ...(operator ? [] : [`The owner allows the executor first: prepare_set_operator(chainId ${a.chainId}, manager, operator ${this.address}, allowed true), signed and sent from the owner's wallet.`]),
        "The owner signs typedData (eth_signTypedData_v4) within 10 minutes; executor_subscribe(chainId, message, signature) turns it on.",
        `Then executor_topup adds credit (${L.minTopupUsdc}–${L.maxTopupUsdc} USDC).`,
      ],
    };
  }

  revokeTypedData(chainId: number, manager: Address) {
    return { domain: executorDomain(chainId), types: REVOKE_TYPES, primaryType: "Revoke", message: { manager: getAddress(manager), issuedAt: String(this.now()) } };
  }

  // ─────────────────────────── writes ───────────────────────────

  async subscribe(chainId: number, rawMessage: unknown, signature: unknown): Promise<Answer> {
    try {
      if (!isExecutorChain(chainId)) throw new AuthError(`chain ${chainId}: the executor runs on ${EXECUTOR_CHAINS.join(", ")}`);
      const now = this.now();
      const m = parseMandate(rawMessage, now);
      const key = execKey(chainId, m.manager);
      checkFreshExec(m.issuedAt, now, this.state.lastIssued[key]);
      const client = this.client(chainId);
      const owner = await verifyExecutorOwner(client, chainId, "Mandate", m, signature);
      const type = await this.managerType(chainId, m.manager);
      const s = await this.strategyFor(m.strategy, type, chainId);
      if (`0x${s.sha256}` !== m.strategySha256.toLowerCase()) throw new AuthError(`strategy ${m.strategy} is now ${s.sha256}, the mandate names ${m.strategySha256}: prepare and sign again`, 409);
      if (!(await this.isOperator(chainId, m.manager))) throw new AuthError(`the executor ${this.address} is not an operator of ${m.manager} yet: the owner sends setOperator(${this.address}, true) first (prepare_set_operator)`, 409);
      this.state.lastIssued[key] = Number(m.issuedAt);
      const rec: MandateRec = {
        chainId,
        manager: getAddress(m.manager),
        owner,
        type,
        strategy: m.strategy,
        strategySha256: m.strategySha256,
        maxOpsPerDay: m.maxOpsPerDay,
        maxUsdcPerDay: m.maxUsdcPerDay.toString(),
        expiresAt: Number(m.expiresAt),
        issuedAt: Number(m.issuedAt),
        createdAt: now,
        // A chat the same owner linked before stays linked across a new mandate.
        ...(this.state.mandates[key]?.telegram && this.state.mandates[key].owner.toLowerCase() === owner.toLowerCase() ? { telegram: this.state.mandates[key].telegram } : {}),
        linkToken: randomBytes(18).toString("base64url"),
      };
      this.state.mandates[key] = rec;
      this.d.save();
      this.log(`mandate ${key} ${m.strategy} by ${owner}`);
      // The Telegram link only here, to the signer: anyone can read the status, and a link there would let
      // anyone point the owner's notes at their own chat.
      const bot = await this.botName();
      return { status: 200, body: { ...this.statusOf(chainId, m.manager), telegram: bot ? `https://t.me/${bot}?start=x_${rec.linkToken}` : null } };
    } catch (e) {
      return authAnswer(e);
    }
  }

  async cancel(chainId: number, rawMessage: unknown, signature: unknown): Promise<Answer> {
    try {
      const now = this.now();
      const m = parseRevoke(rawMessage);
      const key = execKey(chainId, m.manager);
      if (!this.state.mandates[key]) throw new AuthError("no mandate for this manager", 404);
      checkFreshExec(m.issuedAt, now, this.state.lastIssued[key]);
      await verifyExecutorOwner(this.client(chainId), chainId, "Revoke", m, signature);
      this.state.lastIssued[key] = Number(m.issuedAt);
      this.state.mandates[key].revokedAt = now;
      this.d.save();
      this.log(`revoked ${key}`);
      return { status: 200, body: this.statusOf(chainId, m.manager) };
    } catch (e) {
      return authAnswer(e);
    }
  }

  /** The route's own URL: `amount` in USDC, as the route reads it — not atomic units (task_302: the 402 named
   *  ?amount=2000000, and a client or catalog that followed resource.url got a 400). */
  private topupResource(chainId: number, manager: Address, amountUsdc: number) {
    return `${this.d.publicBase}/v2/agent/executor/${chainId}/${manager.toLowerCase()}/topup?amount=${amountUsdc}`;
  }

  /** Add credit to a manager with an x402 payment of `amountUsdc`. The first call without payment answers 402. */
  async topup(chainId: number, managerRaw: string, amountUsdc: number | undefined, paymentHeader?: string): Promise<Answer> {
    if (!/^0x[0-9a-fA-F]{40}$/.test(managerRaw)) return { status: 400, body: { error: "manager: an address" } };
    const manager = getAddress(managerRaw);
    const key = execKey(chainId, manager);
    const frozen = this.d.frozen?.();
    if (frozen) return { status: 503, body: { error: `the executor is not taking payments right now: ${frozen}` } };
    const L = this.limits;
    // No amount named (a catalog probe of the bare path, task_302): the smallest top-up.
    if (amountUsdc === undefined) amountUsdc = L.minTopupUsdc;
    if (!Number.isFinite(amountUsdc) || amountUsdc < L.minTopupUsdc || amountUsdc > L.maxTopupUsdc) return { status: 400, body: { error: `amount: ${L.minTopupUsdc}–${L.maxTopupUsdc} USDC` } };
    if (!this.d.gate) return { status: 503, body: { error: "the executor takes no payments right now (not configured)" } };
    const amount = String(Math.round(amountUsdc * 1e6));
    const resource = this.topupResource(chainId, manager, amountUsdc);
    const description = `unisafe cloud executor: ${amountUsdc} USDC credit for manager ${manager} on chain ${chainId}`;
    // The 402 comes before the mandate check (task_302): x402 catalogs (x402scan, paidbybots, CDP Bazaar) list a route
    // only if an unpaid probe gets the challenge. A challenge moves no money; a signed payment for a manager with no
    // active mandate is refused below before charge(), so nothing is ever settled for it.
    if (!paymentHeader) return asAnswer(await this.d.gate.demand(resource, { amount, description }));
    const m = this.state.mandates[key];
    if (!m || m.revokedAt) return { status: 404, body: { error: "no active mandate for this manager: executor_prepare → executor_subscribe first (credit is only taken for a manager the executor runs)" } };
    const pre = peekAuthorization(paymentHeader);
    if (pre && this.state.topups[pre.key]) return { status: 409, body: { error: "this payment authorization was already used; sign a new one" } };
    const paid = await this.d.gate.charge({ "payment-signature": paymentHeader }, resource, { amount, description });
    if (!paid.ok) return { status: paid.status, body: paid.body, headers: paid.headers };
    const nonceKey = paid.nonce ?? pre?.key;
    if (nonceKey && this.state.topups[nonceKey]) {
      this.log(`REFUSED top-up: authorization ${nonceKey} already credited ${this.state.topups[nonceKey]}`);
      return { status: 409, body: { error: "this payment authorization was already used" } };
    }
    if (nonceKey) this.state.topups[nonceKey] = key;
    addCredit(this.state, key, BigInt(paid.amount));
    this.state.ledger.push({ t: this.now(), key, kind: "topup", usdc: paid.amount, payer: pre?.from, ref: paid.ref });
    this.d.save();
    this.log(`top-up ${key} +${usdc(paid.amount)} USDC (${paid.ref})`);
    return { status: 200, body: this.statusOf(chainId, manager), headers: paid.headers };
  }

  statusOf(chainId: number, managerRaw: string) {
    const key = execKey(chainId, managerRaw);
    const m = this.state.mandates[key];
    const now = this.now();
    const today = spentToday(this.state, key, now);
    return {
      chainId,
      manager: m?.manager ?? managerRaw,
      operator: this.address,
      running: !mandateProblem(m, now),
      ...(mandateProblem(m, now) ? { why: mandateProblem(m, now) } : {}),
      mandate: m
        ? {
            owner: m.owner,
            type: m.type,
            strategy: m.strategy,
            strategySha256: m.strategySha256,
            maxOpsPerDay: m.maxOpsPerDay,
            maxUsdcPerDay: usdc(m.maxUsdcPerDay),
            expiresAt: m.expiresAt,
            ...(m.revokedAt ? { revokedAt: m.revokedAt } : {}),
            ...(m.stopped ? { stopped: m.stopped } : {}),
          }
        : null,
      telegramConnected: !!m?.telegram,
      creditUsdc: usdc(creditOf(this.state, key)),
      today: { operations: today.ops, chargedUsdc: usdc(today.usdc) },
      ledger: this.state.ledger
        .filter((e) => e.key === key)
        .slice(-20)
        .map((e) => ({ t: e.t, kind: e.kind, usdc: usdc(e.usdc), ...(e.hash ? { tx: e.hash } : {}), ...(e.note ? { note: e.note } : {}) })),
      notes: (this.notes.get(key) ?? []).slice(-20),
    };
  }

  // ─────────────────────────── the pass ───────────────────────────

  /** Re-check what the chain says about each running mandate; stop the ones it no longer allows. */
  async revalidate() {
    const now = this.now();
    for (const [key, m] of Object.entries(this.state.mandates)) {
      if (mandateProblem(m, now)) continue;
      const c = this.d.clients.get(m.chainId);
      if (!c) continue;
      let reason: string | undefined;
      try {
        const owner = ((await c.readContract({ address: m.manager, abi: StableLPManagerAbi, functionName: "ownerOf", args: [1n] })) as Address).toLowerCase();
        if (owner !== m.owner.toLowerCase()) reason = `the manager's owner changed to ${owner}`;
        else if (!(await this.isOperator(m.chainId, m.manager))) reason = "the owner revoked the executor as operator";
        else {
          const s = await this.strategyFor(m.strategy, m.type, m.chainId).catch((e: Error) => e);
          if (s instanceof Error) reason = `strategy unavailable: ${s.message}`;
          else if (`0x${s.sha256}` !== m.strategySha256.toLowerCase()) reason = `strategy ${m.strategy} changed (now ${s.sha256}); the owner signs a new mandate`;
        }
      } catch (e) {
        this.note(key, `⚠️ could not re-check the mandate: ${errText(e)}`);
        continue;
      }
      if (reason) {
        m.stopped = { at: now, reason };
        this.note(key, `⏹ stopped: ${reason}`);
        this.log(`stopped ${key}: ${reason}`);
      }
    }
    this.d.save();
  }

  /**
   * Settle reserves whose transaction is mined; give back those never sent and those whose transaction is gone.
   *
   * Every reserve signed since task_276 carries its hash from the moment of signing, so "no hash" now means the
   * signing itself never finished. A hash with no receipt is either still waiting in a mempool or dropped — never
   * accepted by the node, or its nonce taken by another transaction (the relayer reuses the node's pending
   * nonce). Only the node saying it does not know the transaction, for longer than `releaseAfterSec`, gives the
   * reserve back; any other answer, an RPC error included, keeps it for the next pass. Holding credit one pass
   * too long costs the owner nothing; returning it for a mined transaction means an unpaid operation outside
   * `maxOpsPerDay`.
   */
  async settle() {
    const now = this.now();
    for (const p of Object.values(this.state.pending)) {
      if (!p.hash) {
        if (now - p.t > this.limits.releaseAfterSec) releasePending(this.state, p.id, "never sent", now);
        continue;
      }
      const c = this.d.clients.get(p.chainId);
      if (!c) continue;
      const r = await c.getTransactionReceipt({ hash: p.hash }).catch(() => null);
      if (!r) {
        if (now - p.t > this.limits.releaseAfterSec && (await this.isDropped(c, p.hash))) {
          releasePending(this.state, p.id, "dropped", now);
          this.note(p.key, `↩️ ${p.hash} never reached the chain; reserve ${usdc(BigInt(p.reserved))} USDC returned`);
        }
        continue;
      }
      const costWei = r.gasUsed * r.effectiveGasPrice + (r.l1Fee ?? 0n);
      let eth: number;
      try {
        eth = await this.guardCtx.ethUsd(p.chainId);
      } catch {
        continue; // settle next pass, at a fresh price
      }
      const actual = chargeOf(costWei, eth, this.limits.markup, p.chainId);
      settlePending(this.state, p.id, actual, now, p.hash);
      this.note(p.key, `${r.status === "success" ? "✅" : "❌"} ${p.hash} charged ${usdc(actual)} USDC`);
    }
    this.d.save();
  }

  /** The node positively does not know the transaction. Anything else — found, an RPC error — is "not dropped". */
  private async isDropped(c: ExecClient, hash: Hex): Promise<boolean> {
    try {
      return !(await c.getTransaction({ hash }));
    } catch (e) {
      return (e as { name?: string })?.name === "TransactionNotFoundError";
    }
  }

  private note(key: string, text: string, opts: { telegram?: boolean } = {}) {
    const list = this.notes.get(key) ?? [];
    list.push({ t: this.now(), text });
    if (list.length > NOTES_KEEP) list.splice(0, list.length - NOTES_KEEP);
    this.notes.set(key, list);
    const m = this.state.mandates[key];
    if (m?.telegram && opts.telegram !== false) {
      this.state.outbox.push({ id: `n_${randomBytes(9).toString("hex")}`, chat: m.telegram.chat, text: `${tgEsc(`${m.manager.slice(0, 10)}… (${m.chainId})`)}\n${tgEsc(text)}`, t: this.now() });
    }
  }

  // ─────────────────────────── Telegram (through lp-monitor's Watcher bot) ───────────────────────────

  private bot?: { name: string | null; at: number };
  /** The Watcher bot's username, from lp-monitor's terms; cached for an hour. */
  async botName(): Promise<string | null> {
    if (this.bot && Date.now() - this.bot.at < 3_600_000) return this.bot.name;
    let name: string | null = null;
    if (this.d.monitorUrl) {
      try {
        const r = await (this.d.fetchFn ?? fetch)(`${this.d.monitorUrl.replace(/\/$/, "")}/v2/watch/terms`, { signal: AbortSignal.timeout(5_000) });
        const j = (await r.json()) as { telegramBot?: string | null };
        name = typeof j.telegramBot === "string" && /^[A-Za-z0-9_]{3,64}$/.test(j.telegramBot) ? j.telegramBot : null;
      } catch {
        name = null;
      }
    }
    this.bot = { name, at: Date.now() };
    return name;
  }

  /** `/start x_<token>` in the bot: link that chat to the mandate the token was handed out with. */
  bindTelegram(token: string, chat: number): { manager: string; chainId: number; strategy: string } | null {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token) || !Number.isSafeInteger(chat)) return null;
    const m = Object.values(this.state.mandates).find((x) => x.linkToken === token && !x.revokedAt);
    if (!m) return null;
    m.telegram = { chat, linkedAt: this.now() };
    this.d.save();
    return { manager: m.manager, chainId: m.chainId, strategy: m.strategy };
  }

  /** `/stop` in the bot: no executor note goes to this chat any more. */
  unbindTelegram(chat: number): number {
    let n = 0;
    for (const m of Object.values(this.state.mandates)) {
      if (m.telegram?.chat === chat) {
        delete m.telegram;
        n++;
      }
    }
    this.state.outbox = this.state.outbox.filter((o) => o.chat !== chat);
    if (n) this.d.save();
    return n;
  }

  outbox(limit = 50) {
    return this.state.outbox.slice(0, limit);
  }

  ack(ids: string[]) {
    const drop = new Set(ids);
    const before = this.state.outbox.length;
    this.state.outbox = this.state.outbox.filter((o) => !drop.has(o.id));
    if (this.state.outbox.length !== before) this.d.save();
    return before - this.state.outbox.length;
  }

  /** One brain per manager, kept across passes so its daily call cap holds. */
  private readonly brains = new Map<string, Brain>();
  private brain(key: string): Brain {
    let b = this.brains.get(key);
    if (!b) {
      b = this.d.makeJudge?.(async (t) => this.note(key, t)) ?? rulesBrain;
      this.brains.set(key, b);
    }
    return b;
  }

  /** A SendGuard over a per-manager store: the journal stays the manager's, the nonce and the queue are the chain's. */
  private sendGuard(store: GuardedStore, key: string): SendGuard {
    const inner = store.baseSendGuard();
    return {
      run: (purpose, fn) => {
        // Every executor send on a chain queues behind the relayer's creations there.
        return inner.run(purpose, async () => {
          const chainId = Number(key.split(":")[0]);
          const w = this.d.workers.get(chainId);
          return w ? w.exclusive(fn) : fn();
        });
      },
      verify: () => inner.verify(),
      // The node's pending count, read inside the chain's queue: the relayer's creations and every
      // manager's operations share this key, so no per-store memory of nonces is trusted here.
      nextNonce: (_chainId, _address, pending) => pending,
      sent: (info) => {
        inner.sent(info);
        // The reserve was tied to this hash at signing (guard.ts, task_276); the Writer's report only confirms
        // it. A hash no reserve carries is worth a line, never a change: guessing which reserve it belongs to is
        // how one transaction's hash used to land on another's reserve.
        const h = info.hash.toLowerCase();
        if (!Object.values(this.state.pending).some((p) => p.key === key && p.hash?.toLowerCase() === h)) {
          this.log(`sent ${info.hash} for ${key} matches no pending reserve`);
        }
      },
    };
  }

  async pass(): Promise<{ ran: number; sent: number }> {
    if (this.running) return { ran: 0, sent: 0 };
    if (this.d.frozen?.()) return { ran: 0, sent: 0 };
    this.running = true;
    try {
      await this.settle();
      await this.revalidate();
      const now = this.now();
      let ran = 0;
      let sent = 0;
      for (const [key, m] of Object.entries(this.state.mandates)) {
        if (mandateProblem(m, now)) continue;
        const rpc = this.d.rpcUrls.get(m.chainId);
        if (!rpc) continue;
        try {
          sent += await this.runOne(key, m, rpc);
          ran++;
        } catch (e) {
          this.note(key, `⚠️ ${errText(e, 300)}`);
        }
      }
      pruneExecutor(this.state);
      this.d.save();
      return { ran, sent };
    } finally {
      this.running = false;
    }
  }

  private async runOne(key: string, m: MandateRec, rpc: { url: string; fallback?: string }): Promise<number> {
    const live = creditOf(this.state, key) >= (MIN_OP_USDC[m.chainId] ?? 20_000n);
    const dir = join(this.d.dataDir, "engine", key.replace(":", "-"));
    const wrap = (inner: GuardedStore) => this.sendGuard(inner, key);
    const guardedStore = new GuardedStore(dir, { source: "cloud" }, wrap);
    const cfg: McpConfig = {
      configPath: join(dir, "virtual-config.json"),
      policy: { maxOpsPerHour: 6, maxLegsPerCall: 8, defaultSlippageBps: 50, maxAmountPerTx: {}, requireSimulate: true } as McpConfig["policy"],
      intentTtlBlocks: 200,
      engine: { stateDir: dir, enabled: true },
      chains: {
        [m.chainId]: {
          chainId: m.chainId,
          rpcUrl: rpc.url,
          ...(rpc.fallback ? { rpcFallbackUrl: rpc.fallback } : {}),
          execute: true,
          managers: [{ address: m.manager, type: m.type }],
          policy: { maxOpsPerHour: 6, maxLegsPerCall: 8, defaultSlippageBps: 50, maxAmountPerTx: {}, requireSimulate: true } as McpConfig["policy"],
          intentTtlBlocks: 200,
        },
      },
    };
    const account = guardedAccount(this.d.account, this.guardCtx);
    const runtime = new Runtime(cfg, account, null, guardedStore);
    const settings = AutopilotSchema.parse({
      mode: live ? "live" : "propose",
      insight: { origin: this.d.insightOrigin },
      brain: this.brain(key).kind === "api" ? { kind: "api" } : { kind: "rules" },
      limits: { opsPerDay: m.maxOpsPerDay },
      managers: [{ chainId: m.chainId, address: m.manager, strategy: m.strategy, sha256: m.strategySha256.slice(2), label: `${m.manager.slice(0, 10)} (${m.chainId})` }],
    });
    const result = await (this.d.runPassFn ?? runPass)({
      settings,
      mcp: cfg,
      runtime,
      store: guardedStore,
      insight: new InsightClient(this.d.insightOrigin, this.d.fetchFn),
      notify: async (text) => this.note(key, text),
      brain: this.brain(key),
      packageVersion: this.d.packageVersion,
      now: this.now() * 1000,
      strategies: { userDir: this.strategiesDir(), bundledDir: this.d.bundledStrategiesDir },
    });
    if (!live) {
      // Every pass while it lasts: in the status always, in Telegram once a day.
      const last = this.lowCreditToldAt.get(key) ?? 0;
      const tell = this.now() - last >= 86_400;
      if (tell) this.lowCreditToldAt.set(key, this.now());
      this.note(key, `ℹ️ observing only: credit ${usdc(creditOf(this.state, key))} USDC is below one operation — top up`, { telegram: tell });
    }
    return result.sent;
  }
}

/** The engine store whose Writer-side guard is the executor's (per-manager journal, the chain's queue and nonce). */
class GuardedStore extends EngineStore {
  private readonly guard: SendGuard;
  constructor(dir: string, opts: ConstructorParameters<typeof EngineStore>[1], wrap: (s: GuardedStore) => SendGuard) {
    super(dir, opts);
    this.guard = wrap(this);
  }
  baseSendGuard(): SendGuard {
    return super.sendGuard();
  }
  override sendGuard(): SendGuard {
    return this.guard;
  }
}

/** Telegram HTML: the bot sends parse_mode HTML, so engine text is escaped. */
const tgEsc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function authAnswer(e: unknown): Answer {
  if (e instanceof AuthError) return { status: e.status, body: { error: e.message } };
  return { status: 502, body: { error: errText(e) } };
}

const asAnswer = (r: PaymentResult): Answer => (r.ok ? { status: 500, body: { error: "unexpected payment result" } } : { status: r.status, body: r.body, headers: r.headers });

export { usdc as usdcOf };
