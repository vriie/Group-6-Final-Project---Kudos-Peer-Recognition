import type { Db } from '../db.ts';
import { HttpError, Router, Reply } from '../http.ts';
import type { Ctx } from '../http.ts';

const PERIOD_FMT: Record<string, string> = { day: '%Y-%m-%d', week: '%Y-W%W', month: '%Y-%m' };

/** Resolves the date range and the scope (HR: whole company; manager: own team) shared by dashboard and export. */
function scopeOf(ctx: Ctx) {
  const u = ctx.user;
  const today = new Date();
  const dflt = new Date(today.getTime() - 90 * 86_400_000).toISOString();
  const parseDate = (s: string | null, fallback: string, endOfDay = false) => {
    if (!s) return fallback;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new HttpError(400, 'Dates must look like 2026-12-31');
    return endOfDay ? `${s}T23:59:59.999Z` : `${s}T00:00:00.000Z`;
  };
  const from = parseDate(ctx.query.get('from'), dflt);
  const to = parseDate(ctx.query.get('to'), today.toISOString(), true);
  const period = ctx.query.get('period') ?? 'week';
  if (!PERIOD_FMT[period]) throw new HttpError(400, 'period must be day, week or month');
  let where = 'r.company_id = ? AND r.created_at >= ? AND r.created_at <= ?';
  const args: (string | number)[] = [u.company_id, from, to];
  if (u.role === 'manager') {
    // Managers see recognition involving their own team (as sender or recipient).
    where += ' AND (ru.team_id = ? OR su.team_id = ?)';
    args.push(u.team_id ?? -1, u.team_id ?? -1);
  }
  return { from, to, period, where, args };
}

const FROM = 'FROM recognitions r JOIN users ru ON ru.id = r.recipient_id JOIN users su ON su.id = r.sender_id JOIN company_values v ON v.id = r.value_id LEFT JOIN teams t ON t.id = ru.team_id';

const csvCell = (v: unknown): string => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function registerAnalytics(router: Router, db: Db): void {
  const roles = ['manager', 'hr_admin'] as const;

  // FR6 — dashboard by value, team and period. Aggregates include private recognition counts but never its content.
  router.add('GET', '/api/analytics', (ctx) => {
    const s = scopeOf(ctx);
    const q = <T>(sql: string) => db.all<T>(sql, ...s.args);
    const totals = db.get<{ recognitions: number; points: number; senders: number; recipients: number }>(
      `SELECT COUNT(*) AS recognitions, COALESCE(SUM(r.points),0) AS points, COUNT(DISTINCT r.sender_id) AS senders, COUNT(DISTINCT r.recipient_id) AS recipients ${FROM} WHERE ${s.where}`, ...s.args)!;
    const scopeCond = ctx.user.role === 'manager' ? 'AND team_id = ?' : '';
    const activeUsers = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM users WHERE company_id = ? AND active = 1 ${scopeCond}`, ctx.user.company_id, ...(scopeCond ? [ctx.user.team_id ?? -1] : []))!.n;
    // Participation counts only active people inside the viewer's scope (a manager's own team), so it can never exceed 100%.
    const senderScope = ctx.user.role === 'manager' ? 'AND su.active = 1 AND su.team_id = ?' : 'AND su.active = 1';
    const senders = db.get<{ n: number }>(
      `SELECT COUNT(DISTINCT r.sender_id) AS n ${FROM} WHERE ${s.where} ${senderScope}`,
      ...s.args, ...(ctx.user.role === 'manager' ? [ctx.user.team_id ?? -1] : []))!.n;
    return {
      range: { from: s.from, to: s.to, period: s.period },
      scope: ctx.user.role === 'manager' ? 'team' : 'company',
      totals: { ...totals, senders, activeUsers, participationRate: activeUsers ? Math.round((senders / activeUsers) * 100) : 0 },
      byValue: q<{ id: number; name: string; emoji: string; count: number; points: number }>(
        `SELECT v.id, v.name, v.emoji, COUNT(*) AS count, SUM(r.points) AS points ${FROM} WHERE ${s.where} GROUP BY v.id ORDER BY count DESC, v.name`),
      byTeam: q<{ team: string; count: number; points: number }>(
        `SELECT COALESCE(t.name, 'No team') AS team, COUNT(*) AS count, SUM(r.points) AS points ${FROM} WHERE ${s.where} GROUP BY team ORDER BY count DESC, team`),
      overTime: q<{ period: string; count: number }>(
        `SELECT strftime('${PERIOD_FMT[s.period]}', r.created_at) AS period, COUNT(*) AS count ${FROM} WHERE ${s.where} GROUP BY period ORDER BY period`),
      topRecipients: q<{ id: number; name: string; count: number; points: number }>(
        `SELECT ru.id, ru.name, COUNT(*) AS count, SUM(r.points) AS points ${FROM} WHERE ${s.where} GROUP BY ru.id ORDER BY count DESC, ru.name LIMIT 5`),
    };
  }, { roles: [...roles] });

  router.add('GET', '/api/analytics/export.csv', (ctx) => {
    const s = scopeOf(ctx);
    const rows = db.all<{ created_at: string; sender: string; recipient: string; team: string | null; value: string; points: number; visibility: string; message: string }>(
      `SELECT r.created_at, su.name AS sender, ru.name AS recipient, t.name AS team, v.name AS value, r.points, r.visibility, r.message ${FROM} WHERE ${s.where} ORDER BY r.id DESC`, ...s.args);
    const head = ['Date', 'Sender', 'Recipient', 'Team', 'Value', 'Points', 'Visibility', 'Message'];
    const lines = [head.join(',')].concat(rows.map((r) =>
      [r.created_at, r.sender, r.recipient, r.team ?? '', r.value, r.points, r.visibility, r.visibility === 'private' ? '(private)' : r.message].map(csvCell).join(',')));
    return new Reply(200, '﻿' + lines.join('\r\n') + '\r\n', {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="recognition-export.csv"',
    });
  }, { roles: [...roles] });
}
