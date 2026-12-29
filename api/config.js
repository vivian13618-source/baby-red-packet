// GET /api/config — which payment methods are switched on, and the details buyers need to pay manually.
// Env: ENABLE_LINEPAY_ONLINE=1, ENABLE_LINEPAY_QR=1, BANK_NAME, BANK_CODE, BANK_ACCOUNT, BANK_HOLDER
import { json, PRICE } from '../lib/shared.js';
import { cutoutReady, CUTOUT_PRICE } from '../lib/cutout.js';
import { manualInfo } from '../lib/payments.js';

async function handler() {
  const contact = process.env.CONTACT_EMAIL || process.env.SMTP_USER || '';
  return json({ env: process.env.VERCEL_ENV || 'development', price: PRICE, cutout: cutoutReady() ? CUTOUT_PRICE : 0, contact, ...manualInfo() });
}
export const GET = handler;
