import { Injectable } from '@nestjs/common';
import { MONTHLY_CREDITS, creditPeriod, localDateIn, nextPeriodStart, type Usage } from '@loopedu/shared';
import type { Tx } from '../../db/database.js';
import { AuthService } from '../auth/auth.service.js';
import { BillingQuotaRepository } from './billing-quota.repository.js';

@Injectable()
export class BillingQuotaService {
  constructor(
    private readonly repo: BillingQuotaRepository,
    private readonly auth: AuthService,
  ) {}

  /**
   * Scored attempts left this month (PRD 7.6). Balance = SUM(amount) of the month's ledger rows: a grant adds,
   * a reserve takes one away, a release gives it back and a commit settles a reserve without moving the balance.
   * A month with no grant row yet counts as the default grant, so nobody sees 0 before V08 writes the first one.
   */
  async usage(userId: string, today: string): Promise<Usage> {
    const period = creditPeriod(today);
    const { granted, spent } = await this.repo.sums(userId, period);
    const limit = granted > 0 ? granted : MONTHLY_CREDITS;
    const remaining = Math.min(limit, Math.max(0, limit + spent));
    return { limit, used: limit - remaining, remaining, period, resetsOn: nextPeriodStart(today) };
  }

  /** GET /usage: the same figures for the learner's own local date. */
  async usageNow(userId: string): Promise<Usage> {
    // shortcut: a learner without a timezone is read in UTC; onboarding requires one.
    const timezone = (await this.auth.me(userId)).profile.timezone ?? 'UTC';
    return this.usage(userId, localDateIn(timezone, new Date()));
  }

  /**
   * Takes one credit for a new assessment inside the caller's transaction (PRD 7.6, AC-VOICE-04): locks the
   * learner's row so parallel requests queue up, then checks the balance and writes the reserve. Returns
   * false when nothing is left. The assessment row must already exist (the ledger points at it).
   */
  async reserve(tx: Tx, userId: string, localDate: string, assessmentId: string): Promise<boolean> {
    const period = creditPeriod(localDate);
    await this.repo.lockUser(tx, userId);
    await this.repo.ensureGrant(tx, userId, period, MONTHLY_CREDITS);
    if ((await this.repo.balance(tx, userId, period)) < 1) return false;
    return this.repo.insertReserve(tx, userId, period, assessmentId);
  }

  /** The job completed with feedback: the credit stays spent. Repeating it changes nothing. */
  commit(assessmentId: string, tx?: Tx): Promise<boolean> {
    return this.repo.settle(assessmentId, 'commit', tx);
  }

  /** The job failed or had nothing to score: the credit comes back (AC-VOICE-05). Repeating it changes nothing. */
  release(assessmentId: string, tx?: Tx): Promise<boolean> {
    return this.repo.settle(assessmentId, 'release', tx);
  }

  /** Credits left right now, for a quick check before issuing an upload URL (no reserve). */
  async hasCredit(userId: string, localDate: string): Promise<boolean> {
    return (await this.usage(userId, localDate)).remaining > 0;
  }
}
