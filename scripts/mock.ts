// Fake GPU provider for local tests only (MOCK_GPU=1). Real market data, fake jobs, model served by scripts/mock-llm.mjs.
import { createNosanaClient } from '@nosana/kit';
const g = globalThis as any; const deps: Map<string, any> = g.__mockdeps ??= new Map(); const real: any = createNosanaClient('mainnet' as any);
const now = () => Math.floor(Date.now() / 1000);
const wrap = (s: any) => ({ ...s, start: async () => { s.status = 'RUNNING'; s.t0 = now() + 2; }, stop: async () => { s.status = 'STOPPED'; s.end = now(); }, getJobs: async () => ({ jobs: s.t0 ? [{ job: s.id }] : [] }) });
export const mock: any = { api: { deployments: { vaults: { create: async () => ({ address: '11111111111111111111111111111111' }) },
  create: async (d: any) => { if (!d.confidential) throw new Error('must be confidential'); const id = 'mock' + Math.random().toString(36).slice(2); const s = { id, status: 'DRAFT', endpoints: [{ url: process.env.MOCK_LLM ?? 'http://localhost:4999' }] }; deps.set(id, s); return wrap(s); },
  get: async (id: string) => wrap(deps.get(id)) } }, jobs: { markets: () => real.jobs.markets(), get: async (id: string) => { const s = deps.get(id); return { state: s.end ? 2 : now() >= s.t0 ? 1 : 0, timeStart: now() >= s.t0 ? s.t0 : 0, timeEnd: s.end ?? 0 }; } } };
