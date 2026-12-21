import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { assertKey, type ObjectStore } from './store.js';

export interface R2Config {
  /** The S3 endpoint: `https://<account>.r2.cloudflarestorage.com` for R2, `http://localhost:9000` for MinIO. */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** R2 config from the environment (R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY). */
export function r2ConfigFromEnv(env: NodeJS.ProcessEnv = process.env): R2Config {
  const get = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  return { endpoint: get('R2_ENDPOINT'), bucket: get('R2_BUCKET'), accessKeyId: get('R2_ACCESS_KEY_ID'), secretAccessKey: get('R2_SECRET_ACCESS_KEY') };
}

/**
 * The object store on Cloudflare R2 through its S3 API (design #37 M8), and on MinIO locally (Compose's
 * `minio`). Region `auto` and path-style addressing work for both. Each object carries its sha256 as
 * metadata when the caller knows it, so a later copy to `published/` (#37) can be checked without a download.
 */
export class R2Store implements ObjectStore {
  private readonly s3: S3Client;
  constructor(private readonly config: R2Config) {
    this.s3 = new S3Client({
      endpoint: config.endpoint,
      region: 'auto',
      forcePathStyle: true,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    });
  }

  async put(key: string, file: string, contentType: string, sha256?: string): Promise<void> {
    assertKey(key);
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: createReadStream(file),
        ContentLength: (await stat(file)).size,
        ContentType: contentType,
        ...(sha256 ? { Metadata: { sha256 } } : {}),
      }),
    );
  }

  async get(key: string, dest: string): Promise<void> {
    assertKey(key);
    const res = await this.s3.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: key }));
    if (!(res.Body instanceof Readable)) throw new Error(`no body for ${key}`);
    await pipeline(res.Body, createWriteStream(dest));
  }

  /** The object's stored sha256 metadata and size. */
  async head(key: string): Promise<{ sha256: string | undefined; bytes: number; contentType: string | undefined }> {
    assertKey(key);
    const res = await this.s3.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }));
    return { sha256: res.Metadata?.sha256, bytes: res.ContentLength ?? 0, contentType: res.ContentType };
  }

  destroy(): void {
    this.s3.destroy();
  }
}
