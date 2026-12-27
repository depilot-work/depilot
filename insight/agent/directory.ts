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

/**
 * The only tools /mcp/directory registers: reads of data, nothing that builds a transaction or a signing
 * request (the Anthropic directory refuses unsigned transactions too: prepare_* left on 2026-12-08). Every
 * one answers from Envelop's own sources — the index and history API, on-chain reads through our RPC, the
 * Think Tank shelf — so the listing can state that it calls first-party APIs only. rank_pools, suggest_move
 * and get_prices are left out: their APRs and prices come from Uniswap's interface data service (task_285).
 */
export const DIRECTORY_TOOLS: ReadonlySet<string> = new Set([
  "list_managers",
  "list_operators",
  "get_position_history",
  "list_strategies",
  "get_strategy",
]);

type Face = { title: string; description: string; params?: Record<string, string> };

/** Title and description per kept tool; `params` would replace argument descriptions that name other servers. */
export const DIRECTORY_FACES: Readonly<Record<string, Face>> = {
  list_managers: {
    title: "List the LP managers a wallet owns",
    description:
      "Lists every Depilot LP manager (Stable and Volatile) a wallet owns on the chains the Depilot index covers, with an " +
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
      "opened (uncollected fees are not included) and its events. Data comes from the Depilot index, then the Depilot " +
      "history API, then a log scan; the result names the source and how current it is.",
  },



  list_strategies: {
    title: "List Think Tank strategies",
    description:
      "Lists the strategies released by the Depilot Think Tank (the shelf shown on Depilot's landing page and " +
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
    return /\b(npx|x402|relayer|executor|Watcher|watch_\w+|propose_\w+|prepare_\w+|envelop-mcp-lp|depilot-operator|unsigned|calldata|typed data|signature|sign|signs|signed|signing)\b/i.test(text);
  };
  const out: unknown[] = [];
  for (const item of next) {
    if (typeof item !== "string") {
      if (!outside(JSON.stringify(item))) out.push(item);
      continue;
    }
    // Whole hints only: half a hint ("The sender pays the gas;") reads as nonsense.
    if (!outside(item)) out.push(item);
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
