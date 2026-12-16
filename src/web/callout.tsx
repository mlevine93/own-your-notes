import { useState } from 'react';
import { createReactBlockSpec } from '@blocknote/react';
import { calloutConfig, CALLOUT_COLORS } from '../shared/callout';
import { EmojiGrid } from './EmojiGrid';

/** Notion-style callout: an icon you can change, and text on a flat tinted background. */
export const callout = createReactBlockSpec(calloutConfig, {
  render: ({ block, editor, contentRef }) => {
    const [open, setOpen] = useState(false); // eslint-disable-line react-hooks/rules-of-hooks
    return (
      <div className={`callout callout-${block.props.tone}`} data-callout="">
        <span className="callout-icon-wrap" contentEditable={false}>
          <button
            type="button"
            className="callout-icon"
            aria-label="Change callout icon"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {block.props.icon}
          </button>
          {open && (
            <EmojiGrid
              extra={
                <div className="tones" role="group" aria-label="Callout color">
                  {CALLOUT_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`tone callout-${c}`}
                      aria-label={`${c[0].toUpperCase()}${c.slice(1)} callout`}
                      aria-pressed={block.props.tone === c}
                      onClick={() => editor.updateBlock(block, { props: { tone: c } })}
                    />
                  ))}
                </div>
              }
              onPick={(e) => {
                editor.updateBlock(block, { props: { icon: e || '💡' } });
                setOpen(false);
              }}
              onClose={() => setOpen(false)}
              allowRemove={false}
            />
          )}
        </span>
        <div className="callout-text" ref={contentRef} />
      </div>
    );
  },
});
