import type { AssessmentMode, AzureScores, ExamTrack, TranscriptWord } from '@loopedu/shared';

/** Everything Azure returns that the app keeps (the audio itself is never stored with it). */
export interface SpeechOutput {
  transcript: string;
  words: TranscriptWord[];
  scores: AzureScores;
  // Read-along: reference words skipped, and words said that are not in the reference.
  missedWords: string[];
  insertedWords: string[];
  // Utterance JSON as Azure sent it, for tracing (tech 7.3).
  raw: unknown;
  provider: string;
}

export interface SpeechInput {
  audio: Buffer;
  mode: AssessmentMode;
  // Read-along only: the text the learner was shown, snapshotted when the job was created.
  referenceText: string | null;
  durationSeconds: number;
}

/** What the model may use to judge content (tech 7.4). Transcript and prompt texts are data, never instructions. */
export interface FeedbackInput {
  track: ExamTrack;
  prompt: string;
  // Cue points of a Part 2 set, or the questions of a Part 1 / TOEIC set: the checklist `cuePointsCovered` follows.
  checklist: string[];
  nodes: { id: string; label: string }[];
  transcript: string;
  words: TranscriptWord[];
  scores: AzureScores;
}

/** The model's answer before the code checks it; evidence has no timestamps yet. */
export interface RawFeedback {
  criteria: { name: string; strength: string; improvements: { issue: string; evidenceQuote: string; suggestion: string }[] }[];
  cuePointsCovered: boolean[];
  nodeCoverage: { nodeId: string; covered: boolean; quote: string | null }[];
  trySaying: string;
}

export interface FeedbackOutput {
  raw: RawFeedback;
  tokensIn: number;
  tokensOut: number;
  model: string;
}

/** A provider failed. `retryable` errors (timeouts, 429, 5xx) are worth another attempt; the others are not. */
export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly provider: 'azure' | 'openai',
    readonly retryable: boolean,
  ) {
    super(message);
  }
}
