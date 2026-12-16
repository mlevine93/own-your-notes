// Serves the fake Notion API over HTTP for browser tests. Usage: tsx test/fake-notion-server.ts [port]
import http from 'node:http';
import { fakeNotion } from './fake-notion.js';

const port = Number(process.argv[2] ?? 3918);
const notion = fakeNotion(`http://127.0.0.1:${port}`, 'ntn_e2etoken_e2etoken_e2etoken');
http
  .createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (req.url === '/health') return void res.end('ok');
    const r = await notion.fetch(`http://127.0.0.1:${port}${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  })
  .listen(port, '127.0.0.1');
