// POST /api/manual-pay { id, token, method: 'linepay_qr' | 'bank' } — order is complete; buyer will pay by scan or transfer.
import { json, fail, loadOrder, saveOrder, originOf, listOrders } from '../lib/shared.js';
import { sendMail, mails } from '../lib/mail.js';
import { manualInfo } from '../lib/payments.js';
import { notifyOwner, notes } from '../lib/notify.js';

async function handler(request) {
  if (request.method !== 'POST') return fail('Method not allowed', 405);
  let b; try { b = await request.json(); } catch { return fail('資料格式錯誤'); }
  const order = await loadOrder(b.id);
  if (!order || order.token !== b.token) return fail('找不到訂單', 404);
  const info = manualInfo();
  if (!info.methods.includes(b.method) || b.method === 'linepay_online') return fail('這個付款方式目前沒有開放');
  if (!['draft', 'awaiting_payment'].includes(order.status)) return fail('這筆訂單已經送出付款', 409);
  const need = ['thumb', ...order.rcp.map((_, i) => String(i))];
  if (!need.every((k) => order.uploaded.includes(k))) return fail('印刷檔還沒上傳完成，請再試一次', 409);

  order.status = 'awaiting_payment';
  order.payMethod = b.method;
  // first time only: email the order number, how to pay, and the link to report payment later
  if (!order.awaitMailAt) {
    const o = originOf(request);
    const qrImg = b.method === 'linepay_qr' && info.qr ? (info.qr.startsWith('https://') ? info.qr : o + info.qr) : null;
    // other unpaid orders from the same email: suggest paying them together
    let others = [];
    try { others = (await listOrders()).filter((x) => x.id !== order.id && (x.email || '').toLowerCase() === (order.email || '').toLowerCase() && x.status === 'awaiting_payment'); } catch {}
    const m = await sendMail(mails.awaitPay(order, { payUrl: `${o}/paid.html?id=${order.id}`, qrImg, qrLink: b.method === 'linepay_qr' ? info.qrLink : null, bank: b.method === 'bank' ? info.bank : null, others }));
    if (m.ok) order.awaitMailAt = new Date().toISOString();
  }
  if (!order.notifiedNewAt) { const n = await notifyOwner(notes.newOrder(order)); if (n.ok) order.notifiedNewAt = new Date().toISOString(); }
  await saveOrder(order);
  return json({ id: order.id, amount: order.amount, method: b.method, qr: info.qr, qrLink: b.method === 'linepay_qr' ? info.qrLink : null, bank: info.bank });
}
export const POST = handler;
