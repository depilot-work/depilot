#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The part of the Envelop skill the Hero chat answers from (task_255): references/product.md, cut into its
// `## ` sections. Committed as src/content/skillCorpus.generated.json because the server image does not carry
// mcp/ and the chat must not read files at runtime; src/lib/server/siteCorpus.test.ts re-runs buildSkillCorpus
// and fails when the skill changed and this was not re-run (`npm run gen:site-corpus`).
//
// Only product.md, on purpose (decision by stack-advisor 2026-11-14): it explains the product to a person.
// SKILL.md's operator loop, tools.md, errors.md, setup.md, wallet.md and autopilot.md teach an agent that
// holds a key — a visitor needs none of it, and it would teach the chat to answer as an operator.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SKILL_PRODUCT = "mcp/plugin/skills/envelop-mcp-lp/references/product.md";
const DOC_URL = "https://gitlab.com/envelop/protocol-v2/stablelp-ui/-/blob/master/" + SKILL_PRODUCT;

/** GitLab's heading anchor: lower case, punctuation out, spaces to dashes. */
const anchor = (title) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N} -]/gu, "")
    .trim()
    .replace(/ /g, "-");

const slug = (title) => anchor(title).split("-").filter(Boolean).slice(0, 4).join("_");

export function buildSkillCorpus(md) {
  const sections = [];
  for (const block of md.split(/^## /m).slice(1)) {
    const nl = block.indexOf("\n");
    const title = block.slice(0, nl).trim();
    const text = block.slice(nl + 1).trim();
    sections.push({ id: `skill_${slug(title)}`, title, url: `${DOC_URL}#${anchor(title)}`, text });
  }
  return sections;
}

export const OUT = "src/content/skillCorpus.generated.json";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sections = buildSkillCorpus(readFileSync(join(root, SKILL_PRODUCT), "utf8"));
  writeFileSync(join(root, OUT), JSON.stringify(sections, null, 1) + "\n");
  console.log(`gen-site-corpus: ${sections.length} sections → ${OUT}`);
}
