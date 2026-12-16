/**
 * Slows down password guessing: after `max` wrong passwords for one email from one address within
 * `windowMs`, sign-in for that pair is refused until the window passes. A second, higher limit per
 * email covers guessing from many addresses. Kept in memory: a restart clears it, which is fine.
 */
export class Throttle {
  private fails = new Map<string, number[]>();
  constructor(private max = 10, private maxPerEmail = 50, private windowMs = 15 * 60_000, private now = () => Date.now()) {}

  private recent(key: string) {
    const cut = this.now() - this.windowMs;
    const xs = (this.fails.get(key) ?? []).filter((t) => t > cut);
    if (xs.length) this.fails.set(key, xs);
    else this.fails.delete(key);
    return xs;
  }
  /** Minutes to wait before trying again, or 0 if a try is allowed now. */
  wait(email: string, ip: string): number {
    const e = email.trim().toLowerCase();
    const pair = this.recent(`${e}|${ip}`), all = this.recent(e);
    const blocked = pair.length >= this.max ? pair : all.length >= this.maxPerEmail ? all : null;
    if (!blocked) return 0;
    return Math.max(1, Math.ceil((blocked[0] + this.windowMs - this.now()) / 60_000));
  }
  failed(email: string, ip: string) {
    const e = email.trim().toLowerCase();
    for (const k of [`${e}|${ip}`, e]) this.fails.set(k, [...this.recent(k), this.now()]);
    if (this.fails.size > 10_000) this.fails.delete(this.fails.keys().next().value as string); // bounded memory
  }
  succeeded(email: string, ip: string) {
    this.fails.delete(`${email.trim().toLowerCase()}|${ip}`);
  }
}
