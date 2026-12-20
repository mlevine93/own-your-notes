// Embed blocks (a YouTube video, a Figma file, a Google Doc… inside the page) and web bookmarks
// (a card with the link's title, description and picture, read by the server).
import { useState } from 'react';
import { createReactBlockSpec } from '@blocknote/react';
import { embedConfig, bookmarkConfig, embedTarget, siteOf, webUrl } from '../shared/embed';
import { api } from './api';

/** "Paste a link" box shown by an empty embed or bookmark. */
function LinkForm({ label, hint, onSubmit, busy, error }: { label: string; hint: string; onSubmit: (url: string) => void; busy?: boolean; error?: string }) {
  const [v, setV] = useState('');
  const [bad, setBad] = useState('');
  const go = () => {
    const u = webUrl(v);
    if (!u) return setBad('Paste a link that starts with https://');
    setBad('');
    onSubmit(u.href);
  };
  return (
    <div className="link-form" contentEditable={false} onMouseDown={(e) => e.stopPropagation()}>
      <input
        className="field"
        aria-label={label}
        placeholder="Paste a link"
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            go();
          }
        }}
      />
      <button type="button" className="btn-primary btn-small" disabled={busy} onClick={go}>{busy ? 'Reading…' : label}</button>
      <p className="muted small">{hint}</p>
      {(bad || error) && <p className="bad small" role="alert">{bad || error}</p>}
    </div>
  );
}

export const embed = createReactBlockSpec(embedConfig, {
  render: ({ block, editor }) => {
    const { url, caption, height } = block.props;
    const set = (props: Record<string, unknown>) => editor.updateBlock(block, { props } as never);
    if (!url)
      return <LinkForm label="Embed link" hint="YouTube, Vimeo, Loom, Figma, Google Docs, Sheets, Slides and Drive, Google Maps embed links, Miro, Typeform, Spotify, CodePen, Airtable, or any https page." onSubmit={(u) => set({ url: u })} />;
    const t = embedTarget(url);
    return (
      <figure className="embed" contentEditable={false} data-provider={t?.provider ?? ''}>
        {t ? (
          <iframe
            src={t.src}
            title={`${t.provider} embed`}
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
            sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-presentation"
            allow="fullscreen; encrypted-media; picture-in-picture; clipboard-write"
            allowFullScreen
            style={height ? { height } : t.ratio ? { aspectRatio: String(t.ratio) } : { height: t.height ?? 480 }}
          />
        ) : (
          <p className="bad small">This link can’t be shown inside the page (only https links can).</p>
        )}
        <figcaption className="embed-bar small">
          {caption && <span className="embed-caption">{caption}</span>}
          <span className="muted">{t?.provider ?? siteOf(url)}</span>
          <a href={url} target="_blank" rel="noopener noreferrer">Open ↗</a>
          <button type="button" className="btn-quiet btn-small" onClick={() => set({ url: '' })}>Change link</button>
        </figcaption>
      </figure>
    );
  },
});

function BookmarkView({ block, editor }: { block: any; editor: any }) {
  const p = block.props as { url: string; title: string; description: string; image: string; site: string };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [noImg, setNoImg] = useState(false);
  const read = async (url: string) => {
    setBusy(true);
    setErr('');
    try {
      const r = await api.linkPreview(url);
      editor.updateBlock(block, { props: { url, title: r.title, description: r.description, image: r.image, site: r.site } });
    } catch (e) {
      // The card still works without the page's details: it shows the address.
      editor.updateBlock(block, { props: { url, title: '', description: '', image: '', site: siteOf(url) } });
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!p.url) return <LinkForm label="Create bookmark" hint="Shows the page’s title, description and picture as a card." busy={busy} onSubmit={(u) => void read(u)} />;
  return (
    <div className="bookmark-wrap" contentEditable={false}>
      <a className="bookmark" href={p.url} target="_blank" rel="noopener noreferrer">
        <span className="bookmark-text">
          <span className="bookmark-title">{p.title || p.url}</span>
          {p.description && <span className="bookmark-desc small muted">{p.description}</span>}
          <span className="bookmark-site small muted">{p.site || siteOf(p.url)}</span>
        </span>
        {p.image && !noImg && <img className="bookmark-img" src={p.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setNoImg(true)} />}
      </a>
      <span className="bookmark-tools">
        <button type="button" className="btn-quiet btn-small" disabled={busy} onClick={() => void read(p.url)}>{busy ? 'Reading…' : 'Refresh'}</button>
        {err && <span className="small muted" role="status">Couldn’t read the page: {err}</span>}
      </span>
    </div>
  );
}

export const bookmark = createReactBlockSpec(bookmarkConfig, {
  render: ({ block, editor }) => <BookmarkView block={block} editor={editor} />,
});
