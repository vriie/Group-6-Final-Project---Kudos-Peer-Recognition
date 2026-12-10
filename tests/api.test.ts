import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { client, seedCompany, startApp } from './helpers.ts';
import type { Harness } from './helpers.ts';

let h: Harness;
let s: Awaited<ReturnType<typeof seedCompany>>;
before(async () => {
  h = await startApp();
  s = await seedCompany(h.base);
});
after(() => h.close());

describe('FR1 auth and roles', () => {
  test('rejects unauthenticated requests and bad tokens', async () => {
    assert.equal((await client(h.base)('GET', '/api/me')).status, 401);
    assert.equal((await client(h.base, 'garbage.token')('GET', '/api/feed')).status, 401);
  });
  test('login fails with wrong password, succeeds with right one, passwords are hashed', async () => {
    const anon = client(h.base);
    assert.equal((await anon('POST', '/api/auth/login', { email: 'alice@acme.test', password: 'nope-nope' })).status, 401);
    const ok = await anon('POST', '/api/auth/login', { email: 'ALICE@acme.test', password: 'password123' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.role, 'employee');
    const row = h.db.get<{ password_hash: string }>("SELECT password_hash FROM users WHERE email='alice@acme.test'")!;
    assert.match(row.password_hash, /^scrypt\$/);
    assert.ok(!row.password_hash.includes('password123'));
  });
  test('login is rate limited after repeated failures', async () => {
    const anon = client(h.base);
    let last = 0;
    for (let i = 0; i < 10; i++) last = (await anon('POST', '/api/auth/login', { email: 'bob@acme.test', password: 'wrong-wrong' })).status;
    assert.equal(last, 429);
  });
  test('role-based access: only HR can configure, only manager/HR see analytics', async () => {
    assert.equal((await s.alice.call('POST', '/api/values', { name: 'X' })).status, 403);
    assert.equal((await s.mgr.call('POST', '/api/badges', { name: 'X', points: 5 })).status, 403);
    assert.equal((await s.alice.call('GET', '/api/analytics')).status, 403);
    assert.equal((await s.mgr.call('GET', '/api/analytics')).status, 200);
    assert.equal((await s.alice.call('GET', '/api/redemptions?scope=all')).status, 403);
  });
  test('user directory hides emails and roles from non-HR', async () => {
    const list = (await s.alice.call('GET', '/api/users')).body;
    assert.ok(list.length >= 4);
    assert.equal(list[0].email, undefined);
    assert.ok((await s.hr('GET', '/api/users')).body[0].email);
  });
  test('cannot remove the last HR admin', async () => {
    const r = await s.hr('PATCH', `/api/users/${s.hrId}`, { role: 'employee' });
    assert.equal(r.status, 409);
  });
  test('deactivated users can no longer use their token', async () => {
    const tmp = await s.hr('POST', '/api/users', { name: 'Temp', email: 'temp@acme.test' });
    assert.ok(tmp.body.tempPassword.length >= 10);
    const login = await client(h.base)('POST', '/api/auth/login', { email: 'temp@acme.test', password: tmp.body.tempPassword });
    const c = client(h.base, login.body.token);
    assert.equal((await c('GET', '/api/me')).status, 200);
    await s.hr('PATCH', `/api/users/${tmp.body.id}`, { active: false });
    assert.equal((await c('GET', '/api/me')).status, 401);
  });
  test('bulk CSV import creates users and teams and reports bad rows', async () => {
    const r = await s.hr('POST', '/api/users/import', { csv: 'name,email,team,role\nIvy,ivy@acme.test,Ops,manager\n"Lee, Jo",lee@acme.test,Ops,\nBad,not-an-email,,\nDup,alice@acme.test,,' });
    assert.equal(r.body.created.length, 2);
    assert.equal(r.body.errors.length, 2);
    assert.equal(r.body.created[0].role, 'manager');
  });
});

describe('FR2 configuration (no code changes)', () => {
  test('HR can add, rename and deactivate values and badges; inactive ones cannot be used', async () => {
    const v = await s.hr('POST', '/api/values', { name: 'Curiosity', emoji: '🔭' });
    assert.equal(v.status, 201);
    assert.equal((await s.hr('POST', '/api/values', { name: 'Curiosity' })).status, 409);
    await s.hr('PATCH', `/api/values/${v.body.id}`, { name: 'Curiosity+' });
    const b = await s.hr('POST', '/api/badges', { name: 'Gold Star', points: 50 });
    assert.equal(b.status, 201);
    await s.hr('PATCH', `/api/values/${v.body.id}`, { active: false });
    const names = (await s.alice.call('GET', '/api/values')).body.map((x: any) => x.name);
    assert.ok(!names.includes('Curiosity+'));
    const r = await s.alice.call('POST', '/api/recognitions', { recipientId: s.bob.id, valueId: v.body.id, message: 'hi' });
    assert.equal(r.status, 400);
  });
  test('validation errors are reported', async () => {
    assert.equal((await s.hr('POST', '/api/badges', { name: 'Bad', points: 0 })).status, 400);
    assert.equal((await s.hr('PUT', '/api/settings', { monthlyAllowance: -5 })).status, 400);
  });
});

describe('FR3/FR4/FR7 recognition, feed, notifications', () => {
  test('send public recognition: appears on feed, awards points, queues + sends email', async () => {
    const before = h.mail.sent.length;
    const badge = s.badges.find((b) => b.name === 'Above & Beyond')!;
    const r = await s.alice.call('POST', '/api/recognitions', { recipientId: s.bob.id, valueId: s.values[0]!.id, badgeId: badge.id, message: 'Great job on the release!', visibility: 'public' });
    assert.equal(r.status, 201);
    assert.equal(r.body.points, badge.points);
    const feed = (await s.sam.call('GET', '/api/feed')).body;
    assert.equal(feed.items[0].message, 'Great job on the release!');
    assert.equal((await s.bob.call('GET', '/api/points')).body.balance, badge.points);
    await h.mailer.flush();
    const mail = h.mail.sent.slice(before).find((m) => m.to === 'bob@acme.test');
    assert.ok(mail, 'recipient was emailed');
    assert.match(mail.subject, /Alice recognized you/);
  });
  test('default points apply when no badge is chosen; cannot recognize yourself or other tenants', async () => {
    const r = await s.alice.call('POST', '/api/recognitions', { recipientId: s.sam.id, valueId: s.values[0]!.id, message: 'Thanks' });
    assert.equal(r.body.points, 10);
    assert.equal((await s.alice.call('POST', '/api/recognitions', { recipientId: s.alice.id, valueId: s.values[0]!.id, message: 'me' })).status, 400);
    const other = await seedCompany(h.base, 'Globex');
    assert.equal((await s.alice.call('POST', '/api/recognitions', { recipientId: other.alice.id, valueId: s.values[0]!.id, message: 'x' })).status, 400);
  });
  test('FR1/NFR2 private recognition is visible only to sender and recipient', async () => {
    const r = await s.alice.call('POST', '/api/recognitions', { recipientId: s.bob.id, valueId: s.values[1]!.id, message: 'SECRET-PRAISE', visibility: 'private' });
    assert.equal(r.status, 201);
    const id = r.body.id;
    for (const who of [s.sam, s.mgr, { call: s.hr }]) {
      const company = JSON.stringify((await who.call('GET', '/api/feed')).body);
      const mine = JSON.stringify((await who.call('GET', '/api/feed?scope=mine')).body);
      assert.ok(!company.includes('SECRET-PRAISE') && !mine.includes('SECRET-PRAISE'));
      assert.equal((await who.call('POST', `/api/recognitions/${id}/comments`, { body: 'peek' })).status, 404);
    }
    for (const who of [s.alice, s.bob]) assert.ok(JSON.stringify((await who.call('GET', '/api/feed?scope=mine')).body).includes('SECRET-PRAISE'));
    assert.ok(!JSON.stringify((await s.bob.call('GET', '/api/feed')).body).includes('SECRET-PRAISE'));
    assert.equal((await s.bob.call('POST', `/api/recognitions/${id}/reactions`, { emoji: '👏' })).status, 400);
  });
  test('reactions toggle and comments are added; feed is tenant-isolated', async () => {
    const feed = (await s.sam.call('GET', '/api/feed')).body.items;
    const id = feed[0].id;
    let r = await s.sam.call('POST', `/api/recognitions/${id}/reactions`, { emoji: '👏' });
    assert.equal(r.body.reactions['👏'], 1);
    assert.deepEqual(r.body.myReactions, ['👏']);
    r = await s.sam.call('POST', `/api/recognitions/${id}/reactions`, { emoji: '👏' });
    assert.equal(r.body.reactions['👏'], undefined);
    assert.equal((await s.sam.call('POST', `/api/recognitions/${id}/reactions`, { emoji: '💩' })).status, 400);
    assert.equal((await s.sam.call('POST', `/api/recognitions/${id}/comments`, { body: 'Well deserved' })).body.comments[0].body, 'Well deserved');
    const globex = await seedCompany(h.base, 'Initech');
    assert.equal((await globex.alice.call('GET', '/api/feed')).body.items.length, 0);
    assert.equal((await globex.alice.call('POST', `/api/recognitions/${id}/comments`, { body: 'x' })).status, 404);
  });
  test('feed paginates with a cursor', async () => {
    for (let i = 0; i < 3; i++) await s.alice.call('POST', '/api/recognitions', { recipientId: s.sam.id, valueId: s.values[0]!.id, message: `page ${i}`, badgeId: s.badges[0]!.id });
    const p1 = (await s.sam.call('GET', '/api/feed?limit=2')).body;
    assert.equal(p1.items.length, 2);
    assert.ok(p1.nextBefore);
    const p2 = (await s.sam.call('GET', `/api/feed?limit=2&before=${p1.nextBefore}`)).body;
    assert.ok(p2.items.every((i: any) => i.id < p1.nextBefore));
  });
  test('XSS-looking text is stored verbatim (the client escapes it) and JSON-encoded', async () => {
    const r = await s.bob.call('POST', '/api/recognitions', { recipientId: s.sam.id, valueId: s.values[0]!.id, message: '<img src=x onerror=alert(1)>' });
    assert.equal(r.body.message, '<img src=x onerror=alert(1)>');
    assert.match(r.headers.get('content-type')!, /application\/json/);
  });
});

describe('Monthly allowance', () => {
  test('senders cannot exceed the allowance; HR can change it', async () => {
    const o = await seedCompany(h.base, 'Allowco');
    await o.hr('PUT', '/api/settings', { monthlyAllowance: 25, defaultPoints: 10 });
    const send = () => o.alice.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: o.values[0]!.id, message: 'x' });
    assert.equal((await send()).status, 201);
    assert.equal((await send()).status, 201);
    const third = await send();
    assert.equal(third.status, 422);
    assert.match(third.body.error, /5 points left/);
    assert.equal((await o.alice.call('GET', '/api/me')).body.points.allowance.remaining, 5);
    await o.hr('PUT', '/api/settings', { monthlyAllowance: 100 });
    assert.equal((await send()).status, 201);
  });
  test('concurrent sends cannot overspend', async () => {
    const o = await seedCompany(h.base, 'Raceco');
    await o.hr('PUT', '/api/settings', { monthlyAllowance: 30, defaultPoints: 10 });
    const rs = await Promise.all(Array.from({ length: 8 }, () => o.alice.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: o.values[0]!.id, message: 'x' })));
    assert.equal(rs.filter((r) => r.status === 201).length, 3);
  });
});

describe('FR5 points and rewards', () => {
  test('redeem reserves points, approval emails user, rejection refunds', async () => {
    const o = await seedCompany(h.base, 'Rewardco');
    const rewards = (await o.hr('GET', '/api/rewards')).body as { id: number; name: string; cost: number }[];
    const coffee = rewards.find((r) => r.name === 'Coffee gift card')!;
    // Alice gives Bob 5 x 10 points = 50 (allowance 100)
    for (let i = 0; i < 5; i++) await o.alice.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: o.values[0]!.id, message: `n${i}` });
    assert.equal((await o.bob.call('GET', '/api/points')).body.balance, 50);
    const expensive = rewards.find((r) => r.cost > 50)!;
    assert.equal((await o.bob.call('POST', `/api/rewards/${expensive.id}/redeem`)).status, 422);
    const red = await o.bob.call('POST', `/api/rewards/${coffee.id}/redeem`);
    assert.equal(red.status, 201);
    assert.equal(red.body.balance, 0);
    assert.equal((await o.bob.call('POST', `/api/rewards/${coffee.id}/redeem`)).status, 422);
    assert.equal((await o.bob.call('PATCH', `/api/redemptions/${red.body.id}`, { status: 'approved' })).status, 403);
    const pending = (await o.hr('GET', '/api/redemptions?scope=all&status=pending')).body;
    assert.equal(pending.length, 1);
    assert.equal((await o.hr('PATCH', `/api/redemptions/${red.body.id}`, { status: 'rejected' })).status, 204);
    assert.equal((await o.bob.call('GET', '/api/points')).body.balance, 50);
    assert.equal((await o.hr('PATCH', `/api/redemptions/${red.body.id}`, { status: 'approved' })).status, 409);
    // redeem again and approve
    const red2 = await o.bob.call('POST', `/api/rewards/${coffee.id}/redeem`);
    h.mail.sent.length = 0;
    await o.hr('PATCH', `/api/redemptions/${red2.body.id}`, { status: 'approved' });
    await h.mailer.flush();
    assert.ok(h.mail.sent.some((m) => m.to === 'bob@rewardco.test' && /approved/.test(m.subject)));
    assert.equal((await o.bob.call('GET', '/api/redemptions')).body[0].status, 'approved');
  });
  test('stock limits are enforced and restored on rejection; inactive rewards hidden', async () => {
    const o = await seedCompany(h.base, 'Stockco');
    for (let i = 0; i < 5; i++) await o.alice.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: o.values[0]!.id, message: `n${i}` });
    const r = await o.hr('POST', '/api/rewards', { name: 'Single mug', cost: 10, stock: 1 });
    const a = await o.bob.call('POST', `/api/rewards/${r.body.id}/redeem`);
    assert.equal(a.status, 201);
    assert.equal((await o.bob.call('POST', `/api/rewards/${r.body.id}/redeem`)).status, 409);
    await o.hr('PATCH', `/api/redemptions/${a.body.id}`, { status: 'rejected' });
    assert.equal((await o.bob.call('POST', `/api/rewards/${r.body.id}/redeem`)).status, 201);
    await o.hr('PATCH', `/api/rewards/${r.body.id}`, { active: false });
    assert.ok(!(await o.bob.call('GET', '/api/rewards')).body.some((x: any) => x.id === r.body.id));
  });
});

describe('FR6 analytics dashboard and CSV export', () => {
  test('HR sees company-wide totals by value, team and period', async () => {
    const o = await seedCompany(h.base, 'Statco');
    const [v1, v2] = o.values;
    await o.alice.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: v1!.id, message: 'a' });
    await o.alice.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: v1!.id, message: 'b', visibility: 'private' });
    await o.bob.call('POST', '/api/recognitions', { recipientId: o.sam.id, valueId: v2!.id, message: 'c' });
    for (const period of ['day', 'week', 'month']) {
      const a = (await o.hr('GET', `/api/analytics?period=${period}`)).body;
      assert.equal(a.totals.recognitions, 3);
      assert.equal(a.totals.points, 30);
      assert.equal(a.byValue.find((x: any) => x.id === v1!.id).count, 2);
      assert.equal(a.byTeam.find((x: any) => x.team === 'Engineering').count, 2);
      assert.equal(a.byTeam.find((x: any) => x.team === 'Sales').count, 1);
      assert.equal(a.overTime.reduce((n: number, p: any) => n + p.count, 0), 3);
    }
    const a = (await o.hr('GET', '/api/analytics')).body;
    assert.equal(a.totals.senders, 2);
    assert.equal(a.totals.participationRate, 40); // 2 senders / 5 active users (HR, Alice, Bob, Mona, Sam)
    assert.equal((await o.hr('GET', '/api/analytics?from=yesterday')).status, 400);
    assert.equal((await o.hr('GET', '/api/analytics?period=year')).status, 400);
  });
  test('date range filters results', async () => {
    const o = await seedCompany(h.base, 'Rangeco');
    await o.alice.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: o.values[0]!.id, message: 'a' });
    const old = (await o.hr('GET', '/api/analytics?from=2020-01-01&to=2020-12-31')).body;
    assert.equal(old.totals.recognitions, 0);
  });
  test('managers see only their team', async () => {
    const o = await seedCompany(h.base, 'Teamco');
    await o.alice.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: o.values[0]!.id, message: 'eng' });
    await o.sam.call('POST', '/api/recognitions', { recipientId: o.hrId, valueId: o.values[0]!.id, message: 'sales to HR' }); // involves no Engineering user
    const a = (await o.mgr.call('GET', '/api/analytics')).body;
    assert.equal(a.scope, 'team');
    assert.equal(a.totals.recognitions, 1);
    assert.ok(a.byTeam.every((t: any) => t.team === 'Engineering'));
    assert.equal((await o.hr('GET', '/api/analytics')).body.totals.recognitions, 2);
  });
  test('participation only counts the viewer\'s own scope and never exceeds 100%', async () => {
    const o = await seedCompany(h.base, 'Partco');
    // Sam (Sales) thanks Alice and Bob (Engineering); Alice thanks Bob.
    await o.sam.call('POST', '/api/recognitions', { recipientId: o.alice.id, valueId: o.values[0]!.id, message: 'x' });
    await o.sam.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: o.values[0]!.id, message: 'y' });
    await o.alice.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: o.values[0]!.id, message: 'z' });
    const m = (await o.mgr.call('GET', '/api/analytics')).body.totals;
    assert.equal(m.recognitions, 3);
    assert.equal(m.senders, 1); // only Alice is on the manager's team; Sam is outside it
    assert.equal(m.activeUsers, 3); // Alice, Bob, Mona
    assert.equal(m.participationRate, 33);
    const hr = (await o.hr('GET', '/api/analytics')).body.totals;
    assert.equal(hr.senders, 2); // Sam and Alice
    assert.equal(hr.participationRate, 40); // 2 of 5 active people
    // a deactivated sender no longer inflates the rate
    await o.hr('PATCH', `/api/users/${o.sam.id}`, { active: false });
    assert.equal((await o.hr('GET', '/api/analytics')).body.totals.senders, 1);
  });
  test('CSV export: hides private message text, neutralises formulas, escapes quotes', async () => {
    const o = await seedCompany(h.base, 'Csvco');
    await o.alice.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: o.values[0]!.id, message: '=HYPERLINK("http://evil")' });
    await o.alice.call('POST', '/api/recognitions', { recipientId: o.bob.id, valueId: o.values[0]!.id, message: 'PRIVATE-TEXT', visibility: 'private' });
    await o.bob.call('POST', '/api/recognitions', { recipientId: o.sam.id, valueId: o.values[0]!.id, message: 'plain, with comma' });
    const r = await o.hr('GET', '/api/analytics/export.csv');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type')!, /text\/csv/);
    assert.ok(!r.text.includes('PRIVATE-TEXT'));
    assert.ok(r.text.includes('(private)'));
    assert.ok(r.text.includes(`"'=HYPERLINK(""http://evil"")"`));
    assert.ok(r.text.includes('"plain, with comma"'));
    assert.equal((await o.alice.call('GET', '/api/analytics/export.csv')).status, 403);
  });
});

describe('Routing and headers', () => {
  test('unknown API routes 404, wrong method 405, security headers set, malformed JSON 400', async () => {
    const r = await fetch(h.base + '/api/nope');
    assert.equal(r.status, 404);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await client(h.base)('DELETE', '/api/auth/login')).status, 405);
    const bad = await fetch(h.base + '/api/auth/login', { method: 'POST', body: '{oops' });
    assert.equal(bad.status, 400);
  });
  test('NFR1 sanity: feed responds well under 2s with 300 recognitions', async () => {
    const o = await seedCompany(h.base, 'Bigco');
    const now = new Date().toISOString();
    h.db.tx(() => {
      for (let i = 0; i < 300; i++) h.db.run("INSERT INTO recognitions (company_id,sender_id,recipient_id,value_id,message,points,visibility,created_at) VALUES ((SELECT company_id FROM users WHERE id=?),?,?,?,?,10,'public',?)", o.alice.id, o.alice.id, o.bob.id, o.values[0]!.id, `m${i}`, now);
    });
    const t = performance.now();
    await o.hr('GET', '/api/feed');
    await o.hr('GET', '/api/analytics');
    assert.ok(performance.now() - t < 500);
  });
});
