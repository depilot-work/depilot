// Turn raw viem/wagmi/contract errors into calm, user-facing copy. Never show raw revert strings.

const FRIENDLY: { test: RegExp; msg: string }[] = [
  { test: /user rejected|user denied|rejected the request/i, msg: "You rejected the request in your wallet." },
  { test: /insufficient funds|exceeds balance|transfer amount exceeds/i, msg: "Insufficient balance for this transaction." },
  { test: /MinLiquidityNotMet/i, msg: "Price moved past your slippage limit. Try again or widen slippage." },
  { test: /SwapSlippage/i, msg: "The pre-swap hit its price limit. Try a smaller amount or wider slippage." },
  { test: /NotDeposited/i, msg: "Not enough of that stablecoin is on the manager. Deposit first." },
  { test: /CurrencyNotSettled|AmountNotDelivered/i, msg: "The amounts didn't balance out. Adjust the inputs and retry." },
  { test: /AlreadyInitialized|SingletonAlreadyMinted/i, msg: "This manager is already set up." },
  { test: /NoPools|TooManyPools|DuplicatePool/i, msg: "Pool selection is invalid. Review the chosen pools." },
  { test: /Unauthorized|onlyOwner|NotAuthorized|onlyAuthorized/i, msg: "You're not authorized for this action." },
  { test: /nonce too low|already known|replacement transaction underpriced/i, msg: "A pending transaction is in the way. Wait a moment and retry." },
  { test: /chain mismatch|does not match the target chain/i, msg: "Wrong network. Switch your wallet to the right chain." },
  { test: /timeout|timed out|network request failed|fetch failed/i, msg: "Network hiccup. Please try again." },
];

export function friendlyError(err: unknown): string {
  if (!err) return "";
  const raw =
    (typeof err === "object" && err !== null && ("shortMessage" in err || "message" in err)
      ? String((err as { shortMessage?: string; message?: string }).shortMessage ?? (err as Error).message)
      : String(err)) || "";
  for (const f of FRIENDLY) if (f.test.test(raw)) return f.msg;
  return "Something went wrong. Please try again.";
}
