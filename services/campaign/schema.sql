create table if not exists campaigns (
  id          uuid primary key,
  dm_id       uuid not null,
  name        text not null,
  description text not null
);

create table if not exists sessions (
  id          uuid primary key,
  campaign_id uuid not null references campaigns,
  dm_id       uuid not null,
  title       text not null,
  starts_at   timestamptz not null,
  seats       int not null,
  seats_taken int not null default 0,
  min_level   int not null,
  max_level   int not null,
  status      text not null default 'OPEN',   -- OPEN, RUNNING, FINISHED, CANCELLED
  version     int not null default 1,
  check (seats_taken between 0 and seats)
);

create table if not exists enrollments (
  id           uuid primary key,
  session_id   uuid not null references sessions,
  user_id      uuid not null,
  character_id uuid not null,
  character    jsonb,                         -- snapshot received when it was locked
  state        text not null default 'PENDING', -- PENDING, CONFIRMED, REJECTED, LEFT
  reason       text,
  version      int not null default 1
);
-- Pressing "join" twice must not take two seats.
create unique index if not exists one_active_enrollment
  on enrollments (session_id, character_id) where state in ('PENDING', 'CONFIRMED');
