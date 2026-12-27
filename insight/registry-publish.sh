#!/bin/sh
# Publish insight/server.json to the official MCP Registry (task_173).
#
# Run by the `mcp-registry` CI job after `deploy`, from the repository root. Idempotent: the registry
# makes a published version immutable and answers a second publish of it with 400 "already exists",
# so the version is looked up first and an existing one is a clean skip — a pipeline re-run must not
# turn red for having nothing to do. Changing anything in server.json therefore means bumping the
# insight version (insight/package.json), which this script checks the two agree on.
#
# Namespace `work.depilot/*` (since the Depilot rebrand, task_311; `is.envelop.unisafe/insight` stays in the
# registry at 0.10.2 as the old name) is proven by HTTP: the registry fetches
# https://depilot.work/.well-known/mcp-registry-auth (public ed25519 key, served from
# public/.well-known/) and checks a signature made with the private half, held only in the masked CI
# variable MCP_REGISTRY_KEY (hex). No variable ⇒ skip with a note, not a failure: the job must not
# block deploys on a key that is not in place yet.
set -eu

PUBLISHER_VERSION=v1.8.1
# sha256 of mcp-publisher_linux_amd64.tar.gz for PUBLISHER_VERSION, as listed in that release's
# registry_<ver>_checksums.txt. Bump the two together.
PUBLISHER_SHA256=a06c9096dcb9727c13555b6be26c7effa707b01f06a4c561ba7a3635443cf2cc
REGISTRY=https://registry.modelcontextprotocol.io
DOMAIN=depilot.work
SERVER_JSON=insight/server.json

if [ -z "${MCP_REGISTRY_KEY:-}" ]; then
  echo "registry: MCP_REGISTRY_KEY not set — skipping (see task_173)"
  exit 0
fi

name=$(node -p "require('./$SERVER_JSON').name")
version=$(node -p "require('./$SERVER_JSON').version")
pkg=$(node -p "require('./insight/package.json').version")
if [ "$version" != "$pkg" ]; then
  echo "registry: $SERVER_JSON version $version != insight/package.json $pkg — bump both together" >&2
  exit 1
fi

enc_name=$(node -p "encodeURIComponent('$name')")
code=$(curl -s -o /dev/null -w '%{http_code}' "$REGISTRY/v0.1/servers/$enc_name/versions/$version")
if [ "$code" = "200" ]; then
  echo "registry: $name@$version already published — nothing to do"
  exit 0
fi

# The registry reads the key from the LIVE site; the deploy that put it there must have landed.
want=$(tr -d '\r\n' < public/.well-known/mcp-registry-auth)
live=$(curl -fsS "https://$DOMAIN/.well-known/mcp-registry-auth" | tr -d '\r\n') || live=""
if [ "$want" != "$live" ]; then
  echo "registry: live /.well-known/mcp-registry-auth does not match the repository copy — not publishing" >&2
  exit 1
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/publisher.tar.gz" \
  "https://github.com/modelcontextprotocol/registry/releases/download/$PUBLISHER_VERSION/mcp-publisher_linux_amd64.tar.gz"
if ! echo "$PUBLISHER_SHA256  $tmp/publisher.tar.gz" | sha256sum -c - >/dev/null; then
  echo "registry: mcp-publisher $PUBLISHER_VERSION checksum mismatch — not running it" >&2
  exit 1
fi
tar xzf "$tmp/publisher.tar.gz" -C "$tmp" mcp-publisher
# The CLI keeps its token under $HOME; give it a throwaway one so nothing outlives the job.
export HOME="$tmp"

"$tmp/mcp-publisher" validate "$SERVER_JSON"
# Not `mcp-publisher login http --private-key <hex>`: the CLI takes the key only as that
# flag, i.e. in argv, readable via `ps` by anyone on the shared runner (task_177). registry-login.mjs
# does the same login reading the key from the environment, and writes the token file `publish` reads.
node insight/registry-login.mjs "$DOMAIN" "$REGISTRY"
cp "$SERVER_JSON" "$tmp/server.json"
(cd "$tmp" && ./mcp-publisher publish)
echo "registry: published $name@$version"
