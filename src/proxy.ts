import { NextResponse, type NextRequest } from "next/server";

// The one thing this proxy does: turn a refused Server Action into a journal line (task_110). See
// src/lib/server/serverRefusals.ts for why the instrumentation hook cannot. Everything else passes
// through untouched; the matcher below keeps it off static assets so it costs nothing there.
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
  return NextResponse.next();
}
