// Colonne del Kanban e loro regole automatiche (stile Butler di Trello).
// Condiviso da app (browser, Android) e server (Node): il server pulisce la
// configurazione con clean(), l'app la usa per disegnare e spostare i task.
//
// Ogni progetto può avere board = { cols: [...] }. Ogni colonna:
//   id, name, status (todo | doing | done: lo stato dei task che stanno lì),
//   limit (0 nessuno), pull ('' | late | today: raccoglie da sola i task),
//   rules (quando un task entra): due, priority, remind, subsDone, subs,
//   assign { to: [id utenti], add } (assegna a, aggiungi, o togli tutti con to vuoto).
//   labels { add: [nomi], remove: [nomi] } (etichette da mettere e da togliere).
// Il task ricorda la colonna in task.col; se il suo stato non è quello della
// colonna (spuntato altrove, cambiato a mano), va nella prima colonna giusta.
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorBoard = m;
})(typeof self !== 'undefined' ? self : this, function () {
  const STATUS = ['todo', 'doing', 'done'];
  const DUE = ['today', 'tomorrow', '+3', '+7', 'none'];
  const REMIND = ['none', 'notify', 'alarm'];
  const PULL = ['late', 'today'];
  const MAX_COLS = 12;

  const DEFAULT = () => ({ cols: [
    { id: 'todo', name: 'Da fare', status: 'todo', limit: 0, pull: '', rules: {} },
    { id: 'doing', name: 'In corso', status: 'doing', limit: 0, pull: '', rules: {} },
    { id: 'done', name: 'Fatto', status: 'done', limit: 0, pull: '', rules: {} },
  ] });

  const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
  const isColId = (v) => typeof v === 'string' && /^[a-z0-9]{1,16}$/i.test(v);

  function cleanRules(r) {
    const out = {};
    if (!r || typeof r !== 'object') return out;
    if (DUE.includes(r.due)) out.due = r.due;
    if ([0, 1, 2, 3].includes(r.priority)) out.priority = r.priority;
    if (REMIND.includes(r.remind)) out.remind = r.remind;
    if (r.subsDone === true) out.subsDone = true;
    const subs = (Array.isArray(r.subs) ? r.subs : []).map((s) => str(s, 200)).filter(Boolean).slice(0, 20);
    if (subs.length) out.subs = subs;
    if (r.assign && typeof r.assign === 'object' && Array.isArray(r.assign.to)) {
      const to = [...new Set(r.assign.to.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 20);
      const add = r.assign.add === true;
      if (to.length || !add) out.assign = { to, add };
    }
    if (r.labels && typeof r.labels === 'object') {
      const list = (v) => (Array.isArray(v) ? v : []).map((x) => (typeof x === 'string' ? x.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40) : '')).filter(Boolean)
        .filter((x, k, a) => a.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === k).slice(0, 10);
      const add = list(r.labels.add), remove = list(r.labels.remove).filter((x) => !add.some((y) => y.toLowerCase() === x.toLowerCase()));
      if (add.length || remove.length) out.labels = { add, remove };
    }
    return out;
  }

  // Configurazione valida o null (= colonne predefinite).
  function clean(b) {
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch { return null; } }
    if (!b || typeof b !== 'object' || !Array.isArray(b.cols)) return null;
    const seen = new Set();
    const cols = [];
    for (const c of b.cols.slice(0, MAX_COLS)) {
      if (!c || typeof c !== 'object') continue;
      let id = isColId(c.id) ? c.id : 'c' + cols.length;
      while (seen.has(id)) id = ('c' + Math.random().toString(36).slice(2, 10)).slice(0, 16);
      seen.add(id);
      cols.push({
        id,
        name: str(c.name, 40) || 'Colonna',
        status: STATUS.includes(c.status) ? c.status : 'todo',
        limit: Math.max(0, Math.min(99, Math.round(Number(c.limit)) || 0)),
        pull: PULL.includes(c.pull) ? c.pull : '',
        rules: cleanRules(c.rules),
      });
    }
    return cols.length ? { cols } : null;
  }

  const cols = (project) => (clean(project && project.board) || DEFAULT()).cols;

  function newId(list) {
    for (let i = list.length + 1; ; i++) if (!list.some((c) => c.id === 'c' + i)) return 'c' + i;
  }

  // La colonna dove sta un task (null: nessuna colonna lo mostra).
  function colOf(t, list) {
    const c = t.col && list.find((x) => x.id === t.col);
    if (c && c.status === t.status) return c;
    // Senza colonna: quella di base del suo stato, se c'è ancora, poi la prima con quello stato.
    return list.find((x) => x.id === t.status && x.status === t.status) || list.find((x) => x.status === t.status) ||
      (t.status !== 'done' ? list.find((x) => x.status !== 'done') : null) || null;
  }

  const addDays = (s, n) => {
    const [y, m, d] = s.split('-').map(Number);
    const x = new Date(y, m - 1, d + n);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  };

  // Cosa cambia in un task che entra nella colonna (lo stato lo mette chi sposta).
  function entryPatch(t, col, today) {
    const r = col.rules || {}, p = {};
    if (r.due === 'none') { p.due_date = null; p.due_time = null; }
    else if (r.due) p.due_date = r.due === 'today' ? today : addDays(today, r.due === 'tomorrow' ? 1 : Number(r.due));
    if (r.priority !== undefined) p.priority = r.priority;
    if (r.remind) {
      p.remind = r.remind;
      if (r.remind === 'none') p.remind_offset = 0;
      else if (!('due_date' in p ? p.due_date : t.due_date)) p.due_date = today;
    }
    for (const k of Object.keys(p)) if (p[k] === t[k] || (p[k] == null && t[k] == null)) delete p[k];
    // Assegna a qualcuno (o a nessuno) chi entra nella colonna.
    if (r.assign) {
      const had = Array.isArray(t.assignees) ? t.assignees : [];
      const next = r.assign.add ? [...new Set([...had, ...r.assign.to])] : [...r.assign.to];
      if (JSON.stringify([...next].sort()) !== JSON.stringify([...had].sort())) p.assignees = next;
    }
    if (r.labels) {
      const had = Array.isArray(t.labels) ? t.labels : [];
      const low = (a) => a.map((x) => x.toLowerCase());
      const gone = low(r.labels.remove);
      const next = had.filter((x) => !gone.includes(x.toLowerCase()));
      for (const l of r.labels.add) if (!low(next).includes(l.toLowerCase())) next.push(l);
      if (JSON.stringify(next) !== JSON.stringify(had)) p.labels = next;
    }
    return p;
  }

  // «Raccogli qui da sola»: vale per i task non fatti con una scadenza.
  function pulls(col, t, today) {
    if (!col.pull || t.status === 'done' || col.status === 'done' || !t.due_date) return false;
    return col.pull === 'late' ? t.due_date < today : t.due_date <= today;
  }
  // La colonna che deve prendersi il task, se quella dove sta non lo tiene già.
  function pullTarget(t, list, today) {
    const cur = colOf(t, list);
    if (cur && pulls(cur, t, today)) return null;
    const c = list.find((x) => pulls(x, t, today));
    return c && c !== cur ? c : null;
  }

  // Le regole della colonna in parole, per l'intestazione e i messaggi.
  const DUE_LABEL = { today: 'data oggi', tomorrow: 'data domani', '+3': 'data tra 3 giorni', '+7': 'data tra una settimana', none: 'senza data' };
  const PRIO_LABEL = { 0: 'senza priorità', 1: 'priorità alta', 2: 'priorità media', 3: 'priorità bassa' };
  const REMIND_LABEL = { none: 'senza avviso', notify: 'notifica', alarm: 'sveglia' };
  // names: id utente → nome, per «assegna a Luca».
  function describe(col, names = {}) {
    const r = col.rules || {}, out = [];
    if (r.assign) {
      const who = r.assign.to.map((id) => names[id]).filter(Boolean);
      if (!r.assign.to.length) out.push('togli gli assegnati');
      else out.push((r.assign.add ? 'aggiungi ' : 'assegna a ') + (who.length ? who.join(', ') : r.assign.to.length + (r.assign.to.length === 1 ? ' persona' : ' persone')));
    }
    if (r.labels) {
      if (r.labels.add.length) out.push('etichetta ' + r.labels.add.map((x) => '*' + x).join(' '));
      if (r.labels.remove.length) out.push('togli ' + r.labels.remove.map((x) => '*' + x).join(' '));
    }
    if (r.due) out.push(DUE_LABEL[r.due]);
    if (r.priority !== undefined) out.push(PRIO_LABEL[r.priority]);
    if (r.remind) out.push(REMIND_LABEL[r.remind]);
    if (r.subsDone) out.push('sottotask fatti');
    if (r.subs) out.push(r.subs.length === 1 ? '1 sottotask' : `${r.subs.length} sottotask`);
    if (col.pull) out.push(col.pull === 'late' ? 'raccoglie i task in ritardo' : 'raccoglie i task di oggi');
    return out;
  }

  return { STATUS, DUE, REMIND, PULL, MAX_COLS, DEFAULT, clean, cols, newId, colOf, entryPatch, pulls, pullTarget, describe };
});
