import { Injectable } from '@nestjs/common';
import { MONTHLY_CREDITS, creditPeriod, localDateIn, nextPeriodStart, type Usage } from '@loopedu/shared';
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
}
