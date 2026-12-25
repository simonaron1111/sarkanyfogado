// Identity: who the player is. Issues the tokens that the API gateway verifies.
import { createPrivateKey, createPublicKey, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { exportJWK, SignJWT } from 'jose';
import { pool, tx } from '../../shared/db.ts';
import { send } from '../../shared/messaging.ts';
import { body, createApp, fail, start, text } from '../../shared/service.ts';

const KEY_ID = 'main';
// Only this service can read the private key; everyone else sees the public half.
const privateKey = createPrivateKey(readFileSync(process.env.JWT_KEY_FILE!));
const publicJwk = { ...(await exportJWK(createPublicKey(privateKey))), kid: KEY_ID, alg: 'ES256', use: 'sig' };

const scryptAsync = promisify<string, Buffer, number, Buffer>(scrypt);

async function hash(password: string, salt = randomBytes(16)): Promise<string> {
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 32)).toString('hex')}`;
}

async function verify(password: string, stored: string): Promise<boolean> {
  const salt = Buffer.from(stored.split(':')[0]!, 'hex');
  return timingSafeEqual(Buffer.from(await hash(password, salt)), Buffer.from(stored));
}
// Compared against when the e-mail is unknown, so both cases take equally long.
const dummyHash = await hash(randomUUID());

function token(user: { id: string; name: string }): Promise<string> {
  return new SignJWT({ name: user.name })
    .setProtectedHeader({ alg: 'ES256', kid: KEY_ID })
    .setSubject(user.id)
    .setIssuer('sarkanyfogado')
    .setAudience('sarkanyfogado')
    .setIssuedAt()
    .setExpirationTime('8h')
    .sign(privateKey);
}

const app = createApp();

app.get('/jwks.json', (c) => c.json({ keys: [publicJwk] }));

app.post('/register', async (c) => {
  const input = await body(c);
  const email = text(input.email, 'email').toLowerCase();
  const name = text(input.name, 'név', 40);
  const password = text(input.password, 'jelszó');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw fail(400, 'Hibás e-mail cím');
  if (password.length < 8) throw fail(400, 'A jelszó legalább 8 karakter legyen');
  const user = { id: randomUUID(), name };
  const passwordHash = await hash(password);
  await tx(async (db) => {
    const { rowCount } = await db.query(
      'insert into users (id, email, name, password_hash) values ($1, $2, $3, $4) on conflict (email) do nothing',
      [user.id, email, name, passwordHash],
    );
    if (rowCount === 0) throw fail(409, 'Ez az e-mail cím már foglalt');
    await send(db, 'user.registered', user.id, { userId: user.id, name });
  });
  return c.json({ user, token: await token(user) }, 201);
});

app.post('/login', async (c) => {
  const input = await body(c);
  const email = text(input.email, 'email').toLowerCase();
  const password = text(input.password, 'jelszó');
  const { rows } = await pool.query('select id, name, password_hash from users where email = $1', [email]);
  const correct = await verify(password, rows[0]?.password_hash ?? dummyHash);
  if (!rows[0] || !correct) throw fail(401, 'Hibás e-mail cím vagy jelszó');
  const user = { id: rows[0].id, name: rows[0].name };
  return c.json({ user, token: await token(user) });
});

await start('identity', new URL('./schema.sql', import.meta.url), app, {});
