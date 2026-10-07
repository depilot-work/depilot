# Deploy — unisafe.envelop.is

Production deploy of `stablelp-ui` ("unisafe") to the Hetzner production host, served behind
the shared host **Traefik** (repo `ai-devops/hetzner-api-server`).

## How it works

- **`Dockerfile`** — multi-stage Next.js **standalone** production image (non-root, `node:24.21.0-alpine`,
  listens on `:3000`).
- **`docker-compose.yaml`** — runs the container (`unisafe_prod`) on the external Docker network
  **`hostenv_oracle`** with Traefik labels routing `Host(unisafe.envelop.is)` → port 3000 over
  `websecure` (443), TLS via certresolver `leresolver` (ACME **DNS-01 / Cloudflare**).
- **`.gitlab-ci.yml`** — on push to **`master`**, the **`envshell-ha`** runner (shell executor on the
  server) rsyncs the repo to `/home/devops/unisafe`, writes `.env` from masked CI variables, then
  `docker compose up -d --build`.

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

## Deploy

Push to `master` → the pipeline runs `test`, then the `deploy` job. Deploy is gated on `master`
**and** a change to a build-relevant path (the `.ci_paths` allowlist in `.gitlab-ci.yml` — docs and
screenshots alone don't redeploy). To roll back, see [Rollback](#rollback).

## Rollback

The deploy always **rebuilds `unisafe:latest` from the source it checks out** — there is no image
registry, and the previous image is pruned each deploy (`docker image prune -f`). So rolling back
means **redeploying older source**, not repointing to an old image. Two ways:

### 1. Fast / emergency — re-run the last good commit's deploy job
Redeploys the old code in minutes without touching git. `master` stays ahead of what's live, so treat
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
- Every rollback is a full rebuild (a few minutes to live) — there is no instant image swap.
- **CI variables are not in git.** If the bad change was a CI/CD variable, revert it under
  **Settings → CI/CD → Variables** too. `NEXT_PUBLIC_*` are build-time (baked into the bundle);
  `*_RPC_URL` are runtime.
- Deploying an **arbitrary old SHA** can't be done via "Run pipeline on a branch/tag" (deploy is
  `master`-only) — use path 1 (retry that commit's pipeline) or path 2 (revert `master` to it).
- On the host, `cd /home/devops/unisafe && docker compose up -d` only **restarts the current image**
  (already `unisafe:latest` = the bad build) — it does **not** roll back. Use path 1 or 2.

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
