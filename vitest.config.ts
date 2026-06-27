import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { resolve } from "path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
      "@config": resolve(__dirname, "config"),
      "@abi": resolve(__dirname, "abi"),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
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
