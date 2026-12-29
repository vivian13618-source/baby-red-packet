// POST /api/payment-notice — buyer says "I've paid".
//   From the order page:      { id, token, note }
//   From /paid.html (no token): { id, email, paidAt: 'YYYY-MM-DDTHH:mm', note } — email must match the order
import { json, fail, loadOrder, saveOrder, clean, validId, savePage } from '../lib/shared.js';
import { sendMail, mails } from '../lib/mail.js';
import { notifyOwner, notes, payButtons } from '../lib/notify.js';
import { originOf } from '../lib/shared.js';
import { logEvent, ipOf } from '../lib/security.js';

const maskEmail = (e) => String(e || '').replace(/^(.)(.*)(@.*)$/, (_, a, b, c) => a + '*'.repeat(Math.min(b.length, 6)) + c);

async function handler(request) {
  if (request.method !== 'POST') return fail('Method not allowed', 405);
  let b; try { b = await request.json(); } catch { return fail('資料格式錯誤'); }
  const id = String(b.id || '').trim().toUpperCase();
  if (!validId(id)) return fail('訂單編號格式不對');
  const order = await loadOrder(id);
  const byToken = !!b.token;
  const email = String(b.email || '').trim().toLowerCase();
  // same message for "no such order" and "wrong phone" so order numbers can't be probed
  if (!order || (byToken ? order.token !== b.token : !email || (order.email || '').toLowerCase() !== email)) {
    await logEvent('pay_miss', ipOf(request));
    return fail('找不到這筆訂單，請確認訂單編號和 Email', 404);
  }
  if (['paid', 'sent'].includes(order.status)) return fail('這筆訂單已經確認收款了，列印碼會寄到你的 Email', 409);
  if (!['awaiting_payment', 'payment_reported'].includes(order.status)) return fail('這筆訂單還沒完成下單，請回到製作頁重新送出', 409);

  // structured pay time (Taiwan local 'YYYY-MM-DDTHH:mm') and the last 3 digits of the paying phone, used to check payments
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(b.paidAt || ''));
  const txn = String(b.txn || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 30);
  if (!byToken && !m) return fail('請填寫付款時間');
  if (txn && txn.length < 6) return fail('交易編號太短，請確認後再填，或先空白');
  const phone3 = String(b.phone3 || '').trim();
  if (phone3 && !/^\d{3}$/.test(phone3)) return fail('手機末 3 碼請填 3 個數字');
  if (!phone3 && order.payMethod === 'linepay_qr' && m) return fail('請填寫付款 LINE 帳號的手機末 3 碼');
  const extra = clean(b.note, byToken ? 60 : 40);
  let note = m ? `付款時間 ${+m[2]}/${+m[3]} ${m[4]}:${m[5]}${phone3 ? '・手機末 3 碼 ' + phone3 : ''}${txn ? '・交易編號 ' + txn : ''}${extra ? '・' + extra : ''}` : extra;
  if (!note) return fail('請填寫付款資訊，方便我們對帳');
  if (m) order.payTime = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5])).toISOString();
  if (txn) order.payTxn = txn;
  if (phone3) order.payPhone3 = phone3;
  // optional screenshot of the LINE Pay success screen (JPEG, resized in the browser)
  if (b.shot) {
    const bytes = Buffer.from(String(b.shot).replace(/^data:image\/jpeg;base64,/, ''), 'base64');
    if (bytes.length < 1000 || bytes.length > 2_000_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return fail('付款截圖格式不對，請改用 JPG 或 PNG 圖片，或先不上傳');
    await savePage(order.id, 'pay', bytes);
    order.payShotAt = new Date().toISOString();
  }
  order.status = 'payment_reported';
  order.payNote = note;
  order.reportedAt = new Date().toISOString();
  if (!order.receivedMailAt) { const m = await sendMail(mails.received(order)); if (m.ok) order.receivedMailAt = new Date().toISOString(); }
  await notifyOwner(notes.reported(order), [payButtons(order, originOf(request))], { only: true });
  await saveOrder(order);
  return json({ ok: true, email: maskEmail(order.email) });
}
export const POST = handler;
