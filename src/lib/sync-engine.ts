export type SyncResult = { pushed: number; pulled: number; error: string | null; online: boolean; failures: any[] };
export async function checkConnection(): Promise<boolean> {
  try { const r = await fetch('/api/test-connection', { cache: 'no-store' }); return r.ok; } catch { return false; }
}
export async function runSync(): Promise<SyncResult> {
  const online = await checkConnection();
  return { pushed: 0, pulled: 0, error: online ? null : 'Offline', online, failures: [] };
}
