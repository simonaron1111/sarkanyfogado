import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('..', import.meta.url));
export const release = 'sarkanyfogado';
export const namespace = process.env.NAMESPACE ?? release;
export const kubeconfig = process.env.KUBECONFIG ?? `${root}.kubeconfig`;
process.env.KUBECONFIG = kubeconfig; // inherited by every command below

/** Runs a command and shows its output. */
export const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });
/** Runs a command and returns its output. */
export const read = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export const kubectl = (...args) => read('kubectl', '-n', namespace, ...args);
/** Runs a command next to others. */
export const background = (cmd, ...args) => new Promise((resolve, reject) => {
  spawn(cmd, args, { cwd: root, stdio: 'inherit' })
    .on('error', reject).on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args[0]}: exit code ${code}`))));
});

export function requireTools(...tools) {
  const missing = tools.filter((t) => { try { read(t, 'version'); return false; } catch { return true; } });
  if (missing.length) {
    console.error(`Hiányzik vagy nem fut: ${missing.join(', ')}\nTelepítés: scoop install k3d helm terraform (és indítsd el a Docker Desktopot)`);
    process.exit(1);
  }
}
