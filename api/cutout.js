// POST /api/cutout — body: the customer's photo (JPEG/PNG, ≤ 4 MB). Returns a transparent PNG.
// Used for the paid "寶寶去背" add-on preview; the charge is added to the order when it is placed.
import { fail } from '../lib/shared.js';
import { cutoutReady, removeBackground } from '../lib/cutout.js';
import { logCutout } from '../lib/usage.js';

const hits = new Map(); // light per-IP limit per instance: 12 per hour
function limited(ip) {
  const now = Date.now(), list = (hits.get(ip) || []).filter((t) => now - t < 3600e3);
  list.push(now); hits.set(ip, list);
  return list.length > 12;
}

async function handler(request) {
  if (request.method !== 'POST') return fail('Method not allowed', 405);
  if (!cutoutReady()) return fail('去背功能暫時無法使用', 503);
  const ip = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'x';
  if (limited(ip)) return fail('去背次數太多了，請稍後再試', 429);
  const type = (request.headers.get('content-type') || '').split(';')[0];
  if (!['image/jpeg', 'image/png'].includes(type)) return fail('請上傳 JPG 或 PNG 照片');
  const buf = Buffer.from(await request.arrayBuffer());
  if (!buf.length || buf.length > 4.3 * 1048576) return fail('照片太大了，請換一張');
  try {
    const png = await removeBackground(buf, type);
    await logCutout(removeBackground.lastSec, true);
    return new Response(png, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('cutout', e && e.message);
    if (removeBackground.failedRun) await logCutout(removeBackground.lastSec, false); // a run that started is billed
    return fail((e && e.message) || '去背失敗，請再試一次', 502);
  }
}
export const POST = handler;
