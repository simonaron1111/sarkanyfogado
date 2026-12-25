import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import amqp from 'amqplib';
import { pool, tx, type Db } from './db.ts';
import { log } from './log.ts';

const EXCHANGE = 'sarkanyfogado';
const DEAD_LETTER_EXCHANGE = 'sarkanyfogado.dead';
const MAX_ATTEMPTS = 5;

export interface Message {
  id: string;
  type: string;
  /** Ties together every message of one business process (session or enrollment id). */
  correlationId: string;
  occurredAt: string;
  data: any;
}

export type Handler = (db: Db, message: Message) => Promise<void>;
/** Routing pattern -> handler. `*` stands for exactly one word. */
export type Handlers = Record<string, Handler>;

let relayWanted = false;
let connected = false;
export const isConnected = () => connected;

/** Stores a message in the outbox. Must be called inside the business transaction. */
export async function send(db: Db, type: string, correlationId: string, data: unknown): Promise<void> {
  await db.query(
    'insert into outbox (id, type, correlation_id, occurred_at, data) values ($1, $2, $3, clock_timestamp(), $4)',
    [randomUUID(), type, correlationId, JSON.stringify(data)],
  );
  relayWanted = true;
}

export function matches(pattern: string, type: string): boolean {
  const p = pattern.split('.');
  const t = type.split('.');
  return p.length === t.length && p.every((word, i) => word === '*' || word === t[i]);
}

/** Connects, consumes and relays; reconnects forever if the broker goes away. */
export async function runMessaging(service: string, handlers: Handlers, stop: AbortSignal): Promise<void> {
  while (!stop.aborted) {
    try {
      await session(service, handlers, stop);
    } catch (e) {
      log('broker unavailable, retrying', { error: (e as Error).message });
    }
    connected = false;
    if (!stop.aborted) await sleep(2000);
  }
}

async function session(service: string, handlers: Handlers, stop: AbortSignal): Promise<void> {
  const connection = await amqp.connect(process.env.AMQP_URL!, { timeout: 5000 });
  let closed = false;
  connection.on('error', () => {}); // 'close' always follows
  connection.on('close', () => { closed = true; });
  try {
    const channel = await connection.createConfirmChannel();
    channel.on('error', (e: Error) => { log('channel error', { error: e.message }); closed = true; });

    await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
    await channel.assertExchange(DEAD_LETTER_EXCHANGE, 'direct', { durable: true });
    // One queue per service: its replicas share the work (competing consumers),
    // while different services each receive their own copy (publish/subscribe).
    const quorum = { durable: true, arguments: { 'x-queue-type': 'quorum' } };
    await channel.assertQueue(`${service}.dead`, quorum);
    await channel.bindQueue(`${service}.dead`, DEAD_LETTER_EXCHANGE, service);
    await channel.assertQueue(service, {
      durable: true,
      arguments: { ...quorum.arguments, 'x-dead-letter-exchange': DEAD_LETTER_EXCHANGE, 'x-dead-letter-routing-key': service },
    });
    for (const pattern of Object.keys(handlers)) await channel.bindQueue(service, EXCHANGE, pattern);

    await channel.prefetch(10);
    await channel.consume(service, async (raw) => {
      if (!raw) { closed = true; return; } // the broker cancelled the consumer
      const verdict = await handle(raw.content, handlers);
      if (closed) return; // unacknowledged messages are redelivered by the broker
      if (verdict === 'ack') channel.ack(raw);
      else channel.nack(raw, false, verdict === 'requeue');
    });

    connected = true;
    log('connected to broker');
    let idle = 0;
    while (!closed && !stop.aborted) {
      // Relay at once after a local send, otherwise poll every second for rows
      // left behind by another replica or by an earlier crash.
      if (relayWanted || idle >= 10) {
        relayWanted = false;
        idle = 0;
        while (!closed && (await relay(channel)) > 0);
      }
      idle++;
      await sleep(100);
    }
  } finally {
    await connection.close().catch(() => {});
  }
}

/** Publishes one batch of unsent outbox rows. Delivery is at-least-once. */
async function relay(channel: amqp.ConfirmChannel): Promise<number> {
  return tx(async (db) => {
    // Only one replica relays at a time, which keeps the messages in order.
    const lock = await db.query('select pg_try_advisory_xact_lock(2) as ok');
    if (!lock.rows[0].ok) return 0;
    const { rows } = await db.query('select * from outbox where sent_at is null order by seq limit 100');
    if (rows.length === 0) return 0;
    for (const r of rows) {
      const message: Message = {
        id: r.id, type: r.type, correlationId: r.correlation_id, occurredAt: r.occurred_at.toISOString(), data: r.data,
      };
      channel.publish(EXCHANGE, r.type, Buffer.from(JSON.stringify(message)), { persistent: true, messageId: r.id });
    }
    // Mark as sent only after the broker confirmed that it stored every message.
    await channel.waitForConfirms();
    await db.query('update outbox set sent_at = now() where seq = any($1)', [rows.map((r) => r.seq)]);
    return rows.length;
  });
}

async function handle(content: Buffer, handlers: Handlers): Promise<'ack' | 'dead' | 'requeue'> {
  let message: Message;
  try {
    message = JSON.parse(content.toString());
  } catch {
    log('unreadable message sent to the dead-letter queue');
    return 'dead';
  }
  const handler = Object.entries(handlers).find(([pattern]) => matches(pattern, message.type))?.[1];
  if (!handler) return 'ack';

  for (let attempt = 1; ; attempt++) {
    try {
      const fresh = await tx(async (db) => {
        const seen = await db.query('insert into inbox (id) values ($1) on conflict do nothing', [message.id]);
        if (seen.rowCount === 0) return false;
        await handler(db, message);
        return true;
      });
      log(fresh ? 'handled' : 'duplicate skipped', { type: message.type, correlationId: message.correlationId });
      return 'ack';
    } catch (e) {
      log('handler failed', { type: message.type, correlationId: message.correlationId, attempt, error: (e as Error).message });
      if (attempt >= MAX_ATTEMPTS) {
        // If the database is down the message is fine: keep it. Otherwise the
        // message itself is the problem: park it so it cannot block the queue.
        const databaseUp = await pool.query('select 1').then(() => true, () => false);
        return databaseUp ? 'dead' : 'requeue';
      }
      await sleep(100 * 2 ** attempt);
    }
  }
}

/** Deletes old bookkeeping rows so the tables do not grow forever. */
export async function cleanUp(): Promise<void> {
  await pool.query(`delete from outbox where sent_at < now() - interval '7 days'`);
  await pool.query(`delete from inbox where received_at < now() - interval '7 days'`);
}
