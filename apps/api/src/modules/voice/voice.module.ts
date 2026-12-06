import { Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { StorageModule } from '../../common/storage/object-storage.js';
import { AiModule } from '../ai/ai.module.js';
import { BillingQuotaModule } from '../billing-quota/billing-quota.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { JobQueue } from '../jobs/job-queue.js';
import { PracticeModule } from '../practice/practice.module.js';
import { PrivacyModule } from '../privacy/privacy.module.js';
import { ReviewModule } from '../review/review.module.js';
import { AssessmentRunner } from './assessment-runner.js';
import { FeedbackReviewRepository } from './feedback-review.repository.js';
import { FeedbackReviewService } from './feedback-review.service.js';
import { VoiceController } from './voice.controller.js';
import { VoiceRepository } from './voice.repository.js';
import { ASSESSMENT_QUEUE, VoiceService, type AssessmentJob } from './voice.service.js';
import { VoiceTasks } from './voice.tasks.js';

@Module({
  imports: [StorageModule, JobsModule, AiModule, BillingQuotaModule, CatalogModule, PracticeModule, PrivacyModule, ReviewModule],
  controllers: [VoiceController],
  providers: [VoiceService, VoiceRepository, AssessmentRunner, FeedbackReviewService, FeedbackReviewRepository, VoiceTasks],
  exports: [VoiceService],
})
export class VoiceModule implements OnApplicationBootstrap {
  constructor(
    private readonly queue: JobQueue,
    private readonly runner: AssessmentRunner,
  ) {}

  /** The scoring worker runs inside the API process (no Redis, no separate worker: tech 10). */
  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.queue.work<AssessmentJob>(ASSESSMENT_QUEUE, (job) => this.runner.process(job.assessmentId));
    } catch (e) {
      // The API must still serve text practice when the queue cannot start; recordings stay `queued` and the stale sweep sends them later.
      new Logger(VoiceModule.name).error(`scoring worker did not start: ${(e as Error).message}`);
    }
  }
}
