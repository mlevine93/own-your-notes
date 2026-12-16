// The one server-side BlockNote editor, with the same schema as the browser (default blocks + page mentions).
import { BlockNoteSchema, createBlockSpec, createInlineContentSpec, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import { ServerBlockNoteEditor } from '@blocknote/server-util';
import { getDocument } from '@blocknote/server-util/dom';
import { mentionConfig } from '../shared/mention.js';
import { calloutConfig } from '../shared/callout.js';

const mention = createInlineContentSpec(mentionConfig, {
  render: (ic) => {
    const a = getDocument().createElement('a');
    a.setAttribute('href', `/p/${ic.props.pageId}`);
    a.setAttribute('data-mention', ic.props.pageId);
    a.textContent = ic.props.title || 'Untitled';
    return { dom: a as unknown as HTMLElement };
  },
});

// Rendered as a quote starting with its icon, so Markdown copies read "> 💡 text".
const callout = createBlockSpec(calloutConfig, {
  render: (block) => {
    const doc = getDocument();
    const q = doc.createElement('blockquote');
    q.setAttribute('data-callout', block.props.backgroundColor);
    const p = doc.createElement('p');
    p.appendChild(doc.createTextNode(`${block.props.icon} `));
    const content = doc.createElement('span');
    p.appendChild(content);
    q.appendChild(p);
    return { dom: q as unknown as HTMLElement, contentDOM: content as unknown as HTMLElement };
  },
});

export const schema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, callout: callout() },
  inlineContentSpecs: { ...defaultInlineContentSpecs, mention },
});

let editor: ServerBlockNoteEditor<any, any, any> | null = null;
export const serverEditor = () => (editor ??= ServerBlockNoteEditor.create({ schema }, getDocument()));
