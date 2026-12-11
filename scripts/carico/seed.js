// Popola un DB di prova per i test di carico (non usare sul DB vero).
//   DB_PATH=/tmp/x/raptor.db node seed.js UTENTI TASK_PERSONALI PROGETTI_CONDIVISI TASK_PER_PROGETTO
const path = require('path');
const crypto = require('crypto');
const [U = 30, TP = 300, PC = 20, TPC = 200] = process.argv.slice(2).map(Number);
if (!process.env.DB_PATH) { console.error('DB_PATH mancante'); process.exit(1); }
const db = require(path.join(__dirname, '../../backend/db'));
const id = () => crypto.randomUUID();
const t0 = Date.now();
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
// Hash della password calcolato una volta (scrypt è lento di proposito).
const users = [];
for (let i = 0; i < U; i++) users.push(db.createUser({ username: `u${i}`, password: 'password-lunga', displayName: `Utente ${i}`, isAdmin: i === 0 ? 1 : 0 }));
const team = db.createTeam(users[0].id, { name: 'Ufficio' });
for (const u of users.slice(1)) db.addTeamMember(team.id, u.id);
const now = Date.now();
// Progetti condivisi col team (metà) o con 3-6 persone (l'altra metà).
const shared = [];
for (let p = 0; p < PC; p++) {
  const owner = users[p % U];
  const pid = id();
  db.applyChanges(owner.id, { projects: [{ id: pid, name: `Commessa ${p}`, updated_at: now }] });
  if (p % 2 === 0) db.shareProjectTeam(owner.id, pid, team.id, 'write');
  else for (let k = 1; k <= 3 + (p % 4); k++) db.shareProject(owner.id, pid, users[(p + k) % U].id, k === 1 ? 'admin' : 'write');
  const tasks = [];
  for (let k = 0; k < TPC; k++) tasks.push({ id: id(), project_id: pid, title: `Attività ${p}.${k}`, notes: 'x'.repeat(k % 5 * 40),
    status: k % 3 === 0 ? 'done' : 'todo', due_date: day((k % 40) - 10), due_time: k % 4 ? null : '09:30', priority: k % 4,
    assignees: [users[(p + k) % U].id], created_at: now, updated_at: now });
  db.applyChanges(owner.id, { tasks });
  shared.push({ id: pid, owner: owner.id });
}
// Task personali con un progetto proprio.
for (const u of users) {
  const pid = id();
  const tasks = [];
  for (let k = 0; k < TP; k++) tasks.push({ id: id(), project_id: k % 2 ? pid : null, title: `Personale ${u.username}.${k}`, status: k % 3 === 0 ? 'done' : 'todo',
    due_date: day((k % 60) - 20), remind: k % 10 === 0 ? 'notify' : 'none', remind_at: k % 10 === 0 ? now + (k % 60) * 3600000 : null, created_at: now, updated_at: now });
  db.applyChanges(u.id, { projects: [{ id: pid, name: 'Personale', updated_at: now }], tasks,
    events: Array.from({ length: 20 }, (_, k) => ({ id: id(), title: `Evento ${k}`, start_date: day(k - 5), start_time: '10:00', end_time: '11:00', remind: 'notify', remind_offset: 10, created_at: now, updated_at: now })) });
}
require('fs').writeFileSync(process.env.DB_PATH + '.shared.json', JSON.stringify(shared));
const n = db.raw.prepare('SELECT (SELECT COUNT(*) FROM tasks) t, (SELECT COUNT(*) FROM projects) p, (SELECT COUNT(*) FROM events) e').get();
db.raw.pragma('wal_checkpoint(TRUNCATE)');
console.log(JSON.stringify({ users: U, ...n, seconds: (Date.now() - t0) / 1000 }));
