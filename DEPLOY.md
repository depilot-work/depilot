# Deploy — unisafe.envelop.is

Production deploy of `stablelp-ui` ("unisafe") to the Hetzner production host, served behind
the shared host **Traefik** (repo `ai-devops/hetzner-api-server`).

## How it works

- **`Dockerfile`** — multi-stage Next.js **standalone** production image (non-root, `node:24.21.0-alpine`,
  listens on `:3000`).
- **`docker-compose.yaml`** — runs the container (`unisafe_prod`) on the external Docker network
  **`hostenv_oracle`** with Traefik labels routing `Host(unisafe.envelop.is)` → port 3000 over
  `websecure` (443), TLS via certresolver `leresolver` (ACME **DNS-01 / Cloudflare**).
- **`.gitlab-ci.yml`** — on push to **`master`**: `test` and then `build` run on the shared CI box
  (runner tag **`envbuilder`**); `build` builds both images and pushes them to this project's registry
  as `registry.gitlab.com/envelop/protocol-v2/stablelp-ui/{unisafe,lp-insight}:<short sha>`. Then the
  **`envshell-ha`** runner (shell executor on the production host) rsyncs the repo to
  `/home/devops/unisafe`, writes `.env` (with `UNISAFE_IMAGE`) and `insight/.env` (with
  `LP_INSIGHT_IMAGE`), and runs `docker compose pull && docker compose up -d --no-build`.
  **Nothing is compiled on the production host** (task_194).

## One-time setup

### 1. GitLab CI/CD variables
Project → **Settings → CI/CD → Variables** (mark **Masked**; **Protected** if `master` is protected):

| Variable | Scope | Notes |
| --- | --- | --- |
| `THEGRAPH_API_KEY` | runtime | The Graph key — **server-only** (used by `/api/pools` and `/api/pool`); not in the client bundle |
| `NEXT_PUBLIC_DEFAULT_CHAIN_ID` | build | optional, default **130** (Unichain mainnet) |
| `NEXT_PUBLIC_GTM_ID` | build | optional; Google Tag Manager container id (`GTM-…`), baked into the client bundle. Blank = analytics off |
| `UNICHAIN_RPC_URL` | runtime | server-side, used by `/api/rpc/130` |
| `MAINNET_RPC_URL` | runtime | `/api/rpc/1` |
| `ARBITRUM_RPC_URL` | runtime | `/api/rpc/42161` |
| `ARBITRUM_RPC_URL_FALLBACK` | runtime | optional (task_176): a second Arbitrum upstream (another provider or key) that `/api/rpc/42161` and the `rpc:42161` probe switch to only when the primary answers HTTP 429. Blank = no fallback. Any chain takes `<VAR>_FALLBACK` the same way; only this one is written into `.env` by the deploy job |
| `ANTHROPIC_API_KEY` | runtime | optional (task_243): the landing wizard's free-text answers (`POST /api/start/interpret`, Claude Haiku 5.5). Blank = the wizard works on its option chips only. Masked + Protected; set a spend limit on the key in the Anthropic Console |
| `BASE_RPC_URL` | runtime | `/api/rpc/8453` |
| `UNICHAIN_SEPOLIA_RPC_URL` | runtime | `/api/rpc/1301` |

Only the chains with RPC set will work; at minimum set `UNICHAIN_RPC_URL` (where StableLP is deployed).

### 2. Runner
The project must have access to the **`envshell-ha`** runner (shared with the other envelop apps).

### 3. DNS + Cloudflare
- `A` record **unisafe.envelop.is → the origin host**, **proxied** (orange cloud). ✅ (already created)
  The origin address is deliberately not written down here — see the note at the top of `.gitlab-ci.yml`.
- Cloudflare **SSL/TLS → Overview → Full (strict)** (Traefik presents a real Let's Encrypt cert
  obtained via DNS-01, so this works behind the proxy).
- The Traefik `CF_DNS_API_TOKEN` already covers the `envelop.is` zone, so the cert for the new
  subdomain issues automatically on first request.
- **Security → WAF → Rate limiting rules**: `unisafe lp-insight /mcp + /v2: 60 req/60s per IP, block 60s`
  (id `6e07e75d4ef24ecd8cdcd4489c71055e`, created 2026-10-14). Expression
  `(http.host eq "unisafe.envelop.is" and (starts_with(http.request.uri.path, "/mcp") or starts_with(http.request.uri.path, "/v2")))`,
  characteristics IP + colo, 60 requests / 60 s, action block for 60 s. The hosted MCP server is
  public and keyless, so this is its only abuse guard; site pages, `/healthz*` and `/api/*` are not
  covered. The zone is on Pro: two rate-limit slots, the other one is the unrelated `Not more then 20k`
  — don't touch it. Pro has no `ip.src` in the expression, so nothing can be exempted by IP: the app
  reaches insight over the Docker network (`INSIGHT_URL=http://lp_insight_prod:8787` in the deploy
  `.env`), never through Cloudflare — keep it that way or the position history shares this limit.
  Counting is approximate at the edge (a burst may pass a few dozen requests over the limit). Check:
  ~150 parallel POSTs to `/mcp` give `429` with `server: cloudflare` and `retry-after: 60`; 200 again
  after ~75 s. Rollback: PATCH `{"enabled":false}` on the rule (ruleset phase
  `http_ratelimit` of the `envelop.is` zone) — needs a token with Zone → WAF → Edit.

## Deploy

Push to `master` → the pipeline runs `test`, then the `deploy` job. Deploy is gated on `master`
**and** a change to a build-relevant path (the `.ci_paths` allowlist in `.gitlab-ci.yml` — docs and
screenshots alone don't redeploy). To roll back, see [Rollback](#rollback).

## Rollback

Every master pipeline pushes `unisafe:<short sha>` and `lp-insight:<short sha>` to the project
registry (task_194), and `deploy` only pulls the tag of its own commit. So rolling back is an
**image swap**, not a rebuild — as long as that sha's images are still in the registry. Three ways:

### 0. Instant, on the host — repoint the tag
```bash
cd /home/devops/unisafe
sed -i 's|^UNISAFE_IMAGE=.*|UNISAFE_IMAGE=registry.gitlab.com/envelop/protocol-v2/stablelp-ui/unisafe:<good-sha>|' .env
docker compose pull && docker compose up -d --no-build
# lp-insight the same way, in insight/.env, then: docker compose -f insight/docker-compose.yaml pull && … up -d --no-build
```
The next master deploy overwrites both files, so follow up with path 2.

### 1. Fast / emergency — re-run the last good commit's deploy job
Re-runs only that pipeline's `deploy`, which pulls that commit's images — about a minute plus the
runner pickup, no rebuild. Without touching git. `master` stays ahead of what's live, so treat
it as a stopgap and follow up with a revert (path 2).

```bash
glab ci list                                   # find the master pipeline of the last good commit → <pid>
glab api "projects/:id/pipelines/<pid>/jobs" --jq '.[]|select(.name=="deploy")|.id'
glab api --method POST "projects/:id/jobs/<job_id>/retry"
```
(or in the UI: that pipeline → the `deploy` job → **Retry**). This is also how you force a redeploy
when no build-relevant file changed — a normal `master` push touching only docs/screenshots is
filtered out by `.ci_paths`.

### 2. Durable / recommended — `git revert` on `master`
Brings `master`'s tree back to the good state so HEAD and the live site agree; no history rewrite.

```bash
git revert <bad-sha>                                     # a normal commit
git revert -m 1 <merge-sha>                              # an MR merge commit
git revert --no-commit <good-sha>..HEAD && git commit    # undo everything after <good-sha>
```
Land it on `master` the usual way; the revert touches `src/**`, so `test` runs and `deploy` rebuilds
from the reverted state. **Never** `git reset --hard` + force-push `master`.

### Notes
- Paths 0 and 1 are image swaps; path 2 is a normal pipeline (test → build → deploy).
- **CI variables are not in git.** If the bad change was a CI/CD variable, revert it under
  **Settings → CI/CD → Variables** too. `NEXT_PUBLIC_*` are build-time (baked into the bundle);
  `*_RPC_URL` are runtime.
- Deploying an **arbitrary old SHA** can't be done via "Run pipeline on a branch/tag" (deploy is
  `master`-only) — use path 1 (retry that commit's pipeline) or path 2 (revert `master` to it).
- On the host, a bare `docker compose up -d` only **restarts the image named in `.env`** — it does
  **not** roll back by itself. Change the tag first (path 0).

## Verify / debug (on the host)

```bash
docker ps --filter name=unisafe_prod
docker logs --tail 100 unisafe_prod
docker inspect unisafe_prod --format '{{json .NetworkSettings.Networks}}' | tr ',' '\n'   # must be on hostenv_oracle
docker logs --tail 200 traefik | grep -i unisafe
curl -I https://unisafe.envelop.is
```

Routing checklist: container running & on `hostenv_oracle` → `traefik.enable=true` →
router rule/entrypoint/certresolver labels → `loadbalancer.server.port=3000` → Traefik logs show the
`unisafe` router/service.
