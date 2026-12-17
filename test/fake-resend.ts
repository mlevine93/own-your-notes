// A stand-in for Resend's send-email API (POST /emails). Keeps every request; nothing leaves this computer.
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export type ResendCall = { auth: string; key: string; body: any };

/** `fail` answers the next N requests with that status instead of sending. */
export async function fakeResend() {
  const calls: ResendCall[] = [];
  const state = { fail: [] as number[] };
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/emails') {
        res.writeHead(404).end();
        return;
      }
      const status = state.fail.shift();
      calls.push({ auth: String(req.headers.authorization ?? ''), key: String(req.headers['idempotency-key'] ?? ''), body: JSON.parse(raw || '{}') });
      if (status) {
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ statusCode: status, name: 'error', message: status === 422 ? 'Invalid `from` field.' : 'Internal server error' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: `fake-${calls.length}` }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, calls, state, close: () => new Promise<void>((r) => srv.close(() => r())) };
}
