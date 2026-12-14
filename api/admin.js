// Admin API (header x-admin-key = ADMIN_PASSWORD)
//   GET  /api/admin?action=list
//   GET  /api/admin?action=file&id=…&i=0..7|thumb
//   POST /api/admin { action:'code', id, code } | { action:'delete-files', id }
import { json, fail, isAdmin, listOrders, loadOrder, saveOrder, readPage, deleteOrderFiles, clean } from '../lib/shared.js';
import { sendMail, mails, twDeadline, mailReady } from '../lib/mail.js';
import { ibonReady } from '../lib/ibon.js';
import { autoFulfil } from '../lib/fulfil.js';
import { ibonMailReady, checkIbonReplies } from '../lib/ibonmail.js';

async function handler(request) {
  if (!isAdmin(request)) return fail('密碼錯誤', 401);
  const q = new URL(request.url).searchParams;

  if (request.method === 'GET' && q.get('action') === 'status') return json({ mail: mailReady(), ibon: ibonReady() || ibonMailReady(), ibonVia: ibonReady() ? 'api' : ibonMailReady() ? 'email' : '' });
  if (request.method === 'GET' && q.get('action') === 'check-ibon') {
    try { return json({ done: await checkIbonReplies() }); } catch (e) { return fail('讀取信箱失敗：' + ((e && e.message) || ''), 502); }
  }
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
    const order = await loadOrder(b.id);
    if (!order) return fail('找不到訂單', 404);
    if (b.action === 'code') {
      order.ibonCode = clean(b.code, 40);
      if (order.status === 'paid' && order.ibonCode) order.status = 'sent';
      if (order.status === 'sent' && !order.ibonCode) order.status = 'paid';
      let mailError = '';
      if (b.notify && order.ibonCode) {
        // ibon keeps files 72 h from upload; we count from now (the code was just obtained)
        order.ibonUploadedAt = new Date().toISOString();
        const m = await sendMail(mails.code(order, twDeadline(order.ibonUploadedAt, 72)));
        if (m.ok) { order.codeMailAt = order.ibonUploadedAt; order.codeMailTo = order.email; } else mailError = m.error;
      }
      await saveOrder(order);
      const { token, ...o } = order; return json({ ...o, mailError });
    }
    if (b.action === 'confirm-paid') {
      if (!['awaiting_payment', 'payment_reported'].includes(order.status)) return fail('這筆訂單不是待確認狀態', 409);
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
