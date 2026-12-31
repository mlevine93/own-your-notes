// A stand-in for api.anthropic.com's Messages API, so AI features are tested without a real key or cost.
// Answers are predictable from the request, so tests can check what the server sent to Claude.
import http from 'node:http';

export type Seen = { key: string | undefined; beta: string | undefined; body: any; headers?: object };

const textOf = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: any) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? textOf(b.content) : '')).join('\n') : '';

/** What the fake Claude answers: plain text, or a tool call. */
export function reply(body: any): { text?: string; tools?: { name: string; input: unknown }[] } {
  const msgs: any[] = body.messages ?? [];
  const last = msgs[msgs.length - 1];
  const lastText = textOf(last?.content);
  const all = msgs.map((m) => textOf(m.content)).join('\n');

  if (body.output_config?.format) {
    const schema = body.output_config.format.schema.properties.value;
    const title = (lastText.match(/^# (.+)$/m) ?? [])[1] ?? '';
    const enumOf = (s: any): string[] | null => s?.enum ?? s?.anyOf?.find((x: any) => x.enum)?.enum ?? s?.items?.enum ?? null;
    const opts = enumOf(schema);
    const types = [].concat(schema.type ?? schema.anyOf?.map((x: any) => x.type) ?? []);
    let value: unknown;
    if (schema.type === 'array') value = opts ? opts.filter((o) => lastText.toLowerCase().includes(o.toLowerCase())) : ['fake'];
    else if (opts) value = opts.find((o) => lastText.toLowerCase().includes(o.toLowerCase())) ?? opts[0];
    else if (types.includes('boolean' as never)) value = /urgent/i.test(lastText);
    else if (types.includes('number' as never)) {
      const m = lastText.match(/(\d+) units/);
      value = m ? Number(m[1]) : null;
    }
    else value = `Summary of ${title}`;
    return { text: JSON.stringify({ value }) };
  }

  if (/^Reply with the single word: ready/.test(lastText)) return { text: 'ready' };

  if (String(body.system ?? '').includes("answer questions using the person's own notes")) {
    // Works like Claude does: search, open what turned up, then answer citing the notes it has read.
    const question = (lastText.match(/Question: ([\s\S]*)$/) ?? all.match(/Question: ([\s\S]*)$/) ?? [])[1]?.split('\n')[0] ?? '';
    const steps = msgs.filter((m) => Array.isArray(m.content) && m.content.some((b: any) => b.type === 'tool_result'));
    const has = (name: string) => body.tool_choice?.type !== 'none' && body.tools?.some((t: any) => t.name === name);
    // "query {json}": run exactly this database question, and answer with what came back.
    const query = question.match(/query (\{.*\})/);
    if (query && !steps.length && has('query_database')) return { tools: [{ name: 'query_database', input: JSON.parse(query[1]) }] };
    if (query) return { text: `It says: ${textOf(steps.at(-1)?.content)}` };
    const loop = /keep searching/.test(question);
    if (has('search_notes') && ((!steps.length && !/<note n=/.test(lastText)) || loop)) {
      const asked = question.match(/search for (\w+)/i)?.[1];
      const longest = (question.match(/\w+/g) ?? []).reverse().sort((a, b) => b.length - a.length)[0] ?? 'notes';
      return { text: loop ? 'Let me look.' : undefined, tools: [{ name: 'search_notes', input: { query: asked ?? longest } }] };
    }
    const found = [...lastText.split('Or look in a database')[0].matchAll(/^\{"id":"([^"]+)"/gm)].map((m) => m[1]);
    if (steps.length === 1 && found.length && has('open_note')) return { tools: found.slice(0, 3).map((id) => ({ name: 'open_note', input: { id } })) };
    const notes = [...all.matchAll(/<note n="(\d+)" title="([^"]*)"/g)].map((m) => `${m[2]} [${m[1]}]`);
    return { text: notes.length ? `From your notes: ${notes.join(', ')}.` : 'Your notes don’t say.' };
  }

  // Writing tool: echo the request and the text so tests can check both.
  const req = (lastText.match(/Request: ([\s\S]*)$/) ?? [])[1]?.trim() ?? '';
  const text = (lastText.match(/<text>\n([\s\S]*?)\n<\/text>/) ?? [])[1] ?? '';
  if (/^Fix spelling/.test(req)) return { text: text.replace(/teh/g, 'the') };
  if (/^Summarize/.test(req)) return { text: `- Short summary of ${text.split('\n')[0].slice(0, 40)}` };
  return { text: `AI wrote: ${req}${text ? ` | ${text.slice(0, 60)}` : ''}` };
}

export function fakeAnthropic(port: number) {
  const seen: Seen[] = [];
  // Token counts every answer reports. Tests change these to check the AI meter.
  const usage = { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const server = http.createServer((req, res) => {
    if (req.url === '/health') return res.end('ok');
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      // The SDK sends the key as x-api-key or (SDK 1.x, API version 2026-10-21) as a Bearer token.
      const key = (req.headers['x-api-key'] as string | undefined) ?? String(req.headers.authorization ?? '').replace(/^Bearer /, '') ?? undefined;
      let body: any = {};
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        /* empty */
      }
      if (req.url?.startsWith('/__seen')) {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify(seen));
      }
      if (!req.url?.startsWith('/v1/messages')) {
        res.statusCode = 404;
        return res.end('{}');
      }
      seen.push({ key, beta: req.headers['anthropic-beta'] as string | undefined, body, ...(process.env.FAKE_DEBUG ? { headers: req.headers } : {}) });
      res.setHeader('request-id', 'req_fake');
      if (!key || key.includes('bad')) {
        res.statusCode = 401;
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
      }
      const r = reply(body);
      const content = [
        ...(r.text !== undefined || !r.tools ? [{ type: 'text' as const, text: r.text ?? '' }] : []),
        ...(r.tools ?? []).map((t, i) => ({ type: 'tool_use' as const, id: `toolu_${seen.length}_${i}`, name: t.name, input: t.input })),
      ];
      const stop = r.tools ? 'tool_use' : 'end_turn';
      const message = { id: 'msg_' + seen.length, type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, stop_sequence: null, usage: { ...usage } };
      if (!body.stream) {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify(message));
      }
      res.setHeader('Content-Type', 'text/event-stream');
      const ev = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      ev('message_start', { message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 0 } } });
      content.forEach((block, index) => {
        if (block.type === 'tool_use') {
          ev('content_block_start', { index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } });
          ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
        } else {
          ev('content_block_start', { index, content_block: { type: 'text', text: '' } });
          // A few pieces, so the browser shows the answer growing.
          const t = block.text;
          const step = Math.max(1, Math.ceil(t.length / 4));
          for (let i = 0; i < t.length; i += step) ev('content_block_delta', { index, delta: { type: 'text_delta', text: t.slice(i, i + step) } });
        }
        ev('content_block_stop', { index });
      });
      ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } });
      ev('message_stop', {});
      res.end();
    });
  });
  return { server, seen, usage, listen: () => new Promise<void>((ok) => server.listen(port, '127.0.0.1', () => ok())) };
}

// `npx tsx test/fake-anthropic.ts 3920` runs it on its own (Playwright starts it this way).
if (process.argv[1]?.endsWith('fake-anthropic.ts') && process.argv[2]) {
  void fakeAnthropic(Number(process.argv[2])).listen();
}
