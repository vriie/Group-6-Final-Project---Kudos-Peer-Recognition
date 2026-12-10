import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api.ts';
import type { Badge, Person, Recognition, Value } from '../api.ts';
import { Avatar, Empty, ErrorNote, Loading, timeAgo, useAsync, useSession, useToast } from '../ui.tsx';

const REACTIONS = ['👏', '❤️', '🎉', '🙌'];

export function FeedPage() {
  const [version, setVersion] = useState(0);
  const [scope, setScope] = useState<'company' | 'mine'>('company');
  return (
    <div className="cols">
      <div className="col-main">
        <Composer onSent={() => { setScope('company'); setVersion((v) => v + 1); }} />
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={scope === 'company'} className={scope === 'company' ? 'on' : ''} onClick={() => setScope('company')}>Company feed</button>
          <button role="tab" aria-selected={scope === 'mine'} className={scope === 'mine' ? 'on' : ''} onClick={() => setScope('mine')}>My recognition</button>
        </div>
        <Feed key={`${scope}-${version}`} scope={scope} />
      </div>
      <aside className="col-side"><Allowance version={version} /></aside>
    </div>
  );
}

function Allowance({ version }: { version: number }) {
  const { me } = useSession();
  const a = me.points.allowance;
  const pct = a.monthly ? Math.round((a.remaining / a.monthly) * 100) : 0;
  void version;
  return (
    <div className="card">
      <h3>Your month</h3>
      <div className="meter" role="img" aria-label={`${a.remaining} of ${a.monthly} points left to give`}><span style={{ width: `${pct}%` }} /></div>
      <p className="big-num">{a.remaining}<small> of {a.monthly} points left to give</small></p>
      <p className="muted">Resets on the 1st. Points you <em>receive</em> are yours to redeem: <strong>★ {me.points.balance}</strong> right now.</p>
      <a href="#/rewards" className="btn ghost sm">Browse rewards</a>
    </div>
  );
}

function Composer({ onSent }: { onSent: () => void }) {
  const { me, refresh } = useSession();
  const toast = useToast();
  const people = useAsync(() => api<Person[]>('GET', '/api/users'), []);
  const values = useAsync(() => api<Value[]>('GET', '/api/values'), []);
  const badges = useAsync(() => api<Badge[]>('GET', '/api/badges'), []);

  const [recipient, setRecipient] = useState<Person | null>(null);
  const [q, setQ] = useState('');
  const [valueId, setValueId] = useState<number | null>(null);
  const [badgeId, setBadgeId] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [priv, setPriv] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const matches = useMemo(
    () => (people.data ?? []).filter((p) => p.id !== me.user.id && p.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8),
    [people.data, q, me.user.id],
  );
  const points = badgeId ? badges.data?.find((b) => b.id === badgeId)?.points ?? 0 : me.company.defaultPoints;
  const configured = (values.data?.length ?? 0) > 0;

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!recipient) return setErr('Choose who you are recognizing');
    if (!valueId) return setErr('Pick a company value');
    setBusy(true);
    setErr(null);
    try {
      await api('POST', '/api/recognitions', { recipientId: recipient.id, valueId, badgeId, message, visibility: priv ? 'private' : 'public' });
      toast(`Sent! ${recipient.name} just earned ${points} points 🎉`);
      setRecipient(null); setQ(''); setValueId(null); setBadgeId(null); setMessage('');
      await refresh();
      onSent();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (values.loading || people.loading) return <div className="card"><Loading /></div>;
  if (!configured) {
    return (
      <div className="card">
        <h2>Recognize someone</h2>
        <Empty>
          Your company hasn't set up its values yet.
          {me.user.role === 'hr_admin' ? <> <a href="#/admin/setup">Open setup</a> to add them in one click.</> : ' Ask your HR Admin to finish setup.'}
        </Empty>
      </div>
    );
  }

  return (
    <form className="card composer" onSubmit={send} aria-label="Send recognition">
      <h2>Recognize someone</h2>
      <div className="field">
        <label htmlFor="who">Who deserves a shout-out?</label>
        {recipient ? (
          <div className="chosen">
            <Avatar name={recipient.name} size={28} /> <strong>{recipient.name}</strong>
            {recipient.teamName && <span className="muted">· {recipient.teamName}</span>}
            <button type="button" className="link" onClick={() => { setRecipient(null); setQ(''); }}>change</button>
          </div>
        ) : (
          <>
            <input id="who" autoComplete="off" placeholder="Search by name, or pick below" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="chips people" role="group" aria-label="People">
              {matches.length === 0 && <span className="muted">No one found</span>}
              {matches.map((p) => (
                <button type="button" key={p.id} className="chip person" onClick={() => setRecipient(p)}>
                  <Avatar name={p.name} size={22} /> {p.name}{p.teamName && <small>{p.teamName}</small>}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <fieldset className="field">
        <legend>Which value did they show?</legend>
        <div className="chips">
          {values.data!.map((v) => (
            <button type="button" key={v.id} className={`chip ${valueId === v.id ? 'on' : ''}`} aria-pressed={valueId === v.id} onClick={() => setValueId(v.id)} title={v.description}>
              <span aria-hidden>{v.emoji}</span> {v.name}
            </button>
          ))}
        </div>
      </fieldset>

      {(badges.data?.length ?? 0) > 0 && (
        <fieldset className="field">
          <legend>Add a badge <span className="muted">(optional)</span></legend>
          <div className="chips">
            <button type="button" className={`chip ${badgeId === null ? 'on' : ''}`} aria-pressed={badgeId === null} onClick={() => setBadgeId(null)}>Just thanks · {me.company.defaultPoints} pts</button>
            {badges.data!.map((b) => (
              <button type="button" key={b.id} className={`chip ${badgeId === b.id ? 'on' : ''}`} aria-pressed={badgeId === b.id} onClick={() => setBadgeId(b.id)} title={b.description}>
                <span aria-hidden>{b.emoji}</span> {b.name} · {b.points} pts
              </button>
            ))}
          </div>
        </fieldset>
      )}

      <div className="field">
        <label htmlFor="msg">What did they do?</label>
        <textarea id="msg" rows={3} maxLength={500} placeholder="Be specific. What happened and why did it matter?" value={message} onChange={(e) => setMessage(e.target.value)} required />
        <small className="muted right">{message.length}/500</small>
      </div>

      <div className="composer-foot">
        <label className="switch">
          <input type="checkbox" checked={priv} onChange={(e) => setPriv(e.target.checked)} />
          <span>🔒 Keep private <small className="muted">{priv ? `Only you and ${recipient?.name ?? 'they'} can see this` : 'Otherwise it appears on the company feed'}</small></span>
        </label>
        <button className="btn primary" disabled={busy || !message.trim()}>{busy ? 'Sending…' : `Send · ${points} pts`}</button>
      </div>
      {err && <ErrorNote message={err} />}
    </form>
  );
}

function Feed({ scope }: { scope: 'company' | 'mine' }) {
  const [items, setItems] = useState<Recognition[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [state, setState] = useState<{ loading: boolean; error: string | null }>({ loading: true, error: null });

  async function load(before?: number) {
    setState({ loading: true, error: null });
    try {
      const r = await api<{ items: Recognition[]; nextBefore: number | null }>('GET', `/api/feed?scope=${scope}${before ? `&before=${before}` : ''}`);
      setItems((x) => (before ? [...x, ...r.items] : r.items));
      setNext(r.nextBefore);
      setState({ loading: false, error: null });
    } catch (e) {
      setState({ loading: false, error: (e as Error).message });
    }
  }
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const replace = (r: Recognition) => setItems((xs) => xs.map((x) => (x.id === r.id ? r : x)));

  return (
    <div className="feed">
      {state.error && <ErrorNote message={state.error} />}
      {!state.loading && !state.error && items.length === 0 && <Empty>{scope === 'mine' ? 'Nothing here yet. Recognition you send or receive will show up here.' : 'No recognition yet. Be the first to say thanks!'}</Empty>}
      {items.map((r) => <RecognitionCard key={r.id} r={r} onChange={replace} />)}
      {state.loading && <Loading />}
      {next && !state.loading && <button className="btn ghost block" onClick={() => load(next)}>Load more</button>}
    </div>
  );
}

function RecognitionCard({ r, onChange }: { r: Recognition; onChange: (r: Recognition) => void }) {
  const toast = useToast();
  const [showC, setShowC] = useState(false);
  const [c, setC] = useState('');
  const isPublic = r.visibility === 'public';

  async function react(emoji: string) {
    try { onChange(await api<Recognition>('POST', `/api/recognitions/${r.id}/reactions`, { emoji })); } catch (e) { toast((e as Error).message, 'error'); }
  }
  async function comment(e: FormEvent) {
    e.preventDefault();
    try { onChange(await api<Recognition>('POST', `/api/recognitions/${r.id}/comments`, { body: c })); setC(''); } catch (x) { toast((x as Error).message, 'error'); }
  }

  return (
    <article className="card rec">
      <div className="rec-head">
        <Avatar name={r.sender.name} />
        <div className="rec-title">
          <p><strong>{r.sender.name}</strong> recognized <strong>{r.recipient.name}</strong></p>
          <p className="muted">{timeAgo(r.createdAt)}{!isPublic && <span className="lock"> · 🔒 Private</span>}</p>
        </div>
        <span className="points">+{r.points}</span>
      </div>
      <div className="tags">
        <span className="pill value"><span aria-hidden>{r.value.emoji}</span> {r.value.name}</span>
        {r.badge && <span className="pill badge"><span aria-hidden>{r.badge.emoji}</span> {r.badge.name}</span>}
      </div>
      <p className="rec-msg">{r.message}</p>
      {isPublic && (
        <div className="rec-foot">
          <div className="reacts">
            {REACTIONS.map((e) => (
              <button key={e} className={`react ${r.myReactions.includes(e) ? 'on' : ''}`} aria-pressed={r.myReactions.includes(e)} aria-label={`React ${e}`} onClick={() => react(e)}>
                {e}{r.reactions[e] ? <span>{r.reactions[e]}</span> : null}
              </button>
            ))}
          </div>
          <button className="link" onClick={() => setShowC(!showC)}>{r.comments.length ? `${r.comments.length} comment${r.comments.length > 1 ? 's' : ''}` : 'Comment'}</button>
        </div>
      )}
      {isPublic && showC && (
        <div className="comments">
          {r.comments.map((x) => <p key={x.id}><strong>{x.user.name}</strong> {x.body} <span className="muted">{timeAgo(x.createdAt)}</span></p>)}
          <form onSubmit={comment} className="inline-form">
            <input aria-label="Add a comment" placeholder="Add a comment…" maxLength={300} value={c} onChange={(e) => setC(e.target.value)} required />
            <button className="btn sm">Post</button>
          </form>
        </div>
      )}
    </article>
  );
}
