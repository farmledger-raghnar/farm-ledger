// Talking to the Google Sheets API.
import { getToken } from './google.js';
import {
  ENTRY_HEADERS,
  LIST_HEADERS,
  META_HEADERS,
  SCHEMA_VERSION,
  TABS,
  TEMPLATE_NAME,
  starterLists,
} from './template.js';

const BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export function offlineError() {
  const err = new Error("You're offline. Changes are kept on this device and sync when you're back online.");
  err.offline = true;
  return err;
}

async function api(path, { method = 'GET', body } = {}) {
  const token = getToken();
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw offlineError(); // fetch only throws when the network can't be reached
  }
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json()).error?.message || '';
    } catch {
      /* ignore */
    }
    const err = new Error(friendlyError(res.status, detail));
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function friendlyError(status, detail) {
  if (status === 401) return 'Your Google sign-in has expired. Sign in again to continue.';
  if (status === 403)
    return "The app isn't allowed to open this sheet. Confirm it in the Google window, and check it's shared with you as Editor.";
  if (status === 404) return "That sheet wasn't found. Check the link.";
  if (status === 429) return 'Google is busy. Wait a minute and try again.';
  return detail || `Google Sheets returned an error (${status}).`;
}

const range = (tab, cells) => encodeURIComponent(`'${tab}'!${cells}`);

export function sheetIdFromLink(text) {
  const trimmed = (text || '').trim();
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (match) return match[1];
  if (/^[a-zA-Z0-9_-]{30,}$/.test(trimmed)) return trimmed;
  return null;
}

export function sheetUrl(id) {
  return `https://docs.google.com/spreadsheets/d/${id}/edit`;
}

// ---- Checking and setting up a sheet --------------------------------------

// Returns { title, status } where status is:
//   'ready'   - has our template at the current version
//   'blank'   - empty sheet, safe to set up
//   'newer'   - made by a newer version of the app
//   'foreign' - has other data; we won't touch it
export async function inspectSheet(id) {
  const info = await api(`/${id}?fields=properties.title,sheets.properties(sheetId,title)`);
  const title = info.properties.title;
  const tabs = info.sheets.map((s) => s.properties);

  if (tabs.some((t) => t.title === TABS.meta)) {
    const meta = await readMeta(id);
    if (meta.template !== TEMPLATE_NAME) return { title, status: 'foreign' };
    const version = Number(meta.schema_version || 0);
    if (version > SCHEMA_VERSION) return { title, status: 'newer', version };
    return { title, status: 'ready', version };
  }

  if (tabs.length === 1) {
    const data = await api(`/${id}/values/${range(tabs[0].title, 'A1:Z20')}`);
    if (!data.values || data.values.length === 0) return { title, status: 'blank', tabs };
  }
  return { title, status: 'foreign' };
}

export async function readMeta(id) {
  const data = await api(`/${id}/values/${range(TABS.meta, 'A2:B')}`);
  return Object.fromEntries((data.values || []).map(([k, v]) => [k, v]));
}

export async function setMetaValue(id, key, value) {
  const data = await api(`/${id}/values/${range(TABS.meta, 'A:A')}`);
  const rowIndex = (data.values || []).findIndex((r) => r[0] === key);
  if (rowIndex >= 0) {
    await api(`/${id}/values/${range(TABS.meta, `B${rowIndex + 1}`)}?valueInputOption=RAW`, {
      method: 'PUT',
      body: { values: [[value]] },
    });
  } else {
    await api(`/${id}/values/${range(TABS.meta, 'A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
      method: 'POST',
      body: { values: [[key, value]] },
    });
  }
}

const columnLetter = (index) => {
  let s = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

// Brings an older Farm Ledger sheet up to the current version. Upgrades only
// ever ADD columns or settings, so existing rows are never touched.
// Calls that overlap (e.g. a screen loading twice) share one run, so the
// upgrade is never applied twice.
const schemaRuns = {};
export function ensureSchema(id) {
  schemaRuns[id] ||= runEnsureSchema(id).finally(() => {
    setTimeout(() => delete schemaRuns[id], 5000);
  });
  return schemaRuns[id];
}

async function runEnsureSchema(id) {
  const meta = await readMeta(id);
  if (meta.template !== TEMPLATE_NAME) throw new Error('This sheet is not set up for Farm Ledger any more.');
  const version = Number(meta.schema_version || 0);
  if (version > SCHEMA_VERSION)
    throw new Error('This sheet was set up by a newer version of Farm Ledger. Refresh the page to get the latest app.');

  if (version < 2) {
    const headers = await headersOf(id, TABS.entries, true);
    if (!headers.includes('bill_id')) {
      await api(`/${id}/values/${range(TABS.entries, `${columnLetter(headers.length)}1`)}?valueInputOption=RAW`, {
        method: 'PUT',
        body: { values: [['bill_id']] },
      });
      delete headerCache[`${id}/${TABS.entries}`];
    }
  }
  if (version < SCHEMA_VERSION) {
    await setMetaValue(id, 'schema_version', SCHEMA_VERSION);
    await setMetaValue(id, 'last_upgraded_at', new Date().toISOString());
    meta.schema_version = String(SCHEMA_VERSION);
  }
  return meta;
}

const TAB_IDS = { [TABS.meta]: 9001, [TABS.lists]: 9002, [TABS.entries]: 9003 };

export async function setUpBlankSheet(id, existingTabs, user) {
  const tabOrder = [TABS.entries, TABS.lists, TABS.meta];
  const headerFormat = (sheetId, columns) => ({
    repeatCell: {
      range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: columns },
      cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.91, green: 0.96, blue: 0.91 } } },
      fields: 'userEnteredFormat(textFormat,backgroundColor)',
    },
  });

  await api(`/${id}:batchUpdate`, {
    method: 'POST',
    body: {
      requests: [
        ...tabOrder.map((title, index) => ({
          addSheet: {
            properties: {
              sheetId: TAB_IDS[title],
              title,
              index,
              gridProperties: { frozenRowCount: 1 },
              tabColor: title === TABS.meta ? { red: 0.6, green: 0.6, blue: 0.6 } : undefined,
            },
          },
        })),
        ...existingTabs.map((t) => ({ deleteSheet: { sheetId: t.sheetId } })),
        headerFormat(TAB_IDS[TABS.entries], ENTRY_HEADERS.length),
        headerFormat(TAB_IDS[TABS.lists], LIST_HEADERS.length),
        headerFormat(TAB_IDS[TABS.meta], META_HEADERS.length),
      ],
    },
  });

  const now = new Date().toISOString();
  await api(`/${id}/values:batchUpdate`, {
    method: 'POST',
    body: {
      valueInputOption: 'RAW',
      data: [
        { range: `'${TABS.entries}'!A1`, values: [ENTRY_HEADERS] },
        { range: `'${TABS.lists}'!A1`, values: [LIST_HEADERS, ...starterLists(user?.name)] },
        {
          range: `'${TABS.meta}'!A1`,
          values: [
            META_HEADERS,
            ['schema_version', SCHEMA_VERSION],
            ['template', TEMPLATE_NAME],
            ['created_at', now],
            ['created_by', user?.email || ''],
          ],
        },
      ],
    },
  });
}

// ---- Reading and writing rows ---------------------------------------------

const headerCache = {};
async function headersOf(id, tab, fresh = false) {
  const key = `${id}/${tab}`;
  if (fresh || !headerCache[key]) {
    const data = await api(`/${id}/values/${range(tab, '1:1')}`);
    headerCache[key] = (data.values?.[0] || []).map((h) => String(h).trim());
  }
  return headerCache[key];
}

function toRow(headers, record) {
  return headers.map((h) => (record[h] === undefined || record[h] === null ? '' : record[h]));
}

async function appendRecords(id, tab, records) {
  if (records.length === 0) return;
  const headers = await headersOf(id, tab);
  await api(
    `/${id}/values/${range(tab, 'A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    { method: 'POST', body: { values: records.map((r) => toRow(headers, r)) } },
  );
}

async function readRecords(id, tab) {
  const data = await api(`/${id}/values/${range(tab, 'A1:ZZ')}?valueRenderOption=UNFORMATTED_VALUE`);
  const [headers = [], ...rows] = data.values || [];
  return rows.map((row) => Object.fromEntries(headers.map((h, i) => [String(h).trim(), row[i] ?? ''])));
}

export async function readLists(id) {
  const rows = await readRecords(id, TABS.lists);
  const lists = {};
  for (const r of rows) {
    const list = String(r.list || '').trim();
    const value = String(r.value || '').trim();
    if (!list || !value) continue;
    (lists[list] ||= []).push({
      value,
      belongsTo: String(r.belongs_to || '').trim(),
      unit: String(r.default_unit || '').trim(),
    });
  }
  return lists;
}

export function addListValues(id, items) {
  return appendRecords(
    id,
    TABS.lists,
    items.map((i) => ({ list: i.list, value: i.value, belongs_to: i.belongsTo || '', default_unit: i.unit || '' })),
  );
}

export function addEntries(id, entries) {
  return appendRecords(id, TABS.entries, entries);
}

// The ids already in the sheet, used by sync so a retried save never adds a row twice.
export async function readEntryIds(id) {
  const headers = await headersOf(id, TABS.entries);
  const col = columnLetter(headers.indexOf('id'));
  const data = await api(`/${id}/values/${range(TABS.entries, `${col}2:${col}`)}`);
  return new Set((data.values || []).map((r) => String(r[0])));
}

// Every entry, including deleted ones (the caller filters).
export function readEntries(id) {
  return readRecords(id, TABS.entries).then((rows) => rows.filter((r) => r.id));
}

// Rewrites one entry's row. The row is found by its id just before writing,
// because rows can move if someone sorts or deletes rows in the sheet.
// If someone else changed the entry since it was loaded, nothing is written.
export async function updateEntry(id, original, changes, { force = false } = {}) {
  const headers = await headersOf(id, TABS.entries, true);
  const idCol = columnLetter(headers.indexOf('id'));
  const ids = await api(`/${id}/values/${range(TABS.entries, `${idCol}:${idCol}`)}`);
  const rowIndex = (ids.values || []).findIndex((r, i) => i > 0 && String(r[0]) === String(original.id));
  if (rowIndex < 1) {
    throw new Error("This entry wasn't found in the sheet. It may have been removed there. Refresh the list.");
  }
  const rowNumber = rowIndex + 1;
  const rowRange = range(TABS.entries, `A${rowNumber}:${columnLetter(headers.length - 1)}${rowNumber}`);

  const current = await api(`/${id}/values/${rowRange}?valueRenderOption=UNFORMATTED_VALUE`);
  const cells = current.values?.[0] || [];
  const stored = Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? '']));
  if (!force && String(stored.updated_at) !== String(original.updated_at)) {
    const err = new Error('Someone changed this entry while you were editing. Refresh the list and try again.');
    err.conflict = true;
    throw err;
  }

  const record = { ...stored, ...changes, updated_at: new Date().toISOString() };
  await api(`/${id}/values/${rowRange}?valueInputOption=RAW`, {
    method: 'PUT',
    body: { values: [toRow(headers, record)] },
  });
  return record;
}

export async function recentEntries(id, count = 5) {
  const rows = await readRecords(id, TABS.entries);
  return rows
    .filter((r) => r.id && String(r.is_deleted).toUpperCase() !== 'TRUE')
    .slice(-count)
    .reverse();
}

// IDs are made on the device so they stay unique even offline and across users.
export function newId() {
  const time = Date.now().toString(36).toUpperCase().padStart(9, '0');
  const random = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(36).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `${time}${random}`;
}
