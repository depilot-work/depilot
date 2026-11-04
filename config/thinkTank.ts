// Think Tank — the strategy factory (ai-solutions-pipelines/factory-lp-strategies) whose released
// strategies the landing and /strategies show (task_223, stage 1 of the integration).
//
// The source is the factory's `shelf.json` (`think-tank.shelf/1`) on the catalogue's GitLab Pages:
// `{ schema, generated_at, catalog_url, strategies[] }`, one entry per released binding with its live
// paper metrics, the backtest summary and the pools' token addresses. Rebuilt with the catalogue on
// every paper sync — about hourly. Published since 2026-11-04; until then the shelf read the
// catalogue's `catalog.json` (`think-tank.release/1` records), which the parser still accepts, so
// `THINK_TANK_SHELF_URL` can point back at it.
//
// NOT the `data` branch's `snapshot.json`: that is the factory's internal pipeline snapshot (runs,
// spend, health) and changes shape without notice.
//
// Read on the server only (src/lib/data/thinkTank.ts) — the browser never talks to GitLab.

/** Overridden by `THINK_TANK_SHELF_URL` (a staging shelf, the catalogue's catalog.json, a local file server). */
export const THINK_TANK_SHELF_URL_DEFAULT = "https://uniswapv4-lp-strategies-bff4ee.gitlab.io/shelf.json";

/** The public catalogue; the fallback "more" link when the feed's own address gives none. */
export const THINK_TANK_CATALOG_URL = "https://uniswapv4-lp-strategies-bff4ee.gitlab.io/";

/** Raw files of the catalogue repo's `main` — where each release's manager.json and envelop/ live. */
export const THINK_TANK_REPO_RAW = "https://gitlab.com/ai-solutions-pipelines/uniswapv4-lp-strategies/-/raw/main/";

/** Next data-cache lifetime of the feed. */
export const THINK_TANK_REVALIDATE_SECONDS = 300;

/**
 * Older than this, tiles are shown with "data from N h ago" (same 2 h line as the gateway's,
 * task_198/219). The catalogue rebuilds about hourly, so 2 h is one missed paper sync.
 */
export const THINK_TANK_STALE_MS = 2 * 3_600_000;

/** Older than this, the shelf is hidden: the landing renders as if it did not exist. */
export const THINK_TANK_HIDDEN_MS = 24 * 3_600_000;

export function thinkTankShelfUrl(env: Record<string, string | undefined> = process.env): string {
  return env.THINK_TANK_SHELF_URL || THINK_TANK_SHELF_URL_DEFAULT;
}
