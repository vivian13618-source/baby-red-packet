// Routing middleware: the test site (www-uat.babyhongbao.com) asks for a password before anything loads.
// Production hosts pass straight through. If STAGING_PASSWORD is not set, the test site stays closed.
export const config = { matcher: '/:path*' };
const UAT = 'www-uat.babyhongbao.com';
const pass = () => new Response(null, { headers: { 'x-middleware-next': '1' } });
function same(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
export default function middleware(request) {
  const host = (request.headers.get('host') || '').toLowerCase();
  if (host !== UAT) return pass();
  const want = process.env.STAGING_PASSWORD || '';
  const auth = request.headers.get('authorization') || '';
  let got = '';
  if (auth.startsWith('Basic ')) { try { got = atob(auth.slice(6)).split(':').slice(1).join(':'); } catch {} }
  if (want && same(got, want)) {
    const r = pass(); r.headers.set('x-robots-tag', 'noindex, nofollow'); return r;
  }
  return new Response(want ? '測試站需要密碼' : '測試站尚未設定密碼（STAGING_PASSWORD）', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="babyhongbao UAT", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' },
  });
}
