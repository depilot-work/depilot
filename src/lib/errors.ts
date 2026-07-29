// Turn raw viem/wagmi/contract errors into calm, user-facing copy. Never show raw revert strings.

// Order matters: `collectText` flattens the whole error tree into one blob and the FIRST match wins,
// so a specific custom-error name has to sit above any generic phrase that could co-occur with it.
const FRIENDLY: { test: RegExp; msg: string }[] = [
  { test: /user rejected|user denied|rejected the request/i, msg: "You rejected the request in your wallet." },
  // Operator-swap guard (BaseLPManager) and the oracle's own bounds check (ChainlinkPriceOracle).
  // Fail-closed by design: say who can unblock it, and never invite a retry loop on the last one.
  { test: /OperatorSwapGuardRequired/i, msg: "Operator swaps are off until a price oracle is connected to this manager. The owner can set one under Oracle." },
  { test: /OperatorSwapUnverified/i, msg: "The oracle has no fresh price for this pair, so the swap can't be verified. The owner needs to add a feed for both tokens." },
  { test: /PriceOutOfBounds/i, msg: "The pool price is too far from the oracle price right now. Wait for it to come back in range, or ask the owner to review the deviation limit." },
  { test: /UnmanagedStable/i, msg: "This manager doesn't hold that token. Pick one of its managed stablecoins." },
  { test: /UnknownPool/i, msg: "That pool isn't configured on this manager. Reload and pick one of its pools." },
  { test: /UnknownPosition/i, msg: "That position is no longer open. Reload the page." },
  { test: /DeltaExceedsLiquidity/i, msg: "That's more liquidity than the position holds. Lower the amount." },
  { test: /ZeroDelta|ZeroAmount|ZeroLiquidity/i, msg: "The amount is too small to do anything on-chain. Increase it." },
  { test: /ERC721IncorrectOwner|ERC721InsufficientApproval|ERC721NonexistentToken|ERC721InvalidApprover|ERC721InvalidOperator/i, msg: "This manager NFT isn't yours, or isn't approved for this action." },
  { test: /SingletonBurnForbidden|ERC721InvalidReceiver/i, msg: "The manager NFT can't be sent to that address. Transfer it to a real one." },
  { test: /insufficient funds|exceeds balance|transfer amount exceeds|InsufficientBalance/i, msg: "Insufficient balance for this transaction." },
  { test: /MinLiquidityNotMet|PoolLiquidityBelowMin/i, msg: "Price moved past your slippage limit. Try again or widen slippage." },
  { test: /SwapSlippage|SwapMinOut/i, msg: "The pre-swap hit its price limit. Try a smaller amount or wider slippage." },
  { test: /NotDeposited/i, msg: "Not enough of that stablecoin is on the manager. Deposit first." },
  { test: /CurrencyNotSettled|AmountNotDelivered|UnexpectedStableSpend|ExceedsAmount[01]Max/i, msg: "The amounts didn't balance out. Adjust the inputs and retry." },
  { test: /RangeMismatch/i, msg: "This range doesn't match the existing position. Use its exact range to top up." },
  { test: /SaltCollision/i, msg: "A position with this range already exists. Change the range or top it up." },
  { test: /PoolUninitialized|HookNotAllowed/i, msg: "This pool isn't ready for deposits." },
  { test: /AlreadyInitialized|SingletonAlreadyMinted/i, msg: "This manager is already set up." },
  { test: /NoPools|TooManyPools|DuplicatePool|NoLegs/i, msg: "Pool selection is invalid. Review the chosen pools." },
  { test: /Unauthorized|onlyOwner|NotAuthorized|onlyAuthorized|NotOwnerNFT/i, msg: "You're not authorized for this action — connect the owner or an operator wallet." },
  { test: /nonce too low|already known|replacement transaction underpriced/i, msg: "A pending transaction is in the way. Wait a moment and retry." },
  { test: /chain mismatch|does not match the target chain/i, msg: "Wrong network. Switch your wallet to the right chain." },
  { test: /timeout|timed out|network request failed|fetch failed/i, msg: "Network hiccup. Please try again." },
];

// Deliberately NOT mapped — protocol invariants nobody can act on from a form: ReentrancyGuard-
// ReentrantCall, NotPoolManager, UnknownOp, AddressEmptyCode, FailedCall, ArrayLengthMismatch,
// StringsInsufficientHexLength. Seeing one means a bug, not a user mistake; the generic fallback is
// the honest answer here. (The MCP server still hands its agent the decoded `errorName` alongside
// this copy — see mcp/write.ts:49-58 — so operator triage does not depend on this table.)

// A custom-error revert surfaces the decoded name (e.g. "NotAuthorized") deep in the error tree —
// on `cause.data.errorName`, `metaMessages`, or a nested `signature`/`reason` — NOT in the top-level
// message (which is just "The contract function reverted."). Gather text from the whole tree so the
// matchers below actually see the error name.
function collectText(err: unknown, depth = 0): string {
  if (err == null || depth > 8) return "";
  if (typeof err === "string") return err;
  if (typeof err !== "object") return "";
  const e = err as Record<string, unknown>;
  const parts: string[] = [];
  for (const k of ["shortMessage", "message", "reason", "signature", "errorName", "name"]) {
    if (typeof e[k] === "string") parts.push(e[k] as string);
  }
  const data = e.data as { errorName?: string } | undefined;
  if (data && typeof data.errorName === "string") parts.push(data.errorName);
  if (Array.isArray(e.metaMessages)) parts.push((e.metaMessages as unknown[]).filter((m) => typeof m === "string").join(" "));
  if (e.cause) parts.push(collectText(e.cause, depth + 1));
  return parts.join(" ");
}

export function friendlyError(err: unknown): string {
  if (!err) return "";
  const raw = collectText(err) || String(err);
  for (const f of FRIENDLY) if (f.test.test(raw)) return f.msg;
  return "Something went wrong. Please try again.";
}
