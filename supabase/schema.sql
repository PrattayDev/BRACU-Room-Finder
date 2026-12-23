-- BRACU Room Finder schema
-- Run this in the Supabase SQL editor once, before the first sync
-- (safe to re-run on an existing database).

create table if not exists semesters (
  code text primary key,              -- e.g. 'summer-2026'
  pdf_url text,
  published_at timestamptz,
  session_count int,
  failed_line_count int,
  last_synced_at timestamptz
);

create table if not exists sessions (
  id bigint generated always as identity primary key,
  semester_code text not null references semesters(code) on delete cascade,
  sl int,
  course text not null,
  faculty text,
  section text not null,
  day text not null,
  start_time text not null,           -- e.g. '02:00PM' (kept as published; parse client-side)
  end_time text not null,
  room_raw text not null,             -- e.g. '07A-08C'
  building text,
  room_no text,
  room_type text
);

create index if not exists sessions_semester_idx on sessions(semester_code);
create index if not exists sessions_room_idx on sessions(room_raw);
create index if not exists sessions_day_idx on sessions(day);

-- Remove any existing duplicate sessions before creating the unique index
-- (safe no-op on a fresh database).
delete from sessions a
using sessions b
where a.id > b.id
  and a.semester_code = b.semester_code
  and a.course = b.course
  and a.section = b.section
  and a.day = b.day
  and a.start_time = b.start_time
  and a.end_time = b.end_time
  and a.room_raw = b.room_raw;

create unique index if not exists sessions_unique_slot_idx
  on sessions(semester_code, course, section, day, start_time, end_time, room_raw);

-- Atomic replacement of all sessions for a semester in a single transaction.
-- If anything fails during insert, PostgreSQL rolls back the delete too,
-- so the semester is never left empty or partially populated.
create or replace function replace_semester_sessions(
  p_semester_code text,
  p_sessions jsonb
) returns int
language plpgsql
security definer
as $$
declare
  inserted_count int;
begin
  insert into semesters(code)
  values (p_semester_code)
  on conflict (code) do nothing;

  delete from sessions where semester_code = p_semester_code;

  insert into sessions (
    semester_code, sl, course, faculty, section, day,
    start_time, end_time, room_raw, building, room_no, room_type
  )
  select
    p_semester_code,
    (elem->>'sl')::int,
    elem->>'course',
    nullif(elem->>'faculty', ''),
    elem->>'section',
    elem->>'day',
    elem->>'start_time',
    elem->>'end_time',
    elem->>'room_raw',
    nullif(elem->>'building', ''),
    nullif(elem->>'room_no', ''),
    nullif(elem->>'room_type', '')
  from jsonb_array_elements(coalesce(p_sessions, '[]'::jsonb)) as elem
  on conflict (semester_code, course, section, day, start_time, end_time, room_raw) do nothing;

  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$$;

-- Crowdsourced status reports, keyed to a room within a semester.
create table if not exists reports (
  id bigint generated always as identity primary key,
  semester_code text not null references semesters(code) on delete cascade,
  room_raw text not null,
  report_type text not null check (report_type in ('occupied','empty','locked','maintenance')),
  created_at timestamptz not null default now(),
  -- one browser/session shouldn't be able to confirm the same room twice
  -- in a row; enforce that at the application layer using this token.
  reporter_token text,
  -- privacy-preserving salted hash of client IP for server-side rate limiting.
  reporter_ip_hash text,
  -- set when an admin manually dismisses/resolves a report.
  resolved_at timestamptz
);

-- Safe migrations for existing databases created with the earlier schema:
alter table reports add column if not exists reporter_ip_hash text;
alter table reports add column if not exists resolved_at timestamptz;

create index if not exists reports_room_idx on reports(semester_code, room_raw, report_type);
create index if not exists reports_recent_idx on reports(semester_code, created_at desc);
create index if not exists reports_ip_idx on reports(reporter_ip_hash, created_at desc);

-- Row Level Security: sessions and semesters are public read-only data;
-- writes only happen from the sync job using the service role key
-- (which bypasses RLS), so anon/public gets read-only access.
alter table semesters enable row level security;
alter table sessions enable row level security;
alter table reports enable row level security;

drop policy if exists "public read semesters" on semesters;
drop policy if exists "public read sessions" on sessions;
drop policy if exists "public read reports" on reports;
drop policy if exists "public can insert reports" on reports;

create policy "public read semesters" on semesters for select using (true);
create policy "public read sessions" on sessions for select using (true);
create policy "public read reports" on reports for select using (true);
create policy "public can insert reports" on reports for insert with check (true);
