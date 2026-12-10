// Backup coerente del DB (VACUUM INTO) in BACKUP_DIR, tenendo le ultime
// BACKUP_KEEP copie, e copia degli allegati in BACKUP_DIR/attachments.
// Lo lancia crond ogni notte; a mano:
//   docker exec raptor node /app/backup.js
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const src = process.env.DB_PATH || '/app/data/raptor.db';
const dir = process.env.BACKUP_DIR || '/app/backups';
const keep = Number(process.env.BACKUP_KEEP || 30);
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
let out = path.join(dir, `raptor-${stamp}.db`);
// Lanciato due volte nello stesso secondo: il secondo file prende un suffisso.
for (let i = 2; fs.existsSync(out); i++) out = path.join(dir, `raptor-${stamp}-${i}.db`);
const db = new Database(src, { readonly: true });
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
db.close();
const check = new Database(out, { readonly: true });
const ok = check.pragma('integrity_check', { simple: true });
check.close();
if (ok !== 'ok') { console.error(`[backup] ${out} non integro: ${ok}`); process.exit(1); }
const old = fs.readdirSync(dir).filter((f) => /^raptor-.*\.db$/.test(f)).sort().reverse().slice(keep);
for (const f of old) fs.unlinkSync(path.join(dir, f));

// Allegati: un file per id, che non cambia mai. Si copiano solo quelli nuovi.
const attSrc = path.join(path.dirname(src), 'attachments');
const attDst = path.join(dir, 'attachments');
let copied = 0, removed = 0;
if (fs.existsSync(attSrc)) {
  fs.mkdirSync(attDst, { recursive: true });
  const live = new Set(fs.readdirSync(attSrc));
  for (const f of live) {
    const to = path.join(attDst, f);
    if (fs.existsSync(to)) continue;
    fs.copyFileSync(path.join(attSrc, f), to + '.tmp');
    fs.renameSync(to + '.tmp', to);
    copied++;
  }
  // Tolto dal server: diventa «.gone» con la data di oggi, e si cancella
  // quando nessuna copia del DB tenuta lo può più citare.
  const now = new Date();
  const limit = now.getTime() - (keep + 1) * 86400000;
  for (const f of fs.readdirSync(attDst)) {
    const p = path.join(attDst, f);
    if (f.endsWith('.tmp')) fs.rmSync(p, { force: true });
    else if (f.endsWith('.gone')) { if (fs.statSync(p).mtimeMs < limit) { fs.rmSync(p, { force: true }); removed++; } }
    else if (!live.has(f)) { fs.renameSync(p, p + '.gone'); fs.utimesSync(p + '.gone', now, now); }
  }
}
console.log(`[backup] ${new Date().toISOString()} ${out} · allegati: ${copied} nuovi, ${removed} tolti`);
