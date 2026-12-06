import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { creditLedger } from '../../db/schema/index.js';

@Injectable()
export class BillingQuotaRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /** Sums of the month's ledger rows: what was granted, and everything else (reserve, release, commit). */
  async sums(userId: string, period: string): Promise<{ granted: number; spent: number }> {
    const [row] = await this.db
      .select({
        granted: sql<number>`coalesce(sum(${creditLedger.amount}) filter (where ${creditLedger.entryType} = 'grant'), 0)::int`,
        spent: sql<number>`coalesce(sum(${creditLedger.amount}) filter (where ${creditLedger.entryType} <> 'grant'), 0)::int`,
      })
      .from(creditLedger)
      .where(and(eq(creditLedger.userId, userId), eq(creditLedger.period, period)));
    return row;
  }
}
