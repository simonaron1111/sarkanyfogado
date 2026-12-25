// Builds and starts everything on this machine: cluster, platform, application.
// Safe to run again; it then deploys the current code.
import { background, kubeconfig, namespace, read, release, requireTools, run } from './lib.mjs';

requireTools('docker', 'k3d', 'helm', 'terraform');
const tag = `dev-${Date.now()}`;
const images = ['identity', 'campaign', 'character', 'table', 'journal', 'web'].map((s) => `${release}/${s}:${tag}`);

const exists = JSON.parse(read('k3d', 'cluster', 'list', '-o', 'json')).some((c) => c.name === release);
process.env.TAG = tag;
// The cluster and the images do not depend on each other.
await Promise.all([
  exists ? background('k3d', 'cluster', 'start', release)
    : background('k3d', 'cluster', 'create', '--config', 'k3d.yaml', '--kubeconfig-update-default=false'),
  background('docker', 'buildx', 'bake', '--load'),
]);
run('k3d', 'kubeconfig', 'write', release, '--output', kubeconfig);

await Promise.all([
  background('k3d', 'image', 'import', '-c', release, ...images),
  (async () => {
    run('terraform', '-chdir=terraform', 'init', '-input=false');
    await background('terraform', '-chdir=terraform', 'apply', '-auto-approve', '-input=false', `-var=kubeconfig=${kubeconfig}`);
  })(),
]);

run('helm', 'upgrade', '--install', release, `helm/${release}`, '-n', namespace, '--create-namespace',
  '-f', `helm/${release}/values-local.yaml`, '--set', `images.tag=${tag}`, '--wait', '--timeout', '8m');
console.log(`\nKész: https://sarkanyfogado.localhost:8443\nkubectl:  KUBECONFIG=${kubeconfig}`);
