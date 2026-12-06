import { Injectable, Logger } from '@nestjs/common';
import { BUDGET_WARN_RATIO, type BudgetStatus, type Feedback } from '@loopedu/shared';
import { ApiException } from '../../common/api-exception.js';
import { AiUsageRepository } from './ai-usage.repository.js';
import { AiProviderError, type FeedbackInput, type SpeechInput, type SpeechOutput } from './ai.types.js';
import { azureCostUsd, openAiCostUsd } from './pricing.js';
import { SpeechAdapter } from './azure-speech.adapter.js';
import { FeedbackAdapter } from './openai-feedback.adapter.js';
import { FeedbackRejected, validateFeedback } from './feedback-validator.js';

export const DEFAULT_MONTHLY_BUDGET_USD = 20;

const monthOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

/**
 * The only door to Azure and OpenAI (AGENTS.md "AI"): checks the monthly budget before each call, writes
 * `ai_usage_events` after it, and holds the kill switch. Text practice never comes through here.
 */
@Injectable()
export class AiService {
  private readonly log = new Logger(AiService.name);

  constructor(
    private readonly usage: AiUsageRepository,
    private readonly speech: SpeechAdapter,
    private readonly feedback: FeedbackAdapter,
  ) {}

  private budgetUsd(): number {
    const n = Number(process.env.AI_MONTHLY_BUDGET_USD);
    return process.env.AI_MONTHLY_BUDGET_USD && Number.isFinite(n) && n >= 0 ? n : DEFAULT_MONTHLY_BUDGET_USD;
  }

  /** This month's AI spend against the budget: warn from 80%, blocked from 100% (PRD 7.6). */
  async budget(now = new Date()): Promise<BudgetStatus> {
    const spentUsd = await this.usage.spentSince(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
    const budgetUsd = this.budgetUsd();
    const ratio = budgetUsd > 0 ? spentUsd / budgetUsd : Infinity;
    const level = ratio >= 1 ? 'blocked' : ratio >= BUDGET_WARN_RATIO ? 'warn' : 'ok';
    return { period: monthOf(now), spentUsd: Math.round(spentUsd * 1e6) / 1e6, budgetUsd, level };
  }

  /** Kill switch: at 100% no new AI call starts. Text practice, completion and review are unaffected (AC-VOICE-09). */
  async assertAvailable(): Promise<void> {
    if ((await this.budget()).level === 'blocked') throw new ApiException('AI_UNAVAILABLE', 'Voice scoring is paused for now. You can keep practising without recording.');
  }

  /** Azure Pronunciation Assessment of one recording; the cost is written whether or not the caller keeps the result. */
  async assessSpeech(input: SpeechInput, assessmentId: string): Promise<SpeechOutput> {
    await this.assertAvailable();
    const out = await this.speech.assess(input);
    await this.record({
      provider: 'azure',
      operation: input.mode === 'read_along' ? 'pronunciation_scripted' : 'pronunciation_unscripted',
      refType: 'assessment',
      refId: assessmentId,
      audioSeconds: input.durationSeconds,
      costUsd: azureCostUsd(input.durationSeconds),
    });
    return out;
  }

  /**
   * OpenAI feedback for a free-speech answer (tech 7.4). The code checks what comes back; a bad answer is
   * asked for once more, then the job fails. Each call is paid for, so each is recorded.
   */
  async writeFeedback(input: FeedbackInput, assessmentId: string): Promise<{ feedback: Feedback; model: string }> {
    let lastReason = 'unknown';
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.assertAvailable();
      try {
        const out = await this.feedback.write(input);
        await this.record({
          provider: 'openai',
          operation: 'speaking_feedback',
          refType: 'assessment',
          refId: assessmentId,
          tokensIn: out.tokensIn,
          tokensOut: out.tokensOut,
          costUsd: openAiCostUsd(out.tokensIn, out.tokensOut),
          retryCount: attempt,
        });
        return { feedback: validateFeedback(out.raw, input), model: out.model };
      } catch (e) {
        if (!(e instanceof FeedbackRejected)) throw e;
        lastReason = e.message;
      }
    }
    throw new AiProviderError(`Feedback rejected twice: ${lastReason}`, 'openai', false);
  }

  private async record(e: Parameters<AiUsageRepository['record']>[0]): Promise<void> {
    const before = await this.budget();
    await this.usage.record(e);
    const after = await this.budget();
    if (before.level === 'ok' && after.level !== 'ok') {
      // Admins read this in the budget endpoint too; the log line is the alert until email alerts exist.
      this.log.warn(`AI spend ${after.spentUsd} USD reached ${after.level} of the ${after.budgetUsd} USD budget for ${after.period}`);
    }
  }
}
