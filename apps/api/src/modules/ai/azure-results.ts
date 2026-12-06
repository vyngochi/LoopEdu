import { WEAK_WORD_ACCURACY, type AzureScores, type TranscriptWord } from '@loopedu/shared';
import type { SpeechOutput } from './ai.types.js';

// Azure reports times in 100-nanosecond ticks.
const ms = (ticks: number | undefined) => Math.round((ticks ?? 0) / 10_000);

interface AzurePhoneme {
  Phoneme: string;
  PronunciationAssessment?: { AccuracyScore?: number };
}
interface AzureWord {
  Word: string;
  Offset?: number;
  Duration?: number;
  PronunciationAssessment?: { AccuracyScore?: number; ErrorType?: string };
  Phonemes?: AzurePhoneme[];
}
/** One recognised utterance, as the Speech SDK hands it over (detailed output, Pronunciation Assessment on). */
export interface AzureUtterance {
  RecognitionStatus?: string;
  NBest?: {
    Display?: string;
    PronunciationAssessment?: {
      AccuracyScore?: number;
      FluencyScore?: number;
      CompletenessScore?: number;
      PronScore?: number;
      ProsodyScore?: number;
    };
    Words?: AzureWord[];
  }[];
}

const ERROR_TYPES: Record<string, TranscriptWord['errorType']> = {
  none: 'none',
  mispronunciation: 'mispronunciation',
  omission: 'omission',
  insertion: 'insertion',
  unexpectedbreak: 'unexpected_break',
  missingbreak: 'missing_break',
  monotone: 'monotone',
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number) => Math.min(100, Math.max(0, n));

/** Mean of `value` weighted by `weight`; null when nothing carries a value. */
function weighted(items: { value: number | undefined; weight: number }[]): number | null {
  const ok = items.filter((i) => typeof i.value === 'number');
  const total = ok.reduce((s, i) => s + i.weight, 0);
  return total > 0 ? ok.reduce((s, i) => s + (i.value as number) * i.weight, 0) / total : null;
}

/**
 * Joins the utterances of one recording into the app's result. Azure scores each utterance on its own, so the
 * recording's scores are the mean of the utterances weighted by their word count. In read-along mode the
 * completeness is the share of reference words that were not skipped.
 */
export function aggregateAzure(utterances: AzureUtterance[], mode: 'read_along' | 'free'): Omit<SpeechOutput, 'provider' | 'raw'> {
  const best = utterances.filter((u) => u.RecognitionStatus === undefined || u.RecognitionStatus === 'Success').flatMap((u) => u.NBest?.slice(0, 1) ?? []);
  const words: TranscriptWord[] = [];
  for (const b of best) {
    for (const w of b.Words ?? []) {
      const errorType = ERROR_TYPES[(w.PronunciationAssessment?.ErrorType ?? 'None').toLowerCase()] ?? 'none';
      const start = ms(w.Offset);
      words.push({
        text: w.Word,
        // An omitted word was never heard, so it has no accuracy to show.
        accuracy: errorType === 'omission' || w.PronunciationAssessment?.AccuracyScore === undefined ? null : clamp(w.PronunciationAssessment.AccuracyScore),
        errorType,
        startMs: start,
        endMs: start + ms(w.Duration),
        weakPhonemes: (w.Phonemes ?? [])
          .filter((p) => (p.PronunciationAssessment?.AccuracyScore ?? 100) < WEAK_WORD_ACCURACY)
          .map((p) => ({ phoneme: p.Phoneme, accuracy: clamp(p.PronunciationAssessment?.AccuracyScore ?? 0) })),
      });
    }
  }

  const heard = words.filter((w) => w.errorType !== 'omission');
  const weights = best.map((b) => ({ n: Math.max(1, b.Words?.length ?? 1), a: b.PronunciationAssessment }));
  const accuracy =
    weighted(heard.map((w) => ({ value: w.accuracy ?? undefined, weight: 1 }))) ??
    weighted(weights.map((x) => ({ value: x.a?.AccuracyScore, weight: x.n }))) ??
    0;
  const fluency = weighted(weights.map((x) => ({ value: x.a?.FluencyScore, weight: x.n }))) ?? 0;
  const prosody = weighted(weights.map((x) => ({ value: x.a?.ProsodyScore, weight: x.n })));
  const pronunciation = weighted(weights.map((x) => ({ value: x.a?.PronScore, weight: x.n }))) ?? (accuracy + fluency) / 2;

  const reference = words.filter((w) => w.errorType !== 'insertion');
  const completeness = mode === 'read_along' ? (reference.length ? (100 * reference.filter((w) => w.errorType !== 'omission').length) / reference.length : 0) : null;

  const scores: AzureScores = {
    pronunciation: round1(clamp(pronunciation)),
    accuracy: round1(clamp(accuracy)),
    fluency: round1(clamp(fluency)),
    completeness: completeness === null ? null : round1(clamp(completeness)),
    prosody: prosody === null ? null : round1(clamp(prosody)),
  };
  return {
    // What was said: the omitted words were not, and the SDK's display text may differ in punctuation only.
    transcript: heard.map((w) => w.text).join(' '),
    words,
    scores,
    missedWords: mode === 'read_along' ? words.filter((w) => w.errorType === 'omission').map((w) => w.text) : [],
    insertedWords: mode === 'read_along' ? words.filter((w) => w.errorType === 'insertion').map((w) => w.text) : [],
  };
}
