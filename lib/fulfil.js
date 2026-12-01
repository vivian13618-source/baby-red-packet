// After payment: build the print PDF, upload it to ibon through the Open API, save the pickup code and email the customer.
import { readPage, saveOrder } from './shared.js';
import { ibonReady, uploadPdf, makePdf } from './ibon.js';
import { sendMail, mails, twDeadline } from './mail.js';
import { ibonMailReady, emailFulfil } from './ibonmail.js';

// ibon returns local Taiwan time without a zone, e.g. "2025-08-21T15:50:36.07"
function fmtIbonDeadline(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(s || '');
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return `${+m[2]}/${+m[3]}（${'日一二三四五六'[d.getUTCDay()]}）${m[4]}:${m[5]}`;
}

export async function autoFulfil(order) {
  if (order.filesDeletedAt) return { error: '照片檔已刪除，無法上傳' };
  if (!ibonReady()) {
    if (!ibonMailReady()) return { skipped: true };
    try { return await emailFulfil(order); }
    catch (e) { order.ibonError = 'Email 上傳失敗：' + ((e && e.message) || ''); order.ibonPending = false; await saveOrder(order); return { error: order.ibonError }; }
  }
  try {
    const pages = [];
    for (let i = 0; i < order.rcp.length; i++) {
      const r = await readPage(order.id, String(i));
      if (!r) throw new Error(`第 ${i + 1} 頁印刷檔不存在`);
      pages.push(Buffer.from(await new Response(r.stream).arrayBuffer()));
    }
    const pdf = makePdf(pages);
    const { pincode, deadline } = await uploadPdf(pdf, `紅包袋_${order.id}.pdf`);
    order.ibonCode = pincode;
    order.ibonUploadedAt = new Date().toISOString();
    order.ibonDeadline = deadline;
    order.ibonAuto = true;
    order.status = 'sent';
    delete order.ibonError;
    const m = await sendMail(mails.code(order, fmtIbonDeadline(deadline) || twDeadline(order.ibonUploadedAt, 72)));
    if (m.ok) { order.codeMailAt = new Date().toISOString(); order.codeMailTo = order.email; }
    await saveOrder(order);
    return { ok: true, pincode, mailError: m.ok ? '' : m.error };
  } catch (e) {
    console.error('ibon auto upload failed', order.id, e && e.message);
    order.ibonError = (e && e.message) || '上傳失敗';
    await saveOrder(order);
    return { error: order.ibonError };
  }
}
