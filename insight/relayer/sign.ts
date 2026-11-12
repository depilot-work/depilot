import { decodeFunctionData, encodeFunctionData, getAddress, toFunctionSelector, type Address, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { LPManagerFactoryAbi, StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import { MAX_POOLS } from "@/lib/data/pools";
import type { Product } from "@/lib/product";
import { errText } from "./price.js";
import { GAS_CEILING, isRelayerChain, MAX_FEE_CEILING_WEI, type RelayerChainId } from "./chains.js";

/**
 * The relayer signs exactly one kind of transaction, here and nowhere else (task_249, stage 2):
 * `LPManagerFactory.createManagerNondeterministic(impl, owner, initData)` on a relayer chain, with
 * nothing attached. `signCreate` re-checks every byte against config/deployments.json and the chain before
 * the key touches it — a bug upstream (a quote built wrong, a store edited by hand) is refused here rather
 * than signed. The HTTP API never takes a raw `to`, `data` or `value`.
 *
 * Invariants:
 *   - `to` is the factory of `chainId` in deployments.json, and the chain is Base, Arbitrum or Unichain;
 *   - the selector is createManagerNondeterministic's and the call decodes as one;
 *   - `value` is 0 — the function is payable and forwards value to the new manager;
 *   - the implementation is the chain's CURRENT Stable or Volatile one (not a retired one) AND
 *     `factory.isImplementation(impl)` on chain — a revoked one is not signed for;
 *   - `initData` decodes as that product's `initialize`: owner == expectedOwner, oracle and descriptor
 *     are the deployment's, 1..MAX_POOLS pools, nothing after the encoded call;
 *   - gas limit ≤ GAS_CEILING, maxFeePerGas ≤ the chain's ceiling, priority fee ≤ max fee.
 */

export class SignRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignRefused";
  }
}

export type CreateTx = {
  chainId: number;
  to: Address;
  data: Hex;
  value: bigint;
  gas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  nonce: number;
};

export type CheckedCreate = { chainId: RelayerChainId; factory: Address; implementation: Address; product: Product; owner: Address; pools: number };

export type SignDeps = {
  /** `factory.isImplementation(impl)` on the chain. */
  isImplementation: (chainId: number, factory: Address, implementation: Address) => Promise<boolean>;
  /** Per-chain maxFeePerGas ceiling (wei); default MAX_FEE_CEILING_WEI. */
  maxFeeCeiling?: (chainId: RelayerChainId) => bigint;
};

export const CREATE_SELECTOR = toFunctionSelector("createManagerNondeterministic(address,address,bytes)");

const same = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** The offline half of the invariants. Throws SignRefused naming the first one broken. */
export function checkCreate(tx: CreateTx, maxFeeCeiling: (c: RelayerChainId) => bigint = (c) => MAX_FEE_CEILING_WEI[c]): CheckedCreate {
  const { chainId } = tx;
  if (!isRelayerChain(chainId)) throw new SignRefused(`chain ${chainId} is not a relayer chain`);
  const addrs = deploymentAddresses(chainId);
  if (!addrs.factory || !same(tx.to, addrs.factory)) throw new SignRefused(`to ${tx.to} is not the factory of chain ${chainId}`);
  if (tx.value !== 0n) throw new SignRefused("value must be 0");
  if (tx.data.slice(0, 10).toLowerCase() !== CREATE_SELECTOR) throw new SignRefused("not createManagerNondeterministic");
  let impl: Address, expectedOwner: Address, initData: Hex;
  try {
    const d = decodeFunctionData({ abi: LPManagerFactoryAbi, data: tx.data });
    if (d.functionName !== "createManagerNondeterministic") throw new Error(d.functionName);
    [impl, expectedOwner, initData] = d.args as readonly [Address, Address, Hex];
    // Canonical encoding only: trailing or padded bytes would be bytes nobody checked.
    if (encodeFunctionData({ abi: LPManagerFactoryAbi, functionName: "createManagerNondeterministic", args: [impl, expectedOwner, initData] }).toLowerCase() !== tx.data.toLowerCase()) throw new Error("non-canonical");
  } catch {
    throw new SignRefused("calldata does not decode as createManagerNondeterministic");
  }
  const product: Product | undefined = same(impl, addrs.impl) ? "stable" : same(impl, addrs.volatileImpl) ? "volatile" : undefined;
  if (!product) throw new SignRefused(`implementation ${impl} is not the current Stable or Volatile implementation of chain ${chainId}`);
  let p: { owner: Address; oracle: Address; descriptor: Address; pools: readonly unknown[] };
  try {
    const d = decodeFunctionData({ abi: product === "stable" ? StableLPManagerAbi : VolatileLPManagerAbi, data: initData });
    if (d.functionName !== "initialize") throw new Error(d.functionName);
    p = (d.args as unknown as [typeof p])[0];
    const again = encodeFunctionData({ abi: product === "stable" ? StableLPManagerAbi : VolatileLPManagerAbi, functionName: "initialize", args: d.args } as never) as Hex;
    if (again.toLowerCase() !== initData.toLowerCase()) throw new Error("non-canonical");
  } catch {
    throw new SignRefused(`initData does not decode as ${product} initialize`);
  }
  if (!same(p.owner, expectedOwner)) throw new SignRefused(`initData owner ${p.owner} is not expectedOwner ${expectedOwner}`);
  if (BigInt(expectedOwner) === 0n) throw new SignRefused("owner is zero");
  if (!addrs.oracle || !same(p.oracle, addrs.oracle)) throw new SignRefused(`initData oracle ${p.oracle} is not the deployment's`);
  const descriptor = addrs.descriptor ?? "0x0000000000000000000000000000000000000000";
  if (!same(p.descriptor, descriptor)) throw new SignRefused(`initData descriptor ${p.descriptor} is not the deployment's`);
  if (p.pools.length < 1 || p.pools.length > MAX_POOLS) throw new SignRefused(`${p.pools.length} pools: 1–${MAX_POOLS}`);
  if (tx.gas <= 0n || tx.gas > GAS_CEILING[chainId]) throw new SignRefused(`gas limit ${tx.gas} is above the ceiling ${GAS_CEILING[chainId]}`);
  if (tx.maxFeePerGas > maxFeeCeiling(chainId)) throw new SignRefused(`maxFeePerGas ${tx.maxFeePerGas} is above the ceiling ${maxFeeCeiling(chainId)}`);
  if (tx.maxPriorityFeePerGas > tx.maxFeePerGas || tx.maxPriorityFeePerGas < 0n) throw new SignRefused("priority fee above max fee");
  if (!Number.isSafeInteger(tx.nonce) || tx.nonce < 0) throw new SignRefused("bad nonce");
  return { chainId, factory: getAddress(addrs.factory), implementation: getAddress(impl), product, owner: getAddress(expectedOwner), pools: p.pools.length };
}

/** The one function that signs. Returns the raw transaction; it does not send it. */
export async function signCreate(account: PrivateKeyAccount, tx: CreateTx, deps: SignDeps): Promise<{ raw: Hex; checked: CheckedCreate }> {
  const checked = checkCreate(tx, deps.maxFeeCeiling);
  let allowed = false;
  try {
    allowed = await deps.isImplementation(tx.chainId, checked.factory, checked.implementation);
  } catch (e) {
    throw new SignRefused(`isImplementation could not be read: ${errText(e, 120)}`);
  }
  if (!allowed) throw new SignRefused(`factory.isImplementation(${checked.implementation}) is false on chain ${tx.chainId}`);
  const raw = await account.signTransaction({
    type: "eip1559",
    chainId: tx.chainId,
    to: checked.factory,
    data: tx.data,
    value: 0n,
    gas: tx.gas,
    maxFeePerGas: tx.maxFeePerGas,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
    nonce: tx.nonce,
  });
  return { raw, checked };
}
