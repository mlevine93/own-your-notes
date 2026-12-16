import { describe, it, expect } from 'vitest';
import { PRESENCE_COLORS, colorFor, currentPresenceUser, deviceLabel, initials, othersHere } from '../src/web/presence.js';

// WCAG relative luminance and contrast with white.
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const onWhite = (hex: string) => 1.05 / (lum(hex) + 0.05);

const UA = {
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  winEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  headless: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
};

describe('presence colors', () => {
  it('has eight distinct colors, each readable with white label text (4.5:1 or more)', () => {
    expect(PRESENCE_COLORS).toHaveLength(8);
    expect(new Set(PRESENCE_COLORS.map((c) => c.toLowerCase())).size).toBe(8);
    for (const c of PRESENCE_COLORS) {
      expect(c).toMatch(/^#[0-9a-f]{6}$/i);
      expect(onWhite(c), c).toBeGreaterThanOrEqual(4.5);
      // BlockNote picks white cursor-label text only below this luminance; otherwise it uses black.
      expect(lum(c), c).toBeLessThanOrEqual(0.179);
    }
    expect(PRESENCE_COLORS).toContain('#006778');
  });

  it('picks the same color for the same key, and spreads keys over the palette', () => {
    expect(colorFor('device-a')).toBe(colorFor('device-a'));
    const used = new Set(Array.from({ length: 200 }, (_, i) => colorFor(`client-${i}`)));
    expect(used.size).toBe(8);
    for (const c of used) expect(PRESENCE_COLORS).toContain(c);
  });
});

describe('who this browser is', () => {
  it('names a device after its browser and system', () => {
    expect(deviceLabel(UA.macChrome)).toBe('Chrome on Mac');
    expect(deviceLabel(UA.winEdge)).toBe('Edge on Windows');
    expect(deviceLabel(UA.iphoneSafari)).toBe('Safari on iPhone');
    expect(deviceLabel(UA.iphoneChrome)).toBe('Chrome on iPhone');
    expect(deviceLabel(UA.androidChrome)).toBe('Chrome on Android');
    expect(deviceLabel(UA.linuxFirefox)).toBe('Firefox on Linux');
    expect(deviceLabel(UA.headless)).toBe('Chrome on Linux');
    expect(deviceLabel('')).toBe('Another device');
  });

  it('without accounts, uses the device name and a color from the client id', () => {
    const u = currentPresenceUser(null, 'client-1', UA.macChrome);
    expect(u).toEqual({ id: 'client-1', name: 'Chrome on Mac', color: colorFor('client-1') });
    expect(currentPresenceUser(undefined, 'client-1', UA.macChrome)).toEqual(u);
  });

  it('with an account, uses the signed-in person', () => {
    expect(currentPresenceUser({ id: 'u1', name: 'Mack Levine', color: '#157f3d' }, 'client-1', UA.macChrome)).toEqual({ id: 'u1', name: 'Mack Levine', color: '#157f3d' });
    expect(currentPresenceUser({ id: 'u1', name: 'Mack', color: '' }, 'client-1').color).toBe(colorFor('u1'));
  });

  it('makes initials from a name', () => {
    expect(initials('Mack Levine')).toBe('ML');
    expect(initials('Chrome on Mac')).toBe('CM');
    expect(initials('ana')).toBe('A');
    expect(initials('  ')).toBe('?');
    expect(initials('élodie durand')).toBe('ÉD');
  });
});

describe('who else is here', () => {
  const st = (id: string | undefined, name: string, color = '#006778') => ({ user: { id, name, color } });

  it('shows each other person once, and never this browser', () => {
    const states = new Map<number, any>([
      [1, st('me', 'Chrome on Mac')], // this tab
      [2, st('me', 'Chrome on Mac')], // my other tab
      [3, st('ana', 'Ana Ruiz', '#157f3d')],
      [4, st('ana', 'Ana Ruiz', '#157f3d')], // Ana's second tab
      [5, st('bo', 'Bo Chen')],
    ]);
    expect(othersHere(states, 1, 'me')).toEqual([
      { id: 'ana', name: 'Ana Ruiz', color: '#157f3d' },
      { id: 'bo', name: 'Bo Chen', color: '#006778' },
    ]);
  });

  it('falls back to the connection id when a state has no user id, and skips states with no user yet', () => {
    const states = new Map<number, any>([
      [1, st('me', 'Me')],
      [7, st(undefined, 'Old client')],
      [8, {}],
      [9, { cursor: null }],
    ]);
    const out = othersHere(states, 1, 'me');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 'client:7', name: 'Old client' });
  });

  it('replaces a color that is not a plain hex color', () => {
    const states = new Map<number, any>([[2, st('x', 'X', 'url(javascript:alert(1))')]]);
    expect(othersHere(states, 1, 'me')[0].color).toBe(colorFor('x'));
  });
});

describe('presence through the live-editing server', () => {
  it('one connection sees the other\'s user, and it goes away when that connection closes', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const http = await import('node:http');
    const { WebSocket } = await import('ws');
    const Y = await import('yjs');
    const { HocuspocusProvider } = await import('@hocuspocus/provider');
    const { openDb } = await import('../src/server/db.js');
    const { Store } = await import('../src/server/store.js');
    const { Collab } = await import('../src/server/collab.js');

    const store = new Store(openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-presence-'))));
    const collab = new Collab(store, () => true);
    const server = http.createServer();
    collab.attach(server);
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const port = (server.address() as { port: number }).port;
    const page = store.create({ title: 'Shared', content: [] });

    const open = (client: string, user: { id: string; name: string; color: string }) => {
      const provider = new HocuspocusProvider({ url: `ws://127.0.0.1:${port}/collab?client=${client}`, name: page.id, document: new Y.Doc(), WebSocketPolyfill: WebSocket });
      provider.setAwarenessField('user', user);
      return provider;
    };
    const names = (p: InstanceType<typeof HocuspocusProvider>) => othersHere(p.awareness!.getStates() as never, p.awareness!.clientID, (p.awareness!.getLocalState() as any).user.id).map((u) => u.name);
    const until = async (fn: () => boolean) => {
      for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(fn()).toBe(true);
    };

    const a = open('a', { id: 'a', name: 'Chrome on Mac', color: '#006778' });
    const b = open('b', { id: 'b', name: 'Safari on iPhone', color: '#157f3d' });
    try {
      await until(() => names(a).includes('Safari on iPhone') && names(b).includes('Chrome on Mac'));
      b.destroy();
      await until(() => names(a).length === 0);
    } finally {
      a.destroy();
      b.destroy();
      await new Promise((ok) => server.close(() => ok(undefined)));
    }
  });
});
