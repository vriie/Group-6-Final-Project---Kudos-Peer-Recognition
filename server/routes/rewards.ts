import { z } from 'zod';
import type { Db } from '../db.ts';
import { now } from '../db.ts';
import { HttpError, Router, created, parse } from '../http.ts';
import type { User } from '../http.ts';
import type { Mailer } from '../mail.ts';
import { allowanceFor, balanceOf, buildUpdate } from '../points.ts';

interface RewardRow { id: number; name: string; description: string; cost: number; stock: number | null; active: number }
const shapeReward = (r: RewardRow) => ({ id: r.id, name: r.name, description: r.description, cost: r.cost, stock: r.stock, active: !!r.active });

export function registerRewards(router: Router, db: Db, mailer: Mailer): void {
  router.add('GET', '/api/points', (ctx) => ({
    balance: balanceOf(db, ctx.user.id),
    allowance: allowanceFor(db, ctx.user.company_id, ctx.user.id),
    history: db.all<{ id: number; delta: number; kind: string; note: string; created_at: string }>(
      'SELECT id, delta, kind, note, created_at FROM point_ledger WHERE user_id = ? ORDER BY id DESC LIMIT 50', ctx.user.id),
  }));

  // ---- Catalogue (FR5)
  router.add('GET', '/api/rewards', (ctx) => {
    const all = ctx.query.get('all') === '1' && ctx.user.role === 'hr_admin';
    return db.all<RewardRow>(`SELECT id, name, description, cost, stock, active FROM rewards WHERE company_id = ? ${all ? '' : 'AND active = 1'} ORDER BY cost, name`, ctx.user.company_id).map(shapeReward);
  });
  router.add('POST', '/api/rewards', (ctx) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80), description: z.string().trim().max(300).default(''), cost: z.number().int().min(1).max(1_000_000), stock: z.number().int().min(0).nullable().default(null) }), ctx.body);
    return created({ id: db.run('INSERT INTO rewards (company_id, name, description, cost, stock, created_at) VALUES (?,?,?,?,?,?)', ctx.user.company_id, b.name, b.description, b.cost, b.stock, now()).id });
  }, { roles: ['hr_admin'] });
  router.add('PATCH', '/api/rewards/:id', (ctx) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80), description: z.string().trim().max(300), cost: z.number().int().min(1).max(1_000_000), stock: z.number().int().min(0).nullable(), active: z.boolean() }).partial(), ctx.body);
    const { sets, vals } = buildUpdate(b, { name: 'name', description: 'description', cost: 'cost', stock: 'stock', active: 'active' });
    if (!sets) return;
    if (!db.run(`UPDATE rewards SET ${sets} WHERE id = ? AND company_id = ?`, ...vals, Number(ctx.params.id), ctx.user.company_id).changes) throw new HttpError(404, 'Reward not found');
  }, { roles: ['hr_admin'] });

  // ---- Redeem: points are reserved immediately and refunded if HR rejects.
  router.add('POST', '/api/rewards/:id/redeem', (ctx) => {
    const u = ctx.user;
    const out = db.tx(() => {
      const r = db.get<RewardRow>('SELECT * FROM rewards WHERE id = ? AND company_id = ? AND active = 1', Number(ctx.params.id), u.company_id);
      if (!r) throw new HttpError(404, 'Reward not found');
      if (r.stock !== null && r.stock <= 0) throw new HttpError(409, 'This reward is out of stock');
      const bal = balanceOf(db, u.id);
      if (bal < r.cost) throw new HttpError(422, `Not enough points: you have ${bal}, this costs ${r.cost}`);
      const red = db.run("INSERT INTO redemptions (company_id, user_id, reward_id, cost, status, created_at) VALUES (?,?,?,?, 'pending', ?)", u.company_id, u.id, r.id, r.cost, now());
      db.run("INSERT INTO point_ledger (company_id, user_id, delta, kind, note, ref_id, created_at) VALUES (?,?,?,'redeemed',?,?,?)", u.company_id, u.id, -r.cost, `Redeemed: ${r.name}`, red.id, now());
      if (r.stock !== null) db.run('UPDATE rewards SET stock = stock - 1 WHERE id = ?', r.id);
      return { id: red.id, reward: r.name, cost: r.cost, status: 'pending', balance: bal - r.cost };
    });
    return created(out);
  });

  const SEL = `SELECT d.id, d.status, d.cost, d.created_at, d.decided_at, d.user_id, u.name AS user_name, w.name AS reward_name
                 FROM redemptions d JOIN users u ON u.id = d.user_id JOIN rewards w ON w.id = d.reward_id`;
  interface RedRow { id: number; status: string; cost: number; created_at: string; decided_at: string | null; user_id: number; user_name: string; reward_name: string }
  const shape = (r: RedRow) => ({ id: r.id, status: r.status, cost: r.cost, createdAt: r.created_at, decidedAt: r.decided_at, user: { id: r.user_id, name: r.user_name }, reward: r.reward_name });

  router.add('GET', '/api/redemptions', (ctx) => {
    const u = ctx.user;
    if (ctx.query.get('scope') === 'all') {
      if (u.role !== 'hr_admin') throw new HttpError(403, 'You do not have permission to do that');
      const st = ctx.query.get('status');
      return db.all<RedRow>(`${SEL} WHERE d.company_id = ? ${st ? 'AND d.status = ?' : ''} ORDER BY d.id DESC LIMIT 200`, u.company_id, ...(st ? [st] : [])).map(shape);
    }
    return db.all<RedRow>(`${SEL} WHERE d.user_id = ? ORDER BY d.id DESC LIMIT 100`, u.id).map(shape);
  });

  router.add('PATCH', '/api/redemptions/:id', (ctx) => {
    const b = parse(z.object({ status: z.enum(['approved', 'rejected']) }), ctx.body);
    const u = ctx.user;
    db.tx(() => {
      const d = db.get<{ id: number; user_id: number; reward_id: number; cost: number; status: string }>('SELECT * FROM redemptions WHERE id = ? AND company_id = ?', Number(ctx.params.id), u.company_id);
      if (!d) throw new HttpError(404, 'Redemption not found');
      if (d.status !== 'pending') throw new HttpError(409, `Already ${d.status}`);
      db.run('UPDATE redemptions SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?', b.status, u.id, now(), d.id);
      const w = db.get<{ name: string; stock: number | null }>('SELECT name, stock FROM rewards WHERE id = ?', d.reward_id)!;
      if (b.status === 'rejected') {
        db.run("INSERT INTO point_ledger (company_id, user_id, delta, kind, note, ref_id, created_at) VALUES (?,?,?,'refund',?,?,?)", u.company_id, d.user_id, d.cost, `Refund: ${w.name}`, d.id, now());
        if (w.stock !== null) db.run('UPDATE rewards SET stock = stock + 1 WHERE id = ?', d.reward_id);
      }
      const rcpt = db.get<User>('SELECT * FROM users WHERE id = ?', d.user_id)!;
      mailer.enqueue(u.company_id, rcpt.email,
        b.status === 'approved' ? `Your reward "${w.name}" was approved 🎁` : `Your reward request "${w.name}" was declined`,
        b.status === 'approved' ? `Hi ${rcpt.name},\n\nGood news: your redemption of "${w.name}" (${d.cost} points) has been approved.` : `Hi ${rcpt.name},\n\nYour redemption of "${w.name}" could not be approved. Your ${d.cost} points have been returned to your balance.`);
    });
    mailer.kick();
  }, { roles: ['hr_admin'] });
}
