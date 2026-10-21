import { describe, expect, it } from "vitest";
import { parseStats } from "@/lib/server/managerMeta";

const uri = (attributes: { trait_type: string; value: string }[]) =>
  `data:application/json;base64,${Buffer.from(JSON.stringify({ name: "m", attributes })).toString("base64")}`;

describe("parseStats", () => {
  it("reads v2.2's two sums", () => {
    const s = parseStats(
      uri([
        { trait_type: "Open Positions", value: "2" },
        { trait_type: "Pricing", value: "reference pools" },
        { trait_type: "Liquidity (USD)", value: "99.25" },
        { trait_type: "Unclaimed Fees (USD)", value: "0.41" },
      ]),
    );
    expect(s).toEqual({ positions: 2, liquidityUsdLabel: "99.25", feesUsdLabel: "0.41" });
  });

  it("falls back to the old descriptor's Total Value", () => {
    const s = parseStats(uri([{ trait_type: "Open Positions", value: "1" }, { trait_type: "Total Value (USD)", value: "12.00" }]));
    expect(s).toEqual({ positions: 1, liquidityUsdLabel: "12.00" });
  });

  // Unpriced or truncated: v2.2 leaves both sums out. The count is still true and still shown.
  it("keeps the position count when the sums are absent", () => {
    expect(parseStats(uri([{ trait_type: "Open Positions", value: "3" }, { trait_type: "Pricing", value: "unpriced" }]))).toEqual({
      positions: 3,
    });
  });

  it("is null without a usable count or a data URI", () => {
    expect(parseStats(uri([{ trait_type: "Liquidity (USD)", value: "1.00" }]))).toBeNull();
    expect(parseStats("https://example.com/1.json")).toBeNull();
    expect(parseStats(undefined)).toBeNull();
  });
});
