// Keys typed between "New page" and the new page's title being ready.
// Making the page takes a round trip (and the page then loads), so a quick typist's first letters used to
// land nowhere: "Phone page" became "hone page". While a new page is on its way, plain typing is kept here
// and the title starts with it.

let buf: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function onKey(e: KeyboardEvent) {
  if (buf === null) return;
  // Typing into a real field (search, a dialog) is left alone.
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (e.key === 'Backspace') buf = buf.slice(0, -1);
  else if (e.key === 'Enter') buf += '\n';
  else if (e.key.length === 1) buf += e.key;
  else return;
  e.preventDefault();
}

/** Start keeping keys: call when "New page" is pressed. */
export function startTypeahead(): void {
  if (buf === null) document.addEventListener('keydown', onKey, true);
  buf = '';
  clearTimeout(timer);
  // If the page never opens (an error), stop after a while so keys aren't swallowed for good.
  timer = setTimeout(() => void takeTypeahead(), 15000);
}

/** Stop keeping keys and hand back what was typed (empty if nothing was being kept). Enter is kept as "\n". */
export function takeTypeahead(): string {
  const out = buf ?? '';
  if (buf !== null) document.removeEventListener('keydown', onKey, true);
  buf = null;
  clearTimeout(timer);
  return out;
}

/** Stop without using the keys: the new page wasn't made. */
export const cancelTypeahead = (): void => void takeTypeahead();
