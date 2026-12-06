import { eq } from 'drizzle-orm';
import { DEFAULT_BLUEPRINT_RULES, type CreateQuestionSetRequest, type ExamTrack, type SectionCode } from '@loopedu/shared';
import { BillingQuotaRepository } from '../../modules/billing-quota/billing-quota.repository.js';
import { BillingQuotaService } from '../../modules/billing-quota/billing-quota.service.js';
import type { AuthService } from '../../modules/auth/auth.service.js';
import { CatalogRepository } from '../../modules/catalog/catalog.repository.js';
import { CatalogService } from '../../modules/catalog/catalog.service.js';
import { ContentAdminRepository } from '../../modules/content-admin/content-admin.repository.js';
import { ContentAdminService } from '../../modules/content-admin/content-admin.service.js';
import { PracticeRepository } from '../../modules/practice/practice.repository.js';
import { PracticeService } from '../../modules/practice/practice.service.js';
import { ReviewRepository } from '../../modules/review/review.repository.js';
import { ReviewService } from '../../modules/review/review.service.js';
import { questionSetVersions, questionSets, users } from '../../db/schema/index.js';
import { createTestDb } from './test-db.js';

const SAMPLE = 'I am {{name}}, {{occupation}} in {{city}}. I started three years ago. I use it every day. I love {{hobby}}.';
const span = (needle: string): [number, number] => [SAMPLE.indexOf(needle), SAMPLE.indexOf(needle) + needle.length];

/** A Part 2 set with a sample, four cue points and a mind-map diagram that covers them (AC-DIAGRAM-01). */
export const part2 = (over: object = {}) => ({
  topic: 'Technology',
  difficulty: 'intermediate' as const,
  prompt: 'Describe a gadget.',
  cue_points: ['what it is', 'when you started', 'how you use it', 'why it matters'],
  idea_hints: ['daily use'],
  sample_answer: SAMPLE,
  personalization_defaults: { name: 'Lan', city: 'Hanoi', occupation: 'a student', hobby: 'reading' },
  structure: {
    framework: 'mind_map_cue_points',
    framework_version: 1,
    nodes: [
      { id: 'n0', label: 'what it is', keywords: ['gadget'], point: 0, sample_span: span('I am {{name}}, {{occupation}} in {{city}}.') },
      { id: 'n1', label: 'when you started', keywords: ['three years'], point: 1, sample_span: span('I started three years ago.') },
      { id: 'n2', label: 'how you use it', keywords: ['every day'], point: 2, sample_span: span('I use it every day.') },
      { id: 'n3', label: 'why it matters', keywords: ['love'], point: 3, hint: 'Say why it matters.' },
    ],
  },
  ...over,
});

/** TOEIC "respond to questions": one timed question, so the blueprint of the other track gets exercised. */
export const toeicRespond = (over: object = {}) => ({
  topic: 'Technology',
  difficulty: 'beginner' as const,
  questions: [{ text: 'Do you use a laptop?', prep_seconds: 3, response_seconds: 15 }],
  sample_answers: ['Yes, I do.'],
  ...over,
});

/**
 * In-process database with the services wired the way the modules do, a stubbed profile that tests can change
 * (`state`), and helpers to publish sets and to run code at a chosen instant.
 */
export async function createLearningFixture(weeklyLimit?: number) {
  const { db, close } = await createTestDb();
  const state = { timezone: 'Asia/Ho_Chi_Minh', profile: {} as Record<string, unknown> };
  const auth = { me: async () => ({ profile: { timezone: state.timezone, ...state.profile } }) } as unknown as AuthService;
  const admin = new ContentAdminService(new ContentAdminRepository(db));
  const catalog = new CatalogService(new CatalogRepository(db), admin);
  const reviews = new ReviewService(new ReviewRepository(db), catalog, auth, weeklyLimit);
  const quota = new BillingQuotaService(new BillingQuotaRepository(db), auth);
  const practice = new PracticeService(new PracticeRepository(db), catalog, reviews, auth, quota);

  const [{ id: adminId }] = await db.insert(users).values({ email: 'admin@example.com' }).returning();
  for (const examType of ['ielts', 'toeic'] as const) {
    const bp = await admin.createBlueprint(adminId, { examType, rules: DEFAULT_BLUEPRINT_RULES[examType] });
    await admin.activateBlueprint(adminId, bp.id);
  }
  const topicId = (await admin.createTopic({ slug: 'tech', name: 'Technology' })).id;
  await admin.updateTopic({ id: adminId, roles: ['admin'] }, topicId, { status: 'published' });

  const user = async (name: string) => (await db.insert(users).values({ email: `${name}@example.com` }).returning())[0].id;

  /** Creates a set and publishes it the way B15 will: stamp the version, flip the status. */
  async function publish(req: { examType?: ExamTrack; sectionCode?: SectionCode; content?: object } = {}) {
    const created = await admin.createQuestionSet({
      topicId,
      examType: req.examType ?? 'ielts',
      sectionCode: req.sectionCode ?? 'ielts_p2',
      content: (req.content ?? part2()) as CreateQuestionSetRequest['content'],
    });
    await db.update(questionSetVersions).set({ publishedAt: new Date() }).where(eq(questionSetVersions.id, created.version.id));
    await db.update(questionSets).set({ status: 'published' }).where(eq(questionSets.id, created.id));
    return created;
  }

  /** Runs `fn` with the clock (Date only) set to `instant`. */
  async function at<T>(instant: string, fn: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(instant));
    try {
      return await fn();
    } finally {
      vi.useRealTimers();
    }
  }

  return { db, close, state, auth, admin, catalog, reviews, practice, quota, user, publish, at };
}
