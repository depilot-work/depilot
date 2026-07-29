import { describe, it, expect, vi, afterEach } from "vitest";
import { envelopApiBase, fetchOwnedManagers, toOracleManagers } from "./envelopOracle";

// The 200 response has no schema in the OpenAPI document, so LIVE_* below are real records, trimmed,
// from GET /v2/managers/0xB729…93B2 — one LP manager and one of the older v2 smart wallets that
// share the endpoint.

const LIVE_MANAGER = {
  chain_id: 130,
  manager_address: "0x9f7e19b7a3fe5e767c515203446eb9a99a104970",
  implementation: "0xd1a8980a0d4881c1e6594ac08b244be3b2310540",
  oracle_type: 3000,
  manager_type: "StableLPManager",
  created_block: 486400923,
  create_tx: "0x18b632431a310a9dd8f7d63741e06d08a86e1363c6fd43e0abbbfa53d0e318fc",
  owner: "0xb72993ebb94dc20e4140afc99a4bc5e42d3d93b2",
};

const LIVE_SMART_WALLET = { ...LIVE_MANAGER, manager_address: "0x7a4bbc2125c831faeb8026b7f04cef53a6eb30ae", chain_id: 1, oracle_type: 2002, manager_type: "WNFTV2Envelop721" };

describe("toOracleManagers", () => {
  it("maps a real record, taking the product from the oracle type", () => {
    expect(toOracleManagers([LIVE_MANAGER])).toEqual([
      {
        chainId: 130,
        manager: "0x9f7e19b7a3fe5e767c515203446eb9a99a104970",
        implementation: "0xd1a8980a0d4881c1e6594ac08b244be3b2310540",
        product: "stable",
        blockNumber: 486400923n,
      },
    ]);
  });

  it("reads the volatile tag", () => {
    const [m] = toOracleManagers([{ ...LIVE_MANAGER, oracle_type: 3001 }]);
    expect(m.product).toBe("volatile");
  });

  it("drops the v2 smart wallets that share this endpoint", () => {
    // On a real wallet these outnumber the managers several times over; without this filter they
    // would render as manager cards and break every read made against them.
    expect(toOracleManagers([LIVE_SMART_WALLET])).toEqual([]);
  });

  it("drops entries it cannot map", () => {
    expect(
      toOracleManagers([
        { ...LIVE_MANAGER, manager_address: "not-an-address" },
        { ...LIVE_MANAGER, chain_id: undefined },
        { ...LIVE_MANAGER, chain_id: 0 },
        { ...LIVE_MANAGER, oracle_type: undefined },
        null,
        "nonsense",
      ]),
    ).toEqual([]);
  });

  it("keeps the same address on two chains — the factory is deterministic", () => {
    const out = toOracleManagers([LIVE_MANAGER, { ...LIVE_MANAGER, chain_id: 42161 }]);
    expect(out.map((m) => m.chainId)).toEqual([130, 42161]);
  });

  it("dedupes the same manager on the same chain, case-insensitively", () => {
    const out = toOracleManagers([
      LIVE_MANAGER,
      { ...LIVE_MANAGER, manager_address: LIVE_MANAGER.manager_address.toUpperCase().replace("0X", "0x") },
    ]);
    expect(out).toHaveLength(1);
  });

  it("survives a non-array payload", () => {
    expect(toOracleManagers({ detail: "nope" })).toEqual([]);
    expect(toOracleManagers(null)).toEqual([]);
    expect(toOracleManagers([])).toEqual([]);
  });

  it("leaves implementation undefined when it is unusable", () => {
    const [m] = toOracleManagers([{ ...LIVE_MANAGER, implementation: "junk" }]);
    expect(m.implementation).toBeUndefined();
  });
});

afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const OWNER = "0xB72993EbB94dc20E4140AFc99A4BC5E42D3d93B2" as const;

describe("envelopApiBase", () => {
  it("defaults to the public host and trims a trailing slash from the override", () => {
    expect(envelopApiBase()).toBe("https://api.envelop.is");
    vi.stubEnv("ENVELOP_API_URL", "http://localhost:3399/");
    expect(envelopApiBase()).toBe("http://localhost:3399");
    vi.unstubAllEnvs();
  });
});

describe("fetchOwnedManagers", () => {
  it("requests the owner's managers and maps them", async () => {
    const fetchMock = vi.fn(async (_url: string) => ok([LIVE_MANAGER, LIVE_SMART_WALLET]));
    vi.stubGlobal("fetch", fetchMock);
    const out = await fetchOwnedManagers(OWNER);
    expect(fetchMock.mock.calls[0][0]).toBe(`https://api.envelop.is/v2/managers/${OWNER}`);
    expect(out.map((m) => m.chainId)).toEqual([130]); // the 2002 wallet is filtered out
  });

  it("propagates a non-200 so the route can answer `unsupported` and the client falls back", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    await expect(fetchOwnedManagers(OWNER)).rejects.toThrow(/503/);
  });

  it("returns an empty list for a wallet that owns nothing — a real answer, not a failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok([])));
    await expect(fetchOwnedManagers(OWNER)).resolves.toEqual([]);
  });
});
