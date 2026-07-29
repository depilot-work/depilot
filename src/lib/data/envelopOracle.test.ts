import { describe, it, expect } from "vitest";
import { toDiscoveredManagers } from "./envelopOracle";

// The endpoint's 200 response has no schema in the OpenAPI document, so these fixtures pin what the
// mapper accepts rather than what the API promises. When the live shape is known, replace them with
// a captured response — the assertions should survive unchanged.

const MANAGER = "0x9f7E19B7A3fe5e767C515203446eb9A99A104970";
const OTHER = "0xb70Ec5C94a352646B210BC1c538B151Aa24D1E0D";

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
