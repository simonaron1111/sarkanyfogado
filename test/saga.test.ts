import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide } from '../services/campaign/saga.ts';

test('a locked character confirms the enrollment', () => {
  assert.deepEqual(decide('PENDING', 'OPEN', 'character.locked'), { state: 'CONFIRMED' });
});

test('a refused character frees the seat (compensation)', () => {
  assert.deepEqual(decide('PENDING', 'OPEN', 'character.refused'), { state: 'REJECTED', freeSeat: true });
});

test('leaving a confirmed seat undoes both steps', () => {
  assert.deepEqual(decide('CONFIRMED', 'OPEN', 'leave'), { state: 'LEFT', freeSeat: true, unlockCharacter: true });
});

test('leaving while the lock is still on its way undoes the lock when it arrives', () => {
  assert.deepEqual(decide('PENDING', 'OPEN', 'leave'), { state: 'LEFT', freeSeat: true });
  assert.deepEqual(decide('LEFT', 'OPEN', 'character.locked'), { unlockCharacter: true });
});

test('a lock that arrives after the session closed is compensated', () => {
  for (const status of ['RUNNING', 'CANCELLED'] as const) {
    const decision = decide('PENDING', status, 'character.locked');
    assert.equal(decision.state, 'REJECTED');
    assert.ok(decision.freeSeat && decision.unlockCharacter);
  }
});

test('repeated answers change nothing', () => {
  assert.deepEqual(decide('CONFIRMED', 'OPEN', 'character.locked'), {});
  assert.deepEqual(decide('REJECTED', 'OPEN', 'character.refused'), {});
  assert.deepEqual(decide('LEFT', 'OPEN', 'leave'), {});
});
