# Installing, connecting and configuring the server

## Where this can run at all

The server is a **local process speaking stdio** — not a hosted service. Three things have to be true on
the machine the human is talking to you from:

1. the client can start a local process for an MCP server (not only reach remote HTTP ones);
2. Node ≥ 20.9 is installed;
3. the operator keystore and the RPC endpoint are reachable **from that same machine**.

- **Linux, macOS, Windows** — all fine, desktop or CLI clients; `npx` works on Windows through npm's
  shims. Windows specifics worth knowing: the default config lands in
  `%USERPROFILE%\.config\envelop-mcp-lp\config.json` and keystores in `%USERPROFILE%\.foundry\keystores`
  — and **file modes do not apply on Windows**. The server writes keystores and configs `0600`, but NTFS
  ignores that, so the "an empty keystore password is fine, the file permissions protect it" reasoning
  is **false there**: on Windows, give the keystore a real password.
- **Phones and tablets, or any client that can only connect to remote MCP servers** — this server cannot
  run there, so its tools will simply not exist. That is a property of the client, not a fault to debug.
  Fall back to guiding the human through the app (see [product.md](product.md)); never suggest working
  around it by sending you a private key.
- **Cloud IDEs and sandboxes** — the process would start *inside the sandbox*, where the human's config,
  keystore and RPC env do not exist, so it boots unconfigured. Don't upload an operator key into a
  sandbox to make it work; run the server where the key already lives.

## When no envelop-mcp-lp tool exists at all

The server isn't connected yet — that's an install step for the **human**, not something you can fix with
a tool call. Hand them the shortest route for their client, and stay useful meanwhile: everything in
[product.md](product.md) works with no tools at all, and on claude.ai or a phone the server *cannot* be
installed, so the product half is the whole job (see the constraints above).

**Claude Code — one plugin, skill and server together, and it updates itself:**

```
/plugin marketplace add https://unisafe.envelop.is/.claude-plugin/marketplace.json
/plugin install unisafe@envelop
```

(`https://gitlab.com/envelop/protocol-v2/stablelp-ui.git` works as the marketplace too — same catalog, same
plugin.) It carries the server command, so nothing else is needed; if they had already added the server by
hand, one of the two registrations should go or every tool appears twice.

**Registering the server by hand** — still supported, and the only route on clients with no plugin system.
It ships as **`@envelop/mcp-lp`** in the stablelp-ui project's **GitLab npm Package Registry** — it is
**not** on npmjs.org, so a bare `npx -y @envelop/mcp-lp` 404s. The `@envelop` scope has to be pointed at
that registry once. The project is public: no token, no `npm login`.

```bash
npm config set @envelop:registry https://gitlab.com/api/v4/projects/83757781/packages/npm/
claude mcp add envelop-mcp-lp -- npx -y @envelop/mcp-lp   # per project scope; run it where you work
claude mcp list                                            # ✔ Connected
```

Codex (`~/.codex/config.toml`) — same registry line first, then:

```toml
[mcp_servers.envelop-mcp-lp]
command = "npx"
args = ["-y", "@envelop/mcp-lp"]
```

Use the **`@envelop:`-scoped** form above. Don't suggest `npx --registry=<gitlab url>` as a shortcut: it
points every package at GitLab and the install dies fetching a transitive dep's tarball (`404 … is not in
this registry`).

- Package page — https://gitlab.com/envelop/protocol-v2/stablelp-ui/-/packages
- Source + full README — https://gitlab.com/envelop/protocol-v2/stablelp-ui/-/tree/master/mcp
- Released on a `mcp-v<version>` tag by CI; `npm view @envelop/mcp-lp version` (with the scope configured)
  tells you the latest published version.

The published binary is a single self-contained file with zero runtime dependencies — only Node ≥ 20.9 is
required, nothing is cloned or compiled.

## Installing this skill somewhere else

If the human wants this skill in another agent (Codex, Cursor, Copilot, Gemini CLI):

```bash
npx skills add https://unisafe.envelop.is/skills/envelop-mcp-lp-latest.zip   # add --agent codex, -g for user scope
```

On claude.ai or Claude Desktop it is a manual upload: download that same zip and add it under Skills. The
folder inside is named `envelop-mcp-lp` because the uploader requires the directory name to match — don't
suggest renaming it. Only the current version is hosted; the archive is the `mcp-v*` git tag and the npm
tarball. Claude Code users should take the plugin instead (above) — it is the only route that updates itself.

If you have the server but no installed copy of this skill, it is also served **as MCP resources** by the
server itself: read `envelop-mcp-lp://skill/SKILL.md`, and resolve any `references/<file>.md` mentioned
there as `envelop-mcp-lp://skill/references/<file>.md`. Those always match the running server's version.

## Unconfigured mode: three tools, and that's the whole surface

If `get_status` returns `configured: false`, the package is installed but knows nothing user-specific.
Only `setup_from_manager_url`, `setup_write_config` and this reduced `get_status` are registered — the
read and write tools are **absent**, not broken. Say that plainly instead of reporting the server as
faulty; it is the normal state of a fresh install. `walletError` at this stage likewise just means
`generate_wallet` hasn't run yet.

## The first-run interview

**Ask the human — never invent these values:**

1. **A manager page link**, e.g. `https://unisafe.envelop.is/manager/42161/0x6072…264b`. It carries the
   chain id, the manager address and the app origin in one paste. Ask them to open the manager in the app
   and copy the URL.
2. **An RPC endpoint for that chain.** It usually contains their provider key, which is exactly why it is
   not shipped with the package. Offer the alternative: keep it in the MCP client's env and pass
   `rpcUrlEnv: "<VAR_NAME>"` instead of the URL.
3. **Whether to allow broadcasting** (`execute`). Default to `false` — propose-only — until they say yes.

Then:

```
setup_from_manager_url  →  show the draft  →  setup_write_config  →  human reconnects (/mcp)  →  get_status
```

`setup_from_manager_url` verifies the manager on-chain and reports owner / name / Stable-vs-Volatile and
whether an oracle is wired. Without an RPC it still parses the URL but returns `verified: false` and
`missing: ["rpcUrl"]`. Repeat it for further managers or chains — it merges into the same draft.

**The draft lives in this process only.** If the client reconnects between the two calls, it is gone and
`setup_write_config` has nothing to write — re-run `setup_from_manager_url`, or pass the full `config`
object explicitly. The file is written 0600 in a 0700 directory, and the RPC URL is redacted to
`https://<host>/… (key hidden)` in every response.

## Config shape

Found in this order: `$MCP_CONFIG` → `--config <path>` → `./envelop-mcp-lp.json` → 
`~/.config/envelop-mcp-lp/config.json`.

```jsonc
{
  "wallet": {                          // optional; see wallet.md
    "dir": "~/.foundry/keystores",
    "active": "envelop-mcp-lp-….json",
    "password": "",                    // "" is a valid, supported choice
    "passwordFile": "/abs/path"
  },
  "policy": {
    "maxOpsPerHour": 20,               // per chain, rolling hour, execute only
    "maxLegsPerCall": 8,
    "defaultSlippageBps": 50,
    "maxAmountPerTx": { "<lowercased token address>": "<base units>" }
  },
  "intentTtlBlocks": 200,              // global; ~50 s on Arbitrum, ~40 min on Ethereum
  "frontend": { "origin": "https://…", "enabled": false },   // advisory only, never calldata
  "chains": {
    "42161": {
      "rpcUrl": "https://…",           // or "rpcUrlEnv": "ARBITRUM_RPC_URL"
      "execute": false,
      "managers": [{ "address": "0x…", "type": "stable" | "volatile", "label": "…" }],
      "addresses": { "lens": "0x…", "stateView": "0x…", "fromBlock": 123 }   // only if this build lacks them
    }
  }
}
```

`execute` is per chain and defaults to `false`. Changing the config needs a reconnect to take effect —
the server reads it at boot.

**`maxAmountPerTx` is empty by default, and empty means no amount cap** — only the manager whitelist and
`maxOpsPerHour` are in force. It also only ever applies to `allocate` legs. `setup_from_manager_url`
returns `uncappedTokens`, the manager's managed tokens with their decimals, so the choice can be put in
front of the human before `execute` is turned on.

### Environment variables worth knowing

| Variable | Default | What it does |
|---|---|---|
| `MCP_CONFIG` | search order above | Explicit config path |
| `OPERATOR_KEYSTORE_PASSWORD` | — | Keystore passphrase; highest precedence |
| `ENVELOP_API_URL` | `https://api.envelop.is` | Envelop oracle base URL, used by `get_position_history` |
| `RPC_BUDGET_RPS` | `20` | Requests-per-second budget for log scans. `0` disables pacing |

`RPC_BUDGET_RPS` is the one to reach for when a provider starts answering 429. `list_operators` and the
on-chain fallback of `get_position_history` are log scans, and an unpaced scan was measured at 102
requests with 35 rejections. Only set `0` against a local or unmetered node.

## On-chain prerequisites the human must do themselves

Per chain, from the owner wallet in the app (manager → Operators / Oracle):

1. `setOperator(<operator address>, true)` — until then every write fails closed with `NotAuthorized`.
2. Fund the operator address with gas **on that chain**.
3. For any pre-swap: `setPriceOracle(<oracle>)` plus a price feed for **both** currencies of the pair.

You can check 1 and 3 yourself with `get_status` (`authorized`) and `oracle_status`.
