/* ---------- Live backend config ----------
   Leave API_BASE as '' when served from the same domain as the Vercel API.
   If /api/rooms can't be reached, the app falls back to FALLBACK_SCHEDULE. */
const API_BASE = "";
const FEEDBACK_FORM_URL = "https://forms.gle/w54DiZ7tmZXeUcGv5";
const FAVORITES_STORAGE_KEY = "bracu_favorites";
const OPEN_FLOORS_STORAGE_KEY = "bracu_open_floors";
const REPORT_THRESHOLD = 3;

const {
  formatMin,
  formatDayName,
  formatSemesterLabel,
  formatLocation,
  getFloorGroup,
  sortSessions,
  getSpecialDateNotice,
  isPhysicalRoom,
  roomStatus,
  compareRoomsByLongestFree,
} = window.BracuLogic;

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

function escapeHtml(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

document.getElementById("feedbackLink").href = FEEDBACK_FORM_URL;

let rooms = [];
let buildings = [];
let LIVE_MODE = false;
let CURRENT_SEMESTER = null;
let REQUESTED_SEMESTER = null;
let IS_FALLBACK_SEMESTER = false;
let LAST_SYNCED_AT = null;
let PUBLISHED_AT = null;
let LIVE_PDF_URL = null;

/* ---------- Persistent Favorites & Open Floors (localStorage) ---------- */
function loadSavedFavorites() {
  try {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr) : new Set();
  } catch (err) {
    return new Set();
  }
}

function saveFavorites(roomList) {
  try {
    const ids = roomList.filter((r) => r.favorite).map((r) => r.id);
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(ids));
  } catch (err) {
    /* ignore storage errors */
  }
}

function loadOpenFloors() {
  try {
    const raw = localStorage.getItem(OPEN_FLOORS_STORAGE_KEY);
    if (!raw) return null; // null means no preference saved yet -> open first floor
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr) : null;
  } catch (err) {
    return null;
  }
}

function saveOpenFloors(floorSet) {
  try {
    localStorage.setItem(
      OPEN_FLOORS_STORAGE_KEY,
      JSON.stringify(Array.from(floorSet)),
    );
  } catch (err) {
    /* ignore */
  }
}

let savedOpenFloors = loadOpenFloors();

function hydrateRooms(rawRooms) {
  const savedFavs = loadSavedFavorites();
  return (rawRooms || [])
    .filter((r) => isPhysicalRoom(r.id))
    .map((r) => ({
      ...r,
      favorite: savedFavs.has(r.id),
      reports: r.reports || { occupied: 0, empty: 0, locked: 0, maintenance: 0 },
      confirmedReport: r.confirmedReport || null,
    }));
}

function deriveRoomsFromFlatSessions(sessions) {
  const map = new Map();
  (sessions || []).forEach((s) => {
    if (!isPhysicalRoom(s.room_raw)) return;
    if (!map.has(s.room_raw)) {
      map.set(s.room_raw, {
        id: s.room_raw,
        building: s.building,
        room_no: s.room_no,
        type: s.room_type,
        sessions: [],
      });
    }
    map.get(s.room_raw).sessions.push(s);
  });
  return hydrateRooms(Array.from(map.values()));
}

async function loadData() {
  try {
    const res = await fetch(`${API_BASE}/api/rooms`, { cache: "no-store" });
    if (!res.ok) throw new Error(`API returned ${res.status}`);
    const data = await res.json();
    if (!data.rooms || !data.rooms.length) {
      throw new Error("API returned no rooms");
    }
    rooms = hydrateRooms(data.rooms);
    CURRENT_SEMESTER = data.semesterCode;
    REQUESTED_SEMESTER = data.requestedSemester || data.semesterCode;
    IS_FALLBACK_SEMESTER = Boolean(data.isFallbackSemester);
    LAST_SYNCED_AT = data.lastSyncedAt || null;
    PUBLISHED_AT = data.publishedAt || null;
    LIVE_PDF_URL = data.pdfUrl || null;
    LIVE_MODE = true;
  } catch (err) {
    console.warn(
      "[bracu-room-finder] Live API unavailable, using embedded snapshot:",
      err.message,
    );
    rooms = deriveRoomsFromFlatSessions(FALLBACK_SCHEDULE);
    CURRENT_SEMESTER = null;
    REQUESTED_SEMESTER = null;
    IS_FALLBACK_SEMESTER = false;
    LAST_SYNCED_AT = null;
    PUBLISHED_AT = null;
    LIVE_PDF_URL = null;
    LIVE_MODE = false;
  }
  buildings = Array.from(
    new Set(rooms.map((r) => r.building).filter(Boolean)),
  ).sort();
}

function getReporterToken() {
  try {
    let t = localStorage.getItem("bracu_reporter_token");
    if (!t) {
      t = crypto.randomUUID();
      localStorage.setItem("bracu_reporter_token", t);
    }
    return t;
  } catch (err) {
    return "session-" + Math.random().toString(36).slice(2) + Date.now();
  }
}
const REPORTER_TOKEN = getReporterToken();

/* ---------- Bangladesh live clock & custom day/time picker ---------- */
function dhakaNow() {
  const nowDate = new Date();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(nowDate);
  const map = {};
  parts.forEach((p) => (map[p.type] = p.value));
  const day = map.weekday.toUpperCase();
  const hour = parseInt(map.hour, 10) % 24;
  const minutes = hour * 60 + parseInt(map.minute, 10);
  const dateStr = `${map.year}-${map.month}-${map.day}`;
  return {
    day,
    minutes,
    dateStr,
    nowMs: nowDate.getTime(),
    isCustomTime: false,
    label: `${map.weekday} · ${formatMin(minutes)} (Dhaka)`,
  };
}

function formatDateTime(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Dhaka",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
}

function formatShortDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Dhaka",
    month: "short",
    day: "numeric",
  }).format(d);
}

function statusLabel(st) {
  if (typeof st === "string") {
    return st === "avail"
      ? "Available"
      : st === "occ"
        ? "Occupied"
        : "Starting soon";
  }
  if (st.override) {
    if (st.override.type === "locked") return "Locked (reported)";
    if (st.override.type === "maintenance") return "Maintenance (reported)";
    if (st.override.type === "occupied") return "Occupied (reported)";
    if (st.override.type === "empty") return "Available (reported)";
  }
  return statusLabel(st.status);
}

function showToast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._tm);
  t._tm = setTimeout(() => t.classList.remove("show"), 2600);
}

let state = {
  view: "rooms",
  search: "",
  availableNow: true,
  freeAtLeastHour: false,
  building: "",
  type: "",
  sortMode: "floor", // "floor" | "longest"
  timeMode: "now", // "now" | "custom"
  customDay: "SUNDAY",
  customMinutes: 14 * 60, // 2:00 PM
};

function activeClock() {
  if (state.timeMode === "custom") {
    return {
      day: state.customDay,
      minutes: state.customMinutes,
      dateStr: null,
      nowMs: Date.now(),
      isCustomTime: true,
      label: `${formatDayName(state.customDay)} · ${formatMin(state.customMinutes)}`,
    };
  }
  return dhakaNow();
}

function populateTimeOptions() {
  const sel = $("#pickTimeSelect");
  sel.innerHTML = "";
  for (let m = 8 * 60; m <= 21 * 60 + 30; m += 30) {
    const o = document.createElement("option");
    o.value = String(m);
    o.textContent = formatMin(m);
    sel.appendChild(o);
  }
  sel.value = String(state.customMinutes);
}

const fBuilding = $("#fBuilding");

function populateBuildingFilter() {
  const currentVal = state.building;
  fBuilding.innerHTML = '<option value="">All floors</option>';
  buildings.forEach((b) => {
    const o = document.createElement("option");
    o.value = b;
    o.textContent = formatLocation(b).short;
    fBuilding.appendChild(o);
  });
  fBuilding.value = buildings.includes(currentVal) ? currentVal : "";
}

function updatePageHeading(clock) {
  const label = LIVE_MODE
    ? formatSemesterLabel(CURRENT_SEMESTER)
    : "Summer 2026 (offline)";
  const brandSub = $("#brandSubText");
  if (brandSub) {
    brandSub.textContent = LIVE_MODE
      ? `BRACU ${label} schedule`
      : `Offline ${label}`;
  }

  const titleEl = $("#pageTitle");
  if (titleEl) {
    titleEl.textContent = clock.isCustomTime
      ? `Which rooms are free on ${formatDayName(clock.day)} at ${formatMin(clock.minutes)}?`
      : "Which rooms are free right now?";
  }

  const availChip = $('[data-filter="availableNow"]');
  if (availChip) {
    availChip.textContent = clock.isCustomTime ? "🟢 Free then" : "🟢 Free now";
  }
}

function renderDataBanner() {
  const noticeEl = $("#specialNotice");
  const now = dhakaNow();
  const special = getSpecialDateNotice(now.dateStr);
  const notices = [];

  if (LIVE_MODE && IS_FALLBACK_SEMESTER && REQUESTED_SEMESTER) {
    notices.push(
      `<b>Showing ${escapeHtml(formatSemesterLabel(CURRENT_SEMESTER))} schedule:</b> ${escapeHtml(formatSemesterLabel(REQUESTED_SEMESTER))} hasn't been synced yet.`,
    );
  }
  if (special) {
    notices.push(`<b>Schedule notice:</b> ${escapeHtml(special.message)}`);
  }

  if (notices.length) {
    noticeEl.innerHTML = notices.join("<br>");
    noticeEl.style.display = "";
  } else {
    noticeEl.style.display = "none";
    noticeEl.innerHTML = "";
  }

  const sourceHref = LIVE_PDF_URL || DATA_SOURCE_URL;
  const shortUpdated = formatShortDate(LAST_SYNCED_AT || PUBLISHED_AT);
  const fullUpdated = formatDateTime(LAST_SYNCED_AT || PUBLISHED_AT);

  if (LIVE_MODE) {
    const semLabel = escapeHtml(formatSemesterLabel(CURRENT_SEMESTER));
    const updatedPart = shortUpdated
      ? ` · Updated ${escapeHtml(shortUpdated)}`
      : "";
    $("#dataBanner").innerHTML = `
      <div class="databanner-row">
        <span><b>${semLabel}</b>${updatedPart}</span>
        <span aria-hidden="true">·</span>
        <button type="button" class="linkbtn" id="aboutDataToggle" aria-expanded="false" aria-controls="aboutDataDetails">About this data</button>
      </div>
      <div class="about-details" id="aboutDataDetails" hidden>
        Reading from BRACU's official <a href="${escapeHtml(sourceHref)}" target="_blank" rel="noopener">Class Schedule PDF</a>${fullUpdated ? ` (last synced ${escapeHtml(fullUpdated)} Dhaka time)` : ""}. Updates are synced by the maintainer because BRACU's Cloudflare blocks automated server scraping. "Free" means no class is scheduled; buildings may still be closed outside campus hours. Live student reports override status for ~1 hour after ${REPORT_THRESHOLD} confirmations.
      </div>`;
  } else {
    $("#dataBanner").innerHTML = `
      <div class="databanner-row">
        <span><b>Offline snapshot (Summer 2026)</b> · ${rooms.length} rooms</span>
        <span aria-hidden="true">·</span>
        <button type="button" class="linkbtn" id="aboutDataToggle" aria-expanded="false" aria-controls="aboutDataDetails">About this data</button>
      </div>
      <div class="about-details" id="aboutDataDetails" hidden>
        Live backend not reachable. Showing an embedded slice of BRACU's <a href="${escapeHtml(DATA_SOURCE_URL)}" target="_blank" rel="noopener">Summer 2026 Class Schedule</a> (published ${escapeHtml(DATA_PUBLISHED)}, ${FALLBACK_SCHEDULE.length} sessions).
      </div>`;
  }

  const toggleBtn = $("#aboutDataToggle");
  const detailsEl = $("#aboutDataDetails");
  if (toggleBtn && detailsEl) {
    toggleBtn.onclick = () => {
      const open = detailsEl.hidden;
      detailsEl.hidden = !open;
      toggleBtn.setAttribute("aria-expanded", String(open));
    };
  }
}

function renderStats(clock) {
  const statuses = rooms.map((r) => roomStatus(r, clock).status);
  const avail = statuses.filter((s) => s === "avail").length;
  const occ = statuses.filter((s) => s === "occ").length;
  const soon = statuses.filter((s) => s === "soon").length;
  $("#statStrip").innerHTML = `
    <span class="stat-inline g"><b>${avail}</b> free</span>
    <span class="stat-sep" aria-hidden="true">·</span>
    <span class="stat-inline r"><b>${occ}</b> occupied</span>
    <span class="stat-sep" aria-hidden="true">·</span>
    <span class="stat-inline a"><b>${soon}</b> starting soon</span>
  `;
}

function roomCard(room, clock) {
  const st = roomStatus(room, clock);
  const ledClass = st.status;

  let secondaryLine = "";
  if (st.overrideNote) {
    secondaryLine = st.overrideNote;
  } else if (st.status === "occ" && st.session) {
    secondaryLine = `${st.session.course} sec ${st.session.section}${st.session.faculty ? " · " + st.session.faculty : ""}`;
  } else if (st.status === "soon" && st.session) {
    secondaryLine = `Next: ${st.session.course} sec ${st.session.section} at ${st.freeUntil}`;
  } else if (st.next) {
    secondaryLine = `Next: ${st.next.course} sec ${st.next.section} — ${st.next.day.slice(0, 3)} ${st.next.start}`;
  } else {
    secondaryLine = "No more classes scheduled this week";
  }

  return `
  <article class="card" data-id="${escapeHtml(room.id)}">
    <div class="card-top">
      <button type="button" class="card-trigger" data-open-room="${escapeHtml(room.id)}" aria-label="View details for room ${escapeHtml(room.id)}, ${escapeHtml(st.summaryText)}">
        <span class="plate mono"><span class="led ${ledClass}" aria-hidden="true"></span>${escapeHtml(room.id)}</span>
      </button>
      <button type="button" class="favbtn ${room.favorite ? "on" : ""}" data-fav="${escapeHtml(room.id)}" title="${room.favorite ? "Remove from favorites" : "Add to favorites"}" aria-label="${room.favorite ? "Remove" : "Add"} ${escapeHtml(room.id)} ${room.favorite ? "from" : "to"} favorites" aria-pressed="${room.favorite ? "true" : "false"}">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="${room.favorite ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 17.3 5.8 21l1.6-7L2 9.3l7.1-.6L12 2l2.9 6.7 7.1.6-5.4 4.7 1.6 7Z"/></svg>
      </button>
    </div>
    <div class="card-summary ${ledClass}">${escapeHtml(st.summaryText)}</div>
    <div class="card-meta"><span>${escapeHtml(formatLocation(room.building).short)}</span><span>${escapeHtml(room.type || "Room")}</span></div>
    <div class="card-next">${escapeHtml(secondaryLine)}</div>
  </article>`;
}

function matchesFilters(room, clock) {
  if (state.search) {
    const q = state.search.toLowerCase();
    const hay =
      `${room.id} ${room.building || ""} ${formatLocation(room.building).short} ${room.type || ""} ${room.sessions.map((s) => s.course).join(" ")}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  const st = roomStatus(room, clock);
  if (state.availableNow && st.status !== "avail") {
    return false;
  }
  if (state.freeAtLeastHour) {
    if (st.status !== "avail") return false;
    if (!st.freeRestOfDay && st.freeMinutes < 60) return false;
  }
  if (state.building && room.building !== state.building) return false;
  if (state.type && room.type !== state.type) return false;
  return true;
}

function renderRooms() {
  const clock = activeClock();
  $("#clockChip").textContent = clock.label;
  updatePageHeading(clock);
  renderStats(clock);

  const list = rooms
    .filter((r) => matchesFilters(r, clock))
    .sort((a, b) => compareRoomsByLongestFree(a, b, clock));

  const container = $("#roomListContainer");
  if (list.length === 0) {
    container.innerHTML = `<div class="grid"><div class="empty"><h3>No rooms match those filters</h3><p>Try turning off a filter or picking another time.</p></div></div>`;
    return;
  }

  if (state.sortMode === "longest") {
    container.innerHTML = `<div class="grid">${list.map((r) => roomCard(r, clock)).join("")}</div>`;
    return;
  }

  // Group rooms by floor with collapsible <details> sections
  const groups = new Map();
  for (const r of list) {
    const fg = getFloorGroup(r.building);
    if (!groups.has(fg.key)) {
      groups.set(fg.key, { ...fg, rooms: [] });
    }
    groups.get(fg.key).rooms.push(r);
  }

  const orderedGroups = Array.from(groups.values()).sort((a, b) =>
    a.sortKey.localeCompare(b.sortKey),
  );
  const autoExpandAll = Boolean(state.search || state.building);

  container.innerHTML = `<div class="floor-groups">${orderedGroups
    .map((g, idx) => {
      const freeCount = g.rooms.filter(
        (r) => roomStatus(r, clock).status === "avail",
      ).length;
      const countLabel =
        state.availableNow || state.freeAtLeastHour
          ? `${freeCount} free`
          : `${freeCount} free / ${g.rooms.length}`;
      const isOpen = autoExpandAll
        ? true
        : savedOpenFloors !== null
          ? savedOpenFloors.has(g.key)
          : idx === 0;
      return `
      <details class="floor-group" data-floor-key="${escapeHtml(g.key)}"${isOpen ? " open" : ""}>
        <summary>
          <span>${escapeHtml(g.label)}<span class="floor-group-count">· ${escapeHtml(countLabel)}</span></span>
        </summary>
        <div class="floor-group-body">
          <div class="grid">${g.rooms.map((r) => roomCard(r, clock)).join("")}</div>
        </div>
      </details>`;
    })
    .join("")}</div>`;

  if (!autoExpandAll) {
    container.querySelectorAll("details.floor-group").forEach((det) => {
      det.addEventListener("toggle", () => {
        if (savedOpenFloors === null) {
          savedOpenFloors = new Set();
          container.querySelectorAll("details.floor-group[open]").forEach((d) =>
            savedOpenFloors.add(d.dataset.floorKey),
          );
        } else if (det.open) {
          savedOpenFloors.add(det.dataset.floorKey);
        } else {
          savedOpenFloors.delete(det.dataset.floorKey);
        }
        saveOpenFloors(savedOpenFloors);
      });
    });
  }
}

function renderFavorites() {
  const clock = activeClock();
  const list = rooms
    .filter((r) => r.favorite)
    .sort((a, b) => compareRoomsByLongestFree(a, b, clock));
  const grid = $("#favGrid");
  grid.innerHTML =
    list.length === 0
      ? `<div class="empty"><h3>No favorites yet</h3><p>Star a room from the Rooms tab and it'll stay saved here on this device.</p></div>`
      : list.map((r) => roomCard(r, clock)).join("");
}

function renderMap() {
  const clock = activeClock();
  const floorMap = new Map();

  for (const b of buildings) {
    const fg = getFloorGroup(b);
    if (!floorMap.has(fg.key)) {
      floorMap.set(fg.key, { ...fg, zones: [] });
    }
    floorMap.get(fg.key).zones.push(b);
  }

  const orderedFloors = Array.from(floorMap.values()).sort((a, b) =>
    a.sortKey.localeCompare(b.sortKey),
  );

  $("#mapGrid").innerHTML = orderedFloors
    .map((fl) => {
      const boxes = fl.zones
        .map((b) => {
          const brooms = rooms.filter((r) => r.building === b);
          const avail = brooms.filter(
            (r) => roomStatus(r, clock).status === "avail",
          ).length;
          const ratio = brooms.length ? avail / brooms.length : 0;
          const availClass =
            avail === 0
              ? "avail-none"
              : ratio >= 0.5
                ? "avail-high"
                : "avail-mid";
          const statusWord = clock.isCustomTime ? "free" : "open now";
          return `<button type="button" class="bldg ${availClass}" data-building="${escapeHtml(b)}" aria-label="${escapeHtml(formatLocation(b).long)}, ${avail} of ${brooms.length} ${statusWord}">
            <div class="code mono">${escapeHtml(b)}</div>
            <div class="foot" style="margin-top:0;margin-bottom:6px;">${escapeHtml(formatLocation(b).short)}</div>
            <div class="foot foot-count">${avail}/${brooms.length} ${statusWord}</div>
          </button>`;
        })
        .join("");

      return `
      <section class="map-floor">
        <h2 class="map-floor-title">${escapeHtml(fl.label)}</h2>
        <div class="mapgrid">${boxes}</div>
      </section>`;
    })
    .join("");
}

/* ---------- Admin dashboard ---------- */
let mockReportQueue = [];
let liveReports = [];
let adminUnlocked = false;

function getAdminPasscode() {
  try {
    return sessionStorage.getItem("bracu_admin_passcode") || "";
  } catch (err) {
    return "";
  }
}
function setAdminPasscode(p) {
  try {
    sessionStorage.setItem("bracu_admin_passcode", p);
  } catch (err) {
    /* ignore */
  }
}

async function tryUnlockAdmin(passcode) {
  try {
    const res = await fetch(`${API_BASE}/api/admin-auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode }),
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      setAdminPasscode(passcode);
      adminUnlocked = true;
      return { ok: true };
    }
    return { ok: false, error: data.error || "Incorrect passcode." };
  } catch (err) {
    showToast("Could not reach the server to check the passcode.");
    return { ok: false, error: "Server unreachable." };
  }
}

async function fetchLiveReports() {
  if (!LIVE_MODE || !CURRENT_SEMESTER) {
    liveReports = [];
    return;
  }
  try {
    const res = await fetch(
      `${API_BASE}/api/admin-reports?semester=${encodeURIComponent(CURRENT_SEMESTER)}`,
      {
        headers: { "x-admin-passcode": getAdminPasscode() },
      },
    );
    if (res.status === 401) {
      adminUnlocked = false;
      return;
    }
    const data = await res.json();
    liveReports = data.reports || [];
  } catch (err) {
    liveReports = [];
  }
}

async function dismissAdminReport(roomRaw, reportType) {
  if (!LIVE_MODE || !CURRENT_SEMESTER) return;
  try {
    const res = await fetch(`${API_BASE}/api/admin-reports`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        "x-admin-passcode": getAdminPasscode(),
      },
      body: JSON.stringify({
        semesterCode: CURRENT_SEMESTER,
        roomRaw,
        reportType,
      }),
    });
    if (res.ok) {
      showToast(`Resolved ${reportType} report for ${roomRaw}`);
      await loadData();
      renderAll();
    } else {
      showToast("Failed to resolve report.");
    }
  } catch (err) {
    showToast("Could not reach server to resolve report.");
  }
}

async function renderAdmin() {
  if (state.view !== "admin") return;

  if (!adminUnlocked && getAdminPasscode()) {
    const check = await tryUnlockAdmin(getAdminPasscode());
    adminUnlocked = check.ok;
  }

  if (!adminUnlocked) {
    $("#adminLock").style.display = "";
    $("#adminContent").style.display = "none";
    return;
  }
  $("#adminLock").style.display = "none";
  $("#adminContent").style.display = "";

  if (LIVE_MODE) await fetchLiveReports();

  const totalSessions = rooms.reduce((sum, r) => sum + r.sessions.length, 0);
  $("#adminStats").innerHTML = `
    <div class="stat"><div class="n">${totalSessions}</div><div class="l">${LIVE_MODE ? "Sessions synced" : "Sessions (offline slice)"}</div></div>
    <div class="stat"><div class="n">${rooms.length}</div><div class="l">Distinct rooms found</div></div>
    <div class="stat"><div class="n">${buildings.length}</div><div class="l">Floors/zones covered</div></div>
    <div class="stat ${LIVE_MODE ? "g" : "r"}"><div class="n">${LIVE_MODE ? "Live" : "Offline"}</div><div class="l">Backend connection</div></div>
  `;

  let reportsHTML;
  if (LIVE_MODE) {
    reportsHTML = liveReports.length
      ? liveReports
          .map(
            (r) => `
      <tr>
        <td class="mono">${escapeHtml(r.room)}</td>
        <td>${escapeHtml(r.type)}</td>
        <td>${r.uniqueReporters}/${REPORT_THRESHOLD} confirmations</td>
        <td style="color:var(--muted); font-size:11.5px;">
          ${escapeHtml(new Date(r.latest).toLocaleTimeString())}
          <button type="button" class="dismissbtn" data-dismiss-room="${escapeHtml(r.room)}" data-dismiss-type="${escapeHtml(r.type)}" style="margin-left:6px">Resolve</button>
        </td>
      </tr>`,
          )
          .join("")
      : `<tr><td colspan="4" style="color:var(--muted)">No active student reports in the last 24 hours.</td></tr>`;
  } else {
    reportsHTML = mockReportQueue.length
      ? mockReportQueue
          .map(
            (q) => `
      <tr><td class="mono">${escapeHtml(q.room)}</td><td>${escapeHtml(q.type)}</td>
      <td>${q.status === "pending" ? '<span class="tag pending">Pending</span>' : '<span class="tag ok">Resolved</span>'}</td>
      <td>—</td></tr>`,
          )
          .join("")
      : `<tr><td colspan="4" style="color:var(--muted)">No student reports yet in this session.</td></tr>`;
  }

  const lastUpdated = formatDateTime(LAST_SYNCED_AT) || "Unknown";
  $("#adminMain").innerHTML = `
    <div class="panel">
      <div class="section-title" style="margin-top:0">Data sync</div>
      <div class="detail-row"><span class="k">Connection</span><span class="v">${LIVE_MODE ? "🟢 Live backend" : "🔴 Offline snapshot"}</span></div>
      <div class="detail-row"><span class="k">Semester</span><span class="v">${escapeHtml(CURRENT_SEMESTER ? formatSemesterLabel(CURRENT_SEMESTER) : "(embedded slice)")}</span></div>
      <div class="detail-row"><span class="k">Last synced</span><span class="v">${escapeHtml(lastUpdated)}</span></div>
      <div class="detail-row"><span class="k">Source</span><span class="v"><a href="${escapeHtml(LIVE_PDF_URL || DATA_SOURCE_URL)}" target="_blank" rel="noopener" style="color:var(--primary)">bracu.ac.bd</a></span></div>
      <div class="detail-row"><span class="k">Refresh method</span><span class="v">Local browser sync (Cloudflare blocks Vercel cron)</span></div>
      <div class="detail-row"><span class="k">Realtime layer</span><span class="v">Student confirmation (${REPORT_THRESHOLD} reports, 1h expiry)</span></div>
    </div>
    <div class="panel">
      <div class="section-title" style="margin-top:0">${LIVE_MODE ? "Student reports (last 24h)" : "Student reports (this session)"}</div>
      <table><thead><tr><th>Room</th><th>Report</th><th>Status</th><th>Latest</th></tr></thead><tbody>${reportsHTML}</tbody></table>
    </div>`;

  $$("[data-dismiss-room]").forEach((btn) => {
    btn.onclick = () =>
      dismissAdminReport(btn.dataset.dismissRoom, btn.dataset.dismissType);
  });
}

$("#adminUnlockBtn").onclick = async () => {
  const input = $("#adminPasscodeInput");
  const errEl = $("#adminLockError");
  const check = await tryUnlockAdmin(input.value);
  if (check.ok) {
    input.value = "";
    errEl.style.display = "none";
    renderAdmin();
  } else {
    errEl.textContent = check.error || "Incorrect passcode.";
    errEl.style.display = "";
  }
};
$("#adminPasscodeInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("#adminUnlockBtn").click();
});

/* ---------- Native <dialog> Room Modal ---------- */
const roomDialog = $("#roomDialog");

// Safari fallback for closedby="any" light dismiss (Modern Web Guidance)
if (roomDialog && !("closedBy" in HTMLDialogElement.prototype)) {
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    );
  };
  let pressedOutside = false;
  roomDialog.addEventListener("pointerdown", (e) => {
    pressedOutside = outside(e, roomDialog);
  });
  roomDialog.addEventListener("pointerup", (e) => {
    if (pressedOutside && outside(e, roomDialog)) roomDialog.close();
  });
}

function closeModal() {
  if (roomDialog && roomDialog.open) roomDialog.close();
}

function openModal(id) {
  const room = rooms.find((r) => r.id === id);
  if (!room || !roomDialog) return;
  const clock = activeClock();
  const st = roomStatus(room, clock);

  const reportBtns = [
    ["occupied", "Actually occupied"],
    ["empty", "Actually empty"],
    ["locked", "Room is locked"],
    ["maintenance", "Maintenance issue"],
  ]
    .map(
      ([k, label]) =>
        `<button type="button" class="reportbtn" data-report="${k}">${label}<div class="count">${room.reports[k] || 0}/${REPORT_THRESHOLD} confirmations</div></button>`,
    )
    .join("");

  const sortedSessions = sortSessions(room.sessions);
  const scheduleHtml = sortedSessions
    .map(
      (s) =>
        `${escapeHtml(s.day.slice(0, 3))} ${escapeHtml(s.start)}–${escapeHtml(s.end)}: ${escapeHtml(s.course)} sec ${escapeHtml(s.section)}${s.faculty ? " (" + escapeHtml(s.faculty) + ")" : ""}`,
    )
    .join("<br>");

  $("#modalBody").innerHTML = `
    <button type="button" class="iconbtn modal-close" id="closeModal" aria-label="Close room details" autofocus>✕</button>
    <span class="plate mono"><span class="led ${st.status}" aria-hidden="true"></span>${escapeHtml(room.id)}</span>
    <h1 id="modalTitle" style="margin:12px 0 2px;font-size:21px">${escapeHtml(formatLocation(room.building).long)}</h1>
    <div class="sub">${escapeHtml(room.type || "Room")}</div>
    <div class="detail-row"><span class="k">Status</span><span class="v">${escapeHtml(st.summaryText)}</span></div>
    ${
      st.overrideNote
        ? `<div class="detail-row"><span class="k">Student report</span><span class="v">${escapeHtml(st.overrideNote)}</span></div>`
        : ""
    }
    ${
      st.status === "occ" && st.session
        ? `<div class="detail-row"><span class="k">Current class</span><span class="v">${escapeHtml(st.session.course)} sec ${escapeHtml(st.session.section)}</span></div>
    <div class="detail-row"><span class="k">Faculty</span><span class="v">${escapeHtml(st.session.faculty || "Not listed")}</span></div>
    <div class="detail-row"><span class="k">Frees up at</span><span class="v">${escapeHtml(st.until)}</span></div>`
        : ""
    }
    ${st.status !== "occ" && st.next ? `<div class="detail-row"><span class="k">Next scheduled class</span><span class="v">${escapeHtml(st.next.course)} sec ${escapeHtml(st.next.section)} — ${escapeHtml(st.next.day.slice(0, 3))} ${escapeHtml(st.next.start)}</span></div>` : ""}
    <div class="section-title">This week's schedule (${sortedSessions.length} ${sortedSessions.length === 1 ? "class" : "classes"})</div>
    <div class="schedule-list">${scheduleHtml || "No sessions in this dataset."}</div>
    ${
      clock.isCustomTime
        ? `<div class="section-title">Student reports</div><p style="font-size:12px;color:var(--muted);margin:0">Switch back to <b>Now</b> to submit or view live student reports for this hour.</p>`
        : `<div class="section-title">Report what you see</div><div class="reportgrid">${reportBtns}</div>`
    }
    <button type="button" class="primarybtn" id="favToggle">${room.favorite ? "Remove from favorites" : "★ Add to favorites"}</button>
  `;

  if (!roomDialog.open) {
    roomDialog.showModal();
  }
  const closeBtn = $("#closeModal");
  if (closeBtn) {
    closeBtn.onclick = closeModal;
    closeBtn.focus();
  }

  $("#favToggle").onclick = () => {
    room.favorite = !room.favorite;
    saveFavorites(rooms);
    renderAll();
    openModal(id);
    showToast(room.favorite ? "Added to favorites" : "Removed from favorites");
  };

  $$("[data-report]").forEach((b) => {
    b.onclick = async () => {
      const key = b.dataset.report;
      let confirmed = false;
      let uniqueReporters = (room.reports[key] || 0) + 1;
      let expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

      if (LIVE_MODE && CURRENT_SEMESTER) {
        try {
          const res = await fetch(`${API_BASE}/api/report`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              semesterCode: CURRENT_SEMESTER,
              roomRaw: room.id,
              reportType: key,
              reporterToken: REPORTER_TOKEN,
            }),
          });
          const data = await res.json();
          if (!res.ok) {
            showToast(data.error || "Could not submit report.");
            return;
          }
          confirmed = Boolean(data.confirmed);
          uniqueReporters = data.uniqueReporters;
          if (data.expiresAt) expiresAt = data.expiresAt;
          room.reports[key] = uniqueReporters;
          if (data.alreadyReported && !confirmed) {
            showToast(
              `You already reported this — ${uniqueReporters}/${REPORT_THRESHOLD} confirmations so far`,
            );
            openModal(id);
            return;
          }
        } catch (err) {
          console.warn(
            "[bracu-room-finder] report submit failed, using local-only tally:",
            err.message,
          );
          room.reports[key] = uniqueReporters;
          confirmed = uniqueReporters >= REPORT_THRESHOLD;
        }
      } else {
        room.reports[key] = uniqueReporters;
        confirmed = uniqueReporters >= REPORT_THRESHOLD;
        mockReportQueue.unshift({
          id: "q" + Date.now(),
          room: room.id,
          type: key,
          status: confirmed ? "resolved" : "pending",
        });
      }

      if (confirmed) {
        room.confirmedReport = {
          type: key,
          uniqueReporters,
          confirmedAt: new Date().toISOString(),
          expiresAt,
        };
        showToast(
          `Status updated for ${room.id} (confirmed by ${uniqueReporters} students, valid ~1 hour)`,
        );
        renderAll();
        closeModal();
      } else {
        showToast(
          `Thanks — ${uniqueReporters}/${REPORT_THRESHOLD} confirmations needed`,
        );
        openModal(id);
      }
    };
  });
}

function renderAll() {
  renderRooms();
  renderMap();
  renderFavorites();
  renderAdmin();
}

function isAdminRouteEnabled() {
  return (
    window.location.hash === "#admin" ||
    sessionStorage.getItem("bracu_admin_route_seen") === "1"
  );
}
function checkAdminRoute() {
  if (isAdminRouteEnabled()) {
    $("#navAdminBtn").style.display = "";
    try {
      sessionStorage.setItem("bracu_admin_route_seen", "1");
    } catch (err) {
      /* ignore */
    }
  }
}

function setView(v) {
  if (v === "admin" && !isAdminRouteEnabled()) return;
  state.view = v;
  ["rooms", "map", "favorites", "admin"].forEach(
    (x) => ($("#view-" + x).style.display = x === v ? "" : "none"),
  );
  $$("#nav button").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === v),
  );
  if (v === "admin") renderAdmin();
}
$("#nav").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-view]");
  if (b) setView(b.dataset.view);
});
window.addEventListener("hashchange", checkAdminRoute);

/* ---------- Event delegation for cards, favorites, and map boxes ---------- */
document.body.addEventListener("click", (e) => {
  const fav = e.target.closest("[data-fav]");
  if (fav) {
    e.stopPropagation();
    const r = rooms.find((x) => x.id === fav.dataset.fav);
    if (!r) return;
    r.favorite = !r.favorite;
    saveFavorites(rooms);
    renderAll();
    showToast(r.favorite ? "Added to favorites" : "Removed from favorites");
    return;
  }
  const openBtn = e.target.closest("[data-open-room]");
  if (openBtn) {
    openModal(openBtn.dataset.openRoom);
    return;
  }
  const card = e.target.closest(".card");
  if (card) {
    openModal(card.dataset.id);
    return;
  }
  const bldg = e.target.closest(".bldg");
  if (bldg) {
    state.building = bldg.dataset.building;
    fBuilding.value = state.building;
    setView("rooms");
    renderRooms();
  }
});

/* ---------- Filter, Sort & Time Picker Controls ---------- */
$("#filters").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip[data-filter]");
  if (!chip) return;
  const key = chip.dataset.filter;
  state[key] = !state[key];
  chip.classList.toggle("active", state[key]);
  renderRooms();
});

fBuilding.onchange = () => {
  state.building = fBuilding.value;
  renderRooms();
};
$("#fType").onchange = (e) => {
  state.type = e.target.value;
  renderRooms();
};
$("#searchInput").oninput = (e) => {
  state.search = e.target.value;
  renderRooms();
};

function setSortMode(mode) {
  state.sortMode = mode;
  $("#sortByFloorBtn").classList.toggle("active", mode === "floor");
  $("#sortLongestBtn").classList.toggle("active", mode === "longest");
  renderRooms();
}
$("#sortByFloorBtn").onclick = () => setSortMode("floor");
$("#sortLongestBtn").onclick = () => setSortMode("longest");

function setTimeMode(mode) {
  state.timeMode = mode;
  const isCustom = mode === "custom";
  $("#modeNowBtn").classList.toggle("active", !isCustom);
  $("#modePickBtn").classList.toggle("active", isCustom);
  $("#timePickerBar").hidden = !isCustom;
  if (isCustom) {
    $("#pickDaySelect").value = state.customDay;
    $("#pickTimeSelect").value = String(state.customMinutes);
  }
  renderAll();
}
$("#modeNowBtn").onclick = () => setTimeMode("now");
$("#modePickBtn").onclick = () => {
  if (state.timeMode === "now") {
    const cur = dhakaNow();
    state.customDay = cur.day;
    // Round current time to nearest 30-min slot within 8:00 AM - 9:30 PM
    const rounded = Math.round(cur.minutes / 30) * 30;
    state.customMinutes = Math.min(21 * 60 + 30, Math.max(8 * 60, rounded));
  }
  setTimeMode("custom");
};
$("#backToNowBtn").onclick = () => setTimeMode("now");
$("#pickDaySelect").onchange = (e) => {
  state.customDay = e.target.value;
  renderAll();
};
$("#pickTimeSelect").onchange = (e) => {
  state.customMinutes = parseInt(e.target.value, 10);
  renderAll();
};

function setThemePreference(theme) {
  try {
    localStorage.setItem("bracu_theme", theme);
  } catch (err) {
    /* ignore */
  }
}
$("#darkToggle").onclick = () => {
  document.body.classList.toggle("dark");
  setThemePreference(
    document.body.classList.contains("dark") ? "dark" : "light",
  );
};

setInterval(() => {
  if (state.timeMode !== "now") return;
  if (state.view === "rooms") renderRooms();
  if (state.view === "map") renderMap();
  if (state.view === "favorites") renderFavorites();
}, 30000);

async function init() {
  populateTimeOptions();
  checkAdminRoute();
  await loadData();
  populateBuildingFilter();
  renderDataBanner();
  renderAll();
  if (window.location.hash === "#admin") setView("admin");
}
init();

// Refresh backend data every 5 minutes (favorites and open floors preserved via localStorage).
setInterval(
  async () => {
    const wasLive = LIVE_MODE;
    await loadData();
    populateBuildingFilter();
    renderDataBanner();
    renderAll();
    if (LIVE_MODE && !wasLive) showToast("Connected to live backend");
  },
  5 * 60 * 1000,
);
