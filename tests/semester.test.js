const test = require('node:test');
const assert = require('node:assert/strict');
const {
  heuristicSemester,
  nextSemester,
  previousSemester,
  pickSemesterForDate,
  formatSemesterLabel,
} = require('../lib/semester');

test('heuristicSemester and next/previous helpers wrap years properly', () => {
  const jan1 = new Date('2027-01-01T06:00:00Z');
  assert.equal(heuristicSemester(jan1).code, 'spring-2027');
  assert.equal(previousSemester({ name: 'spring', year: 2027 }).code, 'fall-2026');
  assert.equal(nextSemester({ name: 'fall', year: 2026 }).code, 'spring-2027');
  assert.equal(formatSemesterLabel('fall-2026'), 'Fall 2026');
  assert.equal(formatSemesterLabel('spring-2027'), 'Spring 2027');
});

test('pickSemesterForDate stays on Fall 2026 on Jan 1 when Spring 2027 starts later', () => {
  const jan1 = new Date('2027-01-01T06:00:00Z');
  const realDates = { 'spring-2027': '2027-01-18T00:00:00.000Z' };
  const res = pickSemesterForDate(jan1, realDates);
  assert.equal(res.current.code, 'fall-2026');
  assert.equal(res.next.code, 'spring-2027');
  assert.equal(res.source, 'academic-dates-page');
});

test('pickSemesterForDate switches to Spring 2027 once classes begin', () => {
  const jan20 = new Date('2027-01-20T06:00:00Z');
  const realDates = { 'spring-2027': '2027-01-18T00:00:00.000Z' };
  const res = pickSemesterForDate(jan20, realDates);
  assert.equal(res.current.code, 'spring-2027');
  assert.equal(res.next.code, 'summer-2027');
});

test('pickSemesterForDate falls back to month heuristic when realDates is null', () => {
  const dec23 = new Date('2026-12-23T06:00:00Z');
  const res = pickSemesterForDate(dec23, null);
  assert.equal(res.current.code, 'fall-2026');
  assert.equal(res.next.code, 'spring-2027');
  assert.equal(res.source, 'month-heuristic');
});
