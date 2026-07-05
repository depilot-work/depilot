# Deploy — unisafe.envelop.is

Production deploy of `stablelp-ui` ("unisafe") to the Hetzner host **88.99.35.38**, served behind
the shared host **Traefik** (repo `ai-devops/hetzner-api-server`).

## How it works

- **`Dockerfile`** — multi-stage Next.js **standalone** production image (non-root, `node:20-alpine`,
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
- `A` record **unisafe.envelop.is → 88.99.35.38**, **proxied** (orange cloud). ✅ (already created)
- Cloudflare **SSL/TLS → Overview → Full (strict)** (Traefik presents a real Let's Encrypt cert
  obtained via DNS-01, so this works behind the proxy).
- The Traefik `CF_DNS_API_TOKEN` already covers the `envelop.is` zone, so the cert for the new
  subdomain issues automatically on first request.

## Deploy

Push to `master` → pipeline runs the `deploy` job. Roll back by reverting the commit and re-pushing,
or on the host: `cd /home/devops/unisafe && docker compose up -d`.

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
