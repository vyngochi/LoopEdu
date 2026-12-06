import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { VoiceService } from './voice.service.js';

/**
 * Schedules (tech 10.1). Each run is safe to repeat and to run on two instances at once: deletes are keyed by id
 * and the queue de-duplicates sends. shortcut: no leader lock; add @nestjs/locks if the API ever scales out.
 */
@Injectable()
export class VoiceTasks {
  private readonly log = new Logger(VoiceTasks.name);

  constructor(private readonly voice: VoiceService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async purgeExpiredAudio(): Promise<void> {
    try {
      const n = await this.voice.purgeExpiredAudio();
      if (n) this.log.log(`deleted ${n} expired audio files`);
    } catch (e) {
      this.log.error(`audio cleanup failed: ${(e as Error).message}`);
    }
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async requeueStale(): Promise<void> {
    try {
      const n = await this.voice.requeueStale();
      if (n) this.log.warn(`re-queued ${n} assessments nobody was working on`);
    } catch (e) {
      this.log.error(`stale sweep failed: ${(e as Error).message}`);
    }
  }
}
