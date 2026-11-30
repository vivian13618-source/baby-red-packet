// POST /api/payment-notice { id, token, note } — buyer says "I've paid" and leaves a hint for matching (time / last digits).
import { json, fail, loadOrder, saveOrder, clean } from '../lib/shared.js';
import { sendMail, mails } from '../lib/mail.js';

async function handler(request) {
  if (request.method !== 'POST') return fail('Method not allowed', 405);
  let b; try { b = await request.json(); } catch { return fail('資料格式錯誤'); }
  const order = await loadOrder(b.id);
  if (!order || order.token !== b.token) return fail('找不到訂單', 404);
  if (!['awaiting_payment', 'payment_reported'].includes(order.status)) return fail('這筆訂單不需要回報付款', 409);
  const note = clean(b.note, 60);
  if (!note) return fail('請填寫付款資訊，方便我們對帳');
  order.status = 'payment_reported';
  order.payNote = note;
  order.reportedAt = new Date().toISOString();
  const first = !order.receivedMailAt;
  if (first) { const m = await sendMail(mails.received(order)); if (m.ok) order.receivedMailAt = new Date().toISOString(); }
  await saveOrder(order);
  return json({ ok: true });
}
export const POST = handler;
