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

  function nextDue(date, repeat) {
    const d = parseYmd(date);
    switch (repeat) {
      case 'daily': d.setDate(d.getDate() + 1); break;
      case 'weekdays': do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6); break;
      case 'weekly': d.setDate(d.getDate() + 7); break;
      case 'monthly': {
        const day = d.getDate();
        d.setDate(1); d.setMonth(d.getMonth() + 1);
        d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
        break;
      }
      case 'yearly': d.setFullYear(d.getFullYear() + 1); break;
      default: return null;
    }
    return ymd(d);
  }

  // Cosa cambia quando si segna fatto: un task ricorrente passa alla
  // prossima scadenza (non prima di oggi) e resta da fare.
  function nextAfterDone(t, now = Date.now()) {
    if (!t.repeat || t.repeat === 'none') return { status: 'done', completed_at: now };
    let due = t.due_date || today();
    const min = today();
    do { due = nextDue(due, t.repeat); } while (due < min);
    const next = { ...t, due_date: due };
    return { due_date: due, status: 'todo', completed_at: null, remind_at: computeRemindAt(next), reminded_at: null };
  }

  // Sottotask quando si segna fatto il task padre: se si chiude, si chiudono
  // anche loro; se è ricorrente e passa alla prossima volta, ripartono da fare.
  function childrenAfterDone(parent, children, now = Date.now()) {
    const again = !!parent.repeat && parent.repeat !== 'none';
    return children
      .filter((c) => (again ? c.status === 'done' : c.status !== 'done'))
      .map((c) => (again ? { id: c.id, status: 'todo', completed_at: null } : { id: c.id, status: 'done', completed_at: now }));
  }

  const REMIND_LABEL = { none: 'Nessuno', notify: 'Notifica', alarm: 'Sveglia' };
  const REPEAT_LABEL = { none: 'Non si ripete', daily: 'Ogni giorno', weekdays: 'Giorni feriali', weekly: 'Ogni settimana', monthly: 'Ogni mese', yearly: 'Ogni anno' };
  const OFFSETS = [[0, "All'ora"], [10, '10 min prima'], [30, '30 min prima'], [60, '1 ora prima'], [1440, '1 giorno prima']];

  return { DEFAULT_TIME, uuid, ymd, parseYmd, addDays, today, computeRemindAt, nextDue, nextAfterDone, childrenAfterDone, REMIND_LABEL, REPEAT_LABEL, OFFSETS };
});
