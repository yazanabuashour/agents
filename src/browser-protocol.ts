export type CleanupStatus = "verified" | "failed"

export const TASK_ID_PATTERN = /^bt-[a-f0-9]{32}$/

export function formatRouteMarker(id: string): string {
  return `browser-route/v1 id=${id} route=shared`
}

export function formatCleanupMarker(
  id: string,
  cleanup: CleanupStatus,
): string {
  return `browser-cleanup/v1 id=${id} cleanup=${cleanup}`
}
