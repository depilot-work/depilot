import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";

// task_329: the install command on /agents adds the `depilot` marketplace (depilot.work serves the catalog
// under that name, scripts/gen-agent-dist.mjs), so the auto-update hint must name it too. And the relayer
// takes x402 USDC on Base or Arbitrum only (insight/relayer.ts), while managers are created on three chains.
const source = readFileSync(resolve(__dirname, "page.tsx"), "utf8").replace(/\s+/g, " ");

describe("/agents plugin and create_manager texts", () => {
  it("auto-update hint names the depilot marketplace", () => {
    expect(source).toContain("install depilot@depilot");
    expect(source).toContain("Marketplaces → depilot");
    expect(source).not.toContain("Marketplaces → envelop →");
  });

  it("create_manager separates creation chains from payment chains", () => {
    expect(source).toContain(
      "A Manager created for you on Base, Arbitrum or Unichain by the Depilot relayer, paid ~$0.10 in USDC through x402 on Base or Arbitrum.",
    );
    expect(source).not.toContain("x402 (Base, Arbitrum, Unichain)");
  });
});
