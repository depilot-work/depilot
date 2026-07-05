# Analytics provisioning (GA4 + GTM)

Idempotent scripts that configure the GA4 property and the GTM container from a declarative spec
(`config.mjs`), so the analytics setup is reproducible and version-controlled — not hand-clicked.

Architecture: **one GTM container houses the GA4 tag.** The app mounts only `<GoogleTagManager>`
(see `src/app/layout.tsx`) and emits typed dataLayer events via `src/lib/analytics.ts` (`track()`).
GTM triggers/tags (created here) forward those to GA4. Event/param names are the single source of
truth in `config.mjs` and must match `src/lib/analytics.ts`.

## One-time manual prerequisites (cannot be automated)

1. **Create the accounts** (humans only): a **GA4** account and a **GTM** account with one **Web
   container**. (The scripts create the GA4 *property*, data stream, and all container entities — but
   not the top-level accounts/container.)
2. **GCP project + APIs + service account**:
   - Enable **Tag Manager API** and **Google Analytics Admin API** in a GCP project.
   - Create a **service account**, download a **JSON key**.
3. **Grant the service account access** (its `client_email`):
   - GTM → Admin → User Management → add the SA email with **Publish** on the container.
   - GA4 → Admin → Account Access Management → add the SA email as **Editor**.

Current setup (this repo): SA `unisafe-driven@digital-yeti-501512-j9.iam.gserviceaccount.com`;
`GTM_ACCOUNT_ID`, `GA4_ACCOUNT_ID`, `NEXT_PUBLIC_GTM_ID` (`GTM-KJD9FNTX`) and `GCP_SA_KEY` (File) are
in GitLab CI/CD variables.

## Environment

```bash
export GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa-key.json   # in CI: =$GCP_SA_KEY (File variable)
export GTM_ACCOUNT_ID=6353143308
export GA4_ACCOUNT_ID=393356740
export NEXT_PUBLIC_GTM_ID=GTM-KJD9FNTX
export SITE_URL=https://unisafe.envelop.is
# after step 1 below, also:
# export GA4_MEASUREMENT_ID=G-XXXXXXX
# (optional) export GA4_PROPERTY_ID=123456789   # reuse an existing property instead of creating one
```

## Run

```bash
# 1) GA4: create/ensure property + web stream + custom dimensions + key events. Prints G-XXXX.
node analytics/apply-ga4.mjs            # or: npm run analytics:ga4
#    → copy the printed GA4_MEASUREMENT_ID into the env, then:

# 2) GTM: variables + triggers + GA4 config/event tags → new container version.
node analytics/apply-gtm.mjs --dry-run  # preview the entities it will upsert
node analytics/apply-gtm.mjs            # apply (creates a version; does NOT publish)
node analytics/apply-gtm.mjs --publish  # apply + publish the version live

# (optional) snapshot the live container to analytics/container.json for git history
node analytics/export-gtm.mjs           # or: npm run analytics:export
```

Both apply scripts are **idempotent** — re-running makes no duplicate entities (GA4 matched by
parameter/event name; GTM upserted by entity name via fingerprint).

## Notes / gotchas

- **GTM API is ~0.25 QPS** — `apply-gtm.mjs` throttles and backs off on quota; a full run takes a
  couple of minutes.
- **Review before publishing.** `apply-gtm.mjs` creates a version but only publishes with
  `--publish`. On the first run, open **GTM → Preview / Tag Assistant**, drive the app
  (connect wallet, create/deposit/allocate/withdraw), confirm the tags fire, then publish.
- **GA4 pageviews** rely on **Enhanced Measurement → page changes based on browser history** (the
  script enables it) — no manual `page_view` is sent from code.
- **Consent / GDPR:** there is no consent banner yet, so GA4 runs with `analytics_storage` granted.
  Not GDPR-compliant for the EEA — add Consent Mode v2 before serving EU traffic.
- **Rotate the SA key** after provisioning if it was ever pasted somewhere it shouldn't live.
