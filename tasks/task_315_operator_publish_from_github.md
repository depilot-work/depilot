# task_315 — Depilot: publish @depilot/operator from the GitHub mirror with npm trusted publishing

heal: no — made in the interactive session (rebrand, 2026-12-27; the owner's call: publish from GitHub, not GitLab)

- `.github/workflows/publish-operator.yml` runs only in `depilot-work/depilot`, the GitLab push mirror, on tag `mcp-v*` (or by hand).
  - It checks that the tag matches `mcp/package.json`, and skips a version that npmjs already has.
  - It runs typecheck, check:skill, selftest and build, then `npm publish --provenance` through OIDC: environment `npm`, `id-token: write`, no token.
- On npmjs, `@depilot/operator` has a trusted publisher: GitHub Actions, `depilot-work/depilot`, `publish-operator.yml`, environment `npm`. The owner sets it up. 1.11.0 was published once by hand with a 7-day token, which is deleted afterwards.
- `mcp/package.json` `repository` points at `github.com/depilot-work/depilot` (directory `mcp`): provenance requires it to match the publishing repo.
- GitLab CI is unchanged: the same tag still publishes `@envelop/mcp-lp` to the GitLab registry.
- **Risk to watch:** this is the first commit touching `.github/workflows` that goes through the GitLab→GitHub mirror, which pushes with a deploy key. If GitHub refuses it, the mirror's `last_error` says so, and the mirror needs a fine-grained token with Workflows write instead.
