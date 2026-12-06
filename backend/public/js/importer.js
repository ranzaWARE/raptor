// Import da Todoist: file CSV (esportazione di un progetto) o API.
// Converte in progetti e task di Raptor; chi chiama li salva.
// Condiviso da browser, app Android e test (Node).
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorImport = m;
})(typeof self !== 'undefined' ? self : this, function () {
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  const COLORS = {
    berry_red: '#b8256f', red: '#db4035', orange: '#ff9933', yellow: '#fad000', olive_green: '#afb83b', lime_green: '#7ecc49',
    green: '#299438', mint_green: '#6accbc', teal: '#158fad', sky_blue: '#14aaf5', light_blue: '#96c3eb', blue: '#4073ff',
    grape: '#884dff', violet: '#af38eb', lavender: '#eb96eb', magenta: '#e05194', salmon: '#ff8d85', charcoal: '#808080',
    grey: '#b8b8b8', taupe: '#ccac93',
  };
  // Todoist: 4 = urgente (p1) … 1 = normale
  const prio = (p) => ({ 4: 1, 3: 2, 2: 3 }[Number(p)] || 0);

  // «every day», «every 2 weeks», «every monday», «ogni giorno», «ogni 3 mesi»…
  function repeatFrom(s) {
    const f = String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    if (!/\b(every|ogni|tutti|tutte|daily|weekly|monthly|yearly)\b/.test(f)) return 'none';
    if (/weekday|workday|giorn[oi] feriali|giorno lavorativo/.test(f)) return 'weekdays';
    const n = /(?:every|ogni)\s+(\d+)\s*(day|week|month|year|giorn|settiman|mes|ann)/.exec(f);
    if (n) {
      const unit = { day: 'day', giorn: 'day', week: 'week', settiman: 'week', month: 'month', mes: 'month', year: 'year', ann: 'year' }[n[2]];
      const k = Number(n[1]);
      if (k === 1) return { day: 'daily', week: 'weekly', month: 'monthly', year: 'yearly' }[unit];
      if (k > 1 && k < 1000) return `every:${k}:${unit}`;
    }
    if (/\b(day|giorno|daily)\b|every (morning|evening|night)|ogni (mattina|sera)/.test(f)) return 'daily';
    if (/\b(week|settimana|weekly)\b|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\b(lun|mar|mer|gio|ven|sab|dom)\w*/.test(f)) return 'weekly';
    if (/\b(month|mese|monthly)\b/.test(f)) return 'monthly';
    if (/\b(year|anno|yearly)\b/.test(f)) return 'yearly';
    return 'none';
  }

  // Data Todoist dell'API: "2026-12-15", "2026-12-15T09:00:00" o con Z (UTC).
  function dueFromApi(due) {
    if (!due || !due.date) return { due_date: null, due_time: null };
    const s = due.datetime || due.date;
    const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/.exec(s);
    if (!m) return { due_date: null, due_time: null };
    if (/Z$|[+-]\d{2}:\d{2}$/.test(s)) { const d = new Date(s); return { due_date: ymd(d), due_time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; }
    return { due_date: m[1], due_time: m[2] ? `${m[2]}:${m[3]}` : null };
  }

  function fromApi({ projects = [], tasks = [] }) {
    return {
      projects: projects.filter((p) => !p.is_deleted && !p.is_archived && !p.inbox_project && p.name !== 'Inbox')
        .map((p) => ({ key: String(p.id), name: String(p.name || 'Todoist').slice(0, 120), color: COLORS[p.color] || '#2f6f9f' })),
      tasks: tasks.filter((t) => !t.is_deleted && !t.checked).map((t) => ({
        key: String(t.id), parent: t.parent_id ? String(t.parent_id) : null, project: t.project_id ? String(t.project_id) : null,
        title: String(t.content || '').slice(0, 500), notes: String(t.description || ''), priority: prio(t.priority),
        ...dueFromApi(t.due), repeat: t.due && t.due.is_recurring ? repeatFrom(t.due.string) : 'none',
        labels: t.labels || [],
      })),
    };
  }

  // CSV con virgolette (RFC 4180)
  function csvRows(text) {
    const rows = [];
    let row = [], cell = '', q = false;
    text = String(text).replace(/^﻿/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.some((x) => x !== '')) rows.push(row);
        row = [];
      } else cell += c;
    }
    row.push(cell);
    if (row.some((x) => x !== '')) rows.push(row);
    return rows;
  }

  // Data scritta a parole nel CSV: inglese («Dec 15», «tomorrow 3pm»);
  // l'italiano lo capisce il parser di Raptor (opts.parse).
  const EN_M = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  function dateFromText(s, lang, now, parse) {
    s = String(s || '').trim();
    if (!s) return { due_date: null, due_time: null };
    if (lang && lang !== 'en' && parse) { const r = parse(s, { now }); return { due_date: r.due_date, due_time: r.due_time }; }
    const f = s.toLowerCase();
    let d = null;
    const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(f);
    const md = new RegExp(`(?:(\\d{1,2})\\s+)?(${EN_M.join('|')})[a-z]*\\.?(?:\\s+(\\d{1,2}))?(?:,?\\s+(\\d{4}))?`).exec(f);
    const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (iso) d = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    else if (/\btoday\b/.test(f)) d = base;
    else if (/\btomorrow\b/.test(f)) { d = new Date(base); d.setDate(d.getDate() + 1); }
    else if (md && (md[1] || md[3])) {
      d = new Date(md[4] ? Number(md[4]) : now.getFullYear(), EN_M.indexOf(md[2]), Number(md[1] || md[3]));
      if (!md[4] && d < base) d.setFullYear(d.getFullYear() + 1);
    }
    let time = null;
    const t = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\b(\d{1,2}):(\d{2})\b/.exec(f);
    if (t) {
      let h = Number(t[1] || t[4]); const mi = Number(t[2] || t[5] || 0);
      if (t[3] === 'pm' && h < 12) h += 12;
      if (t[3] === 'am' && h === 12) h = 0;
      if (h < 24 && mi < 60) time = `${pad(h)}:${pad(mi)}`;
    }
    if (!d && time) d = base;
    return { due_date: d && !isNaN(d) ? ymd(d) : null, due_time: d ? time : null };
  }

  function fromCsv(text, projectName, { now = new Date(), parse = null } = {}) {
    const rows = csvRows(text);
    const head = (rows.shift() || []).map((h) => h.trim().toUpperCase());
    const col = (r, name) => { const i = head.indexOf(name); return i < 0 ? '' : (r[i] || '').trim(); };
    if (!head.includes('CONTENT')) throw new Error('Non sembra un CSV esportato da Todoist (manca la colonna CONTENT)');
    const pkey = 'csv:' + projectName;
    const tasks = [];
    const stack = [];
    let n = 0;
    for (const r of rows) {
      const type = col(r, 'TYPE').toLowerCase() || 'task';
      const content = col(r, 'CONTENT');
      if (type === 'note' && tasks.length) { tasks[tasks.length - 1].notes += (tasks[tasks.length - 1].notes ? '\n\n' : '') + content; continue; }
      if (type !== 'task' || !content) continue;
      const indent = Math.max(1, Number(col(r, 'INDENT')) || 1);
      const key = `${pkey}:${n++}`;
      stack.length = indent - 1;
      const parent = indent > 1 ? stack.filter(Boolean)[0] || null : null; // un livello solo in Raptor
      stack[indent - 1] = key;
      const date = col(r, 'DATE');
      tasks.push({
        key, parent, project: pkey, title: content.slice(0, 500), notes: col(r, 'DESCRIPTION'), priority: prio(col(r, 'PRIORITY')),
        ...dateFromText(date, col(r, 'DATE_LANG'), now, parse), repeat: repeatFrom(date),
      });
    }
    return { projects: [{ key: pkey, name: String(projectName || 'Todoist').slice(0, 120), color: '#2f6f9f' }], tasks };
  }

  return { fromApi, fromCsv, repeatFrom, csvRows, dateFromText, COLORS };
});
