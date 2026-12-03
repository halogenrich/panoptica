import { useEffect, useState } from 'react';
import { api } from '@web/api';
import { CompareFigure, type CmpItem } from './iv/Compare';
import { fmt, type Curve } from './iv/model';
import { LineKey, SlideLines, type LineMeta, type LinePt } from './views/overview/lines';

/**
 * The lab screen's fourth screen (0.61.2, the group's feedback): the lines of research an admin picks in Display mode, shared
 * batches only, and each line's best device with its J–V curve. Turned on under Display mode › Show.
 */
type ScreenPt = {
  batch: number;
  name: string;
  owner: string;
  day: string;
  best: number;
  median: number | null;
  devices: number;
  line: number | null;
};
type BestOf = {
  line: number;
  pce: number;
  voc: number;
  jsc: number;
  ff: number;
  owner: string;
  batch: string;
  day: string;
  curves: Curve[];
};
export type LinesPart = { lines: (LineMeta & { last: string })[]; points: ScreenPt[]; best: BestOf[]; picked: boolean };

const dmy = (d: string) => d.split('-').reverse().join('/');

export default function ScreenLinesPage({ m }: { m: { lines?: LinesPart | null } }) {
  const d = m.lines;
  if (!d) return null;
  const points: LinePt[] = d.points.map((p) => ({ ...p, kind: 'batch', id: p.batch }));
  const items: CmpItem[] = d.best.flatMap((b) => {
    const l = d.lines.find((x) => x.id === b.line);
    return l ? [{ key: String(l.id), label: l.name, curves: b.curves, color: l.color }] : [];
  });
  return (
    <div className="ls-p4">
      <section className="ls-panel ls-lines" aria-label="Lines of research">
        <h2>Lines of research</h2>
        {!d.lines.length ? (
          <p className="ls-empty">No line has a shared batch with a measured device yet.</p>
        ) : (
          <div className="ls-fig ls-lines-fig">
            <svg viewBox="0 0 1200 760" xmlns="http://www.w3.org/2000/svg">
              <rect width={1200} height={760} fill="#fff" />
              <SlideLines lines={d.lines} points={points} x={20} y={20} w={1160} h={720} />
            </svg>
          </div>
        )}
      </section>
      <section className="ls-panel ls-lbest" aria-label="Best device of each line">
        <h2>{d.best.length === 1 ? 'Best device of the line' : 'Best device of each line'}</h2>
        {!d.best.length ? (
          <p className="ls-empty">No working device in these lines yet.</p>
        ) : (
          <>
            <div className="ls-fig">
              <CompareFigure items={items} dir="both" logo={false} />
            </div>
            <ol className="ls-lbest-list">
              {d.best.map((b) => {
                const l = d.lines.find((x) => x.id === b.line);
                return (
                  l && (
                    <li key={b.line}>
                      <span className="ls-lbest-name">
                        <LineKey l={l} />
                      </span>
                      <b className="ls-lbest-v">{fmt(b.pce)} %</b>
                      <span className="ls-lbest-who">
                        <b>{b.owner}</b>
                        <span>
                          {b.batch} · {dmy(b.day)}
                        </span>
                      </span>
                    </li>
                  )
                );
              })}
            </ol>
          </>
        )}
      </section>
    </div>
  );
}

/**
 * Display mode's choice for the fourth screen (admins): which lines it shows, as the Lab page's toggles. Only lines with a shared
 * batch are offered, since the TV shows nothing private. Until an admin picks, the three lines measured most recently.
 */
export function ScreenLinesSettings({ value, on }: { value: number[] | null; on: (ids: number[] | null) => void }) {
  const [lines, setLines] = useState<(LineMeta & { last: string })[] | null>(null),
    [err, setErr] = useState('');
  useEffect(() => {
    api<(LineMeta & { last: string })[]>('/lines/screen')
      .then(setLines)
      .catch((e) => setErr(e.message));
  }, []);
  if (err) return <p className="err small">{err}</p>;
  if (!lines) return <p className="mut small">Loading…</p>;
  if (!lines.length)
    return <p className="mut small">No line has a shared batch with a measured device yet, so the screen is empty.</p>;
  const latest = [...lines]
      .sort((a, b) => b.last.localeCompare(a.last))
      .slice(0, 3)
      .map((l) => l.id),
    shown = (value ?? latest).filter((id) => lines.some((l) => l.id === id));
  return (
    <div className="lines-pick">
      <div className="chips" role="group" aria-label="Lines on the fourth screen">
        {lines.map((l) => {
          const pressed = shown.includes(l.id);
          return (
            <button
              key={l.id}
              type="button"
              className={'chip' + (pressed ? ' on' : '')}
              aria-pressed={pressed}
              disabled={pressed && shown.length === 1}
              title={pressed && shown.length === 1 ? 'The screen shows at least one line' : undefined}
              onClick={() => on(pressed ? shown.filter((x) => x !== l.id) : [...shown, l.id])}
            >
              <LineKey l={l} />
            </button>
          );
        })}
      </div>
      <span className="mut small">
        {value === null ? (
          'The three lines measured most recently, until you pick.'
        ) : (
          <button type="button" className="link" onClick={() => on(null)}>
            Show the three measured most recently
          </button>
        )}
      </span>
    </div>
  );
}
