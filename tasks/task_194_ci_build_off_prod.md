# task_194 — CI builds move off the production host onto the CI box

## Why

Health check of the production host (88.99.35.38, 2 vCPU / 7.7 GB RAM / 4 GB swap, ~47 live
containers) on 2026-10-22, by envelop-devops:

- CPU at 0% idle (`us` 75–94%) while a `next build` ran at **172% CPU / 1 GB RSS** under the
  `gitlab-runner` user — a job of this project on the `envshell-ha` runner.
- At the same time `vmstat` showed **swap-in ~3 400 pages/s**: the build pushed live containers into
  swap. Swap in use 1.9–2.3 GB of 4 (1.4 GB in July).
- `docker builder prune` freed **9.1 GB** of build cache, every entry younger than 24 h — one day of
  this project's pipelines.

Every job of this pipeline ran on that host: `test` (three `npm ci`, lint, typecheck, coverage,
`next build`), `visual` (playwright + its own build), the `mcp-*` jobs, `pages`, and `deploy`, which
ran `docker compose up -d --build` for both images. Of all the projects deploying to that host, this
was the only one still compiling there — `apiservice` builds on the CI box and pulls (`envbuilder`).

Measured in August (devops memory, pipeline 2782965327) the warm host cache made `deploy` fast (76 s,
51 s of it `next build`), and moving the build was rejected on speed grounds then. The trade has
changed: the cost is now paid by every container on the production host, several times a day, and
the owner asked for the move explicitly (2026-10-22).

## What changes

| Job | Before | After |
|---|---|---|
| `test`, `visual`, `mcp-publish`, `mcp-registry`, `pages` | `envshell-ha` (prod host) | `envbuilder` (CI box, 4 vCPU / 8 GB, idle most of the day) |
| `build` (new, stage `build`) | — | `envbuilder`: builds `unisafe` and `lp-insight`, pushes `:<short sha>` and `:latest` to the project registry |
| `deploy` | `envshell-ha`, `up -d --build` | `envshell-ha`, `docker compose pull` + `up -d --no-build` |

- Compose files take the image from `UNISAFE_IMAGE` / `LP_INSIGHT_IMAGE`; `deploy` writes them into
  `.env` and `insight/.env`, so a hand-run `docker compose up -d` on the host starts the live image,
  not a stale local `:latest`. Without the variables the files still build locally as before.
- `--no-build` on the host is deliberate: a failed pull fails the deploy instead of quietly compiling
  on the production host again.
- Rollback becomes an image swap (DEPLOY.md → Rollback, path 0/1).

## Known consequences

- **Speed.** The CI box is wiped by other projects' `docker system prune -a -f`, so the local layer
  cache is not reliable; `--cache-from :latest` (inline cache) restores only the final stage. Expect
  `build` ≈ 2–3 min (npm ci + next build on 4 vCPU) where `deploy` used to take ~76 s. In exchange
  `test`/`visual` stop paying the ~200 s pickup of the single-worker host runner (devops memory:
  `concurrent` + four sections × 50 s long-poll); only `deploy` still pays it.
- **Registry.** The project is public, so are the images. They contain the standalone bundle and the
  public `NEXT_PUBLIC_*` values only — the same as the public repository and the served site.
  Registry cleanup policy is not configured; set one (keep last ~20 sha tags) so rollback stays
  possible without unbounded growth.
- **visual → Telegram.** `after_script` looks for `$HOME/monitor/telegram.env` of the runner user. It
  does not exist on the production host today either (checked 2026-10-22), so red runs have been
  silent. On the CI box the file must be provided for `gitlab-runner` — host step, done by
  envelop-devops, not by this MR.

## Verification after merge

1. Pipeline on master: `build` green on `envbuilder`, images visible in Deploy → Container registry.
2. On the host: `docker inspect -f '{{.Config.Image}}' unisafe_prod lp_insight_prod lp_monitor_prod`
   → `registry.gitlab.com/envelop/protocol-v2/stablelp-ui/...:<short sha>`.
3. `curl -s https://unisafe.envelop.is/api/health` → `version` equals the pipeline's short sha.
4. During the next pipeline `vmstat 1` on the host shows no `next build` and `si` ≈ 0.
