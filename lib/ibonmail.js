// ibon upload through ibon's official email channel:
//   1. Email the order PDF as an attachment from the shop Gmail to ibon's upload address (IBON_UPLOAD_EMAIL)
//   2. ibon auto-replies (「ibon文件下載-通知函」) within minutes with a 10-digit pickup code
//   3. Read the reply from the shop Gmail over IMAP, match it to the order, save the code, email the customer
// Env: IBON_UPLOAD_EMAIL, plus SMTP_USER / SMTP_PASS (same Gmail app password works for IMAP)
import { readPage, saveOrder, listOrders } from './shared.js';
import { makePdf } from './ibon.js';
import { mailReady, sendMail, mails, twDeadline } from './mail.js';

export const ibonMailReady = () => mailReady() && /@/.test(process.env.IBON_UPLOAD_EMAIL || '');
const MAX_BYTES = 9.5 * 1048576; // ibon email limit is 10 MB per message

async function buildPdf(order) {
  const pages = [];
  for (let i = 0; i < order.rcp.length; i++) {
    const r = await readPage(order.id, String(i));
    if (!r) throw new Error(`第 ${i + 1} 頁印刷檔不存在`);
    pages.push(Buffer.from(await new Response(r.stream).arrayBuffer()));
  }
  return makePdf(pages);
}

export async function sendToIbon(order) {
  const pdf = await buildPdf(order);
  if (pdf.length > MAX_BYTES) throw new Error(`PDF ${(pdf.length / 1048576).toFixed(1)} MB 超過 ibon Email 上限 10 MB`);
  const { default: nodemailer } = await import('nodemailer');
  const t = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com', port: Number(process.env.SMTP_PORT || 465), secure: (process.env.SMTP_PORT || '465') === '465',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  await t.sendMail({
    from: { name: process.env.MAIL_FROM_NAME || '寶寶紅包袋', address: process.env.SMTP_USER },
    to: process.env.IBON_UPLOAD_EMAIL,
    subject: order.id, text: order.id,
    attachments: [{ filename: `${order.id}.pdf`, content: pdf, contentType: 'application/pdf' }],
  });
  order.ibonMailSentAt = new Date().toISOString();
  order.ibonPending = true;
  // re-upload: the old code is replaced by the one in ibon's next reply
  if (order.ibonCode) { order.prevIbonCodes = [...(order.prevIbonCodes || []), order.ibonCode]; order.ibonCode = ''; }
  delete order.ibonError;
  await saveOrder(order);
}

// Pull a pickup code out of ibon's reply. ibon codes are 10 digits; prefer one labelled 取件編號/取件碼/列印碼.
export function parseCode(text) {
  const t = (text || '').replace(/\s+/g, ' ');
  const near = /(取件編號|取件碼|列印碼|取件代碼|Pickup)[^0-9]{0,30}(\d{6,12})/i.exec(t);
  if (near) return near[2];
  const any = t.match(/(?<!\d)\d{10}(?!\d)/g);
  return any && any.length ? any[0] : null;
}

// Choose ibon's reply for one order. Only mail sent by ibon counts: a customer replying to our
// 「ibon 列印碼 XXXXXXXXXX」mail quotes an old code and the new order id, and must never match.
// Prefer the reply naming this order's PDF; else the oldest unused ibon reply after we sent.
// A code already given to any order is never reused.
export function pickReply(o, replies, usedUids, usedCodes) {
  const own = (process.env.SMTP_USER || '').toLowerCase();
  const sentAt = new Date(o.ibonMailSentAt).getTime() - 60e3;
  const ok = replies.filter((r) => r.code && !usedUids.has(r.uid) && !usedCodes.has(r.code)
    && /ibon/.test(r.from || '') && !(own && (r.from || '').includes(own))
    && new Date(r.date).getTime() >= sentAt);
  const named = ok.find((r) => r.text.includes(`${o.id}.pdf`)) || ok.find((r) => r.text.includes(o.id));
  if (named) return named;
  // fallback only when the reply names no other order's file
  const anon = ok.filter((r) => !/BRP\d{6}-[A-Z0-9]{6}/.test(r.text));
  return anon.sort((a, b) => new Date(a.date) - new Date(b.date))[0] || null;
}

// Read recent ibon replies and finish every pending order they match. Returns number of orders completed.
export async function checkIbonReplies(onlyOrders) {
  if (!ibonMailReady()) return 0;
  const all = await listOrders();
  const pending = (onlyOrders || all).filter((o) => o.ibonPending && !o.ibonCode)
    .sort((a, b) => (a.ibonMailSentAt < b.ibonMailSentAt ? -1 : 1));
  if (!pending.length) return 0;
  const since = new Date(new Date(pending[0].ibonMailSentAt).getTime() - 10 * 60e3);
  const { ImapFlow } = await import('imapflow');
  const { simpleParser } = await import('mailparser');
  const client = new ImapFlow({
    host: process.env.IMAP_HOST || 'imap.gmail.com', port: 993, secure: true, logger: false,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  const replies = [];
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const uids = await client.search({ since, from: 'ibon' }, { uid: true });
      for (const uid of (uids || []).slice(-50)) {
        const msg = await client.fetchOne(uid, { source: true, internalDate: true }, { uid: true });
        if (!msg || !msg.source) continue;
        const m = await simpleParser(msg.source);
        const text = [m.subject, m.text, m.html ? String(m.html).replace(/<[^>]+>/g, ' ') : ''].join(' ');
        const from = ((m.from && m.from.value) || []).map((a) => (a.address || '').toLowerCase()).join(',');
        replies.push({ uid, date: m.date || msg.internalDate, from, text, code: parseCode(text) });
      }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }

  const used = new Set(all.map((o) => o.ibonReplyUid).filter(Boolean));
  const usedCodes = new Set(all.flatMap((o) => [o.ibonCode, ...(o.prevIbonCodes || [])]).filter(Boolean));
  let done = 0;
  for (const o of pending) {
    const hit = pickReply(o, replies, used, usedCodes);
    if (!hit) continue;
    used.add(hit.uid); usedCodes.add(hit.code);
    o.ibonCode = hit.code; o.ibonReplyUid = hit.uid; o.ibonPending = false;
    o.ibonUploadedAt = new Date(hit.date).toISOString(); o.status = 'sent'; o.ibonAuto = 'email';
    const m = await sendMail(mails.code(o, twDeadline(o.ibonUploadedAt, 72)));
    if (m.ok) { o.codeMailAt = new Date().toISOString(); o.codeMailTo = o.email; }
    await saveOrder(o);
    done++;
  }
  // keep a hint for debugging when replies arrived but none could be parsed
  if (!done && replies.length && pending[0]) {
    const p = pending[0]; p.ibonReplySample = replies[replies.length - 1].text.slice(0, 300); await saveOrder(p);
  }
  return done;
}

// Send, then wait up to ~70 s for ibon's reply so the whole thing usually finishes in one click.
export async function emailFulfil(order) {
  await sendToIbon(order);
  for (let i = 0; i < 7; i++) {
    await new Promise((r) => setTimeout(r, 10000));
    try { if (await checkIbonReplies([order])) return { ok: true, pincode: order.ibonCode }; } catch (e) { console.error('imap check', e && e.message); }
  }
  return { pending: true };
}
