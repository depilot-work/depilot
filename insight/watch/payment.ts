import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { verifyTypedData, type Address, type Hex } from "viem";
import { cdpJwt } from "./cdpJwt.js";
import type { PaymentGate, PaymentResult } from "./service.js";

/**
 * x402 for the Watcher (task_232): one payment buys one period of one watch.
 *
 * x402 v2 (`@x402/*`, protocol headers PAYMENT-REQUIRED / PAYMENT-SIGNATURE / PAYMENT-RESPONSE), the
 * `exact` scheme on USDC (EIP-3009: one signature, no gas for the payer), settled by Coinbase's CDP
 * facilitator — so this process holds an API key but no wallet, and pays no gas. CDP settles on Base and
 * Arbitrum (not Ethereum mainnet or Unichain), so payment is taken there whatever chain the manager is on.
 *
 * Settle first, activate after (`paymentFlow: "upfront"`): the effect — a period of watching — cannot be
 * taken back, and an EIP-3009 authorization does not cover the request body. So the price is recomputed
 * here for every request, the payload must match it exactly, and only a settled transfer extends a
 * watch. A replayed authorization fails at settle (its nonce is spent on chain). A settle that times out
 * is indeterminate; the authorization's state on the USDC contract decides it (`authorizationState`).
 */

export type X402Config = {
  priceUsdc: number;
  payTo: Address;
  /** CAIP-2, e.g. `eip155:8453`, `eip155:42161`; the first is the one `terms` names. */
  networks: string[];
  facilitatorUrl: string;
  cdp?: { keyId: string; keySecret: string };
  /** `USDC.authorizationState(from, nonce)` on the payment chain — for a settle whose outcome is unknown. */
  authorizationUsed?: (network: string, asset: Address, from: Address, nonce: Hex) => Promise<boolean>;
  /** `USDC.balanceOf(owner)` on the payment chain — checked before settle (task_241). */
  balanceOf?: (network: string, asset: Address, owner: Address) => Promise<bigint>;
  /**
   * EIP-712 check of the payer's authorization on the payment chain — through the chain's client, so a
   * contract wallet (ERC-1271/6492) passes too (task_247). Default: an EOA check, offline.
   */
  verifyTypedData?: (network: string, args: Parameters<typeof verifyTypedData>[0]) => Promise<boolean>;
};

const TRANSFER_WITH_AUTHORIZATION = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

type Authorization = { from: Address; to: Address; value: string; validAfter: string; validBefore: string; nonce: Hex };

/** `network:from:nonce`, lowercase — one EIP-3009 authorization, wherever it is presented. */
export const authorizationKey = (network: string, from: string, nonce: string) => `${network}:${from}:${nonce}`.toLowerCase();

/**
 * Why this authorization cannot pay `amount` to `payTo` now, or null. With `paymentFlow: "upfront"` the
 * resource server never calls the facilitator's /verify (validity "is established by settle"), so before
 * task_247 nothing looked at the signature before settle — and a settle that errored was then judged by
 * `authorizationState` alone: any spent authorization (public on chain), replayed or forged, bought a period.
 */
export async function authorizationProblem(
  auth: Partial<Authorization> | undefined,
  signature: unknown,
  network: string,
  payTo: Address,
  amount: string,
  nowSec: number,
  verify: NonNullable<X402Config["verifyTypedData"]>,
): Promise<string | null> {
  const usdc = USDC_BY_NETWORK[network];
  if (!usdc) return `no USDC known on ${network}`;
  if (!auth?.from || !auth.to || auth.value === undefined || auth.validAfter === undefined || auth.validBefore === undefined || !auth.nonce || typeof signature !== "string") {
    return "the payment carries no EIP-3009 authorization";
  }
  if (auth.to.toLowerCase() !== payTo.toLowerCase()) return "the authorization pays someone else";
  if (String(auth.value) !== amount) return "the authorization is not for this price";
  if (BigInt(auth.validAfter) > BigInt(nowSec)) return "the authorization is not valid yet";
  if (BigInt(auth.validBefore) <= BigInt(nowSec)) return "the authorization has expired";
  let ok = false;
  try {
    ok = await verify(network, {
      address: auth.from,
      domain: { name: usdc.name, version: usdc.version, chainId: Number(network.split(":")[1]), verifyingContract: usdc.asset },
      types: TRANSFER_WITH_AUTHORIZATION,
      primaryType: "TransferWithAuthorization",
      message: { from: auth.from, to: auth.to, value: BigInt(auth.value), validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore), nonce: auth.nonce },
      signature: signature as Hex,
    });
  } catch {
    ok = false;
  }
  return ok ? null : "the authorization is not signed by its payer";
}

const NETWORK_NAMES: Record<string, string> = { "eip155:8453": "Base", "eip155:42161": "Arbitrum", "eip155:84532": "Base Sepolia" };

/**
 * The answer for a payer whose USDC on the payment network is short of the price, or null (task_241).
 * Without it the facilitator's settle failed and the person saw a 502 "could not be settled".
 */
export function shortOfFunds(balance: bigint, amount: bigint, network: string): string | null {
  if (balance >= amount) return null;
  const usd = (x: bigint) => (Number(x) / 1e6).toFixed(2).replace(/\.?0+$/, "") || "0";
  return `not enough USDC on ${NETWORK_NAMES[network] ?? network}: the wallet holds ${usd(balance)}, the price is ${usd(amount)} — top it up or pay on another network`;
}

/**
 * Native USDC per network and its EIP-712 domain (EIP-3009) — as in `@x402/evm`'s default asset table.
 * The domain name differs: "USD Coin" on Base and Arbitrum, "USDC" on Base Sepolia; a wrong one makes
 * every payer's signature fail at settle (`invalid_exact_evm_signature`), which the testnet probe caught.
 */
export const USDC_BY_NETWORK: Record<string, { asset: Address; name: string; version: string }> = {
  "eip155:8453": { asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", name: "USD Coin", version: "2" },
  "eip155:42161": { asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", name: "USD Coin", version: "2" },
  "eip155:84532": { asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", name: "USDC", version: "2" },
};

const header = (h: Record<string, string | string[] | undefined>, name: string) => {
  const v = h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

async function cdpAuth(keyId: string, keySecret: string, url: string) {
  const u = new URL(url);
  const one = (path: string) => ({
    Authorization: `Bearer ${cdpJwt({ keyId, keySecret, method: path === "supported" ? "GET" : "POST", host: u.host, path: `${u.pathname.replace(/\/$/, "")}/${path}` })}`,
  });
  return { verify: one("verify"), settle: one("settle"), supported: one("supported") };
}

/** What one charge is for. Default: the gate's own `priceUsdc` and the Watcher's description. */
export type ChargeOpts = {
  /** USDC base units (6 decimals) as a decimal string — a quoted price (task_249: the relayer's create). */
  amount?: string;
  description?: string;
};

/**
 * The Watcher's gate plus what a caller with a price per request needs (task_249, stage 2): `charge` takes
 * the amount, and `demand` answers a 402 for it without looking at any payment — for a price that moved
 * since it was quoted, so the payer re-signs before anything is settled.
 */
export type X402Gate = PaymentGate & {
  charge(headers: Record<string, string | string[] | undefined>, resource: string, opts?: ChargeOpts): Promise<PaymentResult>;
  demand(resource: string, opts: ChargeOpts, error?: string): Promise<PaymentResult>;
};

export function x402Gate(cfg: X402Config): X402Gate {
  const facilitator = new HTTPFacilitatorClient({
    url: cfg.facilitatorUrl,
    timeoutMs: 60_000,
    ...(cfg.cdp ? { createAuthHeaders: () => cdpAuth(cfg.cdp!.keyId, cfg.cdp!.keySecret, cfg.facilitatorUrl) } : {}),
  });
  const server = new x402ResourceServer(facilitator);
  for (const n of cfg.networks) server.register(n as `${string}:${string}`, new ExactEvmScheme());
  let ready: Promise<void> | undefined;
  /** Authorizations between "presented" and "answered" — the same one sent twice at once is refused. */
  const inFlight = new Set<string>();
  const verify = cfg.verifyTypedData ?? (async (_n: string, args: Parameters<typeof verifyTypedData>[0]) => verifyTypedData(args));
  const defaultAmount = String(Math.round(cfg.priceUsdc * 1e6));
  const DEFAULT_DESCRIPTION = "Depilot Watcher: one period of one watch";

  const requirements = async (amount: string) => {
    ready ??= server.initialize().catch((e) => {
      ready = undefined;
      throw e;
    });
    await ready;
    const all = [];
    for (const n of cfg.networks) {
      const usdc = USDC_BY_NETWORK[n];
      if (!usdc) continue;
      all.push(
        ...(await server.buildPaymentRequirements({
          scheme: "exact",
          payTo: cfg.payTo,
          network: n as `${string}:${string}`,
          price: { amount, asset: usdc.asset },
          maxTimeoutSeconds: 300,
          extra: { name: usdc.name, version: usdc.version, paymentFlow: "upfront" },
        })),
      );
    }
    return all;
  };

  const required = async (resource: string, reqs: Awaited<ReturnType<typeof requirements>>, error?: string, description = DEFAULT_DESCRIPTION): Promise<PaymentResult> => {
    const pr = await server.createPaymentRequiredResponse(reqs, { url: resource, description, mimeType: "application/json" }, error);
    return { ok: false, status: 402, body: { ...pr, error: error ?? "payment required" }, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(pr), "cache-control": "private, no-store" } };
  };

  return {
    terms: { scheme: "x402", network: cfg.networks[0], asset: USDC_BY_NETWORK[cfg.networks[0]]?.asset, payTo: cfg.payTo },
    async demand(resource, opts, error) {
      try {
        return await required(resource, await requirements(opts.amount ?? defaultAmount), error, opts.description);
      } catch (e) {
        console.error("[x402] facilitator unavailable:", String(e).slice(0, 200));
        return { ok: false, status: 503, body: { error: "payments are unavailable right now; try later" } };
      }
    },
    async charge(headers: Record<string, string | string[] | undefined>, resource: string, opts: ChargeOpts = {}) {
      const amount = opts.amount ?? defaultAmount;
      let reqs;
      try {
        reqs = await requirements(amount);
      } catch (e) {
        console.error("[watch] x402 facilitator unavailable:", String(e).slice(0, 200));
        return { ok: false, status: 503, body: { error: "payments are unavailable right now; try later" } };
      }
      const sig = header(headers, "payment-signature");
      if (!sig) return required(resource, reqs, undefined, opts.description);
      let payload;
      try {
        payload = decodePaymentSignatureHeader(sig);
      } catch {
        return required(resource, reqs, "PAYMENT-SIGNATURE is not a payment payload", opts.description);
      }
      const match = server.findMatchingRequirements(reqs, payload);
      if (!match) return required(resource, reqs, "the payment does not match this price", opts.description);
      const v = await server.verifyPayment(payload, match);
      if (!v.isValid) return required(resource, reqs, `payment invalid: ${v.invalidReason ?? "unknown"}`, opts.description);

      const inner = payload.payload as { authorization?: Partial<Authorization>; signature?: unknown };
      const auth = inner.authorization;
      const problem = await authorizationProblem(auth, inner.signature, match.network, cfg.payTo, amount, Math.floor(Date.now() / 1000), verify);
      if (problem) return required(resource, reqs, `payment invalid: ${problem}`, opts.description);
      const key = authorizationKey(match.network, auth!.from!, auth!.nonce!);
      if (inFlight.has(key)) return { ok: false, status: 409, body: { error: "this payment is already being processed" } };
      inFlight.add(key);
      try {
        // A wallet short of USDC is answered as such, before settle, not as a settle that failed (task_241).
        // A balance that cannot be read changes nothing: settle decides, as before.
        if (cfg.balanceOf) {
          const balance = await cfg.balanceOf(match.network, match.asset as Address, auth!.from!).catch(() => undefined);
          const short = balance === undefined ? null : shortOfFunds(balance, BigInt(amount), match.network);
          if (short) return required(resource, reqs, short, opts.description);
        }
        try {
          const s = await server.settlePayment(payload, match);
          if (!s.success) return required(resource, reqs, `payment not settled: ${s.errorReason ?? "unknown"}`, opts.description);
          return { ok: true, amount, ref: s.transaction, network: s.network, nonce: key, headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader(s) } };
        } catch (e) {
          // Indeterminate: the facilitator may have settled. The token contract knows; the signature was
          // checked above, and the caller refuses a nonce that already bought something (task_247).
          if (cfg.authorizationUsed) {
            try {
              if (await cfg.authorizationUsed(match.network, match.asset as Address, auth!.from!, auth!.nonce!)) {
                console.warn(`[watch] settle errored but authorization ${auth!.nonce} is used on ${match.network}: treating as paid`);
                return { ok: true, amount, ref: `authorization:${auth!.nonce}`, network: match.network, nonce: key };
              }
            } catch {
              // fall through
            }
          }
          console.error("[watch] x402 settle failed:", String(e).slice(0, 300));
          return { ok: false, status: 502, body: { error: "the payment could not be settled; if your USDC left, the watch will be activated on retry" } };
        }
      } finally {
        inFlight.delete(key);
      }
    },
  };
}

export const BALANCE_OF_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

export const AUTHORIZATION_STATE_ABI = [
  {
    type: "function",
    name: "authorizationState",
    stateMutability: "view",
    inputs: [
      { name: "authorizer", type: "address" },
      { name: "nonce", type: "bytes32" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;
