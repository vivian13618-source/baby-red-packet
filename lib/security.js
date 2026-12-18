// Security log + admin lockout, kept in private Blob (security/YYYY-MM-DD.json, Taiwan date).
// Events: admin_fail (wrong admin password), admin_locked (blocked by lockout), pay_miss (payment report with
// wrong order/email — someone probing order numbers). Only the IP and time are stored, never passwords.
import { put, get } from '@vercel/blob';
import { isAdmin, fail } from './shared.js';

export const LOCK_FAILS = 5, LOCK_MIN = 15;
const twDate = (t = Date.now()) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
const path = (d) => `security/${d}.json`;
export const ipOf = (request) => (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';

export async function readLog(day) {
  try {
    const r = await get(path(day), { access: 'private', useCache: false });
    if (!r || r.statusCode !== 200) return [];
    return JSON.parse(await new Response(r.stream).text());
  } catch { return []; }
}

export async function logEvent(type, ip, extra) {
  try {
    const day = twDate(), list = await readLog(day);
    list.push({ t: new Date().toISOString(), type, ip, ...(extra || {}) });
    await put(path(day), JSON.stringify(list.slice(-2000)), { access: 'private', contentType: 'application/json', allowOverwrite: true, addRandomSuffix: false });
  } catch (e) { console.error('security log', e && e.message); }
}

// recent admin failures from this IP (today + yesterday, so it works across midnight)
async function recentFails(ip) {
  const since = Date.now() - LOCK_MIN * 60e3;
  const logs = [...(await readLog(twDate(Date.now() - 86400e3))), ...(await readLog(twDate()))];
  return logs.filter((e) => e.ip === ip && e.type === 'admin_fail' && Date.parse(e.t) >= since).length;
}

// Returns null when the request may continue, or the error Response to send.
export async function adminGate(request) {
  const ip = ipOf(request);
  if (await recentFails(ip) >= LOCK_FAILS) {
    await logEvent('admin_locked', ip);
    return fail(`密碼錯誤太多次，請 ${LOCK_MIN} 分鐘後再試`, 429);
  }
  if (isAdmin(request)) return null;
  await logEvent('admin_fail', ip);
  console.warn('security admin_fail', ip);
  return fail('密碼錯誤', 401);
}

// Daily summary for the cleanup cron. Returns { lines, alert } — alert is true when something needs a look.
export function summarize(events, orders, now = Date.now()) {
  const count = (t) => events.filter((e) => e.type === t);
  const fails = count('admin_fail'), locked = count('admin_locked'), miss = count('pay_miss');
  const ips = (list) => [...new Set(list.map((e) => e.ip))];
  const drafts = orders.filter((o) => o.status === 'draft' && now - Date.parse(o.createdAt) < 86400e3).length;
  const lines = [];
  if (fails.length >= LOCK_FAILS || locked.length) lines.push(`後台密碼輸錯 ${fails.length} 次${locked.length ? `、被鎖 ${locked.length} 次` : ''}（IP：${ips([...fails, ...locked]).slice(0, 5).join('、')}）`);
  if (miss.length >= 10) lines.push(`付款回報查無訂單 ${miss.length} 次，可能有人在猜訂單編號（IP：${ips(miss).slice(0, 5).join('、')}）`);
  if (drafts >= 30) lines.push(`24 小時內有 ${drafts} 筆沒送出的草稿訂單，可能有人在灌單`);
  return { lines, alert: lines.length > 0, stats: { fails: fails.length, locked: locked.length, miss: miss.length, drafts } };
}

export const yesterdayTW = () => twDate(Date.now() - 86400e3);
export const todayTW = () => twDate();
