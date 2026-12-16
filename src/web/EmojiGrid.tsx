import { useEffect, useRef, useState } from 'react';

// A short list people actually use for page icons, plus a box to paste any other emoji.
export const EMOJIS = [
  '📄', '📝', '📌', '📎', '📚', '📖', '🗂️', '📁', '📋', '✅', '☑️', '🗓️', '📅', '⏰', '💡', '⭐',
  '🔥', '🚀', '🎯', '🏁', '🧭', '🛠️', '⚙️', '🔒', '🔑', '💬', '📣', '❓', '❗', '⚠️', '🚧', '🧪',
  '📈', '📊', '💰', '💵', '🏠', '🏢', '🏗️', '🌎', '✈️', '🚗', '🍽️', '☕', '🏋️', '🧘', '🎵', '🎨',
  '📷', '🎬', '🎮', '🐶', '🌱', '🌞', '🌙', '❤️', '😀', '🙂', '🤔', '🎉', '👋', '🙌', '👀', '🧠',
];

export function EmojiGrid({ onPick, onClose, allowRemove = true, extra, label = 'Choose an icon' }: { onPick: (e: string) => void; onClose: () => void; allowRemove?: boolean; extra?: React.ReactNode; label?: string }) {
  const [custom, setCustom] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    box.current?.querySelector('button')?.focus();
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [onClose]);
  const one = (s: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s.trim())][0]?.segment ?? '';
  return (
    <div className="emoji-pop" ref={box} role="dialog" aria-label={label}>
      {extra}
      <div className="emoji-grid">
        {EMOJIS.map((e) => (
          <button key={e} type="button" className="emoji" aria-label={`Use ${e}`} onClick={() => onPick(e)}>
            {e}
          </button>
        ))}
      </div>
      <form
        className="emoji-own"
        onSubmit={(ev) => {
          ev.preventDefault();
          const e = one(custom);
          if (e) onPick(e);
        }}
      >
        <input className="field" aria-label="Any emoji" placeholder="Or paste any emoji" value={custom} onChange={(e) => setCustom(e.target.value)} />
        <button className="btn-secondary" type="submit" disabled={!one(custom)}>Use</button>
      </form>
      {allowRemove && (
        <button type="button" className="btn-quiet" onClick={() => onPick('')}>
          Remove icon
        </button>
      )}
    </div>
  );
}
