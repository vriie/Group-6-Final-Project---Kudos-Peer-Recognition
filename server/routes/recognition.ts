import { z } from 'zod';
import type { Db } from '../db.ts';
import { now } from '../db.ts';
import { HttpError, Router, created, parse } from '../http.ts';
import type { User } from '../http.ts';
import type { Mailer } from '../mail.ts';
import { allowanceFor } from '../points.ts';

export const REACTIONS = ['👏', '❤️', '🎉', '🙌'] as const;

interface RecRow {
  id: number; sender_id: number; sender_name: string; recipient_id: number; recipient_name: string;
  value_id: number; value_name: string; value_emoji: string; badge_id: number | null; badge_name: string | null; badge_emoji: string | null;
  message: string; points: number; visibility: 'public' | 'private'; created_at: string;
}

const SELECT = `
  SELECT r.id, r.sender_id, s.name AS sender_name, r.recipient_id, t.name AS recipient_name,
         r.value_id, v.name AS value_name, v.emoji AS value_emoji,
         r.badge_id, b.name AS badge_name, b.emoji AS badge_emoji,
         r.message, r.points, r.visibility, r.created_at
    FROM recognitions r
    JOIN users s ON s.id = r.sender_id
    JOIN users t ON t.id = r.recipient_id
    JOIN company_values v ON v.id = r.value_id
    LEFT JOIN badges b ON b.id = r.badge_id`;

/** Attaches reactions and comments to rows and shapes them for the API. */
function serialize(db: Db, rows: RecRow[], viewerId: number) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => '?').join(',');
  const reacts = db.all<{ recognition_id: number; user_id: number; emoji: string }>(`SELECT recognition_id, user_id, emoji FROM reactions WHERE recognition_id IN (${marks})`, ...ids);
  const comments = db.all<{ id: number; recognition_id: number; user_id: number; name: string; body: string; created_at: string }>(
    `SELECT c.id, c.recognition_id, c.user_id, u.name, c.body, c.created_at FROM comments c JOIN users u ON u.id = c.user_id WHERE c.recognition_id IN (${marks}) ORDER BY c.id`, ...ids);
  return rows.map((r) => {
    const counts: Record<string, number> = {};
    const mine: string[] = [];
    for (const x of reacts) {
      if (x.recognition_id !== r.id) continue;
      counts[x.emoji] = (counts[x.emoji] ?? 0) + 1;
      if (x.user_id === viewerId) mine.push(x.emoji);
    }
    return {
      id: r.id,
      sender: { id: r.sender_id, name: r.sender_name },
      recipient: { id: r.recipient_id, name: r.recipient_name },
      value: { id: r.value_id, name: r.value_name, emoji: r.value_emoji },
      badge: r.badge_id ? { id: r.badge_id, name: r.badge_name, emoji: r.badge_emoji } : null,
      message: r.message,
      points: r.points,
      visibility: r.visibility,
      createdAt: r.created_at,
      reactions: counts,
      myReactions: mine,
      comments: comments.filter((c) => c.recognition_id === r.id).map((c) => ({ id: c.id, user: { id: c.user_id, name: c.name }, body: c.body, createdAt: c.created_at })),
    };
  });
}

/** Loads one recognition the viewer is allowed to see (public, or they are sender/recipient). */
function visibleOrThrow(db: Db, id: number, user: User): RecRow {
  const row = db.get<RecRow>(`${SELECT} WHERE r.id = ? AND r.company_id = ?`, id, user.company_id);
  // 404 (not 403) so the existence of private recognition is not revealed.
  if (!row || (row.visibility === 'private' && row.sender_id !== user.id && row.recipient_id !== user.id)) throw new HttpError(404, 'Recognition not found');
  return row;
}

export function registerRecognition(router: Router, db: Db, mailer: Mailer): void {
  // FR3 — send recognition
  router.add('POST', '/api/recognitions', (ctx) => {
    const b = parse(z.object({
      recipientId: z.number().int(), valueId: z.number().int(), badgeId: z.number().int().nullable().optional(),
      message: z.string().trim().min(1, 'Write a short message').max(500), visibility: z.enum(['public', 'private']).default('public'),
    }), ctx.body);
    const u = ctx.user;
    if (b.recipientId === u.id) throw new HttpError(400, 'You cannot recognize yourself');
    const recipient = db.get<User>('SELECT * FROM users WHERE id = ? AND company_id = ? AND active = 1', b.recipientId, u.company_id);
    if (!recipient) throw new HttpError(400, 'Unknown recipient');
    if (!db.get('SELECT 1 FROM company_values WHERE id = ? AND company_id = ? AND active = 1', b.valueId, u.company_id)) throw new HttpError(400, 'Pick one of the company values');
    let points = db.get<{ p: number }>('SELECT default_points AS p FROM companies WHERE id = ?', u.company_id)!.p;
    if (b.badgeId != null) {
      const badge = db.get<{ points: number }>('SELECT points FROM badges WHERE id = ? AND company_id = ? AND active = 1', b.badgeId, u.company_id);
      if (!badge) throw new HttpError(400, 'Unknown badge');
      points = badge.points;
    }
    const id = db.tx(() => {
      // Allowance is checked inside the transaction so concurrent sends cannot overspend it.
      const a = allowanceFor(db, u.company_id, u.id);
      if (points > a.remaining) throw new HttpError(422, `Not enough monthly allowance: ${a.remaining} points left, this needs ${points}`);
      const rid = db.run('INSERT INTO recognitions (company_id, sender_id, recipient_id, value_id, badge_id, message, points, visibility, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        u.company_id, u.id, b.recipientId, b.valueId, b.badgeId ?? null, b.message, points, b.visibility, now()).id;
      db.run("INSERT INTO point_ledger (company_id, user_id, delta, kind, note, ref_id, created_at) VALUES (?,?,?,'earned',?,?,?)", u.company_id, b.recipientId, points, `Recognition from ${u.name}`, rid, now());
      // FR7 — queued with the same transaction; delivered in the background.
      mailer.enqueue(u.company_id, recipient.email, `${u.name} recognized you! (+${points} points)`,
        `Hi ${recipient.name},\n\n${u.name} recognized you${b.visibility === 'private' ? ' (privately)' : ''}:\n\n"${b.message}"\n\nYou earned ${points} points.`);
      return rid;
    });
    mailer.kick();
    return created(serialize(db, [visibleOrThrow(db, id, u)], u.id)[0]);
  });

  // FR4 — company feed (public only) or "mine" (everything I sent/received, incl. private)
  router.add('GET', '/api/feed', (ctx) => {
    const u = ctx.user;
    const scope = ctx.query.get('scope') === 'mine' ? 'mine' : 'company';
    const before = Number(ctx.query.get('before')) || Number.MAX_SAFE_INTEGER;
    const limit = Math.min(50, Math.max(1, Number(ctx.query.get('limit')) || 20));
    const where = scope === 'mine' ? 'r.company_id = ? AND (r.sender_id = ? OR r.recipient_id = ?)' : "r.company_id = ? AND r.visibility = 'public'";
    const args = scope === 'mine' ? [u.company_id, u.id, u.id] : [u.company_id];
    const rows = db.all<RecRow>(`${SELECT} WHERE ${where} AND r.id < ? ORDER BY r.id DESC LIMIT ?`, ...args, before, limit + 1);
    const page = rows.slice(0, limit);
    return { items: serialize(db, page, u.id), nextBefore: rows.length > limit ? page[page.length - 1]!.id : null };
  });

  router.add('POST', '/api/recognitions/:id/reactions', (ctx) => {
    const b = parse(z.object({ emoji: z.enum(REACTIONS) }), ctx.body);
    const row = visibleOrThrow(db, Number(ctx.params.id), ctx.user);
    if (row.visibility !== 'public') throw new HttpError(400, 'Private recognition cannot be reacted to');
    const del = db.run('DELETE FROM reactions WHERE recognition_id=? AND user_id=? AND emoji=?', row.id, ctx.user.id, b.emoji);
    if (!del.changes) db.run('INSERT INTO reactions (recognition_id, user_id, emoji) VALUES (?,?,?)', row.id, ctx.user.id, b.emoji);
    return serialize(db, [row], ctx.user.id)[0];
  });

  router.add('POST', '/api/recognitions/:id/comments', (ctx) => {
    const b = parse(z.object({ body: z.string().trim().min(1).max(300) }), ctx.body);
    const row = visibleOrThrow(db, Number(ctx.params.id), ctx.user);
    if (row.visibility !== 'public') throw new HttpError(400, 'Private recognition cannot be commented on');
    db.run('INSERT INTO comments (recognition_id, user_id, body, created_at) VALUES (?,?,?,?)', row.id, ctx.user.id, b.body, now());
    return created(serialize(db, [row], ctx.user.id)[0]);
  });
}
