import { describe, it, expect, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, getAddress, type Address } from "viem";
import { fetchManagersByOwner, filterByCurrentOwner, STABLELP_CREATED_EVENT, type DiscoveredManager } from "./managers";

const FACTORY = "0xfactory0000000000000000000000000000000000" as const; // param only — never decoded
const OWNER = "0x1111111111111111111111111111111111111111" as const;
const DEAD = "0x000000000000000000000000000000000000dEaD" as const;
const M1 = "0xaaa1111111111111111111111111111111111111" as const;
const M2 = "0xbbb2222222222222222222222222222222222222" as const;

// A real encoded StableLPManagerCreated log (manager+owner indexed → topics; nonce → data). The
// block number is a log field, not an arg. Matches what fetchManagersByOwner now decodes.
const log = (manager: `0x${string}`, blockNumber: bigint, nonce = 0n) => ({
  topics: encodeEventTopics({ abi: [STABLELP_CREATED_EVENT], eventName: "StableLPManagerCreated", args: { manager, owner: OWNER } }),
  data: encodeAbiParameters([{ type: "uint256" }], [nonce]),
  blockNumber,
});

describe("fetchManagersByOwner", () => {
  it("maps logs, captures blockNumber, and dedupes by manager", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => 500n),
      getLogs: vi.fn(async () => [log(M1, 10n), log(M2, 20n), log(M1, 30n)]),
    };
    const out = await fetchManagersByOwner(client, FACTORY, OWNER, { fromBlock: 0n });
    expect(client.getLogs).toHaveBeenCalledTimes(1);
    expect(out.map((m) => m.manager)).toEqual([getAddress(M1), getAddress(M2)]);
    expect(out[0].blockNumber).toBe(10n);
  });

  it("drops undecodable logs (wrong/garbage topics)", async () => {
    const client = {
      getBlockNumber: vi.fn(async () => 100n),
      // Second entry has empty topics → decodeEventLog throws → dropped.
      getLogs: vi.fn(async () => [log(M1, 1n), { data: "0x" as const, topics: [] as const, blockNumber: 2n }]),
    };
    const out = await fetchManagersByOwner(client, FACTORY, OWNER);
    expect(out).toHaveLength(1);
  });

  it("falls back to chunked paging when the full-range getLogs throws", async () => {
    let call = 0;
    const client = {
      getBlockNumber: vi.fn(async () => 15_000n),
      getLogs: vi.fn(async () => {
        call += 1;
        if (call === 1) throw new Error("range too wide");
        // chunked calls (chunk default 10k → ranges [0,9999],[10000,15000])
        return call === 2 ? [log(M1, 5n)] : [log(M2, 12_000n)];
      }),
    };
    const out = await fetchManagersByOwner(client, FACTORY, OWNER, { fromBlock: 0n });
    expect(call).toBeGreaterThan(1); // retried in chunks
    expect(out.map((m) => m.manager)).toEqual([getAddress(M1), getAddress(M2)]);
  });
});

describe("filterByCurrentOwner", () => {
  const mk = (manager: string): DiscoveredManager => ({
    manager: manager as Address,
    owner: OWNER as Address,
    nonce: 0n,
    blockNumber: 1n,
  });

  it("keeps managers still owned, drops ones transferred/burned to another address", async () => {
    const client = {
      // M1 still owned by OWNER; M2 burned to the dead address.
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
