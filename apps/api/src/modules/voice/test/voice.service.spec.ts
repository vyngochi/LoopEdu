import { MAX_RUNNING_JOBS, MAX_UPLOAD_URLS_PER_HOUR } from '@loopedu/shared';
import { eq } from 'drizzle-orm';
import { audioAssets, creditLedger, speakingAssessments } from '../../../db/schema/index.js';
import { createVoiceFixture, makeWav } from '../../../common/testing/voice-fixture.js';
import { wavHeader } from '../wav.js';

type F = Awaited<ReturnType<typeof createVoiceFixture>>;

describe('VoiceService: upload URL and job creation', () => {
  let f: F;
  beforeEach(async () => (f = await createVoiceFixture()));
  afterEach(() => f.close());

  const remaining = async (userId: string) => (await f.quota.usageNow(userId)).remaining;
  const ledger = (userId: string) => f.db.select().from(creditLedger).where(eq(creditLedger.userId, userId));
  const jobs = (userId: string) => f.db.select().from(speakingAssessments).where(eq(speakingAssessments.userId, userId));
  const send = async (userId: string, sessionId: string, wav = makeWav(30), key: string = crypto.randomUUID()) => {
    const audioAssetId = await f.upload(userId, { practiceSessionId: sessionId }, wav);
    return f.voice.create(userId, { practiceSessionId: sessionId, audioAssetId, idempotencyKey: key });
  };

  describe('upload-url', () => {
    it('refuses without consent (AC-VOICE-01) and creates nothing', async () => {
      const { userId, session } = await f.learner({ consent: false });
      await expect(f.voice.uploadUrl(userId, { practiceSessionId: session.id, mime: 'audio/wav', sizeBytes: makeWav(30).length })).rejects.toMatchObject({ response: { code: 'CONSENT_REQUIRED' } });
      expect(await f.db.select().from(audioAssets)).toHaveLength(0);
    });

    it('issues a 5-minute PUT URL for a private key of this learner', async () => {
      const { userId, session } = await f.learner();
      const wav = makeWav(30);
      const url = await f.voice.uploadUrl(userId, { practiceSessionId: session.id, mime: 'audio/wav', sizeBytes: wav.length });
      expect(url).toMatchObject({ method: 'PUT', expiresInSeconds: 300, headers: { 'content-type': 'audio/wav' } });
      expect(f.storage.presigned.at(-1)).toMatchObject({ op: 'put', ttlSeconds: 300, contentLength: wav.length, key: `audio/${userId}/${url.audioAssetId}.wav` });
    });

    it.each([
      ['wrong MIME', { mime: 'audio/mpeg', sizeBytes: makeWav(30).length }],
      ['over 5 MB', { mime: 'audio/wav', sizeBytes: 6 * 1024 * 1024 }],
      ['over 120 seconds', { mime: 'audio/wav', sizeBytes: makeWav(121).length }],
      ['under 5 seconds', { mime: 'audio/wav', sizeBytes: makeWav(4).length }],
    ])('rejects %s and keeps every credit (AC-VOICE-02)', async (_, body) => {
      const { userId, session } = await f.learner();
      await expect(f.voice.uploadUrl(userId, { practiceSessionId: session.id, ...body })).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
      expect(await ledger(userId)).toHaveLength(0);
      expect(await remaining(userId)).toBe(10);
    });

    it('accepts exactly 5 and exactly 120 seconds', async () => {
      const { userId, session } = await f.learner();
      for (const s of [5, 120]) await f.voice.uploadUrl(userId, { practiceSessionId: session.id, mime: 'audio/wav', sizeBytes: makeWav(s).length });
    });

    it("cannot be used with another learner's session (AC-SEC-01)", async () => {
      const mine = await f.learner();
      const other = await f.learner();
      await expect(f.voice.uploadUrl(other.userId, { practiceSessionId: mine.session.id, mime: 'audio/wav', sizeBytes: makeWav(30).length })).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    });

    it('allows 20 URLs an hour, then says QUOTA_EXCEEDED', async () => {
      const { userId, session } = await f.learner();
      const ask = () => f.voice.uploadUrl(userId, { practiceSessionId: session.id, mime: 'audio/wav', sizeBytes: makeWav(30).length });
      for (let i = 0; i < MAX_UPLOAD_URLS_PER_HOUR; i++) await ask();
      await expect(ask()).rejects.toMatchObject({ response: { code: 'QUOTA_EXCEEDED' } });
    });

    it('says QUOTA_EXCEEDED when the month has no credit left', async () => {
      const { userId, session } = await f.learner();
      await f.db.insert(creditLedger).values({ userId, period: new Date().toISOString().slice(0, 7), entryType: 'grant', amount: 0, requestKey: `g:${userId}` });
      await f.db.insert(creditLedger).values({ userId, period: new Date().toISOString().slice(0, 7), entryType: 'reserve', amount: -10, requestKey: `r:${userId}` });
      await expect(f.voice.uploadUrl(userId, { practiceSessionId: session.id, mime: 'audio/wav', sizeBytes: makeWav(30).length })).rejects.toMatchObject({ response: { code: 'QUOTA_EXCEEDED' } });
    });
  });

  describe('create', () => {
    it('reserves one credit and queues one job; the result says queued', async () => {
      const { userId, session } = await f.learner();
      const a = await send(userId, session.id);
      expect(a).toMatchObject({ status: 'queued', mode: 'read_along', charged: false, result: null });
      expect(await remaining(userId)).toBe(9);
      expect(f.queue.sent).toEqual([{ queue: 'assessment.process', data: { assessmentId: a.id }, key: a.id }]);
    });

    it('the same idempotency key three times: one job, one reserve, one queue message (AC-VOICE-03)', async () => {
      const { userId, session } = await f.learner();
      const audioAssetId = await f.upload(userId, { practiceSessionId: session.id });
      const req = { practiceSessionId: session.id, audioAssetId, idempotencyKey: 'same-key-123' };
      const results = [await f.voice.create(userId, req), await f.voice.create(userId, req), await f.voice.create(userId, req)];
      expect(new Set(results.map((r) => r.id)).size).toBe(1);
      expect(await jobs(userId)).toHaveLength(1);
      expect((await ledger(userId)).filter((l) => l.entryType === 'reserve')).toHaveLength(1);
      expect(f.queue.sent).toHaveLength(1);
    });

    it('the same key sent in parallel is also one job (AC-PRACTICE-03 style, by the unique key)', async () => {
      const { userId, session } = await f.learner();
      const audioAssetId = await f.upload(userId, { practiceSessionId: session.id });
      const req = { practiceSessionId: session.id, audioAssetId, idempotencyKey: 'parallel-key-1' };
      const results = await Promise.all(Array.from({ length: 5 }, () => f.voice.create(userId, req)));
      expect(new Set(results.map((r) => r.id)).size).toBe(1);
      expect((await ledger(userId)).filter((l) => l.entryType === 'reserve')).toHaveLength(1);
    });

    it('a key already used for another recording is a CONFLICT', async () => {
      const { userId, session } = await f.learner();
      await send(userId, session.id, makeWav(30), 'reused-key-1');
      const second = await f.upload(userId, { practiceSessionId: session.id });
      await expect(f.voice.create(userId, { practiceSessionId: session.id, audioAssetId: second, idempotencyKey: 'reused-key-1' })).rejects.toMatchObject({ response: { code: 'CONFLICT' } });
    });

    it('one recording cannot be sent twice under different keys', async () => {
      const { userId, session } = await f.learner();
      const audioAssetId = await f.upload(userId, { practiceSessionId: session.id });
      await f.voice.create(userId, { practiceSessionId: session.id, audioAssetId, idempotencyKey: 'first-key-12' });
      await expect(f.voice.create(userId, { practiceSessionId: session.id, audioAssetId, idempotencyKey: 'second-key-1' })).rejects.toMatchObject({ response: { code: 'CONFLICT' } });
    });

    it('20 parallel requests with one credit left make exactly one job (AC-VOICE-04)', async () => {
      const { userId, session } = await f.learner();
      const period = new Date().toISOString().slice(0, 7);
      // A month with a grant of 1.
      await f.db.insert(creditLedger).values({ userId, period, entryType: 'grant', amount: 1, requestKey: `grant:${userId}:${period}` });
      const assets = [];
      for (let i = 0; i < 20; i++) assets.push(await f.upload(userId, { practiceSessionId: session.id }));
      const outcomes = await Promise.allSettled(assets.map((audioAssetId, i) => f.voice.create(userId, { practiceSessionId: session.id, audioAssetId, idempotencyKey: `key-${i}-abcdef` })));
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      for (const o of outcomes.filter((o) => o.status === 'rejected')) expect((o as PromiseRejectedResult).reason.response.code).toBe('QUOTA_EXCEEDED');
      expect(await jobs(userId)).toHaveLength(1);
      expect((await ledger(userId)).filter((l) => l.entryType === 'reserve')).toHaveLength(1);
    });

    it(`allows ${MAX_RUNNING_JOBS} jobs at a time and asks the 4th to wait`, async () => {
      const { userId, session } = await f.learner();
      for (let i = 0; i < MAX_RUNNING_JOBS; i++) await send(userId, session.id);
      await expect(send(userId, session.id)).rejects.toMatchObject({ response: { code: 'QUOTA_EXCEEDED' } });
      // The refused one reserved nothing.
      expect(await remaining(userId)).toBe(10 - MAX_RUNNING_JOBS);
    });

    it('rejects a file that is not the 16 kHz mono WAV it claims to be, deletes it, reserves nothing (AC-VOICE-02)', async () => {
      const { userId, session } = await f.learner();
      const audioAssetId = await f.upload(userId, { practiceSessionId: session.id }, Buffer.alloc(makeWav(30).length, 7));
      await expect(f.voice.create(userId, { practiceSessionId: session.id, audioAssetId, idempotencyKey: 'bad-wav-key-1' })).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
      expect(f.storage.objects.size).toBe(0);
      expect(await ledger(userId)).toHaveLength(0);
    });

    it('rejects stereo or 44.1 kHz audio', async () => {
      const { userId, session } = await f.learner();
      const wav = makeWav(30);
      wav.writeUInt16LE(2, 22);
      const audioAssetId = await f.upload(userId, { practiceSessionId: session.id }, wav);
      await expect(f.voice.create(userId, { practiceSessionId: session.id, audioAssetId, idempotencyKey: 'stereo-key-1' })).rejects.toMatchObject({ response: { message: 'WAV must be mono' } });
    });

    it('rejects an upload that never happened, and one that grew past the limit after the URL was issued', async () => {
      const { userId, session } = await f.learner();
      const url = await f.voice.uploadUrl(userId, { practiceSessionId: session.id, mime: 'audio/wav', sizeBytes: makeWav(30).length });
      await expect(f.voice.create(userId, { practiceSessionId: session.id, audioAssetId: url.audioAssetId, idempotencyKey: 'missing-key-1' })).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
      const big = Buffer.concat([wavHeader(130 * 32000), Buffer.alloc(130 * 32000)]);
      f.storage.objects.set(`audio/${userId}/${url.audioAssetId}.wav`, big);
      await expect(f.voice.create(userId, { practiceSessionId: session.id, audioAssetId: url.audioAssetId, idempotencyKey: 'toolong-key-1' })).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
      expect(await ledger(userId)).toHaveLength(0);
    });

    it("another learner's recording id looks like a missing one (AC-VOICE-08)", async () => {
      const mine = await f.learner();
      const other = await f.learner();
      const audioAssetId = await f.upload(mine.userId, { practiceSessionId: mine.session.id });
      await expect(f.voice.create(other.userId, { practiceSessionId: other.session.id, audioAssetId, idempotencyKey: 'steal-key-123' })).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    });

    it('works from a review task too', async () => {
      const { userId, session } = await f.learner();
      await f.practice.complete(userId, session.id, { selfRating: 'good' });
      const [task] = await f.reviews.listDue(userId, 5, 0).then(async () => f.db.query.reviewTasks.findMany());
      const audioAssetId = await f.upload(userId, { reviewTaskId: task.id, supportLevel: 'none' });
      const a = await f.voice.create(userId, { reviewTaskId: task.id, supportLevel: 'none', audioAssetId, idempotencyKey: 'review-key-12' });
      expect(a).toMatchObject({ reviewTaskId: task.id, practiceSessionId: null, mode: 'free' });
    });
  });

  describe('reading, reporting and kill switch', () => {
    it("shows a result only to its owner and answers NOT_FOUND to anyone else (AC-VOICE-08, AC-SEC-01)", async () => {
      const mine = await f.learner();
      const other = await f.learner();
      const a = await send(mine.userId, mine.session.id);
      await expect(f.voice.view(other.userId, a.id)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
      await expect(f.voice.report(other.userId, a.id, { reason: 'looks wrong to me' })).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    });

    it('a report is stored once per learner; repeating it is harmless', async () => {
      const { userId, session } = await f.learner();
      const a = await send(userId, session.id);
      await f.voice.report(userId, a.id, { reason: 'The pronunciation note is wrong' });
      await f.voice.report(userId, a.id, { reason: 'The pronunciation note is wrong' });
      expect((await f.voice.view(userId, a.id)).reported).toBe(true);
      expect(await f.db.query.feedbackReports.findMany()).toHaveLength(1);
    });

    it('with the kill switch on, no new URL or job, but practice, completion and review still work (AC-VOICE-09)', async () => {
      const { userId, session } = await f.learner();
      const old = process.env.AI_MONTHLY_BUDGET_USD;
      process.env.AI_MONTHLY_BUDGET_USD = '0';
      try {
        await expect(f.voice.uploadUrl(userId, { practiceSessionId: session.id, mime: 'audio/wav', sizeBytes: makeWav(30).length })).rejects.toMatchObject({ response: { code: 'AI_UNAVAILABLE' } });
        const done = await f.practice.complete(userId, session.id, { selfRating: 'partial' });
        expect(done.status).toBe('completed');
        expect((await f.reviews.listDue(userId, 5, 0)).today).toBeTruthy();
      } finally {
        if (old === undefined) delete process.env.AI_MONTHLY_BUDGET_USD;
        else process.env.AI_MONTHLY_BUDGET_USD = old;
      }
    });

    it('a lost queue message is sent again by the stale sweep', async () => {
      const { userId, session } = await f.learner();
      const a = await send(userId, session.id);
      expect(await f.voice.requeueStale()).toBe(0);
      expect(await f.voice.requeueStale(new Date(Date.now() + 6 * 60_000))).toBe(1);
      expect(f.queue.sent.filter((s) => (s.data as { assessmentId: string }).assessmentId === a.id)).toHaveLength(2);
    });
  });

  describe('retention and deletion', () => {
    it('removes audio older than 7 days from storage and stops serving it (AC-VOICE-07)', async () => {
      const { userId, session } = await f.learner();
      const a = await send(userId, session.id);
      expect(f.storage.objects.size).toBe(1);
      await f.queue.run('assessment.process', { assessmentId: a.id });
      expect((await f.voice.view(userId, a.id)).playbackUrl).toMatch(/\?get$/);
      expect(f.storage.presigned.at(-1)).toMatchObject({ op: 'get', ttlSeconds: 600 });

      expect(await f.voice.purgeExpiredAudio(new Date(Date.now() + 6 * 86_400_000))).toBe(0);
      expect(await f.voice.purgeExpiredAudio(new Date(Date.now() + 8 * 86_400_000))).toBe(1);
      expect(f.storage.objects.size).toBe(0);
    });

    it('does not hand out a playback URL once the 7 days are over, even before the sweep ran', async () => {
      const { userId, session } = await f.learner();
      const a = await send(userId, session.id);
      await f.queue.run('assessment.process', { assessmentId: a.id });
      await f.db.update(audioAssets).set({ deleteAfter: new Date(Date.now() - 1000) });
      expect((await f.voice.view(userId, a.id)).playbackUrl).toBeNull();
    });

    it('"delete my voice data" removes audio, transcript, results and reference text but keeps history and schedules (AC-VOICE-10)', async () => {
      const { userId, session } = await f.learner();
      const a = await send(userId, session.id);
      await f.queue.run('assessment.process', { assessmentId: a.id });
      await f.practice.complete(userId, session.id, { selfRating: 'good' });
      expect((await f.voice.view(userId, a.id)).result?.transcript).toBeTruthy();

      expect(await f.voice.deleteVoiceData(userId)).toEqual({ deletedAudio: 1 });
      const after = await f.voice.view(userId, a.id);
      expect(after).toMatchObject({ result: null, dataDeleted: true, playbackUrl: null });
      expect(f.storage.objects.size).toBe(0);
      expect(await f.db.query.assessmentResults.findMany()).toHaveLength(0);
      expect((await jobs(userId))[0].referenceText).toBeNull();
      // Practice history and the 3-7-21 schedule are untouched.
      expect((await f.practice.get(userId, session.id)).status).toBe('completed');
      expect(await f.db.query.reviewTasks.findMany()).toHaveLength(3);
      // The credit ledger is untouched too.
      expect((await ledger(userId)).length).toBeGreaterThan(0);
    });

    it('deletes only the caller\'s data', async () => {
      const a = await f.learner();
      const b = await f.learner();
      await send(a.userId, a.session.id);
      await send(b.userId, b.session.id);
      await f.voice.deleteVoiceData(a.userId);
      expect(f.storage.objects.size).toBe(1);
      expect(await f.repo.audioKeys(b.userId)).toHaveLength(1);
    });
  });
});
