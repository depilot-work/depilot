import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { resolve } from "path";

// Shared by both projects below. The MCP server inlines ~900 lines of planner/ABI code from src/ at
// build time (mcp/build.mjs) through exactly these aliases, so its tests need them too.
const alias = {
  "@": resolve(__dirname, "src"),
  "@config": resolve(__dirname, "config"),
  "@abi": resolve(__dirname, "abi"),
};

export default defineConfig({
  plugins: [react()],
  resolve: { alias },
  test: {
    // Two suites, two environments. The app renders components and needs jsdom; the MCP server is a
    // Node process — it reads env vars and the filesystem and has no DOM — and testing it under jsdom
    // would be testing something other than what ships.
    projects: [
      {
        plugins: [react()],
        resolve: { alias },
        test: {
          name: "app",
          environment: "jsdom",
          globals: true,
          setupFiles: [resolve(__dirname, "vitest.setup.ts")],
          include: ["src/**/*.test.{ts,tsx}"],
        },
      },
      {
        resolve: { alias },
        test: {
          name: "insight",
          environment: "node",
          globals: true,
          setupFiles: [resolve(__dirname, "vitest.setup.ts")],
          include: ["insight/**/*.test.ts"],
          exclude: ["**/node_modules/**", "insight/dist/**"],
        },
      },
      {
        // CI scripts that make decisions (scripts/audit-gate.mjs, task_214).
        test: {
          name: "scripts",
          environment: "node",
          include: ["scripts/**/*.test.mjs"],
        },
      },
      {
        resolve: { alias },
        test: {
          name: "mcp",
          environment: "node",
          globals: true,
          // mcp/vitest.setup.ts fails fast when mcp/node_modules is absent: the server runs on a
          // different major of zod than the app, and without its own install the suite silently loads
          // the root's and dies with a misleading TypeError deep inside config.ts.
          setupFiles: [resolve(__dirname, "vitest.setup.ts"), resolve(__dirname, "mcp/vitest.setup.ts")],
          include: ["mcp/**/*.test.ts"],
          // mcp/ vendors its own node_modules for the bundle build, and dist/ is generated.
          exclude: ["**/node_modules/**", "mcp/dist/**"],
        },
      },
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/lib/**", "config/**"],
      // Exclude constant/config/ABI/IO-wrapper modules — these are not unit-test targets.
      exclude: [
        "**/*.test.*",
        "src/lib/abi/**",
        "src/lib/wagmi.ts",
        "src/lib/stateView.ts",
        "src/lib/types.ts",
        "config/app.ts",
        "config/chains.ts",
      ],
      // Domain-critical logic; enforced on `npm run coverage`.
      thresholds: {
        lines: 85,
        functions: 85,
        statements: 85,
        branches: 75,
      },
    },
  },
});
