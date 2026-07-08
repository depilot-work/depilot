import { createConfig, http, type Transport } from "wagmi";
import { injected, mock } from "wagmi/connectors";
import { type Address } from "viem";
import { SUPPORTED_CHAINS, type SupportedChainId } from "@config/chains";

// Transports route through the same-origin proxy (relative URL), so secret RPC URLs
// stay server-side. WalletConnect is intentionally omitted in v1 — injected only.
const transports = Object.fromEntries(
  SUPPORTED_CHAINS.map((c) => [c.id, http(`/api/rpc/${c.id}`)]),
) as Record<SupportedChainId, Transport>;

// Visual-regression harness only (NEXT_PUBLIC_E2E=1): auto-connect a fixed account (a real manager
// owner) via wagmi's mock connector so wallet-gated + owner-only screens render for screenshots.
// Never enabled in production builds. No transactions are signed — the mock is read/render only.
const E2E = process.env.NEXT_PUBLIC_E2E === "1";
const E2E_ACCOUNT = "0xB72993EbB94dc20E4140AFc99A4BC5E42D3d93B2" as Address; // owner of 0xb70Ec5…
const connectors = E2E
  ? [mock({ accounts: [E2E_ACCOUNT], features: { defaultConnected: true, reconnect: true } })]
  : [injected()];

export const wagmiConfig = createConfig({
  chains: SUPPORTED_CHAINS,
  connectors,
  transports,
  ssr: true,
  // Multicall read-batching is on by wagmi default (`batch: { multicall: true }`), but viem's
  // defaults (batchSize 1024B, wait 0ms) only coalesce eth_calls scheduled in the *same tick* — so
  // the read-heavy pages (manager view / create wizard fan out balance + position + pool + metadata
  // reads across many independent hooks over several renders) still emit dozens of separate eth_calls
  // and trip the upstream RPC's per-second rate limit (QuickNode: HTTP 429, "50/second request
  // limit"). A wider `wait` window collapses those cross-hook reads into a single Multicall3
  // aggregate3 call, and a larger `batchSize` packs more reads per call (kept moderate so one
  // aggregate stays well under the eth_call gas ceiling). This cuts read RPC volume by ~10x.
  batch: { multicall: { batchSize: 4_096, wait: 24 } },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
