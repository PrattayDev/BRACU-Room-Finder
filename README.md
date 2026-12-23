# BRACU Room Finder — full stack

Real room availability for BRAC University. No mock data: the backend
parses BRACU's own published Class Schedule PDF into Supabase and serves
live room availability checked against the current time in Dhaka, with a
crowd-confirmed student report layer.

```
public/index.html          The frontend shell (static, no build step)
public/css/styles.css      Stylesheet
public/js/fallback-data.js Embedded Summer 2026 offline fallback slice
public/js/room-logic.js    Pure room availability, sorting, and holiday logic
public/js/app.js           Frontend UI controller
api/rooms.js               GET  — rooms, sessions, sync metadata, confirmed reports
api/report.js              POST — rate-limited crowdsourced status reports
api/admin-auth.js          POST — server-side admin passcode verification
api/admin-reports.js       GET/DELETE — admin report list and resolution
api/sync.js                Protected sync endpoint (requires CRON_SECRET)
lib/semester.js            Detects current/next semester using real BRACU dates
lib/scraper.js             Fetches schedule page + PDF from bracu.ac.bd
lib/parser.js              Parses raw PDF text into unique physical sessions
lib/db.js                  Supabase read/write helpers (atomic RPC replacement)
local-sync/                Headless-Chrome sync script (workaround for Cloudflare)
supabase/schema.sql        Database tables, unique index, and atomic RPC function
tests/                     Unit tests (`npm test`)
```

## 1. Set up Supabase (5 min)

1. Create a free project at [supabase.com](https://supabase.com)
2. Open the **SQL Editor** and run everything in `supabase/schema.sql`
   (safe to re-run on an existing database — it also installs the unique
   session index and the atomic `replace_semester_sessions` SQL function)
3. Go to **Project Settings → API** and copy:
   - `Project URL` → `SUPABASE_URL`
   - `service_role` key (not `anon`) → `SUPABASE_SERVICE_ROLE_KEY`

The service role key can write past Row Level Security — that's required
for the sync job. It must **never** be exposed to the frontend; it only
lives in the backend's environment variables.

## 2. Deploy to Vercel

1. Push this repository to GitHub
2. Import it at [vercel.com/new](https://vercel.com/new) — Vercel
   auto-detects the `api/` functions and serves `public/` statically,
   no framework config needed
3. In **Project Settings → Environment Variables**, add:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `CRON_SECRET` — **required** long random string (`/api/sync` refuses all requests if unset)
   - `ADMIN_PASSCODE` — **required** passcode for the `#admin` dashboard
   - `REPORT_IP_SALT` — optional random salt for `/api/report` IP rate-limit hashing
   - `SYNC_ALERT_WEBHOOK_URL` — optional Discord/Slack webhook URL for sync failure alerts
4. Deploy

## 3. Syncing schedule data (Cloudflare note)

`bracu.ac.bd` sits behind a Cloudflare JavaScript challenge ("Just a
moment..."), which currently blocks plain server-side `fetch()` calls
from Vercel's daily cron job.

Until BRACU provides direct permission or a data feed, updates are synced
using the headless-Chrome script in [`local-sync/`](local-sync/README.md)
(run manually when a new semester schedule is published, or scheduled
weekly on a PC via Windows Task Scheduler). Set `SYNC_ALERT_WEBHOOK_URL`
if you want an alert whenever a sync fails or is blocked.

Every sync replaces a semester's sessions inside a single PostgreSQL
transaction (`replace_semester_sessions`), deduplicates repeated PDF
rows, and leaves out non-physical rooms such as `"Online"`.

## 4. Running tests

```bash
npm test
npm run test:parser
```

## Known limitations, stated plainly

- **Cloudflare blocks serverless scraping.** Vercel's `/api/sync` cron
  remains in place for if/when BRACU allows direct access, but day-to-day
  updates currently rely on `local-sync/`. The site shows a "Last updated"
  timestamp in the banner and Admin dashboard.
- **No live occupancy feed exists.** The published PDF is a weekly
  semester timetable. Unscheduled changes (a class ending early, a locked
  room, maintenance) take effect for ~1 hour once 3 distinct students
  confirm them via `/api/report`.
- **Holidays and exam weeks** are tracked in `SPECIAL_DATES` inside
  `public/js/room-logic.js` and surfaced as a notice banner when active.
- **Room capacity, AC, and projector info aren't in BRACU's PDF.**
- **Faculty appear only as BRACU's internal initials** (e.g. "SHO").
