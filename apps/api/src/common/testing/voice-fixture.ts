import { VOICE_POLICY_VERSION, WAV_BYTES_PER_SECOND, type SectionCode } from '@loopedu/shared';
import { AiService } from '../../modules/ai/ai.service.js';
import { AiUsageRepository } from '../../modules/ai/ai-usage.repository.js';
import { aggregateAzure, type AzureUtterance } from '../../modules/ai/azure-results.js';
import { AiProviderError, type FeedbackInput, type FeedbackOutput, type RawFeedback, type SpeechInput, type SpeechOutput } from '../../modules/ai/ai.types.js';
import { SpeechAdapter } from '../../modules/ai/azure-speech.adapter.js';
import { FeedbackAdapter } from '../../modules/ai/openai-feedback.adapter.js';
import { InlineJobQueue } from '../../modules/jobs/job-queue.js';
import { PrivacyRepository } from '../../modules/privacy/privacy.repository.js';
import { PrivacyService } from '../../modules/privacy/privacy.service.js';
import { AssessmentRunner } from '../../modules/voice/assessment-runner.js';
import { FeedbackReviewRepository } from '../../modules/voice/feedback-review.repository.js';
import { FeedbackReviewService } from '../../modules/voice/feedback-review.service.js';
import { VoiceRepository } from '../../modules/voice/voice.repository.js';
import { VoiceService, ASSESSMENT_QUEUE } from '../../modules/voice/voice.service.js';
import { wavHeader } from '../../modules/voice/wav.js';
import { createLearningFixture, toeicRespond } from './learning-fixture.js';
import { MemoryObjectStorage } from './memory-storage.js';

/** A canonical 16 kHz mono WAV of `seconds` of silence. */
export const makeWav = (seconds: number) => {
  const pcm = Math.round(seconds * WAV_BYTES_PER_SECOND);
  return Buffer.concat([wavHeader(pcm), Buffer.alloc(pcm)]);
};

/** One Azure utterance for the words, as the SDK would report it; `weak` words get a low accuracy. */
export function utterance(text: string, weak: string[] = [], over: Partial<{ fluency: number; omit: string[]; insert: string[] }> = {}): AzureUtterance {
  let t = 0;
  const words = text.split(' ').map((w) => {
    const bad = weak.includes(w);
    const omitted = over.omit?.includes(w);
    const start = t;
    t += 4_000_000;
    return {
      Word: w,
      Offset: start,
      Duration: 3_500_000,
      PronunciationAssessment: { AccuracyScore: omitted ? 0 : bad ? 40 : 90, ErrorType: omitted ? 'Omission' : bad ? 'Mispronunciation' : 'None' },
      Phonemes: bad ? [{ Phoneme: 'ae', PronunciationAssessment: { AccuracyScore: 30 } }] : [],
    };
  });
  for (const w of over.insert ?? []) words.push({ Word: w, Offset: t, Duration: 3_000_000, PronunciationAssessment: { AccuracyScore: 80, ErrorType: 'Insertion' }, Phonemes: [] });
  return {
    RecognitionStatus: 'Success',
    NBest: [{ Display: text, PronunciationAssessment: { AccuracyScore: 85, FluencyScore: over.fluency ?? 80, CompletenessScore: 100, PronScore: 82, ProsodyScore: 70 }, Words: words }],
  };
}

export class FakeSpeech extends SpeechAdapter {
  calls: SpeechInput[] = [];
  /** What Azure "heard"; a test sets it. */
  utterance: AzureUtterance = utterance('I use my phone every day to talk with my family and to study English at home');
  /** Errors to throw on the next calls, one per call. */
  failures: Error[] = [];

  assess(input: SpeechInput): Promise<SpeechOutput> {
    this.calls.push(input);
    const err = this.failures.shift();
    if (err) return Promise.reject(err);
    return Promise.resolve({ ...aggregateAzure([this.utterance], input.mode), raw: [this.utterance], provider: 'fake-azure' });
  }
}

export class FakeFeedback extends FeedbackAdapter {
  calls: FeedbackInput[] = [];
  failures: Error[] = [];
  /** Replaces what the "model" says, per call. */
  override?: (input: FeedbackInput) => RawFeedback;

  write(input: FeedbackInput): Promise<FeedbackOutput> {
    this.calls.push(input);
    const err = this.failures.shift();
    if (err) return Promise.reject(err);
    const quote = input.transcript.split(' ').slice(0, 3).join(' ');
    const raw: RawFeedback = this.override?.(input) ?? {
      criteria: (input.track === 'ielts'
        ? ['Fluency & coherence', 'Lexical resource', 'Grammar', 'Pronunciation']
        : ['Pronunciation & intonation', 'Grammar', 'Vocabulary', 'Cohesion', 'Relevance & completeness']
      ).map((name) => ({
        name,
        strength: 'Clear and easy to follow.',
        improvements: name.startsWith('Grammar') ? [{ issue: 'Verb form', evidenceQuote: quote, suggestion: 'Check the verb form.' }] : [],
      })),
      cuePointsCovered: input.checklist.map(() => true),
      nodeCoverage: input.nodes.map((n) => ({ nodeId: n.id, covered: true, quote })),
      trySaying: 'I use my phone every day because it keeps me close to my family.',
    };
    return Promise.resolve({ raw, tokensIn: 2000, tokensOut: 800, model: 'fake-model' });
  }
}

/** Everything voice needs, in-process: real services and database, fake providers, memory storage and queue. */
export async function createVoiceFixture() {
  const base = await createLearningFixture();
  const { db } = base;
  base.state.profile = { birthYear: 2000, guardianConsent: false };

  const storage = new MemoryObjectStorage();
  const queue = new InlineJobQueue();
  const speech = new FakeSpeech();
  const feedback = new FakeFeedback();
  const ai = new AiService(new AiUsageRepository(db), speech, feedback);
  const privacy = new PrivacyService(new PrivacyRepository(db), base.auth);
  const repo = new VoiceRepository(db);
  const voice = new VoiceService(repo, storage, queue, privacy, base.quota, ai, base.catalog, base.practice, base.reviews, base.auth);
  const runner = new AssessmentRunner(repo, storage, ai, base.quota, base.catalog, base.auth);
  await queue.work(ASSESSMENT_QUEUE, (job: { assessmentId: string }) => runner.process(job.assessmentId));
  const reviewsQa = new FeedbackReviewService(new FeedbackReviewRepository(db));

  /** A learner who has agreed to the policy and has started a practice session of a published set. */
  async function learner(opts: { sample?: boolean; section?: SectionCode; examType?: 'ielts' | 'toeic'; content?: object; consent?: boolean } = {}) {
    const userId = await base.user(`u${Math.random().toString(36).slice(2)}`);
    if (opts.consent !== false) await privacy.record(userId, { action: 'grant', policyVersion: VOICE_POLICY_VERSION });
    const set = await base.publish(
      opts.examType === 'toeic' || opts.section
        ? { examType: opts.examType ?? 'toeic', sectionCode: opts.section ?? 'toeic_respond', content: opts.content ?? toeicRespond() }
        : {},
    );
    const session = await base.practice.start(userId, { questionSetId: set.id, supportLevel: opts.sample === false ? 'none' : 'sample' });
    return { userId, set, session };
  }

  /** Uploads a WAV the way the browser does: URL, then the bytes into the bucket. */
  async function upload(userId: string, target: { practiceSessionId?: string; reviewTaskId?: string; supportLevel?: 'sample' | 'diagram' | 'none' }, wav = makeWav(30)) {
    const url = await voice.uploadUrl(userId, { ...target, mime: 'audio/wav', sizeBytes: wav.length });
    storage.objects.set(`audio/${userId}/${url.audioAssetId}.wav`, wav);
    return url.audioAssetId;
  }

  /** An agreement to an older policy text, written the way the privacy module would have in the past. */
  const repoPrivacyAt = (userId: string, version: string) => new PrivacyRepository(db).append(userId, 'voice', version, 'grant', new Date());

  return { ...base, repoPrivacyAt, storage, queue, speech, feedback, ai, privacy, repo, voice, runner, qa: reviewsQa, learner, upload, AiProviderError };
}
