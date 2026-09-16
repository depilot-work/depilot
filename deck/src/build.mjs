// Builds deck/site/index.html — the standalone deck GitLab Pages serves.
//
// Everything the page needs is inlined as data: URIs: the three latin font subsets and the four
// screenshots. That is not a size optimisation, it is the point — the same single file can be mailed,
// opened from a USB stick or published as an artifact, and it renders identically with no network.
//
//   node deck/src/build.mjs           write deck/site/index.html
//   node deck/src/build.mjs --check   fail if the committed file differs from what the sources produce
//
// `--check` runs in CI so an edited template that was never rebuilt cannot ship silently.
//
// The body of the page lives in deck.template.html WITHOUT <!doctype>/<html>/<head>: that form is
// what the Claude artifact host wraps and publishes, and this script supplies the document shell for
// the Pages copy. One template, two envelopes, no second copy of the slides to keep in sync.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(SRC, "..", "site");
const OUT = path.join(SITE, "index.html");

// Absolute URL for og:/twitter: tags — relative ones are not portable across scrapers. CI passes the
// real deployment origin; the default is the project's Pages domain.
const BASE = (process.argv.find((a) => a.startsWith("--base-url="))?.split("=").slice(1).join("=") ?? "https://stablelp-ui-4fbcf0.gitlab.io").replace(/\/+$/, "");

const TITLE = "unisafe — NFT-owned liquidity on Uniswap v4";
const DESCRIPTION =
  "unisafe is an NFT-owned vault for Uniswap v4 liquidity: Stable and Volatile managers, " +
  "non-custodial, 10% fee on earned fees only — and an operator role an AI agent can hold without ever being able to withdraw.";

const dataUri = (file, mime) => `data:${mime};base64,${fs.readFileSync(file).toString("base64")}`;

const SUB = {
  FONT_DISPLAY: dataUri(path.join(SRC, "fonts/space-grotesk-latin.woff2"), "font/woff2"),
  FONT_SANS: dataUri(path.join(SRC, "fonts/hanken-grotesk-latin.woff2"), "font/woff2"),
  FONT_MONO: dataUri(path.join(SRC, "fonts/jetbrains-mono-latin.woff2"), "font/woff2"),
  IMG_HOW: dataUri(path.join(SRC, "assets/how.webp"), "image/webp"),
  IMG_APP_HEADER: dataUri(path.join(SRC, "assets/app-header.webp"), "image/webp"),
  IMG_APP_POSITION: dataUri(path.join(SRC, "assets/app-position.webp"), "image/webp"),
  IMG_AGENT: dataUri(path.join(SRC, "assets/agent-boundary.webp"), "image/webp"),
};

let body = fs.readFileSync(path.join(SRC, "deck.template.html"), "utf8");

// The slide counter is derived, never typed: adding a <section class="slide"> is enough.
SUB.TOTAL = String(body.match(/<section class="slide/g).length).padStart(2, "0");

for (const [key, value] of Object.entries(SUB)) {
  const before = body;
  body = body.replaceAll(`{{${key}}}`, value);
  if (before === body) throw new Error(`placeholder {{${key}}} is not used by the template`);
}
const left = body.match(/\{\{[A-Z_]+\}\}/g);
if (left) throw new Error(`template still holds unsubstituted placeholders: ${[...new Set(left)].join(", ")}`);

// The template opens with its own <title>; the shell below owns the rest of the head.
body = body.replace(/^<title>.*<\/title>\n?/, "");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${TITLE}</title>
<meta name="description" content="${DESCRIPTION}">
<link rel="canonical" href="https://unisafe.envelop.is">
<meta name="robots" content="noindex, follow">
<meta name="theme-color" content="#0A0C10">
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<meta property="og:type" content="website">
<meta property="og:site_name" content="unisafe">
<meta property="og:title" content="${TITLE}">
<meta property="og:description" content="${DESCRIPTION}">
<meta property="og:url" content="${BASE}/">
<meta property="og:image" content="${BASE}/og.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${TITLE}">
<meta name="twitter:description" content="${DESCRIPTION}">
<meta name="twitter:image" content="${BASE}/og.png">
</head>
<body>
${body.trim()}
</body>
</html>
`;

if (process.argv.includes("--check")) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, "utf8") : "";
  if (current !== html) {
    console.error(
      "deck/site/index.html is out of date.\n" +
        "Run `node deck/src/build.mjs` and commit the result — the sources under deck/src/ changed without a rebuild."
    );
    process.exit(1);
  }
  console.log(`deck/site/index.html is in sync (${SUB.TOTAL} slides, ${(html.length / 1024).toFixed(0)} KB)`);
} else {
  fs.mkdirSync(SITE, { recursive: true });
  fs.writeFileSync(OUT, html);
  console.log(`wrote ${path.relative(process.cwd(), OUT)} — ${SUB.TOTAL} slides, ${(html.length / 1024).toFixed(0)} KB`);
}
