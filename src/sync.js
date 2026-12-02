// Offline support.
//
// Every change (a new entry, an edit, a delete) first goes into an "outbox" stored
// on this device (IndexedDB). syncNow() sends the outbox to Google in order, and
// removes each change only once Google has confirmed it. So nothing is lost when
// there's no signal, the app is closed, or the phone restarts.
//
// The app also keeps a copy of the lists and entries it last read, so it can open
// and show data with no internet.

import { createStore, get, set } from 'idb-keyval';
import { NeedsSignIn, hasValidToken } from './google.js';
import { uploadBill } from './drive.js';
import { addEntries, addListValues, readEntryIds, readLists, updateEntry } from './sheets.js';

const store = createStore('farm-ledger', 'data');

// ---- Cached copies of sheet data --------------------------------------------

export const cache = {
  get: (key) => get(key, store),
  set: (key, value) => set(key, value, store),
};
export const keys = {
  lists: (bookId) => `lists:${bookId}`,
  entries: (bookId) => `entries:${bookId}`,
  meta: (bookId) => `meta:${bookId}`,
};

// ---- Outbox ----------------------------------------------------------------

const outboxKey = (bookId) => `outbox:${bookId}`;
const billLinksKey = (bookId) => `billLinks:${bookId}`;

// All outbox changes run one at a time, so two saves can't overwrite each other.
let chain = Promise.resolve();
function locked(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

export async function getOutbox(bookId) {
  return (await get(outboxKey(bookId), store)) || [];
}
const saveOutbox = (bookId, ops) => set(outboxKey(bookId), ops, store);

const opId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// kind 'add':    { entries, additions, bill?: {blob, ext, type, name, description, folderId, billId}, billRef? }
// kind 'update': { entryId, original, changes }
export function queueAdd(bookId, payload) {
  return locked(async () => {
    const ops = await getOutbox(bookId);
    ops.push({ id: opId(), kind: 'add', createdAt: new Date().toISOString(), ...payload });
    await saveOutbox(bookId, ops);
    await refreshStatus(bookId);
  });
}

// Several edits to the same entry before it syncs are merged into one change.
export function queueUpdate(bookId, original, changes) {
  return locked(async () => {
    const ops = await getOutbox(bookId);
    const waiting = ops.find((o) => o.kind === 'update' && o.entryId === original.id && !o.error);
    if (waiting) waiting.changes = { ...waiting.changes, ...changes };
    else ops.push({ id: opId(), kind: 'update', createdAt: new Date().toISOString(), entryId: original.id, original, changes });
    await saveOutbox(bookId, ops);
    await refreshStatus(bookId);
  });
}

export function discardOp(bookId, id) {
  return locked(async () => {
    await saveOutbox(bookId, (await getOutbox(bookId)).filter((o) => o.id !== id));
    await refreshStatus(bookId);
  });
}

export function retryOp(bookId, id, patch = {}) {
  return locked(async () => {
    const ops = await getOutbox(bookId);
    const op = ops.find((o) => o.id === id);
    if (op) {
      delete op.error;
      if (patch.folderId && op.bill) op.bill.folderId = patch.folderId;
      if (patch.force) op.force = true; // "keep my change" after a conflict
    }
    await saveOutbox(bookId, ops);
    await refreshStatus(bookId);
  });
}

// Entries waiting in the outbox, shaped like sheet rows, so screens can show them.
export function pendingView(ops) {
  const added = [];
  const updates = {};
  for (const op of ops) {
    if (op.kind === 'add') for (const e of op.entries) added.push({ ...e, _pending: true, _new: true, _error: op.error?.message });
    if (op.kind === 'update') updates[op.entryId] = { ...op.changes, _pending: true, _error: op.error?.message };
  }
  return { added, updates };
}

// ---- Status that screens can watch --------------------------------------------

let status = {
  pending: 0,
  failed: [],
  syncing: false,
  needsSignIn: false,
  offline: typeof navigator !== 'undefined' && !navigator.onLine,
  lastSync: null,
  lastError: '',
  syncCount: 0, // goes up after every finished sync, so screens know to reload
};
const listeners = new Set();

export function subscribe(fn) {
  listeners.add(fn);
  fn(status);
  return () => listeners.delete(fn);
}
function update(changes) {
  status = { ...status, ...changes };
  listeners.forEach((fn) => fn(status));
}
export const getStatus = () => status;

async function refreshStatus(bookId) {
  const ops = await getOutbox(bookId);
  update({
    pending: ops.filter((o) => !o.error).length,
    failed: ops.filter((o) => o.error).map((o) => ({ id: o.id, kind: o.kind, error: o.error, label: describe(o) })),
  });
}

function describe(op) {
  if (op.kind === 'update') {
    const what = [op.original.category, op.original.item].filter(Boolean).join(' · ');
    return op.changes.is_deleted === 'TRUE' ? `Delete of ${what}` : `Edit of ${what}`;
  }
  const first = op.entries[0] || {};
  return `${[first.category, first.item].filter(Boolean).join(' · ')}${op.entries.length > 1 ? ` + ${op.entries.length - 1} more` : ''}`;
}

export function markNeedsSignIn() {
  update({ needsSignIn: true });
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => update({ offline: false }));
  window.addEventListener('offline', () => update({ offline: true }));
}

// ---- Sync -------------------------------------------------------------------

const running = {};

// Sends waiting changes to Google. Safe to call often; overlapping calls share one run.
export function syncNow(bookId) {
  if (!running[bookId]) {
    running[bookId] = runSync(bookId).finally(() => delete running[bookId]);
  }
  return running[bookId];
}

async function runSync(bookId) {
  await refreshStatus(bookId);
  if (!navigator.onLine) {
    update({ offline: true });
    return status;
  }
  if (!hasValidToken()) {
    update({ needsSignIn: true, offline: false });
    return status;
  }
  update({ syncing: true, offline: false, needsSignIn: false, lastError: '' });

  try {
    let ops = await getOutbox(bookId);
    for (const op of ops) {
      if (op.error) continue; // waits for the user to retry or discard it
      try {
        if (op.kind === 'add') await sendAdd(bookId, op);
        else await sendUpdate(bookId, op);
        await locked(async () => {
          await saveOutbox(bookId, (await getOutbox(bookId)).filter((o) => o.id !== op.id));
        });
      } catch (e) {
        if (e instanceof NeedsSignIn || e.status === 401) {
          update({ needsSignIn: true });
          break;
        }
        if (e.offline || e.status === 429 || e.status >= 500) {
          // Temporary: keep it and try again on the next sync.
          update({ lastError: e.message, offline: Boolean(e.offline) });
          break;
        }
        // Needs the user: e.g. the bills folder is no longer reachable, or
        // someone else changed the same entry. Others still sync.
        await locked(async () => {
          const latest = await getOutbox(bookId);
          const target = latest.find((o) => o.id === op.id);
          if (target) target.error = { message: e.message, folderProblem: Boolean(e.folderProblem), conflict: Boolean(e.conflict) };
          await saveOutbox(bookId, latest);
        });
      }
    }
    ops = await getOutbox(bookId);
    if (!ops.some((o) => !o.error) && !status.needsSignIn) update({ lastSync: new Date().toISOString() });
  } finally {
    await refreshStatus(bookId);
    update({ syncing: false, syncCount: status.syncCount + 1 });
  }
  return status;
}

async function sendAdd(bookId, op) {
  // 1. Upload the bill once. The link is saved straight away, so a retry
  //    after a dropped connection doesn't upload it again.
  let link = op.billLink || '';
  if (op.bill && !link) {
    const uploaded = await uploadBill(
      op.bill.folderId,
      { blob: op.bill.blob, ext: op.bill.ext, type: op.bill.type },
      op.bill.name,
      op.bill.description,
    );
    link = uploaded.link;
    await locked(async () => {
      const ops = await getOutbox(bookId);
      const target = ops.find((o) => o.id === op.id);
      if (target) {
        target.billLink = link;
        delete target.bill.blob; // the photo is in Drive now; free the space on the phone
      }
      await saveOutbox(bookId, ops);
      const links = (await get(billLinksKey(bookId), store)) || {};
      links[op.bill.billId] = link;
      await set(billLinksKey(bookId), links, store);
    });
  }
  // Items added later from the same bill reuse its link.
  if (!link && op.billRef) link = ((await get(billLinksKey(bookId), store)) || {})[op.billRef] || '';

  // 2. Add only the rows that aren't in the sheet yet.
  const existing = await readEntryIds(bookId);
  const rows = op.entries
    .filter((e) => !existing.has(String(e.id)))
    .map((e) => ({ ...e, bill_link: link || e.bill_link || '' }));
  if (rows.length) await addEntries(bookId, rows);

  // 3. New list values (items, vendors…), skipping any someone else already added.
  if (op.additions?.length) {
    const lists = await readLists(bookId);
    const fresh = op.additions.filter(
      (a) => !(lists[a.list] || []).some((x) => x.value.toLowerCase() === a.value.toLowerCase()),
    );
    if (fresh.length) await addListValues(bookId, fresh);
  }
}

async function sendUpdate(bookId, op) {
  await updateEntry(bookId, op.original, op.changes, { force: Boolean(op.force) });
}
