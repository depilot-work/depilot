import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

// The environment has to be able to say "these chains and no others". Merging over a default map can
// only add or rename, never drop — and a chain that cannot be dropped keeps answering from whatever
// rows an earlier backfill left in its schema.
describe("INSIGHT_SCHEMAS", () => {
  const env = (v?: string) => ({ ...(v === undefined ? {} : { INSIGHT_SCHEMAS: v }) }) as NodeJS.ProcessEnv;

  it("is the whole list when set, not an overlay", () => {
    expect(loadConfig(env("1:eth,130:uni")).schemas).toEqual({ 1: "eth", 130: "uni" });
  });

  it("keeps the built-in map when unset", () => {
    expect(loadConfig(env()).schemas).toEqual({ 1: "eth", 130: "uni", 8453: "base", 42161: "arb" });
  });

  it("treats an empty value as unset rather than as an empty list", () => {
    // A variable left blank in an env file is a deployment that never configured it, not one that asked
    // for no chains at all — and reading it as "no chains" would silently disable the index.
    expect(loadConfig(env("  ")).schemas).toEqual({ 1: "eth", 130: "uni", 8453: "base", 42161: "arb" });
  });

  it("skips malformed pairs and keeps the rest", () => {
    expect(loadConfig(env("1:eth,nonsense,:orphan,130:uni")).schemas).toEqual({ 1: "eth", 130: "uni" });
  });

  it("trims the schema name", () => {
    expect(loadConfig(env("1: eth ")).schemas).toEqual({ 1: "eth" });
  });
});
