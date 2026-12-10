import { useState } from 'react';
import type { FormEvent } from 'react';
import { api, setToken } from '../api.ts';
import type { Me } from '../api.ts';
import { ErrorNote } from '../ui.tsx';

type Authed = Me & { token: string };

export function AuthPage({ onAuthed }: { onAuthed: (m: Me) => void }) {
  const [mode, setMode] = useState<'login' | 'setup'>('login');
  const [f, setF] = useState({ companyName: '', name: '', email: '', password: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const res = mode === 'login'
        ? await api<Authed>('POST', '/api/auth/login', { email: f.email, password: f.password })
        : await api<Authed>('POST', '/api/auth/register-company', f);
      setToken(res.token);
      if (mode === 'setup') location.hash = '/admin/setup';
      onAuthed(res);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <section className="auth-hero">
        <div className="brand big"><span className="brand-mark">♥</span> Kudos</div>
        <h1>Say thanks in under thirty seconds.</h1>
        <p>Peer recognition built around <em>your</em> company's values and rewards. Set it up yourself in minutes, no sales call needed.</p>
        <ul className="ticks">
          <li>Recognize a teammate in three clicks</li>
          <li>Your values, badges, points and rewards</li>
          <li>Private notes of thanks when public isn't right</li>
          <li>Dashboards for managers and HR</li>
        </ul>
      </section>
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>Sign in</button>
          <button role="tab" aria-selected={mode === 'setup'} className={mode === 'setup' ? 'on' : ''} onClick={() => setMode('setup')}>Set up a company</button>
        </div>
        <h2 id="auth-title">{mode === 'login' ? 'Welcome back' : 'Create your company'}</h2>
        <form onSubmit={submit}>
          {mode === 'setup' && (
            <>
              <label>Company name<input required minLength={2} value={f.companyName} onChange={set('companyName')} autoComplete="organization" /></label>
              <label>Your name<input required value={f.name} onChange={set('name')} autoComplete="name" /></label>
            </>
          )}
          <label>Work email<input type="email" required value={f.email} onChange={set('email')} autoComplete="email" /></label>
          <label>Password<input type="password" required minLength={mode === 'setup' ? 8 : 1} value={f.password} onChange={set('password')} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
            {mode === 'setup' && <small>At least 8 characters. You'll be the company's HR Admin.</small>}
          </label>
          {err && <ErrorNote message={err} />}
          <button className="btn primary block" disabled={busy}>{busy ? 'One moment…' : mode === 'login' ? 'Sign in' : 'Create company'}</button>
        </form>
      </section>
    </div>
  );
}
