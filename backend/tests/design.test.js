// Regole del design system (Auror) che si possono controllare nel CSS.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, '..', 'public');
const files = [...fs.readdirSync(path.join(pub, 'css')).map((f) => path.join(pub, 'css', f)), ...fs.readdirSync(pub).filter((f) => f.endsWith('.html')).map((f) => path.join(pub, f)), path.join(pub, 'js', 'app.js')];
// Eccezioni motivate: non sono strisce su un riquadro.
const ALLOWED = [
  /^\.gNow\{/, // Gantt: la linea verticale di «adesso» attraversa il grafico, non borda una card
];

test('REGOLA AUROR: niente strisce colorate sul bordo di card, righe e avvisi', () => {
  const bad = [];
  for (const f of files) {
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const l = line.trim();
      if (ALLOWED.some((re) => re.test(l))) return;
      // Bordo laterale spesso 2 px o più, o colorato con un colore che non è un bordo neutro.
      const side = /border-(left|right|inline-start|inline-end)\s*:\s*([0-9.]+)px\s+\w+\s+([^;}"]+)/g;
      for (const m of l.matchAll(side)) if (Number(m[2]) >= 2 || !/var\(--border/.test(m[3])) bad.push(`${path.basename(f)}:${i + 1} ${m[0]}`);
      for (const m of l.matchAll(/border-(left|right|inline-start|inline-end)-(color|width)\s*:\s*[^;}"]+/g)) bad.push(`${path.basename(f)}:${i + 1} ${m[0]}`);
      // Striscia fatta con un'ombra interna: inset Npx 0 …
      for (const m of l.matchAll(/inset\s+-?([2-9]|\d{2,})px\s+0(px)?\s+0/g)) bad.push(`${path.basename(f)}:${i + 1} ${m[0]}`);
    });
  }
  assert.deepEqual(bad, [], 'strisce colorate sul bordo: usa il quadratino (.pdot) o un badge');
});
