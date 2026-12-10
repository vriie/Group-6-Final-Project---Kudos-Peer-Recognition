import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { Db } from './db.ts';
import { Router } from './http.ts';
import { ConsoleTransport, Mailer } from './mail.ts';
import type { Transport } from './mail.ts';
import { registerAuth } from './routes/auth.ts';
import { registerConfig } from './routes/config.ts';
import { registerRecognition } from './routes/recognition.ts';
import { registerRewards } from './routes/rewards.ts';
import { registerAnalytics } from './routes/analytics.ts';

export interface AppOptions {
  db: Db;
  secret: string;
  transport?: Transport;
  staticDir?: string;
  appUrl?: string;
  production?: boolean;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.map': 'application/json',
};

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
};

/** Wires the five API modules (Auth & Roles, Recognition, Rewards, Analytics, Notification) onto one HTTP server. */
export function createApp(opts: AppOptions): { server: Server; mailer: Mailer } {
  const { db, secret } = opts;
  const mailer = new Mailer(db, opts.transport ?? new ConsoleTransport(), opts.appUrl ?? 'http://localhost:3000');
  const router = new Router();
  registerAuth(router, db, secret);          // Auth & Roles
  registerConfig(router, db);                // HR configuration: values, badges, settings (FR2)
  registerRecognition(router, db, mailer);   // Recognition Service (FR3, FR4)
  registerRewards(router, db, mailer);       // Rewards Service (FR5)
  registerAnalytics(router, db);             // Analytics Service (FR6)

  const server = createServer(async (req, res) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    if (opts.production) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (await router.handle(req, res, db, secret)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    serveStatic(opts.staticDir, req.url ?? '/', res);
  });
  return { server, mailer };
}

function serveStatic(dir: string | undefined, rawUrl: string, res: import('node:http').ServerResponse): void {
  if (!dir || !existsSync(dir)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Frontend not built. Run: npm run build');
    return;
  }
  const pathname = decodeURIComponent(new URL(rawUrl, 'http://x').pathname);
  let file = normalize(join(dir, pathname));
  if (!file.startsWith(normalize(dir))) file = join(dir, 'index.html'); // path traversal guard
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(dir, 'index.html'); // SPA fallback
  const ext = extname(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  res.end(readFileSync(file));
}
