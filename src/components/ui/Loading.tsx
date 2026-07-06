// Lightweight skeleton for route-level loading.tsx boundaries (shown during the server/navigation
// transition before a page's own content renders).
export function PageLoading({ lines = 4 }: { lines?: number }) {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <div className="h-7 w-44 animate-pulse rounded-[10px] bg-s2" />
      <div className="space-y-3">
        {Array.from({ length: lines }).map((_, i) => (
          <div key={i} className="h-20 animate-pulse rounded-[14px] border border-line bg-s1" />
        ))}
      </div>
    </div>
  );
}
