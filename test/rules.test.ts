import assert from 'node:assert/strict';
import { test } from 'node:test';
import { levelFor, maxHp, modifier, rollAbility } from '../services/character/rules.ts';
import { matches } from '../shared/messaging.ts';

test('levels follow the experience table', () => {
  assert.deepEqual([0, 299, 300, 900, 355000, 999999].map(levelFor), [1, 1, 2, 3, 20, 20]);
});

test('ability modifiers round down', () => {
  assert.deepEqual([3, 8, 9, 10, 11, 18].map(modifier), [-4, -1, -1, 0, 0, 4]);
});

test('hit points use the class die and constitution', () => {
  assert.equal(maxHp('Harcos', 1, 14), 12);
  assert.equal(maxHp('Harcos', 3, 14), 12 + 2 * 8);
  assert.equal(maxHp('Mágus', 5, 3), 2 + 4 * 1); // never less than one per level
});

test('an ability is the best three of four dice', () => {
  const dice = [1, 6, 5, 4];
  assert.equal(rollAbility(() => dice.shift()!), 15);
});

test('routing patterns match whole words', () => {
  assert.ok(matches('cmd.character.lock', 'cmd.character.lock'));
  assert.ok(matches('character.*', 'character.locked'));
  assert.ok(!matches('character.*', 'cmd.character.lock'));
});
