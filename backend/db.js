// Database di Raptor (better-sqlite3, un solo file).
//
// Task e progetti hanno id generati dal client (UUID): l'app Android li crea
// senza rete e li sincronizza dopo. Ogni riga ha updated_at (ms) e deleted:
// vince la modifica più recente, le cancellazioni restano come "tombstone"
// perché gli altri dispositivi le ricevano.
const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const Board = require('./public/js/board.js');
const Plan = require('./public/js/plan.js');
const Activity = require('./public/js/activity.js');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'raptor.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT,
  password_hash TEXT,
  source        TEXT NOT NULL DEFAULT 'local',
  is_admin      INTEGER NOT NULL DEFAULT 0,
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  last_login    INTEGER
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS projects (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL DEFAULT '',
  color      TEXT NOT NULL DEFAULT '#2f6f9f',
  position   REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  rev        INTEGER NOT NULL DEFAULT 0,
  deleted    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tasks (
  id            TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id    TEXT,
  title         TEXT NOT NULL DEFAULT '',
  notes         TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'todo',
  position      REAL NOT NULL DEFAULT 0,
  due_date      TEXT,
  due_time      TEXT,
  repeat        TEXT NOT NULL DEFAULT 'none',
  remind        TEXT NOT NULL DEFAULT 'none',
  remind_offset INTEGER NOT NULL DEFAULT 0,
  remind_at     INTEGER,
  reminded_at   INTEGER,
  completed_at  INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  rev           INTEGER NOT NULL DEFAULT 0,
  deleted       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS tasks_user_rev ON tasks(user_id, rev);
CREATE INDEX IF NOT EXISTS tasks_remind ON tasks(remind_at) WHERE remind_at IS NOT NULL AND reminded_at IS NULL;
CREATE INDEX IF NOT EXISTS projects_user_rev ON projects(user_id, rev);
CREATE TABLE IF NOT EXISTS push_subs (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  label      TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen  INTEGER
);
`);

// Sottotask: un task con parent_id è dentro un altro task (un livello solo).
// I database creati prima non hanno la colonna: si aggiunge.
if (!db.prepare('PRAGMA table_info(tasks)').all().some((c) => c.name === 'parent_id')) {
  db.exec('ALTER TABLE tasks ADD COLUMN parent_id TEXT');
}
// Priorità (0 nessuna, 1 alta, 2 media, 3 bassa) e tempo lavorato col
// Pomodoro (secondi): colonne aggiunte dopo, come parent_id.
// place: luogo del promemoria per luogo (JSON: name, lat, lng, radius, on).
// col: colonna del Kanban dove sta il task; board: le colonne del progetto (JSON).
// start_date: inizio per il Gantt; deps: id dei task da cui dipende (JSON).
// deadline: entro quando va fatto (diverso da due_date, il giorno in cui lo si fa).
// last_done_at: l'ultima volta che è stato segnato fatto (serve per i ricorrenti,
// che restano da fare e passano alla data dopo: il registro li conta come fatti).
for (const [table, col, def] of [['tasks', 'priority', 'INTEGER NOT NULL DEFAULT 0'], ['tasks', 'time_spent', 'INTEGER NOT NULL DEFAULT 0'], ['tasks', 'place', 'TEXT'],
  ['tasks', 'col', 'TEXT'], ['projects', 'board', 'TEXT'], ['tasks', 'start_date', 'TEXT'], ['tasks', 'deps', 'TEXT'],
  ['tasks', 'deadline', 'TEXT'], ['tasks', 'last_done_at', 'INTEGER']]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
db.exec('CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(user_id, parent_id) WHERE parent_id IS NOT NULL');

// Allegati: il file sta su disco (ATTACH_DIR/<id>), qui i dati.
db.exec(`CREATE TABLE IF NOT EXISTS attachments (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id    TEXT NOT NULL,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_task ON attachments(task_id);`);

// Progetti condivisi: i membri vedono e modificano i task del progetto.
// "gone" dice a un utente che un task o un progetto non è più visibile per
// lui (condivisione tolta, task spostato fuori): il client lo nasconde.
db.exec(`CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at   INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX IF NOT EXISTS members_user ON project_members(user_id);
CREATE TABLE IF NOT EXISTS gone (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL,
  id      TEXT NOT NULL,
  rev     INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, id)
);
CREATE INDEX IF NOT EXISTS gone_user_rev ON gone(user_id, rev);`);

// Eventi del calendario e sveglie: dell'utente, non condivisi. Stessa
// sincronizzazione dei task (id dal client, updated_at, rev, tombstone).
db.exec(`CREATE TABLE IF NOT EXISTS events (
  id            TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title         TEXT NOT NULL DEFAULT '',
  notes         TEXT NOT NULL DEFAULT '',
  location      TEXT NOT NULL DEFAULT '',
  start_date    TEXT NOT NULL,
  start_time    TEXT,
  end_date      TEXT,
  end_time      TEXT,
  repeat        TEXT NOT NULL DEFAULT 'none',
  color         TEXT,
  remind        TEXT NOT NULL DEFAULT 'none',
  remind_offset INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  rev           INTEGER NOT NULL DEFAULT 0,
  deleted       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS events_user_rev ON events(user_id, rev);
CREATE TABLE IF NOT EXISTS alarms (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      TEXT NOT NULL DEFAULT '',
  time       TEXT NOT NULL,
  days       TEXT NOT NULL DEFAULT '',
  date       TEXT,
  skip       TEXT,
  enabled    INTEGER NOT NULL DEFAULT 1,
  snooze     INTEGER NOT NULL DEFAULT 10,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  rev        INTEGER NOT NULL DEFAULT 0,
  deleted    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS alarms_user_rev ON alarms(user_id, rev);`);
// events.skip: giorni saltati di una serie, «2026-12-10,2026-12-17».
if (!db.prepare('PRAGMA table_info(events)').all().some((c) => c.name === 'skip')) db.exec('ALTER TABLE events ADD COLUMN skip TEXT');

// Registro delle attività: una riga per ogni creazione, modifica, completamento
// o eliminazione. user_id è chi l'ha fatta, owner_id di chi è la riga (in un
// progetto condiviso il proprietario vede anche le modifiche dei membri).
db.exec(`CREATE TABLE IF NOT EXISTS activity (
  id       INTEGER PRIMARY KEY,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_id INTEGER,
  at       INTEGER NOT NULL,
  kind     TEXT NOT NULL,
  item_id  TEXT NOT NULL,
  title    TEXT NOT NULL DEFAULT '',
  action   TEXT NOT NULL,
  changes  TEXT,
  source   TEXT
);
CREATE INDEX IF NOT EXISTS activity_user_at ON activity(user_id, at);
CREATE INDEX IF NOT EXISTS activity_owner_at ON activity(owner_id, at);
CREATE INDEX IF NOT EXISTS activity_item ON activity(item_id);`);

// ── Impostazioni ─────────────────────────────────────────────
const getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

// ── Utenti e password (scrypt, nessuna dipendenza nativa in più) ─
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function checkPassword(pw, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, saltHex, hashHex] = stored.split('$');
  const want = Buffer.from(hashHex, 'hex');
  const got = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), want.length);
  return crypto.timingSafeEqual(want, got);
}

const countUsers = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
const getUserByUsername = (u) => db.prepare('SELECT * FROM users WHERE username = ?').get(String(u || ''));
const listUsers = () => db.prepare('SELECT id, username, display_name, source, is_admin, is_active, created_at, last_login FROM users ORDER BY username').all();

function createUser({ username, password = null, displayName = null, source = 'local', isAdmin = 0 }) {
  username = String(username || '').trim();
  if (!/^[\w.@-]{2,64}$/.test(username)) throw new Error('Nome utente non valido (2-64 caratteri: lettere, numeri, . _ - @)');
  if (source === 'local' && (!password || String(password).length < 8)) throw new Error('La password deve avere almeno 8 caratteri');
  const info = db.prepare('INSERT INTO users (username, display_name, password_hash, source, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(username, displayName || username, password ? hashPassword(password) : null, source, isAdmin ? 1 : 0, Date.now());
  return getUser(info.lastInsertRowid);
}
function setPassword(id, password) {
  if (!password || String(password).length < 8) throw new Error('La password deve avere almeno 8 caratteri');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), id);
}
const setUserActive = (id, on) => db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(on ? 1 : 0, id);
const touchLogin = (id) => db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(Date.now(), id);

// ── Dispositivi (app Android collegate con un token) ─────────
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
function createDevice(userId, name) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO devices (user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(userId, String(name || 'Dispositivo').slice(0, 80), sha256(token), Date.now());
  return token;
}
function deviceByToken(token) {
  if (!token) return null;
  const d = db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(sha256(token));
  if (d) db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), d.id);
  return d || null;
}
const listDevices = (userId) => db.prepare('SELECT id, name, created_at, last_seen FROM devices WHERE user_id = ? ORDER BY created_at DESC').all(userId);
const deleteDevice = (userId, id) => db.prepare('DELETE FROM devices WHERE user_id = ? AND id = ?').run(userId, id).changes > 0;

// ── Link del calendario (ICS) ────────────────────────────────
// Un codice per utente; si salva solo l'hash, come per i dispositivi.
function createCalendarToken(userId) {
  const token = crypto.randomBytes(24).toString('base64url');
  db.prepare("DELETE FROM settings WHERE key LIKE 'ics:%' AND value = ?").run(String(userId));
  setSetting('ics:' + sha256(token), String(userId));
  return token;
}
const hasCalendarToken = (userId) => !!db.prepare("SELECT 1 FROM settings WHERE key LIKE 'ics:%' AND value = ?").get(String(userId));
const deleteCalendarToken = (userId) => db.prepare("DELETE FROM settings WHERE key LIKE 'ics:%' AND value = ?").run(String(userId));
function userByCalendarToken(token) {
  if (!token || token.length < 16) return null;
  const id = getSetting('ics:' + sha256(token));
  const u = id && getUser(Number(id));
  return u && u.is_active ? u : null;
}
const liveRows = (userId) => ({
  tasks: db.prepare('SELECT * FROM tasks WHERE user_id = ? AND deleted = 0').all(userId).map(stripUser),
  events: db.prepare('SELECT * FROM events WHERE user_id = ? AND deleted = 0').all(userId).map(stripUser),
  projects: db.prepare('SELECT * FROM projects WHERE user_id = ? AND deleted = 0').all(userId).map(stripUser),
});

// ── Task e progetti ──────────────────────────────────────────
const STATUS = new Set(['todo', 'doing', 'done']);
const REMIND = new Set(['none', 'notify', 'alarm']);
const REPEAT = new Set(['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly']);
const isRepeatValue = (r) => REPEAT.has(r) || /^every:([1-9]\d{0,2}):(day|week|month|year)$/.test(r || '');
const isId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v);
const str = (v, max) => (v == null ? '' : String(v)).slice(0, max);
const intOrNull = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const date = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const time = (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);

function cleanPlace(v) {
  let p = v;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch { return null; } }
  if (!p || typeof p !== 'object') return null;
  const lat = Number(p.lat), lng = Number(p.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return JSON.stringify({ name: str(p.name, 80) || 'Luogo', lat, lng, radius: Math.max(50, Math.min(5000, Math.round(Number(p.radius) || 200))), on: p.on === 'leave' ? 'leave' : 'arrive' });
}
function cleanTask(t) {
  const remind = REMIND.has(t.remind) ? t.remind : 'none';
  return {
    id: t.id,
    project_id: isId(t.project_id) ? t.project_id : null,
    parent_id: isId(t.parent_id) && t.parent_id !== t.id ? t.parent_id : null,
    title: str(t.title, 500),
    notes: str(t.notes, 20000),
    status: STATUS.has(t.status) ? t.status : 'todo',
    position: Number.isFinite(Number(t.position)) ? Number(t.position) : 0,
    due_date: date(t.due_date),
    due_time: time(t.due_time),
    start_date: date(t.start_date),
    deadline: date(t.deadline),
    deps: (() => { const d = Plan.clean(t.deps, t.id); return d.length ? JSON.stringify(d) : null; })(),
    repeat: isRepeatValue(t.repeat) ? t.repeat : 'none',
    priority: [0, 1, 2, 3].includes(Number(t.priority)) ? Number(t.priority) : 0,
    place: cleanPlace(t.place),
    col: typeof t.col === 'string' && /^[a-z0-9]{1,16}$/i.test(t.col) ? t.col : null,
    time_spent: Math.max(0, Math.min(10 ** 8, intOrNull(t.time_spent) || 0)),
    remind,
    remind_offset: Math.max(0, Math.min(60 * 24 * 30, intOrNull(t.remind_offset) || 0)),
    remind_at: remind === 'none' ? null : intOrNull(t.remind_at),
    reminded_at: intOrNull(t.reminded_at),
    completed_at: intOrNull(t.completed_at),
    last_done_at: intOrNull(t.last_done_at),
    created_at: intOrNull(t.created_at) || Date.now(),
    updated_at: intOrNull(t.updated_at) || Date.now(),
    deleted: t.deleted ? 1 : 0,
  };
}
function cleanProject(p) {
  return {
    id: p.id,
    name: str(p.name, 120),
    color: /^#[0-9a-fA-F]{6}$/.test(p.color || '') ? p.color : '#2f6f9f',
    position: Number.isFinite(Number(p.position)) ? Number(p.position) : 0,
    board: (() => { const b = Board.clean(p.board); return b ? JSON.stringify(b) : null; })(),
    updated_at: intOrNull(p.updated_at) || Date.now(),
    deleted: p.deleted ? 1 : 0,
  };
}

const COLOR = /^#[0-9a-fA-F]{6}$/;
function cleanEvent(e) {
  const start = date(e.start_date) || date(e.end_date) || new Date().toISOString().slice(0, 10);
  let end = date(e.end_date);
  if (!end || end < start) end = null;
  const st = time(e.start_time);
  let et = st ? time(e.end_time) : null;
  // Stesso giorno: la fine non può venire prima dell'inizio.
  if (et && (!end || end === start) && et < st) et = null;
  const remind = REMIND.has(e.remind) ? e.remind : 'none';
  return {
    id: e.id,
    title: str(e.title, 500),
    notes: str(e.notes, 20000),
    location: str(e.location, 300),
    start_date: start,
    start_time: st,
    end_date: end === start ? null : end,
    end_time: et,
    repeat: isRepeatValue(e.repeat) ? e.repeat : 'none',
    color: COLOR.test(e.color || '') ? e.color : null,
    remind,
    remind_offset: remind === 'none' ? 0 : Math.max(0, Math.min(60 * 24 * 30, intOrNull(e.remind_offset) || 0)),
    skip: [...new Set(String(e.skip || '').split(',').map(date).filter(Boolean))].sort().slice(-500).join(',') || null,
    created_at: intOrNull(e.created_at) || Date.now(),
    updated_at: intOrNull(e.updated_at) || Date.now(),
    deleted: e.deleted ? 1 : 0,
  };
}
function cleanAlarm(a) {
  const days = [...new Set(String(a.days || '').replace(/[^1-7]/g, ''))].sort().join('');
  return {
    id: a.id,
    label: str(a.label, 200),
    time: time(a.time) || '07:00',
    days,
    date: days ? null : date(a.date),
    skip: days ? [...new Set(String(a.skip || '').split(',').map(date).filter(Boolean))].sort().slice(-100).join(',') || null : null,
    enabled: a.enabled === false || a.enabled === 0 ? 0 : 1,
    snooze: Math.max(1, Math.min(60, intOrNull(a.snooze) || 10)),
    created_at: intOrNull(a.created_at) || Date.now(),
    updated_at: intOrNull(a.updated_at) || Date.now(),
    deleted: a.deleted ? 1 : 0,
  };
}

// rev: numero crescente assegnato dal server a ogni scrittura. I client
// chiedono "cosa è cambiato dopo rev N": così una modifica fatta offline ore
// prima (updated_at vecchio) arriva comunque agli altri dispositivi.
let lastRev = Math.max(
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM tasks').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM projects').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM events').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM alarms').get().r);
const nextRev = () => (lastRev = Math.max(Date.now(), lastRev + 1));
const currentRev = () => lastRev;

const TASK_COLS = ['project_id', 'parent_id', 'title', 'notes', 'status', 'position', 'due_date', 'due_time', 'start_date', 'deadline', 'deps', 'repeat', 'priority', 'time_spent', 'place', 'col', 'remind',
  'remind_offset', 'remind_at', 'reminded_at', 'completed_at', 'last_done_at', 'created_at', 'updated_at', 'deleted'];
const PROJECT_COLS = ['name', 'color', 'position', 'board', 'updated_at', 'deleted'];
const EVENT_COLS = ['title', 'notes', 'location', 'start_date', 'start_time', 'end_date', 'end_time', 'repeat', 'color', 'remind', 'remind_offset', 'skip', 'created_at', 'updated_at', 'deleted'];
const ALARM_COLS = ['label', 'time', 'days', 'date', 'skip', 'enabled', 'snooze', 'created_at', 'updated_at', 'deleted'];
const PERSONAL = new Set(['events', 'alarms']);

// Upsert "vince il più recente": una riga arrivata con updated_at più vecchio
// di quella salvata viene ignorata (e il client riceve quella del server al
// prossimo pull). Un id che appartiene a un altro utente non si tocca.
// ── Condivisione ─────────────────────────────────────────────
const MINE_OR_SHARED = `(SELECT id FROM projects WHERE user_id = @u AND deleted = 0
  UNION SELECT project_id FROM project_members WHERE user_id = @u)`;
const canAccessProject = (userId, pid) => !!pid && !!db.prepare(`SELECT 1 WHERE ? IN ${MINE_OR_SHARED}`).get(pid, { u: userId });
// Chi vede i task di un progetto: il proprietario e i membri.
function projectAudience(pid, withDeleted = false) {
  if (!pid) return [];
  const p = db.prepare(`SELECT user_id FROM projects WHERE id = ?${withDeleted ? '' : ' AND deleted = 0'}`).get(pid);
  if (!p) return [];
  return [p.user_id, ...db.prepare('SELECT user_id FROM project_members WHERE project_id = ?').all(pid).map((r) => r.user_id)];
}
const markGone = (userId, kind, id, rev) => db.prepare(`INSERT INTO gone (user_id, kind, id, rev) VALUES (?, ?, ?, ?)
  ON CONFLICT(user_id, kind, id) DO UPDATE SET rev = excluded.rev`).run(userId, kind, id, rev);

// ── Conflitti ────────────────────────────────────────────────
// Il client manda, con la riga, la versione da cui era partito (_base). Il
// server unisce campo per campo: quello che ha cambiato solo il client passa,
// quello che ha cambiato solo un altro dispositivo resta. Se entrambi hanno
// cambiato lo stesso campo vince la modifica più recente, e il client riceve
// il conflitto per poter scegliere l'altra.
const DERIVED = new Set(['remind_at', 'reminded_at', 'completed_at', 'last_done_at', 'created_at', 'updated_at', 'position']);
const same = (a, b) => (a ?? null) === (b ?? null) || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// Un orologio avanti di ore non deve bloccare la riga per tutti gli altri.
const MAX_SKEW = 5 * 60 * 1000;
function merge3(table, cols, cur, row, base, out) {
  const mineNewer = row.updated_at >= cur.updated_at;
  const merged = { id: row.id };
  let mineTouched = false;
  for (const c of cols) {
    const mine = row[c], b = base[c], theirs = cur[c];
    if (same(mine, b)) merged[c] = theirs;
    else if (same(theirs, b) || same(theirs, mine)) { merged[c] = mine; mineTouched = true; }
    else {
      merged[c] = mineNewer ? mine : theirs;
      mineTouched = true;
      if (!DERIVED.has(c)) out.push({ kind: table, id: row.id, field: c, mine, theirs, kept: mineNewer ? 'mine' : 'theirs' });
    }
  }
  // Cancellato altrove mentre qui lo si modificava: resta cancellato, ma lo si dice.
  if (cur.deleted && !row.deleted && same(base.deleted, 0) && mineTouched && !out.some((x) => x.id === row.id && x.field === 'deleted')) {
    out.push({ kind: table, id: row.id, field: 'deleted', mine: 0, theirs: 1, kept: 'theirs' });
  }
  merged.updated_at = Math.max(row.updated_at, cur.updated_at) + 1;
  return merged;
}

function upsert(table, cols, userId, row, base = null, conflicts = []) {
  row.updated_at = Math.min(row.updated_at, Date.now() + MAX_SKEW);
  const cur = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(row.id);
  // Task di un altro: si modifica solo se sta in un progetto condiviso con me,
  // e non lo si può spostare in un progetto che il proprietario non vede.
  if (cur && cur.user_id !== userId) {
    if (PERSONAL.has(table)) return false;
    if (table === 'projects') {
      // Progetto condiviso: un membro cambia solo le colonne del Kanban.
      if (!canAccessProject(userId, cur.id)) return false;
      for (const c of cols) if (c !== 'board' && c !== 'updated_at') row[c] = cur[c];
    } else {
      if (!canAccessProject(userId, cur.project_id)) return false;
      if (row.project_id !== cur.project_id && !projectAudience(row.project_id).includes(cur.user_id)) row.project_id = cur.project_id;
    }
  }
  if (!cur && table === 'tasks' && row.project_id && !canAccessProject(userId, row.project_id)) row.project_id = null;
  if (cur && base) {
    const found = [];
    const m = merge3(table, cols, cur, row, base, found);
    conflicts.push(...found);
    // Nulla da cambiare e il client ha già la stessa riga: niente scrittura.
    // Se invece il client ha una versione diversa, si riscrive con un rev
    // nuovo così gli torna indietro quella giusta.
    if (cols.every((c) => c === 'updated_at' || (same(m[c], cur[c]) && same(row[c], cur[c])))) return false;
    Object.assign(row, m);
  } else if (cur && cur.updated_at >= row.updated_at) return false;
  if (table === 'tasks' && cur) {
    // Promemoria spostato: va inviato di nuovo. Se il client non sa che è già
    // partito (reminded_at vuoto), non lo si fa ripartire.
    if (row.remind_at !== cur.remind_at) row.reminded_at = null;
    else if (!row.reminded_at) row.reminded_at = cur.reminded_at;
  }
  const all = ['id', 'user_id', 'rev', ...cols];
  db.prepare(`INSERT INTO ${table} (${all.join(',')}) VALUES (${all.map(() => '?').join(',')})
    ON CONFLICT(id) DO UPDATE SET rev = excluded.rev, ${cols.map((c) => `${c} = excluded.${c}`).join(', ')}`)
    .run(row.id, userId, nextRev(), ...cols.map((c) => row[c]));
  logActivity(userId, cur ? cur.user_id : userId, table, cur, row);
  // Spostato fuori da un progetto condiviso: chi non lo vede più lo deve sapere.
  if (table === 'tasks' && cur && cur.project_id && cur.project_id !== row.project_id) {
    const still = new Set([cur.user_id, ...projectAudience(row.project_id)]);
    for (const u of projectAudience(cur.project_id, true)) if (!still.has(u)) markGone(u, 'tasks', row.id, nextRev());
  }
  return true;
}

// ── Registro delle attività ──────────────────────────────────
// Da dove arriva la scrittura: «browser», il nome del dispositivo, «email»,
// «notifica», «calendario». Lo imposta chi chiama applyChanges o patchTask.
let source = null;
const insActivity = db.prepare('INSERT INTO activity (user_id, owner_id, at, kind, item_id, title, action, changes, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
function logActivity(userId, ownerId, table, cur, row) {
  const d = Activity.diff(table, cur, row);
  if (!d) return;
  insActivity.run(userId, ownerId, Date.now(), table, d.item_id, d.title, d.action, d.changes.length ? JSON.stringify(d.changes) : null, source ? str(source, 60) : null);
}
// Le voci più recenti prima; before: per caricare le precedenti.
function activityFor(userId, { before = null, limit = 200, kind = null, item = null, from = null } = {}) {
  const q = { u: userId, b: Number(before) || Number.MAX_SAFE_INTEGER, n: Math.max(1, Math.min(5000, Number(limit) || 200)), k: kind, i: item, f: Number(from) || 0 };
  return db.prepare(`SELECT a.*, u.display_name AS who_name, u.username AS who_user FROM activity a JOIN users u ON u.id = a.user_id
    WHERE (a.user_id = @u OR a.owner_id = @u) AND a.id < @b AND a.at >= @f AND (@k IS NULL OR a.kind = @k) AND (@i IS NULL OR a.item_id = @i)
    ORDER BY a.id DESC LIMIT @n`).all(q).map((a) => ({
    id: a.id, at: a.at, kind: a.kind, item_id: a.item_id, title: a.title, action: a.action, source: a.source,
    changes: a.changes ? (() => { try { return JSON.parse(a.changes); } catch { return []; } })() : [],
    who: a.user_id === userId ? null : a.who_name || a.who_user,
  }));
}
// Si tiene un anno di registro.
const purgeActivity = (now = Date.now()) => db.prepare('DELETE FROM activity WHERE at < ?').run(now - 366 * 86400000).changes;

const baseOf = (x, clean) => (x && typeof x._base === 'object' && x._base ? clean({ ...x._base, id: x.id }) : null);
const applyChangesTx = db.transaction((userId, { tasks = [], projects = [], events = [], alarms = [] }, conflicts = []) => {
  let applied = 0;
  for (const e of (Array.isArray(events) ? events : []).slice(0, 20000)) if (isId(e?.id) && upsert('events', EVENT_COLS, userId, cleanEvent(e), baseOf(e, cleanEvent), conflicts)) applied++;
  for (const a of (Array.isArray(alarms) ? alarms : []).slice(0, 500)) if (isId(a?.id) && upsert('alarms', ALARM_COLS, userId, cleanAlarm(a), baseOf(a, cleanAlarm), conflicts)) applied++;
  for (const p of projects.slice(0, 5000)) if (isId(p?.id) && upsert('projects', PROJECT_COLS, userId, cleanProject(p), baseOf(p, cleanProject), conflicts)) applied++;
  for (const t of tasks.slice(0, 20000)) if (isId(t?.id) && upsert('tasks', TASK_COLS, userId, cleanTask(t), baseOf(t, cleanTask), conflicts)) applied++;
  return applied;
});
function applyChanges(userId, changes, conflicts = [], from = null) {
  source = from;
  try { return applyChangesTx(userId, changes, conflicts); } finally { source = null; }
}

function changesSince(userId, since = 0) {
  const q = { u: userId, s: since };
  const tasks = db.prepare(`SELECT * FROM tasks WHERE rev > @s AND (user_id = @u OR project_id IN ${MINE_OR_SHARED}) ORDER BY rev`).all(q).map(stripUser);
  const projects = db.prepare(`SELECT p.*, u.display_name AS owner_name, u.username AS owner_user,
      (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id) AS members
    FROM projects p JOIN users u ON u.id = p.user_id
    WHERE p.rev > @s AND (p.user_id = @u OR p.id IN (SELECT project_id FROM project_members WHERE user_id = @u)) ORDER BY p.rev`).all(q)
    .map((p) => {
      const { owner_name, owner_user, members, ...rest } = p;
      const r = stripUser(rest);
      r.members = members;
      if (p.user_id !== userId) r.owner = owner_name || owner_user;
      return r;
    });
  // Non più visibili: si mandano come cancellati (solo se davvero non li vede).
  for (const g of db.prepare('SELECT * FROM gone WHERE user_id = @u AND rev > @s').all(q)) {
    if (g.kind === 'tasks' && !db.prepare(`SELECT 1 FROM tasks WHERE id = @id AND (user_id = @u OR project_id IN ${MINE_OR_SHARED})`).get({ ...q, id: g.id })) {
      tasks.push({ id: g.id, deleted: 1, updated_at: g.rev });
    }
    if (g.kind === 'projects' && !canAccessProject(userId, g.id)) projects.push({ id: g.id, name: '', deleted: 1, updated_at: g.rev });
  }
  const events = db.prepare('SELECT * FROM events WHERE user_id = @u AND rev > @s ORDER BY rev').all(q).map(stripUser);
  const alarms = db.prepare('SELECT * FROM alarms WHERE user_id = @u AND rev > @s ORDER BY rev').all(q).map(stripUser);
  return { tasks, projects, events, alarms, rev: lastRev };
}

// Condivide un progetto: il membro riceve progetto e task al prossimo sync.
const shareProject = db.transaction((ownerId, pid, memberId) => {
  const p = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ? AND deleted = 0').get(pid, ownerId);
  if (!p) throw new Error('Progetto non trovato sul server: sincronizza e riprova');
  if (memberId === ownerId) throw new Error('Il progetto è già tuo');
  db.prepare('INSERT OR IGNORE INTO project_members (project_id, user_id, added_at) VALUES (?, ?, ?)').run(pid, memberId, Date.now());
  db.prepare("DELETE FROM gone WHERE user_id = ? AND (id = ? OR id IN (SELECT id FROM tasks WHERE project_id = ?))").run(memberId, pid, pid);
  const r = nextRev();
  db.prepare('UPDATE projects SET rev = ? WHERE id = ?').run(r, pid);
  db.prepare('UPDATE tasks SET rev = ? WHERE project_id = ?').run(r, pid);
});
const unshareProject = db.transaction((pid, memberId) => {
  if (!db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(pid, memberId).changes) return false;
  const r = nextRev();
  markGone(memberId, 'projects', pid, r);
  for (const t of db.prepare('SELECT id FROM tasks WHERE project_id = ? AND user_id != ?').all(pid, memberId)) markGone(memberId, 'tasks', t.id, r);
  // per gli altri il numero di membri è cambiato
  db.prepare('UPDATE projects SET rev = ? WHERE id = ?').run(nextRev(), pid);
  return true;
});
const projectOwner = (pid) => db.prepare('SELECT user_id FROM projects WHERE id = ? AND deleted = 0').get(pid)?.user_id ?? null;
const projectMembers = (pid) => db.prepare(`SELECT u.id, u.username, u.display_name FROM project_members m JOIN users u ON u.id = m.user_id
  WHERE m.project_id = ? ORDER BY u.username`).all(pid);
function stripUser(r) {
  const { user_id, rev, ...rest } = r;
  if (typeof rest.place === 'string') { try { rest.place = JSON.parse(rest.place); } catch { rest.place = null; } }
  if (typeof rest.board === 'string') rest.board = Board.clean(rest.board);
  if ('deps' in rest) rest.deps = Plan.clean(rest.deps, rest.id);
  return rest;
}

const getTask = (userId, id) => {
  const t = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ? AND deleted = 0').get(id, userId);
  return t ? stripUser(t) : null;
};
// Chi può vedere un task (e i suoi allegati): chi lo possiede.
const canAccessTask = (userId, id) => {
  const t = db.prepare('SELECT user_id, project_id FROM tasks WHERE id = ? AND deleted = 0').get(String(id));
  return !!t && (t.user_id === userId || canAccessProject(userId, t.project_id));
};
const childrenOf = (userId, id) => db.prepare('SELECT * FROM tasks WHERE user_id = ? AND parent_id = ? AND deleted = 0')
  .all(userId, id).map(stripUser);
function patchTask(userId, id, fields, from = null) {
  const t = getTask(userId, id);
  if (!t) return null;
  const next = cleanTask({ ...t, ...fields, id, updated_at: Math.max(Date.now(), t.updated_at + 1) });
  source = from;
  try { upsert('tasks', TASK_COLS, userId, next); } finally { source = null; }
  return getTask(userId, id);
}

// Promemoria da inviare: scaduti, non ancora inviati, task non fatto.
// Quelli più vecchi di un giorno (server spento a lungo) si segnano come
// inviati senza notificare.
const dueReminders = (now) => db.prepare(`SELECT * FROM tasks WHERE remind_at IS NOT NULL AND reminded_at IS NULL
  AND remind_at <= ? AND deleted = 0 AND status != 'done' AND remind != 'none' ORDER BY remind_at LIMIT 200`).all(now);
// reminded_at non cambia updated_at: è uno stato del server, e i client
// non devono ricevere il task come "modificato".
const markReminded = (id, at) => db.prepare('UPDATE tasks SET reminded_at = ? WHERE id = ?').run(at, id);

// Per le notifiche push dei promemoria degli eventi (push.js).
const userAlarms = (userId) => db.prepare('SELECT * FROM alarms WHERE user_id = ? AND deleted = 0').all(userId).map(stripUser);
const liveEventsWithReminders = () => db.prepare("SELECT * FROM events WHERE deleted = 0 AND remind != 'none'").all();

// ── Allegati ─────────────────────────────────────────────────
const ATTACH_DIR = path.join(path.dirname(DB_PATH), 'attachments');
fs.mkdirSync(ATTACH_DIR, { recursive: true });
const attachPath = (id) => path.join(ATTACH_DIR, id);
function addAttachment(userId, taskId, { name, mime, data }) {
  const id = crypto.randomUUID();
  fs.writeFileSync(attachPath(id), data);
  const row = { id, user_id: userId, task_id: taskId, name: str(name, 200) || 'file', mime: str(mime, 120) || 'application/octet-stream', size: data.length, created_at: Date.now() };
  db.prepare('INSERT INTO attachments (id, user_id, task_id, name, mime, size, created_at) VALUES (@id, @user_id, @task_id, @name, @mime, @size, @created_at)').run(row);
  return stripUser(row);
}
const listAttachments = (taskId) => db.prepare('SELECT * FROM attachments WHERE task_id = ? ORDER BY created_at').all(taskId).map(stripUser);
const getAttachment = (id) => db.prepare('SELECT * FROM attachments WHERE id = ?').get(String(id)) || null;
function deleteAttachment(id) {
  db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
  fs.rmSync(attachPath(id), { force: true });
}
// Task eliminati da più di 30 giorni: via anche i loro allegati.
function purgeAttachments(now = Date.now()) {
  const old = db.prepare(`SELECT a.id FROM attachments a LEFT JOIN tasks t ON t.id = a.task_id
    WHERE t.id IS NULL OR (t.deleted = 1 AND t.updated_at < ?)`).all(now - 30 * 86400000);
  for (const a of old) deleteAttachment(a.id);
  return old.length;
}

// Cancellazioni più vecchie di 180 giorni: i dispositivi le hanno ricevute da
// tempo. Uno rimasto spento più a lungo potrebbe rivedere quelle righe.
function purgeTombstones(now = Date.now()) {
  const old = now - 180 * 86400000;
  let n = 0;
  for (const t of ['tasks', 'projects', 'events', 'alarms']) n += db.prepare(`DELETE FROM ${t} WHERE deleted = 1 AND updated_at < ?`).run(old).changes;
  n += db.prepare('DELETE FROM gone WHERE rev < ?').run(old).changes;
  n += purgeActivity(now);
  return n;
}

// ── Web push ─────────────────────────────────────────────────
function savePushSub(userId, sub, label) {
  db.prepare(`INSERT INTO push_subs (user_id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label`)
    .run(userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, str(label, 120) || null, Date.now());
}
const pushSubsFor = (userId) => db.prepare('SELECT * FROM push_subs WHERE user_id = ?').all(userId);
const deletePushSub = (endpoint, userId = null) => userId == null
  ? db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(endpoint)
  : db.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').run(endpoint, userId);

module.exports = {
  raw: db, getSetting, setSetting,
  hashPassword, checkPassword, countUsers, getUser, getUserByUsername, listUsers, createUser, setPassword, setUserActive, touchLogin,
  createDevice, deviceByToken, listDevices, deleteDevice,
  createCalendarToken, hasCalendarToken, deleteCalendarToken, userByCalendarToken, liveRows,
  cleanTask, cleanEvent, cleanAlarm, applyChanges, activityFor, purgeActivity, liveEventsWithReminders, userAlarms, changesSince, currentRev, getTask, childrenOf, patchTask, dueReminders, markReminded,
  savePushSub, pushSubsFor, deletePushSub,
  canAccessTask, canAccessProject, projectAudience, shareProject, unshareProject, projectOwner, projectMembers, addAttachment, listAttachments, getAttachment, deleteAttachment, purgeAttachments, purgeTombstones, attachPath,
};
