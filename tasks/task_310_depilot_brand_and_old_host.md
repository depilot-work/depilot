# task_310 — Depilot: the name on the site, canonical URLs on depilot.work, and the old host's pages moving over

heal: no — made in the interactive session (rebrand, 2026-12-27). Shipped only after task_309 is live and depilot.work / app.depilot.work answer.

## Goal

The site carries the name Depilot, and every canonical URL points at depilot.work. Pages on unisafe.envelop.is move to the new hosts. The old host keeps every machine path answering for good, because installed MCP clients and x402 payers hold that URL. Nothing a catalog reviewed changes: `/mcp/directory`, the plugin (`unisafe@envelop`), the Claude directory connector and the Registry name `is.envelop.unisafe/insight` stay as they are for now.

## What was done

- **Name and URLs.**
  - `config/app.ts`: `APP_NAME` is Depilot; `SITE_URL` defaults to `https://depilot.work`.
  - New `APP_URL` (`https://app.depilot.work`) and `LEGACY_SITE_URL`.
  - GitHub links point to `depilot-work/*`.
- **Copy.**
  - Every user-facing "unisafe" becomes "Depilot": landing, FAQ, /agents, /strategies, legal pages, notices, Hero chat, its system prompt and corpus, llms.txt and llms-full.txt.
  - Identifiers that are real names today stay: storage keys, the plugin id, connector and Registry names.
  - JSON-LD `alternateName` = `["unisafe", "unisafe by Envelop"]`, so search connects the old name.
  - llms*.txt say the product was called unisafe until December 2026.
- **Brand files**, from qa-workspace `growth/brand/depilot`:
  - `src/app/icon.svg`, `apple-icon.png`, `opengraph-image.png`, `twitter-image.png` (static, with `.alt.txt`);
  - the header mark is `public/depilot-mark.svg`;
  - the manager OG card draws the new mark.
- **Manager links.** Watcher and monitor alerts and the manager page URL go straight to `https://app.depilot.work/manager/...`.
- **Old host** (`src/lib/hostRouting.ts`):
  - `/` and site pages get a 301 to depilot.work, keeping path and query.
  - Wallet pages are rewritten to `/moved` (noindex). It packs this app's localStorage keys (`stablelp.*`, `unisafe.*`: strategy bindings, UI mode, filters, chat) into the URL fragment and goes to the same page on app.depilot.work.
  - There `MigrateFromLegacy` unpacks them once: only our prefixes, never over an existing key, only when the referrer is the old host. Then it reloads.
  - Everything else on the old host passes through.

## Checks after deploy

1. depilot.work pages are 200, with canonical and og:url on depilot.work and the new icons.
2. unisafe.envelop.is pages return a 301 to the same path on depilot.work.
3. unisafe.envelop.is `/manager/...` serves /moved, which lands on app.depilot.work with settings carried over.
4. Old-host `/mcp`, `/v2/*`, `/.well-known/*`, `/openapi.json` and `/llms.txt` still answer 200 or 402 as before.
5. Search Console: change of address from unisafe.envelop.is to depilot.work (seo-web-ops).
