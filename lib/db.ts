import pg from 'pg';
pg.types.setTypeParser(20, Number); // micro-dollars stay far below 2^53
const g = globalThis as any;
export const pool: pg.Pool = g.__pool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_CA ? { ca: process.env.DATABASE_CA } : undefined, max: 8, idleTimeoutMillis: 20000, connectionTimeoutMillis: 10000 });
export const q = async <T = any>(sql: string, args: any[] = []) => (await pool.query(sql, args)).rows as T[];
export const one = async <T = any>(sql: string, args: any[] = []) => (await q<T>(sql, args))[0] as T | undefined;
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}
/** Runs fn only if nobody else holds the lock; returns undefined otherwise. Callers are re-driven by polling. */
export async function tryLock<T>(key: string, fn: () => Promise<T>): Promise<T | undefined> {
  return tx(async c => {
    const r = await c.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) ok', [key]);
    return r.rows[0].ok ? fn() : undefined;
  });
}
/** Moves money and writes the ledger together. Returns false if already applied or the balance is too low. */
export async function money(c: pg.PoolClient, userId: number, amount: number, kind: string, ref: string, note?: string) {
  const l = await c.query('INSERT INTO ledger(user_id,amount,kind,ref,note) VALUES($1,$2,$3,$4,$5) ON CONFLICT(kind,ref) DO NOTHING RETURNING id', [userId, amount, kind, ref, note ?? null]);
  if (!l.rowCount) return false;
  const u = await c.query('UPDATE users SET balance=balance+$2 WHERE id=$1 AND balance+$2>=0 RETURNING balance', [userId, amount]);
  if (!u.rowCount) throw new Err(402, 'Not enough balance');
  return true;
}
export class Err extends Error { constructor(public status: number, m: string) { super(m); } }
