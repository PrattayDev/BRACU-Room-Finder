const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  parseSchedule,
  parseLine,
  parseRoomCode,
  isPhysicalRoom,
  deduplicateSessions,
} = require('../lib/parser');

test('parses previously skipped Summer 2026 edge-case formats', () => {
  const cases = [
    {
      line: '506BUS10217 (PHR)SATURDAY12:30 PM01:50 PMAN1-06C',
      expected: { course: 'BUS102', faculty: null, section: '17 (PHR)', day: 'SATURDAY', room_raw: 'AN1-06C' },
    },
    {
      line: '1277CSE321inSZD15SUNDAY11:00 AM12:20 PM07F-22C',
      expected: { course: 'CSE321in', faculty: 'SZD', section: '15', day: 'SUNDAY', room_raw: '07F-22C' },
    },
    {
      line: '1659CSE420inSZD11MONDAY02:00 PM03:20 PM07D-20C',
      expected: { course: 'CSE420in', faculty: 'SZD', section: '11', day: 'MONDAY', room_raw: '07D-20C' },
    },
    {
      line: '3088ENG102ANMN13-ENHSUNDAY08:00 AM09:20 AM08A-05C',
      expected: { course: 'ENG102', faculty: 'ANMN', section: '13-ENH', day: 'SUNDAY', room_raw: '08A-05C' },
    },
    {
      line: '4561STAT101SHDT,MMF01 (BDM)WEDNESDAY08:00 AM09:20 AM07B-16C',
      expected: { course: 'STAT101', faculty: 'SHDT,MMF', section: '01 (BDM)', day: 'WEDNESDAY', room_raw: '07B-16C' },
    },
    {
      line: '4562STAT101L01 (BDM)SUNDAY11:00 AM12:20 PM11B-20L',
      expected: { course: 'STAT101L', faculty: null, section: '01 (BDM)', day: 'SUNDAY', room_raw: '11B-20L' },
    },
  ];

  for (const { line, expected } of cases) {
    const rec = parseLine(line);
    assert.ok(rec, `Expected line to parse: ${line}`);
    for (const [k, v] of Object.entries(expected)) {
      assert.equal(rec[k], v, `Mismatch on ${k} for ${line}`);
    }
  }
});

test('excludes Online / non-physical rooms and normalizes 5F-08', () => {
  assert.equal(isPhysicalRoom('Online'), false);
  assert.equal(isPhysicalRoom('online'), false);
  assert.equal(isPhysicalRoom('TBA'), false);
  assert.equal(isPhysicalRoom('07A-08C'), true);

  const onlineSchedule = [
    '1 ACT201 SHO 01 SUNDAY 02:00 PM 03:20 PM Online',
    '2 ACT201 SHO 01 TUESDAY 02:00 PM 03:20 PM 07A-08C',
    '4568TESL50801FRIDAY09:30 AM12:30 PM5F-08',
  ].join('\n');

  const { rows, failed, skippedNonPhysical } = parseSchedule(onlineSchedule);
  assert.equal(failed.length, 0);
  assert.equal(skippedNonPhysical, 1);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(r => r.room_raw.toLowerCase() !== 'online'));

  const r5f = parseRoomCode('5F-08');
  assert.equal(r5f.building, '05F');
  assert.equal(r5f.room_no, '08');
  assert.equal(r5f.type, 'Other');
});

test('deduplicates repeated schedule rows', () => {
  const repeated = Array(5).fill('1 ACT201 SHO 01 SUNDAY 02:00 PM 03:20 PM 07A-08C').join('\n');
  const { rows, duplicateCount } = parseSchedule(repeated);
  assert.equal(rows.length, 1);
  assert.equal(duplicateCount, 4);

  const dedup = deduplicateSessions([
    { course: 'ACT201', section: '01', day: 'SUNDAY', start: '02:00PM', end: '03:20PM', room_raw: '07A-08C' },
    { course: 'ACT201', section: '01', day: 'SUNDAY', start: '02:00PM', end: '03:20PM', room_raw: '07A-08C' },
  ]);
  assert.equal(dedup.rows.length, 1);
  assert.equal(dedup.duplicateCount, 1);
});

test('parses entire Summer 2026 debug PDF dump with 0 failed lines', () => {
  const dumpPath = path.join(__dirname, '..', 'local-sync', 'debug-summer-2026-pdftext.txt');
  const raw = fs.readFileSync(dumpPath, 'utf8');
  const { rows, failed } = parseSchedule(raw);
  assert.equal(failed.length, 0);
  assert.ok(rows.length >= 4579);
});
