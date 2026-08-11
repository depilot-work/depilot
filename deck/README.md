# unisafe deck

A twelve-slide web presentation of the product, deployed to GitLab Pages by the `pages` job in
`.gitlab-ci.yml` and served from <https://stablelp-ui-4fbcf0.gitlab.io>.

`deck/site/` is what Pages publishes; `deck/src/` is what it is built from.

```
deck/
  site/index.html      the deployed page — generated, committed, never hand-edited
  site/og.png          social preview (the title slide, 1200×630)
  site/favicon.svg     copy of src/app/icon.svg
  src/deck.template.html  the slides
  src/build.mjs        inlines fonts + images and writes site/index.html
  src/assets/*.webp    the four screenshots the slides use
  src/fonts/*.woff2    latin subsets of the three product typefaces (OFL)
```

## Editing

Edit `src/deck.template.html`, then:

```bash
node deck/src/build.mjs          # rewrites deck/site/index.html
node deck/src/build.mjs --check  # what CI runs: fails if the committed file drifted from the sources
```

Commit both the template and the rebuilt `site/index.html`. CI does **not** rebuild — it only checks,
so a template edit without a rebuild fails the pipeline instead of silently publishing.

## Why the page is one file

Every asset is inlined as a `data:` URI. The deck is therefore openable from a USB stick, mailable, and
publishable as a Claude artifact with no network access and no CDN — which matters because the artifact
host blocks external requests outright. The cost is ~325 KB of base64; the fonts are the latin subsets
Next already downloads for the app, so the deck's typography cannot drift from the product's.

The template carries no `<!doctype>`, `<html>` or `<head>` element on purpose: that form is what the
artifact host wraps, and `build.mjs` supplies the document shell for the Pages copy. One set of slides,
two envelopes.

## Where the content comes from

- Copy and figures: `src/app/page.tsx`, `src/components/ManagerTypes.tsx`, `src/components/HowItWorks.tsx`
  — the landing is the source of truth for fees, networks and the two product descriptions.
- The agent slides: the anchor article in `qa-workspace/content-drafts/anchor-article.md`, whose
  pre-publish checklist governs the honest framing of the overnight-run numbers (a ~$24 testbed, stated
  as one, and no claim that a recenter fired).
- Screenshots: `assets/agent-boundary.webp` and `assets/how.webp` are section captures of the live
  landing; `assets/app-header.webp` and `assets/app-position.webp` are crops of `e2e/shots/`.

Contract-level claims (the operator's five functions, the fail-closed oracle errors, hookless pools)
are stated in `uniswap-smart-wallet/CLAUDE.md` and `mcp/skill/SKILL.md`. Check any change to those
slides against both — the deck is external-facing, and a stale safety claim is the expensive kind.
