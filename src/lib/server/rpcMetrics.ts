import { appendFile } from "node:fs/promises";

// Opt-in JSON-RPC traffic recorder for /api/rpc, written for task_046. The proxy is about to grow a
// method allowlist and a rate limit, and both numbers have to come from measurement rather than
// guesswork: viem chooses fee-estimation and receipt-polling methods at runtime, so a statically
// guessed allowlist is wrong, and a rate limit invented at a desk either starves a real cold load or
// protects nothing.
//
// Entirely inert unless RPC_METRICS_LOG names a file. It never throws into the request path and never
// records a request or response BODY — only method names, sizes and timings. Keep it that way: the
// bodies contain wallet addresses.

const LOG = process.env.RPC_METRICS_LOG;

export type RpcSample = {
  /** Epoch ms when the request arrived — the timeline the rate limit gets sized against. */
  t: number;
  chain: number;
  /** Method names in call order; a JSON-RPC batch contributes several. */
  m: string[];
  /** Batch length (1 for a single call). */
  n: number;
  /** Request body bytes. */
  in: number;
  /** Response body bytes. */
  out: number;
  /** Upstream round-trip in ms. */
  ms: number;
  st: number;
  /** Present only for eth_getLogs: the block span asked for, to size the span cap. */
  span?: number;
};

export const rpcMetricsEnabled = !!LOG;

/** Method names out of a JSON-RPC body, single or batch. Never throws — a malformed body is data too. */
export function methodsOf(body: string): { methods: string[]; batch: number; span?: number } {
  try {
    const parsed = JSON.parse(body) as unknown;
    const calls = Array.isArray(parsed) ? parsed : [parsed];
    const methods = calls.map((c) => (c as { method?: unknown }).method).filter((m): m is string => typeof m === "string");

    // eth_getLogs is the one method whose cost is dominated by an argument rather than by being
    // called at all, so capture the span the app actually asks for.
    let span: number | undefined;
    for (const c of calls) {
      const call = c as { method?: unknown; params?: unknown };
      if (call.method !== "eth_getLogs" || !Array.isArray(call.params)) continue;
      const p = call.params[0] as { fromBlock?: string; toBlock?: string } | undefined;
      if (!p?.fromBlock || !p?.toBlock) continue;
      if (p.fromBlock === "earliest" || p.toBlock === "latest") continue; // unbounded; recorded as absent
      const from = Number(BigInt(p.fromBlock));
      const to = Number(BigInt(p.toBlock));
      if (Number.isFinite(from) && Number.isFinite(to)) span = Math.max(span ?? 0, to - from);
    }
    return { methods, batch: calls.length, span };
  } catch {
    return { methods: ["<unparseable>"], batch: 1 };
  }
}

/** Append one sample. Fire-and-forget: a recorder must never fail a real request. */
export function recordRpc(sample: RpcSample): void {
  if (!LOG) return;
  appendFile(LOG, JSON.stringify(sample) + "\n").catch(() => {});
}
