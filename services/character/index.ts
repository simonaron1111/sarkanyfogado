// Character: the heroes, their progress, and whether they are free to play.
import { randomInt, randomUUID } from 'node:crypto';
import { pool, tx, type Db } from '../../shared/db.ts';
import { send, type Message } from '../../shared/messaging.ts';
import { body, createApp, currentUser, fail, start, text } from '../../shared/service.ts';
import { ABILITIES, HIT_DICE, levelFor, maxHp, modifier, RACES, rollAbility } from './rules.ts';

const view = (r: any) => ({
  id: r.id, name: r.name, race: r.race, class: r.class, level: r.level, xp: r.xp,
  // jsonb does not keep the order of the keys
  abilities: Object.fromEntries(ABILITIES.map((a) => [a, r.abilities[a]])),
  maxHp: maxHp(r.class, r.level, r.abilities['ÁLL']),
  armorClass: 10 + modifier(r.abilities['ÜGY']),
  initiativeBonus: modifier(r.abilities['ÜGY']),
});

const app = createApp();

app.get('/characters', async (c) => {
  const { rows } = await pool.query('select * from characters where user_id = $1 order by name', [currentUser(c)]);
  return c.json(rows.map((r) => ({ ...view(r), sessionId: r.session_id })));
});

app.get('/options', (c) => c.json({ races: RACES, classes: Object.keys(HIT_DICE) }));

app.post('/characters', async (c) => {
  const userId = currentUser(c);
  const input = await body(c);
  const name = text(input.name, 'név', 40);
  const race = text(input.race, 'faj');
  const cls = text(input.class, 'kaszt');
  if (!RACES.includes(race)) throw fail(400, 'Ismeretlen faj');
  if (!Object.hasOwn(HIT_DICE, cls)) throw fail(400, 'Ismeretlen kaszt');
  // Rolled on the server, so nobody can send in a hero with all eighteens.
  const abilities = Object.fromEntries(ABILITIES.map((a) => [a, rollAbility(() => randomInt(1, 7))]));
  const created = await tx(async (db) => {
    const { rows: [r] } = await db.query(
      'insert into characters (id, user_id, name, race, class, abilities) values ($1, $2, $3, $4, $5, $6) returning *',
      [randomUUID(), userId, name, race, cls, JSON.stringify(abilities)]);
    await publishProgress(db, r);
    return view(r);
  });
  return c.json(created, 201);
});

const publishProgress = (db: Db, r: any) =>
  send(db, 'character.progressed', r.id, {
    characterId: r.id, userId: r.user_id, name: r.name, race: r.race, class: r.class, level: r.level, xp: r.xp,
  });

/** Saga step 2: lock the hero for one session, or explain why it is impossible. */
async function lock(db: Db, m: Message) {
  const { enrollmentId, sessionId, characterId, userId, minLevel, maxLevel } = m.data;
  const { rows: [r] } = await db.query('select * from characters where id = $1 for update', [characterId]);
  const refusal =
    !r || r.user_id !== userId ? 'Nincs ilyen karaktered'
    : r.locked_by ? 'A karakter már egy másik asztalnál ül'
    : r.level < minLevel || r.level > maxLevel ? `A karakter szintje ${r.level}, de ${minLevel}–${maxLevel} kell`
    : null;
  if (refusal) {
    await send(db, 'character.refused', sessionId, { enrollmentId, sessionId, characterId, reason: refusal });
    return;
  }
  await db.query('update characters set locked_by = $2, session_id = $3 where id = $1', [characterId, enrollmentId, sessionId]);
  await send(db, 'character.locked', sessionId, { enrollmentId, sessionId, character: view(r) });
}

/** Compensation of the lock. Only the enrollment that owns the lock may remove it. */
async function unlock(db: Db, m: Message) {
  const { enrollmentId, sessionId, characterId } = m.data;
  const { rows: [r] } = await db.query(
    'update characters set locked_by = null, session_id = null where id = $1 and locked_by = $2 returning name',
    [characterId, enrollmentId]);
  if (r) await send(db, 'character.unlocked', sessionId, { sessionId, characterId, name: r.name });
}

/** The table closed: free the heroes and hand out the experience. */
async function reward(db: Db, m: Message) {
  const { sessionId, xp } = m.data;
  const { rows } = await db.query('select * from characters where session_id = $1 order by id for update', [sessionId]);
  for (const r of rows) {
    const { rows: [updated] } = await db.query(
      'update characters set xp = $2, level = $3, locked_by = null, session_id = null where id = $1 returning *',
      [r.id, r.xp + xp, levelFor(r.xp + xp)]);
    await publishProgress(db, updated);
    if (updated.level > r.level) {
      await send(db, 'character.levelled', sessionId, { sessionId, characterId: r.id, name: r.name, level: updated.level });
    }
  }
}

await start('character', new URL('./schema.sql', import.meta.url), app, {
  'cmd.character.lock': lock,
  'cmd.character.unlock': unlock,
  'table.closed': reward,
});
