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

  // A source is one loaded file: { name, key, planned, table, header, map, order, ready, read }.
  const state = { sources: [], symbol: '', licence: null, scan: null, repeated: 0, seen: new Map(), freeIds: [], freeFor: '' };
  const isSample = () => state.sources.some(s => s.key.startsWith('sample'));
  const checking = () => state.sources.some(s => s.planned);
  const today = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 6e4) / 864e5);
  const money = (cents, currency) => {
    const n = (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return currency ? `${n}\u00a0${currency}` : state.symbol + n;
  };
  const date = day => new Date(day * 864e5).toLocaleDateString(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

  // ---------- answers: what the user told us, kept in this browser as row numbers and clue codes, no ledger data ----------

  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  };
  const answers = store.get('paidtwice-answers') || {}; // case id -> { levels, dup, back }
  let learned = P.cleanLabels(store.get('paidtwice-learned')); // from a learning file
  const ownLabels = () => P.cleanLabels(Object.entries(answers).filter(([id]) => !id.startsWith('sample')).map(([, a]) => a));
  const labels = () => (isSample() ? Object.values(answers).filter((_, i) => Object.keys(answers)[i].startsWith('sample')) : [...ownLabels(), ...learned]);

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
  const unlocked = () => isSample() || state.licence;

  // ---------- loading ----------

  function say(text) { $('message').textContent = text; $('message').hidden = !text; }

  function addSource(table, name, key, planned) {
    if (table.filter(r => r.some(v => String(v).trim())).length < 2) throw new Error('it has no rows to scan. Export it again and check it opens with data in it.');
    if (state.sources.some(s => s.key === key)) throw new Error('it is already loaded.');
    const header = P.findHeader(table);
    const symbol = table.slice(1, 200).flat().join(' ').match(/[$€£₹¥]/);
    state.symbol ||= symbol ? symbol[0] : '';
    state.sources.push({ table, name, key, planned, header, map: P.guessColumns(table, header), order: '', ready: false });
  }

  async function openFiles(files, { planned = false, fresh = false } = {}) {
    if (!files.length) return;
    say('Reading your files.');
    // Work on copies until something has loaded, so a bad file never wipes a good scan.
    const before = state.sources, symbol = state.symbol, problems = [];
    state.sources = fresh ? [] : before.filter(s => !(planned && s.planned));
    if (fresh) state.symbol = '';
    const kept = state.sources.length;
    for (const file of files) {
      try {
        const buffer = await file.arrayBuffer();
        addSource(await globalThis.readTable(buffer), file.name, await fingerprint(buffer), planned);
      } catch (e) { problems.push(`${file.name} was not loaded: ${e.message}`); }
    }
    say(problems.join(' '));
    if (state.sources.length === kept) { state.sources = before; state.symbol = symbol; return; }
    next();
  }

  function openSample(planned) {
    const s = globalThis.sampleLedger();
    if (!planned) Object.assign(state, { sources: [], symbol: '$' });
    addSource(planned ? s.run : s.table, planned ? 'Next payment run' : 'Sample ledger', planned ? 'sample-run' : 'sample', planned);
    say('');
    next();
  }

  // Asks about any file whose columns or dates are unclear, then scans.
  function next() {
    const s = state.sources.find(x => !x.ready);
    if (!s) return run();
    const missing = needed(s).filter(r => s.map[r] === undefined);
    if (missing.length) return showSetup(s, `We could not tell which column holds the ${missing.join(' and the ')}. Pick it below.`);
    if (P.toPayments(s.table, s.header, s.map).ambiguousDates) return showSetup(s, 'The dates could be day first or month first. Choose which, so the gaps between payments are right.');
    s.ready = true;
    next();
  }
  const needed = s => (s.planned ? ['vendor', 'amount'] : ['vendor', 'amount', 'date']);

  const ROLE_NAMES = { vendor: 'Vendor name', amount: 'Amount paid', date: 'Payment date', invoice: 'Invoice number (optional)', bank: 'Vendor bank account (optional)',
    credit: 'Money received (optional)', currency: 'Currency (optional)', status: 'Payment status (optional)' };

  function columnFields(s) {
    const rows = s.table.slice(s.header, s.header + 30);
    const sampleValue = c => { const r = rows.slice(1).find(x => String(x[c] ?? '').trim()); return r ? String(r[c]).slice(0, 24) : 'empty'; };
    const width = Math.max(...rows.map(r => r.length));
    const selects = Object.entries(ROLE_NAMES).map(([role, label]) => h('label', {}, s.planned && role === 'date' ? 'Payment date (optional)' : label, h('select', { name: role },
      h('option', { value: '' }, 'Not in this file'),
      Array.from({ length: width }, (_, c) => h('option', { value: c, selected: s.map[role] === c }, `${rows[0][c] || 'Column ' + (c + 1)} (${sampleValue(c)})`)))));
    return [...selects,
      h('label', {}, 'Date order', h('select', { name: 'order' }, [['', 'Work it out'], ['dmy', 'Day first, 31/12/2026'], ['mdy', 'Month first, 12/31/2026']].map(([v, t]) => h('option', { value: v, selected: v === s.order }, t)))),
      h('label', {}, 'Currency symbol', h('input', { type: 'text', name: 'symbol', maxlength: 4, value: state.symbol })),
      h('button', { class: 'main', type: 'submit' }, 'Scan payments')];
  }

  function onColumns(e, s) {
    e.preventDefault();
    const data = new FormData(e.target), map = {};
    for (const role of P.ROLES) if (data.get(role) !== '') map[role] = +data.get(role);
    if (needed(s).some(r => map[r] === undefined)) return showSetup(s, s.planned ? 'Vendor name and amount are both needed.' : 'Vendor name, amount paid and payment date are all needed.');
    Object.assign(s, { map, order: data.get('order'), ready: true });
    state.symbol = data.get('symbol').trim();
    next();
  }

  function show(which) {
    for (const id of ['start', 'setup', 'results']) $(id).hidden = id !== which;
    $('about').hidden = which !== 'start';
    scrollTo({ top: 0, behavior: 'instant' });
  }

  function showSetup(s, note) {
    s.ready = false;
    $('setup-title').textContent = `Match the columns in ${s.name}`;
    $('setup-note').textContent = note;
    $('columns').replaceChildren(...columnFields(s));
    $('columns').onsubmit = e => onColumns(e, s);
    show('setup');
    $('setup-title').focus();
  }

  function run() {
    for (const s of state.sources) {
      s.read = P.toPayments(s.table, s.header, s.map, s.order, s.planned ? today() : undefined);
      if (!s.read.payments.length) return showSetup(s, 'No payments could be read with these columns. Check the amount and date choices.');
    }
    const { payments, repeated } = P.merge(state.sources.map(s => ({ name: s.name, key: s.key, planned: s.planned, payments: s.read.payments })));
    Object.assign(state, { payments, repeated, seen: new Map() });
    rescan();
    show('results');
    $('found').focus();
  }

  function rescan() {
    const s = state.scan = P.scan(state.payments, labels());
    // While checking a payment run, only what is about to go out matters.
    if (checking()) {
      s.cases = s.cases.filter(c => c.payments.some(p => p.planned));
      s.alerts = s.alerts.filter(a => a.payment.planned);
    }
    // A dismissed case can drop out of the new scan; keep it so the answer can still be changed.
    s.cases.forEach(c => state.seen.set(c.id, c));
    for (const [id, c] of state.seen) if (answers[id] && !s.cases.some(x => x.id === id)) s.cases.push(c);
    render();
  }

  // ---------- results ----------

  function slip(p, i, first) {
    const differs = (k, v) => (first && String(p[k]) !== String(first[k]) ? h('mark', {}, v) : v);
    return h('div', { class: i || p.planned ? 'slip copy' : 'slip' },
      h('div', { class: 'slip-vendor' }, differs('vendor', p.vendor)),
      h('span', { class: 'stamp' }, p.planned ? 'Not paid yet' : i ? 'Paid again' : 'Paid'),
      h('dl', {},
        h('div', {}, h('dt', {}, 'Invoice'), h('dd', {}, differs('invoice', p.invoice || 'none given'))),
        h('div', {}, h('dt', {}, p.planned ? 'Due to go out' : 'Paid on'), h('dd', {}, date(p.day))),
        p.row && h('div', {}, h('dt', {}, 'Found in'), h('dd', {}, where(p))),
        h('div', {}, h('dt', {}, 'Amount'), h('dd', { class: 'money' }, differs('cents', money(p.cents, p.currency))))));
  }
  const where = p => (state.sources.length > 1 ? `${p.file}, row ${p.row}` : `row ${p.row}`);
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

  const isPlanned = c => c.payments.some(p => p.planned);
  const cause = c => P.CAUSES[c.cause][0];
  const owedOn = c => money(c.excess, c.payments[0].currency);
  const strongest = c => c.evidence.reduce((a, b) => (b.bits > a.bits ? b : a)).label;
  const percent = p => (p > 0.99 ? 'over 99' : Math.round(p * 100)) + '% likely';

  function letter(cases) {
    const lines = c => c.payments.map(p => `  ${date(p.day)}   ${money(p.cents, p.currency)}   ${p.invoice ? 'invoice ' + p.invoice : 'no invoice number'}`).join('\n');
    const number = cases[0].payments.find(p => p.invoice)?.invoice, many = cases.length > 1;
    return `Subject: ${many ? `${cases.length} duplicate payments` : `Duplicate payment${number ? ', invoice ' + number : ''}`}\n\nHello,\n\nOur records show that we paid ${many ? 'these bills' : 'the same bill'} more than once:\n\n${cases.map(c => lines(c) + (many ? `\n  Overpaid: ${owedOn(c)}` : '')).join('\n\n')}\n\nCould you check your side and either refund ${sums(cases)} or confirm it as a credit on our account? If any of these were separate bills, please send copies so we can correct our records.\n\nThank you`;
  }

  async function copyLetter(e, cases) {
    const button = e.currentTarget, text = letter(cases);
    try { await navigator.clipboard.writeText(text); button.textContent = 'Copied'; }
    catch { button.after(h('textarea', { rows: 12, readonly: true, 'aria-label': 'Refund email' }, text)); button.remove(); }
  }

  function decide(c, change) {
    const a = answers[c.id] || { levels: c.levels };
    // Pressing the chosen button again takes the answer back.
    const same = Object.entries(change).every(([k, v]) => a[k] === v);
    if (same && 'back' in change) delete a.back; else if (same) delete a.dup; else Object.assign(a, change);
    if (a.dup !== true) delete a.back;
    if (a.dup === undefined) delete answers[c.id]; else answers[c.id] = a;
    const own = Object.fromEntries(Object.entries(answers).filter(([id]) => !id.startsWith('sample')));
    if (!isSample() && !store.set('paidtwice-answers', own)) say('This browser is not saving your answers. Download the report before you close the page.');
    const openIds = [...document.querySelectorAll('.case[open]')].map(d => d.dataset.id).filter(id => id !== c.id);
    const y = scrollY;
    rescan();
    document.querySelectorAll('.case').forEach(d => { d.open = openIds.includes(d.dataset.id); });
    scrollTo({ top: y, behavior: 'instant' });
    const now = [...document.querySelectorAll('.case')].find(d => d.dataset.id === c.id);
    (now ? now.querySelector('summary') : $('found')).focus({ preventScroll: true });
  }

  function caseView(c) {
    const a = answers[c.id] || {}, planned = isPlanned(c), vendor = P.normVendor(c.payments[0].vendor);
    const others = state.claims.filter(x => P.normVendor(x.payments[0].vendor) === vendor);
    const choice = (label, on, change) => h('button', { type: 'button', 'aria-pressed': String(on), onclick: () => decide(c, change) }, label);
    return h('details', { class: 'case', 'data-id': c.id },
      h('summary', {}, h('span', { class: 'who' }, c.payments[0].vendor), h('span', { class: 'clue' }, cause(c)), h('span', { class: 'sum' }, owedOn(c)), h('span', { class: 'sure' }, percent(c.p))),
      h('div', { class: 'open' },
        h('div', { class: 'slips' }, slips(c)),
        c.recovered && h('p', {}, `A credit of ${money(-c.recovered.cents, c.recovered.currency)} on ${date(c.recovered.day)} (${where(c.recovered)}) ${planned ? 'cancelled the earlier payment, so paying again may be right.' : 'already covers this.'}`),
        clueTable(c),
        h('div', { class: 'actions' },
          choice(planned ? 'Hold it' : 'Paid twice', a.dup === true, { dup: true }),
          choice(planned ? 'Safe to pay' : 'Not a duplicate', a.dup === false, { dup: false }),
          !planned && !c.recovered && choice('Money is back', a.back === true, { dup: true, back: true }),
          !planned && h('button', { type: 'button', class: 'main', onclick: e => copyLetter(e, [c]) }, 'Copy refund email'),
          !planned && others.length > 1 && others.includes(c) && h('button', { type: 'button', onclick: e => copyLetter(e, others) }, `Copy one email for this vendor's ${others.length} double payments`))));
  }

  function group(title, note, cases, open) {
    if (!cases.length) return null;
    return h('section', { class: 'group' }, h('h3', {}, title), note && h('p', { class: 'fine' }, note),
      h('div', { class: 'cases' }, cases.map(c => (open.has(c.id) ? caseView(c)
        : h('div', { class: 'case locked' }, h('span', { class: 'who' }, 'Vendor hidden'), h('span', { class: 'clue' }, cause(c)), h('span', { class: 'sum' }, owedOn(c)), h('span', { class: 'sure' }, percent(c.p)))))));
  }

  function sortCases() {
    const out = { confirmed: [], likely: [], possible: [], refunded: [], returned: [], dismissed: [] };
    for (const c of state.scan.cases) {
      const a = answers[c.id] || {};
      out[a.dup === false ? 'dismissed' : a.back ? 'refunded' : c.recovered ? 'returned' : a.dup ? 'confirmed' : c.p >= 0.5 ? 'likely' : 'possible'].push(c);
    }
    return out;
  }
  const total = cases => cases.reduce((n, c) => n + c.excess, 0);
  // Dollars and euros are never added together.
  const sums = cases => {
    const by = new Map();
    cases.forEach(c => { const k = c.payments[0].currency; by.set(k, (by.get(k) || 0) + c.excess); });
    return new Intl.ListFormat('en').format([...by].sort((a, b) => b[1] - a[1]).map(([k, n]) => money(n, k)));
  };

  const picker = (label, cls, options) => h('label', { class: 'button pick ' + cls }, label,
    h('input', { type: 'file', multiple: !options.planned, accept: '.csv,.tsv,.txt,.xlsx', onchange: e => openFiles([...e.target.files], options) }));

  function headline(g, owed) {
    const s = state.scan;
    if (checking()) {
      const n = state.payments.filter(p => p.planned).length, warn = s.alerts.length;
      return [owed.length ? `Hold ${sums(owed)} before it goes out.` : g.possible.length || warn ? 'Check these before you pay.' : 'This payment run looks clear.',
        `${owed.length ? count(owed.length, 'bill') + (owed.length === 1 ? ' looks' : ' look') + ' already paid' : 'No bill looks clearly paid already'} among ${count(n, 'payment')} waiting to go out${warn ? `, and ${count(warn, 'other warning')}` : ''}. Compared with ${count(s.payments - n, 'past payment')}.`];
    }
    const checked = `${count(s.payments, 'payment')} to ${count(s.vendors, 'vendor')}`;
    if (owed.length) return [`You may have paid ${sums(owed)} twice.`, `${count(owed.length, 'likely double payment')} among ${checked}. Open one to see the payments and the reasons.`];
    if (g.refunded.length) return [`You have ${sums(g.refunded)} back.`, `Every double payment we found among ${checked} is settled.`];
    if (g.possible.length) return [`Nothing certain, but ${count(g.possible.length, 'match', 'matches')} to check.`, `We checked ${checked}. These could be double payments or two real bills. Look at each one before you act.`];
    return ['No double payments found.', `We checked ${checked}. Scan again next month to keep it that way.`];
  }

  function causesView(cases) {
    const by = new Map();
    cases.forEach(c => { if (!by.has(c.cause)) by.set(c.cause, []); by.get(c.cause).push(c); });
    return h('section', { class: 'group' }, h('h3', {}, 'How it happened, and how to stop it'),
      h('table', { class: 'causes' },
        h('thead', {}, h('tr', {}, ['Cause', 'Times', 'Overpaid', 'What stops it'].map(t => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, [...by].sort((a, b) => total(b[1]) - total(a[1])).map(([k, list]) => h('tr', {},
          h('th', { scope: 'row' }, P.CAUSES[k][0]), h('td', {}, list.length), h('td', { class: 'sum' }, sums(list)), h('td', {}, P.CAUSES[k][1]))))));
  }

  function filesView() {
    return h('section', { class: 'group' }, h('h3', {}, 'Files in this scan'),
      state.sources.map(s => h('details', { class: 'columns' }, h('summary', {}, `${s.name}, ${count(s.read.payments.length, 'payment')}`),
        h('form', { onsubmit: e => onColumns(e, s) }, columnFields(s)))),
      !checking() && !isSample() && h('div', { class: 'actions' }, picker('Add more past payments', '', {})),
      !checking() && h('p', { class: 'fine' }, 'Bills often get paid twice through two systems. Add your card, bank and bill payment exports together to catch those.'));
  }

  function learningView() {
    const own = ownLabels().length;
    return h('section', { class: 'group' }, h('h3', {}, 'What it has learned from you'),
      h('p', {}, own + learned.length ? `${count(own, 'answer')} from you${learned.length ? ` and ${learned.length.toLocaleString()} from a learning file` : ''} now shape every scan in this browser.` : 'Nothing yet. Each time you answer "Paid twice" or "Not a duplicate", the next scan gets sharper.'),
      h('p', { class: 'fine' }, 'A learning file carries that experience to another computer or a colleague. It holds only patterns such as "same amount, different invoice number", never names, amounts or dates.'),
      h('div', { class: 'actions' },
        own + learned.length > 0 && h('button', { type: 'button', onclick: () => save('paidtwice-learning.json', JSON.stringify({ paidtwice: 1, answers: [...ownLabels(), ...learned] }), 'application/json') }, 'Save learning file'),
        h('label', { class: 'button pick' }, 'Load learning file', h('input', { type: 'file', accept: '.json', onchange: e => loadLearning(e.target.files[0]) })),
        learned.length > 0 && h('button', { type: 'button', onclick: () => useLearning([]) }, 'Forget loaded file')));
  }
  async function loadLearning(file) {
    let list = [];
    try { list = P.cleanLabels(JSON.parse(await file.text()).answers); } catch { /* reported below */ }
    if (!list.length) return say('That is not a PaidTwice learning file, or it has no answers in it.');
    useLearning(list);
  }
  // shortcut: loading replaces the last learning file, merge them if firms start pooling many.
  function useLearning(list) { learned = list; store.set('paidtwice-learned', list); say(''); rescan(); }

  function render() {
    const s = state.scan, g = sortCases(), check = checking();
    const owed = [...g.confirmed, ...g.likely];
    // Once opened for free a case stays open, so answering one does not shuffle the free three.
    const files = state.sources.map(x => x.key).join();
    if (state.freeFor !== files) Object.assign(state, { freeFor: files, freeIds: [...owed, ...g.possible].slice(0, FREE).map(c => c.id) });
    const open = new Set(unlocked() ? s.cases.map(c => c.id) : state.freeIds);
    state.claims = owed.filter(c => open.has(c.id)); // what a vendor can be asked to refund
    const hidden = s.cases.filter(c => !open.has(c.id)).length;
    const alertLimit = unlocked() ? 200 : FREE, hiddenAlerts = Math.max(0, s.alerts.length - alertLimit);
    const skipped = state.sources.reduce((n, x) => n + x.read.skipped, 0), cancelled = state.sources.reduce((n, x) => n + x.read.cancelled, 0);
    const noNumbers = state.sources.filter(x => x.map.invoice === undefined).map(x => x.name);
    const [title, lead] = headline(g, owed);

    const alerts = s.alerts.length > 0 && h('section', { class: 'group' }, h('h3', {}, check ? 'Warnings about this run' : 'Other payments to check'),
      h('ul', { class: 'alerts' }, s.alerts.slice(0, alertLimit).map(a => h('li', {}, h('strong', {}, `${a.kind}: `), `${a.payment.vendor}, ${money(a.payment.cents, a.payment.currency)} on ${date(a.payment.day)} (${where(a.payment)}). ${a.why}`))),
      hiddenAlerts > 0 && h('p', { class: 'fine' }, `A licence shows ${count(hiddenAlerts, 'more warning')}.`));

    $('results').replaceChildren(...[
      h('div', { class: 'verdict' },
        h('h2', { id: 'found', tabindex: -1 }, title),
        h('p', { class: 'lead' }, lead),
        !check && owed.length > 0 && g.refunded.length > 0 && h('p', {}, `${sums(g.refunded)} is already back.`),
        skipped > 0 && h('p', { class: 'fine' }, `${count(skipped, 'row')} could not be read as a payment (totals, blanks or missing dates) and ${skipped === 1 ? 'was' : 'were'} left out.`),
        cancelled > 0 && h('p', { class: 'fine' }, `${count(cancelled, 'payment')} marked as cancelled, failed or reversed ${cancelled === 1 ? 'was' : 'were'} left out.`),
        state.repeated > 0 && h('p', { class: 'fine' }, `${count(state.repeated, 'payment')} appeared in two exports that overlap, so ${state.repeated === 1 ? 'it was' : 'they were'} counted once.`),
        noNumbers.length > 0 && h('p', { class: 'message' }, `${noNumbers.join(' and ')} ${noNumbers.length === 1 ? 'has' : 'have'} no invoice numbers, so weaker matches are listed for you to check and not counted. Export again with the invoice number column for a much better answer.`),
        h('div', { class: 'actions' },
          unlocked() && s.cases.length > 0 && h('button', { type: 'button', class: 'main', onclick: download }, check ? 'Download hold list' : 'Download report'),
          check && h('button', { type: 'button', onclick: () => { state.sources = state.sources.filter(x => !x.planned); say(''); run(); } }, 'Back to past payments'),
          check && !isSample() && picker('Check another run', '', { planned: true }),
          h('button', { type: 'button', onclick: () => { $('file').value = ''; say(''); show('start'); } }, 'Start over'))),
      !check && h('section', { class: 'before' }, h('h3', {}, 'Stop the next one before it goes out'),
        h('p', {}, 'Add the payments you are about to make. We compare them with everything above and tell you which to hold, including changed bank details and names that imitate a real vendor.'),
        h('div', { class: 'actions' }, isSample() ? h('button', { type: 'button', class: 'main', onclick: () => openSample(true) }, 'Check a sample payment run') : picker('Check a payment run', 'main', { planned: true }))),
      hidden > 0 && h('div', { class: 'upsell' }, h('h3', {}, `${count(hidden, 'more finding')} to open`),
        h('p', {}, `The first ${FREE} are yours for free. A licence opens the rest and lets you download the report.`),
        h('div', { class: 'actions' }, buy('company', 'main'), h('button', { type: 'button', onclick: openLicence }, 'Enter licence key'))),
      check && alerts,
      group(check ? 'On hold' : 'Confirmed by you', '', g.confirmed, open),
      group(check ? 'Looks already paid' : 'Likely double payments', '', g.likely, open),
      group('Worth a second look', 'Weaker matches, not counted in the total.', g.possible, open),
      group('Money back', 'You marked these as refunded or credited.', g.refunded, open),
      group(check ? 'Earlier payment was refunded' : 'Already returned', check ? 'Paid before, but that money came back.' : 'Paid twice, but the vendor has credited the money back.', g.returned, open),
      group(check ? 'Safe to pay' : 'Not duplicates', 'You ruled these out. The model has learned from them.', g.dismissed, open),
      !check && owed.length > 1 && causesView([...owed, ...g.refunded, ...g.returned]),
      !check && alerts,
      filesView(),
      !isSample() && learningView(),
    ].filter(Boolean));
  }

  function save(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    h('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function download() {
    // A leading = + - @ would run as a formula when the report is opened in Excel.
    const cell = v => { const s = String(v); return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; };
    const g = sortCases();
    const check = checking();
    const names = check
      ? { confirmed: 'Hold', likely: 'Hold, looks already paid', possible: 'Check, weak match', refunded: 'Refunded', returned: 'Earlier payment refunded', dismissed: 'Safe to pay' }
      : { confirmed: 'Confirmed', likely: 'Likely', possible: 'Weak match', refunded: 'Money back', returned: 'Already returned', dismissed: 'Not a duplicate' };
    const rows = [['Status', 'Case', 'Likelihood %', check ? 'Hold' : 'Overpaid', 'Vendor', 'Invoice', 'Payment date', 'Amount', 'Currency', 'File', 'Row', 'Paid already', 'Cause', 'Main clue']];
    let n = 0;
    for (const [k, list] of Object.entries(g)) list.forEach(c => { n++; c.payments.forEach((p, i) =>
      rows.push([names[k], n, Math.round(c.p * 100), i ? '' : (c.excess / 100).toFixed(2), p.vendor, p.invoice, new Date(p.day * 864e5).toISOString().slice(0, 10), (p.cents / 100).toFixed(2), p.currency, p.file, p.row, p.planned ? 'No' : 'Yes', cause(c), strongest(c)])); });
    state.scan.alerts.forEach(({ kind, payment: p, why }) =>
      rows.push([kind, '', '', '', p.vendor, p.invoice, new Date(p.day * 864e5).toISOString().slice(0, 10), (p.cents / 100).toFixed(2), p.currency, p.file, p.row, p.planned ? 'No' : 'Yes', '', why]));
    save(check ? 'paidtwice-hold-list.csv' : 'paidtwice-report.csv', '\uFEFF' + rows.map(r => r.map(cell).join(',')).join('\r\n'), 'text/csv');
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
  $('file').addEventListener('change', e => openFiles([...e.target.files], { fresh: true }));
  $('sample').addEventListener('click', () => openSample(false));
  addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
  addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
  addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('over'); openFiles([...e.dataTransfer.files], { fresh: !$('start').hidden || isSample() }); });
  document.querySelectorAll('.bar a').forEach(a => a.addEventListener('click', () => { say(''); show('start'); }));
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
