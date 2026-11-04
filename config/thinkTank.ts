// Think Tank — the strategy factory (ai-solutions-pipelines/factory-lp-strategies) whose released
// strategies the landing and /strategies show (task_223, stage 1 of the integration).
//
// The factory publishes `shelf.json` (schema `think-tank.shelf/1`) to the `data` branch of its public
// catalogue every 5 minutes. It is the ONLY file we read from there: `snapshot.json` next to it is the
// factory dashboard's internal snapshot and changes shape without notice.
//
// Read on the server only (src/lib/data/thinkTank.ts) — the browser never talks to GitLab.

/** Public project, no token. Overridden by `THINK_TANK_SHELF_URL` (staging feed, a local file server). */
export const THINK_TANK_SHELF_URL_DEFAULT =
  "https://gitlab.com/api/v4/projects/ai-solutions-pipelines%2Funiswapv4-lp-strategies/repository/files/shelf.json/raw?ref=data";

/** The public catalogue; the fallback "more" link while a feed carries no `catalog_url` of its own. */
export const THINK_TANK_CATALOG_URL = "https://uniswapv4-lp-strategies-bff4ee.gitlab.io/";

/** Next data-cache lifetime of the feed. The factory publishes every 5 minutes. */
export const THINK_TANK_REVALIDATE_SECONDS = 300;

/** Older than this, tiles are shown with "data from N h ago" (same 2 h line as the gateway's, task_198/219). */
export const THINK_TANK_STALE_MS = 2 * 3_600_000;

/** Older than this, the shelf is hidden: the landing renders as if it did not exist. */
export const THINK_TANK_HIDDEN_MS = 24 * 3_600_000;

export function thinkTankShelfUrl(env: Record<string, string | undefined> = process.env): string {
  return env.THINK_TANK_SHELF_URL || THINK_TANK_SHELF_URL_DEFAULT;
}
