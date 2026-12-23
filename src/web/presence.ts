// Who is on a page right now: the name and color this browser shows to others, and the
// list of other people read from the live document's awareness (Yjs). Pure helpers, so
// they are unit-tested in test/presence.test.ts.

export type PresenceUser = { id: string; name: string; color: string };
export type SessionMe = { id: string; name: string; color: string; isAdmin?: boolean } | null | undefined;

/** Eight flat colors, each dark enough for white label text (at least 4.5:1). They tell people apart, so they stay a mix;
 * #c2410c is dark enough that white text stays readable on it. */
export const PRESENCE_COLORS = ['#006778', '#c2410c', '#157f3d', '#8a5a00', '#1d5fa8', '#6940a5', '#ad1a72', '#b42318'];

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

/** The same key always gets the same color. */
export function colorFor(key: string): string {
  return PRESENCE_COLORS[Math.abs(hash(key)) % PRESENCE_COLORS.length];
}

/** "Chrome on Mac", "Safari on iPhone", "Firefox on Windows"... from a user agent string. */
export function deviceLabel(ua: string): string {
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? 'Edge'
    : /OPR\/|Opera/.test(ua) ? 'Opera'
    : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS\/|Chromium\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari'
    : '';
  const os = /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? 'Android'
    : /CrOS/.test(ua) ? 'ChromeOS'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac'
    : /Windows/.test(ua) ? 'Windows'
    : /Linux/.test(ua) ? 'Linux'
    : '';
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || 'Another device';
}

/**
 * The person this browser is. With accounts, /api/session gives `me`; without them (one person,
 * several devices) each device is named after its browser and gets a color from its client id.
 */
export function currentPresenceUser(me: SessionMe, clientId: string, ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): PresenceUser {
  if (me) return { id: me.id, name: me.name, color: me.color || colorFor(me.id) };
  return { id: clientId, name: deviceLabel(ua), color: colorFor(clientId) };
}

/** "Mack Levine" -> "ML", "Chrome on Mac" -> "CM", "ana" -> "A". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => w && !/^(on|of|the|and)$/i.test(w));
  if (!words.length) return '?';
  const first = [...words[0]][0] ?? '';
  const last = words.length > 1 ? [...words[words.length - 1]][0] ?? '' : '';
  return (first + last).toUpperCase();
}

type AwarenessState = { user?: Partial<PresenceUser> } | undefined;

/**
 * Everyone else on the page, once each: the same person in two tabs (same user id, or the same
 * browser's client id) shows once. This browser's own tabs are left out.
 */
export function othersHere(states: Map<number, AwarenessState>, selfClientID: number, selfId: string): PresenceUser[] {
  const seen = new Map<string, PresenceUser>();
  for (const [cid, st] of states) {
    if (cid === selfClientID) continue;
    const u = st?.user;
    if (!u || typeof u.name !== 'string') continue;
    const id = typeof u.id === 'string' && u.id ? u.id : `client:${cid}`;
    if (id === selfId || seen.has(id)) continue;
    seen.set(id, { id, name: u.name, color: typeof u.color === 'string' && /^#[0-9a-f]{6}$/i.test(u.color) ? u.color : colorFor(id) });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

// The signed-in person, as /api/session reported it (null until accounts exist).
let sessionMe: SessionMe = null;
export function setSessionMe(me: SessionMe) {
  sessionMe = me ?? null;
}
export const getSessionMe = () => sessionMe;
