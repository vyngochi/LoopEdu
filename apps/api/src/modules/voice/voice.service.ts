import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  AUDIO_MIME,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_SECONDS,
  MAX_RUNNING_JOBS,
  MAX_UPLOAD_URLS_PER_HOUR,
  MIN_AUDIO_SECONDS,
  PLAYBACK_URL_TTL_SECONDS,
  UPLOAD_URL_TTL_SECONDS,
  WAV_BYTES_PER_SECOND,
  WAV_HEADER_BYTES,
  localDateIn,
  personalValues,
  wavSeconds,
  type Assessment,
  type AssessmentResult,
  type AzureScores,
  type Comparison,
  type CreateAssessmentRequest,
  type ReportFeedbackRequest,
  type SupportLevel,
  type UploadUrl,
  type UploadUrlRequest,
} from '@loopedu/shared';
import { ApiException } from '../../common/api-exception.js';
import { ObjectStorage } from '../../common/storage/object-storage.js';
import { AiService } from '../ai/ai.service.js';
import { AuthService } from '../auth/auth.service.js';
import { BillingQuotaService } from '../billing-quota/billing-quota.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { JobQueue } from '../jobs/job-queue.js';
import { PracticeService } from '../practice/practice.service.js';
import { PrivacyService } from '../privacy/privacy.service.js';
import { ReviewService } from '../review/review.service.js';
import { VoiceRepository, type AssessmentRow, type AudioAssetRow, type ResultRow } from './voice.repository.js';
import { wavHeaderProblem } from './wav.js';

export const ASSESSMENT_QUEUE = 'assessment.process';
export interface AssessmentJob {
  assessmentId: string;
}

const MIN_BYTES = WAV_HEADER_BYTES + MIN_AUDIO_SECONDS * WAV_BYTES_PER_SECOND;
const MAX_BYTES = Math.min(MAX_AUDIO_BYTES, WAV_HEADER_BYTES + MAX_AUDIO_SECONDS * WAV_BYTES_PER_SECOND);
const HOUR_MS = 3_600_000;

type Target = { questionSetVersionId: string; supportLevel: SupportLevel; practiceSessionId: string | null; reviewTaskId: string | null };

@Injectable()
export class VoiceService {
  private readonly log = new Logger(VoiceService.name);

  constructor(
    private readonly repo: VoiceRepository,
    private readonly storage: ObjectStorage,
    private readonly queue: JobQueue,
    private readonly privacy: PrivacyService,
    private readonly quota: BillingQuotaService,
    private readonly ai: AiService,
    private readonly catalog: CatalogService,
    private readonly practice: PracticeService,
    private readonly reviews: ReviewService,
    private readonly auth: AuthService,
  ) {}

  /** The session or review the recording belongs to, owner only; the support level is what was in force. */
  private async target(userId: string, req: { practiceSessionId?: string; reviewTaskId?: string; supportLevel?: SupportLevel }): Promise<Target> {
    if (req.practiceSessionId) {
      const c = await this.practice.voiceContext(userId, req.practiceSessionId);
      return { ...c, practiceSessionId: req.practiceSessionId, reviewTaskId: null };
    }
    const c = await this.reviews.voiceContext(userId, req.reviewTaskId!);
    // A review picks its level on screen; no level sent means the sample was hidden.
    return { ...c, supportLevel: req.supportLevel ?? 'none', practiceSessionId: null, reviewTaskId: req.reviewTaskId! };
  }

  private async today(userId: string): Promise<string> {
    // shortcut: a learner without a timezone is counted in UTC; onboarding requires one.
    return localDateIn((await this.auth.me(userId)).profile.timezone ?? 'UTC', new Date());
  }

  /**
   * POST /assessments/upload-url (tech 7.2): consent first (AC-VOICE-01), then who owns the session, then what the
   * recording may be, then quota. Nothing is reserved yet; a URL costs the learner nothing.
   */
  async uploadUrl(userId: string, req: UploadUrlRequest): Promise<UploadUrl> {
    await this.privacy.assertCanRecord(userId);
    await this.target(userId, req);
    // Rejected before any credit moves (AC-VOICE-02).
    if (req.mime !== AUDIO_MIME) throw new ApiException('VALIDATION_FAILED', 'Recordings must be WAV audio');
    if (req.sizeBytes > MAX_BYTES) throw new ApiException('VALIDATION_FAILED', `A recording can be at most ${MAX_AUDIO_SECONDS} seconds and 5 MB`);
    if (req.sizeBytes < MIN_BYTES) throw new ApiException('VALIDATION_FAILED', `A recording must be at least ${MIN_AUDIO_SECONDS} seconds`);
    if (!(await this.quota.hasCredit(userId, await this.today(userId)))) throw new ApiException('QUOTA_EXCEEDED', 'No scored attempts left this month');
    await this.ai.assertAvailable();
    if ((await this.repo.countAssetsSince(userId, new Date(Date.now() - HOUR_MS))) >= MAX_UPLOAD_URLS_PER_HOUR) {
      throw new ApiException('QUOTA_EXCEEDED', 'Too many recordings in the last hour. Try again later.');
    }
    const id = randomUUID();
    const key = `audio/${userId}/${id}.wav`;
    const asset = await this.repo.createAsset(id, userId, key, AUDIO_MIME, req.sizeBytes);
    const put = await this.storage.presignPut(key, AUDIO_MIME, req.sizeBytes, UPLOAD_URL_TTL_SECONDS);
    return { audioAssetId: asset.id, uploadUrl: put.url, method: 'PUT', headers: put.headers, expiresInSeconds: UPLOAD_URL_TTL_SECONDS };
  }

  /**
   * POST /assessments (tech 7.2): checks the file that was really uploaded, takes one credit and creates the job
   * in one transaction, then queues it. The same idempotency key returns the same job and one reserve (AC-VOICE-03);
   * twenty parallel requests with one credit left make exactly one job (AC-VOICE-04).
   */
  async create(userId: string, req: CreateAssessmentRequest): Promise<Assessment> {
    const target = await this.target(userId, req);
    const asset = await this.repo.findAsset(userId, req.audioAssetId);
    if (!asset) throw new ApiException('NOT_FOUND', 'Recording not found');
    const replayed = await this.repo.findOwnedByKey(userId, req.idempotencyKey);
    if (replayed) {
      if (replayed.audioAssetId !== asset.id) throw new ApiException('CONFLICT', 'This idempotency key was used for another recording');
      return this.view(userId, replayed.id);
    }
    await this.privacy.assertCanRecord(userId);
    await this.ai.assertAvailable();
    if (await this.repo.assetInUse(asset.id)) throw new ApiException('CONFLICT', 'This recording was already sent for scoring');
    const sizeBytes = await this.verifyUpload(asset);

    const { values, timezone } = await this.learner(userId);
    const spec = await this.catalog.voiceSpec(target.questionSetVersionId, target.supportLevel, values);
    const localDate = localDateIn(timezone, new Date());
    const { row, created } = await this.repo.createJob(
      {
        userId,
        audioAssetId: asset.id,
        sizeBytes,
        durationMs: Math.round(wavSeconds(sizeBytes) * 1000),
        practiceSessionId: target.practiceSessionId,
        reviewTaskId: target.reviewTaskId,
        questionSetVersionId: target.questionSetVersionId,
        mode: spec.mode,
        // Snapshot of exactly what the learner saw; removed with the voice data (AC-VOICE-11).
        referenceText: spec.referenceText,
        idempotencyKey: req.idempotencyKey,
      },
      async (tx, job) => {
        if (!(await this.quota.reserve(tx, userId, localDate, job.id))) throw new ApiException('QUOTA_EXCEEDED', 'No scored attempts left this month');
        // Counted after the reserve took the per-learner lock, so parallel requests cannot all slip under the limit.
        if ((await this.repo.countRunning(tx, userId, job.id)) >= MAX_RUNNING_JOBS) throw new ApiException('QUOTA_EXCEEDED', 'Wait for your other recordings to finish scoring first');
      },
    );
    if (created) await this.enqueue(row.id);
    return this.view(userId, row.id);
  }

  /** What the bucket really holds: the object exists, is small enough, long enough and a 16 kHz mono WAV. */
  private async verifyUpload(asset: AudioAssetRow): Promise<number> {
    const head = await this.storage.head(asset.objectKey);
    if (!head) throw new ApiException('VALIDATION_FAILED', 'The recording was not uploaded');
    const problem =
      head.sizeBytes > MAX_BYTES
        ? `A recording can be at most ${MAX_AUDIO_SECONDS} seconds and 5 MB`
        : head.sizeBytes < MIN_BYTES
          ? `A recording must be at least ${MIN_AUDIO_SECONDS} seconds`
          : wavHeaderProblem(await this.storage.getRange(asset.objectKey, 0, WAV_HEADER_BYTES - 1));
    if (problem) {
      // A bad file is removed at once; no credit was reserved (AC-VOICE-02).
      await this.storage.delete([asset.objectKey]);
      await this.repo.markAssetFailed(asset.id);
      throw new ApiException('VALIDATION_FAILED', problem);
    }
    return head.sizeBytes;
  }

  private async learner(userId: string) {
    const { profile } = await this.auth.me(userId);
    return { timezone: profile.timezone ?? 'UTC', values: personalValues(profile) };
  }

  private async enqueue(assessmentId: string): Promise<void> {
    try {
      await this.queue.send(ASSESSMENT_QUEUE, { assessmentId } satisfies AssessmentJob, assessmentId);
    } catch (e) {
      // The row stays `queued`; the stale sweep sends it again.
      this.log.error(`could not queue assessment ${assessmentId}: ${(e as Error).message}`);
    }
  }

  /** GET /assessments/:id: the owner's job with its result and a 10-minute playback URL (AC-VOICE-08). */
  async view(userId: string, id: string): Promise<Assessment> {
    const found = await this.repo.findOwned(userId, id);
    if (!found) throw new ApiException('NOT_FOUND', 'Assessment not found');
    const { a, result, asset } = found;

    const stored = result ? toResult(result) : null;
    const done = a.status === 'completed';
    const live = asset && !asset.deletedAt && asset.deleteAfter.getTime() > Date.now();
    return {
      id: a.id,
      status: a.status,
      mode: a.mode,
      errorCode: a.errorCode,
      createdAt: a.createdAt.toISOString(),
      completedAt: a.completedAt?.toISOString() ?? null,
      practiceSessionId: a.practiceSessionId,
      reviewTaskId: a.reviewTaskId,
      result: stored,
      // Finished but nothing stored: the learner deleted their voice data.
      dataDeleted: done && !result,
      playbackUrl: done && live ? await this.storage.presignGet(asset.objectKey, PLAYBACK_URL_TTL_SECONDS) : null,
      comparison: done && stored?.scores ? await this.compare(a, stored.scores) : null,
      charged: done && !!stored && !stored.insufficientContent,
      reported: await this.repo.hasReport(a.id, userId),
    };
  }

  /** Only a review is compared, with the last scored attempt of the same version (PRD 7.5). */
  private async compare(a: AssessmentRow, now: AzureScores): Promise<Comparison | null> {
    if (!a.reviewTaskId || !a.questionSetVersionId) return null;
    const prev = await this.repo.previousScored(a.userId, a.questionSetVersionId, a.createdAt, a.id);
    const scores = prev?.scores as { scores?: AzureScores } | null | undefined;
    if (!prev || !prev.completedAt || !scores?.scores) return null;
    const p = scores.scores;
    const d = (x: number, y: number) => Math.round((x - y) * 10) / 10;
    return {
      previousAssessmentId: prev.id,
      previousAt: prev.completedAt.toISOString(),
      previous: p,
      delta: { pronunciation: d(now.pronunciation, p.pronunciation), accuracy: d(now.accuracy, p.accuracy), fluency: d(now.fluency, p.fluency) },
    };
  }

  /** POST /assessments/:id/report: "this feedback is wrong"; goes to the admin review queue. Repeating it is a no-op. */
  async report(userId: string, id: string, req: ReportFeedbackRequest): Promise<{ ok: true }> {
    const found = await this.repo.findOwned(userId, id);
    if (!found) throw new ApiException('NOT_FOUND', 'Assessment not found');
    await this.repo.insertReport(id, userId, req.reason);
    return { ok: true };
  }

  // ---- retention and deletion (PRD 7.7) ----

  /** DELETE /me/voice-data: audio, transcripts and results go now; practice history and review schedules stay (AC-VOICE-10). */
  async deleteVoiceData(userId: string): Promise<{ deletedAudio: number }> {
    const keys = await this.repo.audioKeys(userId);
    // Storage first: if it fails the rows are still there and the learner can try again.
    await this.storage.delete(keys);
    await this.repo.wipeUser(userId);
    return { deletedAudio: keys.length };
  }

  /** Hourly: audio older than 7 days leaves the bucket and the row is marked deleted (AC-VOICE-07). */
  async purgeExpiredAudio(now = new Date(), batch = 500): Promise<number> {
    let total = 0;
    for (;;) {
      const expired = await this.repo.expiredAssets(now, batch);
      if (!expired.length) return total;
      await this.storage.delete(expired.map((e) => e.objectKey));
      await this.repo.markAssetsDeleted(expired.map((e) => e.id), now);
      total += expired.length;
      if (expired.length < batch) return total;
    }
  }

  /** Every minute: jobs nobody is working on go back to the queue (sends are de-duplicated by key). */
  async requeueStale(now = new Date()): Promise<number> {
    const ids = await this.repo.stale(new Date(now.getTime() - 5 * 60_000));
    for (const id of ids) await this.enqueue(id);
    return ids.length;
  }
}

/** Stored JSON → API shape. The stored shape is written only by the runner, so a bad row is a bug, not input. */
export function toResult(r: ResultRow): AssessmentResult {
  const t = (r.transcriptJson ?? {}) as { text?: string; words?: AssessmentResult['words']; missedWords?: string[]; insertedWords?: string[] };
  const az = r.azureScoresJson as { scores?: AzureScores } | null;
  const flags = (r.flagsJson ?? {}) as { insufficientContent?: boolean };
  return {
    insufficientContent: flags.insufficientContent === true,
    transcript: t.text ?? '',
    words: t.words ?? [],
    scores: az?.scores ?? null,
    missedWords: t.missedWords ?? [],
    insertedWords: t.insertedWords ?? [],
    feedback: (r.feedbackJson as AssessmentResult['feedback']) ?? null,
  };
}
