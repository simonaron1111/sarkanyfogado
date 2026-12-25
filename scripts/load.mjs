// Logs in over and over for a minute, so the HorizontalPodAutoscaler has work.
// Password hashing is deliberately slow, which makes `identity` the busy one.
// Goes through port-forward, because the gateway would limit this many logins.
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { kubeconfig, kubectl, namespace, release } from './lib.mjs';

const seconds = Number(process.argv[2] ?? 60);
const forward = spawn('kubectl', ['--kubeconfig', kubeconfig, '-n', namespace, 'port-forward', `deployment/${release}-identity`, '18080:3000'], { stdio: 'ignore' });
await sleep(3000);
const end = Date.now() + seconds * 1000;
let requests = 0;
const worker = async () => {
  while (Date.now() < end) {
    await fetch('http://127.0.0.1:18080/login', { method: 'POST', body: JSON.stringify({ email: 'x@example.com', password: 'load-test' }) }).then((r) => r.text());
    requests++;
  }
};
const watch = setInterval(() => console.log(kubectl('get', 'hpa', `${release}-identity`, '--no-headers'), `| ${requests} kérés`), 10_000);
try {
  await Promise.all(Array.from({ length: 8 }, worker));
} finally {
  clearInterval(watch);
  forward.kill();
}
