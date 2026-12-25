// Campaign: campaigns, game sessions and seats. Orchestrates the join saga.
import { randomUUID } from 'node:crypto';
import { pool, tx, type Db } from '../../shared/db.ts';
import { send, type Message } from '../../shared/messaging.ts';
import { body, createApp, currentUser, fail, integer, start, text } from '../../shared/service.ts';
import { decide, type Trigger } from './saga.ts';

const app = createApp();
const uuid = (value: unknown, field: string) => {
  const s = text(value, field);
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s)) throw fail(400, `Hibás mező: ${field}`);
  return s;
};

/** Saves a session change and tells the other services about it. */
async function updateSession(db: Db, id: string, change: { status?: string; seats?: number }) {
  const { rows: [s] } = await db.query(
    `update sessions set status = coalesce($2, status), seats_taken = seats_taken + $3, version = version + 1
     where id = $1 returning *`,
    [id, change.status ?? null, change.seats ?? 0],
  );
  await publishSession(db, s);
}

async function publishSession(db: Db, s: any) {
  await send(db, 'session.changed', s.id, {
    sessionId: s.id, campaignId: s.campaign_id, dmId: s.dm_id, title: s.title, startsAt: s.starts_at, seats: s.seats,
    seatsTaken: s.seats_taken, minLevel: s.min_level, maxLevel: s.max_level, status: s.status, version: s.version,
  });
}

async function publishEnrollment(db: Db, e: any) {
  await send(db, 'enrollment.changed', e.session_id, {
    enrollmentId: e.id, sessionId: e.session_id, userId: e.user_id, characterId: e.character_id,
    character: e.character, state: e.state, reason: e.reason, version: e.version,
  });
}

// Every operation locks the session row first. Changes of one session therefore
// run one after another, and two operations can never deadlock.
async function lockSession(db: Db, id: string) {
  const { rows: [s] } = await db.query('select * from sessions where id = $1 for update', [id]);
  if (!s) throw fail(404, 'Nincs ilyen játékalkalom');
  return s;
}

async function lockSessionAsDm(db: Db, id: string, userId: string) {
  const s = await lockSession(db, id);
  if (s.dm_id !== userId) throw fail(403, 'Ezt csak a kalandmester teheti meg');
  if (s.status !== 'OPEN') throw fail(409, 'A játékalkalom már nem nyitott');
  return s;
}

/** Applies one saga step to an enrollment. */
async function step(db: Db, enrollmentId: string, trigger: Trigger, extra: { character?: unknown; reason?: string; userId?: string } = {}) {
  const { rows: [found] } = await db.query('select session_id from enrollments where id = $1', [enrollmentId]);
  if (!found) throw fail(404, 'Nincs ilyen jelentkezés');
  const session = await lockSession(db, found.session_id);
  const { rows: [e] } = await db.query('select * from enrollments where id = $1', [enrollmentId]);
  if (extra.userId && e.user_id !== extra.userId) throw fail(403, 'Ez nem a te jelentkezésed');
  if (trigger === 'leave' && session.status !== 'OPEN') throw fail(409, 'A játékalkalom már nem nyitott');

  const decision = decide(e.state, session.status, trigger);
  if (decision.state) {
    const { rows: [updated] } = await db.query(
      `update enrollments set state = $2, reason = $3, character = coalesce($4, character), version = version + 1
       where id = $1 returning *`,
      [e.id, decision.state, extra.reason ?? decision.reason ?? null, extra.character ? JSON.stringify(extra.character) : null],
    );
    await publishEnrollment(db, updated);
  }
  if (decision.freeSeat) await updateSession(db, session.id, { seats: -1 });
  if (decision.unlockCharacter) await unlock(db, e);
}

const unlock = (db: Db, e: any) =>
  send(db, 'cmd.character.unlock', e.session_id, { enrollmentId: e.id, sessionId: e.session_id, characterId: e.character_id });

app.post('/campaigns', async (c) => {
  const input = await body(c);
  const campaign = {
    campaignId: randomUUID(), dmId: currentUser(c), name: text(input.name, 'név', 80), description: text(input.description, 'leírás', 1000),
  };
  await tx(async (db) => {
    await db.query('insert into campaigns (id, dm_id, name, description) values ($1, $2, $3, $4)',
      [campaign.campaignId, campaign.dmId, campaign.name, campaign.description]);
    await send(db, 'campaign.created', campaign.campaignId, campaign);
  });
  return c.json({ id: campaign.campaignId }, 201);
});

app.post('/sessions', async (c) => {
  const input = await body(c);
  const userId = currentUser(c);
  const campaignId = uuid(input.campaignId, 'kampány');
  const title = text(input.title, 'cím', 80);
  const startsAt = new Date(text(input.startsAt, 'kezdés'));
  if (Number.isNaN(startsAt.getTime())) throw fail(400, 'Hibás mező: kezdés');
  const seats = integer(input.seats, 'helyek', 1, 8);
  const minLevel = integer(input.minLevel, 'legkisebb szint', 1, 20);
  const maxLevel = integer(input.maxLevel, 'legnagyobb szint', minLevel, 20);
  const { rows: [campaign] } = await pool.query('select dm_id from campaigns where id = $1', [campaignId]);
  if (!campaign) throw fail(404, 'Nincs ilyen kampány');
  if (campaign.dm_id !== userId) throw fail(403, 'Ezt csak a kalandmester teheti meg');
  const id = randomUUID();
  await tx(async (db) => {
    const { rows: [s] } = await db.query(
      `insert into sessions (id, campaign_id, dm_id, title, starts_at, seats, min_level, max_level)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
      [id, campaignId, userId, title, startsAt, seats, minLevel, maxLevel]);
    await publishSession(db, s);
  });
  return c.json({ id }, 201);
});

// Saga step 1: take a seat locally, then ask the character service for a lock.
// 202 Accepted: the outcome arrives later, asynchronously.
app.post('/sessions/:id/join', async (c) => {
  const userId = currentUser(c);
  const sessionId = uuid(c.req.param('id'), 'azonosító');
  const characterId = uuid((await body(c)).characterId, 'karakter');
  const result = await tx(async (db) => {
    const session = await lockSession(db, sessionId);
    const { rows: [existing] } = await db.query(
      `select id, state, user_id from enrollments where session_id = $1 and character_id = $2 and state in ('PENDING', 'CONFIRMED')`,
      [sessionId, characterId]);
    if (existing?.user_id === userId) return { id: existing.id, state: existing.state };
    if (existing) throw fail(409, 'Ez a karakter már jelentkezett');
    if (session.status !== 'OPEN') throw fail(409, 'A játékalkalom már nem nyitott');
    if (session.dm_id === userId) throw fail(409, 'A kalandmester nem lehet játékos a saját asztalánál');
    if (session.seats_taken >= session.seats) throw fail(409, 'Nincs szabad hely');

    const { rows: [e] } = await db.query(
      'insert into enrollments (id, session_id, user_id, character_id) values ($1, $2, $3, $4) returning *',
      [randomUUID(), sessionId, userId, characterId]);
    await updateSession(db, sessionId, { seats: +1 });
    await publishEnrollment(db, e);
    await send(db, 'cmd.character.lock', sessionId, {
      enrollmentId: e.id, sessionId, userId, characterId, minLevel: session.min_level, maxLevel: session.max_level,
    });
    return { id: e.id, state: e.state };
  });
  return c.json(result, 202);
});

app.post('/enrollments/:id/leave', async (c) => {
  const id = uuid(c.req.param('id'), 'azonosító');
  await tx((db) => step(db, id, 'leave', { userId: currentUser(c) }));
  return c.json({ id, state: 'LEFT' });
});

app.post('/sessions/:id/start', async (c) => {
  const id = uuid(c.req.param('id'), 'azonosító');
  await tx(async (db) => {
    const session = await lockSessionAsDm(db, id, currentUser(c));
    const { rows } = await db.query(`select * from enrollments where session_id = $1 and state = 'CONFIRMED'`, [id]);
    if (rows.length === 0) throw fail(409, 'Legalább egy megerősített játékos kell');
    await updateSession(db, id, { status: 'RUNNING' });
    await send(db, 'session.started', id, {
      sessionId: id, title: session.title, dmId: session.dm_id, party: rows.map((e) => ({ userId: e.user_id, ...e.character })),
    });
  });
  return c.json({ id, status: 'RUNNING' });
});

app.post('/sessions/:id/cancel', async (c) => {
  const id = uuid(c.req.param('id'), 'azonosító');
  await tx(async (db) => {
    await lockSessionAsDm(db, id, currentUser(c));
    await updateSession(db, id, { status: 'CANCELLED' });
    // Pending ones are rejected and unlocked when the character service answers.
    const { rows } = await db.query(
      `update enrollments set state = 'LEFT', reason = 'A játékalkalom elmarad', version = version + 1
       where session_id = $1 and state = 'CONFIRMED' returning *`, [id]);
    for (const e of rows) {
      await publishEnrollment(db, e);
      await unlock(db, e);
    }
  });
  return c.json({ id, status: 'CANCELLED' });
});

await start('campaign', new URL('./schema.sql', import.meta.url), app, {
  'character.locked': (db: Db, m: Message) => step(db, m.data.enrollmentId, 'character.locked', { character: m.data.character }),
  'character.refused': (db: Db, m: Message) => step(db, m.data.enrollmentId, 'character.refused', { reason: m.data.reason }),
  'table.closed': (db: Db, m: Message) => updateSession(db, m.data.sessionId, { status: 'FINISHED' }),
});
