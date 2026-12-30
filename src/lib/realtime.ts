/**
 * Realtime is disabled in the Neon deployment.
 * Data freshness is handled by sync/polling.
 */
export function startRealtimeSync(_onChange: (tables: string[]) => void): void {
  // no-op
}

export function stopRealtimeSync(): void {
  // no-op
}

export function subscribeRealtime(_onChange?: () => void): () => void {
  return () => {};
}
