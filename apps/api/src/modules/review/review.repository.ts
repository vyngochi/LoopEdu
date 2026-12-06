import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, count, desc, eq, gte, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { REVIEW_OFFSETS_DAYS, type SelfRating, type SupportLevel } from '@loopedu/shared';
import type { Database, Tx } from '../../db/database.js';
import { learningItems, reviewTasks } from '../../db/schema/index.js';

const taskColumns = {
  id: reviewTasks.id,
  kind: reviewTasks.kind,
  milestoneDays: reviewTasks.milestoneDays,
  dueOn: reviewTasks.dueOn,
  completedAt: reviewTasks.completedAt,
  selfRating: reviewTasks.selfRating,
  supportLevel: reviewTasks.supportLevel,
  surveyJson: reviewTasks.surveyJson,
  learningItemId: reviewTasks.learningItemId,
  questionSetVersionId: learningItems.questionSetVersionId,
};

export type ReviewTaskRow = NonNullable<Awaited<ReturnType<ReviewRepository['findOwned']>>>;

@Injectable()
export class ReviewRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /**
   * Creates the learning item and its three scheduled tasks inside the caller's transaction. The unique
   * (user, version) makes this a no-op for any later session of the same version, so an existing schedule is
   * never recalculated or duplicated. Returns whether this call created the schedule.
   */
  async createSchedule(
    tx: Tx,
    item: { userId: string; questionSetVersionId: string; firstSessionId: string; anchorLocalDate: string; anchorTimezone: string },
    dueDates: string[],
  ): Promise<boolean> {
    const [created] = await tx.insert(learningItems).values(item).onConflictDoNothing().returning({ id: learningItems.id });
    if (!created) return false;
    await tx
      .insert(reviewTasks)
      .values(REVIEW_OFFSETS_DAYS.map((milestoneDays, i) => ({ learningItemId: created.id, kind: 'scheduled' as const, milestoneDays, dueOn: dueDates[i] })))
      .onConflictDoNothing();
    return true;
  }

  /** Pending tasks due on or before `today` (overdue ones included), oldest due date first, plus the total. */
  async listDue(userId: string, today: string, limit: number, offset: number) {
    const due = and(eq(learningItems.userId, userId), isNull(reviewTasks.completedAt), lte(reviewTasks.dueOn, today));
    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select({ id: reviewTasks.id, kind: reviewTasks.kind, milestoneDays: reviewTasks.milestoneDays, dueOn: reviewTasks.dueOn, versionId: learningItems.questionSetVersionId })
        .from(reviewTasks)
        .innerJoin(learningItems, eq(learningItems.id, reviewTasks.learningItemId))
        .where(due)
        .orderBy(asc(reviewTasks.dueOn), asc(reviewTasks.id))
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(reviewTasks).innerJoin(learningItems, eq(learningItems.id, reviewTasks.learningItemId)).where(due),
    ]);
    return { rows, total };
  }

  /** Runs `fn` in one transaction, for a service step that must read and write consistently. */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(fn);
  }

  /** Only the owner's task; another learner's id looks like a missing one. */
  async findOwned(userId: string, id: string) {
    const [row] = await this.db
      .select(taskColumns)
      .from(reviewTasks)
      .innerJoin(learningItems, eq(learningItems.id, reviewTasks.learningItemId))
      .where(and(eq(reviewTasks.id, id), eq(learningItems.userId, userId)));
    return row ?? null;
  }

  /**
   * pending → completed in one conditional UPDATE, so repeats and parallel calls transition at most once.
   * `after` runs in the same transaction, only for the call that made the transition (an extra review is
   * scheduled together with the completion that asked for it). Null when the task was already completed.
   */
  complete<T>(id: string, selfRating: SelfRating, supportLevel: SupportLevel, after: (tx: Tx) => Promise<T>): Promise<{ result: T } | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(reviewTasks)
        .set({ completedAt: new Date(), selfRating, supportLevel })
        .where(and(eq(reviewTasks.id, id), isNull(reviewTasks.completedAt)))
        .returning({ id: reviewTasks.id });
      return row ? { result: await after(tx) } : null;
    });
  }

  /** Stores the survey once: only while the task is open and has none. False means it was already answered. */
  async saveSurvey(id: string, survey: unknown): Promise<boolean> {
    const [row] = await this.db
      .update(reviewTasks)
      .set({ surveyJson: survey })
      .where(and(eq(reviewTasks.id, id), isNull(reviewTasks.completedAt), isNull(reviewTasks.surveyJson)))
      .returning({ id: reviewTasks.id });
    return Boolean(row);
  }

  // ---- extra reviews (PRD 6) ----

  /** The learning item of a version this learner studied; the first completion creates it. */
  async findItemId(tx: Tx | Database, userId: string, questionSetVersionId: string): Promise<string | null> {
    const [row] = await tx
      .select({ id: learningItems.id })
      .from(learningItems)
      .where(and(eq(learningItems.userId, userId), eq(learningItems.questionSetVersionId, questionSetVersionId)));
    return row?.id ?? null;
  }

  async hasPendingExtra(tx: Tx | Database, learningItemId: string): Promise<boolean> {
    const [row] = await tx
      .select({ id: reviewTasks.id })
      .from(reviewTasks)
      .where(and(eq(reviewTasks.learningItemId, learningItemId), eq(reviewTasks.kind, 'extra'), isNull(reviewTasks.completedAt)));
    return Boolean(row);
  }

  /** Extra tasks this learner got whose creation falls on a local day in [from, to] (inclusive, YYYY-MM-DD). */
  async countExtraCreated(tx: Tx | Database, userId: string, timezone: string, from: string, to: string): Promise<number> {
    const local = sql`(${reviewTasks.createdAt} at time zone ${timezone})::date`;
    const [{ n }] = await tx
      .select({ n: count() })
      .from(reviewTasks)
      .innerJoin(learningItems, eq(learningItems.id, reviewTasks.learningItemId))
      .where(and(eq(learningItems.userId, userId), eq(reviewTasks.kind, 'extra'), gte(local, from), lte(local, to)));
    return n;
  }

  /** The partial unique index keeps one pending extra per item even when two requests race. */
  async insertExtra(tx: Tx | Database, e: { learningItemId: string; dueOn: string; supportLevel: SupportLevel; sourceRef: string }): Promise<boolean> {
    const [row] = await tx.insert(reviewTasks).values({ ...e, kind: 'extra', createdAt: new Date() }).onConflictDoNothing().returning({ id: reviewTasks.id });
    return Boolean(row);
  }

  // ---- history and streak ----

  /** Finished tasks, newest first, for the history screen. */
  async listCompleted(userId: string, limit: number) {
    return this.db
      .select({
        id: reviewTasks.id,
        milestoneDays: reviewTasks.milestoneDays,
        selfRating: reviewTasks.selfRating,
        supportLevel: reviewTasks.supportLevel,
        completedAt: reviewTasks.completedAt,
        versionId: learningItems.questionSetVersionId,
      })
      .from(reviewTasks)
      .innerJoin(learningItems, eq(learningItems.id, reviewTasks.learningItemId))
      .where(and(eq(learningItems.userId, userId), isNotNull(reviewTasks.completedAt)))
      .orderBy(desc(reviewTasks.completedAt), desc(reviewTasks.id))
      .limit(limit);
  }

  async countCompleted(userId: string): Promise<number> {
    const [{ n }] = await this.db
      .select({ n: count() })
      .from(reviewTasks)
      .innerJoin(learningItems, eq(learningItems.id, reviewTasks.learningItemId))
      .where(and(eq(learningItems.userId, userId), isNotNull(reviewTasks.completedAt)));
    return n;
  }

  /** Distinct learner-local days (YYYY-MM-DD) with a finished review. */
  async completedLocalDates(userId: string, timezone: string): Promise<string[]> {
    const day = sql<string>`to_char(${reviewTasks.completedAt} at time zone ${timezone}, 'YYYY-MM-DD')`;
    const rows = await this.db
      .selectDistinct({ day })
      .from(reviewTasks)
      .innerJoin(learningItems, eq(learningItems.id, reviewTasks.learningItemId))
      .where(and(eq(learningItems.userId, userId), isNotNull(reviewTasks.completedAt)));
    return rows.map((r) => r.day);
  }
}
