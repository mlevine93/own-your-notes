// Each person's own Claude API key, when accounts are on. Keys are encrypted (AES-256-GCM) before they
// go in the database, with a secret that is NOT in the database: OYN_SECRET_KEY if set, otherwise
// data/ai-keys.secret (made on first use, readable by the server's user only). So a database copy (a
// snapshot or a full export) can't be used to read anyone's key. Only the last 4 characters are ever
// shown again. Keys never go to the browser, the logs or the Markdown mirror.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Store } from './store.js';

type Row = { user_id: string; cipher: string; hint: string; model: string | null; updated_at: number };

export class AiKeys {
  private secretFile: string;
  private master: Buffer | null = null;
  constructor(private store: Store, dataDir: string) {
    this.secretFile = path.join(dataDir, 'ai-keys.secret');
  }

  private key(): Buffer {
    if (this.master) return this.master;
    const env = process.env.OYN_SECRET_KEY;
    if (env) {
      // Any string works; it's stretched to 32 bytes so people can't get the format wrong.
      this.master = crypto.createHash('sha256').update(env).digest();
      return this.master;
    }
    try {
      this.master = Buffer.from(fs.readFileSync(this.secretFile, 'utf8').trim(), 'base64');
      if (this.master.length !== 32) throw new Error('data/ai-keys.secret is damaged');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      this.master = crypto.randomBytes(32);
      fs.writeFileSync(this.secretFile, this.master.toString('base64') + '\n', { mode: 0o600, flag: 'wx' });
    }
    return this.master;
  }

  private encrypt(text: string): string {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key(), iv);
    const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), body.toString('base64')].join('.');
  }
  private decrypt(s: string): string | null {
    try {
      const [v, iv, tag, body] = s.split('.');
      if (v !== 'v1') return null;
      const d = crypto.createDecipheriv('aes-256-gcm', this.key(), Buffer.from(iv, 'base64'));
      d.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString('utf8');
    } catch {
      // Restored on another server without its ai-keys.secret, or the secret changed: the key is unusable.
      return null;
    }
  }

  private row(userId: string): Row | undefined {
    return this.store.db.prepare('SELECT * FROM ai_keys WHERE user_id = ?').get(userId) as Row | undefined;
  }
  /** What the person can see about their own key: never the key itself. */
  info(userId: string): { keyHint: string; model: string | null; broken: boolean } | null {
    const r = this.row(userId);
    if (!r) return null;
    return { keyHint: r.hint, model: r.model, broken: this.decrypt(r.cipher) === null };
  }
  get(userId: string): { apiKey: string; model: string | null } | null {
    const r = this.row(userId);
    if (!r) return null;
    const apiKey = this.decrypt(r.cipher);
    return apiKey ? { apiKey, model: r.model } : null;
  }
  set(userId: string, apiKey: string) {
    const now = Date.now();
    this.store.db
      .prepare(
        `INSERT INTO ai_keys (user_id, cipher, hint, model, updated_at) VALUES (?, ?, ?, NULL, ?)
         ON CONFLICT(user_id) DO UPDATE SET cipher = excluded.cipher, hint = excluded.hint, updated_at = excluded.updated_at`,
      )
      .run(userId, this.encrypt(apiKey), `…${apiKey.slice(-4)}`, now);
  }
  setModel(userId: string, model: string) {
    this.store.db.prepare('UPDATE ai_keys SET model = ?, updated_at = ? WHERE user_id = ?').run(model, Date.now(), userId);
  }
  remove(userId: string) {
    this.store.db.prepare('DELETE FROM ai_keys WHERE user_id = ?').run(userId);
  }
}
