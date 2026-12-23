/**
 * POST /api/report
 * Body: { semesterCode, roomRaw, reportType, reporterToken }
 * reportType is one of: occupied | empty | locked | maintenance
 *
 * Anti-abuse protection (without requiring student login):
 *   1. Deduplicates by reporterToken within the 60-minute confirmation window
 *      so one browser cannot increment the tally twice.
 *   2. Hashes the client IP with a server-side salt (`reporter_ip_hash`) and
 *      enforces:
 *        - a short cooldown (30s) per (IP, room, reportType) to stop someone
 *          from clearing localStorage to fake 3 rapid confirmations, while
 *          still allowing multiple students behind campus Wi-Fi NAT to report;
 *        - a max of 15 reports per IP per 60 minutes across all rooms.
 */

const crypto = require('crypto');
const { getClient } = require('../lib/db');

const VALID_TYPES = new Set(['occupied', 'empty', 'locked', 'maintenance']);
const CONFIRMATION_THRESHOLD = 3;
const WINDOW_MINUTES = 60;
const IP_MAX_REPORTS_PER_HOUR = 15;
const IP_ROOM_COOLDOWN_SECONDS = 30;

function extractClientIp(req) {
  const fwd = req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip']);
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function hashIp(ip) {
  const salt = process.env.REPORT_IP_SALT || process.env.CRON_SECRET || process.env.ADMIN_PASSCODE || 'bracu-room-finder';
  return crypto.createHash('sha256').update(`${salt}:${ip}`).digest('hex').slice(0, 32);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { semesterCode, roomRaw, reportType, reporterToken } = req.body || {};
  if (
    typeof semesterCode !== 'string' || !semesterCode.trim() ||
    typeof roomRaw !== 'string' || !roomRaw.trim() ||
    !VALID_TYPES.has(reportType) ||
    typeof reporterToken !== 'string' || reporterToken.trim().length < 8
  ) {
    return res.status(400).json({ error: 'semesterCode, roomRaw, valid reportType, and reporterToken are required' });
  }

  try {
    const supabase = getClient();
    const nowMs = Date.now();
    const sinceIso = new Date(nowMs - WINDOW_MINUTES * 60 * 1000).toISOString();
    const ipHash = hashIp(extractClientIp(req));

    // 1. Check IP rate limit over the last hour
    const { data: ipRecent, error: ipErr } = await supabase
      .from('reports')
      .select('created_at, room_raw, report_type')
      .eq('reporter_ip_hash', ipHash)
      .gte('created_at', sinceIso);
    if (ipErr) throw new Error(ipErr.message);

    if ((ipRecent || []).length >= IP_MAX_REPORTS_PER_HOUR) {
      return res.status(429).json({
        error: 'Too many reports submitted from this network recently. Please try again later.',
      });
    }

    const cooldownCutoff = nowMs - IP_ROOM_COOLDOWN_SECONDS * 1000;
    const hitCooldown = (ipRecent || []).some(
      r => r.room_raw === roomRaw && r.report_type === reportType && new Date(r.created_at).getTime() >= cooldownCutoff
    );
    if (hitCooldown) {
      return res.status(429).json({
        error: 'A similar report for this room was just submitted. Please wait a moment before confirming again.',
      });
    }

    // 2. Fetch active reports for this room + type in the last 60 minutes
    const { data: existingRecent, error: existingErr } = await supabase
      .from('reports')
      .select('reporter_token, created_at')
      .eq('semester_code', semesterCode)
      .eq('room_raw', roomRaw)
      .eq('report_type', reportType)
      .is('resolved_at', null)
      .gte('created_at', sinceIso);
    if (existingErr) throw new Error(existingErr.message);

    const alreadyReported = (existingRecent || []).some(r => r.reporter_token === reporterToken);
    if (alreadyReported) {
      const uniqueReporters = new Set((existingRecent || []).map(r => r.reporter_token)).size;
      const confirmed = uniqueReporters >= CONFIRMATION_THRESHOLD;
      return res.status(200).json({
        ok: true,
        alreadyReported: true,
        uniqueReporters,
        threshold: CONFIRMATION_THRESHOLD,
        confirmed,
        expiresAt: new Date(nowMs + WINDOW_MINUTES * 60 * 1000).toISOString(),
      });
    }

    // 3. Insert the new report
    const { error: insertErr } = await supabase.from('reports').insert({
      semester_code: semesterCode,
      room_raw: roomRaw,
      report_type: reportType,
      reporter_token: reporterToken,
      reporter_ip_hash: ipHash,
    });
    if (insertErr) throw new Error(insertErr.message);

    const uniqueTokens = new Set((existingRecent || []).map(r => r.reporter_token));
    uniqueTokens.add(reporterToken);
    const uniqueReporters = uniqueTokens.size;
    const confirmed = uniqueReporters >= CONFIRMATION_THRESHOLD;

    return res.status(200).json({
      ok: true,
      alreadyReported: false,
      uniqueReporters,
      threshold: CONFIRMATION_THRESHOLD,
      confirmed,
      expiresAt: new Date(nowMs + WINDOW_MINUTES * 60 * 1000).toISOString(),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};

module.exports.WINDOW_MINUTES = WINDOW_MINUTES;
module.exports.CONFIRMATION_THRESHOLD = CONFIRMATION_THRESHOLD;
