import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Serves the agent skill as MCP RESOURCES, so the operating manual travels with the server.
//
// Why at all: the skill is normally installed separately (plugin, `npx skills add`, a zip upload — see
// mcp/README.md). A client that has only the server therefore has the tools and none of the rules. These
// resources close that gap and, unlike an installed copy, they are always the manual for THIS version.
//
// What this is NOT: a registered skill. No client discovers a skill through resources — `skill://` +
// `skills/list` is an unmerged MCP SEP, and Claude Code deliberately does not register resource-served
// skills as invocable. The only thing that points an agent here is the server's `instructions` string
// (the Blockscout pattern), which is why the scheme below is a vendor scheme rather than `skill://`.

export const SKILL_NAME = "depilot";
export const SCHEME = "depilot-operator://skill/";
// The names before the rebrand (task_322). An installed skill or a client that remembers the old URIs still
// reads them: both servers answer the old scheme through a resource template, which resources/list does not
// enumerate, so an agent sees each file once.
export const LEGACY_SKILL_NAME = "envelop-mcp-lp";
export const LEGACY_SCHEME = "envelop-mcp-lp://skill/";

/** `references/tools.md` out of `<legacy scheme>references/tools.md`, or null when it is not a served file. */
export function legacySkillFile(href: string, legacyScheme: string): string | null {
  if (!href.startsWith(legacyScheme)) return null;
  const rel = href.slice(legacyScheme.length);
  return (SKILL_FILES as readonly string[]).includes(rel) ? rel : null;
}

// SKILL.md first: it is the entry point, and everything else is reached from its links.
export const SKILL_FILES = [
  "SKILL.md",
  "references/product.md",
  "references/setup.md",
  "references/tools.md",
  "references/errors.md",
  "references/wallet.md",
  "references/autopilot.md",
  "references/executor.md",
] as const;

export const SKILL_TITLES: Record<string, string> = {
  "SKILL.md": "depilot skill — entry point (read this first)",
  "references/product.md": "What a manager is: lifecycle, roles, fees, deep links",
  "references/setup.md": "Install and connect the server; where it can run; first run",
  "references/tools.md": "Every tool: parameters, defaults, result shapes",
  "references/errors.md": "Every policy reason and revert errorName, with the fix",
  "references/wallet.md": "Operator keystores: create, adopt, hot-swap, rotate",
  "references/autopilot.md": "Autopilot: strategies, the run executor, a session as the brain",
  "references/executor.md": "The cloud executor: Depilot runs a manager as its operator for prepaid USDC",
};

/** The first candidate directory that actually holds a SKILL.md, or null. */
export function findSkillDir(candidates: readonly string[]): string | null {
  return candidates.find((dir) => existsSync(join(dir, "SKILL.md"))) ?? null;
}

// Two candidates because the file lands in two different places and neither is negotiable:
//   published  <pkg>/dist/server.mjs   → skill at <pkg>/plugin/skills/<name>/  (files: ["dist/","plugin/"])
//   from source mcp/server.ts (tsx)    → skill at mcp/plugin/skills/<name>/
// Inlining the markdown into the esbuild bundle would be tidier for the first case and break the second
// (tsx cannot import .md at all), splitting dev and prod in exactly the code that serves documentation.
//
// The hosted read server (insight/) serves the SAME files under its own scheme — one skill, two
// servers, so an agent that has only the hosted one is not left with tools and no rules. It has its own
// candidates (insight/skill.ts) and imports the readers below rather than copying them.
const here = dirname(fileURLToPath(import.meta.url));
export const skillDir: string | null = findSkillDir([
  join(here, "plugin", "skills", SKILL_NAME),
  join(here, "..", "plugin", "skills", SKILL_NAME),
]);

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;

/**
 * SKILL.md is served WITHOUT its YAML frontmatter — that block is install-time metadata for a skill
 * loader (name, description, version), noise to an agent that is reading the file as a document.
 * Every other file is served byte-for-byte.
 */
export function readSkillFileFrom(dir: string, rel: string): string {
  const text = readFileSync(join(dir, rel), "utf8");
  return rel === "SKILL.md" ? text.replace(FRONTMATTER, "").trimStart() : text;
}

export function readSkillFile(rel: string): string {
  if (!skillDir) throw new Error(`skill files not found next to ${here}`);
  return readSkillFileFrom(skillDir, rel);
}

/** `metadata.version` out of the frontmatter, for an `instructions` string. Never throws. */
export function skillVersionOf(dir: string | null): string | null {
  if (!dir) return null;
  try {
    const fm = FRONTMATTER.exec(readFileSync(join(dir, "SKILL.md"), "utf8"))?.[1] ?? "";
    return /^\s+version:\s*"?(\d+\.\d+\.\d+)"?/m.exec(fm)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function skillVersion(): string | null {
  return skillVersionOf(skillDir);
}

/**
 * Server `instructions`: the ONLY mechanism that gets an agent to the resources above. Phrased like
 * Blockscout's (use the copy you already have; otherwise fetch this URI; resolve reference paths as
 * scheme + path) because that is the wording agents meet in the wild.
 */
export function instructions(serverVersion: string): string {
  const v = skillVersion();
  return (
    `depilot-operator ${serverVersion} (formerly envelop-mcp-lp) — operator access to Depilot Uniswap v4 LP managers ` +
    `(StableLPManager / VolatileLPManager). Every execute_* call spends real gas and moves real funds.\n\n` +
    `Operating rules, the propose→execute loop, raw-base-unit amounts, the policy reason vocabulary and ` +
    `the product explanation live in the \`${SKILL_NAME}\` skill${v ? ` (version ${v})` : ""}. If a copy ` +
    `is already loaded in your context, use that copy. If not, fetch the entry point from ` +
    `\`${SCHEME}SKILL.md\` over MCP resources before the first execute_* call.\n\n` +
    `When SKILL.md mentions a reference path such as \`references/tools.md\`, resolve it as \`${SCHEME}\` ` +
    `plus that path over MCP resources.`
  );
}
