import { describe, it, expect, vi, afterEach } from "vitest";
import { envelopApiBase, fetchUserWnfts, indexedChains, toDiscoveredManagers } from "./envelopOracle";

// The endpoint's 200 response has no schema in the OpenAPI document, so these fixtures pin what the
// mapper accepts. LIVE_ENTRY below is a real record, trimmed, from
// GET /wnft/721/user/42161/0xB729…93B2 — the remaining cases cover spellings we tolerate but have
// not seen.

const MANAGER = "0x9f7E19B7A3fe5e767C515203446eb9A99A104970";
const OTHER = "0xb70Ec5C94a352646B210BC1c538B151Aa24D1E0D";

// Verbatim field names and value types from the live API (note `blocknumber` as one word, `token_id`
// as a string, and no oracle-type field at all — the product has to be confirmed on-chain).
const LIVE_ENTRY = {
  contract_address: "0x60723973abf3bbc2ce7eb4400b728390d55e264b",
  token_id: "1",
  owner: "0xb72993ebb94dc20e4140afc99a4bc5e42d3d93b2",
  blocknumber: 486400923,
  is_burned: false,
  asset_type: 3,
  sale_status: "1",
  token_uri: "data:application/json;base64,eyJuYW1lIjoi…",
};

describe("toDiscoveredManagers — live response shape", () => {
  it("maps a real record from the Arbitrum endpoint", () => {
    expect(toDiscoveredManagers([LIVE_ENTRY])).toEqual([
      {
        manager: "0x60723973abf3bbc2ce7eb4400b728390d55e264b",
        product: undefined, // the payload carries no oracle type — filterToManagers confirms it
        blockNumber: 486400923n,
      },
    ]);
  });

  it("skips a burned wNFT", () => {
    expect(toDiscoveredManagers([{ ...LIVE_ENTRY, is_burned: true }])).toEqual([]);
  });
});

describe("toDiscoveredManagers", () => {
  it("maps a record and reads the product from the oracle type", () => {
    const out = toDiscoveredManagers([
      { contract_address: MANAGER, token_id: 1, oracle_type: 3000, block_number: 123 },
    ]);
    expect(out).toEqual([{ manager: MANAGER, product: "stable", blockNumber: 123n }]);
  });

  it("accepts the alternative field spellings", () => {
    const out = toDiscoveredManagers([{ contractAddress: MANAGER, tokenId: "1", envelopOracleType: "3001" }]);
    expect(out).toEqual([{ manager: MANAGER, product: "volatile", blockNumber: undefined }]);
  });

  it("leaves the product undefined when the payload carries no type", () => {
    // Never guess: the product picks the ABI for every later write, so an unknown one must stay
    // unknown and be confirmed on-chain by filterToManagers.
    const [m] = toDiscoveredManagers([{ address: MANAGER, token_id: 1 }]);
    expect(m.manager).toBe(MANAGER);
    expect(m.product).toBeUndefined();
  });

  it("drops wNFTs that are not managers", () => {
    expect(
      toDiscoveredManagers([
        { contract_address: MANAGER, token_id: 7 }, // managers are singleton token id 1
        { contract_address: OTHER, token_id: 1, oracle_type: 2000 }, // some other Envelop wrap
        { contract_address: "not-an-address", token_id: 1 },
        { token_id: 1 }, // no address at all
        null,
        "nonsense",
      ]),
    ).toEqual([]);
  });

  it("dedupes by address, case-insensitively", () => {
    const out = toDiscoveredManagers([
      { contract_address: MANAGER, token_id: 1, oracle_type: 3000 },
      { contract_address: MANAGER.toLowerCase(), token_id: 1, oracle_type: 3000 },
    ]);
    expect(out).toHaveLength(1);
  });

  it("returns nothing for an empty list", () => {
    expect(toDiscoveredManagers([])).toEqual([]);
  });
});

// Network-facing helpers, with fetch stubbed — same approach as exploreGateway.test.ts.
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("envelopApiBase", () => {
  it("defaults to the public host and trims a trailing slash from the override", () => {
    expect(envelopApiBase()).toBe("https://api.envelop.is");
    vi.stubEnv("ENVELOP_API_URL", "http://localhost:3399/");
    expect(envelopApiBase()).toBe("http://localhost:3399");
    vi.unstubAllEnvs();
  });
});

describe("indexedChains", () => {
  it("returns the chain ids the oracle reports", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ok([{ chainid: 1 }, { chainid: 42161 }, { chainid: 11155111 }])),
    );
    expect([...(await indexedChains())].sort((a, b) => a - b)).toEqual([1, 42161, 11155111]);
  });

  it("throws on a non-200, so the caller falls back instead of assuming no coverage", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 403 })));
    await expect(indexedChains()).rejects.toThrow(/403/);
  });

  it("throws on an unexpected payload rather than reporting an empty coverage set", async () => {
    // Silently returning {} here would pin every chain to the log scan for an hour of cache.
    vi.stubGlobal("fetch", vi.fn(async () => ok({ detail: "unauthorised" })));
    await expect(indexedChains()).rejects.toThrow();
    vi.stubGlobal("fetch", vi.fn(async () => ok([])));
    await expect(indexedChains()).rejects.toThrow();
  });

  it("ignores malformed rows", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok([{ chainid: 1 }, { chainid: "x" }, {}, { chainid: 0 }])));
    expect([...(await indexedChains())]).toEqual([1]);
  });
});

describe("fetchUserWnfts", () => {
  const OWNER = "0xB72993EbB94dc20E4140AFc99A4BC5E42D3d93B2" as const;

  it("stops at the first short page", async () => {
    const fetchMock = vi.fn(async (_url: string) => ok([{ contract_address: "0x1" }]));
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchUserWnfts(42161, OWNER)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain(`/wnft/721/user/42161/${OWNER}`);
  });

  it("walks pages while they come back full", async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ contract_address: `0x${i}` }));
    const fetchMock = vi.fn(async (url: string) => ok(url.includes("page=1") ? full : [{ contract_address: "0xlast" }]));
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchUserWnfts(42161, OWNER)).toHaveLength(101);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("accepts a paginated envelope as well as a bare array", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok({ items: [{ contract_address: "0x1" }] })));
    expect(await fetchUserWnfts(1, OWNER)).toHaveLength(1);
  });

  it("yields nothing for an unrecognised payload instead of throwing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok({ detail: "something else" })));
    expect(await fetchUserWnfts(1, OWNER)).toEqual([]);
  });

  it("propagates a non-200 so the route reports `unsupported`", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    await expect(fetchUserWnfts(1, OWNER)).rejects.toThrow(/500/);
  });
});
