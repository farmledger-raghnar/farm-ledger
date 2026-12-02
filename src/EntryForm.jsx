import { useEffect, useMemo, useRef, useState } from 'react';
import { NeedsSignIn, pickBillsFolder, signIn } from './google.js';
import { billFileName, prepareBill } from './drive.js';
import { addListValues, ensureSchema, newId, readEntries, readLists, setMetaValue } from './sheets.js';
import { cache, getOutbox, keys, markNeedsSignIn, pendingView, queueAdd, subscribe, syncNow } from './sync.js';
import { LABOUR_UNIT } from './template.js';

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });

function today() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

const num = (v) => {
  const n = parseFloat(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n) => Math.round(n * 100) / 100;
const has = (list, value) => (list || []).some((x) => x.value.toLowerCase() === value.trim().toLowerCase());
const savedUser = () => JSON.parse(localStorage.getItem('farmledger.user') || '{}');
const folderKey = (folderId) => `farmledger.folder.${folderId}`;

let rowKey = 0;
const emptyRow = (unit = '') => ({
  key: ++rowKey,
  item: '',
  workers: '',
  quantity: '',
  unit,
  rate: '',
  amount: '',
  amountEdited: false,
});

function rowAmount(row, isLabour) {
  if (row.amountEdited) return num(row.amount);
  return round2(isLabour ? num(row.workers) * num(row.quantity) * num(row.rate) : num(row.quantity) * num(row.rate));
}
const rowHasData = (r) => Boolean(r.item.trim() || r.workers || r.quantity || r.rate || r.amount);

export default function EntryForm({ book }) {
  const [meta, setMeta] = useState(null);
  const [lists, setLists] = useState(null);
  const [recent, setRecent] = useState([]);
  const [loadError, setLoadError] = useState('');

  const [type, setType] = useState('expense');
  const [category, setCategory] = useState('');
  const [rows, setRows] = useState(() => [emptyRow()]);
  const [date, setDate] = useState(today);
  const [crop, setCrop] = useState('');
  const [season, setSeason] = useState('');
  const [plot, setPlot] = useState('');
  const [paidBy, setPaidBy] = useState('');
  const [paymentMode, setPaymentMode] = useState('Cash');
  const [vendor, setVendor] = useState('');
  const [note, setNote] = useState('');

  // bill: a newly attached file. carriedBill: a bill already uploaded by the
  // previous save, reused when adding more items from the same bill.
  const [bill, setBill] = useState(null);
  const [carriedBill, setCarriedBill] = useState(null);
  const [billBusy, setBillBusy] = useState('');
  const [billError, setBillError] = useState('');

  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState('');
  const [saveError, setSaveError] = useState(null);
  const [toast, setToast] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);
  const cameraInput = useRef(null);
  const fileInput = useRef(null);

  // Reads from Google when possible and keeps a copy on the device; with no
  // internet (or an expired sign-in) the last copy is used instead.
  async function load() {
    setLoadError('');
    let m, l, entries;
    try {
      m = await ensureSchema(book.id);
      [l, entries] = await Promise.all([readLists(book.id), readEntries(book.id)]);
      await Promise.all([
        cache.set(keys.meta(book.id), m),
        cache.set(keys.lists(book.id), l),
        cache.set(keys.entries(book.id), entries),
      ]);
    } catch (e) {
      if (e instanceof NeedsSignIn || e.status === 401) markNeedsSignIn();
      [m, l, entries] = await Promise.all([
        cache.get(keys.meta(book.id)),
        cache.get(keys.lists(book.id)),
        cache.get(keys.entries(book.id)),
      ]);
      if (!l) {
        setLoadError(
          e.offline
            ? "You're offline and this device has no saved copy of your lists yet. Open the app once with internet."
            : e.message,
        );
        return;
      }
    }

    // Show what's still waiting to sync: new list values and new entries.
    const ops = await getOutbox(book.id);
    l = structuredClone(l);
    for (const op of ops) {
      for (const a of op.additions || []) {
        if (!has(l[a.list], a.value)) (l[a.list] ||= []).push({ value: a.value, belongsTo: a.belongsTo || '', unit: a.unit || '' });
      }
    }
    const pending = pendingView(ops).added.reverse();
    const synced = (entries || [])
      .filter((r) => r.id && String(r.is_deleted).toUpperCase() !== 'TRUE')
      .slice(-5)
      .reverse();

    setMeta(m || {});
    setLists(l);
    setRecent([...pending, ...synced].slice(0, 5));
    setCrop((c) => c || l.crop?.[0]?.value || '');
    setSeason((s) => s || l.season?.at(-1)?.value || '');
    setPlot((p) => p || l.plot?.[0]?.value || '');
    setPaidBy((p) => p || savedUser().name || '');
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  // Reload after each sync, so entries from a friend and synced changes show up.
  const lastSyncCount = useRef(null);
  useEffect(
    () =>
      subscribe((s) => {
        if (lastSyncCount.current !== null && s.syncCount !== lastSyncCount.current) load();
        lastSyncCount.current = s.syncCount;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [book.id],
  );

  const categories = useMemo(
    () => (lists?.category || []).filter((c) => (c.belongsTo || 'expense') === type),
    [lists, type],
  );
  const categoryInfo = categories.find((c) => c.value === category);
  const isLabour = categoryInfo?.unit === LABOUR_UNIT && type === 'expense';
  const items = (lists?.item || []).filter((i) => !category || i.belongsTo === category);
  const total = round2(rows.reduce((sum, r) => sum + rowAmount(r, isLabour), 0));
  const hasBill = Boolean(bill || carriedBill);

  function updateRow(key, changes) {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...changes } : r)));
    setErrors((e) => ({ ...e, rows: undefined, [`row${key}`]: undefined }));
  }

  function chooseItem(key, value) {
    const match = (lists?.item || []).find((i) => i.value.toLowerCase() === value.trim().toLowerCase());
    updateRow(key, match?.unit ? { item: value, unit: match.unit } : { item: value });
  }

  function chooseType(t) {
    setType(t);
    setCategory('');
    setRows((rs) => rs.map((r) => (r.item ? r : { ...r, unit: '' })));
  }

  function chooseCategory(c) {
    setCategory(c.value);
    setRows((rs) => rs.map((r) => (r.item ? r : { ...r, unit: c.unit || '' })));
    setErrors((e) => ({ ...e, category: undefined }));
    setSaveError(null);
  }

  // ---- Bills ----------------------------------------------------------------

  async function ensureBillsFolder() {
    const known = meta?.bills_folder_id;
    if (known && localStorage.getItem(folderKey(known))) return known;
    if (!navigator.onLine) {
      throw new Error(
        "You're offline. The bills folder has to be chosen once with internet; after that, bills can be attached offline.",
      );
    }
    setBillBusy(known ? 'Confirm the bills folder in the Google window…' : 'Choose the bills folder in the Google window…');
    const picked = await pickBillsFolder(known);
    if (!picked) throw new Error('No folder was chosen, so the bill was not attached.');
    if (picked.id !== known) {
      await setMetaValue(book.id, 'bills_folder_id', picked.id);
      await setMetaValue(book.id, 'bills_folder_name', picked.name);
      setMeta((m) => ({ ...m, bills_folder_id: picked.id, bills_folder_name: picked.name }));
    }
    localStorage.setItem(folderKey(picked.id), '1');
    return picked.id;
  }

  async function handleFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBillError('');
    try {
      setBillBusy('Preparing the bill…');
      const prepared = await prepareBill(file);
      const folderId = await ensureBillsFolder();
      if (bill?.preview) URL.revokeObjectURL(bill.preview);
      setBill({
        prepared,
        folderId,
        name: file.name,
        sizeKb: Math.round(prepared.blob.size / 1024),
        preview: prepared.type.startsWith('image/') ? URL.createObjectURL(prepared.blob) : null,
      });
      setCarriedBill(null);
    } catch (err) {
      setBillError(err.message);
    } finally {
      setBillBusy('');
    }
  }

  function removeBill() {
    if (bill?.preview) URL.revokeObjectURL(bill.preview);
    setBill(null);
    setCarriedBill(null);
    setBillError('');
  }

  // ---- Saving ---------------------------------------------------------------

  function validate() {
    const e = {};
    if (!date) e.date = 'Choose a date';
    if (!category) e.category = 'Choose a category';
    const filled = rows.filter(rowHasData);
    if (filled.length === 0) e.rows = 'Enter an amount, or quantity and rate';
    for (const r of filled) {
      if (!(rowAmount(r, isLabour) > 0)) e[`row${r.key}`] = 'Enter an amount, or quantity and rate';
      else if (isLabour && r.quantity && !(num(r.workers) > 0)) e[`row${r.key}`] = 'Enter the number of workers';
    }
    setErrors(e);
    const messages = [...new Set(Object.values(e))];
    if (messages.length) {
      setSaveError({ message: `Not saved yet: ${messages.join('. ')}.` });
      // Bring the first problem into view; it may be far above the Save button.
      setTimeout(() => {
        document.querySelector('form .field .error, form .items .error')?.closest('.field, .item-row, .items')
          ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 0);
    }
    return messages.length === 0;
  }

  async function handleSave(ev, { moreFromBill = false } = {}) {
    ev?.preventDefault();
    setSaveError(null);
    if (!validate()) return;

    const user = savedUser();
    const now = new Date().toISOString();
    const filled = rows.filter(rowHasData);

    setSaving('Saving…');
    try {
      // 1. Items from one bill share a bill_id. A new bill gets a new one; "more
      //    from this bill" reuses the previous one, and sync fills in its link.
      const billId = bill ? newId() : carriedBill?.billId || (filled.length > 1 ? newId() : '');

      // 2. One row per item.
      const entries = filled.map((r) => ({
        id: newId(),
        date,
        type,
        crop: crop.trim(),
        season: season.trim(),
        plot: plot.trim(),
        category,
        item: r.item.trim(),
        workers: isLabour && r.workers ? num(r.workers) : '',
        quantity: r.quantity ? num(r.quantity) : '',
        unit: r.unit.trim(),
        rate: r.rate ? num(r.rate) : '',
        amount: rowAmount(r, isLabour),
        paid_by: paidBy.trim(),
        payment_mode: paymentMode.trim(),
        vendor: vendor.trim(),
        note: note.trim(),
        bill_link: '',
        entered_by: user.email || '',
        entered_at: now,
        updated_at: now,
        is_deleted: 'FALSE',
        bill_id: billId,
      }));

      // 3. Remember anything new for next time.
      const additions = [];
      const remember = (list, value, extra = {}) => {
        const v = value.trim();
        if (v && !has(lists[list], v) && !additions.some((a) => a.list === list && a.value.toLowerCase() === v.toLowerCase()))
          additions.push({ list, value: v, ...extra });
      };
      for (const r of filled) {
        remember('item', r.item, { belongsTo: category, unit: r.unit.trim() });
        remember('unit', r.unit);
      }
      remember('crop', crop);
      remember('season', season);
      remember('plot', plot);
      remember('person', paidBy);
      remember('payment_mode', paymentMode);
      remember('vendor', vendor);

      // 4. Keep it on this device first, then try to send it to Google.
      await queueAdd(book.id, {
        entries,
        additions,
        bill: bill
          ? {
              blob: bill.prepared.blob,
              ext: bill.prepared.ext,
              type: bill.prepared.type,
              name: billFileName({ date, category, vendor: vendor.trim() }),
              description: `Farm Ledger bill: ${category}${vendor ? `, ${vendor}` : ''}, ${date}`,
              folderId: bill.folderId,
              billId,
            }
          : null,
        billRef: !bill && carriedBill ? carriedBill.billId : null,
      });
      setSaving(bill ? 'Uploading the bill…' : 'Saving to the sheet…');
      const s = await syncNow(book.id);
      const stillWaiting = (await getOutbox(book.id)).find(
        (o) => o.kind === 'add' && o.entries.some((e) => e.id === entries[0].id),
      );

      const totalSaved = entries.reduce((sum, x) => sum + x.amount, 0);
      const what = `${entries.length > 1 ? `${entries.length} items, ` : ''}${money.format(totalSaved)}${bill ? ' with the bill' : ''}`;
      setToast(
        !stillWaiting
          ? `Saved ${what} to the sheet` +
              (additions.length ? `. Added ${additions.map((a) => `"${a.value}"`).join(', ')} to your lists.` : '.')
          : stillWaiting.error
            ? `Saved ${what} on this phone, but it couldn't sync: ${stillWaiting.error.message}`
            : s.needsSignIn
              ? `Saved ${what} on this phone. Sign in at the top to sync it.`
              : `Saved ${what} on this phone. It will sync when you're back online.`,
      );
      setTimeout(() => setToast(''), 6000);

      // 5. Reset. "More from this bill" keeps the bill, date and vendor.
      if (bill?.preview) URL.revokeObjectURL(bill.preview);
      setBill(null);
      setCarriedBill(moreFromBill && billId && (bill || carriedBill) ? { billId } : null);
      setRows([emptyRow(moreFromBill ? '' : categoryInfo?.unit || '')]);
      if (moreFromBill) setCategory('');
      else setVendor('');
      setNote('');
      setErrors({});
      load();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      setSaveError({ message: `Couldn't save on this device: ${e.message}` });
    } finally {
      setSaving('');
    }
  }

  async function handleSignInAgain() {
    try {
      await signIn();
      setSaveError(null);
      setLoadError('');
      if (!lists) load();
    } catch (e) {
      setSaveError({ message: e.message, signIn: true });
    }
  }

  if (loadError) {
    return (
      <main className="screen">
        <p className="error">{loadError}</p>
        <div className="row">
          <button onClick={load}>Try again</button>
          <button onClick={handleSignInAgain}>Sign in again</button>
        </div>
      </main>
    );
  }
  if (!lists) return <main className="screen"><p className="muted">Loading your lists…</p></main>;

  return (
    <main className="screen">
      <form onSubmit={handleSave} className="stack" noValidate>
        <h1 className="screen-title">New entry</h1>
        <div className="toggle" role="group" aria-label="Entry type">
          <button type="button" aria-pressed={type === 'expense'} className={type === 'expense' ? 'on expense' : ''} onClick={() => chooseType('expense')}>
            {type === 'expense' && <span aria-hidden="true">✓ </span>}Expense
          </button>
          <button type="button" aria-pressed={type === 'income'} className={type === 'income' ? 'on income' : ''} onClick={() => chooseType('income')}>
            {type === 'income' && <span aria-hidden="true">✓ </span>}Income
          </button>
        </div>

        {carriedBill && (
          <div className="carried">
            Adding more items from the same bill. <button type="button" onClick={removeBill}>Start a new bill</button>
          </div>
        )}

        <div className="field">
          <span>Category</span>
          <div className="chips">
            {categories.map((c) => (
              <button
                type="button"
                key={c.value}
                className={`chip ${category === c.value ? 'on' : ''}`}
                aria-pressed={category === c.value}
                onClick={() => chooseCategory(c)}
              >
                {category === c.value && <span className="tick" aria-hidden="true">✓</span>}
                {c.value}
              </button>
            ))}
            <button type="button" className="chip add" onClick={() => setAddingCategory(true)}>
              + Add new
            </button>
          </div>
          {errors.category && <small className="error">{errors.category}</small>}
        </div>

        {addingCategory && (
          <AddCategory
            type={type}
            units={lists.unit || []}
            existing={lists.category || []}
            onCancel={() => setAddingCategory(false)}
            onAdd={async (name, defaultUnit) => {
              await addListValues(book.id, [{ list: 'category', value: name, belongsTo: type, unit: defaultUnit }]);
              if (defaultUnit && !has(lists.unit, defaultUnit))
                await addListValues(book.id, [{ list: 'unit', value: defaultUnit }]);
              setLists(await readLists(book.id));
              setAddingCategory(false);
              chooseCategory({ value: name, unit: defaultUnit });
            }}
          />
        )}

        <datalist id="items">
          {items.map((i) => (
            <option key={i.value} value={i.value} />
          ))}
        </datalist>
        <datalist id="units">
          {(lists.unit || []).map((u) => (
            <option key={u.value} value={u.value} />
          ))}
        </datalist>

        <div className="items">
          {rows.map((r, index) => (
            <ItemRow
              key={r.key}
              row={r}
              index={index}
              count={rows.length}
              isLabour={isLabour}
              category={category}
              exampleItem={items[0]?.value}
              error={errors[`row${r.key}`]}
              onChange={(changes) => updateRow(r.key, changes)}
              onItem={(value) => chooseItem(r.key, value)}
              onRemove={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
            />
          ))}
          <button type="button" className="add-row" onClick={() => setRows((rs) => [...rs, emptyRow(categoryInfo?.unit || '')])}>
            + Add another item from this bill
          </button>
          {errors.rows && <small className="error">{errors.rows}</small>}
        </div>

        <div className="total">
          <span>{rows.length > 1 ? 'Bill total' : 'Total'}</span>
          <strong>{money.format(total)}</strong>
        </div>

        <div className="grid2">
          <label className="field">
            <span>Date</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            {errors.date && <small className="error">{errors.date}</small>}
          </label>
          <ListInput label="Plot" list="plot" lists={lists} value={plot} onChange={setPlot} />
        </div>

        <div className="grid2">
          <ListInput label="Crop" list="crop" lists={lists} value={crop} onChange={setCrop} />
          <ListInput label="Season" list="season" lists={lists} value={season} onChange={setSeason} />
        </div>

        <div className="grid2">
          <ListInput
            label={type === 'income' ? 'Received by' : 'Paid by'}
            list="person"
            lists={lists}
            value={paidBy}
            onChange={setPaidBy}
          />
          <ListInput label="Payment mode" list="payment_mode" lists={lists} value={paymentMode} onChange={setPaymentMode} />
        </div>

        <ListInput
          label={type === 'income' ? 'Buyer' : 'Vendor or worker'}
          list="vendor"
          lists={lists}
          value={vendor}
          onChange={setVendor}
          placeholder={type === 'income' ? 'Who bought it' : 'Shop, tractor owner, team'}
        />

        <label className="field">
          <span>Note</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
        </label>

        <div className="field">
          <span>Bill or invoice</span>
          {bill ? (
            <div className="bill attached">
              {bill.preview ? <img src={bill.preview} alt="Bill preview" /> : <div className="pdf">PDF</div>}
              <div className="bill-info">
                <div>{bill.name}</div>
                <small className="muted">
                  {bill.sizeKb} KB · uploads to {meta?.bills_folder_name || 'your bills folder'} when you save
                </small>
              </div>
              <button type="button" onClick={removeBill} aria-label="Remove bill">
                Remove
              </button>
            </div>
          ) : carriedBill ? (
            <div className="bill attached">
              <div className="pdf">Bill</div>
              <div className="bill-info">
                <div>Same bill as the last save</div>
                <small className="muted">These items will link to it too.</small>
              </div>
            </div>
          ) : (
            <div className="row">
              <button type="button" onClick={() => cameraInput.current.click()} disabled={Boolean(billBusy)}>
                Take photo
              </button>
              <button type="button" onClick={() => fileInput.current.click()} disabled={Boolean(billBusy)}>
                Choose photo or PDF
              </button>
            </div>
          )}
          <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={handleFile} />
          <input ref={fileInput} type="file" accept="image/*,application/pdf" hidden onChange={handleFile} />
          {billBusy && <small className="status">{billBusy}</small>}
          {billError && <small className="error">{billError}</small>}
        </div>

        <button className="primary wide" disabled={Boolean(saving)}>
          {saving || 'Save'}
        </button>
        {hasBill && !saving && (
          <button type="button" className="wide" onClick={(e) => handleSave(e, { moreFromBill: true })}>
            Save, then add another category from this bill
          </button>
        )}
        {saveError && (
          <div className="error">
            {saveError.message}{' '}
            {saveError.signIn && (
              <button type="button" onClick={handleSignInAgain}>
                Sign in again
              </button>
            )}
          </div>
        )}
      </form>

      {toast && <div className="toast" role="status">{toast}</div>}

      <section className="recent">
        <h2>Recent entries</h2>
        {recent.length === 0 && <p className="muted">Nothing yet. Your first entry will show here.</p>}
        {recent.map((r) => (
          <div className="entry" key={r.id}>
            <div>
              <div>
                {r.category}
                {r.item ? ` · ${r.item}` : ''}
              </div>
              <small className="muted">
                {r.date} · {r.crop || 'No crop'} · {r.paid_by || '—'}
                {r._pending && <span className="pending-tag">{r._error ? ' · Not synced' : ' · Waiting to sync'}</span>}
                {r.bill_link && (
                  <>
                    {' · '}
                    <a href={r.bill_link} target="_blank" rel="noreferrer">
                      Bill
                    </a>
                  </>
                )}
              </small>
            </div>
            <span className={r.type === 'income' ? 'in' : 'out'}>
              {r.type === 'income' ? '+ ' : '− '}
              {money.format(Number(r.amount) || 0)}
            </span>
          </div>
        ))}
      </section>
    </main>
  );
}

function ItemRow({ row, index, count, isLabour, category, exampleItem, error, onChange, onItem, onRemove }) {
  const computed = rowAmount({ ...row, amountEdited: false }, isLabour);
  const amountValue = row.amountEdited ? row.amount : computed ? String(computed) : '';
  return (
    <div className="item-row">
      <div className="item-head">
        <span>{count > 1 ? `Item ${index + 1}` : 'Item'}</span>
        {count > 1 && (
          <button type="button" className="link" onClick={onRemove}>
            Remove
          </button>
        )}
      </div>
      <input
        list="items"
        value={row.item}
        onChange={(e) => onItem(e.target.value)}
        placeholder={category ? `e.g. ${exampleItem || 'type a new item'}` : 'Choose a category first'}
        aria-label="Item"
      />
      {isLabour ? (
        <div className="grid3">
          <label className="field">
            <span>Workers</span>
            <input inputMode="numeric" value={row.workers} onChange={(e) => onChange({ workers: e.target.value })} placeholder="6" />
          </label>
          <label className="field">
            <span>Days</span>
            <input inputMode="decimal" value={row.quantity} onChange={(e) => onChange({ quantity: e.target.value })} placeholder="2" />
          </label>
          <label className="field">
            <span>Wage / day</span>
            <input inputMode="decimal" value={row.rate} onChange={(e) => onChange({ rate: e.target.value })} placeholder="500" />
          </label>
        </div>
      ) : (
        <div className="grid3">
          <label className="field">
            <span>Quantity</span>
            <input inputMode="decimal" value={row.quantity} onChange={(e) => onChange({ quantity: e.target.value })} placeholder="10" />
          </label>
          <label className="field">
            <span>Unit</span>
            <input list="units" value={row.unit} onChange={(e) => onChange({ unit: e.target.value })} placeholder="packet" />
          </label>
          <label className="field">
            <span>Rate{row.unit ? ` / ${row.unit}` : ''}</span>
            <input inputMode="decimal" value={row.rate} onChange={(e) => onChange({ rate: e.target.value })} placeholder="450" />
          </label>
        </div>
      )}
      <label className="field">
        <span>Amount (₹)</span>
        <input
          className="amount-input"
          inputMode="decimal"
          value={amountValue}
          onChange={(e) => onChange({ amount: e.target.value, amountEdited: e.target.value !== '' })}
          placeholder="0"
        />
        <small className="muted">
          {computed && !row.amountEdited
            ? isLabour
              ? `${num(row.workers)} workers × ${num(row.quantity)} days × ₹${num(row.rate)}`
              : `${num(row.quantity)} ${row.unit} × ₹${num(row.rate)}`
            : 'Worked out from quantity × rate, or type the amount'}
        </small>
      </label>
      {error && <small className="error">{error}</small>}
    </div>
  );
}

function ListInput({ label, list, lists, value, onChange, placeholder }) {
  const id = `list-${list}`;
  return (
    <label className="field">
      <span>{label}</span>
      <input list={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      <datalist id={id}>
        {(lists[list] || []).map((x) => (
          <option key={x.value} value={x.value} />
        ))}
      </datalist>
    </label>
  );
}

function AddCategory({ type, units, existing, onAdd, onCancel }) {
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!name.trim()) return setError('Enter a name');
    if (has(existing, name)) return setError('That category already exists');
    setBusy(true);
    try {
      await onAdd(name.trim(), unit.trim());
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <div className="card stack">
      <strong>New {type} category</strong>
      <label className="field">
        <span>Name</span>
        <input autoFocus value={name} onChange={(e) => { setName(e.target.value); setError(''); }} placeholder="Mulching" />
      </label>
      <label className="field">
        <span>Default unit (use "day" for work paid per worker per day)</span>
        <input list="units-new" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="roll" />
        <datalist id="units-new">
          {units.map((u) => (
            <option key={u.value} value={u.value} />
          ))}
        </datalist>
      </label>
      {error && <small className="error">{error}</small>}
      <div className="row">
        <button type="button" className="primary" onClick={submit} disabled={busy}>
          {busy ? 'Adding…' : 'Add category'}
        </button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
      <small className="muted">Saved to the sheet's Lists tab, so everyone using this sheet sees it.</small>
    </div>
  );
}
