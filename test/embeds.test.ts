import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { embedTarget, linkPlain } from '../src/shared/embed.js';
import { isPrivateAddress, parsePreview, linkPreview, decodeEntities } from '../src/server/linkpreview.js';
import { blocksToText } from '../src/server/text.js';
import { blocksToMarkdown } from '../src/server/convert.js';
import { createApp } from '../src/server/app.js';

describe('which links play inside a page', () => {
  it('turns known sites into their embed address', () => {
    const src = (u: string) => embedTarget(u)?.src;
    expect(src('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m5s')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=65');
    expect(src('https://youtu.be/dQw4w9WgXcQ')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(src('https://youtube.com/shorts/dQw4w9WgXcQ')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(src('https://vimeo.com/76979871')).toBe('https://player.vimeo.com/video/76979871');
    expect(src('https://www.loom.com/share/abc123def')).toBe('https://www.loom.com/embed/abc123def');
    expect(src('https://www.figma.com/design/nrPSsILSYjesyc5UHjYYa4/My-file?node-id=1-2')).toBe('https://embed.figma.com/design/nrPSsILSYjesyc5UHjYYa4?node-id=1-2&embed-host=own-your-notes');
    expect(src('https://www.figma.com/file/KEY123/Old')).toBe('https://embed.figma.com/design/KEY123?embed-host=own-your-notes');
    expect(src('https://docs.google.com/document/d/1AbC/edit')).toBe('https://docs.google.com/document/d/1AbC/preview');
    expect(src('https://docs.google.com/forms/d/e/1FAIp/viewform')).toBe('https://docs.google.com/forms/d/e/1FAIp/viewform?embedded=true');
    expect(src('https://drive.google.com/file/d/1XyZ/view?usp=sharing')).toBe('https://drive.google.com/file/d/1XyZ/preview');
    expect(src('https://miro.com/app/board/o9J_kkQxX78=/')).toBe('https://miro.com/app/live-embed/o9J_kkQxX78=/');
    expect(src('https://acme.typeform.com/to/AbCd12')).toBe('https://form.typeform.com/to/AbCd12');
    expect(src('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')).toBe('https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT');
    expect(src('https://www.google.com/maps/embed?pb=!1m18')).toBe('https://www.google.com/maps/embed?pb=!1m18');
    expect(embedTarget('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toMatchObject({ provider: 'YouTube', ratio: 16 / 9 });
    // Any other https page is framed as it is; http, other schemes and junk are not.
    expect(embedTarget('https://example.com/page')).toEqual({ src: 'https://example.com/page', provider: 'example.com', height: 480 });
    for (const bad of ['http://example.com', 'javascript:alert(1)', 'data:text/html,hi', 'not a link', '']) expect(embedTarget(bad)).toBeNull();
    expect(linkPlain({ url: 'https://a.com', title: 'A' })).toBe('A https://a.com');
  });

  it('bookmarks and embeds read as links in search and in the Markdown copy', async () => {
    const blocks = [
      { type: 'bookmark', props: { url: 'https://w.wiki/Wz6', title: 'Cat', description: 'A small mammal', image: '', site: 'w.wiki' }, children: [] },
      { type: 'embed', props: { url: 'https://youtu.be/dQw4w9WgXcQ', caption: 'Tour video', height: 0 }, children: [] },
    ];
    expect(blocksToText(blocks as never)).toContain('Cat A small mammal https://w.wiki/Wz6');
    expect(blocksToText(blocks as never)).toContain('https://youtu.be/dQw4w9WgXcQ');
    const md = await blocksToMarkdown(blocks as never);
    expect(md).toContain('[Cat](https://w.wiki/Wz6)');
    expect(md).toContain('[Tour video](https://youtu.be/dQw4w9WgXcQ)');
  });
});

describe('reading a link’s card', () => {
  it('knows private and loopback addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1'])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8']) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('prefers Open Graph, falls back to <title>, decodes entities, makes the picture address absolute', () => {
    const p = parsePreview(
      `<html><head><title>Plain &amp; simple</title><meta name="description" content="Fallback">
       <meta property="og:title" content="Cap rates &#8212; Q4"><meta content='Market &quot;notes&quot;' property='og:description'>
       <meta property="og:image" content="/img/card.png"><meta property="og:site_name" content="CRE Daily"></head></html>`,
      'https://news.example.com/a/b',
    );
    expect(p).toEqual({ url: 'https://news.example.com/a/b', title: 'Cap rates — Q4', description: 'Market "notes"', image: 'https://news.example.com/img/card.png', site: 'CRE Daily' });
    const q = parsePreview('<title>Only a title</title><meta property="og:image" content="javascript:alert(1)">', 'https://www.x.com/');
    expect(q).toEqual({ url: 'https://www.x.com/', title: 'Only a title', description: '', image: '', site: 'x.com' });
    expect(decodeEntities('&lt;b&gt; &#x41; &unknown;')).toBe('<b> A &unknown;');
  });

  const server = http.createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><meta property="og:title" content="Rent roll"><meta property="og:description" content="Unit mix"></head></html>');
    } else if (req.url === '/moved') {
      res.writeHead(301, { Location: '/page' });
      res.end();
    } else if (req.url === '/loop') {
      res.writeHead(302, { Location: '/loop' });
      res.end();
    } else if (req.url === '/pdf') {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end('%PDF');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  const base = new Promise<string>((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  afterAll(() => server.close());

  it('reads a page, follows redirects (not forever), and gives just the address for non-pages', async () => {
    const b = await base;
    expect(await linkPreview(`${b}/page`, { allowPrivate: true })).toMatchObject({ title: 'Rent roll', description: 'Unit mix', site: '127.0.0.1' });
    expect(await linkPreview(`${b}/moved`, { allowPrivate: true })).toMatchObject({ url: `${b}/page`, title: 'Rent roll' });
    await expect(linkPreview(`${b}/loop`, { allowPrivate: true })).rejects.toThrow(/Too many redirects/);
    expect(await linkPreview(`${b}/pdf`, { allowPrivate: true })).toMatchObject({ title: '', url: `${b}/pdf` });
    await expect(linkPreview(`${b}/nothing`, { allowPrivate: true })).rejects.toThrow(/answered 404/);
  });

  it('refuses to reach this machine or a private network', async () => {
    const b = await base;
    const port = b.split(':').pop();
    await expect(linkPreview(`${b}/page`)).rejects.toThrow(/usual web ports|private network/);
    await expect(linkPreview('http://127.0.0.1/page')).rejects.toThrow(/private network/);
    await expect(linkPreview('http://[::1]/page')).rejects.toThrow(/private network/);
    await expect(linkPreview('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(/private network/);
    await expect(linkPreview('http://localhost/page')).rejects.toThrow(/private network|reach/);
    await expect(linkPreview('ftp://example.com/x')).rejects.toThrow(/http and https/);
    await expect(linkPreview('https://user:pw@example.com/')).rejects.toThrow(/user name/);
    expect(port).toBeTruthy();
  });

  it('POST /api/link-preview answers the card, or 422 with the reason', async () => {
    const b = await base;
    const made = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-embed-')), linkPreviewPrivate: true, repeatEveryMs: 3_600_000 });
    try {
      const post = (url: unknown) => made.app.request('/api/link-preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
      const ok = await post(`${b}/page`);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ title: 'Rent roll' });
      const bad = await post(`${b}/nothing`);
      expect(bad.status).toBe(422);
      expect(await bad.json()).toEqual({ error: 'The page answered 404' });
      expect((await post(42)).status).toBe(400);
    } finally {
      await made.close();
    }
  });
});
