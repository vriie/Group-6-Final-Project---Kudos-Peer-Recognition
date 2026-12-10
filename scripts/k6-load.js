// Optional k6 version of the NFR1 load test against a running deployment.
//   k6 run -e BASE=https://your-host scripts/k6-load.js
// Requires demo data (npm run seed) so that user1..user100@northwind.test exist, or adjust the emails.
import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  vus: 100,
  duration: '60s',
  thresholds: { 'http_req_duration{page:load}': ['p(95)<2000'], http_req_failed: ['rate<0.01'] },
};
const BASE = __ENV.BASE || 'http://localhost:3000';

export default function () {
  const n = (__VU % 11) + 1;
  const login = http.post(`${BASE}/api/auth/login`, JSON.stringify({ email: `user${n}@northwind.test`, password: 'demo1234' }), { headers: { 'Content-Type': 'application/json' } });
  check(login, { 'logged in': (r) => r.status === 200 });
  const h = { headers: { Authorization: `Bearer ${login.json('token')}` }, tags: { page: 'load' } };
  for (const p of ['/api/me', '/api/feed', '/api/values', '/api/rewards']) check(http.get(BASE + p, h), { ok: (r) => r.status === 200 });
  sleep(1);
}
