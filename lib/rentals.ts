import { randomBytes } from 'crypto';
import { q, one, tx, money, tryLock, Err } from './db';
import { nosana, gpus, rateMicro, jobDef, fundVault, vaultAddress } from './nosana';
import { MODELS, ctxFor, guessStart, pickGpu } from './models';
import type { User } from './auth';
export type Rental = any;
const START_LIMIT_MIN = 40;
export const active = (userId: number) => one<Rental>('SELECT * FROM rentals WHERE user_id=$1 AND NOT settled', [userId]);
export const view = (r?: Rental) => r && ({ id: r.id, status: r.stop_requested && !r.settled ? 'stopping' : r.status, gpu: r.gpu, model: r.model, rate: r.rate, seconds: r.seconds, cost: r.cost, eta: r.eta, waited: Math.round((Date.now() - +new Date(r.created_at)) / 1000), started_at: r.started_at, error: r.error });

export async function create(u: User, b: any) {
  const hours = Number(b.hours), m = MODELS.find(m => m.id === b.model);
  if (![1, 2, 4, 8, 12].includes(hours)) throw new Err(400, 'Pick 1, 2, 4, 8 or 12 hours');
  if (!m) throw new Err(400, 'Unknown model');
  const g = pickGpu(await gpus(), m.sizeGb);
  if (!g) throw new Err(409, `No GPU is free for ${m.name} right now. Try again later.`);
  const rate = rateMicro(g), prepaid = rate * hours;
  // The price the user saw is the most they can be charged; if the cheap GPU went meanwhile, ask again.
  if (b.rate && rate > Number(b.rate)) throw new Err(409, 'The price just changed. Check it and press Start again.');
  try {
    return await tx(async c => {
      const r = (await c.query('INSERT INTO rentals(user_id,gpu,market,vram,model,repo,files,size_gb,rate,seconds,prepaid,api_key,eta) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *',
        [u.id, g.name, g.market, g.vram, m.name, m.repo, JSON.stringify(m.files), m.sizeGb, rate, hours * 3600, prepaid, randomBytes(24).toString('hex'), guessStart(m.sizeGb)])).rows[0];
      await money(c, u.id, -prepaid, 'rental', r.id, `${g.name}, ${hours}h`);
      return r;
    });
  } catch (e: any) { if (e.code === '23505') throw new Err(409, 'You already have a GPU running'); throw e; }
}
async function settle(r: Rental, end: Date, error?: string) {
  const used = r.started_at ? Math.max(0, Math.min(r.seconds, (end.getTime() - new Date(r.started_at).getTime()) / 1000)) : 0;
  // A model that never came up is free.
  const cost = !r.ready_at && error ? 0 : Math.min(r.prepaid, Math.ceil(r.rate * used / 3600));
  await tx(async c => {
    const x = await c.query("UPDATE rentals SET settled=true,status=$2,ended_at=$3,cost=$4,error=$5 WHERE id=$1 AND NOT settled", [r.id, error ? 'failed' : 'ended', end, cost, error ?? null]);
    if (x.rowCount && r.prepaid > cost) await money(c, r.user_id, r.prepaid - cost, 'refund', r.id, 'Unused time');
  });
}
/** Moves a rental forward by one step. Safe to call from any request, any number of times. */
export async function sync(id: string): Promise<void> {
  await tryLock('rental:' + id, async () => {
    const r = await one<Rental>('SELECT * FROM rentals WHERE id=$1', [id]);
    if (!r || r.settled) return;
    try { await step(r); await q('UPDATE rentals SET error=NULL WHERE id=$1 AND NOT settled AND error IS NOT NULL', [id]); }
    catch (e: any) {
      console.error('rental', id, e.message);
      await q('UPDATE rentals SET error=$2 WHERE id=$1 AND NOT settled', [id, e.message.slice(0, 200)]);
      // The on-chain timeout has ended the job by now, whatever the provider API says.
      const cap = r.started_at ? +new Date(r.started_at) + r.seconds * 1000 : +new Date(r.created_at) + r.seconds * 1000 + 3600e3;
      if (r.start_sent && Date.now() > cap + 300e3) await settle(r, new Date(cap));
      if (!r.start_sent && Date.now() - new Date(r.created_at).getTime() > 5 * 60e3) await settle(r, new Date(), 'Could not start the GPU');
    }
  });
}
async function step(r: Rental) {
  const c = await nosana();
  if (r.stop_requested && !r.start_sent) return settle(r, new Date());
  if (!r.deployment_id) {
    const d = await c.api.deployments.create({ name: 'abl-' + r.id.slice(0, 8), market: r.market, replicas: 1, timeout: r.seconds / 60, strategy: 'SIMPLE', confidential: true, vault: await vaultAddress(), job_definition: jobDef(r, ctxFor(r.vram, r.size_gb)) });
    r.deployment_id = d.id; r.endpoint = d.endpoints[0]?.url;
    await q('UPDATE rentals SET deployment_id=$2,endpoint=$3 WHERE id=$1', [r.id, r.deployment_id, r.endpoint]);
  }
  if (!r.start_sent) {
    const g = (await gpus()).find(x => x.market === r.market);
    if (!g) throw new Error('market unavailable');
    const ok = await tryLock('vault', async () => {
      // Reserve for this job plus any started job that has not been posted on-chain yet.
      const others = (await one('SELECT coalesce(sum(seconds),0)::int s FROM rentals WHERE NOT settled AND start_sent AND job IS NULL AND id<>$1', [r.id])).s;
      await fundVault(g.nosSec * (r.seconds + others) * 1.02 + 0.01);
      // Marked before the call: if we crash in between, the rental is treated as possibly live and gets checked.
      await q('UPDATE rentals SET start_sent=true WHERE id=$1', [r.id]);
      const d = await c.api.deployments.get(r.deployment_id);
      try { await d.start(); } catch (e) { await q('UPDATE rentals SET start_sent=false WHERE id=$1', [r.id]); throw e; }
      return true;
    });
    if (ok) await q("UPDATE rentals SET status='queued' WHERE id=$1", [r.id]);
    return;
  }
  const d = await c.api.deployments.get(r.deployment_id);
  const jobs = (await d.getJobs()).jobs ?? [], jid = jobs[0]?.job ?? jobs[0]?.address ?? jobs[0]?.id;
  if (jid && !r.job) { r.job = String(jid); await q('UPDATE rentals SET job=$2 WHERE id=$1', [r.id, r.job]); }
  let end: Date | undefined, jobState: number | undefined;
  if (r.job) {
    const j: any = await c.jobs.get(r.job).catch(() => null);
    if (j) {
      jobState = Number(j.state);
      if (Number(j.timeStart) > 0 && !r.started_at) { r.started_at = new Date(Number(j.timeStart) * 1000); await q("UPDATE rentals SET started_at=$2,status=CASE WHEN ready_at IS NULL THEN 'loading' ELSE 'ready' END WHERE id=$1", [r.id, r.started_at]); }
      if (Number(j.timeEnd) > 0 && jobState >= 2) end = new Date(Number(j.timeEnd) * 1000);
    }
  }
  const dead = ['STOPPED', 'ERROR', 'ARCHIVED'].includes(d.status) || end;
  if (dead) return settle(r, end ?? new Date(), r.stop_requested || r.ready_at ? undefined : 'The GPU stopped before the model loaded');
  if (r.stop_requested) { if (d.status !== 'STOPPING' && d.status !== 'STARTING') await d.stop(); return; }
  if (d.status === 'INSUFFICIENT_FUNDS') { await q("UPDATE rentals SET start_sent=false WHERE id=$1", [r.id]); return; }
  const online = await fetch(r.endpoint + '/health', { signal: AbortSignal.timeout(4000) }).then(x => x.ok).catch(() => false);
  // The model can answer before the provider reports a start time. Ready is final, and paid time then starts now.
  if (online && !r.ready_at) await q("UPDATE rentals SET ready_at=now(),started_at=COALESCE(started_at,now()),status='ready' WHERE id=$1", [r.id]);
  else if (!r.ready_at && Date.now() - new Date(r.created_at).getTime() > START_LIMIT_MIN * 60e3) { await q('UPDATE rentals SET stop_requested=true WHERE id=$1', [r.id]); }
}
export async function stop(id: string) { await q('UPDATE rentals SET stop_requested=true WHERE id=$1 AND NOT settled', [id]); await sync(id); }
export async function syncAll() { for (const r of await q('SELECT id FROM rentals WHERE NOT settled ORDER BY created_at LIMIT 50')) await sync(r.id); }
