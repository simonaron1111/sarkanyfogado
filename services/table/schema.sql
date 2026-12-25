-- Event sourcing: there is no "table state" table. The state of a game is
-- rebuilt by replaying its events in order.
create table if not exists events (
  table_id    uuid not null,
  seq         int not null,
  occurred_at timestamptz not null default clock_timestamp(),
  event       jsonb not null,
  -- Two writers that read the same state both try to write the same seq.
  -- Only one succeeds; the other has to look again (optimistic concurrency).
  primary key (table_id, seq)
);
