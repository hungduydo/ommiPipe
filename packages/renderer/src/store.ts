import { copyFile, mkdir, rename } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

/**
 * Where renders go and voice-over comes from: Cloudflare R2 in production (design #37 M8; `R2Store` in
 * r2.ts, MinIO locally). `FileStore` serves the same two calls from a directory (the container's volume,
 * the unit tests).
 */
export interface ObjectStore {
  /** `sha256`, when known, is kept with the object (R2 metadata). */
  put(key: string, file: string, contentType: string, sha256?: string): Promise<void>;
  get(key: string, dest: string): Promise<void>;
}

/** An R2 key: slash-separated segments of safe characters, no empty, `.` or `..` segment. */
export const KEY = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

export function assertKey(key: string): void {
  if (!KEY.test(key)) throw new Error(`not a valid object key: ${JSON.stringify(key)}`);
}

/** Renders of a draft's media item, under `drafts/` (deleted by the R2 lifecycle rule after 30 days). */
export const videoKey = (mediaItemId: string) => `drafts/media/${mediaItemId}/short.mp4`;

export class FileStore implements ObjectStore {
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  private pathOf(key: string): string {
    assertKey(key);
    const path = resolve(this.root, key);
    if (!path.startsWith(this.root + sep)) throw new Error(`key escapes the store: ${key}`);
    return path;
  }

  async put(key: string, file: string, _contentType?: string, _sha256?: string): Promise<void> {
    const dest = this.pathOf(key);
    await mkdir(dirname(dest), { recursive: true });
    const tmp = join(dirname(dest), `.${process.pid}-${Date.now()}.part`);
    await copyFile(file, tmp);
    await rename(tmp, dest);
  }

  async get(key: string, dest: string): Promise<void> {
    await copyFile(this.pathOf(key), dest);
  }
}
