// Mail in uscita (facoltativa): serve solo per gli inviti. Senza SMTP nel
// file .env l'amministratore copia il link e lo manda come vuole.
const nodemailer = require('nodemailer');

const cfg = () => ({
  host: process.env.SMTP_HOST || '',
  port: Number(process.env.SMTP_PORT || 587),
  secure: process.env.SMTP_TLS === 'true' || Number(process.env.SMTP_PORT) === 465,
  user: process.env.SMTP_USER || '',
  pass: process.env.SMTP_PASS || '',
  from: process.env.SMTP_FROM || process.env.SMTP_USER || '',
  rejectUnauthorized: process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== 'false',
});
const enabled = () => { const c = cfg(); return !!(c.host && c.from); };

let transport = null, key = '';
function transporter() {
  const c = cfg();
  const k = JSON.stringify(c);
  if (!transport || k !== key) {
    transport = nodemailer.createTransport({ host: c.host, port: c.port, secure: c.secure,
      auth: c.user ? { user: c.user, pass: c.pass } : undefined, tls: { rejectUnauthorized: c.rejectUnauthorized } });
    key = k;
  }
  return transport;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
async function sendInvite(to, { url, by, org }) {
  const where = org ? `Raptor di ${org}` : 'Raptor';
  const text = `${by} ti invita su ${where}.\n\nApri questo link per scegliere nome utente e password (vale 7 giorni):\n${url}\n`;
  await transporter().sendMail({
    from: cfg().from, to, subject: `Invito su ${where}`, text,
    html: `<p>${esc(by)} ti invita su <b>${esc(where)}</b>.</p><p><a href="${esc(url)}">Crea il tuo account</a> (il link vale 7 giorni).</p>`,
  });
}

module.exports = { enabled, sendInvite };
