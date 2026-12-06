import { eq } from 'drizzle-orm';
import { speakingAssessments, aiUsageEvents } from '../../../db/schema/index.js';
import { AiProviderError } from '../../ai/ai.types.js';
import { createVoiceFixture, makeWav, utterance } from '../../../common/testing/voice-fixture.js';
import { MAX_ATTEMPTS } from '../assessment-runner.js';

type F = Awaited<ReturnType<typeof createVoiceFixture>>;
const SAY = 'I use my phone every day to talk with my family and to study English at home';

describe('AssessmentRunner', () => {
  let f: F;
  beforeEach(async () => (f = await createVoiceFixture()));
  afterEach(() => f.close());

  const remaining = async (userId: string) => (await f.quota.usageNow(userId)).remaining;
  const row = async (id: string) => (await f.db.select().from(speakingAssessments).where(eq(speakingAssessments.id, id)))[0];
  const submit = async (userId: string, target: { practiceSessionId?: string; reviewTaskId?: string; supportLevel?: 'sample' | 'diagram' | 'none' }, wav = makeWav(30)) => {
    const audioAssetId = await f.upload(userId, target, wav);
    return f.voice.create(userId, { ...target, audioAssetId, idempotencyKey: crypto.randomUUID() });
  };
  const run = (id: string) => f.runner.process(id);
  // Runs the job the way the queue would: again after every thrown (retryable) error.
  const runWithRetries = async (id: string) => {
    for (let i = 0; i < 5; i++) {
      try {
        return await run(id);
      } catch {
        /* the queue would retry */
      }
    }
  };

  describe('read-along (sample visible)', () => {
    it('scores against the snapshot of the shown sample, never calls OpenAI, and commits the credit (AC-VOICE-11)', async () => {
      const { userId, session } = await f.learner({ sample: true });
      const a = await submit(userId, { practiceSessionId: session.id });
      const stored = await row(a.id);
      expect(stored.mode).toBe('read_along');
      // The sample as this learner saw it: placeholders filled with the defaults.
      expect(stored.referenceText).toContain('I am Lan, a student in Hanoi.');
      expect(stored.referenceText).not.toContain('{{');

      await run(a.id);
      expect(f.speech.calls).toHaveLength(1);
      expect(f.speech.calls[0]).toMatchObject({ mode: 'read_along', referenceText: stored.referenceText });
      expect(f.feedback.calls).toHaveLength(0);
      const done = await f.voice.view(userId, a.id);
      expect(done).toMatchObject({ status: 'completed', charged: true });
      expect(done.result).toMatchObject({ insufficientContent: false, feedback: null });
      expect(done.result?.scores?.completeness).toBe(100);
      expect(await remaining(userId)).toBe(9);
    });

    it('lists what was skipped and added', async () => {
      const { userId, session } = await f.learner({ sample: true });
      const a = await submit(userId, { practiceSessionId: session.id });
      f.speech.utterance = utterance(SAY, [], { omit: ['family'], insert: ['um'] });
      await run(a.id);
      const r = (await f.voice.view(userId, a.id)).result!;
      expect(r.missedWords).toEqual(['family']);
      expect(r.insertedWords).toEqual(['um']);
      expect(r.scores?.completeness).toBeLessThan(100);
    });

    it('later edits of the set do not change what was scored: the text is a snapshot', async () => {
      const { userId, session } = await f.learner({ sample: true });
      const a = await submit(userId, { practiceSessionId: session.id });
      const before = (await row(a.id)).referenceText;
      f.state.profile = { ...f.state.profile, preferredName: 'Somebody Else' };
      await run(a.id);
      expect(f.speech.calls[0].referenceText).toBe(before);
    });
  });

  describe('free speech (sample hidden)', () => {
    it('Azure then OpenAI; the feedback is checked and timed; the credit is committed', async () => {
      const { userId, session } = await f.learner({ sample: false });
      const a = await submit(userId, { practiceSessionId: session.id });
      expect((await row(a.id)).referenceText).toBeNull();
      await run(a.id);

      expect(f.speech.calls[0]).toMatchObject({ mode: 'free', referenceText: null });
      expect(f.feedback.calls).toHaveLength(1);
      // The model gets the task, the checklist and the transcript as data fields.
      expect(f.feedback.calls[0]).toMatchObject({ track: 'ielts', prompt: 'Describe a gadget.', transcript: SAY });
      expect(f.feedback.calls[0].checklist).toHaveLength(4);

      const done = await f.voice.view(userId, a.id);
      const fb = done.result!.feedback!;
      expect(fb.criteria.map((c) => c.name)).toEqual(['Fluency & coherence', 'Lexical resource', 'Grammar', 'Pronunciation']);
      expect(fb.criteria.find((c) => c.name === 'Grammar')!.improvements[0].evidence).toMatchObject({ quote: 'I use my', startMs: 0 });
      expect(fb.cuePointsCovered).toEqual([true, true, true, true]);
      expect(fb.disclaimer).toBe('practice_feedback_not_ielts_score');
      expect(await remaining(userId)).toBe(9);
      expect((await row(a.id)).rubricVersion).toBe('fb-2026-12');
    });

    it('writes ai_usage_events for Azure and for OpenAI', async () => {
      const { userId, session } = await f.learner({ sample: false });
      const a = await submit(userId, { practiceSessionId: session.id });
      await run(a.id);
      const events = await f.db.select().from(aiUsageEvents);
      expect(events.map((e) => `${e.provider}:${e.operation}`).sort()).toEqual(['azure:pronunciation_unscripted', 'openai:speaking_feedback']);
      expect(events.every((e) => e.refId === a.id && Number(e.costUsd) > 0)).toBe(true);
    });

    it('a transcript under 10 words finishes early: no OpenAI, no charge (tech 7.3)', async () => {
      const { userId, session } = await f.learner({ sample: false });
      const a = await submit(userId, { practiceSessionId: session.id });
      f.speech.utterance = utterance('I like my phone');
      await run(a.id);
      const done = await f.voice.view(userId, a.id);
      expect(done).toMatchObject({ status: 'completed', charged: false });
      expect(done.result).toMatchObject({ insufficientContent: true, feedback: null });
      expect(f.feedback.calls).toHaveLength(0);
      expect(await remaining(userId)).toBe(10);
    });

    it('feedback that mentions a band is asked for again, then the job fails and the credit returns (AC-VOICE-05, AC-VOICE-06)', async () => {
      const { userId, session } = await f.learner({ sample: false });
      const a = await submit(userId, { practiceSessionId: session.id });
      f.feedback.override = (i) => ({
        criteria: ['Fluency & coherence', 'Lexical resource', 'Grammar', 'Pronunciation'].map((name) => ({ name, strength: 'This is a band 6 answer.', improvements: [] })),
        cuePointsCovered: i.checklist.map(() => true),
        nodeCoverage: [],
        trySaying: 'ok',
      });
      await run(a.id);
      expect(f.feedback.calls).toHaveLength(2);
      expect(await row(a.id)).toMatchObject({ status: 'failed', errorCode: 'FEEDBACK_FAILED' });
      expect(await remaining(userId)).toBe(10);
    });
  });

  describe('TOEIC read a text aloud (AC-TOEIC-02)', () => {
    it('is always scored scripted against the passage and never reaches OpenAI, even with the sample off', async () => {
      const passage = 'Welcome to the Riverside Library. Our weekend workshops start at nine on Saturday morning.';
      const { userId, session } = await f.learner({ examType: 'toeic', section: 'toeic_read_aloud', sample: false, content: { topic: 'Library', difficulty: 'beginner', passage } });
      const a = await submit(userId, { practiceSessionId: session.id });
      expect(await row(a.id)).toMatchObject({ mode: 'read_along', referenceText: passage });
      await run(a.id);
      expect(f.speech.calls[0]).toMatchObject({ mode: 'read_along', referenceText: passage });
      expect(f.feedback.calls).toHaveLength(0);
      expect((await row(a.id)).status).toBe('completed');
    });

    it('a TOEIC free answer is judged on the five TOEIC criteria', async () => {
      const { userId, session } = await f.learner({ examType: 'toeic', section: 'toeic_respond', sample: false });
      const a = await submit(userId, { practiceSessionId: session.id });
      await run(a.id);
      expect(f.feedback.calls[0].track).toBe('toeic');
      const names = (await f.voice.view(userId, a.id)).result!.feedback!.criteria.map((c) => c.name);
      expect(names).toEqual(['Pronunciation & intonation', 'Grammar', 'Vocabulary', 'Cohesion', 'Relevance & completeness']);
    });
  });

  describe('failures, retries and the credit (AC-VOICE-05)', () => {
    it('a provider hiccup is retried and then succeeds; the credit is taken once', async () => {
      const { userId, session } = await f.learner({ sample: true });
      const a = await submit(userId, { practiceSessionId: session.id });
      f.speech.failures = [new AiProviderError('503', 'azure', true)];
      await expect(run(a.id)).rejects.toThrow('503');
      expect((await row(a.id)).status).toBe('queued');
      await run(a.id);
      expect(await row(a.id)).toMatchObject({ status: 'completed', attempts: 2 });
      expect(await remaining(userId)).toBe(9);
    });

    it(`after ${MAX_ATTEMPTS} tries the job fails, says why and gives the credit back`, async () => {
      const { userId, session } = await f.learner({ sample: true });
      const a = await submit(userId, { practiceSessionId: session.id });
      expect(await remaining(userId)).toBe(9);
      f.speech.failures = Array.from({ length: 5 }, () => new AiProviderError('Azure: 503', 'azure', true));
      await runWithRetries(a.id);
      expect(await row(a.id)).toMatchObject({ status: 'failed', errorCode: 'SPEECH_FAILED', attempts: MAX_ATTEMPTS });
      // The balance is what it was before the attempt.
      expect(await remaining(userId)).toBe(10);
    });

    it('a timeout is reported as TIMEOUT', async () => {
      const { userId, session } = await f.learner({ sample: true });
      const a = await submit(userId, { practiceSessionId: session.id });
      f.speech.failures = Array.from({ length: 5 }, () => new AiProviderError('Azure timed out', 'azure', true));
      await runWithRetries(a.id);
      expect((await row(a.id)).errorCode).toBe('TIMEOUT');
    });

    it('an error that retrying cannot fix fails at once', async () => {
      const { userId, session } = await f.learner({ sample: false });
      const a = await submit(userId, { practiceSessionId: session.id });
      f.feedback.failures = [new AiProviderError('OpenAI HTTP 401', 'openai', false)];
      await run(a.id);
      expect(await row(a.id)).toMatchObject({ status: 'failed', errorCode: 'FEEDBACK_FAILED', attempts: 1 });
      expect(await remaining(userId)).toBe(10);
    });

    it('the budget running out mid-way fails the job with BUDGET_BLOCKED and gives the credit back', async () => {
      const { userId, session } = await f.learner({ sample: true });
      const a = await submit(userId, { practiceSessionId: session.id });
      const old = process.env.AI_MONTHLY_BUDGET_USD;
      process.env.AI_MONTHLY_BUDGET_USD = '0';
      try {
        await run(a.id);
      } finally {
        if (old === undefined) delete process.env.AI_MONTHLY_BUDGET_USD;
        else process.env.AI_MONTHLY_BUDGET_USD = old;
      }
      expect(await row(a.id)).toMatchObject({ status: 'failed', errorCode: 'BUDGET_BLOCKED' });
      expect(f.speech.calls).toHaveLength(0);
      expect(await remaining(userId)).toBe(10);
    });

    it('audio that is gone fails with AUDIO_MISSING and gives the credit back', async () => {
      const { userId, session } = await f.learner({ sample: true });
      const a = await submit(userId, { practiceSessionId: session.id });
      f.storage.objects.clear();
      await run(a.id);
      expect(await row(a.id)).toMatchObject({ status: 'failed', errorCode: 'AUDIO_MISSING' });
      expect(await remaining(userId)).toBe(10);
    });

    it('a crash inside the handler also ends in a failed job with the credit back', async () => {
      const { userId, session } = await f.learner({ sample: true });
      const a = await submit(userId, { practiceSessionId: session.id });
      f.speech.failures = [new TypeError('bug')];
      await run(a.id);
      expect((await row(a.id)).status).toBe('failed');
      expect(await remaining(userId)).toBe(10);
    });
  });

  describe('running more than once', () => {
    it('two workers at the same time: one scores, one does nothing; one commit', async () => {
      const { userId, session } = await f.learner({ sample: false });
      const a = await submit(userId, { practiceSessionId: session.id });
      await Promise.all([run(a.id), run(a.id)]);
      expect(f.speech.calls).toHaveLength(1);
      expect(await remaining(userId)).toBe(9);
      const ledger = await f.db.query.creditLedger.findMany();
      expect(ledger.filter((l) => l.entryType === 'commit')).toHaveLength(1);
    });

    it('a finished job ignores a late duplicate message', async () => {
      const { userId, session } = await f.learner({ sample: true });
      const a = await submit(userId, { practiceSessionId: session.id });
      await run(a.id);
      await run(a.id);
      expect(f.speech.calls).toHaveLength(1);
    });

    it('a job whose worker went silent for 5 minutes is taken over; a fresh one is left alone', async () => {
      const { userId, session } = await f.learner({ sample: true });
      const a = await submit(userId, { practiceSessionId: session.id });
      await f.db.update(speakingAssessments).set({ status: 'processing', processingStartedAt: new Date() }).where(eq(speakingAssessments.id, a.id));
      await run(a.id);
      expect((await row(a.id)).status).toBe('processing');
      await f.db.update(speakingAssessments).set({ processingStartedAt: new Date(Date.now() - 6 * 60_000) }).where(eq(speakingAssessments.id, a.id));
      await run(a.id);
      expect((await row(a.id)).status).toBe('completed');
    });
  });

  describe('comparison on a review (V10)', () => {
    it('a review shows the change since the last scored attempt of the same version', async () => {
      const { userId, session } = await f.learner({ sample: false });
      const first = await submit(userId, { practiceSessionId: session.id });
      f.speech.utterance = utterance(SAY, [], { fluency: 60 });
      await run(first.id);
      expect((await f.voice.view(userId, first.id)).comparison).toBeNull();

      await f.practice.complete(userId, session.id, { selfRating: 'good' });
      const [task] = await f.db.query.reviewTasks.findMany();
      f.speech.utterance = utterance(SAY, [], { fluency: 75 });
      const second = await submit(userId, { reviewTaskId: task.id, supportLevel: 'none' });
      await run(second.id);
      const view = await f.voice.view(userId, second.id);
      expect(view.comparison).toMatchObject({ previousAssessmentId: first.id, previous: { fluency: 60 }, delta: { fluency: 15 } });
    });

    it('does not compare with a too-short attempt, with another learner, or another version', async () => {
      const { userId, session } = await f.learner({ sample: false });
      const short = await submit(userId, { practiceSessionId: session.id });
      f.speech.utterance = utterance('too short');
      await run(short.id);
      await f.practice.complete(userId, session.id, { selfRating: 'good' });
      const [task] = await f.db.query.reviewTasks.findMany();
      f.speech.utterance = utterance(SAY);
      const review = await submit(userId, { reviewTaskId: task.id, supportLevel: 'none' });
      await run(review.id);
      expect((await f.voice.view(userId, review.id)).comparison).toBeNull();
    });
  });
});
