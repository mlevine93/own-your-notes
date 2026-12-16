// A stand-in for the few Stripe API calls hosted mode makes, so tests never reach Stripe.
// It answers the official Node SDK (pointed here with host/port/protocol) with Stripe-shaped JSON.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Stripe from 'stripe';

/** Turns Stripe's form encoding (a[b][0][c]=1) into nested objects. */
function parseForm(body: string): any {
  const out: any = {};
  for (const [k, v] of new URLSearchParams(body)) {
    const parts = k.replace(/\]/g, '').split('[');
    let cur = out;
    parts.forEach((p, i) => {
      if (i === parts.length - 1) cur[p] = v;
      else cur = cur[p] ??= /^\d+$/.test(parts[i + 1]) ? [] : {};
    });
  }
  return out;
}

export interface FakeSub {
  id: string;
  object: 'subscription';
  status: string;
  customer: string;
  metadata: Record<string, string>;
  items: { object: 'list'; data: { id: string; object: 'subscription_item'; quantity: number }[] };
}

export async function fakeStripe() {
  const sessions: any[] = [];
  const portals: any[] = [];
  const subs = new Map<string, FakeSub>();
  const updates: any[] = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const send = (status: number, obj: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json', 'request-id': `req_${++n}` });
        res.end(JSON.stringify(obj));
      };
      if (!String(req.headers.authorization ?? '').startsWith('Bearer sk_test_')) return send(401, { error: { type: 'invalid_request_error', message: 'Bad key' } });
      const p = parseForm(body);
      const url = new URL(req.url ?? '/', 'http://x');
      if (req.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
        const s = { id: `cs_test_${++n}`, object: 'checkout.session', url: `https://checkout.stripe.test/c/pay/cs_test_${n}`, mode: p.mode, ...p };
        sessions.push(s);
        return send(200, s);
      }
      if (req.method === 'POST' && url.pathname === '/v1/billing_portal/sessions') {
        const s = { id: `bps_${++n}`, object: 'billing_portal.session', url: `https://billing.stripe.test/p/session/${n}`, ...p };
        portals.push(s);
        return send(200, s);
      }
      const m = /^\/v1\/subscriptions\/([^/]+)$/.exec(url.pathname);
      if (m) {
        const sub = subs.get(m[1]);
        if (!sub) return send(404, { error: { type: 'invalid_request_error', message: 'No such subscription' } });
        if (req.method === 'POST') {
          updates.push({ id: sub.id, ...p });
          for (const it of p.items ?? []) {
            const item = sub.items.data.find((x) => x.id === it.id);
            if (item && it.quantity) item.quantity = Number(it.quantity);
          }
        }
        return send(200, sub);
      }
      send(404, { error: { type: 'invalid_request_error', message: `Unrecognized request URL (${req.method}: ${url.pathname})` } });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const signer = new Stripe('sk_test_signer');
  return {
    port,
    sessions,
    portals,
    subs,
    updates,
    options: { secretKey: 'sk_test_fake', webhookSecret: 'whsec_test_fake', priceMonthly: 'price_month', priceYearly: 'price_year', host: '127.0.0.1', port, protocol: 'http' as const },
    addSub(id: string, slug: string, status = 'trialing', customer = 'cus_' + id): FakeSub {
      const s: FakeSub = { id, object: 'subscription', status, customer, metadata: { slug }, items: { object: 'list', data: [{ id: 'si_' + id, object: 'subscription_item', quantity: 1 }] } };
      subs.set(id, s);
      return s;
    },
    /** A webhook body and a valid Stripe-Signature header for it. */
    event(type: string, object: unknown, o: { id?: string; created?: number; secret?: string } = {}) {
      const payload = JSON.stringify({ id: o.id ?? `evt_${++n}`, object: 'event', type, created: o.created ?? Math.floor(Date.now() / 1000), data: { object } });
      const header = signer.webhooks.generateTestHeaderString({ payload, secret: o.secret ?? 'whsec_test_fake' });
      return { payload, header };
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
