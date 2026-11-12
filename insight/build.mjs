import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Bundle the service into one file so the runtime image carries a Node base and nothing else — no
// node_modules, no source tree, no npm at run time.
//
// `pg` is kept EXTERNAL. It loads its own optional native/pure-JS backends by require at runtime, and
// inlining that resolution is how a bundled Postgres client fails at connect time rather than at build
// time. `pg-connection-string` stays out with it: it is pg's own dependency, and one copy interpreting
// the DSN for both is one fewer way for the two to disagree. Those are the dependencies in the image.
//
// Not minified, same reasoning as the MCP bundle: the size difference is irrelevant for a service, and
// a minified stack trace from something answering questions about money is actively unhelpful.

const here = dirname(fileURLToPath(import.meta.url));
const outfile = join(here, "dist", "server.mjs");
// The position monitor (task_170) ships in the same image as a second entry point: same reads, same
// RPC config, one build, one deploy. Two standalone bundles, not split chunks — each file runs alone.
const monitorOut = join(here, "dist", "monitor.mjs");
// The relayer (task_249, stage 2) — the third entry point, the only one that holds a key (generated on
// the host at first start, never in this bundle). Its own container on an internal network.
const relayerOut = join(here, "dist", "relayer.mjs");

rmSync(join(here, "dist"), { recursive: true, force: true });
mkdirSync(join(here, "dist"), { recursive: true });

await build({
  entryPoints: { server: join(here, "server.ts"), monitor: join(here, "monitor.ts"), relayer: join(here, "relayer.ts") },
  outdir: join(here, "dist"),
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  sourcemap: true,
  minify: false,
  legalComments: "external",
  external: ["pg", "pg-connection-string", "pg-native"],
  // Some of x402's dependencies resolve to CommonJS builds (@noble/hashes) that `require` node builtins;
  // an ESM bundle has no `require` unless it is given one (task_232).
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  // One viem in the bundle, the root's — @x402/evm brings its own copy (task_232).
  alias: { viem: join(here, "..", "node_modules", "viem") },
  tsconfig: join(here, "tsconfig.json"),
  logLevel: "info",
});

// The image serves the skill as MCP resources from a directory copied next to the bundle. A file missing
// here would still build and still start, and only answer "resource not found" to the one client that
// has nowhere else to read the manual from.
const skillRoot = join(here, "..", "mcp", "plugin", "skills", "envelop-mcp-lp");
const missingSkillFiles = [
  "SKILL.md",
  "references/product.md",
  "references/setup.md",
  "references/tools.md",
  "references/errors.md",
  "references/wallet.md",
].filter((rel) => !existsSync(join(skillRoot, rel)));
if (missingSkillFiles.length) {
  console.error(`\nRefusing to ship — mcp/plugin/skills/envelop-mcp-lp is incomplete:\n  ${missingSkillFiles.join("\n  ")}`);
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
for (const f of [outfile, monitorOut, relayerOut]) {
  console.log(`${pkg.name}@${pkg.version} → dist/${f.split("/").pop()}  ${(statSync(f).size / 1024 / 1024).toFixed(2)} MB`);
}

// This service holds no keys, but it is built in a tree with .env files next door and the image is
// pushed to a host. A DSN inlined into the artifact would be a credential in a layer that outlives it.
const bundle = [outfile, monitorOut, relayerOut].map((f) => readFileSync(f, "utf8")).join("\n");
const leaks = [
  [/https?:\/\/[^\s"'`]*:[^\s"'`@/]{8,}@/, "credentials embedded in a URL"],
  [/postgres(ql)?:\/\/[^\s"'`]+:[^\s"'`@]+@/, "a database DSN with a password"],
  [/gateway\.thegraph\.com\/api\/[A-Za-z0-9]{8}/, "The Graph API key in a URL"],
  [/(alchemy\.com|infura\.io|quiknode\.pro|blastapi\.io|ankr\.com|drpc\.org|chainstack\.com)\/[A-Za-z0-9_-]{16}/, "RPC provider key in a URL"],
  [/(SINK_DSN|API_KEY|SECRET|_TOKEN)\s*[:=]\s*["'`](?!\s*["'`])[^"'`\n]{8,}/, "assigned secret"],
].flatMap(([re, what]) => {
  const m = re.exec(bundle);
  return m ? [`${what}: ${m[0].slice(0, 40)}…`] : [];
});
if (leaks.length) {
  console.error(`\nRefusing to ship — possible secrets in the bundle:\n  ${leaks.join("\n  ")}`);
  process.exit(1);
}
console.log("secret scan: clean");
