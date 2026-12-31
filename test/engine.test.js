// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
require('../site/engine.js');
require('../site/sheet.js');
require('../site/sample.js');
const P = globalThis.PaidTwice;

const load = table => { const h = P.findHeader(table); return P.toPayments(table, h, P.guessColumns(table, h)); };

test('amounts in the formats ledgers really use', () => {
  for (const [text, comma, cents] of [['1,234.50', false, 123450], ['(1,234.50)', false, -123450], ['₹1,23,456.00', false, 12345600], ['1.234,50 €', true, 123450],
    ['-45', false, -4500], ['45.10-', false, -4510], ['100.00 CR', false, -10000], ["1'200.00", false, 120000], ['Total', false, null], ['', false, null], ['2025-01-04', false, null], ['Rs. 500', false, 50000]])
    assert.equal(P.parseAmount(text, comma), cents, text);
});

test('dates in the formats ledgers really use', () => {
  const day = Date.UTC(2026, 2, 4) / 864e5;
  for (const [text, order] of [['2026-03-04', 'dmy'], ['04/03/2026', 'dmy'], ['03/04/2026', 'mdy'], ['4-Mar-26', 'dmy'], ['Mar 4, 2026', 'dmy'], ['4th March 2026', 'dmy'], ['46085', 'dmy'], ['20260304', 'dmy']])
    assert.equal(P.parseDate(text, order), day, text);
  assert.equal(P.parseDate('31/02/2026', 'dmy'), null);
  assert.equal(P.dateOrder(['01/02/2026', '01/25/2026']).order, 'mdy');
  assert.equal(P.dateOrder(['01/02/2026']).ambiguous, true);
});

test('CSV with quotes, title rows, other delimiters and a total row', () => {
  const t = P.parseCSV('\uFEFFAcme Ltd;;;\nPayments report;;;\nDate;Vendor name;Bill no;Amount\n04/03/2026;"Smith; Sons";A1;"1.234,50"\n15/03/2026;"The ""Best"" Co";A2;20,00\nTotal;;;1.254,50\n');
  const r = load(t);
  assert.equal(r.payments.length, 2);
  assert.equal(r.skipped, 1);
  assert.equal(r.payments[0].cents, 123450);
  assert.equal(r.payments[0].vendor, 'Smith; Sons');
  assert.equal(r.payments[1].vendor, 'The "Best" Co');
});

test('finds the right columns in exports from common packages', () => {
  const pick = (header, row) => { const m = P.guessColumns([header, row, row], 0); return Object.fromEntries(Object.entries(m).map(([k, c]) => [k, header[c]])); };
  assert.deepEqual(pick(['Date', 'Transaction type', 'Num', 'Name', 'Memo/Description', 'Account', 'Amount'], ['03/14/2026', 'Bill', '1042', 'Kestrel Ltd', 'Freight', 'Accounts Payable', '120.00']), { date: 'Date', amount: 'Amount', vendor: 'Name', invoice: 'Num' });
  assert.deepEqual(pick(['Vendor', 'Name 1', 'Document Number', 'Reference', 'Posting Date', 'Amount in LC'], ['100023', 'Kestrel Ltd', '5100001', 'INV-8', '14.03.2026', '120.00']), { date: 'Posting Date', amount: 'Amount in LC', vendor: 'Name 1', invoice: 'Reference' });
  assert.deepEqual(pick(['Date', 'Particulars', 'Vch Type', 'Vch No.', 'Debit', 'Credit'], ['14-Mar-26', 'Kestrel Ltd', 'Payment', '88', '120.00', '']), { date: 'Date', amount: 'Debit', vendor: 'Particulars', invoice: 'Vch No.' });
  assert.deepEqual(pick(['Invoice date', 'Due date', 'Vendor invoice no', 'Supplier', 'Invoice amount', 'Supplier bank account'], ['14/03/2026', '14/04/2026', 'INV-8', 'Kestrel Ltd', '120.00', '12345678']), { date: 'Invoice date', amount: 'Invoice amount', vendor: 'Supplier', invoice: 'Vendor invoice no', bank: 'Supplier bank account' });
});

test('reads .xlsx, keeping blank rows so row numbers match Excel', async () => {
  const zlib = require('node:zlib');
  const files = {
    'xl/sharedStrings.xml': '<sst><si><t>Date</t></si><si><t>Supplier</t></si><si><r><t>Smith &amp; </t></r><r><t>Sons</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Report</t></is></c></row><row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="D3" t="str"><v>Amount</v></c></row><row r="4"><c r="A4" s="1"><v>46085</v></c><c r="B4" t="s"><v>2</v></c><c r="C4" s="2"/><c r="D4"><v>12.5</v></c></row></sheetData></worksheet>',
  };
  const parts = [], central = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = zlib.deflateRawSync(text), local = Buffer.alloc(30), dir = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(name.length, 26);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(data.length, 20); dir.writeUInt16LE(name.length, 28); dir.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), data); central.push(dir, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(2, 10); end.writeUInt32LE(at, 16);
  const zip = Buffer.concat([...parts, ...central, end]);
  const table = await globalThis.readTable(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length));
  const { payments } = load(table);
  assert.deepEqual(payments, [{ row: 4, vendor: 'Smith & Sons', cents: 1250, day: 20516, invoice: '', bank: '', currency: '' }]);
});

test('consecutive invoice numbers are not typos, but swaps and suffixes are', () => {
  const level = (a, b) => P.invoiceLevel(P.normInvoice(a), P.normInvoice(b));
  assert.equal(level('INV-00451', '451'), 0);
  assert.equal(level('10451', '10452'), 2);
  assert.equal(level('10451', '14051'), 1);
  assert.equal(level('10451', '10451-R'), 1);
  assert.equal(level('SO4471', '504471'), 1);
  assert.equal(level('', '10451'), -1);
});

test('rent is not a duplicate; rent paid twice in one month is', () => {
  const rent = Array.from({ length: 12 }, (_, i) => ({ row: i + 2, vendor: 'Parkgate Estates', cents: 425000, day: 20000 + i * 30, invoice: '', bank: '' }));
  assert.equal(P.scan(rent).cases.filter(c => c.p >= 0.5).length, 0);
  const twice = P.scan([...rent, { ...rent[5], row: 99, day: rent[5].day + 3 }]).cases.filter(c => c.p >= 0.5);
  assert.equal(twice.length, 1);
  assert.equal(twice[0].excess, 425000);
});

test('an invoice paid three times is one case worth two payments, and a credit note closes a case', () => {
  const p = (row, day, cents = 48172) => ({ row, vendor: 'Kestrel Ltd', cents, day, invoice: '7781', bank: '' });
  const three = P.scan([p(2, 100), p(3, 110), p(4, 120)]).cases;
  assert.equal(three.length, 1);
  assert.equal(three[0].excess, 96344);
  assert.ok(P.scan([p(2, 100), p(3, 110), p(4, 125, -48172)]).cases[0].recovered);
});

test('instalments and split bills are not duplicates', () => {
  const p = (row, day, cents) => ({ row, vendor: 'Kestrel Ltd', cents, day, invoice: '7781', bank: '' });
  assert.equal(P.scan([p(2, 100, 48172), p(3, 130, 48172), p(4, 161, 48172)]).cases.filter(c => c.p >= 0.5).length, 0);
  assert.equal(P.scan([p(2, 100, 48172), p(3, 100, 48200)]).cases.length, 0);
});

test('licence keys fit the 100 characters a store allows', async t => {
  if (!require('node:fs').existsSync(require('node:path').join(__dirname, '../seller/private-key.json'))) return t.skip('no secret key yet');
  const [key] = await require('../seller/license.js').make(1, 'firm', '2028-01-31');
  assert.ok(key.length <= 100, key.length);
});

test('without invoice numbers, matches are offered for checking but never counted as found', () => {
  const { table } = globalThis.sampleLedger(8);
  const { cases } = P.scan(P.toPayments(table, 0, { date: 0, vendor: 1, amount: 3 }).payments);
  assert.ok(cases.length > 10);
  assert.ok(cases.every(c => c.p < 0.5 || c.evidence.some(e => e.label === 'Breaks the usual payment rhythm')));
});

test('a payment run is checked against the past: paid bills held, new ones let through', () => {
  let right = 0, wrong = 0, missed = 0, warned = 0;
  for (let seed = 700; seed < 730; seed++) {
    const { table, run, runTruth } = globalThis.sampleLedger(seed);
    const { payments } = P.merge([{ name: 'past', key: 'a', payments: load(table).payments }, { name: 'run', key: 'b', planned: true, payments: load(run).payments }]);
    const { cases, alerts } = P.scan(payments);
    const held = new Set(cases.filter(c => c.p >= 0.5).flatMap(c => c.payments).filter(p => p.planned).map(p => p.row));
    held.forEach(r => (runTruth.includes(r) ? right++ : wrong++));
    runTruth.forEach(r => { if (!held.has(r)) missed++; });
    const kinds = alerts.filter(a => a.payment.planned).map(a => a.kind);
    if (kinds.includes('Bank details changed') && kinds.includes('Imitates a vendor you already pay')) warned++;
  }
  console.log('payment runs: held right', right, 'held wrong', wrong, 'missed', missed, 'both warnings', warned);
  assert.ok(right >= 85 && wrong <= 3 && warned >= 28);
});

test('a planned bill holds its full amount, needs no date, and an identical row is not mistaken for an overlap', () => {
  const past = [{ row: 2, vendor: 'Kestrel Ltd', cents: 48172, day: 100, invoice: '7781', bank: '' }];
  const { payments } = P.merge([{ name: 'past', key: 'a', payments: past }, { name: 'run', key: 'b', planned: true, payments: [{ ...past[0] }] }]);
  const [c] = P.scan(payments).cases;
  assert.equal(c.excess, 48172);
  assert.equal(c.id, 'a:2-b:2');
  const run = [['Vendor', 'Invoice no', 'Amount'], ['Kestrel Ltd', '7781', '481.72']];
  assert.equal(P.toPayments(run, 0, P.guessColumns(run, 0), '', 110).payments[0].day, 110);
  assert.equal(P.toPayments(run, 0, P.guessColumns(run, 0)).payments.length, 0);
});

test('overlapping exports count each payment once and give the same answer as one file', () => {
  const { payments } = load(globalThis.sampleLedger(9).table);
  const merged = P.merge([{ name: 'a', key: 'a', payments: payments.slice(0, 700) }, { name: 'b', key: 'b', payments: payments.slice(300) }]);
  assert.equal(merged.payments.length, payments.length);
  assert.equal(merged.repeated, 400);
  const totals = r => [r.cases.length, r.cases.reduce((n, c) => n + c.excess, 0)];
  assert.deepEqual(totals(P.scan(merged.payments)), totals(P.scan(payments)));
});

test('each cause is named', () => {
  const p = (row, over) => ({ row, vendor: 'Kestrel Ltd', cents: 48172, day: 100 + row, invoice: '77810', bank: '', ...over });
  const cause = over => P.scan([p(2), p(3, over)]).cases[0].cause;
  assert.equal(cause({}), 'same');
  assert.equal(cause({ vendor: 'KESTREL' }), 'names');
  assert.equal(cause({ invoice: '77810-R' }), 'number');
  assert.equal(cause({ cents: 84172 }), 'amount');
  const across = (second, planned) => P.scan(P.merge([
    { name: 'card', key: 'a', payments: [p(2), p(50, { invoice: 'X1', cents: 900 })] },
    { name: 'bank', key: 'b', planned, payments: second },
  ]).payments).cases[0].cause;
  assert.equal(across([p(3), p(60, { invoice: 'X2', cents: 700 })]), 'files');
  assert.equal(across([p(55), p(90, { invoice: 'X2', cents: 700 })]), 'same');
  assert.equal(across([p(3)], true), 'same');
});

test('cancelled payments, bank statements and currencies are read for what they are', () => {
  const likely = table => { const r = load(table); return { ...r, found: P.scan(r.payments).cases.filter(c => c.p >= 0.5) }; };
  const head = ['Date', 'Payee', 'Invoice', 'Amount'], other = ['2026-01-09', 'Marlow Co', 'A-9120', '90.10'];
  const reissued = first => [[...head, 'Status'], ['2026-01-05', 'Kestrel Ltd', 'INV-7781', '481.72', first], ['2026-01-07', 'Kestrel Ltd', 'INV-7781', '481.72', 'Cleared'], [...other, 'Cleared']];
  for (const word of ['Voided', 'CANCELLED', 'Payment failed', 'Reversed']) assert.deepEqual([likely(reissued(word)).cancelled, likely(reissued(word)).found.length], [1, 0], word);
  for (const word of ['Cleared', 'Not cancelled', 'Paid']) assert.equal(likely(reissued(word)).found.length, 1, word);
  const inCurrency = (a, b) => [[...head, 'Currency'], ['2026-01-05', 'Kestrel Ltd', 'INV-7781', '481.72', a], ['2026-01-07', 'Kestrel Ltd', 'INV-7781', '481.72', b], [...other, 'USD']];
  assert.equal(likely(inCurrency('USD', 'EUR')).found.length, 0);
  assert.equal(likely(inCurrency('EUR', 'eur')).found[0].payments[0].currency, 'EUR');

  const bank = [['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
    ['05/01/26', 'KESTREL LOGISTICS', '778123', '05/01/26', '481.72', '', '9000.00'], ['17/01/26', 'KESTREL LOGISTICS', '778123', '17/01/26', '481.72', '', '8518.28'],
    ['25/01/26', 'KESTREL LOGISTICS', '990001', '25/01/26', '0.00', '481.72', '9000.00'], ['26/01/26', 'CUSTOMER A', '990002', '26/01/26', '', '4000.00', '13000.00'], ['27/01/26', 'CUSTOMER B', '990003', '27/01/26', '', '5000.00', '18000.00']];
  const r = likely(bank);
  assert.deepEqual(r.payments.map(p => p.cents), [48172, 48172, -48172, -400000, -500000]);
  assert.ok(r.found[0].recovered);
});

test('a bill paid through two systems on the same day is a double payment, not an overlap', () => {
  const { payments } = load(globalThis.sampleLedger(9).table);
  const bank = payments.filter((_, i) => i % 2), card = payments.filter((_, i) => i % 2 === 0);
  const twice = bank.filter(p => p.invoice && p.cents > 10000).slice(50, 53).map((p, i) => ({ ...p, row: 5000 + i }));
  const { payments: all, repeated } = P.merge([{ name: 'bank', key: 'a', payments: bank }, { name: 'card', key: 'b', payments: [...card, ...twice] }]);
  assert.equal(repeated, 0);
  const found = P.scan(all).cases.filter(c => c.p >= 0.5 && c.payments.some(p => p.row >= 5000));
  assert.deepEqual(found.map(c => c.cause), ['files', 'files', 'files']);
});

test('a bill paid again more than a year later is found, but yearly numbering is not mistaken for it', () => {
  const { payments } = load(globalThis.sampleLedger(12).table);
  const old = payments.filter(p => p.invoice && p.cents > 10000 && p.day < 20300).slice(20, 30);
  const again = old.map((p, i) => ({ ...p, row: 5000 + i, day: p.day + 430 + i * 20 }));
  const yearly = [0, 1].flatMap(y => [1, 2, 3].map(n => ({ row: 6000 + y * 10 + n, vendor: 'Harbour Audit LLP', cents: 81230 + n, day: 20100 + y * 420 + n * 5, invoice: '0' + n, bank: '' })));
  const cases = P.scan([...payments, ...again, ...yearly]).cases.filter(c => c.p >= 0.5);
  assert.ok(cases.filter(c => c.payments.some(p => p.row >= 5000 && p.row < 6000)).length >= 9);
  assert.equal(cases.filter(c => c.payments.some(p => p.row >= 6000)).length, 0);
});

test('a learning file with junk in it is cleaned, not trusted', () => {
  const good = { levels: [0, 1, 0, 2, 0, 0, -1], dup: true };
  assert.deepEqual(P.cleanLabels([good, null, 5, { levels: [9, 0, 0, 0, 0, 0, 0], dup: true }, { levels: [0], dup: true }, { ...good, dup: 'yes' }, { ...good, extra: 1 }]), [good, good]);
  assert.deepEqual(P.cleanLabels('x'), []);
});

test('verdicts teach the model', () => {
  const { payments } = load(globalThis.sampleLedger(3).table);
  const before = P.scan(payments).cases;
  const c = before.find(x => x.p > 0.5 && x.p < 0.97);
  const after = P.scan(payments, Array(15).fill({ levels: c.levels, dup: false })).cases.find(x => x.id === c.id);
  assert.ok(!after || after.p < c.p);
});

test('empty and tiny ledgers do not crash', () => {
  assert.equal(P.scan([]).cases.length, 0);
  assert.equal(P.scan([{ row: 2, vendor: '!!!', cents: 5, day: 1, invoice: '', bank: '' }]).cases.length, 0);
});

// The engine against the check most accounting packages do: same vendor, invoice number and amount.
test('accuracy on invented ledgers it has never seen', () => {
  const score = { ai: [0, 0, 0], rule: [0, 0, 0] }, missed = {};
  for (let seed = 100; seed < 130; seed++) {
    const { table, truth } = globalThis.sampleLedger(seed);
    const { payments } = load(table);
    const want = new Set(truth.map(t => t.rows.slice().sort((a, b) => a - b).join('-')));
    const tally = (got, s) => { got.forEach(k => (want.has(k) ? s[0]++ : s[1]++)); want.forEach(k => { if (!got.has(k)) s[2]++; }); };
    const ai = new Set(P.scan(payments).cases.filter(c => c.p >= 0.5).map(c => c.payments.map(p => p.row).sort((a, b) => a - b).join('-')));
    tally(ai, score.ai);
    truth.forEach(t => { if (!ai.has(t.rows.slice().sort((a, b) => a - b).join('-'))) missed[t.kind] = (missed[t.kind] || 0) + 1; });
    const seen = new Map(), rule = new Set();
    payments.forEach(p => { const k = [p.vendor, p.invoice, p.cents].join('|'); if (p.invoice && seen.has(k)) rule.add(seen.get(k) + '-' + p.row); else seen.set(k, p.row); });
    tally(rule, score.rule);
  }
  const pct = ([tp, fp, fn]) => ({ precision: tp / (tp + fp), recall: tp / (tp + fn) });
  const ai = pct(score.ai), rule = pct(score.rule);
  console.log('PaidTwice', ai, '\nexact-match rule', rule, '\nmissed by kind of mistake', missed);
  assert.ok(ai.recall > 0.85 && ai.precision > 0.85);
  assert.ok(ai.recall > rule.recall * 1.8);
});

test('a large ledger scans in seconds', () => {
  const { table } = globalThis.sampleLedger(5, 50);
  const { payments } = load(table);
  const t = performance.now();
  const r = P.scan(payments);
  const ms = Math.round(performance.now() - t);
  console.log(payments.length, 'payments,', r.compared, 'pairs,', ms, 'ms');
  assert.ok(ms < 15000);
});
