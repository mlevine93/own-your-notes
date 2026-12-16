import { useState } from 'react';
import { createReactBlockSpec, useEditorChange } from '@blocknote/react';
import { tocConfig } from '../shared/toc';

type Heading = { id: string; level: number; text: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function headings(blocks: any[], out: Heading[] = []): Heading[] {
  for (const b of blocks) {
    if (b.type === 'heading') {
      const text = (b.content ?? []).map((c: any) => (c.type === 'text' ? c.text : c.type === 'link' ? c.content.map((x: any) => x.text).join('') : c.props?.title ?? '')).join('');
      if (text.trim()) out.push({ id: b.id, level: b.props.level ?? 1, text });
    }
    if (b.children?.length) headings(b.children, out);
  }
  return out;
}

export const toc = createReactBlockSpec(tocConfig, {
  render: ({ editor }) => {
    const [list, setList] = useState<Heading[]>(() => headings(editor.document)); // eslint-disable-line react-hooks/rules-of-hooks
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useEditorChange(() => {
      const next = headings(editor.document);
      setList((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
    }, editor);
    return (
      <nav className="toc" aria-label="Table of contents" contentEditable={false}>
        {!list.length ? (
          <p className="muted small">Add headings to this page and they show up here.</p>
        ) : (
          <ul>
            {list.map((h) => (
              <li key={h.id} style={{ paddingLeft: (h.level - 1) * 16 }}>
                <a
                  href={`#${h.id}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const el = document.querySelector(`[data-id="${CSS.escape(h.id)}"]`);
                    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    editor.setTextCursorPosition(h.id, 'end');
                  }}
                >
                  {h.text}
                </a>
              </li>
            ))}
          </ul>
        )}
      </nav>
    );
  },
});
