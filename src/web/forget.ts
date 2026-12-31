// Signing out on a shared computer: remove the notes this browser keeps for offline use.
// Never loses an edit: each page's offline copy is first sent to the server, and any copy that
// can't be sent (no connection, no access any more, an old version of the page) stays on the device.
import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { api, clientId, pending } from './api';
import { closeOfflineCopy } from './offline';
import { forgetRecordings } from './recorder';
import { sendRowEdit, allWaiting } from './db/rowqueue';

const del = (name: string) =>
  new Promise<void>((ok) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = r.onerror = r.onblocked = () => ok();
  });

/** Send one page's offline copy to the server. True once the server has everything in it. */
async function sendCopy(pageId: string, gen: string, dbName: string): Promise<boolean> {
  const page = await api.page(pageId);
  // Read-only on this page: nothing typed here was ever accepted, so there's nothing to send.
  if (page.role === 'view' || page.role === 'comment') return true;
  if (page.gen !== gen) return false;
  const doc = new Y.Doc();
  const idb = new IndexeddbPersistence(dbName, doc);
  await idb.whenSynced;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const provider = new HocuspocusProvider({ url: `${proto}//${location.host}/collab?client=${encodeURIComponent(clientId)}`, name: pageId, document: doc });
  try {
    return await new Promise<boolean>((ok) => {
      const t = window.setTimeout(() => ok(false), 10_000);
      const check = () => {
        if (provider.synced && provider.unsyncedChanges === 0) {
          window.clearTimeout(t);
          ok(true);
        }
      };
      provider.on('synced', check);
      provider.on('unsyncedChanges', check);
    });
  } finally {
    provider.destroy();
    await idb.destroy().catch(() => undefined);
    doc.destroy();
  }
}

/** Returns how many pages' copies had to stay because their edits couldn't be sent. */
export async function forgetThisDevice(): Promise<{ removed: number; kept: number }> {
  let removed = 0;
  let kept = 0;
  const dbs = (await indexedDB.databases?.().catch(() => [])) ?? [];
  for (const d of dbs) {
    const m = /^oyn:([^:]+):(.+)$/.exec(d.name ?? '');
    if (!m) continue;
    const sent = await sendCopy(m[1], m[2], d.name!).catch(() => false);
    if (sent) {
      await del(d.name!);
      removed++;
    } else kept++;
  }
  // Database values changed on this device: send them; any that can't be sent stay.
  for (const rowId of allWaiting()) {
    const ok = await sendRowEdit(rowId).then(() => true, () => false);
    if (!ok) kept++;
  }
  // Recordings that haven't reached their page yet stay; they upload when the page is opened again.
  kept += await forgetRecordings();
  // The reading copy only holds what the server already has.
  await closeOfflineCopy();
  await del('oyn-offline');
  // Saves still waiting to reach the server stay until they do.
  if (!pending.all().length) {
    for (const k of Object.keys(localStorage)) if (k.startsWith('oyn:meta:') || k === 'oyn:open') localStorage.removeItem(k);
  } else kept += pending.all().length;
  localStorage.removeItem('oyn:ws');
  return { removed, kept };
}
