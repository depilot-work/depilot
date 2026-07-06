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
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
