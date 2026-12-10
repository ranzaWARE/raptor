// Lingua lato server: mail, notifiche push, riepilogo. Stesso dizionario
// dell'interfaccia (public/js/i18n-en.js) più i testi che esistono solo qui.
// Ogni utente ha la sua lingua (users.lang, db.userLang): si passa a t().
const I = require('./public/js/i18n.js');
require('./public/js/i18n-en.js');

I.add('en', {
  '{x} ti ha assegnato un task': '{x} assigned you a task',
  '{x} ti ha citato in «{t}»': '{x} mentioned you in “{t}”',
  '{x} ha commentato «{t}»': '{x} commented on “{t}”',
  'Le notifiche funzionano.': 'Notifications work.',
  // Mail
  'Raptor di {x}': "{x}'s Raptor",
  '{x} ti invita su {w}.\n\nApri questo link per scegliere nome utente e password (vale 7 giorni):\n{u}\n': '{x} invites you to {w}.\n\nOpen this link to pick a username and password (valid for 7 days):\n{u}\n',
  'Invito su {w}': 'Invitation to {w}',
  '{x} ti invita su': '{x} invites you to',
  'Crea il tuo account': 'Create your account', '(il link vale 7 giorni).': '(the link is valid for 7 days).',
  'Apri Raptor': 'Open Raptor', 'Apri Raptor: {u}': 'Open Raptor: {u}',
  "Ricevi questa mail perché l'hai attivata in Raptor › Impostazioni › Notifiche via email.": 'You get this email because you turned it on in Raptor › Settings › Email notifications.',
  "Conferma l'indirizzo per {w}": 'Confirm your address for {w}',
  "Per ricevere le notifiche di {w} a questo indirizzo apri il link (vale 24 ore):\n{u}\n\nSe non l'hai chiesto tu, ignora questa mail.": "To receive {w} notifications at this address open the link (valid for 24 hours):\n{u}\n\nIf you didn't ask for this, ignore this email.",
  'Per ricevere le notifiche di': 'To receive the notifications of', 'a questo indirizzo': 'at this address', 'conferma qui': 'confirm here', '(vale 24 ore).': '(valid for 24 hours).',
  'Se non hai chiesto tu questa mail, ignorala.': "If you didn't ask for this email, ignore it.",
  // Riepilogo del mattino
  'La tua giornata: {n} per oggi': 'Your day: {n} for today', ', {n} in ritardo': ', {n} overdue',
  'In ritardo ({n})': 'Overdue ({n})', 'Oggi ({n})': 'Today ({n})', 'Eventi di oggi ({n})': "Today's events ({n})",
  '{x} — era per il {d}': '{x} — was due {d}',
  'Task da email': 'Task from email',
});

const lang = (l) => (I.LANGS.includes(l) ? l : 'it');
module.exports = {
  t: (key, vars, l) => I.t(key, vars, lang(l)),
  months: (short, l) => I.months(short, lang(l)),
  lang,
};
