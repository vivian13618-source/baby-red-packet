// Outgoing email through Gmail SMTP (app password). Env: SMTP_USER, SMTP_PASS, MAIL_FROM_NAME (optional).
// Every send is best-effort: callers decide whether a failure matters; nothing here throws past sendMail().
export const validEmail = (e) => typeof e === 'string' && e.length <= 100 && /^[^\s@<>"]+@[^\s@<>"]+\.[A-Za-z]{2,}$/.test(e);
export const mailReady = () => !!(process.env.SMTP_USER && process.env.SMTP_PASS);

let transport;
async function getTransport() {
  if (transport) return transport;
  const { default: nodemailer } = await import('nodemailer');
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT || 465),
    secure: (process.env.SMTP_PORT || '465') === '465',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  return transport;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function sendMail({ to, subject, lines, attachments }) {
  if (!mailReady()) return { ok: false, error: 'SMTP 尚未設定' };
  if (!validEmail(to)) return { ok: false, error: 'Email 格式錯誤' };
  // [[按鈕文字|https://…]] becomes a button; [[img|https://…]] an image
  const LINK = /\[\[(.+?)\|(https?:\/\/[^\]\s]+)\]\]/g;
  const text = lines.join('\n').replace(LINK, (_, t, u) => (t === 'img' ? '' : `${t}：${u}`));
  const html = `<div style="font-family:'Noto Sans TC',system-ui,sans-serif;font-size:16px;line-height:1.7;color:#2a1a14;max-width:560px">
    <div style="background:#9e1b22;color:#fff6e8;padding:14px 18px;border-radius:12px 12px 0 0;font-weight:900;font-size:18px">寶寶紅包袋</div>
    <div style="border:1px solid #eadfd2;border-top:0;padding:18px;border-radius:0 0 12px 12px">${lines.map((l) => l ? `<p style="margin:0 0 8px">${esc(l).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\[\[(.+?)\|(https?:\/\/[^\]\s]+?)\]\]/g, (_, t, u) => t === 'img' ? `<img src="${u}" width="200" height="200" alt="LINE Pay 收款碼" style="border:1px solid #eadfd2;border-radius:8px">` : `<a href="${u}" style="display:inline-block;background:#1f7a3e;color:#fff;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:10px">${t}</a>`)}</p>` : '<p style="margin:0 0 8px">&nbsp;</p>').join('')}</div><p style="font-size:12px;color:#7a665c;text-align:center;margin:12px 0 0">寶寶紅包袋 babyhongbao.com・by 好用製造所 Handy Works</p></div>`;
  try {
    const t = await getTransport();
    const info = await t.sendMail({
      from: { name: process.env.MAIL_FROM_NAME || '寶寶紅包袋', address: process.env.SMTP_USER },
      to, subject, text: text.replace(/\*\*/g, ''), html, attachments,
    });
    return { ok: true, id: info.messageId };
  } catch (e) {
    console.error('mail failed', subject, e && e.message);
    return { ok: false, error: '寄信失敗：' + ((e && e.message) || '未知錯誤') };
  }
}

/* ---------- message templates ---------- */
const whose = (o) => (o.baby ? o.baby + '的' : '');
const pagesText = (o) => { const r = o.rcp.filter(Boolean); return `共 ${o.rcp.length} 張${r.length ? '：' + r.join('、') : ''}`; };
export const mails = {
  awaitPay: (o, { payUrl, qrImg, qrLink, bank, others = [] }) => ({
    to: o.email,
    subject: `【寶寶紅包袋】請完成付款 NT$${o.amount}・訂單 ${o.id}`,
    lines: [
      `${o.cname}您好，`, '',
      `${whose(o)}紅包袋訂單已建立（${pagesText(o)}）。`,
      `訂單編號：**${o.id}**`,
      `應付金額：**NT$${o.amount}**${o.cutout ? '（含寶寶去背）' : ''}`, '',
      ...(qrLink ? [`用手機看這封信的話，按下面的按鈕會直接打開 LINE Pay，輸入 NT$${o.amount} 付款：`, `[[用 LINE Pay 付款|${qrLink}]]`, ''] : []),
      ...(qrImg ? [qrLink ? '用電腦看的話，用手機 LINE 掃描收款碼：' : '用 LINE 掃描收款碼付款，自己輸入金額：', `[[img|${qrImg}]]`] : []),
      ...(bank ? ['', `或轉帳到 ${bank.name}${bank.code ? '（' + bank.code + '）' : ''} 帳號 **${bank.account}**${bank.holder ? '，戶名 ' + bank.holder : ''}`] : []),
      ...(others.length ? ['', `另外，你還有 ${others.length} 筆訂單還沒付款（${others.map((x) => x.id + ' NT$' + x.amount).join('、')}），可以合併成一次付款，付完在回報頁勾選多筆一起回報。`] : []),
      '', '付款完成後，請到這裡回報付款時間，我們核對入帳後就會寄 ibon 列印碼給你：',
      `[[回報付款|${payUrl}]]`, '',
      '已經付款並回報過的話，可以忽略這封信。', '',
      '寶寶紅包袋',
    ],
  }),
  received: (o) => ({
    to: o.email,
    subject: o.status === 'paid' ? `【寶寶紅包袋】已收到你的訂單 ${o.id}` : `【寶寶紅包袋】已收到你的付款通知・訂單 ${o.id}`,
    lines: [
      `${o.cname}您好，`, '',
      o.status === 'paid' ? `我們已收到${whose(o)}紅包袋訂單（${pagesText(o)}）。` : `我們已收到${whose(o)}紅包袋訂單的付款通知${o.payNote ? '（' + o.payNote + '）' : ''}。`,
      `訂單編號：**${o.id}**`, '',
      o.status === 'paid' ? '付款已完成，我們正在製作印刷檔。' : '我們確認入帳後就會開始製作。',
      '完成後會用這個信箱寄 7-ELEVEN ibon 列印碼給你，通常在 15 分鐘內。', '',
      '寶寶紅包袋',
    ],
  }),
  code: (o, deadline) => ({
    to: o.email,
    subject: `【寶寶紅包袋】${whose(o)}紅包袋好囉！ibon 列印碼 ${o.ibonCode}`,
    lines: [
      `${o.cname}您好，`, '',
      `${whose(o)}專屬紅包袋做好了，${pagesText(o)}。`, '',
      `7-ELEVEN ibon 列印碼：**${o.ibonCode}**`,
      `訂單編號：${o.id}`, '',
      `**請在 ${deadline} 前列印**：ibon 只保留檔案 3 天，過期請回信給我們，我們會重新上傳。`, '',
      '列印方式：',
      '1. 到任一間 7-ELEVEN，在 ibon 機台選「列印／掃描」→「雲端列印」，輸入列印碼',
      '2. 紙張選 A4、彩色，建議選「特殊用紙」（比較厚，紅包袋比較挺），尺寸選「實際大小」（不要選符合頁面）',
      '3. 印好後沿黑色實線剪下、虛線摺、「上膠」處黏合，上方開口放紅包', '',
      o.occ === 'bday' ? '祝壽星生日快樂，全家平安健康！' : '祝你和寶寶新年快樂！',
      '寶寶紅包袋',
    ],
  }),
};

// "12/18（四）20:30" in Taiwan time
export function twDeadline(fromISO, hours) {
  const d = new Date(new Date(fromISO).getTime() + hours * 3600e3 + 8 * 3600e3);
  const wd = '日一二三四五六'[d.getUTCDay()];
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${wd}）${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}
