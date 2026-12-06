import { ObjectStorage, type PresignedPut } from '../storage/object-storage.js';

/** Storage for tests: an in-memory map that behaves like the bucket (HEAD, ranged GET, delete). */
export class MemoryObjectStorage extends ObjectStorage {
  readonly objects = new Map<string, Buffer>();
  readonly presigned: { op: 'put' | 'get'; key: string; ttlSeconds: number; contentLength?: number }[] = [];

  presignPut(key: string, contentType: string, contentLength: number, ttlSeconds: number): Promise<PresignedPut> {
    this.presigned.push({ op: 'put', key, ttlSeconds, contentLength });
    return Promise.resolve({ url: `memory://${key}?put`, headers: { 'content-type': contentType } });
  }

  presignGet(key: string, ttlSeconds: number): Promise<string> {
    this.presigned.push({ op: 'get', key, ttlSeconds });
    return Promise.resolve(`memory://${key}?get`);
  }

  head(key: string) {
    const o = this.objects.get(key);
    return Promise.resolve(o ? { sizeBytes: o.length } : null);
  }

  getRange(key: string, start: number, end: number) {
    return Promise.resolve(this.objects.get(key)!.subarray(start, end + 1));
  }

  get(key: string) {
    const o = this.objects.get(key);
    if (!o) return Promise.reject(new Error('NoSuchKey'));
    return Promise.resolve(o);
  }

  delete(keys: string[]) {
    for (const k of keys) this.objects.delete(k);
    return Promise.resolve();
  }
}
