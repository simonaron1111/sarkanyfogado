import { setTimeout as sleep } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { migrate, pool } from './db.ts';
import { log } from './log.ts';
import { cleanUp, isConnected, runMessaging, type Handlers } from './messaging.ts';

/** A Hono app with health endpoints and uniform JSON errors. */
export function createApp(): Hono {
  const app = new Hono();
  // Liveness: the process answers. Readiness: it can also reach its database.
  // The broker is left out on purpose: without it requests still succeed,
  // because messages wait in the outbox.
  app.get('/health/live', (c) => c.json({ status: 'ok' }));
  app.get('/health/ready', async (c) => {
    await pool.query('select 1');
    return c.json({ status: 'ok', broker: isConnected() });
  });
  app.onError((e, c) => {
    if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
    log('request failed', { path: c.req.path, error: e.message });
    return c.json({ error: 'Belső hiba' }, 500);
  });
  return app;
}

export const fail = (status: 400 | 401 | 403 | 404 | 409, message: string) => new HTTPException(status, { message });

/** The gateway validated the token and passes the caller's identity in headers. */
export function currentUser(c: Context): string {
  const id = c.req.header('x-user-id');
  if (!id) throw fail(401, 'Bejelentkezés szükséges');
  return id;
}

export async function body(c: Context): Promise<Record<string, unknown>> {
  const value = await c.req.json().catch(() => null);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw fail(400, 'Hibás JSON');
  return value as Record<string, unknown>;
}

export function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw fail(400, `Hibás mező: ${field}`);
  return value.trim();
}

export function integer(value: unknown, field: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw fail(400, `Hibás mező: ${field} (${min}–${max})`);
  }
  return value as number;
}

export async function start(name: string, schema: URL, app: Hono, handlers: Handlers): Promise<void> {
  // The database may still be starting, or not yet reachable from a new pod.
  // If it never answers, the startup probe restarts the pod.
  while (!(await migrate(schema).then(() => true, (e: Error) => { log('database not ready, retrying', { error: e.message }); return false; }))) {
    await sleep(1000);
  }
  const stop = new AbortController();
  const messaging = runMessaging(name, handlers, stop.signal);
  const cleaner = setInterval(() => cleanUp().catch((e) => log('clean-up failed', { error: e.message })), 3_600_000);
  const port = Number(process.env.PORT ?? 3000);
  const server = serve({ fetch: app.fetch, port }, () => log('listening', { port }));

  // Kubernetes sends SIGTERM first: finish the running work, then exit.
  process.on('SIGTERM', async () => {
    log('shutting down');
    clearInterval(cleaner);
    stop.abort();
    server.close();
    await messaging;
    await pool.end();
    process.exit(0);
  });
}
