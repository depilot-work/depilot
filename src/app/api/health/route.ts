import { NextRequest, NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { checkerKeyMatches, healthReport, type HealthReport } from "@/lib/server/health";
import { healthLogDurable, logHealthLine } from "@/lib/server/healthLog";
import { cushionDurable } from "@/lib/server/cushion";

// GET /api/health — the one endpoint that distinguishes "the site answered" from "the site works".
// Consumed by the external synthetic checker (qa-workspace/ops/monitoring/) and by the daily
// quality duty run; `/` returning 200 with a dead RPC behind it is exactly what this exists to
// catch.
//
// Two caches pulling in opposite directions, both deliberate:
//   * `no-store` outbound — a checker must never be handed a CDN copy of a stale verdict;
//   * `unstable_cache` inbound (30 s) — an operator refreshing and a duty run must not multiply
//     into an RPC storm against the paid upstreams.
// `unstable_cache` (not `"use cache"`) matches the other route handlers; migrating them all is its
// own task (audit 2026-08, 3.8).
//
// THE CHECKER IS EXEMPT FROM THE INBOUND CACHE, and that is the whole point of task_065. The Data
// Cache serves a stale entry while revalidating in the background, so a checker polling every 300 s
// against a 30 s TTL never once saw a verdict newer than its own previous poll. Measured cost: half
// the degradations of 2026-08-16 produced no alert at all — the probe recorded the failure and the
// checker, reading history, reported OK.
//
// Shrinking the TTL does not help and was rejected: with a 300 s poll interval, any TTL below the
// interval behaves identically, because nothing warms the cache between polls.

const TTL_SECONDS = 30;

/** Shared secret. Unset ⇒ the bypass does not exist, and everyone gets the cached path. */
const HEALTH_KEY = process.env.HEALTH_CHECK_KEY;

// `log` инъектируется здесь, а не берётся по умолчанию внутри `healthReport`, потому что `src/lib`
// не должен знать, куда именно пишет прод (task_063): в тестах сток отсутствует, на стенде — тоже,
// и это решает вызывающий. Обе ветки — свежая и кэшированная — логируют одинаково: запись о падении
// пробы не должна зависеть от того, кто первым попросил отчёт.
const cachedReport = unstable_cache(async () => healthReport({ log: logHealthLine }), ["api-health"], {
  revalidate: TTL_SECONDS,
  tags: ["api-health"],
});

// Заголовок, а не query-параметр: `?fresh=1` осел бы в логах каждого прокси по дороге и сделал бы
// сам URL ключом кэширования. Секрет проверяющему нужен в любом случае, так что новой сущности здесь
// не появляется. Само сравнение — в `lib`, где его покрывают тесты.

export async function GET(req: NextRequest): Promise<NextResponse> {
  const fresh = checkerKeyMatches(req.headers.get("x-health-key"), HEALTH_KEY);

  let report: HealthReport;
  try {
    report = fresh ? await healthReport({ log: logHealthLine }) : await cachedReport();
  } catch (e) {
    // The probes swallow their own failures, so reaching here means the reporter itself broke.
    // Answering 503 is the honest response: we cannot vouch for the service.
    return NextResponse.json(
      {
        status: "fail",
        failed: ["health"],
        version: process.env.APP_COMMIT || "dev",
        ms: 0,
        checks: [
          {
            name: "health",
            ok: false,
            ms: 0,
            critical: true,
            detail: e instanceof Error ? e.name : "reporter failed",
          },
        ],
      },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  // 503 only for `fail`: the checker gates on the status code, and "one chain is flaky" must not
  // read the same as "the product is unusable".
  //
  // `x-health-cache` exists so the checker can prove which path answered it. Without it, "the fix is
  // deployed" and "the fix is working" are indistinguishable from outside — and this endpoint has
  // already been wrong about its own freshness once.
  // `x-health-sink` отвечает на вопрос, который иначе решается только по SSH: доехала ли до
  // контейнера переменная `HEALTH_LOG`, то есть переживёт ли запись об упавшей пробе ближайший
  // деплой (task_063). Заголовок, а не поле тела: форму тела читает внешняя синтетика, и трогать её
  // ради диагностики конфигурации несоразмерно.
  //
  // Проверка нужна потому, что «переменная задана в CI» и «переменная дошла до процесса» в этом
  // проекте расходились дважды: ключ The Graph месяцами подставлялся под несуществующим именем, а
  // `--exclude='logs'` в rsync спас не тот канал. Оба раза узнавали об этом сильно позже.
  return NextResponse.json(report, {
    status: report.status === "fail" ? 503 : 200,
    headers: {
      "cache-control": "no-store",
      "x-health-cache": fresh ? "bypass" : "hit",
      "x-health-sink": healthLogDurable ? "durable" : "stdout",
      // Same reason, same header family: whether the discovery/price cushion outlives a deploy
      // (SNAPSHOT_DIR reached the process) or is memory-only (task_115).
      "x-health-cushion": cushionDurable ? "durable" : "memory",
    },
  });
}
