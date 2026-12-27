# task_314 — Depilot: the local operator server becomes @depilot/operator on npmjs

heal: no — made in the interactive session (rebrand, step 3b, 2026-12-27)

- `mcp/package.json` is `@depilot/operator` 1.11.0, with two bins (`depilot-operator`, `envelop-mcp-lp`). serverInfo is `depilot-operator`. The skill instructions open with "depilot-operator (formerly envelop-mcp-lp)".
- `mcp/ci-publish.sh`, on tag `mcp-v<version>`, still publishes the same build to the GitLab registry as **`@envelop/mcp-lp`** (the scope there must be the root namespace), so `npx --@envelop:registry=... @envelop/mcp-lp` keeps updating.
- **npmjs:**
  - The first publish of `@depilot/operator` 1.11.0 uses a one-off granular token from the owner (7 days, @depilot scope).
  - Then the owner adds a trusted publisher for GitLab (`envelop/protocol-v2/stablelp-ui`, `.gitlab-ci.yml`) on the package page.
  - Later versions go out from a CI job on a gitlab.com shared runner (OIDC, `id_tokens` audience `npm:registry.npmjs.org`; self-hosted runners cannot do OIDC), and the token is deleted.
- Plugin 1.11.0 (version only; `check:skill` keeps plugin = package). The plugin's `.mcp.json` switches to `npx -y @depilot/operator` in the plugin rename release (`unisafe` → `depilot`, marketplace `renames`), once npmjs has the package.
- **Unchanged:** config and keystore paths, keychain service `envelop-mcp-lp`, autopilot unit names, and the skill name and resource scheme.
