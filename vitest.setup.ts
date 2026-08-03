import "@testing-library/jest-dom/vitest";

// Pacing off for the suites: they test scan SEMANTICS (ordering, retry, truncation), not rate, and
// the shared budget would park every one of them on a token bucket for no benefit. Budget behaviour
// itself is tested against explicitly constructed RpcBudget instances with fake timers, which is the
// only way to make a token bucket deterministic.
//
// Must be set before src/lib/data/rpcBudget.ts is imported — it reads this once, at module scope.
process.env.RPC_BUDGET_RPS = "0";
