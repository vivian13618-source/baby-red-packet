// 7-ELEVEN ibon 文件上傳 Open API client (spec: https://print.ibon.com.tw/openapi/document, OAS 3.0.4 v1.0)
//   1. POST /dropfile/v1.0/auth/getAccessToken  { clientId, secretToken }  → { token }
//      secretToken = Base64( RSA-PKCS#1 v1.5 encrypt("clientid={id}&timestamp={ms}") with the secret key as public key )
//   2. POST /dropfile/v1.0/task/getBasicInfo    { fieldList }  → limits (fileChunkSize MB, fileTotalSize MB …)
//   3. POST /dropfile/v1.0/task/upload          { fileName, serialNo, piece, buffer(base64), jobId(uuid), hashStr(SHA-256 hex), fileSize }
//      → uploadResult S (done) | C (send next piece) | F (too big) | R (duplicate)
//   4. POST /dropfile/v1.0/task/getPincode      { jobId, printFormat, platform } → { pincode, deadline }
// Env: IBON_CLIENT_ID, IBON_SECRET_KEY, IBON_PRINT_FORMAT (default FA4CN1 = A4 一般紙 彩色 單面),
//      IBON_API_BASE (default https://print-api.ibon.com.tw/openapi), IBON_AUTH_SCHEME ('' or 'Bearer')
import { publicEncrypt, constants, createHash, randomUUID } from 'node:crypto';

const base = () => (process.env.IBON_API_BASE || 'https://print-api.ibon.com.tw/openapi').replace(/\/$/, '');
export const ibonReady = () => !!(process.env.IBON_CLIENT_ID && process.env.IBON_SECRET_KEY);

const ERR = {
  E100: '檔案格式不正確', E101: '單個檔案過大', E102: '上傳檔案大小超過上限', E103: '分割檔過大', E104: '不合法的 Base64 字串',
  E105: 'jobId 不存在或未上傳任何檔案', E106: '不合法的列印格式', E107: '不合法的 Email 格式', E108: '檔案不完整',
  R100: '傳入參數不正確', R102: 'RSA 解碼失敗（金鑰不對）', A100: 'IP 不在 ibon 白名單內', A101: 'Client Id 不存在',
  E200: 'ibon 系統維護中', E201: 'API 已停用',
};
class IbonError extends Error { constructor(code, msg) { super(`ibon ${code || ''} ${ERR[code] || msg || '錯誤'}`.trim()); this.code = code; } }

function pem(key) {
  const k = key.includes('BEGIN') ? key : `-----BEGIN PUBLIC KEY-----\n${key.replace(/\s+/g, '').match(/.{1,64}/g).join('\n')}\n-----END PUBLIC KEY-----`;
  return k;
}
export function secretToken(clientId, secretKey, now = Date.now()) {
  const plain = Buffer.from(`clientid=${clientId}&timestamp=${now}`, 'utf8');
  return publicEncrypt({ key: pem(secretKey), padding: constants.RSA_PKCS1_PADDING }, plain).toString('base64');
}

async function call(path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = (process.env.IBON_AUTH_SCHEME ? process.env.IBON_AUTH_SCHEME + ' ' : '') + token;
  const res = await fetch(base() + path, { method: 'POST', headers, body: JSON.stringify(body) });
  let data = {};
  try { data = await res.json(); } catch { throw new IbonError('', `HTTP ${res.status}`); }
  if (!res.ok || (data.status && data.status !== 200) || data.errCode) throw new IbonError(data.errCode || data.errcode, data.message || data.msg || `HTTP ${res.status}`);
  return data.result;
}

export async function getToken() {
  const id = process.env.IBON_CLIENT_ID;
  const r = await call('/dropfile/v1.0/auth/getAccessToken', { clientId: id, secretToken: secretToken(id, process.env.IBON_SECRET_KEY) });
  if (!r || !r.token) throw new IbonError('', '沒有取得 token');
  return r.token;
}

// Upload one PDF and return { pincode, deadline }
export async function uploadPdf(pdf, fileName) {
  const token = await getToken();
  let chunkMB = 0;
  try {
    const info = await call('/dropfile/v1.0/task/getBasicInfo', { fieldList: ['fileChunkSize', 'fileMaxSize', 'fileTotalSize'] }, token);
    chunkMB = parseFloat(info && info.fileChunkSize) || 0;
    const maxMB = parseFloat(info && (info.fileMaxSize || info.fileTotalSize)) || 0;
    if (maxMB && pdf.length > maxMB * 1048576) throw new IbonError('E101');
  } catch (e) { if (e.code === 'E101') throw e; }
  const chunk = chunkMB ? Math.floor(chunkMB * 1048576) : pdf.length;
  const pieces = Math.max(1, Math.ceil(pdf.length / chunk));
  if (pieces > 4) throw new IbonError('E102');
  const jobId = randomUUID();
  const hashStr = createHash('sha256').update(pdf).digest('hex').toUpperCase();
  for (let i = 0; i < pieces; i++) {
    const part = pdf.subarray(i * chunk, Math.min(pdf.length, (i + 1) * chunk));
    const r = await call('/dropfile/v1.0/task/upload', {
      fileName: fileName.slice(0, 100), serialNo: 1, piece: i + 1, buffer: part.toString('base64'), jobId, hashStr, fileSize: pdf.length,
    }, token);
    const u = r && r.uploadResult;
    if (u === 'F') throw new IbonError('E102');
    if (u === 'S' || u === 'R') break;
  }
  const r = await call('/dropfile/v1.0/task/getPincode', { jobId, printFormat: process.env.IBON_PRINT_FORMAT || 'FA4CN1', platform: 'Website' }, token);
  if (!r || !r.pincode) throw new IbonError('', '沒有取得列印碼');
  return { pincode: String(r.pincode), deadline: r.deadline || null, jobId };
}

// Build a PDF (one A4 page per JPEG) — same layout as the admin page's writer
export function makePdf(jpegs) {
  const parts = [], offs = []; let pos = 0;
  const add = (x) => { const b = typeof x === 'string' ? Buffer.from(x, 'latin1') : Buffer.from(x); parts.push(b); pos += b.length; };
  const size = (u) => { let i = 2; while (i < u.length) { if (u[i] !== 0xff) { i++; continue; } const m = u[i + 1], len = (u[i + 2] << 8) | u[i + 3]; if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: (u[i + 5] << 8) | u[i + 6], w: (u[i + 7] << 8) | u[i + 8] }; i += 2 + len; } throw new Error('JPEG 格式錯誤'); };
  const W = 595.28, H = 841.89, n = jpegs.length, obj = (k, body) => { offs[k] = pos; add(`${k} 0 obj\n`); body(); add('\nendobj\n'); };
  add('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, () => add('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => add(`<< /Type /Pages /Count ${n} /Kids [${jpegs.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`));
  jpegs.forEach((u, i) => {
    const p = 3 + i * 3, { w, h } = size(u), cs = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    obj(p, () => add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${p + 1} 0 R >> >> /Contents ${p + 2} 0 R >>`));
    obj(p + 1, () => { add(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${u.length} >>\nstream\n`); add(u); add('\nendstream'); });
    obj(p + 2, () => add(`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`));
  });
  const xref = pos, total = 3 + n * 3; let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let k = 1; k < total; k++) x += String(offs[k]).padStart(10, '0') + ' 00000 n \n';
  add(x + `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return Buffer.concat(parts);
}
