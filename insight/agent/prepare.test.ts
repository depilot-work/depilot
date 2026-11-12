import { describe, expect, it } from "vitest";
import {
  BaseError,
  RawContractError,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  erc20Abi,
  type Address,
  type Hex,
} from "viem";
import { LPManagerFactoryAbi, StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import { AgentInputError } from "./errors.js";
import { BASE_STRATEGY, fakeFetch, shelfFixture, shelfRoutes } from "./fixtures.js";
import { prepareCreateManager, prepareDeposit, prepareSetOperator, prepareWithdraw, type SimClient } from "./prepare.js";

/** task_249: every prepare_* builds the calldata the app would, and simulates it from the sender. */

const OWNER = "0x1111111111111111111111111111111111111111" as Address;
const OTHER = "0x2222222222222222222222222222222222222222" as Address;
const MANAGER = "0x3d536d021f75a96F46f2f07A5Ef6F59014D6dBDe" as Address;
const OP = "0x4444444444444444444444444444444444444444" as Address;
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

type Call = { account: Address; to: Address; data: Hex; value?: bigint };

function client(opts: { owner?: Address; revert?: Hex; returns?: Hex } = {}) {
  const calls: Call[] = [];
  const c: SimClient = {
    async call(args) {
      calls.push(args);
      if (opts.revert) throw new BaseError("Execution reverted", { cause: new RawContractError({ data: opts.revert }) });
      return { data: opts.returns };
    },
    async readContract() {
      if (!opts.owner) throw new Error("ownerOf reverted");
      return opts.owner;
    },
  };
  return { c, calls };
}

const deps = (c?: SimClient) => ({ clientFor: () => c });

describe("prepare_set_operator", () => {
  it("encodes setOperator on the manager and simulates it from the sender", async () => {
    const { c, calls } = client({ owner: OWNER.toLowerCase() as Address });
    const r = await prepareSetOperator({ chainId: 42161, manager: MANAGER, operator: OP, allowed: true, from: OWNER }, deps(c));
    expect(r.to).toBe(MANAGER);
    expect(r.value).toBe("0");
    const d = decodeFunctionData({ abi: StableLPManagerAbi, data: r.data });
    expect(d.functionName).toBe("setOperator");
    expect(d.args).toEqual([OP, true]);
    expect(r.simulation).toEqual({ ok: true, from: OWNER });
    expect(calls[0]).toMatchObject({ account: OWNER, to: MANAGER, data: r.data });
    expect(r.warnings).toEqual([]);
  });

  it("names the revert and warns when the sender is not the owner", async () => {
    const revert = encodeErrorResult({ abi: StableLPManagerAbi, errorName: "NotOwnerNFT" });
    const { c } = client({ owner: OWNER.toLowerCase() as Address, revert });
    const r = await prepareSetOperator({ chainId: 8453, manager: MANAGER, operator: OP, allowed: false, from: OTHER }, deps(c));
    expect(r.simulation).toMatchObject({ ok: false, errorName: "NotOwnerNFT", selector: revert.slice(0, 10) });
    expect(r.warnings.join(" ")).toMatch(/is not the owner/);
  });

  it("builds the transaction unsimulated where there is no RPC, and refuses an undeployed chain", async () => {
    const r = await prepareSetOperator({ chainId: 130, manager: MANAGER, operator: OP, allowed: true, from: OWNER }, deps(undefined));
    expect(r.simulation.ok).toBeNull();
    await expect(prepareSetOperator({ chainId: 10, manager: MANAGER, operator: OP, allowed: true, from: OWNER }, deps(undefined))).rejects.toBeInstanceOf(AgentInputError);
  });
});

describe("prepare_deposit", () => {
  it("is an ERC-20 transfer to the manager, no approve", async () => {
    const { c, calls } = client({ owner: OWNER });
    const r = await prepareDeposit({ chainId: 8453, manager: MANAGER, token: USDC_BASE, amount: "2500000", from: OTHER }, deps(c));
    expect(r.to).toBe(USDC_BASE);
    const d = decodeFunctionData({ abi: erc20Abi, data: r.data });
    expect(d.functionName).toBe("transfer");
    expect(d.args).toEqual([MANAGER, 2_500_000n]);
    expect(calls[0].account).toBe(OTHER);
  });

  it("is a value send for the native coin", async () => {
    const { c, calls } = client({ owner: OWNER });
    const r = await prepareDeposit({ chainId: 42161, manager: MANAGER, token: ZERO, amount: "1000000000000000", from: OWNER }, deps(c));
    expect(r).toMatchObject({ to: MANAGER, data: "0x", value: "1000000000000000" });
    expect(calls[0].value).toBe(1_000_000_000_000_000n);
  });

  it("refuses zero and warns on mainnet", async () => {
    await expect(prepareDeposit({ chainId: 8453, manager: MANAGER, token: USDC_BASE, amount: "0", from: OWNER }, deps())).rejects.toThrow(/more than zero/);
    const r = await prepareDeposit({ chainId: 1, manager: MANAGER, token: ZERO, amount: "1", from: OWNER }, deps());
    expect(r.warnings.join(" ")).toMatch(/mainnet gas/);
  });
});

describe("prepare_withdraw", () => {
  it("is the owner escape hatch: an ERC-20 transfer leg and a native leg", async () => {
    const { c } = client({ owner: OWNER.toLowerCase() as Address });
    const r = await prepareWithdraw(
      {
        chainId: 42161,
        manager: MANAGER,
        recipient: OTHER,
        items: [
          { token: USDC_BASE, amount: "5" },
          { token: ZERO, amount: "7" },
          { token: OP, amount: "0" },
        ],
        from: OWNER,
      },
      deps(c),
    );
    expect(r.to).toBe(MANAGER);
    const d = decodeFunctionData({ abi: StableLPManagerAbi, data: r.data });
    expect(d.functionName).toBe("executeEncodedTxBatch");
    const [targets, values, datas] = d.args as [Address[], bigint[], Hex[]];
    expect(targets).toEqual([USDC_BASE, OTHER]);
    expect(values).toEqual([0n, 7n]);
    expect(decodeFunctionData({ abi: erc20Abi, data: datas[0] }).args).toEqual([OTHER, 5n]);
    expect(datas[1]).toBe("0x");
  });

  it("refuses an all-zero withdrawal", async () => {
    await expect(
      prepareWithdraw({ chainId: 42161, manager: MANAGER, recipient: OTHER, items: [{ token: USDC_BASE, amount: "0" }], from: OWNER }, deps()),
    ).rejects.toThrow(/every amount is zero/);
  });
});

describe("prepare_create_manager", () => {
  const POOL = { currency0: ZERO, currency1: USDC_BASE, fee: 500, tickSpacing: 10 };

  it("encodes createManagerNondeterministic with the app's initData, for a third-party owner", async () => {
    const made = "0x5555555555555555555555555555555555555555" as Address;
    const { c, calls } = client({ returns: encodeAbiParameters([{ type: "address" }], [made]) });
    const r = await prepareCreateManager({ chainId: 8453, owner: OWNER, from: OTHER, product: "volatile", pools: [POOL], name: "agent" }, deps(c));
    const a = deploymentAddresses(8453);
    expect(r.to).toBe(a.factory);
    const d = decodeFunctionData({ abi: LPManagerFactoryAbi, data: r.data });
    expect(d.functionName).toBe("createManagerNondeterministic");
    const [impl, owner, initData] = d.args as [Address, Address, Hex];
    expect(impl).toBe(a.volatileImpl);
    expect(owner).toBe(OWNER);
    const init = decodeFunctionData({ abi: VolatileLPManagerAbi, data: initData });
    expect(init.functionName).toBe("initialize");
    const p = (init.args as unknown as [{ owner: Address; oracle: Address; descriptor: Address; pools: unknown[] }])[0];
    expect(p.owner).toBe(OWNER);
    expect(p.oracle).toBe(a.oracle);
    expect(p.descriptor).toBe(a.descriptor);
    expect(p.pools).toEqual([{ ...POOL, hooks: ZERO }]);
    expect(r.simulatedManager).toBe(made);
    expect(calls[0].account).toBe(OTHER);
    expect(r.warnings.join(" ")).toMatch(/NFT goes to/);
  });

  it("decodes the factory's own revert", async () => {
    const revert = encodeErrorResult({ abi: LPManagerFactoryAbi, errorName: "OwnerMismatch", args: [OWNER, OTHER] });
    const { c } = client({ revert });
    const r = await prepareCreateManager({ chainId: 42161, owner: OWNER, from: OWNER, product: "volatile", pools: [POOL] }, deps(c));
    expect(r.simulation).toMatchObject({ ok: false, errorName: "OwnerMismatch" });
  });

  it("takes product and pools from a Think Tank strategy's template", async () => {
    const shelf = shelfFixture();
    const { fetch } = fakeFetch(shelfRoutes(shelf));
    const r = await prepareCreateManager(
      { chainId: 8453, owner: OWNER, from: OWNER, strategy: BASE_STRATEGY },
      { clientFor: () => undefined, strategies: { fetchImpl: fetch, now: Date.parse(shelf.generated_at), publicBase: "https://x" } },
    );
    expect(r).toMatchObject({ product: "volatile", pools: 1, strategy: BASE_STRATEGY });
    const [, , initData] = decodeFunctionData({ abi: LPManagerFactoryAbi, data: r.data }).args as [Address, Address, Hex];
    const p = (decodeFunctionData({ abi: VolatileLPManagerAbi, data: initData }).args as unknown as [{ pools: { fee: number }[] }])[0];
    expect(p.pools[0].fee).toBe(3000);
  });

  it("refuses a strategy for another chain, both or neither inputs, a stable pool with no range, and a hooked pool", async () => {
    const shelf = shelfFixture();
    const strategies = { fetchImpl: fakeFetch(shelfRoutes(shelf)).fetch, now: Date.parse(shelf.generated_at), publicBase: "https://x" };
    await expect(prepareCreateManager({ chainId: 42161, owner: OWNER, from: OWNER, strategy: BASE_STRATEGY }, { clientFor: () => undefined, strategies })).rejects.toThrow(
      /strategy for chain 8453/,
    );
    await expect(prepareCreateManager({ chainId: 8453, owner: OWNER, from: OWNER }, deps())).rejects.toThrow(/either `strategy` or `pools`/);
    await expect(prepareCreateManager({ chainId: 8453, owner: OWNER, from: OWNER, product: "stable", pools: [POOL] }, deps())).rejects.toThrow(/tickLower/);
    await expect(
      prepareCreateManager({ chainId: 8453, owner: OWNER, from: OWNER, product: "volatile", pools: [{ ...POOL, hooks: OP }] }, deps()),
    ).rejects.toThrow(/hooked/);
    await expect(
      prepareCreateManager({ chainId: 8453, owner: OWNER, from: OWNER, product: "stable", pools: [{ ...POOL, tickLower: -5, tickUpper: 10 }] }, deps()),
    ).rejects.toThrow(/cannot be encoded/);
  });

  it("encodes a stable manager's fixed ranges", async () => {
    const r = await prepareCreateManager(
      { chainId: 42161, owner: OWNER, from: OWNER, product: "stable", pools: [{ ...POOL, tickLower: -10, tickUpper: 10 }] },
      deps(),
    );
    const [impl, , initData] = decodeFunctionData({ abi: LPManagerFactoryAbi, data: r.data }).args as [Address, Address, Hex];
    expect(impl).toBe(deploymentAddresses(42161).impl);
    const p = (decodeFunctionData({ abi: StableLPManagerAbi, data: initData }).args as unknown as [{ pools: { tickLower: number; tickUpper: number }[] }])[0];
    expect(p.pools[0]).toMatchObject({ tickLower: -10, tickUpper: 10 });
  });
});
