import { createPublicClient, type Address, type Chain, type Hex } from "viem";
import { estimateL1Fee, estimateOperatorFee } from "viem/op-stack";
import { CHAIN_BY_ID } from "@config/chains";
import { rpcTransport } from "../../mcp/chain.js";
import { GAS_PRICE_ORACLE, OP_STACK } from "./chains.js";
import type { RelayerClient } from "./price.js";

type Viem = ReturnType<typeof createPublicClient>;
export type FullRelayerClient = RelayerClient & {
  estimateTransferL1Fee(a: { account: Address; to: Address }): Promise<bigint>;
  /** EIP-712 check incl. ERC-1271/6492 — the cloud executor verifies owners' mandates with it (task_273). */
  verifyTypedData(args: unknown): Promise<boolean>;
  /** viem's: throws `TransactionNotFoundError` once the node does not know the hash — the executor's dropped-reserve check (task_283). */
  getTransaction(args: { hash: Hex }): Promise<unknown>;
  raw: Viem;
};

/** A viem public client narrowed to what the relayer uses, with the OP-stack L1 + operator fee where it applies. */
export function makeRelayerClient(chainId: number, url: string, chain: Chain = CHAIN_BY_ID[chainId], reserve?: string): FullRelayerClient {
  const c = createPublicClient({ chain, transport: rpcTransport(url, reserve, { retryCount: 2 }) }) as Viem;
  const op = OP_STACK.has(chainId);
  const l1 = async (a: { account: Address; to: Address; data?: Hex }) => {
    if (!op) return 0n;
    const args = { ...a, chain, gasPriceOracleAddress: GAS_PRICE_ORACLE } as never;
    const [l1Fee, opFee] = await Promise.all([estimateL1Fee(c as never, args), a.data ? estimateOperatorFee(c as never, args).catch(() => 0n) : Promise.resolve(0n)]);
    return l1Fee + opFee;
  };
  return {
    raw: c,
    estimateGas: (a) => c.estimateGas(a),
    estimateFeesPerGas: async () => {
      const f = await c.estimateFeesPerGas();
      return { maxFeePerGas: f.maxFeePerGas!, maxPriorityFeePerGas: f.maxPriorityFeePerGas! };
    },
    l1Fee: (a) => l1(a),
    estimateTransferL1Fee: (a) => l1(a),
    getBalance: (a) => c.getBalance(a),
    verifyTypedData: (a) => c.verifyTypedData(a as never),
    getCode: (a) => c.getCode(a),
    readContract: (a) => c.readContract(a as never),
    getTransactionCount: (a) => c.getTransactionCount(a),
    // Errors pass through: the executor tells TransactionNotFoundError (dropped) from any other RPC error (keep).
    getTransaction: (a) => c.getTransaction(a),
    sendRawTransaction: (a) => c.sendRawTransaction(a),
    getTransactionReceipt: async (a) => {
      try {
        return (await c.getTransactionReceipt(a)) as never;
      } catch {
        return null;
      }
    },
  };
}
