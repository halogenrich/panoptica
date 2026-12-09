import { useEffect, useState } from 'react';
import { api } from '@web/api';
import type { Open } from '@web/modules/types';
import { fmtDate } from '@web/lib/ui';
import { useRefresh } from '@web/lib/trash';
import { plural } from '@web/views/overview/parts';
import { batchFacts, diffFacts } from '../../compare/model';
import type { Batch } from '../Batches';
import { LineKey, type LineMeta } from './lines';

/**
 * Variation (0.62, Lab manager; Richard: "Variation I meant the modification on devices, what makes a line split into two, but
 * adding a spread bar would be interesting"): each time a line of research split, what changed between the stack it came from and
 * the new line's first stack, and a spread bar of the device PCEs on each side, on one scale for every split so they compare.
 */

type Spread = { n: number; min: number; q1: number; median: number; q3: number; max: number };
type Side = { batches: number; first: string | null; spread: Spread | null };
type Split = {
  from: LineMeta;
  to: LineMeta;
  parent: { id: number; name: string };
  stack: { id: number; name: string; owner: string };
  before: Side;
  after: Side;
};

// what a stack's recipes say, read once per stack while the page is open
const facts = new Map<number, Promise<Record<string, string> | null>>();
const factsOf = (id: number) => {
  if (!facts.has(id))
    facts.set(
      id,
      api<Batch>(`/stacks/${id}/snapshot`)
        .then(batchFacts)
        .catch(() => null),
    );
  return facts.get(id)!;
};

function Changes({ s }: { s: Split }) {
  const [rows, setRows] = useState<[string, string, string][] | 'private' | null>(null),
    [all, setAll] = useState(false);
  useEffect(() => {
    let on = true;
    Promise.all([factsOf(s.parent.id), factsOf(s.stack.id)]).then(([a, b]) => {
      if (on) setRows(!a || !b ? 'private' : diffFacts(a, b));
    });
    return () => {
      on = false;
    };
  }, [s.parent.id, s.stack.id]);
  if (rows === null) return <p className="mut small">Reading what changed…</p>;
  if (rows === 'private') return <p className="mut small">A private stack: what changed is not shown.</p>;
  if (!rows.length) return <p className="mut small">Same recipes as {s.parent.name}.</p>;
  const shown = all ? rows : rows.slice(0, 5);
  return (
    <div className="split-changes">
      <table className="split-diff">
        <tbody>
          {shown.map(([k, a, b]) => (
            <tr key={k}>
              <th scope="row">{k}</th>
              <td className="mut">{a}</td>
              <td aria-hidden className="mut">
                →
              </td>
              <td>
                <b>{b}</b>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 5 && (
        <button className="link small" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `${rows.length - 5} more changes`}
        </button>
      )}
    </div>
  );
}

/** One side's spread: min to max as a line, the middle half as a box, the median as a tick, on the section's scale. */
function SpreadBar({
  when,
  label,
  side,
  color,
  X,
}: {
  /** before or after the split, so each bar says which it is (design critique) */
  when: string;
  label: string;
  side: Side;
  color: string;
  X: (v: number) => number;
}) {
  const s = side.spread;
  return (
    <div className="spread-row">
      <span className="spread-label" title={label}>
        <span className="mut">{when} </span>
        {label}
      </span>
      <span className="spread-track" style={{ '--c': color } as React.CSSProperties}>
        {s ? (
          <svg
            viewBox="0 0 100 20"
            preserveAspectRatio="none"
            role="img"
            aria-label={`PCE from ${s.min.toFixed(1)} to ${s.max.toFixed(1)} %, median ${s.median.toFixed(1)} %`}
          >
            <line x1={X(s.min)} x2={X(s.max)} y1={10} y2={10} className="spread-w" vectorEffect="non-scaling-stroke" />
            <line x1={X(s.min)} x2={X(s.min)} y1={6} y2={14} className="spread-w" vectorEffect="non-scaling-stroke" />
            <line x1={X(s.max)} x2={X(s.max)} y1={6} y2={14} className="spread-w" vectorEffect="non-scaling-stroke" />
            <rect x={X(s.q1)} y={4} width={Math.max(0.4, X(s.q3) - X(s.q1))} height={12} className="spread-box" />
            <line
              x1={X(s.median)}
              x2={X(s.median)}
              y1={2}
              y2={18}
              className="spread-m"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        ) : null}
      </span>
      <span className="spread-num small">
        {s ? (
          <>
            <b>{s.median.toFixed(1)} %</b>{' '}
            <span className="mut">
              {s.min.toFixed(1)}–{s.max.toFixed(1)}, {plural(s.n, 'device')}
            </span>
          </>
        ) : (
          <span className="mut">No devices measured</span>
        )}
      </span>
    </div>
  );
}

export function Variation({ open }: { open: Open }) {
  const [list, setList] = useState<Split[] | null>(null),
    [err, setErr] = useState('');
  const load = () =>
    api<Split[]>('/lines/splits')
      .then(setList)
      .catch((e) => setErr(e.message));
  useEffect(() => {
    load();
  }, []);
  useRefresh(load, ['batches', 'iv', 'presets']);
  // one PCE scale for every split, in steps of 5 %
  const all = (list ?? []).flatMap((s) => [s.before.spread, s.after.spread]).filter((x): x is Spread => !!x),
    lo = all.length ? Math.max(0, Math.floor(Math.min(...all.map((x) => x.min)) / 5) * 5) : 0,
    hi = all.length ? Math.max(lo + 5, Math.ceil(Math.max(...all.map((x) => x.max)) / 5) * 5) : 25,
    X = (v: number) => ((v - lo) / (hi - lo)) * 100,
    step = hi - lo <= 6 ? 1 : hi - lo <= 12 ? 2 : 5,
    ticks = Array.from({ length: Math.floor((hi - lo) / step) + 1 }, (_, i) => lo + i * step);
  return (
    <section className="ov-sec">
      <h3 className="ov-h">Where lines of research split</h3>
      {err ? (
        <p className="err">{err}</p>
      ) : !list ? (
        <p className="mut">Loading…</p>
      ) : !list.length ? (
        <p className="mut">
          No line has split yet. A line splits when someone makes a new stack from a stack that already continues its
          line.
        </p>
      ) : (
        <>
          <div className="splits">
            {list.map((s) => (
              <article key={s.stack.id} className="split group">
                <header className="split-head">
                  <span className="split-lines">
                    <LineKey l={s.from} />
                    <span className="mut" aria-label="split into">
                      ›
                    </span>
                    <LineKey l={s.to} />
                  </span>
                  <span className="mut small">
                    <button className="link" onClick={() => open('stk', s.stack.id)}>
                      {s.stack.name}
                    </button>{' '}
                    by {s.stack.owner}, made from{' '}
                    <button className="link" onClick={() => open('stk', s.parent.id)}>
                      {s.parent.name}
                    </button>
                    {s.after.first ? `, first measured ${fmtDate(s.after.first)}` : ''}
                  </span>
                </header>
                <Changes s={s} />
                <div className="spread" aria-label="PCE of the devices on each side">
                  <SpreadBar when="Before" label={s.parent.name} side={s.before} color={s.from.color} X={X} />
                  <SpreadBar when="After" label={s.to.name} side={s.after} color={s.to.color} X={X} />
                  <div className="spread-row spread-axis" aria-hidden>
                    <span />
                    <span className="spread-ticks">
                      {ticks.map((v) => (
                        <i key={v} style={{ left: `${X(v)}%` }}>
                          {v}
                        </i>
                      ))}
                    </span>
                    <span className="mut small">PCE (%)</span>
                  </div>
                </div>
              </article>
            ))}
          </div>
          <p className="mut small">
            {list.length === 1 ? 'The only split so far.' : `The last ${list.length} splits, newest first.`} Each bar:
            lowest to highest device, the middle half as a box, the median as a line. Before: the batches made from the
            stack it came from; after: the new line&rsquo;s batches.
          </p>
        </>
      )}
    </section>
  );
}
