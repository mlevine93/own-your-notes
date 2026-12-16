// Talking to the server's AI routes. Answers stream in as one JSON object per line.
import { ApiError } from './api';

export type AiModel = { id: string; name: string; note: string };
/** `preview`: the in-browser preview, where AI runs on the viewer's claude.ai account instead of a key. */
export type AiSettings = {
  configured: boolean;
  fromEnv: boolean;
  keyHint: string | null;
  model: string;
  models: AiModel[];
  preview?: boolean;
  /** Which key this person's requests use. */
  source?: 'yours' | 'server' | null;
  accounts?: boolean;
  /** Runs the server: may change the server key. */
  admin?: boolean;
  server?: { configured: boolean; fromEnv: boolean; keyHint: string | null; model: string; shared: boolean };
  mine?: { keyHint: string; model: string | null; broken: boolean } | null;
  /** Hosted plan: AI included (no key or model to set). */
  managed?: boolean;
  /** The server's environment sets the monthly limit. */
  limitFromHost?: boolean;
  usage?: AiUsage;
  /** Hosted plan: extra AI use for sale once the monthly allowance runs out. */
  topup?: { price: string; addsUsd: number } | null;
};
/** This month's AI use on the server's key for the person signed in. `limitUsd` null = no limit. */
export type AiUsage = { calls: number; spentUsd: number; limitUsd: number | null; percent: number | null; resetsOn: string; creditUsd?: number };
export type AiLine =
  | { type: 'text'; text: string; replace?: boolean }
  | { type: 'status'; text: string }
  | { type: 'sources'; sources: { n: number; id: string; title: string }[] }
  | { type: 'start'; total: number }
  | { type: 'row'; id: string; title: string; value?: unknown; error?: string }
  | { type: 'progress'; done: number; failed: number; total: number }
  | { type: 'error'; error: string }
  | { type: 'done' };

async function json<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || res.statusText, data);
  return data as T;
}

export const aiApi = {
  settings: () => json<AiSettings>('GET', '/api/ai/settings'),
  save: (b: { apiKey?: string | null; model?: string; shared?: boolean; monthlyLimitUsd?: number | null }) => json<AiSettings>('PUT', '/api/ai/settings', b),
  saveMine: (b: { apiKey?: string | null; model?: string }) => json<AiSettings>('PUT', '/api/ai/my-key', b),
  checkpoint: (pageId: string) => json<{ ok: true }>('POST', '/api/ai/checkpoint', { pageId }),
  topup: () => json<{ url: string }>('POST', '/api/ai/topup'),
  test: () => json<{ ok: boolean; model?: string; source?: 'yours' | 'server'; error?: string }>('POST', '/api/ai/test'),
};

/** POST and read the streamed lines. Resolves when the answer ends; an error line becomes a thrown Error. */
export async function aiStream(url: string, body: unknown, onLine: (l: AiLine) => void, signal?: AbortSignal) {
  const res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error || (res.status === 0 ? 'No connection' : res.statusText), data);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let failed: string | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const l = JSON.parse(line) as AiLine;
      if (l.type === 'error') failed = l.error;
      else onLine(l);
    }
    if (done) break;
  }
  if (failed) throw new Error(failed);
}

/** "[2]" citations in an answer, split out so they can become links. */
export function splitCitations(text: string): (string | number)[] {
  const out: (string | number)[] = [];
  let last = 0;
  for (const m of text.matchAll(/\[(\d{1,3})\]/g)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    out.push(Number(m[1]));
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
