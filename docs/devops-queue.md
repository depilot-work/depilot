# DevOps queue

Infrastructure work that is **not** required for any feature to ship — it is hygiene, hardening or
cleanup that came out of feature work and was deliberately left for whoever owns the pipeline.

Each item states what to do, why, and how to verify. Delete an item once it is done.

---

## 1. Mask and protect `THEGRAPH_API_KEY` (from task_056)

**Status:** open. **Blocks nothing** — the key already exists under the right name with a working
value, and task_056's `.gitlab-ci.yml` change is what actually fixes production.

**Context.** Until task_056 the deploy job wrote `NEXT_PUBLIC_THEGRAPH_API_KEY=${NEXT_PUBLIC_THEGRAPH_API_KEY}`
into `.env`. That CI/CD variable **has never existed** in the project, so the line expanded to an empty
value and `THEGRAPH_API_KEY` — the name `config/subgraphs.ts` actually reads — was never written at
all. The correctly-named variable was there the whole time, unused. task_056 fixes the reference; no
new variable is needed.

**What is left is hygiene only.** The variable is currently `masked=false, protected=false`:

```
key=THEGRAPH_API_KEY  masked=False  protected=False  environment_scope=*
```

It is a paid API key and should be both.

```bash
glab api --method PUT projects/83757781/variables/THEGRAPH_API_KEY \
  -f masked=true -f protected=true \
  -f description="The Graph API key. Server-side runtime only (config/subgraphs.ts) — never NEXT_PUBLIC_."
```

**Why `protected=true` is safe here.** `master` is the only protected branch, and the only job that
consumes this variable is `deploy`, which is gated on `if: '$CI_COMMIT_BRANCH == "master"'`. The
`test` and `mcp-typecheck` jobs run on every branch but pass no env into their `docker run` at all —
the data-layer tests stub `fetch` and the environment themselves. `GCP_SA_KEY` is already
`protected=true` on this project, so the pattern is established.

**Why `masked=true` is accepted.** The value is 32 lowercase hex characters, which satisfies GitLab's
masking rules (≥8 chars, single line, base64/hex alphabet).

**Verify** after the next deploy from master:

```bash
curl -s https://unisafe.envelop.is/api/pools/8453
```

`tried` must contain `"subgraph"` and `pools` must be non-empty. If `tried` is only
`["explore","topV4"]`, the key is not reaching the container. Locally the same key returns 13 Base
pools through `/api/pools/8453`, so the key itself is known good — a failure there is plumbing.

**Note for whoever picks this up:** the main Claude Code loop's security classifier refuses to *write*
CI/CD variables (reads are fine), so this has to be run by a human or through the `envelop-devops`
subagent. The same constraint applies to the `.seo-ops/` scripts.
