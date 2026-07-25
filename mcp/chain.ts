import { createPublicClient, createWalletClient, http, defineChain, type Account, type Chain } from "viem";
import { CHAIN_BY_ID } from "@config/chains";

// Build viem clients bound to a REAL RPC URL. We reuse the frontend's chain objects for id/name/explorer
// but override rpcUrls — those default to the browser-only "/api/rpc/<id>" proxy, which a headless
// process cannot use. A chain not in CHAIN_BY_ID falls back to a minimal EVM chain definition.
export function makeClients(chainId: number, rpcUrl: string, account: Account, nativeSymbol?: string) {
  const known = CHAIN_BY_ID[chainId];
  const chain: Chain = known
    ? {
        ...known,
        rpcUrls: { default: { http: [rpcUrl] } },
        ...(nativeSymbol ? { nativeCurrency: { ...known.nativeCurrency, symbol: nativeSymbol } } : {}),
      }
    : defineChain({
        id: chainId,
        name: `chain-${chainId}`,
        // Unknown chain: the symbol only labels balances, so let the config say what it is.
        nativeCurrency: { name: nativeSymbol ?? "Ether", symbol: nativeSymbol ?? "ETH", decimals: 18 },
        rpcUrls: { default: { http: [rpcUrl] } },
      });

  const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
  return { publicClient, walletClient: makeWalletClient(chain, rpcUrl, account), chain };
}

// Split out so a wallet switch can rebuild ONLY the signing client (same chain, same RPC) and assign it
// back onto the live Clients object — the Writer reads its account through
// `clients.walletClient.account`, so replacing the client in place is all a hot swap needs.
// nonceManager on the account serializes nonces across back-to-back writes (the server executes intents
// one at a time, but this keeps retries/parallel reads from colliding).
export function makeWalletClient(chain: Chain, rpcUrl: string, account: Account) {
  return createWalletClient({ chain, account, transport: http(rpcUrl) });
}

export type Clients = ReturnType<typeof makeClients>;
