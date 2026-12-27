# @envelop/mcp-lp — `envelop-mcp-lp`

An **MCP (Model Context Protocol) server** that lets an LLM agent (Claude Code, Codex, or any MCP client)
act as the **operator** of your Envelop Uniswap v4 LP managers (`StableLPManager` / `VolatileLPManager`).
The agent proposes/executes `allocate` · `recenter` · `moveLiquidity` · `claimFees` · `reinvest` through
named tools — it never sees your private key. Reading — history, realised fees, operators, which pool pays
best — is a second, **hosted** MCP server (`envelop-lp-insight`, `https://unisafe.envelop.is/mcp`) that
holds no key; the plugin below connects both.

One process serves **every chain** you configure. Install it from the package registry; nothing is cloned
or compiled.

## Two ways in

**Start with the skill — no keys, no config.** `plugin/skills/envelop-mcp-lp/` is useful on its own. Install it
and your agent can explain what a Manager NFT is, how Stable differs from Volatile, what the fees are, and
which steps only the owner can do in the browser — handing over the right deep link for each. Nothing is
connected, nothing can move, and `SKILL.md` handles the no-tools case explicitly rather than guessing at
it. On Claude Code one plugin brings the skill *and* this server, and keeps them updated:

```
/plugin marketplace add https://unisafe.envelop.is/.claude-plugin/marketplace.json
/plugin install depilot@depilot
```

Any other agent takes the skill from the hosted zip:

```bash
npx skills add https://unisafe.envelop.is
```

Every route, including the ones that do not need npm at all, is in
[§6 Install the agent skill](#6-install-the-agent-skill).

**Then add the server, when you want the agent to act.** That is the rest of this README: a config, an
operator keystore, and one `setOperator` transaction per chain. The agent becomes an operator — bounded
by the contract, not by its own restraint (see *Why this is safe*).

The order matters because only the second one costs you anything to set up. Everything below assumes you
are going for it.

It is published to the **GitLab npm Package Registry of this project** — *not* to npmjs.org — so point the
`@envelop` scope at it once. The project is public: no token, no `npm login`.

```bash
npm config set @envelop:registry https://gitlab.com/api/v4/projects/83757781/packages/npm/
npx -y @envelop/mcp-lp        # or: npm i -g @envelop/mcp-lp && envelop-mcp-lp
```

Package page: [`@envelop/mcp-lp`](https://gitlab.com/envelop/protocol-v2/stablelp-ui/-/packages).
`npm view @envelop/mcp-lp version` (once the scope is set) reports the latest published version.

Prefer not to touch your global npm config? Put the same line in an `.npmrc` next to the project you work
in — same effect, local scope:

```bash
echo '@envelop:registry=https://gitlab.com/api/v4/projects/83757781/packages/npm/' >> .npmrc
```

> **Scope it — don't override the whole registry.** `npx --registry=<gitlab url> @envelop/mcp-lp` looks
> equivalent and is not: it redirects *every* package to GitLab, and while GitLab forwards metadata for
> unknown packages to npmjs.org it hands back its own tarball URLs, so the install dies on
> `404 '@scure/base@https://gitlab.com/.../@scure/base/-/base-2.2.0.tgz' is not in this registry`. The
> `@envelop:`-scoped form sends only this one scope to GitLab and leaves everything else on npmjs.

## Why this is safe

The trust boundary is the **contract**, not this server:

- An operator (`setOperator(addr,true)`) can only `allocate` / `allocateFrom` / `reinvest` / `claimFees` /
  `recenter` / `moveLiquidity`, one operation per transaction. It **cannot** withdraw funds, change the
  price oracle, or add/remove operators; a transfer of the NFT revokes every operator.
- Operator swaps **and liquidity adds** fail closed behind the `ChainlinkPriceOracle` guard
  (`OperatorSwapGuardRequired` if no oracle is wired, `PriceOutOfBounds` outside `maxDeviationBps`,
  `SpotPriceOutOfBounds` on an add, `OperatorSwapUnverified` without a fresh feed).
- Revoke everything with one owner transaction: `setOperator(addr,false)`.

On top of that the server adds a **default-deny policy guard** (manager whitelist, per-token amount caps,
a rolling ops/hour rate limit per chain) and **requires an on-chain simulation** before every broadcast.
Transactions are built and simulated **locally** — no remote service decides what gets signed.

## How it fits together

```
LLM agent ──stdio(MCP)──► envelop-mcp-lp ──viem──► your RPC ──► StableLPManager / VolatileLPManager
  (chat)   │              (operator key stays
           │               in this process; operator tools call only RPC,
                           autopilot tools also read prices from insight)
           └──HTTP(MCP)──► envelop-lp-insight ──► index / Envelop API / log scan
                          (hosted, unisafe.envelop.is/mcp; no key, cannot sign)
```

The published binary is a single self-contained file (`dist/server.mjs`, ~2 MB, no `dependencies` of its
own): the planner/liquidity math and ABIs it shares with the stablelp-ui frontend are compiled in, so the
transactions it builds are byte-identical to what the app sends via wagmi. (`viem`/`ox` are declared as
*optional peers* for the from-source build; npm still materialises them on install, so you will see ~20
packages appear — the running server does not load any of them.)

## What ships with the package and what you provide

Baked in: server code, planner math, ABIs, and the infrastructure addresses per chain (UniLens,
StateView, manager implementations, factory block).

**You** provide, because nobody else can know it:

| Yours | Why |
|---|---|
| RPC endpoint per chain | the URL usually embeds your provider key |
| manager addresses | your manager proxies; you created them |
| the operator keystore + its password | your key, encrypted on your disk |

## Setup

### 1. One-time on-chain, per chain (via the app → manager → Operators / Oracle)

- `setOperator(<operator address>, true)` — authorize this server's wallet.
- `setPriceOracle(<oracle>)` — wire the operator-swap guard, and make sure the pair's tokens have feeds.

### 2. Let the agent write the config

Start the server with no config at all: it comes up in **setup mode** (only `get_status` and the
`setup_*` tools) instead of failing. Then paste your manager page link and the RPC URL:

```
you  → https://unisafe.envelop.is/manager/42161/0x6072…264b  (RPC: https://…)
agent → setup_from_manager_url  # derives chain + manager + app origin, verifies the manager on-chain
      → setup_write_config      # writes it, 0600
you  → /mcp                     # reconnect so the server reloads
```

The link alone carries the chain id, the manager address and the frontend origin; the on-chain probe
adds the owner, the manager's name and whether it is stable or volatile (`UniLens.managerConfig`'s
`oracleType`).

### 3. Or write the config yourself

Copy `envelop-mcp-lp.example.json`. Search order: `$MCP_CONFIG` → `--config <path>` →
`./envelop-mcp-lp.json` (CWD) → `~/.config/envelop-mcp-lp/config.json`. Relative paths inside the config
resolve against **the config's own directory**. `chmod 600` it: it can hold an RPC key and a password.

```jsonc
{
  "wallet": { "dir": "~/.foundry/keystores", "password": "" },
  "policy": { "maxOpsPerHour": 20, "maxLegsPerCall": 8, "defaultSlippageBps": 50 },
  "intentTtlBlocks": 200,
  "frontend": { "origin": "https://unisafe.envelop.is", "enabled": false },  // advisory data only
  "chains": {
    "42161": {
      "rpcUrl": "https://…",              // or "rpcUrlEnv": "ARBITRUM_RPC_URL"
      "execute": true,                     // false ⇒ propose/read only
      "managers": [{ "address": "0x…", "type": "volatile", "label": "arb-vol" }]
    },
    "1": { "rpcUrlEnv": "MAINNET_RPC_URL", "execute": false, "managers": [] }
  }
}
```

Per-chain `"addresses": { "lens": "0x…", "stateView": "0x…", "fromBlock": 123 }` is only needed for a
chain (or redeploy) newer than your installed version — otherwise the baked-in addresses are used.

The pre-multichain layout (`chainId`/`rpcUrl`/`managers`/`execute` at the top level) is still accepted and
folded into `chains` automatically.

### 4. The operator wallet

Signing uses an **encrypted keystore** (Web3 Secret Storage v3). Default directory:
`~/.foundry/keystores` when Foundry is installed — so `cast wallet ls` and this server see the same
wallets — otherwise `~/.config/envelop-mcp-lp/keystore`. Files this server creates are named
`envelop-mcp-lp-*` and reported as `managed: true`; anything else in a shared directory is listed but
**never** activated automatically.

| Goal | Tool call |
|---|---|
| brand-new operator wallet | `generate_wallet({ label: "arb-ops", activate: true })` |
| adopt an existing keystore | `import_wallet({ keystorePath: "/abs/UTC--…", password: "<its own>", activate: true })` |
| migrate a plaintext `OPERATOR_PRIVATE_KEY` | `import_wallet({ fromEnv: true, activate: true })` |

Then `setOperator(<address>, true)` from the owner wallet on each chain, and send it gas — `get_wallet`
reports the balance and `estimatedOps` (how many ~400k-gas operations it covers).

Password precedence: **`OPERATOR_KEYSTORE_PASSWORD` → `wallet.passwordFile` → `wallet.password`.** An
empty env var counts as unset. `"password": ""` is supported and means **no passphrase**: still a valid
v3 file (`cast --password ""` opens it), but the key is recoverable by anyone who can read it, so the
0600 file mode is the entire defence — the server warns at every startup.

`use_wallet({ address })` switches wallets **without a restart**: the signer is rebuilt on every chain,
pending intents are dropped (they were simulated from the old operator), authorization is re-checked, and
the choice is remembered in `<wallet.dir>/envelop-mcp-lp.active`. Resolution order at startup: that state
file → `wallet.active` → the only managed keystore → `OPERATOR_PRIVATE_KEY` (legacy fallback).

### 5. Connect an MCP client

This is a **local stdio server**, so the client has to be able to launch a process on the machine where
your keystore and RPC endpoint live: Linux, macOS or Windows with Node ≥ 20.9. Clients that can only
reach remote (HTTP) MCP servers — phone apps, and cloud sandboxes that run somewhere other than your
machine — cannot run it at all; they can still connect the hosted read server (below). On Windows note
that file modes are not enforced, so the empty-keystore-password option protects nothing there: give
the keystore a real password.

Every command below resolves `@envelop/mcp-lp` through npm, so the `@envelop:registry` line from the top
of this README must already be in place — otherwise the client starts the server, `npx` 404s, and the
connection just fails.

**Claude Code** — note that servers are registered **per project scope**, so run this from the directory
you work in:

```bash
claude mcp add envelop-mcp-lp -- npx -y @envelop/mcp-lp
claude mcp list          # ✔ Connected
```

Pass `MCP_CONFIG` (or `--config`) if your config is not in one of the default locations:

```bash
claude mcp add envelop-mcp-lp --env MCP_CONFIG=/abs/path/envelop-mcp-lp.json -- npx -y @envelop/mcp-lp
```

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.envelop-mcp-lp]
command = "npx"
args = ["-y", "@envelop/mcp-lp"]
env = { MCP_CONFIG = "/abs/path/envelop-mcp-lp.json" }
```

In-session, `/mcp` reconnects the server after a config edit — no client restart. Startup diagnostics go
to stderr (stdout is the protocol channel): chains, operator address, key source, per-manager
`authorized=true|false`.

**The hosted read server** — `envelop-lp-insight`, Streamable HTTP, no auth, nothing to install. The
plugin registers it already; by hand:

```bash
claude mcp add --transport http envelop-lp-insight https://unisafe.envelop.is/mcp
```

```toml
[mcp_servers.envelop-lp-insight]
url = "https://unisafe.envelop.is/mcp"
```

Its source is `insight/` in this repository; the same reads are served as REST under
`https://unisafe.envelop.is/v2/…` for the app. It also serves this skill as MCP resources under
`envelop-lp-insight://skill/…`, exactly as the local server does under `envelop-mcp-lp://skill/…` — so a
client that can reach only the hosted server still gets the manual, not just bare tool descriptions.

#### Environment variables

| Variable | Default | What it does |
|---|---|---|
| `MCP_CONFIG` | search order above | Explicit config path (`--config <path>` is equivalent) |
| `<CHAIN>_RPC_URL` | — | Per-chain endpoint when the config has no `rpcUrl`; the names are listed in `.env.example` |
| `OPERATOR_KEYSTORE_PASSWORD` | — | Keystore passphrase; highest precedence — see the wallet section |
| `OPERATOR_PRIVATE_KEY` | — | Fallback raw key. Prefer a keystore |
| `RPC_METRICS_LOG` | — | Append one JSONL record per RPC request, for measuring traffic |

The expensive reads — log scans over a manager's whole history — are no longer here, and `RPC_BUDGET_RPS`
went with them. History, realised fees, operator lists and pool ranking moved to the hosted server at
`https://unisafe.envelop.is/mcp`, where an index answers them instead of a scan. What is left in this
server is the state a transaction is built from, read straight from the chain, one or two calls each.

### 6. Install the agent skill

`plugin/skills/envelop-mcp-lp/` is the operating manual for the agent, written for progressive disclosure: `SKILL.md` is the
short always-loaded part (what the operator may do, read-before-write order, raw base units, the
propose→execute loop and its TTL, the hard rules), and it points at `references/` for the depth —
`errors.md` (every policy `reason` and revert `errorName`, and the fix for each), `tools.md` (parameters,
defaults, result shapes), `setup.md` (install, where the server can run, first run, config shape),
`wallet.md` (keystores, rotation) and `product.md` (what a manager is, the lifecycle, roles, fees, and
the deep links for everything only the owner can do in the browser — so the skill is still useful to
someone meeting unisafe for the first time, or on a client where the server cannot run). Always install the
**whole directory** — a lone SKILL.md loses the references.

Pick the row for your client. Only the plugin can update itself, and only once auto-update is switched on
for its marketplace (below); the rest are copies, so re-run them when the version in `SKILL.md`'s
`metadata.version` moves.

| Client | Command |
|---|---|
| **Claude Code** (recommended: skill **and** server; enable auto-update, see below) | `/plugin marketplace add https://unisafe.envelop.is/.claude-plugin/marketplace.json` then `/plugin install depilot@depilot` |
| Claude Code, straight from git (same plugin, no site involved) | `/plugin marketplace add https://gitlab.com/envelop/protocol-v2/stablelp-ui.git` then `/plugin install depilot@depilot` |
| Codex, Cursor, Copilot, Gemini CLI, … | `npx skills add https://unisafe.envelop.is` (add `--agent codex`, `-g` for user scope) |
| claude.ai / Claude Desktop | download [the zip](https://unisafe.envelop.is/skills/envelop-mcp-lp-latest.zip), then Skills → Upload. The server cannot run there; the skill still explains the product. |
| You already install the npm package | `cp -r "$(npm root -g)/@envelop/mcp-lp/plugin/skills/envelop-mcp-lp" ~/.claude/skills/` |
| From a clone (edits on master picked up live) | `ln -sfn "$PWD/mcp/plugin/skills/envelop-mcp-lp" ~/.claude/skills/envelop-mcp-lp` |

The plugin route is the one to prefer where it exists: it is the only channel Claude Code can update by
itself, and it carries `.mcp.json`, so the server is registered in the same step (`npx` resolves
`@envelop/mcp-lp` through the `@envelop:`-scoped registry flag — no global npm config needed). If you had
already run `claude mcp add envelop-mcp-lp` by hand, remove one of the two or the tools arrive twice.

Notes on the other routes: `npm root -g` rather than `readlink -f "$(which envelop-mcp-lp)"`, because the
package ships `plugin/skills/` whether or not its bin landed on your `PATH`. Only the current version's zip is
hosted — the archive of past versions is the `mcp-v*` git tag and the npm tarball. And the directory is
named `envelop-mcp-lp` on purpose: claude.ai's uploader (and the open Agent Skills spec) require the
folder name to equal the frontmatter `name`, so it must not be renamed on the way in.

### The skill as MCP resources

The server also serves the same six files as MCP resources — `envelop-mcp-lp://skill/SKILL.md` and
`envelop-mcp-lp://skill/references/<file>.md` — and says so in its `instructions`, so an agent that has the
server but no installed skill can fetch the manual, always the one matching the running version. `SKILL.md`
comes back with its frontmatter stripped; the references are byte-for-byte.

This is a **mirror, not an installed skill**: no client registers a resource-served skill as invocable, and
nothing discovers it automatically — the `instructions` string is the only pointer. Install the skill
properly when you can; the resources are the fallback for when you cannot.

## Versions — four numbers, four lifecycles

Four version numbers live in this repository and **none of them is derived from another**. They are not
sloppiness: they version four artifacts that ship through four different pipes, at four different moments.
Two of them are deliberately pinned together; the other two float.

| Number | Lives in | Versions | Released by | Currently |
|---|---|---|---|---|
| **package** | `mcp/package.json` | the server binary (`dist/server.mjs`) | git tag `mcp-v<version>` → GitLab CI publishes `@envelop/mcp-lp` to the GitLab registry; the GitHub mirror's `publish-operator` workflow publishes `@depilot/operator` to npmjs (trusted publishing, provenance) | `1.12.0` |
| **plugin** | `mcp/plugin/.claude-plugin/plugin.json` + the entry in `/.claude-plugin/marketplace.json` | the Claude Code plugin as a unit (skill + both server registrations) | a commit to `master` that changes the number in the catalog | `1.12.0` |
| **skill** | `metadata.version` in `SKILL.md` | the manual itself | a deploy of the site (it names the hosted zip) | `4.12.1` |
| **site** | root `package.json` + `APP_VERSION` in `config/app.ts` | the web app | a deploy of the site | `0.6.0` |

**package == plugin, always.** `npm run check:skill` fails if they differ, and it also fails if the
marketplace entry disagrees with `plugin.json`. The reason is mechanical: the plugin ships `.mcp.json`,
which fetches *the latest published package*, so a plugin release only means something if there is a
package release behind it. One number to bump per release.

**skill floats free**, because the manual changes far more often than the server does — a clearer
explanation, a new error, a corrected link. It also names the published artifact
(`envelop-mcp-lp-<version>.zip`, served alongside a `.sha256`), so **a published skill version's bytes are
immutable**: to fix anything in the skill you bump the number, never rewrite a version in place.

**site is unrelated.** It is here only so nobody assumes it means something for the package.

### What that means for each install route

Claude Code does **not** auto-update a third-party marketplace by default — only Anthropic's own. Turn it
on once: `/plugin` → **Marketplaces** → `envelop` → **Enable auto-update**. Without that, update by hand —
in your shell `claude plugin marketplace update depilot` then `claude plugin update depilot@depilot`, or in
a session `/plugin marketplace update depilot` then **Update now** on the plugin in `/plugin` → Installed —
and finish with `/reload-plugins` (no restart needed). Either way a new plugin arrives only when its
`version` moves, i.e. on a package release.

| You installed via | You get a new skill when | You get a new server when |
|---|---|---|
| the plugin, auto-update on | the plugin version moves — i.e. on a package release; `/reload-plugins` or the next session applies it | on every server start: `npx -y @envelop/mcp-lp` has no version, so it checks the registry and fetches a newer release |
| the plugin, auto-update off (Claude Code's default for this marketplace) | you run `claude plugin marketplace update depilot` + `claude plugin update depilot@depilot` (or **Update now** in `/plugin`), then `/reload-plugins` | same as above — the server does not depend on the plugin version |
| `npx skills add https://unisafe.envelop.is` | you run `npx skills update envelop-mcp-lp` after the site deploys | never; the server is a separate install |
| claude.ai / Claude Desktop zip upload | you download and upload the zip again | never; the server is a separate install |
| `cp -r` from the npm package | you reinstall the package | you reinstall the package |
| MCP resources (nothing installed) | immediately, always: they are the copy that shipped inside the running server | — |

So the skill on the site can legitimately be *ahead* of the skill inside the published package — that is
the normal state between releases, not a bug. At the time of writing, for instance, `@envelop/mcp-lp@0.5.0`
carries skill `3.2.0` while the site serves `3.2.1` (a corrected `metadata.source` link that did not on its
own justify a release).
If you need the two identical, install from the package, or take the plugin and read
`envelop-mcp-lp://skill/SKILL.md`, which is by construction the one the server was built with.

### Releasing

1. Change the skill? Bump `metadata.version` in `SKILL.md`. Merging to `master` deploys the new zip.
2. Change the server? Bump `mcp/package.json`, `plugin.json` and the marketplace entry **to the same new
   number** (`check:skill` enforces it), merge, then `git tag mcp-v<version> && git push origin <tag>`.
   `ci-publish.sh` refuses to publish if the tag does not match `package.json`.
3. The marketplace entry keeps an explicit `version` on purpose: drop it and every commit to `master`
   reads as a plugin update for every user.

## Tools

Every chain-specific tool takes `chainId` (see `list_chains`).

| Tool | Guard | What it does |
|---|---|---|
| `get_status` | read | Config path, operator + key source, and per-chain state: name, execute flag, gas balance, authorization |
| `list_chains` | read | Configured chains, whether their RPC resolves (host only — never the key), whitelisted managers |
| `get_manager_config` | read | Owner/fee/treasury, managed stables (decimals+idle), pools+prices |
| `list_positions` | read | Compact salt-keyed list (inputs for recenter/move/claim/reinvest) |
| `get_pool_price` | read | Live sqrtPriceX96 + tick (StateView.getSlot0) |
| `oracle_status` | read | The oracle guard on every operator swap and add: wired oracle, swap/spot/midpoint bounds, feeds, sequencer |
| `get_wallet` / `list_wallets` | read | Active wallet + balances per chain; keystores on disk |
| `generate_wallet` / `import_wallet` | wallet | New or adopted keystore; returns the **address only** |
| `use_wallet` | wallet | Hot-swap the signer on every chain |
| `propose_allocate` | build+sim | Size legs, simulate `allocate`/`allocateFrom`, return plan + intentId |
| `propose_recenter` | build+sim | Volatile-only; simulate `recenter` (new range, same pool) |
| `propose_move` | build+sim | Volatile-only; simulate `moveLiquidity` — free a position and re-deploy it in another of the manager's pools in one transaction (no shared currency: a v2.2 manager bridges, older ones refuse) |
| `propose_claim_fees` | build+sim | Simulate `claimFees(salt)` |
| `propose_reinvest` | build+sim | Stable-only; simulate `reinvest(leg)` |
| `execute_<op>(intentId)` | policy+resim | Re-simulate at the current block, enforce limits, broadcast on the intent's own chain |
| `setup_from_manager_url` / `setup_write_config` | setup | Turn a manager link into a config; write it |

**Amounts are raw base units** (string integers) — read decimals from `get_manager_config`.
A proposed intent expires after `intentTtlBlocks` blocks (default 200, overridable per chain as
`chains.<id>.intentTtlBlocks` — 200 blocks is ~50 s on Arbitrum and ~40 min on Ethereum); `execute`
re-simulates before broadcasting. Intents are process-local and single-use: a restart, a reconnect or a `use_wallet` drops
every pending one.

Before the server has a config, only `setup_from_manager_url`, `setup_write_config` and a reduced
`get_status` are registered — the rest of the table appears after the first `setup_write_config` and a
reconnect. Failures come back as JSON with a machine `reason` (a policy reason, or
`simulation_reverted` / `send_reverted` with the decoded `errorName`, or `internal_error`) — `plugin/skills/envelop-mcp-lp/references/errors.md`
lists them all with the fix for each.

## Development (from the repo)

The server lives in `mcp/` inside the [stablelp-ui](https://gitlab.com/envelop/protocol-v2/stablelp-ui)
repository and imports the frontend's planner/ABIs directly, so the published bundle can never drift from
the UI.

```bash
npm ci                      # repo root: provides viem + ox (peers here, one copy on purpose)
cd mcp && npm ci            # server-only deps: MCP SDK, zod, tsx, esbuild
npm run typecheck
npm test                    # this package's vitest suite (runs as the `mcp` project of the root config)
npm run selftest            # keystore layer vs the official Web3 Secret Storage vectors
npm run check:skill         # the skill still matches the server (tools, policy reasons, links) AND the
                            # plugin/marketplace/site artifacts still agree — it runs ../scripts/gen-agent-dist.mjs
npm run build               # dist/server.mjs (+ .map, .LEGAL.txt) and a secret scan of the artifact
npm start                   # run from source via tsx (Node 20+: tsx needs Array.toReversed)
npm pack                    # what CI publishes on a mcp-v* tag
```

> **Both installs are required, and the second one is not optional for the tests.** This package runs on
> **zod v4** while the repo root is on **v3**; Node and Vite resolve from the importer outwards, so
> `mcp/*.ts` finds `mcp/node_modules/zod` and `src/*.ts` finds the root's. Skip `cd mcp && npm ci` and
> resolution falls through to the root — the suite then dies on `z.object(...).prefault is not a
> function`, a v4-only API, pointing at a line in `config.ts` that is perfectly fine.
> `mcp/vitest.setup.ts` checks for this up front and says so, rather than letting the TypeError be the
> first symptom.

Tests live beside the code they cover (`mcp/*.test.ts`) and run as the **`mcp` project** of the root
`vitest.config.ts` — a Node environment, sharing the app's path aliases so a test can import the
`src/lib/**` half the bundle inlines. `npm run test:run` at the root runs both projects;
`npx vitest run --project mcp` runs only this one. `keystore.selftest.ts` stays out of vitest
deliberately: its scrypt vectors burn ~2 s of CPU each by design.

> **Inside `mcp/`, `npx -y @envelop/mcp-lp` does not fetch the published package.** This directory's own
> `package.json` declares the `envelop-mcp-lp` bin, so `npm exec` resolves that *name* against the local
> project and dies with `sh: 1: envelop-mcp-lp: not found` instead of installing from the registry. It is a
> developer-only trap — from any other directory the same command installs and runs 0.5.0 — but in here use
> `npm start` (tsx, from source) or `node dist/server.mjs` (the built bundle).

`plugin/` is the Claude Code plugin (its manifest, its `.mcp.json`, and the skill itself). It is a
subdirectory rather than `mcp/` itself for one blunt reason: `claude plugin install` runs `npm install`
in the plugin root, so a plugin rooted at `mcp/` copied 38 MB of this package's dev dependencies into
every user's plugin cache — for nothing, since the server is fetched by `npx` from the registry.
`skill.check.ts` fails if a `package.json` ever appears there.

Publishing happens in GitLab CI on a `mcp-v<version>` tag (`ci-publish.sh`), into this project's npm
Package Registry — `https://gitlab.com/api/v4/projects/83757781/packages/npm/`, browsable under
[Deploy → Package Registry](https://gitlab.com/envelop/protocol-v2/stablelp-ui/-/packages). GitLab accepts
publishes only through the **project-level** endpoint, and the scope must be the root namespace
(`@envelop`) so consumers can install without overriding their default registry for everything else.
The tag must match `package.json`'s `version` or the job fails.

## Autopilot (1.6)

The same package runs a manager on its own (tasks 199–207). Everything is optional and layered: the
tools alone (L1); the engine's view and candidates by a strategy (L2: `get_brief`, `list_candidates`,
`execute_candidate`, `get_journal`, `get_budget`); the executor on a timer (L3); notifications or an
open session as the brain (L4). The full guide is the skill's `references/autopilot.md`.

```bash
npx @envelop/mcp-lp run --once            # one pass over the managers in autopilot.json
npx @envelop/mcp-lp autopilot install     # every 10 min: systemd (Linux), launchd (macOS), Task Scheduler (Windows)
npx @envelop/mcp-lp autopilot status | password | unfreeze <chainId> <manager> | uninstall
npx @envelop/mcp-lp strategy add think-tank/<slug> [--manager 0x… [--salts 0x…,…] [--mode propose]] | list   # 1.7
```

- **Envelop Think Tank strategies** (1.7, task_230): `strategy add` installs one from the shelf at
  unisafe.envelop.is/strategies, checked against the shelf's sha256 and the strategy's manager template;
  it runs only the positions in its pools (or the `scope.salts` the owner picked) — the rest of the
  manager is left alone.

- **Strategies** (`strategies/`): `envelop/follow-price` (Volatile — recenter on the oracle reference at a
  volatility-sized width, narrow over-wide ranges, allocate idle) and `envelop/compound` (Stable —
  reinvest, allocate idle). `strategy.json` + `STRATEGY.md`, no code, bounded overrides, sha256 pin.
- **Economics:** an action must pay back several times its gas and swap fee within days at the
  position's own fee rate (insight `get_prices` and history).
- **Shared state** (`engine.*`): budget, cooldowns, breaker, journal and tick samples on disk, one send
  lock and one nonce sequence for the server and the executor.
- **Brains:** rules (default), an open Claude Code session (`session`), or the user's API key (`api`).
- `autopilot.json` lives beside the MCP config; `mode: "propose"` (the default) simulates and never sends.

The task_193 bot (`autopilot.ts`, `autopilot-systemd/`, repo only) runs the owner's managers until
task_207 moves them onto the executor; then it is removed.

## Notes / limits

- **Keystore crypto** lives in `wallet.ts` and uses `ox/Keystore` (ox ships inside viem — no new
  dependency, one copy of the `@noble/*` primitives). Only the **synchronous** API is used:
  `toKeyAsync`/`scryptAsync` in ox 0.14.x ignore the keystore's `r`/`p` and reject geth-standard files as
  "corrupt keystore". Generated keystores always use `r=8, p=1`; unlocking costs ~1.5 s of CPU at
  `n=262144` (startup and explicit wallet tools only, never a hot path).
- The wallet is one EOA across chains; each chain still needs its own `setOperator`, gas and oracle feeds.
- `policy`, the rate limiter and the intent store are per process; an `intentId` is bound to its chain.
- Sizing needs a `StateView` address for the chain; where there is none, `get_pool_price` returns
  `hasSource: false` and allocate cannot compute `minLiquidity`.
- USD notional caps are not enforced — amount caps are per-token base units. Whitelist + rate limit +
  mandatory simulate are the active guards.
