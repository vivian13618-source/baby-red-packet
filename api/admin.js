// Admin API (header x-admin-key = ADMIN_PASSWORD)
//   GET  /api/admin?action=list
//   GET  /api/admin?action=file&id=…&i=0..7|thumb
//   POST /api/admin { action:'code', id, code } | { action:'delete-files', id }
import { json, fail, isAdmin, listOrders, loadOrder, saveOrder, readPage, deleteOrderFiles, clean } from '../lib/shared.js';
import { sendMail, mails, twDeadline, mailReady } from '../lib/mail.js';
import { ibonReady } from '../lib/ibon.js';
import { autoFulfil } from '../lib/fulfil.js';
import { adminGate, readLog, todayTW, yesterdayTW } from '../lib/security.js';
import { ibonMailReady, checkIbonReplies, lookupCode } from '../lib/ibonmail.js';
import { usageSummary, setBalance } from '../lib/usage.js';

async function handler(request) {
  const denied = await adminGate(request);
  if (denied) return denied;
  const q = new URL(request.url).searchParams;

  if (request.method === 'GET' && q.get('action') === 'status') return json({ mail: mailReady(), ibon: ibonReady() || ibonMailReady(), ibonVia: ibonReady() ? 'api' : ibonMailReady() ? 'email' : '' });
  if (request.method === 'GET' && q.get('action') === 'check-ibon') {
    try { return json({ done: await checkIbonReplies() }); } catch (e) { return fail('讀取信箱失敗：' + ((e && e.message) || ''), 502); }
  }
  if (request.method === 'GET' && q.get('action') === 'security') {
    return json({ today: await readLog(todayTW()), yesterday: await readLog(yesterdayTW()) });
  }
  if (request.method === 'GET' && q.get('action') === 'usage') return json(await usageSummary());
  if (request.method === 'GET' && q.get('action') === 'list') {
    const paid = q.get('all') === '1';
    const orders = (await listOrders()).filter((o) => paid || o.status !== 'draft');
    return json(orders.map(({ token, ...o }) => o));
  }
  if (request.method === 'GET' && q.get('action') === 'file') {
    const id = q.get('id'), i = q.get('i');
    if (!(i === 'thumb' || i === 'pay' || /^\d$/.test(i))) return fail('頁碼錯誤');
    const r = await readPage(id, i);
    if (!r) return fail('檔案不存在', 404);
    return new Response(r.stream, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
  }
  if (request.method === 'POST') {
    let b; try { b = await request.json(); } catch { return fail('資料格式錯誤'); }
    if (b.action === 'set-balance') {
      const usd = Number(b.usd);
      if (!(usd >= 0 && usd < 10000)) return fail('請輸入 0 以上的金額');
      await setBalance(usd); return json(await usageSummary());
    }
    const order = await loadOrder(b.id);
    if (!order) return fail('找不到訂單', 404);
    if (b.action === 'code') {
      const code = clean(b.code, 40);
      let deadlineISO = '';
      if (code) {
        // a pickup code belongs to exactly one order
        const other = (await listOrders()).find((x) => x.id !== order.id && (x.ibonCode === code || (x.prevIbonCodes || []).includes(code)));
        if (other) return fail(`這組列印碼是訂單 ${other.id} 的，不能用在這筆。請到 ibon 通知信確認檔名是 ${order.id}.pdf 的那組`, 409);
        // when the shop inbox is connected, check ibon's notice names this order's PDF before anything is sent
        if (b.notify && ibonMailReady()) {
          let hit = { found: false };
          try { hit = await lookupCode(code); } catch (e) { console.error('lookupCode', e && e.message); }
          if (hit.found && hit.file !== `${order.id}.pdf`) return fail(`ibon 通知信顯示這組列印碼的檔案是 ${hit.file || '（無法辨識）'}，不是 ${order.id}.pdf，沒有寄出`, 409);
          if (!hit.found && !b.force) return json({ needConfirm: `在店家信箱找不到列印碼 ${code} 的 ibon 通知信，無法確認它是 ${order.id}.pdf。確定要寄給 ${order.email} 嗎？` }, 409);
          deadlineISO = hit.deadline || '';
        }
      }
      order.ibonCode = code;
      if (order.status === 'paid' && order.ibonCode) order.status = 'sent';
      if (order.status === 'sent' && !order.ibonCode) order.status = 'paid';
      let mailError = '';
      if (b.notify && order.ibonCode) {
        // ibon keeps files 72 h from upload: use ibon's own deadline when we found the notice
        const deadline = deadlineISO ? twDeadline(new Date(new Date(deadlineISO).getTime() - 72 * 3600e3).toISOString(), 72) : twDeadline(new Date().toISOString(), 72);
        order.ibonUploadedAt = deadlineISO ? new Date(new Date(deadlineISO).getTime() - 72 * 3600e3).toISOString() : new Date().toISOString();
        const m = await sendMail(mails.code(order, deadline));
        if (m.ok) { order.codeMailAt = new Date().toISOString(); order.codeMailTo = order.email; } else mailError = m.error;
      }
      await saveOrder(order);
      const { token, ...o } = order; return json({ ...o, mailError });
    }
    if (b.action === 'confirm-paid') {
      if (!['awaiting_payment', 'payment_reported'].includes(order.status)) return fail('這筆訂單不是待確認狀態', 409);
      // from reconciliation: one LINE Pay transaction pays exactly one order, for the right amount
      if (b.txnId) {
        const txnId = String(b.txnId).replace(/[^0-9A-Za-z]/g, '').slice(0, 40);
        if (!txnId) return fail('交易編號格式不對');
        if (!order.free && Number(b.txnAmount) !== Number(order.amount)) return fail(`交易金額 NT$${b.txnAmount} 和訂單金額 NT$${order.amount} 不同，沒有確認`, 409);
        const other = (await listOrders()).find((x) => x.id !== order.id && x.payTxnId === txnId);
        if (other) return fail(`這筆交易已經對到訂單 ${other.id}，不能重複使用`, 409);
        order.payTxnId = txnId; order.payTxnAt = clean(b.txnAt, 40); order.payMatch = b.match === 'txn' ? 'txn' : 'time';
      } else order.payMatch = 'manual';
      order.status = 'paid'; order.paidAt = new Date().toISOString();
      await saveOrder(order);
      const f = await autoFulfil(order); // no-op until IBON_CLIENT_ID / IBON_SECRET_KEY are set
      const { token, ...o } = order; return json({ ...o, auto: f });
    }
    if (b.action === 'not-received') {
      if (order.status !== 'payment_reported') return fail('這筆訂單不是待確認狀態', 409);
      order.status = 'awaiting_payment'; order.payNote = (order.payNote || '') + '（查無入帳）';
      await saveOrder(order);
      const { token, ...o } = order; return json(o);
    }
    if (b.action === 'auto-ibon') {
      if (!ibonReady() && !ibonMailReady()) return fail('ibon 自動上傳尚未設定', 409);
      if (!['paid', 'sent'].includes(order.status)) return fail('訂單還沒確認收款', 409);
      const f = await autoFulfil(order);
      const { token, ...o } = order; return json({ ...o, auto: f });
    }
    if (b.action === 'flag') {
      // test = your own test order (left out of stats); free = no charge (counted as NT$0)
      if (!['test', 'free'].includes(b.flag)) return fail('flag 只能是 test 或 free');
      order[b.flag] = !!b.on;
      await saveOrder(order);
      const { token, ...o } = order; return json(o);
    }
    if (b.action === 'delete-files') {
      await deleteOrderFiles(order.id);
      order.filesDeletedAt = new Date().toISOString(); order.uploaded = [];
      await saveOrder(order);
      return json({ ok: true });
    }
  }
  return fail('不支援的操作', 400);
}

export const GET = handler;
export const POST = handler;
