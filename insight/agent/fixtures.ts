import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Test-only: the app's own Think Tank fixtures (a real shelf and real manager templates) behind a fake
 * `fetch`, so the agent tools are tested against the shapes the factory actually publishes.
 */
const FIX = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "lib", "data", "__fixtures__");

export const SHELF_URL = "https://uniswapv4-lp-strategies-bff4ee.gitlab.io/shelf.json";
export const BASE_STRATEGY = "think-tank/static-range-no-recenter--eth-usdc-3000-base";

export function shelfFixture(): { generated_at: string; strategies: { id: string; links: Record<string, string> }[] } {
  return JSON.parse(readFileSync(join(FIX, "think-tank-shelf-live.json"), "utf8"));
}

export function templateFixture(slug: string): unknown {
  return JSON.parse(readFileSync(join(FIX, "think-tank-managers", `${slug}.json`), "utf8"));
}

/** A fetch that serves `routes` by exact URL and 404s the rest; records what was asked. */
export function fakeFetch(routes: Record<string, string | Uint8Array | object>) {
  const asked: string[] = [];
  const f = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    asked.push(url);
    const r = routes[url];
    if (r === undefined) return new Response("not found", { status: 404 });
    const body = typeof r === "string" || r instanceof Uint8Array ? r : JSON.stringify(r);
    return new Response(body as BodyInit, { status: 200 });
  }) as typeof fetch;
  return { fetch: f, asked };
}

/** Shelf + every template it links, by the template's slug file. */
export function shelfRoutes(shelf = shelfFixture()): Record<string, string | Uint8Array | object> {
  const routes: Record<string, string | Uint8Array | object> = { [SHELF_URL]: shelf };
  for (const s of shelf.strategies) {
    const slug = s.id.replace(/^think-tank\//, "");
    try {
      routes[s.links.manager_template] = templateFixture(slug) as object;
    } catch {
      // no fixture for it: its template 404s
    }
  }
  return routes;
}
