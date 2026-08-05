// Landing-page content shared between the rendered sections and JSON-LD structured data, so the
// FAQ markup and FAQPage schema never drift. Answers are plain text (no markup) for schema safety.

export type Faq = { q: string; a: string };

export const FAQ_ITEMS: Faq[] = [
  {
    q: "What is unisafe?",
    a: "unisafe is an NFT-owned vault (a “Manager”) that holds your tokens and earns fees by providing liquidity on Uniswap v4. A Stable manager holds stablecoins and earns auto-compounding fees in stablecoin pools; a Volatile manager runs any other Uniswap v4 pair, such as ETH/USDC. Whoever holds the Manager NFT controls the funds.",
  },
  {
    q: "How does unisafe work?",
    a: "Create a Manager (minted as an NFT) and choose its type — Stable for pegged pairs, Volatile for any other Uniswap v4 pair. Fund it with tokens, deploy them to up to eight pools in a single transaction, then collect or compound the fees and withdraw to any address at any time.",
  },
  {
    q: "Stable or Volatile — which manager should I pick?",
    a: "Pick Stable if you want to earn on pegged pairs like USDC/USDT with the least upkeep: you set one price range per pool when the Manager is created, it stays fixed, each pool holds one position, and reinvest compounds the earned fees for you. Pick Volatile if you want to provide liquidity to any other Uniswap v4 pair — ETH/USDC, WBTC/USDC and so on: you choose the price range each time you allocate, you can hold several ranges in the same pool at once, and recenter moves a position to a new range in a single transaction. Volatile has no reinvest, so you compound by claiming fees and allocating them again. The trade-off is upkeep and risk: a volatile pair moves, so a position can drift out of its range and stop earning until you recenter, and holding both sides of a moving pair can end up worth less than simply holding the tokens — the app computes that impermanent loss for each position. The type is chosen when the Manager is created and cannot be changed afterwards, so if you want both, create one of each.",
  },
  {
    q: "What is a Volatile manager?",
    a: "A Volatile manager is the same NFT-owned contract wallet as a Stable one, configured for pairs that are not pegged to each other — any hookless Uniswap v4 pool, such as ETH/USDC or WBTC/USDC. Instead of one fixed range per pool, you choose the price range every time you allocate, and a pool can hold several positions at different ranges at the same time. When the price moves away, recenter rebuilds a position at a new range — remove, optional balancing swap, re-add — in one transaction. There is no reinvest on Volatile: you claim the earned fees to the Manager balance and allocate them wherever you want them next. Volatile managers are available on Ethereum, Unichain, Arbitrum and Base.",
  },
  {
    q: "Which stablecoins and chains are supported?",
    a: "Major stablecoins such as USDC, USDT and DAI, on Ethereum, Unichain, Arbitrum and Base. Volatile managers run on the same four networks and take any hookless Uniswap v4 pair, including ETH/USDC and WBTC/USDC.",
  },
  {
    q: "What are the fees?",
    a: "There is no deposit or withdrawal fee. A 10% protocol fee is taken only from the trading fees you earn; the remaining 90% stays in your Manager.",
  },
  {
    q: "Is unisafe safe and non-custodial?",
    a: "Yes. Each Manager is your own separate smart-contract wallet, deployed just for you, that is itself a singleton ERC-721 NFT — whoever holds that one NFT controls the wallet and is the only address that can move its funds. Both Stable and Volatile managers use hookless Uniswap v4 pools only, and unisafe never takes custody of your principal.",
  },
  {
    q: "How do I earn yield on stablecoins?",
    a: "Your stablecoins provide liquidity to stable pools and collect swap fees. You can reinvest those fees back into the position to compound, or claim them to the Manager balance.",
  },
  {
    q: "How is the APR on the Manager NFT calculated?",
    a: "The APR shown inside the Manager NFT image is estimated on-chain from your positions’ uncollected trading fees. For each open position it takes the fees earned so far, annualizes them over how long that position has been open (fees times 365 days, divided by the position’s age), adds this up across all positions, and divides by the current principal value of those positions, counting every stablecoin as one dollar. It is an estimate that projects recent fee earnings out to a full year, so a freshly opened position can read an unusually high or volatile number until it matures. This on-chain figure is computed differently from the pool APR shown elsewhere in the app, which uses the pool’s trailing daily fees divided by its total value locked, so the two will not usually match.",
  },
  {
    q: "Can I delegate management to an operator?",
    a: "Yes. The owner can authorize operator addresses to allocate, recenter, reinvest and claim fees on the Manager’s behalf. An operator can never withdraw funds, change the price oracle or authorize another operator.",
  },
  {
    q: "Can I use unisafe with an AI agent?",
    a: "Yes. unisafe ships an agent skill and an MCP (Model Context Protocol) server for clients such as Claude Code and Codex. The skill alone needs no keys and no configuration — install it and the agent can explain what a Manager is, how Stable differs from Volatile, what the fees are, and which steps you have to do yourself in the browser. Adding the MCP server lets the agent also place transactions as an authorized operator; it runs locally, so your operator key never leaves your machine. In Claude Code both arrive together as a plugin (add the unisafe marketplace, then install it, and updates come automatically); other agents install the skill with a single npx skills add command; on claude.ai you upload the skill folder as a zip.",
  },
  {
    q: "What can an AI agent do with my Manager, and what can it not do?",
    a: "An agent authorized as an operator can only move liquidity around inside the Manager: allocate idle balance, recenter a position, claim fees and reinvest them. It cannot withdraw funds to any address, change the price oracle, or authorize another operator — those are restricted to the NFT holder by the contract itself, not by the agent's good behaviour. Any swap the operator triggers must be vouched for by the price oracle and is rejected outright if it cannot be, and the owner revokes the agent at any time with a single setOperator transaction.",
  },
  {
    q: "What is a Manager NFT?",
    a: "Each Manager is a singleton NFT. Transferring the NFT transfers control of all the tokens and positions it holds.",
  },
];
