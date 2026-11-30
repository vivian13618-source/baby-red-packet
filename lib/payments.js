// Which payment methods are on, from environment variables (no secrets here: buyers see all of it).
export function manualInfo() {
  const env = process.env, methods = [];
  const online = env.ENABLE_LINEPAY_ONLINE === '1' && !!env.LINE_PAY_CHANNEL_ID && !!env.LINE_PAY_CHANNEL_SECRET;
  if (online) methods.push('linepay_online');
  if (env.ENABLE_LINEPAY_QR === '1') methods.push('linepay_qr');
  const bank = env.BANK_ACCOUNT ? {
    name: env.BANK_NAME || '', code: env.BANK_CODE || '', account: env.BANK_ACCOUNT, holder: env.BANK_HOLDER || '',
  } : null;
  if (bank) methods.push('bank');
  const qrOn = env.ENABLE_LINEPAY_QR === '1';
  const link = qrOn && /^https:\/\/qrcodepay\.line\.me\//.test(env.LINEPAY_QR_LINK || '') ? env.LINEPAY_QR_LINK : null;
  return { methods, qr: qrOn ? (env.LINEPAY_QR_IMAGE || '/linepay-qr.png') : null, qrLink: link, bank };
}
