// Landing-page content shared between the rendered sections and JSON-LD structured data, so the
// FAQ markup and FAQPage schema never drift. Answers are plain text (no markup) for schema safety.

export type Faq = { q: string; a: string };

export const FAQ_ITEMS: Faq[] = [
  {
    q: "What is unisafe?",
    a: "unisafe gives you a Manager: your own smart-contract wallet, which is itself an NFT, that holds your tokens and earns trading fees by providing liquidity on Uniswap v4. A Stable manager earns in stablecoin pools, and reinvest puts its fees back into the position in one transaction; a Volatile manager runs any other Uniswap v4 pair, such as ETH/USDC. Whoever holds the Manager NFT controls the funds.",
  },
  {
    q: "How does unisafe work?",
    a: "Create a Manager (minted as an NFT): choose its type — Stable for pegged pairs, Volatile for any other Uniswap v4 pair — and up to 32 pools for it. That set of pools is fixed once the Manager exists; another pool means another Manager. Fund it with tokens, deploy them into its pools in a single transaction, then claim or reinvest the fees and withdraw to any address at any time.",
  },
  {
    q: "Stable or Volatile — which manager should I pick?",
    a: "Pick Stable if you want to earn on pegged pairs like USDC/USDT with the least upkeep: you set one price range per pool when the Manager is created, it stays fixed, each pool holds one position, and reinvest puts the earned fees back into it in one transaction — you run it, or an operator you authorise does. Pick Volatile if you want to provide liquidity to any other Uniswap v4 pair — ETH/USDC, WBTC/USDC and so on: you choose the price range each time you allocate, you can hold several ranges in the same pool at once, recenter moves a position to a new range in a single transaction, and move shifts it into another of the Manager's pools. Volatile has no reinvest, so you compound by claiming fees and allocating them again. The trade-off is upkeep and risk: a volatile pair moves, so a position can drift out of its range and stop earning until you recenter, and holding both sides of a moving pair can end up worth less than simply holding the tokens — the app computes that impermanent loss for each position. The type is chosen when the Manager is created and cannot be changed afterwards, so if you want both, create one of each.",
  },
  {
    q: "What is a Volatile manager?",
    a: "A Volatile manager is the same NFT-owned contract wallet as a Stable one, configured for pairs that are not pegged to each other — any hookless Uniswap v4 pool, such as ETH/USDC or WBTC/USDC. Instead of one fixed range per pool, you choose the price range every time you allocate, and a pool can hold several positions at different ranges at the same time. When the price moves away, recenter rebuilds a position at a new range — remove, optional balancing swap, re-add — in one transaction; when another of the Manager's pools pays better, move frees the position and re-deploys it there, also in one transaction. There is no reinvest on Volatile: you claim the earned fees to the Manager balance and allocate them wherever you want them next. Volatile managers are available on Ethereum, Unichain, Arbitrum and Base.",
  },
  {
    q: "Which stablecoins and chains are supported?",
    a: "Major stablecoins such as USDC, USDT, DAI and USDe, on Ethereum, Unichain, Arbitrum and Base — which ones depends on the network: PYUSD and FRAX are on Ethereum only, Unichain has USDT0 instead of USDT. Volatile managers run on the same four networks and take any hookless Uniswap v4 pair, including ETH/USDC and WBTC/USDC.",
  },
  {
    q: "What are the fees?",
    a: "unisafe charges no deposit or withdrawal fee, and creating a Manager costs only network gas. A 10% protocol fee is taken only from the trading fees you earn, at the moment they are realised — claimed, reinvested, recentered, moved or withdrawn; the remaining 90% stays in your Manager. Swaps you make, such as converting to another token on the way out, pay the Uniswap pool's own swap fee.",
  },
  {
    q: "Is unisafe safe and non-custodial?",
    a: "Yes. Each Manager is your own separate smart-contract wallet, deployed just for you, that is itself a singleton ERC-721 NFT — whoever holds that one NFT controls the wallet and is the only address that can move funds out of it. Both Stable and Volatile managers use hookless Uniswap v4 pools only, and unisafe never takes custody of your principal.",
  },
  {
    q: "How do I earn yield on stablecoins?",
    a: "Your stablecoins provide liquidity to stable pools and collect swap fees. You — or an operator you authorise — can reinvest those fees back into the position to compound, or claim them to the Manager balance. Nothing compounds on its own.",
  },
  {
    q: "Plan and fact: what do the two numbers on a Manager mean?",
    a: "A Manager shows you two figures side by side, and they answer different questions. The plan — labelled “Pool APR · plan” — is what the pools your money sits in are paying right now: their recent trading fees divided by the value locked in them, projected out to a year, and averaged across your pools weighted by how much of your money is in each. It is what you look at before adding money. The fact — labelled “Earned” — is what this Manager has actually made and kept: the swap fees it has collected plus the ones still sitting in its positions, less the 10% protocol fee, in dollars, and the same amount expressed as a percentage a year against what you put in, over how long the money has been working. It is what you look at afterwards. They are not supposed to match, and a gap between them is information rather than a fault: a position sitting outside its price range earns nothing while the pool APR beside it stays positive, a position opened yesterday has barely had time to earn, and a tightly concentrated range can earn a multiple of the pool figure.",
  },
  {
    q: "How is the pool APR calculated?",
    a: "The app takes the pool’s trading fees over the last 24 hours, divides by the pool’s total value locked, and multiplies by 365. That is the same window on every network — printed as “· 24h” beside the figure — so two pools are always comparable. The numbers come from Uniswap’s own pool analytics. One day is responsive, which is the point of it, and jumpy for the same reason — a single large swap can move it several-fold — so where the pool’s daily history is available, the position card also charts its daily fees for the last two weeks: that chart is what says whether the headline is a trend or an accident. Neither is a promise about the future.",
  },
  {
    q: "How much have I actually earned?",
    a: "Look at “Earned” on the Manager, or on any single position. It counts the swap fees that position has produced — both what has already been collected into the Manager’s balance and what is still accruing inside the position — valued at today’s prices, with the 10% protocol fee already taken off, so the number is what stays with you rather than what the pool paid. That fee comes off when fees are realised, which is why it is subtracted from the uncollected part too: those fees will be skimmed the moment anything moves them, and showing them whole would make the figure drop every time an operator worked. Open a position in Advanced mode and the same figure is broken into its parts — unclaimed, collected, and the protocol fee — so you can see where it comes from. The percentage beside it annualizes the net amount against what you put in. Impermanent loss is deliberately not subtracted from it: it is a different thing, it moves with the price rather than with trading, and each position charts it separately as “fees vs impermanent loss” so you can read the two together instead of losing both inside one blended number. If the figure carries a “≥”, it is understated: the Manager was created before contract v2.1 (September 2026), whose recenter and reinvest realised the fees they found without recording the amount. Those fees are yours and they are in your positions — they are simply missing from the running total, and the more often an operator worked, the more is missing. Managers created since v2.1 record every realisation, so their figure carries no “≥”. The breakdown names that gap directly, as a “compounded” line with no amount against it, and the “fees vs impermanent loss” chart stops showing a net verdict on such a position: the same missing money is absent from the fee side and counted as a gain on the other, so any total of the two would be wrong twice over.",
  },
  {
    q: "What does the Manager NFT card show?",
    a: "Managers created from contract v2.2 (October 2026) draw a card with two figures: the liquidity in their open positions at the live pool price, and the fees not yet claimed, net of the 10% protocol fee. It shows no APR, and a token it cannot price is marked unpriced rather than guessed. Managers created earlier draw the previous card, with an approximate “~APR” of the fees not yet collected — it drops to almost nothing after every claim, reinvest or recenter; their owner can switch to the new card with one setPositionDescriptor transaction. For returns, read the site: the plan for what the pools pay, “Earned” for what you got.",
  },
  {
    q: "Can I delegate management to an operator?",
    a: "Yes. The owner can authorize operator addresses to work the Manager: allocate idle balance and claim fees on both types, reinvest on Stable, recenter and move liquidity between the Manager's pools on Volatile — one operation per transaction. An operator can never withdraw funds, change the price oracle or authorize another operator, and transferring the Manager NFT revokes every operator automatically.",
  },
  {
    q: "Can I use unisafe with an AI agent?",
    a: "Yes, and the cheapest way needs nothing installed: point your agent at https://unisafe.envelop.is/mcp and it can read your positions, the fees they have earned, who is authorised to operate a manager, and which of that manager's pools pays best. The same server lists a wallet's Managers, serves the Think Tank strategies and the Envelop Watcher, prepares unsigned transactions for the owner's wallet to sign (create, deposit, withdraw, authorize an operator), and can have a Manager created for you through Envelop's relayer for about $0.10 in USDC (on Base, Arbitrum and Unichain; you pay with your wallet's x402 signature). It holds no key and cannot sign anything itself. Second, the agent skill is documentation your agent loads: what a Manager is, how Stable differs from Volatile, what the fees are, and which steps need the owner's signature; it needs no keys either. Third, the local MCP server runs on your machine, holds a dedicated operator key and places the transactions once you authorise its address as an operator. In Claude Code the skill and the local server arrive together as a plugin; other agents install the skill with one npx skills add command; on claude.ai you upload the skill folder as a zip.",
  },
  {
    q: "What can an AI agent do with my Manager, and what can it not do?",
    a: "An agent authorized as an operator can only move liquidity around inside the Manager: allocate idle balance, recenter a position, move a position from one of the Manager's pools into another, claim fees and reinvest them. It cannot withdraw funds to any address, change the price oracle, or authorize another operator — those are restricted to the NFT holder by the contract itself, not by the agent's good behaviour. Every swap and every liquidity add the operator triggers is checked against the price oracle and rejected outright if it cannot be vouched for. Within the oracle's tolerance an operation can still cost a little slippage, and an operator can leave funds idle — authorize agents you trust to do the work, not to hold the money. The owner revokes an agent at any time with a single setOperator transaction, and transferring the NFT revokes every operator.",
  },
  {
    q: "What is a Manager NFT?",
    a: "Each Manager is a singleton NFT. Transferring the NFT transfers control of all the tokens and positions it holds, and revokes every operator the previous owner had authorized.",
  },
  {
    q: "Can I move liquidity to a better pool?",
    a: "On a Volatile manager, yes: move frees a position and re-deploys it in another of the Manager's pools in one transaction, instead of a withdraw and a new allocate. The destination must be one of the pools chosen when the Manager was created. On Managers created from contract v2.2 (October 2026) it need not share a token with the position — the move swaps through another of the Manager's pools; on older ones it must. The hosted MCP server's suggest_move says whether a move is worth its cost.",
  },
  {
    q: "What are the Envelop Think Tank strategies?",
    a: "The Envelop Think Tank publishes tested liquidity strategies on the strategies page: each shows its pair, network, backtest and how its live paper run is going — tested, not promised; past results do not guarantee future ones. The chat on the home page asks four questions — what you start with, how much risk you take, what you want, who runs it — and shows the strategies that fit, each with a button that creates a Manager for it.",
  },
  {
    q: "What is the Envelop Watcher?",
    a: "A service that follows a Manager's strategy for you and messages you in Telegram when the strategy calls for a step. If you run the Manager yourself, you sign each step in your wallet; if your own AI agent runs it, the Watcher checks what the agent does. Envelop holds no key either way. It is paid in USDC through x402; the price is shown before you subscribe (2 USDC per 30 days today).",
  },
];
