// Embeds (a YouTube video, a Figma file, a Google Doc… shown inside the page) and web bookmarks
// (a card with a link's title, description and picture). Shared by the browser editor, the server
// (Markdown copy, search, import) and the in-browser preview, so no Node or DOM imports here.

export const embedConfig = {
  type: 'embed',
  propSchema: {
    url: { default: '' },
    caption: { default: '' },
    // Height in pixels for pages that don't have a fixed shape (0 = what suits the site).
    height: { default: 0 },
  },
  content: 'none',
} as const;

export const bookmarkConfig = {
  type: 'bookmark',
  propSchema: {
    url: { default: '' },
    title: { default: '' },
    description: { default: '' },
    image: { default: '' },
    site: { default: '' },
  },
  content: 'none',
} as const;

/** What to put in the frame: its address, the site's name, and its shape (width/height) or a fixed height. */
export type EmbedTarget = { src: string; provider: string; ratio?: number; height?: number };

/** The person's own link, if it is a web address we can show (http or https only). */
export function webUrl(s: string): URL | null {
  try {
    const u = new URL(s.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

const host = (u: URL) => u.hostname.replace(/^www\./, '').toLowerCase();
const seconds = (t: string | null) => {
  if (!t) return 0;
  if (/^\d+$/.test(t)) return Number(t);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
};

/**
 * How a link is shown inside a page. Known sites use their own embed address (YouTube's privacy
 * mode, Figma's embed host, Google's /preview…); any other https page is framed as it is (some sites
 * refuse to be framed: the block keeps a link to open it). Null: not something we can frame.
 */
export function embedTarget(raw: string): EmbedTarget | null {
  const u = webUrl(raw);
  if (!u) return null;
  const h = host(u);
  const parts = u.pathname.split('/').filter(Boolean);
  // YouTube: watch?v=, youtu.be/, shorts/, embed/, live/
  let yt = '';
  if (h === 'youtu.be') yt = parts[0] ?? '';
  else if (h === 'youtube.com' || h === 'm.youtube.com' || h === 'youtube-nocookie.com') {
    if (parts[0] === 'watch') yt = u.searchParams.get('v') ?? '';
    else if (['shorts', 'embed', 'live', 'v'].includes(parts[0])) yt = parts[1] ?? '';
  }
  if (yt && /^[\w-]{6,20}$/.test(yt)) {
    const start = seconds(u.searchParams.get('t') ?? u.searchParams.get('start'));
    return { src: `https://www.youtube-nocookie.com/embed/${yt}${start ? `?start=${start}` : ''}`, provider: 'YouTube', ratio: 16 / 9 };
  }
  if (h === 'vimeo.com' && /^\d+$/.test(parts[0] ?? '')) return { src: `https://player.vimeo.com/video/${parts[0]}`, provider: 'Vimeo', ratio: 16 / 9 };
  if (h === 'player.vimeo.com') return { src: u.href, provider: 'Vimeo', ratio: 16 / 9 };
  if (h === 'loom.com' && (parts[0] === 'share' || parts[0] === 'embed') && /^[\w-]+$/.test(parts[1] ?? '')) return { src: `https://www.loom.com/embed/${parts[1]}`, provider: 'Loom', ratio: 16 / 9 };
  // Figma: www.figma.com/{design|file|board|proto|slides|deck}/KEY/... -> embed.figma.com/{type}/KEY?embed-host=
  if ((h === 'figma.com' || h === 'embed.figma.com') && ['design', 'file', 'board', 'proto', 'slides', 'deck'].includes(parts[0]) && /^\w+$/.test(parts[1] ?? '')) {
    const kind = parts[0] === 'file' ? 'design' : parts[0];
    const q = new URLSearchParams(u.search);
    q.set('embed-host', 'own-your-notes');
    return { src: `https://embed.figma.com/${kind}/${parts[1]}?${q}`, provider: 'Figma', height: 450 };
  }
  // Google Docs, Sheets, Slides, Drive files: their /preview page.
  if (h === 'docs.google.com' && ['document', 'spreadsheets', 'presentation', 'forms'].includes(parts[0]) && parts[1] === 'd' && parts[2]) {
    const name = { document: 'Google Docs', spreadsheets: 'Google Sheets', presentation: 'Google Slides', forms: 'Google Forms' }[parts[0]]!;
    const tail = parts[0] === 'forms' ? 'viewform?embedded=true' : 'preview';
    // Published forms live at /forms/d/e/<id>/.
    const id = parts[2] === 'e' && parts[3] ? `e/${parts[3]}` : parts[2];
    return { src: `https://docs.google.com/${parts[0]}/d/${id}/${tail}`, provider: name, height: parts[0] === 'presentation' ? undefined : 600, ratio: parts[0] === 'presentation' ? 16 / 9 : undefined };
  }
  if (h === 'drive.google.com' && parts[0] === 'file' && parts[1] === 'd' && parts[2]) return { src: `https://drive.google.com/file/d/${parts[2]}/preview`, provider: 'Google Drive', height: 480 };
  // Google Maps: only its "Embed a map" links (other map pages refuse to be framed).
  if ((h === 'google.com' || h === 'maps.google.com') && u.pathname.startsWith('/maps/embed')) return { src: u.href, provider: 'Google Maps', height: 450 };
  if (h === 'calendar.google.com' && u.pathname.startsWith('/calendar/embed')) return { src: u.href, provider: 'Google Calendar', height: 600 };
  // Miro: miro.com/app/board/ID/ -> miro.com/app/live-embed/ID/
  if (h === 'miro.com' && parts[0] === 'app' && (parts[1] === 'board' || parts[1] === 'live-embed') && parts[2]) return { src: `https://miro.com/app/live-embed/${parts[2]}/`, provider: 'Miro', ratio: 16 / 9 };
  if (h.endsWith('typeform.com') && parts[0] === 'to' && parts[1]) return { src: `https://form.typeform.com/to/${parts[1]}`, provider: 'Typeform', height: 500 };
  if (h === 'open.spotify.com' && ['track', 'album', 'playlist', 'episode', 'show', 'artist'].includes(parts[0]) && parts[1])
    return { src: `https://open.spotify.com/embed/${parts[0]}/${parts[1]}`, provider: 'Spotify', height: parts[0] === 'track' || parts[0] === 'episode' ? 152 : 380 };
  if (h === 'codepen.io' && (parts[1] === 'pen' || parts[1] === 'embed') && parts[2]) return { src: `https://codepen.io/${parts[0]}/embed/${parts[2]}?default-tab=result`, provider: 'CodePen', height: 400 };
  if (h === 'airtable.com' && parts[0] && /^shr\w+$/.test(parts[parts.length - 1])) return { src: `https://airtable.com/embed/${parts.slice(0, -1).join('/')}${parts.length > 1 ? '/' : ''}${parts[parts.length - 1]}`, provider: 'Airtable', height: 533 };
  // Any other page, as it is. Only https: an http frame is blocked in an https app.
  if (u.protocol !== 'https:') return null;
  return { src: u.href, provider: h, height: 480 };
}

/** The name shown for a link's site, e.g. "youtube.com". */
export const siteOf = (raw: string) => {
  const u = webUrl(raw);
  return u ? host(u) : '';
};

/** One line of plain text for search and Markdown: the title (if any) and the address. */
export function linkPlain(p: { url?: unknown; title?: unknown; caption?: unknown }): string {
  const label = String(p.title || p.caption || '').trim();
  const url = String(p.url ?? '');
  return label ? `${label} ${url}` : url;
}

/** The pasted text when it is one http(s) link and nothing else. */
export function pastedLink(text: string): string | null {
  const t = text.trim();
  if (t.length > 2000 || !/^https?:\/\/[^\s<>"]+$/i.test(t)) return null;
  try {
    const u = new URL(t);
    return u.protocol === 'http:' || u.protocol === 'https:' ? t : null;
  } catch {
    return null;
  }
}
