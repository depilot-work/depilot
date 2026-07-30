import { describe, it, expect } from "vitest";
import { ORACLE_TYPE, productFromOracleType } from "./product";

describe("productFromOracleType", () => {
  it("maps the two tags this build ships", () => {
    expect(productFromOracleType(ORACLE_TYPE.stable)).toBe("stable");
    expect(productFromOracleType(ORACLE_TYPE.volatile)).toBe("volatile");
    expect(productFromOracleType(3000)).toBe("stable");
    expect(productFromOracleType(3001)).toBe("volatile");
  });

  // The regression this exists for: it used to return "stable" for ANY tag that was not 3001, which was
  // safe only while exactly two products existed. OpenVolatileLPManager ships as 3002, and calling it
  // stable would pick the Stable ABI and mis-encode `allocate`.
  it("refuses a tag it does not know instead of guessing stable", () => {
    expect(productFromOracleType(3002)).toBeUndefined();
    expect(productFromOracleType(2002)).toBeUndefined(); // an older v2 smart wallet
    expect(productFromOracleType(0)).toBeUndefined();
    expect(productFromOracleType(9999n)).toBeUndefined();
  });
});
