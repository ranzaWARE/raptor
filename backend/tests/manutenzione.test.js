// Versione dello schema, indici del sync e backup degli allegati.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-manut-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
const db = require('../db');

test('schema: versione e indici del sync', () => {
  const D = new (require('better-sqlite3'))(process.env.DB_PATH, { readonly: true });
  assert.ok(D.pragma('user_version', { simple: true }) >= 2);
  const cols = D.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  assert.ok(cols.includes('first_name') && cols.includes('last_name'));
  const idx = new Set(D.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name));
  for (const i of ['tasks_project_rev', 'events_project_rev', 'projects_parent']) assert.ok(idx.has(i), i);
  const plan = D.prepare(`EXPLAIN QUERY PLAN SELECT * FROM tasks WHERE rev > 0 AND (user_id = 1 OR project_id IN (SELECT id FROM projects WHERE user_id = 1))`).all().map((r) => r.detail).join(' | ');
  assert.match(plan, /tasks_project_rev/);
  assert.doesNotMatch(plan, /SCAN tasks/);
  D.close();
});

test('schema: un DB di una versione più nuova non si apre', () => {
  const f = path.join(dir, 'nuovo.db');
  const D = new (require('better-sqlite3'))(f);
  D.pragma('user_version = 999');
  D.close();
  assert.throws(() => execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: path.join(__dirname, '..'), env: { ...process.env, DB_PATH: f }, stdio: 'pipe' }), /più nuova/);
});

test('backup: DB e allegati, i tolti restano per BACKUP_KEEP giorni', () => {
  const u = db.createUser({ username: 'bk', password: 'password1' });
  assert.ok(u);
  const att = path.join(dir, 'attachments');
  fs.writeFileSync(path.join(att, 'a1'), 'uno');
  fs.writeFileSync(path.join(att, 'a2'), 'due');
  const out = path.join(dir, 'backups');
  const run = () => execFileSync(process.execPath, [path.join(__dirname, '..', 'backup.js')], { env: { ...process.env, BACKUP_DIR: out, BACKUP_KEEP: '3' } }).toString();
  run();
  assert.ok(fs.readdirSync(out).some((f) => /^raptor-.*\.db$/.test(f)));
  assert.strictEqual(fs.readFileSync(path.join(out, 'attachments', 'a1'), 'utf8'), 'uno');
  fs.rmSync(path.join(att, 'a2'));
  run();
  assert.ok(fs.existsSync(path.join(out, 'attachments', 'a2.gone')));
  const old = new Date(Date.now() - 10 * 86400000);
  fs.utimesSync(path.join(out, 'attachments', 'a2.gone'), old, old);
  run();
  assert.ok(!fs.existsSync(path.join(out, 'attachments', 'a2.gone')));
  assert.ok(fs.existsSync(path.join(out, 'attachments', 'a1')));
});
