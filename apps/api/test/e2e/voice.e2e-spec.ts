import { INestApplication } from '@nestjs/common';
import { getDrizzleToken } from '@nestjs/drizzle';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { ApiErrorSchema, AssessmentSchema, UploadUrlSchema, VOICE_POLICY_VERSION, VoiceEligibilitySchema } from '@loopedu/shared';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/configure-app.js';
import { createTestDb, setTestJwtKeys } from '../../src/common/testing/test-db.js';
import { ObjectStorage } from '../../src/common/storage/object-storage.js';
import { MemoryObjectStorage } from '../../src/common/testing/memory-storage.js';
import { makeWav } from '../../src/common/testing/voice-fixture.js';
import { AuthMailer } from '../../src/modules/auth/auth.mailer.js';

let app: INestApplication;
let closeDb: () => Promise<void>;
let token: string;
const storage = new MemoryObjectStorage();
const mails: { to: string; link: string }[] = [];

beforeAll(async () => {
  await setTestJwtKeys();
  process.env.CORS_ORIGINS = 'http://localhost:3000';
  const testDb = await createTestDb();
  closeDb = testDb.close;
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(getDrizzleToken())
    .useValue(testDb.db)
    .overrideProvider(ObjectStorage)
    .useValue(storage)
    .overrideProvider(AuthMailer)
    .useValue({ sendMagicLink: async (to: string, link: string) => void mails.push({ to, link }) })
    .compile();
  app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  const http = request(app.getHttpServer());
  await http.post('/api/v1/auth/magic-link').send({ email: 'voice@example.com' }).expect(200);
  token = (await http.post('/api/v1/auth/verify').send({ token: new URL(mails.at(-1)!.link).searchParams.get('token') }).expect(200)).body.accessToken;
  // Onboarding fields the age rule reads.
  await request(app.getHttpServer()).put('/api/v1/me/profile').set({ Authorization: `Bearer ${token}` }).send({ birthYear: 1995, timezone: 'Asia/Ho_Chi_Minh', examTrack: 'ielts' }).expect(200);
}, 60_000);

afterAll(async () => {
  await app.close();
  await closeDb();
});

const send = (method: 'get' | 'post' | 'delete', path: string, authed = true) => {
  const r = request(app.getHttpServer())[method](`/api/v1${path}`);
  return authed ? r.set({ Authorization: `Bearer ${token}` }) : r;
};
const unknownId = '3f2b8c1e-6a52-4d0e-9a41-0c5f7a1d2b34';

describe('voice endpoints (e2e)', () => {
  it('every endpoint needs a signed-in learner', async () => {
    for (const [m, p] of [['get', '/consents'], ['post', '/consents'], ['post', '/assessments/upload-url'], ['post', '/assessments'], ['get', `/assessments/${unknownId}`], ['post', `/assessments/${unknownId}/report`], ['delete', '/me/voice-data']] as const) {
      await send(m, p, false).send({}).expect(401);
    }
  });

  it('learners cannot open the admin queues', async () => {
    for (const p of ['/admin/feedback-reviews', '/admin/feedback-reviews/stats', '/admin/ai-budget']) await send('get', p).expect(403);
    await send('post', `/admin/feedback-reviews/${unknownId}`).send({ verdicts: [], harmful: false }).expect(403);
  });

  it('asks for consent before an upload URL (AC-VOICE-01), then lets the learner agree and withdraw', async () => {
    const before = VoiceEligibilitySchema.parse((await send('get', '/consents').expect(200)).body);
    expect(before).toMatchObject({ consent: 'missing', guardian: 'not_needed', canRecord: false, policyVersion: VOICE_POLICY_VERSION });

    const body = { practiceSessionId: unknownId, mime: 'audio/wav', sizeBytes: makeWav(30).length };
    const refused = await send('post', '/assessments/upload-url').send(body).expect(403);
    expect(ApiErrorSchema.parse(refused.body).code).toBe('CONSENT_REQUIRED');

    await send('post', '/consents').send({ action: 'grant', policyVersion: '1999-01-01' }).expect(400);
    const agreed = VoiceEligibilitySchema.parse((await send('post', '/consents').send({ action: 'grant', policyVersion: VOICE_POLICY_VERSION }).expect(200)).body);
    expect(agreed.canRecord).toBe(true);

    // Consent is not enough: the session must be the learner's own.
    const notMine = await send('post', '/assessments/upload-url').send(body).expect(404);
    expect(ApiErrorSchema.parse(notMine.body).code).toBe('NOT_FOUND');
  });

  it('validates request bodies', async () => {
    for (const body of [{}, { mime: 'audio/wav', sizeBytes: 1000 }, { practiceSessionId: unknownId, reviewTaskId: unknownId, mime: 'audio/wav', sizeBytes: 1000 }, { practiceSessionId: 'nope', mime: 'audio/wav', sizeBytes: 1000 }]) {
      expect(ApiErrorSchema.parse((await send('post', '/assessments/upload-url').send(body).expect(400)).body).code).toBe('VALIDATION_FAILED');
    }
    await send('post', '/assessments').send({ practiceSessionId: unknownId, audioAssetId: unknownId, idempotencyKey: 'short' }).expect(400);
    await send('post', `/assessments/${unknownId}/report`).send({ reason: 'no' }).expect(400);
    await send('get', '/assessments/not-a-uuid').expect(400);
  });

  it('runs the whole path through HTTP: set, session, upload URL, upload, job, status, report, delete', async () => {
    // A published set through the admin API (the test user is promoted below).
    const { db } = { db: app.get(getDrizzleToken()) };
    const { userRoles, users } = await import('../../src/db/schema/index.js');
    const [u] = await db.select().from(users);
    await db.insert(userRoles).values({ userId: u.id, role: 'admin' }).onConflictDoNothing();
    const fresh = await request(app.getHttpServer()).post('/api/v1/auth/magic-link').send({ email: 'voice@example.com' });
    expect(fresh.status).toBe(200);
    await request(app.getHttpServer()).post('/api/v1/auth/verify').send({ token: new URL(mails.at(-1)!.link).searchParams.get('token') }).expect(200).then((r) => (token = r.body.accessToken));

    const tracks = await send('get', '/admin/blueprints?examType=ielts').expect(200);
    if (!tracks.body.some((b: { status: string }) => b.status === 'active')) {
      const bp = await send('post', '/admin/blueprints').send({ examType: 'ielts', rules: (await import('@loopedu/shared')).DEFAULT_BLUEPRINT_RULES.ielts }).expect(201);
      await send('post', `/admin/blueprints/${bp.body.id}/activate`).expect(200);
    }
    const topic = (await send('post', '/admin/topics').send({ slug: 'voice-e2e', name: 'Voice' }).expect(201)).body;
    await request(app.getHttpServer()).patch(`/api/v1/admin/topics/${topic.id}`).set({ Authorization: `Bearer ${token}` }).send({ status: 'published' }).expect(200);
    const set = (
      await send('post', '/admin/question-sets').send({
        topicId: topic.id,
        examType: 'ielts',
        sectionCode: 'ielts_p2',
        content: { topic: 'Voice', difficulty: 'intermediate', prompt: 'Describe a gadget.', cue_points: ['what', 'when', 'how', 'why'], sample_answer: 'I use my phone every day to talk with my family and to study English at home.' },
      }).expect(201)
    ).body;
    await db.execute(`update question_set_versions set published_at = now() where id = '${set.version.id}'`);
    await db.execute(`update question_sets set status = 'published' where id = '${set.id}'`);

    const session = (await send('post', '/practice-sessions').send({ questionSetId: set.id, supportLevel: 'sample' }).expect(201)).body;
    const wav = makeWav(30);
    const url = UploadUrlSchema.parse((await send('post', '/assessments/upload-url').send({ practiceSessionId: session.id, mime: 'audio/wav', sizeBytes: wav.length }).expect(200)).body);
    expect(url.method).toBe('PUT');
    storage.objects.set([...storage.presigned].reverse().find((p) => p.op === 'put')!.key, wav);

    const created = AssessmentSchema.parse((await send('post', '/assessments').send({ practiceSessionId: session.id, audioAssetId: url.audioAssetId, idempotencyKey: 'e2e-key-0001' }).expect(201)).body);
    expect(created).toMatchObject({ status: 'queued', mode: 'read_along', result: null });
    const again = await send('post', '/assessments').send({ practiceSessionId: session.id, audioAssetId: url.audioAssetId, idempotencyKey: 'e2e-key-0001' }).expect(201);
    expect(again.body.id).toBe(created.id);
    expect((await send('get', '/usage').expect(200)).body).toMatchObject({ used: 1, remaining: 9 });

    await send('post', `/assessments/${created.id}/report`).send({ reason: 'Please check this one' }).expect(200);
    expect((await send('get', '/admin/feedback-reviews?source=reports').expect(200)).body).toHaveLength(1);
    expect((await send('get', '/admin/feedback-reviews/stats').expect(200)).body).toMatchObject({ openReports: 1 });
    expect((await send('get', '/admin/ai-budget').expect(200)).body).toMatchObject({ level: 'ok' });

    expect((await send('delete', '/me/voice-data').expect(200)).body).toEqual({ deletedAudio: 1 });
    expect(storage.objects.size).toBe(0);
  }, 60_000);
});
