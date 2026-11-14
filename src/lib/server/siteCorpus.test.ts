import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSkillCorpus, OUT, SKILL_PRODUCT } from "../../../scripts/gen-site-corpus.mjs";
import { CORPUS, CORPUS_TEXT, SOURCE_IDS } from "./siteCorpus";
import { FAQ_ITEMS } from "@/content/landing";

// task_255: the Hero chat answers from this corpus, so it must follow the skill and the FAQ it is cut from.
const root = join(__dirname, "../../..");

describe("site corpus", () => {
  it("is the skill's product.md as it is now (run `npm run gen:site-corpus` after editing the skill)", () => {
    const fresh = buildSkillCorpus(readFileSync(join(root, SKILL_PRODUCT), "utf8"));
    expect(JSON.parse(readFileSync(join(root, OUT), "utf8"))).toEqual(fresh);
  });

  it("carries every landing FAQ, the product sections and the site facts, with unique ids", () => {
    expect(new Set(SOURCE_IDS).size).toBe(SOURCE_IDS.length);
    expect(CORPUS.filter((s) => s.id.startsWith("faq_"))).toHaveLength(FAQ_ITEMS.length);
    expect(SOURCE_IDS).toContain("skill_the_one_paragraph_version");
    expect(SOURCE_IDS).toContain("site_agents");
  });

  it("explains what a manager is — the question that had no answer before", () => {
    expect(CORPUS_TEXT).toMatch(/A \*\*Manager\*\* is a smart-contract wallet/);
  });

  it("stays small enough to send whole (≈25 KB)", () => {
    expect(CORPUS_TEXT.length).toBeLessThan(40_000);
  });

  it("links only to this site or to the public skill source", () => {
    for (const s of CORPUS) expect(s.url).toMatch(/^(\/|https:\/\/gitlab\.com\/envelop\/protocol-v2\/stablelp-ui\/)/);
  });
});
