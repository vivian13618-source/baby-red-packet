// Background-removal usage, kept in private Blob so the admin can see an estimated Replicate balance.
// Replicate has no balance API: the owner enters the balance shown on replicate.com/account/billing,
// and every run after that is subtracted using its GPU time (A100 80GB ≈ US$0.0014 per second).
import { put, get } from '@vercel/blob';

const PER_SEC = Number(process.env.REPLICATE_USD_PER_SEC || 0.0014), PER_RUN = 0.0021;
const twMonth = (t = Date.now()) => new Date(t + 8 * 3600e3).toISOString().slice(0, 7);
const file = (m) => `usage/cutout-${m}.json`;
async function readJson(path, dflt) {
  try { const r = await get(path, { access: 'private', useCache: false }); if (!r || r.statusCode !== 200) return dflt; return JSON.parse(await new Response(r.stream).text()); }
  catch { return dflt; }
}
const write = (path, v) => put(path, JSON.stringify(v), { access: 'private', contentType: 'application/json', allowOverwrite: true, addRandomSuffix: false });
export const runCost = (sec) => (sec > 0 ? sec * PER_SEC : PER_RUN);

export async function logCutout(sec, ok) {
  try { const m = twMonth(), list = await readJson(file(m), []); list.push({ t: new Date().toISOString(), sec: Number(sec) || 0, ok: !!ok }); await write(file(m), list.slice(-20000)); }
  catch (e) { console.error('usage log', e && e.message); }
}
export async function setBalance(usd) { const v = { usd: Math.round(Number(usd) * 100) / 100, at: new Date().toISOString() }; await write('usage/balance.json', v); return v; }

export async function usageSummary(now = Date.now()) {
  const bal = await readJson('usage/balance.json', null);
  const months = [];
  for (let i = 0; i < 3; i++) { const d = new Date(now + 8 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i); months.push(d.toISOString().slice(0, 7)); }
  const lists = await Promise.all(months.map((m) => readJson(file(m), [])));
  const sum = (l) => ({ runs: l.length, usd: Math.round(l.reduce((a, x) => a + runCost(x.sec), 0) * 1000) / 1000 });
  const perMonth = months.map((m, i) => ({ month: m, ...sum(lists[i]) }));
  let est = null;
  if (bal) {
    const since = lists.flat().filter((x) => x.t >= bal.at), s = sum(since);
    const left = Math.round((bal.usd - s.usd) * 100) / 100;
    est = { left, runsLeft: Math.max(0, Math.floor(left / PER_RUN)), runsSince: s.runs, usdSince: s.usd };
  }
  return { balance: bal, est, perMonth, perRun: PER_RUN };
}
