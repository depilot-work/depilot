// The newcomer wizard's vocabulary (task_243), shared by the shelf parser (server) and the wizard
// (browser). The factory publishes a `profile` per strategy in these terms; nothing derives it here.

export type Risk = "conservative" | "balanced" | "aggressive";
export type Objective = "cash_flow" | "accumulate" | "usd_return";
export type EntryAsset = "ETH" | "BTC" | "stable";

export type StrategyProfile = {
  risk: Risk;
  /** First is the main one. */
  objective: Objective[];
  accumulates: "ETH" | "BTC" | null;
  entry_assets: EntryAsset[];
  why: string;
};

export const RISKS: readonly Risk[] = ["conservative", "balanced", "aggressive"];
export const OBJECTIVES: readonly Objective[] = ["cash_flow", "accumulate", "usd_return"];
export const ENTRY_ASSETS: readonly EntryAsset[] = ["ETH", "BTC", "stable"];
