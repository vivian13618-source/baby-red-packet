// POST /api/line-webhook — LINE Official Account webhook.
//  • owner sends "綁定" → reply with their LINE user ID (for LINE_NOTIFY_TO)
//  • owner taps "確認已收款" under a payment notice → ask once more → confirm the order, upload to ibon,
//    wait for the pickup code and report back. Only user IDs listed in LINE_NOTIFY_TO can do this.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { loadOrder, saveOrder } from '../lib/shared.js';
import { autoFulfil } from '../lib/fulfil.js';
import { ibonMailReady, checkIbonReplies } from '../lib/ibonmail.js';
import { ownerIds, notifyOwner } from '../lib/notify.js';

const OPEN = ['awaiting_payment', 'payment_reported'];
const ID = /^BRP\d{6}-[A-Z0-9]{6}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function reply(token, replyToken, messages) {
  await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ replyToken, messages: messages.map((m) => (typeof m === 'string' ? { type: 'text', text: m } : m)) }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}
const askBox = (text, yes, label) => ({
  type: 'template', altText: text,
  template: { type: 'confirm', text: text.slice(0, 240), actions: [
    { type: 'postback', label, data: yes, displayText: label },
    { type: 'postback', label: '取消', data: 'cancel', displayText: '取消' },
  ] },
});

async function confirmPaid(id) {
  let o = await loadOrder(id);
  if (!o || !OPEN.includes(o.status)) return;
  o.status = 'paid'; o.paidAt = new Date().toISOString(); o.payMatch = 'line';
  await saveOrder(o);
  const f = await autoFulfil(o);
  if (f && f.error) return notifyOwner(`⚠️ ${id} 已確認收款，但上傳 ibon 失敗：${f.error}\n請到後台按「重新上傳 ibon」`);
  if (f && f.skipped) return notifyOwner(`✅ ${id} 已確認收款。ibon 自動上傳沒有設定，請到後台手動處理`);
  // email upload: wait for ibon's reply here, because no admin page is open to pick it up
  if (ibonMailReady()) {
    for (let i = 0; i < 8; i++) {
      o = await loadOrder(id);
      if (o.ibonCode || o.ibonError || !o.ibonPending) break;
      await sleep(10000);
      try { await checkIbonReplies([await loadOrder(id)]); } catch (e) { console.error('checkIbonReplies', e && e.message); }
    }
  }
  o = await loadOrder(id);
  if (o.ibonCode && o.codeMailAt) return notifyOwner(`✅ ${id} 完成：列印碼 ${o.ibonCode} 已寄到客人的 Email`);
  if (o.ibonCode) return notifyOwner(`⚠️ ${id} 拿到列印碼 ${o.ibonCode}，但寄信給客人失敗，請到後台用「複製訊息」手動傳`);
  if (o.ibonError) return notifyOwner(`⚠️ ${id} 上傳 ibon 失敗：${o.ibonError}\n請到後台處理`);
  return notifyOwner(`⏳ ${id} 已確認收款並寄給 ibon，還沒收到 ibon 回信。打開後台會自動再檢查`);
}

async function handler(request) {
  if (request.method !== 'POST') return new Response('ok');
  const secret = process.env.LINE_BOT_SECRET, token = process.env.LINE_BOT_TOKEN;
  const raw = await request.text();
  if (!secret || !token) return new Response('ok');
  const sig = Buffer.from(request.headers.get('x-line-signature') || '');
  const want = Buffer.from(createHmac('sha256', secret).update(raw).digest('base64'));
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return new Response('bad signature', { status: 401 });
  let body; try { body = JSON.parse(raw); } catch { return new Response('ok'); }
  const jobs = [];
  for (const ev of body.events || []) {
    const uid = ev.source && ev.source.userId, rt = ev.replyToken;
    if (ev.type === 'message' && ev.message?.type === 'text' && ev.message.text.trim() === '綁定' && rt && uid) {
      await reply(token, rt, [`你的 LINE ID：\n${uid}\n\n把這串填進 Vercel 的 LINE_NOTIFY_TO，就會收到新訂單通知。`]);
      continue;
    }
    if (ev.type !== 'postback' || !rt) continue;
    if (!uid || !ownerIds().includes(uid)) { await reply(token, rt, ['這個按鈕只有店家可以使用']); continue; }
    const [act, id] = String(ev.postback?.data || '').split(':');
    if (act === 'cancel') { await reply(token, rt, ['好，沒有變更']); continue; }
    if (!ID.test(id || '')) continue;
    const o = await loadOrder(id);
    if (!o) { await reply(token, rt, [`找不到訂單 ${id}`]); continue; }
    if (!OPEN.includes(o.status)) { await reply(token, rt, [`${id} 已經處理過了，不用再按（${o.ibonCode ? '列印碼 ' + o.ibonCode : '狀態：' + o.status}）`]); continue; }
    if (act === 'ask') { await reply(token, rt, [askBox(`確定 ${id} 的 NT$${o.amount} 已經入帳了嗎？確認後會上傳 ibon，並把列印碼寄給 ${o.email}`, `yes:${id}`, '確定已收款')]); continue; }
    if (act === 'askno') { await reply(token, rt, [askBox(`確定 ${id} 沒有收到 NT$${o.amount}？訂單會退回「等客人付款」`, `no:${id}`, '確定沒收到')]); continue; }
    if (act === 'no') {
      o.status = 'awaiting_payment'; o.payNote = (o.payNote || '') + '（查無入帳）'; await saveOrder(o);
      await reply(token, rt, [`好，${id} 已退回「等客人付款」。需要的話可以回信跟客人確認`]); continue;
    }
    if (act === 'yes') {
      await reply(token, rt, [`收到！${id} 已確認收款，正在上傳 ibon，拿到列印碼會再通知你（約 1–2 分鐘）`]);
      jobs.push(confirmPaid(id).catch((e) => notifyOwner(`⚠️ ${id} 處理時發生錯誤：${(e && e.message) || e}，請到後台查看`)));
    }
  }
  await Promise.all(jobs);
  return new Response('ok');
}
export const POST = handler;
export const GET = () => new Response('ok');
