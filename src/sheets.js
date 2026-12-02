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

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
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

async function readMeta(id) {
  const data = await api(`/${id}/values/${range(TABS.meta, 'A2:B')}`);
  return Object.fromEntries((data.values || []).map(([k, v]) => [k, v]));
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
async function headersOf(id, tab) {
  const key = `${id}/${tab}`;
  if (!headerCache[key]) {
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

export function addEntry(id, entry) {
  return appendRecords(id, TABS.entries, [entry]);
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
