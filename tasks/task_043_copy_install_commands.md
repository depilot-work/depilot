# task_043 — Copy button on the skill install commands

## Why

task_042 put the two install commands on the landing page (`#ai`), and both of them carry a long URL:

```
/plugin marketplace add https://unisafe.envelop.is/.claude-plugin/marketplace.json
/plugin install unisafe@envelop

npx skills add https://unisafe.envelop.is/skills/envelop-mcp-lp-latest.zip
```

Taking them required selecting text by hand inside a `<pre>` that scrolls horizontally on a phone — the
one place where a half-copied URL is easiest to produce and hardest to notice. This is the first step of
the whole agent-onboarding funnel, so it is the wrong place to lose people.

## What changed

**`src/app/page.tsx`** — the only file. Each of the two command cards now has a copy icon in its label
row, and the icon copies the **whole block** (for Claude Code that is both lines, newline included) —
one button per card rather than one per line, because the block is what gets pasted.

The command strings moved out of JSX into two module constants:

```tsx
const CLAUDE_CODE_INSTALL = `/plugin marketplace add ${PLUGIN_MARKETPLACE_URL}
/plugin install unisafe@envelop`;
const SKILL_INSTALL = `npx skills add ${SKILL_ZIP_URL}`;
```

so the rendered text and the clipboard payload are literally the same value and cannot drift. The URLs
still come from `config/app.ts`, which `mcp/skill.check.ts` holds against what the build writes into
`public/`.

One layout detail that is not cosmetic: `overflow-x-auto` used to sit on the card `<div>`, so a button
placed inside it would have scrolled out of view together with the command on a narrow screen. It moved
onto the `<pre>`; the card itself no longer scrolls.

**No new component.** `src/components/CopyButton.tsx` already does exactly this — inline copy/check SVGs
(the repo has no icon library), a transient `Copied` tick, and a `try/catch` around
`navigator.clipboard.writeText` so an insecure context is a no-op rather than a crash. It is a client
leaf taking a plain string, so **`page.tsx` stays a server component** — the landing HTML must keep
rendering for crawlers, which is why there is no `"use client"` on it.

No toast: feedback is the tick inside the button, the same as every other copy affordance in the UI
(manager addresses, `TreasurySection`, `PositionCard`).

## Tests

No unit test was added, deliberately. The invariant worth protecting — displayed text equals copied text
— is now structural (one constant, two consumers), and `CopyButton` itself is covered by
`src/components/CopyButton.test.tsx`. A landing-page render test would mean mocking `wagmi` for
`TreasurySection`, which no test in this repo does today; that is a bigger precedent than this change
earns.

Verified against the real production build on `:3210` instead, in a headless browser with clipboard
permissions granted:

```
Copy install commands → "…marketplace.json\n/plugin install unisafe@envelop"   (title flips to "Copied")
Copy install command  → "npx skills add https://unisafe.envelop.is/skills/envelop-mcp-lp-latest.zip"
```

`npm run lint`, `npm run typecheck` clean; `npm run test:run`: 606 passed. `npx playwright test -g landing`:
**4 passed, no re-baseline needed** — the icon is small enough to stay under `maxDiffPixelRatio` and the
label row height is unchanged. Section screenshots at 1280px and 390px confirm the icon stays pinned to
the right of the label while the command scrolls underneath it.
