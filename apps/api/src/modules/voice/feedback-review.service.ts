import { Injectable } from '@nestjs/common';
import {
  QUALITY_GATE,
  type FeedbackReviewItem,
  type FeedbackReviewRequest,
  type ListFeedbackReviewsQuery,
  type QualityStats,
} from '@loopedu/shared';
import { ApiException } from '../../common/api-exception.js';
import { FeedbackReviewRepository } from './feedback-review.repository.js';
import { toResult } from './voice.service.js';

/** Quality review for teachers and admins before and during the beta (PRD 7.8, V11). */
@Injectable()
export class FeedbackReviewService {
  constructor(private readonly repo: FeedbackReviewRepository) {}

  async list(q: ListFeedbackReviewsQuery): Promise<FeedbackReviewItem[]> {
    const rows = q.source === 'reports' ? await this.repo.openReports(q.limit) : await this.repo.sample(q.limit);
    return rows.map((r) => ({
      assessmentId: r.a.id,
      source: q.source === 'reports' ? ('report' as const) : ('sample' as const),
      reason: r.reason,
      mode: r.a.mode,
      createdAt: r.a.createdAt.toISOString(),
      result: r.result ? toResult(r.result) : null,
    }));
  }

  async submit(reviewerId: string, assessmentId: string, req: FeedbackReviewRequest): Promise<{ ok: true }> {
    if (!(await this.repo.findCompleted(assessmentId))) throw new ApiException('NOT_FOUND', 'Assessment not found');
    await this.repo.review(assessmentId, reviewerId, req);
    return { ok: true };
  }

  /** The gate: at least 80% of comments right and useful, no harmful content, p95 latency up to 60 seconds. */
  async stats(): Promise<QualityStats> {
    const s = await this.repo.stats();
    const usefulRate = s.comments > 0 ? s.useful / s.comments : null;
    const passes =
      usefulRate === null || s.p95 === null
        ? null
        : usefulRate >= QUALITY_GATE.minUsefulRate && s.harmful <= QUALITY_GATE.maxHarmful && s.p95 <= QUALITY_GATE.maxP95Seconds;
    return {
      reviewedAssessments: s.reviewedAssessments,
      comments: s.comments,
      usefulRate,
      harmful: s.harmful,
      openReports: s.openReports,
      p95LatencySeconds: s.p95 === null ? null : Math.round(s.p95 * 10) / 10,
      passes,
    };
  }
}
