import { NextResponse } from "next/server";
import { compareStrategies, getShelf } from "@/lib/data/thinkTank";

// The whole Think Tank shelf as data, for the Advanced cards on /strategies (task_288). The page itself
// server-renders only the Lite tiles: rendering both depths doubled the HTML (1.1 MB, 46 cards twice) and
// Google filed the page as "Crawled - currently not indexed". Advanced is fetched once, when a reader
// switches to it. Same order and same freshness rule as the page; the shelf sits in the data cache (300 s).
export const revalidate = 300;

export async function GET() {
  const shelf = await getShelf();
  const visible = shelf.fresh !== "hidden" && shelf.strategies.length > 0;
  return NextResponse.json(
    {
      strategies: visible ? [...shelf.strategies].sort(compareStrategies) : [],
      staleHours: shelf.fresh === "stale" ? (shelf.ageHours ?? null) : null,
    },
    { headers: { "Cache-Control": "public, max-age=60, s-maxage=300" } },
  );
}
