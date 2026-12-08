// Calendario in sola lettura (iCalendar) per Outlook, Google e telefono:
// ogni utente può creare un link segreto /cal/<codice>.ics da aggiungere come
// "calendario da Internet". Contiene i task aperti con una data e gli eventi.
const M = require('./public/js/model.js');

const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const day = (s) => s.replace(/-/g, '');

// Righe lunghe più di 75 byte: si spezzano (RFC 5545).
function fold(line) {
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) { out.push(cur); cur = ''; }
    cur += ch;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const BYDAY = 'MO,TU,WE,TH,FR';
function rrule(r) {
  const ev = M.parseEvery(r);
  if (ev) return `RRULE:FREQ=${{ day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' }[ev.unit]};INTERVAL=${ev.n}`;
  return { daily: 'RRULE:FREQ=DAILY', weekdays: `RRULE:FREQ=WEEKLY;BYDAY=${BYDAY}`, weekly: 'RRULE:FREQ=WEEKLY', monthly: 'RRULE:FREQ=MONTHLY', yearly: 'RRULE:FREQ=YEARLY' }[r] || null;
}

function build(tasks, projects, { name = 'Raptor', now = Date.now(), events = [] } = {}) {
  const proj = new Map(projects.map((p) => [p.id, p]));
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ranzaWARE//Raptor//IT', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(name)}`, 'X-PUBLISHED-TTL:PT15M', 'REFRESH-INTERVAL;VALUE=DURATION:PT15M'];
  for (const t of tasks) {
    if (t.deleted || t.status === 'done' || !t.due_date) continue;
    const p = proj.get(t.project_id);
    L.push('BEGIN:VEVENT', `UID:${t.id}@raptor`, `DTSTAMP:${stamp(t.updated_at || now)}`);
    if (t.due_time) {
      const [y, mo, d] = t.due_date.split('-').map(Number);
      const [h, mi] = t.due_time.split(':').map(Number);
      const start = new Date(y, mo - 1, d, h, mi).getTime();
      L.push(`DTSTART:${stamp(start)}`, `DTEND:${stamp(start + 30 * 60000)}`);
    } else {
      // Con una data di inizio (Gantt) l'evento copre tutti i giorni del task.
      const from = t.start_date && t.start_date < t.due_date && !M.isRepeat(t.repeat) ? t.start_date : t.due_date;
      L.push(`DTSTART;VALUE=DATE:${day(from)}`, `DTEND;VALUE=DATE:${day(M.addDays(t.due_date, 1))}`, 'TRANSP:TRANSPARENT');
    }
    const prio = { 1: '!1 ', 2: '!2 ', 3: '' }[t.priority] || '';
    L.push(`SUMMARY:${esc(prio + (t.title || 'Senza titolo'))}`);
    const desc = [p ? '#' + p.name : '', t.notes || ''].filter(Boolean).join('\n\n');
    if (desc) L.push(`DESCRIPTION:${esc(desc)}`);
    if (p) L.push(`CATEGORIES:${esc(p.name)}`);
    const rr = rrule(t.repeat);
    if (rr) L.push(rr);
    L.push('END:VEVENT');
  }
  // Eventi del calendario: inizio e fine veri, luogo, promemoria.
  for (const e of events) {
    if (e.deleted || !e.start_date) continue;
    L.push('BEGIN:VEVENT', `UID:ev-${e.id}@raptor`, `DTSTAMP:${stamp(e.updated_at || now)}`);
    const end = M.evEnd(e);
    if (e.start_time) {
      const sp = M.eventSpan(e, e.start_date);
      L.push(`DTSTART:${stamp(sp.start)}`, `DTEND:${stamp(sp.end)}`);
    } else {
      L.push(`DTSTART;VALUE=DATE:${day(e.start_date)}`, `DTEND;VALUE=DATE:${day(M.addDays(end, 1))}`, 'TRANSP:TRANSPARENT');
    }
    L.push(`SUMMARY:${esc(e.title || 'Evento')}`);
    if (e.location) L.push(`LOCATION:${esc(e.location)}`);
    if (e.notes) L.push(`DESCRIPTION:${esc(e.notes)}`);
    const rr = rrule(e.repeat);
    if (rr) L.push(rr);
    // Giorni saltati della serie.
    if (rr && e.skip) for (const d of String(e.skip).split(',')) L.push(e.start_time ? `EXDATE:${stamp(M.eventSpan(e, d).start)}` : `EXDATE;VALUE=DATE:${day(d)}`);
    if (e.remind && e.remind !== 'none') {
      L.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(e.title || 'Evento')}`, `TRIGGER:-PT${Number(e.remind_offset) || 0}M`, 'END:VALARM');
    }
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

module.exports = { build };
