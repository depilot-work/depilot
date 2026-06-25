import { createConfig, http, type Transport } from "wagmi";
import { injected } from "wagmi/connectors";
import { SUPPORTED_CHAINS, type SupportedChainId } from "@config/chains";

// Transports route through the same-origin proxy (relative URL), so secret RPC URLs
// stay server-side. WalletConnect is intentionally omitted in v1 — injected only.
const transports = Object.fromEntries(
  SUPPORTED_CHAINS.map((c) => [c.id, http(`/api/rpc/${c.id}`)]),
) as Record<SupportedChainId, Transport>;

export const wagmiConfig = createConfig({
  chains: SUPPORTED_CHAINS,
  connectors: [injected()],
  transports,
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
