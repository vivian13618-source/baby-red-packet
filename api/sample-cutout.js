// TEMPORARY: cut out the fixed landing-page sample photos (img/src/s1..s5.jpg) and return the PNG as base64 text.
// Takes no user input. Remove after the landing images are made.
import { fail } from '../lib/shared.js';
import { removeBackground } from '../lib/cutout.js';
async function handler(request) {
  const u = new URL(request.url), i = Number(u.searchParams.get('i'));
  if (!(i >= 1 && i <= 5) || u.searchParams.get('k') !== 'brp-samples-2026') return fail('not found', 404);
  const img = await fetch(new URL(`/img/src/s${i}.jpg`, u.origin));
  if (!img.ok) return fail('no sample', 404);
  const png = await removeBackground(Buffer.from(await img.arrayBuffer()), 'image/jpeg');
  return new Response(png.toString('base64'), { headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
}
export const GET = handler;
