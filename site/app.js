(function () {
  'use strict';
  const P = globalThis.PaidTwice;
  const $ = id => document.getElementById(id);
  const FREE = 3;

  // Everything from a ledger goes through here as text, never as HTML.
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (v !== false && v !== undefined) el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
    return el;
  }

  const state = { table: null, header: 0, map: {}, order: '', symbol: '', file: '', isSample: false, licence: null, scan: null, seen: new Map() };
  const money = cents => state.symbol + (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const date = day => new Date(day * 864e5).toLocaleDateString(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

  // ---------- verdicts: what the user told us, kept in this browser as row numbers and clue codes, no ledger data ----------

  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  };
  const allVerdicts = store.get('paidtwice-verdicts') || {};
  const verdicts = () => (allVerdicts[state.file] ||= {});
  const labels = () => Object.entries(allVerdicts).filter(([f]) => state.isSample === (f === 'sample')).flatMap(([, v]) => Object.values(v));

  async function fingerprint(buffer) {
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    return [...new Uint8Array(hash)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  // ---------- licence: checked offline against the public key ----------

  async function readLicence(key) {
    const wrong = { error: 'That key is not valid. Copy the whole key from your receipt, starting with PT-.' };
    try {
      const algo = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
      const pub = await crypto.subtle.importKey('jwk', globalThis.LICENCE_PUBLIC_KEY, algo, false, ['verify']);
      const text = key.replace(/\s/g, '').replace(/^PT-/, '').replace(/-/g, '+').replace(/_/g, '/');
      const bytes = Uint8Array.from(atob(text), c => c.charCodeAt(0)), body = bytes.slice(0, 8);
      if (!await crypto.subtle.verify(algo, pub, bytes.slice(8), body)) return wrong;
      const licence = { until: new Date((body[1] * 256 + body[2]) * 864e5).toISOString().slice(0, 10) };
      return Date.parse(licence.until) + 864e5 < Date.now() ? { error: `This key ran out on ${licence.until}. Buy a new one to keep every finding open.` } : { licence };
    } catch { return wrong; }
  }
  // shortcut: a determined person can patch the check out of client-side code, move the scan to a server if piracy ever costs real sales.
  const unlocked = () => state.isSample || state.licence;

  // ---------- loading ----------

  function say(text) { $('message').textContent = text; $('message').hidden = !text; }

  function begin(table, file, isSample) {
    if (table.filter(r => r.some(v => String(v).trim())).length < 2) throw new Error('This file has no rows to scan. Export the payments list again and check it opens with data in it.');
    Object.assign(state, { table, file, isSample, order: '', seen: new Map(), header: P.findHeader(table) });
    state.map = P.guessColumns(table, state.header);
    const found = table.slice(1, 200).flat().join(' ').match(/[$€£₹¥]/);
    state.symbol = isSample ? '$' : found ? found[0] : '';
    say('');
    const missing = ['vendor', 'amount', 'date'].filter(r => state.map[r] === undefined);
    if (missing.length) return showSetup(`We could not tell which column holds the ${missing.join(' and the ')}. Pick it below.`);
    const { ambiguousDates } = P.toPayments(table, state.header, state.map);
    if (ambiguousDates) return showSetup('The dates could be day first or month first. Choose which, so the gaps between payments are right.');
    run();
  }

  async function openFile(file) {
    if (!file) return;
    say('Reading your file.');
    try {
      const buffer = await file.arrayBuffer();
      begin(await globalThis.readTable(buffer), await fingerprint(buffer), false);
    } catch (e) { say(e.message); }
  }

  const ROLE_NAMES = { vendor: 'Vendor name', amount: 'Amount paid', date: 'Payment date', invoice: 'Invoice number (optional)', bank: 'Vendor bank account (optional)' };

  function columnFields() {
    const sampleValue = c => { const r = state.table.slice(state.header + 1, state.header + 30).find(x => String(x[c] ?? '').trim()); return r ? String(r[c]).slice(0, 24) : 'empty'; };
    const width = Math.max(...state.table.slice(state.header, state.header + 30).map(r => r.length));
    const selects = Object.entries(ROLE_NAMES).map(([role, label]) => h('label', {}, label, h('select', { name: role },
      h('option', { value: '' }, 'Not in this file'),
      Array.from({ length: width }, (_, c) => h('option', { value: c, selected: state.map[role] === c }, `${state.table[state.header][c] || 'Column ' + (c + 1)} (${sampleValue(c)})`)))));
    return [...selects,
      h('label', {}, 'Date order', h('select', { name: 'order' }, [['', 'Work it out'], ['dmy', 'Day first, 31/12/2026'], ['mdy', 'Month first, 12/31/2026']].map(([v, t]) => h('option', { value: v, selected: v === state.order }, t)))),
      h('label', {}, 'Currency symbol', h('input', { type: 'text', name: 'symbol', maxlength: 4, value: state.symbol })),
      h('button', { class: 'main', type: 'submit' }, 'Scan payments')];
  }

  function onColumns(e) {
    e.preventDefault();
    const data = new FormData(e.target);
    const map = {};
    for (const role of P.ROLES) if (data.get(role) !== '') map[role] = +data.get(role);
    if (['vendor', 'amount', 'date'].some(r => map[r] === undefined)) { $('setup-note').textContent = 'Vendor name, amount paid and payment date are all needed.'; return; }
    Object.assign(state, { map, order: data.get('order'), symbol: data.get('symbol').trim(), seen: new Map() });
    run();
  }

  function show(which) {
    for (const id of ['start', 'setup', 'results']) $(id).hidden = id !== which;
    $('about').hidden = which !== 'start';
    scrollTo({ top: 0, behavior: 'instant' });
  }

  function showSetup(note) {
    $('setup-note').textContent = note;
    $('columns').replaceChildren(...columnFields());
    show('setup');
    $('setup-title').focus();
  }

  function run() {
    state.read = P.toPayments(state.table, state.header, state.map, state.order);
    if (!state.read.payments.length) return showSetup('No payments could be read with these columns. Check the amount and date choices.');
    rescan();
    show('results');
    $('found').focus();
  }

  function rescan() {
    state.scan = P.scan(state.read.payments, labels());
    // A dismissed case can drop out of the new scan; keep it so the answer can still be changed.
    state.scan.cases.forEach(c => state.seen.set(c.id, c));
    for (const id of Object.keys(verdicts())) if (state.seen.has(id) && !state.scan.cases.some(c => c.id === id)) state.scan.cases.push(state.seen.get(id));
    render();
  }

  // ---------- results ----------

  function slip(p, i, first) {
    const differs = (k, v) => (first && String(p[k]) !== String(first[k]) ? h('mark', {}, v) : v);
    return h('div', { class: i ? 'slip copy' : 'slip' },
      h('div', { class: 'slip-vendor' }, differs('vendor', p.vendor)),
      h('span', { class: 'stamp' }, i ? 'Paid again' : 'Paid'),
      h('dl', {},
        h('div', {}, h('dt', {}, 'Invoice'), h('dd', {}, differs('invoice', p.invoice || 'none given'))),
        h('div', {}, h('dt', {}, 'Paid on'), h('dd', {}, date(p.day))),
        p.row && h('div', {}, h('dt', {}, 'Row in your file'), h('dd', {}, p.row)),
        h('div', {}, h('dt', {}, 'Amount'), h('dd', { class: 'money' }, differs('cents', money(p.cents))))));
  }
  const slips = c => c.payments.map((p, i) => slip(p, i, i ? c.payments[0] : null));

  function odds(bits) {
    const x = 2 ** Math.abs(bits);
    if (x < 1.4) return 'tells us little here';
    return `${x > 1000 ? 'over 1,000' : x < 10 ? x.toFixed(1) : Math.round(x)} times likelier ${bits > 0 ? 'in a double payment' : 'in a coincidence'}`;
  }

  function clueTable(c) {
    return h('table', { class: 'clues' }, h('caption', {}, 'Clues against and for a double payment'), h('tbody', {},
      c.evidence.slice().sort((a, b) => b.bits - a.bits).map(e => {
        const bar = h('i', { class: e.bits > 0 ? 'for' : 'against' });
        bar.style.width = Math.min(50, Math.abs(e.bits) * 5) + '%';
        return h('tr', {}, h('th', { scope: 'row' }, e.label), h('td', { class: 'meter' }, h('span', { class: 'track', 'aria-hidden': 'true' }, bar)), h('td', { class: 'odds' }, odds(e.bits)));
      })));
  }

  const strongest = c => c.evidence.reduce((a, b) => (b.bits > a.bits ? b : a)).label;
  const percent = p => (p > 0.99 ? 'over 99' : Math.round(p * 100)) + '% likely';

  function letter(c) {
    const nums = [...new Set(c.payments.map(p => p.invoice).filter(Boolean))];
    return `Subject: Duplicate payment${nums.length ? ', invoice ' + nums[0] : ''}\n\nHello,\n\nOur records show that we paid the same bill more than once:\n\n${c.payments.map(p => `  ${date(p.day)}   ${money(p.cents)}   ${p.invoice ? 'invoice ' + p.invoice : 'no invoice number'}`).join('\n')}\n\nCould you check your side and either refund ${money(c.excess)} or confirm it as a credit on our account? If these were separate bills, please send copies of both so we can correct our records.\n\nThank you`;
  }

  async function copyLetter(e, c) {
    const button = e.currentTarget;
    try { await navigator.clipboard.writeText(letter(c)); button.textContent = 'Copied'; }
    catch { button.after(h('textarea', { rows: 12, readonly: true, 'aria-label': 'Refund email' }, letter(c))); button.remove(); }
  }

  function decide(c, dup) {
    const v = verdicts();
    if (v[c.id] && v[c.id].dup === dup) delete v[c.id]; else v[c.id] = { levels: c.levels, dup };
    if (!state.isSample && !store.set('paidtwice-verdicts', allVerdicts)) alert('This browser is not saving your answers. Download the report before you close the page.');
    const openIds = [...document.querySelectorAll('.case[open]')].map(d => d.dataset.id).filter(id => id !== c.id);
    const y = scrollY;
    rescan();
    document.querySelectorAll('.case').forEach(d => { d.open = openIds.includes(d.dataset.id); });
    scrollTo({ top: y, behavior: 'instant' });
    const now = [...document.querySelectorAll('.case')].find(d => d.dataset.id === c.id);
    (now ? now.querySelector('summary') : $('found')).focus({ preventScroll: true });
  }

  function caseView(c) {
    const verdict = verdicts()[c.id];
    return h('details', { class: 'case', 'data-id': c.id },
      h('summary', {}, h('span', { class: 'who' }, c.payments[0].vendor), h('span', { class: 'clue' }, strongest(c)), h('span', { class: 'sum' }, money(c.excess)), h('span', { class: 'sure' }, percent(c.p))),
      h('div', { class: 'open' },
        h('div', { class: 'slips' }, slips(c)),
        c.recovered && h('p', {}, `A credit of ${money(-c.recovered.cents)} on ${date(c.recovered.day)} (row ${c.recovered.row}) already covers this.`),
        clueTable(c),
        h('div', { class: 'actions' },
          h('button', { type: 'button', 'aria-pressed': String(verdict?.dup === true), onclick: () => decide(c, true) }, 'Paid twice'),
          h('button', { type: 'button', 'aria-pressed': String(verdict?.dup === false), onclick: () => decide(c, false) }, 'Not a duplicate'),
          h('button', { type: 'button', class: 'main', onclick: e => copyLetter(e, c) }, 'Copy refund email'))));
  }

  function group(title, note, cases, open) {
    if (!cases.length) return null;
    return h('section', { class: 'group' }, h('h3', {}, title), note && h('p', { class: 'fine' }, note),
      h('div', { class: 'cases' }, cases.map(c => (open.has(c.id) ? caseView(c)
        : h('div', { class: 'case locked' }, h('span', { class: 'who' }, 'Vendor hidden'), h('span', { class: 'clue' }, strongest(c)), h('span', { class: 'sum' }, money(c.excess)), h('span', { class: 'sure' }, percent(c.p)))))));
  }

  function sortCases() {
    const v = verdicts(), out = { confirmed: [], likely: [], possible: [], returned: [], dismissed: [] };
    for (const c of state.scan.cases) {
      const said = v[c.id]?.dup;
      out[said === false ? 'dismissed' : c.recovered ? 'returned' : said ? 'confirmed' : c.p >= 0.5 ? 'likely' : 'possible'].push(c);
    }
    return out;
  }

  function render() {
    const s = state.scan, g = sortCases();
    const owed = [...g.confirmed, ...g.likely], total = owed.reduce((n, c) => n + c.excess, 0);
    // Once opened for free a case stays open, so answering one does not shuffle the free three.
    if (!state.freeIds || state.freeFile !== state.file) { state.freeIds = [...owed, ...g.possible].slice(0, FREE).map(c => c.id); state.freeFile = state.file; }
    const open = new Set(unlocked() ? s.cases.map(c => c.id) : state.freeIds);
    const hidden = s.cases.filter(c => !open.has(c.id)).length;
    const { skipped } = state.read;

    $('results').replaceChildren(...[
      h('div', { class: 'verdict' },
        h('h2', { id: 'found', tabindex: -1 }, owed.length ? `You may have paid ${money(total)} twice.` : g.possible.length ? `Nothing certain, but ${count(g.possible.length, 'match', 'matches')} to check.` : 'No double payments found.'),
        h('p', { class: 'lead' }, owed.length
          ? `${count(owed.length, 'likely double payment')} among ${count(s.payments, 'payment')} to ${count(s.vendors, 'vendor')}. Open one to see the two payments and the reasons.`
          : `We checked ${count(s.payments, 'payment')} to ${count(s.vendors, 'vendor')}. ${g.possible.length ? 'These could be double payments or two real bills. Look at each one before you act.' : 'Scan again next month to keep it that way.'}`),
        skipped > 0 && h('p', { class: 'fine' }, `${count(skipped, 'row')} could not be read as a payment (totals, blanks or missing dates) and ${skipped === 1 ? 'was' : 'were'} left out.`),
        state.map.invoice === undefined && h('p', { class: 'message' }, 'This file has no invoice numbers, so matches are listed for you to check and not counted as found. Export it again with the invoice number column for a much better answer.'),
        h('div', { class: 'actions' },
          unlocked() && s.cases.length > 0 && h('button', { type: 'button', class: 'main', onclick: download }, 'Download report'),
          h('button', { type: 'button', onclick: () => { $('file').value = ''; show('start'); } }, 'Scan another file'))),
      hidden > 0 && h('div', { class: 'upsell' }, h('h3', {}, `${count(hidden, 'more finding')} to open`),
        h('p', {}, `The first ${FREE} are yours for free. A licence opens the rest and lets you download the report.`),
        h('div', { class: 'actions' }, buy('company', 'main'), h('button', { type: 'button', onclick: openLicence }, 'Enter licence key'))),
      group('Confirmed by you', '', g.confirmed, open),
      group('Likely double payments', '', g.likely, open),
      group('Worth a second look', 'Weaker matches, not counted in the total.', g.possible, open),
      group('Already returned', 'Paid twice, but the vendor has credited the money back.', g.returned, open),
      group('Not duplicates', 'You ruled these out. The model has learned from them.', g.dismissed, open),
      s.alerts.length > 0 && h('section', { class: 'group' }, h('h3', {}, 'Other payments to check'),
        h('ul', { class: 'alerts' }, s.alerts.slice(0, unlocked() ? 200 : FREE).map(a => h('li', {}, h('strong', {}, `${a.kind}: `), `${a.payment.vendor}, ${money(a.payment.cents)} on ${date(a.payment.day)} (row ${a.payment.row}). ${a.why}`)))),
      h('details', { class: 'columns' }, h('summary', {}, 'Change columns, date order or currency'), h('form', { onsubmit: onColumns }, columnFields())),
    ].filter(Boolean));
  }

  function download() {
    // A leading = + - @ would run as a formula when the report is opened in Excel.
    const cell = v => { const s = String(v); return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; };
    const g = sortCases();
    const names = { confirmed: 'Confirmed', likely: 'Likely', possible: 'Weak match', returned: 'Already returned', dismissed: 'Not a duplicate' };
    const rows = [['Status', 'Case', 'Likelihood %', 'Overpaid', 'Vendor', 'Invoice', 'Payment date', 'Amount', 'Row in file', 'Main clue']];
    for (const [k, list] of Object.entries(g)) list.forEach(c => c.payments.forEach((p, i) =>
      rows.push([names[k], c.id, Math.round(c.p * 100), i ? '' : (c.excess / 100).toFixed(2), p.vendor, p.invoice, new Date(p.day * 864e5).toISOString().slice(0, 10), (p.cents / 100).toFixed(2), p.row, strongest(c)])));
    const url = URL.createObjectURL(new Blob(['\uFEFF' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
    h('a', { href: url, download: 'paidtwice-report.csv' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------- page wiring ----------

  function buy(plan, cls = '') {
    const { price, url } = globalThis.STORE[plan];
    return url ? h('a', { class: `button ${cls}`, href: url, target: '_blank', rel: 'noopener noreferrer' }, `Buy for ${price} a year`) : h('span', { class: 'fine' }, 'On sale soon');
  }
  function openLicence() { $('key-message').hidden = true; $('licence').showModal(); }

  for (const plan of ['company', 'firm']) $('buy-' + plan).append(h('span', { class: 'cost' }, globalThis.STORE[plan].price), buy(plan));
  $('hero-slips').append(...slips({ payments: [
    { vendor: 'Kestrel Logistics Ltd', invoice: 'INV-20417', day: 20516, cents: 481720 },
    { vendor: 'KESTREL LOGISTIC', invoice: '20417', day: 20531, cents: 481720 },
  ] }));
  $('file').addEventListener('change', e => openFile(e.target.files[0]));
  $('sample').addEventListener('click', () => begin(globalThis.sampleLedger().table, 'sample', true));
  $('columns').addEventListener('submit', onColumns);
  addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
  addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
  addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('over'); openFile(e.dataTransfer.files[0]); });
  document.querySelectorAll('.bar a').forEach(a => a.addEventListener('click', () => show('start')));
  $('open-licence').addEventListener('click', openLicence);
  $('key-save').addEventListener('click', async () => {
    const { licence, error } = await readLicence($('key').value);
    $('key-message').textContent = error || ''; $('key-message').hidden = !error;
    if (error) return;
    store.set('paidtwice-licence', $('key').value.trim());
    unlock(licence);
    $('licence').close();
  });
  function unlock(licence) {
    state.licence = licence;
    $('open-licence').textContent = `Licensed until ${licence.until}`;
    if (state.scan) render();
  }
  const saved = store.get('paidtwice-licence');
  if (saved) readLicence(saved).then(r => r.licence && unlock(r.licence));
})();
