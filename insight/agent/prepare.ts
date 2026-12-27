import { z } from "zod";
import {
  BaseError,
  decodeErrorResult,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { LPManagerFactoryAbi, StableLPManagerAbi } from "@abi/index";
import { CHAIN_BY_ID } from "@config/chains";
import { deploymentAddresses, isChainDeployed, isVolatileCapable } from "@/lib/contracts";
import { buildInitData } from "@/lib/create/initData";
import { MAX_POOLS } from "@/lib/data/pools";
import { getStrategyTemplate } from "@/lib/data/thinkTankManager";
import { MAX_NAME_BYTES, nameByteLength } from "@/lib/name";
import type { Product } from "@/lib/product";
import { decodeRevertData } from "@/lib/revertAbi";
import { isNative, type PoolConfig } from "@/lib/types";
import { encodeIdleWithdrawBatch } from "@/lib/withdrawIdle";
import { OWNER_OF_ABI } from "../watch/auth.js";
import { AgentInputError } from "./errors.js";
import { findStrategy, type StrategyDeps } from "./strategies.js";

/**
 * Unsigned transactions for a manager's OWNER (task_249, stage 1): set or revoke an operator, deposit,
 * withdraw idle funds, create a manager. This process still holds no key and signs nothing — it returns
 * `{chainId, to, data, value}` and the result of an `eth_call` of exactly that from the address that will
 * send it, so the agent learns "this would revert with NotOwner" before it spends gas, not after.
 *
 * Every calldata builder is the app's own (src/lib): `buildInitData` (the one encoder of a manager's
 * `initialize`, whose bytes are its CREATE2 salt), `encodeIdleWithdrawBatch` (the owner escape hatch), the
 * manager ABI's `setOperator`, a plain ERC-20 `transfer` for a deposit (managers do not pull, so there is
 * no approve — as `useDeposit`). Nothing here re-derives what the app already decided.
 */

export type SimClient = {
  call(args: { account: Address; to: Address; data: Hex; value?: bigint }): Promise<{ data?: Hex }>;
  readContract(args: unknown): Promise<unknown>;
};

export type PrepareDeps = {
  clientFor: (chainId: number) => SimClient | undefined;
  strategies?: StrategyDeps;
};

export type Simulation =
  | { ok: true; from: Address; returnData?: Hex }
  | { ok: false; from: Address; errorName?: string; selector?: Hex; reason?: string; message: string }
  | { ok: null; from: Address; skipped: string };

export type PreparedTx = {
  chainId: number;
  chain: string;
  from: Address;
  to: Address;
  data: Hex;
  /** Wei, as a decimal string. */
  value: string;
  description: string;
  simulation: Simulation;
  warnings: string[];
  next: string[];
};

// ─────────────────────────── input shapes (MCP and REST) ───────────────────────────

const zAddr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const zAmount = z.string().regex(/^[0-9]{1,78}$/).describe("Raw base units as a decimal string (USDC 1.5 = \"1500000\"), never a decimal");
const zChain = z.number().int().positive().describe("EVM chain id: 8453 Base, 42161 Arbitrum, 130 Unichain (1 = Ethereum mainnet, your gas)");
const zFrom = zAddr.describe("The address that will send the transaction — the manager owner (ownerOf(1)). The simulation runs from it.");

export const setOperatorShape = {
  chainId: zChain,
  manager: zAddr.describe("Manager NFT contract address"),
  operator: zAddr.describe("The operator address to allow or revoke (for an agent: the operator wallet of the local depilot-operator server)"),
  allowed: z.boolean().describe("true adds the operator, false revokes it"),
  from: zFrom,
};

export const depositShape = {
  chainId: zChain,
  manager: zAddr.describe("Manager NFT contract address"),
  token: zAddr.describe("Token to deposit; 0x0000000000000000000000000000000000000000 for the native coin"),
  amount: zAmount,
  from: zAddr.describe("The wallet the funds come from — anyone may fund a manager, only the owner may take funds out"),
};

export const withdrawShape = {
  chainId: zChain,
  manager: zAddr.describe("Manager NFT contract address"),
  recipient: zAddr.describe("Where the funds go"),
  items: z
    .array(z.object({ token: zAddr.describe("Token; 0x0…0 for the native coin"), amount: zAmount }))
    .min(1)
    .max(16)
    .describe("Idle balances to take out, one row per token"),
  from: zFrom,
};

const zPool = z.object({
  currency0: zAddr,
  currency1: zAddr,
  fee: z.number().int().min(0).max(1_000_000),
  tickSpacing: z.number().int().min(1).max(32_767),
  hooks: zAddr.optional().describe("Must be zero (hooked pools are not created here)"),
  tickLower: z.number().int().optional().describe("Stable only: the manager's fixed range in this pool"),
  tickUpper: z.number().int().optional().describe("Stable only"),
});

export const createManagerShape = {
  chainId: zChain,
  owner: zAddr.describe("Who receives the manager NFT. Explicit on purpose: a smart account on one chain may not exist on another"),
  from: zAddr.describe("Who sends (and pays gas for) the transaction; any address — the factory is permissionless and the NFT still goes to `owner`"),
  strategy: z.string().min(1).max(220).optional().describe("A Think Tank strategy id (think-tank/<slug>) — its manager template supplies product and pools; chainId must be the strategy's chain"),
  product: z.enum(["stable", "volatile"]).optional().describe("Without `strategy`: which manager"),
  pools: z.array(zPool).min(1).max(MAX_POOLS).optional().describe(`Without \`strategy\`: the manager's pool set, 1–${MAX_POOLS}, fixed forever at creation`),
  name: z.string().max(64).optional().describe(`Display name, up to ${MAX_NAME_BYTES} UTF-8 bytes`),
};

const ZERO: Address = "0x0000000000000000000000000000000000000000";

// ─────────────────────────── helpers ───────────────────────────

function chainName(chainId: number): string {
  return CHAIN_BY_ID[chainId]?.name ?? String(chainId);
}

function requireChain(chainId: number) {
  if (!isChainDeployed(chainId)) {
    throw new AgentInputError(`chainId ${chainId}: Depilot is not deployed there (Base 8453, Arbitrum 42161, Unichain 130, Ethereum 1)`);
  }
}

const mainnetWarning = (chainId: number) => (chainId === 1 ? ["Ethereum mainnet: you pay mainnet gas, and no relayer covers it."] : []);

/** Errors a create or a transfer can revert with that the manager table (REVERT_ABI) does not hold. */
const EXTRA_ERRORS: Abi = [
  ...(LPManagerFactoryAbi as Abi).filter((x) => x.type === "error"),
  { type: "error", name: "ERC20InsufficientBalance", inputs: [{ type: "address" }, { type: "uint256" }, { type: "uint256" }] },
  { type: "error", name: "ERC20InvalidReceiver", inputs: [{ type: "address" }] },
];

/** The revert bytes somewhere in viem's error chain, if the node returned any. */
function revertData(err: unknown): Hex | undefined {
  let cur: unknown = err;
  for (let i = 0; cur && i < 10; i++) {
    const d = (cur as { data?: unknown }).data;
    if (typeof d === "string" && /^0x[0-9a-fA-F]*$/.test(d)) return d as Hex;
    if (d && typeof (d as { data?: unknown }).data === "string") return (d as { data: Hex }).data;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

export function decodeSimRevert(err: unknown): { errorName?: string; selector?: Hex; reason?: string; message: string } {
  const data = revertData(err);
  const decoded = decodeRevertData(data);
  if (data && data.length >= 10 && !decoded.errorName && !decoded.reason) {
    try {
      decoded.errorName = decodeErrorResult({ abi: EXTRA_ERRORS, data }).errorName;
    } catch {
      // keep the selector
    }
  }
  // viem's own text says "unknown reason" for a custom error it had no ABI for — say what was decoded instead.
  const raw = err instanceof BaseError ? err.shortMessage : err instanceof Error ? err.message : String(err);
  const message = decoded.errorName ? `reverted with ${decoded.errorName}` : decoded.reason ? `reverted: ${decoded.reason}` : raw;
  return { ...decoded, message: message.slice(0, 400) };
}

export async function simulate(client: SimClient | undefined, from: Address, to: Address, data: Hex, value: bigint): Promise<Simulation> {
  if (!client) return { ok: null, from, skipped: "no RPC for this chain on the server — the transaction is built but not simulated" };
  try {
    const r = await client.call({ account: from, to, data, ...(value > 0n ? { value } : {}) });
    return { ok: true, from, ...(r.data && r.data !== "0x" ? { returnData: r.data } : {}) };
  } catch (e) {
    return { ok: false, from, ...decodeSimRevert(e) };
  }
}

/** ownerOf(1), lowercase; undefined when it cannot be read (not a manager, or no RPC). */
async function ownerOf(client: SimClient | undefined, manager: Address): Promise<Address | undefined> {
  if (!client) return undefined;
  try {
    return ((await client.readContract({ address: manager, abi: OWNER_OF_ABI, functionName: "ownerOf", args: [1n] })) as Address).toLowerCase() as Address;
  } catch {
    return undefined;
  }
}

async function ownerWarnings(client: SimClient | undefined, manager: Address, from: Address): Promise<string[]> {
  if (!client) return [];
  const owner = await ownerOf(client, manager);
  if (!owner) return [`ownerOf(1) on ${manager} failed: it may not be a manager on this chain`];
  return owner === from.toLowerCase() ? [] : [`${from} is not the owner; only ${owner} (ownerOf(1)) can send this — it would revert`];
}

function tx(
  chainId: number,
  from: string,
  to: string,
  data: Hex,
  value: bigint,
  description: string,
  simulation: Simulation,
  warnings: string[],
  next: string[],
): PreparedTx {
  return { chainId, chain: chainName(chainId), from: getAddress(from), to: getAddress(to), data, value: value.toString(), description, simulation, warnings, next };
}

const signNote = "Sign and send it with the sender's own wallet on this chain; this server never signs.";

// ─────────────────────────── builders ───────────────────────────

type Args<S extends z.ZodRawShape> = z.infer<z.ZodObject<S>>;

export async function prepareSetOperator(a: Args<typeof setOperatorShape>, deps: PrepareDeps): Promise<PreparedTx> {
  requireChain(a.chainId);
  const client = deps.clientFor(a.chainId);
  const manager = a.manager as Address;
  const data = encodeFunctionData({ abi: StableLPManagerAbi, functionName: "setOperator", args: [a.operator as Address, a.allowed] });
  const [sim, warnings] = await Promise.all([simulate(client, a.from as Address, manager, data, 0n), ownerWarnings(client, manager, a.from as Address)]);
  return tx(
    a.chainId,
    a.from,
    manager,
    data,
    0n,
    `${a.allowed ? "Allow" : "Revoke"} operator ${a.operator} on manager ${manager} (${chainName(a.chainId)}). An operator can rebalance positions inside the manager's pools; it can never withdraw.`,
    sim,
    [...warnings, ...mainnetWarning(a.chainId)],
    [signNote, "list_operators confirms the change once the transaction is mined."],
  );
}

export async function prepareDeposit(a: Args<typeof depositShape>, deps: PrepareDeps): Promise<PreparedTx> {
  requireChain(a.chainId);
  const client = deps.clientFor(a.chainId);
  const amount = BigInt(a.amount);
  if (amount <= 0n) throw new AgentInputError("amount: more than zero");
  const manager = a.manager as Address;
  const token = a.token as Address;
  const native = isNative(token);
  // The manager has no pull: the deposit is a transfer to it (as the app's useDeposit), so no approve.
  const to = native ? manager : token;
  const data: Hex = native ? "0x" : encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [manager, amount] });
  const value = native ? amount : 0n;
  const [sim, owner] = await Promise.all([simulate(client, a.from as Address, to, data, value), ownerOf(client, manager)]);
  const warnings = [...mainnetWarning(a.chainId)];
  if (client && !owner) warnings.push(`ownerOf(1) on ${manager} failed: check it is a manager on this chain before sending funds to it`);
  return tx(
    a.chainId,
    a.from,
    to,
    data,
    value,
    `Deposit ${a.amount} base units of ${native ? "the native coin" : token} into manager ${manager}. It lands as idle balance; an operator (or the owner in the app) allocates it into positions. No approval is needed.`,
    sim,
    warnings,
    [signNote, "Then: an operator allocates it (local depilot-operator propose_allocate), or the owner does in the app."],
  );
}

export async function prepareWithdraw(a: Args<typeof withdrawShape>, deps: PrepareDeps): Promise<PreparedTx> {
  requireChain(a.chainId);
  const client = deps.clientFor(a.chainId);
  const manager = a.manager as Address;
  const items = a.items.map((i) => ({ stable: i.token as Address, amount: BigInt(i.amount) }));
  const { targets, values, datas } = encodeIdleWithdrawBatch(items, a.recipient as Address);
  if (!targets.length) throw new AgentInputError("items: every amount is zero");
  const data = encodeFunctionData({ abi: StableLPManagerAbi, functionName: "executeEncodedTxBatch", args: [targets, values, datas] });
  const [sim, warnings] = await Promise.all([simulate(client, a.from as Address, manager, data, 0n), ownerWarnings(client, manager, a.from as Address)]);
  return tx(
    a.chainId,
    a.from,
    manager,
    data,
    0n,
    `Withdraw idle balance from manager ${manager} to ${a.recipient}: ${a.items.map((i) => `${i.amount} of ${isNative(i.token as Address) ? "native" : i.token}`).join(", ")}. ` +
      "Owner only. This moves what is idle in the manager; liquidity inside positions is withdrawn in the app (Withdraw page), which plans it against live prices.",
    sim,
    [...warnings, ...mainnetWarning(a.chainId)],
    [signNote, sim.ok === false ? "A revert usually means the manager holds less idle balance of a token than asked." : "Done once mined."],
  );
}

/** The parameters a create is made of, checked: everything `createManagerShape` holds except who sends it. */
export type CreateSpec = Omit<Args<typeof createManagerShape>, "from">;

export type ResolvedCreate = {
  chainId: number;
  owner: Address;
  product: Product;
  pools: PoolConfig[];
  strategy?: string;
  name: string;
  factory: Address;
  implementation: Address;
  oracle: Address;
  descriptor?: Address;
  initData: Hex;
  /** `createManagerNondeterministic(implementation, owner, initData)` calldata. */
  data: Hex;
};

/**
 * Turn a create request into the exact calldata, or refuse it (AgentInputError). The one place that
 * decides what a manager is created with: `prepare_create_manager` (the sender signs) and the relayer's
 * quote (task_249, stage 2: the relayer signs) both build from here, so the bytes a quote is priced on are
 * the bytes a prepared transaction would carry.
 */
export async function resolveCreate(a: CreateSpec, deps: Pick<PrepareDeps, "strategies">): Promise<ResolvedCreate> {
  if (!!a.strategy === !!a.pools) throw new AgentInputError("Give either `strategy` or `pools` (with `product`), not both and not neither");
  let product: Product;
  let pools: PoolConfig[];
  let strategyId: string | undefined;
  if (a.strategy) {
    if (!deps.strategies) throw new AgentInputError("strategies are unavailable on this server", 503);
    const s = await findStrategy(a.strategy, deps.strategies);
    const tpl = await getStrategyTemplate(s, { fetchImpl: deps.strategies.fetchImpl, now: deps.strategies.now });
    if (!tpl.ok) throw new AgentInputError(`${s.id}: ${tpl.reason}`, 422);
    if (tpl.template.chainId !== a.chainId) throw new AgentInputError(`${s.id} is a strategy for chain ${tpl.template.chainId}, not ${a.chainId}`, 422);
    product = tpl.template.product;
    // Volatile ranges are chosen per allocate; buildInitData ignores them for that product.
    pools = tpl.template.pools.map((p) => ({ key: p.key, tickLower: 0, tickUpper: 0 }));
    strategyId = s.id;
  } else {
    if (!a.product) throw new AgentInputError("product: stable or volatile");
    product = a.product;
    const seen = new Set<string>();
    pools = a.pools!.map((p, i) => {
      if (p.hooks && BigInt(p.hooks) !== 0n) throw new AgentInputError(`pools[${i}]: hooked pools are not created here`);
      if (BigInt(p.currency0) >= BigInt(p.currency1)) throw new AgentInputError(`pools[${i}]: currency0 must sort below currency1`);
      const id = `${p.currency0}:${p.currency1}:${p.fee}:${p.tickSpacing}`.toLowerCase();
      if (seen.has(id)) throw new AgentInputError(`pools[${i}]: listed twice`);
      seen.add(id);
      if (product === "stable" && (p.tickLower === undefined || p.tickUpper === undefined)) {
        throw new AgentInputError(`pools[${i}]: a stable manager needs tickLower and tickUpper (its fixed range)`);
      }
      return {
        key: { currency0: getAddress(p.currency0), currency1: getAddress(p.currency1), fee: p.fee, tickSpacing: p.tickSpacing, hooks: ZERO },
        tickLower: p.tickLower ?? 0,
        tickUpper: p.tickUpper ?? 0,
      };
    });
  }
  requireChain(a.chainId);
  if (product === "volatile" && !isVolatileCapable(a.chainId)) throw new AgentInputError(`chainId ${a.chainId}: no Volatile manager deployed there`);
  const addrs = deploymentAddresses(a.chainId);
  const implementation = product === "stable" ? addrs.impl : addrs.volatileImpl;
  if (!addrs.factory || !implementation) throw new AgentInputError(`chainId ${a.chainId}: no ${product} implementation deployed`);
  if (!addrs.oracle) throw new AgentInputError(`chainId ${a.chainId}: no price oracle deployed, so managers are not created there`);
  const name = a.name ?? "";
  if (nameByteLength(name) > MAX_NAME_BYTES) throw new AgentInputError(`name: at most ${MAX_NAME_BYTES} UTF-8 bytes`);
  const owner = getAddress(a.owner);
  const initData = buildInitData({ product, owner, name, descriptor: addrs.descriptor, oracle: addrs.oracle, pools });
  if (!initData) throw new AgentInputError("These pools cannot be encoded: for a stable manager each range must be on the pool's tick spacing, lower below upper");

  const data = encodeFunctionData({ abi: LPManagerFactoryAbi, functionName: "createManagerNondeterministic", args: [implementation, owner, initData] });
  return {
    chainId: a.chainId,
    owner,
    product,
    pools,
    ...(strategyId ? { strategy: strategyId } : {}),
    name,
    factory: addrs.factory,
    implementation,
    oracle: addrs.oracle,
    ...(addrs.descriptor ? { descriptor: addrs.descriptor } : {}),
    initData,
    data,
  };
}

export async function prepareCreateManager(a: Args<typeof createManagerShape>, deps: PrepareDeps): Promise<PreparedTx & { implementation: Address; product: Product; pools: number; strategy?: string; simulatedManager?: Address }> {
  const r = await resolveCreate(a, deps);
  const { owner, product, pools, implementation, data } = r;
  const strategyId = r.strategy;
  const addrs = { factory: r.factory, oracle: r.oracle };
  const sim = await simulate(deps.clientFor(a.chainId), a.from as Address, addrs.factory, data, 0n);
  let simulatedManager: Address | undefined;
  if (sim.ok === true && sim.returnData) {
    try {
      simulatedManager = decodeFunctionResult({ abi: LPManagerFactoryAbi, functionName: "createManagerNondeterministic", data: sim.returnData }) as Address;
    } catch {
      simulatedManager = undefined;
    }
  }
  const warnings = [...mainnetWarning(a.chainId)];
  if (a.from.toLowerCase() !== owner.toLowerCase()) warnings.push(`The NFT goes to ${owner}, not to the sender ${getAddress(a.from)}. Check that ${owner} can sign on chain ${a.chainId}.`);
  return {
    ...tx(
      a.chainId,
      a.from,
      addrs.factory,
      data,
      0n,
      `Create a ${product} manager on ${chainName(a.chainId)} owned by ${owner}, with ${pools.length} pool${pools.length === 1 ? "" : "s"}${strategyId ? ` from ${strategyId}` : ""}` +
        ` (LPManagerFactory.createManagerNondeterministic). The pool set is fixed forever; the price oracle (${addrs.oracle}) is wired in.`,
      sim,
      warnings,
      [
        signNote + " The sender pays the gas; no relayer is involved yet.",
        "The new manager's address is the `proxy` of the factory's EnvelopV2Deployment event in the receipt" +
          (simulatedManager ? ` (the simulation returned ${simulatedManager}; a create sent later may land elsewhere)` : "") +
          ". Or: list_managers(owner) once indexed.",
        "Then: prepare_deposit to fund it, prepare_set_operator to allow an operator agent (your own, or Depilot's cloud executor — executor_terms → executor_prepare), watch_prepare to have the Watcher follow a strategy.",
      ],
    ),
    implementation,
    product,
    pools: pools.length,
    ...(strategyId ? { strategy: strategyId } : {}),
    ...(simulatedManager ? { simulatedManager } : {}),
  };
}
