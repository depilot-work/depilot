import { randomBytes } from "node:crypto";
import { z } from "zod";
import { decodeEventLog, formatEther, getAddress, type Address, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { LPManagerFactoryAbi } from "@abi/index";
import { CHAIN_BY_ID } from "@config/chains";
import { deploymentAddresses } from "@/lib/contracts";
import { AgentInputError } from "../agent/errors.js";
import { managerUrl } from "../monitor/checks.js";
import { createManagerShape, decodeSimRevert, resolveCreate } from "../agent/prepare.js";
import type { StrategyDeps } from "../agent/strategies.js";
import { authorizationKey, USDC_BY_NETWORK, type X402Gate } from "../watch/payment.js";
import type { PaymentResult } from "../watch/service.js";
import { isRelayerChain, MAX_FEE_CEILING_WEI, RELAYER_CHAINS, TYPICAL_GAS, type RelayerChainId } from "./chains.js";
import { costOf, errText, estimateCost, ethUsd, GasTooHigh, priceUsdcAtomic, usdOf, type RelayerClient, type Receipt } from "./price.js";
import { signCreate } from "./sign.js";
import { prune, type Operation, type Quote, type RelayerState } from "./store.js";

import { SAMPLE_QUOTE_ID } from "./sample.js";
export { SAMPLE_QUOTE_ID };
import { NonceWorker, type SendOutcome } from "./worker.js";

/**
 * The relayer (task_249, stage 2): an agent pays USDC for gas + 50 %, the relayer's own key sends
 * `createManagerNondeterministic` for the owner the quote names, and the manager NFT goes to that owner.
 *
 *   quote   — the relayer builds initData itself (resolveCreate → buildInitData), simulates it from its own
 *             address, prices it, checks it has the gas, and stores {chain, owner, exact calldata, amount}.
 *   create  — the quote again, against the chain as it is now: re-simulate, re-price (dearer → a new 402,
 *             nothing settled), re-check the balance and the limits; then the payment (x402, settled by
 *             the CDP facilitator; its EIP-3009 authorization checked first, task_247); then signCreate and
 *             the nonce worker. One quote = one creation; asking again returns the operation.
 *
 * The capacity is never reserved for a quote — a flood of quotes would lock it — so the last check before
 * settle is what keeps "paid, but no gas left" from happening.
 */

export type Limits = {
  quoteTtlSec: number;
  minUsdc: number;
  markup: number;
  /** Creations' worth of gas kept back: the quote is refused below 1 + this. */
  reserveCreations: number;
  perHourPerChain: number;
  perOwnerPerDay: number;
  perPayerPerDay: number;
  /** Wei a chain may spend on gas per rolling day. */
  dailyGasWei: bigint;
  breakerReverts: number;
  pauseSec: number;
};

export const DEFAULT_LIMITS: Limits = {
  quoteTtlSec: 120,
  minUsdc: 0.1,
  markup: 1.5,
  reserveCreations: 1,
  perHourPerChain: 20,
  perOwnerPerDay: 5,
  perPayerPerDay: 10,
  dailyGasWei: 10n ** 16n, // 0.01 ETH
  breakerReverts: 3,
  pauseSec: 6 * 3600,
};

export type RelayerDeps = {
  account: PrivateKeyAccount;
  clients: Map<number, RelayerClient>;
  /** Absent: quotes are served, creations refused (payments are not configured). */
  gate?: X402Gate;
  payTo?: Address;
  paymentNetworks: string[];
  state: RelayerState;
  save: () => void;
  strategies?: StrategyDeps;
  /** ETH/USD when the chain's Chainlink feed is stale or unreadable (insight's /v2/prices). */
  ethUsdFallback?: (chainId: number) => Promise<number | undefined>;
  limits?: Partial<Limits>;
  maxFeeCeiling?: (chainId: RelayerChainId) => bigint;
  /** Public base for `resource.url` — the URL the payer is told they pay for. */
  publicBase: string;
  /** True while a key rotation runs: nothing new is quoted or sent. */
  frozen?: () => string | undefined;
  /** How long POST /create waits for the receipt before answering 202. */
  waitMs?: number;
  worker?: { pollMs?: number; replaceAfterMs?: number; watchMs?: number; sleep?: (ms: number) => Promise<void>; nowMs?: () => number };
  now?: () => number;
  log?: (s: string) => void;
};

export type Answer = { status: number; body: unknown; headers?: Record<string, string> };

const asAnswer = (r: PaymentResult): Answer => (r.ok ? { status: 500, body: { error: "unexpected payment result" } } : { status: r.status, body: r.body, headers: r.headers });

export const quoteShape = {
  chainId: z.number().int().positive().describe("8453 Base, 42161 Arbitrum or 130 Unichain"),
  owner: createManagerShape.owner,
  strategy: createManagerShape.strategy,
  product: createManagerShape.product,
  pools: createManagerShape.pools,
  name: createManagerShape.name,
};
export type QuoteInput = z.infer<z.ZodObject<typeof quoteShape>>;

export type ChainStatus = {
  chainId: number;
  name: string;
  balanceWei: string;
  balance: string;
  symbol: "ETH";
  costWei: string;
  costUsd: number;
  capacity: number;
  status: "ok" | "low" | "empty" | "paused" | "unavailable";
  /** Not published: why a chain is paused or unavailable. */
  reason?: string;
};

export type StatusSnapshot = { address: Address; updatedAt: number; chains: ChainStatus[] };

export const LOW_CAPACITY = 5;
const DAY = 86_400;
const DEPLOYMENT_TOPIC_ABI = LPManagerFactoryAbi.filter((x) => x.type === "event" && x.name === "EnvelopV2Deployment");

/** "0.0123" — six decimals at most, no trailing zeros. */
export const ethString = (wei: bigint) => {
  const n = Number(formatEther(wei));
  return n === 0 ? "0" : n.toFixed(6).replace(/\.?0+$/, "");
};

/** The manager a receipt created: the `proxy` of the factory's EnvelopV2Deployment, never a CREATE2 guess. */
export function managerFromReceipt(receipt: Pick<Receipt, "logs">, factory: Address): Address | undefined {
  for (const l of receipt.logs) {
    if (l.address.toLowerCase() !== factory.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: DEPLOYMENT_TOPIC_ABI, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
      if (ev.eventName === "EnvelopV2Deployment") return getAddress((ev.args as { proxy: Address }).proxy);
    } catch {
      // another event
    }
  }
  return undefined;
}

/** Who pays and with which authorization, read from a PAYMENT-SIGNATURE before anything is settled. */
export function peekAuthorization(header: string): { network: string; from: Address; nonce: Hex; key: string } | undefined {
  try {
    const p = decodePaymentSignatureHeader(header) as { accepted?: { network?: string }; payload?: { authorization?: { from?: string; nonce?: string } } };
    const network = p.accepted?.network;
    const a = p.payload?.authorization;
    if (!network || !a?.from || !a.nonce) return undefined;
    return { network, from: getAddress(a.from), nonce: a.nonce as Hex, key: authorizationKey(network, a.from, a.nonce) };
  } catch {
    return undefined;
  }
}

export class Relayer {
  readonly limits: Limits;
  readonly workers = new Map<number, NonceWorker>();
  private readonly locks = new Set<string>();
  /** Chain → the quote being charged or handed to the worker there (task_269): nobody else is charged meanwhile. */
  private readonly sending = new Map<number, string>();
  private snapshot?: StatusSnapshot;

  constructor(private readonly d: RelayerDeps) {
    this.limits = { ...DEFAULT_LIMITS, ...d.limits };
    for (const chainId of RELAYER_CHAINS) {
      const client = d.clients.get(chainId);
      if (!client) continue;
      const ceiling = this.ceiling(chainId);
      this.workers.set(
        chainId,
        new NonceWorker({
          chainId,
          address: d.account.address,
          client,
          state: () => this.d.state,
          save: () => this.d.save(),
          sign: async (tx) =>
            (
              await signCreate(d.account, tx, {
                maxFeeCeiling: (c) => this.ceiling(c),
                isImplementation: async (c, factory, impl) =>
                  (await d.clients.get(c)!.readContract({ address: factory, abi: LPManagerFactoryAbi, functionName: "isImplementation", args: [impl] })) === true,
              })
            ).raw,
          onSent: (quoteId, nonce, hash) => this.onSent(quoteId, nonce, hash),
          onOutcome: (o) => this.onOutcome(o),
          maxFeeCeiling: ceiling,
          log: d.log,
          ...d.worker,
        }),
      );
    }
  }

  get address(): Address {
    return this.d.account.address;
  }

  private ceiling(chainId: RelayerChainId) {
    return this.d.maxFeeCeiling?.(chainId) ?? MAX_FEE_CEILING_WEI[chainId];
  }
  private now() {
    return (this.d.now ?? (() => Math.floor(Date.now() / 1000)))();
  }
  private log(s: string) {
    (this.d.log ?? console.log)(s);
  }
  private get state() {
    return this.d.state;
  }

  // ─────────────────────────── limits ───────────────────────────

  private paused(chainId: number): string | undefined {
    const b = this.state.breaker[chainId];
    if (b?.pausedUntil && b.pausedUntil > this.now()) return b.reason ?? "paused";
    return undefined;
  }

  private ops(): Operation[] {
    return Object.values(this.state.ops);
  }

  private spentWei(chainId: number, since: number): bigint {
    return this.ops()
      .filter((o) => o.chainId === chainId && o.updatedAt >= since && o.feeWei)
      .reduce((s, o) => s + BigInt(o.feeWei!), 0n);
  }

  /** The first limit this creation would break, or undefined. `payer` only once it is known. */
  private limitProblem(chainId: number, owner: Address, costWei: bigint, payer?: Address): string | undefined {
    const now = this.now();
    const ops = this.ops();
    const L = this.limits;
    if (ops.filter((o) => o.chainId === chainId && o.createdAt > now - 3600).length >= L.perHourPerChain) return `the relayer's limit of ${L.perHourPerChain} creations an hour on this chain is reached; try later`;
    if (ops.filter((o) => o.owner.toLowerCase() === owner.toLowerCase() && o.createdAt > now - DAY).length >= L.perOwnerPerDay) return `${owner} already got ${L.perOwnerPerDay} relayed creations today`;
    if (payer && ops.filter((o) => o.payer.toLowerCase() === payer.toLowerCase() && o.createdAt > now - DAY).length >= L.perPayerPerDay) return `${payer} already paid for ${L.perPayerPerDay} relayed creations today`;
    if (this.spentWei(chainId, now - DAY) + costWei > L.dailyGasWei) return "the relayer's daily gas budget on this chain is spent; try tomorrow";
    return undefined;
  }

  /** Creations the balance covers after the reserve, at `costWei` each. */
  capacity(balance: bigint, costWei: bigint): number {
    if (costWei <= 0n) return 0;
    const free = balance - BigInt(this.limits.reserveCreations) * costWei;
    return free <= 0n ? 0 : Number(free / costWei);
  }

  // ─────────────────────────── quote ───────────────────────────

  async quote(input: QuoteInput): Promise<Answer> {
    try {
      return await this.quoteInner(input);
    } catch (e) {
      if (e instanceof AgentInputError) return { status: e.status, body: { error: e.message } };
      throw e;
    }
  }

  private async quoteInner(input: QuoteInput): Promise<Answer> {
    const frozen = this.d.frozen?.();
    if (frozen) return { status: 503, body: { error: `the relayer is not taking work right now: ${frozen}` } };
    if (!isRelayerChain(input.chainId)) {
      return { status: 400, body: { error: `chainId ${input.chainId}: the relayer creates on Base (8453), Arbitrum (42161) and Unichain (130). Elsewhere use prepare_create_manager and pay the gas yourself.` } };
    }
    const chainId = input.chainId;
    const client = this.d.clients.get(chainId);
    if (!client) return { status: 503, body: { error: `the relayer has no RPC for chain ${chainId} right now` } };
    const pause = this.paused(chainId);
    if (pause) return { status: 503, body: { error: `the relayer is paused on ${CHAIN_BY_ID[chainId].name}: ${pause}` } };

    const r = await resolveCreate(input, { strategies: this.d.strategies });
    if (r.owner.toLowerCase() === this.address.toLowerCase()) throw new AgentInputError("owner: the relayer's own address cannot own a manager; name the wallet that should");

    let est;
    try {
      est = await estimateCost(client, chainId, this.address, r.factory, r.data);
    } catch (e) {
      if (e instanceof GasTooHigh) return { status: 422, body: { error: e.message } };
      const sim = decodeSimRevert(e);
      return { status: 422, body: { error: `the creation would fail: ${sim.message}`, ...(sim.errorName ? { errorName: sim.errorName } : {}) } };
    }
    let eth;
    try {
      eth = await ethUsd(client, chainId, this.now(), this.d.ethUsdFallback ? () => this.d.ethUsdFallback!(chainId) : undefined);
    } catch (e) {
      return { status: 503, body: { error: `${(e as Error).message}; the relayer cannot price a creation now` } };
    }
    const amount = priceUsdcAtomic(est.costWei, eth.usd, this.limits.markup, this.limits.minUsdc);

    const balance = await client.getBalance({ address: this.address });
    const capacity = this.capacity(balance, est.costWei);
    if (capacity < 1) {
      return { status: 503, body: { error: `the relayer is out of gas on ${CHAIN_BY_ID[chainId].name} for now (nothing is charged); try later or another chain`, capacity: 0 } };
    }
    const limit = this.limitProblem(chainId, r.owner, est.costWei);
    if (limit) return { status: 429, body: { error: limit } };

    const warnings: string[] = [];
    const code = await client.getCode({ address: r.owner }).catch(() => undefined);
    if (code && code !== "0x" && !code.toLowerCase().startsWith("0xef0100")) {
      warnings.push(`${r.owner} is a contract on ${CHAIN_BY_ID[chainId].name}: it receives the manager NFT (ERC-721), and only it can then use the manager — make sure it can.`);
    } else if (!code || code === "0x") {
      warnings.push(`The NFT goes to ${r.owner} on ${CHAIN_BY_ID[chainId].name}. If that address is a smart account on another chain, it may not exist here.`);
    }

    const now = this.now();
    const id = `q_${randomBytes(12).toString("hex")}`;
    const q: Quote = {
      id,
      chainId,
      owner: r.owner,
      product: r.product,
      implementation: r.implementation,
      factory: r.factory,
      initData: r.initData,
      data: r.data,
      pools: r.pools.length,
      ...(r.strategy ? { strategy: r.strategy } : {}),
      name: r.name,
      amount: amount.toString(),
      costWei: est.costWei.toString(),
      gas: est.gas.toString(),
      ethUsd: eth.usd,
      createdAt: now,
      expiresAt: now + this.limits.quoteTtlSec,
    };
    this.state.quotes[id] = q;
    prune(this.state, now);
    this.d.save();
    return {
      status: 200,
      body: {
        ...this.quoteView(q),
        relayer: { address: this.address, balanceWei: balance.toString(), balance: ethString(balance), symbol: "ETH", capacity },
        cost: {
          gas: est.gas.toString(),
          gasLimit: est.gasLimit.toString(),
          maxFeePerGas: est.maxFeePerGas.toString(),
          l1FeeWei: est.l1Fee.toString(),
          costWei: est.costWei.toString(),
          costUsd: Math.round(usdOf(priceUsdcAtomic(est.costWei, eth.usd, 1, 0)) * 1e4) / 1e4,
          ethUsd: eth.usd,
          ethUsdSource: eth.source,
          markup: this.limits.markup,
          minimumUsdc: this.limits.minUsdc,
        },
        warnings,
      },
    };
  }

  private quoteView(q: Quote) {
    return {
      quoteId: q.id,
      chainId: q.chainId,
      chain: CHAIN_BY_ID[q.chainId]?.name ?? String(q.chainId),
      owner: q.owner,
      product: q.product,
      pools: q.pools,
      ...(q.strategy ? { strategy: q.strategy } : {}),
      name: q.name,
      factory: q.factory,
      implementation: q.implementation,
      priceUsdc: usdOf(q.amount),
      amount: q.amount,
      payment: {
        scheme: "x402 exact (USDC, EIP-3009)",
        networks: this.d.paymentNetworks.map((n) => ({ network: n, name: { "eip155:8453": "Base", "eip155:42161": "Arbitrum", "eip155:84532": "Base Sepolia" }[n] ?? n, asset: USDC_BY_NETWORK[n]?.asset })),
        ...(this.d.payTo ? { payTo: this.d.payTo } : {}),
        enabled: !!this.d.gate,
      },
      expiresAt: q.expiresAt,
      terms:
        "One payment buys one creation of exactly this manager (this owner, chain, product and pools); paying again for the same quoteId returns the operation. " +
        "The price is gas × 1.2 × fee + L1 fee, × 1.5, at least the minimum. If gas rises before the creation, a new price is asked and nothing is settled. " +
        "A creation that fails after the payment is refunded by hand.",
    };
  }

  // ─────────────────────────── create ───────────────────────────

  private resourceOf(q: Quote) {
    return `${this.d.publicBase.replace(/\/$/, "")}/v2/agent/create/${q.id}`;
  }
  private descriptionOf(q: Quote) {
    return `Depilot relayer: create a ${q.product} manager on ${CHAIN_BY_ID[q.chainId]?.name ?? q.chainId} for ${q.owner} (${q.pools} pool${q.pools === 1 ? "" : "s"})`;
  }

  /** `paymentHeader` is the PAYMENT-SIGNATURE (base64 PaymentPayload); absent → the 402 for this quote. */
  async create(quoteId: string, paymentHeader?: string): Promise<Answer> {
    if (quoteId === SAMPLE_QUOTE_ID) return this.createSample(paymentHeader);
    const existing = this.state.ops[quoteId];
    if (existing) return { status: existing.status === "failed" ? 502 : existing.status === "done" ? 200 : 202, body: this.opView(existing) };
    const q = this.state.quotes[quoteId];
    if (!q) return { status: 404, body: { error: "no such quote; ask quote_create_manager for one" } };
    if (this.locks.has(quoteId)) return { status: 409, body: { error: "this quote is being processed; get_operation follows it" } };
    this.locks.add(quoteId);
    try {
      return await this.createLocked(q, paymentHeader);
    } finally {
      this.locks.delete(quoteId);
    }
  }

  /**
   * The sample quote (task_333): what a directory's checker gets from the schema's `examples`. Without a payment it
   * answers the real 402 at the minimum price, to the real payTo. With a payment it answers the same 402 with the
   * refusal as `error`, the way an invalid payment is answered: the payment is never verified or settled, because
   * there is nothing to create.
   */
  private async createSample(paymentHeader?: string): Promise<Answer> {
    if (!this.d.gate) return { status: 503, body: { error: "the relayer takes no payments right now (not configured); nothing was charged" } };
    const amount = BigInt(Math.round(this.limits.minUsdc * 1e6)).toString();
    const refusal = paymentHeader
      ? `${SAMPLE_QUOTE_ID} is the sample quote for directory checks; a payment for it is refused and nothing was charged. Ask quote_create_manager for a real quote.`
      : undefined;
    return asAnswer(
      await this.d.gate.demand(
        `${this.d.publicBase.replace(/\/$/, "")}/v2/agent/create/${SAMPLE_QUOTE_ID}`,
        { amount, description: "Depilot relayer: sample quote for directory checks — a payment for it is refused; ask quote_create_manager for a real quote" },
        refusal,
      ),
    );
  }

  private async createLocked(q: Quote, paymentHeader?: string): Promise<Answer> {
    const frozen = this.d.frozen?.();
    if (frozen) return { status: 503, body: { error: `the relayer is not taking work right now: ${frozen}` } };
    const now = this.now();
    if (now > q.expiresAt) return { status: 410, body: { error: "this quote has expired; ask quote_create_manager for a new one (nothing was charged)" } };
    const chainId = q.chainId as RelayerChainId;
    const pause = this.paused(chainId);
    if (pause) return { status: 503, body: { error: `the relayer is paused on ${CHAIN_BY_ID[chainId].name}: ${pause} (nothing was charged)` } };
    const client = this.d.clients.get(chainId);
    const worker = this.workers.get(chainId);
    if (!client || !worker) return { status: 503, body: { error: `the relayer has no RPC for chain ${chainId} right now` } };
    if (!this.d.gate) return { status: 503, body: { error: "the relayer takes no payments right now (not configured); nothing was charged" } };

    // The chain as it is now, not as it was at the quote.
    let est;
    try {
      est = await estimateCost(client, chainId, this.address, q.factory, q.data);
    } catch (e) {
      if (e instanceof GasTooHigh) return { status: 422, body: { error: `${e.message} (nothing was charged)` } };
      return { status: 422, body: { error: `the creation would fail now: ${decodeSimRevert(e).message} (nothing was charged)` } };
    }
    let eth;
    try {
      eth = await ethUsd(client, chainId, now, this.d.ethUsdFallback ? () => this.d.ethUsdFallback!(chainId) : undefined);
    } catch (e) {
      return { status: 503, body: { error: `${(e as Error).message} (nothing was charged)` } };
    }
    const price = priceUsdcAtomic(est.costWei, eth.usd, this.limits.markup, this.limits.minUsdc);
    if (price > BigInt(q.amount)) {
      q.amount = price.toString();
      q.costWei = est.costWei.toString();
      q.gas = est.gas.toString();
      q.ethUsd = eth.usd;
      q.expiresAt = now + this.limits.quoteTtlSec;
      this.d.save();
      return asAnswer(await this.d.gate.demand(this.resourceOf(q), { amount: q.amount, description: this.descriptionOf(q) }, `gas went up since the quote: the price is now ${usdOf(price)} USDC — sign a payment for it (nothing was charged)`));
    }
    const balance = await client.getBalance({ address: this.address }).catch(() => undefined);
    if (balance === undefined) return { status: 503, body: { error: "the relayer cannot read its balance right now (nothing was charged)" } };
    if (this.capacity(balance, est.costWei) < 1) return { status: 503, body: { error: `the relayer is out of gas on ${CHAIN_BY_ID[chainId].name} for now (nothing was charged)` } };
    if (this.chainBusy(chainId, worker)) return this.busyAnswer(chainId);

    if (!paymentHeader) return asAnswer(await this.d.gate.demand(this.resourceOf(q), { amount: q.amount, description: this.descriptionOf(q) }));
    const pre = peekAuthorization(paymentHeader);
    if (pre && this.state.used[pre.key]) return { status: 409, body: { error: "this payment authorization was already used; sign a new one" } };
    const limit = this.limitProblem(chainId, q.owner, est.costWei, pre?.from);
    if (limit) return { status: 429, body: { error: `${limit} (nothing was charged)` } };

    // Check and reserve with no await in between: two creations on one chain cannot both reach the charge.
    if (this.chainBusy(chainId, worker)) return this.busyAnswer(chainId);
    this.sending.set(chainId, q.id);
    let paid;
    try {
      paid = await this.d.gate.charge({ "payment-signature": paymentHeader }, this.resourceOf(q), { amount: q.amount, description: this.descriptionOf(q) });
    } catch (e) {
      this.release(chainId, q.id);
      throw e;
    }
    if (!paid.ok) {
      this.release(chainId, q.id);
      return { status: paid.status, body: paid.body, headers: paid.headers };
    }
    if (paid.nonce && this.state.used[paid.nonce] && this.state.used[paid.nonce] !== q.id) {
      this.release(chainId, q.id);
      this.log(`[relayer] REFUSED ${q.id}: authorization ${paid.nonce} already bought ${this.state.used[paid.nonce]}`);
      return { status: 409, body: { error: "this payment authorization was already used; sign a new one" } };
    }
    const op: Operation = {
      quoteId: q.id,
      chainId,
      owner: q.owner,
      status: "paid",
      payer: pre?.from ?? ("0x0000000000000000000000000000000000000000" as Address),
      payment: { amount: paid.amount, network: paid.network, ref: paid.ref, authorization: paid.nonce ?? pre?.key ?? "" },
      createdAt: now,
      updatedAt: now,
    };
    this.state.ops[q.id] = op;
    if (paid.nonce) this.state.used[paid.nonce] = q.id;
    this.d.save();
    this.log(`[relayer] paid ${q.id}: ${usdOf(paid.amount)} USDC on ${paid.network} (${paid.ref}) — creating ${q.product} on ${chainId} for ${q.owner}`);

    const job = worker.send({ quoteId: q.id, to: q.factory, data: q.data, gas: est.gasLimit, maxFeePerGas: est.maxFeePerGas, maxPriorityFeePerGas: est.maxPriorityFeePerGas });
    // Released when the worker is done with this job; a transaction still pending then stays in `inflight` (worker.busy).
    void job.then(
      () => this.release(chainId, q.id),
      () => this.release(chainId, q.id),
    );
    const waitMs = this.d.waitMs ?? 45_000;
    await Promise.race([job.catch(() => undefined), new Promise((r) => setTimeout(r, waitMs).unref?.())]);
    const cur = this.state.ops[q.id];
    const status = cur.status === "done" ? 201 : cur.status === "failed" ? 502 : 202;
    return { status, body: this.opView(cur), headers: paid.headers };
  }

  /** The worker still owns the chain (a transaction in flight) or another creation there is charged/queued. */
  private chainBusy(chainId: number, worker: NonceWorker): boolean {
    return worker.busy || this.sending.has(chainId);
  }
  private busyAnswer(chainId: number): Answer {
    return { status: 503, body: { error: `the relayer is still finishing an earlier creation on ${CHAIN_BY_ID[chainId].name}; try again in a few minutes (nothing was charged)` } };
  }
  private release(chainId: number, quoteId: string) {
    if (this.sending.get(chainId) === quoteId) this.sending.delete(chainId);
  }

  private onSent(quoteId: string, nonce: number, hash: Hex) {
    const op = this.state.ops[quoteId];
    if (!op) return;
    op.status = op.status === "paid" ? "sent" : op.status;
    op.nonce = nonce;
    op.txHash = hash;
    op.hashes = [...new Set([...(op.hashes ?? []), hash])];
    op.updatedAt = this.now();
    this.d.save();
  }

  private onOutcome(o: SendOutcome) {
    const op = this.state.ops[o.quoteId];
    const q = this.state.quotes[o.quoteId];
    if (!op) return;
    const now = this.now();
    op.updatedAt = now;
    const b = (this.state.breaker[op.chainId] ??= { reverts: 0 });
    if (o.kind === "error") {
      op.status = "failed";
      op.error = o.error;
      op.refund = "manual";
      this.log(`[relayer] FAILED ${o.quoteId} after payment ${op.payment.ref}: ${o.error} — refund by hand`);
    } else if (o.kind === "receipt") {
      const r = o.receipt;
      op.txHash = o.hash;
      op.blockNumber = r.blockNumber.toString();
      op.gasUsed = r.gasUsed.toString();
      op.feeWei = (r.gasUsed * r.effectiveGasPrice + (r.l1Fee ?? 0n)).toString();
      const manager = r.status === "success" && q ? managerFromReceipt(r, q.factory) : undefined;
      if (manager) {
        op.status = "done";
        op.manager = manager;
        b.reverts = 0;
        this.log(`[relayer] created ${manager} on ${op.chainId} for ${op.owner} (${o.quoteId}, ${o.hash})`);
        if (q && r.gasUsed * 2n > BigInt(q.gas) * 3n) this.pause(op.chainId, `gasUsed ${r.gasUsed} is over 1.5× the estimate ${q.gas}`);
      } else {
        op.status = "failed";
        op.error = r.status === "success" ? "mined, but no EnvelopV2Deployment event from the factory" : "reverted on chain";
        op.refund = "manual";
        b.reverts += 1;
        this.log(`[relayer] FAILED ${o.quoteId}: ${op.error} (${o.hash}) — refund by hand`);
        if (b.reverts >= this.limits.breakerReverts) this.pause(op.chainId, `${b.reverts} creations in a row reverted`);
      }
    }
    this.d.save();
  }

  private pause(chainId: number, reason: string) {
    const b = (this.state.breaker[chainId] ??= { reverts: 0 });
    b.pausedUntil = this.now() + this.limits.pauseSec;
    b.reason = reason;
    this.log(`[relayer] PAUSED chain ${chainId} until ${new Date(b.pausedUntil * 1000).toISOString()}: ${reason}`);
    this.d.save();
  }

  unpause(chainId: number) {
    this.state.breaker[chainId] = { reverts: 0 };
    this.d.save();
  }

  opView(op: Operation) {
    const q = this.state.quotes[op.quoteId];
    const explorer = CHAIN_BY_ID[op.chainId]?.blockExplorers?.default.url;
    return {
      quoteId: op.quoteId,
      status: op.status,
      chainId: op.chainId,
      owner: op.owner,
      ...(q ? { product: q.product, pools: q.pools, ...(q.strategy ? { strategy: q.strategy } : {}) } : {}),
      ...(op.manager ? { manager: op.manager, appUrl: managerUrl(op.chainId, op.manager) } : {}),
      ...(op.txHash ? { txHash: op.txHash, ...(explorer ? { txUrl: `${explorer}/tx/${op.txHash}` } : {}) } : {}),
      ...(op.gasUsed ? { gasUsed: op.gasUsed } : {}),
      payment: { amountUsdc: usdOf(op.payment.amount), network: op.payment.network, ref: op.payment.ref },
      ...(op.error ? { error: op.error } : {}),
      ...(op.refund ? { refund: "The payment is refunded by hand: write to the Depilot team with this quoteId." } : {}),
      createdAt: op.createdAt,
      updatedAt: op.updatedAt,
      next:
        op.status === "done"
          ? ["prepare_deposit to fund it", "prepare_set_operator to allow an operator agent — your own, or Depilot's cloud executor (executor_terms → executor_prepare) when nothing local can sign", "watch_prepare to have the Watcher follow a strategy"]
          : op.status === "failed"
            ? []
            : ["get_operation(quoteId) until status is done"],
    };
  }

  op(quoteId: string): Answer {
    if (quoteId === SAMPLE_QUOTE_ID) return { status: 200, body: { quoteId, status: "sample", note: "the sample quote for directory checks: it never creates a manager; ask quote_create_manager for a real quote" } };
    const op = this.state.ops[quoteId];
    if (op) return { status: 200, body: this.opView(op) };
    const q = this.state.quotes[quoteId];
    if (q) return { status: 200, body: { ...this.quoteView(q), status: this.now() > q.expiresAt ? "expired" : "quoted" } };
    return { status: 404, body: { error: "no such quote" } };
  }

  // ─────────────────────────── status ───────────────────────────

  get lastStatus(): StatusSnapshot | undefined {
    return this.snapshot;
  }

  /** Balance, typical cost and capacity per chain — the snapshot /status serves and the footer shows. */
  async refreshStatus(): Promise<StatusSnapshot> {
    const now = this.now();
    const chains = await Promise.all(
      RELAYER_CHAINS.map(async (chainId): Promise<ChainStatus> => {
        const name = CHAIN_BY_ID[chainId].name;
        const base = { chainId, name, symbol: "ETH" as const };
        const client = this.d.clients.get(chainId);
        if (!client) return { ...base, balanceWei: "0", balance: "0", costWei: "0", costUsd: 0, capacity: 0, status: "unavailable", reason: "no RPC configured" };
        try {
          const factory = deploymentAddresses(chainId).factory!;
          const typicalData = `0x${"ab".repeat(1284)}` as Hex; // a four-pool create's calldata length, for the L1 fee
          const [balance, fees, l1] = await Promise.all([
            client.getBalance({ address: this.address }),
            client.estimateFeesPerGas(),
            client.l1Fee({ account: this.address, to: factory, data: typicalData }).catch(() => 0n),
          ]);
          const cost = costOf(TYPICAL_GAS[chainId], fees.maxFeePerGas, l1);
          const eth = await ethUsd(client, chainId, now, this.d.ethUsdFallback ? () => this.d.ethUsdFallback!(chainId) : undefined).catch(() => undefined);
          const capacity = this.capacity(balance, cost);
          const pause = this.paused(chainId);
          const status: ChainStatus["status"] = pause ? "paused" : capacity < 1 ? "empty" : capacity < LOW_CAPACITY ? "low" : "ok";
          return {
            ...base,
            balanceWei: balance.toString(),
            balance: ethString(balance),
            costWei: cost.toString(),
            costUsd: eth ? Math.round(Number(formatEther(cost)) * eth.usd * 1e4) / 1e4 : 0,
            capacity,
            status,
            ...(pause ? { reason: pause } : {}),
          };
        } catch (e) {
          return { ...base, balanceWei: "0", balance: "0", costWei: "0", costUsd: 0, capacity: 0, status: "unavailable", reason: errText(e, 160) };
        }
      }),
    );
    this.snapshot = { address: this.address, updatedAt: now, chains };
    return this.snapshot;
  }
}
