// The sheet template: the contract between the app and the Google Sheet.
// Rules: the app finds columns by header name, never by position. A new schema
// version may only ADD tabs or columns, never remove or rename them.

// v1: first release. v2: adds Entries.bill_id (rows from one bill share it)
//     and _Meta.bills_folder_id (the Drive folder bills are saved to).
export const SCHEMA_VERSION = 2;
export const TEMPLATE_NAME = 'farm-ledger';

export const TABS = {
  meta: '_Meta',
  lists: 'Lists',
  entries: 'Entries',
};

export const META_HEADERS = ['key', 'value'];

// One row per choice the app offers in a dropdown.
// list: category | item | crop | season | plot | unit | payment_mode | person | vendor
// belongs_to: for a category, "expense" or "income"; for an item, its category.
export const LIST_HEADERS = ['list', 'value', 'belongs_to', 'default_unit'];

export const ENTRY_HEADERS = [
  'id',
  'date',
  'type',
  'crop',
  'season',
  'plot',
  'category',
  'item',
  'workers',
  'quantity',
  'unit',
  'rate',
  'amount',
  'paid_by',
  'payment_mode',
  'vendor',
  'note',
  'bill_link',
  'entered_by',
  'entered_at',
  'updated_at',
  'is_deleted',
  'bill_id', // v2
];

// Categories whose default unit is "day" are paid per worker per day:
// amount = workers x days x wage per day.
export const LABOUR_UNIT = 'day';

export function starterLists(userName) {
  const rows = [
    ['category', 'Seeds', 'expense', 'packet'],
    ['category', 'Irrigation', 'expense', 'metre'],
    ['category', 'Tractor', 'expense', 'acre'],
    ['category', 'Weed removal', 'expense', 'day'],
    ['category', 'Labour', 'expense', 'day'],
    ['category', 'Fertiliser', 'expense', 'bag'],
    ['category', 'Pesticide', 'expense', 'litre'],
    ['category', 'Transport', 'expense', 'trip'],
    ['category', 'Other expense', 'expense', ''],
    ['category', 'Crop sale', 'income', 'kg'],
    ['category', 'Subsidy', 'income', ''],
    ['category', 'Other income', 'income', ''],

    ['item', 'Carrot seeds', 'Seeds', 'packet'],
    ['item', 'Irrigation pipe', 'Irrigation', 'metre'],
    ['item', 'Jet spray', 'Irrigation', 'piece'],
    ['item', 'Pipe connector', 'Irrigation', 'piece'],
    ['item', 'Ploughing', 'Tractor', 'acre'],
    ['item', 'Rotavator', 'Tractor', 'acre'],
    ['item', 'Manual weeding', 'Weed removal', 'day'],
    ['item', 'Sowing', 'Labour', 'day'],
    ['item', 'Harvesting', 'Labour', 'day'],
    ['item', 'Carrot', 'Crop sale', 'kg'],

    ['crop', 'Carrot', '', ''],
    ['season', 'Rabi 2026', '', ''],
    ['plot', 'Main field', '', ''],

    ...['packet', 'piece', 'metre', 'roll', 'acre', 'hour', 'day', 'kg', 'quintal', 'tonne', 'bag', 'litre', 'trip'].map(
      (u) => ['unit', u, '', ''],
    ),
    ...['Cash', 'UPI', 'Bank transfer', 'Credit (pay later)'].map((m) => ['payment_mode', m, '', '']),
  ];
  if (userName) rows.push(['person', userName, '', '']);
  return rows;
}
