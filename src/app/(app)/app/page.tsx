import { Suspense } from "react";
import { ManagersHub } from "@/components/ManagersHub";
import { PageLoading } from "@/components/ui/Loading";

// The wallet-gated app surface (managers list + create), previously the "#app" section on the landing.
// ManagersHub reads ?create=stable|volatile — the landing's product CTAs deep-link into the create
// wizard — and useSearchParams has to sit inside a Suspense boundary or this route loses its static
// prerender. Same shape as manager/[chainId]/[address]/withdraw.
export default function AppPage() {
  return (
    <Suspense fallback={<PageLoading lines={3} />}>
      <ManagersHub />
    </Suspense>
  );
}
