// POST /api/payment-notice — buyer says "I've paid".
//   From the order page:      { id, token, note }
//   From /paid.html (no token): { email, paidAt: 'YYYY-MM-DDTHH:mm', phone3, note, ids? } — found by email; ids = the orders this payment covers when the email has several unpaid ones
import { json, fail, loadOrder, saveOrder, clean, validId, savePage, listOrders } from '../lib/shared.js';
const OPEN = ['awaiting_payment', 'payment_reported'];
import { sendMail, mails } from '../lib/mail.js';
import { notifyOwner, notes, payButtons } from '../lib/notify.js';
import { originOf } from '../lib/shared.js';
import { logEvent, ipOf } from '../lib/security.js';

const maskEmail = (e) => String(e || '').replace(/^(.)(.*)(@.*)$/, (_, a, b, c) => a + '*'.repeat(Math.min(b.length, 6)) + c);

async function handler(request) {
  if (request.method !== 'POST') return fail('Method not allowed', 405);
  let b; try { b = await request.json(); } catch { return fail('資料格式錯誤'); }
  const byToken = !!b.token;
  const email = String(b.email || '').trim().toLowerCase();
  // the report page looks up this email's unpaid orders as soon as the customer has typed it
  if (b.lookup) {
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/.test(email)) return json({ orders: [] });
    const open = (await listOrders()).filter((o) => (o.email || '').toLowerCase() === email && OPEN.includes(o.status));
    if (!open.length) await logEvent('pay_miss', ipOf(request));
    return json({ orders: open.map((o) => ({ id: o.id, amount: o.amount, pages: o.rcp.length, at: o.createdAt, reported: o.status === 'payment_reported' })) });
  }
  // which orders: the order page sends { id, token }; /paid.html sends { email } and, when needed, the picked ids
  let ids = (Array.isArray(b.ids) ? b.ids : b.id ? [b.id] : []).map((x) => String(x || '').trim().toUpperCase()).slice(0, 6);
  if (ids.some((x) => !validId(x))) return fail('訂單編號格式不對');
  ids = [...new Set(ids)];
  if (!ids.length && !byToken) {
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/.test(email)) return fail('請填寫下單時用的 Email');
    const open = (await listOrders()).filter((o) => (o.email || '').toLowerCase() === email && OPEN.includes(o.status));
    if (!open.length) {
      await logEvent('pay_miss', ipOf(request));
      return fail('這個 Email 沒有待付款的訂單。請確認是下單時填的 Email，或來信告訴我們你的名字', 404);
    }
    if (open.length > 1) return json({ choose: open.map((o) => ({ id: o.id, amount: o.amount, pages: o.rcp.length, at: o.createdAt, reported: o.status === 'payment_reported' })) }, 409);
    ids = [open[0].id];
  }
  if (!ids.length) return fail('找不到這筆訂單');
  const orders = await Promise.all(ids.map((x) => loadOrder(x)));
  // same message for "no such order" and "wrong email" so order numbers can't be probed
  if (orders.some((o) => !o || (byToken ? o.token !== b.token : !email || (o.email || '').toLowerCase() !== email))) {
    await logEvent('pay_miss', ipOf(request));
    return fail('找不到這筆訂單，請確認 Email', 404);
  }
  const done = orders.filter((o) => ['paid', 'sent'].includes(o.status));
  if (done.length) return fail(`訂單 ${done.map((o) => o.id).join('、')} 已經確認收款了，列印碼會寄到你的 Email`, 409);
  if (orders.some((o) => !OPEN.includes(o.status))) return fail('這筆訂單還沒完成下單，請回到製作頁重新送出', 409);

  // structured pay time (Taiwan local 'YYYY-MM-DDTHH:mm') and the last 3 digits of the paying phone, used to check payments
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(b.paidAt || ''));
  const txn = String(b.txn || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 30);
  if (!byToken && !m) return fail('請填寫付款時間');
  if (txn && txn.length < 6) return fail('交易編號太短，請確認後再填，或先空白');
  const phone3 = String(b.phone3 || '').trim();
  if (phone3 && !/^\d{3}$/.test(phone3)) return fail('手機末 3 碼請填 3 個數字');
  if (!phone3 && m && orders.some((o) => o.payMethod === 'linepay_qr')) return fail('請填寫付款 LINE 帳號的手機末 3 碼');
  const extra = clean(b.note, byToken ? 60 : 40);
  const sum = orders.reduce((a, o) => a + Number(o.amount || 0), 0);
  const group = orders.length > 1 ? `一次付 ${orders.length} 筆共 NT$${sum}` : '';
  const note = m ? [`付款時間 ${+m[2]}/${+m[3]} ${m[4]}:${m[5]}`, phone3 && '手機末 3 碼 ' + phone3, txn && '交易編號 ' + txn, group, extra].filter(Boolean).join('・') : extra;
  if (!note) return fail('請填寫付款資訊，方便我們對帳');
  // optional screenshot of the LINE Pay success screen (JPEG, resized in the browser)
  let shot = null;
  if (b.shot) {
    shot = Buffer.from(String(b.shot).replace(/^data:image\/jpeg;base64,/, ''), 'base64');
    if (shot.length < 1000 || shot.length > 2_000_000 || shot[0] !== 0xff || shot[1] !== 0xd8) return fail('付款截圖格式不對，請改用 JPG 或 PNG 圖片，或先不上傳');
  }
  const now = new Date().toISOString();
  for (const order of orders) {
    if (m) order.payTime = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5])).toISOString();
    if (txn) order.payTxn = txn;
    if (phone3) order.payPhone3 = phone3;
    if (orders.length > 1) order.payGroup = ids; else delete order.payGroup;
    if (shot) { await savePage(order.id, 'pay', shot); order.payShotAt = now; }
    order.status = 'payment_reported';
    order.payNote = note;
    order.reportedAt = now;
    if (!order.receivedMailAt) { const r = await sendMail(mails.received(order)); if (r.ok) order.receivedMailAt = new Date().toISOString(); }
    await notifyOwner(notes.reported(order), [payButtons(order, originOf(request))], { only: true });
    await saveOrder(order);
  }
  return json({ ok: true, id: ids[0], ids, email: maskEmail(orders[0].email) });
}
export const POST = handler;
