import { z } from 'zod';
import { SupportLevelSchema } from './learning.js';

// Voice (M3): consent, upload, scoring jobs, results and quality review. PRD 7 and tech 7.2-7.4, 11.2.

// ---- limits (PRD 7.1, 7.6, tech 7.2) ----

export const AUDIO_MIME = 'audio/wav';
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
export const MIN_AUDIO_SECONDS = 5;
export const MAX_AUDIO_SECONDS = 120;
/** WAV PCM 16 kHz mono 16-bit: the format the recorder writes. A canonical header is 44 bytes. */
export const WAV_HEADER_BYTES = 44;
export const WAV_BYTES_PER_SECOND = 16_000 * 2;
export const UPLOAD_URL_TTL_SECONDS = 5 * 60;
export const PLAYBACK_URL_TTL_SECONDS = 10 * 60;
export const AUDIO_RETENTION_DAYS = 7;
export const MAX_RUNNING_JOBS = 3;
export const MAX_UPLOAD_URLS_PER_HOUR = 20;
/** A transcript with fewer words than this finishes early: nothing to give feedback on, no credit (tech 7.3). */
export const MIN_TRANSCRIPT_WORDS = 10;
/** Polling: every 2 seconds, up to 90 (tech 7.2). */
export const POLL_INTERVAL_MS = 2000;
export const POLL_TIMEOUT_MS = 90_000;

/** Duration of a canonical 16 kHz mono 16-bit WAV from its size; the server never trusts the client's number. */
export const wavSeconds = (sizeBytes: number) => Math.max(0, sizeBytes - WAV_HEADER_BYTES) / WAV_BYTES_PER_SECOND;

// ---- consent (PRD 7.7) ----

export const VOICE_CONSENT_TYPE = 'voice';
/** Bump when the privacy policy changes: everyone is asked again before the next recording. */
export const VOICE_POLICY_VERSION = '2026-12-01';
/** Learners of this age (by year) need a guardian's consent flag before their first recording. */
export const GUARDIAN_AGE_MAX = 15;

export const ConsentRequestSchema = z.object({
  action: z.enum(['grant', 'revoke']),
  // What the learner saw; a grant for an old version is refused so a stale tab cannot consent to the wrong text.
  policyVersion: z.string().min(1).max(40),
});
export type ConsentRequest = z.infer<typeof ConsentRequestSchema>;

export const VoiceEligibilitySchema = z.object({
  policyVersion: z.string(),
  consent: z.enum(['granted', 'missing', 'outdated', 'revoked']),
  guardian: z.enum(['not_needed', 'ok', 'missing']),
  canRecord: z.boolean(),
});
export type VoiceEligibility = z.infer<typeof VoiceEligibilitySchema>;

// ---- upload and job creation (tech 7.2) ----

const Target = {
  practiceSessionId: z.uuid().optional(),
  reviewTaskId: z.uuid().optional(),
  // Level the learner started the review at; a practice session already stores its own.
  supportLevel: SupportLevelSchema.optional(),
};
const exactlyOneTarget = (t: { practiceSessionId?: string; reviewTaskId?: string }) => Number(!!t.practiceSessionId) + Number(!!t.reviewTaskId) === 1;
const TARGET_MESSAGE = 'Send exactly one of practiceSessionId or reviewTaskId';

export const UploadUrlRequestSchema = z
  .object({ ...Target, mime: z.string().max(100), sizeBytes: z.int().positive().max(100 * 1024 * 1024) })
  .refine(exactlyOneTarget, TARGET_MESSAGE);
export type UploadUrlRequest = z.infer<typeof UploadUrlRequestSchema>;

export const UploadUrlSchema = z.object({
  audioAssetId: z.uuid(),
  uploadUrl: z.string(),
  method: z.literal('PUT'),
  headers: z.record(z.string(), z.string()),
  expiresInSeconds: z.int().positive(),
});
export type UploadUrl = z.infer<typeof UploadUrlSchema>;

export const CreateAssessmentRequestSchema = z
  .object({ ...Target, audioAssetId: z.uuid(), idempotencyKey: z.string().min(8).max(100) })
  .refine(exactlyOneTarget, TARGET_MESSAGE);
export type CreateAssessmentRequest = z.infer<typeof CreateAssessmentRequestSchema>;

// ---- results (PRD 7.5, tech 11.4) ----

export const ASSESSMENT_MODES = ['read_along', 'free'] as const;
export const AssessmentModeSchema = z.enum(ASSESSMENT_MODES);
export type AssessmentMode = z.infer<typeof AssessmentModeSchema>;

export const ASSESSMENT_STATUSES = ['queued', 'processing', 'completed', 'failed'] as const;
export const AssessmentStatusSchema = z.enum(ASSESSMENT_STATUSES);

/** Why a job failed; the web shows a message per code. */
export const ASSESSMENT_ERROR_CODES = ['SPEECH_FAILED', 'FEEDBACK_FAILED', 'AUDIO_MISSING', 'BUDGET_BLOCKED', 'TIMEOUT'] as const;

export const FEEDBACK_DISCLAIMER = 'practice_feedback_not_ielts_score';
/** Shown on top of every result (PRD 7.5). */
export const FEEDBACK_NOTE_VI = 'Phản hồi luyện tập do AI tạo, không phải điểm IELTS hay TOEIC.';
export const AZURE_SCALE_NOTE_VI = 'Thang Azure 0–100, không quy đổi sang band IELTS hay điểm TOEIC.';

const Score = z.number().min(0).max(100);

export const AzureScoresSchema = z.object({
  pronunciation: Score,
  accuracy: Score,
  fluency: Score,
  // Only when a reference text exists (read-along).
  completeness: Score.nullable(),
  prosody: Score.nullable(),
});
export type AzureScores = z.infer<typeof AzureScoresSchema>;

export const WORD_ERROR_TYPES = ['none', 'mispronunciation', 'omission', 'insertion', 'unexpected_break', 'missing_break', 'monotone'] as const;

export const TranscriptWordSchema = z.object({
  text: z.string(),
  accuracy: Score.nullable(),
  errorType: z.enum(WORD_ERROR_TYPES),
  startMs: z.int().min(0),
  endMs: z.int().min(0),
  // Phonemes below the quality bar; the only source of pronunciation feedback (tech 7.4).
  weakPhonemes: z.array(z.object({ phoneme: z.string(), accuracy: Score })).default([]),
});
export type TranscriptWord = z.infer<typeof TranscriptWordSchema>;

/** A word at or below this accuracy is shown as "not good yet" (PRD 7.5). */
export const WEAK_WORD_ACCURACY = 60;

export const FEEDBACK_MAX_IMPROVEMENTS = 2;
export const EvidenceSchema = z.object({
  // A quote from the transcript, or a word of it, with the time Azure heard it when known.
  quote: z.string().min(1).max(300),
  startMs: z.int().min(0).optional(),
  endMs: z.int().min(0).optional(),
});
export const ImprovementSchema = z.object({
  issue: z.string().min(1).max(200),
  evidence: EvidenceSchema,
  suggestion: z.string().min(1).max(300),
});
export const CriterionSchema = z.object({
  name: z.string().min(1).max(60),
  strength: z.string().min(1).max(300),
  improvements: z.array(ImprovementSchema).max(FEEDBACK_MAX_IMPROVEMENTS),
});

export const FeedbackSchema = z.object({
  rubricVersion: z.string(),
  disclaimer: z.literal(FEEDBACK_DISCLAIMER),
  criteria: z.array(CriterionSchema).min(1).max(6),
  // One flag per cue point (Part 2) or question, in the order of the checklist; empty when the set has none.
  cuePointsCovered: z.array(z.boolean()).max(50),
  nodeCoverage: z.array(z.object({ nodeId: z.string(), covered: z.boolean(), quote: z.string().max(300).nullable() })).max(20),
  trySaying: z.string().min(1).max(600),
});
export type Feedback = z.infer<typeof FeedbackSchema>;

/** Rubric criteria per track (tech 7.4); the model returns exactly these names. */
export const RUBRIC_VERSION = 'fb-2026-12';
export const RUBRICS = {
  ielts: ['Fluency & coherence', 'Lexical resource', 'Grammar', 'Pronunciation'],
  toeic: ['Pronunciation & intonation', 'Grammar', 'Vocabulary', 'Cohesion', 'Relevance & completeness'],
} as const;

/** Feedback never carries a band or an exam score: "band" followed by a number is rejected (tech 7.4). */
export const BAND_PATTERN = /\bbands?\s*(?:score\s*)?(?:of\s*|is\s*|:\s*)?\d/i;

/** What the model must return (before the code adds timestamps and drops what the data does not support). */
export const RawFeedbackSchema = z.object({
  criteria: z.array(
    z.object({
      name: z.string(),
      strength: z.string().min(1),
      improvements: z.array(z.object({ issue: z.string().min(1), evidenceQuote: z.string().min(1), suggestion: z.string().min(1) })),
    }),
  ),
  cuePointsCovered: z.array(z.boolean()),
  nodeCoverage: z.array(z.object({ nodeId: z.string(), covered: z.boolean(), quote: z.string().nullable() })),
  trySaying: z.string().min(1),
});

export const AssessmentResultSchema = z.object({
  // Fewer than MIN_TRANSCRIPT_WORDS: no feedback was written and no credit was used.
  insufficientContent: z.boolean(),
  transcript: z.string(),
  words: z.array(TranscriptWordSchema),
  scores: AzureScoresSchema.nullable(),
  // Read-along: reference words the learner skipped or added.
  missedWords: z.array(z.string()),
  insertedWords: z.array(z.string()),
  feedback: FeedbackSchema.nullable(),
});
export type AssessmentResult = z.infer<typeof AssessmentResultSchema>;

export const ComparisonSchema = z.object({
  previousAssessmentId: z.uuid(),
  previousAt: z.string(),
  previous: AzureScoresSchema,
  // current - previous, per Azure score.
  delta: z.object({ pronunciation: z.number(), accuracy: z.number(), fluency: z.number() }),
});
export type Comparison = z.infer<typeof ComparisonSchema>;

export const AssessmentSchema = z.object({
  id: z.uuid(),
  status: AssessmentStatusSchema,
  mode: AssessmentModeSchema,
  errorCode: z.string().nullable(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
  practiceSessionId: z.uuid().nullable(),
  reviewTaskId: z.uuid().nullable(),
  // Null until the job completes, and after the learner deleted their voice data.
  result: AssessmentResultSchema.nullable(),
  dataDeleted: z.boolean(),
  // Presigned GET, 10 minutes, only for the owner; null once the 7 days are over.
  playbackUrl: z.string().nullable(),
  // Review only: the last scored attempt of the same version.
  comparison: ComparisonSchema.nullable(),
  // True once a credit was committed. A failed or too-short attempt costs nothing.
  charged: z.boolean(),
  reported: z.boolean(),
});
export type Assessment = z.infer<typeof AssessmentSchema>;

export const ReportFeedbackRequestSchema = z.object({ reason: z.string().trim().min(5).max(500) });
export type ReportFeedbackRequest = z.infer<typeof ReportFeedbackRequestSchema>;

// ---- quality review for admins and teachers (PRD 7.8, V11) ----

export const FEEDBACK_VERDICTS = ['correct_useful', 'correct_useless', 'wrong'] as const;
export const FeedbackVerdictSchema = z.enum(FEEDBACK_VERDICTS);
export type FeedbackVerdict = z.infer<typeof FeedbackVerdictSchema>;

export const FeedbackReviewRequestSchema = z.object({
  // One verdict per comment (improvement) in the result.
  verdicts: z.array(z.object({ criterion: z.string().max(60), index: z.int().min(0).max(FEEDBACK_MAX_IMPROVEMENTS), verdict: FeedbackVerdictSchema })).max(30),
  // Harmful content or an implied band/score. The gate allows none (PRD 7.8).
  harmful: z.boolean(),
  note: z.string().trim().max(500).optional(),
});
export type FeedbackReviewRequest = z.infer<typeof FeedbackReviewRequestSchema>;

export const ListFeedbackReviewsQuerySchema = z.object({
  // reports: learners' "wrong feedback" reports not reviewed yet. sample: a random 5% of completed results.
  source: z.enum(['reports', 'sample']).default('reports'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListFeedbackReviewsQuery = z.infer<typeof ListFeedbackReviewsQuerySchema>;

export const FeedbackReviewItemSchema = z.object({
  assessmentId: z.uuid(),
  source: z.enum(['report', 'sample']),
  reason: z.string().nullable(),
  mode: AssessmentModeSchema,
  createdAt: z.string(),
  result: AssessmentResultSchema.nullable(),
});
export type FeedbackReviewItem = z.infer<typeof FeedbackReviewItemSchema>;

/** Beta gate (PRD 7.8): at least 80% useful, no harmful content, p95 latency up to 60 seconds. */
export const QUALITY_GATE = { minUsefulRate: 0.8, maxHarmful: 0, maxP95Seconds: 60 } as const;

export const QualityStatsSchema = z.object({
  reviewedAssessments: z.int().min(0),
  comments: z.int().min(0),
  usefulRate: z.number().min(0).max(1).nullable(),
  harmful: z.int().min(0),
  openReports: z.int().min(0),
  p95LatencySeconds: z.number().nullable(),
  passes: z.boolean().nullable(),
});
export type QualityStats = z.infer<typeof QualityStatsSchema>;

// ---- AI budget (PRD 7.6) ----

export const BudgetStatusSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/),
  spentUsd: z.number(),
  budgetUsd: z.number(),
  // ok below 80%, warn from 80%, blocked from 100%: new scoring jobs are refused, text practice keeps working.
  level: z.enum(['ok', 'warn', 'blocked']),
});
export type BudgetStatus = z.infer<typeof BudgetStatusSchema>;
export const BUDGET_WARN_RATIO = 0.8;
