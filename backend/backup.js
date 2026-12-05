// Backup coerente del DB (VACUUM INTO) in BACKUP_DIR, tenendo le ultime
// BACKUP_KEEP copie. Lo lancia crond ogni notte; a mano:
//   docker exec raptor node /app/backup.js
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const src = process.env.DB_PATH || '/app/data/raptor.db';
const dir = process.env.BACKUP_DIR || '/app/backups';
const keep = Number(process.env.BACKUP_KEEP || 30);
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
const out = path.join(dir, `raptor-${stamp}.db`);
const db = new Database(src, { readonly: true });
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
db.close();
const check = new Database(out, { readonly: true });
const ok = check.pragma('integrity_check', { simple: true });
check.close();
if (ok !== 'ok') { console.error(`[backup] ${out} non integro: ${ok}`); process.exit(1); }
const old = fs.readdirSync(dir).filter((f) => /^raptor-.*\.db$/.test(f)).sort().reverse().slice(keep);
for (const f of old) fs.unlinkSync(path.join(dir, f));
console.log(`[backup] ${new Date().toISOString()} ${out}`);
