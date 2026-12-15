/** Shown while a page's per-request data loads (each route segment's loading.tsx). */
export function PageSkeleton() {
  return (
    <div className="grid animate-pulse gap-4" aria-busy="true" aria-label="Loading">
      <div className="h-8 w-64 rounded-md bg-muted" />
      <div className="h-32 rounded-xl bg-muted" />
      <div className="h-64 rounded-xl bg-muted" />
    </div>
  );
}
