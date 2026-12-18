// Daily privacy cleanup (run by Vercel Cron, see vercel.json):
//   1. Draft orders never placed: delete photos/print files 3 days after the draft was created
//   2. Sent orders: delete photos/print files 30 days after the pickup code was emailed
//   3. Shop Gmail: permanently delete the mails we sent to ibon (they carry the print PDF) once older than 4 days,
//      so no PDF stays in the mailbox longer than 5 days (ibon itself keeps files 3 days)
// Order records (no photos) are kept for accounting.
import { listOrders, saveOrder, deleteOrderFiles } from './shared.js';

const DAY = 86400e3;
export const DRAFT_DAYS = 3, SENT_DAYS = 30, MAIL_DAYS = 4;

// pure rule, exported for tests
export function filesToDelete(o, now = Date.now()) {
  if (o.filesDeletedAt) return '';
  if (o.status === 'draft' && now - new Date(o.createdAt).getTime() > DRAFT_DAYS * DAY) return 'draft';
  const sentAt = o.codeMailAt || o.ibonUploadedAt;
  if (o.status === 'sent' && sentAt && now - new Date(sentAt).getTime() > SENT_DAYS * DAY) return 'sent';
  return '';
}

export async function cleanOrders(now = Date.now()) {
  const done = [];
  for (const o of await listOrders()) {
    const why = filesToDelete(o, now);
    if (!why) continue;
    await deleteOrderFiles(o.id);
    o.filesDeletedAt = new Date(now).toISOString(); o.filesDeletedBy = 'auto-' + why; o.uploaded = [];
    await saveOrder(o);
    done.push(`${o.id}:${why}`);
  }
  return done;
}

// Permanently remove our uploads to ibon from Gmail: Sent → Trash → expunge.
export async function cleanSentUploads(now = Date.now()) {
  const to = process.env.IBON_UPLOAD_EMAIL;
  if (!to || !process.env.SMTP_USER || !process.env.SMTP_PASS) return { skipped: true };
  const { ImapFlow } = await import('imapflow');
  const client = new ImapFlow({
    host: process.env.IMAP_HOST || 'imap.gmail.com', port: 993, secure: true, logger: false,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  await client.connect();
  let moved = 0, purged = 0;
  try {
    const boxes = await client.list();
    const sent = boxes.find((b) => b.specialUse === '\\Sent');
    const trash = boxes.find((b) => b.specialUse === '\\Trash');
    if (!sent || !trash) return { error: 'Gmail Sent/Trash folder not found' };
    const before = new Date(now - MAIL_DAYS * DAY);
    let lock = await client.getMailboxLock(sent.path);
    let ids = [];
    try {
      // only mails WE sent to the ibon upload address, with an order PDF attached
      ids = (await client.search({ to, before }, { uid: true })) || [];
      if (ids.length) { await client.messageMove(ids, trash.path, { uid: true }); moved = ids.length; }
    } finally { lock.release(); }
    lock = await client.getMailboxLock(trash.path);
    try {
      const inTrash = (await client.search({ to }, { uid: true })) || [];
      if (inTrash.length) { await client.messageDelete(inTrash, { uid: true }); purged = inTrash.length; }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
  return { moved, purged };
}
