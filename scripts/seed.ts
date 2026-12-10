import { Db, now } from '../server/db.ts';
import { hashPassword } from '../server/security.ts';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEMO_PASSWORD = 'demo1234';

/** Creates "Northwind Co." with 3 teams, 14 people, starter config and ~120 recognitions over the last 8 weeks. */
export async function seedDemo(db: Db, opts: { users?: number } = {}) {
  const hash = await hashPassword(DEMO_PASSWORD);
  const t0 = now();
  const company = db.run('INSERT INTO companies (name, monthly_allowance, default_points, created_at) VALUES (?,?,?,?)', 'Northwind Co.', 200, 10, t0).id;
  const teams = ['Engineering', 'Sales', 'Support'].map((n) => ({ n, id: db.run('INSERT INTO teams (company_id, name) VALUES (?,?)', company, n).id }));
  const people: { id: number; email: string }[] = [];
  const add = (name: string, email: string, role: string, team: number | null) => {
    const id = db.run('INSERT INTO users (company_id, team_id, email, name, password_hash, role, created_at) VALUES (?,?,?,?,?,?,?)', company, team, email, name, hash, role, t0).id;
    people.push({ id, email });
    return id;
  };
  add('Hana Okafor', 'hr@northwind.test', 'hr_admin', null);
  add('Marcus Lee', 'manager@northwind.test', 'manager', teams[0]!.id);
  add('Priya Nair', 'priya@northwind.test', 'employee', teams[0]!.id);
  const names = ['Diego Alvarez', 'Sofia Rossi', 'Tom Becker', 'Aiko Tanaka', 'Liam Walsh', 'Nora Haddad', 'Eli Cohen', 'Maya Singh', 'Omar Farouk', 'Chloe Martin', 'Ben Carter'];
  const extra = opts.users ?? names.length;
  for (let i = 0; i < extra; i++) add(names[i % names.length]! + (i >= names.length ? ` ${i}` : ''), `user${i + 1}@northwind.test`, 'employee', teams[(i + 1) % 3]!.id);

  const values = [['Teamwork', '🤝'], ['Customer Focus', '🎯'], ['Innovation', '💡'], ['Integrity', '🧭'], ['Initiative', '🚀']].map(([n, e]) => db.run('INSERT INTO company_values (company_id, name, emoji, description) VALUES (?,?,?,?)', company, n!, e!, '').id);
  const badges = [['Thank You', '🙏', 5], ['Above & Beyond', '🌟', 20], ['Problem Solver', '🧩', 15], ['Team Hero', '🦸', 30]].map(([n, e, p]) => ({ id: db.run('INSERT INTO badges (company_id, name, emoji, points) VALUES (?,?,?,?)', company, n as string, e as string, p as number).id, p: p as number }));
  [['Coffee gift card', 50, null], ['Extra half-day off', 400, null], ['Company swag pack', 150, 25]].forEach(([n, c, s]) => db.run('INSERT INTO rewards (company_id, name, description, cost, stock, created_at) VALUES (?,?,?,?,?,?)', company, n as string, '', c as number, s as number | null, t0));

  const msgs = [
    'Thanks for jumping in on the release at the last minute. You saved us a day!',
    'Your demo to the client was spot on. They loved the walkthrough.',
    'Really appreciate you taking the time to mentor me through the new codebase.',
    'That idea to batch the nightly jobs cut our run time in half. Brilliant.',
    'Thank you for owning the incident follow-up and writing it up so clearly.',
    'You stayed calm and kind with a really tough customer today. Impressive.',
    'Thanks for covering my on-call shift. I owe you one!',
    'The new onboarding doc is fantastic. Already saved me hours.',
  ];
  let seed = 42;
  const rnd = (n: number) => ((seed = (seed * 1664525 + 1013904223) % 4294967296), Math.floor((seed / 4294967296) * n));
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).getTime();
  db.tx(() => {
    for (let i = 0; i < 120; i++) {
      const sender = people[rnd(people.length)]!;
      let rcpt = people[rnd(people.length)]!;
      if (rcpt.id === sender.id) rcpt = people[(people.indexOf(sender) + 1) % people.length]!;
      const badge = rnd(3) === 0 ? badges[rnd(badges.length)]! : null;
      const pts = badge?.p ?? 10;
      // Spread over 56 days (skewed to recent). Keep days in the current month modest so allowances stay valid.
      const when = new Date(Date.now() - Math.floor((rnd(100) / 100) ** 1.5 * 56 * 86_400_000) - rnd(86_400_000)).toISOString();
      const month = new Date(when).getTime() >= monthStart;
      void month;
      const rid = db.run('INSERT INTO recognitions (company_id, sender_id, recipient_id, value_id, badge_id, message, points, visibility, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        company, sender.id, rcpt.id, values[rnd(values.length)]!, badge?.id ?? null, msgs[rnd(msgs.length)]!, pts, rnd(8) === 0 ? 'private' : 'public', when).id;
      db.run("INSERT INTO point_ledger (company_id, user_id, delta, kind, note, ref_id, created_at) VALUES (?,?,?,'earned','Recognition',?,?)", company, rcpt.id, pts, rid, when);
      if (rnd(3) === 0 && sender.id !== rcpt.id) db.run('INSERT OR IGNORE INTO reactions (recognition_id, user_id, emoji) VALUES (?,?,?)', rid, people[rnd(people.length)]!.id, ['👏', '🎉', '❤️', '🙌'][rnd(4)]!);
    }
  });
  return { company, people };
}

// CLI: node scripts/seed.ts  (writes to DATABASE_FILE or ./data/recognition.db)
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.env.DATABASE_FILE ?? resolve(dirname(fileURLToPath(import.meta.url)), '../data/recognition.db');
  const db = new Db(file);
  if (db.get('SELECT 1 FROM companies WHERE name = ?', 'Northwind Co.')) {
    console.log('Demo company already exists; nothing to do.');
  } else {
    await seedDemo(db);
    console.log(`Seeded demo data in ${file}\n  HR admin: hr@northwind.test / ${DEMO_PASSWORD}\n  Manager : manager@northwind.test / ${DEMO_PASSWORD}\n  Employee: priya@northwind.test / ${DEMO_PASSWORD}`);
  }
  db.close();
}
