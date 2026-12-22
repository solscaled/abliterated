import { createNosanaClient, createWalletFromBytes } from '@nosana/kit';
import { PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { treasury, balances, buyNos, send, NOS, depositKey, sweep, RPC } from './wallet';
import { q } from './db';
const g = globalThis as any;
export async function nosana(): Promise<any> {
  if (process.env.MOCK_GPU && process.env.VERCEL !== '1') return (await import('../scripts/mock')).mock;
  return g.__nos ??= (async () => {
    const c: any = createNosanaClient('mainnet' as any, { solana: { rpcEndpoint: RPC() } } as any);
    c.wallet = await createWalletFromBytes(treasury().secretKey); return c;
  })().catch((e: any) => { g.__nos = undefined; throw e; });
}
export const vaultAddress = async (): Promise<string> => g.__vault ??= (await (await nosana()).api.deployments.vaults.create()).address;
export type Gpu = { market: string; name: string; tier: string; vram: number; free: number; usdHour: number; nosSec: number };
const VRAM: Record<string, number> = { '3090': 24, '4090': 24, '5090': 32, '3080': 10, '4070': 12, '5070': 12, '4080': 16, '5080': 16, a4000: 16, a5000: 24, a6000: 48, a40: 48, '6000-ada': 48, 'a100-40gb': 40, 'a100-80gb': 80, h100: 80, pro6000: 96, '3060': 8, '3070': 8, '4060': 8 };
export async function gpus(): Promise<Gpu[]> {
  if (g.__gpus && Date.now() - g.__gpus.at < 45000) return g.__gpus.v;
  if (g.__gpusP) return g.__gpusP;
  g.__gpusP = (async () => {
    const [res, chain] = await Promise.all([
      fetch('https://api.nosana.com/api/markets/', { signal: AbortSignal.timeout(10000) }).then(r => r.json()) as Promise<any[]>,
      nosana().then(c => c.jobs.markets()) as Promise<any[]>]);
    const idle = new Map(chain.map(m => [String(m.address), Number(m.queueType) === 1 ? (m.queue?.length ?? 0) : 0]));
    const v: Gpu[] = [];
    for (const m of res) {
      const k = m.slug.replace(/^nvidia-/, '').replace(/-community$/, '');
      const vram = VRAM[k]; if (!vram || !(m.usd_reward_per_hour > 0) || m.client) continue;
      v.push({ market: m.address, name: m.name.replace(/^NVIDIA /, '').replace(/ Community$/i, ''), tier: m.type === 'COMMUNITY' ? 'community' : 'verified', vram, free: idle.get(m.address) ?? 0, usdHour: m.usd_reward_per_hour * 1.1, nosSec: m.nos_job_price_per_second });
    }
    v.sort((a, b) => a.usdHour - b.usdHour); g.__gpus = { v, at: Date.now() }; return v;
  })().finally(() => { g.__gpusP = undefined; });
  return g.__gpusP;
}
/** Price per hour in millionths of a dollar, with the optional fee from FEE_PERCENT. */
export const rateMicro = (x: Gpu) => Math.ceil(x.usdHour * (1 + (Number(process.env.FEE_PERCENT) || 0) / 100) * 1e6);
export function jobDef(r: { repo: string; files: string[]; model: string; api_key: string; vram: number }, ctx: number) {
  return { version: '0.1', type: 'container', meta: { trigger: 'api', system_requirements: { required_vram: r.vram } }, ops: [{ type: 'container/run', id: 'llm', args: {
    image: 'ghcr.io/ggml-org/llama.cpp:server-cuda@sha256:f3feddbffb9b4965fd177ab8ac7d979edf5e27fa0b772da15046bec34f50d384', gpu: true,
    cmd: ['--model', '/models/' + r.files[0], '--alias', 'model', '--host', '0.0.0.0', '--port', '8080', '--api-key', r.api_key, '--ctx-size', String(ctx), '--n-gpu-layers', '99', '--parallel', '1', '--jinja', '--no-webui'],
    expose: [{ port: 8080, health_checks: [{ type: 'http', path: '/health', method: 'GET', expected_status: 200, continuous: true, interval_seconds: 5, timeout_seconds: 10, failure_threshold: 6 }] }],
    resources: [{ type: 'HF', repo: r.repo, files: r.files, target: '/models' }] } }] };
}
const VAULT_SOL = 0.012; // covers job account rent and network fees; the rent comes back
/** Tops the shared vault up to `nos` NOS, buying it if the treasury is short. Caller holds the 'vault' lock. */
export async function fundVault(nos: number) {
  if (process.env.MOCK_GPU && process.env.VERCEL !== '1') return;
  const T = treasury(), v = new PublicKey(await vaultAddress());
  let [vb, tb] = await Promise.all([balances(v), balances(T.publicKey)]);
  const needNos = Math.max(0, nos - vb.nos), needSol = vb.sol < VAULT_SOL / 2 ? VAULT_SOL - vb.sol : 0;
  if (!needNos && !needSol) return;
  if (needNos > tb.nos) {
    try { await buyNos(needNos - tb.nos); }
    catch (e: any) {
      if (!/out of funds/.test(e.message)) throw e;
      for (const d of await q('SELECT DISTINCT user_id FROM deposits WHERE usd>0')) {
        const b = await balances(depositKey(d.user_id).publicKey);
        if (b.sol > 0.001 || b.usdc > 0) await sweep(d.user_id).catch(e => console.error('sweep', e.message));
      }
      await buyNos(needNos - tb.nos);
    }
  }
  const t = new Transaction(), mint = new PublicKey(NOS), dst = getAssociatedTokenAddressSync(mint, v, true);
  if (needSol) t.add(SystemProgram.transfer({ fromPubkey: T.publicKey, toPubkey: v, lamports: Math.ceil(needSol * 1e9) }));
  if (needNos) t.add(createAssociatedTokenAccountIdempotentInstruction(T.publicKey, dst, v, mint), createTransferInstruction(getAssociatedTokenAddressSync(mint, T.publicKey), dst, T.publicKey, BigInt(Math.ceil(needNos * 1e6))));
  await send(t, [T]);
}
