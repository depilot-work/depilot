import type { Address } from "viem";
import { isAddress } from "viem";
import { productFromOracleType, type Product } from "@/lib/product";

// Manager discovery via the Envelop oracle — the fast path that replaces scanning the whole factory
// history (see lib/data/managers.ts for the fallback and why it costs hundreds of requests).
//
// `GET /v2/managers/{owner}` is purpose-built for this: public, and it answers with EnvelopV2 proxies
// rather than "every wNFT this wallet holds". That matters in three ways:
//   * `oracle_type` comes back in the payload, so the product is known without an on-chain read;
//   * it spans every indexed chain in one request, so the UI can list managers the wallet owns
//     anywhere rather than only on the chain it happens to be connected to;
//   * it covers chains the older per-chain wNFT endpoint answers 500 for (Unichain among them).
//
// The 200 response has no schema in the OpenAPI document, so the mapping below reads the field names
// the live API returns and drops anything it cannot map rather than guessing.

const DEFAULT_BASE = "https://api.envelop.is";
const REQUEST_TIMEOUT_MS = 8_000;
// Pagination per the endpoint's contract: ordering is stable (chain_id, created_block,
// manager_address) and a page shorter than `size` is the last one. Few wallets hold more than one
// page, so this normally costs a single request.
const PAGE_SIZE = 100;
const MAX_PAGES = 10; // bound: a wallet beyond ~1000 proxies stops paging rather than hanging the page

export function envelopApiBase(): string {
  return (process.env.ENVELOP_API_URL || DEFAULT_BASE).replace(/\/+$/, "");
}

/** A manager the oracle reports, with the chain it lives on. */
export type OracleManager = {
  chainId: number;
  manager: Address;
  implementation?: Address;
  product: Product;
  blockNumber?: bigint;
};

export async function fetchOwnedManagers(owner: Address): Promise<OracleManager[]> {
  const out: OracleManager[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetch(`${envelopApiBase()}/v2/managers/${owner}?page=${page}&size=${PAGE_SIZE}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`envelop oracle ${res.status}`);
    const rows = await res.json();
    out.push(...toOracleManagers(rows));
    // Count the RAW rows, not the mapped ones: most of a page can be filtered out as non-LP
    // (type 2002) and a short *mapped* list would stop paging with pages still to come.
    if (!Array.isArray(rows) || rows.length < PAGE_SIZE) break;
  }
  // Dedupe across pages: a manager created while we are paging shifts the stable ordering and can
  // push a row we already read onto the next page.
  const seen = new Set<string>();
  return out.filter((m) => {
    const key = `${m.chainId}:${m.manager.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const num = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Map the payload onto our shape, keeping only LP managers.
 *
 * The same endpoint also lists older v2 smart wallets (oracle type 2002) — on a real wallet they can
 * outnumber the managers several times over — so the product tag is the filter, not a nicety. An
 * entry whose type `productFromOracleType` does not recognise is not ours and is dropped — including a
 * newer product this build predates, which must be skipped rather than guessed at.
 */
export function toOracleManagers(json: unknown): OracleManager[] {
  if (!Array.isArray(json)) return [];
  const seen = new Set<string>();
  const out: OracleManager[] = [];

  for (const raw of json) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;

    const address = row.manager_address;
    if (typeof address !== "string" || !isAddress(address)) continue;

    const chainId = num(row.chain_id);
    if (chainId === undefined || chainId <= 0) continue;

    const oracleType = num(row.oracle_type);
    if (oracleType === undefined) continue;
    // `productFromOracleType` IS the filter: one definition of "a tag this build supports", rather than
    // a tag allowlist here that has to be kept in step with the mapping in lib/product.ts.
    const product = productFromOracleType(oracleType);
    if (product === undefined) continue;

    // A manager address is unique per chain, not globally: the factory is deterministic, so the same
    // wallet can hold the same address on two chains.
    const key = `${chainId}:${address.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const impl = row.implementation;
    const block = num(row.created_block);
    out.push({
      chainId,
      manager: address as Address,
      implementation: typeof impl === "string" && isAddress(impl) ? (impl as Address) : undefined,
      product,
      blockNumber: block === undefined ? undefined : BigInt(block),
    });
  }
  return out;
}
