// A stand-in S3 bucket (the parts Cloudflare R2 offers that backups use): PUT, GET, HEAD,
// DELETE and ListObjectsV2 with paging. Requests must carry an AWS Signature V4 header.
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export async function fakeS3(o: { pageSize?: number } = {}) {
  const objects = new Map<string, Buffer>();
  const log: { method: string; key: string }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (!String(req.headers.authorization ?? '').startsWith('AWS4-HMAC-SHA256 Credential=')) {
        res.writeHead(403);
        return res.end('<Error><Code>AccessDenied</Code></Error>');
      }
      const url = new URL(req.url ?? '/', 'http://x');
      const [, bucket, ...rest] = url.pathname.split('/');
      const key = rest.map(decodeURIComponent).join('/');
      log.push({ method: req.method ?? '', key });
      if (bucket !== 'notes-backups') {
        res.writeHead(404);
        return res.end('<Error><Code>NoSuchBucket</Code></Error>');
      }
      if (req.method === 'GET' && !key && url.searchParams.get('list-type') === '2') {
        const prefix = url.searchParams.get('prefix') ?? '';
        const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        const start = Number(url.searchParams.get('continuation-token') ?? 0);
        const size = o.pageSize ?? 1000;
        const page = all.slice(start, start + size);
        const more = start + size < all.length;
        const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
        res.writeHead(200, { 'content-type': 'application/xml' });
        return res.end(
          `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><Prefix>${esc(prefix)}</Prefix><KeyCount>${page.length}</KeyCount><IsTruncated>${more}</IsTruncated>` +
            page.map((k) => `<Contents><Key>${esc(k)}</Key><Size>${objects.get(k)!.length}</Size></Contents>`).join('') +
            (more ? `<NextContinuationToken>${start + size}</NextContinuationToken>` : '') +
            `</ListBucketResult>`,
        );
      }
      if (req.method === 'PUT') {
        objects.set(key, Buffer.concat(chunks));
        res.writeHead(200);
        return res.end();
      }
      const obj = objects.get(key);
      if (req.method === 'DELETE') {
        objects.delete(key);
        res.writeHead(204);
        return res.end();
      }
      if (!obj) {
        res.writeHead(404);
        return res.end(req.method === 'HEAD' ? undefined : '<Error><Code>NoSuchKey</Code></Error>');
      }
      res.writeHead(200, { 'content-length': String(obj.length) });
      res.end(req.method === 'HEAD' ? undefined : obj);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    objects,
    log,
    options: { endpoint: `http://127.0.0.1:${port}`, bucket: 'notes-backups', accessKeyId: 'test-key', secretAccessKey: 'test-secret' },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
