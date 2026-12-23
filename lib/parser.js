/**
 * Parses BRAC University's Class Schedule PDF text (as extracted by
 * pdf-parse) into structured session rows. This is a direct port of
 * the tokenizer that was validated against real Summer 2026 rows —
 * see /scripts/test-parser.js to re-run that check.
 */

const ROOM_RE = /^([A-Za-z0-9]{2,4})-(\d{1,3})([A-Za-z]?)$/;
const NON_PHYSICAL_ROOM_RE = /^(online|tba|tbd|n\/a)$/i;
const SUFFIX_MAP = { C: 'Classroom', L: 'Lab', T: 'Theater Room' };

function isPhysicalRoom(roomRaw) {
  if (!roomRaw || typeof roomRaw !== 'string') return false;
  const trimmed = roomRaw.trim();
  if (!trimmed) return false;
  return !NON_PHYSICAL_ROOM_RE.test(trimmed);
}

function normalizeBuildingCode(building) {
  if (!building) return null;
  // Normalize single-digit floor+zone codes like "5F" to "05F" so they
  // sort consistently with "07A".."12F" and don't split floor groupings.
  const singleDigitFloor = /^(\d)([A-Z])$/.exec(building);
  if (singleDigitFloor) return `0${singleDigitFloor[1]}${singleDigitFloor[2]}`;
  return building;
}

function parseRoomCode(code) {
  const trimmed = (code || '').trim();
  if (!isPhysicalRoom(trimmed)) {
    return { raw: trimmed, building: null, room_no: null, type: 'Online', physical: false };
  }
  const m = ROOM_RE.exec(trimmed);
  if (!m) return { raw: trimmed, building: null, room_no: null, type: 'Other', physical: true };
  const [, rawBuilding, num, suffix] = m;
  const building = normalizeBuildingCode(rawBuilding.toUpperCase());
  return {
    raw: trimmed,
    building,
    room_no: num + suffix,
    type: SUFFIX_MAP[suffix.toUpperCase()] || 'Other',
    physical: true,
  };
}

function resolveRoomForDay(roomField, day) {
  const field = roomField.trim();
  if (/^[A-Z]{3,4}\s+[\d:]+\s*[AP]M:/.test(field)) {
    const dayAbbr = day.slice(0, 3);
    const parts = field.split(';').map(p => p.trim());
    let chosen = null;
    for (const p of parts) {
      const pm = /^([A-Z]{3,4})\s+[\d:]+\s*[AP]M:\s*(.+)$/.exec(p);
      if (pm && pm[1].slice(0, 3) === dayAbbr) chosen = pm[2].trim();
    }
    if (chosen) return chosen;
    const pm = /^[A-Z]{3,4}\s+[\d:]+\s*[AP]M:\s*(.+)$/.exec(parts[0]);
    return pm ? pm[1].trim() : field;
  }
  return field;
}

// Matches one schedule row regardless of whether pdf-parse preserved
// spaces between table columns or collapsed them — every gap between
// fields is optional whitespace (\s*).
//
// Course codes can have:
//   - a lowercase suffix like "CSE321in" / "CSE420in"
//   - a single uppercase suffix like "CSE101L" or "CSE490A", captured
//     only when NOT immediately followed by another uppercase letter
//     (so "CSE220MAHR" or "ENG102ANMN" splits cleanly into course + faculty).
//
// Section codes can be:
//   - two digits with optional letter: "01", "01A"
//   - optional parenthetical tag with or without space: "17(PHR)", "17 (PHR)", "01 (BDM)"
//   - optional hyphenated tag: "13-ENH"
const RECORD_RE = new RegExp(
  '^(\\d+)\\s*' +                                                     // 1: SL
  '([A-Z]{2,4}\\d{3}(?:[a-z]{1,3}|[A-Z](?![A-Z]))?)\\s*' +            // 2: course
  '([A-Z,]*?)\\s*' +                                                  // 3: faculty initials (may be empty)
  '(\\d{2}[A-Z]?(?:\\s*\\(\\w+\\)|-[A-Z0-9]+)?)\\s*' +                // 4: section
  '(SUNDAY|MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY)\\s*' +  // 5: day
  '(\\d{1,2}:\\d{2}\\s*[AP]M)\\s*' +                                  // 6: start time
  '(\\d{1,2}:\\d{2}\\s*[AP]M)\\s*' +                                  // 7: end time
  '(.+)$'                                                             // 8: room field
);

function parseLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;

  const m = RECORD_RE.exec(trimmed);
  if (!m) return null;

  const [, slStr, course, facultyRaw, sectionRaw, day, startRaw, endRaw, roomField] = m;
  const sl = parseInt(slStr, 10);
  if (Number.isNaN(sl)) return null;

  const faculty = facultyRaw ? facultyRaw.replace(/,$/, '') : null;
  const section = sectionRaw.replace(/\s+/g, ' ').trim();
  const start = startRaw.replace(/\s+/g, '');
  const end = endRaw.replace(/\s+/g, '');

  const roomRaw = resolveRoomForDay(roomField.trim(), day);
  const roomInfo = parseRoomCode(roomRaw);

  return {
    sl, course, faculty, section, day, start, end,
    room_raw: roomInfo.raw,
    building: roomInfo.building,
    room_no: roomInfo.room_no,
    room_type: roomInfo.type,
  };
}

function sessionKey(r) {
  const start = r.start || r.start_time || '';
  const end = r.end || r.end_time || '';
  return `${r.course}|${r.section}|${r.day}|${start}|${end}|${r.room_raw}`;
}

function deduplicateSessions(rows) {
  const seen = new Set();
  const unique = [];
  let duplicateCount = 0;
  for (const r of rows) {
    const key = sessionKey(r);
    if (seen.has(key)) {
      duplicateCount++;
      continue;
    }
    seen.add(key);
    unique.push(r);
  }
  return { rows: unique, duplicateCount };
}

/** Parses a full raw-text extract (multi-line string) into unique physical session rows. */
function parseSchedule(rawText) {
  const parsedRows = [];
  const failed = [];
  let skippedNonPhysical = 0;
  for (const line of rawText.split('\n')) {
    const trimmed = line.trim();
    // Skip repeated page headers/footers that pdf-parse leaves in
    // (covers both the spaced and space-collapsed forms of these).
    if (/^BRAC\s*University$/i.test(trimmed)) continue;
    if (/^Class\s*Schedule\s*for/i.test(trimmed)) continue;
    if (/^SL\s*Course\s*Faculty/i.test(trimmed)) continue;
    const rec = parseLine(line);
    if (rec) {
      if (!isPhysicalRoom(rec.room_raw)) {
        skippedNonPhysical++;
      } else {
        parsedRows.push(rec);
      }
    } else if (trimmed) {
      failed.push(trimmed);
    }
  }
  const { rows, duplicateCount } = deduplicateSessions(parsedRows);
  return { rows, failed, duplicateCount, skippedNonPhysical };
}

module.exports = {
  parseSchedule,
  parseLine,
  parseRoomCode,
  isPhysicalRoom,
  deduplicateSessions,
};
