import { useEffect, useMemo, useState } from 'react';
import { NeedsSignIn, signIn } from './google.js';
import { addEntry, addListValues, newId, readLists, recentEntries } from './sheets.js';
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

export default function EntryForm({ book }) {
  const [lists, setLists] = useState(null);
  const [recent, setRecent] = useState([]);
  const [loadError, setLoadError] = useState('');

  const [type, setType] = useState('expense');
  const [category, setCategory] = useState('');
  const [item, setItem] = useState('');
  const [workers, setWorkers] = useState('');
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState('');
  const [rate, setRate] = useState('');
  const [amount, setAmount] = useState('');
  const [amountEdited, setAmountEdited] = useState(false);
  const [date, setDate] = useState(today);
  const [crop, setCrop] = useState('');
  const [season, setSeason] = useState('');
  const [plot, setPlot] = useState('');
  const [paidBy, setPaidBy] = useState('');
  const [paymentMode, setPaymentMode] = useState('Cash');
  const [vendor, setVendor] = useState('');
  const [note, setNote] = useState('');

  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [toast, setToast] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);

  async function load() {
    setLoadError('');
    try {
      const [l, r] = await Promise.all([readLists(book.id), recentEntries(book.id)]);
      setLists(l);
      setRecent(r);
      setCrop((c) => c || l.crop?.[0]?.value || '');
      setSeason((s) => s || l.season?.at(-1)?.value || '');
      setPlot((p) => p || l.plot?.[0]?.value || '');
      setPaidBy((p) => p || JSON.parse(localStorage.getItem('farmledger.user') || '{}').name || '');
    } catch (e) {
      setLoadError(e.message);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  const categories = useMemo(
    () => (lists?.category || []).filter((c) => (c.belongsTo || 'expense') === type),
    [lists, type],
  );
  const categoryInfo = categories.find((c) => c.value === category);
  const isLabour = (categoryInfo?.unit || unit) === LABOUR_UNIT && type === 'expense';
  const items = (lists?.item || []).filter((i) => !category || i.belongsTo === category);

  const computed = isLabour ? num(workers) * num(quantity) * num(rate) : num(quantity) * num(rate);
  useEffect(() => {
    if (!amountEdited) setAmount(computed ? String(round2(computed)) : '');
  }, [computed, amountEdited]);

  function chooseType(t) {
    setType(t);
    setCategory('');
    setItem('');
    setUnit('');
  }

  function chooseCategory(c) {
    setCategory(c.value);
    setItem('');
    setUnit(c.unit || '');
    setErrors((e) => ({ ...e, category: undefined }));
  }

  function chooseItem(value) {
    setItem(value);
    const match = (lists?.item || []).find((i) => i.value.toLowerCase() === value.trim().toLowerCase());
    if (match?.unit) setUnit(match.unit);
  }

  function validate() {
    const e = {};
    if (!date) e.date = 'Choose a date';
    if (!category) e.category = 'Choose a category';
    if (!(num(amount) > 0)) e.amount = 'Enter an amount, or quantity and rate';
    if (isLabour && quantity && !(num(workers) > 0)) e.workers = 'Enter the number of workers';
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function handleSave(ev) {
    ev.preventDefault();
    setSaveError(null);
    if (!validate()) return;

    const user = JSON.parse(localStorage.getItem('farmledger.user') || '{}');
    const now = new Date().toISOString();
    const entry = {
      id: newId(),
      date,
      type,
      crop: crop.trim(),
      season: season.trim(),
      plot: plot.trim(),
      category,
      item: item.trim(),
      workers: isLabour && workers ? num(workers) : '',
      quantity: quantity ? num(quantity) : '',
      unit: unit.trim(),
      rate: rate ? num(rate) : '',
      amount: round2(num(amount)),
      paid_by: paidBy.trim(),
      payment_mode: paymentMode.trim(),
      vendor: vendor.trim(),
      note: note.trim(),
      bill_link: '',
      entered_by: user.email || '',
      entered_at: now,
      updated_at: now,
      is_deleted: 'FALSE',
    };

    // Anything typed that isn't in the lists yet is remembered for next time.
    const additions = [];
    const remember = (list, value, extra = {}) => {
      if (value.trim() && !has(lists[list], value) && !additions.some((a) => a.list === list && a.value === value.trim()))
        additions.push({ list, value: value.trim(), ...extra });
    };
    remember('item', item, { belongsTo: category, unit: unit.trim() });
    remember('unit', unit);
    remember('crop', crop);
    remember('season', season);
    remember('plot', plot);
    remember('person', paidBy);
    remember('payment_mode', paymentMode);
    remember('vendor', vendor);

    setSaving(true);
    try {
      await addEntry(book.id, entry);
      if (additions.length) await addListValues(book.id, additions);
      setToast(
        `Saved ${money.format(entry.amount)} to the sheet` +
          (additions.length ? `. Added ${additions.map((a) => `"${a.value}"`).join(', ')} to your lists.` : ''),
      );
      setTimeout(() => setToast(''), 5000);
      setItem('');
      setWorkers('');
      setQuantity('');
      setRate('');
      setAmount('');
      setAmountEdited(false);
      setVendor('');
      setNote('');
      setErrors({});
      load();
    } catch (e) {
      setSaveError({ message: e.message, signIn: e instanceof NeedsSignIn || e.status === 401 });
    } finally {
      setSaving(false);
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
        <div className="toggle" role="radiogroup" aria-label="Entry type">
          <button type="button" className={type === 'expense' ? 'on expense' : ''} onClick={() => chooseType('expense')}>
            Expense
          </button>
          <button type="button" className={type === 'income' ? 'on income' : ''} onClick={() => chooseType('income')}>
            Income
          </button>
        </div>

        <div className="field">
          <span>Category</span>
          <div className="chips">
            {categories.map((c) => (
              <button
                type="button"
                key={c.value}
                className={`chip ${category === c.value ? 'on' : ''}`}
                onClick={() => chooseCategory(c)}
              >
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
              const fresh = await readLists(book.id);
              setLists(fresh);
              setAddingCategory(false);
              chooseCategory({ value: name, unit: defaultUnit });
            }}
          />
        )}

        <label className="field">
          <span>Item</span>
          <input
            list="items"
            value={item}
            onChange={(e) => chooseItem(e.target.value)}
            placeholder={category ? `e.g. ${items[0]?.value || 'type a new item'}` : 'Choose a category first'}
          />
          <datalist id="items">
            {items.map((i) => (
              <option key={i.value} value={i.value} />
            ))}
          </datalist>
        </label>

        {isLabour ? (
          <div className="grid3">
            <label className="field">
              <span>Workers</span>
              <input inputMode="numeric" value={workers} onChange={(e) => setWorkers(e.target.value)} placeholder="6" />
              {errors.workers && <small className="error">{errors.workers}</small>}
            </label>
            <label className="field">
              <span>Days</span>
              <input inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="2" />
            </label>
            <label className="field">
              <span>Wage / day</span>
              <input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="500" />
            </label>
          </div>
        ) : (
          <div className="grid3">
            <label className="field">
              <span>Quantity</span>
              <input inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="10" />
            </label>
            <label className="field">
              <span>Unit</span>
              <input list="units" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="packet" />
              <datalist id="units">
                {(lists.unit || []).map((u) => (
                  <option key={u.value} value={u.value} />
                ))}
              </datalist>
            </label>
            <label className="field">
              <span>Rate{unit ? ` / ${unit}` : ''}</span>
              <input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="450" />
            </label>
          </div>
        )}

        <label className="field amount">
          <span>Amount (₹)</span>
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setAmountEdited(e.target.value !== '');
              setErrors((x) => ({ ...x, amount: undefined }));
            }}
            placeholder="0"
          />
          <small className="muted">
            {computed && !amountEdited
              ? isLabour
                ? `${num(workers)} workers × ${num(quantity)} days × ₹${num(rate)}`
                : `${num(quantity)} ${unit} × ₹${num(rate)}`
              : 'Worked out from quantity × rate, or type the total'}
          </small>
          {errors.amount && <small className="error">{errors.amount}</small>}
        </label>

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

        <p className="fineprint">Bill photo upload comes in the next stage.</p>

        <button className="primary wide" disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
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
