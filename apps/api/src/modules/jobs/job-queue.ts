/**
 * Background jobs inside the API process (PRD tech 10): pg-boss on Postgres, no Redis, no separate worker.
 * Handlers can run more than once and must be idempotent; they throw to ask for a retry.
 */
export abstract class JobQueue {
  /** Queues a job. `key` keeps one waiting job per key, so a repeated request does not stack up. */
  abstract send(queue: string, data: object, key?: string): Promise<void>;
  /** Registers the handler of a queue (call once at startup). */
  abstract work<T extends object>(queue: string, handler: (data: T) => Promise<void>): Promise<void>;
}

/** Retry at most twice with backoff, and take a job back from a worker that has been silent for 5 minutes (tech 7.2). */
export const JOB_RETRY_LIMIT = 2;
export const JOB_RETRY_DELAY_SECONDS = 5;
export const JOB_EXPIRE_SECONDS = 5 * 60;

/** Runs jobs right away, in the same process; for tests. Errors surface to whoever calls `send`. */
export class InlineJobQueue extends JobQueue {
  private readonly handlers = new Map<string, (data: never) => Promise<void>>();
  readonly sent: { queue: string; data: object; key?: string }[] = [];
  /** When false, jobs are only recorded and `drain()` runs them, so a test controls the timing. */
  autoRun = false;

  async send(queue: string, data: object, key?: string): Promise<void> {
    this.sent.push({ queue, data, key });
    if (this.autoRun) await this.run(queue, data);
  }

  work<T extends object>(queue: string, handler: (data: T) => Promise<void>): Promise<void> {
    this.handlers.set(queue, handler as (data: never) => Promise<void>);
    return Promise.resolve();
  }

  run(queue: string, data: object): Promise<void> {
    const h = this.handlers.get(queue);
    if (!h) throw new Error(`No handler for ${queue}`);
    return h(data as never);
  }
}
