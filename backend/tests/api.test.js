// Test delle API: avvio su DB temporaneo, setup, login, sync, promemoria.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-test-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const M = require('../public/js/model.js');

let server, base;
before(async () => {
  push.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  return async (p, { method, body, headers = {} } = {}) => {
    const res = await fetch(base + p, {
      method: method || (body ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json, res };
  };
}

const uid = () => M.uuid();

test('primo avvio: setup crea l\'admin, poi non si ripete', async () => {
  const c = client();
  let r = await c('/api/auth/config');
  assert.equal(r.json.needsSetup, true);
  r = await c('/api/me');
  assert.equal(r.status, 401);
  r = await c('/api/setup', { body: { username: 'marco', password: 'corta' } });
  assert.equal(r.status, 400);
  r = await c('/api/setup', { body: { username: 'marco', password: 'password-lunga' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.isAdmin, true);
  r = await c('/api/me');
  assert.equal(r.json.user.username, 'marco');
  r = await client()('/api/setup', { body: { username: 'altro', password: 'password-lunga' } });
  assert.equal(r.status, 409);
});

test('login errato e corretto', async () => {
  const c = client();
  assert.equal((await c('/api/login', { body: { username: 'marco', password: 'sbagliata' } })).status, 401);
  assert.equal((await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } })).status, 200);
});

test('sync: push, pull incrementale, vince il più recente, isolamento tra utenti', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const p = { id: uid(), name: 'Lavoro', color: '#2f6f9f', updated_at: 1000 };
  const t = { id: uid(), title: 'Backup NAS', project_id: p.id, status: 'todo', due_date: '2026-12-05', due_time: '21:00', remind: 'notify', remind_offset: 0, remind_at: 5000, updated_at: 1000 };
  let r = await c('/api/sync', { body: { since: 0, tasks: [t], projects: [p] } });
  assert.equal(r.json.applied, 2);
  assert.equal(r.json.tasks.length, 1);
  const rev = r.json.rev;

  r = await c('/api/sync?since=' + rev);
  assert.equal(r.json.tasks.length, 0);

  // modifica più vecchia: ignorata
  r = await c('/api/sync', { body: { since: rev, tasks: [{ ...t, title: 'vecchio', updated_at: 500 }] } });
  assert.equal(r.json.applied, 0);
  // modifica fatta offline con orologio "vecchio" ma più recente della riga: arriva comunque agli altri
  r = await c('/api/sync', { body: { since: rev, tasks: [{ ...t, title: 'Verifica backup NAS', updated_at: 2000 }] } });
  assert.equal(r.json.applied, 1);
  assert.equal(r.json.tasks[0].title, 'Verifica backup NAS');

  // un altro utente non vede e non può sovrascrivere
  db.createUser({ username: 'ospite', password: 'password-lunga' });
  const o = client();
  await o('/api/login', { body: { username: 'ospite', password: 'password-lunga' } });
  r = await o('/api/sync?since=0');
  assert.equal(r.json.tasks.length, 0);
  r = await o('/api/sync', { body: { since: 0, tasks: [{ ...t, title: 'rubato', updated_at: 99999 }] } });
  assert.equal(r.json.applied, 0);
  r = await c('/api/sync?since=0');
  assert.equal(r.json.tasks[0].title, 'Verifica backup NAS');
});

test('token del dispositivo: login, sync con Bearer e CORS per l\'app', async () => {
  const c = client();
  let r = await c('/api/devices/login', { body: { username: 'marco', password: 'password-lunga', name: 'Pixel' } });
  assert.equal(r.status, 200);
  const token = r.json.token;
  r = await c('/api/sync?since=0', { headers: { Authorization: 'Bearer ' + token, Origin: 'https://appassets.androidplatform.net' } });
  assert.equal(r.status, 200);
  assert.equal(r.res.headers.get('access-control-allow-origin'), 'https://appassets.androidplatform.net');
  assert.ok(r.json.tasks.length >= 1);
  r = await c('/api/sync', { headers: { Authorization: 'Bearer nonvalido' } });
  assert.equal(r.status, 401);
});

test('promemoria: lo scheduler segna inviato e non ripete; spostarlo lo riarma', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const id = uid();
  const now = Date.now();
  await c('/api/sync', { body: { since: 0, tasks: [{ id, title: 'Sveglia test', remind: 'alarm', remind_at: now - 1000, updated_at: now }] } });
  assert.ok(db.dueReminders(Date.now()).some((t) => t.id === id));
  await push.tick();
  assert.ok(!db.dueReminders(Date.now()).some((t) => t.id === id));
  // snooze dall'azione della notifica
  const r = await c(`/api/tasks/${id}/snooze`, { body: { minutes: 10 } });
  assert.equal(r.status, 200);
  assert.ok(r.json.task.remind_at > Date.now() + 9 * 60000);
  assert.equal(r.json.task.reminded_at, null);
});

test('fatto dalla notifica: un task ricorrente passa alla prossima scadenza', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const id = uid();
  const today = M.today();
  await c('/api/sync', { body: { since: 0, tasks: [{ id, title: 'Ogni giorno', due_date: today, due_time: '08:00', repeat: 'daily', remind: 'notify', remind_at: M.computeRemindAt({ due_date: today, due_time: '08:00', remind: 'notify' }), updated_at: Date.now() }] } });
  const r = await c(`/api/tasks/${id}/done`, { body: {} });
  assert.equal(r.json.task.status, 'todo');
  assert.equal(r.json.task.due_date, M.addDays(today, 1));
  const once = uid();
  await c('/api/sync', { body: { since: 0, tasks: [{ id: once, title: 'Una volta', updated_at: Date.now() }] } });
  const r2 = await c(`/api/tasks/${once}/done`, { body: {} });
  assert.equal(r2.json.task.status, 'done');
});

test('sottotask: parent_id va e torna; fatto dalla notifica chiude anche i sottotask', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const parent = uid(), a = uid(), b = uid(), now = Date.now();
  let r = await c('/api/sync', { body: { since: 0, tasks: [
    { id: parent, title: 'Trasloco ufficio', updated_at: now },
    { id: a, parent_id: parent, title: 'Staccare i PC', updated_at: now },
    { id: b, parent_id: parent, title: 'Etichette cavi', status: 'done', completed_at: now, updated_at: now },
    { id: uid(), parent_id: 'non valido!', title: 'Padre sbagliato', updated_at: now },
  ] } });
  const got = Object.fromEntries(r.json.tasks.map((t) => [t.id, t]));
  assert.equal(got[a].parent_id, parent);
  assert.equal(got[parent].parent_id, null);
  assert.equal(r.json.tasks.find((t) => t.title === 'Padre sbagliato').parent_id, null);
  r = await c(`/api/tasks/${parent}/done`, { body: {} });
  assert.equal(r.json.task.status, 'done');
  r = await c('/api/sync');
  const after = Object.fromEntries(r.json.tasks.map((t) => [t.id, t]));
  assert.equal(after[a].status, 'done');
  assert.equal(after[b].completed_at, now);
});

test('model: sottotask quando il padre è fatto', () => {
  const kids = [{ id: 'k1', status: 'todo' }, { id: 'k2', status: 'done' }];
  assert.deepEqual(M.childrenAfterDone({ repeat: 'none' }, kids, 5), [{ id: 'k1', status: 'done', completed_at: 5 }]);
  assert.deepEqual(M.childrenAfterDone({ repeat: 'weekly' }, kids, 5), [{ id: 'k2', status: 'todo', completed_at: null }]);
});

test('push: iscrizione accettata solo con endpoint https', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  let r = await c('/api/push/key');
  assert.ok(r.json.key.length > 40);
  r = await c('/api/push/subscribe', { body: { subscription: { endpoint: 'http://evil', keys: { p256dh: 'a', auth: 'b' } } } });
  assert.equal(r.status, 400);
});

test('model: ricorrenze e orario del promemoria', () => {
  assert.equal(M.nextDue('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(M.nextDue('2026-12-04', 'weekdays'), '2026-12-07'); // venerdì → lunedì
  assert.equal(M.nextDue('2026-12-05', 'weekly'), '2026-12-12');
  const at = M.computeRemindAt({ due_date: '2026-12-05', due_time: '18:30', remind: 'alarm', remind_offset: 10 });
  const d = new Date(at);
  assert.equal(`${d.getHours()}:${d.getMinutes()}`, '18:20');
  assert.equal(M.computeRemindAt({ due_date: '2026-12-05', remind: 'none' }), null);
  assert.equal(new Date(M.computeRemindAt({ due_date: '2026-12-05', remind: 'notify' })).getHours(), 9);
});

test('pagine: senza sessione la home porta al login', async () => {
  const r = await client()('/');
  assert.equal(r.status, 302);
  assert.match(r.res.headers.get('location'), /login\.html/);
});

test('model: ogni N e priorità salvata', () => {
  assert.equal(M.nextDue('2026-01-01', 'every:2:week'), '2026-01-15');
  assert.equal(M.nextDue('2026-01-31', 'every:3:month'), '2026-04-30');
  assert.equal(M.repeatLabel('every:2:week'), 'Ogni 2 settimane');
  assert.equal(M.nextAfterDone({ repeat: 'every:3:day', due_date: M.today() }).due_date, M.addDays(M.today(), 3));
  const t = db.cleanTask({ id: 'abcdefgh1', repeat: 'every:2:week', priority: 1, time_spent: 1500 });
  assert.equal(t.repeat, 'every:2:week');
  assert.equal(t.priority, 1);
  assert.equal(t.time_spent, 1500);
  assert.equal(db.cleanTask({ id: 'abcdefgh1', repeat: 'every:0:week', priority: 7 }).repeat, 'none');
});

test('calendario ICS: link segreto, solo task aperti con data', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  await c('/api/sync', { body: { since: 0, tasks: [
    { id: 'ics-task-1', title: 'Riunione, con virgola', due_date: '2026-12-10', due_time: '09:30', repeat: 'every:2:week', priority: 1, updated_at: Date.now() },
    { id: 'ics-task-2', title: 'Senza data', updated_at: Date.now() },
    { id: 'ics-task-3', title: 'Già fatto', due_date: '2026-12-10', status: 'done', updated_at: Date.now() },
  ] } });
  let r = await c('/api/calendar');
  assert.equal(r.json.active, false);
  r = await c('/api/calendar', { body: {} });
  const url = new URL(r.json.url);
  assert.match(url.pathname, /^\/cal\/[\w-]+\.ics$/);
  const res = await fetch(base + url.pathname);
  assert.equal(res.status, 200);
  const txt = await res.text();
  assert.match(txt, /BEGIN:VCALENDAR/);
  assert.match(txt, /SUMMARY:!1 Riunione\\, con virgola/);
  assert.match(txt, /RRULE:FREQ=WEEKLY;INTERVAL=2/);
  assert.doesNotMatch(txt, /Senza data|Già fatto/);
  await c('/api/calendar', { method: 'DELETE' });
  assert.equal((await fetch(base + url.pathname)).status, 404);
  assert.equal((await fetch(base + '/cal/nonesiste-nonesiste.ics')).status, 404);
});
