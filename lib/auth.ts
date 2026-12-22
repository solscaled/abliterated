import { randomBytes, scrypt as _s, timingSafeEqual, createHash } from 'crypto';
import { promisify } from 'util';
import { one, q, Err } from './db';
const scrypt = promisify(_s) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export const COOKIE = 'abl';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export async function hashPw(p: string) { const s = randomBytes(16); return s.toString('hex') + ':' + (await scrypt(p, s, 64)).toString('hex'); }
const DUMMY = '00'.repeat(16) + ':' + '00'.repeat(64);
export async function checkPw(p: string, h = DUMMY) { const [s, k] = h.split(':'); return timingSafeEqual(await scrypt(p, Buffer.from(s, 'hex'), 64), Buffer.from(k, 'hex')); }
export async function newSession(userId: number) {
  const t = randomBytes(32).toString('base64url');
  await q("INSERT INTO auth_sessions VALUES($1,$2,now()+interval '30 days')", [sha(t), userId]);
  return `${COOKIE}=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${process.env.NODE_ENV === 'production' && !process.env.INSECURE_COOKIE ? '; Secure' : ''}`;
}
export const clearCookie = `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
const tok = (req: Request) => req.headers.get('cookie')?.match(/(?:^|; )abl=([^;]+)/)?.[1];
export const endSession = async (req: Request) => { const t = tok(req); if (t) await q('DELETE FROM auth_sessions WHERE token_hash=$1', [sha(t)]); };
export type User = { id: number; username: string; locked: boolean; balance: number; deposit_address: string | null };
export async function user(req: Request): Promise<User> {
  const t = tok(req); if (!t) throw new Err(401, 'Sign in');
  const u = await one<User>('SELECT u.id,username,locked,balance,deposit_address FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=$1 AND expires>now()', [sha(t)]);
  if (!u) throw new Err(401, 'Sign in');
  if (u.locked) throw new Err(403, 'This account is locked');
  return u;
}
export async function limit(key: string, max: number, minutes: number) {
  const r = await one("SELECT count(*)::int n FROM attempts WHERE key=$1 AND at>now()-make_interval(mins=>$2)", [key, minutes]);
  if (r.n >= max) throw new Err(429, 'Too many attempts. Try again later.');
  await q('INSERT INTO attempts(key) VALUES($1)', [key]);
}
