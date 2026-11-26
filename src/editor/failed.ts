/** The part of `logseq.FileStorage` (or any async key-value store) this needs. */
export interface KeyValue {
  getItem(key: string): Promise<string | undefined | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  allKeys(): Promise<string[]>;
}

/** A file whose upload failed, kept on this computer until it goes up. */
export interface FailedUpload {
  /** The ID of its marker in the note. */
  id: string;
  filename: string;
  /** The block its marker is in. */
  blockUuid: string | null;
  failedAt: number;
  error: string;
}

const PREFIX = 'failed-';
/** Bigger files aren't kept (they'd be slow to write and read back as text). */
export const MAX_KEPT_BYTES = 100 * 1024 * 1024;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

export function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Failed uploads, with their bytes, in the plugin's own storage on this
 * computer, so a failure (offline, wrong keys) loses nothing and survives a
 * restart. "Retry failed uploads" sends them again.
 */
export class FailedUploads {
  private readonly storage: KeyValue;

  constructor(storage: KeyValue) {
    this.storage = storage;
  }

  async keep(entry: FailedUpload, data: Uint8Array): Promise<void> {
    if (data.byteLength > MAX_KEPT_BYTES) throw new Error('This file is too big to keep for a retry.');
    await this.storage.setItem(PREFIX + entry.id, JSON.stringify({ ...entry, data: bytesToBase64(data) }));
  }

  async list(): Promise<FailedUpload[]> {
    const entries: FailedUpload[] = [];
    for (const key of await this.storage.allKeys()) {
      if (!key.startsWith(PREFIX)) continue;
      const entry = await this.read(key.slice(PREFIX.length));
      if (entry) entries.push(entry.entry);
    }
    return entries.sort((a, b) => a.failedAt - b.failedAt);
  }

  async read(id: string): Promise<{ entry: FailedUpload; data: Uint8Array } | null> {
    try {
      const raw = await this.storage.getItem(PREFIX + id);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as FailedUpload & { data?: unknown };
      if (typeof parsed.id !== 'string' || typeof parsed.filename !== 'string' || typeof parsed.data !== 'string') return null;
      const { data, ...entry } = parsed;
      return { entry: { ...entry, blockUuid: entry.blockUuid ?? null }, data: base64ToBytes(data as string) };
    } catch {
      return null;
    }
  }

  async remove(id: string): Promise<void> {
    await this.storage.removeItem(PREFIX + id);
  }
}
