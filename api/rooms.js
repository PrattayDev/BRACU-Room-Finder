/**
 * GET /api/rooms?semester=fall-2026
 * Returns every physical room for that semester with its deduplicated session
 * list, recent student report counts, and any active confirmed report override
 * (reports expire after 60 minutes).
 *
 * If ?semester is omitted, resolves the current semester automatically and
 * falls back to the latest populated semester in Supabase if the new semester
 * hasn't been synced yet (e.g. January 1 before Spring classes are published).
 */

const { resolveCurrentSemester } = require('../lib/semester');
const { getClient, getSemesterMeta, getLatestPopulatedSemester } = require('../lib/db');
const { isPhysicalRoom, deduplicateSessions } = require('../lib/parser');

const PAGE_SIZE = 1000; // Supabase/PostgREST's default max rows per request
const REPORT_WINDOW_MINUTES = 60;
const CONFIRMATION_THRESHOLD = 3;

async function fetchAllSessions(supabase, semesterCode) {
  let all = [];
  let from = 0;
  while (true) {
    const { data, error } = await supabase
      .from('sessions')
      .select('room_raw, building, room_no, room_type, course, faculty, section, day, start_time, end_time')
      .eq('semester_code', semesterCode)
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    all = all.concat(data || []);
    if (!data || data.length < PAGE_SIZE) break; // last page was partial — done
    from += PAGE_SIZE;
  }
  return all;
}

async function fetchRecentReports(supabase, semesterCode) {
  const since = new Date(Date.now() - REPORT_WINDOW_MINUTES * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from('reports')
    .select('room_raw, report_type, reporter_token, created_at')
    .eq('semester_code', semesterCode)
    .is('resolved_at', null)
    .gte('created_at', since)
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  return data || [];
}

/**
 * Aggregates recent (last 60 min) reports per room into:
 *   - counts: { occupied, empty, locked, maintenance } (unique reporters)
 *   - confirmedReport: most recently confirmed report type (>= 3 unique reporters),
 *     with expiresAt = latest report timestamp + 60 minutes, or null.
 */
function aggregateRoomReports(reportRows) {
  const byRoom = new Map();

  for (const r of reportRows || []) {
    if (!byRoom.has(r.room_raw)) {
      byRoom.set(r.room_raw, {
        tokens: { occupied: new Set(), empty: new Set(), locked: new Set(), maintenance: new Set() },
        latestByType: {},
      });
    }
    const entry = byRoom.get(r.room_raw);
    if (!entry.tokens[r.report_type]) continue;
    entry.tokens[r.report_type].add(r.reporter_token || `anon-${r.created_at}`);
    const ts = new Date(r.created_at).getTime();
    if (!entry.latestByType[r.report_type] || ts > entry.latestByType[r.report_type]) {
      entry.latestByType[r.report_type] = ts;
    }
  }

  const result = new Map();
  for (const [roomRaw, entry] of byRoom.entries()) {
    const counts = {
      occupied: entry.tokens.occupied.size,
      empty: entry.tokens.empty.size,
      locked: entry.tokens.locked.size,
      maintenance: entry.tokens.maintenance.size,
    };

    let confirmedReport = null;
    for (const type of ['occupied', 'empty', 'locked', 'maintenance']) {
      if (counts[type] >= CONFIRMATION_THRESHOLD) {
        const confirmedAtMs = entry.latestByType[type];
        if (!confirmedReport || confirmedAtMs > new Date(confirmedReport.confirmedAt).getTime()) {
          confirmedReport = {
            type,
            uniqueReporters: counts[type],
            confirmedAt: new Date(confirmedAtMs).toISOString(),
            expiresAt: new Date(confirmedAtMs + REPORT_WINDOW_MINUTES * 60 * 1000).toISOString(),
          };
        }
      }
    }

    result.set(roomRaw, { counts, confirmedReport });
  }
  return result;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const supabase = getClient();
    const explicitSemester = req.query && req.query.semester;
    let requestedSemester = explicitSemester;
    if (!requestedSemester) {
      const { current } = await resolveCurrentSemester();
      requestedSemester = current.code;
    }

    let semesterCode = requestedSemester;
    let isFallbackSemester = false;
    let rawSessions = await fetchAllSessions(supabase, semesterCode);
    let meta = await getSemesterMeta(supabase, semesterCode);

    // If the resolved current semester has no data yet (e.g. Jan 1 before Spring
    // is synced), serve the most recently synced semester instead of an empty list
    // so the frontend doesn't drop all the way back to the old Summer 2026 slice.
    if (!explicitSemester && rawSessions.length === 0) {
      const latest = await getLatestPopulatedSemester(supabase);
      if (latest && latest.code !== semesterCode) {
        semesterCode = latest.code;
        meta = latest;
        isFallbackSemester = true;
        rawSessions = await fetchAllSessions(supabase, semesterCode);
      }
    }

    // Defense-in-depth: filter non-physical rooms ("Online") and deduplicate.
    const physicalSessions = rawSessions.filter(s => isPhysicalRoom(s.room_raw));
    const { rows: sessions } = deduplicateSessions(physicalSessions);

    let reportMap = new Map();
    try {
      const recentReports = await fetchRecentReports(supabase, semesterCode);
      reportMap = aggregateRoomReports(recentReports);
    } catch (reportErr) {
      console.warn('[rooms] failed to load recent reports:', reportErr.message);
    }

    const roomMap = new Map();
    for (const s of sessions) {
      if (!roomMap.has(s.room_raw)) {
        const rep = reportMap.get(s.room_raw);
        roomMap.set(s.room_raw, {
          id: s.room_raw,
          building: s.building,
          room_no: s.room_no,
          type: s.room_type,
          sessions: [],
          reports: rep ? rep.counts : { occupied: 0, empty: 0, locked: 0, maintenance: 0 },
          confirmedReport: rep ? rep.confirmedReport : null,
        });
      }
      roomMap.get(s.room_raw).sessions.push({
        course: s.course,
        faculty: s.faculty,
        section: s.section,
        day: s.day,
        start: s.start_time,
        end: s.end_time,
      });
    }

    res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
    return res.status(200).json({
      semesterCode,
      requestedSemester,
      isFallbackSemester,
      lastSyncedAt: meta ? meta.last_synced_at : null,
      publishedAt: meta ? meta.published_at : null,
      pdfUrl: meta ? meta.pdf_url : null,
      totalSessions: sessions.length,
      rooms: Array.from(roomMap.values()),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};

module.exports.aggregateRoomReports = aggregateRoomReports;
