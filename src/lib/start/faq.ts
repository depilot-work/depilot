// Fixed answers the wizard gives to questions that are not one of its four (task_243). The interpreter
// returns only an id; the words are ours, so nothing a person types can come back as text on the page.

export const FAQ = {
  what_is_lp: {
    q: "What is providing liquidity?",
    a: "You put two tokens into a Uniswap pool so others can swap between them, and you earn a share of every swap's fee. Your tokens stay in a vault you own as an NFT.",
  },
  is_it_safe: {
    q: "Is it safe?",
    a: "The vault is non-custodial: only you can withdraw, to any address, any time. The risks are market ones — prices move, and a position can end up holding more of the token that fell. The contracts went through seven AI-assisted security reviews run with Anthropic's Claude models; the reports are published in the repository. No review removes all risk.",
  },
  what_is_il: {
    q: "What is impermanent loss?",
    a: "When prices move, a liquidity position rebalances between its two tokens, so it can be worth less than simply holding them. Fees are what make up for it.",
  },
  costs: {
    q: "What does it cost?",
    a: "Network gas for each transaction, and a protocol fee on earned fees only (shown before you create the vault). The Depilot Watcher is paid separately in USDC, priced on the vault page (2 USDC per 30 days today).",
  },
  what_is_agent: {
    q: "What is an AI agent here?",
    a: "An assistant like Claude or ChatGPT that, with Depilot's tools installed, can read your positions and — if you allow it as an operator — rebalance them. An operator can never withdraw, and you revoke it with one transaction.",
  },
  returns: {
    q: "How much will I earn?",
    a: "Nobody can promise a number. Each strategy shows its backtest and how its paper run is doing now; past results do not guarantee future ones.",
  },
  off_topic: {
    q: "Something else",
    a: "I can only help you pick a liquidity strategy here. For anything else, see the FAQ below on this page.",
  },
} as const;

export type FaqId = keyof typeof FAQ;
export const FAQ_IDS = Object.keys(FAQ) as FaqId[];
