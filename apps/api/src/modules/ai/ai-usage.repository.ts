import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { gte, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { aiUsageEvents } from '../../db/schema/index.js';

export interface UsageEvent {
  provider: 'azure' | 'openai';
  operation: string;
  refType: 'assessment';
  refId: string;
  audioSeconds?: number;
  tokensIn?: number;
  tokensOut?: number;
  costUsd: number;
  retryCount?: number;
}

@Injectable()
export class AiUsageRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async record(e: UsageEvent): Promise<void> {
    await this.db.insert(aiUsageEvents).values({
      provider: e.provider,
      operation: e.operation,
      refType: e.refType,
      refId: e.refId,
      audioSeconds: e.audioSeconds?.toFixed(2),
      tokensIn: e.tokensIn,
      tokensOut: e.tokensOut,
      costUsd: e.costUsd.toFixed(6),
      retryCount: e.retryCount ?? 0,
    });
  }

  /** What AI cost since `from` (the start of the month), across every provider and operation. */
  async spentSince(from: Date): Promise<number> {
    const [row] = await this.db
      .select({ n: sql<string>`coalesce(sum(${aiUsageEvents.costUsd}), 0)` })
      .from(aiUsageEvents)
      .where(gte(aiUsageEvents.createdAt, from));
    return Number(row.n);
  }
}
