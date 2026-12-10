// Notifiche push (Web Push con chiavi VAPID generate al primo avvio e salvate
// nel DB): nessun servizio esterno da configurare. I browser consegnano la
// notifica tramite il proprio servizio push (Google, Mozilla, Apple).
//
// Lo scheduler controlla ogni 15 secondi i promemoria scaduti e li invia a
// tutti i browser iscritti dell'utente. L'app Android non ne ha bisogno: i
// suoi promemoria e le sveglie partono dal telefono, anche senza rete.
const webpush = require('web-push');
const db = require('./db');

let keys = null;
const I18N = require('./i18n');

function init() {
  const stored = db.getSetting('vapid_keys');
  keys = stored ? JSON.parse(stored) : null;
  if (!keys) {
    keys = webpush.generateVAPIDKeys();
    db.setSetting('vapid_keys', JSON.stringify(keys));
  }
  const pub = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  const subject = process.env.VAPID_SUBJECT || (pub.startsWith('https://') ? pub : 'mailto:raptor@localhost');
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
}

const publicKey = () => keys?.publicKey;

async function sendToUser(userId, payload) {
  let sent = 0;
  for (const s of db.pushSubsFor(userId)) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload), { TTL: 6 * 60 * 60, urgency: payload.alarm ? 'high' : 'normal', timeout: 15000 });
      sent++;
    } catch (e) {
      // 404/410: iscrizione scaduta o revocata dal browser
      if (e.statusCode === 404 || e.statusCode === 410) db.deletePushSub(s.endpoint);
      else console.warn('[push] invio fallito:', e.statusCode || '', e.message);
    }
  }
  return sent;
}

function describe(t, lang = 'it') {
  const parts = [];
  if (t.due_date) {
    const [, m, d] = t.due_date.split('-').map(Number);
    const day = `${d} ${I18N.months(true, lang)[m - 1]}`;
    parts.push(t.due_time ? I18N.t('{d} alle {t}', { d: day, t: t.due_time }, lang) : day);
  }
  if (t.project_id) {
    const p = db.raw.prepare('SELECT name FROM projects WHERE id = ? AND deleted = 0').get(t.project_id);
    if (p?.name) parts.push(p.name);
  }
  return parts.join(' · ') || I18N.t('Promemoria', null, lang);
}

// Le sveglie suonano solo sul telefono: qui solo i promemoria degli eventi.
// Gli eventi non hanno uno stato «inviato» sul server: si guarda cosa
// cade tra il controllo precedente e adesso. Dopo un riavvio si riparte da ora.
const M = require('./public/js/model.js');
let lastTick = Date.now();
function dueOthers(from, now) {
  const out = [];
  for (const e of db.liveEventsWithReminders()) {
    const r = M.eventReminders(e, from, 2, 1)[0];
    if (r && r.at <= now) {
      const [, m, d] = r.start.split('-').map(Number);
      const lang = db.userLang(e.user_id);
      const day = `${d} ${I18N.months(true, lang)[m - 1]}`;
      const body = [e.start_time ? I18N.t('{d} alle {t}', { d: day, t: e.start_time }, lang) : day, e.location].filter(Boolean).join(' · ');
      out.push({ user: e.user_id, payload: { title: e.title || I18N.t('Evento', null, lang), body, tag: `event-${e.id}`, eventId: e.id, alarm: e.remind === 'alarm' } });
    }
  }
  return out;
}

let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    const now = Date.now();
    const from = lastTick;
    lastTick = now;
    for (const x of dueOthers(from, now)) await sendToUser(x.user, x.payload);
    for (const t of db.dueReminders(now)) {
      db.markReminded(t.id, now);
      if (now - t.remind_at > 24 * 60 * 60 * 1000) continue; // troppo vecchio
      // Al creatore e a chi è assegnato, se vede ancora il progetto.
      let to = [t.user_id];
      try { to = [...new Set([t.user_id, ...JSON.parse(t.assignees || '[]')])].filter((u) => u === t.user_id || db.canAccessProject(u, t.project_id)); } catch {}
      for (const u of to) {
        const payload = { title: t.title || 'Task', body: describe(t, db.userLang(u)), tag: `task-${t.id}`, taskId: t.id, alarm: t.remind === 'alarm' };
        await sendToUser(u, payload);
        if (mailHook) try { mailHook(u, payload); } catch {}
      }
    }
  } catch (e) {
    console.error('[push] scheduler:', e.message);
  } finally {
    running = false;
  }
}

function startScheduler(ms = 15000) {
  const timer = setInterval(tick, ms);
  timer.unref?.();
  tick();
  return timer;
}

// Promemoria anche via mail, per chi l'ha attivato (server.js).
let mailHook = null;
const setMailer = (fn) => { mailHook = fn; };
module.exports = { setMailer, init, publicKey, sendToUser, startScheduler, tick, describe, dueOthers };
