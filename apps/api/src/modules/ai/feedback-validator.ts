import {
  BAND_PATTERN,
  FEEDBACK_DISCLAIMER,
  FEEDBACK_MAX_IMPROVEMENTS,
  RUBRICS,
  RUBRIC_VERSION,
  WEAK_WORD_ACCURACY,
  type Feedback,
  type TranscriptWord,
} from '@loopedu/shared';
import type { FeedbackInput, RawFeedback } from './ai.types.js';

export class FeedbackRejected extends Error {}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Finds `quote` in the words of the transcript; returns the time span Azure heard it in, or null if it is not there. */
export function locateQuote(quote: string, words: TranscriptWord[]): { startMs: number; endMs: number } | null {
  const q = norm(quote).split(' ').filter(Boolean);
  if (!q.length) return null;
  const heard = words.filter((w) => w.errorType !== 'omission');
  const tokens = heard.map((w) => norm(w.text));
  for (let i = 0; i + q.length <= tokens.length; i++) {
    if (q.every((t, k) => tokens[i + k] === t)) return { startMs: heard[i].startMs, endMs: heard[i + q.length - 1].endMs };
  }
  return null;
}

const isPronunciation = (name: string) => name.toLowerCase().startsWith('pronunciation');
const hasBand = (...texts: string[]) => texts.some((t) => BAND_PATTERN.test(t));

/**
 * The code-side checks on what the model wrote (tech 7.4, AC-VOICE-06). Rejects (so the caller retries once):
 * a band or score anywhere, missing or extra rubric criteria. Quietly drops, so one bad comment does not cost the
 * learner the whole result: an improvement whose evidence is not in the transcript, and a pronunciation
 * improvement that Azure's phoneme data does not back (the model must not guess pronunciation from text).
 */
export function validateFeedback(raw: RawFeedback, input: FeedbackInput): Feedback {
  const rubric = [...RUBRICS[input.track]] as string[];
  const names = raw.criteria.map((c) => c.name);
  if (names.length !== rubric.length || rubric.some((r) => !names.includes(r))) {
    throw new FeedbackRejected(`criteria must be exactly: ${rubric.join(', ')}`);
  }
  const all = [raw.trySaying, ...raw.criteria.flatMap((c) => [c.strength, ...c.improvements.flatMap((i) => [i.issue, i.suggestion, i.evidenceQuote])]), ...raw.nodeCoverage.map((n) => n.quote ?? '')];
  if (hasBand(...all)) throw new FeedbackRejected('feedback mentions a band or score');

  const weak = new Set(input.words.filter((w) => w.errorType !== 'none' || (w.accuracy ?? 100) < WEAK_WORD_ACCURACY).map((w) => norm(w.text)));
  const criteria = rubric.map((name) => {
    const c = raw.criteria.find((x) => x.name === name)!;
    const improvements = c.improvements
      .map((i) => ({ i, at: locateQuote(i.evidenceQuote, input.words) }))
      .filter(({ i, at }) => at && (!isPronunciation(name) || norm(i.evidenceQuote).split(' ').some((t) => weak.has(t))))
      .slice(0, FEEDBACK_MAX_IMPROVEMENTS)
      .map(({ i, at }) => ({
        issue: i.issue,
        evidence: { quote: i.evidenceQuote, startMs: at!.startMs, endMs: at!.endMs },
        suggestion: i.suggestion,
      }));
    return { name, strength: c.strength, improvements };
  });

  const ids = new Set(input.nodes.map((n) => n.id));
  return {
    rubricVersion: RUBRIC_VERSION,
    disclaimer: FEEDBACK_DISCLAIMER,
    criteria,
    // One flag per checklist item, whatever the model returned.
    cuePointsCovered: input.checklist.map((_, i) => raw.cuePointsCovered[i] ?? false),
    nodeCoverage: raw.nodeCoverage
      .filter((n) => ids.has(n.nodeId))
      // A quote only stays when it really is in the transcript.
      .map((n) => ({ nodeId: n.nodeId, covered: n.covered, quote: n.quote && locateQuote(n.quote, input.words) ? n.quote : null })),
    trySaying: raw.trySaying,
  };
}
