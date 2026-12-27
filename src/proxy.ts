import { NextResponse, type NextRequest } from "next/server";
import { decideHost, normalizeHost } from "@/lib/hostRouting";

// Two jobs. First, turn a refused Server Action into a journal line (task_110); see
// src/lib/server/serverRefusals.ts for why the instrumentation hook cannot. Second, route by host
// after the Depilot rebrand (task_309): src/lib/hostRouting.ts decides, this file applies it. The
// matcher below keeps it off static assets so it costs nothing there.
//
// Proxy always runs on the Node runtime in Next 16 (a route-segment `runtime` here is a build error),
// which is what lets the sink append to a file from it.
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

export async function proxy(req: NextRequest) {
  if (req.method === "POST" && req.headers.has("next-action")) {
    const { recordServerRefusal } = await import("@/lib/server/serverRefusals");
    const id = req.headers.get("next-action") ?? "";
    recordServerRefusal({
      kind: "ServerActionRefused",
      message: `no server actions exist; next-action ${JSON.stringify(id.slice(0, 64))}`,
      route: req.nextUrl.pathname,
      headers: req.headers,
    });
    // What Next itself answers for an unknown action, so a scanner learns nothing new.
    return new NextResponse("Not Found", { status: 404 });
  }
  const host = normalizeHost(req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
  const d = decideHost(host, req.nextUrl.pathname, req.nextUrl.search);
  if (d.kind === "redirect") return NextResponse.redirect(d.location, d.status);
  const res =
    d.kind === "rewrite" ? NextResponse.rewrite(new URL(`${d.pathname}${req.nextUrl.search}`, req.url)) : NextResponse.next();
  // The whole app host stays out of search. A header, not robots.txt: a disallow would stop a crawler
  // from ever seeing it.
  if (d.noindex) res.headers.set("X-Robots-Tag", "noindex, nofollow");
  return res;
}
