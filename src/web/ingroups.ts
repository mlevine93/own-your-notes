/**
 * Do something for every item, a few at a time and in order, with a pause between groups so the page
 * stays quick to use. `fn` answers false to stop: the rest of its group finishes, nothing after it starts.
 */
export async function inGroups<T>(items: T[], size: number, pauseMs: number, fn: (item: T) => Promise<boolean>): Promise<void> {
  for (let i = 0; i < items.length; i += size) {
    const ok = await Promise.all(items.slice(i, i + size).map(fn));
    if (ok.includes(false)) return;
    if (i + size < items.length) await new Promise((r) => setTimeout(r, pauseMs));
  }
}
