import { describe, expect, it } from "vitest";
import { SCHEME, SKILL_FILES, instructions, readSkillFile, skillDir } from "./skill.js";

describe("the skill, served by the hosted server", () => {
  it("finds the one skill directory from a source checkout", () => {
    expect(skillDir).toMatch(/mcp\/plugin\/skills\/depilot$/);
  });

  it("serves every file, and SKILL.md without its frontmatter", () => {
    for (const rel of SKILL_FILES) expect(readSkillFile(rel).length, rel).toBeGreaterThan(200);
    const entry = readSkillFile("SKILL.md");
    expect(entry.startsWith("---")).toBe(false);
    expect(entry).toMatch(/^# Depilot LP managers/);
  });

  // The pointer is the only thing that gets an agent to the resources, and for a client with nothing else
  // it is also the only statement of what this server is not.
  it("tells a client what is here, what is not, where the rest lives, and how to read the skill", () => {
    const text = instructions("0.2.0");
    expect(text).toContain(`${SCHEME}SKILL.md`);
    expect(text).toContain("references/");
    expect(text).toMatch(/cannot sign/);
    expect(text).toContain("depilot-operator");
    expect(text).toContain("https://app.depilot.work");
    expect(text).toMatch(/version \d+\.\d+\.\d+/);
  });
});

describe("the old skill address (task_322)", () => {
  it("maps a served file under the old scheme and refuses anything else", async () => {
    const { LEGACY_SCHEME, legacySkillFile } = await import("./skill.js");
    expect(legacySkillFile(`${LEGACY_SCHEME}SKILL.md`, LEGACY_SCHEME)).toBe("SKILL.md");
    expect(legacySkillFile(`${LEGACY_SCHEME}references/tools.md`, LEGACY_SCHEME)).toBe("references/tools.md");
    expect(legacySkillFile(`${LEGACY_SCHEME}../server.ts`, LEGACY_SCHEME)).toBeNull();
    expect(legacySkillFile(`${SCHEME}SKILL.md`, LEGACY_SCHEME)).toBeNull();
  });
});
