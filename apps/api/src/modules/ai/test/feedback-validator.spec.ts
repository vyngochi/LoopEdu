import { utterance } from '../../../common/testing/voice-fixture.js';
import { RUBRICS, type TranscriptWord } from '@loopedu/shared';
import { aggregateAzure } from '../azure-results.js';
import type { FeedbackInput, RawFeedback } from '../ai.types.js';
import { FeedbackRejected, locateQuote, validateFeedback } from '../feedback-validator.js';

const speech = aggregateAzure([utterance('I started using it three years ago because it helps my study', ['helps'])], 'free');
const input: FeedbackInput = {
  track: 'ielts',
  prompt: 'Describe a gadget.',
  checklist: ['what it is', 'when you started'],
  nodes: [{ id: 'n0', label: 'what it is' }],
  transcript: speech.transcript,
  words: speech.words,
  scores: speech.scores,
};

const raw = (over: (r: RawFeedback) => void = () => {}): RawFeedback => {
  const r: RawFeedback = {
    criteria: RUBRICS.ielts.map((name) => ({ name, strength: 'Good.', improvements: [] })),
    cuePointsCovered: [true, true],
    nodeCoverage: [{ nodeId: 'n0', covered: true, quote: 'started using it' }],
    trySaying: 'I started using it three years ago.',
  };
  over(r);
  return r;
};
const grammar = (r: RawFeedback) => r.criteria.find((c) => c.name === 'Grammar')!;
const pron = (r: RawFeedback) => r.criteria.find((c) => c.name === 'Pronunciation')!;

describe('locateQuote', () => {
  it('finds a phrase ignoring case and punctuation and returns the time Azure heard it', () => {
    expect(locateQuote('Started USING it!', speech.words)).toEqual({ startMs: speech.words[1].startMs, endMs: speech.words[3].endMs });
  });
  it('returns null for words that were not said, and for a skipped reference word', () => {
    expect(locateQuote('bicycle', speech.words)).toBeNull();
    const words: TranscriptWord[] = [{ text: 'at', accuracy: null, errorType: 'omission', startMs: 0, endMs: 0, weakPhonemes: [] }];
    expect(locateQuote('at', words)).toBeNull();
  });
});

describe('validateFeedback (AC-VOICE-06)', () => {
  it('keeps an improvement whose evidence is in the transcript and adds the timestamp', () => {
    const f = validateFeedback(raw((r) => grammar(r).improvements.push({ issue: 'Tense', evidenceQuote: 'three years ago', suggestion: 'Use the past tense.' })), input);
    const imp = f.criteria.find((c) => c.name === 'Grammar')!.improvements;
    expect(imp).toHaveLength(1);
    expect(imp[0].evidence).toMatchObject({ quote: 'three years ago', startMs: speech.words[4].startMs });
    expect(f.disclaimer).toBe('practice_feedback_not_ielts_score');
  });

  it('drops an improvement whose evidence is not in the transcript', () => {
    const f = validateFeedback(raw((r) => grammar(r).improvements.push({ issue: 'x', evidenceQuote: 'I went to the market', suggestion: 'y' })), input);
    expect(f.criteria.find((c) => c.name === 'Grammar')!.improvements).toEqual([]);
  });

  it('keeps at most two improvements per criterion', () => {
    const f = validateFeedback(
      raw((r) => grammar(r).improvements.push(...['started', 'using', 'study'].map((q) => ({ issue: q, evidenceQuote: q, suggestion: 's' })))),
      input,
    );
    expect(f.criteria.find((c) => c.name === 'Grammar')!.improvements).toHaveLength(2);
  });

  it('pronunciation feedback must rest on a word Azure marked weak', () => {
    const f = validateFeedback(
      raw((r) =>
        pron(r).improvements.push(
          { issue: 'Final consonant', evidenceQuote: 'helps', suggestion: 'Say the s.' },
          { issue: 'Guess from spelling', evidenceQuote: 'because', suggestion: 'Stress it.' },
        ),
      ),
      input,
    );
    expect(f.criteria.find((c) => c.name === 'Pronunciation')!.improvements.map((i) => i.evidence.quote)).toEqual(['helps']);
  });

  it.each(['Your band 6 level is clear', 'a Band: 7 answer', 'bands of 5', 'band score 6.5'])('rejects "%s"', (text) => {
    expect(() => validateFeedback(raw((r) => (grammar(r).strength = text)), input)).toThrow(FeedbackRejected);
    expect(() => validateFeedback(raw((r) => (r.trySaying = text)), input)).toThrow(FeedbackRejected);
  });

  it('does not mistake ordinary words for a band', () => {
    expect(() => validateFeedback(raw((r) => (grammar(r).strength = 'You played in a band and rubber bands are fun.')), input)).not.toThrow();
  });

  it('rejects the wrong set of criteria', () => {
    expect(() => validateFeedback(raw((r) => r.criteria.pop()), input)).toThrow(FeedbackRejected);
    expect(() => validateFeedback(raw((r) => (r.criteria[0].name = 'Charisma')), input)).toThrow(FeedbackRejected);
  });

  it('returns one coverage flag per checklist item and only known diagram nodes, with quotes that really were said', () => {
    const f = validateFeedback(
      raw((r) => {
        r.cuePointsCovered = [true];
        r.nodeCoverage.push({ nodeId: 'ghost', covered: true, quote: null }, { nodeId: 'n0', covered: true, quote: 'never said' });
      }),
      input,
    );
    expect(f.cuePointsCovered).toEqual([true, false]);
    expect(f.nodeCoverage.map((n) => n.nodeId)).toEqual(['n0', 'n0']);
    expect(f.nodeCoverage[0].quote).toBe('started using it');
    expect(f.nodeCoverage[1].quote).toBeNull();
  });

  it('uses the five TOEIC criteria for a TOEIC answer', () => {
    const toeic = { ...input, track: 'toeic' as const };
    const r = raw((x) => (x.criteria = RUBRICS.toeic.map((name) => ({ name, strength: 'ok', improvements: [] }))));
    expect(validateFeedback(r, toeic).criteria.map((c) => c.name)).toEqual([...RUBRICS.toeic]);
    expect(() => validateFeedback(raw(), toeic)).toThrow(FeedbackRejected);
  });
});
