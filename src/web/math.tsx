import { useEffect, useRef, useState } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { createReactBlockSpec, createReactInlineContentSpec } from '@blocknote/react';
import { equationConfig, inlineMathConfig } from '../shared/math';

/** KaTeX output as HTML. A mistake in the LaTeX shows in red instead of throwing. */
function draw(latex: string, display: boolean) {
  return katex.renderToString(latex, { displayMode: display, throwOnError: false, output: 'htmlAndMathml', strict: 'ignore', trust: false });
}

/** The LaTeX box with a live preview. Enter (or Ctrl+Enter for block math) saves, Escape cancels. */
function MathEditor({ value, display, onSave, onCancel }: { value: string; display: boolean; onSave: (v: string) => void; onCancel: () => void }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <span className={`math-edit ${display ? 'block' : 'inline'}`} contentEditable={false} onMouseDown={(e) => e.stopPropagation()}>
      <textarea
        ref={ref}
        className="field math-input"
        aria-label={display ? 'Equation (LaTeX)' : 'Inline equation (LaTeX)'}
        rows={display ? 3 : 1}
        value={v}
        spellCheck={false}
        placeholder={display ? 'E = mc^2' : 'x^2'}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') onCancel();
          if (e.key === 'Enter' && (!display || e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            onSave(v);
          }
        }}
      />
      {v.trim() && <span className="math-preview" aria-hidden="true" dangerouslySetInnerHTML={{ __html: draw(v, display) }} />}
      <span className="math-actions">
        <button type="button" className="btn-primary btn-small" onClick={() => onSave(v)}>Done</button>
        <button type="button" className="btn-quiet btn-small" onClick={onCancel}>Cancel</button>
      </span>
    </span>
  );
}

/** Block equation, like Notion's /math. Click it to edit. */
export const equation = createReactBlockSpec(equationConfig, {
  render: ({ block, editor }) => {
    const latex = block.props.latex;
    const [editing, setEditing] = useState(!latex); // eslint-disable-line react-hooks/rules-of-hooks
    if (editing && editor.isEditable)
      return (
        <div className="equation" data-equation="">
          <MathEditor
            value={latex}
            display
            onSave={(v) => {
              editor.updateBlock(block, { props: { latex: v } });
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        </div>
      );
    return (
      <div className="equation" data-equation="">
        <button
          type="button"
          className="math-view block"
          aria-label={latex ? `Equation ${latex}. Edit` : 'Empty equation. Edit'}
          contentEditable={false}
          onMouseDown={(e) => {
            // The editor would otherwise take the click to select the block.
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={() => setEditing(true)}
          dangerouslySetInnerHTML={{ __html: latex ? draw(latex, true) : '<span class="muted">Add an equation</span>' }}
        />
      </div>
    );
  },
});

function InlineMath({ latex, onChange }: { latex: string; onChange: (v: string) => void }) {
  const [editing, setEditing] = useState(!latex);
  return (
    <span className="math-inline" data-math="">
      <button
        type="button"
        className="math-view"
        aria-label={latex ? `Equation ${latex}. Edit` : 'Empty equation. Edit'}
        contentEditable={false}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={() => setEditing(true)}
        dangerouslySetInnerHTML={{ __html: latex ? draw(latex, false) : '<span class="muted">x</span>' }}
      />
      {editing && (
        <span className="math-pop">
          <MathEditor
            value={latex}
            display={false}
            onSave={(v) => {
              onChange(v);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        </span>
      )}
    </span>
  );
}

/** Inline equation inside a line of text. */
export const math = createReactInlineContentSpec(inlineMathConfig, {
  render: ({ inlineContent, updateInlineContent }) => (
    <InlineMath
      latex={inlineContent.props.latex}
      onChange={(v) => updateInlineContent({ type: 'math', props: { latex: v } } as never)}
    />
  ),
});
