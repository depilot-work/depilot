# SEO post-deploy checklist — unisafe

Run after each deploy of `unisafe.envelop.is` that touches SEO. `BASE=https://unisafe.envelop.is`.

## 1. Availability smoke test (curl)

```bash
BASE=https://unisafe.envelop.is
for p in / /robots.txt /sitemap.xml /manifest.webmanifest /opengraph-image /twitter-image /icon.svg /apple-icon /llms.txt /llms-full.txt; do
  echo "$(curl -s -o /dev/null -w '%{http_code} %{content_type}' "$BASE$p")  $p"
done
```
Expect: all `200`. `/opengraph-image` + `/apple-icon` → `image/png`; `/icon.svg` → `image/svg+xml`;
`/robots.txt` + `/llms*.txt` → `text/plain`; `/sitemap.xml` → `application/xml`;
`/manifest.webmanifest` → `application/manifest+json`.

## 2. Server-rendered content (the key win — content must be in raw HTML, no JS)

```bash
curl -s $BASE/ | grep -o '<h1[^>]*>[^<]*' | head -1          # → Keep your stablecoins safe and earn on Uniswap v4
curl -s $BASE/ | grep -c 'application/ld+json'               # → ≥ 4 (Organization, WebSite, SoftwareApplication, FAQPage)
curl -s $BASE/ | grep -o 'FAQPage'                           # → present
curl -s $BASE/ | grep -o '<link rel="canonical"[^>]*>'       # → href="https://unisafe.envelop.is"
```
Also "View source" in a browser and confirm the hero, How-it-works, Networks, Fees, and FAQ text are
all present **with JavaScript disabled**.

## 3. Indexing & crawl directives

- [ ] `curl -s $BASE/robots.txt` — `Allow: /`; `Disallow: /api/ /manager/ /pool/ /position/ /charts`;
      explicit groups for GPTBot, OAI-SearchBot, ClaudeBot, anthropic-ai, PerplexityBot,
      Google-Extended, Applebot-Extended, CCBot, Bytespider; `Sitemap:` line present.
- [ ] `curl -s $BASE/sitemap.xml` — contains `<loc>https://unisafe.envelop.is/</loc>`.
- [ ] `noindex` on app routes:
      `curl -s $BASE/app | grep '<meta name="robots"'` → `noindex, follow`;
      same for `$BASE/manager/1/0x0...0`, `/pool/...`, `/position/...`. Home `/` → `index, follow`.
- [ ] **Every other origin that serves our content** — today the deck on GitLab Pages
      (`https://envelop.gitlab.io/protocol-v2/stablelp-ui/`, built from `deck/src/`): `curl -s <url> |
      grep -E 'canonical|name="robots"'` → `<link rel="canonical" href="https://unisafe.envelop.is">`
      and `noindex, follow`. A second indexable copy of the landing, without a canonical, was the
      only inbound link Google knew for the home page for a month (task_069). Check it before the
      artifact is published, not after.
- [ ] **Google Search Console** (https://search.google.com/search-console): add/verify the property,
      submit `sitemap.xml`, run **URL Inspection** on `/` → "URL is on Google / indexable", check the
      **rendered HTML** tab shows the marketing content.
- [ ] **Bing Webmaster Tools** (https://www.bing.com/webmasters): add site, submit sitemap (also feeds
      ChatGPT/Copilot search).

## 4. Social cards & metadata

- [ ] OpenGraph image renders 1200×630: open `$BASE/opengraph-image` in a browser.
- [ ] Facebook/OG debugger: https://developers.facebook.com/tools/debug/ → enter `$BASE/` → og:title,
      og:description, og:image all populated; **Scrape Again** to refresh cache.
- [ ] X/Twitter card: paste `$BASE/` in a post composer (or any card validator) → "summary_large_image"
      with the image.
- [ ] LinkedIn Post Inspector: https://www.linkedin.com/post-inspector/ → preview OK.
- [ ] Title/description: `curl -s $BASE/ | grep -o '<title>[^<]*'` and `name="description"` look right.

## 5. Structured data (JSON-LD)

- [ ] Google Rich Results Test: https://search.google.com/test/rich-results → `$BASE/` → detects
      **Organization**, **WebSite**, **SoftwareApplication**, **FAQPage** with **no errors**.
- [ ] Schema.org validator: https://validator.schema.org/ → `$BASE/` → no errors.
- [ ] (Optional) GSC → Enhancements → FAQ report appears after Google recrawls.

## 6. AI-agent accessibility

- [ ] `curl -s $BASE/llms.txt` and `/llms-full.txt` return the product overview + FAQ (200, text/plain).
- [ ] robots.txt does **not** block the AI bots from `/` (see §3) while keeping `/api` + app routes out.
- [ ] Sanity: `curl -s -A "GPTBot" $BASE/` returns the full landing HTML (content visible to non-JS agents).

## 7. Performance / Core Web Vitals

- [ ] Lighthouse (Chrome DevTools → Lighthouse, or `npx lighthouse $BASE/ --only-categories=seo,performance,accessibility,best-practices`):
      **SEO ≈ 100**, Accessibility ≥ 95; note LCP/CLS/INP.
- [ ] PageSpeed Insights: https://pagespeed.web.dev/ → `$BASE/` → check field + lab CWV (mobile & desktop).
- [ ] Confirm fonts are self-hosted (next/font) and no render-blocking third parties on the landing.

## 8. Mobile / PWA / icons

- [ ] `curl -s $BASE/manifest.webmanifest` — name/short_name/description/theme_color/icons present.
- [ ] Favicon shows in the browser tab; apple-touch-icon resolves (`/apple-icon`).
- [ ] Mobile-Friendly check (or Lighthouse mobile) passes; `viewport`/`theme-color` meta present in HTML.

## 9. Ongoing monitoring (first weeks)

- [ ] GSC **Coverage/Pages**: `/` indexed; app routes reported as "Excluded by noindex" (expected, not an error).
- [ ] GSC **Performance**: impressions/clicks for target queries (stablecoin liquidity, Uniswap v4 vault,
      stablecoin yield, etc.) trending up.
- [ ] Watch for accidental `noindex` on `/` or robots regressions after future deploys (re-run §2–§3).
- [ ] Re-submit sitemap / request re-index after major content changes to the landing or FAQ.

> Note: indexing and rich-result eligibility take days–weeks after Google/Bing recrawl; the curl/HTML
> checks above are the immediate gate, the search-console items are the follow-through.
