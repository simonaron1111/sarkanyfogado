// Table: hosts the live game (chat, dice, initiative, hit points), event sourced.
import { randomInt, randomUUID } from 'node:crypto';
import { pool, tx, type Db } from '../../shared/db.ts';
import { send, type Message } from '../../shared/messaging.ts';
import { body, createApp, currentUser, fail, integer, start, text } from '../../shared/service.ts';
import { roll } from './dice.ts';
import { replay, type Combatant, type Table, type TableEvent } from './state.ts';

const d = (sides: number) => randomInt(1, sides + 1);

interface Stored { seq: number; at: string; event: TableEvent }

async function load(db: Pick<Db, 'query'>, id: string): Promise<{ table: Table; events: Stored[] }> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw fail(404, 'Nincs ilyen asztal');
  const { rows } = await db.query('select seq, occurred_at as at, event from events where table_id = $1 order by seq', [id]);
  const table = replay(rows.map((r) => r.event));
  if (!table) throw fail(404, 'Nincs ilyen asztal');
  return { table, events: rows };
}

const append = (db: Db, id: string, seq: number, event: TableEvent) =>
  db.query('insert into events (table_id, seq, event) values ($1, $2, $3)', [id, seq, JSON.stringify(event)]);

/** Turns a player's request into an event, or refuses it. */
function decide(table: Table, userId: string, input: Record<string, unknown>): TableEvent {
  const isDm = table.dmId === userId;
  const by = isDm ? 'Kalandmester' : table.combatants.find((c) => c.userId === userId)!.name;
  if (table.closed) throw fail(409, 'Az asztal már bezárt');

  switch (input.type) {
    case 'say':
      return { type: 'said', by, text: text(input.text, 'szöveg', 500) };
    case 'roll': {
      const result = roll(text(input.notation, 'kocka', 20), d);
      if (!result) throw fail(400, 'Hibás kockajelölés, például: 2d6+3');
      return { type: 'rolled', by, label: input.label ? text(input.label, 'címke', 60) : '', roll: result };
    }
  }

  if (!isDm) throw fail(403, 'Ezt csak a kalandmester teheti meg');
  switch (input.type) {
    case 'addMonster': {
      const maxHp = integer(input.hp, 'életerő', 1, 999);
      const monster: Combatant = {
        id: randomUUID(), kind: 'monster', name: text(input.name, 'név', 40), hp: maxHp, maxHp,
        armorClass: integer(input.armorClass, 'védettség', 1, 30), initiativeBonus: 0,
      };
      return { type: 'monsterAdded', monster };
    }
    case 'rollInitiative':
      return { type: 'initiativeRolled', results: table.combatants.map((c) => ({ id: c.id, initiative: d(20) + c.initiativeBonus })) };
    case 'nextTurn':
      if (table.round === 0) throw fail(409, 'Előbb dobj kezdeményezést');
      return { type: 'turnPassed' };
    case 'changeHp': {
      const id = text(input.id, 'célpont');
      if (!table.combatants.some((c) => c.id === id)) throw fail(404, 'Nincs ilyen résztvevő');
      return { type: 'hpChanged', id, delta: integer(input.delta, 'változás', -999, 999) };
    }
    case 'close':
      return { type: 'closed', xp: integer(input.xp, 'tapasztalat', 0, 50_000) };
    default:
      throw fail(400, 'Ismeretlen művelet');
  }
}

function assertMember(table: Table, userId: string) {
  if (table.dmId !== userId && !table.combatants.some((c) => c.userId === userId)) throw fail(403, 'Nem ülsz ennél az asztalnál');
}

const app = createApp();

app.get('/tables/:id', async (c) => {
  const { table, events } = await load(pool, c.req.param('id'));
  assertMember(table, currentUser(c));
  const after = Number(c.req.query('after') ?? 0) || 0;
  return c.json({ ...table, seq: events.at(-1)!.seq, events: events.filter((e) => e.seq > after) });
});

app.post('/tables/:id/actions', async (c) => {
  const id = c.req.param('id');
  const userId = currentUser(c);
  const input = await body(c);
  for (let attempt = 1; ; attempt++) {
    try {
      return await tx(async (db) => {
        const { table, events } = await load(db, id);
        assertMember(table, userId);
        const event = decide(table, userId, input);
        const seq = events.at(-1)!.seq + 1;
        await append(db, id, seq, event);
        if (event.type === 'closed') await send(db, 'table.closed', id, { sessionId: id, xp: event.xp });
        return c.json({ seq, event }, 201);
      });
    } catch (e) {
      // 23505 = unique violation: somebody else acted first, so decide again.
      if ((e as { code?: string }).code !== '23505' || attempt === 5) throw e;
    }
  }
});

async function open(db: Db, m: Message) {
  const { sessionId, title, dmId, party } = m.data;
  const combatants: Combatant[] = party.map((p: any) => ({
    id: p.id, kind: 'hero', userId: p.userId, name: p.name, hp: p.maxHp, maxHp: p.maxHp,
    armorClass: p.armorClass, initiativeBonus: p.initiativeBonus,
  }));
  await append(db, sessionId, 1, { type: 'opened', title, dmId, combatants });
}

await start('table', new URL('./schema.sql', import.meta.url), app, { 'session.started': open });
