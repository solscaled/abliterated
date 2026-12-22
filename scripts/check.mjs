// Tests the main path with the fake GPU. Start `npm run mock` and the app with MOCK_GPU=1 first.
// Usage: npm run check [-- http://localhost:3000]
import pg from 'pg';
const site = process.argv[2] ?? 'http://localhost:3000', name = 'check' + Date.now().toString(36);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
let bad = 0; const t = (what, ok, got) => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', what, ok ? '' : JSON.stringify(got)?.slice(0, 300)); };
const client = () => { let cookie = ''; return async (path, body, extra = {}) => {
  const r = await fetch(`${site}/api/${path}`, { method: body ? 'POST' : 'GET', headers: { cookie, 'content-type': 'application/json', ...extra }, body: body && JSON.stringify(body) });
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie; const text = await r.text();
  try { return { s: r.status, d: JSON.parse(text) }; } catch { return { s: r.status, d: text.trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return l; } }) }; }
}; };
const until = async f => { let st; for (let i = 0; i < 60; i++) { st = (await a('state')).d; if (f(st)) break; await new Promise(z => setTimeout(z, 500)); } return st; };
const a = client(), b = client(), me = { username: name, password: 'localtest1' };

t('sign up', (await a('signup', me)).s === 200); await b('signup', { ...me, username: name + 'b' });
t('sign in', (await a('login', me)).s === 200);
t('wrong password refused', (await client()('login', { ...me, password: 'wrong-one' })).s === 401);
t('signed out sees nothing', (await client()('state')).s === 401);
t('other sites refused', (await a('stop', {}, { origin: 'https://example.com' })).s === 403);
const models = (await a('models')).d, m = models.find(x => x.rate), order = { model: m?.id, hours: 1, rate: m?.rate };
t('two models', models.length === 2 && !!m, models);
t('no balance, no GPU', (await a('rent', order)).s === 402);
await db.query("WITH u AS (UPDATE users SET balance=5000000 WHERE username=$1 RETURNING id) INSERT INTO ledger(user_id,amount,kind,ref) SELECT id,5000000,'test',$1 FROM u", [name]);
t('price protection', (await a('rent', { ...order, rate: 1 })).s === 409);
const two = await Promise.all([a('rent', order), a('rent', order)]);
t('one GPU at a time', two.map(x => x.s).sort().join() === '200,409', two);
let st = await until(s => s.rental?.status === 'ready'); t('model ready', st.rental?.status === 'ready', st);
const say = async (text, chat) => { const l = (await a('chat', { text, chat })).d; const x = Array.isArray(l) ? l : [l]; return { id: x[0].chat, text: x.map(e => e.c ?? '').join(''), error: x.find(e => e.error)?.error }; };
const one = await say('hello there'); t('chat replies', one.text.endsWith('hello there'), one);
const flaky = await say('FLAKY hi', one.id); t('retries a 503', flaky.text.endsWith('FLAKY hi') && !flaky.error, flaky);
t('failed message is taken back', !!(await say('DOWN', one.id)).error && (await a('chats/' + one.id)).d.length === 4);
t('others cannot read it', (await b('chats/' + one.id)).s === 404);
await a('stop', {}); st = await until(s => !s.rental);
t('unused time refunded exactly', !st.rental && st.user.balance === 5e6 - st.last.cost && st.last.cost < m.rate / 10, st);
const sum = (await db.query('SELECT sum(amount)::float8 n FROM ledger l JOIN users u ON u.id=l.user_id WHERE username=$1', [name])).rows[0].n;
t('ledger matches balance', sum === st.user.balance, sum);
await db.query('DELETE FROM users WHERE username=ANY($1)', [[name, name + 'b']]); await db.end();
console.log(bad ? bad + ' failed' : 'all passed'); process.exit(bad ? 1 : 0);
