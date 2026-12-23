import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, getAddress, keccak256, type Address, type Hex } from "viem";
import { encodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload } from "@x402/core/types";
import { LPManagerFactoryAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import { buildInitData } from "@/lib/create/initData";
import type { PoolConfig } from "@/lib/types";
import { authorizationKey, type ChargeOpts, type X402Gate } from "../watch/payment.js";
import type { PaymentResult } from "../watch/service.js";
import type { Receipt, RelayerClient } from "./price.js";

/** Test-only helpers for the relayer (task_249, stage 2): real calldata, a fake chain, a fake x402 gate. */

export const ZERO: Address = "0x0000000000000000000000000000000000000000";
export const OWNER: Address = "0x2222222222222222222222222222222222222222";
const ARB_WETH: Address = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";
const ARB_USDC: Address = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";

/** `n` distinct hookless pool keys (Stable ranges included) over a handful of currencies. */
export function pools(n: number): PoolConfig[] {
  return Array.from({ length: n }, (_, i) => {
    const ts = 10 + i;
    return { key: { currency0: ARB_WETH, currency1: ARB_USDC, fee: 500 + i, tickSpacing: ts, hooks: ZERO }, tickLower: -ts * 10, tickUpper: ts * 10 };
  });
}

/** createManagerNondeterministic calldata as the relayer builds it, with knobs to break each invariant. */
export function createCall(
  o: { chainId?: number; owner?: Address; initOwner?: Address; product?: "stable" | "volatile"; n?: number; impl?: Address; oracle?: Address } = {},
): { data: Hex; initData: Hex; factory: Address; implementation: Address } {
  const chainId = o.chainId ?? 42161;
  const a = deploymentAddresses(chainId);
  const product = o.product ?? "stable";
  const owner = o.owner ?? OWNER;
  const initData = buildInitData({ product, owner: o.initOwner ?? owner, name: "t", descriptor: a.descriptor, oracle: o.oracle ?? a.oracle, pools: pools(o.n ?? 2) })!;
  const implementation = o.impl ?? (product === "stable" ? a.impl! : a.volatileImpl!);
  return { data: encodeFunctionData({ abi: LPManagerFactoryAbi, functionName: "createManagerNondeterministic", args: [implementation, owner, initData] }), initData, factory: a.factory!, implementation };
}

/** The factory's EnvelopV2Deployment log for `proxy`. */
export function deploymentLog(factory: Address, proxy: Address, implementation: Address) {
  const topics = encodeEventTopics({ abi: LPManagerFactoryAbi, eventName: "EnvelopV2Deployment", args: { proxy, implementation } }) as Hex[];
  return { address: factory, topics, data: encodeAbiParameters([{ type: "uint256" }], [3000n]) };
}

export type FakeChain = RelayerClient & {
  balance: bigint;
  gas: bigint;
  fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint };
  l1: bigint;
  /** Chainlink answer (8 decimals) and its age. */
  feed: { answer: bigint; updatedAt: number };
  revert?: Error;
  implementationAllowed: boolean;
  sent: Hex[];
  receipts: Map<Hex, Receipt>;
  /** What the node does with a raw transaction: mine it (default) or keep it pending. */
  onSend: (raw: Hex) => "mine" | "revert" | "pending";
  pendingNonce: number;
  latestNonce: number;
  proxy: Address;
};

export function fakeChain(over: Partial<FakeChain> = {}): FakeChain {
  const c: FakeChain = {
    balance: 10n ** 16n, // 0.01 ETH
    gas: 830_000n,
    fees: { maxFeePerGas: 20_000_000n, maxPriorityFeePerGas: 1_000_000n }, // 0.02 gwei
    l1: 0n,
    feed: { answer: 3_000n * 10n ** 8n, updatedAt: 0 },
    implementationAllowed: true,
    sent: [],
    receipts: new Map(),
    onSend: () => "mine",
    pendingNonce: 7,
    latestNonce: 7,
    proxy: getAddress("0x3d536d021f75a96f46f2f07a5ef6f59014d6dbde"),
    async estimateGas() {
      if (c.revert) throw c.revert;
      return c.gas;
    },
    async estimateFeesPerGas() {
      return c.fees;
    },
    async l1Fee() {
      return c.l1;
    },
    async getBalance() {
      return c.balance;
    },
    async getCode() {
      return undefined;
    },
    async readContract(args: unknown) {
      const fn = (args as { functionName: string }).functionName;
      if (fn === "decimals") return 8;
      if (fn === "latestRoundData") return [1n, c.feed.answer, 0n, BigInt(c.feed.updatedAt), 1n] as const;
      if (fn === "isImplementation") return c.implementationAllowed;
      throw new Error(`unexpected read ${fn}`);
    },
    async getTransactionCount({ blockTag }) {
      return blockTag === "pending" ? c.pendingNonce : c.latestNonce;
    },
    async sendRawTransaction({ serializedTransaction }) {
      c.sent.push(serializedTransaction);
      const hash = keccak256(serializedTransaction);
      const what = c.onSend(serializedTransaction);
      if (what !== "pending") {
        const a = deploymentAddresses(42161);
        c.receipts.set(hash, {
          status: what === "mine" ? "success" : "reverted",
          transactionHash: hash,
          blockNumber: 100n,
          gasUsed: 800_000n,
          effectiveGasPrice: 10_000_000n,
          logs: what === "mine" ? [deploymentLog(a.factory!, c.proxy, a.impl!)] : [],
        });
        c.latestNonce += 1;
        c.pendingNonce = c.latestNonce;
      } else c.pendingNonce += 1;
      return hash;
    },
    async getTransactionReceipt({ hash }) {
      return c.receipts.get(hash) ?? null;
    },
    ...over,
  };
  return c;
}

/** An x402 v2 PaymentPayload header from `from` with `nonce` for `amount` — what a payer's wallet would send. */
export function paymentHeader(from: Address, nonce: Hex, amount = "100000", network = "eip155:8453"): string {
  const accepted = { scheme: "exact", network, amount, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: "0x9999999999999999999999999999999999999999", maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } };
  const p = {
    x402Version: 2,
    resource: { url: "https://unisafe.envelop.is/v2/agent/create/q", description: "", mimeType: "application/json" },
    accepted,
    payload: { signature: "0xdead", authorization: { from, to: accepted.payTo, value: amount, validAfter: "0", validBefore: "9999999999", nonce } },
  };
  return encodePaymentSignatureHeader(p as unknown as PaymentPayload);
}

export type FakeGate = X402Gate & { charges: { resource: string; amount?: string }[]; demands: { amount?: string; error?: string }[]; demandResources: string[]; settle: (h: string, amount: string) => PaymentResult };

/** A gate whose settle succeeds for a header that carries the asked amount (overridable). */
export function fakeGate(): FakeGate {
  const g: FakeGate = {
    terms: { scheme: "x402", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: "0x9999999999999999999999999999999999999999" },
    charges: [],
    demands: [],
    demandResources: [],
    settle: (h, amount) => {
      const p = JSON.parse(Buffer.from(h, "base64").toString("utf8"));
      if (p.accepted.amount !== amount) return { ok: false, status: 402, body: { error: "the payment does not match this price" } };
      const a = p.payload.authorization;
      return { ok: true, amount, ref: `0x${"cd".repeat(32)}`, network: p.accepted.network, nonce: authorizationKey(p.accepted.network, a.from, a.nonce), headers: { "PAYMENT-RESPONSE": "settled" } };
    },
    async charge(headers: Record<string, string | string[] | undefined>, resource: string, opts?: ChargeOpts) {
      g.charges.push({ resource, amount: opts?.amount });
      const h = headers["payment-signature"] as string | undefined;
      if (!h) return { ok: false, status: 402, body: { error: "payment required", amount: opts?.amount } };
      return g.settle(h, opts?.amount ?? "0");
    },
    async demand(resource, opts, error) {
      g.demands.push({ amount: opts.amount, error });
      g.demandResources.push(resource);
      const pr = paymentRequired(resource, opts.amount ?? "0", error);
      return { ok: false, status: 402, body: pr, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(pr as never) } };
    },
  };
  return g;
}

/** A v2 PaymentRequired for `amount` on Base, as the real gate builds it. */
export function paymentRequired(resource: string, amount: string, error?: string) {
  return {
    x402Version: 2 as const,
    error: error ?? "payment required",
    resource: { url: resource, description: "Envelop relayer", mimeType: "application/json" },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453" as const,
        amount,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: "0x9999999999999999999999999999999999999999",
        maxTimeoutSeconds: 300,
        extra: { name: "USD Coin", version: "2", paymentFlow: "upfront" },
      },
    ],
  };
}

/** The decoded PaymentPayload behind paymentHeader — what an x402 MCP client puts in _meta["x402/payment"]. */
export function paymentPayload(from: Address, nonce: Hex, amount = "100000") {
  return JSON.parse(Buffer.from(paymentHeader(from, nonce, amount), "base64").toString("utf8"));
}
