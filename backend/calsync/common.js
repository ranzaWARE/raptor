// Aiuti condivisi dai connettori: ore locali, ripetizioni RRULE ↔ Raptor.
// Le date di Raptor sono locali (YYYY-MM-DD, HH:MM) nel fuso TZ del server.
const M = require('../public/js/model.js');

const TZ = process.env.TZ || 'Europe/Rome';
const pad = (n) => String(n).padStart(2, '0');
const localParts = (ms) => { const d = new Date(ms); return { date: M.ymd(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; };
const localStamp = (ms) => { const p = localParts(ms); return `${p.date}T${p.time}:00`; };
const localMs = (date, time = '00:00') => { const d = M.parseYmd(date); const [h, m] = time.split(':').map(Number); d.setHours(h, m, 0, 0); return d.getTime(); };

// Inizio e fine in ms locali di un evento di Raptor (la prima volta).
function span(e) {
  if (e.start_time) return M.eventSpan(e, e.start_date);
  return { start: localMs(e.start_date), end: localMs(M.addDays(M.evEnd(e), 1)) };
}

// Campi di un evento (orari da ms): tutto il giorno se allDay.
function fieldsFromSpan(startMs, endMs, allDay) {
  if (allDay) {
    const sd = localParts(startMs).date;
    const last = M.addDays(localParts(endMs).date, -1);
    return { start_date: sd, start_time: null, end_date: last > sd ? last : null, end_time: null };
  }
  const a = localParts(startMs), b = localParts(Math.max(endMs, startMs));
  return { start_date: a.date, start_time: a.time, end_date: b.date !== a.date ? b.date : null, end_time: b.time };
}

const DOW2 = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
// Ripetizione di Raptor → RRULE (senza «RRULE:»), null se non si ripete.
function rruleOf(e) {
  if (!M.isRepeat(e.repeat)) return null;
  const ev = M.parseEvery(e.repeat);
  const unit = ev ? ev.unit : { daily: 'day', weekdays: 'weekdays', weekly: 'week', monthly: 'month', yearly: 'year' }[e.repeat];
  const n = ev ? ev.n : 1;
  const d = M.parseYmd(e.start_date);
  const iv = n > 1 ? `;INTERVAL=${n}` : '';
  if (unit === 'day') return `FREQ=DAILY${iv}`;
  if (unit === 'weekdays') return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
  if (unit === 'week') return `FREQ=WEEKLY${iv};BYDAY=${DOW2[d.getDay()]}`;
  if (unit === 'month') return `FREQ=MONTHLY${iv};BYMONTHDAY=${d.getDate()}`;
  return `FREQ=YEARLY${iv};BYMONTH=${d.getMonth() + 1};BYMONTHDAY=${d.getDate()}`;
}

// RRULE → ripetizione di Raptor, se Raptor la sa esprimere (senza fine,
// senza «il secondo martedì»…). Altrimenti null.
function repeatFromRRule(rule, startDate) {
  if (!rule) return null;
  const r = {};
  for (const part of String(rule).replace(/^RRULE:/i, '').split(';')) {
    const [k, v] = part.split('=');
    if (k) r[k.toUpperCase()] = (v || '').toUpperCase();
  }
  if (r.COUNT || r.UNTIL || r.BYSETPOS || r.BYHOUR || r.BYMINUTE || r.BYYEARDAY || r.BYWEEKNO) return null;
  const n = Number(r.INTERVAL || 1);
  if (!(n >= 1 && n <= 999)) return null;
  const every = (unit, simple) => (n === 1 ? simple : `every:${n}:${unit}`);
  const d = M.parseYmd(startDate);
  const days = r.BYDAY ? r.BYDAY.split(',') : [];
  if (days.some((x) => !/^(MO|TU|WE|TH|FR|SA|SU)$/.test(x))) return null;
  const okDay = !r.BYMONTHDAY || Number(r.BYMONTHDAY) === d.getDate();
  const okMonth = !r.BYMONTH || Number(r.BYMONTH) === d.getMonth() + 1;
  switch (r.FREQ) {
    case 'DAILY': return days.length || r.BYMONTHDAY || r.BYMONTH ? null : every('day', 'daily');
    case 'WEEKLY':
      if (n === 1 && days.length === 5 && ['MO', 'TU', 'WE', 'TH', 'FR'].every((x) => days.includes(x))) return 'weekdays';
      if (days.length > 1 || (days.length === 1 && days[0] !== DOW2[d.getDay()]) || r.BYMONTHDAY || r.BYMONTH) return null;
      return every('week', 'weekly');
    case 'MONTHLY': return days.length || !okDay || r.BYMONTH ? null : every('month', 'monthly');
    case 'YEARLY': return days.length || !okDay || !okMonth ? null : every('year', 'yearly');
    default: return null;
  }
}

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

module.exports = { TZ, pad, localParts, localStamp, localMs, span, fieldsFromSpan, rruleOf, repeatFromRRule, HttpError };
