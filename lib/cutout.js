// AI background removal (paid add-on) via Replicate. Default model: men1scus/birefnet (BiRefNet, MIT).
// Env: REPLICATE_API_TOKEN (required), REPLICATE_MODEL (optional, "owner/name"), CUTOUT_PRICE (optional, default 39)
export const CUTOUT_PRICE = Number(process.env.CUTOUT_PRICE || 39);
export const cutoutReady = () => !!process.env.REPLICATE_API_TOKEN;

const API = process.env.REPLICATE_API_BASE || 'https://api.replicate.com/v1';
const MODEL = process.env.REPLICATE_MODEL || 'men1scus/birefnet';
let versionCache = null;
const hdr = (extra) => ({ Authorization: `Bearer ${process.env.REPLICATE_API_TOKEN}`, 'Content-Type': 'application/json', ...extra });

async function latestVersion() {
  if (versionCache) return versionCache;
  const r = await fetch(`${API}/models/${MODEL}`, { headers: hdr() });
  if (!r.ok) throw new Error(`找不到去背模型（${r.status}）`);
  const m = await r.json();
  versionCache = m.latest_version && m.latest_version.id;
  if (!versionCache) throw new Error('去背模型沒有可用版本');
  return versionCache;
}

const firstUrl = (out) => (typeof out === 'string' ? out : Array.isArray(out) ? firstUrl(out[out.length - 1]) : out && (out.url || out.image || firstUrl(Object.values(out)[0])));

// image: Buffer (JPEG/PNG). Returns a transparent PNG Buffer.
export async function removeBackground(image, mime = 'image/jpeg') {
  removeBackground.lastSec = 0; removeBackground.failedRun = false;
  const version = await latestVersion();
  const started = Date.now();
  const body = JSON.stringify({ version, input: { image: `data:${mime};base64,${image.toString('base64')}` } });
  let r, p;
  // Replicate throttles low-balance accounts (e.g. 6/min, burst 1): wait and retry a few times
  for (let tries = 0; ; tries++) {
    r = await fetch(`${API}/predictions`, { method: 'POST', headers: hdr({ Prefer: 'wait=50' }), body });
    p = await r.json().catch(() => ({}));
    if (r.status !== 429 || tries >= 3 || Date.now() - started > 30000) break;
    const sec = Number((/resets in ~(\d+)s/.exec(p.detail || '') || [])[1] || r.headers.get('retry-after') || 5);
    await new Promise((res) => setTimeout(res, Math.min(12, sec + 1) * 1000));
  }
  if (r.status === 429) throw new Error('去背的人比較多，請過幾秒再試一次');
  if (!r.ok) throw new Error(p.detail || `去背服務錯誤（${r.status}）`);
  while (!['succeeded', 'failed', 'canceled'].includes(p.status)) {
    if (Date.now() - started > 55000) throw new Error('去背逾時，請再試一次');
    await new Promise((res) => setTimeout(res, 1500));
    r = await fetch(p.urls && p.urls.get ? p.urls.get : `${API}/predictions/${p.id}`, { headers: hdr() });
    p = await r.json();
  }
  removeBackground.lastSec = (p.metrics && p.metrics.predict_time) || 0;
  if (p.status !== 'succeeded') { removeBackground.failedRun = true; throw new Error('去背失敗：' + (p.error || p.status)); }
  const url = firstUrl(p.output);
  if (!url) throw new Error('去背服務沒有回傳圖片');
  const img = await fetch(url);
  if (!img.ok) throw new Error('下載去背結果失敗');
  return Buffer.from(await img.arrayBuffer());
}
