#!/bin/sh
# Publish insight/server.json to the official MCP Registry (task_173).
#
# Run by the `mcp-registry` CI job after `deploy`, from the repository root. Idempotent: the registry
# makes a published version immutable and answers a second publish of it with 400 "already exists",
# so the version is looked up first and an existing one is a clean skip — a pipeline re-run must not
# turn red for having nothing to do. Changing anything in server.json therefore means bumping the
# insight version (insight/package.json), which this script checks the two agree on.
#
# Namespace `is.envelop.unisafe/*` is proven by HTTP: the registry fetches
# https://unisafe.envelop.is/.well-known/mcp-registry-auth (public ed25519 key, served from
# public/.well-known/) and checks a signature made with the private half, held only in the masked CI
# variable MCP_REGISTRY_KEY (hex). No variable ⇒ skip with a note, not a failure: the job must not
# block deploys on a key that is not in place yet.
set -eu

PUBLISHER_VERSION=v1.8.1
REGISTRY=https://registry.modelcontextprotocol.io
DOMAIN=unisafe.envelop.is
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
curl -fsSL "https://github.com/modelcontextprotocol/registry/releases/download/$PUBLISHER_VERSION/mcp-publisher_linux_amd64.tar.gz" \
  | tar xz -C "$tmp" mcp-publisher
# The CLI keeps its token under $HOME; give it a throwaway one so nothing outlives the job.
export HOME="$tmp"

"$tmp/mcp-publisher" validate "$SERVER_JSON"
"$tmp/mcp-publisher" login http --domain "$DOMAIN" --private-key "$MCP_REGISTRY_KEY"
cp "$SERVER_JSON" "$tmp/server.json"
(cd "$tmp" && ./mcp-publisher publish)
echo "registry: published $name@$version"
