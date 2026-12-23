/**
 * Pure, testable room availability, free-duration, sorting, floor grouping,
 * schedule sorting, location formatting, and holiday/exam notice logic.
 * Works both in the browser (window.BracuLogic) and in Node.js (module.exports).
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
    { mmdd: "02-21", kind: "holiday", label: "Shaheed Day & International Mother Language Day" },
    { mmdd: "03-26", kind: "holiday", label: "Independence Day" },
    { mmdd: "04-14", kind: "holiday", label: "Pahela Baishakh (Bengali New Year)" },
    { mmdd: "05-01", kind: "holiday", label: "May Day" },
    { mmdd: "12-16", kind: "holiday", label: "Victory Day" },
    { mmdd: "12-25", kind: "holiday", label: "Christmas Day" },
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

  function formatDuration(minutes) {
    if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) {
      return "0 min";
    }
    const rounded = Math.round(minutes);
    const h = Math.floor(rounded / 60);
    const m = rounded % 60;
    if (h > 0 && m > 0) return `${h} h ${m} min`;
    if (h > 0) return `${h} h`;
    return `${m} min`;
  }

  function parseClock(str) {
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

  function formatDayName(dayUpper) {
    if (!dayUpper) return "";
    return dayUpper.charAt(0).toUpperCase() + dayUpper.slice(1).toLowerCase();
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

  /**
   * Groups zone codes into floor-level buckets:
   *   "07A", "07B" -> { key: "floor-07", label: "Floor 7", sortKey: "01-07" }
   *   "FT10"       -> { key: "ft-10", label: "Facilities Tower · Floor 10", sortKey: "02-10" }
   *   "AN1"        -> { key: "block-AN1", label: "Block AN1", sortKey: "03-AN1" }
   */
  function getFloorGroup(buildingCode) {
    const raw = String(buildingCode || "").trim();
    const floorZone = /^(\d{1,2})([A-Z])$/i.exec(raw);
    if (floorZone) {
      const floorNum = parseInt(floorZone[1], 10);
      const padded = String(floorNum).padStart(2, "0");
      return {
        key: `floor-${padded}`,
        label: `Floor ${floorNum}`,
        sortKey: `01-${padded}`,
      };
    }
    const namedFloor = /^([A-Z]{2})(\d{1,2})$/i.exec(raw);
    if (namedFloor && KNOWN_BLOCKS[namedFloor[1].toUpperCase()]) {
      const prefix = namedFloor[1].toUpperCase();
      const floorNum = parseInt(namedFloor[2], 10);
      const padded = String(floorNum).padStart(2, "0");
      return {
        key: `${prefix.toLowerCase()}-${padded}`,
        label: `${KNOWN_BLOCKS[prefix]} · Floor ${floorNum}`,
        sortKey: `02-${prefix}-${padded}`,
      };
    }
    if (!raw) {
      return { key: "other", label: "Other rooms", sortKey: "99-other" };
    }
    return {
      key: `block-${raw.toUpperCase()}`,
      label: `Block ${raw.toUpperCase()}`,
      sortKey: `03-${raw.toUpperCase()}`,
    };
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
    const ignoreReports = Boolean(now.isCustomTime || now.ignoreReports);
    const sessions = room.sessions || [];
    const todaySessions = sessions
      .filter((s) => s.day === now.day)
      .map((s) => ({ ...s, s: parseClock(s.start), e: parseClock(s.end) }))
      .sort((a, b) => a.s - b.s);

    const active = todaySessions.find(
      (s) => now.minutes >= s.s && now.minutes < s.e,
    );
    const upcomingToday = todaySessions.find((s) => s.s > now.minutes);
    const next = findNextSession(sessions, now);

    const freeMinutes = upcomingToday ? upcomingToday.s - now.minutes : Infinity;
    const freeUntil = upcomingToday ? formatMin(upcomingToday.s) : null;
    const freeRestOfDay = !upcomingToday;

    // Live student reports only describe the current hour, so skip them when
    // checking another day or time via the day/time picker.
    const override = ignoreReports ? null : getActiveConfirmedReport(room, nowMs);
    if (override) {
      if (override.type === "empty") {
        return {
          status: "avail",
          next,
          freeMinutes,
          freeUntil,
          freeRestOfDay,
          summaryText: freeRestOfDay
            ? "Free for the rest of today"
            : `Free until ${freeUntil} (${formatDuration(freeMinutes)})`,
          override,
          overrideNote: `Reported empty by ${override.uniqueReporters} students · expires in ${override.remainingMin} min`,
        };
      }
      if (override.type === "occupied") {
        const untilText = active ? formatMin(active.e) : `~${override.remainingMin} min`;
        return {
          status: "occ",
          session: active || null,
          until: untilText,
          freeMinutes: 0,
          freeRestOfDay: false,
          summaryText: active ? `Occupied until ${untilText}` : `Reported occupied (${untilText})`,
          override,
          overrideNote: `Reported occupied by ${override.uniqueReporters} students · expires in ${override.remainingMin} min`,
        };
      }
      if (override.type === "locked") {
        return {
          status: "occ",
          session: active || null,
          until: `~${override.remainingMin} min`,
          freeMinutes: 0,
          freeRestOfDay: false,
          summaryText: `Reported locked (~${override.remainingMin} min)`,
          override,
          overrideNote: `Reported locked by ${override.uniqueReporters} students · expires in ${override.remainingMin} min`,
        };
      }
      if (override.type === "maintenance") {
        return {
          status: "occ",
          session: active || null,
          until: `~${override.remainingMin} min`,
          freeMinutes: 0,
          freeRestOfDay: false,
          summaryText: `Under maintenance (~${override.remainingMin} min)`,
          override,
          overrideNote: `Reported under maintenance by ${override.uniqueReporters} students · expires in ${override.remainingMin} min`,
        };
      }
    }

    if (active) {
      const until = formatMin(active.e);
      return {
        status: "occ",
        session: active,
        until,
        freeMinutes: 0,
        freeRestOfDay: false,
        summaryText: `Occupied until ${until}`,
      };
    }

    if (upcomingToday && freeMinutes <= 30) {
      return {
        status: "soon",
        session: upcomingToday,
        inMin: freeMinutes,
        freeMinutes,
        freeUntil,
        freeRestOfDay: false,
        next: upcomingToday,
        summaryText: `Class starts in ${freeMinutes} min`,
      };
    }

    return {
      status: "avail",
      next,
      freeMinutes,
      freeUntil,
      freeRestOfDay,
      summaryText: freeRestOfDay
        ? "Free for the rest of today"
        : `Free until ${freeUntil} (${formatDuration(freeMinutes)})`,
    };
  }

  /**
   * Sorts rooms so free rooms appear first, ordered by longest free time
   * ("Free for the rest of today" at the top, then descending minutes free),
   * followed by "soon" and "occ", breaking ties alphabetically by room ID.
   */
  function compareRoomsByLongestFree(a, b, now) {
    const sa = roomStatus(a, now);
    const sb = roomStatus(b, now);
    const rank = { avail: 0, soon: 1, occ: 2 };
    if (rank[sa.status] !== rank[sb.status]) {
      return rank[sa.status] - rank[sb.status];
    }
    if (sa.status === "avail") {
      if (sa.freeRestOfDay !== sb.freeRestOfDay) {
        return sa.freeRestOfDay ? -1 : 1;
      }
      if (sa.freeMinutes !== sb.freeMinutes) {
        return sb.freeMinutes - sa.freeMinutes;
      }
    } else if (sa.status === "soon") {
      if (sa.inMin !== sb.inMin) return sb.inMin - sa.inMin;
    }
    return String(a.id || "").localeCompare(String(b.id || ""));
  }

  return {
    DAY_ORDER,
    KNOWN_BLOCKS,
    SPECIAL_DATES,
    isPhysicalRoom,
    formatMin,
    formatDuration,
    formatDayName,
    parseClock,
    formatSemesterLabel,
    formatLocation,
    getFloorGroup,
    sortSessions,
    getSpecialDateNotice,
    roomStatus,
    compareRoomsByLongestFree,
  };
});
