#!/bin/sh
# plugin-github-sync.sh — publish mcp/plugin to github.com/dao-envelop/unisafe-plugin, the repo the Claude
# plugin directory (claude.ai/directory/manage) reads from. The directory takes plugins from GitHub only;
# ours lives here, in GitLab (task_284 step 5).
#
# The GitHub copy is the DIRECTORY flavour of the plugin, not a mirror byte for byte:
#   * the hosted server points at /mcp/directory — the read-only endpoint without the paid x402 tools,
#     which both Anthropic's and OpenAI's directories refuse as crypto transfers / paid digital services;
#   * the local server's npx package is pinned to mcp/package.json's version — the pre-submission
#     checklist asks for pinned npx versions.
# The marketplace (.claude-plugin/marketplace.json at the repo root) and the site keep the full /mcp.
#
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
cp -R "$SRC/mcp/plugin/." .

node -e '
  const fs = require("fs"), [version] = process.argv.slice(1);
  const j = JSON.parse(fs.readFileSync(".mcp.json", "utf8"));
  const local = j.mcpServers["envelop-mcp-lp"], hosted = j.mcpServers["envelop-lp-insight"];
  local.args = local.args.map(a => a === "@envelop/mcp-lp" ? `@envelop/mcp-lp@${version}` : a);
  if (!local.args.includes(`@envelop/mcp-lp@${version}`)) throw new Error("npx package arg not found");
  if (hosted.url !== "https://unisafe.envelop.is/mcp") throw new Error("unexpected hosted url " + hosted.url);
  hosted.url = "https://unisafe.envelop.is/mcp/directory";
  fs.writeFileSync(".mcp.json", JSON.stringify(j, null, 2) + "\n");
' "$VERSION"

git add -A
if git diff --cached --quiet; then echo "plugin-github-sync: nothing changed"; exit 0; fi
git -c user.name="Envelop CI" -c user.email="ci@envelop.is" commit -q \
  -m "Sync from stablelp-ui ${SHA} (mcp-lp ${VERSION})" \
  -m "Directory flavour of mcp/plugin: hosted server at /mcp/directory, local server pinned to ${VERSION}."
[ "${DRY_RUN:-}" = 1 ] && { echo "plugin-github-sync: dry run, not pushed"; git show --stat HEAD | tail -20; exit 0; }
git push -q origin main
echo "plugin-github-sync: pushed $(git rev-parse --short HEAD)"
