import { Injectable } from '@nestjs/common';
import {
  DASHBOARD_REVIEW_LIMIT,
  RECENT_HISTORY_LIMIT,
  TODAY_SETS_LIMIT,
  computeStreak,
  localDateIn,
  personalValues,
  type CompletePracticeSessionRequest,
  type CreatePracticeSessionRequest,
  type Diagram,
  type ExtraReview,
  type HistoryItem,
  type HistoryList,
  type PracticeSession,
  type Progress,
  type SupportLevel,
} from '@loopedu/shared';
import { ApiException } from '../../common/api-exception.js';
import { AuthService } from '../auth/auth.service.js';
import { BillingQuotaService } from '../billing-quota/billing-quota.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { ReviewService } from '../review/review.service.js';
import { PracticeRepository, type PracticeSessionRow } from './practice.repository.js';

type Learner = { timezone: string; values: ReturnType<typeof personalValues> };

@Injectable()
export class PracticeService {
  constructor(
    private readonly repo: PracticeRepository,
    private readonly catalog: CatalogService,
    private readonly reviews: ReviewService,
    private readonly auth: AuthService,
    private readonly quota: BillingQuotaService,
  ) {}

  /** Timezone and personalisation of the learner, read once per request. */
  private async learner(userId: string): Promise<Learner> {
    const { profile } = await this.auth.me(userId);
    // shortcut: a learner who never set a timezone (skipped onboarding) is scheduled in UTC; onboarding requires one.
    return { timezone: profile.timezone ?? 'UTC', values: personalValues(profile) };
  }

  /** Starts a session pinned to the set's current version (AC-PRACTICE-01: only sets this learner may see). */
  async start(userId: string, req: CreatePracticeSessionRequest): Promise<PracticeSession> {
    const versionId = await this.catalog.resolveStartableVersion(userId, req.questionSetId);
    return this.view(await this.repo.create(userId, versionId, req.supportLevel), await this.learner(userId));
  }

  async get(userId: string, id: string): Promise<PracticeSession> {
    const row = await this.repo.findOwned(userId, id);
    if (!row) throw new ApiException('NOT_FOUND', 'Practice session not found');
    return this.view(row, await this.learner(userId));
  }

  /**
   * Finishes a session with the learner's self-rating (AC-PRACTICE-03) and, for the first completion of that
   * version, schedules the 3-7-21 reviews in the same transaction. "Chưa nhớ" also asks for an extra review
   * (AC-REVIEW-05). Repeating the same request returns the stored result; a different rating, or a session
   * that is not in progress, is a CONFLICT.
   */
  async complete(userId: string, id: string, req: CompletePracticeSessionRequest): Promise<PracticeSession> {
    const learner = await this.learner(userId);
    let extra = null as ExtraReview | null;
    const done = await this.repo.complete(userId, id, req.selfRating, async (tx, s) => {
      await this.reviews.scheduleFirstCompletion(tx, {
        userId,
        questionSetVersionId: s.questionSetVersionId,
        sessionId: s.id,
        timezone: learner.timezone,
        completedAt: s.completedAt ?? new Date(),
      });
      extra = await this.reviews.requestExtraForSession(tx, {
        userId,
        timezone: learner.timezone,
        questionSetVersionId: s.questionSetVersionId,
        sessionId: s.id,
        supportLevel: s.supportLevel,
        wanted: req.selfRating === 'not_yet',
      });
    });
    if (done) return this.view(done, learner, extra);
    const existing = await this.repo.findOwned(userId, id);
    if (!existing) throw new ApiException('NOT_FOUND', 'Practice session not found');
    if (existing.status === 'completed' && existing.selfRating === req.selfRating) return this.view(existing, learner);
    throw new ApiException('CONFLICT', 'This session is already finished');
  }

  /** For voice: the version being practised and the support level it started at, for the owner only. */
  async voiceContext(userId: string, id: string): Promise<{ questionSetVersionId: string; supportLevel: SupportLevel }> {
    const row = await this.repo.findOwned(userId, id);
    if (!row) throw new ApiException('NOT_FOUND', 'Practice session not found');
    return { questionSetVersionId: row.questionSetVersionId, supportLevel: row.supportLevel };
  }

  /** The diagram of a finished session. Before that the learner has not spoken yet (AC-DIAGRAM-02). */
  async diagram(userId: string, id: string): Promise<Diagram> {
    const row = await this.repo.findOwned(userId, id);
    if (!row) throw new ApiException('NOT_FOUND', 'Practice session not found');
    if (row.status !== 'completed') throw new ApiException('CONFLICT', 'The diagram opens after you finish speaking');
    return this.catalog.diagram(row.questionSetVersionId, (await this.learner(userId)).values);
  }

  // ---- dashboard (B11) ----

  /**
   * Home: reviews due (every track, overdue first, so changing track hides nothing: AC-TRACK-01), today's sets
   * of the chosen track, streak, quota left and the latest finished items.
   */
  async progress(userId: string): Promise<Progress> {
    const { profile } = await this.auth.me(userId);
    const timezone = profile.timezone ?? 'UTC';
    const today = localDateIn(timezone, new Date());
    const [due, practiceDays, reviewDays, usage, recent, todaySets] = await Promise.all([
      this.reviews.listDue(userId, DASHBOARD_REVIEW_LIMIT, 0),
      this.repo.completedLocalDates(userId, timezone),
      this.reviews.completedLocalDates(userId, timezone),
      this.quota.usage(userId, today),
      this.history(userId, RECENT_HISTORY_LIMIT, 0),
      this.todaySets(userId, profile.examTrack, profile.level),
    ]);
    return {
      today,
      streak: computeStreak([...practiceDays, ...reviewDays], today),
      usage,
      due: { total: due.total, items: due.items },
      todaySets,
      recent: recent.items,
    };
  }

  /** Sets of the learner's track that they have not finished yet, their level first; later versions count as new. */
  private async todaySets(userId: string, track: Progress['todaySets'][number]['examType'] | null, level: string | null) {
    if (!track) return [];
    const [sets, studied] = await Promise.all([this.catalog.listQuestionSets(userId, { exam: track }), this.repo.studiedVersionIds(userId)]);
    const done = new Set(studied);
    const fresh = sets.filter((s) => !done.has(s.versionId));
    // Array.sort is stable, so the catalog order (by topic) is kept inside each group.
    return fresh.sort((a, b) => Number(b.difficulty === level) - Number(a.difficulty === level)).slice(0, TODAY_SETS_LIMIT);
  }

  /** Finished practice sessions and reviews together, newest first. */
  async history(userId: string, limit: number, offset: number): Promise<HistoryList> {
    const take = limit + offset;
    const [sessions, reviews, nSessions, nReviews] = await Promise.all([
      this.repo.listCompleted(userId, take),
      this.reviews.completedHistory(userId, take),
      this.repo.countCompleted(userId),
      this.reviews.completedCount(userId),
    ]);
    const practice: HistoryItem[] = await Promise.all(
      sessions.map(async (s) => ({
        kind: 'practice' as const,
        id: s.id,
        completedAt: s.completedAt!.toISOString(),
        selfRating: s.selfRating,
        supportLevel: s.supportLevel,
        milestoneDays: null,
        questionSet: (await this.catalog.getVersion(s.questionSetVersionId)).set,
      })),
    );
    const items = [...practice, ...reviews].sort((a, b) => b.completedAt.localeCompare(a.completedAt) || b.id.localeCompare(a.id));
    return { total: nSessions + nReviews, items: items.slice(offset, offset + limit) };
  }

  private async view(row: PracticeSessionRow, learner: Learner, extraReview: ExtraReview | null = null): Promise<PracticeSession> {
    return {
      id: row.id,
      status: row.status,
      supportLevel: row.supportLevel,
      startedAt: row.startedAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
      selfRating: row.selfRating,
      extraReview,
      ...(await this.catalog.playerView(row.questionSetVersionId, row.supportLevel, learner.values)),
    };
  }
}
