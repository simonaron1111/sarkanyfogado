// Shows that the system survives failures. Local cluster only.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, call, enrolled, eventually, hero, join, look, ok, player, session } from './client.mjs';
import { background, kubectl, namespace, release } from './lib.mjs';

const step = (s) => console.log(`\n▶ ${s}`);
const done = (s) => console.log(`  ✔ ${s}`);
const [dm, anna] = await Promise.all([player('Dóra KM'), player('Anna')]);
const [first, second, a, b] = await Promise.all([session(dm), session(dm), hero(anna, 'Túlélő'), hero(anna, 'Tartalék')]);
await eventually('sessions visible', async () => (await look(anna, first)) && (await look(anna, second)));

step('Új verzió települ, miközben jönnek a kérések (rolling update)');
const names = ['gateway', 'web', 'character'].map((n) => `deployment/${release}-${n}`);
const statuses = {};
let updating = true;
const traffic = (async () => {
  const running = [];
  while (updating) {
    for (const request of [api('GET', '/characters', { token: anna.token }), call('GET', '/')]) {
      running.push(request.then((r) => r.status, (e) => e.message).then((s) => { statuses[s] = (statuses[s] ?? 0) + 1; }));
    }
    await sleep(150);
  }
  await Promise.all(running);
})();
// Not the synchronous helper: it would stop the traffic of this same process.
await background('kubectl', '-n', namespace, 'rollout', 'restart', ...names);
await Promise.all(names.map((n) => background('kubectl', '-n', namespace, 'rollout', 'status', n, '--timeout=120s')));
await sleep(6000); // the old pods are still leaving
updating = false;
await traffic;
assert.deepEqual(Object.keys(statuses), ['200'], JSON.stringify(statuses));
done(`${statuses[200]} kérésből egy sem veszett el`);

step('A RabbitMQ leáll (transactional outbox)');
kubectl('scale', 'statefulset', `${release}-rabbitmq`, '--replicas=0');
kubectl('wait', '--for=delete', `pod/${release}-rabbitmq-0`, '--timeout=90s');
try {
  const r = await join(anna, first, a.id);
  assert.equal(r.status, 202);
  done('A jelentkezés üzenetsor nélkül is sikerült: az esemény az outboxban vár');
} finally {
  kubectl('scale', 'statefulset', `${release}-rabbitmq`, '--replicas=1');
}
await enrolled(anna, first, 'CONFIRMED').catch(() => eventually('confirmed', async () =>
  (await look(anna, first)).party.some((e) => e.state === 'CONFIRMED'), 90));
done('A RabbitMQ visszatért, a saga magától befejeződött');

step('A character szolgáltatás leáll (áramkör-megszakító, tartós üzenetsor)');
const selector = `app.kubernetes.io/name=${release}-character`;
// The autoscaler would start it again, so it has to step aside.
const hpa = kubectl('get', 'hpa', `${release}-character`, '-o', 'json');
const { spec, metadata } = JSON.parse(hpa);
kubectl('delete', 'hpa', `${release}-character`);
kubectl('scale', 'deployment', `${release}-character`, '--replicas=0');
kubectl('wait', '--for=delete', 'pod', '-l', selector, '--timeout=90s');
try {
  const times = async (count) => {
    const start = performance.now();
    return Promise.all(Array.from({ length: count }, async () => {
      assert.ok((await api('GET', '/characters', { token: anna.token })).status >= 500);
      return Math.round(performance.now() - start);
    }));
  };
  // Enough for both gateway pods, because each of them counts for itself.
  done(`Az első kérések még várnak a szolgáltatásra: ${(await times(16)).join(', ')} ms`);
  const open = await times(10);
  assert.ok(Math.max(...open) < 1000, `The circuit did not open: ${open} ms`);
  done(`Az áramkör megszakadt, a hiba azonnal jön: ${open.join(', ')} ms`);
  assert.ok(await look(anna, first));
  done('A többi szolgáltatás közben működik (hibaizoláció)');
  assert.equal((await join(anna, second, b.id)).status, 202);
  done('A jelentkezés várakozik, amíg a szolgáltatás vissza nem tér');
} finally {
  kubectl('scale', 'deployment', `${release}-character`, '--replicas=2');
  const { labels } = metadata;
  const manifest = JSON.stringify({ apiVersion: 'autoscaling/v2', kind: 'HorizontalPodAutoscaler', metadata: { name: metadata.name, labels, annotations: metadata.annotations }, spec });
  const { execFileSync } = await import('node:child_process');
  const { kubeconfig } = await import('./lib.mjs');
  execFileSync('kubectl', ['--kubeconfig', kubeconfig, '-n', namespace, 'apply', '-f', '-'], { input: manifest, stdio: ['pipe', 'ignore', 'inherit'] });
}
await eventually('second confirmed', async () => (await look(anna, second)).party.some((e) => e.state === 'CONFIRMED'), 60);
done('A szolgáltatás visszatért, a jelentkezés megerősítve');
await eventually('circuit closed', async () => (await api('GET', '/characters', { token: anna.token })).status === 200, 40);
done('Az áramkör-megszakító újra zárt');

step('Az adatbázis podja eltűnik (tartós tárolás)');
const before = await ok(200, 'GET', '/characters', { token: anna.token });
kubectl('delete', 'pod', '-l', `cnpg.io/cluster=${release}-character-db`, '--wait=true');
const after = await eventually('database back', async () => {
  const r = await api('GET', '/characters', { token: anna.token });
  return r.status === 200 && r.body;
}, 90);
assert.deepEqual(after, before);
done('Az operátor újraindította, minden adat megmaradt');
