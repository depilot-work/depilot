#!/bin/sh
# Publish @envelop/mcp-lp to this project's GitLab npm Package Registry. Run by the `mcp-publish` CI job
# on a `mcp-v<version>` tag; kept as a file so the quoting lives here instead of inside YAML.
#
# GitLab accepts publishes only through the PROJECT-level endpoint, and the package scope must be the
# root namespace (@envelop) so consumers can install it without overriding their default registry.
# CI_JOB_TOKEN is sufficient — no extra secret. Expects to be run from the repo root.
set -eu

: "${CI_SERVER_HOST:?not set}"
: "${CI_PROJECT_ID:?not set}"
: "${CI_JOB_TOKEN:?not set}"
: "${CI_COMMIT_TAG:?not set}"

cd "$(dirname "$0")"

# The tag is the source of truth for the version; a mismatch means the bump was forgotten.
want=${CI_COMMIT_TAG#mcp-v}
have=$(node -e 'process.stdout.write(require("./package.json").version)')
if [ "$want" != "$have" ]; then
  echo "tag $CI_COMMIT_TAG does not match package.json version $have" >&2
  exit 1
fi

npm run typecheck
# The tag pipeline has no `changes:` rule, so mcp-typecheck does not run for it — without this line a tag
# could publish a package whose skill has drifted from the server, which is the one thing check:skill is
# for. It also re-runs the site generator, so a tag cannot ship a skill the zip builder chokes on.
npm run check:skill
npm run selftest
npm run build

registry="https://$CI_SERVER_HOST/api/v4/projects/$CI_PROJECT_ID/packages/npm/"
npmrc=$(mktemp)
trap 'rm -f "$npmrc"' EXIT
{
  echo "@envelop:registry=$registry"
  echo "//$CI_SERVER_HOST/api/v4/projects/$CI_PROJECT_ID/packages/npm/:_authToken=$CI_JOB_TOKEN"
} > "$npmrc"

echo "publishing $have to $registry"
npm publish --userconfig "$npmrc"
