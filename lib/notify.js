// Store notifications to the owner's LINE through a LINE Official Account (Messaging API push).
// Off until LINE_BOT_TOKEN (channel access token) and LINE_NOTIFY_TO (one or more user IDs, comma separated) are set.
const PAYM = { linepay_qr: 'LINE Pay 掃碼', bank: '轉帳', linepay_online: 'LINE Pay' };

export async function notifyOwner(text) {
  const token = process.env.LINE_BOT_TOKEN;
  const to = String(process.env.LINE_NOTIFY_TO || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!token || !to.length) return { ok: false, skipped: true };
  const results = await Promise.all(to.map((id) =>
    fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ to: id, messages: [{ type: 'text', text: String(text).slice(0, 4900) }] }),
      signal: AbortSignal.timeout(5000),
    }).then((r) => r.ok).catch(() => false)));
  return { ok: results.every(Boolean) };
}

const pagesLine = (o) => {
  const named = o.rcp.filter(Boolean), blank = o.rcp.length - named.length;
  return `共 ${o.rcp.length} 張` + (named.length ? `（給 ${named.join('、')}${blank ? `，另 ${blank} 張沒有 To` : ''}）` : '（都沒有 To）');
};
const base = (o) => [
  `訂單 ${o.id}`,
  `客人：${o.cname}（${o.email}）`,
  pagesLine(o),
  `金額：NT$${o.amount}${o.cutout ? '（含 AI 去背）' : ''}・${PAYM[o.payMethod] || '未選付款方式'}`,
];
export const notes = {
  newOrder: (o) => ['🧧 新訂單，等客人付款', ...base(o)].join('\n'),
  reported: (o, site) => ['💰 客人回報已付款，請核對入帳', ...base(o), `對帳資訊：${o.payNote || '—'}${o.payShotAt ? '（有付款截圖）' : ''}`, `後台確認：${site}/admin.html`].join('\n'),
};
