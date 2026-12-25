-- Transactional outbox: messages are stored in the same transaction as the
-- business change, and a relay publishes them afterwards.
create table if not exists outbox (
  seq            bigint generated always as identity primary key,
  id             uuid not null unique,
  type           text not null,
  correlation_id text not null,
  occurred_at    timestamptz not null,
  data           jsonb not null,
  sent_at        timestamptz
);
create index if not exists outbox_unsent on outbox (seq) where sent_at is null;

-- Idempotent consumer: a message id can be inserted only once, so a redelivered
-- message is recognised and skipped.
create table if not exists inbox (
  id          uuid primary key,
  received_at timestamptz not null default now()
);
