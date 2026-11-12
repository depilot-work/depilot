import { describe, expect, it } from "vitest";
import { encodeFunctionData, getAddress, parseTransaction, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { LPManagerFactoryAbi, StableLPManagerAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import { encodeManagerName } from "@/lib/name";
import { GAS_CEILING, MAX_FEE_CEILING_WEI } from "./chains.js";
import { createCall, OWNER, pools, ZERO } from "./fixtures.js";
import { checkCreate, signCreate, SignRefused, type CreateTx } from "./sign.js";

const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const ARB = deploymentAddresses(42161);

const tx = (over: Partial<CreateTx> = {}, call = createCall()): CreateTx => ({
  chainId: 42161,
  to: call.factory,
  data: call.data,
  value: 0n,
  gas: 1_000_000n,
  maxFeePerGas: 20_000_000n,
  maxPriorityFeePerGas: 1_000_000n,
  nonce: 3,
  ...over,
});

const allowed = { isImplementation: async () => true };

describe("signCreate refuses every broken invariant (task_249)", () => {
  it("signs the one allowed shape: to = factory, value 0, the decoded create", async () => {
    const { raw, checked } = await signCreate(account, tx(), allowed);
    const p = parseTransaction(raw);
    expect(getAddress(p.to!)).toBe(getAddress(ARB.factory!));
    expect(p.value ?? 0n).toBe(0n);
    expect(p.chainId).toBe(42161);
    expect(p.nonce).toBe(3);
    expect(checked).toMatchObject({ product: "stable", owner: getAddress(OWNER), pools: 2 });
    // volatile too
    expect(checkCreate(tx({}, createCall({ product: "volatile", n: 32 }))).product).toBe("volatile");
  });

  const refused = (t: CreateTx, re: RegExp) => expect(() => checkCreate(t)).toThrow(re);

  it("value ≠ 0", () => refused(tx({ value: 1n }), /value must be 0/));
  it("someone else's `to`", () => refused(tx({ to: "0x000000000000000000000000000000000000dEaD" }), /not the factory/));
  it("the factory of another chain", () => refused(tx({ to: deploymentAddresses(8453).factory! }), /not the factory/));
  it("Ethereum mainnet and other chains", () => refused(tx({ chainId: 1, to: deploymentAddresses(1).factory! }), /not a relayer chain/));
  it("another selector (createManager, a transfer)", () => {
    const c = createCall();
    const det = encodeFunctionData({ abi: LPManagerFactoryAbi, functionName: "createManager", args: [c.implementation, OWNER, c.initData] });
    refused(tx({ data: det }), /not createManagerNondeterministic/);
    refused(tx({ data: "0xa9059cbb" as Hex }), /not createManagerNondeterministic/);
  });
  it("trailing bytes after the call", () => refused(tx({ data: `${createCall().data}00` as Hex }), /does not decode/));
  it("an implementation outside the allowlist (a retired one, a random one)", () => {
    refused(tx({}, createCall({ impl: getAddress("0xf162F4389f521b8e93B7a62bdeAd52Fc9cd9A419") })), /not the current/);
    refused(tx({}, createCall({ impl: "0x000000000000000000000000000000000000bEEF" })), /not the current/);
  });
  it("initData whose owner is not expectedOwner", () => refused(tx({}, createCall({ initOwner: "0x3333333333333333333333333333333333333333" })), /not expectedOwner/));
  it("another oracle", () => refused(tx({}, createCall({ oracle: "0x000000000000000000000000000000000000bEEF" })), /oracle/));
  it("more than 32 pools", () => {
    const initData = encodeFunctionData({
      abi: StableLPManagerAbi,
      functionName: "initialize",
      args: [{ owner: OWNER, name: encodeManagerName("x"), descriptor: ARB.descriptor ?? ZERO, oracle: ARB.oracle!, pools: pools(33) }],
    });
    const data = encodeFunctionData({ abi: LPManagerFactoryAbi, functionName: "createManagerNondeterministic", args: [ARB.impl!, OWNER, initData] });
    refused(tx({ data }), /33 pools/);
  });
  it("gas limit and fee ceilings", () => {
    refused(tx({ gas: GAS_CEILING[42161] + 1n }), /gas limit/);
    refused(tx({ gas: 0n }), /gas limit/);
    refused(tx({ maxFeePerGas: MAX_FEE_CEILING_WEI[42161] + 1n }), /maxFeePerGas/);
    refused(tx({ maxPriorityFeePerGas: 30_000_000n }), /priority fee/);
  });
  it("an implementation the factory no longer allows on chain — and an unreadable allowlist", async () => {
    await expect(signCreate(account, tx(), { isImplementation: async () => false })).rejects.toThrow(/isImplementation.*false/);
    await expect(signCreate(account, tx(), { isImplementation: async () => Promise.reject(new Error("HTTP request failed. URL: https://arb.example/v2/SECRETKEY123")) })).rejects.toThrow(SignRefused);
    await expect(signCreate(account, tx(), { isImplementation: async () => Promise.reject(new Error("URL: https://arb.example/v2/SECRETKEY123")) })).rejects.not.toThrow(/SECRETKEY/);
  });
  it("owner zero", () => {
    const zeroOwner = createCall({ owner: ZERO as Address });
    expect(() => checkCreate(tx({}, zeroOwner))).toThrow(/owner is zero|does not decode/);
  });
});
