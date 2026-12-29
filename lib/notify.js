// Store notifications to the owner's LINE through a LINE Official Account (Messaging API push).
// Off until LINE_BOT_TOKEN (channel access token) and LINE_NOTIFY_TO (one or more user IDs, comma separated) are set.
const PAYM = { linepay_qr: 'LINE Pay 掃碼', bank: '轉帳', linepay_online: 'LINE Pay' };

export const ownerIds = () => String(process.env.LINE_NOTIFY_TO || '').split(',').map((s) => s.trim()).filter(Boolean);
export async function notifyOwner(text, extra = [], opts = {}) {
  const token = process.env.LINE_BOT_TOKEN;
  const to = ownerIds();
  if (!token || !to.length) return { ok: false, skipped: true };
  const push = (id, messages) => fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ to: id, messages }),
    signal: AbortSignal.timeout(5000),
  }).then((r) => r.ok).catch(() => false);
  const textMsg = { type: 'text', text: String(text).slice(0, 4900) };
  // if LINE refuses the buttons for any reason, still deliver the text
  const results = await Promise.all(to.map(async (id) =>
    (await push(id, (opts.only ? extra : [textMsg, ...extra]).slice(0, 5))) || (extra.length ? push(id, [textMsg]) : false)));
  return { ok: results.every(Boolean) };
}

const short = (n) => String(n || '').replace(/付款時間 /, '').replace(/手機末 3 碼 /, '末三碼 ');
export const notes = {
  newOrder: (o) => `🧧 新訂單 NT$${o.amount}・${o.rcp.length} 張\n${o.cname || ''}・${o.id}`,
  // shown inside the buttons card (max 160 characters) and as the plain-text fallback
  reported: (o) => `💰 ${o.cname || '客人'} 回報已付款\nNT$${o.amount}・${o.rcp.length} 張${o.cutout ? '（含去背）' : ''}\n${short(o.payNote) || '—'}${o.payShotAt ? '・有截圖' : ''}\n${o.id}`,
};

// buttons under the "客人回報已付款" notice: tap → LINE asks once more → the webhook confirms the order
export const payButtons = (o, site) => ({
  type: 'template', altText: `💰 ${o.cname || '客人'} 回報已付款 NT$${o.amount}`,
  template: {
    type: 'buttons',
    text: notes.reported(o).slice(0, 160),
    actions: [
      { type: 'postback', label: '確認已收款', data: `ask:${o.id}`, displayText: '確認已收款' },
      { type: 'postback', label: '沒收到款項', data: `askno:${o.id}`, displayText: '沒收到款項' },
      { type: 'uri', label: '打開後台', uri: `${site}/admin.html` },
    ],
  },
});
