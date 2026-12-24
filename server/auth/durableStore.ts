// server/auth/durableStore.ts — tiny JSON-file-backed key/value store
// used by the durable session store (B3) and rotatable admin credentials (B4).
//
// Writes are atomic (tmp file + rename) so a crash can never leave a
// half-written credentials/session file behind. Cloudflare Worker builds never
// touch this module path with fs enabled (the Worker entrypoint keeps its own
// PIN-based session layer in worker.ts); when CLOUDFLARE_WORKER=true the store
// degrades to in-memory only.

import fs from 'fs';
import path from 'path';

const isWorker = process.env.CLOUDFLARE_WORKER === 'true';

function dataDir(): string {
  return process.env.PLAYBEAT_DATA_DIR
    ? path.resolve(process.env.PLAYBEAT_DATA_DIR)
    : process.env.VERCEL
      ? path.join('/tmp', 'playbeat-data')
      : path.resolve(process.cwd(), '.data');
}

export class DurableJsonMap<T> {
  private readonly file: string;
  private readonly deferPersist: boolean;
  private readonly entries = new Map<string, T>();
  private loaded = false;
  private persistScheduled = false;

  constructor(fileName: string, options: { deferPersist?: boolean } = {}) {
    this.file = path.join(dataDir(), fileName);
    this.deferPersist = options.deferPersist === true;
  }

  private load(): void {
    if (this.loaded || isWorker) {
      this.loaded = true;
      return;
    }
    this.loaded = true;
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, T>;
      for (const [key, value] of Object.entries(parsed)) {
        this.entries.set(key, value);
      }
    } catch {
      // Missing or corrupt file starts empty (fail-open to empty, never to stale data).
    }
  }

  private persistNow(): void {
    if (isWorker) return;
    const dir = path.dirname(this.file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const payload: Record<string, T> = {};
    for (const [key, value] of this.entries.entries()) {
      payload[key] = value;
    }
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  set(key: string, value: T): void {
    this.load();
    this.entries.set(key, value);
    this.schedulePersist();
  }

  get(key: string): T | undefined {
    this.load();
    return this.entries.get(key);
  }

  delete(key: string): boolean {
    this.load();
    const existed = this.entries.delete(key);
    if (existed) this.schedulePersist();
    return existed;
  }

  values(): Array<T> {
    this.load();
    return [...this.entries.values()];
  }

  size(): number {
    this.load();
    return this.entries.size;
  }

  /** Removes entries failing a predicate and persists if anything was dropped. */
  prune(shouldDrop: (value: T) => boolean): number {
    this.load();
    let dropped = 0;
    for (const [key, value] of this.entries.entries()) {
      if (shouldDrop(value)) {
        this.entries.delete(key);
        dropped += 1;
      }
    }
    if (dropped > 0) this.schedulePersist();
    return dropped;
  }

  private schedulePersist(): void {
    if (!this.deferPersist) {
      this.persistNow();
      return;
    }
    if (this.persistScheduled) return;
    this.persistScheduled = true;
    setImmediate(() => {
      this.persistScheduled = false;
      this.persistNow();
    });
  }

  /** Force any deferred write to disk immediately. */
  flushSync(): void {
    if (this.persistScheduled) {
      this.persistScheduled = false;
      this.persistNow();
    }
  }

}
