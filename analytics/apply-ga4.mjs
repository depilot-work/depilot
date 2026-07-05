// Idempotently provision a GA4 property + web data stream + custom dimensions + key events via the
// Google Analytics Admin API, using a service account (GOOGLE_APPLICATION_CREDENTIALS). Prints the
// Measurement ID (G-XXXX) to feed into apply-gtm.mjs (as GA4_MEASUREMENT_ID).
//
//   node analytics/apply-ga4.mjs [--dry-run]
//
// Prereqs (see analytics/README.md): GA account exists; Analytics Admin API enabled; SA granted
// Editor on the account/property.
import "dotenv/config";
import { google } from "googleapis";
import * as C from "./config.mjs";

const DRY = process.argv.includes("--dry-run");
const log = (...a) => console.log(...a);

async function main() {
  const auth = new google.auth.GoogleAuth({ scopes: ["https://www.googleapis.com/auth/analytics.edit"] });
  const admin = google.analyticsadmin({ version: "v1beta", auth });
  const alpha = google.analyticsadmin({ version: "v1alpha", auth });

  // 1. Property — reuse GA4_PROPERTY_ID or create under the account.
  let propertyId = C.GA4_PROPERTY_ID;
  if (!propertyId) {
    if (!C.GA4_ACCOUNT_ID) throw new Error("Set GA4_PROPERTY_ID (existing) or GA4_ACCOUNT_ID (to create a property).");
    if (DRY) {
      log(`[dry-run] would create property "${C.GA4_PROPERTY_NAME}" under accounts/${C.GA4_ACCOUNT_ID}`);
    } else {
      const { data } = await admin.properties.create({
        requestBody: {
          parent: `accounts/${C.GA4_ACCOUNT_ID}`,
          displayName: C.GA4_PROPERTY_NAME,
          timeZone: C.GA4_TIME_ZONE,
          currencyCode: C.GA4_CURRENCY,
        },
      });
      propertyId = data.name.split("/")[1];
      log(`created property ${data.name} (${data.displayName})`);
    }
  }
  if (DRY && !propertyId) propertyId = "<new>";
  const property = `properties/${propertyId}`;
  log(`property: ${property}`);

  // 2. Web data stream — reuse a matching one or create it; capture Measurement ID.
  let measurementId = C.GA4_MEASUREMENT_ID;
  if (propertyId !== "<new>") {
    const { data } = await admin.properties.dataStreams.list({ parent: property });
    const web = (data.dataStreams || []).find((s) => s.type === "WEB_DATA_STREAM");
    if (web) {
      measurementId = web.webStreamData?.measurementId || measurementId;
      log(`data stream exists: ${web.name} (${measurementId})`);
      await ensureEnhancedMeasurement(alpha, web.name);
    } else if (DRY) {
      log(`[dry-run] would create WEB data stream for ${C.SITE_URL}`);
    } else {
      const created = await admin.properties.dataStreams.create({
        parent: property,
        requestBody: {
          type: "WEB_DATA_STREAM",
          displayName: "unisafe web",
          webStreamData: { defaultUri: C.SITE_URL },
        },
      });
      measurementId = created.data.webStreamData?.measurementId;
      log(`created data stream ${created.data.name} → Measurement ID ${measurementId}`);
      await ensureEnhancedMeasurement(alpha, created.data.name);
    }
  }

  // 3. Custom dimensions — create the ones that don't exist yet.
  if (propertyId !== "<new>") {
    const { data } = await admin.properties.customDimensions.list({ parent: property });
    const have = new Set((data.customDimensions || []).map((d) => `${d.parameterName}:${d.scope}`));
    for (const d of C.CUSTOM_DIMENSIONS) {
      if (have.has(`${d.parameterName}:${d.scope}`)) { log(`dim ok: ${d.parameterName}`); continue; }
      if (DRY) { log(`[dry-run] would create dim ${d.parameterName}`); continue; }
      await admin.properties.customDimensions.create({ parent: property, requestBody: d });
      log(`created dim ${d.parameterName}`);
    }
  }

  // 4. Key events (conversions).
  if (propertyId !== "<new>") {
    const { data } = await admin.properties.keyEvents.list({ parent: property });
    const have = new Set((data.keyEvents || []).map((k) => k.eventName));
    for (const name of C.KEY_EVENTS) {
      if (have.has(name)) { log(`key event ok: ${name}`); continue; }
      if (DRY) { log(`[dry-run] would create key event ${name}`); continue; }
      await admin.properties.keyEvents.create({ parent: property, requestBody: { eventName: name, countingMethod: "ONCE_PER_EVENT" } });
      log(`created key event ${name}`);
    }
  }

  log("\n=== done ===");
  log(`GA4_PROPERTY_ID=${propertyId}`);
  log(`GA4_MEASUREMENT_ID=${measurementId ?? "<unknown — check the data stream>"}`);
  log("Pass GA4_MEASUREMENT_ID into apply-gtm.mjs.");
}

async function ensureEnhancedMeasurement(alpha, streamName) {
  try {
    const { data } = await alpha.properties.dataStreams.getEnhancedMeasurementSettings({ name: `${streamName}/enhancedMeasurementSettings` });
    if (data.streamEnabled && data.pageChangesEnabled) { log("enhanced measurement ok (SPA pageviews on)"); return; }
    if (DRY) { log("[dry-run] would enable enhanced measurement (streamEnabled + pageChanges)"); return; }
    await alpha.properties.dataStreams.updateEnhancedMeasurementSettings({
      name: `${streamName}/enhancedMeasurementSettings`,
      updateMask: "streamEnabled,pageChangesEnabled",
      requestBody: { streamEnabled: true, pageChangesEnabled: true },
    });
    log("enabled enhanced measurement (SPA history pageviews)");
  } catch (e) {
    log(`! enhanced measurement skipped: ${e.message}`);
  }
}

main().catch((e) => { console.error(e.errors ?? e.message ?? e); process.exit(1); });
