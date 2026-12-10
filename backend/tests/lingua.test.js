// Lingua: scelta nel profilo, traduzioni dell'interfaccia (modelli con
// segnaposto), mail e notifiche nella lingua di chi le riceve.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-lingua-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const I = require('../public/js/i18n.js');
require('../public/js/i18n-en.js');
const S = require('../i18n');

let server, base;
before(async () => {
  push.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, json: await res.json().catch(() => null) };
  };
}

test('dizionario: frasi esatte, modelli, plurali, pezzi uniti da «·»', () => {
  assert.equal(I.tr('Nuovo task', 'en'), 'New task');
  assert.equal(I.tr('Nuovo task', 'it'), 'Nuovo task');
  assert.equal(I.tr('  Oggi ', 'en'), '  Today ');
  assert.equal(I.tr('Creato «Casa» con 1 task', 'en'), 'Created “Casa” with 1 task');
  assert.equal(I.tr('Creato «Casa» con 3 task', 'en'), 'Created “Casa” with 3 tasks');
  assert.equal(I.tr('Spostato a domani', 'en'), 'Moved to tomorrow');
  assert.equal(I.tr('3 da fare · 1 in corso · condiviso', 'en'), '3 to do · 1 in progress · shared');
  // {n} solo numeri: una frase intera non diventa «… tasks»
  assert.equal(I.tr('Lunedì 14 dicembre, 3 task', 'en'), 'Lunedì 14 dicembre, 3 tasks');
  assert.equal(I.tr('Testo che non conosco', 'en'), 'Testo che non conosco');
  assert.equal(I.t('{d} alle {t}', { d: 'Today', t: '09:00' }, 'en'), 'Today at 09:00');
  assert.equal(I.t('{d} alle {t}', { d: 'Oggi', t: '09:00' }, 'it'), 'Oggi alle 09:00');
  assert.deepEqual(I.months(true, 'en').slice(0, 3), ['Jan', 'Feb', 'Mar']);
  assert.equal(I.detect(['de-DE', 'en-US', 'it-IT']), 'en');
  assert.equal(I.detect(['fr-FR']), 'it');
});

test('i modelli del dizionario sono coerenti', () => {
  // Una traduzione non deve usare segnaposto che la chiave non ha.
  const src = fs.readFileSync(path.join(__dirname, '../public/js/i18n-en.js'), 'utf8');
  for (const m of src.matchAll(/'((?:[^'\\]|\\.)*)': '((?:[^'\\]|\\.)*)'/g)) {
    const keys = new Set([...m[1].matchAll(/\{~?(\w+)\}/g)].map((x) => x[1]));
    for (const [, name] of m[2].matchAll(/\{~?(\w+)\}/g)) assert.ok(keys.has(name), `«${m[1]}»: {${name}} manca nella chiave`);
  }
});

test('lingua nel profilo: vuota finché non si sceglie, poi it o en', async () => {
  const c = client();
  await c('/api/setup', { body: { username: 'marco', password: 'password-lunga' } });
  let r = await c('/api/me');
  assert.equal(r.json.user.lang, null);
  r = await c('/api/me/profile', { method: 'PUT', body: { lang: 'en' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.lang, 'en');
  r = await c('/api/me/profile', { method: 'PUT', body: { lang: 'de' } });
  assert.equal(r.status, 400);
  r = await c('/api/me');
  assert.equal(r.json.user.lang, 'en');
  assert.equal(db.userLang(r.json.user.id), 'en');
});

test('notifiche e riepilogo nella lingua di chi li riceve', async () => {
  const id = db.getUserByUsername('marco').id;
  assert.equal(push.describe({ due_date: '2026-12-10', due_time: '09:30' }, 'en'), '10 Dec at 09:30');
  assert.equal(push.describe({ due_date: '2026-12-10', due_time: '09:30' }, 'it'), '10 dic alle 09:30');
  assert.equal(push.describe({}, 'en'), 'Reminder');
  const digest = require('../digest');
  const d = { late: ['Bills — was due 2026-12-01'], today: ['Call'], events: [] };
  assert.equal(digest.text(d, 'en'), 'Overdue (1)\n• Bills — was due 2026-12-01\n\nToday (1)\n• Call\n');
  assert.equal(S.t('{x} ti ha assegnato un task', { x: 'Anna' }, db.userLang(id)), 'Anna assigned you a task');
  assert.equal(S.t('{x} ti ha assegnato un task', { x: 'Anna' }, 'it'), 'Anna ti ha assegnato un task');
});

test('API v1: il testo si legge nella lingua dell\'utente', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const k = await c('/api/keys', { body: { name: 'test', scope: 'write', days: 30 } });
  const res = await fetch(base + '/api/v1/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + k.json.token },
    body: JSON.stringify({ text: 'tomorrow at 9 call Mario' }) });
  const j = await res.json();
  assert.equal(res.status, 201, JSON.stringify(j));
  const t = j.task || j;
  assert.equal(t.title, 'Call Mario');
  assert.equal(t.due_time, '09:00');
});
