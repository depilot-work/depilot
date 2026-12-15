import { defineConfig, devices } from "@playwright/test";

// Visual-regression harness. Screenshots key routes (baseline in e2e/visual.spec.ts-snapshots) and
// diffs them after refactors so a broken layout fails CI. Runs against a production build with
// NEXT_PUBLIC_E2E=1 (mock wallet auto-connected as a real manager owner) + NEXT_PUBLIC_DEFAULT_CHAIN_ID=1.
// Determinism: animations disabled, reduced motion, and volatile values masked in the spec.
const PORT = 3210;

export default defineConfig({
  testDir: "./e2e",
  // e2e/wallet — e2e с настоящим MetaMask, свой конфиг (playwright.wallet.config.js, task_293).
  testIgnore: ["wallet/**"],
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  // The HTML report is what the CI job publishes as an artifact; without it a red `visual` job says
  // "3 failed" and nothing about which pixels moved. `open: "never"` so a local run does not try to
  // launch a browser from a terminal.
  reporter: [["list"], ["html", { open: "never" }]],
  expect: {
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.01,
      animations: "disabled",
      caret: "hide",
      scale: "css",
    },
  },
  use: {
    baseURL: `http://localhost:${PORT}`,
    navigationTimeout: 45_000,
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "mobile", use: { ...devices["Pixel 5"], viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: "npm run build:e2e && npm run start:e2e",
    url: `http://localhost:${PORT}`,
    // Covers a cold `next build` inside the CI container, which is slower than a warm local one.
    // A too-tight budget here fails the suite for a reason that has nothing to do with pixels.
    timeout: 420_000,
    reuseExistingServer: !process.env.CI,
  },
});
