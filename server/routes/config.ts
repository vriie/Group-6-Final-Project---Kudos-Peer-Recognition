import { z } from 'zod';
import type { Db } from '../db.ts';
import { HttpError, Router, created, parse } from '../http.ts';
import { buildUpdate } from '../points.ts';

const emoji = z.string().trim().min(1).max(8);

const STARTER = {
  values: [
    { name: 'Teamwork', emoji: '🤝', description: 'Helping colleagues and sharing the load' },
    { name: 'Customer Focus', emoji: '🎯', description: 'Going the extra mile for customers' },
    { name: 'Innovation', emoji: '💡', description: 'Trying new ideas and improving how we work' },
    { name: 'Integrity', emoji: '🧭', description: 'Doing the right thing, even when it is hard' },
    { name: 'Initiative', emoji: '🚀', description: 'Taking ownership without being asked' },
  ],
  badges: [
    { name: 'Thank You', emoji: '🙏', points: 5, description: 'A quick note of thanks' },
    { name: 'Above & Beyond', emoji: '🌟', points: 20, description: 'Went well past what was expected' },
    { name: 'Problem Solver', emoji: '🧩', points: 15, description: 'Cracked a tough problem' },
    { name: 'Team Hero', emoji: '🦸', points: 30, description: 'Saved the day for the team' },
  ],
  rewards: [
    { name: 'Coffee gift card', cost: 50, description: 'A $10 coffee shop card', stock: null },
    { name: 'Extra half-day off', cost: 400, description: 'Subject to manager scheduling', stock: null },
    { name: 'Company swag pack', cost: 150, description: 'Hoodie, mug and stickers', stock: 25 },
  ],
};

export function registerConfig(router: Router, db: Db): void {
  // ---- Company values (FR2)
  router.add('GET', '/api/values', (ctx) => {
    const all = ctx.query.get('all') === '1' && ctx.user.role === 'hr_admin';
    return db.all<{ id: number; name: string; description: string; emoji: string; active: number }>(
      `SELECT id, name, description, emoji, active FROM company_values WHERE company_id = ? ${all ? '' : 'AND active = 1'} ORDER BY name`, ctx.user.company_id,
    ).map((v) => ({ ...v, active: !!v.active }));
  });
  router.add('POST', '/api/values', (ctx) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(60), description: z.string().trim().max(200).default(''), emoji: emoji.default('⭐') }), ctx.body);
    if (db.get('SELECT 1 FROM company_values WHERE company_id=? AND name=?', ctx.user.company_id, b.name)) throw new HttpError(409, 'A value with that name already exists');
    return created({ id: db.run('INSERT INTO company_values (company_id, name, description, emoji) VALUES (?,?,?,?)', ctx.user.company_id, b.name, b.description, b.emoji).id });
  }, { roles: ['hr_admin'] });
  router.add('PATCH', '/api/values/:id', (ctx) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(60), description: z.string().trim().max(200), emoji, active: z.boolean() }).partial(), ctx.body);
    const { sets, vals } = buildUpdate(b, { name: 'name', description: 'description', emoji: 'emoji', active: 'active' });
    if (!sets) return;
    try {
      const r = db.run(`UPDATE company_values SET ${sets} WHERE id = ? AND company_id = ?`, ...vals, Number(ctx.params.id), ctx.user.company_id);
      if (!r.changes) throw new HttpError(404, 'Value not found');
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(409, 'A value with that name already exists');
    }
  }, { roles: ['hr_admin'] });

  // ---- Badges
  router.add('GET', '/api/badges', (ctx) => {
    const all = ctx.query.get('all') === '1' && ctx.user.role === 'hr_admin';
    return db.all<{ id: number; name: string; description: string; emoji: string; points: number; active: number }>(
      `SELECT id, name, description, emoji, points, active FROM badges WHERE company_id = ? ${all ? '' : 'AND active = 1'} ORDER BY points, name`, ctx.user.company_id,
    ).map((v) => ({ ...v, active: !!v.active }));
  });
  router.add('POST', '/api/badges', (ctx) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(60), description: z.string().trim().max(200).default(''), emoji: emoji.default('🏅'), points: z.number().int().min(1).max(1000) }), ctx.body);
    if (db.get('SELECT 1 FROM badges WHERE company_id=? AND name=?', ctx.user.company_id, b.name)) throw new HttpError(409, 'A badge with that name already exists');
    return created({ id: db.run('INSERT INTO badges (company_id, name, description, emoji, points) VALUES (?,?,?,?,?)', ctx.user.company_id, b.name, b.description, b.emoji, b.points).id });
  }, { roles: ['hr_admin'] });
  router.add('PATCH', '/api/badges/:id', (ctx) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(60), description: z.string().trim().max(200), emoji, points: z.number().int().min(1).max(1000), active: z.boolean() }).partial(), ctx.body);
    const { sets, vals } = buildUpdate(b, { name: 'name', description: 'description', emoji: 'emoji', points: 'points', active: 'active' });
    if (!sets) return;
    try {
      const r = db.run(`UPDATE badges SET ${sets} WHERE id = ? AND company_id = ?`, ...vals, Number(ctx.params.id), ctx.user.company_id);
      if (!r.changes) throw new HttpError(404, 'Badge not found');
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(409, 'A badge with that name already exists');
    }
  }, { roles: ['hr_admin'] });

  // ---- Company settings
  router.add('PUT', '/api/settings', (ctx) => {
    const b = parse(z.object({ name: z.string().trim().min(2).max(100), monthlyAllowance: z.number().int().min(0).max(100000), defaultPoints: z.number().int().min(1).max(1000) }).partial(), ctx.body);
    const { sets, vals } = buildUpdate(b, { name: 'name', monthlyAllowance: 'monthly_allowance', defaultPoints: 'default_points' });
    if (sets) db.run(`UPDATE companies SET ${sets} WHERE id = ?`, ...vals, ctx.user.company_id);
  }, { roles: ['hr_admin'] });

  // ---- One-click starter set (adds only what is missing)
  router.add('POST', '/api/admin/starter-pack', (ctx) => {
    const cid = ctx.user.company_id;
    return db.tx(() => {
      let n = 0;
      for (const v of STARTER.values) n += db.run('INSERT OR IGNORE INTO company_values (company_id, name, description, emoji) VALUES (?,?,?,?)', cid, v.name, v.description, v.emoji).changes;
      for (const x of STARTER.badges) n += db.run('INSERT OR IGNORE INTO badges (company_id, name, description, emoji, points) VALUES (?,?,?,?,?)', cid, x.name, x.description, x.emoji, x.points).changes;
      for (const r of STARTER.rewards) {
        if (!db.get('SELECT 1 FROM rewards WHERE company_id=? AND name=?', cid, r.name))
          n += db.run('INSERT INTO rewards (company_id, name, description, cost, stock, created_at) VALUES (?,?,?,?,?,?)', cid, r.name, r.description, r.cost, r.stock, new Date().toISOString()).changes;
      }
      return { added: n };
    });
  }, { roles: ['hr_admin'] });
}
