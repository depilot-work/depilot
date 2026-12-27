# task_309 — Depilot: serve depilot.work and app.depilot.work next to the old host

heal: no — делается в интерактивной сессии (ребрендинг unisafe → Depilot, 2026-12-27)

## Symptom / goal

The product is being renamed from unisafe to **Depilot**, and moves to **depilot.work**. The owner decided this on 2026-12-25..27; see qa-workspace memory `depilot-rebrand-2026-12` and `growth/brand/depilot/`. This first step makes the new hosts answer without changing anything on the old one:

- `depilot.work`: the indexable site, plus every machine document. Traefik sends `/mcp` and `/v2` to insight, as before.
- `app.depilot.work`: the wallet app. `/` serves what `/app` serves today, and the whole host gets `X-Robots-Tag: noindex, nofollow`.
- `www.depilot.work`: Cloudflare redirects it to the apex. Traefik also accepts it, so a misconfigured rule never shows a TLS error.
- `unisafe.envelop.is`: unchanged in this step.

## Evidence

The decision came from stack-advisor on 2026-12-25: one app, two hosts, the app on a subdomain for origin isolation and DeFi convention, content on the apex. Aave, Morpho and Pendle use the same layout.

## What was done

- `docker-compose.yaml` and `insight/docker-compose.yaml` get **separate** Traefik routers for the Depilot hosts: `depilot`, `lp-insight-depilot` and `lp-monitor-depilot`, with the same services and priorities. Adding the new names to the old routers would put them in one certificate request. If a new name then failed ACME, the old host's certificate could break too.
- `src/lib/hostRouting.ts` is a pure host decision, and `src/proxy.ts` applies it:
  - On the app host: `/` is rewritten to `/app`; site pages (`/agents`, `/strategies*`, `/privacy`, `/terms`) get a 308 to depilot.work; every response carries noindex.
  - On the site host (and www): `/app`, `/manager/*` and `/pool/*` get a 308 to app.depilot.work, keeping path and query.
  - Old host: passes through untouched.

## Next steps (separate tasks)

1. Brand, texts and canonical URLs move to depilot.work. Pages on the old host get a 301 to the new hosts. Machine paths on the old host keep answering.
2. Agent surfaces (mcp.json, llms.txt, openapi, x402, skill, Registry `work.depilot/mcp`). `/mcp/directory` and the plugin are not touched until the catalog re-review is planned.
