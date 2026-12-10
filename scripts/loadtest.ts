// NFR1 load test: 100 concurrent virtual users, each signs in then loads the pages a real user would.
// Reports p50/p95/max for page-load API calls and checks p95 < 2000 ms.   Usage: npm run loadtest [-- --url http://host:3000]
import type { AddressInfo } from 'node:net';
import { Db } from '../server/db.ts';
import { createApp } from '../server/app.ts';
import { seedDemo, DEMO_PASSWORD } from './seed.ts';

const USERS = 100;
const urlArg = process.argv.indexOf('--url');
let base = urlArg > 0 ? process.argv[urlArg + 1]! : '';
let stop = async () => {};
let emails: string[] = [];

if (!base) {
  const db = new Db(':memory:');
  const { people } = await seedDemo(db, { users: USERS - 3 });
  emails = people.map((p) => p.email);
  const { server } = createApp({ db, secret: 'load-test' });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stop = () => new Promise((r) => server.close(() => r()));
} else emails = Array.from({ length: USERS }, (_, i) => `user${i + 1}@northwind.test`);

const pageTimes: number[] = [];
const loginTimes: number[] = [];
let errors = 0;

async function timed(list: number[], path: string, token?: string, init?: RequestInit) {
  const t = performance.now();
  const res = await fetch(base + path, { ...init, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  await res.arrayBuffer();
  list.push(performance.now() - t);
  if (!res.ok) errors++;
  return res;
}

async function virtualUser(email: string) {
  const t = performance.now();
  const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: DEMO_PASSWORD }) });
  loginTimes.push(performance.now() - t);
  if (!login.ok) return void errors++;
  const { token, user } = (await login.json()) as { token: string; user: { role: string } };
  const paths = ['/api/me', '/api/feed', '/api/values', '/api/users', '/api/rewards'];
  if (user.role !== 'employee') paths.push('/api/analytics?period=week', '/api/analytics?period=month');
  for (let round = 0; round < 5; round++) await Promise.all(paths.map((p) => timed(pageTimes, p, token)));
}

const started = performance.now();
await Promise.all(emails.slice(0, USERS).map(virtualUser));
const secs = (performance.now() - started) / 1000;
const pct = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)]!;
const fmt = (n: number) => `${n.toFixed(0)} ms`;
console.log(`Virtual users: ${USERS}   requests: ${pageTimes.length + loginTimes.length}   errors: ${errors}   wall: ${secs.toFixed(1)}s`);
console.log(`Page-load API calls  p50 ${fmt(pct(pageTimes, 50))}   p95 ${fmt(pct(pageTimes, 95))}   max ${fmt(Math.max(...pageTimes))}`);
console.log(`Sign-in (all 100 at once) p50 ${fmt(pct(loginTimes, 50))}   p95 ${fmt(pct(loginTimes, 95))}`);
const ok = pct(pageTimes, 95) < 2000 && errors === 0;
console.log(ok ? 'PASS: p95 page load < 2000 ms with 100 concurrent users' : 'FAIL: NFR1 not met');
await stop();
process.exit(ok ? 0 : 1);
