import { useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api.ts';
import type { Badge, Person, Redemption, Reward, Team, Value } from '../api.ts';
import { Empty, ErrorNote, Loading, timeAgo, useAsync, useSession, useToast } from '../ui.tsx';

const TABS = [
  ['setup', 'Setup'], ['values', 'Values'], ['badges', 'Badges'], ['rewards', 'Rewards'], ['people', 'People'], ['redemptions', 'Approvals'],
] as const;

export function AdminPage({ tab, go }: { tab: string; go: (h: string) => void }) {
  const t = TABS.some(([id]) => id === tab) ? tab : 'setup';
  return (
    <div className="stack">
      <div className="hero-strip"><div><h1>Admin</h1><p className="muted">Shape the program around your company. Changes apply immediately, no code needed.</p></div></div>
      <div className="tabs" role="tablist">
        {TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={t === id} className={t === id ? 'on' : ''} onClick={() => go(`/admin/${id}`)}>{label}</button>)}
      </div>
      {t === 'setup' && <Setup go={go} />}
      {t === 'values' && <ConfigList<Value> key="v" noun="value" path="/api/values" fields={[
        { key: 'emoji', label: 'Icon', kind: 'text', width: 70, def: '⭐' }, { key: 'name', label: 'Name', kind: 'text', grow: true, required: true }, { key: 'description', label: 'Description', kind: 'text', grow: true },
      ]} hint="Values are what people pick when they recognize someone. Retire a value to hide it without losing history." />}
      {t === 'badges' && <ConfigList<Badge> key="b" noun="badge" path="/api/badges" fields={[
        { key: 'emoji', label: 'Icon', kind: 'text', width: 70, def: '🏅' }, { key: 'name', label: 'Name', kind: 'text', grow: true, required: true }, { key: 'points', label: 'Points', kind: 'number', width: 90, def: 10, required: true }, { key: 'description', label: 'Description', kind: 'text', grow: true },
      ]} hint="A badge sets how many points a recognition is worth. Without a badge, the default point amount applies." />}
      {t === 'rewards' && <ConfigList<Reward> key="r" noun="reward" path="/api/rewards" fields={[
        { key: 'name', label: 'Name', kind: 'text', grow: true, required: true }, { key: 'cost', label: 'Cost (pts)', kind: 'number', width: 100, def: 100, required: true }, { key: 'stock', label: 'Stock', kind: 'stock', width: 90 }, { key: 'description', label: 'Description', kind: 'text', grow: true },
      ]} hint="Leave stock empty for unlimited. Points are held when someone redeems and refunded if you decline." />}
      {t === 'people' && <People />}
      {t === 'redemptions' && <Approvals />}
    </div>
  );
}

// ---------------------------------------------------------------- Setup
function Setup({ go }: { go: (h: string) => void }) {
  const { me, refresh } = useSession();
  const toast = useToast();
  const values = useAsync(() => api<Value[]>('GET', '/api/values?all=1'), []);
  const badges = useAsync(() => api<Badge[]>('GET', '/api/badges?all=1'), []);
  const rewards = useAsync(() => api<Reward[]>('GET', '/api/rewards?all=1'), []);
  const people = useAsync(() => api<Person[]>('GET', '/api/users'), []);
  const [s, setS] = useState({ name: me.company.name, monthlyAllowance: me.company.monthlyAllowance, defaultPoints: me.company.defaultPoints });
  const [busy, setBusy] = useState(false);

  async function starter() {
    const r = await api<{ added: number }>('POST', '/api/admin/starter-pack');
    toast(r.added ? `Added ${r.added} starter items. Edit them any time.` : 'Starter set is already in place.');
    values.reload(); badges.reload(); rewards.reload();
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try { await api('PUT', '/api/settings', s); await refresh(); toast('Settings saved'); } catch (x) { toast((x as Error).message, 'error'); } finally { setBusy(false); }
  }
  const steps = [
    { done: (values.data?.length ?? 0) > 0, label: 'Define your company values', tab: 'values' },
    { done: (badges.data?.length ?? 0) > 0, label: 'Create badges and point amounts', tab: 'badges' },
    { done: (rewards.data?.length ?? 0) > 0, label: 'Fill the rewards catalogue', tab: 'rewards' },
    { done: (people.data?.length ?? 0) > 1, label: 'Add your people', tab: 'people' },
  ];
  const done = steps.filter((x) => x.done).length;

  return (
    <div className="cols even">
      <section className="card">
        <h3>Setup checklist <small className="muted">{done} of {steps.length}</small></h3>
        <ol className="checklist">
          {steps.map((x) => (
            <li key={x.tab} className={x.done ? 'done' : ''}>
              <span className="tick-box" aria-hidden>{x.done ? '✓' : ''}</span>
              <button className="link" onClick={() => go(`/admin/${x.tab}`)}>{x.label}</button>
              <span className="sr">{x.done ? ' (done)' : ' (to do)'}</span>
            </li>
          ))}
        </ol>
        <div className="note">In a hurry? Load a starter set of values, badges and rewards, then rename anything you like.</div>
        <button className="btn primary" onClick={starter}>Load starter set</button>
      </section>
      <section className="card">
        <h3>Program settings</h3>
        <form onSubmit={save} className="form">
          <label>Company name<input value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} required minLength={2} /></label>
          <label>Monthly allowance per person (points to give)<input type="number" min={0} value={s.monthlyAllowance} onChange={(e) => setS({ ...s, monthlyAllowance: Number(e.target.value) })} /></label>
          <label>Default points for a recognition without a badge<input type="number" min={1} value={s.defaultPoints} onChange={(e) => setS({ ...s, defaultPoints: Number(e.target.value) })} /></label>
          <button className="btn" disabled={busy}>Save settings</button>
        </form>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- Generic editable list for values / badges / rewards
interface Field { key: string; label: string; kind: 'text' | 'number' | 'stock'; width?: number; grow?: boolean; def?: string | number; required?: boolean }
interface Item { id: number; active: boolean }

function ConfigList<T extends Item>({ noun, path, fields, hint }: { noun: string; path: string; fields: Field[]; hint: string }) {
  const toast = useToast();
  const list = useAsync(() => api<T[]>('GET', `${path}?all=1`), [path]);
  const blank = () => Object.fromEntries(fields.map((f) => [f.key, f.def ?? (f.kind === 'stock' ? '' : '')]));
  const [draft, setDraft] = useState<Record<string, string | number>>(blank);

  const body = (v: Record<string, unknown>) => Object.fromEntries(fields.map((f) => {
    const x = v[f.key];
    if (f.kind === 'number') return [f.key, Number(x)];
    if (f.kind === 'stock') return [f.key, x === '' || x === null || x === undefined ? null : Number(x)];
    return [f.key, String(x ?? '')];
  }));

  async function add(e: FormEvent) {
    e.preventDefault();
    try { await api('POST', path, body(draft)); setDraft(blank()); toast(`Added ${noun}`); list.reload(); } catch (x) { toast((x as Error).message, 'error'); }
  }

  return (
    <div className="stack">
      <p className="muted">{hint}</p>
      <form className="card row-form" onSubmit={add} aria-label={`Add ${noun}`}>
        {fields.map((f) => <FieldInput key={f.key} f={f} value={draft[f.key] ?? ''} onChange={(v) => setDraft({ ...draft, [f.key]: v })} />)}
        <button className="btn primary">Add {noun}</button>
      </form>
      {list.error && <ErrorNote message={list.error} />}
      {list.loading ? <Loading /> : list.data!.length === 0 ? <Empty>No {noun}s yet. Add your first above, or load the starter set from the Setup tab.</Empty> : (
        <div className="card flush">
          {list.data!.map((item) => <ConfigRow<T> key={item.id} item={item} fields={fields} path={path} noun={noun} body={body} onSaved={list.reload} />)}
        </div>
      )}
    </div>
  );
}

function ConfigRow<T extends Item>({ item, fields, path, noun, body, onSaved }: { item: T; fields: Field[]; path: string; noun: string; body: (v: Record<string, unknown>) => Record<string, unknown>; onSaved: () => void }) {
  const toast = useToast();
  const rec = item as unknown as Record<string, unknown>;
  const [v, setV] = useState<Record<string, unknown>>(() => ({ ...rec }));
  const dirty = fields.some((f) => String(v[f.key] ?? '') !== String(rec[f.key] ?? ''));
  async function patch(p: Record<string, unknown>, msg: string) {
    try { await api('PATCH', `${path}/${item.id}`, p); toast(msg); onSaved(); } catch (x) { toast((x as Error).message, 'error'); }
  }
  return (
    <div className={`row-form line ${item.active ? '' : 'retired'}`}>
      {fields.map((f) => <FieldInput key={f.key} f={f} value={(v[f.key] as string | number | null) ?? ''} onChange={(x) => setV({ ...v, [f.key]: x })} compact />)}
      <div className="row-actions">
        <button className="btn sm" disabled={!dirty} onClick={() => patch(body(v), 'Saved')}>Save</button>
        <button className="btn ghost sm" onClick={() => patch({ active: !item.active }, item.active ? `Retired ${noun}` : `Restored ${noun}`)}>{item.active ? 'Retire' : 'Restore'}</button>
      </div>
    </div>
  );
}

function FieldInput({ f, value, onChange, compact }: { f: Field; value: string | number; onChange: (v: string) => void; compact?: boolean }) {
  return (
    <label className={`fi ${f.grow ? 'grow' : ''}`} style={f.width ? { width: f.width, flex: 'none' } : undefined}>
      <span className={compact ? 'sr' : ''}>{f.label}</span>
      <input aria-label={f.label} type={f.kind === 'text' ? 'text' : 'number'} min={f.kind === 'text' ? undefined : f.kind === 'stock' ? 0 : 1}
        placeholder={f.kind === 'stock' ? '∞' : f.label} value={value} required={f.required} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

// ---------------------------------------------------------------- People
function People() {
  const toast = useToast();
  const { me } = useSession();
  const people = useAsync(() => api<Person[]>('GET', '/api/users'), []);
  const teams = useAsync(() => api<Team[]>('GET', '/api/teams'), []);
  const [nu, setNu] = useState({ name: '', email: '', role: 'employee', teamId: '' });
  const [csv, setCsv] = useState('');
  const [issued, setIssued] = useState<{ name: string; email: string; tempPassword: string }[]>([]);
  const [team, setTeam] = useState('');

  async function add(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ tempPassword?: string }>('POST', '/api/users', { name: nu.name, email: nu.email, role: nu.role, teamId: nu.teamId ? Number(nu.teamId) : null });
      setIssued([{ name: nu.name, email: nu.email, tempPassword: r.tempPassword ?? '' }]);
      setNu({ name: '', email: '', role: 'employee', teamId: '' });
      people.reload();
    } catch (x) { toast((x as Error).message, 'error'); }
  }
  async function importCsv(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ created: { name: string; email: string; tempPassword: string }[]; errors: { line: number; message: string }[] }>('POST', '/api/users/import', { csv });
      setIssued(r.created);
      toast(`Imported ${r.created.length} people${r.errors.length ? `, ${r.errors.length} skipped: ${r.errors.map((x) => `line ${x.line} (${x.message})`).join('; ')}` : ''}`, r.errors.length ? 'error' : 'ok');
      setCsv(''); people.reload(); teams.reload();
    } catch (x) { toast((x as Error).message, 'error'); }
  }
  async function patch(id: number, p: Record<string, unknown>) {
    try { await api('PATCH', `/api/users/${id}`, p); people.reload(); } catch (x) { toast((x as Error).message, 'error'); }
  }
  async function addTeam(e: FormEvent) {
    e.preventDefault();
    try { await api('POST', '/api/teams', { name: team }); setTeam(''); teams.reload(); } catch (x) { toast((x as Error).message, 'error'); }
  }

  return (
    <div className="stack">
      {issued.length > 0 && (
        <div className="card note ok" role="status">
          <strong>Temporary passwords</strong> (shown once; share them securely, people can change them after signing in)
          <ul className="creds">{issued.map((c) => <li key={c.email}><span>{c.name}</span> <code>{c.email}</code> <code>{c.tempPassword}</code></li>)}</ul>
          <button className="link" onClick={() => setIssued([])}>Dismiss</button>
        </div>
      )}
      <div className="cols even">
        <form className="card form" onSubmit={add}>
          <h3>Add a person</h3>
          <label>Name<input required value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} /></label>
          <label>Email<input type="email" required value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} /></label>
          <div className="two">
            <label>Role<select value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value })}><option value="employee">Employee</option><option value="manager">Manager</option><option value="hr_admin">HR Admin</option></select></label>
            <label>Team<select value={nu.teamId} onChange={(e) => setNu({ ...nu, teamId: e.target.value })}><option value="">No team</option>{teams.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          </div>
          <button className="btn primary">Add person</button>
        </form>
        <form className="card form" onSubmit={importCsv}>
          <h3>Bulk import</h3>
          <label>Paste CSV: <code>name,email,team,role</code>
            <textarea rows={5} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'Ana Silva,ana@company.com,Design,employee\nJo Park,jo@company.com,Design,manager'} required />
          </label>
          <button className="btn">Import</button>
        </form>
      </div>
      <form className="card row-form" onSubmit={addTeam}>
        <label className="fi grow"><span>New team</span><input value={team} onChange={(e) => setTeam(e.target.value)} placeholder="Team name" required /></label>
        <button className="btn">Add team</button>
        <small className="muted">{teams.data?.map((t) => t.name).join(' · ')}</small>
      </form>
      {people.loading ? <Loading /> : (
        <div className="card flush table-wrap">
          <table>
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Team</th><th>Status</th></tr></thead>
            <tbody>
              {people.data!.map((p) => (
                <tr key={p.id} className={p.active ? '' : 'retired'}>
                  <td>{p.name}</td><td>{p.email}</td>
                  <td><select aria-label={`Role for ${p.name}`} value={p.role} onChange={(e) => patch(p.id, { role: e.target.value })}><option value="employee">Employee</option><option value="manager">Manager</option><option value="hr_admin">HR Admin</option></select></td>
                  <td><select aria-label={`Team for ${p.name}`} value={p.teamId ?? ''} onChange={(e) => patch(p.id, { teamId: e.target.value ? Number(e.target.value) : null })}><option value="">No team</option>{teams.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></td>
                  <td><button className="btn ghost sm" disabled={p.id === me.user.id} onClick={() => patch(p.id, { active: !p.active })}>{p.active ? 'Deactivate' : 'Reactivate'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Approvals
function Approvals() {
  const toast = useToast();
  const [status, setStatus] = useState('pending');
  const list = useAsync(() => api<Redemption[]>('GET', `/api/redemptions?scope=all&status=${status}`), [status]);
  async function decide(id: number, s: 'approved' | 'rejected') {
    try { await api('PATCH', `/api/redemptions/${id}`, { status: s }); toast(s === 'approved' ? 'Approved. The employee was emailed.' : 'Declined. Points were refunded.'); list.reload(); } catch (x) { toast((x as Error).message, 'error'); }
  }
  return (
    <div className="stack">
      <div className="tabs sub">
        {['pending', 'approved', 'rejected'].map((s) => <button key={s} className={status === s ? 'on' : ''} onClick={() => setStatus(s)}>{s[0]!.toUpperCase() + s.slice(1)}</button>)}
      </div>
      {list.loading ? <Loading /> : list.data!.length === 0 ? <Empty>Nothing {status} right now.</Empty> : (
        <div className="card flush">
          {list.data!.map((d) => (
            <div key={d.id} className="row-form line">
              <div className="grow"><strong>{d.user.name}</strong> wants <strong>{d.reward}</strong> <small className="muted">· ★ {d.cost} · {timeAgo(d.createdAt)}</small></div>
              {d.status === 'pending' ? (
                <div className="row-actions"><button className="btn primary sm" onClick={() => decide(d.id, 'approved')}>Approve</button><button className="btn ghost sm" onClick={() => decide(d.id, 'rejected')}>Decline</button></div>
              ) : <span className={`status ${d.status}`}>{d.status}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
