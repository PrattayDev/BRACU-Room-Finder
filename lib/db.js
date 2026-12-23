const { createClient } = require('@supabase/supabase-js');
const { deduplicateSessions, isPhysicalRoom } = require('./parser');

function getClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (service role key, not anon — sync writes need it).');
  }
  return createClient(url, key);
}

/**
 * Sessions have a foreign key to semesters(code), so a semester row
 * must exist before any of its sessions can be inserted. This creates
 * a minimal placeholder row if one doesn't already exist yet — full
 * metadata (pdf_url, session_count, etc.) gets filled in afterward by
 * upsertSemesterMeta once the sessions are actually written.
 */
async function ensureSemesterRow(supabase, semesterCode) {
  const { error } = await supabase
    .from('semesters')
    .upsert({ code: semesterCode }, { onConflict: 'code', ignoreDuplicates: true });
  if (error) throw new Error(`Ensure semester row failed: ${error.message}`);
}

/**
 * Replaces all sessions for a semester atomically inside a single
 * PostgreSQL transaction using the `replace_semester_sessions` RPC
 * (defined in supabase/schema.sql). Deduplicates and filters out
 * non-physical rooms (e.g. "Online") before sending to the database.
 */
async function replaceSemesterSessions(supabase, semesterCode, rows) {
  const physicalRows = rows.filter(r => isPhysicalRoom(r.room_raw));
  const { rows: uniqueRows } = deduplicateSessions(physicalRows);

  const payload = uniqueRows.map(r => ({
    sl: r.sl,
    course: r.course,
    faculty: r.faculty || null,
    section: r.section,
    day: r.day,
    start_time: r.start || r.start_time,
    end_time: r.end || r.end_time,
    room_raw: r.room_raw,
    building: r.building || null,
    room_no: r.room_no || null,
    room_type: r.room_type || null,
  }));

  const { data, error } = await supabase.rpc('replace_semester_sessions', {
    p_semester_code: semesterCode,
    p_sessions: payload,
  });

  if (error) {
    throw new Error(
      `Atomic session replacement failed: ${error.message}. ` +
      'Make sure supabase/schema.sql (including replace_semester_sessions) has been applied in the Supabase SQL editor.'
    );
  }
  return typeof data === 'number' ? data : payload.length;
}

async function upsertSemesterMeta(supabase, { semesterCode, pdfUrl, publishedAt, sessionCount, failedLines }) {
  const { error } = await supabase.from('semesters').upsert({
    code: semesterCode,
    pdf_url: pdfUrl,
    published_at: publishedAt,
    session_count: sessionCount,
    failed_line_count: failedLines,
    last_synced_at: new Date().toISOString(),
  }, { onConflict: 'code' });
  if (error) throw new Error(`Semester meta upsert failed: ${error.message}`);
}

async function getSemesterMeta(supabase, semesterCode) {
  const { data, error } = await supabase.from('semesters').select('*').eq('code', semesterCode).maybeSingle();
  if (error) throw new Error(`Semester meta fetch failed: ${error.message}`);
  return data;
}

/**
 * Returns metadata for the most recently synced semester that actually
 * has sessions stored (used as a fallback when a newly-started calendar
 * semester hasn't been synced yet, e.g. January 1 before Spring is published).
 */
async function getLatestPopulatedSemester(supabase) {
  const { data, error } = await supabase
    .from('semesters')
    .select('*')
    .gt('session_count', 0)
    .order('last_synced_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Latest semester lookup failed: ${error.message}`);
  return data;
}

module.exports = {
  getClient,
  ensureSemesterRow,
  replaceSemesterSessions,
  upsertSemesterMeta,
  getSemesterMeta,
  getLatestPopulatedSemester,
};
