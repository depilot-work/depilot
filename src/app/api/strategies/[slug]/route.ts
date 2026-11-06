import { NextResponse } from "next/server";
import { getStrategyBySlug, getStrategyTemplate } from "@/lib/data/thinkTankManager";

// The checked manager template of one Think Tank strategy (task_225), for /app?strategy=<slug>. The
// wizard takes the pool, network and manager type from here and from nowhere else: a link carries only
// the slug, so an edited URL cannot dress another pool up as the strategy.
//
// 200 {ok:true, template} · 200 {ok:false, reason} when the strategy exists but is not offered
// (stopped, expired, a template that fails its checks) · 404 {ok:false} when there is no such strategy.
// Both the shelf and manager.json sit in the Next data cache (300 s), so this is cheap to call.

export async function GET(_req: Request, props: { params: Promise<{ slug: string }> }) {
  const { slug } = await props.params;
  const { strategy } = await getStrategyBySlug(slug);
  if (!strategy) {
    return NextResponse.json({ ok: false, reason: "No such strategy on the Envelop Think Tank shelf." }, { status: 404 });
  }
  const outcome = await getStrategyTemplate(strategy);
  return NextResponse.json(outcome, { headers: { "Cache-Control": "public, max-age=60, s-maxage=300" } });
}
