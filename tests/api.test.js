const test = require('node:test');
const assert = require('node:assert/strict');

const syncHandler = require('../api/sync');
const adminAuthHandler = require('../api/admin-auth');
const adminReportsHandler = require('../api/admin-reports');
const roomsHandler = require('../api/rooms');

function makeRes() {
  return {
    statusCode: null,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
  };
}

test('/api/sync refuses all requests when CRON_SECRET is missing (503) or wrong (401)', async () => {
  const prev = process.env.CRON_SECRET;
  try {
    delete process.env.CRON_SECRET;
    const res1 = makeRes();
    await syncHandler({ method: 'GET', headers: {} }, res1);
    assert.equal(res1.statusCode, 503);

    process.env.CRON_SECRET = 'super-secret-value';
    const res2 = makeRes();
    await syncHandler({ method: 'GET', headers: { authorization: 'Bearer wrong' } }, res2);
    assert.equal(res2.statusCode, 401);
  } finally {
    if (prev === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prev;
  }
});

test('/api/admin-auth validates passcode on server', async () => {
  const prev = process.env.ADMIN_PASSCODE;
  try {
    delete process.env.ADMIN_PASSCODE;
    const resUnset = makeRes();
    await adminAuthHandler({ method: 'POST', body: { passcode: 'anything' } }, resUnset);
    assert.equal(resUnset.statusCode, 503);

    process.env.ADMIN_PASSCODE = 'bracu-admin-2026';
    const resWrong = makeRes();
    await adminAuthHandler({ method: 'POST', body: { passcode: 'nope' } }, resWrong);
    assert.equal(resWrong.statusCode, 401);
    assert.equal(resWrong.body.ok, false);

    const resOk = makeRes();
    await adminAuthHandler({ method: 'POST', body: { passcode: 'bracu-admin-2026' } }, resOk);
    assert.equal(resOk.statusCode, 200);
    assert.equal(resOk.body.ok, true);
  } finally {
    if (prev === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = prev;
  }
});

test('/api/admin-reports enforces passcode and groups reports properly', async () => {
  const prev = process.env.ADMIN_PASSCODE;
  try {
    process.env.ADMIN_PASSCODE = 'bracu-admin-2026';
    const resUnauth = makeRes();
    await adminReportsHandler({ method: 'GET', headers: { 'x-admin-passcode': 'bad' }, query: {} }, resUnauth);
    assert.equal(resUnauth.statusCode, 401);

    const grouped = adminReportsHandler.groupAdminReports([
      { semester_code: 'fall-2026', room_raw: '07A-08C', report_type: 'locked', reporter_token: 'u1', created_at: '2026-12-23T08:00:00Z' },
      { semester_code: 'fall-2026', room_raw: '07A-08C', report_type: 'locked', reporter_token: 'u2', created_at: '2026-12-23T08:05:00Z' },
      { semester_code: 'fall-2026', room_raw: '07A-08C', report_type: 'locked', reporter_token: 'u3', created_at: '2026-12-23T08:10:00Z' },
      { semester_code: 'fall-2026', room_raw: '07A-08C', report_type: 'locked', reporter_token: 'u3', created_at: '2026-12-23T08:11:00Z' },
    ]);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].uniqueReporters, 3);
    assert.equal(grouped[0].confirmed, true);
  } finally {
    if (prev === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = prev;
  }
});

test('/api/rooms aggregateRoomReports confirms at 3 unique reporters and sets 60-min expiry', () => {
  const map = roomsHandler.aggregateRoomReports([
    { room_raw: '07A-08C', report_type: 'empty', reporter_token: 'a', created_at: '2026-12-23T08:00:00.000Z' },
    { room_raw: '07A-08C', report_type: 'empty', reporter_token: 'b', created_at: '2026-12-23T08:05:00.000Z' },
    { room_raw: '07A-08C', report_type: 'empty', reporter_token: 'c', created_at: '2026-12-23T08:10:00.000Z' },
    { room_raw: '09B-10L', report_type: 'occupied', reporter_token: 'a', created_at: '2026-12-23T08:00:00.000Z' },
  ]);

  const r1 = map.get('07A-08C');
  assert.equal(r1.counts.empty, 3);
  assert.ok(r1.confirmedReport);
  assert.equal(r1.confirmedReport.type, 'empty');
  assert.equal(r1.confirmedReport.expiresAt, '2026-12-23T09:10:00.000Z');

  const r2 = map.get('09B-10L');
  assert.equal(r2.counts.occupied, 1);
  assert.equal(r2.confirmedReport, null);
});
