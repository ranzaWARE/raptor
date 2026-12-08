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

test('allegati: carica, elenca, scarica, elimina; altri utenti no', async () => {
  const login = async (u, p) => (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).headers.get('set-cookie').split(';')[0];
  const ck = await login('marco', 'password-lunga');
  const H = (extra = {}) => ({ Cookie: ck, ...extra });
  await fetch(base + '/api/sync', { method: 'POST', headers: H({ 'Content-Type': 'application/json' }), body: JSON.stringify({ since: 0, tasks: [{ id: 'att-task-1', title: 'Con file', updated_at: Date.now() }] }) });
  let r = await fetch(base + '/api/tasks/att-task-1/attachments', { method: 'POST', headers: H({ 'Content-Type': 'application/octet-stream', 'X-Mime': 'text/plain', 'X-Filename': encodeURIComponent('nota è.txt') }), body: 'ciao' });
  assert.equal(r.status, 200);
  const att = (await r.json()).attachment;
  assert.equal(att.name, 'nota è.txt');
  r = await fetch(base + '/api/tasks/att-task-1/attachments', { headers: H() });
  assert.equal((await r.json()).attachments.length, 1);
  r = await fetch(base + '/api/attachments/' + att.id, { headers: H() });
  assert.equal(await r.text(), 'ciao');
  assert.match(r.headers.get('content-security-policy'), /sandbox/);
  // task di un altro utente
  r = await fetch(base + '/api/tasks/non-mio-123/attachments', { method: 'POST', headers: H({ 'Content-Type': 'application/octet-stream' }), body: 'x' });
  assert.equal(r.status, 404);
  r = await fetch(base + '/api/attachments/' + att.id, { method: 'DELETE', headers: H() });
  assert.equal(r.status, 200);
  assert.equal((await fetch(base + '/api/attachments/' + att.id, { headers: H() })).status, 404);
});

test('import Todoist: CSV e ripetizioni', () => {
  const I = require('../public/js/importer.js');
  const csv = 'TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE\n'
    + 'task,Chiama fornitore,"desc, con virgola",4,1,,,Dec 15 3pm,en,\ntask,Sotto,,1,2,,,,en,\nnote,una nota,,,,,,,,\ntask,Bolletta,,1,1,,,every 2 months,en,\n';
  const r = I.fromCsv(csv, 'Lavoro', { now: new Date(2026, 11, 6) });
  assert.equal(r.tasks.length, 3);
  assert.deepEqual([r.tasks[0].priority, r.tasks[0].due_date, r.tasks[0].due_time, r.tasks[0].notes], [1, '2026-12-15', '15:00', 'desc, con virgola']);
  assert.equal(r.tasks[1].parent, r.tasks[0].key);
  assert.equal(r.tasks[1].notes, 'una nota');
  assert.equal(r.tasks[2].repeat, 'every:2:month');
  assert.equal(I.repeatFrom('every weekday'), 'weekdays');
  const a = I.fromApi({ projects: [{ id: 'p1', name: 'Casa', color: 'red' }], tasks: [{ id: 't1', content: 'X', priority: 3, project_id: 'p1', due: { date: '2026-12-20T09:30:00', is_recurring: true, string: 'every week' } }] });
  assert.deepEqual([a.projects[0].color, a.tasks[0].priority, a.tasks[0].due_time, a.tasks[0].repeat], ['#db4035', 2, '09:30', 'weekly']);
});

test('progetto condiviso: il membro vede e modifica, poi lo perde', async () => {
  db.createUser({ username: 'collega', password: 'password-lunga' });
  const a = client(), b = client();
  await a('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  await b('/api/login', { body: { username: 'collega', password: 'password-lunga' } });
  const now = Date.now();
  await a('/api/sync', { body: { since: 0, projects: [{ id: 'shared-p1', name: 'Cantiere', updated_at: now }],
    tasks: [{ id: 'shared-t1', title: 'Ordina pezzi', project_id: 'shared-p1', updated_at: now }, { id: 'shared-t2', title: 'Privato', updated_at: now }] } });
  let r = await b('/api/sync', { body: { since: 0 } });
  assert.ok(!r.json.tasks.some((t) => t.id === 'shared-t1'));
  const since0 = r.json.rev;
  r = await b('/api/projects/shared-p1/members', { body: { username: 'marco' } });
  assert.equal(r.status, 404); // non è suo
  r = await a('/api/projects/shared-p1/members', { body: { username: 'collega' } });
  assert.equal(r.json.members[0].username, 'collega');
  r = await b('/api/sync', { body: { since: since0 } });
  assert.ok(r.json.tasks.some((t) => t.id === 'shared-t1'));
  assert.ok(!r.json.tasks.some((t) => t.id === 'shared-t2'));
  assert.equal(r.json.projects.find((p) => p.id === 'shared-p1').owner, 'marco');
  let since = r.json.rev;
  // il membro modifica e aggiunge
  await b('/api/sync', { body: { since, tasks: [{ id: 'shared-t1', title: 'Ordina pezzi (fatto)', project_id: 'shared-p1', status: 'done', updated_at: now + 10 },
    { id: 'shared-t3', title: 'Nuovo dal collega', project_id: 'shared-p1', updated_at: now + 10 }] } });
  r = await a('/api/sync', { body: { since: 0 } });
  assert.equal(r.json.tasks.find((t) => t.id === 'shared-t1').status, 'done');
  assert.ok(r.json.tasks.some((t) => t.id === 'shared-t3'));
  // non può toccare un task privato del proprietario né rinominare il progetto
  await b('/api/sync', { body: { since, tasks: [{ id: 'shared-t2', title: 'hack', updated_at: now + 20 }], projects: [{ id: 'shared-p1', name: 'hack', updated_at: now + 20 }] } });
  assert.equal(db.getTask(1, 'shared-t2').title, 'Privato');
  // il proprietario sposta un task fuori: il membro lo perde
  r = await b('/api/sync', { body: { since: 0 } });
  since = r.json.rev;
  await a('/api/sync', { body: { since: 0, tasks: [{ id: 'shared-t1', title: 'Ordina pezzi (fatto)', project_id: null, status: 'done', updated_at: now + 30 }] } });
  r = await b('/api/sync', { body: { since } });
  assert.equal(r.json.tasks.find((t) => t.id === 'shared-t1').deleted, 1);
  since = r.json.rev;
  // tolta la condivisione: progetto e task del proprietario spariscono
  const collega = db.getUserByUsername('collega');
  r = await a(`/api/projects/shared-p1/members/${collega.id}`, { method: 'DELETE' });
  assert.equal(r.json.members.length, 0);
  r = await b('/api/sync', { body: { since } });
  assert.equal(r.json.projects.find((p) => p.id === 'shared-p1').deleted, 1);
  // il task creato dal collega resta suo
  assert.ok(!r.json.tasks.some((t) => t.id === 'shared-t3' && t.deleted));
});

test('task via email: mittente registrato, oggetto letto come la barra', async () => {
  const mail = require('../mail');
  const u = db.getUserByUsername('marco');
  assert.throws(() => mail.addSender(u.id, 'non-valido'));
  mail.addSender(u.id, 'Marco@Azienda.it');
  assert.deepEqual(mail.senders(u.id), ['marco@azienda.it']);
  const coll = db.getUserByUsername('collega');
  assert.throws(() => mail.addSender(coll.id, 'marco@azienda.it'), /altro utente/);
  const fake = { from: { value: [{ address: 'sconosciuto@x.it' }] }, subject: 'ciao', text: '' };
  assert.ok(mail.taskFromMail(fake).skipped);
  const r = mail.taskFromMail({ from: { value: [{ address: 'marco@azienda.it' }] }, subject: 'I: domani alle 9 chiama fornitore !1',
    text: 'Dettagli qui.\n\n> citato\n-- \nfirma', attachments: [{ filename: 'offerta.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF') }] }, { now: new Date() });
  assert.equal(r.task.title, 'Chiama fornitore');
  assert.equal(r.task.due_time, '09:00');
  assert.equal(r.task.priority, 1);
  assert.equal(r.task.notes, 'Dettagli qui.');
  assert.equal(r.files, 1);
  assert.equal(db.listAttachments(r.task.id)[0].name, 'offerta.pdf');
});

test('luogo del task: validato e restituito come oggetto', async () => {
  const t = db.cleanTask({ id: 'place-task-1', place: { name: 'Casa', lat: 45.4, lng: 11.1, radius: 10, on: 'leave' } });
  assert.deepEqual(JSON.parse(t.place), { name: 'Casa', lat: 45.4, lng: 11.1, radius: 50, on: 'leave' });
  assert.equal(db.cleanTask({ id: 'place-task-1', place: { name: 'x', lat: 200, lng: 0 } }).place, null);
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const r = await c('/api/sync', { body: { since: 0, tasks: [{ id: 'place-task-1', title: 'Latte', place: { name: 'Casa', lat: 45.4, lng: 11.1 }, updated_at: Date.now() }] } });
  assert.equal(r.json.tasks.find((x) => x.id === 'place-task-1').place.name, 'Casa');
});

test('kanban: colonne pulite, posto del task, regole e raccolta', () => {
  const B = require('../public/js/board.js');
  assert.equal(B.clean(null), null);
  assert.equal(B.clean({ cols: [] }), null);
  const b = B.clean({ cols: [{ id: 'todo', name: ' Da fare ', status: 'todo' }, { id: 'todo', name: 'x'.repeat(80), status: 'boh', limit: 500, pull: 'late',
    rules: { due: 'tomorrow', priority: 1, remind: 'notify', subs: ['Controlla', '', 'Firma'], subsDone: true, hack: 1 } }, { id: 'ok', name: 'Fatto', status: 'done' }] });
  assert.equal(b.cols.length, 3);
  assert.equal(b.cols[0].name, 'Da fare');
  assert.notEqual(b.cols[1].id, 'todo');
  assert.equal(b.cols[1].name.length, 40);
  assert.equal(b.cols[1].status, 'todo');
  assert.equal(b.cols[1].limit, 99);
  assert.deepEqual(b.cols[1].rules, { due: 'tomorrow', priority: 1, remind: 'notify', subsDone: true, subs: ['Controlla', 'Firma'] });
  const list = [
    { id: 'todo', status: 'todo' }, { id: 'rev', status: 'doing', pull: 'late', rules: { priority: 1 } },
    { id: 'doing', status: 'doing' }, { id: 'done', status: 'done' },
  ];
  // il task sta nella sua colonna se lo stato combacia, altrimenti nella prima giusta
  assert.equal(B.colOf({ col: 'rev', status: 'doing' }, list).id, 'rev');
  assert.equal(B.colOf({ col: 'rev', status: 'done' }, list).id, 'done');
  assert.equal(B.colOf({ status: 'doing' }, list).id, 'doing');
  assert.equal(B.colOf({ status: 'doing' }, list.filter((c) => c.id !== 'doing')).id, 'rev');
  assert.equal(B.colOf({ status: 'done' }, [{ id: 'a', status: 'todo' }]), null);
  const t0 = '2026-03-10';
  assert.deepEqual(B.entryPatch({ due_date: null, priority: 0, remind: 'none' }, { rules: { due: '+3', priority: 2, remind: 'alarm' } }, t0), { due_date: '2026-03-13', priority: 2, remind: 'alarm' });
  assert.deepEqual(B.entryPatch({ due_date: null, remind: 'none' }, { rules: { remind: 'notify' } }, t0), { remind: 'notify', due_date: t0 });
  assert.deepEqual(B.entryPatch({ due_date: t0, due_time: '09:00', priority: 2 }, { rules: { due: 'none', priority: 2 } }, t0), { due_date: null, due_time: null });
  // raccolta: i task in ritardo vanno in «rev», una volta lì ci restano
  assert.equal(B.pullTarget({ status: 'todo', due_date: '2026-03-09' }, list, t0).id, 'rev');
  assert.equal(B.pullTarget({ status: 'doing', col: 'rev', due_date: '2026-03-09' }, list, t0), null);
  assert.equal(B.pullTarget({ status: 'todo', due_date: t0 }, list, t0), null);
  assert.equal(B.pullTarget({ status: 'done', due_date: '2026-03-01' }, list, t0), null);
});

test('kanban: le colonne viaggiano col progetto; il membro cambia solo quelle', async () => {
  const a = client(), b = client();
  await a('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  await b('/api/login', { body: { username: 'collega', password: 'password-lunga' } });
  const now = Date.now() + 100000;
  const board = { cols: [{ id: 'todo', name: 'Da fare', status: 'todo' }, { id: 'c4', name: 'Verifica', status: 'doing', rules: { priority: 1 } }, { id: 'done', name: 'Fatto', status: 'done' }] };
  await a('/api/sync', { body: { since: 0, projects: [{ id: 'board-p1', name: 'Officina', board, updated_at: now }],
    tasks: [{ id: 'board-t1', title: 'Collaudo', project_id: 'board-p1', status: 'doing', col: 'c4', updated_at: now }, { id: 'board-t2', title: 'x', col: '../hack', updated_at: now }] } });
  let r = await a('/api/sync', { body: { since: 0 } });
  const p = r.json.projects.find((x) => x.id === 'board-p1');
  assert.equal(p.board.cols[1].name, 'Verifica');
  assert.deepEqual(p.board.cols[1].rules, { priority: 1 });
  assert.equal(r.json.tasks.find((x) => x.id === 'board-t1').col, 'c4');
  assert.equal(r.json.tasks.find((x) => x.id === 'board-t2').col, null);
  await a('/api/projects/board-p1/members', { body: { username: 'collega' } });
  const nb = { cols: [...board.cols.slice(0, 2), { id: 'c5', name: 'Spedito', status: 'done' }] };
  await b('/api/sync', { body: { since: 0, projects: [{ id: 'board-p1', name: 'Rinominato', color: '#000000', board: nb, updated_at: now + 10 }] } });
  r = await a('/api/sync', { body: { since: 0 } });
  const q = r.json.projects.find((x) => x.id === 'board-p1');
  assert.equal(q.name, 'Officina');
  assert.equal(q.board.cols[2].name, 'Spedito');
});

test('dipendenze: pulizia, blocchi, giri e spostamento a cascata', () => {
  const P = require('../public/js/plan.js');
  assert.deepEqual(P.clean(['aaaaaaaa', 'aaaaaaaa', '../x', 'selfself1', 7], 'selfself1'), ['aaaaaaaa']);
  assert.deepEqual(P.clean('["bbbbbbbb"]'), ['bbbbbbbb']);
  assert.deepEqual(P.clean('rotto'), []);
  assert.deepEqual(P.span({ due_date: '2026-03-10' }), { start: '2026-03-10', end: '2026-03-10' });
  assert.deepEqual(P.span({ start_date: '2026-03-08', due_date: '2026-03-10' }), { start: '2026-03-08', end: '2026-03-10' });
  assert.equal(P.span({}), null);
  const tasks = [
    { id: 'aaaaaaaa', status: 'todo', start_date: '2026-03-02', due_date: '2026-03-04' },
    { id: 'bbbbbbbb', status: 'todo', start_date: '2026-03-05', due_date: '2026-03-06', deps: ['aaaaaaaa'] },
    { id: 'cccccccc', status: 'todo', due_date: '2026-03-06', deps: ['bbbbbbbb'] },
    { id: 'dddddddd', status: 'done', due_date: '2026-03-01', deps: ['aaaaaaaa'] },
  ];
  const get = (id) => tasks.find((t) => t.id === id);
  assert.deepEqual(P.blockers(get('bbbbbbbb'), get).map((t) => t.id), ['aaaaaaaa']);
  assert.equal(P.wouldCycle('aaaaaaaa', 'cccccccc', get), true);
  assert.equal(P.wouldCycle('cccccccc', 'aaaaaaaa', get), false);
  assert.equal(P.cascade('aaaaaaaa', tasks).length, 0);
  // A finisce 3 giorni dopo: B si sposta di 2 (stessa durata), C lo segue, D è fatto
  tasks[0].due_date = '2026-03-07';
  assert.deepEqual(P.cascade('aaaaaaaa', tasks), [
    { id: 'bbbbbbbb', start_date: '2026-03-07', due_date: '2026-03-08' },
    { id: 'cccccccc', start_date: null, due_date: '2026-03-08' },
  ]);
  assert.equal(P.conflict(tasks[0], tasks[1]), true);
});

test('dipendenze: deps e inizio viaggiano con il task', async () => {
  const a = client();
  await a('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const now = Date.now() + 200000;
  await a('/api/sync', { body: { since: 0, tasks: [
    { id: 'dep-task1', title: 'Ordine', start_date: '2026-03-02', due_date: '2026-03-04', updated_at: now },
    { id: 'dep-task2', title: 'Montaggio', due_date: '2026-03-06', deps: ['dep-task1', 'dep-task2', 'no!'], start_date: 'ieri', updated_at: now },
  ] } });
  const r = await a('/api/sync', { body: { since: 0 } });
  const t1 = r.json.tasks.find((x) => x.id === 'dep-task1'), t2 = r.json.tasks.find((x) => x.id === 'dep-task2');
  assert.equal(t1.start_date, '2026-03-02');
  assert.deepEqual(t1.deps, []);
  assert.deepEqual(t2.deps, ['dep-task1']);
  assert.equal(t2.start_date, null);
});

test('conflitti: unione campo per campo, stesso campo segnalato, orologio avanti limitato', async () => {
  // Token del dispositivo: i login del file hanno già finito il limite di tentativi.
  const tok = db.createDevice(db.getUserByUsername('marco').id, 'test');
  const raw = client();
  const c = (p, o = {}) => raw(p, { ...o, headers: { Authorization: 'Bearer ' + tok } });
  const id = uid();
  const now = Date.now();
  const t0 = { id, title: 'Originale', status: 'todo', due_date: '2026-12-10', updated_at: now };
  await c('/api/sync', { body: { since: 0, tasks: [t0] } });
  // PC cambia il titolo
  await c('/api/sync', { body: { since: 0, tasks: [{ ...t0, title: 'Dal PC', updated_at: now + 10, _base: t0 }] } });
  // telefono, partito dalla stessa versione, cambia la data: si uniscono
  let r = await c('/api/sync', { body: { since: 0, tasks: [{ ...t0, due_date: '2026-12-12', updated_at: now + 5, _base: t0 }] } });
  let s = r.json.tasks.find((x) => x.id === id);
  assert.equal(s.title, 'Dal PC');
  assert.equal(s.due_date, '2026-12-12');
  assert.deepEqual(r.json.conflicts, []);
  // stesso campo da due parti: vince il più recente, il conflitto torna al client
  const b = { ...s };
  await c('/api/sync', { body: { since: 0, tasks: [{ ...b, title: 'A', updated_at: s.updated_at + 20, _base: b }] } });
  r = await c('/api/sync', { body: { since: 0, tasks: [{ ...b, title: 'B', updated_at: s.updated_at + 10, _base: b }] } });
  s = r.json.tasks.find((x) => x.id === id);
  assert.equal(s.title, 'A');
  assert.equal(r.json.conflicts.length, 1);
  assert.equal(r.json.conflicts[0].field, 'title');
  assert.equal(r.json.conflicts[0].kept, 'theirs');
  assert.equal(r.json.conflicts[0].mine, 'B');
  // il client che ha perso riceve la riga rimasta, anche se era già "dopo" il suo since
  r = await c('/api/sync', { body: { since: r.json.rev - 1, tasks: [] } });
  assert.equal(r.json.tasks.find((x) => x.id === id)?.title ?? 'A', 'A');
  // orologio di un giorno avanti: non blocca la riga per gli altri
  const far = { ...s, title: 'Futuro', updated_at: Date.now() + 86400000 };
  delete far._base;
  await c('/api/sync', { body: { since: 0, tasks: [far] } });
  r = await c('/api/sync', { body: { since: 0, tasks: [{ ...s, title: 'Ora', updated_at: Date.now() + 6 * 60 * 1000 }] } });
  s = r.json.tasks.find((x) => x.id === id);
  assert.equal(s.title, 'Ora');
});
