export type Role = 'employee' | 'manager' | 'hr_admin';

export interface Me {
  user: { id: number; name: string; email: string; role: Role; teamId: number | null; companyId: number };
  company: { id: number; name: string; monthlyAllowance: number; defaultPoints: number };
  points: { balance: number; allowance: { monthly: number; given: number; remaining: number } };
}
export interface Value { id: number; name: string; description: string; emoji: string; active: boolean }
export interface Badge { id: number; name: string; description: string; emoji: string; points: number; active: boolean }
export interface Reward { id: number; name: string; description: string; cost: number; stock: number | null; active: boolean }
export interface Person { id: number; name: string; teamId: number | null; teamName: string | null; email?: string; role?: Role; active?: boolean }
export interface Team { id: number; name: string }
export interface Recognition {
  id: number;
  sender: { id: number; name: string };
  recipient: { id: number; name: string };
  value: { id: number; name: string; emoji: string };
  badge: { id: number; name: string; emoji: string } | null;
  message: string;
  points: number;
  visibility: 'public' | 'private';
  createdAt: string;
  reactions: Record<string, number>;
  myReactions: string[];
  comments: { id: number; user: { id: number; name: string }; body: string; createdAt: string }[];
}
export interface Redemption { id: number; status: 'pending' | 'approved' | 'rejected'; cost: number; createdAt: string; decidedAt: string | null; user: { id: number; name: string }; reward: string }
export interface Analytics {
  range: { from: string; to: string; period: string };
  scope: 'team' | 'company';
  totals: { recognitions: number; points: number; senders: number; recipients: number; activeUsers: number; participationRate: number };
  byValue: { id: number; name: string; emoji: string; count: number; points: number }[];
  byTeam: { team: string; count: number; points: number }[];
  overTime: { period: string; count: number }[];
  topRecipients: { id: number; name: string; count: number; points: number }[];
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const KEY = 'kudos.token';
export const getToken = (): string | null => {
  try { return localStorage.getItem(KEY); } catch { return null; }
};
export const setToken = (t: string | null): void => {
  try { t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
};

let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn; };

async function request(method: string, path: string, body?: unknown): Promise<Response> {
  const token = getToken();
  const res = await fetch(path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = ((await res.json()) as { error?: string }).error ?? msg; } catch { /* no body */ }
    if (res.status === 401 && token && !path.startsWith('/api/auth/')) onUnauthorized();
    throw new ApiError(res.status, msg);
  }
  return res;
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await request(method, path, body);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Downloads an authenticated file (the CSV export needs the bearer token, so a plain link will not do). */
export async function download(path: string, filename: string): Promise<void> {
  const res = await request('GET', path);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
