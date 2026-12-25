import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { log } from './log.ts';

export type Db = pg.PoolClient;

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10, connectionTimeoutMillis: 3000 });
// An idle connection dies when Postgres fails over. The pool replaces it; without
// this listener the 'error' event would crash the process.
pool.on('error', (e) => log('idle database connection lost', { error: e.message }));

/** Runs `fn` in one transaction: everything commits together or nothing does. */
export async function tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  let broken: Error | undefined;
  try {
    await db.query('begin');
    const result = await fn(db);
    await db.query('commit');
    return result;
  } catch (e) {
    await db.query('rollback').catch((r: Error) => { broken = r; });
    throw e;
  } finally {
    db.release(broken);
  }
}

/** Applies the shared outbox/inbox tables and the service's own schema. */
export async function migrate(schema: URL): Promise<void> {
  const sql = await Promise.all([new URL('./messaging.sql', import.meta.url), schema].map((f) => readFile(f, 'utf8')));
  await tx(async (db) => {
    // Several replicas start at once; the lock lets them migrate one after another.
    await db.query('select pg_advisory_xact_lock(1)');
    for (const s of sql) await db.query(s);
  });
}
