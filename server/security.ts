import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// scrypt runs on libuv's thread pool so password hashing never blocks the event loop.
const scryptAsync = (pw: string, salt: Buffer, len: number) =>
  new Promise<Buffer>((res, rej) => scrypt(pw, salt, len, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scryptAsync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}

/** A valid hash of a random password, used to equalise timing for unknown emails. */
export const DUMMY_HASH = await hashPassword(randomBytes(12).toString('hex'));

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function signToken(payload: { uid: number }, secret: string, ttlSeconds = 60 * 60 * 12): string {
  const body = b64(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds }));
  const sig = b64(createHmac('sha256', secret).update(body).digest());
  return `${body}.${sig}`;
}

export function verifyToken(token: string, secret: string): { uid: number } | null {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = createHmac('sha256', secret).update(body).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()) as { uid: number; exp: number };
    if (typeof p.uid !== 'number' || p.exp < Date.now() / 1000) return null;
    return { uid: p.uid };
  } catch {
    return null;
  }
}

export function randomPassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(12);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

/** Fixed-window attempt limiter (in-memory; per process). */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private max: number;
  private windowMs: number;
  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }
  /** Returns true when the key is over its limit. */
  tooMany(key: string): boolean {
    const t = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    this.hits.set(key, recent);
    return recent.length >= this.max;
  }
  record(key: string): void {
    this.hits.set(key, [...(this.hits.get(key) ?? []), Date.now()]);
  }
  reset(key: string): void {
    this.hits.delete(key);
  }
}
