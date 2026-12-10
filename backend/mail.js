// Task via email: Raptor legge una casella IMAP dedicata (es.
// raptor@azienda.it). Ogni mail non letta da un mittente registrato in
// Impostazioni › Task via email diventa un task: l'oggetto si legge come la
// barra di inserimento («domani alle 9 chiama Mario #lavoro !1»), il testo
// va nelle note, gli allegati diventano allegati del task.
const crypto = require('crypto');
const db = require('./db');
const M = require('./public/js/model.js');
const P = require('./public/js/parse.js');
const I18N = require('./i18n');

const cfg = () => ({
  host: process.env.MAIL_IMAP_HOST || '',
  port: Number(process.env.MAIL_IMAP_PORT || 993),
  secure: process.env.MAIL_IMAP_TLS !== 'false',
  user: process.env.MAIL_IMAP_USER || '',
  pass: process.env.MAIL_IMAP_PASS || '',
  folder: process.env.MAIL_IMAP_FOLDER || 'INBOX',
  address: process.env.MAIL_ADDRESS || process.env.MAIL_IMAP_USER || '',
  every: Math.max(30, Number(process.env.MAIL_POLL_SECONDS || 60)) * 1000,
  rejectUnauthorized: process.env.MAIL_TLS_REJECT_UNAUTHORIZED !== 'false',
  requireAuth: process.env.MAIL_REQUIRE_AUTH === 'true',
  maxAttach: Number(process.env.MAX_ATTACHMENT_MB || 25) * 1024 * 1024,
});
const enabled = () => { const c = cfg(); return !!(c.host && c.user && c.pass); };

// ── Mittenti autorizzati per utente (tabella settings: mail:<indirizzo>) ─
const norm = (a) => String(a || '').trim().toLowerCase();
const validAddr = (a) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a) && a.length <= 200;
function senders(userId) {
  return db.raw.prepare("SELECT key FROM settings WHERE key LIKE 'mail:%' AND value = ?").all(String(userId)).map((r) => r.key.slice(5));
}
function addSender(userId, addr) {
  addr = norm(addr);
  if (!validAddr(addr)) throw new Error('Indirizzo email non valido');
  const cur = db.getSetting('mail:' + addr);
  if (cur && cur !== String(userId)) throw new Error('Indirizzo già usato da un altro utente');
  db.setSetting('mail:' + addr, String(userId));
}
const removeSender = (userId, addr) => db.raw.prepare('DELETE FROM settings WHERE key = ? AND value = ?').run('mail:' + norm(addr), String(userId));
const userForSender = (addr) => {
  const id = db.getSetting('mail:' + norm(addr));
  const u = id && db.getUser(Number(id));
  return u && u.is_active ? u : null;
};

// Testo della mail senza la parte citata e la firma, al massimo 5000 caratteri.
function cleanBody(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const l of lines) {
    if (/^(-- ?|_{5,}|-{5,}\s*(messaggio originale|original message))/i.test(l.trim())) break;
    if (/^(il .+ ha scritto:|on .+ wrote:|da: .+|from: .+)$/i.test(l.trim())) break;
    if (/^>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 5000);
}

// Da una mail già letta (mailparser) al task. Restituisce il task o null.
function taskFromMail(mail, { now = new Date() } = {}) {
  const c = cfg();
  const from = mail.from?.value?.[0]?.address;
  const user = userForSender(from);
  if (!user) return { skipped: 'mittente non registrato: ' + (from || '?') };
  if (c.requireAuth) {
    const ar = String(mail.headers?.get?.('authentication-results') || '');
    if (!/\b(dmarc|spf|dkim)=pass\b/i.test(ar)) return { skipped: 'mittente non verificato (SPF/DKIM/DMARC): ' + from };
  }
  const projects = db.liveRows(user.id).projects;
  const lang = db.userLang(user.id);
  const subject = String(mail.subject || '').replace(/^\s*((re|r|fw|fwd|i|inoltra)\s*:\s*)+/i, '').trim() || I18N.t('Task da email', null, lang);
  const r = P.parse(subject, { now, projects, newProjects: false, lang });
  const t = {
    id: crypto.randomUUID(), title: r.title || subject, notes: cleanBody(mail.text), status: 'todo', project_id: r.project_id,
    due_date: r.due_date, due_time: r.due_time, repeat: r.repeat, priority: r.priority || 0, remind: r.remind,
    remind_offset: r.remind_offset, position: Date.now(), created_at: Date.now(), updated_at: Date.now(),
  };
  if (t.remind !== 'none' && !t.due_date) t.due_date = M.today();
  t.remind_at = M.computeRemindAt(t);
  db.applyChanges(user.id, { tasks: [t] }, [], [], 'email');
  let files = 0;
  for (const a of mail.attachments || []) {
    if (!a.content || a.related || a.content.length > c.maxAttach) continue;
    db.addAttachment(user.id, t.id, { name: a.filename || 'allegato', mime: a.contentType, data: a.content });
    files++;
  }
  return { task: db.getTask(user.id, t.id), user: user.username, files };
}

let running = false, timer = null, lastError = null, lastRun = 0;
async function poll() {
  if (running || !enabled()) return;
  running = true;
  const c = cfg();
  const { ImapFlow } = require('imapflow');
  const { simpleParser } = require('mailparser');
  const client = new ImapFlow({ host: c.host, port: c.port, secure: c.secure, auth: { user: c.user, pass: c.pass }, logger: false, tls: { rejectUnauthorized: c.rejectUnauthorized } });
  client.on('error', (e) => { lastError = e.message; });
  try {
    await client.connect();
    const lock = await client.getMailboxLock(c.folder);
    try {
      const uids = await client.search({ seen: false }, { uid: true });
      for (const uid of (uids || []).slice(0, 50)) {
        const msg = await client.fetchOne(uid, { source: true }, { uid: true });
        try {
          const r = taskFromMail(await simpleParser(msg.source));
          if (r.task) console.log(`[mail] task «${r.task.title}» per ${r.user}${r.files ? ` con ${r.files} allegati` : ''}`);
          else console.log('[mail] ignorata:', r.skipped);
        } catch (e) { console.error('[mail] mail non letta:', e.message); }
        await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
      }
    } finally { lock.release(); }
    await client.logout();
    lastError = null;
  } catch (e) {
    lastError = e.message;
    console.error('[mail] IMAP:', e.message);
    try { client.close(); } catch {}
  } finally {
    running = false;
    lastRun = Date.now();
  }
}
function start() {
  if (!enabled() || timer) return;
  console.log(`[mail] task via email da ${cfg().address}, controllo ogni ${cfg().every / 1000} s`);
  setTimeout(poll, 5000).unref();
  timer = setInterval(poll, cfg().every);
  timer.unref();
}
const status = () => ({ enabled: enabled(), address: cfg().address, lastError, lastRun });

module.exports = { start, poll, status, senders, addSender, removeSender, taskFromMail, cleanBody };
