import { getAddress, type Address } from "viem";

// Full per-chain token universe for the Manual pool picker's symbol search. Sourced from the Uniswap
// default token list (symbol / name / decimals / logo). Fetched server-side + cached (see
// /api/tokens/[chainId]); coverage is broad on mainnet/base/arbitrum and sparser on newer chains
// (the Manual tab keeps a raw-address escape for tokens the list misses).

export type ListedToken = {
  address: Address;
  symbol: string;
  name: string;
  decimals: number;
  logoURI?: string;
};

const UNISWAP_LIST_URL = "https://tokens.uniswap.org";

type RawToken = { chainId?: number; address?: string; symbol?: string; name?: string; decimals?: number; logoURI?: string };

export async function fetchTokenList(chainId: number): Promise<ListedToken[]> {
  const res = await fetch(UNISWAP_LIST_URL);
  if (!res.ok) throw new Error(`token list ${res.status}`);
  const json = (await res.json()) as { tokens?: RawToken[] };
  return parseTokenList(json.tokens ?? [], chainId);
}

// Filter a raw token-list to one chain, dedupe by address, drop malformed entries. Pure (testable).
export function parseTokenList(raw: RawToken[], chainId: number): ListedToken[] {
  const seen = new Set<string>();
  const out: ListedToken[] = [];
  for (const t of raw) {
    if (t.chainId !== chainId) continue;
    if (typeof t.address !== "string" || typeof t.decimals !== "number") continue;
    let address: Address;
    try {
      address = getAddress(t.address);
    } catch {
      continue; // invalid address
    }
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ address, symbol: t.symbol ?? "?", name: t.name ?? "", decimals: t.decimals, logoURI: t.logoURI });
  }
  out.sort((a, b) => a.symbol.localeCompare(b.symbol));
  return out;
}
