// localStorage keys from when the plugin was named Atrium. Each is read once, moved to its
// Tree Sidebar key and removed, so nothing is saved under the old name afterwards.

export interface MaybeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** The value under `key`; when absent, the value under `legacyKey`, moved to `key` first. */
export function readMoving(storage: MaybeStorage | null, key: string, legacyKey: string): string | null {
  if (!storage) return null;
  const current = storage.getItem(key);
  if (current !== null) return current;
  const legacy = storage.getItem(legacyKey);
  if (legacy === null) return null;
  try {
    storage.setItem(key, legacy);
    storage.removeItem?.(legacyKey);
  } catch {
    // Quota or private mode: the value still loads; the move is tried again next time.
  }
  return legacy;
}
