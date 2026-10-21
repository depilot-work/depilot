import { getAddress, toFunctionSelector, type Address, type Hex } from "viem";
import { VolatileLPManagerAbi } from "@abi/index";

// Which moves a given manager can make — read off the code behind it, not off the deployment list.
//
// Managers are EIP-1167 clones and keep the implementation they were cloned from forever. Three
// generations are live on the same chains at once:
//
//   * before 2026-09-08: no `moveLiquidity` at all;
//   * v2.1 (task_051): `moveLiquidity(fromSalt, liquidity, add)` — the three-argument form;
//   * v2.2 (task_058): the same, plus `moveLiquidity(fromSalt, liquidity, add, bridge)`, a swap in a
//     third configured pool between the pull and the add, which is what reaches a destination that
//     shares no currency with the source.
//
// Calling the four-argument form on a v2.1 clone does not revert with anything the app can name: the
// manager has no `fallback`, so an unknown selector reverts with empty data. So the question has to be
// answered before the call is built.
//
// The answer comes from the implementation's runtime code: solc dispatches on `PUSH4 <selector>`, so a
// function the contract has is a `63` followed by its selector in the bytecode. That is the same fact
// the dispatcher acts on, it costs two `eth_getCode` reads, and it cannot rot at the next deploy the way
// a list of "implementations that support X" would — today's implementations move into the retired
// list on every release while still supporting the call. Checked against Arbitrum's three Volatile
// implementations on 2026-10-21: the v2.2 one carries both selectors, the v2.1 one only the first, the
// one before it neither.

const moveOverload = (arity: 3 | 4): Hex => {
  const item = VolatileLPManagerAbi.find(
    (i) => i.type === "function" && i.name === "moveLiquidity" && i.inputs.length === arity,
  );
  if (!item) throw new Error(`VolatileLPManager ABI has no ${arity}-argument moveLiquidity`);
  return toFunctionSelector(item as Parameters<typeof toFunctionSelector>[0]);
};

/** `moveLiquidity(bytes32,uint128,VolatileAllocLeg)` — v2.1 and later. */
export const MOVE_SELECTOR = moveOverload(3);
/** `moveLiquidity(bytes32,uint128,VolatileAllocLeg,BridgeSwap)` — v2.2 and later (task_058). */
export const MOVE_BRIDGE_SELECTOR = moveOverload(4);

export type MoveSupport = {
  /** The manager has `moveLiquidity` at all. */
  move: boolean;
  /** It also has the bridge overload, so a destination with no currency in common is reachable. */
  bridge: boolean;
};

export const NO_MOVE: MoveSupport = { move: false, bridge: false };

/** The 20-byte implementation baked into an EIP-1167 minimal proxy, or null if it isn't one. */
export function implFromProxyCode(code: string): Address | null {
  const m = /73([0-9a-fA-F]{40})5af43d82803e903d91602b57fd5bf3/.exec(code);
  return m ? (getAddress(`0x${m[1]}`) as Address) : null;
}

/** Whether `code` dispatches on `selector` (a `PUSH4 selector` in the runtime bytecode). */
export function codeHasSelector(code: string, selector: Hex): boolean {
  return code.toLowerCase().includes(`63${selector.slice(2).toLowerCase()}`);
}

/** What the runtime `code` of an implementation (or a non-proxied manager) supports. */
export function moveSupportFromCode(code: string | undefined): MoveSupport {
  if (!code || code === "0x") return NO_MOVE;
  const move = codeHasSelector(code, MOVE_SELECTOR);
  return { move, bridge: move && codeHasSelector(code, MOVE_BRIDGE_SELECTOR) };
}

export type CodeReader = { getCode(args: { address: Address }): Promise<Hex | undefined> };

/**
 * Read `manager`'s move support: follow the EIP-1167 proxy to its implementation and scan that. A
 * manager that is not a minimal proxy is scanned as it stands.
 */
export async function readMoveSupport(client: CodeReader, manager: Address): Promise<MoveSupport> {
  const code = await client.getCode({ address: manager });
  if (!code || code === "0x") return NO_MOVE;
  const impl = implFromProxyCode(code);
  if (!impl) return moveSupportFromCode(code);
  return moveSupportFromCode(await client.getCode({ address: impl }));
}
