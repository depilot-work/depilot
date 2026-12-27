import { FAQ_ITEMS } from "@/content/landing";
import { FAQ } from "@/lib/start/faq";
import skill from "@/content/skillCorpus.generated.json";
import { MCP_HTTP_URL, SKILL_INSTALL } from "@config/app";

// What the Hero chat answers from (task_255): the landing FAQ, the product part of the Envelop skill and a
// few site facts — about 25 KB, all of it in the system prompt on every call. Decision by stack-advisor
// 2026-11-14: a corpus this small goes in whole (Anthropic's own guidance below 200k tokens); a keyword or
// vector search would only add misses. Order and text are fixed, so the prompt prefix is byte-identical
// between calls and the vendor's prefix cache hits (Kimi caches automatically; Anthropic via cache_control).
//
// Every section has an id the model cites and a URL the SERVER attaches: the model never writes a link.

export type Section = { id: string; title: string; url: string; text: string };

const faq: Section[] = FAQ_ITEMS.map((f, i) => ({ id: `faq_${i + 1}`, title: f.q, url: "/#faq", text: f.a }));

const site: Section[] = [
  {
    id: "site_strategies",
    title: "Think Tank strategies and the strategy picker",
    url: "/strategies",
    text:
      "The Depilot Think Tank publishes tested liquidity strategies on /strategies: each shows its pair, network, backtest and how its live paper run is going. Tested, not promised — past results do not guarantee future ones. " +
      "The strategy picker on the home page asks four questions (who runs it, risk, goal, which asset you hold) and shows the strategies that fit, each with a button to create a vault for it.",
  },
  {
    id: "site_watcher",
    title: "The Depilot Watcher",
    url: "/strategies",
    text: `${FAQ.costs.a} The Watcher follows a vault's strategy and messages you in Telegram when it calls for a step; you sign each step yourself, or your own agent does and the Watcher checks it.`,
  },
  {
    id: "site_agents",
    title: "Using Depilot from your own AI agent",
    url: "/agents",
    text:
      `Three ways in. 1) Give any MCP client the hosted read server ${MCP_HTTP_URL}: no install, no keys; it reads positions, earned fees, operators and which pool pays best, and cannot sign. ` +
      `2) Install the skill, the manual for agents: ${SKILL_INSTALL}. 3) The local operator server (depilot-operator) holds an operator key on your own machine and can allocate, recenter, move, claim and reinvest — never withdraw, never add operators, never change the oracle; one owner transaction revokes it. Setup on /agents.`,
  },
  {
    id: "site_start",
    title: "Getting started",
    url: "/app",
    text:
      "Open /app and connect a wallet on Ethereum, Unichain, Arbitrum or Base. Create a Manager (Stable or Volatile), send tokens to it, then allocate them to its pools. Withdraw to any address at any time; only the owner can. " +
      "Depilot never asks for a seed phrase or a private key — anyone who does is not Depilot.",
  },
];

export const CORPUS: Section[] = [...faq, ...(skill as Section[]), ...site];
export const SOURCE_IDS = CORPUS.map((s) => s.id) as [string, ...string[]];
const BY_ID = new Map(CORPUS.map((s) => [s.id, s]));
export const sectionById = (id: string): Section | undefined => BY_ID.get(id);

/** The corpus as the model reads it: one <doc> per section, stable text, nothing dynamic. */
export const CORPUS_TEXT = CORPUS.map((s) => `<doc id="${s.id}" title="${s.title.replace(/"/g, "'")}">\n${s.text}\n</doc>`).join("\n");
