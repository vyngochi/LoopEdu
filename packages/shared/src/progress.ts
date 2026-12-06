import { z } from 'zod';
import { QuestionSetSummarySchema } from './catalog.js';
import { SupportLevelSchema } from './learning.js';
import { PlayerViewSchema, SelfRatingSchema } from './practice.js';
import { ReviewListSchema } from './review.js';

// Dashboard, streak, history and quota (B11): GET /me/progress, GET /me/history, GET /usage.

const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Beta quota: 10 scored attempts per learner per month (PRD 7.6). */
export const MONTHLY_CREDITS = 10;
/** Home shows at most 5 reviews (overdue first), 3 suggested sets and the 5 latest finished items. */
export const DASHBOARD_REVIEW_LIMIT = 5;
export const TODAY_SETS_LIMIT = 3;
export const RECENT_HISTORY_LIMIT = 5;

/** Billing month ('YYYY-MM') of a learner-local date; the quota resets on its first day. */
export const creditPeriod = (localDate: string) => localDate.slice(0, 7);

/** First local day of the month after `localDate`: when the quota resets. */
export function nextPeriodStart(localDate: string): string {
  const y = Number(localDate.slice(0, 4));
  const m = Number(localDate.slice(5, 7));
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

export const StreakSchema = z.object({
  current: z.int().min(0),
  longest: z.int().min(0),
  // False means: study today to keep `current` alive.
  studiedToday: z.boolean(),
});
export type Streak = z.infer<typeof StreakSchema>;

export const UsageSchema = z.object({
  limit: z.int().min(0),
  used: z.int().min(0),
  remaining: z.int().min(0),
  period: z.string().regex(/^\d{4}-\d{2}$/),
  resetsOn: LocalDate,
});
export type Usage = z.infer<typeof UsageSchema>;

export const HistoryItemSchema = z.object({
  kind: z.enum(['practice', 'review']),
  id: z.uuid(),
  completedAt: z.string(),
  selfRating: SelfRatingSchema.nullable(),
  supportLevel: SupportLevelSchema,
  // 3, 7 or 21 for a scheduled review; null for a practice session or an extra review.
  milestoneDays: z.int().nullable(),
  questionSet: PlayerViewSchema.shape.questionSet,
});
export type HistoryItem = z.infer<typeof HistoryItemSchema>;

export const ListHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListHistoryQuery = z.infer<typeof ListHistoryQuerySchema>;

export const HistoryListSchema = z.object({ total: z.int().min(0), items: z.array(HistoryItemSchema) });
export type HistoryList = z.infer<typeof HistoryListSchema>;

export const ProgressSchema = z.object({
  // The learner's local date every figure below is based on.
  today: LocalDate,
  streak: StreakSchema,
  usage: UsageSchema,
  // Reviews of every track, overdue first; changing track never hides a schedule (AC-TRACK-01).
  due: ReviewListSchema.omit({ today: true }),
  // "Bài hôm nay": sets of the chosen track not studied yet, the learner's level first.
  todaySets: z.array(QuestionSetSummarySchema),
  recent: z.array(HistoryItemSchema),
});
export type Progress = z.infer<typeof ProgressSchema>;
