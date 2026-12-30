export interface PendingMutation {
  id?: number;
  table: string;
  operation: 'create' | 'update' | 'delete';
  data: unknown;
  recordId: string;
  timestamp: number;
  synced: 0 | 1;
  attempts?: number;
  error?: string;
  failed?: boolean;
}

// Online-only: outbox sync has been removed.
export const syncDb = {
  pendingMutations: {
    toArray: async () => [] as PendingMutation[],
    where: () => ({
      equals: () => ({
        filter: () => ({ count: async () => 0, sortBy: async () => [] as PendingMutation[], delete: async () => 0, modify: async () => 0, toArray: async () => [] as PendingMutation[] }),
        delete: async () => 0,
        modify: async () => 0,
        anyOf: () => ({ modify: async () => 0 }),
      }),
    }),
    add: async () => 0,
    put: async () => 0,
    get: async () => undefined,
    update: async () => 0,
  },
} as unknown as {
  pendingMutations: {
    toArray: () => Promise<PendingMutation[]>;
    where: (...args: unknown[]) => unknown;
    add: (...args: unknown[]) => Promise<number>;
    put: (...args: unknown[]) => Promise<number>;
    get: (...args: unknown[]) => Promise<unknown>;
    update: (...args: unknown[]) => Promise<number>;
  };
};

export async function queueMutation() {}
export async function getPendingCount() { return 0; }
export async function getFailedCount() { return 0; }
export async function getPendingMutations(): Promise<PendingMutation[]> { return []; }
export async function markSynced() {}
export async function clearSynced() {}
export async function bumpAttempt() {}
export async function clearFailed() {}
export async function reactivateFailedMutations() {}
