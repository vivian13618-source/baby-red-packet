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
  // The link inside our printed LINE Pay QR code (public: it is what the QR image says). Env can override.
  const QR_LINK = 'https://qrcodepay.line.me/qr/payment/2QZb%252FIEejq3YujprSQma5XmRj51u2B15URXQx4Uv6fC%252B%252BIQp%252FV6d42AzaZdk8%252FaZ';
  // Opening this link from a phone browser lands on LINE's merchant web page ("存取無效") instead of the LINE app,
  // so it is off unless LINEPAY_QR_LINK is set on purpose.
  void QR_LINK;
  const raw = env.LINEPAY_QR_LINK || '';
  const link = qrOn && /^https:\/\/qrcodepay\.line\.me\//.test(raw) ? raw : null;
  return { methods, qr: qrOn ? (env.LINEPAY_QR_IMAGE || '/linepay-qr.png') : null, qrLink: link, bank };
}
