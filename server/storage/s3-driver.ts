/**
 * S3-compatible storage driver (AWS S3, R2, MinIO) with 300 s presigned URLs.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';
import { getEnv } from '@/server/env';
import { StorageObjectNotFoundError, assertValidStorageKey } from '@/server/storage/keys';
import type { StorageDriver } from '@/server/storage/index';

const DEFAULT_TTL_SECONDS = PLATFORM_LIMITS.SIGNED_URL_TTL_SECONDS;
const MAX_PRESIGN_TTL_SECONDS = 7 * 24 * 60 * 60;

function clampTtl(ttlSeconds: number | undefined): number {
  const ttl = ttlSeconds ?? DEFAULT_TTL_SECONDS;
  if (!Number.isFinite(ttl) || ttl <= 0) return DEFAULT_TTL_SECONDS;
  return Math.min(Math.floor(ttl), MAX_PRESIGN_TTL_SECONDS);
}

function isNotFound(err: unknown): boolean {
  if (err instanceof S3ServiceException) {
    return err.name === 'NoSuchKey' || err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404;
  }
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'NoSuchKey';
}

export function createS3StorageDriver(): StorageDriver {
  const env = getEnv();
  const bucket = env.S3_BUCKET;
  if (!bucket || !env.S3_REGION) throw new Error('S3 storage requires S3_BUCKET and S3_REGION');

  const client = new S3Client({
    region: env.S3_REGION,
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT, forcePathStyle: true } : {}),
    ...(env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
      ? { credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } }
      : {}),
  });

  return {
    driver: 's3',

    async getSignedPutUrl(key, contentType, ttlSeconds = DEFAULT_TTL_SECONDS) {
      assertValidStorageKey(key);
      return getSignedUrl(client, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }), {
        expiresIn: clampTtl(ttlSeconds),
      });
    },

    async getSignedGetUrl(key, ttlSeconds = DEFAULT_TTL_SECONDS) {
      assertValidStorageKey(key);
      return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
        expiresIn: clampTtl(ttlSeconds),
      });
    },

    async getObjectBuffer(key) {
      assertValidStorageKey(key);
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        if (!res.Body) throw new StorageObjectNotFoundError();
        const maxBytes = PLATFORM_LIMITS.MAX_UPLOAD_BYTES;
        if (typeof res.ContentLength === 'number' && res.ContentLength > maxBytes) {
          throw new Error('S3 object exceeds maximum readable size');
        }
        const webStream = res.Body.transformToWebStream();
        const reader = webStream.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error('S3 object exceeds maximum readable size');
          }
          chunks.push(value);
        }
        return Buffer.concat(chunks, total);
      } catch (err) {
        if (isNotFound(err)) throw new StorageObjectNotFoundError();
        throw err;
      }
    },

    async putObjectBuffer(key, buffer, contentType) {
      assertValidStorageKey(key);
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: buffer, ContentType: contentType }));
    },

    async deleteObject(key) {
      assertValidStorageKey(key);
      try {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      } catch (err) {
        if (!isNotFound(err)) throw err;
      }
    },

    async objectExists(key) {
      assertValidStorageKey(key);
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return true;
      } catch (err) {
        if (isNotFound(err)) return false;
        throw err;
      }
    },
  };
}
