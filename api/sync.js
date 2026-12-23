/**
 * Vercel serverless function: GET/POST /api/sync
 *
 * This is the cron target (see vercel.json). Each run:
 *   1. Works out which semester(s) should be checked — current and next
 *      (checking "next" too means the moment BRACU publishes a new
 *      semester's PDF, usually a few days before classes start, we
 *      pick it up on the very next scheduled run instead of waiting).
 *   2. For each, fetches the live schedule page + PDF.
 *   3. Compares against what's stored (by PDF URL and publish date —
 *      BRACU uploads a new file with a new dated path whenever the
 *      schedule changes, so a URL change is a reliable "this is new"
 *      signal even if the on-page "Publish Date" isn't parsed).
 *   4. If changed, re-parses and replaces that semester's sessions.
 *
 * Protect this endpoint in production (see README) — it's a write
 * path, and Vercel Cron alone doesn't authenticate the request.
 */

const crypto = require('crypto');
const { resolveCurrentSemester } = require('../lib/semester');
const { fetchSemesterSchedule } = require('../lib/scraper');
const { parseSchedule } = require('../lib/parser');
const { getClient, ensureSemesterRow, replaceSemesterSessions, upsertSemesterMeta, getSemesterMeta } = require('../lib/db');

function timingSafeBearerMatch(authHeader, secret) {
  if (typeof authHeader !== 'string' || typeof secret !== 'string' || !secret) return false;
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(authHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function sendSyncAlert(subject, details) {
  const webhookUrl = process.env.SYNC_ALERT_WEBHOOK_URL;
  if (!webhookUrl) return;
  try {
    const text = `[BRACU Room Finder Sync] ${subject}\n${typeof details === 'string' ? details : JSON.stringify(details, null, 2)}`;
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text, text }),
    });
  } catch (err) {
    console.error('[sync] failed to send alert webhook:', err.message);
  }
}

async function syncOneSemester(supabase, semesterCode) {
  const live = await fetchSemesterSchedule(semesterCode);
  if (!live.available) {
    return { semesterCode, status: 'not_published', reason: live.reason };
  }

  const existing = await getSemesterMeta(supabase, semesterCode);
  const unchanged = existing && existing.pdf_url === live.pdfUrl;
  if (unchanged) {
    return { semesterCode, status: 'unchanged', pdfUrl: live.pdfUrl };
  }

  const { rows, failed, duplicateCount } = parseSchedule(live.rawText);
  if (rows.length === 0) {
    // Don't wipe good data with a bad parse (e.g. BRACU changed the PDF layout).
    return { semesterCode, status: 'parse_failed', failedLineCount: failed.length };
  }

  await ensureSemesterRow(supabase, semesterCode);
  const inserted = await replaceSemesterSessions(supabase, semesterCode, rows);
  await upsertSemesterMeta(supabase, {
    semesterCode,
    pdfUrl: live.pdfUrl,
    publishedAt: live.publishedAt,
    sessionCount: inserted,
    failedLines: failed.length,
  });

  return {
    semesterCode,
    status: existing ? 'updated' : 'created',
    sessionCount: inserted,
    failedLineCount: failed.length,
    duplicateCount,
    pdfUrl: live.pdfUrl,
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return res.status(503).json({ error: 'CRON_SECRET is not configured on the server' });
  }
  const auth = req.headers && req.headers['authorization'];
  if (!timingSafeBearerMatch(auth, cronSecret)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const supabase = getClient();
    const { current, next, source } = await resolveCurrentSemester();

    const results = [];
    for (const sem of [current, next]) {
      try {
        results.push(await syncOneSemester(supabase, sem.code));
      } catch (err) {
        results.push({ semesterCode: sem.code, status: 'error', message: err.message });
      }
    }

    const problems = results.filter(r => r.status === 'error' || r.status === 'parse_failed');
    if (problems.length > 0) {
      await sendSyncAlert('Sync encountered errors', problems);
    }

    return res.status(200).json({
      ok: true,
      semesterDetection: source,
      checked: [current.code, next.code],
      results,
      ranAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[sync] fatal:', err);
    await sendSyncAlert('Fatal sync error', err.message);
    return res.status(500).json({ ok: false, error: err.message });
  }
};
