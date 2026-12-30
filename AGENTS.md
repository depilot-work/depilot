<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Tests

Before a commit read [`docs/testing.md`](docs/testing.md): which suites exist, what blocks a deploy,
and what to run first. The rule people and agents miss most often: a change that shows on a page
(markup, styles, copy, a new block) gets `npm run test:visual:ci` before the commit, and the updated
snapshots go in the same commit. The visual job runs after the deploy and does not hold it, so a
missed snapshot is found only once production has moved.
