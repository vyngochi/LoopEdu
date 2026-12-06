// Applies pending SQL migrations from apps/api/drizzle. Runs on every deploy, before the API starts.
// Uses DATABASE_MIGRATION_URL (a DB user allowed to change the schema); the app itself uses DATABASE_URL.
// Run with `node src/db/migrate.ts` (Node 24 strips the types), so keep this file free of local imports.
import { resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { PgBoss } from 'pg-boss';

try {
  process.loadEnvFile(resolve(import.meta.dirname, '../../../../.env'));
} catch {
  // No .env file: rely on the environment.
}

const url = process.env.DATABASE_MIGRATION_URL;
if (!url) throw new Error('DATABASE_MIGRATION_URL is not set');

const db = drizzle(url);
try {
  await migrate(db, { migrationsFolder: resolve(import.meta.dirname, '../../drizzle') });
  console.log('Migrations applied');
  // The job queue keeps its own schema (`pgboss`). Installing it takes DDL rights, which the app's DB user does not
  // have, so it is done here; the API starts pg-boss with `migrate: false`. A no-op when it is up to date.
  const boss = new PgBoss({ connectionString: url, supervise: false, schedule: false });
  boss.on('error', (e) => console.error('pg-boss:', e.message));
  await boss.start();
  await boss.stop({ graceful: true });
  console.log('Job queue schema ready');
} finally {
  await db.$client.end();
}
