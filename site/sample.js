// Invented company ledger for the demo and the tests. `truth` lists the rows that are real double payments.
(function (root) {
  'use strict';

  function sample(seed = 7, size = 1) {
    let s = seed * 2654435761 >>> 0;
    const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
    const pick = xs => xs[int(0, xs.length - 1)];
    const START = 20089; // 1 Jan 2025
    const rows = [];
    const add = (vendor, invoice, amount, day, bank) => { const r = { vendor, invoice, amount: Math.round(amount * 100) / 100, day, bank }; rows.push(r); return r; };

    const first = 'Kestrel Harbour Ashdown Meridian Copperfield Larkspur Tidewater Granite Juniper Redwood Sable Orchard Falcon Beacon Whitmore Cobalt Thistle Marlow Pinnacle Foxglove Summit Ironbridge Willow Saffron'.split(' ');
    const trade = ['Logistics Ltd', 'Office Supplies', 'Electrical Services', 'Packaging Co', 'Print & Sign', 'Engineering Ltd', 'Catering', 'Freight Services', 'IT Solutions Ltd', 'Cleaning Services', 'Tools & Hire', 'Consulting LLP'];
    const vendors = [], taken = new Set();
    while (vendors.length < 42 * Math.sqrt(size)) {
      const name = `${pick(first)}${rnd() < 0.35 ? ' ' + pick(first) : ''} ${pick(trade)}`;
      if (taken.has(name)) continue;
      taken.add(name);
      vendors.push({ name, bank: 'GB' + int(10, 99) + 'BANK' + int(10000000, 99999999), next: int(1000, 60000), step: pick([1, 1, 3, 17, 60]), style: pick(['INV-#', '#', 'SI#', '2025/#']), typical: pick([80, 240, 600, 1800, 5200]) });
    }
    const number = v => v.style.replace('#', v.next += int(1, v.step));

    // Everyday invoices
    const everyday = [];
    for (let i = 0; i < 900 * size; i++) {
      const v = pick(vendors);
      const amount = rnd() < 0.15 ? int(1, 40) * 50 : v.typical * (0.3 + rnd() * 1.9);
      everyday.push([v, add(v.name, number(v), amount, START + int(0, 350), v.bank)]);
    }
    // Innocent lookalikes: rent, weekly cleaning, twin branches, and two equal orders in one week
    for (const [name, amount, every] of [['Parkgate Estates', 4250, 30], ['Brightline Broadband Ltd', 89.99, 30], ['Clearview Window Care', 65, 7], ['Atlas Fleet Leasing', 1312.4, 30]]) {
      let n = int(100, 900);
      for (let d = int(0, 6); d < 350; d += every) add(name, name.startsWith('Parkgate') ? '' : 'R' + n++, amount, START + d + int(0, 1), 'GB20BANK' + name.length + '4410' + amount);
    }
    for (let i = 0; i < 6; i++) {
      const amount = 300 + rnd() * 900, d = START + int(0, 340);
      add('Northgate Dental Leeds', 'L' + int(1000, 9999), amount, d, 'GB11BANK55667701');
      add('Northgate Dental York', 'Y' + int(1000, 9999), amount, d + int(0, 5), 'GB11BANK55667702');
    }
    for (let i = 0; i < 8 * size; i++) { const [v, r] = pick(everyday); add(v.name, number(v), r.amount, r.day + int(5, 60), v.bank); }

    // Real double payments, made the ways people actually make them
    const truth = [], used = new Set();
    const mistakes = [
      (v, r) => add(v.name, r.invoice, r.amount, r.day + int(3, 60), v.bank),
      (v, r) => add(v.name, r.invoice, r.amount, r.day + int(3, 60), v.bank),
      (v, r) => add(v.name, r.invoice.replace(/[-/]/g, '').replace(/^INV/, ''), r.amount, r.day + int(1, 40), v.bank),
      (v, r) => add(v.name, r.invoice + pick(['A', '-R', ' COPY']), r.amount, r.day + int(1, 40), v.bank),
      (v, r) => add(v.name, r.invoice.replace(/(\d)(\d)(\d)$/, '$2$1$3'), r.amount, r.day + int(1, 40), v.bank),
      (v, r) => add(v.name.replace(/ (Ltd|LLP|Co)$/, '').toUpperCase(), r.invoice, r.amount, r.day + int(1, 40), v.bank),
      (v, r) => add(v.name.replace('Services', 'Svcs').replace('Solutions', 'Soln').replace(/(.)(.)(?= )/, '$2$1'), r.invoice, r.amount, r.day + int(1, 40), ''),
      (v, r) => add(v.name, r.invoice, Number(String(r.amount).replace(/(\d)(\d)/, '$2$1')), r.day + int(1, 40), v.bank),
      (v, r) => add(v.name, '', r.amount, r.day + int(0, 6), v.bank),
    ];
    for (let i = 0; i < 27 * size; i++) {
      const [v, r] = pick(everyday);
      if (used.has(r) || r.amount < 100) { i--; continue; }
      used.add(r);
      const copy = mistakes[i % mistakes.length](v, r);
      truth.push({ original: r, copy, kind: i % mistakes.length });
      if (i % 9 === 1) add(v.name, 'CN-' + r.invoice, -r.amount, copy.day + 12, v.bank); // vendor already returned this one
    }
    // Oddities that are not duplicates
    const odd = vendors[0];
    add(odd.name, number(odd), 7340, START + 352, 'GB77BANK90909090');
    for (const d of [40, 130, 220]) add('Clearview Window Care', 'X' + d, 180, START + d, 'GB20BANK2144106' + 5);
    add('Clearview Window Care', 'X300', 1800, START + 300, 'GB20BANK2144106' + 5);

    rows.sort((a, b) => a.day - b.day);
    const at = new Map(rows.map((r, i) => [r, i + 2]));
    const iso = d => new Date(d * 864e5).toISOString().slice(0, 10);
    const table = [['Payment date', 'Supplier', 'Invoice no', 'Amount', 'Bank account no'], ...rows.map(r => [iso(r.day), r.vendor, r.invoice, r.amount.toFixed(2), r.bank])];

    // Next week's payment run: mostly new bills, three already paid, one new bank account and one impostor
    const due = iso(START + 356), recent = everyday.filter(([, r]) => r.day > START + 300 && r.amount > 100 && !used.has(r));
    const settled = [0, 1, 2].map(i => recent[Math.floor((i + rnd()) * recent.length / 3)]);
    const run = [];
    const plan = (vendor, invoice, amount, bank) => run.push([due, vendor, invoice, amount.toFixed(2), bank]);
    for (let i = 0; i < 16; i++) { const v = pick(vendors.slice(1)); plan(v.name, number(v), v.typical * (0.3 + rnd() * 1.9), v.bank); }
    const regular = vendors.slice(1).filter(v => everyday.filter(([w]) => w === v).length > 6);
    const moved = pick(regular), copied = pick(regular.filter(v => v !== moved && v.name.length > 18));
    plan(moved.name, number(moved), 2480, 'GB31BANK70707070');
    plan(copied.name.replace(/([aeiou])(?=[a-z]+ )/, '$1$1'), 'INV-9001', 6150, 'GB52BANK60606060');
    const runTruth = settled.map(([v, r], i) => {
      plan(i === 1 ? v.name.replace(/ (Ltd|LLP|Co)$/, '').toUpperCase() : v.name, i === 2 ? r.invoice + '-R' : r.invoice, r.amount, v.bank);
      return run.length + 1;
    });
    return { table, run: [table[0], ...run], runTruth, truth: truth.map(t => ({ kind: t.kind, rows: [at.get(t.original), at.get(t.copy)] })) };
  }

  root.sampleLedger = sample;
})(globalThis);
