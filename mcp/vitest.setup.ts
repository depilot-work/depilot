import { existsSync } from "node:fs";
import { join } from "node:path";

// mcp/ is a separate npm package with its own dependency tree, and one of those dependencies is a
// DIFFERENT MAJOR of a package the app also uses: the server needs zod v4 (for `.prefault`, and for
// what the bundle inlines), while the app is on zod v3. Node and Vite both resolve from the importer
// outwards, so mcp/*.ts finds mcp/node_modules/zod and src/*.ts finds the root's — which works, and is
// documented in .gitlab-ci.yml.
//
// It only works while mcp/node_modules actually exists. When it does not, resolution silently falls
// through to the root and the first thing that breaks is `z.object(...).prefault is not a function`
// somewhere in config.ts — an error that reads like a code bug, points at a line that is fine, and
// cost a red CI run to diagnose once. Fail here instead, with the fix in the message.
const mcpDir = new URL(".", import.meta.url).pathname;

if (!existsSync(join(mcpDir, "node_modules/zod"))) {
  throw new Error(
    "mcp/node_modules is missing — the MCP test project needs this package's own dependencies " +
      "(it runs on a different major of zod than the app). Run: cd mcp && npm ci",
  );
}
