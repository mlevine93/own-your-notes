// The one server-side BlockNote editor, with the same schema as the browser (default blocks + page and person mentions).
import { BlockNoteSchema, createBlockSpec, createInlineContentSpec, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import { ServerBlockNoteEditor } from '@blocknote/server-util';
import { getDocument } from '@blocknote/server-util/dom';
import { mentionConfig, personMentionConfig } from '../shared/mention.js';
import { calloutConfig } from '../shared/callout.js';
import { equationConfig, inlineMathConfig } from '../shared/math.js';
import { tocConfig } from '../shared/toc.js';
import { dbBlockConfig } from '../shared/dbblock.js';
import { columnsConfig, columnConfig } from '../shared/columns.js';
import { syncedConfig } from '../shared/synced.js';
import { embedConfig, bookmarkConfig } from '../shared/embed.js';
import { recordingConfig, clock } from '../shared/recording.js';
import { dateMentionConfig, whenPlain } from '../shared/when.js';

const mention = createInlineContentSpec(mentionConfig, {
  render: (ic) => {
    const a = getDocument().createElement('a');
    a.setAttribute('href', `/p/${ic.props.pageId}`);
    a.setAttribute('data-mention', ic.props.pageId);
    a.textContent = ic.props.title || 'Untitled';
    return { dom: a as unknown as HTMLElement };
  },
});

// A person: "@Name" in Markdown and HTML.
const person = createInlineContentSpec(personMentionConfig, {
  render: (ic) => {
    const span = getDocument().createElement('span');
    span.setAttribute('data-person', ic.props.userId);
    span.textContent = `@${ic.props.name || 'someone'}`;
    return { dom: span as unknown as HTMLElement };
  },
});

// A date or reminder in a page: "2026-12-24 09:00" (⏰ in front of a reminder) in Markdown.
const datemention = createInlineContentSpec(dateMentionConfig, {
  render: (ic) => {
    const span = getDocument().createElement('span');
    span.setAttribute('data-date', ic.props.date);
    span.textContent = whenPlain(ic.props);
    return { dom: span as unknown as HTMLElement };
  },
});

// Rendered as a quote starting with its icon, so Markdown copies read "> 💡 text".
const callout = createBlockSpec(calloutConfig, {
  render: (block) => {
    const doc = getDocument();
    const q = doc.createElement('blockquote');
    q.setAttribute('data-callout', block.props.tone);
    const p = doc.createElement('p');
    p.appendChild(doc.createTextNode(`${block.props.icon} `));
    const content = doc.createElement('span');
    p.appendChild(content);
    q.appendChild(p);
    return { dom: q as unknown as HTMLElement, contentDOM: content as unknown as HTMLElement };
  },
});

// Block math becomes a ```math fence in Markdown (GitHub, Obsidian and others draw it).
const equation = createBlockSpec(equationConfig, {
  render: (block) => {
    const doc = getDocument();
    const pre = doc.createElement('pre');
    const code = doc.createElement('code');
    code.setAttribute('class', 'language-math');
    code.textContent = block.props.latex;
    pre.appendChild(code);
    return { dom: pre as unknown as HTMLElement };
  },
});

// Inline math becomes $...$ in Markdown.
const math = createInlineContentSpec(inlineMathConfig, {
  render: (ic) => {
    // $`...`$ is GitHub's form; the backticks stop Markdown from escaping the LaTeX.
    const doc = getDocument();
    const span = doc.createElement('span');
    span.setAttribute('data-math', '');
    const code = doc.createElement('code');
    code.textContent = ic.props.latex;
    span.appendChild(doc.createTextNode('$'));
    span.appendChild(code);
    span.appendChild(doc.createTextNode('$'));
    return { dom: span as unknown as HTMLElement };
  },
});

// The table of contents is drawn by the app from the headings; the Markdown copy leaves it out.
const toc = createBlockSpec(tocConfig, {
  render: () => ({ dom: getDocument().createElement('div') as unknown as HTMLElement }),
});

// An inline database / linked view. The Markdown copy (render.ts pageMarkdown) replaces it with a link
// to the database's CSV and a table of its rows; anywhere else it is a link to the database.
const database = createBlockSpec(dbBlockConfig, {
  render: (block) => {
    const doc = getDocument();
    const p = doc.createElement('p');
    const a = doc.createElement('a');
    a.setAttribute('href', `/p/${block.props.dbId}`);
    a.setAttribute('data-database', block.props.dbId);
    a.textContent = 'Database';
    p.appendChild(a);
    return { dom: p as unknown as HTMLElement };
  },
});

// Embeds and bookmarks: a link in Markdown, "[title](url)" (the bookmark's title or the embed's caption).
const linkBlock = (label: string, url: string) => {
  const doc = getDocument();
  const p = doc.createElement('p');
  const a = doc.createElement('a');
  a.setAttribute('href', url);
  a.textContent = label || url;
  p.appendChild(a);
  return { dom: p as unknown as HTMLElement };
};
const embed = createBlockSpec(embedConfig, { render: (block) => linkBlock(block.props.caption, block.props.url) });
const bookmark = createBlockSpec(bookmarkConfig, { render: (block) => linkBlock(block.props.title, block.props.url) });
// A recording: a link to its sound file. One that isn't on the server yet says so.
const recording = createBlockSpec(recordingConfig, {
  render: (block) => {
    const { url, seconds } = block.props;
    if (url) return linkBlock(`Recording${seconds ? ` (${clock(seconds)})` : ''}`, url);
    const p = getDocument().createElement('p');
    if (block.props.rid) p.textContent = 'Recording (not uploaded yet)';
    return { dom: p as unknown as HTMLElement };
  },
});

// Columns: plain divs on the server; in Markdown the columns' blocks simply follow one another.
const frame = (cls: string) => () => {
  const d = getDocument().createElement('div');
  d.setAttribute('class', cls);
  return { dom: d as unknown as HTMLElement, slot: d as unknown as HTMLElement };
};
const columns = createBlockSpec(columnsConfig, { renderFrame: frame('columns') });
const column = createBlockSpec(columnConfig, { renderFrame: frame('column') });

// Synced blocks are replaced by their content before anything is exported (render.ts expandSynced).
const synced = createBlockSpec(syncedConfig, {
  render: () => ({ dom: getDocument().createElement('div') as unknown as HTMLElement }),
});

export const schema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, callout: callout(), equation: equation(), toc: toc(), columns: columns(), column: column(), synced: synced(), database: database(), embed: embed(), bookmark: bookmark(), recording: recording() },
  inlineContentSpecs: { ...defaultInlineContentSpecs, mention, person, math, datemention },
});

let editor: ServerBlockNoteEditor<any, any, any> | null = null;
export const serverEditor = () => (editor ??= ServerBlockNoteEditor.create({ schema }, getDocument()));
