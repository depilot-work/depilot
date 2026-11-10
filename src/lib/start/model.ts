import { ENTRY_ASSETS, OBJECTIVES, RISKS, type EntryAsset, type Objective, type Risk, type StrategyProfile } from "./vocab";

// The newcomer wizard on the landing (task_243): four questions, each answered by a chip or in words,
// then the Think Tank strategies whose factory-published `profile` fits. Nothing here is inferred from a
// strategy's title or numbers — a strategy without a profile is simply not offered.

/**
 * What the browser gets of a shelf strategy: enough to match and show it. Built on the server
 * (`lib/start/items.ts`) from strategies that may be featured and have not expired.
 */
export type StartItem = {
  id: string;
  slug: string;
  title: string;
  pair: string;
  chainId: number;
  stage: string;
  early: boolean;
  feeAprPct: number | null;
  backtest: { returnPct: number | null; hodlPct: number | null; beatsHodlShare: number | null; worstDrawdownPct: number | null; horizon: string | null };
  operatorActs: boolean;
  profile: StrategyProfile;
};

export type Who = "self" | "local_agent" | "envelop_watch";
export const WHOS: readonly Who[] = ["self", "local_agent", "envelop_watch"];

export type Answers = { who?: Who; risk?: Risk; goal?: Objective; asset?: EntryAsset };
export type QuestionKey = keyof Answers;
export const ORDER: readonly QuestionKey[] = ["who", "risk", "goal", "asset"];

export type Option<V extends string> = { value: V; label: string; hint: string };
export type Question<K extends QuestionKey = QuestionKey> = { key: K; ask: string; options: Option<NonNullable<Answers[K]>>[] };

export const QUESTIONS: { [K in QuestionKey]: Question<K> } = {
  who: {
    key: "who",
    ask: "Who will run the strategy day to day?",
    options: [
      { value: "self", label: "I will, myself", hint: "You place the liquidity and sign every change in your wallet. Nothing moves without you." },
      {
        value: "local_agent",
        label: "My own AI agent",
        hint: "An agent on your computer (Claude, Cursor…) with the Envelop tools follows the strategy. It may rebalance, never withdraw.",
      },
      {
        value: "envelop_watch",
        label: "Envelop watches, you sign",
        hint: "Envelop follows your positions in the cloud and messages you in Telegram when the strategy calls for a step. You sign it; Envelop holds no key.",
      },
    ],
  },
  risk: {
    key: "risk",
    ask: "How much risk are you ready to carry?",
    options: [
      { value: "conservative", label: "Conservative", hint: "Lower risk: wide ranges, few changes, stability first. Smaller but steadier fees." },
      { value: "balanced", label: "Balanced", hint: "A middle ground between return, risk and how often the position is rebalanced." },
      { value: "aggressive", label: "Aggressive", hint: "More risk and active management: narrower ranges, frequent moves, sharp drawdowns possible." },
    ],
  },
  goal: {
    key: "goal",
    ask: "What do you want to get out of it?",
    options: [
      { value: "cash_flow", label: "Steady fees", hint: "Regular trading fees come first. The result is not judged on impermanent loss alone." },
      { value: "accumulate", label: "More of my asset", hint: "Grow how much ETH or BTC you hold; the fees are a bonus on top." },
      { value: "usd_return", label: "Profit in dollars", hint: "The whole portfolio in USD after fees and price moves, compared with simply holding." },
    ],
  },
  asset: {
    key: "asset",
    ask: "What do you start with?",
    options: [
      { value: "ETH", label: "ETH", hint: "Ether, or wrapped ETH." },
      { value: "BTC", label: "BTC", hint: "Wrapped bitcoin: WBTC or cbBTC." },
      { value: "stable", label: "Stablecoins", hint: "USDC, USDT, DAI — dollars on chain." },
    ],
  },
};

/** The landing's quick-start chips: each answers one or two questions at once. */
export const QUICK_STARTS: { label: string; answers: Answers }[] = [
  { label: "Earn steady fees", answers: { goal: "cash_flow" } },
  { label: "Grow my ETH", answers: { goal: "accumulate", asset: "ETH" } },
  { label: "Grow my BTC", answers: { goal: "accumulate", asset: "BTC" } },
  { label: "Keep my stablecoins safe", answers: { risk: "conservative", asset: "stable" } },
];

/** The first question still open, or null when all four are answered. */
export function nextQuestion(a: Answers): QuestionKey | null {
  return ORDER.find((k) => a[k] === undefined) ?? null;
}

export function labelOf<K extends QuestionKey>(key: K, value: NonNullable<Answers[K]>): string {
  return (QUESTIONS[key].options as Option<string>[]).find((o) => o.value === value)?.label ?? String(value);
}

const ALLOWED: { [K in QuestionKey]: readonly string[] } = { who: WHOS, risk: RISKS, goal: OBJECTIVES, asset: ENTRY_ASSETS };

/** Keep only known values: answers come from a URL and from the interpreter, both untrusted. */
export function cleanAnswers(raw: Record<string, unknown>): Answers {
  const out: Record<string, string> = {};
  for (const k of ORDER) {
    const v = raw[k];
    if (typeof v === "string" && ALLOWED[k].includes(v)) out[k] = v;
  }
  return out as Answers;
}

// ---------------------------------------------------------------- the link

/** `#start?who=self&risk=balanced` → answers; null when the hash is not the wizard's. */
export function parseStartHash(hash: string): Answers | null {
  const m = /^#start(?:\?(.*))?$/.exec(hash);
  if (!m) return null;
  return cleanAnswers(Object.fromEntries(new URLSearchParams(m[1] ?? "")));
}

export function startHash(a: Answers): string {
  const q = new URLSearchParams(ORDER.flatMap((k) => (a[k] ? [[k, a[k] as string]] : []))).toString();
  return q ? `#start?${q}` : "#start";
}

// ---------------------------------------------------------------- matching

export type Match = { strategy: StartItem; exact: boolean; differs: QuestionKey[] };

const RISK_STEP: Record<Risk, number> = { conservative: 0, balanced: 1, aggressive: 2 };

/**
 * The strategies to offer, best first, at most `n`. Exact: risk, goal and starting asset all fit (the
 * goal must be one of the profile's objectives; "accumulate" must accumulate the asset the person starts
 * from — or, starting from stablecoins, any asset). Without an exact one, the nearest — one risk step
 * away, or the right goal on another asset — each marked with what differs. "Who runs it" never filters:
 * every strategy can be run by hand, by an agent or under the Watcher.
 */
export function matchStrategies(strategies: StartItem[], a: Answers, n = 3): Match[] {
  const scored = strategies.map((s) => {
    const p = s.profile;
    const differs: QuestionKey[] = [];
    if (a.risk && p.risk !== a.risk) differs.push("risk");
    if (a.goal && !p.objective.includes(a.goal)) differs.push("goal");
    if (a.asset && !fitsAsset(s, a)) differs.push("asset");
    const riskGap = a.risk ? Math.abs(RISK_STEP[p.risk] - RISK_STEP[a.risk]) : 0;
    return { strategy: s, differs, riskGap, mainGoal: a.goal !== undefined && p.objective[0] === a.goal };
  });
  const exact = scored.filter((x) => x.differs.length === 0);
  const pool = exact.length
    ? exact
    : scored.filter((x) => x.differs.length === 1 && (x.differs[0] !== "risk" || x.riskGap === 1) && x.differs[0] !== "goal");
  return pool
    .sort((x, y) => Number(y.mainGoal) - Number(x.mainGoal) || x.riskGap - y.riskGap || rank(x.strategy, y.strategy))
    .slice(0, n)
    .map((x) => ({ strategy: x.strategy, exact: x.differs.length === 0, differs: x.differs }));
}

function fitsAsset(s: StartItem, a: Answers): boolean {
  const p = s.profile;
  if (!p.entry_assets.includes(a.asset!)) return false;
  if (a.goal === "accumulate" && a.asset !== "stable") return p.accumulates === a.asset;
  return true;
}

/** Beats HODL more often, then the higher backtest return, then the shallower drawdown. */
function rank(a: StartItem, b: StartItem): number {
  const d = (x: number | null | undefined) => x ?? Number.NEGATIVE_INFINITY;
  return (
    d(b.backtest.beatsHodlShare) - d(a.backtest.beatsHodlShare) ||
    d(b.backtest.returnPct) - d(a.backtest.returnPct) ||
    (a.backtest.worstDrawdownPct ?? Infinity) - (b.backtest.worstDrawdownPct ?? Infinity) ||
    a.id.localeCompare(b.id)
  );
}
