import { z } from 'zod';
import type { Db } from '../db.ts';
import { now } from '../db.ts';
import { HttpError, Router, created, parse } from '../http.ts';
import type { User } from '../http.ts';
import { DUMMY_HASH, RateLimiter, hashPassword, randomPassword, signToken, verifyPassword } from '../security.ts';
import { allowanceFor, balanceOf, buildUpdate } from '../points.ts';

const email = z.string().trim().toLowerCase().email().max(200);
const password = z.string().min(8, 'Password must be at least 8 characters').max(128);
const role = z.enum(['employee', 'manager', 'hr_admin']);

export const publicUser = (u: User) => ({ id: u.id, name: u.name, email: u.email, role: u.role, teamId: u.team_id, companyId: u.company_id });

export function meSummary(db: Db, u: User) {
  const c = db.get<{ id: number; name: string; monthly_allowance: number; default_points: number }>('SELECT * FROM companies WHERE id = ?', u.company_id)!;
  return {
    user: publicUser(u),
    company: { id: c.id, name: c.name, monthlyAllowance: c.monthly_allowance, defaultPoints: c.default_points },
    points: { balance: balanceOf(db, u.id), allowance: allowanceFor(db, u.company_id, u.id) },
  };
}

function ensureTeam(db: Db, companyId: number, name: string): number {
  db.run('INSERT OR IGNORE INTO teams (company_id, name) VALUES (?, ?)', companyId, name);
  return db.get<{ id: number }>('SELECT id FROM teams WHERE company_id = ? AND name = ?', companyId, name)!.id;
}

function teamIdFor(db: Db, companyId: number, teamId: number | null | undefined): number | null {
  if (teamId == null) return null;
  if (!db.get('SELECT 1 FROM teams WHERE id = ? AND company_id = ?', teamId, companyId)) throw new HttpError(400, 'Unknown team');
  return teamId;
}

function activeHrCount(db: Db, companyId: number): number {
  return db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE company_id=? AND role='hr_admin' AND active=1", companyId)!.n;
}

/** Tiny CSV line parser supporting double-quoted fields. */
function csvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (q) {
      if (ch === '"' && line[i + 1] === '"') (cur += '"', i++);
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') (out.push(cur.trim()), (cur = ''));
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function registerAuth(router: Router, db: Db, secret: string): void {
  const loginLimiter = new RateLimiter(8, 5 * 60_000);

  // FR1 — first-time company setup creates the company and its first HR Admin.
  router.add('POST', '/api/auth/register-company', async (ctx) => {
    const b = parse(z.object({ companyName: z.string().trim().min(2).max(100), name: z.string().trim().min(1).max(100), email, password }), ctx.body);
    if (db.get('SELECT 1 FROM users WHERE email = ?', b.email)) throw new HttpError(409, 'That email is already registered');
    const pwHash = await hashPassword(b.password);
    const user = db.tx(() => {
      const c = db.run('INSERT INTO companies (name, created_at) VALUES (?, ?)', b.companyName, now());
      const u = db.run('INSERT INTO users (company_id, email, name, password_hash, role, created_at) VALUES (?,?,?,?,?,?)', c.id, b.email, b.name, pwHash, 'hr_admin', now());
      return db.get<User>('SELECT * FROM users WHERE id = ?', u.id)!;
    });
    return created({ token: signToken({ uid: user.id }, secret), ...meSummary(db, user) });
  }, { public: true });

  router.add('POST', '/api/auth/login', async (ctx) => {
    const b = parse(z.object({ email, password: z.string().min(1).max(128) }), ctx.body);
    const key = `${ctx.ip}|${b.email}`;
    if (loginLimiter.tooMany(key)) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
    const u = db.get<User & { password_hash: string }>('SELECT * FROM users WHERE email = ? AND active = 1', b.email);
    const ok = await verifyPassword(b.password, u?.password_hash ?? DUMMY_HASH);
    if (!u || !ok) {
      loginLimiter.record(key);
      throw new HttpError(401, 'Invalid email or password');
    }
    loginLimiter.reset(key);
    return { token: signToken({ uid: u.id }, secret), ...meSummary(db, u) };
  }, { public: true });

  router.add('GET', '/api/me', (ctx) => meSummary(db, ctx.user));

  router.add('POST', '/api/me/password', async (ctx) => {
    const b = parse(z.object({ current: z.string().max(128), next: password }), ctx.body);
    const row = db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', ctx.user.id)!;
    if (!(await verifyPassword(b.current, row.password_hash))) throw new HttpError(400, 'Current password is incorrect');
    db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(b.next), ctx.user.id);
  });

  // ---- Teams
  router.add('GET', '/api/teams', (ctx) => db.all('SELECT id, name FROM teams WHERE company_id = ? ORDER BY name', ctx.user.company_id));
  router.add('POST', '/api/teams', (ctx) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80) }), ctx.body);
    if (db.get('SELECT 1 FROM teams WHERE company_id = ? AND name = ?', ctx.user.company_id, b.name)) throw new HttpError(409, 'Team already exists');
    return created({ id: ensureTeam(db, ctx.user.company_id, b.name), name: b.name });
  }, { roles: ['hr_admin'] });

  // ---- Users
  router.add('GET', '/api/users', (ctx) => {
    const hr = ctx.user.role === 'hr_admin';
    const rows = db.all<{ id: number; name: string; email: string; role: string; team_id: number | null; team_name: string | null; active: number }>(
      `SELECT u.id, u.name, u.email, u.role, u.team_id, t.name AS team_name, u.active
         FROM users u LEFT JOIN teams t ON t.id = u.team_id
        WHERE u.company_id = ? ${hr ? '' : 'AND u.active = 1'} ORDER BY u.name`, ctx.user.company_id);
    // Only HR sees emails, roles and inactive accounts.
    return rows.map((r) => hr
      ? { id: r.id, name: r.name, email: r.email, role: r.role, teamId: r.team_id, teamName: r.team_name, active: !!r.active }
      : { id: r.id, name: r.name, teamId: r.team_id, teamName: r.team_name });
  });

  router.add('POST', '/api/users', async (ctx) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(100), email, role: role.default('employee'), teamId: z.number().int().nullable().optional(), password: password.optional() }), ctx.body);
    if (db.get('SELECT 1 FROM users WHERE email = ?', b.email)) throw new HttpError(409, 'That email is already registered');
    const pw = b.password ?? randomPassword();
    const team = teamIdFor(db, ctx.user.company_id, b.teamId);
    const r = db.run('INSERT INTO users (company_id, team_id, email, name, password_hash, role, created_at) VALUES (?,?,?,?,?,?,?)', ctx.user.company_id, team, b.email, b.name, await hashPassword(pw), b.role, now());
    return created({ id: r.id, email: b.email, tempPassword: b.password ? undefined : pw });
  }, { roles: ['hr_admin'] });

  router.add('PATCH', '/api/users/:id', async (ctx) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(100), role, teamId: z.number().int().nullable(), active: z.boolean(), password }).partial(), ctx.body);
    const target = db.get<User>('SELECT * FROM users WHERE id = ? AND company_id = ?', Number(ctx.params.id), ctx.user.company_id);
    if (!target) throw new HttpError(404, 'User not found');
    const losesHr = target.role === 'hr_admin' && target.active === 1 && ((b.role && b.role !== 'hr_admin') || b.active === false);
    if (losesHr && activeHrCount(db, ctx.user.company_id) <= 1) throw new HttpError(409, 'The company needs at least one active HR Admin');
    if (b.teamId !== undefined) teamIdFor(db, ctx.user.company_id, b.teamId);
    const { sets, vals } = buildUpdate(b, { name: 'name', role: 'role', teamId: 'team_id', active: 'active' });
    if (sets) db.run(`UPDATE users SET ${sets} WHERE id = ?`, ...vals, target.id);
    if (b.password) db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(b.password), target.id);
  }, { roles: ['hr_admin'] });

  // Bulk import: "name,email,team,role" per line (header optional). Speeds up first-time setup.
  router.add('POST', '/api/users/import', async (ctx) => {
    const b = parse(z.object({ csv: z.string().max(200_000) }), ctx.body);
    const createdRows: { name: string; email: string; team: string | null; role: string; tempPassword: string }[] = [];
    const errors: { line: number; message: string }[] = [];
    const lines = b.csv.split(/\r?\n/);
    if (lines.length > 500) throw new HttpError(400, 'Import at most 500 rows at a time');
    // Passwords are hashed before the transaction opens (hashing is async); only rows that look usable need one.
    const prepared = await Promise.all(lines.map(async (raw) => {
      if (!(csvLine(raw)[1] ?? '').includes('@')) return null;
      const pw = randomPassword();
      return { pw, hash: await hashPassword(pw) };
    }));
    db.tx(() => {
      lines.forEach((raw, i) => {
        if (!raw.trim()) return;
        const [name = '', em = '', team = '', rl = ''] = csvLine(raw);
        if (i === 0 && !em.includes('@')) return; // header
        const e = em.toLowerCase();
        const roleName = rl.trim().toLowerCase().replace(/[ -]/g, '_') || 'employee';
        if (!name || !z.string().email().safeParse(e).success) return void errors.push({ line: i + 1, message: 'Needs a name and a valid email' });
        if (!['employee', 'manager', 'hr_admin'].includes(roleName)) return void errors.push({ line: i + 1, message: `Unknown role "${rl}"` });
        if (db.get('SELECT 1 FROM users WHERE email = ?', e)) return void errors.push({ line: i + 1, message: `${e} already exists` });
        const { pw, hash } = prepared[i] ?? { pw: randomPassword(), hash: '' };
        db.run('INSERT INTO users (company_id, team_id, email, name, password_hash, role, created_at) VALUES (?,?,?,?,?,?,?)', ctx.user.company_id, team ? ensureTeam(db, ctx.user.company_id, team) : null, e, name, hash, roleName, now());
        createdRows.push({ name, email: e, team: team || null, role: roleName, tempPassword: pw });
      });
    });
    return { created: createdRows, errors };
  }, { roles: ['hr_admin'] });
}
