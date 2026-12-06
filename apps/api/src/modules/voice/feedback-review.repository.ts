import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { FeedbackReviewRequest } from '@loopedu/shared';
import type { Database } from '../../db/database.js';
import { assessmentResults, feedbackReports, feedbackReviews, speakingAssessments } from '../../db/schema/index.js';
import type { AssessmentRow, ResultRow } from './voice.repository.js';

export interface QueueRow {
  a: AssessmentRow;
  result: ResultRow | null;
  reason: string | null;
}

@Injectable()
export class FeedbackReviewRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /** Learners' reports that no reviewer has looked at yet, oldest first. */
  async openReports(limit: number): Promise<QueueRow[]> {
    return this.db
      .select({ a: speakingAssessments, result: assessmentResults, reason: feedbackReports.reason })
      .from(feedbackReports)
      .innerJoin(speakingAssessments, eq(speakingAssessments.id, feedbackReports.assessmentId))
      .leftJoin(assessmentResults, eq(assessmentResults.assessmentId, speakingAssessments.id))
      .where(isNull(feedbackReports.reviewerId))
      .orderBy(asc(feedbackReports.createdAt))
      .limit(limit);
  }

  /**
   * A stable 5% of completed results (PRD 7.8): the same results every time the list is opened, so two reviewers
   * do not each get a different random slice. Results already reviewed are left out.
   */
  async sample(limit: number): Promise<QueueRow[]> {
    const rows = await this.db
      .select({ a: speakingAssessments, result: assessmentResults })
      .from(speakingAssessments)
      .innerJoin(assessmentResults, eq(assessmentResults.assessmentId, speakingAssessments.id))
      .where(
        and(
          eq(speakingAssessments.status, 'completed'),
          sql`${assessmentResults.flagsJson} ->> 'insufficientContent' = 'false'`,
          sql`not exists (select 1 from ${feedbackReviews} fr where fr.assessment_id = ${speakingAssessments.id})`,
          sql`abs(('x' || substr(md5(${speakingAssessments.id}::text), 1, 8))::bit(32)::int) % 20 = 0`,
        ),
      )
      .orderBy(asc(speakingAssessments.completedAt))
      .limit(limit);
    return rows.map((r) => ({ ...r, reason: null }));
  }

  async findCompleted(id: string): Promise<AssessmentRow | null> {
    const [row] = await this.db.select().from(speakingAssessments).where(and(eq(speakingAssessments.id, id), eq(speakingAssessments.status, 'completed')));
    return row ?? null;
  }

  /** Stores the verdicts and closes the learners' open reports about this result, in one transaction. */
  review(assessmentId: string, reviewerId: string, req: FeedbackReviewRequest): Promise<void> {
    return this.db.transaction(async (tx) => {
      await tx.insert(feedbackReviews).values({ assessmentId, reviewerId, verdicts: req.verdicts, harmful: req.harmful, note: req.note });
      await tx
        .update(feedbackReports)
        .set({ reviewerId, verdict: req.harmful ? 'harmful' : 'reviewed' })
        .where(and(eq(feedbackReports.assessmentId, assessmentId), isNull(feedbackReports.reviewerId)));
    });
  }

  /** The numbers of the beta gate (PRD 7.8), straight from the data. */
  async stats() {
    const run = async (q: ReturnType<typeof sql>) => (await this.db.execute(q)).rows[0] as Record<string, string | number | null>;
    const reviews = await run(sql`
      select count(distinct assessment_id)::int as assessments,
             count(*) filter (where harmful)::int as harmful
      from feedback_reviews`);
    const comments = await run(sql`
      select count(*)::int as total,
             count(*) filter (where v ->> 'verdict' = 'correct_useful')::int as useful
      from feedback_reviews fr, jsonb_array_elements(fr.verdicts) v`);
    const open = await run(sql`select count(distinct assessment_id)::int as n from feedback_reports where reviewer_id is null`);
    const latency = await run(sql`
      select percentile_cont(0.95) within group (order by extract(epoch from completed_at - created_at)) as p95
      from speaking_assessments where status = 'completed'`);
    return {
      reviewedAssessments: Number(reviews.assessments),
      harmful: Number(reviews.harmful),
      comments: Number(comments.total),
      useful: Number(comments.useful),
      openReports: Number(open.n),
      p95: latency.p95 === null ? null : Number(latency.p95),
    };
  }
}
