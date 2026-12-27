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

# package-lock carries its own copy of the version and `npm ci` does not compare them, so it drifts
# silently and then ships a lockfile describing a different release than the package.
locked=$(node -e 'process.stdout.write(require("./package-lock.json").version)')
if [ "$locked" != "$have" ]; then
  echo "package-lock.json version $locked does not match package.json $have — run npm install in mcp/" >&2
  exit 1
fi

# The tag must be on master. `git tag mcp-v9 <any sha>` publishes from that sha, and a tag pipeline runs
# neither `test` nor `mcp-typecheck` (both gate on $CI_COMMIT_BRANCH, which a tag pipeline has not got).
# Without this, a branch that never passed review can go straight to the registry — and this artifact
# signs transactions.
if [ -n "${CI_COMMIT_SHA:-}" ]; then
  git fetch --quiet origin master
  if ! git merge-base --is-ancestor "$CI_COMMIT_SHA" origin/master; then
    echo "$CI_COMMIT_TAG ($CI_COMMIT_SHA) is not an ancestor of origin/master — tag a merged commit" >&2
    exit 1
  fi
fi

# The bundle inlines ~900 lines of planner/ABI code shared with the UI (see build.mjs), and the only
# tests covering it live in the root project. A tag pipeline skips the root `test` job, so run it here
# rather than publish code whose shared half was never exercised.
#
# `app` and `mcp` only. The third vitest project, `insight`, covers a separate service this bundle does
# not contain a line of, and its dependencies live in insight/node_modules — which this job does not
# install (the `test` job does; see .gitlab-ci.yml). A bare `npm run test:run` therefore could not even
# LOAD insight/indexDb.test.ts ("Cannot find package 'pg'"), and took the publish down with it.
( cd .. && npm run test:run -- --project app --project mcp )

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

# The package is @depilot/operator on npmjs (task_314). The GitLab registry only takes the root
# namespace's scope, so the same build goes out here under its old name, @envelop/mcp-lp, for every
# install that still runs `npx --@envelop:registry=... @envelop/mcp-lp`. Both bins are in it. The CI
# checkout is thrown away after the job, so package.json is renamed in place.
npm pkg set name=@envelop/mcp-lp
echo "publishing $have as @envelop/mcp-lp to $registry"
npm publish --userconfig "$npmrc"
