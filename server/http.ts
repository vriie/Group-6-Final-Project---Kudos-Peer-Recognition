import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Db } from './db.ts';
import { verifyToken } from './security.ts';

export type Role = 'employee' | 'manager' | 'hr_admin';
export interface User {
  id: number;
  company_id: number;
  team_id: number | null;
  email: string;
  name: string;
  role: Role;
  active: number;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class Reply {
  status: number;
  body: unknown;
  headers: Record<string, string>;
  constructor(status: number, body: unknown, headers: Record<string, string> = {}) {
    this.status = status;
    this.body = body;
    this.headers = headers;
  }
}
export const created = (body: unknown) => new Reply(201, body);

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  user: User;
  ip: string;
}
type Handler = (ctx: Ctx) => unknown;
interface Route {
  method: string;
  re: RegExp;
  keys: string[];
  handler: Handler;
  isPublic: boolean;
  roles?: Role[];
}

export function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const i = r.error.issues[0]!;
    const path = i.path.length ? `${i.path.join('.')}: ` : '';
    throw new HttpError(400, `${path}${i.message}`);
  }
  return r.data;
}

export class Router {
  private routes: Route[] = [];

  add(method: string, path: string, handler: Handler, opts: { public?: boolean; roles?: Role[] } = {}): void {
    const keys: string[] = [];
    const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k: string) => (keys.push(k), '([^/]+)')) + '/?$');
    this.routes.push({ method, re, keys, handler, isPublic: !!opts.public, roles: opts.roles });
  }

  async handle(req: IncomingMessage, res: ServerResponse, db: Db, secret: string): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return false;
    try {
      let route: Route | undefined;
      let match: RegExpExecArray | null = null;
      let pathMatched = false;
      for (const r of this.routes) {
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        pathMatched = true;
        if (r.method === req.method) {
          route = r;
          match = m;
          break;
        }
      }
      if (!route || !match) throw new HttpError(pathMatched ? 405 : 404, pathMatched ? 'Method not allowed' : 'Not found');

      let user: User | null = null;
      if (!route.isPublic) {
        const h = req.headers.authorization ?? '';
        const tok = h.startsWith('Bearer ') ? verifyToken(h.slice(7), secret) : null;
        if (tok) user = db.get<User>('SELECT * FROM users WHERE id = ? AND active = 1', tok.uid) ?? null;
        if (!user) throw new HttpError(401, 'Please sign in');
        if (route.roles && !route.roles.includes(user.role)) throw new HttpError(403, 'You do not have permission to do that');
      }
      const params: Record<string, string> = {};
      route.keys.forEach((k, i) => (params[k] = decodeURIComponent(match![i + 1]!)));
      const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readJson(req);
      const ctx: Ctx = { req, res, params, query: url.searchParams, body, user: user as User, ip: req.socket.remoteAddress ?? '' };
      const out = await route.handler(ctx);
      const reply = out instanceof Reply ? out : new Reply(out === undefined ? 204 : 200, out);
      send(res, reply);
    } catch (e) {
      if (e instanceof HttpError) send(res, new Reply(e.status, { error: e.message }));
      else {
        console.error('Unhandled error:', e);
        send(res, new Reply(500, { error: 'Something went wrong' }));
      }
    }
    return true;
  }
}

function send(res: ServerResponse, r: Reply): void {
  if (typeof r.body === 'string') {
    res.writeHead(r.status, { 'Cache-Control': 'no-store', ...r.headers });
    res.end(r.body);
  } else if (r.body === undefined) {
    res.writeHead(r.status, { 'Cache-Control': 'no-store' });
    res.end();
  } else {
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...r.headers });
    res.end(JSON.stringify(r.body));
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, 'Request too large');
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}
