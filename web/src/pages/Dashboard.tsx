import { useState } from 'react';
import { api, download } from '../api.ts';
import type { Analytics } from '../api.ts';
import { Empty, ErrorNote, Loading, useAsync, useSession, useToast } from '../ui.tsx';

const iso = (d: Date) => d.toISOString().slice(0, 10);

export function DashboardPage() {
  const { me } = useSession();
  const toast = useToast();
  const [from, setFrom] = useState(iso(new Date(Date.now() - 90 * 86_400_000)));
  const [to, setTo] = useState(iso(new Date()));
  const [period, setPeriod] = useState<'day' | 'week' | 'month'>('week');
  const qs = `from=${from}&to=${to}&period=${period}`;
  const { data, error, loading } = useAsync(() => api<Analytics>('GET', `/api/analytics?${qs}`), [qs]);

  const exportCsv = () => download(`/api/analytics/export.csv?${qs}`, `recognition-${from}-to-${to}.csv`).catch((e: Error) => toast(e.message, 'error'));

  return (
    <div className="stack">
      <div className="hero-strip">
        <div>
          <h1>Recognition dashboard</h1>
          <p className="muted">{me.user.role === 'manager' ? 'Recognition involving your team.' : 'Recognition across the whole company.'} Private recognition is counted but its content is never shown.</p>
        </div>
        <button className="btn" onClick={exportCsv}>Export CSV</button>
      </div>

      <div className="card filters">
        <label>From<input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
        <label>To<input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        <label>Group by
          <select value={period} onChange={(e) => setPeriod(e.target.value as typeof period)}>
            <option value="day">Day</option><option value="week">Week</option><option value="month">Month</option>
          </select>
        </label>
      </div>

      {error && <ErrorNote message={error} />}
      {loading && !data && <Loading />}
      {data && (
        <div className={loading ? 'stack dim' : 'stack'}>
          <div className="tiles">
            <Tile label="Recognitions" value={data.totals.recognitions} />
            <Tile label="Points awarded" value={data.totals.points} />
            <Tile label="People recognized" value={data.totals.recipients} />
            <Tile label="Participation" value={`${data.totals.participationRate}%`} hint={`${data.totals.senders} of ${data.totals.activeUsers} people sent one`} />
          </div>
          {data.totals.recognitions === 0 ? <Empty>No recognition in this date range.</Empty> : (
            <>
              <section className="card">
                <h3>Recognition over time <small className="muted">per {period}</small></h3>
                <TimeChart rows={data.overTime} />
              </section>
              <div className="cols even">
                <section className="card">
                  <h3>By company value</h3>
                  <Bars rows={data.byValue.map((v) => ({ label: `${v.emoji} ${v.name}`, count: v.count }))} />
                </section>
                <section className="card">
                  <h3>By team <small className="muted">(recipient's team)</small></h3>
                  <Bars rows={data.byTeam.map((t) => ({ label: t.team, count: t.count }))} />
                </section>
              </div>
              <section className="card">
                <h3>Most recognized</h3>
                <ul className="rows">
                  {data.topRecipients.map((p, i) => <li key={p.id}><span>{i + 1}. {p.name}</span><span><strong>{p.count}</strong> <small className="muted">recognitions · {p.points} pts</small></span></li>)}
                </ul>
              </section>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Tile({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return <div className="tile"><small>{label}</small><strong>{value}</strong>{hint && <em>{hint}</em>}</div>;
}

function Bars({ rows }: { rows: { label: string; count: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <ul className="bars">
      {rows.map((r) => (
        <li key={r.label}>
          <span className="bar-label">{r.label}</span>
          <span className="bar-track"><span className="bar-fill" style={{ width: `${(r.count / max) * 100}%` }} /></span>
          <span className="bar-n">{r.count}</span>
        </li>
      ))}
    </ul>
  );
}

function TimeChart({ rows }: { rows: { period: string; count: number }[] }) {
  const W = 720, H = 200, pad = { l: 32, r: 8, t: 12, b: 28 };
  const max = Math.max(1, ...rows.map((r) => r.count));
  const bw = (W - pad.l - pad.r) / Math.max(rows.length, 1);
  const every = Math.ceil(rows.length / 8);
  const ticks = [0, Math.ceil(max / 2), max];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={`Recognitions per period: ${rows.map((r) => `${r.period} ${r.count}`).join(', ')}`}>
      {ticks.map((t) => {
        const y = pad.t + (H - pad.t - pad.b) * (1 - t / max);
        return <g key={t}><line x1={pad.l} x2={W - pad.r} y1={y} y2={y} className="grid" /><text x={pad.l - 6} y={y + 4} textAnchor="end" className="tick">{t}</text></g>;
      })}
      {rows.map((r, i) => {
        const h = (H - pad.t - pad.b) * (r.count / max);
        const x = pad.l + i * bw + bw * 0.15;
        return (
          <g key={r.period}>
            <rect x={x} y={H - pad.b - h} width={bw * 0.7} height={h} rx={3} className="col"><title>{`${r.period}: ${r.count}`}</title></rect>
            {i % every === 0 && <text x={x + bw * 0.35} y={H - 8} textAnchor="middle" className="tick">{r.period.replace(/^\d{4}-/, '')}</text>}
          </g>
        );
      })}
    </svg>
  );
}
