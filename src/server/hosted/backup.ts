// Off-site backups for the hosted service, to any S3-compatible bucket (Cloudflare R2 in the plan).
// Each night, for every customer:
//   - a consistent copy of notes.db (VACUUM INTO, safe while people are writing), gzipped, at
//     tenants/<slug>/db/<YYYY-MM-DD>.db.gz
//   - every uploaded file once, under its SHA-256 name (files never change, so they're sent once)
//   - every original Notion export once
// Old database copies are pruned: the last `keepDays` days, plus the first copy of every month.
// restoreCheck() downloads the newest copy into a scratch folder and proves it opens and is whole.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { AwsClient } from 'aws4fetch';
import type { Control } from './control.js';

export interface BucketOptions {
  /** e.g. https://<account>.r2.cloudflarestorage.com */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
}

export class Bucket {
  private aws: AwsClient;
  private base: string;
  constructor(o: BucketOptions) {
    this.aws = new AwsClient({ accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey, service: 's3', region: o.region ?? 'auto' });
    this.base = `${o.endpoint.replace(/\/+$/, '')}/${encodeURIComponent(o.bucket)}`;
  }
  private url(key: string) {
    return `${this.base}/${key.split('/').map(encodeURIComponent).join('/')}`;
  }
  async put(key: string, body: Buffer) {
    const sha = createHash('sha256').update(body).digest('hex');
    const r = await this.aws.fetch(this.url(key), { method: 'PUT', body: new Uint8Array(body), headers: { 'x-amz-content-sha256': sha, 'content-length': String(body.length) } });
    if (!r.ok) throw new Error(`Upload of ${key} failed: ${r.status} ${await r.text().catch(() => '')}`.trim());
  }
  async get(key: string): Promise<Buffer | null> {
    const r = await this.aws.fetch(this.url(key));
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Download of ${key} failed: ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  }
  async exists(key: string): Promise<boolean> {
    const r = await this.aws.fetch(this.url(key), { method: 'HEAD' });
    if (r.status === 404) return false;
    if (!r.ok) throw new Error(`Checking ${key} failed: ${r.status}`);
    return true;
  }
  async delete(key: string) {
    const r = await this.aws.fetch(this.url(key), { method: 'DELETE' });
    if (!r.ok && r.status !== 404) throw new Error(`Deleting ${key} failed: ${r.status}`);
  }
  /** Every key under a prefix (ListObjectsV2, following continuation tokens). */
  async list(prefix: string): Promise<{ key: string; size: number }[]> {
    const out: { key: string; size: number }[] = [];
    let token: string | undefined;
    do {
      const q = new URLSearchParams({ 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) });
      const r = await this.aws.fetch(`${this.base}?${q}`);
      if (!r.ok) throw new Error(`Listing ${prefix} failed: ${r.status}`);
      const xml = await r.text();
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = unxml(/<Key>([\s\S]*?)<\/Key>/.exec(m[1])?.[1] ?? '');
        const size = Number(/<Size>(\d+)<\/Size>/.exec(m[1])?.[1] ?? 0);
        out.push({ key, size });
      }
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? unxml(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '') || undefined : undefined;
    } while (token);
    return out;
  }
}

const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export interface TenantBackup {
  slug: string;
  ok: boolean;
  dbKey?: string;
  uploaded: number;
  bytes: number;
  pruned: number;
  error?: string;
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

/** A consistent copy of a customer's database, made without disturbing the running app. */
function copyDb(folder: string, dest: string) {
  const src = new Database(path.join(folder, 'notes.db'), { readonly: true, fileMustExist: true });
  try {
    src.pragma('busy_timeout = 5000');
    src.prepare('VACUUM INTO ?').run(dest);
  } finally {
    src.close();
  }
}

export async function backupTenant(bucket: Bucket, control: Control, slug: string, folder: string, o: { now?: number; keepDays?: number } = {}): Promise<TenantBackup> {
  const now = o.now ?? Date.now();
  const res: TenantBackup = { slug, ok: false, uploaded: 0, bytes: 0, pruned: 0 };
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `oyn-backup-${slug}-`));
  try {
    // 1. The database.
    const copy = path.join(scratch, 'notes.db');
    copyDb(folder, copy);
    const gz = gzipSync(fs.readFileSync(copy));
    res.dbKey = `tenants/${slug}/db/${day(now)}.db.gz`;
    await bucket.put(res.dbKey, gz);
    res.uploaded++;
    res.bytes += gz.length;

    // 2. Files and original imports, each sent once.
    const sent = new Set((control.db.prepare('SELECT key FROM backup_files WHERE slug = ?').all(slug) as { key: string }[]).map((r) => r.key));
    const mark = control.db.prepare('INSERT OR REPLACE INTO backup_files (slug, key, size, uploaded_at) VALUES (?, ?, ?, ?)');
    for (const sub of ['files', 'imports']) {
      const dir = path.join(folder, sub);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (name.endsWith('.tmp')) continue;
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (!st.isFile()) continue;
        const key = `tenants/${slug}/${sub}/${name}`;
        if (sent.has(key)) continue;
        const bytes = fs.readFileSync(full);
        await bucket.put(key, bytes);
        mark.run(slug, key, bytes.length, now);
        res.uploaded++;
        res.bytes += bytes.length;
      }
    }

    // 3. Prune old database copies: keep recent days and the first copy of each month.
    const keepDays = o.keepDays ?? 30;
    const cutoff = day(now - keepDays * 86400_000);
    const copies = (await bucket.list(`tenants/${slug}/db/`)).map((x) => x.key).sort();
    const firstOfMonth = new Set<string>();
    const seenMonth = new Set<string>();
    for (const k of copies) {
      const d = path.basename(k, '.db.gz');
      if (!seenMonth.has(d.slice(0, 7))) {
        seenMonth.add(d.slice(0, 7));
        firstOfMonth.add(k);
      }
    }
    for (const k of copies) {
      const d = path.basename(k, '.db.gz');
      if (d < cutoff && !firstOfMonth.has(k) && k !== res.dbKey) {
        await bucket.delete(k);
        res.pruned++;
      }
    }
    res.ok = true;
  } catch (e: any) {
    res.error = String(e?.message ?? e);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    control.db
      .prepare('INSERT INTO backup_runs (slug, at, ok, db_key, uploaded, bytes, error) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(slug, now, res.ok ? 1 : 0, res.dbKey ?? null, res.uploaded, res.bytes, res.error ?? null);
  }
  return res;
}

/** Backs up every customer that has a folder. One failing customer doesn't stop the others. */
export async function backupAll(bucket: Bucket, control: Control, folderOf: (slug: string) => string, o: { now?: number; keepDays?: number } = {}) {
  const out: TenantBackup[] = [];
  for (const t of control.list()) {
    const folder = folderOf(t.slug);
    if (!fs.existsSync(path.join(folder, 'notes.db'))) continue;
    out.push(await backupTenant(bucket, control, t.slug, folder, o));
  }
  return out;
}

export interface RestoreCheck {
  slug: string;
  ok: boolean;
  dbKey?: string;
  integrity?: string;
  pages?: number;
  livePages?: number;
  files?: number;
  missingFiles: string[];
  error?: string;
}

/**
 * Downloads the newest backup into `into` (a fresh folder) and checks it: the database opens,
 * passes SQLite's integrity check, and every file it refers to is in the bucket.
 * With `restoreFiles`, the files are downloaded too, so `into` is a complete, usable data folder.
 */
export async function restoreTenant(bucket: Bucket, slug: string, into: string, o: { liveFolder?: string; restoreFiles?: boolean } = {}): Promise<RestoreCheck> {
  const res: RestoreCheck = { slug, ok: false, missingFiles: [] };
  try {
    if (fs.existsSync(into) && fs.readdirSync(into).length) throw new Error(`${into} isn't empty; restore into a new folder`);
    fs.mkdirSync(into, { recursive: true });
    const copies = (await bucket.list(`tenants/${slug}/db/`)).map((x) => x.key).sort();
    res.dbKey = copies.at(-1);
    if (!res.dbKey) throw new Error('No backups found for this customer');
    const gz = await bucket.get(res.dbKey);
    if (!gz) throw new Error(`${res.dbKey} disappeared while reading it`);
    const dbFile = path.join(into, 'notes.db');
    fs.writeFileSync(dbFile, gunzipSync(gz));
    const db = new Database(dbFile, { readonly: true, fileMustExist: true });
    let shas: string[];
    try {
      res.integrity = (db.pragma('integrity_check', { simple: true }) as string) ?? 'unknown';
      res.pages = (db.prepare('SELECT COUNT(*) AS n FROM pages WHERE deleted_at IS NULL').get() as { n: number }).n;
      shas = (db.prepare('SELECT DISTINCT sha256 FROM files').all() as { sha256: string }[]).map((r) => r.sha256);
    } finally {
      db.close();
    }
    res.files = shas.length;
    const stored = new Set((await bucket.list(`tenants/${slug}/files/`)).map((x) => path.basename(x.key)));
    res.missingFiles = shas.filter((s) => !stored.has(s));
    if (o.restoreFiles) {
      fs.mkdirSync(path.join(into, 'files'), { recursive: true });
      for (const sha of shas) {
        if (!stored.has(sha)) continue;
        const bytes = await bucket.get(`tenants/${slug}/files/${sha}`);
        if (bytes) fs.writeFileSync(path.join(into, 'files', sha), bytes);
      }
    }
    if (o.liveFolder && fs.existsSync(path.join(o.liveFolder, 'notes.db'))) {
      const live = new Database(path.join(o.liveFolder, 'notes.db'), { readonly: true });
      try {
        res.livePages = (live.prepare('SELECT COUNT(*) AS n FROM pages WHERE deleted_at IS NULL').get() as { n: number }).n;
      } finally {
        live.close();
      }
    }
    res.ok = res.integrity === 'ok' && res.missingFiles.length === 0;
    if (!res.ok && !res.error) res.error = res.integrity !== 'ok' ? `Integrity check said: ${res.integrity}` : `${res.missingFiles.length} file(s) missing from the bucket`;
  } catch (e: any) {
    res.error = String(e?.message ?? e);
  }
  return res;
}

export function bucketFromEnv(env = process.env): Bucket | null {
  const { OYN_BACKUP_S3_ENDPOINT: endpoint, OYN_BACKUP_S3_BUCKET: bucket, OYN_BACKUP_S3_KEY_ID: id, OYN_BACKUP_S3_SECRET: secret } = env;
  if (!endpoint || !bucket || !id || !secret) return null;
  return new Bucket({ endpoint, bucket, accessKeyId: id, secretAccessKey: secret, region: env.OYN_BACKUP_S3_REGION });
}
