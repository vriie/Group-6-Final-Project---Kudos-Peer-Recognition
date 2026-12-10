import type { AddressInfo } from 'node:net';
import { Db } from '../server/db.ts';
import { createApp } from '../server/app.ts';
import { Mailer } from '../server/mail.ts';
import type { MailMessage, Transport } from '../server/mail.ts';

export class MemoryTransport implements Transport {
  sent: MailMessage[] = [];
  async send(m: MailMessage) {
    this.sent.push(m);
  }
}

export interface Harness {
  db: Db;
  mailer: Mailer;
  mail: MemoryTransport;
  base: string;
  close: () => Promise<void>;
}

export async function startApp(): Promise<Harness> {
  const db = new Db(':memory:');
  const mail = new MemoryTransport();
  const { server, mailer } = createApp({ db, secret: 'test-secret', transport: mail });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { db, mailer, mail, base, close: () => new Promise((r) => server.close(() => (db.close(), r()))) };
}

export interface Resp<T = any> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
}

export function client(base: string, token?: string) {
  return async function call<T = any>(method: string, path: string, body?: unknown): Promise<Resp<T>> {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch { /* not json (csv) */ }
    return { status: res.status, body: parsed, text, headers: res.headers };
  };
}

/** Creates a company with an HR admin, starter config and three employees (one manager). */
export async function seedCompany(base: string, name = 'Acme') {
  const anon = client(base);
  const reg = await anon('POST', '/api/auth/register-company', { companyName: name, name: 'Hana HR', email: `hr@${name.toLowerCase()}.test`, password: 'password123' });
  const hr = client(base, reg.body.token);
  await hr('POST', '/api/admin/starter-pack');
  const t1 = (await hr('POST', '/api/teams', { name: 'Engineering' })).body.id as number;
  const t2 = (await hr('POST', '/api/teams', { name: 'Sales' })).body.id as number;
  const mk = async (n: string, role: string, teamId: number) => {
    const email = `${n.toLowerCase()}@${name.toLowerCase()}.test`;
    const r = await hr('POST', '/api/users', { name: n, email, role, teamId, password: 'password123' });
    const login = await anon('POST', '/api/auth/login', { email, password: 'password123' });
    return { id: r.body.id as number, call: client(base, login.body.token), email };
  };
  const alice = await mk('Alice', 'employee', t1);
  const bob = await mk('Bob', 'employee', t1);
  const mgr = await mk('Mona', 'manager', t1);
  const sam = await mk('Sam', 'employee', t2);
  const values = (await hr('GET', '/api/values')).body as { id: number; name: string }[];
  const badges = (await hr('GET', '/api/badges')).body as { id: number; name: string; points: number }[];
  return { hr, alice, bob, mgr, sam, teams: { eng: t1, sales: t2 }, values, badges, hrId: reg.body.user.id as number };
}
