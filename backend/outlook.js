// Outlook (Microsoft 365) ↔ Raptor: gli eventi del calendario in tutte e due
// le direzioni, con Microsoft Graph.
//
// - Raptor → Outlook: ogni evento creato, modificato o eliminato in Raptor va
//   nel calendario di Outlook (le ripetizioni diventano serie di Outlook).
// - Outlook → Raptor: riunioni e appuntamenti arrivano in Raptor. Le serie di
//   Outlook arrivano già espanse (calendarView): ogni volta è un evento a sé,
//   così le eccezioni e le ricorrenze complesse restano giuste.
// - Il server controlla le novità ogni OUTLOOK_POLL_SECONDS (delta query) e
//   subito dopo ogni modifica fatta in Raptor. Non servono webhook, quindi
//   funziona anche con Raptor solo in LAN.
// - Conflitti: vince la modifica più recente, come nel resto di Raptor.
//
// Configurazione (.env): MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, ed
// eventualmente MS_REDIRECT_URI (vuoto = <indirizzo>/auth/outlook/callback).
const crypto = require('crypto');
const db = require('./db');
const M = require('./public/js/model.js');

const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPE = 'offline_access openid email Calendars.ReadWrite User.Read';
const TZ = process.env.TZ || 'Europe/Rome';
// Finestra letta da Outlook: da 30 giorni fa a 400 giorni avanti. Si
// riparte da capo una volta a settimana, così la finestra scorre.
const PAST_DAYS = 30, FUTURE_DAYS = 400, WINDOW_RESET_DAYS = 7;

function config() {
  const tenant = (process.env.MS_TENANT_ID || '').trim();
  const clientId = (process.env.MS_CLIENT_ID || '').trim();
  const secret = process.env.MS_CLIENT_SECRET || '';
  return {
    enabled: !!(tenant && clientId && secret),
    tenant, clientId, secret,
    redirectUri: (process.env.MS_REDIRECT_URI || '').trim(),
    pollMs: Math.max(60, Number(process.env.OUTLOOK_POLL_SECONDS) || 180) * 1000,
  };
}

db.raw.exec(`CREATE TABLE IF NOT EXISTS outlook_links (
  user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  account       TEXT,
  refresh_token TEXT NOT NULL,
  calendar_id   TEXT,
  delta_link    TEXT,
  window_start  TEXT,
  raptor_rev    INTEGER NOT NULL DEFAULT 0,
  last_sync     INTEGER,
  last_error    TEXT,
  created_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS outlook_map (
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id       TEXT NOT NULL,
  outlook_id     TEXT NOT NULL,
  origin         TEXT NOT NULL,
  change_key     TEXT,
  raptor_updated INTEGER,
  snapshot       TEXT,
  series         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, event_id)
);
CREATE INDEX IF NOT EXISTS outlook_map_oid ON outlook_map(user_id, outlook_id);`);

const q = {
  link: db.raw.prepare('SELECT * FROM outlook_links WHERE user_id = ?'),
  links: db.raw.prepare('SELECT user_id FROM outlook_links'),
  saveLink: db.raw.prepare(`INSERT INTO outlook_links (user_id, account, refresh_token, calendar_id, created_at) VALUES (@user_id, @account, @refresh_token, @calendar_id, @created_at)
    ON CONFLICT(user_id) DO UPDATE SET account = excluded.account, refresh_token = excluded.refresh_token, calendar_id = excluded.calendar_id,
    delta_link = NULL, window_start = NULL, last_error = NULL`),
  delLink: db.raw.prepare('DELETE FROM outlook_links WHERE user_id = ?'),
  byEvent: db.raw.prepare('SELECT * FROM outlook_map WHERE user_id = ? AND event_id = ?'),
  byOutlook: db.raw.prepare('SELECT * FROM outlook_map WHERE user_id = ? AND outlook_id = ?'),
  ofOrigin: db.raw.prepare('SELECT * FROM outlook_map WHERE user_id = ? AND origin = ?'),
  saveMap: db.raw.prepare(`INSERT INTO outlook_map (user_id, event_id, outlook_id, origin, change_key, raptor_updated, snapshot, series)
    VALUES (@user_id, @event_id, @outlook_id, @origin, @change_key, @raptor_updated, @snapshot, @series)
    ON CONFLICT(user_id, event_id) DO UPDATE SET outlook_id = excluded.outlook_id, origin = excluded.origin, change_key = excluded.change_key,
    raptor_updated = excluded.raptor_updated, snapshot = excluded.snapshot, series = excluded.series`),
  delMap: db.raw.prepare('DELETE FROM outlook_map WHERE user_id = ? AND event_id = ?'),
  delAllMap: db.raw.prepare('DELETE FROM outlook_map WHERE user_id = ?'),
  event: db.raw.prepare('SELECT * FROM events WHERE id = ?'),
  eventsAfter: db.raw.prepare('SELECT * FROM events WHERE user_id = ? AND rev > ? ORDER BY rev LIMIT 500'),
};
const setLink = (userId, fields) => {
  const keys = Object.keys(fields);
  db.raw.prepare(`UPDATE outlook_links SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE user_id = @user_id`).run({ ...fields, user_id: userId });
};

// fetch sostituibile nei test.
let fetchFn = (...a) => fetch(...a);
const _setFetch = (f) => { fetchFn = f; tokens.clear(); };

// ── Accesso a Microsoft (OAuth 2, codice + PKCE) ─────────────
const b64url = (buf) => buf.toString('base64url');
const authBase = (c) => `https://login.microsoftonline.com/${encodeURIComponent(c.tenant)}/oauth2/v2.0`;

function startConnect(redirectUri) {
  const c = config();
  const state = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(32));
  const url = new URL(authBase(c) + '/authorize');
  url.search = new URLSearchParams({
    client_id: c.clientId, response_type: 'code', redirect_uri: redirectUri, response_mode: 'query', scope: SCOPE, state,
    code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', prompt: 'select_account',
  }).toString();
  return { url: url.toString(), pending: { state, verifier, redirectUri } };
}

async function tokenRequest(params) {
  const c = config();
  const res = await fetchFn(authBase(c) + '/token', {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: c.clientId, client_secret: c.secret, scope: SCOPE, ...params }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) {
    const err = new Error(j.error === 'invalid_grant' ? 'Accesso a Outlook scaduto: ricollega' : `Microsoft: ${j.error_description?.split('\r\n')[0] || j.error || 'HTTP ' + res.status}`);
    err.code = j.error;
    throw err;
  }
  return j;
}

const tokens = new Map(); // userId → { access, exp }
async function finishConnect(userId, pending, code) {
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: pending.redirectUri, code_verifier: pending.verifier });
  if (!t.refresh_token) throw new Error('Microsoft non ha dato un refresh token (manca offline_access?)');
  tokens.set(userId, { access: t.access_token, exp: Date.now() + (Number(t.expires_in) || 3600) * 1000 });
  const prev = q.link.get(userId);
  q.saveLink.run({ user_id: userId, account: null, refresh_token: t.refresh_token, calendar_id: process.env.MS_CALENDAR_ID || null, created_at: Date.now() });
  // Collegato un altro account: si riparte da zero con gli abbinamenti.
  const me = await graph(q.link.get(userId), 'GET', '/me?$select=mail,userPrincipalName');
  const account = me?.mail || me?.userPrincipalName || '';
  if (prev && prev.account && prev.account !== account) { dropCopies(userId); setLink(userId, { raptor_rev: 0 }); }
  setLink(userId, { account });
  kick(userId, 0);
  return account;
}

async function accessToken(link) {
  const c = tokens.get(link.user_id);
  if (c && c.exp > Date.now() + 60000) return c.access;
  const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: link.refresh_token });
  if (t.refresh_token && t.refresh_token !== link.refresh_token) { setLink(link.user_id, { refresh_token: t.refresh_token }); link.refresh_token = t.refresh_token; }
  tokens.set(link.user_id, { access: t.access_token, exp: Date.now() + (Number(t.expires_in) || 3600) * 1000 });
  return t.access_token;
}

const PREFER = `outlook.timezone="${TZ}", outlook.body-content-type="text"`;
async function graph(link, method, path, body, prefer = PREFER) {
  const url = path.startsWith('https://') ? path : GRAPH + path;
  for (let attempt = 0; ; attempt++) {
    const res = await fetchFn(url, {
      method, signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + await accessToken(link), Accept: 'application/json', Prefer: prefer, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if ((res.status === 429 || res.status === 503 || res.status === 504) && attempt < 3) {
      const wait = Math.min(30, Number(res.headers.get('retry-after')) || 2 ** attempt * 2);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (res.status === 401 && attempt === 0) { tokens.delete(link.user_id); continue; }
    if (res.status === 204) return null;
    const j = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(`Outlook: ${j?.error?.message || 'HTTP ' + res.status}`), { status: res.status, code: j?.error?.code });
    return j;
  }
}
const calBase = (link) => (link.calendar_id ? `/me/calendars/${encodeURIComponent(link.calendar_id)}` : '/me');
const evPath = (id) => `/me/events/${encodeURIComponent(id)}`;

// ── Conversioni Raptor ↔ Graph ───────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const localStamp = (ms) => { const d = new Date(ms); return `${M.ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`; };
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
const DOW = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function recurrenceOf(e) {
  if (!M.isRepeat(e.repeat)) return null;
  const ev = M.parseEvery(e.repeat);
  const unit = ev ? ev.unit : { daily: 'day', weekdays: 'weekdays', weekly: 'week', monthly: 'month', yearly: 'year' }[e.repeat];
  const d = M.parseYmd(e.start_date);
  const p = { interval: ev ? ev.n : 1, firstDayOfWeek: 'monday' };
  if (unit === 'day') p.type = 'daily';
  else if (unit === 'weekdays') Object.assign(p, { type: 'weekly', daysOfWeek: WEEKDAYS });
  else if (unit === 'week') Object.assign(p, { type: 'weekly', daysOfWeek: [DOW[d.getDay()]] });
  else if (unit === 'month') Object.assign(p, { type: 'absoluteMonthly', dayOfMonth: d.getDate() });
  else Object.assign(p, { type: 'absoluteYearly', dayOfMonth: d.getDate(), month: d.getMonth() + 1 });
  return { pattern: p, range: { type: 'noEnd', startDate: e.start_date, recurrenceTimeZone: TZ } };
}
// Ripetizione di Outlook → quella di Raptor, se Raptor la sa esprimere.
function repeatFrom(rec) {
  const p = rec?.pattern;
  if (!p || (rec.range && rec.range.type !== 'noEnd')) return null;
  const n = Number(p.interval) || 1;
  const every = (unit, simple) => (n === 1 ? simple : `every:${n}:${unit}`);
  const days = (p.daysOfWeek || []).map((x) => String(x).toLowerCase());
  if (p.type === 'daily') return every('day', 'daily');
  if (p.type === 'weekly' && n === 1 && days.length === 5 && WEEKDAYS.every((x) => days.includes(x))) return 'weekdays';
  if (p.type === 'weekly' && days.length === 1) return every('week', 'weekly');
  if (p.type === 'absoluteMonthly') return every('month', 'monthly');
  if (p.type === 'absoluteYearly') return every('year', 'yearly');
  return null;
}

function toGraph(e, { recurrence = true } = {}) {
  const out = { subject: e.title || 'Evento', body: { contentType: 'text', content: e.notes || '' }, location: { displayName: e.location || '' } };
  if (e.start_time) {
    const sp = M.eventSpan(e, e.start_date);
    out.isAllDay = false;
    out.start = { dateTime: localStamp(sp.start), timeZone: TZ };
    out.end = { dateTime: localStamp(sp.end), timeZone: TZ };
  } else {
    out.isAllDay = true;
    out.start = { dateTime: `${e.start_date}T00:00:00`, timeZone: TZ };
    out.end = { dateTime: `${M.addDays(M.evEnd(e), 1)}T00:00:00`, timeZone: TZ };
  }
  const on = !!e.remind && e.remind !== 'none';
  out.isReminderOn = on;
  if (on) out.reminderMinutesBeforeStart = Number(e.remind_offset) || 0;
  if (recurrence) out.recurrence = recurrenceOf(e);
  return out;
}

// Data e ora locali da un dateTimeTimeZone di Graph (di solito già nel fuso
// chiesto con Prefer; se arriva in UTC si converte).
function localOf(dt) {
  const s = String(dt?.dateTime || '');
  if (!s) return null;
  if (!dt.timeZone || /^(UTC|Etc\/UTC|Coordinated Universal Time)$/i.test(dt.timeZone)) {
    if (TZ === 'UTC') return s.slice(0, 16);
    return localStamp(Date.parse(s.slice(0, 19) + 'Z')).slice(0, 16);
  }
  return s.slice(0, 16);
}
function fromGraph(o) {
  const row = { title: String(o.subject || '').trim() || '(senza titolo)', notes: String(o.body?.content || '').replace(/\r\n/g, '\n').trim(), location: o.location?.displayName || '' };
  if (o.isAllDay) {
    const sd = String(o.start?.dateTime || '').slice(0, 10), ed = String(o.end?.dateTime || '').slice(0, 10);
    const last = ed ? M.addDays(ed, -1) : sd;
    Object.assign(row, { start_date: sd, start_time: null, end_date: last > sd ? last : null, end_time: null });
  } else {
    const s = localOf(o.start), en = localOf(o.end) || s;
    Object.assign(row, { start_date: s.slice(0, 10), start_time: s.slice(11, 16), end_date: en.slice(0, 10) !== s.slice(0, 10) ? en.slice(0, 10) : null, end_time: en.slice(11, 16) });
  }
  row.remind = o.isReminderOn ? 'notify' : 'none';
  row.remind_offset = o.isReminderOn ? Number(o.reminderMinutesBeforeStart) || 0 : 0;
  return row;
}
const snapshotOf = (e, isSeries) => JSON.stringify({ ...toGraph(e, { recurrence: isSeries }), _skip: isSeries ? e.skip || '' : '' });

// ── Scritture in Raptor ──────────────────────────────────────
// Si passa da applyChanges: rev nuovo, così telefoni e browser lo ricevono.
function saveRaptor(userId, id, fields) {
  const cur = q.event.get(id);
  if (cur && cur.user_id !== userId) return null;
  const row = { color: null, repeat: 'none', skip: null, ...(cur || {}), ...fields, id, created_at: cur?.created_at || Date.now(), updated_at: Math.max(Date.now(), (cur?.updated_at || 0) + 1) };
  delete row.user_id; delete row.rev;
  db.applyChanges(userId, { events: [row] });
  return q.event.get(id);
}
const outlookEventId = (userId, oid) => 'ol-' + crypto.createHash('sha256').update(`${userId}:${oid}`).digest('base64url').slice(0, 40);

function removeLocal(userId, m) {
  const cur = q.event.get(m.event_id);
  if (cur && cur.user_id === userId && !cur.deleted) saveRaptor(userId, m.event_id, { deleted: 1 });
  q.delMap.run(userId, m.event_id);
}

// ── Raptor → Outlook ─────────────────────────────────────────
async function deleteRemote(link, oid) {
  try { await graph(link, 'DELETE', evPath(oid)); } catch (err) { if (err.status !== 404) throw err; }
}

// Giorni saltati in Raptor: in Outlook si cancella quella volta della serie.
async function applySkips(link, masterId, e, prevSkip = '') {
  const before = new Set(String(prevSkip || '').split(',').filter(Boolean));
  for (const d of String(e.skip || '').split(',').filter(Boolean)) {
    if (before.has(d) || d < M.addDays(M.today(), -PAST_DAYS)) continue;
    const r = await graph(link, 'GET', `${evPath(masterId)}/instances?startDateTime=${d}T00:00:00&endDateTime=${M.addDays(d, 1)}T00:00:00&$select=id,start`);
    for (const o of r?.value || []) if (String(localOf(o.start)).slice(0, 10) === d) await deleteRemote(link, o.id);
  }
}

async function refreshFromOutlook(link, m) {
  try {
    const o = await graph(link, 'GET', evPath(m.outlook_id));
    applyIncoming(link, m.event_id, o, { ...m, change_key: null });
  } catch (err) { if (err.status === 404) removeLocal(link.user_id, m); else throw err; }
}

async function pushOne(link, e) {
  const uid = link.user_id;
  const m = q.byEvent.get(uid, e.id);
  if (m && m.raptor_updated === e.updated_at) return; // scritto da noi
  if (e.deleted) {
    if (m) { await deleteRemote(link, m.outlook_id); q.delMap.run(uid, e.id); }
    return;
  }
  if (!m) {
    // Eventi vecchi già passati non si copiano in Outlook al primo collegamento.
    if (!M.isRepeat(e.repeat) && M.evEnd(e) < M.addDays(M.today(), -PAST_DAYS)) return;
    const body = toGraph(e);
    const isSeries = !!body.recurrence;
    if (!isSeries) delete body.recurrence;
    const o = await graph(link, 'POST', `${calBase(link)}/events`, body);
    q.saveMap.run({ user_id: uid, event_id: e.id, outlook_id: o.id, origin: 'raptor', change_key: o.changeKey || null, raptor_updated: e.updated_at, snapshot: snapshotOf(e, isSeries), series: isSeries ? 1 : 0 });
    if (isSeries && e.skip) await applySkips(link, o.id, e);
    return;
  }
  // Una volta di una serie di Outlook non diventa una serie: niente ripetizione.
  const isSeries = m.origin === 'raptor' && (M.isRepeat(e.repeat) || !!m.series);
  const want = toGraph(e, { recurrence: isSeries });
  if (!m.series && !want.recurrence) delete want.recurrence;
  const before = JSON.parse(m.snapshot || '{}');
  const patch = {};
  for (const k of Object.keys(want)) if (JSON.stringify(want[k]) !== JSON.stringify(before[k])) patch[k] = want[k];
  if (patch.start || patch.end || 'isAllDay' in patch) Object.assign(patch, { start: want.start, end: want.end, isAllDay: want.isAllDay });
  let changeKey = m.change_key;
  if (Object.keys(patch).length) {
    try {
      const o = await graph(link, 'PATCH', evPath(m.outlook_id), patch);
      changeKey = o?.changeKey || null;
    } catch (err) {
      if (err.status === 404) return removeLocal(uid, m); // non c'è più in Outlook
      // Modifica rifiutata (es. riunione di un altro): torna la versione di Outlook.
      if (err.status >= 400 && err.status < 500 && err.status !== 429) return refreshFromOutlook(link, m);
      throw err;
    }
  }
  const series = want.recurrence ? 1 : 0;
  if (series) await applySkips(link, m.outlook_id, e, before._skip);
  q.saveMap.run({ ...m, change_key: changeKey, raptor_updated: e.updated_at, snapshot: snapshotOf(e, !!series), series });
}

async function pushChanges(link) {
  for (let round = 0; round < 50; round++) {
    const rows = q.eventsAfter.all(link.user_id, link.raptor_rev);
    if (!rows.length) return;
    for (const e of rows) {
      try { await pushOne(link, e); } catch (err) {
        // Errore del singolo evento (dati rifiutati): si segnala e si va avanti.
        if (!(err.status >= 400 && err.status < 500) || err.status === 429 || err.status === 401) throw err;
        console.warn('[outlook] evento non inviato:', e.id, err.message);
        setLink(link.user_id, { last_error: `«${e.title}»: ${err.message}` });
      }
      link.raptor_rev = e.rev;
      setLink(link.user_id, { raptor_rev: e.rev });
    }
  }
}

// ── Outlook → Raptor ─────────────────────────────────────────
function applyIncoming(link, eventId, o, m) {
  const uid = link.user_id;
  if (m && m.change_key && m.change_key === o.changeKey) return;
  if (o.isCancelled) { if (m) removeLocal(uid, m); return; }
  const cur = q.event.get(eventId);
  if (cur && cur.user_id !== uid) return;
  // Modificato in Raptor e non ancora inviato, e più recente: vince Raptor.
  if (m && cur && !cur.deleted && cur.updated_at !== m.raptor_updated && cur.updated_at > (Date.parse(o.lastModifiedDateTime) || 0)) return;
  const origin = m?.origin || 'outlook';
  const fields = fromGraph(o);
  let series = 0;
  if (origin === 'raptor' && o.type === 'seriesMaster') {
    series = 1;
    const rep = repeatFrom(o.recurrence);
    if (rep) fields.repeat = rep;
  } else if (origin === 'outlook') fields.repeat = 'none';
  if (!m) fields.deleted = 0; // in Outlook esiste
  const saved = saveRaptor(uid, eventId, fields);
  if (!saved) return;
  if (saved.deleted) return void q.delMap.run(uid, eventId);
  q.saveMap.run({ user_id: uid, event_id: eventId, outlook_id: o.id, origin, change_key: o.changeKey || null, raptor_updated: saved.updated_at, snapshot: snapshotOf(saved, !!series), series });
}

function handleItem(link, o, masters) {
  const uid = link.user_id;
  if (o.seriesMasterId && (o.type === 'occurrence' || o.type === 'exception')) {
    const mm = q.byOutlook.get(uid, o.seriesMasterId);
    // Una volta di una serie nata in Raptor: la serie si rilegge intera.
    if (mm && mm.origin === 'raptor') { masters.add(o.seriesMasterId); return; }
  }
  const m = q.byOutlook.get(uid, o.id);
  if (!m && o.isCancelled) return;
  applyIncoming(link, m ? m.event_id : outlookEventId(uid, o.id), o, m);
}

// Tolto dalla finestra: cancellato davvero, o solo spostato lontano?
async function handleRemoved(link, oid) {
  const m = q.byOutlook.get(link.user_id, oid);
  if (!m) return false;
  if (m.series) return true; // le serie si controllano a parte
  await refreshFromOutlook(link, m);
  return true;
}

async function refreshMasters(link, only) {
  for (const m of q.ofOrigin.all(link.user_id, 'raptor')) {
    if (!m.series || (only && !only.has(m.outlook_id))) continue;
    await refreshFromOutlook(link, m);
  }
}

async function pull(link) {
  const uid = link.user_id;
  const today = M.today();
  let url = link.delta_link;
  let full = null;
  if (!url || !link.window_start || link.window_start < M.addDays(today, -PAST_DAYS - WINDOW_RESET_DAYS)) {
    const start = M.addDays(today, -PAST_DAYS), end = M.addDays(today, FUTURE_DAYS);
    full = { start, end, seen: new Set() };
    url = `${GRAPH}${calBase(link)}/calendarView/delta?startDateTime=${start}T00:00:00&endDateTime=${end}T00:00:00`;
  }
  const masters = new Set();
  let unknownRemoved = false;
  for (let page = 0; url && page < 1000; page++) {
    let j;
    try { j = await graph(link, 'GET', url, null, `odata.maxpagesize=100, ${PREFER}`); } catch (err) {
      // Delta scaduto o non valido: al prossimo giro si riparte da capo.
      if (!full && (err.status === 410 || err.status === 400)) { setLink(uid, { delta_link: null }); link.delta_link = null; return pull(link); }
      throw err;
    }
    for (const o of j.value || []) {
      if (o['@removed']) { if (!(await handleRemoved(link, o.id))) unknownRemoved = true; continue; }
      if (full) full.seen.add(o.id);
      handleItem(link, o, masters);
    }
    if (j['@odata.deltaLink']) {
      const upd = { delta_link: j['@odata.deltaLink'] };
      if (full) upd.window_start = full.start;
      setLink(uid, upd);
      Object.assign(link, upd);
      break;
    }
    url = j['@odata.nextLink'];
  }
  if (full) {
    // Rilettura completa: quello che non c'è più in Outlook sparisce anche qui.
    for (const m of q.ofOrigin.all(uid, 'outlook')) {
      if (full.seen.has(m.outlook_id)) continue;
      const e = q.event.get(m.event_id);
      if (!e || (e.start_date >= full.start && e.start_date < full.end)) removeLocal(uid, m);
    }
    for (const m of q.ofOrigin.all(uid, 'raptor')) {
      if (m.series || full.seen.has(m.outlook_id)) continue;
      const e = q.event.get(m.event_id);
      if (e && e.start_date >= full.start && e.start_date < full.end) await refreshFromOutlook(link, m);
    }
  }
  if (masters.size || unknownRemoved || full) await refreshMasters(link, unknownRemoved || full ? null : masters);
}

// ── Giro di sincronizzazione ─────────────────────────────────
const running = new Map();
const timers = new Map();
function syncUser(userId) {
  if (running.has(userId)) return running.get(userId);
  const p = (async () => {
    const link = q.link.get(userId);
    if (!link || !config().enabled) return;
    try {
      await pushChanges(link);
      await pull(link);
      await pushChanges(link);
      setLink(userId, { last_sync: Date.now(), last_error: null });
    } catch (err) {
      console.warn('[outlook] sync utente', userId, err.message);
      setLink(userId, { last_error: err.message });
    }
  })().finally(() => running.delete(userId));
  running.set(userId, p);
  return p;
}
// Dopo una modifica in Raptor: si invia dopo qualche secondo.
function kick(userId, delay = 3000) {
  if (!config().enabled || !q.link.get(userId)) return;
  clearTimeout(timers.get(userId));
  timers.set(userId, setTimeout(() => { timers.delete(userId); syncUser(userId); }, delay).unref?.() || null);
}

let interval = null;
function start() {
  const c = config();
  if (!c.enabled || interval) return;
  const all = () => { for (const { user_id } of q.links.all()) syncUser(user_id); };
  interval = setInterval(all, c.pollMs);
  interval.unref();
  setTimeout(all, 10000).unref();
  console.log('[outlook] sincronizzazione attiva ogni', c.pollMs / 1000, 's');
}

function status(userId) {
  const c = config();
  const l = q.link.get(userId);
  return { enabled: c.enabled, connected: !!l, account: l?.account || null, lastSync: l?.last_sync || null, error: l?.last_error || null };
}

// Copie in Raptor degli eventi di Outlook: via (Outlook resta com'è).
function dropCopies(userId) {
  for (const m of q.ofOrigin.all(userId, 'outlook')) removeLocal(userId, m);
  q.delAllMap.run(userId);
}
function disconnect(userId) {
  dropCopies(userId);
  q.delLink.run(userId);
  tokens.delete(userId);
}

module.exports = { config, startConnect, finishConnect, syncUser, kick, start, status, disconnect, _setFetch, _internal: { toGraph, fromGraph, recurrenceOf, repeatFrom } };
