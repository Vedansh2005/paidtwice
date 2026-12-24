// Turns a dropped file into rows of text. Reads .xlsx with the browser's own decompressor, so no library is needed.
(function (root) {
  'use strict';

  const unescapeXml = s => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex, dec, name) =>
    name ? { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()] : String.fromCodePoint(hex ? parseInt(hex, 16) : +dec));
  const texts = xml => [...xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => unescapeXml(m[1])).join('');

  async function unzip(buffer) {
    const view = new DataView(buffer), bytes = new Uint8Array(buffer), files = {};
    let end = buffer.byteLength - 22;
    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new Error('This Excel file is damaged. Open it in Excel, save it as CSV and try that file.');
    let at = view.getUint32(end + 16, true);
    for (let n = view.getUint16(end + 10, true); n > 0; n--) {
      const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true), nameLength = view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
      const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      files[name] = () => {
        const raw = new Blob([bytes.subarray(start, start + size)]);
        return new Response(method === 8 ? raw.stream().pipeThrough(new DecompressionStream('deflate-raw')) : raw).text();
      };
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    return files;
  }

  async function readXlsx(buffer) {
    const files = await unzip(buffer);
    const shared = files['xl/sharedStrings.xml'] ? [...(await files['xl/sharedStrings.xml']()).matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => texts(m[1])) : [];
    let best = [], most = 0;
    for (const name of Object.keys(files).filter(n => /^xl\/worksheets\/[^/]+\.xml$/.test(n))) {
      const rows = [];
      let filled = 0;
      for (const [, at, body] of (await files[name]()).matchAll(/<row\b([^>]*?)(?<!\/)>([\s\S]*?)<\/row>/g)) {
        const row = [];
        for (const [, attrs, inner = ''] of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const ref = /\br="([A-Z]+)/.exec(attrs), type = (/\bt="(\w+)"/.exec(attrs) || [])[1];
          const col = ref ? [...ref[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : row.length;
          const v = (/<v[^>]*>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
          row[col] = type === 's' ? shared[v] ?? '' : type === 'inlineStr' ? texts(inner) : unescapeXml(v ?? '');
        }
        const full = Array.from(row, v => v ?? '');
        if (full.every(v => v.trim() === '')) continue;
        filled++;
        const number = +(/\br="(\d+)"/.exec(at) || [0, rows.length + 1])[1];
        while (rows.length < number - 1) rows.push([]); // Excel leaves blank rows out of the file
        rows.push(full);
      }
      if (filled > most) { best = rows; most = filled; } // the ledger is the sheet with the most rows
    }
    return best;
  }

  async function readTable(buffer) {
    const b = new Uint8Array(buffer);
    if (b[0] === 0x50 && b[1] === 0x4b) return readXlsx(buffer);
    if (b[0] === 0xd0 && b[1] === 0xcf) throw new Error('This is an old .xls file. Open it in Excel, save it as .xlsx or CSV, and drop that in.');
    if (b[0] === 0x25 && b[1] === 0x50) throw new Error('This is a PDF. Export the payments list as CSV or Excel from your accounting software instead.');
    let text;
    if (b[0] === 0xff && b[1] === 0xfe) text = new TextDecoder('utf-16le').decode(b);
    else try { text = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { text = new TextDecoder('windows-1252').decode(b); }
    return root.PaidTwice.parseCSV(text);
  }

  root.readTable = readTable;
})(globalThis);
