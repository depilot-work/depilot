# What unisafe managers are, and the life of one

Read this when the human is meeting the product for the first time, when they ask what any of these
words mean, or when the thing they want is something **only they can do in the browser**. The app is
https://unisafe.envelop.is.

## The one-paragraph version

A **Manager** is a smart-contract wallet deployed just for its owner, which is itself a singleton ERC-721
— one NFT, token id 1. Whoever holds that NFT controls the wallet: every token sitting on it and every
open Uniswap v4 position. (The marketing speaks of stablecoins because that is the Stable product; a
Volatile manager holds whatever its pools trade — ETH, WBTC, USDC.) It is non-custodial in the strict sense: no admin, no shared vault, no
one else who can move the funds. It holds an allow-list of hookless Uniswap v4 pools, provides liquidity
to them, and earns trading fees. A 10% protocol fee is taken **only from the fees earned** — there is no
deposit or withdrawal fee, and creating a manager costs nothing but gas.

## Two products, chosen at creation and never changed

The kind is on-chain (`ORACLE_TYPE()`: `3000` = Stable, `3001` = Volatile), not a naming convention —
`get_manager_config` reports it as `oracleType`.

| | **Stable** | **Volatile** |
|---|---|---|
| For | Pegged pairs (USDC/USDT…) | Any v4 pair (ETH/USDC…) |
| Range | One fixed range per pool, set when the manager is created | Chosen per allocation; several ranges per pool are fine |
| Positions | One per pool | Salt = `keccak256(poolId, tickLower, tickUpper)` — same range tops up, a different range opens a new position |
| Compounding | `reinvest` | none — compound by allocating the claimed fees |
| Repositioning | none — the range is frozen | `recenter` |
| Feel | Lower-touch, steady fees | More control, more active |

A Stable manager whose price has left its fixed range simply can't allocate to that pool until the price
comes back. That is by design, not a fault — and it is the single biggest reason to reach for Volatile.

## The life of a manager

Ownership is the dividing line: **owner** does everything, an **operator** (which is what this server
is) may only move liquidity around inside the manager. Steps marked *browser* cannot be done through any
tool here — hand the human the link.

| Step | Where | What happens | Who may |
|---|---|---|---|
| **Create** | *browser* — `/app` → **Create**; deep links `/app?create=stable` and `/app?create=volatile` open it on that product | Picks type, name, chain and up to **8 pools**; the factory deploys a clone at a predicted address and mints the NFT to the owner. Cost: gas only | anyone (the NFT goes to the chosen owner) |
| **Fund** | *browser* — `/manager/<chainId>/<address>/deposit` | A plain ERC-20 `transfer` onto the manager. No approval step; the balance sits **idle** until allocated | anyone can send funds in |
| **Allocate** | `/manager/<chainId>/<address>/allocate`, or `propose_allocate` here | Turns idle balance into positions — one **leg** per pool, all in a single transaction. A leg may pre-swap one side into the other so a single token can fund both | owner **or operator** |
| **Monitor** | `/manager/<chainId>/<address>`, or `list_positions` | Total value managed, how many positions are in range, the pool APR (plan) beside fees actually earned (fact), per-position **uncollected** fees, and on demand the impermanent loss versus having simply held | anyone (it is public chain data) |
| **Review earnings** | position card → *Load history*, or `insight/get_position_history` on the hosted server | What a position opened with and what it has earned **since**, plus the timeline of collects/reinvests/recenters. The only source of realised fees — uncollected fees are reset by every collect | anyone (it is public chain data) |
| **Collect / compound** | position card → Collect fees, or `propose_claim_fees` / `propose_reinvest` | `claimFees` moves earned fees to idle; `reinvest` (Stable) puts ~90% of them straight back into the same position | owner **or operator** |
| **Recenter** | position card → Recenter, or `propose_recenter` | Volatile only: remove → optional balancing swap → re-add at a new range, in one transaction | owner **or operator** |
| **Move** | `propose_move` (and `insight/rank_pools` / `insight/suggest_move` on the hosted server to decide) | Volatile only: free a position and re-deploy it in **another of the manager's pools**, in one transaction — instead of withdraw-then-allocate. Only into a pool the manager was created with, and only one that shares a currency with the position — the move is funded by what the position frees. Share just one and only that side re-deploys; the other waits idle on the manager | owner **or operator** |
| **Withdraw** | *browser* — `/manager/<chainId>/<address>/withdraw` | Idle goes out directly; positions are unwound and the other side swapped into the token they choose. To any address | **owner only** |
| **Hand over / retire** | *browser* — `/manager/<chainId>/<address>/operators`, Advanced mode, Danger zone | Transferring the NFT transfers the funds and the positions with it, and clears the operators. "Burn" is a transfer to the dead address and is only allowed once the manager is completely empty | **owner only** |

## Roles

- **Owner** — holds the NFT. Withdraws, sets operators, wires the price oracle, sets the NFT artwork
  descriptor, transfers or retires the manager. Everything an operator can do, they can do too.
- **Operator** — addresses the owner authorizes with `setOperator(addr, true)` from
  `/manager/<chainId>/<address>/operators`. May `allocate` / `allocateFrom` / `reinvest` / `claimFees` /
  `recenter` / `moveLiquidity`. May **not** withdraw funds, add operators, change the oracle, or move the NFT. One owner
  transaction revokes them. **This server is an operator** — that is the whole trust model, and it is
  why letting an agent drive is a bounded risk rather than an act of faith.
- **Treasury** — the protocol address that receives the 10% cut of earned fees. Fixed in the
  implementation; nobody sets it per manager.

## The price oracle (why an operator's swap can be refused)

Operator swaps are fail-closed. An operator's swap inside `allocate`, `recenter` or `moveLiquidity` is rejected unless the
manager's oracle vouches for the price; the **owner's** own swaps bypass it. So a Volatile manager
intended for operator use needs the owner to wire an oracle (`setPriceOracle`, on the Operators page)
and the protocol to have a fresh feed for **both** currencies of the pair. Without that, the operator
cannot swap at all. Triage for the three refusals is in [errors.md](errors.md).

## Money, and the plan-versus-fact pair

- No deposit fee, no withdrawal fee. Creating a manager costs gas only.
- **10%** of *earned trading fees* goes to the protocol treasury at claim or reinvest time; the other 90%
  stays in the manager. The live number is the manager's `protocolFeeBps` — quote that, not this line, if
  they ask about their specific manager.
- The app shows **two** figures per manager, and they answer different questions. Say which one you mean:
  1. **Pool APR · plan** — the pools' fees over the last complete day, over their TVL, annualized,
     weighted across the manager's pools by the money in each. The window (`· 24h`) is the same on every
     network, and where the network has daily history a `14d avg` sits beside it — one day is responsive
     and jumpy, the fortnight says whether it is a trend. It describes the pools, not the user's positions.
  2. **Earned · fact** — fees this manager actually made **and kept**: already collected plus still
     accruing, **less the protocol fee**, in dollars, and the same amount annualized against what was
     put in. This is the answer to "how am I doing"; the plan is the answer to "what can I expect".
     The cut is subtracted from the uncollected part too — it is taken the moment anything realises
     those fees, so counting them whole would make the figure fall every time an operator worked. On a
     position card in Advanced mode the figure is broken out: unclaimed, collected, and the fee.
  A gap between them is information, not a fault: a position out of range earns nothing while the pool
  APR stays positive, and a position opened yesterday has barely earned.
- **`Earned` prefixed with `≥` is understated.** `recenter` and `reinvest` realise accrued fees before
  moving liquidity but emit only the new range or the added liquidity — never the fee amount — so those
  fees never reach the running total. The money is not lost, the accounting is. The breakdown shows the
  gap as a `compounded` line with no amount, and the `fees vs impermanent loss` chart drops its net
  verdict on such a position: the same missing money is absent from the fee side and counted as a gain
  on the divergence side, so the two cannot be netted. Fixed on-chain for managers deployed after the
  fix; until then say "at least", never quote it as exact.
- **The `~APR` drawn inside the NFT artwork is a third number and stays as it is.** It is computed
  on-chain from *uncollected* fees only, annualized over each position's age and divided by principal, so
  it collapses right after any claim, reinvest or recenter and climbs back afterwards. It values a
  volatile leg at the live pool price against its stablecoin pair, falling back to one-dollar-per-token
  only for pairs with no stablecoin leg. Point users at the site figures instead.

## What a newcomer runs into

- **Chains**: Ethereum, Unichain, Arbitrum One and Base in production, plus Unichain Sepolia for testing.
  Funds must already be on the manager's chain — nothing here bridges.
- **The pool list is frozen at creation** (max 8, hookless only). There is no add-a-pool flow; a manager
  that needs another pool is a new manager.
- **A Stable manager's range is frozen too** — see above.
- **Tokens sent that belong to no configured pool** are not lost: they show up as recoverable idle and go
  out directly on withdrawal.
- **On testnets there is no pool discovery**, so pools have to be entered manually at creation.
- **Retiring a manager requires it to be empty**, and the NFT can never be sent to the zero address.
- **Lite vs Advanced mode** in the app changes only how much is shown — never what is called. The danger
  zone, raw ticks and per-position withdrawal sources exist only in Advanced.

## Handing over to the browser

Deep links, with `<chainId>` and `<address>` from `get_status` / the manager page:

```
https://unisafe.envelop.is/app                                          all managers this wallet owns
https://unisafe.envelop.is/manager/<chainId>/<address>                  the manager itself
https://unisafe.envelop.is/manager/<chainId>/<address>/deposit          fund it
https://unisafe.envelop.is/manager/<chainId>/<address>/allocate         allocate by hand
https://unisafe.envelop.is/manager/<chainId>/<address>/withdraw         withdraw (owner only)
https://unisafe.envelop.is/manager/<chainId>/<address>/operators        operators, oracle, danger zone
```

Say plainly which of the two of you does the next step. "I can allocate that once you've authorized this
operator address on the Operators page" is the shape of a good answer; quietly failing at something only
the owner can do is not.
