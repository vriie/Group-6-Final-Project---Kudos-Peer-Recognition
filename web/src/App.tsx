import { useCallback, useEffect, useState } from 'react';
import { api, getToken, setToken, setUnauthorizedHandler } from './api.ts';
import type { Me } from './api.ts';
import { Avatar, Loading, SessionCtx, ToastProvider } from './ui.tsx';
import { AuthPage } from './pages/Auth.tsx';
import { FeedPage } from './pages/Feed.tsx';
import { RewardsPage } from './pages/Rewards.tsx';
import { DashboardPage } from './pages/Dashboard.tsx';
import { AdminPage } from './pages/Admin.tsx';

const useHash = (): [string, (h: string) => void] => {
  const [hash, setHash] = useState(() => location.hash.slice(1) || '/');
  useEffect(() => {
    const on = () => setHash(location.hash.slice(1) || '/');
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return [hash, (h) => { location.hash = h; }];
};

export function App() {
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  );
}

function Shell() {
  const [me, setMe] = useState<Me | null>(null);
  const [booting, setBooting] = useState(!!getToken());
  const [hash, go] = useHash();

  const refresh = useCallback(async () => setMe(await api<Me>('GET', '/api/me')), []);
  const logout = useCallback(() => { setToken(null); setMe(null); location.hash = '/'; }, []);

  useEffect(() => {
    setUnauthorizedHandler(logout);
    if (getToken()) refresh().catch(() => setToken(null)).finally(() => setBooting(false));
  }, [logout, refresh]);

  if (booting) return <Loading />;
  if (!me) return <AuthPage onAuthed={(m) => setMe(m)} />;

  const role = me.user.role;
  const canSeeDashboard = role === 'manager' || role === 'hr_admin';
  const path = hash.split('?')[0]!;
  const section = path.split('/')[1] || 'feed';
  const tabs = [
    { id: 'feed', label: 'Feed', show: true },
    { id: 'rewards', label: 'Rewards', show: true },
    { id: 'dashboard', label: 'Dashboard', show: canSeeDashboard },
    { id: 'admin', label: 'Admin', show: role === 'hr_admin' },
  ].filter((t) => t.show);
  const roleLabel = { employee: 'Employee', manager: 'Manager', hr_admin: 'HR Admin' }[role];

  let page;
  if (section === 'rewards') page = <RewardsPage />;
  else if (section === 'dashboard' && canSeeDashboard) page = <DashboardPage />;
  else if (section === 'admin' && role === 'hr_admin') page = <AdminPage tab={path.split('/')[2] ?? 'setup'} go={go} />;
  else page = <FeedPage />;
  const activeId = tabs.some((t) => t.id === section) ? section : 'feed';

  return (
    <SessionCtx.Provider value={{ me, refresh, logout }}>
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <div className="topbar-in">
          <a className="brand" href="#/feed" aria-label="Kudos home"><span className="brand-mark">♥</span> Kudos <small>{me.company.name}</small></a>
          <nav aria-label="Main">
            {tabs.map((t) => (
              <a key={t.id} href={`#/${t.id}`} className={activeId === t.id ? 'on' : ''} aria-current={activeId === t.id ? 'page' : undefined}>{t.label}</a>
            ))}
          </nav>
          <div className="who">
            <span className="pts" title="Your points balance">★ {me.points.balance}</span>
            <Avatar name={me.user.name} size={32} />
            <span className="who-text"><strong>{me.user.name}</strong><small>{roleLabel}</small></span>
            <button className="btn ghost sm" onClick={logout}>Sign out</button>
          </div>
        </div>
      </header>
      <main id="main" className="page">{page}</main>
    </SessionCtx.Provider>
  );
}
