import { describe, expect, it } from "vitest";
import {
  BINDINGS_KEY,
  bindingsFor,
  boundStrategy,
  mergeBindings,
  newestStrategy,
  parseBindings,
  readBindings,
  withBindings,
  withoutStrategy,
  writeBindings,
  type StrategyBinding,
} from "./strategyBinding";
import { agentCommand } from "./strategyAgent";

// task_231.
const M = "0xD9c9B719a2CE51ac71996109c6f08D3E37597De8";
const POOL = `0x${"86".repeat(32)}`;
const s = (n: string) => `0x${n.repeat(32)}`;
const b = (over: Partial<StrategyBinding> = {}): StrategyBinding => ({
  chainId: 42161,
  manager: M,
  poolId: POOL,
  salt: s("aa"),
  strategy: "eth-usdc",
  title: "ETH/USDC wide",
  version: "1.0.0",
  at: 1,
  ...over,
});

describe("strategy bindings", () => {
  it("adds by position, lowercased; a position follows one strategy, the newest wins", () => {
    let list = withBindings([], [b()]);
    expect(list).toEqual([{ ...b(), manager: M.toLowerCase() }]);
    list = withBindings(list, [b({ salt: s("bb"), at: 2 }), b({ strategy: "other", salt: s("AA"), at: 3 })]);
    expect(list.map((x) => [x.salt, x.strategy])).toEqual([
      [s("bb"), "eth-usdc"],
      [s("aa"), "other"],
    ]);
    expect(boundStrategy(list, 42161, M)).toBe("other");
    expect(bindingsFor(list, 1, M)).toEqual([]);
  });

  it("× forgets one strategy on one manager only", () => {
    const list = withBindings([], [b(), b({ salt: s("bb"), strategy: "other" }), b({ chainId: 1 })]);
    const left = withoutStrategy(list, 42161, M, "eth-usdc");
    expect(left.map((x) => [x.chainId, x.strategy])).toEqual([
      [42161, "other"],
      [1, "eth-usdc"],
    ]);
  });

  it("drops invalid records and survives a corrupted or blocked store", () => {
    expect(parseBindings("not json")).toEqual([]);
    expect(parseBindings(JSON.stringify([b({ manager: M.toLowerCase() }), { chainId: 1 }, b({ salt: "0x12" })]))).toHaveLength(1);
    expect(withBindings([], [b({ strategy: "../x" })])).toEqual([]);
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readBindings(blocked)).toEqual([]);
    expect(writeBindings(blocked, [])).toBe(false);
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    expect(writeBindings(store, withBindings([], [b()]))).toBe(true);
    expect(mem.has(BINDINGS_KEY)).toBe(true);
    expect(readBindings(store)).toHaveLength(1);
  });
});

describe("agentCommand", () => {
  it("installs think-tank/<slug> for the manager, in propose mode, with the bound salts when there are any", () => {
    expect(agentCommand({ slug: "eth-usdc", manager: M, salts: [] })).toBe(
      `npx -y --@envelop:registry=https://gitlab.com/api/v4/projects/83757781/packages/npm/ @envelop/mcp-lp strategy add think-tank/eth-usdc --manager ${M} --mode propose`,
    );
    expect(agentCommand({ slug: "eth-usdc", manager: M, salts: [s("aa"), s("bb")] })).toContain(`--salts ${s("aa")},${s("bb")} --mode propose`);
  });
});

// task_234: this browser's bindings with the shared ones (signed by the owner, or an active watch).
describe("mergeBindings", () => {
  const shared = (over: Record<string, unknown> = {}) => ({
    strategy: "think-tank/eth-usdc",
    title: "ETH/USDC wide",
    version: "1.0.0",
    salt: s("aa") as `0x${string}`,
    poolId: POOL as `0x${string}`,
    source: "bind" as const,
    at: 100,
    ...over,
  });

  it("shows a shared binding in a browser that has none", () => {
    const [m] = mergeBindings([], [shared()], 42161, M);
    expect(m).toMatchObject({ manager: M.toLowerCase(), strategy: "eth-usdc", salt: s("aa"), at: 100_000, shared: true, version: "1.0.0" });
  });

  it("marks the same local binding as shared, and keeps a newer different local one unshared", () => {
    expect(mergeBindings([b({ at: 5 })], [shared()], 42161, M)).toEqual([{ ...b({ at: 5 }), shared: true }]);
    const newer = b({ strategy: "other", at: 200_000 });
    expect(mergeBindings([newer], [shared()], 42161, M)).toEqual([{ ...newer, shared: false }]);
    const older = b({ strategy: "other", at: 1 });
    expect(mergeBindings([older], [shared()], 42161, M)[0]).toMatchObject({ strategy: "eth-usdc", shared: true });
  });

  it("ignores other managers and malformed shared rows", () => {
    expect(mergeBindings([b({ manager: "0x" + "11".repeat(20) })], [shared({ poolId: "0x12" })], 42161, M)).toEqual([]);
  });

  it("picks the newest strategy", () => {
    expect(newestStrategy([b({ strategy: "a", at: 1 }), b({ strategy: "c", at: 3, salt: s("bb") })])).toBe("c");
    expect(newestStrategy([])).toBeUndefined();
  });
});
