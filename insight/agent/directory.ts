import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

// The read-only variant of this server for the Anthropic and OpenAI directories (task_284, task_285), served
// at /mcp/directory. The full server stays at /mcp and in the MCP Registry, and nothing here changes it:
// every override below is applied only through forDirectory().
//
// Why a separate face and not just a shorter list. Both directories refuse tools that move money or sell a
// service (Anthropic: no money or crypto transfers; OpenAI §5.2b.6, §5.1), and Anthropic's review also asks
// that tool descriptions carry no instructions about other tools or about model behaviour. The full
// server's descriptions are written for agents that chain tools ("then executor_subscribe", "use
// quote_create_manager instead") — useful there, and existing agents rely on them, so they stay. Here each
// kept tool gets a neutral description of what it does, and `next` hints that point at tools this listing
// does not have are dropped from answers.

/** The only tools /mcp/directory registers: reads, and prepare_* that return an unsigned transaction. */
export const DIRECTORY_TOOLS: ReadonlySet<string> = new Set([
  "list_managers",
  "list_operators",
  "get_position_history",
  "rank_pools",
  "suggest_move",
  "get_prices",
  "list_strategies",
  "get_strategy",
  "prepare_create_manager",
  "prepare_deposit",
  "prepare_withdraw",
  "prepare_set_operator",
]);

const unsigned =
  "Returns {chainId, to, data, value} with `simulation` (an eth_call of exactly that transaction from `from`: ok, or the " +
  "revert decoded by name), `warnings` and `next`. This server signs and sends nothing; the sender signs and sends the " +
  "transaction from their own wallet.";

type Face = { title: string; description: string; params?: Record<string, string> };

const CHAIN_PREPARE = "EVM chain id: 8453 Base, 42161 Arbitrum, 130 Unichain, 1 Ethereum";

/** Title and description per kept tool; `params` replaces argument descriptions that name other servers. */
export const DIRECTORY_FACES: Readonly<Record<string, Face>> = {
  list_managers: {
    title: "List the LP managers a wallet owns",
    description:
      "Lists every unisafe LP manager (Stable and Volatile) a wallet owns on the chains the Envelop index covers, with an " +
      "app link for each. Other Envelop wNFTs held by the wallet are left out. An empty list means the wallet owns none; " +
      "an index failure is returned as an error rather than an empty list.",
  },
  list_operators: {
    title: "List a manager's operators",
    description:
      "Lists the addresses currently allowed to rebalance a manager's positions. The contract never lets an operator " +
      "withdraw funds. On the log-scan path the result may be marked `partial`, meaning a revoked operator could still " +
      "appear; results served from the index are never partial.",
  },
  get_position_history: {
    title: "Read a manager's position history",
    description:
      "Returns every position of a manager, or one position by salt: when it opened, its pool, the fees collected since it " +
      "opened (uncollected fees are not included) and its events. Data comes from the Envelop index, then the Envelop " +
      "history API, then a log scan; the result names the source and how current it is.",
  },
  rank_pools: {
    title: "Rank a manager's pools by fee APR",
    description:
      "Ranks the pools a manager is configured with by fee APR over the last 24 hours, highest first. The figure comes " +
      "from Uniswap's interface data service, or from the Uniswap v4 subgraph's last complete day for a pool that service " +
      "does not list (`aprSource`). Only the manager's own pools are ranked: a manager's pool set is fixed when it is " +
      "created. Pools without a score are listed separately with the reason. `gatewayStale` and `gatewayDataAt` show when " +
      "the figures are older than expected.",
  },
  suggest_move: {
    title: "Suggest moving a position to a pool with a higher fee APR",
    description:
      "Compares a position's current pool with the other pools in its manager's set and, when the APR gap exceeds " +
      "`minGainPct`, returns the figures for a move: destination pool, ticks and liquidity. For a v2.2 manager a pool that " +
      "shares no currency with the position is included only when another pool of the manager can bridge to it; the " +
      "result names that bridge. The result is figures only — no calldata and no transaction. The full ranking and its " +
      "caveats are included with every result.",
  },
  get_prices: {
    title: "Token USD prices and gas cost on a chain",
    description:
      "Returns USD token prices on a chain (from Uniswap's interface data service; the native token is priced as the " +
      "chain's WETH), the current gas price and the typical USD gas cost of each manager operation (recenter, move, " +
      "allocate, reinvest, claim). `tokens` narrows the list and reports tokens that could not be priced; `derived` marks " +
      "stablecoins priced from a stablecoin they are pooled with; `stale` marks a cached copy served while a refresh " +
      "fails; `gatewayStale` means the source data is over 3 hours old.",
  },
  list_strategies: {
    title: "List Think Tank strategies",
    description:
      "Lists the strategies released by the Envelop Think Tank (the shelf shown on unisafe's landing page and " +
      "/strategies): id, title, chain, product (stable or volatile), pools, the paper run's live figures and the " +
      "backtest, and `blocked` — null when a strategy can be started now, otherwise the reason. `fresh` gives the " +
      "shelf's age.",
  },
  get_strategy: {
    title: "Read one Think Tank strategy",
    description:
      "Returns one Think Tank strategy by id (think-tank/<slug>) or slug: the shelf entry, its playbook and `actions`, its " +
      "rules (strategy.json and STRATEGY.md) — included only when they match the sha256 published on the shelf, " +
      "otherwise `rules.ok: false` with the reason — and its manager template (the pools a manager for it is created " +
      "with).",
  },
  prepare_create_manager: {
    title: "Build an unsigned transaction that creates a manager",
    description:
      "Builds an unsigned call to LPManagerFactory.createManagerNondeterministic on Base, Arbitrum, Unichain or Ethereum. " +
      unsigned +
      " Whoever sends it covers the gas, and the manager NFT goes to `owner`. The configuration comes either from " +
      "`strategy` (a Think Tank id whose template fixes product and pools) or from `product` + `pools`. The pool set is " +
      "fixed for the manager's lifetime and the chain's price oracle is wired in. The new manager's address is the " +
      "`proxy` field of the factory's EnvelopV2Deployment event in the receipt.",
    params: { chainId: CHAIN_PREPARE },
  },
  prepare_deposit: {
    title: "Build an unsigned deposit into a manager",
    description:
      "Builds an unsigned deposit of a token into a manager: a plain ERC-20 `transfer` (or a native-coin send) to the " +
      "manager, so no approval is involved. " +
      unsigned +
      " Amounts are raw base units. Deposited funds arrive idle and are placed into positions afterwards by the owner or " +
      "an operator.",
    params: { chainId: CHAIN_PREPARE },
  },
  prepare_withdraw: {
    title: "Build an unsigned withdrawal of idle funds",
    description:
      "Builds an unsigned owner-only transaction that moves idle balances (funds not in a position) out of a manager to " +
      "`recipient`, one row per token, through the manager's owner function `executeEncodedTxBatch`. " +
      unsigned +
      " Liquidity inside positions is withdrawn on the app's Withdraw page.",
    params: { chainId: CHAIN_PREPARE },
  },
  prepare_set_operator: {
    title: "Build an unsigned transaction that allows or revokes an operator",
    description:
      "Builds an unsigned owner-only transaction that allows or revokes an operator on a manager. " +
      unsigned +
      " An operator may rebalance inside the manager's pools (allocate, recenter, move, claim, reinvest); the contract " +
      "never lets it withdraw.",
    params: { chainId: CHAIN_PREPARE, operator: "The operator address to allow or revoke" },
  },
};

type ToolConfig = {
  title?: string;
  description?: string;
  inputSchema?: Record<string, { describe?: (d: string) => unknown }>;
  annotations?: Record<string, unknown>;
};
type Content = { type: string; text?: string };
type Result = { content?: Content[]; structuredContent?: unknown; [k: string]: unknown };

/**
 * Drops `next` hints that name a tool this listing does not register, or that send the agent to a paid or
 * local service. A hint that names only kept tools stays; so does one with no tool name at all.
 */
export function directoryNext(next: unknown[], allTools: ReadonlySet<string>): unknown[] {
  const outside = (text: string) => {
    for (const name of allTools) {
      if (!DIRECTORY_TOOLS.has(name) && new RegExp(`\\b${name}\\b`).test(text)) return true;
    }
    return /\b(npx|x402|USDC|relayer|executor|Watcher|watch_\w+|propose_\w+|envelop-mcp-lp)\b/i.test(text);
  };
  const out: unknown[] = [];
  for (const item of next) {
    if (typeof item !== "string") {
      if (!outside(JSON.stringify(item))) out.push(item);
      continue;
    }
    // Sentence by sentence: "Sign it with your own wallet. No relayer is involved yet." keeps its first half.
    const kept = item.split(/(?<=[.;])\s+/).filter((s) => !outside(s)).join(" ");
    if (kept.trim()) out.push(kept);
  }
  return out;
}

function scrub(value: unknown, allTools: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((v) => scrub(v, allTools));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = k === "next" && Array.isArray(v) ? directoryNext(v, allTools) : scrub(v, allTools);
    }
    return out;
  }
  return value;
}

function scrubResult(res: Result, allTools: ReadonlySet<string>): Result {
  const content = res.content?.map((c) => {
    if (c.type !== "text" || typeof c.text !== "string") return c;
    try {
      return { ...c, text: JSON.stringify(scrub(JSON.parse(c.text), allTools), null, 2) };
    } catch {
      return c; // not JSON: an error message, left as it is
    }
  });
  const out: Result = { ...res, content };
  if (res.structuredContent !== undefined) out.structuredContent = scrub(res.structuredContent, allTools);
  return out;
}

/**
 * Applied before any tool is registered. A tool outside DIRECTORY_TOOLS is neither listed nor callable (the
 * SDK answers a call as an unknown tool). A kept tool is registered with its directory face — title (also as
 * annotations.title), description, argument descriptions — and a handler whose answers lose `next` hints
 * pointing outside this listing. Handlers and schemas are otherwise the full server's own.
 */
export function forDirectory(server: McpServer): McpServer {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  const allTools = new Set<string>();
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (...args: unknown[]) => {
    const [name, config, handler] = args as [string, ToolConfig, (...a: unknown[]) => Promise<Result> | Result];
    allTools.add(name);
    if (!DIRECTORY_TOOLS.has(name)) return undefined;
    const face = DIRECTORY_FACES[name];
    const inputSchema = config.inputSchema ? { ...config.inputSchema } : undefined;
    if (inputSchema && face?.params) {
      for (const [k, d] of Object.entries(face.params)) {
        const field = inputSchema[k];
        if (field?.describe) inputSchema[k] = field.describe(d) as (typeof inputSchema)[string];
      }
    }
    const title = face?.title ?? config.title;
    const next: ToolConfig = {
      ...config,
      title,
      description: face?.description ?? config.description,
      ...(inputSchema ? { inputSchema } : {}),
      annotations: { ...(config.annotations ?? {}), title },
    };
    const wrapped = async (...a: unknown[]) => scrubResult(await handler(...a), allTools);
    return register(name, next, wrapped);
  };
  return server;
}
