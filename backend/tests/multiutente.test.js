// Più utenti, come Vikunja: permessi per condivisione, team, task assegnati,
// eventi nei progetti, eliminazione utenti, inviti.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-mu-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');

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
      method: method || (body ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
}
async function login(username) {
  const c = client();
  const r = await c('/api/login', { body: { username, password: 'password-lunga' } });
  assert.equal(r.status, 200, username);
  return c;
}
const pull = async (c, since = 0) => (await c('/api/sync', { body: { since } })).json;
let anna, bruno, carla, dario, A, B, C, D;
const now = Date.now();

test('preparazione: quattro utenti', async () => {
  const s = client();
  await s('/api/setup', { body: { username: 'anna', password: 'password-lunga' } });
  for (const u of ['bruno', 'carla', 'dario']) db.createUser({ username: u, password: 'password-lunga' });
  [anna, bruno, carla, dario] = ['anna', 'bruno', 'carla', 'dario'].map((u) => db.getUserByUsername(u).id);
  A = await login('anna'); B = await login('bruno'); C = await login('carla'); D = await login('dario');
  await A('/api/sync', { body: { since: 0, projects: [{ id: 'mu-proj-1', name: 'Cantiere', updated_at: now }],
    tasks: [{ id: 'mu-task-1', title: 'Ordina pezzi', project_id: 'mu-proj-1', updated_at: now }] } });
});

test('sola lettura: vede ma non cambia, e il server rimanda la versione giusta', async () => {
  let r = await A('/api/projects/mu-proj-1/members', { body: { username: 'bruno', role: 'read' } });
  assert.equal(r.json.members[0].role, 'read');
  let s = await pull(B);
  assert.equal(s.projects.find((p) => p.id === 'mu-proj-1').role, 'read');
  assert.ok(s.tasks.some((t) => t.id === 'mu-task-1'));
  r = await B('/api/sync', { body: { since: s.rev, tasks: [{ id: 'mu-task-1', title: 'hack', project_id: 'mu-proj-1', updated_at: now + 10 },
    { id: 'mu-task-2', title: 'Nuovo', project_id: 'mu-proj-1', updated_at: now + 10 }] } });
  assert.equal(r.json.tasks.find((t) => t.id === 'mu-task-1').title, 'Ordina pezzi');
  // il task nuovo non entra nel progetto: resta di Bruno, senza progetto
  assert.equal(r.json.tasks.find((t) => t.id === 'mu-task-2').project_id, null);
  // non può condividere
  assert.equal((await B('/api/projects/mu-proj-1/members', { body: { username: 'carla' } })).status, 404);
});

test('scrittura e admin: chi è admin gestisce la condivisione e rinomina', async () => {
  let r = await A(`/api/projects/mu-proj-1/members/${bruno}`, { method: 'PATCH', body: { role: 'write' } });
  assert.equal(r.json.members[0].role, 'write');
  let s = await pull(B);
  await B('/api/sync', { body: { since: s.rev, tasks: [{ id: 'mu-task-1', title: 'Ordina pezzi!', project_id: 'mu-proj-1', updated_at: now + 20 }],
    projects: [{ id: 'mu-proj-1', name: 'Rinominato', updated_at: now + 20 }] } });
  s = await pull(A);
  assert.equal(s.tasks.find((t) => t.id === 'mu-task-1').title, 'Ordina pezzi!');
  assert.equal(s.projects.find((p) => p.id === 'mu-proj-1').name, 'Cantiere'); // write non rinomina
  await A(`/api/projects/mu-proj-1/members/${bruno}`, { method: 'PATCH', body: { role: 'admin' } });
  s = await pull(B);
  await B('/api/sync', { body: { since: s.rev, projects: [{ id: 'mu-proj-1', name: 'Cantiere Nord', updated_at: now + 30 }] } });
  assert.equal((await pull(A)).projects.find((p) => p.id === 'mu-proj-1').name, 'Cantiere Nord');
  r = await B('/api/projects/mu-proj-1/members', { body: { username: 'carla', role: 'read' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.canManage, true);
  await B(`/api/projects/mu-proj-1/members/${carla}`, { method: 'DELETE' });
  assert.ok(!(await pull(C)).projects.some((p) => p.id === 'mu-proj-1' && !p.deleted));
});

test('team: i membri di oggi e quelli nuovi ricevono il progetto, chi esce lo perde', async () => {
  let r = await C('/api/teams', { body: { name: 'Officina' } });
  const tid = r.json.team.id;
  assert.equal(r.json.members[0].is_admin, 1);
  await C(`/api/teams/${tid}/members`, { body: { username: 'dario' } });
  // Dario non è admin del team: non aggiunge
  assert.equal((await D(`/api/teams/${tid}/members`, { body: { username: 'bruno' } })).status, 404);
  // Anna non è nel team: da proprietaria lo può aggiungere solo se lo vede (è admin del server)
  r = await A('/api/projects/mu-proj-1/teams', { body: { teamId: tid, role: 'write' } });
  assert.equal(r.json.teams[0].name, 'Officina');
  let sd = await pull(D);
  assert.equal(sd.projects.find((p) => p.id === 'mu-proj-1').role, 'write');
  assert.ok(sd.projects.find((p) => p.id === 'mu-proj-1').people.some((p) => p.id === dario));
  // un membro nuovo del team lo riceve subito
  const e = db.createUser({ username: 'elena', password: 'password-lunga' });
  await C(`/api/teams/${tid}/members`, { body: { username: 'elena' } });
  const E = await login('elena');
  assert.ok((await pull(E)).tasks.some((t) => t.id === 'mu-task-1'));
  // Dario esce dal team: perde progetto e task
  const since = sd.rev;
  await D(`/api/teams/${tid}/members/${dario}`, { method: 'DELETE' });
  sd = await pull(D, since);
  assert.equal(sd.projects.find((p) => p.id === 'mu-proj-1').deleted, 1);
  assert.equal(sd.tasks.find((t) => t.id === 'mu-task-1').deleted, 1);
  // l'ultimo admin non può uscire
  assert.equal((await C(`/api/teams/${tid}/members/${carla}`, { method: 'DELETE' })).status, 400);
  db.deleteUser(e.id);
});

test('assegnati: solo a chi vede il progetto, e la persona è avvisata', async () => {
  const sent = [];
  const orig = push.sendToUser;
  push.sendToUser = async (u, p) => { sent.push([u, p.title]); return 0; };
  try {
    const s = await pull(A);
    const r = await A('/api/sync', { body: { since: s.rev, tasks: [{ id: 'mu-task-1', title: 'Ordina pezzi!', project_id: 'mu-proj-1', assignees: [bruno, dario, 999], updated_at: now + 40 }] } });
    assert.deepEqual(r.json.tasks.find((t) => t.id === 'mu-task-1').assignees, [bruno]);
    assert.deepEqual(sent, [[bruno, 'anna ti ha assegnato un task']]);
  } finally { push.sendToUser = orig; }
});

test('eventi in un progetto condiviso: li vede chi vede il progetto', async () => {
  await A('/api/sync', { body: { since: 0, events: [{ id: 'mu-event-1', title: 'Riunione', project_id: 'mu-proj-1', start_date: '2026-12-20', updated_at: now },
    { id: 'mu-event-2', title: 'Dentista', start_date: '2026-12-21', updated_at: now }] } });
  let s = await pull(B);
  assert.ok(s.events.some((e) => e.id === 'mu-event-1'));
  assert.ok(!s.events.some((e) => e.id === 'mu-event-2'));
  await B('/api/sync', { body: { since: s.rev, events: [{ id: 'mu-event-1', title: 'Riunione spostata', project_id: 'mu-proj-1', start_date: '2026-12-22', updated_at: now + 50 }] } });
  assert.equal((await pull(A)).events.find((e) => e.id === 'mu-event-1').start_date, '2026-12-22');
});

test('eliminare un utente: il progetto condiviso passa a un membro', async () => {
  const F = db.createUser({ username: 'franco', password: 'password-lunga' });
  const Fc = await login('franco');
  await Fc('/api/sync', { body: { since: 0, projects: [{ id: 'mu-proj-2', name: 'Di Franco', updated_at: now }, { id: 'mu-proj-3', name: 'Privato', updated_at: now }],
    tasks: [{ id: 'mu-task-5', title: 'Comune', project_id: 'mu-proj-2', updated_at: now }, { id: 'mu-task-6', title: 'Suo', project_id: 'mu-proj-3', updated_at: now }] } });
  await Fc('/api/projects/mu-proj-2/members', { body: { username: 'dario', role: 'write' } });
  await Fc('/api/projects/mu-proj-1/members', { body: { username: 'carla' } }); // non è suo: rifiutato
  assert.equal((await A(`/api/admin/users/${anna}`, { method: 'DELETE' })).status, 400);
  assert.equal((await A(`/api/admin/users/${F.id}`, { method: 'DELETE' })).json.ok, true);
  const s = await pull(D);
  const p = s.projects.find((x) => x.id === 'mu-proj-2');
  assert.equal(p.role, 'owner');
  assert.ok(s.tasks.some((t) => t.id === 'mu-task-5'));
  assert.equal(db.getUser(F.id), undefined);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM tasks WHERE id = ?').get('mu-task-6').n, 0);
});

test('inviti: link valido una volta sola', async () => {
  let r = await A('/api/admin/invites', { body: { email: 'nuovo@example.com' } });
  assert.equal(r.json.sent, false);
  const token = r.json.url.split('invito=')[1];
  assert.equal(r.json.invites.length, 1);
  assert.equal((await B('/api/admin/invites', { body: {} })).status, 403);
  const n = client();
  assert.equal((await n(`/api/invite/${token}`)).json.email, 'nuovo@example.com');
  r = await n(`/api/invite/${token}`, { body: { username: 'nuovo', password: 'password-lunga' } });
  assert.equal(r.json.user.username, 'nuovo');
  assert.equal((await n('/api/me')).json.user.username, 'nuovo');
  assert.equal((await client()(`/api/invite/${token}`, { body: { username: 'altro', password: 'password-lunga' } })).status, 400);
});
