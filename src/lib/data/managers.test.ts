import { describe, it, expect, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, getAddress, type Address } from "viem";
import {
  fetchManagers,
  filterByCurrentOwner,
  filterToManagers,
  ENVELOP_DEPLOYMENT_EVENT,
  type DiscoveredManager,
} from "./managers";

const FACTORY = "0xfactory0000000000000000000000000000000000" as const; // param only — never decoded
const OWNER = "0x1111111111111111111111111111111111111111" as const;
const DEAD = "0x000000000000000000000000000000000000dEaD" as const;
const M1 = "0xaaa1111111111111111111111111111111111111" as const;
const M2 = "0xbbb2222222222222222222222222222222222222" as const;
const IMPL_STABLE = "0x5111111111111111111111111111111111111111" as const;
const IMPL_VOL = "0x0111111111111111111111111111111111111111" as const;

// A real encoded EnvelopV2Deployment log (proxy+implementation indexed → topics; envelopOracleType →
// data). The block number is a log field, not an arg. 3000 = stable, 3001 = volatile.
const log = (manager: `0x${string}`, blockNumber: bigint, impl: `0x${string}` = IMPL_STABLE, oracleType = 3000n) => ({
  topics: encodeEventTopics({
    abi: [ENVELOP_DEPLOYMENT_EVENT],
    eventName: "EnvelopV2Deployment",
    args: { proxy: manager, implementation: impl },
  }),
  data: encodeAbiParameters([{ type: "uint256" }], [oracleType]),
  blockNumber,
});

describe("fetchManagers", () => {
  it("maps logs, captures blockNumber/implementation, dedupes, and classifies product", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => 500n),
      getLogs: vi.fn(async () => [log(M1, 10n, IMPL_STABLE, 3000n), log(M2, 20n, IMPL_VOL, 3001n), log(M1, 30n)]),
    };
    const out = await fetchManagers(client, FACTORY, { fromBlock: 0n });
    expect(client.getLogs).toHaveBeenCalledTimes(1);
    expect(out.map((m) => m.manager)).toEqual([getAddress(M1), getAddress(M2)]);
    expect(out[0].blockNumber).toBe(10n);
    expect(out.map((m) => m.product)).toEqual(["stable", "volatile"]);
    expect(out[1].implementation).toBe(getAddress(IMPL_VOL));
  });

  it("prunes to known implementations when implFilter is given", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => 500n),
      getLogs: vi.fn(async () => [log(M1, 10n, IMPL_STABLE), log(M2, 20n, IMPL_VOL)]),
    };
    const out = await fetchManagers(client, FACTORY, { fromBlock: 0n, implFilter: [IMPL_STABLE] });
    expect(out.map((m) => m.manager)).toEqual([getAddress(M1)]);
  });

  it("drops undecodable logs (wrong/garbage topics)", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => 100n),
      getLogs: vi.fn(async () => [log(M1, 1n), { data: "0x" as const, topics: [] as const, blockNumber: 2n }]),
    };
    const out = await fetchManagers(client, FACTORY);
    expect(out).toHaveLength(1);
  });

  it("pages a wide history in <=chunk spans and returns managers in block order", async () => {
    const entries = [log(M1, 5n), log(M2, 12_000n)];
    const client = {
      getBlockNumber: vi.fn(async () => 15_000n),
      getLogs: vi.fn(async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        if (toBlock - fromBlock > 10_000n) throw new Error("eth_getLogs is limited to a 10,000 range");
        return entries.filter((e) => e.blockNumber >= fromBlock && e.blockNumber <= toBlock);
      }),
    };
    const out = await fetchManagers(client, FACTORY, { fromBlock: 0n });
    expect(client.getLogs.mock.calls.length).toBeGreaterThan(1);
    for (const [{ fromBlock, toBlock }] of client.getLogs.mock.calls as [{ fromBlock: bigint; toBlock: bigint }][]) {
      expect(toBlock - fromBlock).toBeLessThanOrEqual(10_000n);
    }
    expect(out.map((m) => m.manager)).toEqual([getAddress(M1), getAddress(M2)]);
  });

  it("tolerates a persistently failing span without blanking the rest of the list", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => 15_000n),
      getLogs: vi.fn(async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        if (fromBlock === 0n) throw new Error("transient span failure");
        return [log(M2, 12_000n)].filter((e) => e.blockNumber >= fromBlock && e.blockNumber <= toBlock);
      }),
    };
    const out = await fetchManagers(client, FACTORY, { fromBlock: 0n });
    expect(out.map((m) => m.manager)).toEqual([getAddress(M2)]);
  });
});

describe("filterByCurrentOwner", () => {
  const mk = (manager: string): DiscoveredManager => ({
    manager: manager as Address,
    implementation: IMPL_STABLE as Address,
    product: "stable",
    blockNumber: 1n,
  });

  it("keeps managers still owned, drops ones transferred/burned to another address", async () => {
    const client = {
      readContract: vi.fn(async (args: any) => (args.address === M2 ? DEAD : OWNER)),
    };
    const out = await filterByCurrentOwner(client, [mk(M1), mk(M2)], OWNER as Address);
    expect(out.map((m) => m.manager)).toEqual([M1]);
  });

  it("keeps an entry when the ownerOf read fails (transient RPC error)", async () => {
    const client = { readContract: vi.fn(async () => { throw new Error("rpc down"); }) };
    const out = await filterByCurrentOwner(client, [mk(M1)], OWNER as Address);
    expect(out.map((m) => m.manager)).toEqual([M1]);
  });

  it("is case-insensitive on the owner match", async () => {
    const client = { readContract: vi.fn(async () => OWNER.toUpperCase()) };
    const out = await filterByCurrentOwner(client, [mk(M1)], OWNER as Address);
    expect(out).toHaveLength(1);
  });

  it("returns [] fast for an empty list without reading", async () => {
    const client = { readContract: vi.fn() };
    const out = await filterByCurrentOwner(client, [], OWNER as Address);
    expect(out).toEqual([]);
    expect(client.readContract).not.toHaveBeenCalled();
  });
});

// Guards the oracle path: it answers "wNFT-721 this wallet owns", which includes Envelop wraps that
// are not managers. One of those rendering as a manager card would break every read on it.
describe("filterToManagers", () => {
  const candidate = (manager: string, product?: "stable" | "volatile"): DiscoveredManager => ({
    manager: manager as Address,
    product,
  });

  it("keeps entries whose ORACLE_TYPE is one of the two products, and tags them", async () => {
    const client = { readContract: vi.fn(async (args: any) => (args.address === M1 ? 3000n : 3001n)) };
    const out = await filterToManagers(client, [candidate(M1), candidate(M2)]);
    expect(out).toEqual([
      { manager: M1, product: "stable" },
      { manager: M2, product: "volatile" },
    ]);
  });

  it("drops a foreign wNFT — unknown tag, or no ORACLE_TYPE() at all", async () => {
    const client = {
      readContract: vi.fn(async (args: any) => {
        if (args.address === M1) return 2000n; // some other Envelop wrap
        throw new Error("execution reverted"); // not even the right interface
      }),
    };
    expect(await filterToManagers(client, [candidate(M1), candidate(M2)])).toEqual([]);
  });

  it("trusts a product the oracle already reported and spends no call on it", async () => {
    const client = { readContract: vi.fn() };
    const out = await filterToManagers(client, [candidate(M1, "volatile")]);
    expect(out).toEqual([{ manager: M1, product: "volatile" }]);
    expect(client.readContract).not.toHaveBeenCalled();
  });

  it("returns [] fast for an empty list without reading", async () => {
    const client = { readContract: vi.fn() };
    expect(await filterToManagers(client, [])).toEqual([]);
    expect(client.readContract).not.toHaveBeenCalled();
  });
});
