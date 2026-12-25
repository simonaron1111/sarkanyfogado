// Journal: the query side of CQRS. Listens to every service and answers reads
// from its own database, so a page never has to call five services.
import { pool, type Db } from '../../shared/db.ts';
import type { Handler, Message } from '../../shared/messaging.ts';
import { createApp, currentUser, fail, start } from '../../shared/service.ts';

const app = createApp();

app.get('/campaigns', async (c) => {
  const { rows } = await pool.query(
    `select c.id, c.name, c.description, c.dm_id as "dmId", u.name as "dmName"
     from campaigns c left join users u on u.id = c.dm_id order by c.name`);
  return c.json(rows);
});

app.get('/sessions', async (c) => {
  const { rows } = await pool.query(
    `select s.id, s.title, s.starts_at as "startsAt", s.seats, s.seats_taken as "seatsTaken", s.min_level as "minLevel",
            s.max_level as "maxLevel", s.status, s.dm_id as "dmId", u.name as "dmName", c.name as "campaign", c.description,
            coalesce((
              select json_agg(json_build_object('id', e.id, 'userId', e.user_id, 'player', p.name, 'character', h.name,
                       'class', h.class, 'level', h.level, 'state', e.state, 'reason', e.reason) order by h.name)
              from enrollments e left join users p on p.id = e.user_id left join heroes h on h.id = e.character_id
              where e.session_id = s.id and (e.state in ('PENDING', 'CONFIRMED') or e.user_id = $1)
            ), '[]') as party
     from sessions s left join campaigns c on c.id = s.campaign_id left join users u on u.id = s.dm_id
     where s.status <> 'CANCELLED' or s.dm_id = $1 or exists (select from enrollments e where e.session_id = s.id and e.user_id = $1)
     order by array_position(array['RUNNING', 'OPEN', 'FINISHED', 'CANCELLED'], s.status), s.starts_at limit 100`,
    [currentUser(c)]);
  return c.json(rows);
});

app.get('/sessions/:id/timeline', async (c) => {
  const id = c.req.param('id');
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw fail(404, 'Nincs ilyen játékalkalom');
  const { rows } = await pool.query(
    'select occurred_at as at, type, data from timeline where session_id = $1 order by occurred_at limit 500', [id]);
  return c.json(rows);
});

app.get('/heroes', async (c) => {
  const { rows } = await pool.query(
    `select h.id, h.name, h.race, h.class, h.level, h.xp, u.name as player
     from heroes h left join users u on u.id = h.user_id order by h.xp desc, h.name limit 20`);
  return c.json(rows);
});

const remember = (db: Db, m: Message) =>
  db.query('insert into timeline (message_id, session_id, occurred_at, type, data) values ($1, $2, $3, $4, $5)',
    [m.id, m.data.sessionId, m.occurredAt, m.type, JSON.stringify(m.data)]);

const onlyRemember: Handler = async (db, m) => { await remember(db, m); };

// Replicas may process two messages of one session in the wrong order. The
// version makes sure that an older message never overwrites a newer one.
await start('journal', new URL('./schema.sql', import.meta.url), app, {
  'user.registered': async (db, { data }) => {
    await db.query('insert into users (id, name) values ($1, $2) on conflict (id) do nothing', [data.userId, data.name]);
  },
  'campaign.created': async (db, { data }) => {
    await db.query('insert into campaigns (id, dm_id, name, description) values ($1, $2, $3, $4)',
      [data.campaignId, data.dmId, data.name, data.description]);
  },
  'session.changed': async (db, m) => {
    const s = m.data;
    await db.query(
      `insert into sessions values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       on conflict (id) do update set seats_taken = excluded.seats_taken, status = excluded.status, version = excluded.version
       where sessions.version < excluded.version`,
      [s.sessionId, s.campaignId, s.dmId, s.title, s.startsAt, s.seats, s.seatsTaken, s.minLevel, s.maxLevel, s.status, s.version]);
    await remember(db, m);
  },
  'enrollment.changed': async (db, m) => {
    const e = m.data;
    await db.query(
      `insert into enrollments values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (id) do update set state = excluded.state, reason = excluded.reason, version = excluded.version
       where enrollments.version < excluded.version`,
      [e.enrollmentId, e.sessionId, e.userId, e.characterId, e.state, e.reason, e.version]);
    await remember(db, m);
  },
  'character.progressed': async (db, { data }) => {
    await db.query(
      `insert into heroes values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (id) do update set level = excluded.level, xp = excluded.xp where heroes.xp <= excluded.xp`,
      [data.characterId, data.userId, data.name, data.race, data.class, data.level, data.xp]);
  },
  'character.locked': onlyRemember,
  'character.refused': onlyRemember,
  'character.unlocked': onlyRemember,
  'character.levelled': onlyRemember,
  'session.started': onlyRemember,
  'table.closed': onlyRemember,
});
