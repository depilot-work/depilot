import { encodeFunctionData, erc20Abi, type Address, type Hex } from "viem";
import { isNative } from "@/lib/types";

/** One idle balance to move out of the manager. `stable` is `address(0)` for the native coin. */
export type IdleWithdrawal = { stable: Address; amount: bigint };

/** The three index-aligned arrays `BaseLPManager.executeEncodedTxBatch(targets, values, datas)` takes. */
export type EncodedBatch = { targets: Address[]; values: bigint[]; datas: Hex[] };

/**
 * Encode idle withdrawals for the owner escape hatch. Kept pure and out of the hook so the two
 * shapes can be unit-tested — getting the native one wrong costs a reverted transaction.
 *
 * An ERC-20 is a `transfer` call **on the token**, with no value attached. Native ETH is not a
 * contract, so the same shape would call `address(0)` with calldata; it goes out through the
 * batch's own native rule instead — `BaseLPManager.executeEncodedTxBatch` reads an empty `datas[i]`
 * as `Address.sendValue(targets[i], values[i])`, so the *recipient* becomes the target and the
 * amount rides in `values`.
 *
 * Zero amounts are dropped: they would burn gas on a no-op leg, and an all-zero batch is caught by
 * the caller before it ever reaches the chain.
 */
export function encodeIdleWithdrawBatch(items: readonly IdleWithdrawal[], recipient: Address): EncodedBatch {
  const live = items.filter((i) => i.amount > 0n);
  return {
    targets: live.map((i) => (isNative(i.stable) ? recipient : i.stable)),
    values: live.map((i) => (isNative(i.stable) ? i.amount : 0n)),
    datas: live.map((i) =>
      isNative(i.stable) ? "0x" : encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [recipient, i.amount] }),
    ),
  };
}
