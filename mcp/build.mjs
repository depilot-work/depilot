import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";

// Bundle the server into ONE self-contained file for npm distribution.
//
// Everything is inlined — viem, ox, zod, the MCP SDK, and the frontend modules this server imports —
// so the published package has zero runtime dependencies: ~2 MB on disk, ~350 KB as a tarball, and
// `npx @envelop/mcp-lp` needs nothing but Node 20. That is also why the repo does not need to be
// cloned: the ~900 lines of planner/ABI code this server shares with the UI are compiled in here.
//
// NOT minified on purpose: the size difference (2.0 MB vs 1.0 MB) is irrelevant for a CLI, while
// minified stack traces from a tool that signs transactions are actively harmful when debugging.
//
// viem and ox resolve from the REPO ROOT (they are peers here, kept out of mcp/node_modules by
// .npmrc `omit=peer`) — one copy of the @noble primitives, same as at runtime today.

const here = dirname(fileURLToPath(import.meta.url));
const outfile = join(here, "dist", "server.mjs");

const versionOf = (pkg) => {
  // Read package.json off disk: several packages (the MCP SDK among them) do not export it.
  for (const root of [join(here, "node_modules"), join(here, "..", "node_modules")]) {
    try {
      return JSON.parse(readFileSync(join(root, pkg, "package.json"), "utf8")).version;
    } catch {
      /* try the next root */
    }
  }
  return "?";
};

// The bundle serves the skill as MCP resources by reading ../plugin/skills/<name>/ at runtime
// (skillres.ts), and `files` ships that directory. A missing file would degrade silently to
// "resource not found" in a published package, so refuse to build instead.
const missingSkillFiles = [
  "SKILL.md",
  "references/product.md",
  "references/setup.md",
  "references/tools.md",
  "references/errors.md",
  "references/wallet.md",
  "references/autopilot.md",
].filter((rel) => !existsSync(join(here, "plugin", "skills", "envelop-mcp-lp", rel)));
if (missingSkillFiles.length) {
  console.error(`\nRefusing to ship — plugin/skills/envelop-mcp-lp is incomplete:\n  ${missingSkillFiles.join("\n  ")}`);
  process.exit(1);
}

rmSync(join(here, "dist"), { recursive: true, force: true });
mkdirSync(join(here, "dist"), { recursive: true });

const result = await build({
  entryPoints: [join(here, "server.ts")],
  outfile,
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  sourcemap: true,
  minify: false,
  legalComments: "external", // dist/server.mjs.LEGAL.txt — licences of the inlined MIT deps
  banner: { js: "#!/usr/bin/env node" },
  tsconfig: join(here, "tsconfig.json"),
  logLevel: "info",
  metafile: true,
});

chmodSync(outfile, 0o755);

const { size } = statSync(outfile);
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
console.log(
  `\n${pkg.name}@${pkg.version} → dist/server.mjs  ${(size / 1024 / 1024).toFixed(2)} MB` +
    `  (inlined viem ${versionOf("viem")}, ox ${versionOf("ox")}, zod ${versionOf("zod")}, ` +
    `sdk ${versionOf("@modelcontextprotocol/sdk")})`,
);

// Fail the build if anything that looks like a credential made it into the artifact. The bundle ships
// publicly and is built in a tree that has .env files and real configs next door.
//
// Deliberately NOT matching bare 32-byte hex: the inlined @noble/curves and tick math legitimately
// contain ~20 of them (secp256k1 p/n/Gx/Gy, sqrt-price bounds), so that rule only cries wolf. What a
// real leak looks like here is a KEY INSIDE A URL or a key ASSIGNED to something.
const bundle = readFileSync(outfile, "utf8");
const leaks = [
  [/gateway\.thegraph\.com\/api\/[A-Za-z0-9]{8}/, "The Graph API key in a URL"],
  [
    /(alchemy\.com|infura\.io|quiknode\.pro|blastapi\.io|ankr\.com|drpc\.org|chainstack\.com)\/[A-Za-z0-9_-]{16}/,
    "RPC provider key in a URL",
  ],
  [/https?:\/\/[^\s"'`]*:[^\s"'`@/]{8,}@/, "credentials embedded in a URL"],
  [/(PRIVATE_KEY|KEYSTORE_PASSWORD|API_KEY|SECRET|_TOKEN)\s*[:=]\s*["'`](?!\s*["'`])[^"'`\n]{8,}/, "assigned secret"],
  [/(privateKey|password|mnemonic)\s*[:=]\s*["'`]0x[0-9a-fA-F]{40,}/, "hardcoded key material"],
].flatMap(([re, what]) => {
  const m = re.exec(bundle);
  return m ? [`${what}: ${m[0].slice(0, 40)}…`] : [];
});
if (leaks.length) {
  console.error(`\nRefusing to ship — possible secrets in the bundle:\n  ${leaks.join("\n  ")}`);
  process.exit(1);
}
console.log("secret scan: clean");

// The bundle must start. Every test runs the sources through vitest, none runs this file, and a module
// order the bundler gets wrong only shows when the bundle is executed — 1.6.0's first build died at
// load with "Class2 is not a constructor" while 287 tests passed. Unconfigured, with stdin closed, the
// server prints "ready" and exits on EOF.
{
  const run = spawnSync(process.execPath, [outfile, "--config", join(here, "dist", "no-such-config.json")], {
    input: "",
    timeout: 20_000,
    encoding: "utf8",
    env: { ...process.env, MCP_CONFIG: "" },
  });
  if (!/ready/.test(run.stderr ?? "")) {
    console.error(`\nRefusing to ship — the bundle does not start:\n${(run.stderr || run.stdout || String(run.error)).slice(0, 1500)}`);
    process.exit(1);
  }
  console.log("start check: ok");
}

if (process.env.BUILD_METAFILE) {
  const inputs = Object.entries(result.metafile.inputs)
    .sort((a, b) => b[1].bytes - a[1].bytes)
    .slice(0, 15);
  console.log("\nlargest inputs:");
  for (const [file, info] of inputs) console.log(`  ${(info.bytes / 1024).toFixed(0).padStart(6)} KB  ${file}`);
}
