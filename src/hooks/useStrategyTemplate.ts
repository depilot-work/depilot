"use client";

import { useQuery } from "@tanstack/react-query";
import { isStrategyTemplate, type TemplateOutcome } from "@/lib/strategyTemplate";

// /app?strategy=<slug> (task_225): the checked manager template from /api/strategies/<slug>. Disabled
// without a slug. A body that is not a template is treated as "not offered", never as a partial one.
export function useStrategyTemplate(slug: string | undefined) {
  return useQuery<TemplateOutcome>({
    queryKey: ["strategy-template", slug],
    enabled: !!slug,
    staleTime: 5 * 60_000,
    retry: 1,
    queryFn: async () => {
      const res = await fetch(`/api/strategies/${encodeURIComponent(slug as string)}`);
      const body = (await res.json().catch(() => null)) as { ok?: unknown; template?: unknown; reason?: unknown } | null;
      if (body?.ok === true && isStrategyTemplate(body.template)) return { ok: true, template: body.template };
      const reason = typeof body?.reason === "string" ? body.reason : `The strategy could not be loaded (HTTP ${res.status}).`;
      return { ok: false, reason };
    },
  });
}
