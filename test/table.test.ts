import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roll } from '../services/table/dice.ts';
import { replay, type Combatant, type TableEvent } from '../services/table/state.ts';

const fighter = (id: string, hp = 10): Combatant => ({ id, name: id, kind: 'hero', hp, maxHp: hp, armorClass: 12, initiativeBonus: 0 });
const opened: TableEvent = { type: 'opened', title: 'T', dmId: 'dm', combatants: [fighter('a'), fighter('b'), fighter('c')] };
const initiative: TableEvent = {
  type: 'initiativeRolled', results: [{ id: 'a', initiative: 5 }, { id: 'b', initiative: 18 }, { id: 'c', initiative: 11 }],
};

test('dice notation is parsed and summed', () => {
  assert.deepEqual(roll('2d6 + 3', () => 4), { notation: '2d6+3', dice: [4, 4], modifier: 3, total: 11 });
  assert.equal(roll('d20', (sides) => sides)?.total, 20);
  assert.equal(roll('4d8-1', () => 1)?.total, 3);
});

test('invalid dice notation is refused', () => {
  for (const bad of ['', 'd', '0d6', '21d6', '1d1', '2d6+', 'abc', '1d6;drop', '-1d6']) assert.equal(roll(bad, () => 1), null, bad);
});

test('the state is rebuilt from events: order follows initiative', () => {
  const table = replay([opened, initiative])!;
  assert.deepEqual(table.combatants.map((c) => c.id), ['b', 'c', 'a']);
  assert.deepEqual([table.round, table.turn], [1, 0]);
});

test('the turn skips the fallen and the round grows', () => {
  const table = replay([opened, initiative, { type: 'hpChanged', id: 'c', delta: -99 }, { type: 'turnPassed' }])!;
  assert.equal(table.combatants[table.turn]!.id, 'a');
  const next = replay([opened, initiative, { type: 'hpChanged', id: 'c', delta: -99 }, { type: 'turnPassed' }, { type: 'turnPassed' }])!;
  assert.deepEqual([next.round, next.combatants[next.turn]!.id], [2, 'b']);
});

test('hit points stay between zero and the maximum', () => {
  const hp = (delta: number) => replay([opened, { type: 'hpChanged', id: 'a', delta }])!.combatants[0]!.hp;
  assert.equal(hp(-999), 0);
  assert.equal(hp(+999), 10);
});

test('an empty history is no table', () => assert.equal(replay([]), null));
