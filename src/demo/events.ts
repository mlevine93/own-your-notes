// Minimal EventEmitter for the browser build (store.ts only uses on/off/emit).
type Fn = (...a: unknown[]) => void;
export class EventEmitter {
  private ls = new Map<string, Set<Fn>>();
  on(e: string, f: Fn) { (this.ls.get(e) ?? this.ls.set(e, new Set()).get(e)!).add(f); return this; }
  off(e: string, f: Fn) { this.ls.get(e)?.delete(f); return this; }
  emit(e: string, ...a: unknown[]) { for (const f of this.ls.get(e) ?? []) f(...a); return true; }
}
export default { EventEmitter };
