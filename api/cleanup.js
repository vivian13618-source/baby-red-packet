// GET /api/cleanup — daily privacy cleanup, called by Vercel Cron (vercel.json). Also runnable from the admin page.
// Auth: Vercel Cron sends "Authorization: Bearer $CRON_SECRET" when CRON_SECRET is set; the admin key also works.
import { json, fail, isAdmin } from '../lib/shared.js';
import { cleanOrders, cleanSentUploads } from '../lib/cleanup.js';

function allowed(request) {
  if (isAdmin(request)) return true;
  const secret = process.env.CRON_SECRET;
  if (secret) return request.headers.get('authorization') === `Bearer ${secret}`;
  return /vercel-cron/i.test(request.headers.get('user-agent') || '');
}

async function handler(request) {
  if (!allowed(request)) return fail('Unauthorized', 401);
  const out = { at: new Date().toISOString() };
  try { out.files = await cleanOrders(); } catch (e) { out.filesError = (e && e.message) || 'error'; }
  try { out.mail = await cleanSentUploads(); } catch (e) { out.mailError = (e && e.message) || 'error'; }
  console.log('cleanup', JSON.stringify(out));
  return json(out, out.filesError || out.mailError ? 500 : 200);
}
export const GET = handler;
