import { Module } from '@nestjs/common';
import { InlineJobQueue, JobQueue } from './job-queue.js';
import { PgBossQueue } from './pg-boss.queue.js';

@Module({
  providers: [
    {
      provide: JobQueue,
      // Read inside the factory: main.ts loads .env before the app is created.
      // Without a database URL (tests) jobs only run when something calls them.
      useFactory: () => (process.env.DATABASE_URL ? new PgBossQueue(process.env.DATABASE_URL) : new InlineJobQueue()),
    },
  ],
  exports: [JobQueue],
})
export class JobsModule {}
