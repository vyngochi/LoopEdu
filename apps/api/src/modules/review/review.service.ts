import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  DEFAULT_EXTRA_REVIEWS_PER_WEEK,
  LOW_SELF_SCORE,
  addDays,
  daysBetween,
  defaultReviewLevel,
  localDateIn,
  personalValues,
  reviewDueDates,
  weekBounds,
  type CompleteReviewRequest,
  type Diagram,
  type ExtraReview,
  type HistoryItem,
  type ReviewList,
  type ReviewSession,
  type SelfRating,
  type Survey,
  type SurveyResult,
  type SupportLevel,
} from '@loopedu/shared';
import { ApiException } from '../../common/api-exception.js';
import type { Tx } from '../../db/database.js';
import { AuthService } from '../auth/auth.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { ReviewRepository, type ReviewTaskRow } from './review.repository.js';

/** Extra reviews one learner may get per local week; the module reads it from EXTRA_REVIEW_WEEKLY_LIMIT. */
export const EXTRA_REVIEW_WEEKLY_LIMIT = 'EXTRA_REVIEW_WEEKLY_LIMIT';

/** Survey as stored in review_tasks.survey_json (PRD tech 11.1); the keys tell which kind it is. */
type StoredSurvey = { used_sample: string; fluency: number } | { covered_points: number[]; confidence: number };

const toStored = (s: Survey): StoredSurvey =>
  s.supportLevel === 'diagram'
    ? { used_sample: s.usedSample, fluency: s.fluency }
    : { covered_points: [...new Set(s.coveredPoints)].sort((a, b) => a - b), confidence: s.confidence };

/** The level a stored survey belongs to, or null when the column holds something else. */
const levelOf = (j: unknown): SupportLevel | null =>
  j && typeof j === 'object' ? ('fluency' in j ? 'diagram' : 'confidence' in j ? 'none' : null) : null;

const scoreOf = (j: unknown): number | null =>
  j && typeof j === 'object' ? (('fluency' in j ? j.fluency : 'confidence' in j ? j.confidence : null) as number | null) : null;

// jsonb does not keep key order, so compare with the keys sorted.
const canon = (v: unknown) =>
  JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const sameSurvey = (a: unknown, b: StoredSurvey) => canon(a) === canon(b);

type Learner = { timezone: string; values: ReturnType<typeof personalValues> };

@Injectable()
export class ReviewService {
  constructor(
    private readonly repo: ReviewRepository,
    private readonly catalog: CatalogService,
    private readonly auth: AuthService,
    @Optional() @Inject(EXTRA_REVIEW_WEEKLY_LIMIT) private readonly weeklyLimit: number = DEFAULT_EXTRA_REVIEWS_PER_WEEK,
  ) {}

  /**
   * Called inside the transaction that completes a practice session. The first completion of a version
   * anchors the 3-7-21 schedule on the learner's local date at that moment (AC-REVIEW-01); later sessions of
   * the same version, late reviews and timezone changes never move it (AC-REVIEW-02).
   */
  scheduleFirstCompletion(
    tx: Tx,
    s: { userId: string; questionSetVersionId: string; sessionId: string; timezone: string; completedAt: Date },
  ): Promise<boolean> {
    const anchorLocalDate = localDateIn(s.timezone, s.completedAt);
    return this.repo.createSchedule(
      tx,
      {
        userId: s.userId,
        questionSetVersionId: s.questionSetVersionId,
        firstSessionId: s.sessionId,
        anchorLocalDate,
        anchorTimezone: s.timezone,
      },
      reviewDueDates(anchorLocalDate),
    );
  }

  /** Timezone and personalisation of the learner, read once per request. */
  private async learner(userId: string): Promise<Learner & { today: string }> {
    const { profile } = await this.auth.me(userId);
    // shortcut: a learner who never set a timezone (skipped onboarding) is read in UTC; onboarding requires one.
    const timezone = profile.timezone ?? 'UTC';
    return { timezone, values: personalValues(profile), today: localDateIn(timezone, new Date()) };
  }

  /** Due today or overdue, oldest first; overdue tasks are never hidden (AC-REVIEW-02). */
  async listDue(userId: string, limit: number, offset: number): Promise<ReviewList> {
    const { today } = await this.learner(userId);
    const { rows, total } = await this.repo.listDue(userId, today, limit, offset);
    const items = await Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        kind: r.kind,
        milestoneDays: r.milestoneDays,
        dueOn: r.dueOn,
        daysOverdue: Math.max(0, daysBetween(r.dueOn, today)),
        // Reviews show the version that was studied, not the set's current one (AC-REVIEW-03).
        questionSet: (await this.catalog.playerView(r.versionId, 'none')).questionSet,
      })),
    );
    return { today, total, items };
  }

  /** Plays one task from the studied version at the chosen support level. A task that is not due yet is refused. */
  async getSession(userId: string, id: string, supportLevel: SupportLevel): Promise<ReviewSession> {
    const learner = await this.learner(userId);
    const task = await this.owned(userId, id);
    this.assertDue(task, learner.today);
    return this.view(task, supportLevel, learner);
  }

  /**
   * Stores the survey that follows speaking without the sample, and only then hands the sample back for
   * comparison (AC-REVIEW-04). One survey per task: repeating it returns the same result, a different one is a
   * CONFLICT. A low score schedules an extra review for tomorrow when the week still has room (AC-REVIEW-05).
   */
  async submitSurvey(userId: string, id: string, survey: Survey): Promise<SurveyResult> {
    const learner = await this.learner(userId);
    const task = await this.owned(userId, id);
    this.assertDue(task, learner.today);
    const stored = toStored(survey);
    if (survey.supportLevel === 'none' && stored && 'covered_points' in stored) {
      const size = await this.catalog.checklistSize(task.questionSetVersionId);
      if (stored.covered_points.some((i) => i >= size)) throw new ApiException('VALIDATION_FAILED', 'coveredPoints points past the checklist');
    }
    const saved = await this.repo.saveSurvey(id, stored);
    if (!saved && !sameSurvey((await this.owned(userId, id)).surveyJson, stored)) {
      throw new ApiException('CONFLICT', 'This review already has a survey');
    }
    // An extra task cannot schedule another while it is itself the pending one; its completion decides.
    const low = saved && task.kind !== 'extra' && (scoreOf(stored) ?? 5) <= LOW_SELF_SCORE;
    const extraReview: ExtraReview = low
      ? await this.repo.transaction((tx) => this.requestExtra(tx, { userId, ...learner, task, supportLevel: survey.supportLevel }))
      : this.extraStatus('not_needed');
    return { sampleAnswers: await this.catalog.sampleAnswers(task.questionSetVersionId, learner.values), extraReview };
  }

  /**
   * Completes a due task with the learner's self-rating. Repeating the same request returns the stored
   * result; a different rating, or an already completed task with other values, is a CONFLICT. Speaking
   * without the sample needs the survey first; "Chưa nhớ" or a low survey score schedules an extra review.
   */
  async complete(userId: string, id: string, req: CompleteReviewRequest): Promise<ReviewSession> {
    const learner = await this.learner(userId);
    const task = await this.owned(userId, id);
    if (task.completedAt) return this.replay(task, req, learner);
    this.assertDue(task, learner.today);
    if (req.supportLevel !== 'sample' && levelOf(task.surveyJson) !== req.supportLevel) {
      throw new ApiException('CONFLICT', 'Submit the survey for this support level first');
    }
    const low = levelOf(task.surveyJson) === req.supportLevel && (scoreOf(task.surveyJson) ?? 5) <= LOW_SELF_SCORE;
    const done = await this.repo.complete(id, req.selfRating, req.supportLevel, async (tx): Promise<ExtraReview> =>
      req.selfRating === 'not_yet' || low
        ? await this.requestExtra(tx, { userId, ...learner, task, supportLevel: req.supportLevel })
        : this.extraStatus('not_needed'),
    );
    if (done) return this.view(await this.owned(userId, id), req.supportLevel, learner, done.result);
    // Lost a race with a parallel call: the winner's values decide.
    return this.replay(await this.owned(userId, id), req, learner);
  }

  /**
   * The diagram of a task, only once the learner has spoken: the survey is in, or the task is finished
   * (AC-DIAGRAM-02). The response never carries a recording-based mark yet; B28 adds it.
   */
  async diagram(userId: string, id: string): Promise<Diagram> {
    const learner = await this.learner(userId);
    const task = await this.owned(userId, id);
    if (!task.completedAt && task.surveyJson === null) throw new ApiException('CONFLICT', 'The diagram opens after you finish speaking');
    return this.catalog.diagram(task.questionSetVersionId, learner.values);
  }

  // ---- extra reviews ----

  private extraStatus(status: ExtraReview['status']): ExtraReview {
    return { status, weeklyLimit: this.weeklyLimit };
  }

  /**
   * Schedules one extra review for tomorrow unless the set already has one waiting or the learner used the
   * week's allowance (Monday to Sunday, local). Keeps the support level of the review that asked for it.
   * shortcut: the weekly count and the insert are not serialised per learner, so two parallel requests for
   * different sets can overshoot the limit by one; move the check into a locked statement if that matters.
   */
  async requestExtra(
    tx: Tx,
    r: { userId: string; timezone: string; task: { id: string; learningItemId: string }; supportLevel: SupportLevel },
  ): Promise<ExtraReview> {
    if (await this.repo.hasPendingExtra(tx, r.task.learningItemId)) return this.extraStatus('already_pending');
    const today = localDateIn(r.timezone, new Date());
    const { start, end } = weekBounds(today);
    if ((await this.repo.countExtraCreated(tx, r.userId, r.timezone, start, end)) >= this.weeklyLimit) return this.extraStatus('limit_reached');
    const created = await this.repo.insertExtra(tx, {
      learningItemId: r.task.learningItemId,
      dueOn: addDays(today, 1),
      supportLevel: r.supportLevel,
      sourceRef: r.task.id,
    });
    return this.extraStatus(created ? 'created' : 'already_pending');
  }

  /**
   * Same for a practice session; runs inside the transaction that completed it. `wanted` is whether the rating
   * asks for one ("Chưa nhớ"), so every completion answers with a status.
   */
  async requestExtraForSession(
    tx: Tx,
    r: { userId: string; timezone: string; questionSetVersionId: string; sessionId: string; supportLevel: SupportLevel; wanted: boolean },
  ): Promise<ExtraReview> {
    if (!r.wanted) return this.extraStatus('not_needed');
    const learningItemId = await this.repo.findItemId(tx, r.userId, r.questionSetVersionId);
    if (!learningItemId) return this.extraStatus('not_needed');
    return this.requestExtra(tx, { ...r, task: { id: r.sessionId, learningItemId } });
  }

  // ---- history and streak (read by the practice module's progress) ----

  /** Newest finished reviews, up to `limit`. */
  async completedHistory(userId: string, limit: number): Promise<HistoryItem[]> {
    const rows = await this.repo.listCompleted(userId, limit);
    return Promise.all(
      rows.map(async (r) => ({
        kind: 'review' as const,
        id: r.id,
        completedAt: r.completedAt!.toISOString(),
        selfRating: r.selfRating,
        supportLevel: (r.supportLevel ?? 'none') as SupportLevel,
        milestoneDays: r.milestoneDays,
        questionSet: (await this.catalog.getVersion(r.versionId)).set,
      })),
    );
  }

  completedCount(userId: string): Promise<number> {
    return this.repo.countCompleted(userId);
  }

  completedLocalDates(userId: string, timezone: string): Promise<string[]> {
    return this.repo.completedLocalDates(userId, timezone);
  }

  /** For voice: the version this review is about, for the owner only. */
  async voiceContext(userId: string, id: string): Promise<{ questionSetVersionId: string }> {
    return { questionSetVersionId: (await this.owned(userId, id)).questionSetVersionId };
  }

  private async owned(userId: string, id: string): Promise<ReviewTaskRow> {
    const task = await this.repo.findOwned(userId, id);
    if (!task) throw new ApiException('NOT_FOUND', 'Review task not found');
    return task;
  }

  private assertDue(task: ReviewTaskRow, today: string) {
    if (task.dueOn > today) throw new ApiException('CONFLICT', 'This review is not due yet');
  }

  private replay(task: ReviewTaskRow, req: CompleteReviewRequest, learner: Learner): Promise<ReviewSession> {
    if (task.completedAt && task.selfRating === req.selfRating && task.supportLevel === req.supportLevel) return this.view(task, req.supportLevel, learner);
    throw new ApiException('CONFLICT', 'This review is already completed');
  }

  private async view(task: ReviewTaskRow, supportLevel: SupportLevel, learner: Learner, extraReview: ExtraReview | null = null): Promise<ReviewSession> {
    return {
      id: task.id,
      kind: task.kind,
      milestoneDays: task.milestoneDays,
      dueOn: task.dueOn,
      supportLevel,
      // A finished extra task stores the level it used, which is no longer a default for anything.
      defaultSupportLevel: defaultReviewLevel(task.milestoneDays, task.completedAt ? null : task.supportLevel),
      surveySubmitted: task.surveyJson !== null,
      completedAt: task.completedAt?.toISOString() ?? null,
      selfRating: task.selfRating as SelfRating | null,
      extraReview,
      ...(await this.catalog.playerView(task.questionSetVersionId, supportLevel, learner.values)),
    };
  }
}
