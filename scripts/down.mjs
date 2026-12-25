// Deletes the local cluster together with its data.
import { rmSync } from 'node:fs';
import { release, root, run } from './lib.mjs';

run('k3d', 'cluster', 'delete', release);
for (const f of ['.kubeconfig', 'terraform/terraform.tfstate', 'terraform/terraform.tfstate.backup']) rmSync(root + f, { force: true });
