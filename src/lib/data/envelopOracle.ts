import type { Address } from "viem";
import { isAddress } from "viem";
import { ORACLE_TYPE, productFromOracleType } from "@/lib/product";
import type { DiscoveredManager } from "@/lib/data/managers";

// Manager discovery via the Envelop wNFT oracle — the fast path that replaces scanning the whole
// factory history (see lib/data/managers.ts for the fallback and why it is expensive).
//
// A manager IS an Envelop wNFT: it emits `EnvelopWrappedV2` at initialize precisely so this oracle
// indexes it, and it is a singleton ERC-721 whose only token id is 1. So "the managers this wallet
// owns" is a subset of "the 721 wNFTs this wallet owns", which the oracle answers in one request.
//
// Two things are deliberately defensive here:
//   * The endpoint's 200 response has no schema in the OpenAPI document, so the field names are
//     discovered from live data. `toDiscoveredManagers` reads several plausible spellings and drops
//     anything it cannot map rather than guessing.
//   * Coverage is partial and moving. The oracle currently indexes chains 1, 10, 56, 42161 and
//     11155111 — not Unichain or Base, where managers do live. `indexedChains` reads that set from
//     the public health endpoint instead of hard-coding it, so a chain Envelop switches on starts
//     working here with no code change.

const DEFAULT_BASE = "https://api.envelop.is";
const REQUEST_TIMEOUT_MS = 8_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 10; // hard bound; a wallet with >1000 wNFTs falls back rather than paging forever

export function envelopApiBase(): string {
  return (process.env.ENVELOP_API_URL || DEFAULT_BASE).replace(/\/+$/, "");
}

// The endpoint is expected to become public. While it still answers 403 without one, an optional
// key can be supplied by env — that way opening it up needs no code change either.
function authHeaders(): Record<string, string> {
  const key = process.env.ENVELOP_API_KEY;
  return key ? { accept: "application/json", authorization: key } : { accept: "application/json" };
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`envelop oracle ${res.status}`);
  return res.json();
}

/// Chain ids the oracle actually indexes, from the public /health_oracle_tasks. Throws on failure —
/// callers treat "we don't know the coverage" as "don't use the oracle".
export async function indexedChains(): Promise<Set<number>> {
  const json = await getJson(`${envelopApiBase()}/health_oracle_tasks`);
  if (!Array.isArray(json)) throw new Error("envelop oracle: unexpected health payload");
  const ids = new Set<number>();
  for (const row of json) {
    const id = Number((row as { chainid?: unknown })?.chainid);
    if (Number.isInteger(id) && id > 0) ids.add(id);
  }
  if (ids.size === 0) throw new Error("envelop oracle: no chains reported");
  return ids;
}

/// Every wNFT-721 record the oracle holds for `owner` on `chainId`, walking the pagination.
export async function fetchUserWnfts(chainId: number, owner: Address): Promise<unknown[]> {
  const out: unknown[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${envelopApiBase()}/wnft/721/user/${chainId}/${owner}?page=${page}&size=${PAGE_SIZE}`;
    const rows = asRows(await getJson(url));
    out.push(...rows);
    if (rows.length < PAGE_SIZE) break; // short page ⇒ last page
  }
  return out;
}

// The payload may be a bare array or wrapped in a paginated envelope; accept both shapes.
function asRows(json: unknown): unknown[] {
  if (Array.isArray(json)) return json;
  for (const key of ["items", "results", "data", "tokens", "wnfts"]) {
    const v = (json as Record<string, unknown> | null)?.[key];
    if (Array.isArray(v)) return v;
  }
  return [];
}

function pick(row: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const k of keys) if (row[k] !== undefined && row[k] !== null) return row[k];
  return undefined;
}

const ADDRESS_KEYS = ["contract_address", "contractAddress", "address", "token_address", "collection"] as const;
const TOKEN_ID_KEYS = ["token_id", "tokenId", "tokenID", "id"] as const;
const ORACLE_TYPE_KEYS = ["oracle_type", "oracleType", "envelop_oracle_type", "envelopOracleType"] as const;
// `blocknumber` — one word, no separator — is what the live API returns; the others are kept as
// tolerated spellings.
const BLOCK_KEYS = ["blocknumber", "block_number", "blockNumber", "block"] as const;
const BURNED_KEYS = ["is_burned", "isBurned", "burned"] as const;

/// A wNFT record mapped onto the shape the fallback path produces.
///
/// `product` is left undefined when the payload carries no oracle type — the caller then confirms it
/// on-chain. Never invent one: a wrong product picks the wrong ABI for every subsequent write.
export type OracleCandidate = DiscoveredManager & { product?: DiscoveredManager["product"] };

export function toDiscoveredManagers(rows: readonly unknown[]): OracleCandidate[] {
  const seen = new Set<string>();
  const out: OracleCandidate[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;

    const address = pick(row, ADDRESS_KEYS);
    if (typeof address !== "string" || !isAddress(address)) continue;

    // A burned wNFT is history, not a manager the wallet can still use.
    const burned = pick(row, BURNED_KEYS);
    if (burned === true || burned === "true" || burned === 1) continue;

    // Managers are singleton ERC-721s minted at token id 1. Anything else in this wallet's wNFT
    // list is some other Envelop wrap, not a manager.
    const tokenId = pick(row, TOKEN_ID_KEYS);
    if (tokenId !== undefined && BigInt(Number(tokenId) || 0) !== 1n) continue;

    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const rawType = pick(row, ORACLE_TYPE_KEYS);
    const typed = rawType === undefined ? undefined : BigInt(Number(rawType));
    // Only two tags belong to this product family; a wNFT tagged anything else is not ours.
    if (typed !== undefined && typed !== ORACLE_TYPE.stable && typed !== ORACLE_TYPE.volatile) continue;

    const block = pick(row, BLOCK_KEYS);
    out.push({
      manager: address as Address,
      product: typed === undefined ? undefined : productFromOracleType(typed),
      blockNumber: block === undefined ? undefined : BigInt(Number(block) || 0),
    });
  }
  return out;
}
