import { createPublicClient, createWalletClient, fallback, http, defineChain, type Account, type Chain, type HttpTransportConfig, type Transport } from "viem";
import { CHAIN_BY_ID } from "@config/chains";

// Build viem clients bound to a REAL RPC URL. We reuse the frontend's chain objects for id/name/explorer
// but override rpcUrls — those default to the browser-only "/api/rpc/<id>" proxy, which a headless
// process cannot use. A chain not in CHAIN_BY_ID falls back to a minimal EVM chain definition.
// `account` null: no operator wallet yet. Reads need only the public client, so they work on a fresh
// install; `walletClient` stays null until a wallet is activated (Runtime.switchTo fills it in).
/**
 * One provider, or the primary with a reserve behind it. With a reserve the primary gets one retry instead
 * of viem's three: a key that is out of requests stays out for minutes, and three backoffs on it are seconds
 * spent before the reserve is asked. `fallback` keeps the order (no ranking) and does not retry a
 * deterministic error (a revert) on the reserve. Same rule as insight's read clients (task_275, task_282).
 */
export function rpcTransport(url: string, reserve?: string, opts: HttpTransportConfig = {}): Transport {
  if (!reserve || reserve === url) return http(url, opts);
  return fallback([http(url, { ...opts, retryCount: Math.min(opts.retryCount ?? 1, 1) }), http(reserve, opts)], { rank: false });
}

export function makeClients(chainId: number, rpcUrl: string, account: Account | null, nativeSymbol?: string, rpcFallback?: string) {
  const known = CHAIN_BY_ID[chainId];
  const chain: Chain = known
    ? {
        ...known,
        rpcUrls: { default: { http: [rpcUrl] } },
        ...(nativeSymbol ? { nativeCurrency: { ...known.nativeCurrency, symbol: nativeSymbol } } : {}),
      }
    : defineChain({
        id: chainId,
        name: `chain-${chainId}`,
        // Unknown chain: the symbol only labels balances, so let the config say what it is.
        nativeCurrency: { name: nativeSymbol ?? "Ether", symbol: nativeSymbol ?? "ETH", decimals: 18 },
        rpcUrls: { default: { http: [rpcUrl] } },
      });

  const publicClient = createPublicClient({ chain, transport: rpcTransport(rpcUrl, rpcFallback, metricsHooks(chainId)) });
  const walletClient: ReturnType<typeof makeWalletClient> | null = account ? makeWalletClient(chain, rpcUrl, account, rpcFallback) : null;
  return { publicClient, walletClient, chain };
}

// Traffic recorder for task_046, mirroring the one on the frontend's /api/rpc proxy. This server does
// NOT go through that proxy — it talks to the provider directly (see the rpcUrls override above) — so
// its calls are invisible there while still spending the same provider quota. Measuring both is the
// only way to know what that quota is actually carrying.
//
// Inert unless RPC_METRICS_LOG names a file. viem's fetch hooks are observation-only, so nothing about
// the request changes when it is off. Records method names and timings; never bodies.
function metricsHooks(chainId: number) {
  const log = process.env.RPC_METRICS_LOG;
  if (!log) return {};
  const pending = new Map<string, { t: number; m: string[]; n: number; in: number }>();
  return {
    onFetchRequest: async (request: Request) => {
      try {
        const body = await request.clone().text();
        const parsed = JSON.parse(body) as unknown;
        const calls = Array.isArray(parsed) ? parsed : [parsed];
        const m = calls.map((c) => (c as { method?: unknown }).method).filter((x): x is string => typeof x === "string");
        pending.set(m.join(",") + ":" + body.length, { t: Date.now(), m, n: calls.length, in: body.length });
      } catch {
        /* a recorder must never break the call it is watching */
      }
    },
    onFetchResponse: async (response: Response) => {
      try {
        const text = await response.clone().text();
        // Match back to the request by its shape; exact pairing is not needed for volume/latency.
        const key = [...pending.keys()][0];
        const req = key ? pending.get(key) : undefined;
        if (key) pending.delete(key);
        if (!req) return;
        const line = JSON.stringify({
          t: req.t,
          src: "mcp",
          chain: chainId,
          m: req.m,
          n: req.n,
          in: req.in,
          out: text.length,
          ms: Date.now() - req.t,
          st: response.status,
        });
        const { appendFile } = await import("node:fs/promises");
        await appendFile(log, line + "\n").catch(() => {});
      } catch {
        /* ditto */
      }
    },
  };
}

// Split out so a wallet switch can rebuild ONLY the signing client (same chain, same RPC) and assign it
// back onto the live Clients object — the Writer reads its account through
// `clients.walletClient.account`, so replacing the client in place is all a hot swap needs.
// nonceManager on the account serializes nonces across back-to-back writes (the server executes intents
// one at a time, but this keeps retries/parallel reads from colliding).
export function makeWalletClient(chain: Chain, rpcUrl: string, account: Account, rpcFallback?: string) {
  return createWalletClient({ chain, account, transport: rpcTransport(rpcUrl, rpcFallback) });
}

export type Clients = ReturnType<typeof makeClients>;
