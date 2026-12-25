-- The read model. Everything here is a copy built from events, shaped for the
-- screens; the services that sent the events stay the owners of the data.
create table if not exists users (
  id   uuid primary key,
  name text not null
);
create table if not exists campaigns (
  id          uuid primary key,
  dm_id       uuid not null,
  name        text not null,
  description text not null
);
create table if not exists sessions (
  id          uuid primary key,
  campaign_id uuid not null,
  dm_id       uuid not null,
  title       text not null,
  starts_at   timestamptz not null,
  seats       int not null,
  seats_taken int not null,
  min_level   int not null,
  max_level   int not null,
  status      text not null,
  version     int not null
);
create table if not exists enrollments (
  id           uuid primary key,
  session_id   uuid not null,
  user_id      uuid not null,
  character_id uuid not null,
  state        text not null,
  reason       text,
  version      int not null
);
create index if not exists enrollments_session on enrollments (session_id);
create table if not exists heroes (
  id      uuid primary key,
  user_id uuid not null,
  name    text not null,
  race    text not null,
  class   text not null,
  level   int not null,
  xp      int not null
);
create table if not exists timeline (
  message_id  uuid primary key,
  session_id  uuid not null,
  occurred_at timestamptz not null,
  type        text not null,
  data        jsonb not null
);
create index if not exists timeline_session on timeline (session_id, occurred_at);
