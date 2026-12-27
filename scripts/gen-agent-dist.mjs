#!/usr/bin/env node
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDiscovery, openapi, wellKnownX402 } from "./x402-discovery.mjs";

// Generates the agent-skill artifacts the SITE serves. Runs as `prebuild`, so they exist in the Docker
// builder before the runner stage copies /app/public — nothing here is read at runtime.
//
// Two artifacts, two different reasons:
//
//   public/.claude-plugin/marketplace.json  a byte-identical copy of the repo-root catalog, so
//       `/plugin marketplace add https://unisafe.envelop.is/.claude-plugin/marketplace.json` works off a
//       branded URL. Copied rather than committed twice: one canonical file in git cannot drift from
//       itself, and mcp/skill.check.ts re-runs this script to prove the copy still matches.
//
//   public/skills/depilot-<version>.zip  the only way to get a skill into claude.ai / Claude
//       Desktop is a manual upload, which demands a zip whose SINGLE top-level entry is a directory named
//       exactly like the frontmatter `name`.
//
//   public/.well-known/agent-skills/  what `npx skills add https://unisafe.envelop.is` (and `skills
//       update`) reads: an Agent Skills Discovery 0.2.0 index pointing at an archive with SKILL.md at its
//       ROOT — the opposite layout from the claude.ai zip, hence a second archive of the same files. The
//       `skills` CLI stopped taking a bare zip URL (1.5 answers "No skills found at this URL" for our old
//       command; task_127). The archive is named by version and the index names it: a stale index cached
//       beside a newer archive would fail the digest check, which the CLI reports as "no skills" too.
//
// STORE-only (no DEFLATE) and a fixed 1980-01-01 timestamp: it is 40 KB of markdown, so compression buys
// nothing, while zlib-version-dependent bytes would make the published sha256 and the `-latest` alias
// meaningless. Zero dependencies because node:20-alpine (the Docker builder) has no `zip` binary and the
// frontend has no archive library — the STORE writer below is ~40 lines.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = "depilot";
// The skill's id before the rebrand (task_322). Installs made under it keep updating: the old host's discovery
// index (served by a rewrite in src/lib/hostRouting.ts) lists it next to `depilot`, and its claude.ai zip keeps
// its URL. Same files; only the frontmatter `name` and the zip's directory differ, because both must match.
const LEGACY_SKILL = "envelop-mcp-lp";
const src = join(root, "mcp", "plugin", "skills", SKILL);

// Sorted, and listed rather than globbed: the zip's byte layout must not depend on readdir order, and a
// file that is not meant to ship (a stray note, an editor backup) must not silently ship.
const FILES = [
  "SKILL.md",
  "references/autopilot.md",
  "references/errors.md",
  "references/executor.md",
  "references/product.md",
  "references/setup.md",
  "references/tools.md",
  "references/wallet.md",
];

const argOut = process.argv.indexOf("--out");
const out = argOut > -1 ? process.argv[argOut + 1] : join(root, "public");

const die = (msg) => {
  console.error(`gen-agent-dist: ${msg}`);
  process.exit(1);
};

// metadata.version by regex on purpose: no YAML dependency in the frontend, and mcp/skill.check.ts
// asserts the frontmatter still has this exact shape, so a reformat cannot silently produce an
// unversioned zip.
const skillMd = readFileSync(join(src, "SKILL.md"), "utf8");
// The index repeats `description`; skill.check.ts holds it to a single-line plain scalar, which is the
// only shape this reads.
const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(skillMd)?.[1] ?? "";
const version = /^metadata:\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+version:[ \t]*"?(\d+\.\d+\.\d+)"?/m.exec(
  frontmatter + "\n",
)?.[1];
if (!version) die(`no metadata.version in ${SKILL}/SKILL.md frontmatter`);
const description = /^description:[ \t]*(.+?)[ \t]*$/m.exec(frontmatter)?.[1];
if (!description) die(`no description in ${SKILL}/SKILL.md frontmatter`);
if (!new RegExp(`^name:[ \\t]*${SKILL}[ \\t]*$`, "m").test(frontmatter)) {
  die(`frontmatter name is not ${SKILL} — the zip's top-level directory must match it`);
}

// ---- minimal STORE-only zip writer -------------------------------------------------------------
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const DOS_TIME = 0; // 00:00:00
const DOS_DATE = 0x0021; // 1980-01-01, the earliest a DOS timestamp can express

function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;

  for (const { name, data, dir } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(0, 8); // method: stored
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra
    nameBuf.copy(local, 30);
    locals.push(local, data);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4); // made by: UNIX, so external attrs carry a mode
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30); // extra
    cd.writeUInt16LE(0, 32); // comment
    cd.writeUInt16LE(0, 34); // disk
    cd.writeUInt16LE(0, 36); // internal attrs
    cd.writeUInt32LE(((dir ? 0o40755 : 0o100644) << 16) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    central.push(cd);

    offset += local.length + data.length;
  }

  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // this disk
  eocd.writeUInt16LE(0, 6); // disk with the central directory
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...locals, cdBuf, eocd]);
}

// ---- artifacts ---------------------------------------------------------------------------------
const entries = [
  { name: `${SKILL}/`, data: Buffer.alloc(0), dir: true },
  { name: `${SKILL}/references/`, data: Buffer.alloc(0), dir: true },
  // Read eagerly: if the Docker build context ever stops carrying mcp/plugin/skills/**, this must fail the
  // build rather than publish a zip with holes in it.
  ...FILES.map((rel) => ({ name: `${SKILL}/${rel}`, data: readFileSync(join(src, rel)) })),
];

const archive = zip(entries);
const sha256 = createHash("sha256").update(archive).digest("hex");

mkdirSync(join(out, "skills"), { recursive: true });
writeFileSync(join(out, "skills", `${SKILL}-${version}.zip`), archive);
// A stable alias, so the landing page and the README can link one URL forever. Deliberately NOT
// immutable-cached (see next.config.mjs headers): only the current version is hosted — the archive of
// past versions is the git tag and the npm tarball.
writeFileSync(join(out, "skills", `${SKILL}-latest.zip`), archive);
writeFileSync(join(out, "skills", `${SKILL}-${version}.zip.sha256`), `${sha256}  ${SKILL}-${version}.zip\n`);

// The file contents under the old id: SKILL.md with `name: envelop-mcp-lp`, everything else byte-for-byte.
const legacyData = (rel) => {
  const data = readFileSync(join(src, rel));
  if (rel !== "SKILL.md") return data;
  return Buffer.from(data.toString("utf8").replace(new RegExp(`^name:[ \\t]*${SKILL}[ \\t]*$`, "m"), `name: ${LEGACY_SKILL}`), "utf8");
};
if (!legacyData("SKILL.md").toString("utf8").includes(`\nname: ${LEGACY_SKILL}\n`)) die("could not rename the legacy SKILL.md");
// Only the -latest alias: links to it are out there; versioned legacy zips would be a second record to keep.
writeFileSync(
  join(out, "skills", `${LEGACY_SKILL}-latest.zip`),
  zip([
    { name: `${LEGACY_SKILL}/`, data: Buffer.alloc(0), dir: true },
    { name: `${LEGACY_SKILL}/references/`, data: Buffer.alloc(0), dir: true },
    ...FILES.map((rel) => ({ name: `${LEGACY_SKILL}/${rel}`, data: legacyData(rel) })),
  ]),
);

mkdirSync(join(out, ".claude-plugin"), { recursive: true });
copyFileSync(join(root, ".claude-plugin", "marketplace.json"), join(out, ".claude-plugin", "marketplace.json"));
// The same catalog under the name `depilot` (task_316). Claude Code identifies a marketplace by its name and
// has no way to rename one, so the old host keeps serving `envelop` (above, with `renames` carrying the
// plugin from unisafe to depilot) and depilot.work serves this file at the same path via a rewrite in
// src/lib/hostRouting.ts. A new install there is `depilot@depilot`.
{
  const catalog = JSON.parse(readFileSync(join(root, ".claude-plugin", "marketplace.json"), "utf8"));
  catalog.name = "depilot";
  catalog.description = catalog.description.replace(/ New installs: .*$/, "");
  delete catalog.renames;
  writeFileSync(join(out, ".claude-plugin", "marketplace.depilot.json"), JSON.stringify(catalog, null, 2) + "\n");
}

// Discovery: same files, SKILL.md at the archive root, and an index that names this exact archive.
const discoveryArchive = zip([
  { name: "references/", data: Buffer.alloc(0), dir: true },
  ...FILES.map((rel) => ({ name: rel, data: readFileSync(join(src, rel)) })),
]);
const discoveryName = `${SKILL}-${version}.zip`;
const wellKnown = join(out, ".well-known", "agent-skills");
mkdirSync(wellKnown, { recursive: true });
writeFileSync(join(wellKnown, discoveryName), discoveryArchive);
const index = {
  $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
  skills: [
    {
      name: SKILL,
      type: "archive",
      description,
      url: discoveryName, // relative to the index
      digest: `sha256:${createHash("sha256").update(discoveryArchive).digest("hex")}`,
    },
  ],
};
writeFileSync(join(wellKnown, "index.json"), JSON.stringify(index, null, 2) + "\n");

// The old host's index: `depilot` plus the old id, so `npx skills update envelop-mcp-lp` (source: the old
// host) still finds its skill, and `npx skills add https://unisafe.envelop.is` offers the new one.
const legacyArchive = zip([
  { name: "references/", data: Buffer.alloc(0), dir: true },
  ...FILES.map((rel) => ({ name: rel, data: legacyData(rel) })),
]);
const legacyName = `${LEGACY_SKILL}-${version}.zip`;
writeFileSync(join(wellKnown, legacyName), legacyArchive);
const legacyIndex = {
  ...index,
  skills: [
    ...index.skills,
    {
      name: LEGACY_SKILL,
      type: "archive",
      description:
        "The depilot skill under its old name, same files. Install depilot instead; this entry keeps " +
        "existing envelop-mcp-lp installs updating.",
      url: legacyName,
      digest: `sha256:${createHash("sha256").update(legacyArchive).digest("hex")}`,
    },
  ],
};
writeFileSync(join(wellKnown, "index.legacy.json"), JSON.stringify(legacyIndex, null, 2) + "\n");

// The hosted MCP server's card (task_172): the same server.json the official MCP Registry is published
// from (insight/server.json), at the two well-known paths clients and crawlers probe for one. Generated, not
// committed, so the card on the site can never drift from what the registry was told.
const serverJson = readFileSync(join(root, "insight", "server.json"), "utf8");
const serverCard = JSON.parse(serverJson);
if (!serverCard.name || !serverCard.remotes?.length) die("insight/server.json: name and remotes are required");
if (serverCard.description.length > 100) die("insight/server.json: the registry caps description at 100 characters");
mkdirSync(join(out, ".well-known", "mcp"), { recursive: true });
writeFileSync(join(out, ".well-known", "mcp", "server.json"), serverJson);
writeFileSync(join(out, ".well-known", "mcp.json"), serverJson);

// x402 discovery (task_302): /openapi.json for x402scan and Circle, /.well-known/x402 (+ .json) for older crawlers.
const spec = openapi(serverCard.version);
const x402doc = wellKnownX402();
const x402problems = checkDiscovery(spec, x402doc);
if (x402problems.length) die(`x402 discovery:\n  ${x402problems.join("\n  ")}`);
writeFileSync(join(out, "openapi.json"), JSON.stringify(spec, null, 2) + "\n");
writeFileSync(join(out, ".well-known", "x402"), JSON.stringify(x402doc, null, 2) + "\n");
writeFileSync(join(out, ".well-known", "x402.json"), JSON.stringify(x402doc, null, 2) + "\n");

console.log(
  `gen-agent-dist: ${SKILL} ${version} → ${out} (${entries.length} zip entries, ${archive.length} B, ` +
    `sha256 ${sha256.slice(0, 12)}…) + .claude-plugin/marketplace.json + .well-known/agent-skills + .well-known/mcp + openapi.json + .well-known/x402`,
);
