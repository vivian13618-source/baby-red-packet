// GET /api/cleanup — daily privacy cleanup, called by Vercel Cron (vercel.json). Also runnable from the admin page.
// Auth: Vercel Cron sends "Authorization: Bearer $CRON_SECRET" when CRON_SECRET is set; the admin key also works.
import { json, fail } from '../lib/shared.js';
import { cleanOrders, cleanSentUploads } from '../lib/cleanup.js';
import { readLog, summarize, yesterdayTW, adminGate } from '../lib/security.js';
import { listOrders } from '../lib/shared.js';
import { notifyOwner } from '../lib/notify.js';
import { usageSummary } from '../lib/usage.js';
import { cutoutReady } from '../lib/cutout.js';

// cron secret / Vercel Cron first; an admin key goes through the same lockout as the admin page
async function denied(request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get('authorization') === `Bearer ${secret}`) return null;
  if (!secret && /vercel-cron/i.test(request.headers.get('user-agent') || '') && !request.headers.get('x-admin-key')) return null;
  if (request.headers.get('x-admin-key')) return adminGate(request);
  return fail('Unauthorized', 401);
}

async function handler(request) {
  const no = await denied(request);
  if (no) return no;
  const out = { at: new Date().toISOString() };
  try { out.files = await cleanOrders(); } catch (e) { out.filesError = (e && e.message) || 'error'; }
  try { out.mail = await cleanSentUploads(); } catch (e) { out.mailError = (e && e.message) || 'error'; }
  // security check on yesterday's log (Taiwan date); LINE alert to the owner when something looks wrong
  try {
    const sum = summarize(await readLog(yesterdayTW()), await listOrders());
    out.security = sum.stats;
    if (sum.alert) { out.securityAlert = sum.lines; await notifyOwner(['⚠️ 寶寶紅包袋安全提醒（' + yesterdayTW() + '）', ...sum.lines, '如果不是你本人，請到 Vercel 改後台密碼 ADMIN_PASSWORD'].join('\n')); }
  } catch (e) { out.securityError = (e && e.message) || 'error'; }
  // estimated Replicate balance: remind the owner before background removal stops working
  try {
    const u = cutoutReady() ? await usageSummary() : null;
    if (u && u.est) { out.cutoutLeft = u.est.left; if (u.est.left < 1) await notifyOwner(`⚠️ 去背額度快用完了：估計剩 US$${u.est.left}（約 ${u.est.runsLeft} 次）\n儲值：https://replicate.com/account/billing`); }
  } catch (e) { out.usageError = (e && e.message) || 'error'; }
  console.log('cleanup', JSON.stringify(out));
  return json(out, out.filesError || out.mailError ? 500 : 200);
}
export const GET = handler;
