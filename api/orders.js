// POST /api/orders — create a draft order. Returns { id, token, pages } for uploading print pages.
import { json, fail, clean, newOrderId, newToken, saveOrder, PRICE, MAX_PAGES } from '../lib/shared.js';
import { cutoutReady, CUTOUT_PRICE } from '../lib/cutout.js';
import { validEmail } from '../lib/mail.js';

// design keys are only labels (the print pages are rendered in the browser), so accept any well-formed key
const KEY = /^[a-z0-9]{1,12}$/;
const FRONTS = { includes: (k) => typeof k === 'string' && KEY.test(k) };
const BACKS = FRONTS;

import { manualInfo } from '../lib/payments.js';

// GET /api/config (rewritten here) — payment methods and prices for the editor
async function configHandler() {
  const contact = process.env.CONTACT_EMAIL || process.env.SMTP_USER || '';
  return json({ env: process.env.VERCEL_ENV || 'development', price: PRICE, cutout: cutoutReady() ? CUTOUT_PRICE : 0, contact, ...manualInfo() });
}
export const GET = configHandler;

// where the buyer came from (utm_* / gclid / referrer), recorded by /track.js in the browser
function source(x) {
  if (!x || typeof x !== 'object') return null;
  const o = {};
  for (const k of ['s', 'm', 'c', 't', 'n', 'g', 'land']) if (x[k]) o[k] = clean(x[k], 80);
  return Object.keys(o).length ? o : null;
}

async function handler(request) {
  if (request.method !== 'POST') return fail('Method not allowed', 405);
  let b; try { b = await request.json(); } catch { return fail('資料格式錯誤'); }

  // recipients are optional: none → one page without the "To:" line (stored as [''])
  // one entry per printed page; an empty string is a page without the "To:" line
  if (Array.isArray(b.rcp) && b.rcp.length > MAX_PAGES) return fail(`一組最多 ${MAX_PAGES} 張`);
  let rcp = Array.isArray(b.rcp) ? b.rcp.map((r) => clean(r, 6)).slice(0, MAX_PAGES) : [];
  if (!rcp.length) rcp = [''];
  const order = {
    id: newOrderId(),
    token: newToken(),
    status: 'draft',                 // draft → pending_payment → paid → sent (or cancelled)
    createdAt: new Date().toISOString(),
    // paid add-on: AI background removal (the server sets the price)
    cutout: !!b.cutout && cutoutReady(),
    amount: PRICE + (b.cutout && cutoutReady() ? CUTOUT_PRICE : 0),
    baby: clean(b.baby, 6),
    rcp,
    occ: b.occ === 'bday' ? 'bday' : 'ny',
    dirs: rcp.map((_, i) => (Array.isArray(b.dirs) && b.dirs[i] === 'from' ? 'from' : 'to')),
    tpl: FRONTS.includes(b.tpl) ? b.tpl : 'yy',
    // one front template per recipient, at most 6 different ones
    tpls: rcp.map((_, i) => (Array.isArray(b.tpls) && FRONTS.includes(b.tpls[i]) ? b.tpls[i] : (FRONTS.includes(b.tpl) ? b.tpl : 'yy'))),
    back: BACKS.includes(b.back) ? b.back : 'knot',
    backs: rcp.map((_, i) => (Array.isArray(b.backs) && BACKS.includes(b.backs[i]) ? b.backs[i] : (BACKS.includes(b.back) ? b.back : 'knot'))),
    cname: clean(b.cname, 20),
    phone: clean(b.phone, 10).replace(/\D/g, ''),
    email: clean(b.email, 100).toLowerCase(),
    payMethod: ['linepay_online', 'linepay_qr', 'bank'].includes(b.payMethod) ? b.payMethod : '',
    uploaded: [],
    ibonCode: '',
    src: source(b.src),
  };
  if (!order.cname) return fail('請填寫稱呼');
  if (!validEmail(order.email)) return fail('Email 格式錯誤');
  if (b.agree !== true) return fail('請同意照片使用方式');
  if (new Set(order.tpls.map((t, i) => t + '+' + order.backs[i])).size > 6) return fail('正面款式最多混搭 6 款');

  await saveOrder(order);
  return json({ id: order.id, token: order.token, pages: rcp.length });
}

export const POST = handler;
