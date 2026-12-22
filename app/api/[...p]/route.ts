import { after } from 'next/server';
import { q, one, tx, Err } from '@/lib/db';
import { user, hashPw, checkPw, newSession, endSession, clearCookie, limit, type User } from '@/lib/auth';
import { MODELS, pickGpu, guessStart, ctxFor } from '@/lib/models';
import { gpus, rateMicro } from '@/lib/nosana';
import { scan, sweep, ensureAddress } from '@/lib/wallet';
import * as R from '@/lib/rentals';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const J = (d: any, init?: ResponseInit) => Response.json(d, { ...init, headers: { 'cache-control': 'no-store', ...(init?.headers as any) } });
const id = (s: any) => { if (!/^[0-9a-f-]{36}$/.test(s ?? '')) throw new Err(404, 'Not found'); return s as string; };
const ip = (r: Request) => r.headers.get('x-vercel-forwarded-for') ?? r.headers.get('x-forwarded-for')?.split(',')[0] ?? 'local';

async function handle(req: Request, p: string[]) {
  const m = req.method, k = `${m} ${p[0]}`;
  if (m !== 'GET') { const o = req.headers.get('origin'); if (o && new URL(o).host !== req.headers.get('host')) throw new Err(403, 'Bad origin'); }
  const body: any = m === 'GET' ? {} : await req.json().catch(() => ({}));

  if (k === 'POST signup') {
    const name = String(body.username ?? '').trim().toLowerCase(), pw = String(body.password ?? '');
    if (!/^[a-z0-9_]{3,20}$/.test(name)) throw new Err(400, 'Username: 3 to 20 letters, numbers or _');
    if (pw.length < 8 || pw.length > 200) throw new Err(400, 'Password: at least 8 characters');
    await limit('signup:' + ip(req), 20, 60);
    const u = await one('INSERT INTO users(username,pass) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id', [name, await hashPw(pw)]);
    if (!u) throw new Err(409, 'That username is taken');
    await ensureAddress(u.id);
    return J({ ok: true }, { headers: { 'set-cookie': await newSession(u.id) } });
  }
  if (k === 'POST login') {
    const name = String(body.username ?? '').trim().toLowerCase().slice(0, 50), pw = String(body.password ?? '').slice(0, 200);
    await limit('login:' + ip(req), 30, 15); await limit('login:' + name + ':' + ip(req), 10, 15);
    const u = await one('SELECT id,pass,locked FROM users WHERE username=$1', [name]);
    if (!await checkPw(pw, u?.pass) || !u) throw new Err(401, 'Wrong username or password');
    if (u.locked) throw new Err(403, 'This account is locked');
    return J({ ok: true }, { headers: { 'set-cookie': await newSession(u.id) } });
  }
  if (k === 'POST logout') { await endSession(req); return J({ ok: true }, { headers: { 'set-cookie': clearCookie } }); }
  if (k === 'GET cron') { // finishes rentals while nobody has the page open
    if (!process.env.CRON_SECRET || req.headers.get('authorization') !== 'Bearer ' + process.env.CRON_SECRET) throw new Err(401, 'No');
    await R.syncAll(); await q("DELETE FROM attempts WHERE at<now()-interval '1 day'"); await q('DELETE FROM auth_sessions WHERE expires<now()');
    return J({ ok: true });
  }

  const u = await user(req);
  if (k === 'GET state') {
    const [r, last] = await Promise.all([R.active(u.id), one('SELECT * FROM rentals WHERE user_id=$1 AND settled ORDER BY created_at DESC LIMIT 1', [u.id])]);
    if (r) after(() => R.sync(r.id));
    return J({ user: { username: u.username, balance: u.balance, address: u.deposit_address }, rental: R.view(r) ?? null, last: R.view(last) ?? null });
  }
  if (k === 'GET models') {
    const g = await gpus();
    return J(MODELS.map(x => { const gpu = pickGpu(g, x.sizeGb); return { id: x.id, name: x.name, rate: gpu ? rateMicro(gpu) : null, eta: guessStart(x.sizeGb) }; }));
  }
  if (k === 'POST rent') { const r = await R.create(u, body); after(() => R.sync(r.id)); return J(R.view(r)); }
  if (k === 'POST stop') { const r = await R.active(u.id); if (!r) throw new Err(404, 'No GPU running'); await R.stop(r.id); return J({ ok: true }); }
  if (k === 'POST scan') {
    await limit('scan:' + u.id, 60, 10);
    const n = await scan(u.id); if (n) after(() => sweep(u.id).catch(e => console.error('sweep', e.message))); // tried again when a rental needs the money
    return J({ credited: n ?? 0 });
  }
  if (k === 'GET ledger') return J(await q('SELECT amount,kind,note,created_at FROM ledger WHERE user_id=$1 ORDER BY id DESC LIMIT 50', [u.id]));
  if (k === 'GET chats' && !p[1]) return J(await q('SELECT id,title FROM chats WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 300', [u.id]));
  if (k === 'GET chats') {
    const c = await one('SELECT id FROM chats WHERE id=$1 AND user_id=$2', [id(p[1]), u.id]); if (!c) throw new Err(404, 'Not found');
    return J(await q('SELECT role,content FROM messages WHERE chat_id=$1 ORDER BY id', [c.id]));
  }
  if (k === 'DELETE chats') { await q('DELETE FROM chats WHERE id=$1 AND user_id=$2', [id(p[1]), u.id]); return J({ ok: true }); }
  if (k === 'POST chat') return send(req, u, body);
  throw new Err(404, 'Not found');
}

const BLIP = new Set([404, 408, 429, 502, 503, 504]), WAITS = [250, 500, 1000, 1500, 2000, 3000, 3000, 3000];
/** The provider's tunnel sometimes refuses a single request while the GPU is fine. Nothing has been generated at that point, so trying again is safe. */
async function reach(signal: AbortSignal, go: () => Promise<Response>) {
  for (let i = 0; ; i++) {
    let res: Response | undefined, err: any; try { res = await go(); } catch (e) { err = e; }
    if (signal.aborted || i >= WAITS.length || (res && !BLIP.has(res.status))) { if (res) return res; throw err; }
    await res?.body?.cancel().catch(() => {}); await new Promise(z => setTimeout(z, WAITS[i]));
  }
}
/** Sends one message to the user's GPU. Streams back lines of JSON: {chat}, then {c: text}, or {error}. */
async function send(req: Request, u: User, b: any) {
  const text = String(b.text ?? '').trim();
  if (!text || text.length > 200000) throw new Err(400, 'Message is empty or too long');
  const r = await R.active(u.id);
  if (!r || r.status !== 'ready' || r.stop_requested) throw new Err(409, 'Start a GPU to chat');
  let cid = b.chat ? id(b.chat) : '';
  if (cid) { if (!await one('SELECT 1 FROM chats WHERE id=$1 AND user_id=$2', [cid, u.id])) throw new Err(404, 'Not found'); }
  else cid = (await one('INSERT INTO chats(user_id,title) VALUES($1,$2) RETURNING id', [u.id, text.replace(/\s+/g, ' ').slice(0, 60)])).id;
  const mine = await one("INSERT INTO messages(chat_id,role,content) VALUES($1,'user',$2) RETURNING id", [cid, text]);
  const hist = await q("SELECT role,content FROM messages WHERE chat_id=$1 AND content<>'' ORDER BY id", [cid]);
  const reply = await one("INSERT INTO messages(chat_id,role) VALUES($1,'assistant') RETURNING id", [cid]);
  await q('UPDATE chats SET updated_at=now() WHERE id=$1', [cid]);
  // Keep the newest turns that fit, leaving about a third of the context for the answer.
  let room = ctxFor(r.vram, r.size_gb) * 2; const messages: any[] = [];
  for (const h of hist.reverse()) { if (messages.length && room < h.content.length) break; messages.unshift(h); room -= h.content.length; }
  while (messages.length > 1 && messages[0].role !== 'user') messages.shift();

  const ac = new AbortController(); req.signal.addEventListener('abort', () => ac.abort());
  let content = '', last = Date.now(); const save = () => q('UPDATE messages SET content=$2 WHERE id=$1', [reply.id, content]), enc = new TextEncoder();
  return new Response(new ReadableStream({
    async start(out) {
      const emit = (o: any) => { try { out.enqueue(enc.encode(JSON.stringify(o) + '\n')); } catch {} };
      emit({ chat: cid });
      try {
        const res = await reach(ac.signal, () => fetch(r.endpoint + '/v1/chat/completions', { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + r.api_key },
          body: JSON.stringify({ model: 'model', stream: true, messages, cache_prompt: true, chat_template_kwargs: { enable_thinking: false } }) }));
        if (!res.ok || !res.body) throw new Error(BLIP.has(res.status) ? 'The GPU is not answering right now. Send it again in a moment.' : `The model returned an error (${res.status})`);
        const dec = new TextDecoder(); let buf = '';
        for await (const chunk of res.body as any) {
          buf += dec.decode(chunk, { stream: true }); let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!l.startsWith('data:') || l.endsWith('[DONE]')) continue;
            const e = JSON.parse(l.slice(5)); if (e.error) throw new Error('The model returned an error');
            const c = e.choices?.[0]?.delta?.content; if (c) { content += c; emit({ c }); }
          }
          if (Date.now() - last > 1000) { last = Date.now(); await save(); }
        }
      } catch (e: any) {
        if (!ac.signal.aborted) emit({ error: /^The (model|GPU)/.test(e.message) ? e.message : 'Lost connection to the GPU' });
      }
      // Nothing was answered: take the turn back, so no empty reply stays in the history.
      if (content) await save().catch(() => {});
      else await tx(async c => { await c.query('DELETE FROM messages WHERE chat_id=$1 AND id>=$2', [cid, mine.id]); await c.query('DELETE FROM chats WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM messages WHERE chat_id=$1)', [cid]); }).catch(() => {});
      try { out.close(); } catch {}
    }, cancel() { ac.abort(); },
  }), { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' } });
}

const run = async (req: Request, ctx: { params: Promise<{ p: string[] }> }) => {
  try { return await handle(req, (await ctx.params).p); }
  catch (e: any) { if (e instanceof Err) return J({ error: e.message }, { status: e.status }); console.error(e); return J({ error: 'Something went wrong' }, { status: 500 }); }
};
export { run as GET, run as POST, run as DELETE };
