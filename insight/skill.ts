import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SKILL_FILES,
  SKILL_NAME,
  SKILL_TITLES,
  findSkillDir,
  legacySkillFile,
  readSkillFileFrom,
  skillVersionOf,
} from "../mcp/skillres.js";

/**
 * The agent skill, served by THIS server too — under its own scheme, from the same files.
 *
 * The local server already serves the skill as MCP resources, so a client that has only the tools is
 * still told the rules. Until this file the hosted server did not, and the client it exists for — a
 * phone, claude.ai, anything that cannot launch a process — is exactly the client that has nothing else:
 * no plugin, no installed skill, no local server to fetch it from. It saw one `instructions` line and
 * four tool descriptions, and could answer "what has this position earned" without being able to say
 * what a manager is, which fee number people actually ask about, or which steps only the owner can take
 * in the browser.
 *
 * One skill, two servers. The files are `mcp/plugin/skills/depilot/` and nothing here is a copy:
 * the image carries that directory next to the bundle, a source checkout reaches it through the
 * repository, and `check:skill` fails if this server's wiring drifts from the local one's.
 */

export { SKILL_FILES, SKILL_NAME, SKILL_TITLES, legacySkillFile };
export const SCHEME = "depilot://skill/";
// The scheme before the rebrand (task_322), still answered; see mcp/skillres.ts.
export const LEGACY_SCHEME = "envelop-lp-insight://skill/";

const here = dirname(fileURLToPath(import.meta.url));
export const skillDir: string | null = findSkillDir([
  join(here, "skill"), // the image: Dockerfile copies the skill directory next to server.mjs
  join(here, "..", "mcp", "plugin", "skills", SKILL_NAME), // source: insight/server.ts under tsx
  join(here, "..", "..", "mcp", "plugin", "skills", SKILL_NAME), // source bundle: insight/dist/server.mjs
]);

export function readSkillFile(rel: string): string {
  if (!skillDir) throw new Error(`skill files not found next to ${here}`);
  return readSkillFileFrom(skillDir, rel);
}

/**
 * What an agent is told at connect time. It is the only pointer to the resources above, and for a client
 * with nothing else it is also the only place that says what this server is NOT: the boundary matters
 * more here than on the local server, because an agent that meets only this one has no other way to
 * learn that signing exists, or where.
 */
export function instructions(serverVersion: string, opts: { directory?: boolean } = {}): string {
  if (opts.directory) return directoryInstructions(serverVersion);
  const v = skillVersionOf(skillDir);
  const middle = fullMiddle();
  return (
    `depilot ${serverVersion} — the hosted entry point for Depilot Uniswap v4 LP managers. ` +
    `Holds no keys and cannot sign: what signs operator actions is the user's own local \`depilot-operator\` server (formerly envelop-mcp-lp).\n\n` +
    `Reads: which managers a wallet owns (list_managers), what a position has earned since it opened ` +
    `(get_position_history), a manager's operators (list_operators), which of its pools pays best and whether moving ` +
    `is worth it (rank_pools, suggest_move), the best-paying pools of a chain with no manager needed (top_pools), prices and gas (get_prices), Think Tank strategies (list_strategies, ` +
    `get_strategy).\n\n` +
    middle +
    `Every history answer carries \`source\` and \`indexed_to_block\` — an answer from the index that is behind the ` +
    `block you care about is not an answer about that block.\n\n` +
    `The product explanation, the two fee numbers, the roles and the deep links live in the ` +
    `\`${SKILL_NAME}\` skill${v ? ` (version ${v})` : ""}. If a copy is already loaded in your context, use ` +
    `that copy. If not, fetch the entry point from \`${SCHEME}SKILL.md\` over MCP resources before ` +
    `answering about the product. When SKILL.md mentions a reference path such as \`references/product.md\`, ` +
    `resolve it as \`${SCHEME}\` plus that path over MCP resources.`
  );
}

/**
 * The read-only directory listing (/mcp/directory, task_284/285): a description of the server and its limits,
 * nothing else. The directories' review asks that server text carry no instructions about model behaviour,
 * other tools or external instruction sources, so this names no tool outside the listing, sends the agent to
 * no resource and asks nothing of it. The skill files stay available as resources; they are just not pushed.
 */
function directoryInstructions(serverVersion: string): string {
  return (
    `depilot ${serverVersion} (directory listing) — read-only data about Depilot Uniswap v4 LP ` +
    `managers: NFT-owned smart wallets that hold an owner's liquidity positions on Ethereum, Base, Arbitrum and ` +
    `Unichain.\n\n` +
    `Reads: the managers a wallet owns, a manager's operators, position history and collected fees, and Think ` +
    `Tank strategies.\n\n` +
    `Limits: read-only. This server holds no keys, signs nothing, builds no transactions and takes no payments. ` +
    `Changes to a manager are made by its owner in the app at https://app.depilot.work. History results carry ` +
    `\`source\` and \`indexed_to_block\`. Product documentation: https://depilot.work/agents#directory.`
  );
}

// The paragraphs between the reads and the history note: the full server (/mcp) describes the owner's
// unsigned transactions, the Watcher, relayed creation and the cloud executor.
function fullMiddle(): string {
  return (
    `For a manager's OWNER (the wallet holding ownerOf(1)), unsigned: prepare_create_manager, prepare_deposit, ` +
    `prepare_withdraw (idle funds), prepare_set_operator — each an unsigned transaction {chainId, to, data, value} ` +
    `with an eth_call simulation from the sender, who signs and sends it with their own wallet (a create may come from anyone; the NFT goes to the named owner). The Watcher ` +
    `(watch_terms, watch_strategy, watch_status; watch_prepare → owner signs EIP-712 → watch_subscribe / ` +
    `watch_cancel / watch_bind) follows a manager against a strategy; a paid Watch takes x402 in ` +
    `_meta["x402/payment"] or, for clients without it, plain HTTP 402 at the payUrl the error returns.\n\n` +
    `A manager without gas of your own, on Base, Arbitrum or Unichain: quote_create_manager (free; the price — the gas cost with headroom, plus 50 %, ` +
    `at least $0.10 in USDC — the owner it goes to, expiry ≈2 min) → create_manager(quoteId), paid by x402 the same two ways; ` +
    `then get_operation(quoteId). the Depilot relayer, a separate service with its own key, sends that one transaction; this ` +
    `server passes it the quote and the payment. relayer_status shows its address, balance and capacity per chain.\n\n` +
    `Operator actions (allocate, recenter, move, claim, reinvest) are never called from here. Two ways to have them done: ` +
    `the local \`depilot-operator\` server (it holds the user's own operator key), or Depilot's CLOUD EXECUTOR — for anyone who ` +
    `cannot run a local server: the relayer runs the manager on a strategy as its operator, paid from prepaid credit. ` +
    `executor_terms → prepare_set_operator(relayer address, owner signs) → executor_prepare → the owner signs the Mandate → ` +
    `executor_subscribe → executor_topup (x402, same two ways) → executor_status; executor_cancel stops it. It can never withdraw. The owner can always act in the app at https://app.depilot.work. ` +
    `A suggestion from here is numbers, never operator calldata.\n\n`
  );
}

