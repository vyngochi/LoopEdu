import { utterance } from '../../../common/testing/voice-fixture.js';
import { aggregateAzure } from '../azure-results.js';

describe('aggregateAzure', () => {
  it('turns an utterance into words with times in ms and scores 0-100', () => {
    const r = aggregateAzure([utterance('I like tea', ['tea'])], 'free');
    expect(r.transcript).toBe('I like tea');
    expect(r.words.map((w) => w.text)).toEqual(['I', 'like', 'tea']);
    expect(r.words[1]).toMatchObject({ startMs: 400, endMs: 750, errorType: 'none' });
    expect(r.words[2]).toMatchObject({ errorType: 'mispronunciation', accuracy: 40, weakPhonemes: [{ phoneme: 'ae', accuracy: 30 }] });
    expect(r.scores.pronunciation).toBe(82);
    expect(r.scores.fluency).toBe(80);
    // Free speech has no reference text, so there is no completeness.
    expect(r.scores.completeness).toBeNull();
    expect(r.missedWords).toEqual([]);
  });

  it('read-along: skipped reference words lower completeness and are listed; extra words are listed', () => {
    const r = aggregateAzure([utterance('we meet at nine today', [], { omit: ['at'], insert: ['um'] })], 'read_along');
    expect(r.missedWords).toEqual(['at']);
    expect(r.insertedWords).toEqual(['um']);
    // 4 of 5 reference words were said.
    expect(r.scores.completeness).toBe(80);
    // An omitted word was not said, so it is not in the transcript.
    expect(r.transcript).toBe('we meet nine today um');
    expect(r.words.find((w) => w.text === 'at')?.accuracy).toBeNull();
  });

  it('weights several utterances by their word count', () => {
    const a = utterance('one two three four', [], { fluency: 100 });
    const b = utterance('five', [], { fluency: 50 });
    // (100*4 + 50*1) / 5 = 90
    expect(aggregateAzure([a, b], 'free').scores.fluency).toBe(90);
  });

  it('ignores utterances Azure could not recognise and copes with nothing at all', () => {
    const empty = aggregateAzure([{ RecognitionStatus: 'NoMatch' }], 'free');
    expect(empty.transcript).toBe('');
    expect(empty.scores.pronunciation).toBe(0);
  });
});
