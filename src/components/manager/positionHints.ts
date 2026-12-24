// Explanations for the Advanced-mode fields of PositionCard, surfaced through the "?" InfoHint next
// to each label. Each one says what the number *is* and how to read it here — the fields are raw
// Uniswap v4 internals (salt, L, sqrtPriceX96) that mean nothing without that context.
//
// Sourced from developers.uniswap.org — quoted definitions kept faithful:
//   · a tick is "a boundary between discrete price points"; one tick is a 0.01% price step, and a
//     price range is "any interval between two ticks"
//   · v4 "introduces an optional salt parameter when creating liquidity to distinguish positions of
//     the same range on the same pool" (in v3 such positions shared one slot of state)
//   · "Accrued fees act like a credit when modifying liquidity" — increasing liquidity converts them
//     into the position, decreasing forces their withdrawal
//   · impermanent loss is "the opportunity cost experienced by liquidity providers when token prices
//     change relative to simply holding the tokens"
//   · as price crosses a range, "LPs gain more of one asset as swappers demand the other, until
//     their entire position consists of a single asset"
// The capital-efficiency formula is the v3 whitepaper's, mirrored in PositionCard's `capEff`.

export const POSITION_HINTS = {
  // — manager hero —
  // These two are a PAIR and must be read as one: plan on the right, fact on the left. Before
  // task_075 the page showed the plan alone under the name "Avg APR", explained nowhere except a
  // tooltip and the agent skill, and people compared it against the figure drawn in the NFT artwork —
  // which is computed from something else entirely. Naming the two halves is the fix; the tooltips
  // below only elaborate.
  // The plan half of the hero pair. Kept deliberately: it is the only figure that says what these
  // pools are paying now, which is what you need before putting more money in. What it never was is
  // an answer to "how am I doing" — and until task_075 nothing on screen drew that line.
  avgApr:
    "The plan: the fee APR of the pools this Manager is in, weighted by how much of your money sits " +
    "in each. A pool's fee APR is its trading fees over its total value locked, annualized — here " +
    "over the last 24 hours, the same window on every network. One day moves several-fold on a " +
    "single large swap; the daily fee bars on each position card show how steady a pool really is. " +
    "It describes the pools, not your " +
    "positions: a position outside its range earns nothing while this stays positive. What you have " +
    "actually earned is the figure beside it.",
  // The fact half.
  earned:
    "The fact: swap fees this Manager has actually earned — the ones already collected plus the " +
    "ones still sitting in the positions — valued at today's prices, after the protocol fee. That " +
    "fee is 10% of earned fees and nothing else; it is taken when fees are realised, so it is " +
    "subtracted here whether or not they have been collected yet, and what you see is what stays " +
    "with you. The percentage annualizes that against what you put in, over how long the money has " +
    "been working, so it is directly comparable to the pool APR beside it. The two are not supposed " +
    "to match: the pool figure looks forward and describes the pools, this one looks back and " +
    "describes you. Impermanent loss is not subtracted here — it is charted separately on each " +
    "position.",
  earnedLowerBound:
    "The fact, and it is understated — that is what the ≥ means. Recenter and reinvest have to " +
    "realise the fees they find before they can move liquidity, but they record only the new range " +
    "or the liquidity added, never the amount of fees. Those fees are yours and they are in your " +
    "positions; they are simply missing from this total, and the more often an operator works, the " +
    "more is missing. The fix is on-chain and affects Managers deployed after it. Everything else " +
    "here reads exactly as described: collected plus uncollected fees, annualized against what you " +
    "put in, after the protocol fee.",
  // — section headings —
  composition:
    "The two token amounts this position holds right now, and what each is worth. A concentrated " +
    "position holds both tokens only while the price sits inside its range: as the price moves " +
    "toward one bound, swappers buy one token out of it and the position converts into the other. " +
    "The bar under the amounts is the same two numbers as a share of value.",
  priceRange:
    "The price band this position provides liquidity in, quoted as the second token per unit of the " +
    "first. It earns swap fees only while the market price is inside the band; the marker shows " +
    "where the price sits between the bounds. The bar is spaced in ticks, so equal distance is equal " +
    "percentage price change, and the bounds sit inside a small margin — when the price leaves the " +
    "range the marker leaves the band, and a marker pinned to an edge with a chevron means the price " +
    "is further out than the bar can show.",
  history:
    "Loads this position's on-chain history and compares it against simply having held the same " +
    "coins of the pair that went into it. That gap is impermanent loss — the opportunity cost of " +
    "providing liquidity while prices move. It is measured from the last time the range was set: a " +
    "recenter or a move starts a new basis, and whatever did not go back into the range is in the " +
    "manager's idle balance, not lost. Earlier ranges are listed with what each one gained or lost. " +
    "Fees earned are what offsets it, so read the two together. It is not what you gained or lost " +
    "against what you deposited — a market that fell costs the coins you hold as much as the " +
    "position; that answer is Result on the manager's page.",
  result:
    "What the manager is worth now against what was put in, in dollars: every deposit at its price " +
    "at the moment of the deposit, less every withdrawal at its own. Below it, what that is made of: " +
    "the market — what the deposited coins did by themselves — and the manager against simply " +
    "holding them, which splits into fees earned, impermanent loss and the rest. Excludes gas.",

  resultInvested:
    "Each deposit valued at its token's price at the block of the deposit, less each withdrawal at the " +
    "block of the withdrawal: Chainlink's feed when the token has one, $1 for a stablecoin without one, " +
    "otherwise through the manager's pool with a token that has a feed.",

  resultNow:
    "Everything the manager holds today at today's prices: its positions, the fees still unclaimed in " +
    "them after the protocol fee, and idle balances. More than Total value managed above, which leaves " +
    "the unclaimed fees out.",

  resultMarket:
    "The deposits (less withdrawals) at today's prices against what they were worth when they came in. " +
    "This is what simply holding them would have made or lost — the manager had no part in it.",

  resultOther:
    "What is left of the manager's result after fees and impermanent loss: swapping part of the " +
    "deposit into the pair's other coin and what that coin did since, and the cost of the swaps a " +
    "recenter makes (pool fee and price impact). It is computed as the remainder, not measured, so it " +
    "also holds any fee a recenter realised without recording the amount.",

  vsHold:
    "Everything this manager holds now — positions, uncollected fees after the protocol fee, idle " +
    "balances — against simply holding what was deposited (less withdrawals), both at today's prices. " +
    "A market that fell is in neither number's favour, so what is left is what the pools, the swaps " +
    "and the fees did. Excludes gas paid by the operator.",

  feesVsIl:
    "The two halves of the same question, on one dollar scale: fees this position has earned " +
    "(collected plus unclaimed, after the protocol fee, at today's prices) against how far behind " +
    "simply holding the deposited tokens it has fallen. Fees are what pays for impermanent loss, so " +
    "only the net matters. Both figures exclude gas; the loss side adds up every range the position " +
    "has had, each against what went into it, and ignores fees. Where an operator has recentered or reinvested, the " +
    "net is not shown at all: fees folded back into the position are missing from the fee side and " +
    "show up as a gain on the other, so any total of the two would be wrong by twice that amount.",

  cumulativeFees:
    "Fees collected to date, stepping up at each collect, before the protocol fee. Fees accrue " +
    "continuously but are only *observed* when they are collected, so the flat runs mean 'nothing " +
    "new was recorded', not 'nothing was earned' — that is why the line steps instead of sloping. " +
    "The dots on the time axis are recenters, where the position's range was moved; a recenter " +
    "realises fees without recording how much, which is why the line does not step there. The final " +
    "step is the fees still unclaimed.",

  poolFees:
    "Swap fees the whole pool paid out per day over the last two weeks — every liquidity provider's " +
    "fees, not this position's. The APR above annualizes the last 24 hours, so this chart is the " +
    "check on it: a fortnight of quiet days behind one tall column means that APR will not hold. " +
    "Your own cut is roughly this times the Pool share below. The last column is today and is still " +
    "filling, so it usually looks short. Daily figures come from Uniswap's own analytics.",

  // — parameter grid —
  openFor:
    "How long the position has been open, counted from the block that created it. Both fee income " +
    "and impermanent loss accumulate over this window, so it is the yardstick for judging whether " +
    "the position is earning its keep. Hover the value for the exact opening time.",
  earnedBreakdown:
    "The figure at the top of this card, taken apart. Unclaimed are fees earned but not yet " +
    "withdrawn — in v4 they act like a credit on the position: collecting pays them out, while " +
    "adding liquidity folds them back in rather than sending them to you. Collected are the ones " +
    "already realised and recorded. Compounded appears when an operator recentered or reinvested: " +
    "those moves have to realise the fees they find, but they record only the new range or the " +
    "liquidity added, never the amount — so that money is yours, is in your position, and cannot be " +
    "counted here. The protocol fee is 10% of what was earned, already subtracted from the figure " +
    "above; the remaining 90% stays in your Manager.",
  positionSalt:
    "A 32-byte tag that lets one owner hold several separate positions on the same pool and the same " +
    "tick range. Uniswap v4 keys a position by owner, lower tick, upper tick and salt — without " +
    "distinct salts those positions would share a single slot of state, as they did in v3.",
  poolId:
    "The identifier of the v4 pool this position sits in: the hash of the pool key — both currencies, " +
    "the fee, the tick spacing and the hook address. v4 keeps every pool inside one singleton " +
    "PoolManager, so a pool is identified by this hash rather than by its own contract address.",
  liquidity:
    "The position's liquidity L — the raw depth constant the pool stores, not a token balance. It " +
    "stays put while the price moves; the token amounts shown above are derived from L together with " +
    "the current price and the two bounds. Use it to compare depth between positions, not as a value.",
  poolShare:
    "How much of the pool's active liquidity this position holds — which is the share of the fees it " +
    "earns on each swap at the current price. The denominator is the liquidity active at the price " +
    "right now, not the total across the position's range, so the figure moves as the price crosses " +
    "tick boundaries and as others add or remove liquidity around it. While the price is outside the " +
    "range the position earns nothing and there is no share to show.",
  tickRange:
    "The lower and upper tick that bound the position. A tick is a boundary between discrete price " +
    "points, and one tick is a 0.01% step in price, so these two integers are the exact on-chain " +
    "form of the Min and Max prices shown above.",
  sqrtPriceX96:
    "The pool's current price as a square root in Q64.96 fixed-point — the form the contracts store " +
    "it in. Uniswap tracks the square root of the price because it keeps the swap math exact in " +
    "integer arithmetic; the human-readable price above is derived from this number.",
  rangeWidth:
    "How far the price can travel before the position falls out of range, in percent to the lower " +
    "and upper bound. A wider band goes out of range less often but spreads the same capital over " +
    "more price space, so it captures a smaller share of the fees on each swap.",
  capitalEfficiency:
    "How much deeper this position's liquidity is than the same capital spread across the whole price " +
    "curve. A 50x position earns fees like 50x the money would in a full-range pool — but only while " +
    "the price stays inside its range, which is the trade concentration asks you to make.",
  valueSplit:
    "The share of the position's USD value currently sitting in each token. It drifts as the price " +
    "moves through the range, tilting toward whichever token is getting cheaper; reaching 100%/0% " +
    "means the price has left the range entirely and the position has stopped earning.",
} as const;
