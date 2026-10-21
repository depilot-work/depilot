// Turn raw viem/wagmi/contract errors into calm, user-facing copy. Never show raw revert strings.

// Order matters: `collectText` flattens the whole error tree into one blob and the FIRST match wins,
// so a specific custom-error name has to sit above any generic phrase that could co-occur with it.
const FRIENDLY: { test: RegExp; msg: string }[] = [
  { test: /user rejected|user denied|rejected the request/i, msg: "You rejected the request in your wallet." },
  // Operator-swap guard (BaseLPManager) and the oracle's own bounds check (ChainlinkPriceOracle).
  // Fail-closed by design: say who can unblock it, and never invite a retry loop on the last one.
  // Since the 2026-09-04 audit the guard covers operator *adds* too, not only swaps — with no oracle an
  // operator can do nothing at all, so the copy has to name the tab where the owner fixes it. That card
  // is now rendered for both products, which is what makes this instruction true for Stable as well.
  { test: /OperatorSwapGuardRequired/i, msg: "This manager has no price oracle, so an operator can't act at all — swaps and liquidity adds are both blocked. The owner connects one under Operators → Price oracle." },
  { test: /OperatorSwapUnverified/i, msg: "The oracle has no fresh price for this pair, so the swap can't be verified. The owner needs to add a feed for both tokens." },
  // Order: the spot bound and the position bound both end in a phrase the generic PriceOutOfBounds
  // matcher would swallow, so they sit above it.
  { test: /SpotPriceOutOfBounds/i, msg: "The pool price has drifted too far from the oracle reference to add liquidity right now. Wait for them to converge, or ask the owner to act (the owner isn't gated)." },
  { test: /PositionOffReference/i, msg: "An operator's range has to be centred on the oracle reference. This one's midpoint is too far from it — recentre on the fair price, or pre-swap first and then add a centred range." },
  // v2.2 (task_060): an operator's swap may spend only what the manager holds, and may not buy back a
  // currency it sold earlier in the same action — the two halves of a round trip through a JIT pool.
  { test: /OperatorSwapExceedsHoldings/i, msg: "An operator's swap can spend only what the manager holds, including liquidity freed in the same action. Lower the swap amount." },
  { test: /OperatorSwapRoundTrip/i, msg: "An operator can't buy back a token it sold earlier in the same action. Split it into separate transactions, or swap in one direction only." },
  { test: /OperatorOpsPerTx/i, msg: "One operator action per transaction. Send this one on its own, then the next." },
  { test: /OwedExceedsDesired/i, msg: "The pool's hook charged more than the amount you approved for this position. Nothing was added. This is only possible on an open (hooked) manager." },
  { test: /PriceOutOfBounds/i, msg: "The pool price is too far from the oracle price right now. Wait for it to come back in range, or ask the owner to review the deviation limit." },
  { test: /UnmanagedStable/i, msg: "This manager doesn't hold that token. Pick one of its managed stablecoins." },
  { test: /UnknownPool/i, msg: "That pool isn't configured on this manager. Reload and pick one of its pools." },
  { test: /UnknownPosition/i, msg: "That position is no longer open. Reload the page." },
  { test: /DeltaExceedsLiquidity/i, msg: "That's more liquidity than the position holds. Lower the amount." },
  { test: /ZeroDelta|ZeroAmount|ZeroLiquidity/i, msg: "The amount is too small to do anything on-chain. Increase it." },
  { test: /ERC721IncorrectOwner|ERC721InsufficientApproval|ERC721NonexistentToken|ERC721InvalidApprover|ERC721InvalidOperator/i, msg: "This manager NFT isn't yours, or isn't approved for this action." },
  { test: /SingletonBurnForbidden|ERC721InvalidReceiver/i, msg: "The manager NFT can't be sent to that address. Transfer it to a real one." },
  { test: /insufficient funds|exceeds balance|transfer amount exceeds|InsufficientBalance/i, msg: "Insufficient balance for this transaction." },
  { test: /MinLiquidityNotMet|PoolLiquidityBelowMin/i, msg: "The price moved past your tolerance before the add, so it would mint less liquidity than the floor. Try again, raise the tolerance, or widen the range — a narrow range turns a small price move into a large liquidity drop." },
  { test: /TickNotMultipleOfSpacing/i, msg: "A range bound is not a multiple of the pool's tick spacing. Snap the range to the spacing and try again." },
  // The other two PositionMath range checks: lower >= upper, or a bound past the pool's usable ticks.
  { test: /InvalidTickRange|TickOutOfRange/i, msg: "That range is invalid: the lower bound has to sit below the upper one, and both inside the pool's price range. Adjust the range and try again." },
  // PriceLimitAlreadyExceeded is v4's own check: the pool had already moved past the swap's price limit
  // before the swap started — the same "the price ran away" as the manager's slippage guards.
  { test: /SwapSlippage|SwapMinOut|PriceLimitAlreadyExceeded/i, msg: "The pre-swap hit its price limit. Try a smaller amount or wider slippage." },
  { test: /NotDeposited/i, msg: "Not enough of that stablecoin is on the manager. Deposit first." },
  { test: /CurrencyNotSettled|AmountNotDelivered|UnexpectedStableSpend|ExceedsAmount[01]Max/i, msg: "The amounts didn't balance out. Adjust the inputs and retry." },
  { test: /RangeMismatch/i, msg: "This range doesn't match the existing position. Use its exact range to top up." },
  { test: /SaltCollision/i, msg: "A position with this range already exists. Change the range or top it up." },
  { test: /PoolUninitialized|HookNotAllowed/i, msg: "This pool isn't ready for deposits." },
  { test: /AlreadyInitialized|SingletonAlreadyMinted/i, msg: "This manager is already set up." },
  { test: /NoPools|TooManyPools|DuplicatePool|NoLegs/i, msg: "Pool selection is invalid. Review the chosen pools." },
  // OpenZeppelin's Ownable (the oracle, the factory) is owner-only: naming an operator would send the
  // user after a wallet that can never pass it. It has to sit above the manager's auth line, which
  // used to match it through a bare /Unauthorized/.
  { test: /OwnableUnauthorizedAccount/i, msg: "Only the owner of this contract can do that. Connect the wallet that owns it." },
  { test: /\bUnauthorized\b|onlyOwner|NotAuthorized|onlyAuthorized|NotOwnerNFT/i, msg: "You're not authorized for this action — connect the owner or an operator wallet." },
  { test: /nonce too low|already known|replacement transaction underpriced/i, msg: "A pending transaction is in the way. Wait a moment and retry." },
  { test: /chain mismatch|does not match the target chain/i, msg: "Wrong network. Switch your wallet to the right chain." },
  { test: /timeout|timed out|network request failed|fetch failed/i, msg: "Network hiccup. Please try again." },
];

// Deliberately NOT mapped — protocol invariants nobody can act on from a form: ReentrancyGuard-
// ReentrantCall, NotPoolManager, UnknownOp, AddressEmptyCode, FailedCall, ArrayLengthMismatch,
// StringsInsufficientHexLength. Seeing one means a bug, not a user mistake; the generic fallback is
// the honest answer here. The MCP server hands its agent the decoded `errorName` (and the raw
// `selector` when nothing can name it) alongside this copy — see `decodeRevert` in mcp/write.ts, which
// decodes against the same REVERT_ABI as the dApp (src/lib/revertAbi.ts) — so operator triage does not
// depend on this table. The same goes for ERC721InvalidOwner/-Sender, RecipientZero, ZeroOperator,
// ZeroTreasury and the oracle's config errors (InvalidBps, FeedDecimalsTooLarge, TokenDecimalsTooLarge,
// OwnableInvalidOwner): no form of this app can send them. errors.test.ts keeps the list complete.
// OwedExceedsDesired stays mapped although no manager declares it yet: it arrives with hooked pools
// (task_043) and the copy is ready for that day.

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
