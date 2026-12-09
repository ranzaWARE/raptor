// Test della sincronizzazione con Outlook, con un Microsoft Graph finto in memoria.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-ol-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.TZ = 'Europe/Rome';
process.env.MS_TENANT_ID = 'tenant';
process.env.MS_CLIENT_ID = 'client';
process.env.MS_CLIENT_SECRET = 'secret';

const db = require('../db');
const outlook = require('../outlook');
const M = require('../public/js/model.js');
const { toGraph, fromGraph, repeatFrom, recurrenceOf } = outlook._internal;

// ── Graph finto ──────────────────────────────────────────────
function fakeGraph() {
  const g = { events: new Map(), log: [], tick: 0, removed: [], seq: 0 };
  const key = () => 'ck' + ++g.seq;
  g.add = (ev) => { const o = { type: 'singleInstance', changeKey: key(), lastModifiedDateTime: new Date().toISOString(), ...ev, _t: ++g.tick }; g.events.set(o.id, o); return o; };
  const view = (o) => { const { _t, ...rest } = o; return o.recurrence ? { ...rest, id: o.id + '-occ1', type: 'occurrence', seriesMasterId: o.id, recurrence: null } : rest; };
  const json = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
  g.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    if (u.hostname === 'login.microsoftonline.com') return json(200, { access_token: 'at', refresh_token: 'rt', expires_in: 3600 });
    const p = u.pathname.replace('/v1.0', '');
    g.log.push(`${method} ${p}`);
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (p === '/me') return json(200, { mail: 'marco@example.com' });
    if (p === '/me/events' && method === 'POST') {
      const o = g.add({ id: 'new' + g.seq, ...body, type: body.recurrence ? 'seriesMaster' : 'singleInstance' });
      return json(201, view({ ...o, recurrence: null }) && { ...o });
    }
    let m = /^\/me\/events\/([^/]+)(\/instances)?$/.exec(p);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const o = g.events.get(id);
      if (m[2]) return json(200, { value: o ? [{ id: id + '-' + u.searchParams.get('startDateTime').slice(0, 10), start: { dateTime: u.searchParams.get('startDateTime'), timeZone: 'Europe/Rome' } }] : [] });
      if (method === 'DELETE' && /-\d{4}-\d{2}-\d{2}$/.test(id)) return json(204, null);
      if (!o) return json(404, { error: { code: 'ErrorItemNotFound', message: 'not found' } });
      if (method === 'GET') return json(200, o);
      if (method === 'DELETE') { g.events.delete(id); g.removed.push({ id, t: ++g.tick }); return json(204, null); }
      if (method === 'PATCH') { g.lastPatch = body; Object.assign(o, body, { changeKey: key(), _t: ++g.tick, lastModifiedDateTime: new Date().toISOString() }); return json(200, o); }
    }
    if (p === '/me/calendarView/delta') {
      const since = Number(u.searchParams.get('$deltatoken') || 0);
      const value = [...g.events.values()].filter((o) => o._t > since).map(view);
      if (since) for (const r of g.removed) if (r.t > since) value.push({ id: r.id, '@removed': { reason: 'deleted' } });
      return json(200, { value, '@odata.deltaLink': `https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=${g.tick}` });
    }
    return json(400, { error: { message: 'non gestito ' + method + ' ' + p } });
  };
  return g;
}

const ev = (over) => ({ id: M.uuid(), title: 'Audit', start_date: M.addDays(M.today(), 2), start_time: '10:00', end_time: '11:30', updated_at: Date.now(), ...over });
const rows = (uid) => db.raw.prepare('SELECT * FROM events WHERE user_id = ? AND deleted = 0').all(uid);

test('conversioni: orari nel fuso, giornata intera, ripetizioni', () => {
  const g = toGraph({ title: 'A', start_date: '2026-07-10', start_time: '10:00', end_time: '11:00', remind: 'notify', remind_offset: 15, repeat: 'weekly' });
  assert.deepStrictEqual(g.start, { dateTime: '2026-07-10T10:00:00', timeZone: 'Europe/Rome' });
  assert.deepStrictEqual(g.end, { dateTime: '2026-07-10T11:00:00', timeZone: 'Europe/Rome' });
  assert.strictEqual(g.reminderMinutesBeforeStart, 15);
  assert.deepStrictEqual(g.recurrence.pattern.daysOfWeek, ['friday']);
  const d = toGraph({ title: 'Ferie', start_date: '2026-08-10', end_date: '2026-08-14' });
  assert.strictEqual(d.isAllDay, true);
  assert.strictEqual(d.end.dateTime, '2026-08-15T00:00:00');
  const back = fromGraph({ subject: 'Ferie', isAllDay: true, start: d.start, end: d.end });
  assert.strictEqual(back.start_date, '2026-08-10');
  assert.strictEqual(back.end_date, '2026-08-14');
  // In UTC (se Outlook ignora il fuso chiesto) si converte: luglio = UTC+2.
  const utc = fromGraph({ subject: 'X', start: { dateTime: '2026-07-10T08:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-07-10T09:00:00.0000000', timeZone: 'UTC' } });
  assert.strictEqual(utc.start_time, '10:00');
  for (const r of ['daily', 'weekdays', 'weekly', 'monthly', 'yearly', 'every:2:week', 'every:3:month']) {
    assert.strictEqual(repeatFrom(recurrenceOf({ start_date: '2026-07-10', repeat: r })), r, r);
  }
  assert.strictEqual(repeatFrom({ pattern: { type: 'relativeMonthly', interval: 1 }, range: { type: 'noEnd' } }), null);
});

test('sincronizzazione nei due sensi, senza giri a vuoto', async () => {
  const g = fakeGraph();
  outlook._setFetch(g.fetch);
  const u = db.createUser({ username: 'marco', password: 'password123' });
  // Evento già in Raptor prima del collegamento.
  const mine = ev({ title: 'Riunione fornitori' });
  db.applyChanges(u.id, { events: [mine] });
  // Riunione già in Outlook.
  const day = M.addDays(M.today(), 3);
  g.add({ id: 'OUT1', subject: 'Call con Milano', body: { content: 'ordine del giorno' }, location: { displayName: 'Teams' },
    start: { dateTime: `${day}T14:00:00.0000000`, timeZone: 'Europe/Rome' }, end: { dateTime: `${day}T15:00:00.0000000`, timeZone: 'Europe/Rome' }, isReminderOn: true, reminderMinutesBeforeStart: 15 });

  const account = await outlook.finishConnect(u.id, { verifier: 'v', redirectUri: 'https://x/cb' }, 'code');
  assert.strictEqual(account, 'marco@example.com');
  await outlook.syncUser(u.id);
  assert.strictEqual(outlook.status(u.id).error, null);

  // Raptor → Outlook
  const created = [...g.events.values()].find((o) => o.subject === 'Riunione fornitori');
  assert.ok(created, 'evento di Raptor creato in Outlook');
  assert.strictEqual(created.start.dateTime, `${mine.start_date}T10:00:00`);
  // Outlook → Raptor
  const call = rows(u.id).find((e) => e.title === 'Call con Milano');
  assert.ok(call, 'riunione di Outlook arrivata in Raptor');
  assert.deepStrictEqual([call.start_date, call.start_time, call.end_time, call.location, call.remind, call.remind_offset], [day, '14:00', '15:00', 'Teams', 'notify', 15]);
  assert.strictEqual(rows(u.id).length, 2, 'niente doppioni');

  // Un altro giro senza modifiche: nessuna scrittura né in Outlook né in Raptor.
  g.log.length = 0;
  const rev = db.currentRev();
  await outlook.syncUser(u.id);
  assert.deepStrictEqual(g.log.filter((l) => !l.startsWith('GET')), []);
  assert.strictEqual(db.currentRev(), rev);

  // Modifica in Raptor di una riunione di Outlook: va solo il campo cambiato.
  db.applyChanges(u.id, { events: [{ ...call, title: 'Call con Milano (spostata)', updated_at: Date.now() + 5 }] });
  await outlook.syncUser(u.id);
  assert.deepStrictEqual(Object.keys(g.lastPatch), ['subject']);
  assert.strictEqual(g.events.get('OUT1').subject, 'Call con Milano (spostata)');

  // Modifica in Outlook: arriva in Raptor.
  Object.assign(g.events.get(created.id), { subject: 'Riunione fornitori (sala B)', changeKey: 'x1', _t: ++g.tick, lastModifiedDateTime: new Date(Date.now() + 60000).toISOString() });
  await outlook.syncUser(u.id);
  assert.strictEqual(db.raw.prepare('SELECT title FROM events WHERE id = ?').get(mine.id).title, 'Riunione fornitori (sala B)');

  // Eliminata in Outlook: sparisce da Raptor.
  g.events.delete('OUT1'); g.removed.push({ id: 'OUT1', t: ++g.tick });
  await outlook.syncUser(u.id);
  assert.ok(!rows(u.id).some((e) => e.title.startsWith('Call con Milano')));

  // Eliminato in Raptor: sparisce da Outlook.
  const cur = db.raw.prepare('SELECT * FROM events WHERE id = ?').get(mine.id);
  db.applyChanges(u.id, { events: [{ ...cur, deleted: 1, updated_at: cur.updated_at + 10 }] });
  await outlook.syncUser(u.id);
  assert.ok(!g.events.has(created.id));
});

test('serie nata in Raptor: in Outlook è una serie, saltare una volta la cancella lì', async () => {
  const g = fakeGraph();
  outlook._setFetch(g.fetch);
  const u = db.createUser({ username: 'serie', password: 'password123' });
  await outlook.finishConnect(u.id, { verifier: 'v', redirectUri: 'https://x/cb' }, 'code');
  const s = ev({ title: 'Stand-up', repeat: 'weekdays', start_time: '09:00', end_time: '09:15' });
  db.applyChanges(u.id, { events: [s] });
  await outlook.syncUser(u.id);
  const master = [...g.events.values()].find((o) => o.subject === 'Stand-up');
  assert.strictEqual(master.type, 'seriesMaster');
  assert.deepStrictEqual(master.recurrence.pattern.daysOfWeek, ['monday', 'tuesday', 'wednesday', 'thursday', 'friday']);
  // La volta espansa da Outlook non diventa un secondo evento in Raptor.
  assert.strictEqual(rows(u.id).length, 1);
  const skipDay = M.addDays(s.start_date, 7);
  const cur = db.raw.prepare('SELECT * FROM events WHERE id = ?').get(s.id);
  g.log.length = 0;
  db.applyChanges(u.id, { events: [{ ...cur, skip: skipDay, updated_at: cur.updated_at + 10 }] });
  await outlook.syncUser(u.id);
  assert.ok(g.log.includes(`DELETE /me/events/${master.id}-${skipDay}`), g.log.join('\n'));
  assert.ok(!g.log.some((l) => l.startsWith('PATCH')), 'niente da cambiare nella serie');
});

test('scollega: le copie di Outlook spariscono da Raptor', async () => {
  const g = fakeGraph();
  outlook._setFetch(g.fetch);
  const u = db.createUser({ username: 'scollega', password: 'password123' });
  const day = M.addDays(M.today(), 1);
  g.add({ id: 'O9', subject: 'Visita cliente', isAllDay: true, start: { dateTime: `${day}T00:00:00`, timeZone: 'Europe/Rome' }, end: { dateTime: `${M.addDays(day, 1)}T00:00:00`, timeZone: 'Europe/Rome' } });
  await outlook.finishConnect(u.id, { verifier: 'v', redirectUri: 'https://x/cb' }, 'code');
  await outlook.syncUser(u.id);
  assert.strictEqual(rows(u.id).length, 1);
  outlook.disconnect(u.id);
  assert.strictEqual(rows(u.id).length, 0);
  assert.strictEqual(outlook.status(u.id).connected, false);
  assert.ok(g.events.has('O9'), 'Outlook resta com\'era');
});
