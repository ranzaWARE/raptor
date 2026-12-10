// Mail in uscita (facoltativa): serve solo per gli inviti. Senza SMTP nel
// file .env l'amministratore copia il link e lo manda come vuole.
const nodemailer = require('nodemailer');
const { t } = require('./i18n');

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
// lang: la lingua di chi riceve (per l'invito quella di chi invita).
async function sendInvite(to, { url, by, org, lang }) {
  const where = org ? t('Raptor di {x}', { x: org }, lang) : 'Raptor';
  const text = t('{x} ti invita su {w}.\n\nApri questo link per scegliere nome utente e password (vale 7 giorni):\n{u}\n', { x: by, w: where, u: url }, lang);
  await transporter().sendMail({
    from: cfg().from, to, subject: t('Invito su {w}', { w: where }, lang), text,
    html: `<p>${esc(t('{x} ti invita su', { x: by }, lang))} <b>${esc(where)}</b>.</p><p><a href="${esc(url)}">${esc(t('Crea il tuo account', null, lang))}</a> ${esc(t('(il link vale 7 giorni).', null, lang))}</p>`,
  });
}

// Notifica (task assegnato, commento, promemoria): testo semplice e un link all'app.
async function sendNotice(to, { subject, text, url, org, lang }) {
  const where = org ? `Raptor · ${org}` : 'Raptor';
  const why = t("Ricevi questa mail perché l'hai attivata in Raptor › Impostazioni › Notifiche via email.", null, lang);
  await transporter().sendMail({
    from: cfg().from, to, subject: `${subject} · ${where}`,
    text: `${text}\n\n${url ? t('Apri Raptor: {u}', { u: url }, lang) + '\n\n' : ''}${why}\n`,
    html: `<p>${esc(text).replace(/\n/g, '<br>')}</p>${url ? `<p><a href="${esc(url)}">${esc(t('Apri Raptor', null, lang))}</a></p>` : ''}<p style="color:#777;font-size:12px">${esc(why)}</p>`,
  });
}
async function sendVerify(to, { url, org, lang }) {
  const where = org ? t('Raptor di {x}', { x: org }, lang) : 'Raptor';
  await transporter().sendMail({
    from: cfg().from, to, subject: t("Conferma l'indirizzo per {w}", { w: where }, lang),
    text: t("Per ricevere le notifiche di {w} a questo indirizzo apri il link (vale 24 ore):\n{u}\n\nSe non l'hai chiesto tu, ignora questa mail.", { w: where, u: url }, lang),
    html: `<p>${esc(t('Per ricevere le notifiche di', null, lang))} <b>${esc(where)}</b> ${esc(t('a questo indirizzo', null, lang))} <a href="${esc(url)}">${esc(t('conferma qui', null, lang))}</a> ${esc(t('(vale 24 ore).', null, lang))}</p><p>${esc(t('Se non hai chiesto tu questa mail, ignorala.', null, lang))}</p>`,
  });
}

module.exports = { enabled, sendInvite, sendNotice, sendVerify };
