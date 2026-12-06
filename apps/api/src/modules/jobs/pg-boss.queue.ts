import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import { JOB_EXPIRE_SECONDS, JOB_RETRY_DELAY_SECONDS, JOB_RETRY_LIMIT, JobQueue } from './job-queue.js';

/**
 * pg-boss behind the JobQueue port. The schema is installed by `db:migrate` (the app's DB user cannot change
 * the schema), so this instance starts with `migrate: false`. A queue is created the first time it is used.
 */
export class PgBossQueue extends JobQueue implements OnApplicationShutdown {
  private readonly log = new Logger(PgBossQueue.name);
  private readonly boss: PgBoss;
  private started: Promise<unknown> | null = null;
  private readonly queues = new Set<string>();

  constructor(connectionString: string) {
    super();
    this.boss = new PgBoss({ connectionString, migrate: false, createSchema: false });
    this.boss.on('error', (e) => this.log.error(`pg-boss: ${e.message}`));
  }

  private start() {
    this.started ??= this.boss.start();
    return this.started;
  }

  private async ensureQueue(queue: string) {
    await this.start();
    if (this.queues.has(queue)) return;
    // policy "short": at most one waiting job per key, which is what de-duplicates repeated sends.
    await this.boss.createQueue(queue, {
      policy: 'short',
      retryLimit: JOB_RETRY_LIMIT,
      retryDelay: JOB_RETRY_DELAY_SECONDS,
      retryBackoff: true,
      expireInSeconds: JOB_EXPIRE_SECONDS,
    });
    this.queues.add(queue);
  }

  async send(queue: string, data: object, key?: string): Promise<void> {
    await this.ensureQueue(queue);
    await this.boss.send(queue, data, key ? { singletonKey: key } : undefined);
  }

  async work<T extends object>(queue: string, handler: (data: T) => Promise<void>): Promise<void> {
    await this.ensureQueue(queue);
    // One job at a time per worker keeps the memory of a 2-minute WAV and the provider rate predictable.
    await this.boss.work<T>(queue, async (jobs) => {
      for (const job of jobs) await handler(job.data);
    });
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.started) await this.boss.stop({ graceful: true, timeout: 10_000 });
  }
}
