// Landing-page content shared between the rendered sections and JSON-LD structured data, so the
// FAQ markup and FAQPage schema never drift. Answers are plain text (no markup) for schema safety.

export type Faq = { q: string; a: string };

export const FAQ_ITEMS: Faq[] = [
  {
    q: "What is unisafe?",
    a: "unisafe is an NFT-owned vault (a “Manager”) that holds your stablecoins and earns auto-compounding fees by providing liquidity to stablecoin pools on Uniswap v4. Whoever holds the Manager NFT controls the funds.",
  },
  {
    q: "How does unisafe work?",
    a: "Create a Manager (minted as an NFT), fund it with stablecoins, deploy them to one or more Uniswap v4 stable pools in a single transaction, then collect or reinvest the fees and withdraw to any address at any time.",
  },
  {
    q: "Which stablecoins and chains are supported?",
    a: "Major stablecoins such as USDC, USDT and DAI, on Ethereum, Unichain, Arbitrum and Base.",
  },
  {
    q: "What are the fees?",
    a: "There is no deposit or withdrawal fee. A 10% protocol fee is taken only from the trading fees you earn; the remaining 90% stays in your Manager.",
  },
  {
    q: "Is unisafe safe and non-custodial?",
    a: "Yes. Each Manager is your own separate smart-contract wallet, deployed just for you, that is itself a singleton ERC-721 NFT — whoever holds that one NFT controls the wallet and is the only address that can move its funds. unisafe uses hookless Uniswap v4 pools only and never takes custody of your principal.",
  },
  {
    q: "How do I earn yield on stablecoins?",
    a: "Your stablecoins provide liquidity to stable pools and collect swap fees. You can reinvest those fees back into the position to compound, or claim them to the Manager balance.",
  },
  {
    q: "Can I delegate management to an operator?",
    a: "Yes. The owner can authorize operator addresses to allocate, reinvest and claim fees on the Manager’s behalf, without the ability to withdraw funds.",
  },
  {
    q: "What is a Manager NFT?",
    a: "Each Manager is a singleton NFT. Transferring the NFT transfers control of all the stablecoins and positions it holds.",
  },
];
