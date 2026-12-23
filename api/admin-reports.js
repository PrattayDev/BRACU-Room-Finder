/**
 * GET /api/admin-reports?semester=fall-2026
 *   Returns student reports from the last 24 hours grouped by room + type,
 *   plus semester sync metadata.
 *
 * DELETE /api/admin-reports
 *   Body: { semesterCode, roomRaw, reportType? }
 *   Marks matching active reports as resolved.
 *
 * Protected by the `x-admin-passcode` header verified against process.env.ADMIN_PASSCODE.
 */

const { verifyAdminPasscode } = require('../lib/admin-auth');
const { getClient, getSemesterMeta } = require('../lib/db');

const CONFIRMATION_THRESHOLD = 3;
const LOOKBACK_HOURS = 24;

function groupAdminReports(rows) {
  const groups = new Map();
  for (const r of rows || []) {
    const key = `${r.semester_code}|${r.room_raw}|${r.report_type}`;
    if (!groups.has(key)) {
      groups.set(key, {
        semesterCode: r.semester_code,
        room: r.room_raw,
        type: r.report_type,
        reporters: new Set(),
        latest: r.created_at,
        count: 0,
      });
    }
    const g = groups.get(key);
    g.count += 1;
    if (r.reporter_token) g.reporters.add(r.reporter_token);
    if (new Date(r.created_at) > new Date(g.latest)) {
      g.latest = r.created_at;
    }
  }

  return Array.from(groups.values())
    .map(g => ({
      semesterCode: g.semesterCode,
      room: g.room,
      type: g.type,
      uniqueReporters: g.reporters.size,
      totalReports: g.count,
      confirmed: g.reporters.size >= CONFIRMATION_THRESHOLD,
      latest: g.latest,
    }))
    .sort((a, b) => new Date(b.latest) - new Date(a.latest));
}

module.exports = async function handler(req, res) {
  const passcode = req.headers && (req.headers['x-admin-passcode'] || req.headers['X-Admin-Passcode']);
  const check = verifyAdminPasscode(passcode);

  if (!check.configured) {
    return res.status(503).json({ error: 'Admin passcode is not configured on the server' });
  }
  if (!check.valid) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const supabase = getClient();

    if (req.method === 'GET') {
      const semesterCode = req.query && req.query.semester;
      const since = new Date(Date.now() - LOOKBACK_HOURS * 60 * 60 * 1000).toISOString();

      let query = supabase
        .from('reports')
        .select('semester_code, room_raw, report_type, reporter_token, created_at, resolved_at')
        .gte('created_at', since)
        .is('resolved_at', null)
        .order('created_at', { ascending: false })
        .limit(1000);

      if (semesterCode) {
        query = query.eq('semester_code', semesterCode);
      }

      const { data, error } = await query;
      if (error) throw new Error(error.message);

      const semesterMeta = semesterCode ? await getSemesterMeta(supabase, semesterCode) : null;

      return res.status(200).json({
        reports: groupAdminReports(data),
        semesterMeta,
      });
    }

    if (req.method === 'DELETE') {
      const { semesterCode, roomRaw, reportType } = req.body || {};
      if (!semesterCode || !roomRaw) {
        return res.status(400).json({ error: 'semesterCode and roomRaw are required' });
      }
      let query = supabase
        .from('reports')
        .update({ resolved_at: new Date().toISOString() })
        .eq('semester_code', semesterCode)
        .eq('room_raw', roomRaw)
        .is('resolved_at', null);

      if (reportType) query = query.eq('report_type', reportType);

      const { error } = await query;
      if (error) throw new Error(error.message);
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};

module.exports.groupAdminReports = groupAdminReports;
