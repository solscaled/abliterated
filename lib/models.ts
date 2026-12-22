export type Model = { id: string; name: string; repo: string; files: string[]; sizeGb: number };
export const MODELS: Model[] = [
  { id: 'qwen3.5-9b', name: 'Qwen3.5 9B', repo: 'mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF', files: ['Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf'], sizeGb: 5.6 },
  { id: 'gemma4-e4b', name: 'Gemma 4 E4B', repo: 'llmfan46/gemma-4-E4B-it-ultra-uncensored-heretic-GGUF', files: ['gemma-4-E4B-it-ultra-uncensored-heretic-Q4_K_M.gguf'], sizeGb: 5.3 },
];
/** Weights plus room for context and compute buffers. */
export const needVram = (sizeGb: number) => Math.ceil(sizeGb * 1.03 + 1.6);
export const ctxFor = (vram: number, sizeGb: number) => { const f = vram - sizeGb - 1.5; return f > 7 ? 32768 : f > 3 ? 16384 : 8192; };
/** A rough guess, in seconds, from renting to ready: finding a host, downloading, then loading into GPU memory. */
export const guessStart = (sizeGb: number) => Math.round(20 + sizeGb * 8000 / 450 + sizeGb);
/** Cheapest free GPU that fits. A verified host wins unless it costs over twice as much as a community one. */
export function pickGpu<T extends { vram: number; free: number; usdHour: number; tier: string }>(gpus: T[], sizeGb: number): T | undefined {
  const fit = gpus.filter(g => g.free > 0 && g.vram >= needVram(sizeGb)).sort((a, b) => a.usdHour - b.usdHour);
  const v = fit.find(g => g.tier === 'verified'); return v && v.usdHour <= fit[0].usdHour * 2 ? v : fit[0];
}
