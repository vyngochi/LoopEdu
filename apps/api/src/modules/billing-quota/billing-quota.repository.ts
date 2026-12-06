import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, sql } from 'drizzle-orm';
import type { Database, Tx } from '../../db/database.js';
import { creditLedger, users } from '../../db/schema/index.js';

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

  /** Serialises everything that spends this learner's credits until the transaction ends. */
  async lockUser(tx: Tx, userId: string): Promise<void> {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  }

  /** The month's grant row, written the first time the month is touched; a no-op afterwards. */
  async ensureGrant(tx: Tx, userId: string, period: string, amount: number): Promise<void> {
    await tx
      .insert(creditLedger)
      .values({ userId, period, entryType: 'grant', amount, requestKey: `grant:${userId}:${period}` })
      .onConflictDoNothing();
  }

  async balance(tx: Tx | Database, userId: string, period: string): Promise<number> {
    const [row] = await tx
      .select({ n: sql<number>`coalesce(sum(${creditLedger.amount}), 0)::int` })
      .from(creditLedger)
      .where(and(eq(creditLedger.userId, userId), eq(creditLedger.period, period)));
    return row.n;
  }

  /** True when the reserve row was written; false when this assessment already has one (a retried request). */
  async insertReserve(tx: Tx, userId: string, period: string, assessmentId: string): Promise<boolean> {
    const rows = await tx
      .insert(creditLedger)
      .values({ userId, period, entryType: 'reserve', amount: -1, requestKey: `reserve:${assessmentId}`, assessmentId })
      .onConflictDoNothing()
      .returning({ id: creditLedger.id });
    return rows.length > 0;
  }

  /**
   * Settles the reserve of an assessment exactly once: the key `settle:<id>` is shared by commit and release,
   * so a job that is finished twice (or both completed and failed) cannot settle twice.
   */
  async settle(assessmentId: string, type: 'commit' | 'release', tx?: Tx): Promise<boolean> {
    const db = tx ?? this.db;
    const [reserve] = await db
      .select()
      .from(creditLedger)
      .where(and(eq(creditLedger.assessmentId, assessmentId), eq(creditLedger.entryType, 'reserve')));
    if (!reserve) return false;
    const rows = await db
      .insert(creditLedger)
      .values({
        userId: reserve.userId,
        period: reserve.period,
        entryType: type,
        // A release gives the credit back; a commit only closes the reserve, the balance stays down by one.
        amount: type === 'release' ? -reserve.amount : 0,
        requestKey: `settle:${assessmentId}`,
        assessmentId,
      })
      .onConflictDoNothing()
      .returning({ id: creditLedger.id });
    return rows.length > 0;
  }
}
