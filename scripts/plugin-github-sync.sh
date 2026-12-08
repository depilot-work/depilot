#!/bin/sh
# plugin-github-sync.sh — publish mcp/plugin to github.com/dao-envelop/unisafe-plugin, the repo the Claude
# plugin directory (claude.ai/directory/manage) reads from. The directory takes plugins from GitHub only;
# ours lives here, in GitLab (task_284 step 5).
#
# The GitHub copy is mcp/plugin-directory — the read-only DIRECTORY edition (task_285), its own source, not
# a rewrite of mcp/plugin: one remote server at /mcp/directory (no paid x402 tools, which both Anthropic's and
# OpenAI's directories refuse), no local stdio server (the Anthropic directory accepts those only from
# verified organizations), its own skill `unisafe-insight`. The full plugin in mcp/plugin — the marketplace,
# `npx skills add`, the skill zip — is untouched by this script. The version is set from mcp/package.json.
# Env: PLUGIN_GITHUB_DEPLOY_KEY — the private half of a deploy key with write access on that repo.
#      PLUGIN_GITHUB_REPO (default git@github.com:dao-envelop/unisafe-plugin.git), DRY_RUN=1 to stop
#      before push. Idempotent: nothing changed → no commit, no push.
set -eu

REPO="${PLUGIN_GITHUB_REPO:-git@github.com:dao-envelop/unisafe-plugin.git}"
SRC="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$SRC/mcp/package.json').version")"
SHA="$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo local)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

: "${PLUGIN_GITHUB_DEPLOY_KEY:?PLUGIN_GITHUB_DEPLOY_KEY is not set}"
printf '%s\n' "$PLUGIN_GITHUB_DEPLOY_KEY" > "$WORK/key"
chmod 600 "$WORK/key"
export GIT_SSH_COMMAND="ssh -i $WORK/key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=$WORK/known_hosts"

git clone -q "$REPO" "$WORK/repo" 2>/dev/null || { mkdir -p "$WORK/repo"; git -C "$WORK/repo" init -q -b main; git -C "$WORK/repo" remote add origin "$REPO"; }
cd "$WORK/repo"
git checkout -q -B main
find . -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
cp -R "$SRC/mcp/plugin-directory/." .

node -e '
  const fs = require("fs"), [version] = process.argv.slice(1);
  const p = JSON.parse(fs.readFileSync(".claude-plugin/plugin.json", "utf8"));
  p.version = version;
  fs.writeFileSync(".claude-plugin/plugin.json", JSON.stringify(p, null, 2) + "\n");
  const servers = JSON.parse(fs.readFileSync(".mcp.json", "utf8")).mcpServers;
  for (const [name, s] of Object.entries(servers)) {
    if (s.type !== "http" || s.url !== "https://unisafe.envelop.is/mcp/directory") throw new Error("unexpected server " + name);
  }
' "$VERSION"

git add -A
if git diff --cached --quiet; then echo "plugin-github-sync: nothing changed"; exit 0; fi
git -c user.name="Envelop CI" -c user.email="ci@envelop.is" commit -q \
  -m "Sync from stablelp-ui ${SHA} (mcp-lp ${VERSION})" \
  -m "Read-only directory edition (mcp/plugin-directory): one remote server at /mcp/directory."
[ "${DRY_RUN:-}" = 1 ] && { echo "plugin-github-sync: dry run, not pushed"; git show --stat HEAD | tail -20; exit 0; }
git push -q origin main
echo "plugin-github-sync: pushed $(git rev-parse --short HEAD)"
