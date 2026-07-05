// Idempotently configure a GTM container (Data Layer variables, Custom Event triggers, a GA4
// Configuration tag + one GA4 Event tag per core-funnel event) via the Tag Manager API v2, using a
// service account. Upserts by name (create if missing, update via fingerprint otherwise), then
// creates a container version. Publishing is gated behind --publish (review in GTM Preview first).
//
//   node analytics/apply-gtm.mjs [--dry-run] [--publish]
//
// Env: GA4_MEASUREMENT_ID (G-XXXX, from apply-ga4), GTM_ACCOUNT_ID, NEXT_PUBLIC_GTM_ID (GTM-XXXX).
// Prereqs (analytics/README.md): container exists; Tag Manager API enabled; SA granted Publish.
import "dotenv/config";
import { google } from "googleapis";
import * as C from "./config.mjs";

const DRY = process.argv.includes("--dry-run");
const PUBLISH = process.argv.includes("--publish");
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// GTM API is limited to ~0.25 QPS. Space calls out and retry on quota errors.
async function q(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fn();
      await sleep(600);
      return r;
    } catch (e) {
      const code = e.code || e.response?.status;
      if ((code === 429 || code === 403) && attempt < 6) {
        const backoff = 5000 * (attempt + 1);
        log(`  quota hit (${code}) — backing off ${backoff}ms`);
        await sleep(backoff);
        continue;
      }
      throw e;
    }
  }
}

async function main() {
  if (!C.GA4_MEASUREMENT_ID) throw new Error("Set GA4_MEASUREMENT_ID (G-XXXX from apply-ga4.mjs).");
  if (!C.GTM_ACCOUNT_ID || !C.GTM_CONTAINER_PUBLIC_ID) throw new Error("Set GTM_ACCOUNT_ID and NEXT_PUBLIC_GTM_ID (GTM-XXXX).");

  const auth = new google.auth.GoogleAuth({
    scopes: [
      "https://www.googleapis.com/auth/tagmanager.edit.containers",
      "https://www.googleapis.com/auth/tagmanager.edit.containerversions",
      "https://www.googleapis.com/auth/tagmanager.publish",
    ],
  });
  const tm = google.tagmanager({ version: "v2", auth });

  // Resolve container path by public id (GTM-XXXX).
  const accountPath = `accounts/${C.GTM_ACCOUNT_ID}`;
  const containers = await q(() => tm.accounts.containers.list({ parent: accountPath }));
  const container = (containers.data.container || []).find((c) => c.publicId === C.GTM_CONTAINER_PUBLIC_ID);
  if (!container) throw new Error(`Container ${C.GTM_CONTAINER_PUBLIC_ID} not found under ${accountPath}.`);
  log(`container: ${container.path} (${container.publicId})`);

  // Get or create the working workspace.
  const wss = await q(() => tm.accounts.containers.workspaces.list({ parent: container.path }));
  let ws = (wss.data.workspace || []).find((w) => w.name === C.GTM_WORKSPACE_NAME);
  if (!ws) {
    if (DRY) { log(`[dry-run] would create workspace ${C.GTM_WORKSPACE_NAME}`); ws = { path: `${container.path}/workspaces/<new>` }; }
    else { ws = (await q(() => tm.accounts.containers.workspaces.create({ parent: container.path, requestBody: { name: C.GTM_WORKSPACE_NAME } }))).data; log(`created workspace ${ws.path}`); }
  } else log(`workspace: ${ws.path}`);

  // ---- Variables: one Data Layer Variable per param ----
  const varApi = tm.accounts.containers.workspaces.variables;
  const existingVars = DRY ? { variable: [] } : (await q(() => varApi.list({ parent: ws.path }))).data;
  for (const p of C.PARAMS) {
    const name = C.gtmNames.dlv(p);
    const body = {
      name,
      type: "v",
      parameter: [
        { type: "integer", key: "dataLayerVersion", value: "2" },
        { type: "boolean", key: "setDefaultValue", value: "false" },
        { type: "template", key: "name", value: p },
      ],
    };
    await upsert(varApi, ws.path, existingVars.variable, name, body, "variableId");
  }

  // ---- Triggers: one Custom Event trigger per event ----
  const trgApi = tm.accounts.containers.workspaces.triggers;
  const existingTrg = DRY ? { trigger: [] } : (await q(() => trgApi.list({ parent: ws.path }))).data;
  const triggerIdByEvent = {};
  for (const e of C.EVENTS) {
    const name = C.gtmNames.trigger(e.name);
    const body = {
      name,
      type: "customEvent",
      customEventFilter: [
        { type: "equals", parameter: [
          { type: "template", key: "arg0", value: "{{_event}}" },
          { type: "template", key: "arg1", value: e.name },
        ] },
      ],
    };
    const saved = await upsert(trgApi, ws.path, existingTrg.trigger, name, body, "triggerId");
    if (saved?.triggerId) triggerIdByEvent[e.name] = saved.triggerId;
  }

  // ---- Tags: GA4 Configuration (All Pages) + one GA4 Event per event ----
  const tagApi = tm.accounts.containers.workspaces.tags;
  const existingTags = DRY ? { tag: [] } : (await q(() => tagApi.list({ parent: ws.path }))).data;

  await upsert(tagApi, ws.path, existingTags.tag, C.gtmNames.config, {
    name: C.gtmNames.config,
    type: "gaawc",
    parameter: [
      { type: "template", key: "measurementId", value: C.GA4_MEASUREMENT_ID },
      { type: "boolean", key: "sendPageView", value: "true" },
    ],
    firingTriggerId: [C.ALL_PAGES_TRIGGER_ID],
  }, "tagId");

  for (const e of C.EVENTS) {
    const name = C.gtmNames.eventTag(e.name);
    const body = {
      name,
      type: "gaawe",
      parameter: [
        // GA4 Event tags send with an explicit Measurement ID via measurementIdOverride (the plain
        // "measurementId" key is for referencing a config/Google tag, and errors if left empty here).
        { type: "template", key: "measurementIdOverride", value: C.GA4_MEASUREMENT_ID },
        { type: "template", key: "eventName", value: e.name },
        { type: "list", key: "eventSettingsTable", list: e.params.map((p) => ({
          type: "map",
          map: [
            { type: "template", key: "parameter", value: p },
            { type: "template", key: "parameterValue", value: `{{${C.gtmNames.dlv(p)}}}` },
          ],
        })) },
      ],
      firingTriggerId: triggerIdByEvent[e.name] ? [triggerIdByEvent[e.name]] : [],
    };
    await upsert(tagApi, ws.path, existingTags.tag, name, body, "tagId");
  }

  // ---- Version + publish ----
  if (DRY) { log("\n[dry-run] no version created."); return; }
  const ver = await q(() => tm.accounts.containers.workspaces.create_version({ path: ws.path, requestBody: { name: `analytics ${new Date().toISOString().slice(0, 16)}` } }));
  const version = ver.data.containerVersion;
  if (!version) { log("no changes to version (nothing to publish)."); return; }
  log(`created version ${version.containerVersionId}`);
  if (PUBLISH) {
    await q(() => tm.accounts.containers.versions.publish({ path: version.path }));
    log(`published version ${version.containerVersionId} ✓`);
  } else {
    log(`NOT published (pass --publish). Review in GTM → Versions / Preview, then publish.`);
  }
}

// Create the entity if absent, else update in place (carrying the fingerprint). Matches by name.
async function upsert(api, parent, existing, name, body, idKey) {
  const found = (existing || []).find((x) => x.name === name);
  if (DRY) { log(`[dry-run] ${found ? "update" : "create"} ${name}`); return found; }
  if (found) {
    const res = await q(() => api.update({ path: found.path, requestBody: { ...body, fingerprint: found.fingerprint } }));
    log(`updated ${name}`);
    return res.data;
  }
  const res = await q(() => api.create({ parent, requestBody: body }));
  log(`created ${name} (${res.data[idKey]})`);
  return res.data;
}

main().catch((e) => { console.error(e.errors ?? e.response?.data ?? e.message ?? e); process.exit(1); });
