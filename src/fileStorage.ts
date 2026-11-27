import type { KeyValue } from './editor/failed.ts';

/** Logseq 2 rejects reading or removing a file that isn't there ("file not existed"); older versions resolve to nothing. */
function isMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /not exist|no such file|ENOENT/i.test(message);
}

/**
 * `logseq.FileStorage` with a missing file read as empty, the same on every
 * Logseq version. Any other error still throws, so a read that failed is never
 * mistaken for "nothing saved yet" and overwritten.
 */
export function tolerantStorage(storage: KeyValue): KeyValue {
  return {
    async getItem(key) {
      try {
        return await storage.getItem(key);
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    setItem: (key, value) => storage.setItem(key, value),
    async removeItem(key) {
      try {
        await storage.removeItem(key);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    },
    async allKeys() {
      try {
        return (await storage.allKeys()) ?? [];
      } catch (error) {
        if (isMissing(error)) return [];
        throw error;
      }
    },
  };
}
