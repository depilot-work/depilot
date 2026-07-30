# task_042 — Ship the `envelop-mcp-lp` skill through four channels

## Why

The skill existed in exactly one place, `mcp/skill/`, and reached people through exactly two manual
routes: install the npm package from the GitLab registry and `cp -r` a directory out of it, or `ln -sfn`
it from a clone. So getting ~40 KB of markdown required configuring a scoped npm registry and installing
a package; nobody got updates; Codex/Cursor users had no one-liner; and claude.ai could not take it at
all, because its uploader requires the folder in the zip to be named after the frontmatter `name` and
ours was named `skill`.

The tempting fix — "serve SKILL.md from the site at its own URL" — is not a distribution channel. No
client installs a skill from an HTTPS URL; an agent can only `WebFetch` it into context, losing the
frontmatter trigger, the `references/`, the version and any persistence, and Anthropic warns specifically
against skills that fetch themselves from external URLs. Registering `skill://` resources as invocable
skills is an unmerged MCP SEP and a closed-as-not-planned Claude Code request.

What the site *can* legitimately do is host a plugin marketplace catalog (`/plugin marketplace add`
accepts a direct HTTPS URL to a `marketplace.json`) and host the zip that claude.ai and `npx skills add`
consume. That plus a plugin, and the server serving its own manual, is this task.

## What changed

### The skill directory is now named after the skill, inside a plugin root

`git mv mcp/skill mcp/plugin/skills/envelop-mcp-lp`. One directory now satisfies every channel at once: the
plugin's default `<plugin-root>/skills/` scan (so `plugin.json` needs no `skills` override), the claude.ai
zip requirement, `npx skills add`, and the npm package (`files` ships `plugin/`, dotfiles included, so the
installed package also works as a `--plugin-dir` target).

The plugin root is `mcp/plugin`, not `mcp` — found by measuring rather than by reading docs. `claude plugin
install` runs `npm install` in the plugin root, so with the plugin rooted at `mcp/` every install dropped
**38 MB** of this package's dev dependencies (esbuild, tsx, the MCP SDK) into the user's plugin cache, for
nothing: the server is fetched by `npx` from the registry at runtime. A root with no `package.json` caches
88 KB instead, and `skill.check.ts` now fails if a `package.json` ever appears there.

`SKILL.md` frontmatter is now portable: the non-spec top-level `version: 3.1.0` moved to
`metadata.version: 3.2.0` (Claude Code tolerated it; the open Agent Skills spec and the claude.ai
uploader do not), `metadata.source` points at the new path, and `metadata.marketplace` is new.

### A. Claude Code plugin + our own marketplace

- **`mcp/plugin/.claude-plugin/plugin.json`** — plugin `unisafe`, version tracking `mcp/package.json`, no
  `skills` field (default scan finds it), `mcpServers: ["./.mcp.json"]`.
- **`mcp/plugin/.mcp.json`** — `npx -y --@envelop:registry=<gitlab project registry> @envelop/mcp-lp`. The
  scoped flag is load-bearing: a bare `npx -y @envelop/mcp-lp` 404s (not on npmjs.org) and a whole-registry
  `--registry=` override dies fetching a transitive tarball, as README already documented. Verified in a
  clean `HOME` + empty npm cache: the package resolves and the server boots in unconfigured mode.
- **`.claude-plugin/marketplace.json`** (repo root) — one entry whose source is
  `git-subdir` on `mcp/plugin`. Absolute on purpose: a URL-hosted catalog downloads only the JSON, so a
  relative source would be unresolvable for anyone adding the branded URL — and the sparse partial clone
  keeps everything but the plugin out of every user's `~/.claude/plugins/cache`.

So `/plugin marketplace add <the branded URL, or the git URL>` then `/plugin install unisafe@envelop`
installs skill *and* server, and is the only channel that auto-updates.

### B. What the site serves

**`scripts/gen-agent-dist.mjs`** (new, zero-dep) runs as `prebuild`, so its output exists in the Docker
builder before the runner stage copies `/app/public`:

- `public/.claude-plugin/marketplace.json` — a copy of the repo-root catalog. Copied, not committed
  twice, because two files in git is the drift the branded URL would otherwise introduce.
- `public/skills/envelop-mcp-lp-<metadata.version>.zip` (+ `-latest.zip` alias + `.sha256`) — single
  top-level entry `envelop-mcp-lp/`, STORE-only with a fixed 1980-01-01 DOS timestamp so a rebuild is
  byte-identical (DEFLATE would make the bytes depend on the zlib version and the published digest
  meaningless; `node:20-alpine` has no `zip` binary and the frontend has no archive library).

`public/` rather than a route handler: dot-directories under `public/` are served (verified by curl), the
zip needs a generator regardless, and nothing has to be read at runtime. `next.config.mjs` gains its first
`headers()` — `max-age=300` for both paths (never `immutable`: the catalog and `-latest.zip` change in
place) plus CORS on the catalog. `config/app.ts` exports `PLUGIN_MARKETPLACE_URL` / `SKILL_ZIP_URL`, and
both generated paths are gitignored.

### C. The skill as MCP resources

**`mcp/skillres.ts`** (new) + wiring in `mcp/server.ts`: the six files are registered as resources under
`envelop-mcp-lp://skill/…` and the server now passes an `instructions` string that points there (it
passed none before). `SKILL.md` is served with its frontmatter stripped, references byte-for-byte.
Registered in unconfigured mode too — a server with no config is exactly when the agent most needs to know
what the product is.

The markdown is read from disk with two candidate paths (`<pkg>/plugin/skills/…` beside `dist/`, and
`mcp/plugin/skills/…` beside `server.ts`) rather than inlined by esbuild: `tsx` cannot import `.md`, so inlining
would split dev from prod in the code that serves documentation. Verified in both modes, including from an
unpacked `npm pack` tarball. `mcp/build.mjs` now refuses to build if any of the six files is missing.

A vendor scheme, not `skill://`: `skills/list` is an unmerged SEP, and no client discovers a resource-served
skill. This is a version-locked mirror for people who installed only the server, and the README says so.

### D. One-liners and copy

`mcp/README.md` — a six-row install table (plugin via branded URL / plugin via git / `npx skills add` /
claude.ai upload / `cp -r` from the npm package / `ln -sfn` from a clone) and a section on the MCP-resource
mirror. `references/setup.md` — leads with the plugin, keeps the manual `claude mcp add` and the warning
against `npx --registry=`, and now documents installing the skill itself elsewhere. Landing `#ai` shows two
commands built from the `config/app.ts` constants; `src/content/landing.ts` gains one sentence in the AI
FAQ; `public/llms.txt` gains an `## AI agents` section and three links, and `llms-full.txt` a fuller
section plus the three FAQ answers that were already in `landing.ts` but missing there (pre-existing drift).

### The guard grew with the surface

`mcp/skill.check.ts` had four sections; it now has nine. New: frontmatter portability (name == directory,
no top-level `version`, a `metadata.version` in the shape the generator greps, description ≤ 1024);
`plugin.json` (declared paths exist, version == `mcp/package.json`, no `package.json` in the plugin root);
`marketplace.json` (single entry agreeing with `plugin.json`, `git-subdir` on `mcp/plugin`,
URL == `repository.url`); resources ↔ files on disk in
both directions plus `instructions` still wired; and it **runs `scripts/gen-agent-dist.mjs` into a temp
dir** to prove the served catalog is byte-identical to the repo one and that the zip still matches the URLs
`config/app.ts` advertises. Negative-tested: a plugin version bump, a top-level `version:`, and a changed
`SKILL_ZIP_URL` each fail it.

CI: `check:skill` now also runs in `ci-publish.sh` (a tag pipeline has no `changes:` rule, so
`mcp-typecheck` never ran for it — a tag could publish a drifted skill), the `test` job runs the generator
with `--out /tmp/agent-dist` so a broken generator fails on the branch instead of on the production host,
and `.ci_paths` gains `.claude-plugin/**`.

## Tests

- `cd mcp && npm run check:skill && npm run typecheck && npm run selftest && npm run build` — 23 tools,
  16 policy reasons, 6 app routes, 6 skill resources; bundle 1.90 MB, secret scan clean.
- Root `npm run lint && npm run typecheck && npm run test:run` — 606 tests, 42 files.
- `npm run gen:agent-dist` twice → identical sha256; `unzip -t` clean; single top-level entry.
- `npm run build && npm start` → `/.claude-plugin/marketplace.json` 200 `application/json` `max-age=300`
  with CORS, `/skills/envelop-mcp-lp-latest.zip` 200 `application/zip`, bytes equal to the built file.
- MCP resources read over a real stdio client from source *and* from an unpacked tarball; frontmatter
  stripped, `instructions` carries the skill version.
- `claude plugin validate .` and `... ./mcp/plugin` pass;
  `claude --plugin-dir ./mcp/plugin plugin details unisafe` shows Skills (1) `envelop-mcp-lp`, MCP servers
  (1), ~180 always-on tokens.
- **Installed for real** from a `git-subdir` source: a bare clone of this branch served over `file://`,
  `claude plugin marketplace add` + `claude plugin install unisafe@envelop` in an empty `HOME` → the cache
  holds 88 KB and only the plugin directory, and the installed plugin reports the skill and the server.
- `npm pack` ships `plugin/skills/**`, `plugin/.claude-plugin/plugin.json` and `plugin/.mcp.json`; the
  bundled server serves its resources from an unpacked tarball.
- Playwright: the four `landing-*` baselines are updated. The run also rewrote 30 other baselines and
  created 12 that never existed — pre-existing drift, unrelated to this change, so those were reverted and
  dropped. Rebaselining them here would have buried whatever caused it.

## Follow-ups (not this task)

- ~~Publish `mcp-v0.5.0`~~ — **done**: branch and tag pushed, `mcp-publish` green, `@envelop/mcp-lp@0.5.0`
  is in the registry. Verified from the registry under an MCP host's sanitized environment (only
  HOME/PATH/SHELL passed) and a neutral cwd: server 0.5.0, skill 3.2.0, all six resources, 3 tools in
  unconfigured mode. Note the tag points at the commit that was published, so any later commit on this
  branch is *not* in 0.5.0 — including the README note below.
- A developer-only trap found while verifying: run from inside `mcp/`, `npx -y @envelop/mcp-lp` never
  reaches the registry, because this package's own `package.json` declares that bin name and `npm exec`
  resolves it locally (`sh: 1: envelop-mcp-lp: not found`). Documented in the README dev section; users are
  unaffected, and the plugin's `.mcp.json` is fine.
- The end-to-end `git-subdir` install can only be smoke-tested once this is on `master`
  (`/plugin marketplace add https://gitlab.com/envelop/protocol-v2/stablelp-ui.git`), and the branded URL
  once it is deployed. Both were exercised locally via `--plugin-dir` and a local marketplace path.
- claude.ai's uploader was not tested against this exact zip (STORE-only, standard format, 42 KB).
- `/.well-known/agent-skills/index.json` (Cloudflare's Agent Skills Discovery RFC 0.2.0) is deliberately
  not shipped — no client reads it yet; the generator marks where it would go.
