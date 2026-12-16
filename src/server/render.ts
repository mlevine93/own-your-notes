// Turns the workspace into plain files: Markdown for pages, CSV for databases.
// Used by the live Markdown mirror and by "Export everything".
import path from 'node:path';
import type { Store, PageRow, Column, PropValue } from './store.js';
import { blocksToMarkdown, rewriteUrls, mentionsToLinks, currentPersonNames, type Block } from './convert.js';

export function safeName(title: string): string {
  let s = (title || 'Untitled')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (!s) s = 'Untitled';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = '_' + s;
  return s.slice(0, 100);
}

/** Maps every live page to a relative path without extension, e.g. "Projects/Q1 plan". */
/** Synced blocks replaced by their content (as it is now), so exports read like the page looks. */
export function expandSynced(store: Store, blocks: Block[], depth = 0): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    if (b.type === 'synced') {
      const id = String((b.props as { sourceId?: string })?.sourceId ?? '');
      const r = id ? store.row(id) : undefined;
      if (r && !r.deleted_at && depth < 3) out.push(...expandSynced(store, structuredClone(store.get(id).content) as Block[], depth + 1));
      continue;
    }
    if (Array.isArray(b.children) && b.children.length) b.children = expandSynced(store, b.children as Block[], depth);
    out.push(b);
  }
  return out;
}

// Templates and synced blocks' own pages go in their own folders, out of the way of your pages.
const SPECIAL_DIR: Record<string, string> = { template: '_templates', synced: '_synced' };

export function layout(store: Store): Map<string, string> {
  const rows = store.db
    .prepare('SELECT id, parent_id, title, position, created_at, kind, template FROM pages WHERE deleted_at IS NULL ORDER BY position, created_at')
    .all() as (PageRow & { template: number })[];
  const byParent = new Map<string | null, PageRow[]>();
  for (const r of rows) {
    const special = !r.parent_id && (r.template ? 'template' : r.kind === 'synced' ? 'synced' : null);
    const k = special ? `@${special}` : r.parent_id ?? null;
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k)!.push(r);
  }
  const out = new Map<string, string>();
  const walk = (parent: string | null, prefix: string) => {
    const used = new Set<string>();
    for (const r of byParent.get(parent) ?? []) {
      let name = safeName(r.title);
      let n = 2;
      while (used.has(name.toLowerCase()) || ['_files', '_templates', '_synced'].includes(name.toLowerCase())) name = `${safeName(r.title)} (${n++})`;
      used.add(name.toLowerCase());
      const p = prefix ? `${prefix}/${name}` : name;
      out.set(r.id, p);
      walk(r.id, p);
    }
  };
  walk(null, '');
  for (const sp of Object.keys(SPECIAL_DIR)) walk(`@${sp}`, SPECIAL_DIR[sp]);
  return out;
}

function yamlStr(v: string) {
  return JSON.stringify(v);
}

export function propToText(v: PropValue | undefined): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

/** Text for one database value; relations show the linked rows' titles. */
export function colText(store: Store, col: Column, v: PropValue | undefined): string {
  if (col.type === 'relation' && Array.isArray(v)) return v.map((id) => store.row(id)?.title ?? '').filter(Boolean).join(', ');
  return propToText(v);
}

function csvCell(s: string) {
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function databaseCsv(store: Store, dbId: string): string {
  const { page, rows } = store.database(dbId);
  const cols = page.schema as Column[];
  const lines = [cols.map((c) => csvCell(c.name)).join(',')];
  for (const r of rows) {
    lines.push(cols.map((c) => csvCell(c.type === 'title' ? r.title : colText(store, c, r.props[c.id]))).join(','));
  }
  return '﻿' + lines.join('\r\n') + '\r\n';
}

/**
 * Render one page to Markdown with YAML front matter.
 * fileHref maps a file id to a path relative to this page's folder.
 */
export async function pageMarkdown(
  store: Store,
  id: string,
  paths: Map<string, string>,
  fileHref: (fileId: string, name: string, fromDir: string) => string,
): Promise<string> {
  const page = store.get(id);
  const myPath = paths.get(id)!;
  const fromDir = path.posix.dirname(myPath);
  const content = expandSynced(store, structuredClone(page.content) as Block[]);
  mentionsToLinks(content, (pid) => {
    const r = store.row(pid);
    return r && !r.deleted_at ? r.title : undefined;
  });
  currentPersonNames(content, (uid) => (store.db.prepare('SELECT name FROM users WHERE id = ?').get(uid) as { name: string } | undefined)?.name);
  rewriteUrls(content, (url) => {
    const pm = url.match(/^\/p\/([0-9a-f-]{36})/);
    if (pm) {
      const target = paths.get(pm[1]);
      if (target) return encodeURI(path.posix.relative(fromDir, target + '.md'));
      return undefined;
    }
    const fm = url.match(/^\/files\/([0-9a-f-]{36})\/(.*)$/);
    if (fm) return fileHref(fm[1], decodeURIComponent(fm[2]), fromDir);
    return undefined;
  });
  const fm: string[] = ['---', `id: ${page.id}`, `title: ${yamlStr(page.title)}`];
  fm.push(`created: ${new Date(page.created_at).toISOString()}`, `updated: ${new Date(page.updated_at).toISOString()}`);
  if (page.icon) fm.push(`icon: ${yamlStr(page.icon)}`);
  if (page.source_ref) fm.push(`source: ${yamlStr(page.source_ref)}`);
  const parent = page.parent_id ? store.row(page.parent_id) : undefined;
  if (parent?.kind === 'database' && page.props) {
    const cols = (JSON.parse(parent.schema || '[]') as Column[]).filter((c) => c.type !== 'title');
    if (cols.length) {
      fm.push('properties:');
      for (const c of cols) fm.push(`  ${yamlStr(c.name)}: ${yamlStr(colText(store, c, page.props[c.id]))}`);
    }
  }
  fm.push('---', '');
  const body = await blocksToMarkdown(content);
  return fm.join('\n') + `# ${page.title || 'Untitled'}\n\n` + body.trimEnd() + '\n';
}
