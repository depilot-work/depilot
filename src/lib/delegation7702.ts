import { getAddress, type Address } from "viem";

// EIP-7702 delegation of the connected EOA (task_253). A delegated EOA runs a contract's code: whatever
// the delegate allows — batched calls, sessions, or, for a phishing "sweeper", forwarding every coin
// that arrives — happens on the owner's address. Owner asked to see it and to be able to drop it.
//
// Decision by stack-advisor 2026-11-13:
//  - detect with viem's `getDelegation` (code = 0xef0100 ‖ delegate) on EVERY supported chain, not only
//    the current one: an authorization signed with chain_id 0 is valid everywhere, and sweepers use that;
//  - a dApp CANNOT remove it: viem's `signAuthorization` refuses JSON-RPC accounts, MetaMask rejects
//    external type-4 transactions, Rabby has no wallet_signAuthorization (-32601), and Trust Wallet drops
//    `authorizationList` and sends an empty transaction — gas spent, delegation still there. So the
//    site never tries; it shows the delegate and leads to the wallet's own switch;
//  - there is no public registry of good delegates, so a small allowlist of well-known wallet
//    implementations (same CREATE2 address on every chain; code checked on 1/8453/42161/130 on 13.11).
//    Known → neutral "a wallet feature"; anything else → "unknown, check it", never "malicious".

export type KnownDelegate = { name: string; wallet: string };

const KNOWN: Record<string, KnownDelegate> = {
  // MetaMask delegation-framework v1.3.0, EIP7702StatelessDeleGator (documents/Deployments.md).
  "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B": { name: "MetaMask Smart Account", wallet: "MetaMask" },
  // eth-infinitism Simple7702Account, EntryPoint 0.8 and 0.9 (the addresses viem's toSimple7702SmartAccount uses).
  "0xe6Cae83BdE06E4c305530e199D7217f42808555B": { name: "Simple7702Account (EntryPoint 0.8)", wallet: "a smart-account SDK" },
  "0xa46cc63eBF4Bd77888AA327837d20b23A63a56B5": { name: "Simple7702Account (EntryPoint 0.9)", wallet: "a smart-account SDK" },
  // Ambire AmbireAccount7702 (verified source on the explorers).
  "0x5A7FC11397E9a8AD41BF10bf13F22B0a63f96f6d": { name: "Ambire smart account", wallet: "Ambire" },
  // Base / Coinbase EIP7702Proxy (github.com/base/eip-7702-proxy).
  "0x7702cb554e6bfb442cb743a7df23154544a7176c": { name: "Coinbase Smart Wallet (EIP7702Proxy)", wallet: "Coinbase Wallet" },
};
const KNOWN_BY_LOWER = new Map(Object.entries(KNOWN).map(([a, d]) => [a.toLowerCase(), d]));

export function knownDelegate(delegate: Address): KnownDelegate | null {
  return KNOWN_BY_LOWER.get(delegate.toLowerCase()) ?? null;
}

/** One chain's answer: `delegate` undefined = a plain EOA there; `error` = could not read. */
export type ChainDelegation = { chainId: number; delegate?: Address; error?: boolean };

/** The code of a delegated EOA → its delegate, else null (a plain EOA or a real contract). */
export function parseDelegation(code: string | undefined | null): Address | null {
  if (!code || code.length !== 2 + 23 * 2 || !code.toLowerCase().startsWith("0xef0100")) return null;
  return getAddress(`0x${code.slice(8)}`);
}

export type WalletKind = "metamask" | "rabby" | "coinbase" | "other";

/** Which wallet is connected, from wagmi's connector (EIP-6963 rdns as `id`, or the injected flags' name). */
export function walletKind(connector: { id?: string; name?: string } | undefined): WalletKind {
  const s = `${connector?.id ?? ""} ${connector?.name ?? ""}`.toLowerCase();
  if (s.includes("rabby")) return "rabby";
  if (s.includes("metamask")) return "metamask";
  if (s.includes("coinbase") || s.includes("base account")) return "coinbase";
  return "other";
}

export const REVOKE_LINKS = {
  metamask: "https://support.metamask.io/configure/accounts/switch-to-or-revert-from-a-smart-account",
  rabby: "https://support.rabby.io/en/articles/14150713-how-to-revoke-approvals",
  revokeCash: "https://revoke.cash",
} as const;
