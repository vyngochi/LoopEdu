import { Injectable, Logger } from '@nestjs/common';
import {
  MIN_TRANSCRIPT_WORDS,
  RUBRIC_VERSION,
  personalValues,
  wavSeconds,
} from '@loopedu/shared';
import { ApiException } from '../../common/api-exception.js';
import { ObjectStorage } from '../../common/storage/object-storage.js';
import { AiProviderError } from '../ai/ai.types.js';
import { AiService } from '../ai/ai.service.js';
import { BillingQuotaService } from '../billing-quota/billing-quota.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { JOB_RETRY_LIMIT } from '../jobs/job-queue.js';
import {
  type AssessmentRow,
  type Outcome,
  VoiceRepository,
} from './voice.repository.js';
import { AuthService } from '../auth/auth.service.js';

/** First try plus the retries the queue allows (tech 7.2). */
export const MAX_ATTEMPTS = 1 + JOB_RETRY_LIMIT;
/** A worker silent for this long has lost the job. */
export const STUCK_AFTER_MS = 5 * 60_000;

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * Scores one recording (tech 7.2 steps 4–5). Safe to run more than once for the same job: the claim, the
 * finish and the credit settlement each happen at most once. A retryable error is rethrown so the queue tries
 * again; after the last try the job fails and the credit goes back (AC-VOICE-05).
 */
@Injectable()
export class AssessmentRunner {
  private readonly log = new Logger(AssessmentRunner.name);

  constructor(
    private readonly repo: VoiceRepository,
    private readonly storage: ObjectStorage,
    private readonly ai: AiService,
    private readonly quota: BillingQuotaService,
    private readonly catalog: CatalogService,
    private readonly auth: AuthService,
  ) {}

  async process(assessmentId: string): Promise<void> {
    const job = await this.repo.claim(
      assessmentId,
      new Date(Date.now() - STUCK_AFTER_MS),
    );
    // Done, failed, or being worked on by someone else.
    if (!job) return;
    try {
      await this.score(job);
    } catch (e) {
      await this.handle(job, e);
    }
  }

  private async score(job: AssessmentRow): Promise<void> {
    const asset = await this.repo.audioOf(job);
    if (!asset || asset.deletedAt) {
      await this.fail(job.id, 'AUDIO_MISSING');
      return;
    }
    let audio: Buffer;
    try {
      audio = await this.storage.get(asset.objectKey);
    } catch {
      {
        await this.fail(job.id, 'AUDIO_MISSING');
        return;
      }
    }

    // shortcut: a retry after OpenAI failed runs Azure again (about $0.03); keep the Azure result in assessment_results if that adds up.
    const speech = await this.ai.assessSpeech(
      {
        audio,
        mode: job.mode,
        referenceText: job.referenceText,
        durationSeconds: wavSeconds(audio.length),
      },
      job.id,
    );
    const base = {
      transcriptJson: {
        text: speech.transcript,
        words: speech.words,
        missedWords: speech.missedWords,
        insertedWords: speech.insertedWords,
      },
      azureScoresJson: {
        scores: speech.scores,
        provider: speech.provider,
        utterances: speech.raw,
      },
    };

    // Too little to comment on (tech 7.3): finish early, no feedback call, no charge.
    if (wordCount(speech.transcript) < MIN_TRANSCRIPT_WORDS) {
      await this.complete(
        job.id,
        {
          ...base,
          feedbackJson: null,
          flagsJson: { insufficientContent: true },
        },
        { speech: speech.provider },
        false,
      );
      return;
    }
    // Read-along ends with Azure: OpenAI is never called (AC-VOICE-11, AC-TOEIC-02).
    if (job.mode === 'read_along') {
      await this.complete(
        job.id,
        {
          ...base,
          feedbackJson: null,
          flagsJson: { insufficientContent: false },
        },
        { speech: speech.provider },
        true,
      );
      return;
    }

    const spec = await this.specOf(job);
    const { feedback, model } = await this.ai.writeFeedback(
      {
        track: spec.track,
        prompt: spec.prompt,
        checklist: spec.checklist,
        nodes: spec.nodes,
        transcript: speech.transcript,
        words: speech.words,
        scores: speech.scores,
      },
      job.id,
    );
    await this.complete(
      job.id,
      {
        ...base,
        feedbackJson: feedback,
        flagsJson: { insufficientContent: false },
      },
      { speech: speech.provider, model },
      true,
      RUBRIC_VERSION,
    );
  }

  /** The task as the learner saw it, for the model: the version that was spoken about, support level irrelevant. */
  private async specOf(job: AssessmentRow) {
    const { profile } = await this.auth.me(job.userId);
    return this.catalog.voiceSpec(
      job.questionSetVersionId!,
      'none',
      personalValues(profile),
    );
  }

  private async complete(
    id: string,
    result: Extract<Outcome, { status: 'completed' }>['result'],
    providerVersions: object,
    charge: boolean,
    rubricVersion: string | null = null,
  ): Promise<void> {
    await this.repo.finish(
      id,
      { status: 'completed', result, providerVersions, rubricVersion },
      (tx) => (charge ? this.quota.commit(id, tx) : this.quota.release(id, tx)),
    );
  }

  private async fail(id: string, errorCode: string): Promise<void> {
    await this.repo.finish(id, { status: 'failed', errorCode }, (tx) =>
      this.quota.release(id, tx),
    );
  }

  private async handle(job: AssessmentRow, e: unknown): Promise<void> {
    if (e instanceof ApiException && e.getStatus() === 503) {
      await this.fail(job.id, 'BUDGET_BLOCKED');
      return;
    }
    if (e instanceof AiProviderError) {
      if (e.retryable && job.attempts < MAX_ATTEMPTS) {
        this.log.warn(
          `assessment ${job.id} attempt ${job.attempts} failed (${e.provider}): ${e.message}; will retry`,
        );
        await this.repo.requeue(job.id);
        throw e;
      }
      const code = /timed out/i.test(e.message)
        ? 'TIMEOUT'
        : e.provider === 'azure'
          ? 'SPEECH_FAILED'
          : 'FEEDBACK_FAILED';
      this.log.error(`assessment ${job.id} failed (${code}): ${e.message}`);
      {
        await this.fail(job.id, code);
        return;
      }
    }
    // A bug or a database error: not the learner's fault, so give the credit back and keep the trace.
    this.log.error(
      `assessment ${job.id} crashed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`,
    );
    await this.fail(job.id, 'SPEECH_FAILED');
  }
}
