import { getAddress, keccak256, toFunctionSelector, type AbiFunction, type Hex, type TransactionSerializable } from "viem";
import { toAccount, type PrivateKeyAccount } from "viem/accounts";
import { StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";
import { SignRefused } from "../relayer/sign.js";
import { addCredit, creditOf, execKey, spentToday, type ExecutorState, type MandateRec, type Pending } from "./store.js";

/**
 * What the relayer's key signs for the cloud executor (task_273), here and nowhere else.
 *
 * The executor runs mcp's engine and Writer unchanged; the Writer signs through the account built here,
 * and `signTransaction` refuses before the key is touched unless:
 *   - the chain is one of EXECUTOR_CHAINS, nothing is attached (`value` 0), gas and fee under the ceilings;
 *   - `to` is a manager with an active mandate;
 *   - the selector is an operator call: allocate, allocateFrom, recenter, moveLiquidity, claimFees, reinvest
 *     (the contract would refuse anything else from an operator anyway — this keeps the key from even
 *     signing it);
 *   - the mandate's daily limits hold and the manager's prepaid credit covers the reserve.
 * Messages and typed data are never signed by this account.
 *
 * The reserve (gas × maxFee × ETH/USD × markup, at least the chain's minimum) leaves the credit at signing
 * and is settled against the receipt: the actual cost × markup is charged, the rest goes back.
 */

export const EXECUTOR_CHAINS = [1, 8453, 42161, 130] as const;
export const isExecutorChain = (id: number) => (EXECUTOR_CHAINS as readonly number[]).includes(id);

/** Highest gas limit an operator call may carry. A 32-pool allocate is ~2.5 M; Arbitrum counts L1 posting as L2 gas. */
export const OP_GAS_CEILING: Record<number, bigint> = { 1: 3_500_000n, 8453: 5_000_000n, 42161: 9_000_000n, 130: 5_000_000n };
/** Highest maxFeePerGas signed. Env EXECUTOR_MAX_FEE_GWEI_<chainId> overrides. */
export const EXEC_MAX_FEE_CEILING_WEI: Record<number, bigint> = { 1: 60_000_000_000n, 8453: 2_000_000_000n, 42161: 2_000_000_000n, 130: 2_000_000_000n };
/** Least an operation costs, USDC atomic: an Ethereum send is dollars, an L2 one fractions of a cent. */
export const MIN_OP_USDC: Record<number, bigint> = { 1: 500_000n, 8453: 20_000n, 42161: 20_000n, 130: 20_000n };

const OPERATOR_FUNCTIONS = new Set(["allocate", "allocateFrom", "recenter", "moveLiquidity", "claimFees", "reinvest"]);

export const OPERATOR_SELECTORS: ReadonlyMap<Hex, string> = new Map(
  [...(StableLPManagerAbi as readonly unknown[]), ...(VolatileLPManagerAbi as readonly unknown[])]
    .filter((x): x is AbiFunction => (x as AbiFunction).type === "function" && OPERATOR_FUNCTIONS.has((x as AbiFunction).name))
    .map((f) => [toFunctionSelector(f), f.name] as const),
);

/** Why a mandate is not running now, or undefined when it is. */
export function mandateProblem(m: MandateRec | undefined, nowSec: number): string | undefined {
  if (!m) return "no mandate for this manager";
  if (m.revokedAt) return "revoked by the owner";
  if (m.stopped) return `stopped: ${m.stopped.reason}`;
  if (m.expiresAt <= nowSec) return "the mandate has expired";
  return undefined;
}

export type GuardCtx = {
  state: ExecutorState;
  save: () => void;
  nowSec: () => number;
  /** ETH/USD on the chain of execution; throws when there is no fresh price (nothing is signed then). */
  ethUsd: (chainId: number) => Promise<number>;
  markup: number;
  maxFeeCeiling?: (chainId: number) => bigint;
  newId: () => string;
};

/** Price of `costWei` in USDC atomic with the markup, never below the chain's minimum. */
export function chargeOf(costWei: bigint, ethUsd: number, markup: number, chainId: number): bigint {
  const usdMicro = (costWei * BigInt(Math.round(ethUsd * markup * 1e6))) / 10n ** 18n;
  const min = MIN_OP_USDC[chainId] ?? 20_000n;
  return usdMicro > min ? usdMicro : min;
}

/** Check one transaction and take its reserve. Throws SignRefused; on success the reserve is booked as pending. */
export async function reserveFor(tx: TransactionSerializable, ctx: GuardCtx): Promise<Pending> {
  const chainId = tx.chainId;
  if (chainId === undefined || !isExecutorChain(chainId)) throw new SignRefused(`chain ${chainId} is not an executor chain`);
  if (!tx.to) throw new SignRefused("no target");
  if (tx.value !== undefined && tx.value !== 0n) throw new SignRefused("value must be 0");
  const data = (tx.data ?? "0x") as Hex;
  const op = OPERATOR_SELECTORS.get(data.slice(0, 10).toLowerCase() as Hex);
  if (!op) throw new SignRefused(`selector ${data.slice(0, 10)} is not an operator call`);
  const gas = tx.gas;
  if (gas === undefined || gas > OP_GAS_CEILING[chainId]) throw new SignRefused(`gas limit ${gas} above the ceiling ${OP_GAS_CEILING[chainId]}`);
  const maxFee = (tx as { maxFeePerGas?: bigint }).maxFeePerGas ?? (tx as { gasPrice?: bigint }).gasPrice;
  const ceiling = ctx.maxFeeCeiling?.(chainId) ?? EXEC_MAX_FEE_CEILING_WEI[chainId];
  if (maxFee === undefined || maxFee > ceiling) throw new SignRefused(`max fee ${maxFee} above the ceiling ${ceiling}`);

  const key = execKey(chainId, getAddress(tx.to));
  const now = ctx.nowSec();
  const m = ctx.state.mandates[key];
  const problem = mandateProblem(m, now);
  if (problem) throw new SignRefused(`${tx.to}: ${problem}`);

  const eth = await ctx.ethUsd(chainId);
  const reserve = chargeOf(gas * maxFee, eth, ctx.markup, chainId);
  const today = spentToday(ctx.state, key, now);
  if (today.ops >= m!.maxOpsPerDay) throw new SignRefused(`the mandate's ${m!.maxOpsPerDay} operations a day are used`);
  if (today.usdc + reserve > BigInt(m!.maxUsdcPerDay)) throw new SignRefused(`the mandate's daily limit of ${Number(m!.maxUsdcPerDay) / 1e6} USDC would be exceeded`);
  if (creditOf(ctx.state, key) < reserve) throw new SignRefused(`credit ${Number(creditOf(ctx.state, key)) / 1e6} USDC is below this operation's reserve ${Number(reserve) / 1e6} USDC; top up`);

  const p: Pending = { id: ctx.newId(), key, chainId, reserved: reserve.toString(), t: now };
  addCredit(ctx.state, key, -reserve);
  ctx.state.pending[p.id] = p;
  ctx.save();
  return p;
}

/**
 * The relayer key as an account that signs only what {@link reserveFor} lets through.
 *
 * The reserve is tied to its transaction HERE, at signing (task_276): the hash of a signed transaction is
 * `keccak256(raw)` and fixed from this moment, so it is written into the pending entry and saved before the raw
 * transaction can leave the process. Tying it later, from the Writer's report after a successful send, left a
 * reserve hashless whenever the node took the transaction but its answer was lost or the process restarted —
 * and a hashless reserve is given back as "never sent" while its transaction is mined. `onReserved` still
 * hears each reserve, for callers that keep their own record.
 */
export function guardedAccount(base: PrivateKeyAccount, ctx: GuardCtx, onReserved?: (p: Pending, raw: Hex) => void) {
  return toAccount({
    address: base.address,
    async signMessage() {
      throw new SignRefused("the executor signs no messages");
    },
    async signTypedData() {
      throw new SignRefused("the executor signs no typed data");
    },
    async signTransaction(tx, opts) {
      const p = await reserveFor(tx, ctx);
      let raw: Hex;
      try {
        raw = await base.signTransaction(tx, opts);
      } catch (e) {
        releasePending(ctx.state, p.id, "signing failed", ctx.nowSec());
        ctx.save();
        throw e;
      }
      const entry = ctx.state.pending[p.id];
      if (entry) entry.hash = keccak256(raw);
      p.hash = entry?.hash ?? keccak256(raw);
      ctx.save();
      onReserved?.(p, raw);
      return raw;
    },
  });
}

/** Give an unsent reserve back. */
export function releasePending(s: ExecutorState, id: string, note: string, nowSec: number) {
  const p = s.pending[id];
  if (!p) return;
  delete s.pending[id];
  addCredit(s, p.key, BigInt(p.reserved));
  s.ledger.push({ t: nowSec, key: p.key, kind: "release", usdc: "0", note });
}

/** Settle a mined reserve: charge `actual` (capped at nothing — a dearer receipt still charges it all), return the rest. */
export function settlePending(s: ExecutorState, id: string, actual: bigint, nowSec: number, hash: Hex) {
  const p = s.pending[id];
  if (!p) return;
  delete s.pending[id];
  addCredit(s, p.key, BigInt(p.reserved) - actual);
  s.ledger.push({ t: nowSec, key: p.key, kind: "charge", usdc: (-actual).toString(), hash });
}
