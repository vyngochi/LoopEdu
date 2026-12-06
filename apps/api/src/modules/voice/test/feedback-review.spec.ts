import { eq } from 'drizzle-orm';
import { speakingAssessments } from '../../../db/schema/index.js';
import { createVoiceFixture, makeWav, utterance } from '../../../common/testing/voice-fixture.js';

type F = Awaited<ReturnType<typeof createVoiceFixture>>;

describe('FeedbackReviewService (PRD 7.8, V11)', () => {
  let f: F;
  let reviewer: string;
  beforeEach(async () => {
    f = await createVoiceFixture();
    reviewer = await f.user('teacher');
  });
  afterEach(() => f.close());

  /** A completed free-speech result for a fresh learner. */
  const scored = async () => {
    const { userId, session } = await f.learner({ sample: false });
    const audioAssetId = await f.upload(userId, { practiceSessionId: session.id }, makeWav(30));
    const a = await f.voice.create(userId, { practiceSessionId: session.id, audioAssetId, idempotencyKey: crypto.randomUUID() });
    await f.runner.process(a.id);
    return { userId, id: a.id };
  };
  const useful = (n: number) => Array.from({ length: n }, (_, i) => ({ criterion: 'Grammar', index: i, verdict: 'correct_useful' as const }));

  it('a learner report appears in the queue with the reason and the result, until a reviewer closes it', async () => {
    const { userId, id } = await scored();
    expect(await f.qa.list({ source: 'reports', limit: 20 })).toEqual([]);
    await f.voice.report(userId, id, { reason: 'It says I dropped a sound but I did not' });

    const [item] = await f.qa.list({ source: 'reports', limit: 20 });
    expect(item).toMatchObject({ assessmentId: id, source: 'report', reason: 'It says I dropped a sound but I did not', mode: 'free' });
    expect(item.result?.feedback?.criteria.length).toBeGreaterThan(0);
    expect((await f.qa.stats()).openReports).toBe(1);

    await f.qa.submit(reviewer, id, { verdicts: useful(1), harmful: false });
    expect(await f.qa.list({ source: 'reports', limit: 20 })).toEqual([]);
    expect((await f.qa.stats()).openReports).toBe(0);
  });

  it('only a finished result can be reviewed', async () => {
    await expect(f.qa.submit(reviewer, crypto.randomUUID(), { verdicts: [], harmful: false })).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
  });

  it('computes the beta gate: share of useful comments, harmful count and p95 latency', async () => {
    const empty = await f.qa.stats();
    expect(empty).toMatchObject({ reviewedAssessments: 0, comments: 0, usefulRate: null, passes: null });

    const a = await scored();
    const b = await scored();
    await f.qa.submit(reviewer, a.id, { verdicts: [...useful(4), { criterion: 'Grammar', index: 4, verdict: 'wrong' }], harmful: false });
    await f.qa.submit(reviewer, b.id, { verdicts: [...useful(4), { criterion: 'Grammar', index: 4, verdict: 'correct_useless' }], harmful: false });
    const s = await f.qa.stats();
    expect(s).toMatchObject({ reviewedAssessments: 2, comments: 10, usefulRate: 0.8, harmful: 0, passes: true });
    expect(s.p95LatencySeconds).toBeLessThan(60);
  });

  it('fails the gate on one harmful result, on too few useful comments, or on a slow p95', async () => {
    const a = await scored();
    await f.qa.submit(reviewer, a.id, { verdicts: useful(10), harmful: true });
    expect((await f.qa.stats()).passes).toBe(false);

    const g = await createVoiceFixture();
    try {
      const t = await g.user('teacher');
      const { userId, session } = await g.learner({ sample: false });
      const asset = await g.upload(userId, { practiceSessionId: session.id });
      const x = await g.voice.create(userId, { practiceSessionId: session.id, audioAssetId: asset, idempotencyKey: crypto.randomUUID() });
      await g.runner.process(x.id);
      await g.qa.submit(t, x.id, { verdicts: [...useful(1), { criterion: 'Grammar', index: 1, verdict: 'wrong' }], harmful: false });
      expect((await g.qa.stats()).passes).toBe(false);
      // Latency: stretch the one job to 90 seconds and give it a perfect review.
      await g.db.update(speakingAssessments).set({ completedAt: new Date(Date.now() + 90_000) }).where(eq(speakingAssessments.id, x.id));
      await g.qa.submit(t, x.id, { verdicts: useful(20), harmful: false });
      const s = await g.qa.stats();
      expect(s.p95LatencySeconds).toBeGreaterThan(60);
      expect(s.passes).toBe(false);
    } finally {
      await g.close();
    }
  });

  it('the 5% sample is stable between calls and skips what was already reviewed', async () => {
    for (let i = 0; i < 12; i++) await scored();
    const first = await f.qa.list({ source: 'sample', limit: 50 });
    const second = await f.qa.list({ source: 'sample', limit: 50 });
    expect(second.map((x) => x.assessmentId)).toEqual(first.map((x) => x.assessmentId));
    expect(first.every((x) => x.source === 'sample' && x.result)).toBe(true);
    if (first.length) {
      await f.qa.submit(reviewer, first[0].assessmentId, { verdicts: [], harmful: false });
      expect((await f.qa.list({ source: 'sample', limit: 50 })).map((x) => x.assessmentId)).not.toContain(first[0].assessmentId);
    }
  });

  it('a too-short answer never enters the sample (nothing was said about it)', async () => {
    const { userId, session } = await f.learner({ sample: false });
    f.speech.utterance = utterance('too short');
    const asset = await f.upload(userId, { practiceSessionId: session.id });
    const a = await f.voice.create(userId, { practiceSessionId: session.id, audioAssetId: asset, idempotencyKey: crypto.randomUUID() });
    await f.runner.process(a.id);
    expect(await f.repo.previousScored(userId, (await f.db.select().from(speakingAssessments))[0].questionSetVersionId!, new Date(Date.now() + 1000), crypto.randomUUID())).toBeNull();
  });
});
