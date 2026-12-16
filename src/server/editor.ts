// The one server-side BlockNote editor, with the same schema as the browser (default blocks + page mentions).
import { BlockNoteSchema, createInlineContentSpec, defaultInlineContentSpecs } from '@blocknote/core';
import { ServerBlockNoteEditor } from '@blocknote/server-util';
import { getDocument } from '@blocknote/server-util/dom';
import { mentionConfig } from '../shared/mention.js';

const mention = createInlineContentSpec(mentionConfig, {
  render: (ic) => {
    const a = getDocument().createElement('a');
    a.setAttribute('href', `/p/${ic.props.pageId}`);
    a.setAttribute('data-mention', ic.props.pageId);
    a.textContent = ic.props.title || 'Untitled';
    return { dom: a as unknown as HTMLElement };
  },
});

export const schema = BlockNoteSchema.create({ inlineContentSpecs: { ...defaultInlineContentSpecs, mention } });

let editor: ServerBlockNoteEditor<any, any, any> | null = null;
export const serverEditor = () => (editor ??= ServerBlockNoteEditor.create({ schema }, getDocument()));
