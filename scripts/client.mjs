// A small API client shared by the end-to-end, chaos and load scripts.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Agent, request } from 'node:https';
import { kubectl, release } from './lib.mjs';

export const base = process.env.BASE_URL ?? 'https://sarkanyfogado.localhost:8443';
const local = new URL(base).hostname.endsWith('.localhost');
// The local site is signed by a private CA. Trust exactly that CA instead of
// switching certificate checks off.
const ca = local ? Buffer.from(kubectl('get', 'secret', `${release}-ca`, '-o', 'jsonpath={.data.tls\\.crt}'), 'base64') : undefined;
const agent = new Agent({ keepAlive: true, maxSockets: 100, ca });

export function call(method, path, { token, data, headers } = {}) {
  const url = new URL(base + path);
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method, agent, timeout: 15000,
      ...(local && { lookup: (_h, o, cb) => (o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) }),
      headers: { ...(token && { authorization: `Bearer ${token}` }), ...(data && { 'content-type': 'application/json' }), ...headers },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (d) => { text += d; }).on('end', () => {
        let body = text;
        try { body = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, body, headers: res.headers });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`timeout: ${method} ${path}`))).on('error', reject);
    req.end(data && JSON.stringify(data));
  });
}

export const api = (method, path, options) => call(method, `/api/v1${path}`, options);

/** Like api(), but any other status than the expected one is an error. */
export async function ok(status, method, path, options) {
  const r = await api(method, path, options);
  if (r.status !== status) throw new Error(`${method} ${path}: expected ${status}, got ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

/** Asynchronous results need patience: asks again until the check returns something. */
export async function eventually(what, check, seconds = 20) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Did not happen in ${seconds} s: ${what}`);
    await sleep(250);
  }
}

export async function player(name) {
  const { user, token } = await ok(201, 'POST', '/auth/register', {
    data: { name, email: `${randomUUID()}@example.com`, password: 'nagyon-titkos' },
  });
  return { ...user, token };
}

export const hero = (p, name) => ok(201, 'POST', '/characters', { token: p.token, data: { name, race: 'Elf', class: 'Kósza' } });

export async function session(dm, extra = {}) {
  const campaign = await ok(201, 'POST', '/campaigns', { token: dm.token, data: { name: 'Teszt kampány', description: 'Automatikus teszt' } });
  const { id } = await ok(201, 'POST', '/sessions', {
    token: dm.token,
    data: { campaignId: campaign.id, title: 'Tesztjáték', startsAt: new Date(Date.now() + 864e5).toISOString(), seats: 2, minLevel: 1, maxLevel: 3, ...extra },
  });
  return id;
}

export const join = (p, sessionId, characterId) => api('POST', `/sessions/${sessionId}/join`, { token: p.token, data: { characterId } });

/** The session as the read model shows it to this player. */
export async function look(p, sessionId) {
  return (await ok(200, 'GET', '/sessions', { token: p.token })).find((s) => s.id === sessionId);
}

export const enrolled = (p, sessionId, state) =>
  eventually(`enrollment ${state}`, async () => (await look(p, sessionId))?.party.find((e) => e.userId === p.id && e.state === state));
