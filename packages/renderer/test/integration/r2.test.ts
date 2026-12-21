import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { R2Store, r2ConfigFromEnv, renderStillJob, type R2Config } from '../../src/index.js';
import { QUOTE_PAYLOAD } from '../still.test.js';

// nuoikenh#100: the R2 upload against MinIO, the image docker-compose.yml runs in place of R2. Local test
// credentials only.
const MINIO_IMAGE = 'pgsty/minio:RELEASE.2026-08-04T00-00-00Z';
const USER = 'nuoikenh-test';
const PASSWORD = 'nuoikenh-test-minio';

let minio: StartedTestContainer;
let config: R2Config;
let store: R2Store;
let dir: string;

beforeAll(async () => {
  minio = await new GenericContainer(MINIO_IMAGE)
    .withCommand(['server', '/data'])
    .withEnvironment({ MINIO_ROOT_USER: USER, MINIO_ROOT_PASSWORD: PASSWORD })
    .withExposedPorts(9000)
    .withWaitStrategy(Wait.forHttp('/minio/health/ready', 9000))
    .start();
  config = { endpoint: `http://${minio.getHost()}:${minio.getMappedPort(9000)}`, bucket: 'nuoikenh-renders', accessKeyId: USER, secretAccessKey: PASSWORD };
  const admin = new S3Client({ endpoint: config.endpoint, region: 'auto', forcePathStyle: true, credentials: { accessKeyId: USER, secretAccessKey: PASSWORD } });
  await admin.send(new CreateBucketCommand({ Bucket: config.bucket }));
  admin.destroy();
  store = new R2Store(config);
  dir = await mkdtemp(join(tmpdir(), 'r2-'));
});
afterAll(async () => {
  store?.destroy();
  await minio?.stop();
  await rm(dir, { recursive: true, force: true });
});

describe('R2Store on MinIO (nuoikenh#100)', () => {
  it('puts a file with its type and sha256, and gets it back byte for byte', async () => {
    const file = join(dir, 'in.bin');
    const body = Buffer.from(randomUUID().repeat(1000));
    await writeFile(file, body);
    const sha = createHash('sha256').update(body).digest('hex');
    await store.put('drafts/media/x/in.bin', file, 'application/octet-stream', sha);
    await expect(store.head('drafts/media/x/in.bin')).resolves.toEqual({ sha256: sha, bytes: body.length, contentType: 'application/octet-stream' });
    await store.get('drafts/media/x/in.bin', join(dir, 'out.bin'));
    expect(Buffer.compare(await readFile(join(dir, 'out.bin')), body)).toBe(0);
  });

  it('a missing key and a bad key fail', async () => {
    await expect(store.get('drafts/none', join(dir, 'none'))).rejects.toThrow();
    await expect(store.get('../etc/passwd', join(dir, 'none'))).rejects.toThrow(/key/);
  });

  it('AC: the quote card lands in the bucket under its sha256, with the sha256 kept on the object', async () => {
    const payload = QUOTE_PAYLOAD();
    const out = await renderStillJob(payload, {
      workDir: join(dir, 'work'),
      store,
      renderPng: async (_c, _p, png) => void (await sharp({ create: { width: 1080, height: 1350, channels: 3, background: '#1f2a44' } }).png().toFile(png)),
    });
    expect(out.r2Key).toBe(`drafts/media/${payload.mediaItemId}/${out.sha256}.jpg`);
    await expect(store.head(out.r2Key)).resolves.toEqual({ sha256: out.sha256, bytes: out.bytes, contentType: 'image/jpeg' });
    await store.get(out.r2Key, join(dir, 'card.jpg'));
    expect(createHash('sha256').update(await readFile(join(dir, 'card.jpg'))).digest('hex')).toBe(out.sha256);
  });

  it('reads its config from the R2_* variables', () => {
    expect(r2ConfigFromEnv({ R2_ENDPOINT: 'http://m:9000', R2_BUCKET: 'b', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's' })).toEqual({ endpoint: 'http://m:9000', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's' });
    expect(() => r2ConfigFromEnv({ R2_ENDPOINT: 'http://m:9000' })).toThrow(/R2_BUCKET/);
  });
});
