// Lingua dell'interfaccia: italiano (predefinito) e inglese.
//
// Il codice resta scritto in italiano: le frasi italiane sono le chiavi del
// dizionario (i18n-en.js). Due strade per tradurre:
//   t('Nuovo task')                     nel codice, dove il testo non finisce
//   t('Creato «{a}» con {n} task', {…}) nella pagina (toast di sistema, notifiche,
//                                       testi costruiti a pezzi)
//   tr(testo)                           un testo già composto: frase esatta o
//                                       modello con segnaposto
// In più la pagina si traduce da sola: ogni testo e attributo (title,
// aria-label, placeholder, alt) che entra nel documento passa da tr().
// Quello che ha scritto l'utente (titoli, nomi) sta dentro translate="no".
//
// Segnaposto nei modelli: {x} resta com'è, {~x} si traduce a sua volta
// («Spostato a {~x}» → «Moved to Tomorrow»). Una traduzione può essere una
// funzione (plurali): (v) => `${v.n} task${v.n == 1 ? '' : 's'}`.
//
// Condiviso da browser, app Android e server (Node).
(function (root, factory) {
  const m = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorI18n = m;
})(typeof self !== 'undefined' ? self : this, function (root) {
  const LANGS = ['it', 'en'];
  const NAMES = { it: 'Italiano', en: 'English' };
  const KEY = 'raptor.lang';
  const dicts = {};

  // Lingua scelta: quella salvata (profilo), altrimenti quella del browser o
  // del telefono; l'inglese solo se viene prima dell'italiano.
  function detect(list) {
    for (const l of list || []) {
      const b = String(l || '').toLowerCase().slice(0, 2);
      if (LANGS.includes(b)) return b;
    }
    return 'it';
  }
  let lang = 'it';
  try {
    const saved = root.localStorage && root.localStorage.getItem(KEY);
    lang = LANGS.includes(saved) ? saved : detect(root.navigator && (root.navigator.languages || [root.navigator.language]));
  } catch { /* Node o storage bloccato */ }

  const ESC = /[.*+?^${}()|[\]\\]/g;
  // Un modello diventa un'espressione: i pezzi fissi esatti, i segnaposto «qualsiasi».
  function compile(key, val) {
    const names = [];
    const src = key.split(/(\{~?\w+\})/).map((p) => {
      const m = /^\{(~?)(\w+)\}$/.exec(p);
      if (!m) return p.replace(ESC, '\\$&');
      names.push({ name: m[2], tr: !!m[1] });
      // {n}, {m}, {k}: solo numeri, così «{n} task» non prende una frase intera.
      // Gli altri non attraversano la fine di una frase («. ») né « · »: i pezzi si traducono uno per uno.
      return /^[nmk]\d?$/.test(m[2]) ? '(\\d+)' : '((?:(?![.!?]\\s|\\s[·→]\\s)[\\s\\S])+?)';
    }).join('');
    return { re: new RegExp(`^${src}$`), names, val, fixed: key.replace(/\{~?\w+\}/g, '').length };
  }
  function add(l, entries) {
    const d = dicts[l] || (dicts[l] = { exact: new Map(), pats: [], byKey: new Map() });
    for (const [k, v] of Object.entries(entries)) {
      if (/\{~?\w+\}/.test(k)) { const p = compile(k, v); d.pats.push(p); d.byKey.set(k.replace(/\{~/g, '{'), p); }
      else d.exact.set(k, v);
    }
    // Prima i modelli con più testo fisso: «Spostato a oggi: {n}» prima di «Spostato a {x}».
    d.pats.sort((a, b) => b.fixed - a.fixed);
  }

  const fill = (s, v) => String(s).replace(/\{~?(\w+)\}/g, (x, k) => (v && v[k] !== undefined && v[k] !== null ? v[k] : x));
  const out = (val, v) => (typeof val === 'function' ? val(v || {}) : fill(val, v));

  // Chiave nota (esatta o modello) con valori separati.
  function t(key, vars, l = lang) {
    if (l !== 'it') {
      const d = dicts[l];
      if (d) {
        if (d.exact.has(key)) return out(d.exact.get(key), vars);
        const p = d.byKey.get(key.replace(/\{~/g, '{'));
        if (p) return out(p.val, trVars(p, vars, l));
      }
    }
    return fill(key, vars);
  }
  function trVars(p, vars, l) {
    if (!vars) return vars;
    const v = { ...vars };
    for (const n of p.names) if (n.tr && typeof v[n.name] === 'string') v[n.name] = tr(v[n.name], l);
    return v;
  }

  // Un testo già composto: frase esatta, poi i modelli. Niente di noto: resta com'è.
  const cache = new Map();
  function tr(text, l = lang) {
    if (l === 'it' || text == null) return text;
    const s = String(text);
    const d = dicts[l];
    if (!d || !/[A-Za-zÀ-ÿ]/.test(s)) return s;
    const trimmed = s.trim();
    if (trimmed !== s) {
      const r = tr(trimmed, l);
      return r === trimmed ? s : s.slice(0, s.indexOf(trimmed)) + r + s.slice(s.indexOf(trimmed) + trimmed.length);
    }
    if (d.exact.has(s)) return out(d.exact.get(s));
    const ck = l + '\u0000' + s;
    if (cache.has(ck)) return cache.get(ck);
    let res = s;
    for (const p of d.pats) {
      const m = p.re.exec(s);
      if (!m) continue;
      const v = {};
      p.names.forEach((n, i) => { v[n.name] = n.tr ? tr(m[i + 1], l) : m[i + 1]; });
      res = out(p.val, v);
      break;
    }
    // Pezzi uniti da « · » o « → »: si traducono uno per uno.
    if (res === s && /\s[·→]\s/.test(s)) res = s.split(/(\s[·→]\s)/).map((x, i) => (i % 2 ? x : tr(x, l))).join('');
    // Frasi accostate («Senza data …. Notifica …»): una per una.
    if (res === s && /[.!?]\s+\S/.test(s)) res = s.split(/(?<=[.!?])(\s+)/).map((x, i) => (i % 2 ? x : tr(x, l))).join('');
    if (cache.size > 5000) cache.clear();
    cache.set(ck, res);
    return res;
  }

  // ── Date ──────────────────────────────────────────────────
  const MONTHS = {
    it: ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'],
    en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  };
  const DAYS = {
    it: ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'],
    en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  };
  const months = (short, l = lang) => MONTHS[l].map((m) => (short ? m.slice(0, 3) : m));
  const days = (short, l = lang) => DAYS[l].map((d) => (short ? d.slice(0, 3) : d));
  // Locale per Intl e toLocale*: l'inglese segue il browser (en-US, en-GB…).
  function locale(l = lang) {
    if (l === 'it') return 'it-IT';
    try { const n = root.navigator && root.navigator.language; if (/^en-/i.test(n || '')) return n; } catch {}
    return 'en-GB';
  }

  // ── La pagina ─────────────────────────────────────────────
  const ATTRS = ['title', 'aria-label', 'placeholder', 'alt', 'data-tip'];
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE']);
  const written = new WeakMap();
  const skip = (el) => !el || SKIP.has(el.nodeName) || (el.closest && !!el.closest('[translate="no"],[contenteditable="true"]'));
  function textNode(n) {
    const v = n.nodeValue;
    if (!v || written.get(n) === v || !/[A-Za-zÀ-ÿ]/.test(v)) return;
    if (skip(n.parentElement)) return;
    const r = tr(v);
    written.set(n, r);
    if (r !== v) n.nodeValue = r;
  }
  function element(el) {
    // Le textarea: il testo no (è dell'utente), il placeholder sì.
    if (el.closest && el.closest('[translate="no"],[contenteditable="true"]')) return;
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (!v) continue;
      const r = tr(v);
      if (r !== v) el.setAttribute(a, r);
    }
    if (el.nodeName === 'INPUT' && /^(button|submit)$/i.test(el.type) && el.value) { const r = tr(el.value); if (r !== el.value) el.value = r; }
  }
  function translate(node) {
    if (lang === 'it' || !node) return;
    if (node.nodeType === 3) return textNode(node);
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
    if (node.nodeType === 1) { element(node); if (skip(node)) return; }
    const w = node.ownerDocument ? node.ownerDocument.createTreeWalker(node, 5, { acceptNode: (x) => {
      if (x.nodeType !== 1) return 1;
      if (x.getAttribute('translate') === 'no' || x.getAttribute('contenteditable') === 'true') return 2;
      if (SKIP.has(x.nodeName)) { element(x); return 2; }
      return 1;
    } }) : null;
    if (!w) return;
    let x;
    while ((x = w.nextNode())) { if (x.nodeType === 3) textNode(x); else element(x); }
  }
  let observer = null;
  function watch(doc) {
    if (lang === 'it' || observer || !doc || typeof MutationObserver === 'undefined') return;
    doc.documentElement.lang = lang;
    translate(doc.body || doc.documentElement);
    if (doc.title) doc.title = tr(doc.title);
    observer = new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'childList') m.addedNodes.forEach(translate);
        else if (m.type === 'characterData') textNode(m.target);
        else if (m.type === 'attributes') element(m.target);
      }
    });
    observer.observe(doc.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    // Le finestre del browser (alert, confirm, prompt) non passano dalla pagina.
    for (const f of ['alert', 'confirm', 'prompt']) {
      const orig = root[f];
      if (typeof orig === 'function') root[f] = function (msg, ...rest) { return orig.call(root, tr(msg), ...rest); };
    }
  }

  function setLang(l, persist = true) {
    if (!LANGS.includes(l)) return false;
    const changed = l !== lang;
    lang = l;
    try { if (persist && root.localStorage) root.localStorage.setItem(KEY, l); } catch {}
    return changed;
  }

  const api = {
    LANGS, NAMES, add, t, tr, months, days, locale, detect, setLang, translate, watch,
    get lang() { return lang; },
  };
  return api;
});
