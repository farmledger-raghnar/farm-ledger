// Stage 5: the numbers behind the Analytics tab. Everything here is plain
// arithmetic on the entries already loaded, so it works offline too.
import { NeedsSignIn } from './google.js';
import { readEntries, readLists } from './sheets.js';
import { cache, getOutbox, keys, markNeedsSignIn, pendingView } from './sync.js';

export const num = (v) => {
  const n = parseFloat(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const isDeleted = (e) => String(e.is_deleted).toUpperCase() === 'TRUE';
const isIncome = (e) => e.type === 'income';
const clean = (v) => String(v ?? '').trim();

// Same order as the Entries tab: the sheet, else the copy on this device, with
// changes still waiting to sync laid on top.
export async function loadBookData(bookId) {
  let entries, lists, error = null;
  try {
    [entries, lists] = await Promise.all([readEntries(bookId), readLists(bookId)]);
    await Promise.all([cache.set(keys.entries(bookId), entries), cache.set(keys.lists(bookId), lists)]);
  } catch (err) {
    if (err instanceof NeedsSignIn || err.status === 401) markNeedsSignIn();
    [entries, lists] = await Promise.all([cache.get(keys.entries(bookId)), cache.get(keys.lists(bookId))]);
    if (!entries) error = err.message;
  }
  const pending = pendingView(await getOutbox(bookId));
  const merged = (entries || []).map((x) => (pending.updates[x.id] ? { ...x, ...pending.updates[x.id] } : x));
  return { entries: [...merged, ...pending.added].filter((e) => !isDeleted(e)), lists: lists || {}, error };
}

export function choices(entries, key) {
  return [...new Set(entries.map((e) => clean(e[key])).filter(Boolean))].sort();
}

export function analyse(entries, { people = [], price = 0, harvestKg = 0 } = {}) {
  let spent = 0;
  let earned = 0;
  const byCategory = new Map();
  const byMonth = new Map();
  const stages = new Map();
  let firstDate = '';
  let lastDate = '';

  for (const e of entries) {
    const amount = num(e.amount);
    const date = clean(e.date);
    if (date) {
      if (!firstDate || date < firstDate) firstDate = date;
      if (!lastDate || date > lastDate) lastDate = date;
    }
    const month = date.slice(0, 7) || 'No date';
    const m = byMonth.get(month) || { month, spent: 0, earned: 0 };
    if (isIncome(e)) {
      earned += amount;
      m.earned += amount;
    } else {
      spent += amount;
      m.spent += amount;
      const cat = clean(e.category) || 'Uncategorised';
      byCategory.set(cat, (byCategory.get(cat) || 0) + amount);
      const s = stages.get(cat) || { category: cat, first: date, last: date, total: 0, count: 0 };
      if (date && (!s.first || date < s.first)) s.first = date;
      if (date && (!s.last || date > s.last)) s.last = date;
      s.total += amount;
      s.count += 1;
      stages.set(cat, s);
    }
    byMonth.set(month, m);
  }

  const categories = [...byCategory]
    .map(([category, total]) => ({ category, total, share: spent ? total / spent : 0 }))
    .sort((a, b) => b.total - a.total);
  const months = [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
  const timeline = [...stages.values()].sort((a, b) => (a.first || '9').localeCompare(b.first || '9'));

  return {
    spent,
    earned,
    profit: earned - spent,
    count: entries.length,
    firstDate,
    lastDate,
    categories,
    months,
    timeline,
    split: partnerSplit(entries, people),
    breakEven: breakEven(entries, { spent, earned, price, harvestKg }),
  };
}

// Everyone shares the season's result equally. What each person put in is the
// expenses they paid minus the income they received (and are holding).
export function partnerSplit(entries, people) {
  const names = new Map();
  const add = (n) => {
    const name = clean(n);
    if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  };
  people.forEach(add);
  entries.forEach((e) => add(e.paid_by));

  const rows = new Map([...names.values()].map((name) => [name.toLowerCase(), { name, paid: 0, received: 0 }]));
  let unassigned = 0;
  for (const e of entries) {
    const row = rows.get(clean(e.paid_by).toLowerCase());
    const amount = num(e.amount);
    if (!row) {
      unassigned += isIncome(e) ? 0 : amount;
      continue;
    }
    if (isIncome(e)) row.received += amount;
    else row.paid += amount;
  }

  const list = [...rows.values()];
  const totalPutIn = list.reduce((s, r) => s + r.paid - r.received, 0);
  const share = list.length ? totalPutIn / list.length : 0;
  for (const r of list) r.balance = r.paid - r.received - share;

  // Fewest payments that even everyone out.
  const owed = list.filter((r) => r.balance > 0.5).map((r) => ({ name: r.name, left: r.balance }));
  const owes = list.filter((r) => r.balance < -0.5).map((r) => ({ name: r.name, left: -r.balance }));
  owed.sort((a, b) => b.left - a.left);
  owes.sort((a, b) => b.left - a.left);
  const payments = [];
  let i = 0;
  let j = 0;
  while (i < owes.length && j < owed.length) {
    const amount = Math.min(owes[i].left, owed[j].left);
    if (amount >= 1) payments.push({ from: owes[i].name, to: owed[j].name, amount: Math.round(amount) });
    owes[i].left -= amount;
    owed[j].left -= amount;
    if (owes[i].left < 0.5) i += 1;
    if (owed[j].left < 0.5) j += 1;
  }
  return { people: list, share, unassigned, payments };
}

// Crop sales are income entries measured in kg. Other income (a subsidy, say)
// lowers what the harvest has to cover.
export function breakEven(entries, { spent, earned, price, harvestKg }) {
  let soldKg = 0;
  let salesAmount = 0;
  for (const e of entries) {
    if (isIncome(e) && clean(e.unit).toLowerCase() === 'kg' && num(e.quantity) > 0) {
      soldKg += num(e.quantity);
      salesAmount += num(e.amount);
    }
  }
  const otherIncome = earned - salesAmount;
  const toCover = Math.max(0, spent - otherIncome);
  const avgPrice = soldKg ? salesAmount / soldKg : 0;
  const p = num(price);
  const kgNeeded = p > 0 ? toCover / p : null;
  const kgStillToSell = kgNeeded == null ? null : Math.max(0, kgNeeded - soldKg);
  const h = num(harvestKg);
  const projectedProfit = p > 0 && h > 0 ? earned + Math.max(0, h - soldKg) * p - spent : null;
  return { soldKg, salesAmount, avgPrice, otherIncome, toCover, kgNeeded, kgStillToSell, projectedProfit };
}
