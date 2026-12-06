// Interfaccia di Raptor: un solo insieme di task, tre viste (elenco, Kanban,
// calendario) scelte dal selettore in alto.
(function () {
  const S = window.RaptorStore;
  const M = window.RaptorModel;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const MESI_B = MESI.map((m) => m.slice(0, 3));
  const GIORNI = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
  const GIORNI_B = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
  const STATUS = { todo: 'Da fare', doing: 'In corso', done: 'Fatto' };
  const NO_PROJECT = '#8a93a0';

  const IC = {
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    alarm: '<circle cx="12" cy="13" r="7"/><path d="M12 10v3l2 2M5 4 2.5 6.5M19 4l2.5 2.5"/>',
    repeat: '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
    left: '<path d="m15 6-6 6 6 6"/>', right: '<path d="m9 6 6 6-6 6"/>',
    chev: '<path d="m6 9 6 6 6-6"/>', plus: '<path d="M12 5v14M5 12h14"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>', notes: '<path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6"/>',
  };
  const ic = (n, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${IC[n]}</svg>`;

  // ── Stato dell'interfaccia ──────────────────────────────────
  const ui = {
    view: localStorage.getItem('raptor.view') || 'list',
    project: localStorage.getItem('raptor.project') || 'all',
    q: '',
    showDone: false,
    month: null, // {y, m}
    sel: M.today(),
    user: null,
  };
  { const d = new Date(); ui.month = { y: d.getFullYear(), m: d.getMonth() }; }

  // ── Utilità sulle date ──────────────────────────────────────
  function relDate(s) {
    const t = M.today();
    if (s === t) return 'Oggi';
    if (s === M.addDays(t, 1)) return 'Domani';
    if (s === M.addDays(t, -1)) return 'Ieri';
    const d = M.parseYmd(s);
    const diff = Math.round((d - M.parseYmd(t)) / 86400000);
    if (diff > 1 && diff < 7) return GIORNI_B[d.getDay()] + ' ' + d.getDate();
    return `${d.getDate()} ${MESI_B[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : ''}`;
  }
  const longDate = (s) => { const d = M.parseYmd(s); return `${GIORNI[d.getDay()]} ${d.getDate()} ${MESI[d.getMonth()]}`; };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  // ── Filtri e ordinamento ────────────────────────────────────
  function visible() {
    const q = ui.q.trim().toLowerCase();
    return S.tasks().filter((t) =>
      (ui.project === 'all' || (ui.project === 'none' ? !S.project(t.project_id) : t.project_id === ui.project)) &&
      (!q || t.title.toLowerCase().includes(q) || (t.notes || '').toLowerCase().includes(q)));
  }
  const byDue = (a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999') ||
    (a.due_time || '99').localeCompare(b.due_time || '99') || a.position - b.position;
  const color = (t) => S.project(t.project_id)?.color || NO_PROJECT;

  // ── Pezzi di markup ─────────────────────────────────────────
  function metaHtml(t, { date = true, project = true, time = true } = {}) {
    const late = t.status !== 'done' && t.due_date && t.due_date < M.today();
    const p = S.project(t.project_id);
    const parts = [];
    if (date && t.due_date) parts.push(`<span class="${late ? 'late' : ''}">${esc(relDate(t.due_date))}${t.due_time ? ' ' + esc(t.due_time) : ''}</span>`);
    else if (!date && time && t.due_time) parts.push(`<span>${esc(t.due_time)}</span>`);
    if (project && p) parts.push(`<span><i class="pdot" style="background:${esc(p.color)}"></i>${esc(p.name)}</span>`);
    if (t.repeat && t.repeat !== 'none') parts.push(`<span title="${esc(M.REPEAT_LABEL[t.repeat])}">${ic('repeat')}<span class="sr">${esc(M.REPEAT_LABEL[t.repeat])}</span></span>`);
    if (t.status !== 'done' && t.remind === 'alarm') parts.push(`<span class="al">${ic('alarm')}<span class="sr">Sveglia</span></span>`);
    if (t.status !== 'done' && t.remind === 'notify') parts.push(`<span class="nt">${ic('bell')}<span class="sr">Notifica</span></span>`);
    if (t.notes) parts.push(`<span title="Ha delle note">${ic('notes')}<span class="sr">Note</span></span>`);
    return `<span class="meta">${parts.join('')}</span>`;
  }
  function rowHtml(t, opts) {
    const done = t.status === 'done';
    return `<div class="row ${done ? 'done' : ''}" style="--c:${esc(color(t))}">
      <button class="check" data-toggle="${t.id}" aria-pressed="${done}" aria-label="${done ? 'Segna da fare' : 'Segna come fatto'}: ${esc(t.title)}"><span><svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg></span></button>
      <button class="open" data-open="${t.id}"><span class="ttl">${esc(t.title || 'Senza titolo')}</span>${metaHtml(t, opts)}</button>
    </div>`;
  }

  // ── Viste ───────────────────────────────────────────────────
  function renderList() {
    const all = visible();
    const open = all.filter((t) => t.status !== 'done').sort(byDue);
    const t0 = M.today(), t1 = M.addDays(t0, 1), t7 = M.addDays(t0, 7);
    const groups = [
      ['In ritardo', open.filter((t) => t.due_date && t.due_date < t0), 'late'],
      ['Oggi', open.filter((t) => t.due_date === t0)],
      ['Domani', open.filter((t) => t.due_date === t1)],
      ['Prossimi 7 giorni', open.filter((t) => t.due_date > t1 && t.due_date <= t7)],
      ['Più avanti', open.filter((t) => t.due_date > t7)],
      ['Senza data', open.filter((t) => !t.due_date)],
    ].filter((g) => g[1].length);
    const done = all.filter((t) => t.status === 'done').sort((a, b) => (b.completed_at || 0) - (a.completed_at || 0)).slice(0, 50);
    if (!groups.length && !done.length) return emptyHtml();
    let html = '<div class="list">';
    for (const [label, items, cls] of groups) {
      html += `<section><h2 class="secTitle ${cls || ''}">${label} · ${items.length}</h2><div class="rows">${items.map((t) => rowHtml(t)).join('')}</div></section>`;
    }
    if (!groups.length) html += '<div class="empty"><b>Tutto fatto</b>Niente da fare qui.</div>';
    if (done.length) {
      html += `<section><h2 class="secTitle"><button data-act="toggleDoneList" aria-expanded="${ui.showDone}">Completati · ${done.length} ${ic('chev')}</button></h2>`;
      if (ui.showDone) html += `<div class="rows">${done.map((t) => rowHtml(t)).join('')}</div>`;
      html += '</section>';
    }
    return html + '</div>';
  }

  function emptyHtml() {
    const filtered = ui.q || ui.project !== 'all';
    return `<div class="empty"><b>${filtered ? 'Nessun task trovato' : 'Nessun task'}</b>${filtered ? 'Prova a cambiare ricerca o progetto.' : 'Tocca + per aggiungere il primo.'}</div>`;
  }

  function renderKanban() {
    const all = visible();
    const cols = [
      ['todo', all.filter((t) => t.status === 'todo').sort(byDue)],
      ['doing', all.filter((t) => t.status === 'doing').sort(byDue)],
      ['done', all.filter((t) => t.status === 'done').sort((a, b) => (b.completed_at || 0) - (a.completed_at || 0)).slice(0, 30)],
    ];
    return `<div class="board">${cols.map(([st, items]) => `
      <section class="col" data-drop="status:${st}" aria-label="${STATUS[st]}">
        <div class="colHead"><h2>${STATUS[st]}</h2><span class="count">${items.length}</span></div>
        ${items.map((t) => `<button class="card ${t.status === 'done' ? 'done' : ''}" data-open="${t.id}" data-drag="${t.id}">
          <span class="ttl">${esc(t.title || 'Senza titolo')}</span>
          ${kanbanMeta(t)}
        </button>`).join('')}
        <button class="addCol" data-new-status="${st}">+ Aggiungi</button>
      </section>`).join('')}</div>`;
  }
  function kanbanMeta(t) {
    const p = S.project(t.project_id);
    const late = t.status !== 'done' && t.due_date && t.due_date < M.today();
    let h = '<span class="meta">';
    if (p) h += `<span class="pill"><i class="pdot" style="background:${esc(p.color)}"></i>${esc(p.name)}</span>`;
    if (t.due_date) h += `<span class="${late ? 'late' : ''}">${esc(relDate(t.due_date))}${t.due_time ? ' ' + esc(t.due_time) : ''}</span>`;
    if (t.repeat !== 'none') h += ic('repeat');
    if (t.status !== 'done' && t.remind === 'alarm') h += `<span class="al">${ic('alarm')}<span class="sr">Sveglia</span></span>`;
    if (t.status !== 'done' && t.remind === 'notify') h += `<span class="nt">${ic('bell')}<span class="sr">Notifica</span></span>`;
    return h + '</span>';
  }

  function renderCal() {
    const { y, m } = ui.month;
    const first = new Date(y, m, 1);
    const lead = (first.getDay() + 6) % 7; // lunedì = 0
    const daysIn = new Date(y, m + 1, 0).getDate();
    const cells = Math.ceil((lead + daysIn) / 7) * 7;
    const all = visible();
    const byDay = {};
    for (const t of all) if (t.due_date) (byDay[t.due_date] ||= []).push(t);
    for (const k in byDay) byDay[k].sort((a, b) => (a.status === 'done') - (b.status === 'done') || byDue(a, b));
    const t0 = M.today();
    let days = '';
    for (let i = 0; i < cells; i++) {
      const d = new Date(y, m, 1 - lead + i);
      const s = M.ymd(d);
      const items = byDay[s] || [];
      const out = d.getMonth() !== m;
      const cls = ['day', out && 'out', s === t0 && 'today', s === ui.sel && 'sel'].filter(Boolean).join(' ');
      days += `<button class="${cls}" data-day="${s}" data-drop="date:${s}" aria-label="${cap(longDate(s))}, ${items.length} task" aria-pressed="${s === ui.sel}">
        <span class="n">${d.getDate()}</span>
        <span class="dots">${items.filter((t) => t.status !== 'done').slice(0, 3).map((t) => `<i style="--c:${esc(color(t))}"></i>`).join('')}</span>
        <span class="items">${items.slice(0, 4).map((t) => `<span class="${t.status === 'done' ? 'd' : ''}" style="--c:${esc(color(t))}" data-drag="${t.id}">${t.due_time ? esc(t.due_time) + ' ' : ''}${esc(t.title)}</span>`).join('')}${items.length > 4 ? `<span>+${items.length - 4}</span>` : ''}</span>
      </button>`;
    }
    const dayItems = (byDay[ui.sel] || []).slice().sort((a, b) => (a.due_time || '99').localeCompare(b.due_time || '99'));
    return `<div class="cal">
      <div class="month">
        <div class="monthHead">
          <h2>${MESI[m]} ${y}</h2>
          <button class="todayBtn" data-act="calToday">Oggi</button>
          <button class="iconBtn" data-act="calPrev" aria-label="Mese precedente">${ic('left')}</button>
          <button class="iconBtn" data-act="calNext" aria-label="Mese successivo">${ic('right')}</button>
        </div>
        <div class="wd" aria-hidden="true"><span>L</span><span>M</span><span>M</span><span>G</span><span>V</span><span>S</span><span>D</span></div>
        <div class="days">${days}</div>
      </div>
      <section class="agenda">
        <h2 class="secTitle">${cap(longDate(ui.sel))}${ui.sel === t0 ? ' · oggi' : ''}</h2>
        <div class="rows">
          ${dayItems.length ? dayItems.map((t) => `<div class="row ${t.status === 'done' ? 'done' : ''}" style="--c:${esc(color(t))}">
            <button class="check" data-toggle="${t.id}" aria-pressed="${t.status === 'done'}" aria-label="${t.status === 'done' ? 'Segna da fare' : 'Segna come fatto'}: ${esc(t.title)}"><span><svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg></span></button>
            <button class="open" data-open="${t.id}" data-drag="${t.id}"><span class="time">${esc(t.due_time || '—')}</span><span class="bar2"></span><span class="txt"><span class="ttl">${esc(t.title || 'Senza titolo')}</span>${metaHtml(t, { date: false, time: false })}</span></button>
          </div>`).join('') : '<div class="empty" style="padding:18px">Niente in programma</div>'}
          <button class="addCol" data-new-date="${ui.sel}">+ Aggiungi a questo giorno</button>
        </div>
      </section>
    </div>`;
  }

  // ── Render ──────────────────────────────────────────────────
  function render() {
    $('#today').textContent = cap(longDate(M.today()));
    const p = ui.project === 'all' ? null : ui.project === 'none' ? { name: 'Senza progetto' } : S.project(ui.project);
    if (ui.project !== 'all' && ui.project !== 'none' && !p) { ui.project = 'all'; }
    $('#title').textContent = p ? p.name : 'I miei task';
    for (const b of $$('.views button')) b.setAttribute('aria-pressed', String(b.dataset.view === ui.view));

    const chips = [['all', 'Tutti', null], ...S.projects().map((x) => [x.id, x.name, x.color]), ['none', 'Senza progetto', NO_PROJECT]];
    $('#chips').innerHTML = chips.map(([id, name, c]) => `<button class="chip" data-project="${esc(id)}" aria-pressed="${ui.project === id}">${c ? `<i class="sw" style="background:${esc(c)}"></i>` : ''}${esc(name)}</button>`).join('') +
      '<button class="chip" data-act="projects">Gestisci progetti</button>';

    const main = $('#main');
    const scroll = main.scrollTop;
    main.innerHTML = (ui.view === 'kanban' ? renderKanban() : ui.view === 'cal' ? renderCal() : renderList()) + syncHtml();
    main.scrollTop = scroll;
    $('#settingsDot').hidden = !needsAttention();
  }
  function syncHtml() {
    if (!S.hasServer() || !S.isApp) return '';
    const st = S.status();
    if (st.error) return `<p class="syncState err">Non sincronizzato: ${esc(st.error)}</p>`;
    return st.lastSync ? `<p class="syncState">Sincronizzato alle ${new Date(st.lastSync).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}</p>` : '';
  }
  function needsAttention() {
    if (S.isApp) {
      const st = nativeStatus();
      return st && (!st.notifications || !st.exactAlarms);
    }
    return 'Notification' in window && Notification.permission === 'default';
  }

  // ── Eventi principali ───────────────────────────────────────
  document.addEventListener('click', (e) => {
    if (drag.justDropped) return;
    const t = e.target.closest('[data-toggle],[data-open],[data-view],[data-project],[data-act],[data-day],[data-new-status],[data-new-date]');
    if (!t) return;
    if (t.dataset.toggle) { const r = S.toggleDone(t.dataset.toggle); maybeUndo(r); return; }
    if (t.dataset.open) return openTask(S.task(t.dataset.open));
    if (t.dataset.view) { ui.view = t.dataset.view; localStorage.setItem('raptor.view', ui.view); return render(); }
    if (t.dataset.project) { ui.project = t.dataset.project; localStorage.setItem('raptor.project', ui.project); return render(); }
    if (t.dataset.day) { ui.sel = t.dataset.day; const d = M.parseYmd(ui.sel); ui.month = { y: d.getFullYear(), m: d.getMonth() }; return render(); }
    if (t.dataset.newStatus) return openTask(null, { status: t.dataset.newStatus });
    if (t.dataset.newDate) return openTask(null, { due_date: t.dataset.newDate });
    const a = t.dataset.act;
    if (a === 'toggleDoneList') { ui.showDone = !ui.showDone; render(); }
    if (a === 'calPrev' || a === 'calNext') { const d = new Date(ui.month.y, ui.month.m + (a === 'calNext' ? 1 : -1), 1); ui.month = { y: d.getFullYear(), m: d.getMonth() }; render(); }
    if (a === 'calToday') { const d = new Date(); ui.month = { y: d.getFullYear(), m: d.getMonth() }; ui.sel = M.today(); render(); }
    if (a === 'projects') openProjects();
  });

  function maybeUndo(t) {
    if (!t) return;
    if (t.status === 'done') toast('Fatto', 'Annulla', () => S.saveTask({ id: t.id, status: 'todo' }));
    else if (t.repeat !== 'none' && t.due_date) toast(`Prossima volta: ${relDate(t.due_date)}`);
  }

  $('#fab').addEventListener('click', () => openTask(null, ui.view === 'cal' ? { due_date: ui.sel } : {}));
  $('#btnSearch').addEventListener('click', () => {
    const box = $('#searchBox');
    const on = !box.classList.contains('on');
    box.classList.toggle('on', on);
    $('#btnSearch').setAttribute('aria-expanded', String(on));
    if (on) $('#q').focus(); else { ui.q = ''; $('#q').value = ''; render(); }
  });
  $('#q').addEventListener('input', (e) => { ui.q = e.target.value; render(); });
  $('#btnSettings').addEventListener('click', openSettings);

  // ── Trascinamento (Kanban → stato, calendario → giorno) ─────
  // Con il mouse parte dopo pochi pixel; col dito dopo una pressione lunga,
  // così lo scorrimento della pagina resta normale.
  const drag = { el: null, id: null, ghost: null, active: false, timer: null, x: 0, y: 0, over: null, justDropped: false };
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('[data-drag]');
    if (!el || e.button > 0) return;
    Object.assign(drag, { el, id: el.dataset.drag, x: e.clientX, y: e.clientY, active: false, pointerType: e.pointerType });
    if (e.pointerType !== 'mouse') drag.timer = setTimeout(() => beginDrag(e.clientX, e.clientY), 350);
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag.el) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.active) {
      if (drag.pointerType === 'mouse' && Math.hypot(dx, dy) > 6) beginDrag(e.clientX, e.clientY);
      else if (drag.pointerType !== 'mouse' && Math.hypot(dx, dy) > 10) cancelDrag();
      return;
    }
    moveDrag(e.clientX, e.clientY);
  });
  document.addEventListener('touchmove', (e) => { if (drag.active) e.preventDefault(); }, { passive: false });
  document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-drag]') && e.pointerType !== 'mouse') e.preventDefault(); });
  document.addEventListener('pointerup', (e) => {
    if (!drag.el) return;
    if (drag.active) {
      const target = drag.over;
      const id = drag.id;
      endDrag();
      drag.justDropped = true;
      setTimeout(() => { drag.justDropped = false; }, 80);
      if (target) dropOn(id, target.dataset.drop);
    } else cancelDrag();
  });
  document.addEventListener('pointercancel', () => { if (drag.el) { drag.active ? endDrag() : cancelDrag(); } });

  function beginDrag(x, y) {
    clearTimeout(drag.timer);
    if (!drag.el) return;
    drag.active = true;
    const r = drag.el.getBoundingClientRect();
    const g = drag.el.cloneNode(true);
    g.classList.add('dragGhost');
    g.style.width = Math.min(r.width, 300) + 'px';
    g.style.left = x - 20 + 'px';
    g.style.top = y - 20 + 'px';
    document.body.appendChild(g);
    drag.ghost = g;
    drag.el.classList.add('dragging');
    navigator.vibrate?.(15);
    moveDrag(x, y);
  }
  function moveDrag(x, y) {
    drag.ghost.style.left = x - 20 + 'px';
    drag.ghost.style.top = y - 20 + 'px';
    const under = document.elementFromPoint(x, y)?.closest('[data-drop]') || null;
    if (under !== drag.over) { drag.over?.classList.remove('over'); under?.classList.add('over'); drag.over = under; }
    const main = $('#main');
    const r = main.getBoundingClientRect();
    if (y > r.bottom - 50) main.scrollTop += 12; else if (y < r.top + 40) main.scrollTop -= 12;
  }
  function endDrag() {
    drag.ghost?.remove();
    drag.el?.classList.remove('dragging');
    drag.over?.classList.remove('over');
    Object.assign(drag, { el: null, ghost: null, active: false, over: null });
  }
  function cancelDrag() { clearTimeout(drag.timer); drag.el = null; }
  function dropOn(id, target) {
    const t = S.task(id);
    if (!t || !target) return;
    const [kind, v] = target.split(':');
    if (kind === 'status' && v !== t.status) {
      if (v === 'done') maybeUndo(S.toggleDone(id));
      else S.saveTask({ id, status: v });
    }
    if (kind === 'date' && v !== t.due_date) { S.saveTask({ id, due_date: v }); toast(`Spostato a ${relDate(v)}`); }
  }

  // ── Pannello del task ───────────────────────────────────────
  const sheet = $('#taskSheet');
  const form = $('#taskForm');
  let editing = null;
  let fRemind = 'none', fOffset = 0, fStatus = 'todo';
  // Inserimento a parole: cosa ha riconosciuto, cosa resta testo, cosa è stato cambiato a mano.
  const P = window.RaptorParse;
  let parsed = null, keepText = [], byHand = new Set(), base = {};

  for (const [v, label] of Object.entries(M.REPEAT_LABEL)) $('#fRepeat').insertAdjacentHTML('beforeend', `<option value="${v}">${label}</option>`);

  function setSeg(el, v) { for (const b of $$('button', el)) b.setAttribute('aria-pressed', String(b.dataset.v === v)); }
  function paintRemind() {
    setSeg($('#fRemind'), fRemind);
    const offs = $('#fOffsets');
    offs.hidden = fRemind === 'none';
    const list = M.OFFSETS.some(([v]) => v === fOffset) || !P ? M.OFFSETS : [...M.OFFSETS, [fOffset, P.OFFSET_LABEL(fOffset).replace(/^./, (c) => c.toUpperCase())]].sort((x, y) => x[0] - y[0]);
    offs.innerHTML = list.map(([v, l]) => `<button type="button" class="chip" data-off="${v}" aria-pressed="${v === fOffset}">${l}</button>`).join('');
    const hint = $('#fHint');
    hint.classList.remove('warn');
    hint.hidden = fRemind === 'none';
    if (fRemind === 'none') return;
    let txt;
    if (!$('#fDate').value) txt = 'Senza data il promemoria usa la data di oggi.';
    else if (!$('#fTime').value) txt = `Senza orario il promemoria parte alle ${M.DEFAULT_TIME}.`;
    else txt = '';
    if (S.isApp) {
      txt += fRemind === 'alarm' ? ' Suona a schermo intero come una sveglia, anche con il telefono in silenzioso.' : ' Notifica sul telefono, anche ad app chiusa e senza rete.';
    } else if (fRemind === 'alarm') {
      txt += " Nel browser arriva come notifica insistente; la sveglia a schermo intero suona nell'app Android.";
    } else {
      txt += pushState.subscribed ? ' Notifica push su questo browser e sugli altri dispositivi collegati.' : ' Per riceverla anche a pagina chiusa attiva le notifiche nelle Impostazioni.';
      if (!pushState.subscribed) hint.classList.add('warn');
    }
    hint.textContent = txt.trim();
  }

  function openTask(t, defaults = {}) {
    editing = t;
    const v = t || { title: '', notes: '', due_date: defaults.due_date ?? null, due_time: null, project_id: ['all', 'none'].includes(ui.project) ? null : ui.project, status: defaults.status || 'todo', repeat: 'none', remind: 'none', remind_offset: 0 };
    $('#taskSheetTitle').textContent = t ? 'Modifica task' : 'Nuovo task';
    $('#fTitle').value = v.title;
    $('#fNotes').value = v.notes || '';
    $('#fDate').value = v.due_date || '';
    $('#fTime').value = v.due_time || '';
    $('#fProject').innerHTML = '<option value="">Nessun progetto</option>' + S.projects().map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    $('#fProject').value = v.project_id || '';
    $('#fRepeat').value = v.repeat || 'none';
    fStatus = v.status; setSeg($('#fStatus'), fStatus);
    fRemind = v.remind || 'none'; fOffset = v.remind_offset || 0;
    paintRemind();
    $('#fDelete').hidden = !t;
    parsed = null; keepText = []; byHand = new Set();
    base = { date: $('#fDate').value, time: $('#fTime').value, project: $('#fProject').value, repeat: $('#fRepeat').value, remind: fRemind, offset: fOffset };
    $('#fParsed').hidden = true;
    $('#fParsed').innerHTML = '';
    sheet.showModal();
    if (!t) setTimeout(() => $('#fTitle').focus(), 50);
  }

  // Mentre si scrive un task nuovo: data, ora, #progetto, ripetizione e
  // promemoria escono dal titolo e riempiono i campi (non quelli cambiati a mano).
  function liveParse() {
    if (editing || !P) return;
    const r = P.parse($('#fTitle').value, { projects: S.projects(), ignore: keepText, newProjects: true });
    parsed = r.tokens.length ? r : null;
    const box = $('#fParsed');
    box.hidden = !parsed;
    box.innerHTML = parsed
      ? r.tokens.map((t) => `<button type="button" class="pchip k-${t.kind}" data-keep="${esc(t.text)}" aria-label="${esc(t.label)}: tocca per lasciare «${esc(t.text)}» nel titolo">${esc(t.label)}${ic('close')}</button>`).join('') +
        `<p class="ptitle">Titolo: <b>${esc(r.title)}</b></p>`
      : '';
    const set = (k, el, v) => { if (!byHand.has(k)) el.value = v; };
    set('date', $('#fDate'), r.due_date || base.date);
    set('time', $('#fTime'), r.due_time || base.time);
    set('project', $('#fProject'), r.project_id || base.project);
    set('repeat', $('#fRepeat'), r.repeat !== 'none' ? r.repeat : base.repeat);
    if (!byHand.has('remind')) {
      fRemind = r.remind !== 'none' ? r.remind : base.remind;
      if (!byHand.has('offset')) fOffset = r.remind !== 'none' ? r.remind_offset : base.offset;
    }
    paintRemind();
  }
  $('#fTitle').addEventListener('input', liveParse);
  $('#fParsed').addEventListener('click', (e) => {
    const b = e.target.closest('[data-keep]');
    if (!b) return;
    keepText.push(b.dataset.keep);
    liveParse();
    $('#fTitle').focus();
  });
  for (const [id, k] of [['#fDate', 'date'], ['#fTime', 'time'], ['#fProject', 'project'], ['#fRepeat', 'repeat']]) $(id).addEventListener('change', () => byHand.add(k));
  $('#fRemind').addEventListener('click', (e) => { if (e.target.closest('button')) byHand.add('remind'); });
  $('#fOffsets').addEventListener('click', (e) => { if (e.target.closest('[data-off]')) byHand.add('offset'); });
  $('#quickDates').addEventListener('click', (e) => { if (e.target.closest('[data-quick]')) { byHand.add('date'); byHand.add('time'); } });

  $('#fStatus').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { fStatus = b.dataset.v; setSeg($('#fStatus'), fStatus); } });
  $('#fRemind').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    fRemind = b.dataset.v;
    paintRemind();
    if (fRemind !== 'none' && S.isApp) ensureNativePermissions(fRemind === 'alarm');
  });
  $('#fOffsets').addEventListener('click', (e) => { const b = e.target.closest('[data-off]'); if (b) { fOffset = Number(b.dataset.off); paintRemind(); } });
  $('#fDate').addEventListener('change', paintRemind);
  $('#fTime').addEventListener('change', paintRemind);
  $('#quickDates').addEventListener('click', (e) => {
    const b = e.target.closest('[data-quick]');
    if (!b) return;
    const q = b.dataset.quick;
    $('#fDate').value = q === 'none' ? '' : M.addDays(M.today(), q === 'today' ? 0 : q === 'tomorrow' ? 1 : 7);
    if (q === 'none') $('#fTime').value = '';
    paintRemind();
  });
  for (const b of $$('[data-close]', sheet)) b.addEventListener('click', () => sheet.close());
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  $('#fDelete').addEventListener('click', () => {
    if (!editing) return;
    const id = editing.id;
    S.deleteTask(id);
    sheet.close();
    toast('Task eliminato', 'Annulla', () => { const t = S.task(id); if (t) S.saveTask({ ...t, deleted: 0 }); });
  });
  // «#spesa» senza un progetto con quel nome: lo crea.
  function newProjectFromText() {
    if (editing || !parsed || parsed.project_id || !parsed.project_name || byHand.has('project')) return null;
    const name = parsed.project_name.charAt(0).toUpperCase() + parsed.project_name.slice(1);
    const used = S.projects().map((p) => p.color);
    return S.saveProject({ name, color: SWATCHES.find((c) => !used.includes(c)) || SWATCHES[0] }).id;
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const typed = $('#fTitle').value.trim();
    if (!typed) return $('#fTitle').focus();
    const title = (!editing && parsed && parsed.title) || typed;
    let due = $('#fDate').value || null;
    if (fRemind !== 'none' && !due) due = M.today();
    const fields = {
      title, notes: $('#fNotes').value, due_date: due, due_time: due ? $('#fTime').value || null : null,
      project_id: $('#fProject').value || newProjectFromText(), repeat: $('#fRepeat').value, status: fStatus,
      remind: fRemind, remind_offset: fRemind === 'none' ? 0 : fOffset,
    };
    if (editing) fields.id = editing.id;
    const saved = S.saveTask(fields);
    sheet.close();
    if (saved.remind !== 'none' && saved.remind_at && saved.remind_at < Date.now() && saved.status !== 'done') toast("L'orario del promemoria è già passato");
  });

  // ── Pannello laterale (impostazioni, progetti) ──────────────
  const side = $('#sideSheet');
  side.addEventListener('click', (e) => { if (e.target === side) side.close(); });
  const head = (title) => `<div class="grab"></div><div class="sheetHead"><h2 id="sideSheetTitle">${title}</h2><button type="button" class="iconBtn" data-side-close aria-label="Chiudi">${ic('close')}</button></div>`;
  side.addEventListener('click', (e) => { if (e.target.closest('[data-side-close]')) side.close(); });

  const SWATCHES = ['#2f6f9f', '#5b8c5a', '#b15a3c', '#6b4f9c', '#d98c00', '#c0392b', '#0f766e', '#6b7280'];
  function openProjects() {
    const body = $('#sideBody');
    const draw = () => {
      body.innerHTML = head('Progetti') + `<div class="setList">
        ${S.projects().map((p) => `<div class="projRow">
          <label class="sr" for="pc-${p.id}">Colore di ${esc(p.name)}</label><input type="color" id="pc-${p.id}" value="${esc(p.color)}" data-pcolor="${p.id}">
          <label class="sr" for="pn-${p.id}">Nome</label><input class="inp" id="pn-${p.id}" value="${esc(p.name)}" data-pname="${p.id}" maxlength="120">
          <button class="iconBtn" data-pdel="${p.id}" aria-label="Elimina ${esc(p.name)}">${ic('close')}</button>
        </div>`).join('') || '<p class="hint">Nessun progetto. I progetti raggruppano i task e li colorano nelle viste.</p>'}
        <form class="projRow" id="newProj"><label class="sr" for="np">Nuovo progetto</label><input class="inp" id="np" placeholder="Nuovo progetto" maxlength="120" required><button class="btn primary sm" type="submit">Aggiungi</button></form>
      </div>`;
      $('#newProj', body).addEventListener('submit', (e) => {
        e.preventDefault();
        const name = $('#np', body).value.trim();
        if (!name) return;
        S.saveProject({ name, color: SWATCHES[S.projects().length % SWATCHES.length] });
        draw();
        $('#np', body).focus();
      });
    };
    body.oninput = null;
    body.onchange = (e) => {
      const el = e.target;
      if (el.dataset.pname) S.saveProject({ id: el.dataset.pname, name: el.value.trim() || 'Senza nome' });
      if (el.dataset.pcolor) S.saveProject({ id: el.dataset.pcolor, color: el.value });
    };
    body.onclick = (e) => {
      const b = e.target.closest('[data-pdel]');
      if (!b) return;
      const p = S.project(b.dataset.pdel);
      if (p && confirm(`Eliminare il progetto "${p.name}"? I suoi task restano, senza progetto.`)) { S.deleteProject(p.id); draw(); }
    };
    draw();
    if (!side.open) side.showModal();
  }

  // ── Notifiche web push ──────────────────────────────────────
  const pushState = { supported: !S.isApp && 'serviceWorker' in navigator && 'PushManager' in window, subscribed: false };
  async function refreshPush() {
    if (!pushState.supported) return;
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      pushState.subscribed = !!sub && Notification.permission === 'granted';
    } catch { pushState.subscribed = false; }
  }
  function b64ToBytes(s) {
    const pad = '='.repeat((4 - (s.length % 4)) % 4);
    const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }
  async function enablePush() {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Permesso per le notifiche negato dal browser');
    const reg = await navigator.serviceWorker.ready;
    const { key } = await S.api('/api/push/key');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    await S.api('/api/push/subscribe', { body: { subscription: sub.toJSON(), label: navigator.userAgent.slice(0, 120) } });
    pushState.subscribed = true;
  }
  async function disablePush() {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await S.api('/api/push/unsubscribe', { body: { endpoint: sub.endpoint } }).catch(() => {}); await sub.unsubscribe(); }
    pushState.subscribed = false;
  }

  // ── App Android: permessi ───────────────────────────────────
  function nativeStatus() {
    try { return JSON.parse(S.native?.status?.() || 'null'); } catch { return null; }
  }
  function ensureNativePermissions(alarm) {
    const st = nativeStatus();
    if (!st) return;
    if (!st.notifications) S.native.requestNotifications();
    else if (!st.exactAlarms) toast('Consenti le sveglie e i promemoria esatti', 'Apri', () => S.native.openSettings('exact'));
    else if (alarm && !st.fullScreen) toast('Consenti la sveglia a schermo intero', 'Apri', () => S.native.openSettings('fullscreen'));
  }

  // ── Impostazioni ────────────────────────────────────────────
  async function openSettings() {
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null;
    await refreshPush();
    const theme = localStorage.getItem('raptor.theme') || 'auto';
    let html = head('Impostazioni') + '<div class="setList">';

    // Account / server
    if (S.isApp) {
      const srv = S.server();
      if (srv) {
        const st = S.status();
        html += `<div class="setRow"><div class="txt"><b>Server collegato</b><small>${esc(srv.url)}${srv.user ? ' · ' + esc(srv.user) : ''}</small><small>${st.error ? 'Errore: ' + esc(st.error) : st.lastSync ? 'Ultima sincronizzazione ' + new Date(st.lastSync).toLocaleString('it-IT') : 'Mai sincronizzato'}</small></div>
          <div class="btns"><button class="btn sm" data-s="syncNow">Sincronizza ora</button><button class="btn sm danger" data-s="unlink">Scollega</button></div></div>`;
      } else {
        html += `<div class="setRow"><div class="txt"><b>Server (facoltativo)</b><small>Senza server i task restano solo su questo telefono. Collegalo per averli anche nel browser e sugli altri dispositivi.</small></div></div>
          <form class="setList" id="linkForm">
            <label class="field"><span>Indirizzo del server</span><input class="inp" name="url" type="url" placeholder="https://raptor.azienda.local:8443" required></label>
            <div class="grid2"><label class="field"><span>Utente</span><input class="inp" name="user" autocomplete="username"></label>
            <label class="field"><span>Password</span><input class="inp" name="pass" type="password" autocomplete="current-password"></label></div>
            <label class="field"><span>Oppure codice dell'app (per chi entra con SSO)</span><input class="inp" name="token" placeholder="Dal browser: Impostazioni › Collega l'app Android"></label>
            <p class="hint warn" id="linkErr" hidden></p>
            <button class="btn primary" type="submit">Collega</button>
          </form>`;
      }
    } else if (ui.user) {
      html += `<div class="setRow"><div class="txt"><b>${esc(ui.user.displayName)}</b><small>${esc(ui.user.username)} · ${ui.user.source === 'oidc' ? 'SSO' : 'account locale'}</small></div><button class="btn sm" data-s="logout">Esci</button></div>`;
    }

    // Notifiche
    if (S.isApp) {
      const st = nativeStatus() || {};
      const row = (ok, title, desc, key) => `<div class="setRow"><div class="txt"><b>${title}</b><small>${desc}</small></div>${ok ? '<span class="pill">Attivo</span>' : `<button class="btn sm primary" data-s="perm-${key}">Consenti</button>`}</div>`;
      html += row(st.notifications, 'Notifiche', 'Per i promemoria dei task.', 'notifications');
      html += row(st.exactAlarms, 'Sveglie e promemoria esatti', "Fanno partire il promemoria all'orario preciso.", 'exact');
      html += row(st.fullScreen, 'Sveglia a schermo intero', 'Mostra la sveglia anche a telefono bloccato.', 'fullscreen');
      html += `<div class="setRow"><div class="txt"><b>Prova</b><small>Tra 10 secondi, anche ad app chiusa.</small></div><div class="btns"><button class="btn sm" data-s="testNotify">Notifica</button><button class="btn sm" data-s="testAlarm">Sveglia</button></div></div>`;
    } else if (pushState.supported) {
      html += `<div class="setRow"><div class="txt"><b>Notifiche su questo browser</b><small>${pushState.subscribed ? 'Attive: i promemoria arrivano anche a pagina chiusa.' : Notification.permission === 'denied' ? 'Bloccate nelle impostazioni del browser per questo sito.' : 'Spente: i promemoria arrivano solo a pagina aperta.'}</small></div>
        <div class="btns">${pushState.subscribed ? '<button class="btn sm" data-s="pushTest">Prova</button><button class="btn sm" data-s="pushOff">Disattiva</button>' : '<button class="btn sm primary" data-s="pushOn">Attiva</button>'}</div></div>`;
    } else if (!S.isApp) {
      html += `<div class="setRow"><div class="txt"><b>Notifiche</b><small>Questo browser non supporta le notifiche push, oppure la pagina non è in HTTPS con un certificato valido.</small></div></div>`;
    }

    // Collega l'app (dal browser)
    if (!S.isApp && ui.user) {
      html += `<div class="setRow"><div class="txt"><b>Collega l'app Android</b><small>Nell'app: Impostazioni › Server. Con un account locale bastano utente e password; con SSO crea qui un codice e incollalo nell'app.</small></div><button class="btn sm" data-s="newDevice">Crea codice</button></div><div id="deviceOut"></div><div id="devices"></div>`;
    }

    // Aspetto
    html += `<div class="setRow"><div class="txt"><b>Tema</b></div><div class="seg" role="group" aria-label="Tema" id="themeSeg">
      ${[['auto', 'Automatico'], ['light', 'Chiaro'], ['dark', 'Scuro']].map(([v, l]) => `<button data-theme-v="${v}" aria-pressed="${theme === v}">${l}</button>`).join('')}</div></div>`;
    html += `<div class="setRow"><div class="txt"><b>Progetti</b><small>${S.projects().length} progetti</small></div><button class="btn sm" data-s="projects">Gestisci</button></div>`;

    if (!S.isApp && ui.user?.isAdmin) html += `<div class="setRow"><div class="txt"><b>Utenti</b><small>Amministrazione degli account locali.</small></div><button class="btn sm" data-s="users">Gestisci</button></div>`;
    if (S.isApp && S.native?.canUpdate?.()) html += `<div class="setRow"><div class="txt"><b>Raptor ${esc(S.native.appVersion())}</b><small>Si aggiorna da solo quando esce una versione nuova.</small></div><button class="btn sm" data-s="checkUpdate">Controlla</button></div>`;
    else html += `<div class="setRow"><div class="txt"><small>Raptor ${esc(S.native?.appVersion?.() || '')}</small></div></div>`;
    html += '</div>';
    body.innerHTML = html;
    if (!side.open) side.showModal();

    if (!S.isApp && ui.user) loadDevices();
    const lf = $('#linkForm', body);
    if (lf) lf.addEventListener('submit', (e) => { e.preventDefault(); linkServer(lf); });
    body.onclick = async (e) => {
      const tb = e.target.closest('[data-theme-v]');
      if (tb) { setTheme(tb.dataset.themeV); setSeg2($('#themeSeg', body), tb.dataset.themeV); return; }
      const rd = e.target.closest('[data-revoke]');
      if (rd) { await S.api('/api/devices/' + rd.dataset.revoke, { method: 'DELETE' }); loadDevices(); return; }
      const b = e.target.closest('[data-s]');
      if (!b) return;
      const s = b.dataset.s;
      try {
        if (s === 'logout') { await S.api('/api/logout', { body: {} }); S.resetLocal(); location.href = '/login.html'; }
        if (s === 'syncNow') { await S.sync(); openSettings(); }
        if (s === 'unlink' && confirm('Scollegare il server? I task restano sul telefono.')) { S.setServer(null); openSettings(); }
        if (s === 'pushOn') { await enablePush(); openSettings(); toast('Notifiche attivate'); }
        if (s === 'pushOff') { await disablePush(); openSettings(); }
        if (s === 'pushTest') { const r = await S.api('/api/push/test', { body: {} }); toast(r.sent ? 'Notifica di prova inviata' : 'Nessun browser iscritto'); }
        if (s.startsWith('perm-')) { const k = s.slice(5); k === 'notifications' ? S.native.requestNotifications() : S.native.openSettings(k); }
        if (s === 'checkUpdate') { S.native.checkUpdate(); toast('Controllo gli aggiornamenti…'); }
        if (s === 'testNotify' || s === 'testAlarm') { S.native.test(s === 'testAlarm'); toast('Arriva tra 10 secondi'); }
        if (s === 'newDevice') {
          const r = await S.api('/api/devices', { body: { name: 'Android' } });
          $('#deviceOut', body).innerHTML = `<p class="hint">Indirizzo del server: <b>${esc(location.origin)}</b><br>Codice da incollare nell'app (si vede solo ora):</p><div class="token">${esc(r.token)}</div>`;
          loadDevices();
        }
        if (s === 'projects') openProjects();
        if (s === 'users') openUsers();
      } catch (err) { toast(err.message); }
    };
  }
  function setSeg2(el, v) { for (const b of $$('button', el)) b.setAttribute('aria-pressed', String(b.dataset.themeV === v)); }
  function setTheme(v) {
    localStorage.setItem('raptor.theme', v);
    const t = v === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : v;
    document.documentElement.dataset.theme = t;
    S.native?.setTheme?.(t);
  }

  async function loadDevices() {
    const el = $('#devices');
    if (!el) return;
    try {
      const { devices } = await S.api('/api/devices');
      el.innerHTML = devices.map((d) => `<div class="setRow"><div class="txt"><b>${esc(d.name)}</b><small>Collegato il ${new Date(d.created_at).toLocaleDateString('it-IT')}${d.last_seen ? ' · visto ' + new Date(d.last_seen).toLocaleString('it-IT') : ''}</small></div><button class="btn sm danger" data-revoke="${d.id}">Revoca</button></div>`).join('');
    } catch { el.innerHTML = ''; }
  }

  async function linkServer(f) {
    const err = $('#linkErr', f);
    err.hidden = true;
    const url = f.url.value.trim().replace(/\/+$/, '');
    try {
      if (!/^https?:\/\//.test(url)) throw new Error("L'indirizzo deve iniziare con https://");
      let token = f.token.value.trim();
      let user = null;
      if (!token) {
        const res = await fetch(url + '/api/devices/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: f.user.value.trim(), password: f.pass.value, name: S.native?.deviceName?.() || 'Android' }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || 'Accesso non riuscito');
        token = j.token; user = j.user.username;
      } else {
        const res = await fetch(url + '/api/me', { headers: { Authorization: 'Bearer ' + token } });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || 'Codice non valido');
        user = j.user.username;
      }
      S.setServer({ url, token, user });
      await S.sync();
      toast('Server collegato');
      openSettings();
    } catch (e) {
      err.textContent = e.message === 'Failed to fetch' ? 'Server non raggiungibile (indirizzo, rete o certificato)' : e.message;
      err.hidden = false;
    }
  }

  async function openUsers() {
    const body = $('#sideBody');
    const draw = async () => {
      const { users } = await S.api('/api/admin/users');
      body.innerHTML = head('Utenti') + `<div class="setList">
        ${users.map((u) => `<div class="setRow"><div class="txt"><b>${esc(u.display_name || u.username)}${u.is_admin ? ' · admin' : ''}</b><small>${esc(u.username)} · ${u.source === 'oidc' ? 'SSO' : 'locale'}${u.is_active ? '' : ' · disattivato'}</small></div>
          <div class="btns">${u.source === 'local' ? `<button class="btn sm" data-pw="${u.id}">Password</button>` : ''}${u.id !== ui.user.id ? `<button class="btn sm" data-active="${u.id}" data-on="${u.is_active ? 0 : 1}">${u.is_active ? 'Disattiva' : 'Riattiva'}</button>` : ''}</div></div>`).join('')}
        <form class="setList" id="newUser"><b>Nuovo utente</b>
          <div class="grid2"><label class="field"><span>Utente</span><input class="inp" name="username" required></label><label class="field"><span>Nome</span><input class="inp" name="displayName"></label></div>
          <label class="field"><span>Password (almeno 8 caratteri)</span><input class="inp" name="password" type="password" minlength="8" required autocomplete="new-password"></label>
          <label style="display:flex;gap:8px;align-items:center;min-height:44px"><input type="checkbox" name="isAdmin"> Amministratore</label>
          <button class="btn primary" type="submit">Crea utente</button></form></div>`;
      $('#newUser', body).addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = e.target;
        try { await S.api('/api/admin/users', { body: { username: f.username.value, displayName: f.displayName.value, password: f.password.value, isAdmin: f.isAdmin.checked } }); toast('Utente creato'); draw(); } catch (err) { toast(err.message); }
      });
    };
    body.onclick = async (e) => {
      const pw = e.target.closest('[data-pw]');
      const ac = e.target.closest('[data-active]');
      try {
        if (pw) { const p = prompt('Nuova password (almeno 8 caratteri)'); if (p) { await S.api(`/api/admin/users/${pw.dataset.pw}/password`, { body: { password: p } }); toast('Password cambiata'); } }
        if (ac) { await S.api(`/api/admin/users/${ac.dataset.active}/active`, { body: { active: ac.dataset.on === '1' } }); draw(); }
      } catch (err) { toast(err.message); }
    };
    body.onchange = null;
    await draw();
  }

  // ── Toast ───────────────────────────────────────────────────
  let toastTimer = null;
  function toast(msg, action, fn) {
    document.querySelector('.toast')?.remove();
    const el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action)}</button>` : ''}`;
    if (action) el.querySelector('button').addEventListener('click', () => { el.remove(); fn(); });
    document.body.appendChild(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.remove(), action ? 5000 : 2500);
  }

  // ── Promemoria nel browser a pagina aperta ──────────────────
  // Con le notifiche push attive ci pensa il server (e il service worker
  // avvisa la pagina per la sveglia). Senza, la pagina aperta controlla da
  // sola i promemoria scaduti.
  let lastCheck = Date.now();
  function localReminders() {
    if (S.isApp) return;
    const now = Date.now();
    const due = S.tasks().filter((t) => t.remind !== 'none' && t.status !== 'done' && t.remind_at && t.remind_at > lastCheck && t.remind_at <= now);
    lastCheck = now;
    if (pushState.subscribed) return;
    for (const t of due) {
      if (t.remind === 'alarm') showAlarm(t);
      else if ('Notification' in window && Notification.permission === 'granted') navigator.serviceWorker?.ready.then((r) => r.showNotification(t.title, { body: S.describe(t), tag: 'task-' + t.id, data: { taskId: t.id } }));
      else toast(`Promemoria: ${t.title}`);
    }
  }

  let alarmAudio = null;
  function beep() {
    try {
      const ctx = alarmAudio || (alarmAudio = new (window.AudioContext || window.webkitAudioContext)());
      const t0 = ctx.currentTime;
      for (let i = 0; i < 3; i++) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.0001, t0 + i * 0.3);
        g.gain.exponentialRampToValueAtTime(0.3, t0 + i * 0.3 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.3 + 0.2);
        o.start(t0 + i * 0.3); o.stop(t0 + i * 0.3 + 0.22);
      }
    } catch {}
  }
  function showAlarm(t) {
    if (!t || document.querySelector('.alarmOverlay')) return;
    const el = document.createElement('div');
    el.className = 'alarmOverlay';
    el.setAttribute('role', 'alertdialog');
    el.setAttribute('aria-label', 'Sveglia');
    el.innerHTML = `<div class="t">${new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}</div><h2>${esc(t.title)}</h2><p>${esc(S.describe(t))}</p>
      <div class="btns"><button class="btn primary" data-a="done">Segna come fatto</button><button class="btn" data-a="snooze">Posticipa 10 min</button><button class="btn" data-a="off">Spegni</button></div>`;
    document.body.appendChild(el);
    beep();
    const iv = setInterval(beep, 1500);
    const stop = setTimeout(() => close(), 5 * 60 * 1000);
    function close() { clearInterval(iv); clearTimeout(stop); el.remove(); }
    el.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (!a) return;
      const cur = S.task(t.id);
      if (a === 'done' && cur) S.toggleDone(t.id);
      if (a === 'snooze' && cur) S.snooze(t.id, 10);
      close();
    });
  }
  // Messaggi dal service worker (sveglia arrivata via push, azioni)
  navigator.serviceWorker?.addEventListener('message', (e) => {
    const m = e.data || {};
    if (m.type === 'alarm') { S.sync().then(() => showAlarm(S.task(m.taskId) || { id: m.taskId, title: m.title })); }
    if (m.type === 'sync') S.sync();
  });

  // ── Avvio ───────────────────────────────────────────────────
  async function boot() {
    if (!S.isApp) {
      try {
        const { user } = await S.api('/api/me');
        ui.user = user;
        if (localStorage.getItem('raptor.owner') !== String(user.id)) { S.resetLocal(); localStorage.setItem('raptor.owner', String(user.id)); }
      } catch { return; }
      if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(refreshPush).then(render).catch(() => {});
    }
    S.onChange(render);
    S.start();
    render();
    setInterval(localReminders, 15000);
    // A mezzanotte "oggi" cambia
    setInterval(() => { if ($('#today').textContent !== cap(longDate(M.today()))) render(); }, 60000);
    window.raptorShowAlarm = (id) => showAlarm(S.task(id));
    window.raptorRender = render;
    // Tasto indietro di Android: chiude prima pannelli e ricerca
    window.raptorBack = () => {
      const open = [...document.querySelectorAll('dialog[open]')].pop();
      if (open) { open.close(); return true; }
      if ($('#searchBox').classList.contains('on')) { $('#btnSearch').click(); return true; }
      return false;
    };
    if (S.isApp) setTheme(localStorage.getItem('raptor.theme') || 'auto');
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if ((localStorage.getItem('raptor.theme') || 'auto') === 'auto') setTheme('auto'); });
  }
  boot();
})();
