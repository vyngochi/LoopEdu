import { Module } from '@nestjs/common';
import { ApiException } from '../api-exception.js';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface PresignedPut {
  url: string;
  headers: Record<string, string>;
}

/**
 * Object storage for audio (PRD tech 10.2): a private bucket reached only through the S3 API, so R2, MinIO or
 * S3 all work. The browser talks to it directly through presigned URLs; nothing else is public.
 */
export abstract class ObjectStorage {
  /** PUT URL for exactly `contentLength` bytes of `contentType`; the headers must be sent as they are. */
  abstract presignPut(key: string, contentType: string, contentLength: number, ttlSeconds: number): Promise<PresignedPut>;
  abstract presignGet(key: string, ttlSeconds: number): Promise<string>;
  /** Size of the stored object, or null when it does not exist. */
  abstract head(key: string): Promise<{ sizeBytes: number } | null>;
  /** Bytes `start..end` (inclusive) of an object. */
  abstract getRange(key: string, start: number, end: number): Promise<Buffer>;
  abstract get(key: string): Promise<Buffer>;
  /** Missing keys are not an error. */
  abstract delete(keys: string[]): Promise<void>;
}

const isNotFound = (e: unknown) => {
  const err = e as S3ServiceException;
  return err?.name === 'NotFound' || err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404;
};

export class S3ObjectStorage extends ObjectStorage {
  private readonly s3: S3Client;

  constructor(private readonly bucket: string, client: S3Client) {
    super();
    this.s3 = client;
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): S3ObjectStorage {
    if (!env.S3_BUCKET) throw new Error('S3_BUCKET is not set');
    const client = new S3Client({
      endpoint: env.S3_ENDPOINT || undefined,
      region: env.S3_REGION || 'auto',
      forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
      credentials: env.S3_ACCESS_KEY ? { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY ?? '' } : undefined,
      // Newer SDKs add a CRC32 checksum header to presigned PUTs; a browser upload cannot satisfy it and R2 rejects it.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
    return new S3ObjectStorage(env.S3_BUCKET, client);
  }

  async presignPut(key: string, contentType: string, contentLength: number, ttlSeconds: number): Promise<PresignedPut> {
    const url = await getSignedUrl(
      this.s3,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType, ContentLength: contentLength }),
      { expiresIn: ttlSeconds, signableHeaders: new Set(['content-type', 'content-length']) },
    );
    return { url, headers: { 'content-type': contentType } };
  }

  presignGet(key: string, ttlSeconds: number): Promise<string> {
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: ttlSeconds });
  }

  async head(key: string): Promise<{ sizeBytes: number } | null> {
    try {
      const out = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { sizeBytes: out.ContentLength ?? 0 };
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  }

  async getRange(key: string, start: number, end: number): Promise<Buffer> {
    const out = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: `bytes=${start}-${end}` }));
    return Buffer.from(await out.Body!.transformToByteArray());
  }

  async get(key: string): Promise<Buffer> {
    const out = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await out.Body!.transformToByteArray());
  }

  async delete(keys: string[]): Promise<void> {
    // DeleteObjects takes at most 1000 keys.
    for (let i = 0; i < keys.length; i += 1000) {
      await this.s3.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
        }),
      );
    }
  }
}

/** Used when S3_BUCKET is not set: the API still starts and text practice works; only recording says it is unavailable. */
class UnconfiguredStorage extends ObjectStorage {
  private fail(): never {
    throw new ApiException('AI_UNAVAILABLE', 'Voice recording is not set up on this server');
  }
  presignPut = (): never => this.fail();
  presignGet = (): never => this.fail();
  head = (): never => this.fail();
  getRange = (): never => this.fail();
  get = (): never => this.fail();
  delete = (keys: string[]): Promise<void> => (keys.length ? this.fail() : Promise.resolve());
}

@Module({
  providers: [
    // Read inside the factory: main.ts loads .env before the app is created.
    { provide: ObjectStorage, useFactory: () => (process.env.S3_BUCKET ? S3ObjectStorage.fromEnv() : new UnconfiguredStorage()) },
  ],
  exports: [ObjectStorage],
})
export class StorageModule {}
