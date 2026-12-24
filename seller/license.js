// Your licence-key machine. Keep this folder private: never upload it with the site.
//   node seller/license.js init                               once: makes your secret key
//   node seller/license.js make 200 company 2028-01-31        prints 200 keys to load into your store
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, webcrypto: { subtle } } = require('node:crypto');

const SECRET = path.join(__dirname, 'private-key.json');
const PUBLIC = path.join(__dirname, '../site/public-key.js');
const ALGO = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };

async function init() {
  if (fs.existsSync(SECRET)) throw new Error('A secret key already exists. Replacing it would break every key you have sold.');
  const pair = await subtle.generateKey(ALGO, true, ['sign', 'verify']);
  fs.writeFileSync(SECRET, JSON.stringify(await subtle.exportKey('jwk', pair.privateKey)));
  const { kty, crv, x, y } = await subtle.exportKey('jwk', pair.publicKey);
  fs.writeFileSync(PUBLIC, `globalThis.LICENCE_PUBLIC_KEY = ${JSON.stringify({ kty, crv, x, y })};\n`);
}

async function make(count, plan, until) {
  if (!(count > 0) || !['company', 'firm'].includes(plan) || !/^\d{4}-\d\d-\d\d$/.test(until) || Number.isNaN(Date.parse(until))) throw new Error('Use: make <count> <company|firm> <YYYY-MM-DD>');
  const key = await subtle.importKey('jwk', JSON.parse(fs.readFileSync(SECRET, 'utf8')), ALGO, false, ['sign']);
  const keys = [];
  for (let i = 0; i < count; i++) {
    // 8 bytes (plan, last day, random id) plus a 64-byte signature: 99 characters, because Payhip accepts 100 at most.
    const body = randomBytes(8);
    body[0] = plan === 'firm' ? 1 : 0;
    body.writeUInt16BE(Date.parse(until) / 864e5, 1);
    keys.push('PT-' + Buffer.concat([body, Buffer.from(await subtle.sign(ALGO, key, body))]).toString('base64url'));
  }
  return keys;
}

module.exports = { make };
if (require.main === module) {
  const [command, count, plan, until] = process.argv.slice(2);
  (command === 'init' ? init().then(() => console.log('Secret key saved. Back up seller/private-key.json somewhere safe.'))
    : command === 'make' ? make(Number(count), plan, until).then(keys => console.log(keys.join('\n')))
      : Promise.reject(new Error('Use: init, or make <count> <company|firm> <YYYY-MM-DD>'))
  ).catch(e => { console.error(e.message); process.exitCode = 1; });
}
