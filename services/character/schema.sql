create table if not exists characters (
  id         uuid primary key,
  user_id    uuid not null,
  name       text not null,
  race       text not null,
  class      text not null,
  abilities  jsonb not null,
  xp         int not null default 0,
  level      int not null default 1,
  -- A hero can sit at one table at a time. Holds the enrollment that owns the lock.
  locked_by  uuid,
  session_id uuid
);
create index if not exists characters_user on characters (user_id);
