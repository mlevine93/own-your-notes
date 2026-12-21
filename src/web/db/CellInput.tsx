import { useEffect, useState } from 'react';

/** One line of text that saves when you leave it or press Enter. In its own file so views can use it without loading the app's connection. */
export function CellInput({ value, onCommit, placeholder, type = 'text', list, label, autoFocus, onDone }: {
  value: string; onCommit: (v: string) => void; placeholder?: string; type?: string; list?: string; label?: string; autoFocus?: boolean; onDone?: () => void;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className="cell"
      type={type}
      list={list}
      value={v}
      placeholder={placeholder}
      aria-label={label}
      autoFocus={autoFocus}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        if (v !== value) onCommit(v);
        onDone?.();
      }}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}
