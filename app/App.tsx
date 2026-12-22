'use client';
import { useEffect, useRef, useState } from 'react';

type Msg = { role: string; content: string };
const usd = (n: number) => (n < 0 ? '-$' : '$') + (Math.abs(n) / 1e6).toFixed(2);
async function api(path: string, body?: any, method = body ? 'POST' : 'GET') {
  const r = await fetch('/api/' + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }), d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error ?? 'Something went wrong'), { status: r.status });
  return d;
}
/** Runs one action at a time and keeps its error message. */
function useAct() {
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const act = async (f: () => Promise<void>) => { setBusy(true); setErr(''); try { await f(); } catch (e: any) { setErr(e.message); } setBusy(false); };
  return { busy, err, act, error: err && <p className="err" role="alert">{err}</p> };
}

export default function App() {
  const [st, setSt] = useState<any>(null), [out, setOut] = useState(false), [tab, setTab] = useState('Chat');
  const load = async () => { try { setSt(await api('state')); setOut(false); } catch (e: any) { if (e.status === 401 || e.status === 403) { setSt(null); setOut(true); } } };
  const waiting = !!st?.rental && st.rental.status !== 'ready';
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!st) return; const t = setInterval(load, waiting ? 3000 : 10000); return () => clearInterval(t); }, [!st, waiting]);
  if (out) return <SignIn done={load} />;
  if (!st) return <main>Loading</main>;
  return <>
    <header><b>Abliteration</b><nav>{['Chat', 'GPU', 'Balance'].map(t => <button key={t} className="tab" aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}>{t}</button>)}</nav>
      <span className="num">{usd(st.user.balance)}</span><button className="tab" onClick={async () => { await api('logout', {}); load(); }}>Sign out</button></header>
    {tab === 'Chat' && <Chat rental={st.rental} rent={() => setTab('GPU')} />}
    {tab === 'GPU' && <Gpu st={st} load={load} />}
    {tab === 'Balance' && <Balance st={st} load={load} />}
  </>;
}

function SignIn({ done }: { done: () => Promise<void> }) {
  const { busy, act, error } = useAct();
  return <main className="narrow"><h1>Abliteration</h1>
    <form onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget), to = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') || 'login'; act(async () => { await api(to, { username: f.get('username'), password: f.get('password') }); await done(); }); }}>
      <label>Username<input name="username" autoComplete="username" autoCapitalize="none" required /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>{error}
      <div className="row"><button className="main" value="login" disabled={busy}>Sign in</button><button value="signup" disabled={busy}>Create account</button></div>
    </form></main>;
}

function Gpu({ st, load }: { st: any; load: () => Promise<void> }) {
  const r = st.rental, { busy, act, error } = useAct(), [models, setModels] = useState<any[] | null>(null), [model, setModel] = useState(''), [hours, setHours] = useState(1);
  useEffect(() => { if (!r) api('models').then(d => { setModels(d); setModel(d.find((m: any) => m.rate)?.id ?? ''); }, () => setModels([])); }, [!r]);
  const stop = <button disabled={busy || r?.status === 'stopping'} onClick={() => act(async () => { await api('stop', {}); await load(); })}>{r?.status === 'stopping' ? 'Stopping' : 'Stop and refund unused time'}</button>;
  if (r?.status === 'ready') return <main><h1>{r.model} is running</h1><p>{Math.max(0, Math.ceil((+new Date(r.started_at) + r.seconds * 1000 - Date.now()) / 60000))} minutes left on a {r.gpu}, {usd(r.rate)} an hour</p>{stop}{error}</main>;
  if (r) return <main><h1>{r.status === 'stopping' ? 'Stopping' : 'Starting'} {r.model}</h1><progress aria-label="Estimated progress" max={1} value={Math.min(.97, r.waited / r.eta)} /><p>Estimate: about {Math.ceil(r.eta / 60)} minutes in total, {Math.floor(r.waited / 60)} min {r.waited % 60} s so far</p>{stop}{error}</main>;
  const m = models?.find(x => x.id === model);
  return <main><h1>Rent a GPU</h1>
    {st.last && <p>Last rental: {st.last.model}, {usd(st.last.cost)}{st.last.error ? `. ${st.last.error}` : ''}</p>}
    {!models ? <p>Loading models</p> : <form onSubmit={e => { e.preventDefault(); act(async () => { await api('rent', { model, hours, rate: m.rate }); await load(); }); }}>
      {models.map(x => <label key={x.id} className="pick"><input type="radio" name="model" checked={model === x.id} disabled={!x.rate} onChange={() => setModel(x.id)} /><span>{x.name}</span><span className="num">{x.rate ? usd(x.rate) + ' an hour' : 'No GPU free'}</span></label>)}
      <label>Hours<select value={hours} onChange={e => setHours(+e.target.value)}>{[1, 2, 4, 8, 12].map(h => <option key={h}>{h}</option>)}</select></label>
      {error}<button className="main" disabled={busy || !m?.rate}>{m?.rate ? `Start for ${usd(m.rate * hours)}` : 'Start'}</button></form>}
  </main>;
}

function Balance({ st, load }: { st: any; load: () => Promise<void> }) {
  const { busy, act, error } = useAct(), [rows, setRows] = useState<any[]>([]), [note, setNote] = useState(''), [copied, setCopied] = useState(false);
  const list = () => api('ledger').then(setRows, () => {});
  useEffect(() => { list(); }, [st.user.balance]);
  return <main><h1>{usd(st.user.balance)}</h1><p>Send SOL or USDC on Solana to this address, then check for deposits.</p>
    <code>{st.user.address}</code>
    <div className="row"><button onClick={() => navigator.clipboard.writeText(st.user.address).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy address'}</button>
      <button className="main" disabled={busy} onClick={() => act(async () => { setNote(''); const d = await api('scan', {}); setNote(d.credited ? `${usd(d.credited)} added` : 'Nothing new yet'); await load(); })}>{busy ? 'Checking' : 'Check for deposits'}</button></div>
    <p role="status">{note}</p>{error}
    {rows.length > 0 && <table><tbody>{rows.map((l, i) => <tr key={i}><td>{l.kind}<small>{l.note}</small></td><td>{new Date(l.created_at).toLocaleString()}</td><td className="num">{usd(l.amount)}</td></tr>)}</tbody></table>}
  </main>;
}

function Chat({ rental, rent }: { rental: any; rent: () => void }) {
  const [chats, setChats] = useState<any[]>([]), [cid, setCid] = useState(''), [msgs, setMsgs] = useState<Msg[]>([]), [text, setText] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const ac = useRef<AbortController | null>(null), end = useRef<HTMLDivElement>(null), ready = rental?.status === 'ready';
  const list = () => api('chats').then(setChats, () => {});
  useEffect(() => { list(); return () => ac.current?.abort(); }, []);
  const open = async (id: string) => { setErr(''); setCid(id); setMsgs([]); if (id) try { setMsgs(await api('chats/' + id)); requestAnimationFrame(() => end.current?.scrollIntoView()); } catch (e: any) { setErr(e.message); } };
  async function send() {
    const v = text.trim(); if (!v || busy || !ready) return;
    const before = msgs, a = ac.current = new AbortController(); let answer = '', id = cid;
    const draw = () => setMsgs([...before, { role: 'user', content: v }, { role: 'assistant', content: answer }]);
    setText(''); setErr(''); setBusy(true); draw(); requestAnimationFrame(() => end.current?.scrollIntoView());
    try {
      const res = await fetch('/api/chat', { method: 'POST', signal: a.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat: cid || undefined, text: v }) });
      if (!res.ok) throw new Error((await res.json()).error);
      const rd = res.body!.getReader(), dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { done, value } = await rd.read(); if (done) break;
        buf += dec.decode(value, { stream: true }); let i;
        while ((i = buf.indexOf('\n')) >= 0) { const o = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (o.chat) id = o.chat; if (o.c) answer += o.c; if (o.error) setErr(o.error); }
        draw();
      }
    } catch (e: any) { if (e.name !== 'AbortError') setErr(e.message); }
    // No answer means the server took the turn back, so the text returns to the box.
    if (answer) setCid(id); else { setMsgs(before); setText(v); }
    setBusy(false); list();
  }
  return <main className="chat">
    <div className="row"><select aria-label="Chat" value={cid} disabled={busy} onChange={e => open(e.target.value)}><option value="">New chat</option>{chats.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}</select>
      {cid && <button disabled={busy} onClick={async () => { await api('chats/' + cid, undefined, 'DELETE').catch(e => setErr(e.message)); open(''); list(); }}>Delete</button>}</div>
    <div className="msgs">{msgs.map((m, i) => <div key={i} className={m.role}>{m.content || '…'}</div>)}<div ref={end} /></div>
    {err && <p className="err" role="alert">{err}</p>}
    {ready ? <form className="row" onSubmit={e => { e.preventDefault(); send(); }}><textarea rows={2} aria-label="Message" placeholder={'Message ' + rental.model} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
      {busy ? <button type="button" onClick={() => ac.current?.abort()}>Stop</button> : <button className="main" disabled={!text.trim()}>Send</button>}</form>
      : <p>{rental ? 'Your model is not ready yet.' : 'No model is running.'} <button onClick={rent}>{rental ? 'See progress' : 'Rent a GPU'}</button></p>}
  </main>;
}
