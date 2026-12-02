import { useEffect, useMemo, useRef, useState } from 'react';
import { analyse, choices, loadBookData, num } from './analytics.js';
import { subscribe } from './sync.js';

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const kg = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
const pct = (x) => `${Math.round(x * 100)}%`;

function monthLabel(key) {
  const d = new Date(`${key}-01T00:00:00`);
  return Number.isNaN(d.getTime()) ? key : d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
}
function dayLabel(iso) {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}
const dayNumber = (iso) => new Date(`${iso}T00:00:00`).getTime() / 864e5;

export default function AnalyticsView({ book, active }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [crop, setCrop] = useState('');
  const [season, setSeason] = useState('');

  async function load() {
    setLoading(true);
    setData(await loadBookData(book.id));
    setLoading(false);
  }

  useEffect(() => {
    if (active) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, book.id]);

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

  const all = data?.entries || [];
  const crops = useMemo(() => choices(all, 'crop'), [all]);
  const seasons = useMemo(() => choices(all, 'season'), [all]);

  // With a single crop or season there's nothing to choose, so it's picked.
  const cropValue = crop || (crops.length === 1 ? crops[0] : '');
  const seasonValue = season || (seasons.length === 1 ? seasons[0] : '');

  // Expected price and harvest are remembered per crop and season on this device.
  const planKey = `farmledger.plan.${book.id}.${cropValue}.${seasonValue}`;
  const [plan, setPlan] = useState({ price: '', harvestKg: '' });
  useEffect(() => {
    try {
      setPlan(JSON.parse(localStorage.getItem(planKey)) || { price: '', harvestKg: '' });
    } catch {
      setPlan({ price: '', harvestKg: '' });
    }
  }, [planKey]);
  function setPlanValue(key, value) {
    const next = { ...plan, [key]: value };
    setPlan(next);
    localStorage.setItem(planKey, JSON.stringify(next));
  }

  const shown = useMemo(
    () =>
      all.filter(
        (e) =>
          (!cropValue || String(e.crop).trim() === cropValue) && (!seasonValue || String(e.season).trim() === seasonValue),
      ),
    [all, cropValue, seasonValue],
  );
  const people = useMemo(() => (data?.lists?.person || []).map((p) => p.value), [data]);
  const a = useMemo(
    () => analyse(shown, { people, price: plan.price, harvestKg: plan.harvestKg }),
    [shown, people, plan],
  );

  return (
    <main className="screen analytics">
      <div className="list-head">
        <h1>Analytics</h1>
        <button onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {(crops.length > 1 || seasons.length > 1) && (
        <div className="grid2">
          <label className="field">
            <span>Crop</span>
            <select value={crop} onChange={(e) => setCrop(e.target.value)}>
              <option value="">All crops</option>
              {crops.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Season</span>
            <select value={season} onChange={(e) => setSeason(e.target.value)}>
              <option value="">All seasons</option>
              {seasons.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {data?.error && <p className="error">{data.error}</p>}
      {!data && <p className="muted">Loading…</p>}
      {data && !shown.length && <p className="muted">No entries yet. Add some from the Add tab and they'll be summed up here.</p>}

      {data && shown.length > 0 && (
        <>
          <Overview a={a} label={[cropValue, seasonValue].filter(Boolean).join(' · ') || 'All entries'} />
          <Categories a={a} />
          <Months a={a} />
          <Timeline a={a} />
          <Split split={a.split} />
          <BreakEven a={a} crop={cropValue} multipleCrops={!cropValue && crops.length > 1} plan={plan} setPlanValue={setPlanValue} />
        </>
      )}
    </main>
  );
}

function Overview({ a, label }) {
  const profit = a.profit >= 0;
  return (
    <section className="card a-card">
      <h2>{label}</h2>
      <div className="totals">
        <div>
          <small className="muted">Spent</small>
          <strong className="out">{money.format(a.spent)}</strong>
        </div>
        <div>
          <small className="muted">Earned</small>
          <strong className="in">{money.format(a.earned)}</strong>
        </div>
        <div>
          <small className="muted">{profit ? 'Profit' : 'Loss so far'}</small>
          <strong className={profit ? 'in' : 'out'}>{money.format(Math.abs(a.profit))}</strong>
        </div>
      </div>
      <small className="muted">
        {a.count} entries
        {a.firstDate ? ` · ${dayLabel(a.firstDate)} to ${dayLabel(a.lastDate)}` : ''}
      </small>
    </section>
  );
}

function Categories({ a }) {
  if (!a.categories.length) return null;
  const max = a.categories[0].total || 1;
  return (
    <section className="card a-card">
      <h2>Where the money went</h2>
      <ul className="hbars">
        {a.categories.map((c) => (
          <li key={c.category} title={`${c.category}: ${money.format(c.total)} (${pct(c.share)} of spending)`}>
            <div className="hbar-label">
              <span>{c.category}</span>
              <span>
                {money.format(c.total)} <small className="muted">{pct(c.share)}</small>
              </span>
            </div>
            <div className="hbar-track">
              <div className="hbar out-fill" style={{ width: `${Math.max(2, (c.total / max) * 100)}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Months({ a }) {
  if (a.months.length < 1) return null;
  const max = Math.max(1, ...a.months.flatMap((m) => [m.spent, m.earned]));
  const anyIncome = a.months.some((m) => m.earned > 0);
  return (
    <section className="card a-card">
      <h2>Month by month</h2>
      {anyIncome && (
        <div className="legend">
          <span><i className="out-fill" /> Spent</span>
          <span><i className="in-fill" /> Earned</span>
        </div>
      )}
      <div className="vbars" role="list">
        {a.months.map((m) => (
          <div
            key={m.month}
            className="vbar-group"
            role="listitem"
            title={`${monthLabel(m.month)}: spent ${money.format(m.spent)}${m.earned ? `, earned ${money.format(m.earned)}` : ''}`}
          >
            <small className="vbar-value">{m.spent ? money.format(m.spent) : ''}</small>
            <div className="vbar-pair">
              <div className="vbar out-fill" style={{ height: `${(m.spent / max) * 100}%` }} />
              {anyIncome && <div className="vbar in-fill" style={{ height: `${(m.earned / max) * 100}%` }} />}
            </div>
            <small className="muted">{monthLabel(m.month)}</small>
          </div>
        ))}
      </div>
    </section>
  );
}

function Timeline({ a }) {
  const rows = a.timeline.filter((s) => s.first);
  if (!rows.length) return null;
  const start = dayNumber(a.firstDate);
  const span = Math.max(1, dayNumber(a.lastDate) - start + 1);
  return (
    <section className="card a-card">
      <h2>Crop stages</h2>
      <p className="muted small">Each work type, from the first to the last day money was spent on it.</p>
      <ul className="stages">
        {rows.map((s) => {
          const left = ((dayNumber(s.first) - start) / span) * 100;
          const width = Math.max(3, ((dayNumber(s.last) - dayNumber(s.first) + 1) / span) * 100);
          return (
            <li key={s.category}>
              <div className="hbar-label">
                <span>{s.category}</span>
                <span>{money.format(s.total)}</span>
              </div>
              <div className="hbar-track">
                <div className="stage-bar" style={{ left: `${Math.min(left, 97)}%`, width: `${Math.min(width, 100 - Math.min(left, 97))}%` }} />
              </div>
              <small className="muted">
                {dayLabel(s.first)}
                {s.last !== s.first ? ` – ${dayLabel(s.last)}` : ''} · {s.count} {s.count === 1 ? 'entry' : 'entries'}
              </small>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Split({ split }) {
  if (split.people.length < 2) {
    return (
      <section className="card a-card">
        <h2>Partner split</h2>
        <p className="muted small">
          Shows who owes whom once two people appear in "Paid by". Add your partner's name in "Paid by" on an entry.
        </p>
      </section>
    );
  }
  return (
    <section className="card a-card">
      <h2>Partner split</h2>
      <p className="muted small">Costs and income shared equally between {split.people.length} people.</p>
      <table className="split">
        <thead>
          <tr>
            <th>Person</th>
            <th>Paid</th>
            <th>Received</th>
            <th>Balance</th>
          </tr>
        </thead>
        <tbody>
          {split.people.map((p) => (
            <tr key={p.name}>
              <td>{p.name}</td>
              <td>{money.format(p.paid)}</td>
              <td>{money.format(p.received)}</td>
              <td className={p.balance > 0.5 ? 'in' : p.balance < -0.5 ? 'out' : ''}>
                {p.balance > 0.5 ? '+' : p.balance < -0.5 ? '−' : ''}
                {money.format(Math.abs(p.balance))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="settle">
        {split.payments.length ? (
          split.payments.map((p) => (
            <div key={`${p.from}-${p.to}`}>
              <strong>{p.from}</strong> pays <strong>{p.to}</strong> {money.format(p.amount)}
            </div>
          ))
        ) : (
          <div>All square. Nobody owes anything.</div>
        )}
      </div>
      {split.unassigned > 0 && (
        <p className="muted small">{money.format(split.unassigned)} of spending has no "Paid by" name and is left out of this split.</p>
      )}
    </section>
  );
}

function BreakEven({ a, crop, multipleCrops, plan, setPlanValue }) {
  const b = a.breakEven;
  if (multipleCrops) {
    return (
      <section className="card a-card">
        <h2>Break-even</h2>
        <p className="muted small">Choose one crop at the top to see its break-even.</p>
      </section>
    );
  }
  return (
    <section className="card a-card">
      <h2>Break-even{crop ? ` · ${crop}` : ''}</h2>
      <div className="grid2">
        <label className="field">
          <span>Expected price (₹ per kg)</span>
          <input
            inputMode="decimal"
            value={plan.price}
            placeholder={b.avgPrice ? `Sold at ${b.avgPrice.toFixed(1)} so far` : 'e.g. 25'}
            onChange={(e) => setPlanValue('price', e.target.value)}
          />
        </label>
        <label className="field">
          <span>Expected harvest (kg)</span>
          <input
            inputMode="decimal"
            value={plan.harvestKg}
            placeholder="Optional"
            onChange={(e) => setPlanValue('harvestKg', e.target.value)}
          />
        </label>
      </div>
      <dl className="be">
        <div>
          <dt>Costs to recover</dt>
          <dd>{money.format(b.toCover)}</dd>
        </div>
        {b.otherIncome > 0 && (
          <div>
            <dt>Other income already counted</dt>
            <dd>{money.format(b.otherIncome)}</dd>
          </div>
        )}
        <div>
          <dt>Sold so far</dt>
          <dd>
            {kg.format(b.soldKg)} kg{b.salesAmount ? ` · ${money.format(b.salesAmount)}` : ''}
          </dd>
        </div>
        {b.kgNeeded != null && (
          <>
            <div>
              <dt>Break-even at ₹{kg.format(num(plan.price))}/kg</dt>
              <dd>{kg.format(b.kgNeeded)} kg in total</dd>
            </div>
            <div className="be-main">
              <dt>Still to sell</dt>
              <dd>{b.kgStillToSell > 0 ? `${kg.format(b.kgStillToSell)} kg` : 'Nothing. Costs are covered.'}</dd>
            </div>
          </>
        )}
        {b.projectedProfit != null && (
          <div className="be-main">
            <dt>If you sell {kg.format(num(plan.harvestKg))} kg in all</dt>
            <dd className={b.projectedProfit >= 0 ? 'in' : 'out'}>
              {b.projectedProfit >= 0 ? 'Profit ' : 'Loss '}
              {money.format(Math.abs(b.projectedProfit))}
            </dd>
          </div>
        )}
      </dl>
      {b.kgNeeded == null && <p className="muted small">Enter the price you expect per kg to see how much you need to sell.</p>}
      <p className="muted small">Crop sales count when they're income entries with the unit "kg".</p>
    </section>
  );
}
