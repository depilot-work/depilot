import { isAddress, type Address } from "viem";

// The relayer's public snapshot (task_249 stage 2, published by task_250): one hot EOA that pays the gas
// for managers created on an agent's behalf, its native balance per network and how many typical
// creations that balance still covers.
//
// insight takes the snapshot every 60–120 s and serves it at GET /v2/relayer. The app reads it on the
// SERVER (lib/server/relayerSnapshot.ts behind /api/relayer), and the footer asks that one same-origin
// URL; this module is the client-safe half — types and parsing, no I/O. Nothing here talks to a chain:
// the browser making RPC calls on every page view is what task_235 took out, and a footer on every page
// is the last place to put them back.

export const RELAYER_STATUSES = ["ok", "low", "empty", "paused", "unavailable"] as const;
export type RelayerStatus = (typeof RELAYER_STATUSES)[number];

export type RelayerChain = {
  chainId: number;
  name: string;
  /** Native balance, already formatted by insight ("0.0123"). */
  balance: string;
  symbol: string;
  /** ≈ how many typical manager creations the balance covers above the reserve; null when insight has no estimate. */
  capacity: number | null;
  status: RelayerStatus;
};

export type RelayerSnapshot = {
  address: Address;
  /** Unix seconds of the snapshot. */
  updatedAt: number;
  chains: RelayerChain[];
};

/** The networks the relayer serves, in the order the footer lists them. Mainnet is not one of them. */
export const RELAYER_CHAINS: readonly { chainId: number; name: string }[] = [
  { chainId: 8453, name: "Base" },
  { chainId: 42161, name: "Arbitrum" },
  { chainId: 130, name: "Unichain" },
];

/** A footer must not hold a page up: past this the relayer block shows "—". */
export const RELAYER_TIMEOUT_MS = 1_000;
/** insight snapshots every 60–120 s; asking more often than that buys nothing. Keep in sync with the route's literal. */
export const RELAYER_REVALIDATE_SECONDS = 120;

const DECIMAL = /^\d+(\.\d+)?$/;
const known = new Set<number>(RELAYER_CHAINS.map((c) => c.chainId));

function parseChain(x: unknown): RelayerChain | null {
  if (!x || typeof x !== "object") return null;
  const c = x as Record<string, unknown>;
  if (typeof c.chainId !== "number" || !known.has(c.chainId)) return null;
  const status = RELAYER_STATUSES.includes(c.status as RelayerStatus) ? (c.status as RelayerStatus) : "unavailable";
  const capacity =
    typeof c.capacity === "number" && Number.isFinite(c.capacity) && c.capacity >= 0 ? Math.floor(c.capacity) : null;
  return {
    chainId: c.chainId,
    name: typeof c.name === "string" && c.name ? c.name : (RELAYER_CHAINS.find((k) => k.chainId === c.chainId)?.name ?? ""),
    // Anything that is not a plain decimal is not printed: the string goes straight into the page.
    balance: typeof c.balance === "string" && DECIMAL.test(c.balance) ? c.balance : "",
    symbol: typeof c.symbol === "string" && /^[A-Za-z0-9]{1,10}$/.test(c.symbol) ? c.symbol : "ETH",
    capacity,
    status,
  };
}

/**
 * The snapshot, reduced to the fields the footer prints and checked field by field; null when the body
 * is not a snapshot at all (no valid address). Unknown chains are dropped; an unknown status reads as
 * `unavailable`. Re-serialising this — never the upstream body — is what /api/relayer answers with.
 */
export function parseRelayerSnapshot(x: unknown): RelayerSnapshot | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  if (typeof o.address !== "string" || !isAddress(o.address, { strict: false })) return null;
  const chains = Array.isArray(o.chains) ? o.chains.map(parseChain).filter((c): c is RelayerChain => c !== null) : [];
  return {
    address: o.address as Address,
    updatedAt: typeof o.updatedAt === "number" && Number.isFinite(o.updatedAt) ? o.updatedAt : 0,
    chains,
  };
}

/** Trim a decimal balance for a footer: at most `frac` fractional digits, never rounded up. */
export function fmtRelayerBalance(balance: string, frac = 4): string {
  if (!balance) return "";
  const [int, dec = ""] = balance.split(".");
  const cut = dec.slice(0, frac).replace(/0+$/, "");
  return cut ? `${int}.${cut}` : int;
}
