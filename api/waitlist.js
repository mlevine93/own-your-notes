// POST /api/waitlist on Vercel. Each signup is one private Vercel Blob file, waitlist/<email>.json,
// in the store connected to this project (credentials come from Vercel; nothing to configure here).
import { head, put, BlobNotFoundError } from '@vercel/blob';
import { handleWaitlist } from './_waitlist.js';

const path = (email) => `waitlist/${email}.json`;
const store = {
  async has(email) {
    try { await head(path(email)); return true; } catch (e) { if (e instanceof BlobNotFoundError) return false; throw e; }
  },
  async add(email, record) {
    await put(path(email), JSON.stringify(record), { access: 'private', addRandomSuffix: false, allowOverwrite: false, contentType: 'application/json' });
  },
};

export async function POST(request) {
  try { return await handleWaitlist(request, store); } catch (e) {
    console.error('waitlist failed', e?.name, e?.message);
    return new Response(JSON.stringify({ ok: false, error: "That didn't go through. Try again in a minute." }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}
export function GET() { return new Response(JSON.stringify({ ok: false, error: 'Use POST.' }), { status: 405, headers: { 'Content-Type': 'application/json' } }); }
