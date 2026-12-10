// Inserimento rapido in inglese: stesse uscite delle frasi italiane.
// Riferimento: sabato 5 dicembre 2026, ore 22:00.
const { test } = require('node:test');
const assert = require('node:assert');
const { parse, OFFSET_LABEL } = require('../public/js/parse.js');

const now = new Date(2026, 11, 5, 22, 0);
const projects = [{ id: 'W', name: 'Work' }, { id: 'H', name: 'Home' }];
const p = (text, extra = {}) => parse(text, { now, projects, newProjects: true, lang: 'en', ...extra });

function check(text, want, extra) {
  const r = p(text, extra);
  for (const [k, v] of Object.entries(want)) assert.deepStrictEqual(r[k], v, `“${text}”: ${k} = ${JSON.stringify(r[k])}, expected ${JSON.stringify(v)}`);
  return r;
}

test('days and times', () => {
  check('tomorrow at 9 call Mario', { title: 'Call Mario', due_date: '2026-12-06', due_time: '09:00' });
  check('call Mario tomorrow at 9am', { title: 'Call Mario', due_date: '2026-12-06', due_time: '09:00' });
  check('gym tomorrow at 7pm', { title: 'Gym', due_date: '2026-12-06', due_time: '19:00' });
  check('dinner at 8:30 pm', { title: 'Dinner', due_date: '2026-12-06', due_time: '20:30' });
  check('lunch at noon tomorrow', { title: 'Lunch', due_date: '2026-12-06', due_time: '12:00' });
  check('the day after tomorrow at 18 gym', { title: 'Gym', due_date: '2026-12-07', due_time: '18:00' });
  check('report today', { title: 'Report', due_date: '2026-12-05' });
  check('buy milk tonight', { title: 'Buy milk', due_date: '2026-12-05', due_time: '19:00' });
  check('tomorrow morning bank', { title: 'Bank', due_date: '2026-12-06', due_time: '09:00' });
  check('meeting at 12am', { due_time: '00:00' });
  check('7pm yoga', { title: 'Yoga', due_time: '19:00' });
});

test('weekdays and dates', () => {
  check('friday at 10 meeting', { title: 'Meeting', due_date: '2026-12-11', due_time: '10:00' });
  check('next monday dentist', { title: 'Dentist', due_date: '2026-12-07' });
  check('next friday demo', { title: 'Demo', due_date: '2026-12-11' });
  check('dentist on Dec 18', { title: 'Dentist', due_date: '2026-12-18' });
  check('renew licenses on 15 January 2027', { title: 'Renew licenses', due_date: '2027-01-15' });
  check('renew licenses January 15th', { title: 'Renew licenses', due_date: '2027-01-15' });
  check('invoice on the 20th', { title: 'Invoice', due_date: '2026-12-20' });
  check('pay rent the first of next month', { title: 'Pay rent', due_date: '2027-01-01' });
  check('call in 2 hours', { title: 'Call', due_date: '2026-12-06', due_time: '00:00' });
  check('check in 3 days', { title: 'Check', due_date: '2026-12-08' });
  check('review next week', { title: 'Review', due_date: '2026-12-07' });
  check('clean garage this weekend', { title: 'Clean garage', due_date: '2026-12-05' });
  check('report by end of month', { title: 'Report', due_date: '2026-12-31' });
  check('gifts christmas eve', { title: 'Gifts', due_date: '2026-12-24' });
  check('call 12/20', { due_date: '2026-12-20' });
  check('call 3/1', { due_date: '2027-01-03' });
  check('call 1/3', { due_date: '2027-01-03' }, { mdy: true });
  check('deploy 2027-02-01', { due_date: '2027-02-01' });
});

test('repeats', () => {
  check('every monday standup', { title: 'Standup', repeat: 'weekly', due_date: '2026-12-07' });
  check('water plants every day', { title: 'Water plants', repeat: 'daily' });
  check('backup every 2 weeks', { title: 'Backup', repeat: 'every:2:week' });
  check('payroll monthly', { title: 'Payroll', repeat: 'monthly' });
  check('standup weekdays at 9', { title: 'Standup', repeat: 'weekdays', due_time: '09:00' });
  check('vitamins every morning', { title: 'Vitamins', repeat: 'daily', due_time: '09:00' });
  check('mow the lawn every other week', { repeat: 'every:2:week' });
});

test('reminders and alarms', () => {
  check('remind me at 7 to call mum', { title: 'Call mum', due_time: '07:00', remind: 'notify' });
  check('remind me to take pills', { title: 'Take pills', remind: 'notify', due_date: '2026-12-05' });
  check('dentist tomorrow at 10 remind me 30 min before', { title: 'Dentist', due_time: '10:00', remind: 'notify', remind_offset: 30 });
  check('flight tomorrow at 6 wake me up 1 hour before', { title: 'Flight', remind: 'alarm', remind_offset: 60 });
  check('meeting tomorrow at 9 with an alarm', { title: 'Meeting', remind: 'alarm' });
  check('remind me at 7', { title: 'Reminder', remind: 'notify', due_time: '07:00' });
  check('wake me up at 6', { title: 'Alarm', remind: 'alarm', due_time: '06:00' });
});

test('priority, project, people, places', () => {
  check('fix server p1 #work', { title: 'Fix server', priority: 1, project_id: 'W' });
  check('urgent call the bank', { title: 'Call the bank', priority: 1 });
  check('taxes high priority', { title: 'Taxes', priority: 1 });
  const r = check('buy bread when I get home', { title: 'Buy bread' });
  assert.deepStrictEqual(r.place, { name: 'Home', on: 'arrive' });
  assert.strictEqual(check('return keys when I leave the office', { title: 'Return keys' }).place.on, 'leave');
});

test('labels in English', () => {
  const r = p('tomorrow at 9 call Mario every week #newproj remind me 10 min before');
  const labels = Object.fromEntries(r.tokens.map((t) => [t.kind, t.label]));
  assert.strictEqual(labels.date, 'Tomorrow');
  assert.strictEqual(labels.repeat, 'Every week');
  assert.strictEqual(labels.remind, 'Notification 10 min before');
  assert.strictEqual(labels.project, 'New project “Newproj”');
  assert.strictEqual(OFFSET_LABEL(60, 'en'), '1 hour before');
  assert.strictEqual(OFFSET_LABEL(60, 'it'), '1 ora prima');
});

test('Italian rules stay off in English, and vice versa', () => {
  check('domani alle 9', { due_date: null, due_time: null });
  const it = parse('tomorrow at 9 call Mario', { now, projects, lang: 'it' });
  assert.strictEqual(it.due_date, null);
});
