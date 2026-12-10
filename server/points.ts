import type { Db } from './db.ts';

export function balanceOf(db: Db, userId: number): number {
  return db.get<{ b: number }>('SELECT COALESCE(SUM(delta),0) AS b FROM point_ledger WHERE user_id = ?', userId)!.b;
}

export function monthStartIso(d = new Date()): string {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
}

/** Points a user may still give this (UTC) month. */
export function allowanceFor(db: Db, companyId: number, userId: number) {
  const monthly = db.get<{ a: number }>('SELECT monthly_allowance AS a FROM companies WHERE id = ?', companyId)!.a;
  const given = db.get<{ g: number }>(
    'SELECT COALESCE(SUM(points),0) AS g FROM recognitions WHERE sender_id = ? AND created_at >= ?',
    userId, monthStartIso(),
  )!.g;
  return { monthly, given, remaining: Math.max(0, monthly - given) };
}

/** Builds "SET a=?, b=?" from a patch of camelCase keys using a column map. Booleans become 0/1. */
export function buildUpdate(patch: Record<string, unknown>, cols: Record<string, string>) {
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  for (const [k, v] of Object.entries(patch)) {
    const col = cols[k];
    if (!col || v === undefined) continue;
    sets.push(`${col} = ?`);
    vals.push(typeof v === 'boolean' ? (v ? 1 : 0) : (v as string | number | null));
  }
  return { sets: sets.join(', '), vals };
}
