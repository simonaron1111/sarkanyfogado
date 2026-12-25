import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the API description and the gateway list the same endpoints', () => {
  const gateway = [...read('helm/sarkanyfogado/values.yaml').matchAll(/- \{ method: (\w+), path: "?([^",]+)"?,/g)]
    .map((m) => `${m[1]} ${m[2]}`);

  const described: string[] = [];
  let path = '';
  for (const line of read('web/openapi.yaml').split('\ncomponents:')[0]!.split('\n')) {
    const p = /^ {2}(\/\S*):$/.exec(line);
    if (p) path = p[1]!;
    const m = /^ {4}(get|post):/.exec(line);
    if (m) described.push(`${m[1]!.toUpperCase()} ${path}`);
  }
  assert.ok(gateway.length > 0);
  assert.deepEqual(gateway.sort(), described.sort());
});
