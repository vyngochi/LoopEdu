import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  CreateAssessmentRequestSchema,
  FeedbackReviewRequestSchema,
  IdParamSchema,
  ListFeedbackReviewsQuerySchema,
  ReportFeedbackRequestSchema,
  UploadUrlRequestSchema,
  type Assessment,
  type CreateAssessmentRequest,
  type FeedbackReviewItem,
  type FeedbackReviewRequest,
  type ListFeedbackReviewsQuery,
  type QualityStats,
  type ReportFeedbackRequest,
  type UploadUrl,
  type UploadUrlRequest,
} from '@loopedu/shared';
import { CurrentUser, type AuthUser } from '../../common/current-user.js';
import { Roles } from '../../common/roles.decorator.js';
import { FeedbackReviewService } from './feedback-review.service.js';
import { VoiceService } from './voice.service.js';

const Id = () => Param('id', { schema: IdParamSchema });

@Controller()
export class VoiceController {
  constructor(
    private readonly voice: VoiceService,
    private readonly reviews: FeedbackReviewService,
  ) {}

  @Post('assessments/upload-url')
  @HttpCode(200)
  uploadUrl(@CurrentUser() user: AuthUser, @Body({ schema: UploadUrlRequestSchema }) body: UploadUrlRequest): Promise<UploadUrl> {
    return this.voice.uploadUrl(user.id, body);
  }

  @Post('assessments')
  create(@CurrentUser() user: AuthUser, @Body({ schema: CreateAssessmentRequestSchema }) body: CreateAssessmentRequest): Promise<Assessment> {
    return this.voice.create(user.id, body);
  }

  @Get('assessments/:id')
  get(@CurrentUser() user: AuthUser, @Id() id: string): Promise<Assessment> {
    return this.voice.view(user.id, id);
  }

  @Post('assessments/:id/report')
  @HttpCode(200)
  report(@CurrentUser() user: AuthUser, @Id() id: string, @Body({ schema: ReportFeedbackRequestSchema }) body: ReportFeedbackRequest): Promise<{ ok: true }> {
    return this.voice.report(user.id, id, body);
  }

  @Delete('me/voice-data')
  deleteVoiceData(@CurrentUser() user: AuthUser): Promise<{ deletedAudio: number }> {
    return this.voice.deleteVoiceData(user.id);
  }

  // ---- quality review (V11): editors and admins; teachers hold the editor role ----

  @Roles('editor', 'admin')
  @Get('admin/feedback-reviews')
  listReviews(@Query({ schema: ListFeedbackReviewsQuerySchema }) q: ListFeedbackReviewsQuery): Promise<FeedbackReviewItem[]> {
    return this.reviews.list(q);
  }

  @Roles('editor', 'admin')
  @Get('admin/feedback-reviews/stats')
  stats(): Promise<QualityStats> {
    return this.reviews.stats();
  }

  @Roles('editor', 'admin')
  @Post('admin/feedback-reviews/:id')
  @HttpCode(200)
  review(@CurrentUser() user: AuthUser, @Id() id: string, @Body({ schema: FeedbackReviewRequestSchema }) body: FeedbackReviewRequest): Promise<{ ok: true }> {
    return this.reviews.submit(user.id, id, body);
  }
}
