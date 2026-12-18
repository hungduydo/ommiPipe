import { createHash } from 'node:crypto';

/**
 * The value of `sources.url_sha256` for `url`: sha256 of its UTF-8 bytes. Postgres checks it with
 * `sha256(convert_to(url, 'UTF8'))`, so pass the URL exactly as it is stored.
 */
export const urlSha256 = (url: string): Buffer => createHash('sha256').update(url, 'utf8').digest();
