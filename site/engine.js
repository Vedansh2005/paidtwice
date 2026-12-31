// PaidTwice engine: finds invoices that were paid twice.
// Classic script, no dependencies: runs in the browser and in Node, never touches the network.
//
// How it decides: every suspicious pair of payments is reduced to a few comparisons (vendor, invoice
// number, amount, timing, rhythm...). A Fellegi-Sunter mixture model, fitted with EM on the ledger
// itself, learns how often each comparison happens by coincidence in THIS company. The result is a
// probability plus the evidence, in bits, that each comparison contributed.
(function (root) {
  'use strict';

  // ---------- reading messy ledger values ----------

  function parseCSV(text) {
    text = text.replace(/^\uFEFF/, '');
    const head = text.slice(0, 5000);
    const delim = [',', ';', '\t', '|'].map(d => [d, head.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c !== '"') cell += c;
        else if (text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else if (c === '"' && cell === '') quoted = true;
      else if (c === delim) { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows; // blank rows stay, so row numbers match what the user sees in Excel
  }

  // A column uses decimal commas when more of its values end in ",dd" than in ".dd".
  function usesDecimalComma(values) {
    let comma = 0, dot = 0;
    for (const v of values) {
      if (/,\d{1,2}\D*$/.test(v)) comma++;
      else if (/\.\d{1,2}\D*$/.test(v)) dot++;
    }
    return comma > dot;
  }

  // Returns integer cents, or null when the cell is not an amount.
  function parseAmount(value, decimalComma) {
    let s = String(value ?? '').trim();
    if (!/\d/.test(s) || /\d[^\d.,'\s]+\d/.test(s)) return null;
    const negative = /^\(.*\)$/.test(s) || /^\D*[-\u2212]\D*\d/.test(s) || /\d\s*-$/.test(s) || /\bcr\b\.?$/i.test(s);
    s = s.replace(/^[^\d]*?(?=[.,]?\d)|[^\d]+$/g, '').replace(/['\s]/g, '');
    s = decimalComma ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    const n = Number(s);
    return Number.isFinite(n) ? Math.round(n * 100) * (negative ? -1 : 1) : null;
  }

  const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

  // Which comes first in 03/04/2026? Settled by any value above 12; `ambiguous` when nothing settles it.
  function dateOrder(values) {
    let dmy = 0, mdy = 0, numeric = 0;
    for (const v of values) {
      const m = /^\s*(\d{1,2})[/.\- ](\d{1,2})[/.\- ]\d{2,4}/.exec(v);
      if (!m) continue;
      numeric++;
      if (+m[1] > 12) dmy++;
      if (+m[2] > 12) mdy++;
    }
    return { order: mdy > dmy ? 'mdy' : 'dmy', ambiguous: numeric > 0 && dmy === mdy };
  }

  // Returns a day number (days since 1970-01-01) or null.
  function parseDate(value, order) {
    const s = String(value ?? '').trim();
    let y, m, d, x;
    if ((x = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s))) [, y, m, d] = x;
    else if ((x = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) [, y, m, d] = x;
    else if ((x = /^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{4}|\d{2})(?!\d)/.exec(s))) {
      y = x[3];
      [d, m] = order === 'mdy' ? [x[2], x[1]] : [x[1], x[2]];
    } else if ((x = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]*([a-z]{3})[a-z]*[\s\-/.,]*(\d{4}|\d{2})(?!\d)/i.exec(s))) {
      d = x[1]; m = MONTHS.indexOf(x[2].toLowerCase()) + 1; y = x[3];
    } else if ((x = /^([a-z]{3})[a-z]*[\s\-.]*(\d{1,2})(?:st|nd|rd|th)?[\s,\-]+(\d{4})/i.exec(s))) {
      m = MONTHS.indexOf(x[1].toLowerCase()) + 1; d = x[2]; y = x[3];
    } else if (/^\d{5}(\.\d+)?$/.test(s) && +s > 20000 && +s < 80000) return Math.floor(+s) - 25569; // Excel serial
    else return null;
    y = +y < 100 ? 2000 + +y : +y;
    const t = new Date(Date.UTC(y, m - 1, +d));
    return t.getUTCMonth() === m - 1 && t.getUTCDate() === +d ? t.getTime() / 864e5 : null;
  }

  // ---------- working out which column is which ----------

  const HEADERS = {
    vendor: [[/vendor|supplier|payee|beneficiary|creditor/, 6], [/party|merchant|contact|paid to/, 5], [/name/, 4], [/particulars|description|narration/, 2]],
    invoice: [[/invoice|\binv\b|bill\s*(no|num|#|ref)/, 6], [/\bref/, 5], [/voucher|\bvch\b|document|\bdoc\b|\bnum\b|number/, 3]],
    amount: [[/amount|\bamt\b/, 6], [/paid|total|gross|value|withdrawal/, 5], [/debit|net|payment/, 4]],
    date: [[/(payment|paid|clear).*date|date.*paid/, 7], [/due/, 2], [/date/, 6], [/posted|paid on|\bday\b/, 4]],
    credit: [[/credit|deposit/, 6]],
    currency: [[/currency|\bccy\b|\bcurr\b/, 6]],
    status: [[/status/, 6]],
    bank: [[/iban|bank\s*(a\/?c|acc)|ifsc|sort\s*code|routing/, 7], [/(account|acct|a\/c)\s*(no|num|#)/, 6]],
  };
  // "Invoice date" is a date and "Vendor invoice no" is an invoice number, whatever word comes first.
  const NOT = { vendor: /invoice|bill|\b(no|id)\b|number|code|account|bank|iban/, invoice: /date|amount|total|value|account|bank|iban|type/, amount: /date|\bref|\b(no|id)\b|number|method|type|credit|deposit|balance|status/,
    credit: /limit|terms|note|card|\b(no|id)\b|number|balance|date/, currency: /amount|rate/ };
  const ROLES = Object.keys(HEADERS);
  const headerScore = (role, h) => (NOT[role]?.test(h) ? 0 : (HEADERS[role].find(([re]) => re.test(h)) || [0, 0])[1]);

  // Exports often start with a title block, so the header is the row that looks most like headers.
  function findHeader(rows) {
    let best = 0, bestScore = 0;
    rows.slice(0, 25).forEach((r, i) => {
      const s = ROLES.reduce((sum, role) => sum + Math.max(0, ...r.map(h => headerScore(role, String(h).toLowerCase()))), 0);
      if (s > bestScore && r.filter(v => String(v).trim()).length >= 3) { best = i; bestScore = s; }
    });
    return best;
  }

  function guessColumns(rows, headerRow) {
    const body = rows.slice(headerRow + 1, headerRow + 201);
    const share = (c, ok) => {
      const vals = body.map(r => String(r[c] ?? '').trim()).filter(Boolean);
      return vals.length ? vals.filter(ok).length / vals.length : 0;
    };
    const fits = {
      vendor: c => share(c, v => /\p{L}{2}/u.test(v) && parseDate(v, 'dmy') === null),
      invoice: c => share(c, v => /\d/.test(v) && v.length < 40),
      amount: c => share(c, v => parseAmount(v, false) !== null && !/^\d{4}-\d|\d\/\d/.test(v)),
      date: c => share(c, v => parseDate(v, 'dmy') !== null || parseDate(v, 'mdy') !== null),
      bank: c => share(c, v => /\d{3}/.test(v)),
      credit: c => share(c, v => parseAmount(v, false) !== null),
      currency: c => share(c, v => /^[a-z]{3}$|^\p{Sc}$/iu.test(v)),
      status: c => share(c, v => /\p{L}{2}/u.test(v)),
    };
    const options = [];
    rows[headerRow].forEach((h, c) => ROLES.forEach(role => {
      const score = headerScore(role, String(h).toLowerCase()) * fits[role](c);
      if (score > 1) options.push({ role, c, score });
    }));
    const map = {}, used = new Set();
    for (const o of options.sort((a, b) => b.score - a.score)) {
      if (o.role in map || used.has(o.c)) continue;
      map[o.role] = o.c;
      used.add(o.c);
    }
    return map;
  }

  const CANCELLED = /^(?!not |non)(.*\b)?(void|cancel|revers|reject|declin|fail|bounce|stopped)/i;

  // Rows that cannot be read (totals, blank dates) are counted, never silently dropped.
  // `today` is given for a payment run, where a missing date means "about to go out".
  function toPayments(rows, headerRow, map, order, today) {
    const body = rows.slice(headerRow + 1);
    const col = c => body.map(r => String(r[c] ?? ''));
    const comma = usesDecimalComma([...col(map.amount), ...(map.credit === undefined ? [] : col(map.credit))]);
    const guess = dateOrder(col(map.date));
    const payments = [];
    let skipped = 0, cancelled = 0;
    body.forEach((r, i) => {
      if (r.every(v => String(v).trim() === '')) return;
      const text = role => (map[role] === undefined ? '' : String(r[map[role]] ?? '').trim());
      // Money that never left cannot have been paid twice.
      if (CANCELLED.test(text('status'))) { cancelled++; return; }
      const cents = parseAmount(r[map.amount], comma) || -Math.abs(parseAmount(text('credit'), comma));
      const day = parseDate(r[map.date], order || guess.order) ?? today ?? null;
      const vendor = String(r[map.vendor] ?? '').trim();
      if (!cents || day === null || !vendor) { skipped++; return; }
      payments.push({ row: headerRow + 2 + i, vendor, cents, day, invoice: text('invoice'), bank: text('bank'), currency: text('currency').toUpperCase() });
    });
    // Bank exports show money going out as negative; payments should be the positive side.
    if (map.credit === undefined && payments.filter(p => p.cents < 0).length > payments.length / 2) payments.forEach(p => { p.cents = -p.cents; });
    return { payments, skipped, cancelled, ambiguousDates: guess.ambiguous && !order, order: order || guess.order };
  }

  // Puts several exports together. Each file is { name, key, planned, payments }.
  // The same row in two files is either one payment exported twice or one bill paid through two systems.
  // The dates both files cover tell them apart: overlapping exports repeat most rows there, two systems few.
  // A planned payment is never dropped: matching a past one is exactly what we look for.
  function merge(files) {
    const earlier = [], payments = [];
    let repeated = 0;
    const within = (list, from, to) => list.filter(p => p.day >= from && p.day <= to).length;
    for (const f of files) {
      const rows = f.payments.map(p => JSON.stringify([normVendor(p.vendor), normInvoice(p.invoice), p.cents, p.currency || '', p.day]));
      const counts = new Map();
      rows.forEach(k => counts.set(k, (counts.get(k) || 0) + 1));
      const span = f.payments.reduce(([a, b], p) => [Math.min(a, p.day), Math.max(b, p.day)], [Infinity, -Infinity]);
      const copies = f.planned ? [] : earlier.filter(g => {
        const from = Math.max(span[0], g.span[0]), to = Math.min(span[1], g.span[1]);
        let same = 0;
        counts.forEach((n, k) => { same += Math.min(n, g.counts.get(k) || 0); });
        return same > 0 && same >= Math.min(within(f.payments, from, to), within(g.payments, from, to)) / 2;
      });
      const met = new Map();
      f.payments.forEach((p, i) => {
        const k = rows[i], n = (met.get(k) || 0) + 1;
        met.set(k, n);
        if (copies.some(g => n <= (g.counts.get(k) || 0))) { repeated++; return; }
        payments.push({ ...p, file: f.name, key: f.key + ':' + p.row, planned: !!f.planned, span });
      });
      if (!f.planned) earlier.push({ payments: f.payments, counts, span });
    }
    return { payments, repeated };
  }

  // ---------- comparing things ----------

  const LEGAL = new Set('ltd limited pvt private inc incorporated llc llp gmbh corp corporation co company plc sa srl sarl bv nv ag pty the and of'.split(' '));

  function normVendor(name) {
    const words = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
      .replace(/(\p{L})[.'](?=\p{L}\b)/gu, '$1').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ');
    return words.filter(w => !LEGAL.has(w)).join(' ') || words.join(' ');
  }

  function normInvoice(inv) {
    const s = inv.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/^(INVOICE|INV|BILL|NO)+(?=.*\d)/, '');
    return s.replace(/(^|\D)0+(?=\d)/g, '$1');
  }

  const foldLookalikes = s => s.replace(/[OQ]/g, '0').replace(/[IL]/g, '1').replace(/S/g, '5').replace(/B/g, '8').replace(/Z/g, '2').replace(/^0+/, '');

  // One typing slip apart: a swapped pair, or one character changed, added or missing.
  function oneSlip(a, b) {
    if (a.length > b.length) [a, b] = [b, a];
    if (b.length - a.length > 1) return null;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (a.length === b.length) {
      if (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)) return 'swap';
      return a.slice(i + 1) === b.slice(i + 1) ? 'change' : null;
    }
    return a.slice(i) === b.slice(i + 1) ? 'extra' : null;
  }

  function invoiceLevel(a, b) {
    if (!a || !b) return -1;
    if (a === b) return 0;
    const short = Math.min(a.length, b.length);
    if (short < 4) return 2;
    if (foldLookalikes(a) === foldLookalikes(b)) return 1;
    const slip = oneSlip(a, b);
    if (slip === 'swap') return 1;
    // 10451 and 10452 are two real invoices in a row, not a typo.
    const ta = /^(.*?)(\d+)$/.exec(a), tb = /^(.*?)(\d+)$/.exec(b);
    if (ta && tb && ta[1] === tb[1] && Math.abs(ta[2] - tb[2]) <= 99) return 2;
    if (slip) return 1;
    // 4471 re-keyed as 4471-R or 4471COPY
    const [s, l] = a.length < b.length ? [a, b] : [b, a];
    return l.startsWith(s) && /^\D+\d?$/.test(l.slice(s.length)) ? 1 : 2;
  }

  const digits = cents => String(Math.abs(cents));
  const sortedDigits = cents => digits(cents).split('').sort().join('');
  const significant = cents => digits(cents).replace(/0+$/, '');

  function amountLevel(a, b) {
    if (a === b) return 0;
    if (Math.abs(a - b) <= Math.max(a, b) * 0.01) return 1;
    if (oneSlip(digits(a), digits(b)) === 'swap') return 2;
    if (significant(a) === significant(b)) return 2;
    return -2; // a different amount is not a duplicate
  }

  // Name similarity: cosine over character trigrams, weighted by how rare each trigram is in this ledger,
  // so "services" counts for little and "kestrel" counts for a lot.
  function vendorIndex(names) {
    const grams = names.map(n => {
      const s = ' ' + n.replace(/ /g, '') + ' ', g = new Map();
      for (let i = 0; i < s.length - 2; i++) g.set(s.slice(i, i + 3), (g.get(s.slice(i, i + 3)) || 0) + 1);
      return g;
    });
    const postings = new Map();
    grams.forEach((g, i) => g.forEach((_, t) => { if (!postings.has(t)) postings.set(t, []); postings.get(t).push(i); }));
    grams.forEach(g => {
      let sum = 0;
      g.forEach((n, t) => { const w = n * Math.log(1 + names.length / postings.get(t).length); g.set(t, w); sum += w * w; });
      g.forEach((w, t) => g.set(t, w / Math.sqrt(sum)));
    });
    const common = Math.max(60, names.length / 10);
    const numbers = names.map(n => (n.match(/\d+/g) || []).join());
    return names.map((_, i) => {
      const dot = new Map();
      grams[i].forEach((w, t) => {
        if (postings.get(t).length <= common) for (const j of postings.get(t)) if (j !== i) dot.set(j, (dot.get(j) || 0) + w * grams[j].get(t));
      });
      const near = new Map();
      // "Depot 12" and "Depot 14" are different places however alike they read.
      dot.forEach((s, j) => { if (s >= 0.45) near.set(j, s >= 0.72 && numbers[i] === numbers[j] ? 1 : 2); });
      return near;
    });
  }

  // ---------- the model ----------

  // m: how often each level occurs among true duplicates. u: among coincidences.
  // These are starting beliefs; fit() moves them towards what the ledger shows.
  const FEATURES = {
    vendor: { levels: ['Same vendor', 'Near-identical vendor names', 'Loosely similar vendor names', 'Different vendor names'], m: [0.7, 0.2, 0.04, 0.06], u: [0.78, 0.03, 0.09, 0.1] },
    invoice: { levels: ['Same invoice number', 'Invoice number one typo apart', 'Different invoice numbers'], m: [0.5, 0.3, 0.2], u: [0.01, 0.03, 0.96] },
    amount: { levels: ['Same amount', 'Amount within 1%', 'Amount with digits swapped or shifted'], m: [0.86, 0.06, 0.08], u: [0.9, 0.05, 0.05] },
    gap: { levels: ['Paid the same day', 'Paid within a week', 'Paid within 45 days', 'Paid more than 45 days apart'], m: [0.2, 0.3, 0.36, 0.14], u: [0.05, 0.08, 0.27, 0.6] },
    rhythm: { levels: ['Not a repeating payment', 'Breaks the usual payment rhythm', 'Fits a regular payment rhythm'], m: [0.66, 0.29, 0.05], u: [0.38, 0.02, 0.6] },
    rarity: { levels: ['Distinctive amount', 'Round amount', 'Amount seen often in this ledger'], m: [0.7, 0.2, 0.1], u: [0.4, 0.3, 0.3] },
    bank: { levels: ['Same bank account', 'Different bank accounts'], m: [0.85, 0.15], u: [0.8, 0.2] },
  };
  const NAMES = Object.keys(FEATURES);
  const MAX_GAP = 400;

  function posterior(model, levels) {
    let logOdds = Math.log2(model.prior / (1 - model.prior));
    NAMES.forEach((f, k) => { if (levels[k] >= 0) logOdds += Math.log2(model.m[f][levels[k]] / model.u[f][levels[k]]); });
    return 1 / (1 + 2 ** -logOdds);
  }

  // Semi-supervised EM. `labels` are past verdicts ({ levels, dup }) and count as certain observations.
  function fit(vectors, labels) {
    const copy = side => Object.fromEntries(NAMES.map(f => [f, FEATURES[f][side].slice()]));
    const model = { prior: 0.05, m: copy('m'), u: copy('u') };
    const counts = new Map();
    for (const v of vectors) { const k = v.join(); if (counts.has(k)) counts.get(k).n++; else counts.set(k, { v, n: 1 }); }
    for (let round = 0; round < 30; round++) {
      const seen = { m: {}, u: {} };
      for (const f of NAMES) { seen.m[f] = FEATURES[f].m.map(() => 0); seen.u[f] = FEATURES[f].u.map(() => 0); }
      let dup = 0, total = 0;
      const observe = (v, p, n) => NAMES.forEach((f, k) => { if (v[k] >= 0) { seen.m[f][v[k]] += p * n; seen.u[f][v[k]] += (1 - p) * n; } });
      counts.forEach(({ v, n }) => { const p = posterior(model, v); observe(v, p, n); dup += p * n; total += n; });
      labels.forEach(l => observe(l.levels, l.dup ? 1 : 0, 3)); // a human verdict outweighs a guess
      for (const f of NAMES) for (const side of ['m', 'u']) {
        const n = seen[side][f].reduce((a, b) => a + b, 0);
        // Duplicates are rare, so their side keeps at least half its starting belief; without this
        // the model can drift into calling a monthly rent "the pattern".
        const trust = Math.min(side === 'm' ? 0.5 : 0.95, n / (n + 40));
        model[side][f] = FEATURES[f][side].map((p0, i) => (1 - trust) * p0 + (n ? trust * seen[side][f][i] / n : 0));
      }
      // Learning may strengthen a clue against, never weaken it below where it started; otherwise the
      // model talks itself into twin branches that are billed the same amount on the same day.
      for (const f of NAMES) FEATURES[f].m.forEach((m0, i) => { const u0 = FEATURES[f].u[i]; if (m0 < u0) model.m[f][i] = Math.min(model.m[f][i], model.u[f][i] * m0 / u0); });
      model.prior = Math.min(0.3, (dup + 2) / (total + 40));
    }
    return model;
  }

  const groupBy = (items, key) => {
    const out = new Map();
    items.forEach((x, i) => { const k = key(x, i); if (k === null) return; if (!out.has(k)) out.set(k, []); out.get(k).push(i); });
    return out;
  };
  const median = xs => xs.slice().sort((a, b) => a - b)[xs.length >> 1];

  function scan(payments, labels = []) {
    const pays = payments.filter(p => p.cents > 0).sort((a, b) => a.day - b.day || !!a.planned - !!b.planned || a.row - b.row);
    const credits = payments.filter(p => p.cents < 0);

    const ids = new Map(), names = [];
    const idOf = name => { const n = normVendor(name); if (!ids.has(n)) { ids.set(n, names.length); names.push(n); } return ids.get(n); };
    const vid = pays.map(p => idOf(p.vendor));
    const creditVid = credits.map(p => idOf(p.vendor));
    const near = vendorIndex(names);
    const bank = pays.map(p => p.bank.toUpperCase().replace(/[^A-Z0-9]/g, ''));

    // A reference used four or more times, or three times a month or so apart, is a contract or an
    // instalment plan. Repeating it is normal, so it says nothing about double payment.
    const inv = pays.map(p => normInvoice(p.invoice));
    groupBy(inv, (v, i) => (v ? vid[i] + '|' + v : null)).forEach(rows => {
      const gaps = rows.slice(1).map((r, k) => pays[r].day - pays[rows[k]].day), usual = rows.length > 2 ? median(gaps) : 0;
      if (rows.length > 3 || (usual >= 20 && gaps.every(g => Math.abs(g - usual) <= usual * 0.35))) rows.forEach(r => { inv[r] = ''; });
    });

    // Without invoice numbers nobody can be sure, so such files get a more sensitive scan whose finds are
    // offered for a second look instead of being counted.
    const judged = pays.some(p => p.planned) ? inv.filter((_, i) => pays[i].planned) : inv;
    const blind = judged.filter(Boolean).length < judged.length / 2;

    // Compare only pairs that share something; comparing everything with everything would never finish.
    const pairs = new Map();
    const rhythm = groupBy(pays, (p, i) => vid[i] + '|' + p.cents);
    const beat = new Map();
    rhythm.forEach((rows, k) => { if (rows.length >= 3) beat.set(k, median(rows.slice(1).map((r, i) => pays[r].day - pays[rows[i]].day))); });
    const byAmount = groupBy(pays, p => p.cents);
    const payers = new Map([...byAmount].map(([cents, rows]) => [cents, new Set(rows.map(r => vid[r]))]));

    const compare = (i, j) => {
      if (i === j) return;
      if (i > j) [i, j] = [j, i];
      const key = i * pays.length + j;
      if (pairs.has(key)) return;
      const a = pays[i], b = pays[j], gap = b.day - a.day;
      const amount = amountLevel(a.cents, b.cents);
      if (amount === -2 || (a.currency && b.currency && a.currency !== b.currency)) return;
      const number = invoiceLevel(inv[i], inv[j]);
      // Old payments only count under the same full invoice number; short ones like "12" restart every year.
      if (gap > MAX_GAP && !(number === 0 && inv[i].length >= 4 && vid[i] === vid[j])) return;
      // A mistyped amount only counts under the same invoice number, and lines entered together are one split bill.
      if (amount !== 0 && (number !== 0 || gap === 0)) return;
      // Rhythm explains repeats of an amount, never repeats of an invoice number.
      const usual = amount === 0 && vid[i] === vid[j] && number !== 0 && number !== 1 ? beat.get(vid[i] + '|' + a.cents) : undefined;
      const beats = usual === undefined ? 0 : gap < usual * 0.6 ? 1 : 2;
      pairs.set(key, { i, j, levels: [
        vid[i] === vid[j] ? 0 : near[vid[i]].get(vid[j]) ?? 3,
        number,
        amount,
        gap === 0 ? 0 : gap <= 7 ? 1 : gap <= 45 ? 2 : 3,
        beats,
        payers.get(a.cents).size > 3 || (blind && beats === 2) ? 2 : a.cents % 5000 === 0 ? 1 : 0,
        bank[i] && bank[j] ? (bank[i] === bank[j] ? 0 : 1) : -1,
      ] });
    };
    // shortcut: each payment meets its next 8 neighbours in a block, raise if a vendor bills one amount many times a week.
    const compareBlock = rows => rows.forEach((r, k) => { for (let n = k + 1; n <= k + 8 && n < rows.length; n++) compare(r, rows[n]); });

    rhythm.forEach(compareBlock);
    byAmount.forEach(rows => {
      const here = groupBy(rows, r => vid[r]);
      here.forEach((mine, v) => near[v].forEach((_, w) => {
        if (w > v && here.has(w)) compareBlock([...mine, ...here.get(w)].map(k => rows[k]).sort((a, b) => a - b));
      }));
    });
    groupBy(inv, v => (v.length >= 4 ? v : null)).forEach(compareBlock);
    groupBy(inv, (v, i) => (v ? vid[i] + '|' + v : null)).forEach(compareBlock);
    groupBy(pays, (p, i) => vid[i] + '|' + sortedDigits(p.cents)).forEach(compareBlock);
    groupBy(pays, (p, i) => vid[i] + '|' + significant(p.cents)).forEach(compareBlock);
    groupBy(pays, (p, i) => (bank[i] ? bank[i] + '|' + p.cents : null)).forEach(compareBlock);

    const list = [...pairs.values()];
    const model = fit(list.map(p => p.levels), labels);
    list.forEach(p => {
      p.p = posterior(model, p.levels);
      if (blind && p.levels[1] < 0 && p.levels[4] !== 1) p.p = Math.min(p.p, 0.49);
    });

    // Join linked pairs so that an invoice paid three times is one case, not three.
    const parent = pays.map((_, i) => i);
    const find = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    const suspicious = list.filter(p => p.p >= 0.2).sort((a, b) => b.p - a.p);
    const linked = suspicious.filter(p => p.p >= 0.5);
    linked.forEach(p => { parent[find(p.i)] = find(p.j); });
    const settled = new Set(linked.flatMap(p => [p.i, p.j]));
    const cases = new Map();
    for (const p of suspicious) {
      const possible = p.p < 0.5;
      if (possible && (settled.has(p.i) || settled.has(p.j))) continue;
      const k = possible ? 'possible' + p.i + '-' + p.j : find(p.i);
      if (!cases.has(k)) cases.set(k, { best: p, rows: new Set() });
      cases.get(k).rows.add(p.i).add(p.j);
    }

    const spent = new Set();
    const found = [...cases.values()].map(({ best, rows }) => {
      const members = [...rows].sort((a, b) => a - b);
      const sum = rows => rows.reduce((s, r) => s + pays[r].cents, 0);
      // Planned payments of a bill that is already paid can all be held; otherwise one payment was right.
      const planned = members.filter(r => pays[r].planned);
      const excess = planned.length && planned.length < members.length ? sum(planned) : sum(members) - Math.max(...members.map(r => pays[r].cents));
      // A credit of the same size from the same vendor means the money already came back.
      const credit = credits.findIndex((c, k) => !spent.has(k) && -c.cents === excess && c.currency === pays[members[0]].currency && c.day >= pays[members[0]].day && members.some(r => vid[r] === creditVid[k]));
      if (credit >= 0) spent.add(credit);
      return {
        id: members.map(r => pays[r].key ?? pays[r].row).join('-'), payments: members.map(r => pays[r]), p: best.p, levels: best.levels, excess,
        recovered: credit >= 0 ? credits[credit] : null,
        evidence: NAMES.flatMap((f, k) => (best.levels[k] < 0 ? [] : [{
          label: FEATURES[f].levels[best.levels[k]],
          bits: Math.log2(model.m[f][best.levels[k]] / model.u[f][best.levels[k]]),
        }])),
      };
    }).sort((a, b) => b.excess * b.p - a.excess * a.p);

    found.forEach(c => { c.cause = causeOf(c); });
    return { cases: found, alerts: alerts(pays, vid, bank, near), compared: list.length, spend: pays.reduce((s, p) => s + p.cents, 0), payments: pays.length, vendors: new Set(vid).size };
  }

  const CAUSES = {
    files: ['Paid through two systems', 'Pick one system for each vendor, and check the other before paying.'],
    names: ['Vendor listed under two names', 'Merge the two vendor records so the next bill lands in one place.'],
    number: ['Invoice number typed differently', 'Enter invoice numbers exactly as printed, with nothing added.'],
    amount: ['Amount typed wrongly, then paid again', 'Correct a wrong payment instead of entering a new one.'],
    blank: ['Entered without an invoice number', 'Make the invoice number a required field.'],
    same: ['Same invoice entered again', 'Turn on the duplicate invoice warning in your accounting software.'],
  };
  function causeOf({ payments }) {
    const differs = read => new Set(payments.map(read)).size > 1;
    // Two files covering the same months are two systems; January to June and July to December are not.
    const sameMonths = (a, b) => Math.min(a[1], b[1]) - Math.max(a[0], b[0]) >= Math.min(a[1] - a[0], b[1] - b[0]) / 2;
    const paid = payments.filter(p => p.span && !p.planned);
    if (paid.some(p => p.file !== paid[0].file && sameMonths(p.span, paid[0].span))) return 'files';
    if (differs(p => p.vendor.toLowerCase().replace(/\s+/g, ' '))) return 'names';
    if (payments.some(p => !p.invoice)) return 'blank';
    if (differs(p => p.invoice)) return 'number';
    return differs(p => p.cents) ? 'amount' : 'same';
  }

  // Past answers, whether from this browser or a learning file someone sent, are only used if well formed.
  function cleanLabels(list) {
    return (Array.isArray(list) ? list : []).filter(l => l && typeof l.dup === 'boolean' && Array.isArray(l.levels) && l.levels.length === NAMES.length
      && l.levels.every((v, k) => Number.isInteger(v) && v >= -1 && v < FEATURES[NAMES[k]].m.length)).slice(0, 5000).map(l => ({ levels: l.levels, dup: l.dup }));
  }

  // Plain rules for payments that are odd without being duplicates.
  function alerts(pays, vid, bank, near) {
    const out = [];
    const byVendor = groupBy(pays, (_, i) => vid[i]);
    byVendor.forEach((rows, v) => {
      // A new name one letter away from a vendor you already pay, with other bank details, is a classic fraud.
      const first = rows.find(r => bank[r]);
      if (first !== undefined) for (const [w, level] of near[v]) {
        const known = (byVendor.get(w) || []).filter(r => r < rows[0] && bank[r]);
        if (level !== 1 || known.length < 3 || known.some(r => bank[r] === bank[first])) continue;
        out.push({ kind: 'Imitates a vendor you already pay', payment: pays[first], why: `The name is almost the same as ${pays[known[0]].vendor}, but the bank account is different. Call the vendor on a number you already had before paying.` });
        break;
      }
      const amounts = groupBy(rows, r => pays[r].cents);
      amounts.forEach((hits, cents) => {
        if (hits.length < 3) return;
        for (const factor of [10, 100]) for (const k of amounts.get(cents * factor) || [])
          out.push({ kind: 'Extra zero', payment: pays[rows[k]], why: `This vendor is normally paid 1/${factor} of this amount.` });
      });
      let usual = '', streak = 0;
      for (const r of rows) {
        if (!bank[r]) continue;
        if (bank[r] === usual) { streak++; continue; }
        if (streak >= 3) out.push({ kind: 'Bank details changed', payment: pays[r], why: `The previous ${streak} payments went to a different account. Confirm the change by phone, using a number you already had.` });
        usual = bank[r]; streak = 1;
      }
    });
    groupBy(pays, (_, i) => bank[i] || null).forEach(rows => {
      const other = rows.find(r => vid[r] !== vid[rows[0]] && !near[vid[rows[0]]].has(vid[r]));
      if (other !== undefined) out.push({ kind: 'Two vendors, one bank account', payment: pays[other], why: `The same account is also used for ${pays[rows[0]].vendor}.` });
    });
    return out.sort((a, b) => b.payment.cents - a.payment.cents);
  }

  root.PaidTwice = { parseCSV, parseAmount, usesDecimalComma, parseDate, dateOrder, findHeader, guessColumns, toPayments, merge, cleanLabels, CAUSES, normVendor, normInvoice, invoiceLevel, scan, ROLES };
})(globalThis);
