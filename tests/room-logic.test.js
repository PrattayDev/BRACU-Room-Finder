const test = require('node:test');
const assert = require('node:assert/strict');
const {
  roomStatus,
  sortSessions,
  formatLocation,
  getSpecialDateNotice,
  parseClock,
  formatMin,
} = require('../public/js/room-logic');

const SAMPLE_ROOM = {
  id: '07A-08C',
  building: '07A',
  type: 'Classroom',
  sessions: [
    { course: 'CSE220', section: '01', faculty: 'MAHR', day: 'TUESDAY', start: '03:30PM', end: '04:50PM' },
    { course: 'ACT201', section: '01', faculty: 'SHO', day: 'SUNDAY', start: '02:00PM', end: '03:20PM' },
    { course: 'CSE110', section: '02', faculty: 'MSI', day: 'SUNDAY', start: '09:30AM', end: '10:50AM' },
  ],
};

test('parseClock and formatMin handle AM/PM and noon/midnight', () => {
  assert.equal(parseClock('12:00AM'), 0);
  assert.equal(parseClock('12:00PM'), 720);
  assert.equal(parseClock('02:00PM'), 840);
  assert.equal(formatMin(840), '2:00 PM');
  assert.equal(formatMin(0), '12:00 AM');
});

test('roomStatus detects occupied, soon, and available states', () => {
  // Sunday 2:30 PM -> occupied by ACT201
  const occ = roomStatus(SAMPLE_ROOM, { day: 'SUNDAY', minutes: 14 * 60 + 30, nowMs: 1000 });
  assert.equal(occ.status, 'occ');
  assert.equal(occ.session.course, 'ACT201');
  assert.equal(occ.until, '3:20 PM');

  // Sunday 1:45 PM -> reserved soon (15 min before ACT201)
  const soon = roomStatus(SAMPLE_ROOM, { day: 'SUNDAY', minutes: 13 * 60 + 45, nowMs: 1000 });
  assert.equal(soon.status, 'soon');
  assert.equal(soon.inMin, 15);
  assert.equal(soon.session.course, 'ACT201');

  // Sunday 11:30 AM -> available, next is ACT201 today
  const avail = roomStatus(SAMPLE_ROOM, { day: 'SUNDAY', minutes: 11 * 60 + 30, nowMs: 1000 });
  assert.equal(avail.status, 'avail');
  assert.equal(avail.next.course, 'ACT201');

  // Wednesday 10:00 AM -> wraps around to Sunday 9:30 AM CSE110
  const wrap = roomStatus(SAMPLE_ROOM, { day: 'WEDNESDAY', minutes: 10 * 60, nowMs: 1000 });
  assert.equal(wrap.status, 'avail');
  assert.equal(wrap.next.day, 'SUNDAY');
  assert.equal(wrap.next.course, 'CSE110');
});

test('roomStatus applies active confirmed student reports and expires them after 1 hour', () => {
  const baseMs = Date.parse('2026-12-23T08:00:00.000Z');
  const activeExpires = new Date(baseMs + 40 * 60 * 1000).toISOString();
  const expiredAt = new Date(baseMs - 5 * 60 * 1000).toISOString();

  // Scheduled class is active, but students confirmed room is actually empty
  const roomEmptyOverride = {
    ...SAMPLE_ROOM,
    confirmedReport: { type: 'empty', uniqueReporters: 3, confirmedAt: new Date(baseMs).toISOString(), expiresAt: activeExpires },
  };
  const stEmpty = roomStatus(roomEmptyOverride, { day: 'SUNDAY', minutes: 14 * 60 + 30, nowMs: baseMs });
  assert.equal(stEmpty.status, 'avail');
  assert.ok(stEmpty.overrideNote.includes('Reported empty'));

  // Room is scheduled free, but students confirmed it is locked
  const roomLocked = {
    ...SAMPLE_ROOM,
    confirmedReport: { type: 'locked', uniqueReporters: 4, confirmedAt: new Date(baseMs).toISOString(), expiresAt: activeExpires },
  };
  const stLocked = roomStatus(roomLocked, { day: 'MONDAY', minutes: 10 * 60, nowMs: baseMs });
  assert.equal(stLocked.status, 'occ');
  assert.ok(stLocked.overrideNote.includes('Reported locked'));

  // Expired report is ignored and falls back to schedule
  const roomExpired = {
    ...SAMPLE_ROOM,
    confirmedReport: { type: 'locked', uniqueReporters: 3, confirmedAt: new Date(baseMs - 65 * 60 * 1000).toISOString(), expiresAt: expiredAt },
  };
  const stExpired = roomStatus(roomExpired, { day: 'MONDAY', minutes: 10 * 60, nowMs: baseMs });
  assert.equal(stExpired.status, 'avail');
  assert.equal(stExpired.override, undefined);
});

test('sortSessions sorts all sessions by day of week then start time', () => {
  const sorted = sortSessions(SAMPLE_ROOM.sessions);
  assert.equal(sorted.length, 3);
  assert.deepEqual(
    sorted.map(s => `${s.day} ${s.start}`),
    ['SUNDAY 09:30AM', 'SUNDAY 02:00PM', 'TUESDAY 03:30PM'],
  );
});

test('formatLocation handles floor+zone, 5F, and Facilities Tower', () => {
  assert.equal(formatLocation('07A').short, 'Floor 7 · Zone A');
  assert.equal(formatLocation('05F').short, 'Floor 5 · Zone F');
  assert.equal(formatLocation('5F').short, 'Floor 5 · Zone F');
  assert.equal(formatLocation('FT11').short, 'Facilities Tower · Floor 11');
  assert.equal(formatLocation('AN1').short, 'Block AN1');
});

test('getSpecialDateNotice flags holidays and semester breaks', () => {
  const victory = getSpecialDateNotice('2026-12-16');
  assert.ok(victory);
  assert.equal(victory.kind, 'holiday');
  assert.match(victory.label, /Victory Day/);

  const winterBreak = getSpecialDateNotice('2026-12-23');
  assert.ok(winterBreak);
  assert.equal(winterBreak.kind, 'break');

  const normalDay = getSpecialDateNotice('2026-10-12');
  assert.equal(normalDay, null);
});
