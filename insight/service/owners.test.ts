import { afterEach, describe, expect, it, vi } from "vitest";
import { listOwnedManagers } from "./owners.js";
import { NoSourceAnswered } from "../sources/types.js";

const OWNER = "0xB72993EbB94dc20E4140AFc99A4BC5E42D3d93B2";

// The live oracle's row shape (2026-10-27): LP managers mixed with the wallet's plain v2 wNFTs.
const row = (chain: number, addr: string, type: number, extra: Record<string, unknown> = {}) => ({
  chain_id: chain,
  manager_address: addr,
  implementation: "0xb09216a959cd9444f00cb6aabd207bb7b435d223",
  oracle_type: type,
  created_block: 26245805,
  owner: OWNER.toLowerCase(),
  ...extra,
});

describe("listOwnedManagers", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the LP managers, drops the wallet's other wNFTs, and links each to the app", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json([
          row(1, "0x7a4bbc2125c831faeb8026b7f04cef53a6eb30ae", 2002),
          row(1, "0x66607df8a51965c7c2fc7dda8bef1b8b95c85991", 3001),
          row(42161, "0x8330c4bfb80a4016246ece8120668aae230577d0", 3000),
        ]),
      ),
    );
    const r = await listOwnedManagers(OWNER);
    expect(r.source).toBe("oracle");
    expect(r.managers.map((m) => [m.chainId, m.product])).toEqual([
      [1, "volatile"],
      [42161, "stable"],
    ]);
    expect(r.managers[0]).toMatchObject({
      createdBlock: 26245805,
      url: "https://unisafe.envelop.is/manager/1/0x66607df8a51965c7c2fc7dda8bef1b8b95c85991",
    });
  });

  it("an owner of nothing is an empty list, not an error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));
    expect((await listOwnedManagers(OWNER)).managers).toEqual([]);
  });

  it("an oracle that cannot answer is an error — never an empty list", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("bad gateway", { status: 502 })));
    const err = await listOwnedManagers(OWNER).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NoSourceAnswered);
    expect((err as NoSourceAnswered).notFound).toBe(false); // → 503 at the HTTP layer, not 404
    expect((err as NoSourceAnswered).message).toMatch(/envelop oracle 502/);
  });
});
