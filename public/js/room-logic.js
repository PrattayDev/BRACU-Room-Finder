/**
 * Pure, testable room availability, schedule sorting, location formatting,
 * and holiday/exam notice logic. Works both in the browser (window.BracuLogic)
 * and in Node.js (module.exports) for unit testing.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.BracuLogic = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const DAY_ORDER = [
    "SUNDAY",
    "MONDAY",
    "TUESDAY",
    "WEDNESDAY",
    "THURSDAY",
    "FRIDAY",
    "SATURDAY",
  ];

  const NON_PHYSICAL_ROOM_RE = /^(online|tba|tbd|n\/a)$/i;

  const KNOWN_BLOCKS = {
    FT: "Facilities Tower",
  };

  /**
   * Maintainable list of BRACU public holidays, semester breaks, and exam
   * periods. Fixed annual dates use `mmdd` ("MM-DD"); specific-year dates
   * or ranges use `start` / `end` ("YYYY-MM-DD", inclusive).
   */
  const SPECIAL_DATES = [
    // Fixed annual Bangladesh / BRACU public holidays
    { mmdd: "02-21", kind: "holiday", label: "Shaheed Day & International Mother Language Day" },
    { mmdd: "03-26", kind: "holiday", label: "Independence Day" },
    { mmdd: "04-14", kind: "holiday", label: "Pahela Baishakh (Bengali New Year)" },
    { mmdd: "05-01", kind: "holiday", label: "May Day" },
    { mmdd: "12-16", kind: "holiday", label: "Victory Day" },
    { mmdd: "12-25", kind: "holiday", label: "Christmas Day" },
    // Semester breaks & exam windows (update as BRACU publishes each Year Planner)
    { start: "2026-12-20", end: "2026-12-31", kind: "break", label: "End-of-semester / Winter break" },
    { start: "2027-01-01", end: "2027-01-14", kind: "break", label: "Pre-Spring semester break" },
  ];

  function isPhysicalRoom(roomRaw) {
    if (!roomRaw || typeof roomRaw !== "string") return false;
    const trimmed = roomRaw.trim();
    if (!trimmed) return false;
    return !NON_PHYSICAL_ROOM_RE.test(trimmed);
  }

  function formatMin(min) {
    const wrapped = ((min % 1440) + 1440) % 1440;
    const h = Math.floor(wrapped / 60);
    const m = wrapped % 60;
    const ampm = h >= 12 ? "PM" : "AM";
    let h12 = h % 12;
    if (h12 === 0) h12 = 12;
    return `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
  }

  function parseClock(str) {
    // "02:00PM" or "02:00 PM" -> minutes since midnight
    const m = String(str || "").match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (!m) return 0;
    let h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    const ampm = m[3].toUpperCase();
    if (ampm === "PM" && h !== 12) h += 12;
    if (ampm === "AM" && h === 12) h = 0;
    return h * 60 + min;
  }

  function formatSemesterLabel(code) {
    if (!code || typeof code !== "string") return "";
    const m = /^(spring|summer|fall)-(\d{4})$/i.exec(code.trim());
    if (!m) return code;
    const name = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
    return `${name} ${m[2]}`;
  }

  function formatLocation(code) {
    if (!code) return { short: "—", long: "—" };

    const floorZone = /^(\d{1,2})([A-Z])$/i.exec(String(code).trim());
    if (floorZone) {
      const floor = parseInt(floorZone[1], 10);
      const zone = floorZone[2].toUpperCase();
      return {
        short: `Floor ${floor} · Zone ${zone}`,
        long: `Floor ${floor}, Zone ${zone}`,
      };
    }

    const namedFloor = /^([A-Z]{2})(\d{1,2})$/i.exec(String(code).trim());
    if (namedFloor && KNOWN_BLOCKS[namedFloor[1].toUpperCase()]) {
      const prefix = namedFloor[1].toUpperCase();
      const floor = parseInt(namedFloor[2], 10);
      return {
        short: `${KNOWN_BLOCKS[prefix]} · Floor ${floor}`,
        long: `${KNOWN_BLOCKS[prefix]}, Floor ${floor}`,
      };
    }

    return { short: `Block ${code}`, long: `Block ${code}` };
  }

  function sortSessions(sessions) {
    return (sessions || []).slice().sort((a, b) => {
      const dayDiff = DAY_ORDER.indexOf(a.day) - DAY_ORDER.indexOf(b.day);
      if (dayDiff !== 0) return dayDiff;
      const startDiff = parseClock(a.start) - parseClock(b.start);
      if (startDiff !== 0) return startDiff;
      return String(a.course || "").localeCompare(String(b.course || ""));
    });
  }

  function getSpecialDateNotice(dateStr, specialDates = SPECIAL_DATES) {
    if (!dateStr || typeof dateStr !== "string") return null;
    const mmdd = dateStr.slice(5, 10);
    for (const item of specialDates) {
      if (item.mmdd && item.mmdd === mmdd) {
        return {
          kind: item.kind,
          label: item.label,
          message:
            item.kind === "exam"
              ? `Exam period (${item.label}) — regular weekly classes may not match actual room usage today.`
              : `${item.label} — regular classes may not be running today, so room availability can differ from the weekly timetable.`,
        };
      }
      if (item.start && item.end && dateStr >= item.start && dateStr <= item.end) {
        return {
          kind: item.kind,
          label: item.label,
          message:
            item.kind === "exam"
              ? `Exam period (${item.label}) — regular weekly classes may not match actual room usage today.`
              : `${item.label} — regular classes may not be running today, so room availability can differ from the weekly timetable.`,
        };
      }
    }
    return null;
  }

  function findNextSession(sessions, now) {
    const todaySessions = (sessions || [])
      .filter((s) => s.day === now.day)
      .map((s) => ({ ...s, s: parseClock(s.start), e: parseClock(s.end) }))
      .sort((a, b) => a.s - b.s);

    const upcomingToday = todaySessions.find((s) => s.s > now.minutes);
    if (upcomingToday) return { ...upcomingToday, day: now.day };

    const curIdx = DAY_ORDER.indexOf(now.day);
    if (curIdx === -1) return null;
    for (let i = 1; i <= 7; i++) {
      const d = DAY_ORDER[(curIdx + i) % 7];
      const next = (sessions || [])
        .filter((x) => x.day === d)
        .map((s) => ({ ...s, s: parseClock(s.start), e: parseClock(s.end) }))
        .sort((a, b) => a.s - b.s)[0];
      if (next) return { ...next, day: d };
    }
    return null;
  }

  function getActiveConfirmedReport(room, nowMs) {
    const rep = room && room.confirmedReport;
    if (!rep || !rep.type || !rep.expiresAt) return null;
    const expiresMs = new Date(rep.expiresAt).getTime();
    if (Number.isNaN(expiresMs) || nowMs >= expiresMs) return null;
    const remainingMin = Math.max(1, Math.ceil((expiresMs - nowMs) / 60000));
    return { ...rep, remainingMin };
  }

  function roomStatus(room, now) {
    const nowMs = typeof now.nowMs === "number" ? now.nowMs : Date.now();
    const sessions = room.sessions || [];
    const todaySessions = sessions
      .filter((s) => s.day === now.day)
      .map((s) => ({ ...s, s: parseClock(s.start), e: parseClock(s.end) }))
      .sort((a, b) => a.s - b.s);

    const active = todaySessions.find(
      (s) => now.minutes >= s.s && now.minutes < s.e,
    );
    const next = findNextSession(sessions, now);

    // Check for an active, unexpired confirmed student report (expires after ~1 hour).
    const override = getActiveConfirmedReport(room, nowMs);
    if (override) {
      if (override.type === "empty") {
        return {
          status: "avail",
          next,
          override,
          overrideNote: `Reported empty by ${override.uniqueReporters} students · expires in ${override.remainingMin} min`,
        };
      }
      if (override.type === "occupied") {
        return {
          status: "occ",
          session: active || null,
          until: active ? formatMin(active.e) : `~${override.remainingMin} min`,
          override,
          overrideNote: `Reported occupied by ${override.uniqueReporters} students · expires in ${override.remainingMin} min`,
        };
      }
      if (override.type === "locked") {
        return {
          status: "occ",
          session: active || null,
          until: `~${override.remainingMin} min`,
          override,
          overrideNote: `Reported locked by ${override.uniqueReporters} students · expires in ${override.remainingMin} min`,
        };
      }
      if (override.type === "maintenance") {
        return {
          status: "occ",
          session: active || null,
          until: `~${override.remainingMin} min`,
          override,
          overrideNote: `Reported under maintenance by ${override.uniqueReporters} students · expires in ${override.remainingMin} min`,
        };
      }
    }

    if (active) {
      return { status: "occ", session: active, until: formatMin(active.e) };
    }
    const upcomingToday = todaySessions.find((s) => s.s > now.minutes);
    if (upcomingToday && upcomingToday.s - now.minutes <= 30) {
      return {
        status: "soon",
        session: upcomingToday,
        inMin: upcomingToday.s - now.minutes,
        next: upcomingToday,
      };
    }
    return { status: "avail", next };
  }

  return {
    DAY_ORDER,
    KNOWN_BLOCKS,
    SPECIAL_DATES,
    isPhysicalRoom,
    formatMin,
    parseClock,
    formatSemesterLabel,
    formatLocation,
    sortSessions,
    getSpecialDateNotice,
    roomStatus,
  };
});
