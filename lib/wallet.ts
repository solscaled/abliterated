import { createHmac } from 'crypto';
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction } from '@solana/spl-token';
import { q, tx, money, tryLock } from './db';
export const SOL = 'So11111111111111111111111111111111111111112';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const NOS = 'nosXBVoaCTtYdLvKY6Csb4AC8JCdQKKAaWYtx2ZMoo7';
const g = globalThis as any;
export const conn: Connection = g.__conn ??= new Connection(process.env.RPC_URL || 'https://api.mainnet-beta.solana.com', 'confirmed');
export const treasury = () => (g.__treasury ??= Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.TREASURY_KEY!)))) as Keypair;
/** Deposit keys are derived, never stored. Losing MASTER_SEED loses access to unswept deposits. */
export const depositKey = (userId: number) => Keypair.fromSeed(createHmac('sha256', Buffer.from(process.env.MASTER_SEED!, 'hex')).update('deposit:' + userId).digest());
export const RPC = () => process.env.RPC_URL || 'https://api.mainnet-beta.solana.com';
const JUP = 'https://lite-api.jup.ag';
const usdcAta = (k: PublicKey) => getAssociatedTokenAddressSync(new PublicKey(USDC), k);
export async function prices(): Promise<{ sol: number; nos: number }> {
  if (g.__px && Date.now() - g.__px.at < 30000) return g.__px;
  const r = await fetch(`${JUP}/price/v3?ids=${SOL},${NOS}`, { signal: AbortSignal.timeout(8000) });
  const d: any = await r.json(); const sol = d[SOL]?.usdPrice, nos = d[NOS]?.usdPrice;
  if (!(sol > 0) || !(nos > 0)) throw new Error('price feed unavailable');
  g.__px = { sol, nos, at: Date.now() }; return g.__px;
}
/** Reads SOL, USDC and NOS in one request. A failed read throws; only a missing account counts as zero. */
export async function balances(k: PublicKey) {
  const ata = (m: string) => getAssociatedTokenAddressSync(new PublicKey(m), k, true);
  const [a, u, n] = await conn.getMultipleAccountsInfo([k, ata(USDC), ata(NOS)]);
  const amt = (x: typeof u) => x ? Number(x.data.readBigUInt64LE(64)) / 1e6 : 0;
  return { sol: (a?.lamports ?? 0) / LAMPORTS_PER_SOL, usdc: amt(u), nos: amt(n) };
}
export async function send(t: Transaction, signers: Keypair[]) {
  const bh = await conn.getLatestBlockhash(); t.recentBlockhash = bh.blockhash; t.feePayer = signers[0].publicKey; t.sign(...signers);
  return confirm(t.serialize(), bh);
}
async function confirm(raw: Uint8Array, bh: { blockhash: string; lastValidBlockHeight: number }) {
  const sig = await conn.sendRawTransaction(raw, { maxRetries: 5 });
  const r = await conn.confirmTransaction({ signature: sig, ...bh }, 'confirmed');
  if (r.value.err) throw new Error('transaction failed ' + sig);
  return sig;
}
/** Finds new SOL/USDC deposits, and credits each of them once. */
export async function scan(userId: number) {
  return tryLock('scan:' + userId, async () => {
    const key = depositKey(userId), me = key.publicKey, ata = usdcAta(me), addr = me.toBase58();
    const sigs = [...new Set((await Promise.all([me, ata].map(a => conn.getSignaturesForAddress(a, { limit: 100 })))).flat().filter(s => !s.err).map(s => s.signature))];
    if (!sigs.length) return 0;
    const seen = new Set((await q('SELECT sig FROM deposits WHERE user_id=$1 AND sig=ANY($2)', [userId, sigs])).map(r => r.sig));
    let credited = 0;
    for (const sig of sigs.filter(s => !seen.has(s))) {
      const t = await conn.getParsedTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
      if (!t?.meta || t.meta.err) continue;
      const i = t.transaction.message.accountKeys.findIndex(k => k.pubkey.toBase58() === addr);
      const sol = i < 0 ? 0 : (t.meta.postBalances[i] - t.meta.preBalances[i]) / LAMPORTS_PER_SOL;
      const u = (b: any[] | null | undefined) => (b ?? []).filter(x => x.owner === addr && x.mint === USDC).reduce((n, x) => n + Number(x.uiTokenAmount.amount), 0) / 1e6;
      const usdc = u(t.meta.postTokenBalances) - u(t.meta.preTokenBalances);
      const px = sol > 0 ? (await prices()).sol : 0;
      for (const [asset, amt, usd] of [['SOL', sol, Math.floor(sol * px * 1e6)], ['USDC', usdc, Math.floor(usdc * 1e6)]] as const) {
        // A zero row marks sweeps and dust as seen, so they are not fetched again.
        const v = amt > 0 && usd >= 10000 ? usd : 0;
        if (!v && asset === 'USDC') continue;
        await tx(async c => {
          const d = await c.query('INSERT INTO deposits(user_id,sig,asset,amount,usd) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id', [userId, sig, asset, Math.max(amt, 0), v]);
          if (d.rowCount && v && await money(c, userId, v, 'deposit', `${sig}:${asset}:${userId}`, `${amt} ${asset}`)) credited += v;
        });
      }
    }
    return credited;
  });
}
/** Moves everything on a user's deposit address to the main wallet. */
export async function sweep(userId: number) {
  const key = depositKey(userId), T = treasury(), ata = usdcAta(key.publicKey);
  const [ka, ta, ua] = await conn.getMultipleAccountsInfo([key.publicKey, T.publicKey, ata]);
  const lam = ka?.lamports ?? 0, tl = ta?.lamports ?? 0, ub = ua ? ua.data.readBigUInt64LE(64) : 0n;
  const t = new Transaction(); const pays = tl > 3_000_000; // treasury pays fees once it has SOL
  // One signature costs exactly 5000 lamports. The address must end at zero: Solana rejects a tiny leftover balance.
  const fee = pays ? 0 : 5_000; let sol = lam - fee;
  if (ub > 0n) {
    if (!pays && lam < 2_100_000) throw new Error('treasury needs SOL to sweep USDC');
    const dst = usdcAta(T.publicKey);
    t.add(createAssociatedTokenAccountIdempotentInstruction((pays ? T : key).publicKey, dst, T.publicKey, new PublicKey(USDC)), createTransferInstruction(ata, dst, key.publicKey, ub));
    if (!pays) sol -= 2_039_280;
  }
  if (sol > 0) t.add(SystemProgram.transfer({ fromPubkey: key.publicKey, toPubkey: T.publicKey, lamports: sol }));
  if (!t.instructions.length) return null;
  return send(t, pays ? [T, key] : [key]);
}
/** Swaps treasury SOL (or USDC) into at least `nos` NOS via Jupiter. */
export async function buyNos(nos: number) {
  const T = treasury(), [b, px] = await Promise.all([balances(T.publicKey), prices()]);
  const usd = nos * px.nos * 1.03; let mint: string, amount: number;
  if (b.usdc >= usd) { mint = USDC; amount = Math.ceil(usd * 1e6); }
  else if (b.sol - 0.008 >= usd / px.sol) { mint = SOL; amount = Math.ceil(usd / px.sol * LAMPORTS_PER_SOL); }
  else throw new Error('treasury is out of funds');
  return swap(mint, NOS, amount, usd * .93 / px.nos * 1e6, 150);
}
/** One swap from the main wallet through Jupiter. Refuses when the quote is under `least`, so a bad route cannot lose money. */
async function swap(from: string, to: string, amount: number, least: number, bps: number) {
  const T = treasury(), J = JUP + '/swap/v1';
  const quote: any = await (await fetch(`${J}/quote?inputMint=${from}&outputMint=${to}&amount=${amount}&slippageBps=${bps}`, { signal: AbortSignal.timeout(10000) })).json();
  if (!quote.outAmount) throw new Error('no swap route');
  if (Number(quote.outAmount) < least) throw new Error('swap price is too far from market');
  const s: any = await (await fetch(`${J}/swap`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ quoteResponse: quote, userPublicKey: T.publicKey.toBase58(), dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 200000, priorityLevel: 'high' } } }) })).json();
  if (!s.swapTransaction) throw new Error('swap could not be prepared');
  const t = VersionedTransaction.deserialize(Buffer.from(s.swapTransaction, 'base64')); t.sign([T]);
  return confirm(t.serialize(), { blockhash: t.message.recentBlockhash, lastValidBlockHeight: s.lastValidBlockHeight });
}
export const ensureAddress = async (userId: number) => { const a = depositKey(userId).publicKey.toBase58(); await q('UPDATE users SET deposit_address=$2 WHERE id=$1', [userId, a]); return a; };
