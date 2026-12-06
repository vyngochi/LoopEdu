import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { consentRecords } from '../../db/schema/index.js';

@Injectable()
export class PrivacyRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /** The newest grant or withdrawal of a type: that row says where the learner stands now. */
  async latest(userId: string, consentType: string) {
    const [row] = await this.db
      .select()
      .from(consentRecords)
      .where(and(eq(consentRecords.userId, userId), eq(consentRecords.consentType, consentType)))
      .orderBy(desc(sql`coalesce(${consentRecords.grantedAt}, ${consentRecords.revokedAt})`))
      .limit(1);
    return row ?? null;
  }

  /** Append-only: every grant or withdrawal is its own row (a trigger forbids changing or deleting rows). */
  async append(userId: string, consentType: string, policyVersion: string, action: 'grant' | 'revoke', at: Date): Promise<void> {
    await this.db.insert(consentRecords).values({
      userId,
      consentType,
      policyVersion,
      grantedAt: action === 'grant' ? at : null,
      revokedAt: action === 'revoke' ? at : null,
    });
  }
}
