import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { AssessmentMode } from '@loopedu/shared';
import type { Database, Tx } from '../../db/database.js';
import { assessmentResults, audioAssets, feedbackReports, speakingAssessments } from '../../db/schema/index.js';

export type AssessmentRow = typeof speakingAssessments.$inferSelect;
export type AudioAssetRow = typeof audioAssets.$inferSelect;
export type ResultRow = typeof assessmentResults.$inferSelect;

export interface NewJob {
  userId: string;
  audioAssetId: string;
  sizeBytes: number;
  durationMs: number;
  practiceSessionId: string | null;
  reviewTaskId: string | null;
  questionSetVersionId: string;
  mode: AssessmentMode;
  referenceText: string | null;
  idempotencyKey: string;
}

export type Outcome =
  | { status: 'completed'; result: Pick<ResultRow, 'transcriptJson' | 'azureScoresJson' | 'feedbackJson' | 'flagsJson'>; providerVersions: object; rubricVersion: string | null }
  | { status: 'failed'; errorCode: string };

@Injectable()
export class VoiceRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  // ---- audio assets ----

  async createAsset(id: string, userId: string, objectKey: string, mime: string, sizeBytes: number): Promise<AudioAssetRow> {
    const [row] = await this.db.insert(audioAssets).values({ id, userId, objectKey, mime, sizeBytes }).returning();
    return row;
  }

  async countAssetsSince(userId: string, since: Date): Promise<number> {
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(audioAssets)
      .where(and(eq(audioAssets.userId, userId), sql`${audioAssets.createdAt} >= ${since}`));
    return row.n;
  }

  /** The owner's asset only; another learner's id looks like a missing one (AC-VOICE-08). */
  async findAsset(userId: string, id: string): Promise<AudioAssetRow | null> {
    const [row] = await this.db.select().from(audioAssets).where(and(eq(audioAssets.id, id), eq(audioAssets.userId, userId)));
    return row ?? null;
  }

  async markAssetFailed(id: string): Promise<void> {
    await this.db.update(audioAssets).set({ uploadStatus: 'failed' }).where(eq(audioAssets.id, id));
  }

  async assetInUse(assetId: string): Promise<boolean> {
    const [row] = await this.db.select({ id: speakingAssessments.id }).from(speakingAssessments).where(eq(speakingAssessments.audioAssetId, assetId)).limit(1);
    return !!row;
  }

  // ---- creating a job ----

  /**
   * Inserts the job and runs `onInserted` (reserve the credit, check the running-job limit) in the same
   * transaction: if that throws, the job does not exist. The unique key (user, idempotency key) makes a repeated
   * request return the first job with `created: false` and no second reserve (AC-VOICE-03).
   */
  createJob(v: NewJob, onInserted: (tx: Tx, row: AssessmentRow) => Promise<void>): Promise<{ row: AssessmentRow; created: boolean }> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(speakingAssessments)
        .values({
          userId: v.userId,
          audioAssetId: v.audioAssetId,
          practiceSessionId: v.practiceSessionId,
          reviewTaskId: v.reviewTaskId,
          questionSetVersionId: v.questionSetVersionId,
          mode: v.mode,
          referenceText: v.referenceText,
          idempotencyKey: v.idempotencyKey,
        })
        .onConflictDoNothing({ target: [speakingAssessments.userId, speakingAssessments.idempotencyKey] })
        .returning();
      if (!row) {
        const [existing] = await tx
          .select()
          .from(speakingAssessments)
          .where(and(eq(speakingAssessments.userId, v.userId), eq(speakingAssessments.idempotencyKey, v.idempotencyKey)));
        return { row: existing, created: false };
      }
      await tx.update(audioAssets).set({ uploadStatus: 'uploaded', sizeBytes: v.sizeBytes, durationMs: v.durationMs }).where(eq(audioAssets.id, v.audioAssetId));
      await onInserted(tx, row);
      return { row, created: true };
    });
  }

  /** Jobs of this learner that are waiting or running, not counting `exceptId`. */
  async countRunning(tx: Tx, userId: string, exceptId: string): Promise<number> {
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(speakingAssessments)
      .where(and(eq(speakingAssessments.userId, userId), inArray(speakingAssessments.status, ['queued', 'processing']), ne(speakingAssessments.id, exceptId)));
    return row.n;
  }

  // ---- reading ----

  async findOwned(userId: string, id: string): Promise<{ a: AssessmentRow; result: ResultRow | null; asset: AudioAssetRow | null } | null> {
    const [row] = await this.db
      .select({ a: speakingAssessments, result: assessmentResults, asset: audioAssets })
      .from(speakingAssessments)
      .leftJoin(assessmentResults, eq(assessmentResults.assessmentId, speakingAssessments.id))
      .leftJoin(audioAssets, eq(audioAssets.id, speakingAssessments.audioAssetId))
      .where(and(eq(speakingAssessments.id, id), eq(speakingAssessments.userId, userId)));
    return row ?? null;
  }

  /** The last scored attempt of the same version before this one, for the review comparison (V10). */
  async previousScored(userId: string, versionId: string, before: Date, exceptId: string) {
    const [row] = await this.db
      .select({ id: speakingAssessments.id, completedAt: speakingAssessments.completedAt, scores: assessmentResults.azureScoresJson })
      .from(speakingAssessments)
      .innerJoin(assessmentResults, eq(assessmentResults.assessmentId, speakingAssessments.id))
      .where(
        and(
          eq(speakingAssessments.userId, userId),
          eq(speakingAssessments.questionSetVersionId, versionId),
          eq(speakingAssessments.status, 'completed'),
          ne(speakingAssessments.id, exceptId),
          lt(speakingAssessments.createdAt, before),
          sql`${assessmentResults.flagsJson} ->> 'insufficientContent' = 'false'`,
        ),
      )
      .orderBy(desc(speakingAssessments.completedAt))
      .limit(1);
    return row ?? null;
  }

  async findOwnedByKey(userId: string, key: string): Promise<AssessmentRow | null> {
    const [row] = await this.db
      .select()
      .from(speakingAssessments)
      .where(and(eq(speakingAssessments.userId, userId), eq(speakingAssessments.idempotencyKey, key)));
    return row ?? null;
  }

  async hasReport(assessmentId: string, reporterId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: feedbackReports.id })
      .from(feedbackReports)
      .where(and(eq(feedbackReports.assessmentId, assessmentId), eq(feedbackReports.reporterId, reporterId)));
    return !!row;
  }

  /** One report per learner and result; reporting again changes nothing. */
  async insertReport(assessmentId: string, reporterId: string, reason: string): Promise<void> {
    await this.db.insert(feedbackReports).values({ assessmentId, reporterId, reason }).onConflictDoNothing();
  }

  // ---- the worker ----

  /**
   * Takes a job for processing, once: a queued one, or one whose worker has been silent for 5 minutes. The
   * attempt counter goes up with each claim, so the handler knows when it is on the last try.
   */
  async claim(id: string, staleBefore: Date): Promise<AssessmentRow | null> {
    const [row] = await this.db
      .update(speakingAssessments)
      .set({ status: 'processing', attempts: sql`${speakingAssessments.attempts} + 1`, processingStartedAt: new Date() })
      .where(
        and(
          eq(speakingAssessments.id, id),
          or(eq(speakingAssessments.status, 'queued'), and(eq(speakingAssessments.status, 'processing'), lt(speakingAssessments.processingStartedAt, staleBefore))),
        ),
      )
      .returning();
    return row ?? null;
  }

  async audioOf(assessment: AssessmentRow): Promise<AudioAssetRow | null> {
    if (!assessment.audioAssetId) return null;
    const [row] = await this.db.select().from(audioAssets).where(eq(audioAssets.id, assessment.audioAssetId));
    return row ?? null;
  }

  /** Puts a job back in the queue after a retryable error so the next claim can take it. */
  async requeue(id: string): Promise<void> {
    await this.db.update(speakingAssessments).set({ status: 'queued' }).where(and(eq(speakingAssessments.id, id), eq(speakingAssessments.status, 'processing')));
  }

  /**
   * Ends a job and settles its credit in one transaction: a completed job commits or releases, a failed one
   * releases. Only a job still `processing` can end, so a late duplicate worker changes nothing.
   */
  finish(id: string, outcome: Outcome, settle: (tx: Tx) => Promise<unknown>): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(speakingAssessments)
        .set(
          outcome.status === 'completed'
            ? { status: 'completed', completedAt: new Date(), errorCode: null, providerVersions: outcome.providerVersions, rubricVersion: outcome.rubricVersion }
            : { status: 'failed', completedAt: new Date(), errorCode: outcome.errorCode },
        )
        .where(and(eq(speakingAssessments.id, id), eq(speakingAssessments.status, 'processing')))
        .returning({ id: speakingAssessments.id });
      if (!row) return false;
      if (outcome.status === 'completed') await tx.insert(assessmentResults).values({ assessmentId: id, ...outcome.result }).onConflictDoNothing();
      await settle(tx);
      return true;
    });
  }

  /** Jobs nobody is working on: waiting too long (a lost send) or processing past the 5-minute limit. */
  async stale(before: Date): Promise<string[]> {
    const rows = await this.db
      .select({ id: speakingAssessments.id })
      .from(speakingAssessments)
      .where(
        or(
          and(eq(speakingAssessments.status, 'queued'), lt(speakingAssessments.createdAt, before)),
          and(eq(speakingAssessments.status, 'processing'), lt(speakingAssessments.processingStartedAt, before)),
        ),
      )
      .limit(100);
    return rows.map((r) => r.id);
  }

  // ---- deleting voice data ----

  /** Keys of every stored audio of this learner. */
  async audioKeys(userId: string): Promise<string[]> {
    const rows = await this.db.select({ k: audioAssets.objectKey }).from(audioAssets).where(and(eq(audioAssets.userId, userId), isNull(audioAssets.deletedAt)));
    return rows.map((r) => r.k);
  }

  /**
   * Removes what a learner said and was told: results, the text they were scored against, the audio records.
   * The assessment rows stay (they carry the credit ledger and history); their audio link clears by itself.
   */
  wipeUser(userId: string): Promise<void> {
    return this.db.transaction(async (tx) => {
      const mine = tx.select({ id: speakingAssessments.id }).from(speakingAssessments).where(eq(speakingAssessments.userId, userId));
      await tx.delete(assessmentResults).where(inArray(assessmentResults.assessmentId, mine));
      await tx.update(speakingAssessments).set({ referenceText: null }).where(eq(speakingAssessments.userId, userId));
      await tx.delete(audioAssets).where(eq(audioAssets.userId, userId));
    });
  }

  // ---- retention ----

  async expiredAssets(now: Date, limit: number): Promise<{ id: string; objectKey: string }[]> {
    return this.db
      .select({ id: audioAssets.id, objectKey: audioAssets.objectKey })
      .from(audioAssets)
      .where(and(lt(audioAssets.deleteAfter, now), isNull(audioAssets.deletedAt)))
      .limit(limit);
  }

  async markAssetsDeleted(ids: string[], at: Date): Promise<void> {
    if (ids.length) await this.db.update(audioAssets).set({ deletedAt: at }).where(inArray(audioAssets.id, ids));
  }
}
