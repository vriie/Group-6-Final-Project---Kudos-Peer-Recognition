import { randomBytes } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { Db } from './db.ts';
import { createApp } from './app.ts';
import { ConsoleTransport, SmtpTransport } from './mail.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Load .env if present (no dependency needed).
const envFile = resolve(root, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!;
  }
}

const env = process.env;
const production = env.NODE_ENV === 'production';
let secret = env.JWT_SECRET;
if (!secret || secret === 'change-me') {
  if (production) throw new Error('JWT_SECRET must be set in production');
  secret = randomBytes(32).toString('hex');
  console.warn('JWT_SECRET not set: using a random one (logins reset on restart).');
}

const db = new Db(env.DATABASE_FILE ?? resolve(root, 'data/recognition.db'));
const transport = env.SMTP_HOST
  ? new SmtpTransport({ host: env.SMTP_HOST, port: Number(env.SMTP_PORT ?? 587), secure: env.SMTP_SECURE === 'true', user: env.SMTP_USER || undefined, pass: env.SMTP_PASS || undefined, from: env.MAIL_FROM ?? 'no-reply@localhost' })
  : new ConsoleTransport();

const port = Number(env.PORT ?? 3000);
const { server, mailer } = createApp({ db, secret, transport, staticDir: resolve(root, 'web/dist'), appUrl: env.APP_URL ?? `http://localhost:${port}`, production });
server.listen(port, () => console.log(`Recognition platform listening on http://localhost:${port}`));
setInterval(() => void mailer.flush(), 30_000).unref(); // retry any queued emails
mailer.kick();

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => server.close(() => (db.close(), process.exit(0))));
