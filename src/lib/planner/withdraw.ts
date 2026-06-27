import type { Address, Hex } from "viem";
import type { PositionView } from "@/lib/types";

export type WithdrawStep = { poolId: Hex; liquidityToPull: bigint };
export type WithdrawSwap = {
  poolId: Hex;
  zeroForOne: boolean;
  amountSpecified: bigint;
  sqrtPriceLimitX96: bigint;
};
export type WithdrawToParams = {
  recipient: Address;
  requestedStable: Address;
  amount: bigint;
  pulls: WithdrawStep[];
  swaps: WithdrawSwap[];
  reinvestRemainder: boolean;
};

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

// Idle-first withdrawal: pay from the manager's idle balance first (empty pulls — the contract delivers
// straight from idle), and only unwind a position for any remainder. `withdrawTo` checks the manager's
// currency delta (idle + freed liquidity) against `amount`, so empty pulls is a valid pure-idle drain.
export function planWithdraw(args: {
  idle: bigint; // manager idle balance of the requested stable
  position?: PositionView; // a candidate position holding the stable (for the remainder)
  requestedStable: Address;
  amount: bigint;
  recipient: Address;
  bufferBps?: number;
}): { params?: WithdrawToParams; error?: string } {
  const { idle, position, requestedStable, amount, recipient } = args;
  if (amount <= 0n) return { error: "Enter an amount." };

  // Idle alone covers it → no liquidity pulls needed.
  if (amount <= idle) {
    return { params: { recipient, requestedStable, amount, pulls: [], swaps: [], reinvestRemainder: false } };
  }

  // Need to free the remainder from a position.
  const remainder = amount - idle;
  if (!position) {
    return { error: "Amount exceeds the idle balance, and no open position holds this stable to cover the rest." };
  }
  const sub = planWithdrawSimple({ position, requestedStable, amount: remainder, recipient, bufferBps: args.bufferBps });
  if (!sub.params) return { error: sub.error };
  // Pulls free >= remainder; idle covers the rest. The on-chain delta check validates idle + freed >= amount.
  return { params: { ...sub.params, amount } };
}

// Simplified v1 withdraw: pull from ONE position whose pair contains `requestedStable`, no swap.
// Pulling frees both sides; the requested side pays the recipient, the rest nets back to idle.
// liquidityToPull is sized so the freed requested side >= amount, with a small buffer for rounding.
export function planWithdrawSimple(args: {
  position: PositionView;
  requestedStable: Address;
  amount: bigint;
  recipient: Address;
  bufferBps?: number;
}): { params?: WithdrawToParams; error?: string } {
  const { position, requestedStable, amount, recipient } = args;
  const buffer = BigInt(args.bufferBps ?? 100);
  const req = requestedStable.toLowerCase();
  const isSide0 = position.key.currency0.toLowerCase() === req;
  const isSide1 = position.key.currency1.toLowerCase() === req;
  if (!isSide0 && !isSide1) return { error: "Requested stable is not in this position's pair." };

  const sideTotal = isSide0 ? position.amount0 : position.amount1;
  if (sideTotal === 0n) return { error: "Position holds none of the requested stable at the current price." };
  if (amount > sideTotal) {
    return { error: "Amount exceeds this position's principal of that stable. Use a swap or multiple pulls (Advanced)." };
  }
  if (position.liquidity === 0n) return { error: "Position has no liquidity." };

  let liq = (ceilDiv(amount * position.liquidity, sideTotal) * (10_000n + buffer)) / 10_000n;
  if (liq > position.liquidity) liq = position.liquidity;
  if (liq === 0n) liq = 1n;

  return {
    params: {
      recipient,
      requestedStable,
      amount,
      pulls: [{ poolId: position.salt, liquidityToPull: liq }],
      swaps: [],
      reinvestRemainder: false,
    },
  };
}
