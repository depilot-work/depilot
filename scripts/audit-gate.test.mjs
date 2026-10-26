import { describe, expect, it } from "vitest";
import { advisoriesOf, evaluate } from "./audit-gate.mjs";

// task_214: acceptance is per directory and per advisory id, not by package name in every lockfile.

const ZOD3 = "GHSA-mrhx-c7xc-m3w5";
const adv = (id, severity = "high") => ({ source: 1, name: "zod", url: `https://github.com/advisories/${id}`, severity });
const report = (vulns) => ({ vulnerabilities: vulns });
const zod = (...ids) => ({ zod: { severity: "high", via: ids.map((id) => adv(id)) } });
const accepted = [{ dir: ".", name: "zod", advisories: [ZOD3], reason: "r", clearedBy: "c" }];

describe("audit-gate (task_214)", () => {
  it("blocks a zod high in mcp/ although zod is accepted in the root", () => {
    const r = evaluate([{ dir: "mcp", report: report(zod(ZOD3)) }], accepted);
    expect(r.ok).toEqual([]);
    expect(r.blocking).toEqual([expect.objectContaining({ dir: "mcp", name: "zod", unaccepted: [ZOD3], partly: false })]);
  });

  it("accepts the same advisory in the root and names it", () => {
    const r = evaluate([{ dir: ".", report: report(zod(ZOD3)) }], accepted);
    expect(r.blocking).toEqual([]);
    expect(r.ok).toEqual([expect.objectContaining({ dir: ".", name: "zod", advisories: [ZOD3] })]);
  });

  it("blocks a second advisory on an accepted package", () => {
    const r = evaluate([{ dir: ".", report: report(zod(ZOD3, "GHSA-new0-0000-0000")) }], accepted);
    expect(r.blocking).toEqual([expect.objectContaining({ name: "zod", unaccepted: ["GHSA-new0-0000-0000"], partly: true })]);
  });

  it("follows a transitive package to the advisories it is vulnerable through, ignoring moderate ones and cycles", () => {
    const vulns = {
      "@wagmi/connectors": { severity: "high", via: ["@reown/appkit"] },
      "@reown/appkit": { severity: "high", via: ["zod", "@wagmi/connectors"] },
      zod: { severity: "high", via: [adv(ZOD3), adv("GHSA-mod0-0000-0000", "moderate")] },
    };
    expect(advisoriesOf(vulns, "@wagmi/connectors")).toEqual([ZOD3]);
    const all = [...accepted, { dir: ".", name: "@reown/appkit", advisories: [ZOD3] }, { dir: ".", name: "@wagmi/connectors", advisories: [ZOD3] }];
    expect(evaluate([{ dir: ".", report: report(vulns) }], all).blocking).toEqual([]);
  });

  it("ignores what is below high", () => {
    const r = evaluate([{ dir: "insight", report: report({ x: { severity: "moderate", via: [adv("GHSA-x")] } }) }], accepted);
    expect(r).toEqual({ ok: [], blocking: [] });
  });
});
