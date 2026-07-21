#!/usr/bin/env node
// Pulls the latest contract deployment per network from the contracts repo's `deployments/`
// (written by DeployStableLP.s.sol) into ./config/deployments.json. The deploy file per chain is
// overwritten on each deploy, so it is always the latest. Merges field-by-field: deploy outputs
// (factory/lens/feeRedeemer/descriptor/poolManager/fromBlock/name/impl) are refreshed, while
// manually-set fields (notably `stateView`, a Uniswap deployment) and untouched chains are kept.
//
//   node scripts/sync-deployments.mjs [path-to-contracts-deployments-dir]

import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const srcDir = process.argv[2] ?? resolve(root, "..", "uniswap-smart-wallet", "deployments");
const configPath = resolve(root, "config", "deployments.json");

if (!existsSync(srcDir)) {
  console.error(`Deployments dir not found at ${srcDir}. Deploy the contracts first (DeployStableLP.s.sol).`);
  process.exit(1);
}

// Per-chain deploy outputs are named "<chainId>.json".
const files = readdirSync(srcDir).filter((f) => /^\d+\.json$/.test(f));
if (files.length === 0) {
  console.log(`No deployment files in ${srcDir} — nothing to sync (deploy the contracts first).`);
  process.exit(0);
}

const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : {};

let synced = 0;
for (const file of files) {
  const chainId = file.replace(/\.json$/, "");
  const d = JSON.parse(readFileSync(resolve(srcDir, file), "utf8"));
  // Drop the redundant `chainId` field (it's the map key); spread keeps existing `stateView` etc.
  const { chainId: _drop, ...mapped } = d;
  config[chainId] = { ...config[chainId], ...mapped };
  console.log(`  ✓ ${chainId} (${d.name ?? "?"}) factory=${d.factory ?? "?"}`);
  synced++;
}

// JS object serialization puts integer-like keys (chainIds) first in ascending order, so the
// non-numeric `_comment` naturally trails the chain entries — fine, it stays present.
writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
console.log(`Synced ${synced} chain(s) -> ${configPath}`);
