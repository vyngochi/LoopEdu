import { FakeFeedback, FakeSpeech, createVoiceFixture, makeWav } from '../../../common/testing/voice-fixture.js';
import { AiProviderError } from '../ai.types.js';
import { azureCostUsd, openAiCostUsd } from '../pricing.js';

describe('AiService', () => {
  let f: Awaited<ReturnType<typeof createVoiceFixture>>;
  const env = process.env.AI_MONTHLY_BUDGET_USD;
  beforeEach(async () => {
    f = await createVoiceFixture();
    process.env.AI_MONTHLY_BUDGET_USD = '1';
  });
  afterEach(async () => {
    if (env === undefined) delete process.env.AI_MONTHLY_BUDGET_USD;
    else process.env.AI_MONTHLY_BUDGET_USD = env;
    await f.close();
  });

  const spend = (usd: number) => f.ai['usage'].record({ provider: 'openai', operation: 'x', refType: 'assessment', refId: crypto.randomUUID(), costUsd: usd });
  const input = (mode: 'free' | 'read_along' = 'free') => ({ audio: makeWav(10), mode, referenceText: null, durationSeconds: 10 });

  it('prices a 2-minute attempt at about $0.036 as the PRD plans', () => {
    expect(azureCostUsd(120) + openAiCostUsd(2000, 800)).toBeCloseTo(0.0363, 3);
  });

  it('is ok below 80%, warns from 80% and blocks at 100% of the budget (PRD 7.6)', async () => {
    expect((await f.ai.budget()).level).toBe('ok');
    await spend(0.8);
    expect(await f.ai.budget()).toMatchObject({ level: 'warn', spentUsd: 0.8, budgetUsd: 1 });
    await spend(0.2);
    expect((await f.ai.budget()).level).toBe('blocked');
  });

  it('counts only this month', async () => {
    await spend(5);
    expect((await f.ai.budget(new Date(Date.UTC(2099, 0, 15)))).level).toBe('ok');
  });

  it('refuses to call a provider once blocked, with AI_UNAVAILABLE and no call made', async () => {
    await spend(1);
    await expect(f.ai.assessSpeech(input(), crypto.randomUUID())).rejects.toMatchObject({ response: { code: 'AI_UNAVAILABLE' } });
    expect(f.speech.calls).toHaveLength(0);
  });

  it('records the cost of each call it makes', async () => {
    const id = crypto.randomUUID();
    await f.ai.assessSpeech(input(), id);
    const spent = (await f.ai.budget()).spentUsd;
    expect(spent).toBeCloseTo(azureCostUsd(10), 5);
  });

  it('asks the model once more when its answer is rejected, then fails without retry', async () => {
    const bad = (i: Parameters<NonNullable<FakeFeedback['override']>>[0]) => ({
      criteria: [{ name: 'Charisma', strength: 'x', improvements: [] }],
      cuePointsCovered: [],
      nodeCoverage: [],
      trySaying: 'x',
      ...(i && {}),
    });
    f.feedback.override = bad;
    const spoken = (await f.speech.assess(input())) as Awaited<ReturnType<FakeSpeech['assess']>>;
    const fb = { track: 'ielts' as const, prompt: 'p', checklist: [], nodes: [], transcript: spoken.transcript, words: spoken.words, scores: spoken.scores };
    await expect(f.ai.writeFeedback(fb, crypto.randomUUID())).rejects.toMatchObject({ retryable: false, provider: 'openai' });
    // Two paid calls, both recorded.
    expect(f.feedback.calls).toHaveLength(2);
  });

  it('passes a provider outage up so the job can retry', async () => {
    f.speech.failures = [new AiProviderError('boom', 'azure', true)];
    await expect(f.ai.assessSpeech(input(), crypto.randomUUID())).rejects.toMatchObject({ retryable: true });
  });
});
