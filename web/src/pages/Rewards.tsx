import { api } from '../api.ts';
import type { Redemption, Reward } from '../api.ts';
import { Empty, ErrorNote, Loading, timeAgo, useAsync, useSession, useToast } from '../ui.tsx';

interface Points { balance: number; history: { id: number; delta: number; kind: string; note: string; created_at: string }[] }

export function RewardsPage() {
  const { me, refresh } = useSession();
  const toast = useToast();
  const rewards = useAsync(() => api<Reward[]>('GET', '/api/rewards'), []);
  const mine = useAsync(() => api<Redemption[]>('GET', '/api/redemptions'), []);
  const pts = useAsync(() => api<Points>('GET', '/api/points'), []);

  async function redeem(r: Reward) {
    if (!confirm(`Redeem "${r.name}" for ${r.cost} points?`)) return;
    try {
      await api('POST', `/api/rewards/${r.id}/redeem`);
      toast(`Requested "${r.name}". HR will review it soon.`);
      await refresh();
      rewards.reload(); mine.reload(); pts.reload();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }

  return (
    <div className="stack">
      <div className="hero-strip">
        <div>
          <h1>Rewards</h1>
          <p className="muted">Points you receive from teammates can be redeemed for rewards chosen by your company.</p>
        </div>
        <div className="balance"><small>Your balance</small><strong>★ {me.points.balance}</strong></div>
      </div>

      {rewards.error && <ErrorNote message={rewards.error} />}
      {rewards.loading ? <Loading /> : rewards.data!.length === 0 ? (
        <Empty>No rewards in the catalogue yet.{me.user.role === 'hr_admin' ? <> <a href="#/admin/rewards">Add some</a>.</> : ''}</Empty>
      ) : (
        <div className="grid">
          {rewards.data!.map((r) => {
            const out = r.stock !== null && r.stock <= 0;
            const short = r.cost - me.points.balance;
            return (
              <div className="card reward" key={r.id}>
                <h3>{r.name}</h3>
                <p className="muted grow">{r.description || ' '}</p>
                <div className="reward-foot">
                  <span className="cost">★ {r.cost}</span>
                  {r.stock !== null && <small className="muted">{out ? 'Out of stock' : `${r.stock} left`}</small>}
                </div>
                <button className="btn primary block" disabled={out || short > 0} onClick={() => redeem(r)}>
                  {out ? 'Out of stock' : short > 0 ? `${short} more points needed` : 'Redeem'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="cols even">
        <section className="card">
          <h3>My redemptions</h3>
          {mine.loading ? <Loading /> : mine.data!.length === 0 ? <Empty>Nothing redeemed yet.</Empty> : (
            <ul className="rows">
              {mine.data!.map((d) => (
                <li key={d.id}><span>{d.reward}<small className="muted"> · {timeAgo(d.createdAt)}</small></span><span className={`status ${d.status}`}>{d.status}</span></li>
              ))}
            </ul>
          )}
        </section>
        <section className="card">
          <h3>Points history</h3>
          {pts.loading ? <Loading /> : pts.data!.history.length === 0 ? <Empty>No points yet. Recognition you receive will appear here.</Empty> : (
            <ul className="rows">
              {pts.data!.history.map((h) => (
                <li key={h.id}><span>{h.note || h.kind}<small className="muted"> · {timeAgo(h.created_at)}</small></span><strong className={h.delta > 0 ? 'pos' : 'neg'}>{h.delta > 0 ? '+' : ''}{h.delta}</strong></li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
