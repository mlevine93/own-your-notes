import { describe, it, expect } from 'vitest';
import { routeFor, storable, precacheList, fileUrls } from '../src/web/swlogic';
import { sharedTitle, sharedBlocks, linkify, findInbox } from '../src/web/share';
import { isIosSafari, isStandalone } from '../src/web/platform';

const O = 'https://notes.example.com';
const r = (path: string, method = 'GET', mode = 'cors') => routeFor(method, new URL(path, O), O, mode);

describe('service worker routing', () => {
  it('never stores API answers (offline reading is the IndexedDB copy in offline.ts)', () => {
    for (const p of ['/api/tree', '/api/pages/abc-123', '/api/databases/abc', '/api/export', '/api/status', '/api/import/notion', '/api/search?q=x', '/api/session', '/api/trash'])
      expect(r(p), p).toBe('pass');
  });
  it('never touches writes, other sites or live editing', () => {
    expect(r('/api/pages/a', 'PUT')).toBe('pass');
    expect(r('/api/pages/a', 'PATCH')).toBe('pass');
    expect(r('/api/files', 'POST')).toBe('pass');
    expect(routeFor('GET', new URL('https://cdn.example.org/x.png'), O, 'no-cors')).toBe('pass');
    expect(r('/collab?client=1')).toBe('pass');
    expect(r('/sw.js')).toBe('pass');
  });
  it('the app, its files and uploads come from the device first', () => {
    expect(r('/p/abc', 'GET', 'navigate')).toBe('shell');
    expect(r('/', 'GET', 'navigate')).toBe('shell');
    expect(r('/api/export', 'GET', 'navigate')).toBe('pass'); // "Download everything" is a navigation too
    expect(r('/assets/index-abc.js')).toBe('asset');
    expect(r('/icons/icon-192.png')).toBe('asset');
    expect(r('/manifest.webmanifest')).toBe('asset');
    expect(r('/files/f1/photo.png')).toBe('file');
    expect(r('/share', 'POST', 'navigate')).toBe('share');
  });
  it('stores only complete successful answers', () => {
    expect(storable({ ok: true, status: 200, type: 'basic' })).toBe(true);
    expect(storable({ ok: false, status: 401, type: 'basic' })).toBe(false);
    expect(storable({ ok: true, status: 206, type: 'basic' })).toBe(false);
    expect(storable({ ok: true, status: 200, type: 'opaque' })).toBe(false);
    expect(storable({ ok: true, status: 200, type: 'basic', redirected: true })).toBe(false);
  });
  it('precaches the app but not 20 languages', () => {
    const list = precacheList(['index.html', 'assets/index-C0bOcmE-.js', 'assets/index-CpY-aFAx.css', 'assets/emoji-data--_4QR-dW.js', 'assets/en-BGdzE27X-TW1aad9S.js', 'assets/de-CakHBokE-Bc7uuGiX.js', 'assets/zh-tw-AbCdEfGh-IjKlMnOp.js', 'favicon.svg', 'manifest.webmanifest', 'icons/icon-192.png', 'sw.js', 'assets/ort-wasm-simd-threaded-qh98TCA_.wasm', 'assets/transcribe.worker-GLI__pWo.js']);
    expect(list).toEqual(['/', '/assets/emoji-data--_4QR-dW.js', '/assets/en-BGdzE27X-TW1aad9S.js', '/assets/index-C0bOcmE-.js', '/assets/index-CpY-aFAx.css', '/favicon.svg', '/icons/icon-192.png', '/manifest.webmanifest']);
  });
});

describe('share to Notes', () => {
  it('picks a title from the title, the first line, or the link', () => {
    expect(sharedTitle({ title: ' Soup ', text: 'x', url: '' })).toBe('Soup');
    expect(sharedTitle({ title: '', text: 'https://a.com/x\nBuy lemons\nand mint', url: '' })).toBe('Buy lemons');
    expect(sharedTitle({ title: '', text: '', url: 'https://www.example.com/a' })).toBe('example.com');
    expect(sharedTitle({ title: '', text: 'see https://news.site/x', url: '' })).toBe('see https://news.site/x');
    expect(sharedTitle({ title: '', text: '', url: '' })).toBe('Shared note');
    expect(sharedTitle({ title: 'a'.repeat(200), text: '', url: '' }).length).toBe(90);
  });
  it('turns web addresses into links, leaving punctuation out', () => {
    expect(linkify('Read https://a.com/x. Thanks')).toEqual([
      { type: 'text', text: 'Read ', styles: {} },
      { type: 'link', href: 'https://a.com/x', content: [{ type: 'text', text: 'https://a.com/x', styles: {} }] },
      { type: 'text', text: '. Thanks', styles: {} },
    ]);
  });
  it('builds the page body: text lines, the link once, then files by kind', () => {
    const b = sharedBlocks({ title: 'T', text: 'one\n\ntwo', url: 'https://x.com' }, [
      { url: '/files/1/a.png', name: 'a.png', type: 'image/png' },
      { url: '/files/2/b.pdf', name: 'b.pdf', type: 'application/pdf' },
    ]);
    expect(b.map((x) => x.type)).toEqual(['paragraph', 'paragraph', 'paragraph', 'image', 'file']);
    expect(b[2].content[0].href).toBe('https://x.com');
    expect(b[3].props.url).toBe('/files/1/a.png');
    // The link isn't repeated when the text already has it (what Android usually sends).
    expect(sharedBlocks({ title: '', text: 'Look https://x.com', url: 'https://x.com' })).toHaveLength(1);
    // The first line became the title, so it isn't repeated in the body.
    expect(sharedBlocks({ title: '', text: 'Buy lemons\nand mint', url: '' }).map((x) => x.content[0].text)).toEqual(['and mint']);
  });
  it('finds a top-level page called Inbox, any case, not a database or a row', () => {
    const t = (id: string, title: string, parent_id: string | null = null, kind = 'page', is_row = false) => ({ id, title, parent_id, kind, is_row });
    expect(findInbox([t('1', 'Inbox', 'p'), t('2', 'inbox', null, 'database'), t('3', ' INBOX ')])?.id).toBe('3');
    expect(findInbox([t('1', 'Notes')])).toBeNull();
  });
});

describe('offline copies of files', () => {
  it('finds the uploaded files a page shows, so the service worker keeps them', () => {
    const page = { cover: '/files/c/cover.jpg', content: [{ props: { url: '/files/1/a.png' }, children: [{ props: { url: '/files/2/b.pdf#x' } }] }, { props: { url: 'https://example.com/x.png' } }] };
    expect(fileUrls(page).sort()).toEqual(['/files/1/a.png', '/files/2/b.pdf', '/files/c/cover.jpg']);
  });
});

describe('platform', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  it('recognises iPhone and iPad Safari only', () => {
    expect(isIosSafari(iphone)).toBe(true);
    expect(isIosSafari('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 5)).toBe(true); // iPad
    expect(isIosSafari('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 0)).toBe(false); // a Mac
    expect(isIosSafari(iphone.replace('Version/18.1', 'CriOS/131.0'))).toBe(false);
    expect(isIosSafari('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36')).toBe(false);
  });
  it('knows when it was opened from the home screen', () => {
    const mm = (on: string) => (q: string) => ({ matches: q.includes(on) });
    expect(isStandalone({ matchMedia: mm('standalone') })).toBe(true);
    expect(isStandalone({ matchMedia: mm('nothing'), navigator: { standalone: true } })).toBe(true);
    expect(isStandalone({ matchMedia: mm('nothing'), navigator: {} })).toBe(false);
  });
});
