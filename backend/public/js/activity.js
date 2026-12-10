// Registro delle attività: cosa è cambiato in un task, progetto, evento o
// sveglia tra la versione di prima e quella salvata. Lo usano il server (ogni
// scrittura nel database) e l'app Android senza server (registro sul telefono).
// Condiviso da browser, app e Node.
(function (root, factory) {
  const m = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorActivity = m;
})(typeof self !== 'undefined' ? self : this, function (root) {
  // Testi nella lingua dell'interfaccia (sul server: italiano).
  const EN = !!(root && root.RaptorI18n && root.RaptorI18n.lang === 'en');
  // I campi che contano per chi legge il registro. Ordine, orario del
  // promemoria calcolato e simili cambiano spesso e non dicono niente.
  const FIELDS = {
    tasks: ['title', 'status', 'due_date', 'due_time', 'start_date', 'deadline', 'project_id', 'parent_id', 'priority', 'repeat', 'remind', 'remind_offset', 'notes', 'place', 'col', 'deps', 'time_spent'],
    projects: ['name', 'color', 'board'],
    events: ['title', 'start_date', 'start_time', 'end_date', 'end_time', 'location', 'repeat', 'remind', 'remind_offset', 'color', 'notes', 'skip'],
    alarms: ['label', 'time', 'days', 'date', 'enabled', 'snooze', 'skip'],
  };
  const KINDS = Object.keys(FIELDS);
  const LABEL = EN ? {
    title: 'title', name: 'name', label: 'name', status: 'status', due_date: 'date', due_time: 'time', start_date: 'start', deadline: 'deadline',
    project_id: 'project', parent_id: 'parent task', priority: 'priority', repeat: 'repeat', remind: 'reminder', remind_offset: 'lead time',
    notes: 'notes', place: 'place', col: 'column', deps: 'depends on', time_spent: 'time worked', color: 'color', board: 'columns',
    start_time: 'start time', end_date: 'end', end_time: 'end time', location: 'location', skip: 'skipped days', time: 'time', days: 'days',
    date: 'day', enabled: 'on', snooze: 'snooze',
  } : {
    title: 'titolo', name: 'nome', label: 'nome', status: 'stato', due_date: 'data', due_time: 'ora', start_date: 'inizio', deadline: 'scadenza',
    project_id: 'progetto', parent_id: 'task padre', priority: 'priorità', repeat: 'ripetizione', remind: 'promemoria', remind_offset: 'anticipo',
    notes: 'note', place: 'luogo', col: 'colonna', deps: 'dipende da', time_spent: 'tempo lavorato', color: 'colore', board: 'colonne',
    start_time: 'ora di inizio', end_date: 'fine', end_time: 'ora di fine', location: 'luogo', skip: 'giorni saltati', time: 'ora', days: 'giorni',
    date: 'giorno', enabled: 'attiva', snooze: 'posticipa',
  };
  const ACTION_LABEL = EN ? { created: 'Created', updated: 'Changed', done: 'Completed', reopened: 'Reopened', deleted: 'Deleted', restored: 'Restored' }
    : { created: 'Creato', updated: 'Modificato', done: 'Completato', reopened: 'Riaperto', deleted: 'Eliminato', restored: 'Ripristinato' };
  const KIND_LABEL = EN ? { tasks: 'Task', projects: 'Project', events: 'Event', alarms: 'Alarm' } : { tasks: 'Task', projects: 'Progetto', events: 'Evento', alarms: 'Sveglia' };

  const norm = (v) => {
    if (v === undefined || v === '') return null;
    if (typeof v === 'string' && /^[[{]/.test(v)) { try { return JSON.parse(v); } catch { return v; } }
    return v;
  };
  const same = (a, b) => { a = norm(a); b = norm(b); return a === b || JSON.stringify(a) === JSON.stringify(b); };
  const short = (v) => {
    v = norm(v);
    if (typeof v === 'string' && v.length > 200) return v.slice(0, 199) + '…';
    return v;
  };
  const titleOf = (kind, r) => String((kind === 'projects' ? r?.name : kind === 'alarms' ? r?.label || r?.time : r?.title) || '').slice(0, 200);

  /**
   * prev: la riga com'era (null se nuova); row: com'è adesso.
   * Torna null se per il registro non è cambiato niente, altrimenti
   * { kind, item_id, title, action, changes: [{ f, from, to }] }.
   */
  function diff(kind, prev, row) {
    if (!FIELDS[kind] || !row) return null;
    const wasLive = !!prev && !prev.deleted;
    const isLive = !row.deleted;
    if (!wasLive && !isLive) return null;
    let action;
    if (!prev) action = 'created';
    else if (!wasLive) action = 'restored';
    else if (!isLive) action = 'deleted';
    else action = 'updated';
    const changes = [];
    if (action === 'updated' || action === 'restored') {
      for (const f of FIELDS[kind]) if (!same(prev[f], row[f])) changes.push({ f, from: short(prev[f]), to: short(row[f]) });
    }
    if (kind === 'tasks' && action === 'updated') {
      const st = changes.find((c) => c.f === 'status');
      // Un ricorrente segnato fatto resta da fare e passa alla prossima data:
      // lo dice last_done_at, che cambia solo quando lo si segna fatto.
      const again = row.last_done_at && !same(prev.last_done_at, row.last_done_at);
      if (st && st.to === 'done') action = 'done';
      else if (st && st.from === 'done') action = 'reopened';
      else if (again) action = 'done';
    }
    if (action === 'updated' && !changes.length) return null;
    return { kind, item_id: row.id, title: titleOf(kind, row) || titleOf(kind, prev), action, changes };
  }

  // ── Testo leggibile (per il pannello e per l'esportazione) ──
  const W = EN ? {
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], status: { todo: 'to do', doing: 'in progress', done: 'done' },
    prio: ['none', 'high', 'medium', 'low'], remind: { none: 'none', notify: 'notification', alarm: 'alarm' },
    repeat: { none: "doesn't repeat", daily: 'every day', weekdays: 'weekdays', weekly: 'every week', monthly: 'every month', yearly: 'every year' },
    dow: ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], units: { day: 'days', week: 'weeks', month: 'months', year: 'years' },
    every: 'every', before: 'before', d: 'd', atTime: 'at the time', place: 'place', columns: 'columns', once: 'once', yes: 'yes', no: 'no', notes: 'notes changed',
  } : {
    months: ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'], status: { todo: 'da fare', doing: 'in corso', done: 'fatto' },
    prio: ['nessuna', 'alta', 'media', 'bassa'], remind: { none: 'nessuno', notify: 'notifica', alarm: 'sveglia' },
    repeat: { none: 'non si ripete', daily: 'ogni giorno', weekdays: 'giorni feriali', weekly: 'ogni settimana', monthly: 'ogni mese', yearly: 'ogni anno' },
    dow: ['', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'], units: { day: 'giorni', week: 'settimane', month: 'mesi', year: 'anni' },
    every: 'ogni', before: 'prima', d: 'g', atTime: "all'ora", place: 'luogo', columns: 'colonne', once: 'una volta', yes: 'sì', no: 'no', notes: 'note modificate',
  };
  const MESI = W.months, STATUS = W.status, PRIO = W.prio, REMIND = W.remind, REPEAT = W.repeat, DOW = W.dow;
  function value(f, v, ctx = {}) {
    v = norm(v);
    if (v === null || v === undefined) return '—';
    if (/date$|^deadline$|^date$/.test(f) && /^\d{4}-\d{2}-\d{2}$/.test(v)) { const [y, m, d] = v.split('-').map(Number); return `${d} ${MESI[m - 1]} ${y}`; }
    if (f === 'status') return STATUS[v] || v;
    if (f === 'priority') return PRIO[v] || String(v);
    if (f === 'remind') return REMIND[v] || v;
    if (f === 'remind_offset') return v ? (v % 1440 === 0 ? `${v / 1440} ${W.d} ${W.before}` : v % 60 === 0 ? `${v / 60} h ${W.before}` : `${v} min ${W.before}`) : W.atTime;
    if (f === 'repeat') return REPEAT[v] || String(v).replace(/^every:(\d+):(\w+)$/, (x, n, u) => `${W.every} ${n} ${W.units[u]}`);
    if (f === 'project_id') return ctx.project ? ctx.project(v) : v;
    if (f === 'parent_id') return ctx.task ? ctx.task(v) : v;
    if (f === 'deps') return Array.isArray(v) ? (ctx.task ? v.map(ctx.task).join(', ') : `${v.length} task`) : String(v);
    if (f === 'place') return v.name || W.place;
    if (f === 'board') return Array.isArray(v) ? v.map((c) => c.name).join(', ') : W.columns;
    if (f === 'time_spent') return `${Math.round(v / 60)} min`;
    if (f === 'days') return String(v).split('').map((d) => DOW[d]).join(' ') || W.once;
    if (f === 'enabled') return v ? W.yes : W.no;
    if (f === 'snooze') return `${v} min`;
    if (f === 'notes') return v ? '«' + String(v).replace(/\s+/g, ' ').slice(0, 60) + (String(v).length > 60 ? '…' : '') + '»' : '—';
    return String(v);
  }
  // «data: 3 dic 2026 → 4 dic 2026»
  const changeText = (c, ctx) => (c.f === 'notes' && c.from && c.to ? W.notes : `${LABEL[c.f] || c.f}: ${value(c.f, c.from, ctx)} → ${value(c.f, c.to, ctx)}`);

  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  const csvCell = (s) => (/[";\n\r]/.test(String(s)) ? '"' + String(s).replace(/"/g, '""') + '"' : String(s));
  // CSV con il punto e virgola: si apre direttamente in Excel italiano.
  function toCsv(entries, ctx) {
    const rows = [EN ? ['When', 'Type', 'Action', 'Title', 'What changed', 'From where', 'Who', 'Id'] : ['Quando', 'Tipo', 'Azione', 'Titolo', 'Cosa è cambiato', 'Da dove', 'Chi', 'Id']];
    for (const e of entries) rows.push([stamp(e.at), KIND_LABEL[e.kind] || e.kind, ACTION_LABEL[e.action] || e.action, e.title || '', (e.changes || []).map((c) => changeText(c, ctx)).join(' · '), e.source || '', e.who || '', e.item_id]);
    return '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
  }
  function toText(entries, ctx) {
    return entries.map((e) => `${stamp(e.at)}  ${(ACTION_LABEL[e.action] || e.action).padEnd(12)} ${(KIND_LABEL[e.kind] || e.kind).toLowerCase()} «${e.title || ''}»` +
      ((e.changes || []).length ? ' — ' + e.changes.map((c) => changeText(c, ctx)).join(' · ') : '') + (e.source ? ` [${e.source}${e.who ? ', ' + e.who : ''}]` : '')).join('\n') + '\n';
  }

  return { FIELDS, KINDS, LABEL, ACTION_LABEL, KIND_LABEL, diff, value, changeText, stamp, toCsv, toText };
});
