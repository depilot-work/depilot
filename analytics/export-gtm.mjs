// Export the live GTM container version to analytics/container.json — a git-versioned, diffable
// backup / source-of-truth snapshot. Read-only.
//
//   node analytics/export-gtm.mjs
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { google } from "googleapis";
import * as C from "./config.mjs";

async function main() {
  if (!C.GTM_ACCOUNT_ID || !C.GTM_CONTAINER_PUBLIC_ID) throw new Error("Set GTM_ACCOUNT_ID and NEXT_PUBLIC_GTM_ID (GTM-XXXX).");
  const auth = new google.auth.GoogleAuth({ scopes: ["https://www.googleapis.com/auth/tagmanager.readonly"] });
  const tm = google.tagmanager({ version: "v2", auth });

  const { data } = await tm.accounts.containers.list({ parent: `accounts/${C.GTM_ACCOUNT_ID}` });
  const container = (data.container || []).find((c) => c.publicId === C.GTM_CONTAINER_PUBLIC_ID);
  if (!container) throw new Error(`Container ${C.GTM_CONTAINER_PUBLIC_ID} not found.`);

  const live = await tm.accounts.containers.versions.live({ parent: container.path });
  const out = new URL("./container.json", import.meta.url).pathname;
  writeFileSync(out, JSON.stringify(live.data, null, 2) + "\n");
  console.log(`wrote ${out} (version ${live.data.containerVersionId ?? "live"})`);
}

main().catch((e) => { console.error(e.errors ?? e.message ?? e); process.exit(1); });
