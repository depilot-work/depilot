import { createPublicClient, createWalletClient, http, defineChain, type Account, type Chain } from "viem";
import { CHAIN_BY_ID } from "@config/chains";

// Build viem clients bound to a REAL RPC URL. We reuse the frontend's chain objects for id/name/explorer
// but override rpcUrls — those default to the browser-only "/api/rpc/<id>" proxy, which a headless
// process cannot use. A chain not in CHAIN_BY_ID falls back to a minimal EVM chain definition.
export function makeClients(chainId: number, rpcUrl: string, account: Account) {
  const known = CHAIN_BY_ID[chainId];
  const chain: Chain = known
    ? { ...known, rpcUrls: { default: { http: [rpcUrl] } } }
    : defineChain({
        id: chainId,
        name: `chain-${chainId}`,
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [rpcUrl] } },
      });

  const transport = http(rpcUrl);
  const publicClient = createPublicClient({ chain, transport });
  // nonceManager on the account serializes nonces across back-to-back writes (the server executes
  // intents one at a time, but this keeps retries/parallel reads from colliding).
  const walletClient = createWalletClient({ chain, account, transport });
  return { publicClient, walletClient, chain };
}

export type Clients = ReturnType<typeof makeClients>;
