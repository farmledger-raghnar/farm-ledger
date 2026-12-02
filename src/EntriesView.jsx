import { useEffect, useMemo, useRef, useState } from 'react';
import { NeedsSignIn, signIn } from './google.js';
import { readEntries, readLists } from './sheets.js';
import { cache, getOutbox, keys, markNeedsSignIn, pendingView, queueAdd, queueUpdate, subscribe, syncNow } from './sync.js';
import { LABOUR_UNIT } from './template.js';

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const num = (v) => {
  const n = parseFloat(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n) => Math.round(n * 100) / 100;
const isDeleted = (e) => String(e.is_deleted).toUpperCase() === 'TRUE';
// Drops the app's own markers before an entry is used as the "original" of an edit.
const stripLocal = (e) => Object.fromEntries(Object.entries(e).filter(([k]) => !k.startsWith('_')));
const has = (list, value) => (list || []).some((x) => x.value.toLowerCase() === String(value).trim().toLowerCase());

function localDate(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 864e5);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function formatDay(iso) {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return String(iso);
  if (iso === localDate(0)) return 'Today';
  if (iso === localDate(-1)) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

const PERIODS = {
  all: { label: 'All time', test: () => true },
  month: { label: 'This month', test: (d) => d.slice(0, 7) === localDate(0).slice(0, 7) },
  last30: { label: 'Last 30 days', test: (d) => d >= localDate(-30) },
  lastMonth: {
    label: 'Last month',
    test: (d) => {
      const n = new Date();
      const m = new Date(n.getFullYear(), n.getMonth() - 1, 1);
      return d.slice(0, 7) === `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`;
    },
  },
};

const FILTERS = [
  ['crop', 'Crop'],
  ['season', 'Season'],
  ['category', 'Category'],
  ['plot', 'Plot'],
  ['paid_by', 'Person'],
];

export default function EntriesView({ book, active }) {
  const [entries, setEntries] = useState(null);
  const [lists, setLists] = useState({});
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [type, setType] = useState('all');
  const [period, setPeriod] = useState('all');
  const [filters, setFilters] = useState({});
  const [showFilters, setShowFilters] = useState(false);
  const [editing, setEditing] = useState(null);
  const [toast, setToast] = useState(null);

  // Google first; the copy on this device when offline. Changes still waiting
  // to sync are laid on top, so the list always shows what you entered.
  async function load() {
    setLoading(true);
    setError(null);
    let e, l;
    try {
      [e, l] = await Promise.all([readEntries(book.id), readLists(book.id)]);
      await Promise.all([cache.set(keys.entries(book.id), e), cache.set(keys.lists(book.id), l)]);
    } catch (err) {
      if (err instanceof NeedsSignIn || err.status === 401) markNeedsSignIn();
      [e, l] = await Promise.all([cache.get(keys.entries(book.id)), cache.get(keys.lists(book.id))]);
      if (!e) setError({ message: err.message });
    }
    const pending = pendingView(await getOutbox(book.id));
    const merged = (e || []).map((x) => (pending.updates[x.id] ? { ...x, ...pending.updates[x.id] } : x));
    setEntries([...merged, ...pending.added]);
    setLists(l || {});
    setLoading(false);
  }

  // Reload whenever the Entries tab is opened, so new entries show up.
  useEffect(() => {
    if (active) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, book.id]);

  // …and after each sync while it's open.
  const lastSyncCount = useRef(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(
    () =>
      subscribe((s) => {
        if (lastSyncCount.current !== null && s.syncCount !== lastSyncCount.current && activeRef.current) load();
        lastSyncCount.current = s.syncCount;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [book.id],
  );

  const live = useMemo(() => (entries || []).filter((e) => !isDeleted(e)), [entries]);

  const options = useMemo(() => {
    const o = {};
    for (const [key] of FILTERS) o[key] = [...new Set(live.map((e) => String(e[key] || '').trim()).filter(Boolean))].sort();
    return o;
  }, [live]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return live
      .filter((e) => type === 'all' || e.type === type)
      .filter((e) => PERIODS[period].test(String(e.date)))
      .filter((e) => FILTERS.every(([key]) => !filters[key] || String(e[key]).trim() === filters[key]))
      .filter(
        (e) =>
          !q ||
          ['category', 'item', 'vendor', 'note', 'paid_by', 'crop', 'plot', 'season']
            .some((k) => String(e[k] || '').toLowerCase().includes(q)) ||
          String(e.amount).includes(q),
      )
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.entered_at).localeCompare(String(a.entered_at)));
  }, [live, search, type, period, filters]);

  const totals = useMemo(() => {
    const t = { expense: 0, income: 0 };
    for (const e of shown) t[e.type === 'income' ? 'income' : 'expense'] += num(e.amount);
    return t;
  }, [shown]);

  const days = useMemo(() => {
    const groups = [];
    for (const e of shown) {
      const last = groups.at(-1);
      if (last && last.date === e.date) last.entries.push(e);
      else groups.push({ date: e.date, entries: [e] });
    }
    return groups;
  }, [shown]);

  const activeFilterCount = Object.values(filters).filter(Boolean).length + (period !== 'all' ? 1 : 0) + (type !== 'all' ? 1 : 0);

  function replaceEntry(updated) {
    setEntries((list) => list.map((e) => (e.id === updated.id ? { ...e, ...updated } : e)));
  }

  // Saved on this device straight away and synced in the background.
  async function setDeleted(entry, deleted) {
    const changes = { is_deleted: deleted ? 'TRUE' : 'FALSE' };
    await queueUpdate(book.id, entry, changes);
    const updated = { ...entry, ...changes, _pending: true };
    replaceEntry(updated);
    syncNow(book.id);
    return updated;
  }

  async function handleDelete(entry) {
    const updated = await setDeleted(stripLocal(entry), true);
    setEditing(null);
    setToast({ text: `Deleted ${entry.category}${entry.item ? ` · ${entry.item}` : ''}`, undo: updated });
    setTimeout(() => setToast((t) => (t?.undo === updated ? null : t)), 8000);
  }

  async function handleUndo() {
    const entry = toast.undo;
    setToast(null);
    try {
      await setDeleted(stripLocal(entry), false);
      setToast({ text: 'Entry restored' });
      setTimeout(() => setToast(null), 3000);
    } catch (err) {
      setError({ message: err.message });
    }
  }

  async function handleSignIn() {
    try {
      await signIn();
      load();
    } catch (err) {
      setError({ message: err.message, signIn: true });
    }
  }

  if (editing) {
    return (
      <EditEntry
        entry={editing}
        lists={lists}
        bookId={book.id}
        onCancel={() => setEditing(null)}
        onSaved={(updated) => {
          replaceEntry(updated);
          setEditing(null);
          setToast({ text: navigator.onLine ? 'Changes saved' : "Changes saved on this phone. They'll sync when you're online." });
          setTimeout(() => setToast(null), 3000);
          readLists(book.id).then(setLists).catch(() => {});
        }}
        onDelete={handleDelete}
      />
    );
  }

  return (
    <main className="screen">
      <div className="list-head">
        <h1>Entries</h1>
        <button onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      <div className="search-row">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search item, vendor, note, amount"
          aria-label="Search entries"
        />
        <button className={activeFilterCount ? 'on' : ''} onClick={() => setShowFilters(!showFilters)}>
          Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
        </button>
      </div>

      {showFilters && (
        <div className="card filters">
          <div className="grid2">
            <label className="field">
              <span>Type</span>
              <select value={type} onChange={(e) => setType(e.target.value)}>
                <option value="all">Expenses and income</option>
                <option value="expense">Expenses only</option>
                <option value="income">Income only</option>
              </select>
            </label>
            <label className="field">
              <span>Period</span>
              <select value={period} onChange={(e) => setPeriod(e.target.value)}>
                {Object.entries(PERIODS).map(([key, p]) => (
                  <option key={key} value={key}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            {FILTERS.map(([key, label]) => (
              <label className="field" key={key}>
                <span>{label}</span>
                <select value={filters[key] || ''} onChange={(e) => setFilters((f) => ({ ...f, [key]: e.target.value }))}>
                  <option value="">All</option>
                  {options[key].map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          {activeFilterCount > 0 && (
            <button
              className="link-plain"
              onClick={() => {
                setFilters({});
                setPeriod('all');
                setType('all');
              }}
            >
              Clear filters
            </button>
          )}
        </div>
      )}

      {error && (
        <p className="error">
          {error.message} {error.signIn && <button onClick={handleSignIn}>Sign in again</button>}
        </p>
      )}

      {entries && (
        <div className="totals">
          <div>
            <small className="muted">Spent</small>
            <strong className="out">{money.format(totals.expense)}</strong>
          </div>
          <div>
            <small className="muted">Received</small>
            <strong className="in">{money.format(totals.income)}</strong>
          </div>
          <div>
            <small className="muted">Entries</small>
            <strong>{shown.length}</strong>
          </div>
        </div>
      )}

      {!entries && !error && <p className="muted">Loading entries…</p>}
      {entries && shown.length === 0 && (
        <p className="muted">{live.length ? 'No entries match your search or filters.' : 'No entries yet. Add one from the Add tab.'}</p>
      )}

      {days.map((day) => {
        const spent = day.entries.filter((e) => e.type !== 'income').reduce((s, e) => s + num(e.amount), 0);
        return (
          <section key={day.date} className="day">
            <div className="day-head">
              <span>{formatDay(day.date)}</span>
              {spent > 0 && <span className="muted">{money.format(spent)} spent</span>}
            </div>
            {day.entries.map((e) => (
              <button
                key={e.id}
                className="entry-btn"
                onClick={() => {
                  if (e._new) {
                    setToast({ text: 'This entry is still waiting to sync. You can edit it once it has synced.' });
                    setTimeout(() => setToast(null), 4000);
                  } else setEditing(e);
                }}
              >
                <div className="entry-main">
                  <div>
                    {e.category}
                    {e.item ? ` · ${e.item}` : ''}
                  </div>
                  <small className="muted">
                    {[e.crop, e.plot, e.paid_by, e.vendor].filter(Boolean).join(' · ')}
                    {e.bill_link ? ' · Bill' : ''}
                    {e._pending && <span className="pending-tag">{e._error ? ' · Not synced' : ' · Waiting to sync'}</span>}
                  </small>
                </div>
                <span className={e.type === 'income' ? 'in' : 'out'}>
                  {e.type === 'income' ? '+ ' : '− '}
                  {money.format(num(e.amount))}
                </span>
              </button>
            ))}
          </section>
        );
      })}

      {toast && (
        <div className="toast" role="status">
          {toast.text}
          {toast.undo && (
            <button className="toast-action" onClick={handleUndo}>
              Undo
            </button>
          )}
        </div>
      )}
    </main>
  );
}

function EditEntry({ entry, lists, bookId, onCancel, onSaved, onDelete }) {
  const [form, setForm] = useState(() => ({
    date: String(entry.date || ''),
    type: entry.type === 'income' ? 'income' : 'expense',
    category: String(entry.category || ''),
    item: String(entry.item || ''),
    workers: String(entry.workers ?? ''),
    quantity: String(entry.quantity ?? ''),
    unit: String(entry.unit || ''),
    rate: String(entry.rate ?? ''),
    amount: String(entry.amount ?? ''),
    crop: String(entry.crop || ''),
    season: String(entry.season || ''),
    plot: String(entry.plot || ''),
    paid_by: String(entry.paid_by || ''),
    payment_mode: String(entry.payment_mode || ''),
    vendor: String(entry.vendor || ''),
    note: String(entry.note || ''),
  }));
  // The stored amount is kept until quantity, rate or workers change.
  const [amountEdited, setAmountEdited] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const categoryInfo = (lists.category || []).find((c) => c.value === form.category);
  const isLabour = (categoryInfo?.unit === LABOUR_UNIT || num(form.workers) > 0) && form.type === 'expense';
  const computed = round2((isLabour ? num(form.workers) : 1) * num(form.quantity) * num(form.rate));
  const amount = amountEdited ? form.amount : computed ? String(computed) : '';

  function set(key, value) {
    setForm((f) => ({ ...f, [key]: value }));
    setError(null);
  }
  function setCalc(key, value) {
    set(key, value);
    setAmountEdited(false);
  }

  async function save() {
    if (!form.date) return setError({ message: 'Choose a date' });
    if (!form.category.trim()) return setError({ message: 'Choose a category' });
    if (!(num(amount) > 0)) return setError({ message: 'Enter an amount' });
    setBusy('Saving…');
    try {
      const changes = {
        ...Object.fromEntries(Object.entries(form).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])),
        workers: isLabour && form.workers ? num(form.workers) : '',
        quantity: form.quantity ? num(form.quantity) : '',
        rate: form.rate ? num(form.rate) : '',
        amount: round2(num(amount)),
      };
      // Saved on this device first, then synced (straight away when online).
      await queueUpdate(bookId, stripLocal(entry), changes);

      const additions = [];
      for (const [list, key] of [['item', 'item'], ['unit', 'unit'], ['crop', 'crop'], ['season', 'season'], ['plot', 'plot'], ['person', 'paid_by'], ['payment_mode', 'payment_mode'], ['vendor', 'vendor']]) {
        const v = changes[key];
        if (v && !has(lists[list], v)) additions.push({ list, value: v, ...(list === 'item' ? { belongsTo: changes.category, unit: changes.unit } : {}) });
      }
      if (additions.length) await queueAdd(bookId, { entries: [], additions });
      syncNow(bookId);
      onSaved({ ...entry, ...changes, _pending: true });
    } catch (err) {
      setError({ message: err.message, signIn: err instanceof NeedsSignIn || err.status === 401 });
      setBusy('');
    }
  }

  async function remove() {
    setBusy('Deleting…');
    try {
      await onDelete(entry);
    } catch (err) {
      setError({ message: err.message, signIn: err instanceof NeedsSignIn || err.status === 401 });
      setBusy('');
    }
  }

  const categories = (lists.category || []).filter((c) => (c.belongsTo || 'expense') === form.type);
  const Field = ({ label, k, list, ...rest }) => (
    <label className="field">
      <span>{label}</span>
      <input list={list ? `edit-${list}` : undefined} value={form[k]} onChange={(e) => set(k, e.target.value)} {...rest} />
    </label>
  );

  return (
    <main className="screen">
      <div className="list-head">
        <button onClick={onCancel}>← Back</button>
        <h1 style={{ margin: 0 }}>Edit entry</h1>
        <span />
      </div>

      {['item', 'unit', 'crop', 'season', 'plot', 'person', 'payment_mode', 'vendor'].map((list) => (
        <datalist id={`edit-${list}`} key={list}>
          {(lists[list] || [])
            .filter((x) => list !== 'item' || !form.category || x.belongsTo === form.category)
            .map((x) => (
              <option key={x.value} value={x.value} />
            ))}
        </datalist>
      ))}

      <div className="stack">
        <div className="toggle" role="group" aria-label="Entry type">
          <button type="button" aria-pressed={form.type === 'expense'} className={form.type === 'expense' ? 'on expense' : ''} onClick={() => set('type', 'expense')}>
            {form.type === 'expense' && <span aria-hidden="true">✓ </span>}Expense
          </button>
          <button type="button" aria-pressed={form.type === 'income'} className={form.type === 'income' ? 'on income' : ''} onClick={() => set('type', 'income')}>
            {form.type === 'income' && <span aria-hidden="true">✓ </span>}Income
          </button>
        </div>

        <div className="grid2">
          <label className="field">
            <span>Date</span>
            <input type="date" value={form.date} onChange={(e) => set('date', e.target.value)} />
          </label>
          <label className="field">
            <span>Category</span>
            <select value={form.category} onChange={(e) => set('category', e.target.value)}>
              {!categories.some((c) => c.value === form.category) && <option value={form.category}>{form.category || 'Choose'}</option>}
              {categories.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.value}
                </option>
              ))}
            </select>
          </label>
        </div>

        {Field({ label: 'Item', k: 'item', list: 'item' })}

        <div className="grid3">
          {isLabour && (
            <label className="field">
              <span>Workers</span>
              <input inputMode="numeric" value={form.workers} onChange={(e) => setCalc('workers', e.target.value)} />
            </label>
          )}
          <label className="field">
            <span>{isLabour ? 'Days' : 'Quantity'}</span>
            <input inputMode="decimal" value={form.quantity} onChange={(e) => setCalc('quantity', e.target.value)} />
          </label>
          {!isLabour && (
            <label className="field">
              <span>Unit</span>
              <input list="edit-unit" value={form.unit} onChange={(e) => set('unit', e.target.value)} />
            </label>
          )}
          <label className="field">
            <span>{isLabour ? 'Wage / day' : 'Rate'}</span>
            <input inputMode="decimal" value={form.rate} onChange={(e) => setCalc('rate', e.target.value)} />
          </label>
        </div>

        <label className="field">
          <span>Amount (₹)</span>
          <input
            className="amount-input"
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              set('amount', e.target.value);
              setAmountEdited(true);
            }}
          />
        </label>

        <div className="grid2">
          {Field({ label: 'Crop', k: 'crop', list: 'crop' })}
          {Field({ label: 'Season', k: 'season', list: 'season' })}
          {Field({ label: 'Plot', k: 'plot', list: 'plot' })}
          {Field({ label: form.type === 'income' ? 'Received by' : 'Paid by', k: 'paid_by', list: 'person' })}
          {Field({ label: 'Payment mode', k: 'payment_mode', list: 'payment_mode' })}
          {Field({ label: form.type === 'income' ? 'Buyer' : 'Vendor', k: 'vendor', list: 'vendor' })}
        </div>
        {Field({ label: 'Note', k: 'note' })}

        {entry.bill_link && (
          <a className="bill-link" href={entry.bill_link} target="_blank" rel="noreferrer">
            Open the bill
          </a>
        )}
        <small className="muted">
          Added by {entry.entered_by || 'unknown'}
          {entry.entered_at ? ` on ${new Date(entry.entered_at).toLocaleString('en-IN')}` : ''}
        </small>

        <button className="primary wide" onClick={save} disabled={Boolean(busy)}>
          {busy || 'Save changes'}
        </button>

        {!confirmDelete ? (
          <button className="wide danger-outline" onClick={() => setConfirmDelete(true)} disabled={Boolean(busy)}>
            Delete entry
          </button>
        ) : (
          <div className="card stack">
            <strong>Delete this entry?</strong>
            <small className="muted">
              It's marked as deleted in the sheet (is_deleted = TRUE) and left out of totals. You can undo right after.
            </small>
            <div className="row">
              <button className="danger" onClick={remove} disabled={Boolean(busy)}>
                Delete
              </button>
              <button onClick={() => setConfirmDelete(false)}>Keep it</button>
            </div>
          </div>
        )}

        {error && (
          <p className="error">
            {error.message}{' '}
            {error.signIn && (
              <button
                onClick={async () => {
                  try {
                    await signIn();
                    setError(null);
                  } catch (e) {
                    setError({ message: e.message, signIn: true });
                  }
                }}
              >
                Sign in again
              </button>
            )}
          </p>
        )}
      </div>
    </main>
  );
}
