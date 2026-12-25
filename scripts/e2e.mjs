// End-to-end tests against a running deployment. Uses only the public API.
//   npm run e2e                                   local cluster
//   BASE_URL=https://... node scripts/e2e.mjs     any other deployment
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { api, call, enrolled, eventually, hero, join, look, ok, player, session } from './client.mjs';

let dm;
let anna;
let bela;
before(async () => {
  [dm, anna, bela] = await Promise.all(['Dóra KM', 'Anna', 'Béla'].map(player));
});

// Leaves a tidy board behind: only the finished game stays visible.
after(async () => {
  const mine = (await ok(200, 'GET', '/sessions', { token: dm.token })).filter((s) => s.dmId === dm.id && s.status === 'OPEN');
  await Promise.all(mine.map((s) => ok(200, 'POST', `/sessions/${s.id}/cancel`, { token: dm.token })));
});

// The scenarios do not depend on each other, so they run at the same time.
test('sarkanyfogado', { concurrency: true }, async (t) => {
  await Promise.all([
    t.test('a full game: join, play, reward', async () => {
      const [id, elf] = await Promise.all([session(dm), hero(anna, 'Liriel')]);
      assert.equal((await join(anna, id, elf.id)).status, 202);
      await enrolled(anna, id, 'CONFIRMED');
      assert.equal((await api('POST', `/sessions/${id}/start`, { token: anna.token })).status, 403, 'only the DM may start');
      await ok(200, 'POST', `/sessions/${id}/start`, { token: dm.token });

      const table = await eventually('table opened', async () => {
        const r = await api('GET', `/tables/${id}`, { token: anna.token });
        return r.status === 200 && r.body;
      });
      assert.equal(table.combatants[0].name, 'Liriel');
      const act = (p, data) => api('POST', `/tables/${id}/actions`, { token: p.token, data });
      assert.equal((await api('GET', `/tables/${id}`, { token: bela.token })).status, 403, 'outsiders cannot look');
      assert.equal((await act(anna, { type: 'close', xp: 9999 })).status, 403, 'players cannot reward themselves');
      const rolled = await act(anna, { type: 'roll', notation: '2d6+3', label: 'támadás' });
      assert.equal(rolled.status, 201);
      const { dice, total } = rolled.body.event.roll;
      assert.equal(total, dice[0] + dice[1] + 3);
      assert.equal((await act(anna, { type: 'roll', notation: '99d99' })).status, 400);

      // Concurrent actions of several people: none may be lost.
      const burst = await Promise.all(Array.from({ length: 4 }, (_, i) => act(i % 2 ? anna : dm, { type: 'say', text: `üzenet ${i}` })));
      assert.deepEqual(burst.map((r) => r.status), [201, 201, 201, 201]);
      assert.equal(new Set(burst.map((r) => r.body.seq)).size, 4);

      await act(dm, { type: 'addMonster', name: 'Goblin', hp: 7, armorClass: 15 });
      await act(dm, { type: 'rollInitiative' });
      const fight = await ok(200, 'GET', `/tables/${id}`, { token: anna.token });
      assert.deepEqual([fight.round, fight.combatants.length], [1, 2]);

      assert.equal((await act(dm, { type: 'close', xp: 900 })).status, 201);
      const levelled = await eventually('level up', async () =>
        (await ok(200, 'GET', '/characters', { token: anna.token })).find((c) => c.id === elf.id && c.level === 3));
      assert.equal(levelled.sessionId, null, 'the hero is free again');
      await eventually('session finished', async () => (await look(anna, id)).status === 'FINISHED');
    }),

    t.test('compensation: a refused hero gives the seat back', async () => {
      const [id, weak] = await Promise.all([session(dm, { minLevel: 5, maxLevel: 9 }), hero(bela, 'Zöldfülű')]);
      assert.equal((await join(bela, id, weak.id)).status, 202);
      const e = await enrolled(bela, id, 'REJECTED');
      assert.match(e.reason, /szintje 1/);
      await eventually('seat freed', async () => (await look(bela, id)).seatsTaken === 0);
      const timeline = await eventually('timeline', async () => {
        const rows = await ok(200, 'GET', `/sessions/${id}/timeline`, { token: bela.token });
        return rows.length >= 5 && rows;
      });
      assert.deepEqual(timeline.filter((r) => r.type === 'session.changed').map((r) => r.data.seatsTaken), [0, 1, 0]);
    }),

    t.test('one hero cannot sit at two tables; leaving frees it', async () => {
      const [first, second, h] = await Promise.all([session(dm), session(dm), hero(anna, 'Kettős')]);
      const { id: enrollment } = (await join(anna, first, h.id)).body;
      await enrolled(anna, first, 'CONFIRMED');
      await join(anna, second, h.id);
      await enrolled(anna, second, 'REJECTED');
      assert.equal((await api('POST', `/enrollments/${enrollment}/leave`, { token: bela.token })).status, 403, 'others cannot cancel it');
      await ok(200, 'POST', `/enrollments/${enrollment}/leave`, { token: anna.token });
      await eventually('hero free', async () => (await ok(200, 'GET', '/characters', { token: anna.token })).find((c) => c.id === h.id).sessionId === null);
      await join(anna, second, h.id);
      await enrolled(anna, second, 'CONFIRMED');
    }),

    t.test('the last seat goes to one player, double clicks take one seat', async () => {
      const [id, a, b] = await Promise.all([session(dm, { seats: 1 }), hero(anna, 'Gyors'), hero(bela, 'Lassú')]);
      const race = await Promise.all([join(anna, id, a.id), join(bela, id, b.id)]);
      assert.deepEqual(race.map((r) => r.status).sort(), [202, 409]);

      const [open, twice] = await Promise.all([session(dm), hero(anna, 'Dupla')]);
      const clicks = await Promise.all([join(anna, open, twice.id), join(anna, open, twice.id), join(anna, open, twice.id)]);
      assert.equal(new Set(clicks.map((r) => r.body.id)).size, 1);
      await enrolled(anna, open, 'CONFIRMED');
      assert.equal((await look(anna, open)).seatsTaken, 1);
    }),

    t.test('cancelling a session frees everybody', async () => {
      const [id, h] = await Promise.all([session(dm), hero(bela, 'Elmaradó')]);
      await join(bela, id, h.id);
      await enrolled(bela, id, 'CONFIRMED');
      await ok(200, 'POST', `/sessions/${id}/cancel`, { token: dm.token });
      await enrolled(bela, id, 'LEFT');
      await eventually('hero free', async () => (await ok(200, 'GET', '/characters', { token: bela.token })).find((c) => c.id === h.id).sessionId === null);
    }),

    t.test('the gateway guards the API', async () => {
      assert.equal((await api('GET', '/characters')).status, 401, 'no token');
      assert.equal((await api('GET', '/characters', { token: 'a.b.c' })).status, 401, 'bad token');
      const [head, , signature] = anna.token.split('.');
      const forged = [head, Buffer.from(JSON.stringify({ sub: bela.id, iss: 'sarkanyfogado', aud: 'sarkanyfogado', exp: 9999999999 })).toString('base64url'), signature].join('.');
      assert.equal((await api('GET', '/characters', { token: forged })).status, 401, 'changed token');
      await hero(bela, 'Csak Béláé');
      const spoofed = await ok(200, 'GET', '/characters', { token: anna.token, headers: { 'X-User-Id': bela.id } });
      assert.ok(!spoofed.some((c) => c.name === 'Csak Béláé'), 'a client cannot choose its identity');
      assert.equal((await api('GET', '/health/live')).status, 404, 'internal endpoints stay hidden');
      assert.equal((await api('GET', '/jwks.json')).status, 404);
    }),

    t.test('bad input is refused with 400, wrong passwords with 401', async () => {
      const bad = (path, data) => api('POST', path, { token: dm.token, data });
      assert.equal((await bad('/characters', { name: 'X', race: 'Robot', class: 'Harcos' })).status, 400);
      assert.equal((await bad('/characters', { name: 'X', race: 'Elf', class: 'constructor' })).status, 400);
      assert.equal((await bad('/campaigns', { name: '' })).status, 400);
      assert.equal((await bad('/sessions/not-an-id/join', { characterId: 'x' })).status, 400);
      assert.equal((await api('POST', '/auth/login', { data: { email: 'nobody@example.com', password: 'whatever1' } })).status, 401);
    }),

    t.test('the website is served over HTTPS with security headers', async () => {
      const page = await call('GET', '/');
      assert.equal(page.status, 200);
      assert.match(page.headers['content-security-policy'], /default-src 'self'/);
      assert.equal((await call('GET', '/openapi.yaml')).status, 200);
    }),
  ]);
});
