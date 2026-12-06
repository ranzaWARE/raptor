// Regole sui task condivise da browser, app Android e server (Node).
// Le date sono stringhe locali YYYY-MM-DD e HH:MM: il promemoria si calcola
// nel fuso del dispositivo (sul server: TZ del container).
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorModel = m;
})(typeof self !== 'undefined' ? self : this, function () {
  const DEFAULT_TIME = '09:00'; // promemoria di un task senza orario

  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
  const today = () => ymd(new Date());

  function uuid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  function computeRemindAt(t) {
    if (!t.remind || t.remind === 'none' || !t.due_date) return null;
    const [hh, mm] = (t.due_time || DEFAULT_TIME).split(':').map(Number);
    const d = parseYmd(t.due_date);
    d.setHours(hh, mm, 0, 0);
    return d.getTime() - (Number(t.remind_offset) || 0) * 60000;
  }

  // Ripetizione «ogni N»: every:N:day|week|month|year (es. every:2:week).
  const EVERY = /^every:(\d{1,3}):(day|week|month|year)$/;
  const parseEvery = (r) => { const m = EVERY.exec(r || ''); return m && Number(m[1]) > 0 ? { n: Number(m[1]), unit: m[2] } : null; };
  const isRepeat = (r) => !!r && r !== 'none' && (r in REPEAT_LABEL || !!parseEvery(r));
  function addMonths(d, n) {
    const day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + n);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  }

  function nextDue(date, repeat) {
    const d = parseYmd(date);
    const ev = parseEvery(repeat);
    if (ev) {
      if (ev.unit === 'day') d.setDate(d.getDate() + ev.n);
      else if (ev.unit === 'week') d.setDate(d.getDate() + 7 * ev.n);
      else if (ev.unit === 'month') addMonths(d, ev.n);
      else d.setFullYear(d.getFullYear() + ev.n);
      return ymd(d);
    }
    switch (repeat) {
      case 'daily': d.setDate(d.getDate() + 1); break;
      case 'weekdays': do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6); break;
      case 'weekly': d.setDate(d.getDate() + 7); break;
      case 'monthly': addMonths(d, 1); break;
      case 'yearly': d.setFullYear(d.getFullYear() + 1); break;
      default: return null;
    }
    return ymd(d);
  }

  // Cosa cambia quando si segna fatto: un task ricorrente passa alla
  // prossima scadenza (non prima di oggi) e resta da fare.
  function nextAfterDone(t, now = Date.now()) {
    if (!isRepeat(t.repeat)) return { status: 'done', completed_at: now };
    let due = t.due_date || today();
    const min = today();
    do { due = nextDue(due, t.repeat); } while (due && due < min);
    const next = { ...t, due_date: due };
    return { due_date: due, status: 'todo', completed_at: null, remind_at: computeRemindAt(next), reminded_at: null };
  }

  // Sottotask quando si segna fatto il task padre: se si chiude, si chiudono
  // anche loro; se è ricorrente e passa alla prossima volta, ripartono da fare.
  function childrenAfterDone(parent, children, now = Date.now()) {
    const again = isRepeat(parent.repeat);
    return children
      .filter((c) => (again ? c.status === 'done' : c.status !== 'done'))
      .map((c) => (again ? { id: c.id, status: 'todo', completed_at: null } : { id: c.id, status: 'done', completed_at: now }));
  }

  const REMIND_LABEL = { none: 'Nessuno', notify: 'Notifica', alarm: 'Sveglia' };
  const REPEAT_LABEL = { none: 'Non si ripete', daily: 'Ogni giorno', weekdays: 'Giorni feriali', weekly: 'Ogni settimana', monthly: 'Ogni mese', yearly: 'Ogni anno' };
  const UNIT_LABEL = { day: ['giorno', 'giorni'], week: ['settimana', 'settimane'], month: ['mese', 'mesi'], year: ['anno', 'anni'] };
  function repeatLabel(r) {
    const ev = parseEvery(r);
    if (!ev) return REPEAT_LABEL[r] || REPEAT_LABEL.none;
    const [one, many] = UNIT_LABEL[ev.unit];
    return ev.n === 1 ? `Ogni ${one}` : `Ogni ${ev.n} ${many}`;
  }
  // Priorità: 0 nessuna, 1 alta, 2 media, 3 bassa (come !1 !2 !3 o p1 p2 p3).
  const PRIORITY_LABEL = { 0: 'Nessuna', 1: 'Alta', 2: 'Media', 3: 'Bassa' };
  const PRIORITY_COLOR = { 1: '#d64545', 2: '#d98c00', 3: '#2f6f9f' };
  const OFFSETS = [[0, "All'ora"], [10, '10 min prima'], [30, '30 min prima'], [60, '1 ora prima'], [1440, '1 giorno prima']];

  return { DEFAULT_TIME, uuid, parseEvery, isRepeat, repeatLabel, PRIORITY_LABEL, PRIORITY_COLOR, ymd, parseYmd, addDays, today, computeRemindAt, nextDue, nextAfterDone, childrenAfterDone, REMIND_LABEL, REPEAT_LABEL, OFFSETS };
});
