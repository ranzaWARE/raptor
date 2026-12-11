// Test di carico e di concorrenza di Raptor: un server vero (processo a
// parte, come in Docker) su un DB popolato da seed.js, e N utenti che fanno
// quello che fa l'app: sync completo all'apertura, sync ogni minuto, modifiche
// ai task propri e a quelli dei progetti condivisi, commenti, registro.
//
//   node carico.js DB_DIR [secondi per livello] [concorrenze, es. 1,4,16,64]
//
// Stampa latenze (p50/p95/p99), richieste al secondo, CPU e memoria del
// server per ogni livello di concorrenza, poi le verifiche di coerenza.
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const [dir, secs = '15', levels = '1,4,16,64'] = process.argv.slice(2);
if (!dir) { console.error('uso: node carico.js DB_DIR [secondi] [concorrenze]'); process.exit(1); }
const DB = path.join(dir, 'raptor.db');
const shared = JSON.parse(fs.readFileSync(DB + '.shared.json', 'utf8'));
const PORT = 3900 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const users = [];
const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);

// ── Server ───────────────────────────────────────────────────
const srv = spawn(process.execPath, [path.join(__dirname, '../../backend/server.js')], {
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, SESSION_SECRET: 'x'.repeat(40), ALLOW_HTTP: 'true',
    CERT_PATH: '/nonexistent', KEY_PATH: '/nonexistent', API_RATE_PER_MIN: '1000000', NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let srvErr = '';
srv.stderr.on('data', (d) => { srvErr += d; });
srv.stdout.on('data', () => {});
process.on('exit', () => srv.kill());
const TICK = 100; // tick del kernel (getconf CLK_TCK)
function procStat() {
  const s = fs.readFileSync(`/proc/${srv.pid}/stat`, 'utf8').split(') ')[1].split(' ');
  const rss = Number(fs.readFileSync(`/proc/${srv.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1]) / 1024;
  return { cpu: (Number(s[11]) + Number(s[12])) / TICK, rss };
}

// ── Client ───────────────────────────────────────────────────
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const t = performance.now();
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    const ms = performance.now() - t;
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, ms, bytes: text.length };
  };
}

async function main() {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/healthz')).ok) break; } catch {} await sleep(100); }
  const nUsers = (await (async () => { const c = client(); await c('/api/login', { body: { username: 'u0', password: 'password-lunga' } }); return (await c('/api/admin/users')).json.users.length; })());
  for (let i = 0; i < nUsers; i++) {
    const c = client();
    const r = await c('/api/login', { body: { username: `u${i}`, password: 'password-lunga' } });
    if (r.status !== 200) throw new Error(`login u${i}: ${r.status}`);
    users.push({ i, c, since: 0, rows: new Map(), mine: [] });
  }
  const out = { utenti: nUsers };

  // 1) Apertura dell'app: sync completo, uno alla volta e tutti insieme.
  const cold = [];
  for (const u of users.slice(0, 10)) { const r = await u.c('/api/sync', { body: { since: 0 } }); cold.push({ ms: r.ms, kb: r.bytes / 1024, tasks: r.json.tasks.length }); }
  out.sync_completo = { ms_medio: avg(cold.map((x) => x.ms)), kb_medio: avg(cold.map((x) => x.kb)), task_medi: avg(cold.map((x) => x.tasks)) };
  // Tutti aprono l'app su un dispositivo nuovo nello stesso momento; intanto
  // un utente già collegato continua a sincronizzare: quanto aspetta?
  take(users[0], (await users[0].c('/api/sync', { body: { since: 0 } })).json);
  let t = performance.now();
  let peak = procStat().rss, stormDone = false;
  const mon0 = setInterval(() => { try { peak = Math.max(peak, procStat().rss); } catch {} }, 100);
  const probe = [];
  const prober = (async () => { const u = users[0]; while (!stormDone) { const r = await u.c('/api/sync', { body: { since: u.since } }); take(u, r.json); probe.push(r.ms); await sleep(50); } })();
  const all = await Promise.all(users.map(async (u) => { const r = await u.c('/api/sync', { body: { since: 0 } }); take(u, r.json); return r.ms; }));
  stormDone = true; await prober; clearInterval(mon0);
  probe.sort((a, b) => a - b);
  out.tutti_aprono_insieme = { utenti: users.length, secondi_totali: +((performance.now() - t) / 1000).toFixed(2), ms_max: Math.round(Math.max(...all)),
    rss_mb_picco: Math.round(peak), sync_normale_intanto: { n: probe.length, p50: Math.round(pct(probe, 0.5)), max: Math.round(probe[probe.length - 1] || 0) } };

  // 2) Livelli di concorrenza: ognuno dei C «utenti attivi» manda richieste
  // una dopo l'altra, senza pause (carico massimo).
  out.livelli = [];
  for (const C of levels.split(',').map(Number)) {
    const lat = { sync: [], modifica: [], nuovo: [], commento: [], registro: [] };
    let errors = 0, n = 0;
    const s0 = procStat(); const t0 = performance.now(); const end = t0 + Number(secs) * 1000;
    let peakRss = s0.rss;
    const mon = setInterval(() => { try { peakRss = Math.max(peakRss, procStat().rss); } catch {} }, 250);
    await Promise.all(Array.from({ length: C }, async (_, w) => {
      while (performance.now() < end) {
        const u = users[(w + n) % users.length];
        const kind = pick();
        const r = await act(u, kind);
        n++;
        if (r.status !== 200) { errors++; if (errors < 5) console.error('errore', kind, r.status, JSON.stringify(r.json).slice(0, 200)); }
        lat[kind].push(r.ms);
      }
    }));
    clearInterval(mon);
    const s1 = procStat(); const dt = (performance.now() - t0) / 1000;
    const flat = Object.values(lat).flat().sort((a, b) => a - b);
    const row = { concorrenza: C, richieste: n, rps: Math.round(n / dt), errori: errors, cpu_server: +((s1.cpu - s0.cpu) / dt).toFixed(2), rss_mb_max: Math.round(peakRss),
      p50: +pct(flat, 0.5).toFixed(1), p95: +pct(flat, 0.95).toFixed(1), p99: +pct(flat, 0.99).toFixed(1) };
    for (const [k, v] of Object.entries(lat)) { v.sort((a, b) => a - b); row[k] = `${v.length} · p50 ${pct(v, 0.5).toFixed(1)} · p95 ${pct(v, 0.95).toFixed(1)}`; }
    out.livelli.push(row);
    console.error(JSON.stringify(row));
  }

  // 3) Coerenza: tutti modificano lo stesso task condiviso nello stesso
  // istante, ognuno un campo diverso (partendo dalla stessa versione).
  out.coerenza = await coherence(users.slice(0, KEEP));
  out.db_mb = +(fs.statSync(DB).size / 1048576).toFixed(1);
  out.wal_mb = fs.existsSync(DB + '-wal') ? +(fs.statSync(DB + '-wal').size / 1048576).toFixed(1) : 0;
  if (/Error|errore/i.test(srvErr)) out.errori_server = srvErr.split('\n').filter((l) => /Error|errore/i.test(l)).slice(0, 10);
  console.log(JSON.stringify(out, null, 2));
  srv.kill();
  process.exit(0);
}
const avg = (a) => Math.round(a.reduce((x, y) => x + y, 0) / a.length);
// Le righe si tengono solo per i primi 50 utenti: con 300 utenti che vedono
// 20.000 task ciascuno il generatore di carico finirebbe la memoria prima del server.
const KEEP = 50;
function take(u, j) {
  if (!j) return;
  u.since = Math.max(u.since, j.rev || 0);
  if (u.i >= KEEP) return;
  for (const t of j.tasks || []) { if (t.deleted) u.rows.delete(t.id); else u.rows.set(t.id, t); }
}
// Il miscuglio di un ufficio: molti sync a vuoto, qualche modifica.
function pick() {
  const r = Math.random();
  return r < 0.70 ? 'sync' : r < 0.85 ? 'modifica' : r < 0.93 ? 'nuovo' : r < 0.97 ? 'commento' : 'registro';
}
async function act(u, kind) {
  if (kind === 'sync') { const r = await u.c('/api/sync', { body: { since: u.since } }); take(u, r.json); return r; }
  if (kind === 'nuovo') {
    const now = Date.now();
    const sp = shared[Math.floor(Math.random() * shared.length)];
    const t = { id: crypto.randomUUID(), title: `Nuovo da u${u.i}`, project_id: Math.random() < 0.5 ? sp.id : null, created_at: now, updated_at: now };
    const r = await u.c('/api/sync', { body: { since: u.since, tasks: [t] } }); take(u, r.json); return r;
  }
  const tasks = [...users[u.i % KEEP].rows.values()];
  const t = tasks[Math.floor(Math.random() * tasks.length)];
  if (kind === 'modifica') {
    const next = { ...t, _base: { ...t }, title: t.title.replace(/ \*\d+$/, '') + ` *${Math.floor(Math.random() * 100)}`, status: Math.random() < 0.2 ? 'done' : t.status, updated_at: Date.now() };
    const r = await u.c('/api/sync', { body: { since: u.since, tasks: [next] } }); take(u, r.json); return r;
  }
  if (kind === 'commento') return u.c(`/api/tasks/${t.id}/comments`, { body: { body: `Commento di u${u.i}` } });
  return u.c('/api/activity?limit=100');
}

async function coherence(users) {
  const res = {};
  // Un task di un progetto del team: lo vedono tutti.
  const owner = users[0];
  await Promise.all(users.map(async (u) => { const r = await u.c('/api/sync', { body: { since: u.since } }); take(u, r.json); }));
  const pid = shared[0].id;
  const t = [...owner.rows.values()].find((x) => x.project_id === pid);
  const fields = ['notes', 'due_date', 'priority', 'due_time', 'labels', 'title'];
  const values = { notes: 'nota concorrente', due_date: '2027-01-15', priority: 3, due_time: '16:45', labels: ['urgente'], title: 'Titolo concorrente' };
  const writers = users.slice(0, fields.length);
  const baseRow = { ...t };
  await Promise.all(writers.map((u, k) => u.c('/api/sync', { body: { since: u.since, tasks: [{ ...baseRow, _base: baseRow, [fields[k]]: values[fields[k]], updated_at: Date.now() }] } })));
  await Promise.all(users.map(async (u) => { const r = await u.c('/api/sync', { body: { since: u.since } }); take(u, r.json); }));
  const finalRow = owner.rows.get(t.id);
  res.campi_diversi_tutti_salvati = fields.every((f) => JSON.stringify(finalRow[f]) === JSON.stringify(values[f]));
  if (!res.campi_diversi_tutti_salvati) res.campi_persi = fields.filter((f) => JSON.stringify(finalRow[f]) !== JSON.stringify(values[f]));

  // Stesso campo da tutti: uno vince, gli altri ricevono il conflitto.
  const b2 = { ...finalRow };
  const rs = await Promise.all(users.slice(0, 10).map((u, k) => u.c('/api/sync', { body: { since: u.since, tasks: [{ ...b2, _base: b2, title: `Vince ${k}`, updated_at: Date.now() + k }] } })));
  res.stesso_campo_conflitti_segnalati = rs.reduce((n, r) => n + (r.json.conflicts || []).length, 0);

  // Tutti devono vedere la stessa cosa nei progetti che vedono.
  await Promise.all(users.map(async (u) => { const r = await u.c('/api/sync', { body: { since: u.since } }); take(u, r.json); }));
  const fresh = await Promise.all(users.map(async (u) => { const r = await u.c('/api/sync', { body: { since: 0 } }); const m = new Map(r.json.tasks.filter((x) => !x.deleted).map((x) => [x.id, x])); return m; }));
  let diverse = 0, mancanti = 0, extra = 0;
  users.forEach((u, k) => {
    for (const [id, row] of fresh[k]) { const mine = u.rows.get(id); if (!mine) mancanti++; else if (mine.updated_at !== row.updated_at || mine.title !== row.title) diverse++; }
    for (const id of u.rows.keys()) if (!fresh[k].has(id)) extra++;
  });
  res.sync_incrementale_uguale_al_completo = !diverse && !mancanti && !extra;
  if (!res.sync_incrementale_uguale_al_completo) Object.assign(res, { diverse, mancanti, extra });
  // Le copie dello stesso task sono identiche per tutti.
  const seen = new Map(); let disaccordi = 0;
  for (const m of fresh) for (const [id, row] of m) { const h = JSON.stringify([row.title, row.updated_at, row.status, row.notes]); if (seen.has(id) && seen.get(id) !== h) disaccordi++; seen.set(id, h); }
  res.stessa_copia_per_tutti = disaccordi === 0;
  return res;
}

main().catch((e) => { console.error(e); console.error(srvErr.slice(-2000)); srv.kill(); process.exit(1); });
