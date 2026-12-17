// POST /api/line-webhook — LINE Official Account webhook. Only job: when the owner sends "綁定",
// reply with their LINE user ID so it can be put in LINE_NOTIFY_TO. Replies are free messages.
import { createHmac, timingSafeEqual } from 'node:crypto';

async function handler(request) {
  if (request.method !== 'POST') return new Response('ok');
  const secret = process.env.LINE_BOT_SECRET, token = process.env.LINE_BOT_TOKEN;
  const raw = await request.text();
  if (!secret || !token) return new Response('ok');
  const sig = Buffer.from(request.headers.get('x-line-signature') || '');
  const want = Buffer.from(createHmac('sha256', secret).update(raw).digest('base64'));
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return new Response('bad signature', { status: 401 });
  let body; try { body = JSON.parse(raw); } catch { return new Response('ok'); }
  for (const ev of body.events || []) {
    const text = ev.type === 'message' && ev.message?.type === 'text' ? ev.message.text.trim() : '';
    if (text !== '綁定' || !ev.replyToken || !ev.source?.userId) continue;
    await fetch('https://api.line.me/v2/bot/message/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ replyToken: ev.replyToken, messages: [{ type: 'text', text: `你的 LINE ID：\n${ev.source.userId}\n\n把這串填進 Vercel 的 LINE_NOTIFY_TO，就會收到新訂單通知。` }] }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});
  }
  return new Response('ok');
}
export const POST = handler;
export const GET = () => new Response('ok');
