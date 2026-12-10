// Invio dei webhook: POST JSON firmato (X-Raptor-Signature: sha256=HMAC del
// corpo con il segreto del webhook), 5 secondi al massimo, nessun redirect.
// Contro gli abusi (SSRF): l'indirizzo viene risolto e controllato al momento
// della connessione; loopback, link-local (169.254.x, metadati del cloud),
// multicast e indirizzi non instradabili sono sempre vietati, le reti private
// (10.x, 192.168.x, …) solo con WEBHOOK_ALLOW_PRIVATE=true (es. n8n in casa).
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const crypto = require('crypto');

const TIMEOUT = 5000;

function ipKind(ip) {
  let a = ip;
  if (net.isIPv6(a)) {
    const low = a.toLowerCase();
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(low);
    if (m) a = m[1];
    else {
      if (low === '::1' || low === '::') return 'blocked';
      if (/^fe[89ab]/.test(low) || /^ff/.test(low)) return 'blocked';   // link-local, multicast
      if (/^f[cd]/.test(low)) return 'private';                          // ULA
      return 'public';
    }
  }
  const p = a.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return 'blocked';
  if (p[0] === 127 || p[0] === 0 || (p[0] === 169 && p[1] === 254) || p[0] >= 224 || (p[0] === 100 && p[1] >= 64 && p[1] <= 127)) return 'blocked';
  if (p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)) return 'private';
  return 'public';
}
const allowed = (ip) => { const k = ipKind(ip); return k === 'public' || (k === 'private' && process.env.WEBHOOK_ALLOW_PRIVATE === 'true'); };

// lookup che rifiuta gli indirizzi vietati: vale anche contro il DNS rebinding,
// perché è l'indirizzo usato davvero per la connessione.
function safeLookup(host, opts, cb) {
  dns.lookup(host, { ...opts, all: true }, (err, list) => {
    if (err) return cb(err);
    const ok = list.filter((x) => allowed(x.address));
    if (!ok.length) return cb(new Error('indirizzo non permesso'));
    if (opts && opts.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}

const sign = (secret, body) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

function post(url, secret, event, payload) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch { return resolve({ ok: false, status: 'indirizzo non valido' }); }
    if (net.isIP(u.hostname.replace(/^\[|\]$/g, '')) && !allowed(u.hostname.replace(/^\[|\]$/g, ''))) return resolve({ ok: false, status: 'indirizzo non permesso' });
    const body = JSON.stringify(payload);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method: 'POST', lookup: safeLookup, timeout: TIMEOUT, agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'Raptor-Webhook/1',
        'X-Raptor-Event': event, 'X-Raptor-Delivery': crypto.randomUUID(), 'X-Raptor-Signature': sign(secret, body) },
    }, (res) => {
      res.resume(); // la risposta non serve
      const ok = res.statusCode >= 200 && res.statusCode < 300;
      resolve({ ok, status: `HTTP ${res.statusCode}` });
    });
    req.on('timeout', () => req.destroy(new Error('tempo scaduto')));
    req.on('error', (e) => resolve({ ok: false, status: e.message.slice(0, 120) }));
    req.end(body);
  });
}

// Da un cambiamento (db.onChange) alle chiamate: dopo la scrittura, senza
// bloccare la richiesta dell'utente.
function start(db, base) {
  db.onChange((ev) => {
    const hooks = db.webhooksFor(ev.project_id, ev.event);
    if (!hooks.length) return;
    setImmediate(() => {
      const t = db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(ev.task_id);
      const p = db.raw.prepare('SELECT id, name FROM projects WHERE id = ?').get(ev.project_id);
      if (!t || !p) return;
      const task = { id: t.id, title: t.title, notes: t.notes, status: t.status, due_date: t.due_date, due_time: t.due_time, deadline: t.deadline, priority: t.priority,
        project_id: t.project_id, parent_id: t.parent_id, col: t.col, deleted: !!t.deleted, completed_at: t.completed_at, updated_at: t.updated_at,
        assignees: db.cleanAssigneesNames(t.assignees), labels: (() => { try { return JSON.parse(t.labels || '[]'); } catch { return []; } })() };
      for (const h of hooks) {
        const payload = { event: ev.event, at: new Date().toISOString(), project: p, task, by: ev.by || null, ...(ev.comment ? { comment: ev.comment } : {}), url: base ? base + '/' : undefined };
        post(h.url, h.secret, ev.event, payload).then((r) => db.webhookResult(h.id, r.ok, r.status));
      }
    });
  });
}

// Prova: un «ping» firmato, per controllare indirizzo e firma.
const ping = (h) => post(h.url, h.secret, 'ping', { event: 'ping', at: new Date().toISOString(), webhook: h.id });

module.exports = { start, post, ping, sign, ipKind };
