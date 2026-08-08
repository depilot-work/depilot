import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FAQ_ITEMS } from "./landing";

// public/llms-full.txt carries a hand-maintained copy of the FAQ for crawlers and assistants, and
// hand-maintained copies drift: before this test it had gone stale by two whole items and several
// answers still described a stablecoin-only product, months after the landing stopped being one
// (tasks/task_042_skill_distribution.md:98-99 filed exactly this class of rot). Nothing in the build
// regenerates it, so this is the guard: change FAQ_ITEMS, and the text file has to follow.
//
// Typography is normalised on both sides on purpose. landing.ts uses typographic quotes because it
// renders into HTML; the .txt file is plain text for machines and uses straight ones. That difference
// is fine; a different sentence is not.
const normalize = (s: string) =>
  s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').trim();

function faqFromLlmsFull(): { q: string; a: string }[] {
  const text = readFileSync(resolve(__dirname, "../../public/llms-full.txt"), "utf8");
  // The FAQ runs from its own heading to the next one.
  const section = text.split("\n## FAQ\n")[1]?.split("\n## ")[0];
  if (!section) throw new Error("llms-full.txt has no ## FAQ section");
  return [...section.matchAll(/^Q: (.+)\nA: (.+)$/gm)].map((m) => ({ q: m[1], a: m[2] }));
}

describe("llms-full.txt FAQ", () => {
  it("matches FAQ_ITEMS exactly, question for question and answer for answer", () => {
    expect(faqFromLlmsFull()).toEqual(
      FAQ_ITEMS.map((f) => ({ q: normalize(f.q), a: normalize(f.a) })),
    );
  });
});

describe("FAQ_ITEMS", () => {
  it("has no duplicate questions — they are the React keys and the JSON-LD identity", () => {
    expect(new Set(FAQ_ITEMS.map((f) => f.q)).size).toBe(FAQ_ITEMS.length);
  });

  it("keeps answers plain text, because they are inlined into the FAQPage schema", () => {
    for (const { q, a } of FAQ_ITEMS) {
      expect(a, q).not.toMatch(/<[a-z/]/i);
    }
  });
});
