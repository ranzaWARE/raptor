// Riepilogo del mattino via mail (preferenza «digest»): una mail al giorno,
// dopo l'ora DIGEST_HOUR (ora del server, predefinita 7), con i task in
// ritardo, quelli di oggi e gli eventi del giorno. Se non c'è nulla, niente mail.
const M = require('./public/js/model.js');
const I18N = require('./i18n');

function build(db, userId, day, lang = 'it') {
  const tx = (k, v) => I18N.t(k, v, lang);
  const rows = db.calendarRows(userId, true);
  const projects = new Map(rows.projects.map((p) => [p.id, p.name]));
  // I miei senza assegnati, e quelli assegnati a me (anche se li ha creati un altro).
  const mineOrMe = (t) => { let who = t.assignees; if (!Array.isArray(who)) { try { who = JSON.parse(who || '[]') || []; } catch { who = []; } } return !who.length || who.includes(userId); };
  const open = rows.tasks.filter((t) => t.status !== 'done' && !t.deleted && mineOrMe(t));
  const label = (t) => `${t.title || tx('Senza titolo')}${t.due_time ? ` (${t.due_time})` : ''}${t.project_id && projects.get(t.project_id) ? ` · ${projects.get(t.project_id)}` : ''}`;
  const late = open.filter((t) => (t.due_date && t.due_date < day) || (t.deadline && t.deadline < day)).sort((a, b) => (a.due_date || a.deadline).localeCompare(b.due_date || b.deadline));
  const lateIds = new Set(late.map((t) => t.id));
  const today = open.filter((t) => !lateIds.has(t.id) && (t.due_date === day || t.deadline === day)).sort((a, b) => (a.due_time || '99').localeCompare(b.due_time || '99'));
  const events = rows.events.filter((e) => !e.deleted && M.occursOn(e, day))
    .sort((a, b) => (a.start_time || '').localeCompare(b.start_time || ''))
    .map((e) => `${e.start_time ? e.start_time + ' ' : ''}${e.title || tx('Evento')}${e.location ? ` · ${e.location}` : ''}`);
  return { late: late.map((t) => tx('{x} — era per il {d}', { x: label(t), d: t.due_date || t.deadline })), today: today.map(label), events };
}

function text(d, lang = 'it') {
  const tx = (k, v) => I18N.t(k, v, lang);
  const part = (title, list) => (list.length ? `${title}\n${list.map((x) => `• ${x}`).join('\n')}\n` : '');
  return [part(tx('In ritardo ({n})', { n: d.late.length }), d.late), part(tx('Oggi ({n})', { n: d.today.length }), d.today), part(tx('Eventi di oggi ({n})', { n: d.events.length }), d.events)].filter(Boolean).join('\n');
}

// Un giro: a chi l'ha chiesto e non l'ha ancora ricevuto oggi.
async function run(db, mailer, base, now = new Date()) {
  if (!mailer.enabled()) return 0;
  const hour = Math.min(23, Math.max(0, Number(process.env.DIGEST_HOUR ?? 7) || 0));
  if (now.getHours() < hour) return 0;
  const day = M.ymd(now);
  let sent = 0;
  for (const u of db.digestUsers(day)) {
    db.markDigest(u.id, day); // prima di inviare: un errore SMTP non deve far ripartire mail a raffica
    const lang = db.userLang(u.id);
    const d = build(db, u.id, day, lang);
    if (!d.late.length && !d.today.length && !d.events.length) continue;
    try {
      const subject = I18N.t('La tua giornata: {n} per oggi', { n: d.today.length + d.events.length }, lang) + (d.late.length ? I18N.t(', {n} in ritardo', { n: d.late.length }, lang) : '');
      await mailer.sendNotice(u.email, { subject, text: text(d, lang), url: base ? base + '/' : '', org: process.env.ORG_NAME || '', lang });
      sent++;
    } catch (e) { console.warn('[mail] riepilogo non inviato:', e.message); }
  }
  return sent;
}

function start(db, mailer, base) {
  const go = () => run(db, mailer, base).catch((e) => console.warn('[mail] riepilogo:', e.message));
  const timer = setInterval(go, 5 * 60 * 1000);
  timer.unref?.();
  setTimeout(go, 30 * 1000).unref?.();
}

module.exports = { build, text, run, start };
