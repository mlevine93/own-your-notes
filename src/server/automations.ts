// Database automations: the server runs them, never the browser, so they fire whoever (or whatever)
// changed the row: a person, the API, a phone. Rules (as in Notion):
// - Changes made by an automation, a repeating template or an import never set off another automation.
// - Edits are gathered for a moment (3 s) before triggers are checked, so typing in a cell runs it once.
// - An automation acts with the rights of the person who made it; if they lost access it records why.
// Each run is logged (the last 20) with what it did or why it failed.
import type { Context, Hono } from 'hono';
import { Store, BadRequest, NotFound, type Column } from './store.js';
import { Access, atLeast } from './access.js';
import { Comments, recordInbox } from './comments.js';
import { postJson } from './linkpreview.js';
import { checkAutomation, fillMessage, valueIs, type AutoAction, type AutoTrigger } from '../shared/automation.js';
import { BUTTON_ME, BUTTON_NOW, USER_PREFIX, cellText, ymdhm, type PropValue } from '../shared/dbcore.js';
import { nextRun } from '../shared/repeat.js';

type Row = { id: string; db_id: string; name: string; enabled: number; trigger: string; actions: string; created_by: string; created_at: number; next_at: number | null };
export type AutomationOut = { id: string; dbId: string; name: string; enabled: boolean; trigger: AutoTrigger; actions: AutoAction[]; createdBy: string; nextAt: number | null; runs: RunOut[] };
type RunOut = { at: number; ok: boolean; pageId: string | null; detail: string };

const QUIET = new Set(['import', 'template', 'repeat', 'duplicate']);

export class Automations {
  private depth = 0; // > 0 while an automation is changing things: those changes set nothing off
  private pending = new Map<string, { timer: ReturnType<typeof setTimeout>; before: Record<string, PropValue> | null; actor: string | null }>();

  constructor(
    private store: Store,
    private access: Access,
    private comments: Comments,
    private opts: { gatherMs?: number; allowPrivate?: boolean; publicUrl?: string; now?: () => number } = {},
  ) {
    store.on('created', (id: string, parentId: string | null, info?: { source: string; userId: string | null; template: boolean }) => {
      if (this.depth || !parentId || info?.template || QUIET.has(info?.source ?? '')) return;
      for (const a of this.forDb(parentId, 'added')) this.later(a, id, null, info?.userId ?? null);
    });
    store.on('props', (e: { id: string; parentId: string | null; before: Record<string, PropValue> | null; after: Record<string, PropValue> | null; userId: string | null; created?: boolean }) => {
      if (this.depth || !e.parentId || e.created) return; // a new row's first values are "added", not "edited"
      for (const a of this.forDb(e.parentId, 'edited')) this.later(a, e.id, e.before, e.userId);
    });
  }

  private now() {
    return (this.opts.now ?? Date.now)();
  }
  private get db() {
    return this.store.db;
  }

  // ---------- storage ----------

  private rows(dbId: string): Row[] {
    return this.db.prepare('SELECT * FROM automations WHERE db_id = ? ORDER BY created_at, rowid').all(dbId) as Row[];
  }
  private forDb(dbId: string, kind: AutoTrigger['kind']): Row[] {
    return this.rows(dbId).filter((a) => a.enabled && (JSON.parse(a.trigger) as AutoTrigger).kind === kind);
  }
  private out(a: Row): AutomationOut {
    const runs = (this.db.prepare('SELECT at, ok, page_id, detail FROM automation_runs WHERE automation_id = ? ORDER BY id DESC LIMIT 20').all(a.id) as any[]).map((r) => ({ at: r.at, ok: !!r.ok, pageId: r.page_id, detail: r.detail }));
    return { id: a.id, dbId: a.db_id, name: a.name, enabled: !!a.enabled, trigger: JSON.parse(a.trigger), actions: JSON.parse(a.actions), createdBy: a.created_by, nextAt: a.next_at, runs };
  }
  private schema(dbId: string): Column[] {
    const d = this.store.row(dbId);
    if (!d || d.kind !== 'database') throw new NotFound('Database not found');
    return d.schema ? JSON.parse(d.schema) : [];
  }

  list(dbId: string) {
    this.schema(dbId);
    return this.rows(dbId).map((a) => this.out(a));
  }

  private one(dbId: string, id: string): Row {
    const a = this.db.prepare('SELECT * FROM automations WHERE id = ? AND db_id = ?').get(id, dbId) as Row | undefined;
    if (!a) throw new NotFound('Automation not found');
    return a;
  }

  /** Check the input and the databases it adds rows to (the maker must be able to edit them). */
  private clean(dbId: string, input: unknown, userId: string) {
    const v = checkAutomation(input, this.schema(dbId));
    if (typeof v === 'string') throw new BadRequest(v);
    for (const x of v.actions) {
      if (x.kind !== 'add_row' || !x.db) continue;
      const t = this.store.row(x.db);
      if (!t || t.kind !== 'database' || t.deleted_at) throw new BadRequest('The database to add a row to is gone');
      if (!atLeast(this.access.role(userId, x.db), 'edit')) throw new BadRequest('You can’t edit the database it adds rows to');
    }
    return v;
  }

  create(dbId: string, input: unknown, userId: string) {
    const v = this.clean(dbId, input, userId);
    const id = crypto.randomUUID();
    const next = v.trigger.kind === 'schedule' && v.enabled ? nextRun(v.trigger.repeat, this.now()) : null;
    this.db
      .prepare('INSERT INTO automations (id, db_id, name, enabled, trigger, actions, created_by, created_at, next_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, dbId, v.name, v.enabled ? 1 : 0, JSON.stringify(v.trigger), JSON.stringify(v.actions), userId, this.now(), next);
    return this.out(this.one(dbId, id));
  }

  /** Changing an automation makes the person who changed it its owner (its rights are theirs from now on). */
  update(dbId: string, id: string, input: unknown, userId: string) {
    this.one(dbId, id);
    const v = this.clean(dbId, input, userId);
    const next = v.trigger.kind === 'schedule' && v.enabled ? nextRun(v.trigger.repeat, this.now()) : null;
    this.db
      .prepare('UPDATE automations SET name = ?, enabled = ?, trigger = ?, actions = ?, created_by = ?, next_at = ? WHERE id = ?')
      .run(v.name, v.enabled ? 1 : 0, JSON.stringify(v.trigger), JSON.stringify(v.actions), userId, next, id);
    return this.out(this.one(dbId, id));
  }

  remove(dbId: string, id: string) {
    this.one(dbId, id);
    this.db.prepare('DELETE FROM automations WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM automation_runs WHERE automation_id = ?').run(id);
  }

  private log(id: string, pageId: string | null, ok: boolean, detail: string) {
    this.db.prepare('INSERT INTO automation_runs (automation_id, page_id, at, ok, detail) VALUES (?, ?, ?, ?, ?)').run(id, pageId, this.now(), ok ? 1 : 0, detail.slice(0, 500));
    this.db.prepare('DELETE FROM automation_runs WHERE automation_id = ? AND id NOT IN (SELECT id FROM automation_runs WHERE automation_id = ? ORDER BY id DESC LIMIT 20)').run(id, id);
  }

  // ---------- triggers ----------

  /** Gather a row's changes for a moment, then check the trigger once against where they started and ended. */
  private later(a: Row, rowId: string, before: Record<string, PropValue> | null, actor: string | null) {
    const key = `${a.id}:${rowId}`;
    const was = this.pending.get(key);
    if (was) clearTimeout(was.timer);
    const first = was ? was.before : before;
    const timer = setTimeout(() => {
      this.pending.delete(key);
      void this.fire(a.id, rowId, first, actor);
    }, this.opts.gatherMs ?? 3000);
    timer.unref?.();
    this.pending.set(key, { timer, before: first, actor });
  }

  /** Drop everything still gathering (the server is stopping). */
  stop() {
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
  }

  /** Run everything still gathering now (tests). */
  async settle() {
    const all = [...this.pending.entries()];
    this.pending.clear();
    for (const [key, p] of all) {
      clearTimeout(p.timer);
      const [aid, rowId] = [key.slice(0, 36), key.slice(37)];
      await this.fire(aid, rowId, p.before, p.actor);
    }
  }

  private async fire(autoId: string, rowId: string, before: Record<string, PropValue> | null, actor: string | null) {
    const a = this.db.prepare('SELECT * FROM automations WHERE id = ?').get(autoId) as Row | undefined;
    const row = this.store.row(rowId);
    if (!a || !a.enabled || !row || row.deleted_at || row.parent_id !== a.db_id) return;
    const t = JSON.parse(a.trigger) as AutoTrigger;
    if (t.kind === 'edited') {
      const after = (row.props ? JSON.parse(row.props) : {}) as Record<string, PropValue>;
      const b = before ?? {};
      const same = (k: string) => JSON.stringify(b[k] ?? null) === JSON.stringify(after[k] ?? null);
      const schema = this.schema(a.db_id);
      const watched = t.col === '*' ? schema.filter((c) => c.type !== 'title' && !['formula', 'rollup', 'created_time', 'edited_time', 'created_by', 'edited_by', 'unique_id', 'button'].includes(c.type)).map((c) => c.id) : [t.col];
      const changed = watched.filter((k) => !same(k));
      if (!changed.length) return;
      if (t.col !== '*' && t.to !== undefined && !(valueIs(after[t.col], t.to) && !valueIs(b[t.col], t.to))) return;
    }
    await this.run(a, rowId, actor);
  }

  /** Schedules that are due: each claimed (next time set first) so two timers never run one twice. */
  async runDue(now = this.now()) {
    const due = this.db.prepare('SELECT * FROM automations WHERE enabled = 1 AND next_at IS NOT NULL AND next_at <= ?').all(now) as Row[];
    let n = 0;
    for (const a of due) {
      const t = JSON.parse(a.trigger) as AutoTrigger;
      if (t.kind !== 'schedule') continue;
      const claimed = this.db.prepare('UPDATE automations SET next_at = ? WHERE id = ? AND next_at = ?').run(nextRun(t.repeat, Math.max(now, a.next_at!)), a.id, a.next_at).changes;
      if (!claimed) continue;
      await this.run(a, null, null);
      n++;
    }
    return n;
  }

  /** "Run now" from the automation's menu: a schedule runs at once; a row trigger runs on the row given. */
  async runNow(dbId: string, id: string, rowId: string | null, userId: string) {
    const a = this.one(dbId, id);
    const t = JSON.parse(a.trigger) as AutoTrigger;
    if (t.kind !== 'schedule') {
      const row = rowId ? this.store.row(rowId) : undefined;
      if (!row || row.parent_id !== dbId || row.deleted_at) throw new BadRequest('Pick a row of this database to run it on');
    }
    await this.run(a, t.kind === 'schedule' ? null : rowId, userId);
    return this.out(this.one(dbId, id));
  }

  // ---------- actions ----------

  private async run(a: Row, rowId: string | null, actor: string | null) {
    const done: string[] = [];
    try {
      const owner = this.access.user(a.created_by);
      if (this.access.accountsOn() && (!owner || owner.disabled_at)) throw new Error('The person who made this automation no longer has an account');
      if (!atLeast(this.access.role(a.created_by, a.db_id), 'edit')) throw new Error('The person who made this automation can no longer edit this database');
      const schema = this.schema(a.db_id);
      const dbRow = this.store.row(a.db_id)!;
      for (const x of JSON.parse(a.actions) as AutoAction[]) done.push(await this.act(a, x, schema, dbRow.title, rowId, actor));
      this.log(a.id, rowId, true, done.join('; '));
    } catch (e) {
      this.log(a.id, rowId, false, [...done, `Stopped: ${(e as Error).message}`].join('; '));
    }
  }

  private show = (col: Column, v: PropValue) => {
    if ((col.type === 'person' || col.type === 'created_by' || col.type === 'edited_by') && Array.isArray(v))
      return v.map((x) => (typeof x === 'string' && x.startsWith(USER_PREFIX) ? this.access.user(x.slice(USER_PREFIX.length))?.name ?? 'someone' : String(x))).join(', ');
    return cellText(col, v);
  };

  private rowFacts(rowId: string | null) {
    const row = rowId ? this.store.row(rowId) : undefined;
    return { row, title: row?.title ?? '', props: (row?.props ? JSON.parse(row.props) : {}) as Record<string, PropValue> };
  }

  private async act(a: Row, x: AutoAction, schema: Column[], dbTitle: string, rowId: string | null, actor: string | null): Promise<string> {
    const { row, title, props } = this.rowFacts(rowId);
    const fill = (s: string) => fillMessage(s, schema, title, props, this.show);
    switch (x.kind) {
      case 'set': {
        if (!row) throw new Error('No row to set');
        const col = schema.find((c) => c.id === x.col);
        if (!col) throw new Error('The property it sets is gone');
        let v = x.value;
        if (v === BUTTON_ME) {
          if (!actor) return `Skipped ${col.name}: nobody set it off`;
          v = [USER_PREFIX + actor];
        } else if (v === BUTTON_NOW) v = ymdhm(new Date(this.now()));
        else if (col.type === 'checkbox') v = v === true || v === 'true';
        else if (col.type === 'number') v = v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
        else if ((col.type === 'multi_select' || col.type === 'person') && !Array.isArray(v)) v = typeof v === 'string' && v ? [v] : [];
        this.depth++;
        try {
          const fresh = this.store.row(row.id)!;
          this.store.save(row.id, { baseRev: fresh.head_rev, props: { ...(fresh.props ? JSON.parse(fresh.props) : {}), [col.id]: v }, clientId: `automation:${a.id}`, userId: a.created_by });
        } finally {
          this.depth--;
        }
        return `Set ${col.name}`;
      }
      case 'add_row': {
        const target = x.db || a.db_id;
        const t = this.store.row(target);
        if (!t || t.kind !== 'database' || t.deleted_at) throw new Error('The database to add a row to is gone');
        if (!atLeast(this.access.role(a.created_by, target), 'edit')) throw new Error('No longer allowed to edit the database it adds rows to');
        this.depth++;
        try {
          const tpl = this.store.defaultTemplate(target);
          const made = tpl
            ? this.store.rowFromTemplate(tpl, { title: x.title ? fill(x.title) : undefined, createdBy: a.created_by, source: 'automation' })
            : this.store.create({ parentId: target, title: fill(x.title), createdBy: a.created_by, source: 'automation' });
          return `Added “${made.title || 'Untitled'}” to ${t.title || 'Untitled'}`;
        } finally {
          this.depth--;
        }
      }
      case 'notify': {
        if (!row) throw new Error('No row to tell anyone about');
        const col = schema.find((c) => c.id === x.col && c.type === 'person');
        if (!col) throw new Error('The Person property it tells is gone');
        const told: string[] = [];
        for (const v of Array.isArray(props[col.id]) ? (props[col.id] as string[]) : []) {
          if (typeof v !== 'string' || !v.startsWith(USER_PREFIX)) continue;
          const uid = v.slice(USER_PREFIX.length);
          const u = this.access.user(uid);
          if (told.includes(uid) || !u || u.disabled_at || !this.access.role(uid, row.id)) continue;
          recordInbox(this.db, this.now(), uid, { kind: 'automation', pageId: row.id, actorId: null, snippet: fill(x.message) || a.name });
          told.push(uid);
        }
        return `Told ${told.length} ${told.length === 1 ? 'person' : 'people'}`;
      }
      case 'webhook': {
        const status = await postJson(x.url, this.payload(a, dbTitle, schema, rowId), { allowPrivate: this.opts.allowPrivate });
        if (status < 200 || status >= 300) throw new Error(`The webhook answered ${status}`);
        return `Webhook answered ${status}`;
      }
      case 'slack': {
        const status = await postJson(x.url, { text: fill(x.message) }, { allowPrivate: this.opts.allowPrivate });
        if (status < 200 || status >= 300) throw new Error(`Slack answered ${status}`);
        return 'Sent to Slack';
      }
    }
  }

  /** What a webhook receives: the automation, the database and the row with its values by property name. */
  private payload(a: Row, dbTitle: string, schema: Column[], rowId: string | null) {
    const { row, title, props } = this.rowFacts(rowId);
    const base = this.opts.publicUrl?.replace(/\/$/, '');
    return {
      automation: { id: a.id, name: a.name },
      database: { id: a.db_id, title: dbTitle },
      page: row
        ? {
            id: row.id,
            title,
            url: base ? `${base}/p/${row.id}` : null,
            properties: Object.fromEntries(schema.filter((c) => c.type !== 'title' && c.type !== 'button').map((c) => [c.name, props[c.id] ?? null])),
            text: Object.fromEntries(schema.filter((c) => c.type !== 'title' && c.type !== 'button').map((c) => [c.name, this.show(c, props[c.id] ?? null)])),
          }
        : null,
      at: new Date(this.now()).toISOString(),
    };
  }
}

/** Routes: list, add, change, delete and run a database's automations (access checked by routes.ts). */
export function automationRoutes(app: Hono, autos: Automations, me: (c: Context) => string, access: Access) {
  const body = async (c: Context): Promise<any> => c.req.json().catch(() => ({}));
  // Listing needs edit access too: webhook and Slack addresses are secrets.
  app.get('/api/databases/:id/automations', (c) => {
    access.need(me(c), c.req.param('id'), 'edit');
    return c.json(autos.list(c.req.param('id')));
  });
  app.post('/api/databases/:id/automations', async (c) => c.json(autos.create(c.req.param('id'), await body(c), me(c)), 201));
  app.put('/api/databases/:id/automations/:aid', async (c) => c.json(autos.update(c.req.param('id'), c.req.param('aid'), await body(c), me(c))));
  app.delete('/api/databases/:id/automations/:aid', (c) => {
    autos.remove(c.req.param('id'), c.req.param('aid'));
    return c.json({ ok: true });
  });
  app.post('/api/databases/:id/automations/:aid/run', async (c) => {
    const b = await body(c);
    return c.json(await autos.runNow(c.req.param('id'), c.req.param('aid'), typeof b.rowId === 'string' ? b.rowId : null, me(c)));
  });
}
