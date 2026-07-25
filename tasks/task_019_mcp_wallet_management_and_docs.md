# task_019 — `lp-operator-mcp`: encrypted operator wallets, gas balance, connection docs, agent skill

Goal: let the user **change the operator wallet on request** (regenerate, or adopt a Web3 Secret Storage
keystore) without editing launcher scripts or restarting the MCP client; let the server **report its own
gas balance**; document **how to connect** it (Claude Code / Codex); and ship a **SKILL** that teaches an
agent the rules of operating live LP positions.

## Why

`task_018` shipped the server, and it went live on Arbitrum (`0x6072…264b`, `"execute": true`). Two gaps
showed up in that first production week:

1. **The operator key was plaintext.** It lived in the client's launcher script
   (`OPERATOR_PRIVATE_KEY=0x…`), i.e. readable at rest and impossible to rotate without hand-editing the
   launcher + reconnecting the MCP server. There was no way to say "use a different wallet now".
2. **No gas visibility.** A real `recenter` costs ~393k gas; the server could not answer "can I still
   afford an operation?" — the only signal was a failed broadcast.

Plus: connection instructions and operating rules lived in one person's head.

## What was added

| File | Purpose |
|---|---|
| `mcp/wallet.ts` **(new)** | Keystore v3 layer: list / generate / import / unlock / active-state persistence / native balance. Only place that touches crypto. |
| `mcp/keystore.selftest.ts` **(new)** | `npm run selftest`: official Web3 Secret Storage vectors (pbkdf2 + scrypt) → documented private key, wrong password throws, generate→list→unlock round-trip, geth-compatible `r=8 p=1` + `address` field. |
| `mcp/skill/SKILL.md` **(new)** | Agent operating manual: read-before-write order, raw base units, intent TTL, oracle-failure triage, wallet rules. Installed by symlink into `~/.claude/skills/` and `~/.codex/skills/`. |
| `mcp/signer.ts` | `resolveOperatorAccount(cfg)`: keystore → **fallback** `OPERATOR_PRIVATE_KEY`; `envPrivateKey()` for the migration path. |
| `mcp/config.ts` | `wallet` section (dir / active / password / passwordFile / scrypt.n); `intentTtlBlocks` default **20 → 200**. |
| `mcp/chain.ts` | `makeWalletClient()` split out so a switch rebuilds only the signer. |
| `mcp/server.ts` | Live `session` (account/source/authStatus) instead of boot-time closures; `switchTo()` hot swap; 5 wallet tools; `get_status` now reports key source + balance. |
| `mcp/intents.ts` | `IntentStore.clear()` — a wallet switch invalidates every pending intent. |
| `mcp/README.md` | Wallet lifecycle + rotation, password precedence, Claude Code / Codex / generic client setup via launcher script, skill install, keystore caveats. |
| `mcp/package.json` | `ox` declared as a peer (it arrives with viem); `selftest` script. |
| `mcp/.env.example`, `mcp/mcp.config.example.json`, `.gitignore` | `OPERATOR_KEYSTORE_PASSWORD`, `wallet` section, ignore `mcp/keystore/`. |

## Design decisions

- **Hot swap, not restart.** `use_wallet` / `generate_wallet(activate)` / `import_wallet(activate)`
  rebuild the wallet client on the shared `Clients` object, so the already-constructed `Writer` (which
  reads `clients.walletClient.account`) signs with the new operator. Pending intents are dropped;
  on-chain `operators(addr)` is re-checked; the choice is persisted to `<wallet.dir>/active.state` so a
  restart keeps it. The **rate limiter is not reset** — the ops/hour budget belongs to the server, or
  switching wallets would be a way around it.
- **Legacy env key stays a first-class fallback**, so the existing launcher keeps working; migrate with
  `import_wallet({ fromEnv: true })`, which never routes the key through the agent's context.
- **`ox/Keystore`, zero new dependencies** (ox ships inside viem → one copy of the `@noble/*`
  primitives). **Sync API only**: ox 0.14.x's `toKeyAsync`/`scryptAsync` ignore the keystore's `r`/`p`
  and reject geth-standard files as "corrupt keystore" (a bug that masquerades as a wrong password).
  Generation always passes `r=8, p=1` — ox's defaults (`r=1, p=8`) are 8× weaker in memory hardness.
- **Secrets never cross the agent boundary.** `generate_wallet` returns the address only; the private
  key is never a tool result. `import_wallet` prefers `keystorePath` over inline JSON precisely because
  tool arguments land in the transcript. The skill forbids asking for a raw key in chat.
- **Password in the config was requested**, so it is supported — with precedence
  `OPERATOR_KEYSTORE_PASSWORD` → `passwordFile` → inline, and a startup warning when the inline path is
  used.
- **`intentTtlBlocks` 20 → 200**: on Arbitrum a block is ~0.25 s, so 20 blocks (~5 s) expired between
  propose and execute. Re-simulation at execute time is what actually guards against price drift.

## Verification

- `npm run typecheck` (mcp) — clean.
- `npm run selftest` — 5/5, incl. both official spec vectors.
- `cast wallet address --keystore mcp/keystore/<file>` matches the address the server reports.
- Live against Arbitrum `0x6072…264b`: `get_status`/`get_wallet` report `keystore:…` + balance +
  `estimatedOps`; `generate_wallet` returns an address and no key; `use_wallet` to an unauthorized
  wallet reports `authorized:false` with the `setOperator` hint; switching back restores `authorized:true`.
- Legacy regress: with the `wallet` section removed, the server still boots on `OPERATOR_PRIVATE_KEY`.
