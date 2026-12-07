// Calendario in sola lettura (iCalendar) per Outlook, Google e telefono:
// ogni utente può creare un link segreto /cal/<codice>.ics da aggiungere come
// "calendario da Internet". Contiene i task aperti con una data.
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

function build(tasks, projects, { name = 'Raptor', now = Date.now() } = {}) {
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
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

module.exports = { build };
