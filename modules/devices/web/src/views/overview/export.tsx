import { useEffect, useRef, useState } from 'react';
import { boxStats } from '@psc/devices';
import { useFigureSettings, useLogoChoice } from '@web/lib/figure';
import { slidesToPptx } from '@web/lib/pptx';
import { exportSvg } from '../../iv/JvFigure';
import { api } from '@web/api';
import { Modal, Seg } from '@web/lib/ui';
import { BFW, BoxFigure, OutlierToggle, TITLES, useOutliers } from '../../iv/BoxFigure';
import { boxes, dirsOf } from '../../iv/boxes';
import { CompareFigure, bestScan, type CmpItem } from '../../iv/Compare';
import {
  METRICS,
  fmt,
  inStats,
  statRows,
  type Curve,
  type IvSetFull,
  type MetricKey,
  type StatRow,
} from '../../iv/model';
import { INK, MUT, SF, SlideFrame } from '@web/views/overview/slides';
import { SlideLines, keyWidth, type LineMeta, type LinePt } from './lines';

// ------------------------------------------------------------------ export for a presentation
/** A device: the measurement and the sample and substrate in it; with the batch its sample is linked to, when there is one. */
export type TopCell = {
  pce: number;
  set: string;
  setId: number;
  sample: string;
  substrate: string;
  owner: string;
  batchId?: number | null;
  batch?: string;
};
type Rows = ReturnType<typeof statRows>;
export type BestCell = { set: IvSetFull; curves: Curve[]; best: Curve; batch: Rows; group: string };

/**
 * A device's J–V curves (its best pixel, both directions) and the statistics rows of its batch: with `batchId` (My progress,
 * 0.60), every measurement linked to the batch, grouped by variant; otherwise the device's group in its own measurement.
 */
export function useBestCell(top: TopCell | undefined | null) {
  const [st, setSt] = useState<BestCell | null | 'none' | string>(null);
  useEffect(() => {
    if (!top) return setSt('none');
    let on = true;
    setSt(null);
    (async () => {
      const set = await api<IvSetFull>('/iv/' + top.setId);
      const mine = set.curves.filter(
        (c) =>
          c.sample === top.sample && c.substrate === top.substrate && c.m.status === 'ok' && inStats(c, set.curves),
      );
      const best = mine.reduce<Curve | null>((b, c) => (!b || c.m.pce > b.m.pce ? c : b), null);
      if (!best) return on && setSt('none');
      let batch: Rows = [],
        group = '';
      if (top.batchId) {
        // the whole batch: its measurements and, in each, the samples linked to it
        const list = await api<{ id: number; linkedSamples: string[] }[]>(`/batches/${top.batchId}/iv`).catch(() => []);
        const fulls = await Promise.all(
          list.map((x) => (x.id === set.id ? set : api<IvSetFull>('/iv/' + x.id).catch(() => null))),
        );
        batch = fulls.flatMap((f, i) =>
          f ? statRows([f], 'both').filter((r) => list[i].linkedSamples.includes(r.sample)) : [],
        );
        group = top.batch ?? batch[0]?.group ?? '';
      }
      if (!batch.length) {
        const rows = statRows([set], 'both'),
          gkey = rows.find((r) => r.sample === top.sample && r.substrate === top.substrate)?.gkey;
        batch = rows.filter((r) => r.gkey === gkey);
        group = batch[0]?.group ?? top.sample;
      }
      if (on) setSt({ set, best, curves: mine.filter((c) => c.pixel === best.pixel), batch, group });
    })().catch((e) => on && setSt(`The measurement of the best device cannot be opened (${e.message}).`));
    return () => {
      on = false;
    };
  }, [top?.setId, top?.sample, top?.substrate, top?.batchId]);
  return st;
}

/** The lines of research on their own, as a figure (0.61). */
function TrendFigure({
  lines,
  points,
  svgRef,
  title,
  note,
}: {
  lines: LineMeta[];
  points: LinePt[];
  svgRef?: React.Ref<SVGSVGElement>;
  title: string;
  note: string;
}) {
  return (
    <svg
      ref={svgRef}
      viewBox="0 0 1200 640"
      width={1200}
      height={640}
      xmlns="http://www.w3.org/2000/svg"
      fontFamily={SF}
    >
      <rect width={1200} height={640} fill="#fff" />
      <text x={40} y={56} fontSize={30} fontWeight={600} fill={INK}>
        {title}
      </text>
      <text x={40} y={92} fontSize={20} fill={MUT}>
        {note}
      </text>
      <SlideLines lines={lines} points={points} x={40} y={120} w={1140} h={480} />
    </svg>
  );
}

// ------------------------------------------------------------------ the two slides of the lines (0.61.2)
type BoxPick = MetricKey | 'all';
const BOX_PICKS: [BoxPick, string][] = [
  ['pce', 'PCE'],
  ['voc', 'Voc'],
  ['jsc', 'Jsc'],
  ['ff', 'FF'],
  ['all', 'All four'],
];
type JvMode = 'one' | 'sep';
type Which = 'every' | 'latest';
type Avg = 'median' | 'mean';

/** A choice kept in this browser (the slide's settings come back the next time). */
function useKept<T extends string>(key: string, opts: readonly T[], first: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const x = localStorage.getItem(key) as T | null;
      return x && opts.includes(x) ? x : first;
    } catch {
      return first;
    }
  });
  return [
    v,
    (x: T) => {
      setV(x);
      try {
        localStorage.setItem(key, x);
      } catch {
        /* private window */
      }
    },
  ];
}

/** One batch of a line, with the counted pixels of every measurement linked to it. */
type LineBatch = { line: LineMeta; pt: LinePt; rows: StatRow[] };
/** Each line's batches with their pixels, and each line's best device (its curves) for the J–V figure. */
type LinesData = { batches: LineBatch[]; best: (CmpItem & { line: LineMeta; pce: number })[] };

const setCache = new Map<number, Promise<IvSetFull | null>>();
const setOf = (id: number) => {
  if (!setCache.has(id))
    setCache.set(
      id,
      api<IvSetFull>('/iv/' + id).catch(() => null),
    );
  return setCache.get(id)!;
};

/**
 * Reads what the two slides need: for every batch in a line, the measurements linked to it (`/batches/:id/iv`) and their counted
 * pixels; for every line, the curves of the best device of its best batch. Measurements are read once each.
 */
function useLinesData(lines: LineMeta[], points: LinePt[]) {
  const [st, setSt] = useState<LinesData | null | string>(null);
  const key = points.map((p) => `${p.kind}${p.id}:${p.line}`).join(',') + '|' + lines.map((l) => l.id).join(',');
  useEffect(() => {
    let on = true;
    setSt(null);
    setCache.clear(); // fresh each time the export opens: pixels may have been left out since
    (async () => {
      const inLine = points.filter((p) => p.kind === 'batch' && p.line != null && lines.some((l) => l.id === p.line));
      const batches = (
        await Promise.all(
          inLine.map(async (pt): Promise<LineBatch | null> => {
            const line = lines.find((l) => l.id === pt.line)!;
            const list = await api<{ id: number; linkedSamples: string[] }[]>(`/batches/${pt.id}/iv`).catch(() => []);
            const sets = await Promise.all(list.map((x) => setOf(x.id)));
            const rows = sets.flatMap((s, i) =>
              s
                ? statRows([s], 'both')
                    .filter((r) => list[i].linkedSamples.includes(r.sample))
                    .map((r) => ({ ...r, group: line.name, gkey: 'line:' + line.id }))
                : [],
            );
            return rows.length ? { line, pt, rows } : null;
          }),
        )
      ).filter((x): x is LineBatch => !!x);
      const best: LinesData['best'] = [];
      for (const line of lines) {
        const pts = inLine.filter((p) => p.line === line.id && p.top),
          top = pts.reduce<LinePt | null>((a, p) => (!a || p.best > a.best ? p : a), null)?.top;
        if (!top) continue;
        const s = await setOf(top.setId);
        if (!s) continue;
        const dev = s.curves.filter((c) => c.sample === top.sample && c.substrate === top.substrate),
          b = dev
            .filter((c) => c.m.status === 'ok' && inStats(c, s.curves))
            .reduce<Curve | null>((x, c) => (!x || c.m.pce > x.m.pce ? c : x), null);
        if (!b) continue;
        best.push({
          key: String(line.id),
          label: line.name,
          curves: bestScan(dev.filter((c) => c.pixel === b.pixel)).curves,
          link: s.links[b.sample] ?? null,
          color: line.color,
          line,
          pce: b.m.pce,
        });
      }
      if (on) setSt({ batches, best });
    })().catch((e) => on && setSt(`The measurements of the lines cannot be opened (${e.message}).`));
    return () => {
      on = false;
    };
  }, [key]);
  return st;
}

const shortName = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const TCOLS: MetricKey[] = ['pce', 'voc', 'jsc', 'ff'];

/**
 * Export for a presentation (My progress and Students; 0.61.2 replaces 0.60's slide, Richard): two 16:9 slides.
 * Slide 1: the lines of research and the J–V curve of each line's best device, on one plot or one plot per line.
 * Slide 2: box plots comparing the lines (every batch of each line, or only its latest) and a table of each batch's median or mean.
 * Each slide as PNG, both as a PowerPoint file whose parts are pictures, and each figure on its own as PNG or SVG.
 */
export function PresentationExport({
  title,
  sub,
  lines,
  points,
  trendTitle,
  trendNote,
  file,
  onClose,
}: {
  title: string;
  sub: string;
  lines: LineMeta[];
  points: LinePt[];
  trendTitle: string;
  trendNote: string;
  file: string;
  onClose: () => void;
}) {
  const data = useLinesData(lines, points),
    ok = data && typeof data === 'object' ? data : null,
    fs = useFigureSettings(),
    [logo] = useLogoChoice(),
    [outl, setOutl] = useOutliers(),
    [jvMode, setJvMode] = useKept<JvMode>('psc-slides-jv', ['one', 'sep'], 'one'),
    [which, setWhich] = useKept<Which>('psc-slides-batches', ['every', 'latest'], 'every'),
    [avg, setAvg] = useKept<Avg>('psc-slides-avg', ['median', 'mean'], 'median'),
    [pick, setPick] = useKept<BoxPick>(
      'psc-slides-box',
      BOX_PICKS.map(([k]) => k),
      'all',
    );
  const refs = {
    s1: useRef<SVGSVGElement>(null),
    s2: useRef<SVGSVGElement>(null),
    trend: useRef<SVGSVGElement>(null),
    jv: useRef<SVGSVGElement>(null),
    box: useRef<SVGSVGElement>(null),
  };
  const [busy, setBusy] = useState(''),
    [err, setErr] = useState('');
  const run = (key: string, job: () => Promise<unknown>) => {
    setBusy(key);
    setErr('');
    job()
      .catch((e) => setErr(e.message))
      .finally(() => setBusy(''));
  };
  const fig =
    (k: keyof typeof refs, name: string, as: 'png' | 'svg', scale = 3) =>
    () => {
      const el = refs[k].current;
      return el ? exportSvg(el, name, as, scale) : Promise.resolve();
    };

  // ---- slide 2's batches: every batch of each line, or the latest of each (by the day it was first measured)
  const lineOrder = new Map(lines.map((l, i) => [l.id, i]));
  const chosen = (ok?.batches ?? [])
    .filter(
      (b) =>
        which === 'every' ||
        !ok!.batches.some(
          (x) => x.line.id === b.line.id && (x.pt.day > b.pt.day || (x.pt.day === b.pt.day && x.pt.id > b.pt.id)),
        ),
    )
    .sort((a, b) => lineOrder.get(a.line.id)! - lineOrder.get(b.line.id)! || a.pt.day.localeCompare(b.pt.day));
  const rows = chosen.flatMap((b) => b.rows),
    dirs = dirsOf(rows),
    shownLines = lines.filter((l) => chosen.some((b) => b.line.id === l.id));
  const keys: MetricKey[] = pick === 'all' ? ['jsc', 'ff', 'voc', 'pce'] : [pick];
  // groups in the lines' order, each in its line's colour (backward full, forward lighter as everywhere)
  const panels = keys.map((k) => {
    const m = METRICS.find((x) => x.key === k)!;
    const gs = boxes(rows, dirs, k).map((g) => {
      const l = shownLines.find((x) => x.name === g.label);
      return l ? { ...g, series: g.series.map((s) => ({ ...s, color: l.color })) } : g;
    });
    return { key: k, title: TITLES[k], groups: gs, unit: m.unit, digits: m.digits };
  });
  const cellOf = (rs: StatRow[], k: MetricKey) => {
    // the table follows the backward scans when there are any (the house's first direction), like the comparisons' default
    const d = dirs[0],
      st = boxStats(rs.filter((r) => r.dir === d && typeof r.m[k] === 'number').map((r) => r.m[k] as number));
    const dg = METRICS.find((x) => x.key === k)!.digits;
    return st ? { v: fmt(avg === 'mean' ? st.mean : st.median, dg), sd: st.n > 1 ? `± ${fmt(st.sd, dg)}` : '' } : null;
  };

  // ---- slide 1
  const best = ok?.best ?? [];
  const L1 = { x: 80, y: 210, w: 1000, h: 800 },
    RX = 1120,
    RW = 720,
    RY = 250,
    RH = 760;
  const sep = jvMode === 'sep' && best.length > 1,
    shownBest = sep ? best.slice(0, 6) : best,
    // separate plots: the number of columns that gives each plot the most room (two lines: one above the other)
    size = (c: number) => {
      const r = Math.ceil(shownBest.length / c) || 1;
      return Math.min((RW - (c - 1) * 20) / c, ((RH - (r - 1) * 20) / r) * (760 / 520));
    },
    cols = sep ? [1, 2, 3].reduce((b, c) => (size(c) > size(b) ? c : b), 1) : 1,
    rws = Math.ceil(shownBest.length / cols) || 1,
    pw = size(cols),
    ph = (pw * 520) / 760;
  const slide1 = (
    <SlideFrame svgRef={refs.s1} title={title} sub={sub} compact>
      <text x={110} y={240} fontSize={28} fontWeight={600} fill={INK}>
        {trendTitle}
      </text>
      <g data-part="Lines of research">
        <SlideLines lines={lines} points={points} x={L1.x} y={L1.y + 45} w={L1.w} h={L1.h - 45} />
      </g>
      <text x={RX} y={240} fontSize={28} fontWeight={600} fill={INK}>
        {best.length === 1 ? 'Best device of the line' : 'Best device of each line'}
      </text>
      {ok ? (
        best.length ? (
          sep ? (
            shownBest.map((b, i) => (
              <svg
                key={b.key}
                x={RX + (i % cols) * (pw + (cols > 1 ? (RW - cols * pw) / (cols - 1) : 0))}
                y={RY + 20 + Math.floor(i / cols) * (ph + 20)}
                width={pw}
                height={ph}
                viewBox="0 0 760 520"
              >
                <CompareFigure items={[b]} dir="both" logo={false} />
              </svg>
            ))
          ) : (
            <svg x={RX} y={RY + 20} width={RW} height={(RW * 520) / 760} viewBox="0 0 760 520">
              <CompareFigure items={best} dir="both" logo={false} />
            </svg>
          )
        ) : (
          <text x={RX} y={300} fontSize={26} fill={MUT}>
            No line has a working device yet.
          </text>
        )
      ) : (
        <text x={RX} y={300} fontSize={26} fill={MUT}>
          {data === null ? 'Loading the lines…' : String(data)}
        </text>
      )}
      {sep && best.length > shownBest.length && (
        <text x={RX} y={RY + 20 + rws * (ph + 20) + 10} fontSize={22} fill={MUT}>
          {`and ${best.length - shownBest.length} more lines`}
        </text>
      )}
      {ok && best.length > 0 && !sep && (
        <text x={RX} y={RY + 60 + (RW * 520) / 760} fontSize={22} fill={MUT}>
          Backward solid, forward dashed; each line in its colour.
        </text>
      )}
    </SlideFrame>
  );

  // ---- slide 2: the box plots above, the table below; the table's rows decide how tall the box plots can be
  const RH2 = 40,
    maxRows = Math.max(2, Math.floor((1040 - 200 - 440 - 70) / RH2)),
    tRows = chosen.slice(0, chosen.length > maxRows ? maxRows - 1 : maxRows),
    more = chosen.length - tRows.length,
    tH = 70 + (tRows.length + (more ? 1 : 0)) * RH2,
    bh = Math.max(420, 1040 - 200 - tH - 30),
    nP = panels.length,
    pCols = nP <= 2 ? nP : 2,
    pRows = Math.ceil(nP / pCols),
    // panels wider than tall, wider with more lines (two boxes each), as on the comparisons' slide
    aspect = Math.min(2.6, Math.max(1.6, 1 + 0.25 * shownLines.length)),
    bw = Math.min(1740, (bh * pCols * aspect) / pRows),
    tTop = 200 + bh + 50;
  // columns: line, batch, devices, then the four parameters (right edges)
  const tcols: [string, string, number][] = [
    ['Devices', '', 860],
    ...TCOLS.map((k, i): [string, string, number] => {
      const m = METRICS.find((x) => x.key === k)!;
      return [m.label, m.unit, 1100 + i * 243];
    }),
  ];
  const slide2 = (
    <SlideFrame
      svgRef={refs.s2}
      title={title}
      sub={`Lines of research compared · ${which === 'every' ? 'every batch of each line' : 'the latest batch of each line'}`}
      compact
    >
      {ok && rows.length ? (
        <>
          <svg x={90} y={200} width={bw} height={bh} viewBox={`0 0 ${BFW} ${(BFW * bh) / bw}`}>
            <BoxFigure panels={panels} outliers={outl} height={(BFW * bh) / bw} />
          </svg>
          <g data-part="Table" fontSize={22} fill={INK} fontFamily={SF}>
            <text x={90} y={tTop} fill={MUT} fontSize={19}>
              Line
            </text>
            <text x={470} y={tTop} fill={MUT} fontSize={19}>
              Batch
            </text>
            {tcols.map(([h, u, x]) => (
              <g key={h} textAnchor="end">
                <text x={x} y={tTop} fill={MUT} fontSize={19}>
                  {h}
                </text>
                {u && (
                  <text x={x} y={tTop + 22} fill="#8a8f98" fontSize={16}>
                    {u}
                  </text>
                )}
              </g>
            ))}
            <line x1={90} x2={1830} y1={tTop + 34} y2={tTop + 34} stroke="#c7cad1" strokeWidth={1.5} />
            {tRows.map((b, i) => {
              const y = tTop + 34 + RH2 * (i + 0.72),
                first = i === 0 || tRows[i - 1].line.id !== b.line.id;
              return (
                <g key={b.pt.id}>
                  {i > 0 && first && (
                    <line
                      x1={90}
                      x2={1830}
                      y1={tTop + 34 + RH2 * i}
                      y2={tTop + 34 + RH2 * i}
                      stroke="#eceef1"
                      strokeWidth={1}
                    />
                  )}
                  {first && (
                    <>
                      <text x={90} y={y}>
                        {shortName(b.line.name, 26)}
                      </text>
                      {/* the line's colour as a bar under its name (house rule) */}
                      <rect
                        x={90}
                        y={y + 7}
                        width={Math.min(330, keyWidth(shortName(b.line.name, 26)))}
                        height={4}
                        rx={2}
                        fill={b.line.color}
                      />
                    </>
                  )}
                  <text x={470} y={y} fill={INK}>
                    {shortName(b.pt.name, 22)}
                  </text>
                  <text x={860} y={y} textAnchor="end">
                    {new Set(b.rows.map((r) => r.sample + '|' + r.substrate)).size}
                  </text>
                  {TCOLS.map((k, j) => {
                    const c = cellOf(b.rows, k);
                    return (
                      <text key={k} x={tcols[j + 1][2]} y={y} textAnchor="end" fontWeight={k === 'pce' ? 700 : 400}>
                        {c ? c.v : '—'}
                        {c?.sd && (
                          <tspan dx={6} fontSize={17} fontWeight={400} fill="#8a8f98">
                            {c.sd}
                          </tspan>
                        )}
                      </text>
                    );
                  })}
                </g>
              );
            })}
            {more > 0 && (
              <text x={470} y={tTop + 34 + RH2 * (tRows.length + 0.72)} fill={MUT}>
                {`and ${more} more ${more === 1 ? 'batch' : 'batches'}: choose Latest batch to fit every line`}
              </text>
            )}
            <text x={90} y={1060} fontSize={17} fill={MUT}>
              {`${avg === 'mean' ? 'Mean' : 'Median'} ± SD of the counted pixels, ${dirs[0] === 'rev' ? 'backward' : 'forward'} scans`}
            </text>
          </g>
        </>
      ) : (
        <text x={110} y={300} fontSize={28} fill={MUT}>
          {!ok ? (data === null ? 'Loading the lines…' : String(data)) : 'No batch in a line has a working device yet.'}
        </text>
      )}
    </SlideFrame>
  );
  const figLogo = logo && fs.watermark ? fs : undefined;
  const ready = !!ok && !busy;
  const row = (key: string, name: string, note: string, btns: [string, () => Promise<unknown>][], enabled = true) => (
    <li className="pe-row" key={key}>
      <div>
        <b>{name}</b>
        <span className="mut small">{note}</span>
      </div>
      <span className="pe-btns">
        {btns.map(([f, job], i) => (
          <button
            key={f}
            className={i === 0 ? 'btn secondary small-btn' : 'link'}
            disabled={!enabled || !!busy}
            onClick={() => run(key + f, job)}
          >
            {busy === key + f ? 'Saving…' : f}
          </button>
        ))}
      </span>
    </li>
  );
  return (
    <Modal onClose={onClose}>
      <header className="modal-head">
        <h2>Export for a presentation</h2>
        <div className="grow" />
        <button className="link" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="modal-body pe">
        <div className="pe-pick">
          <span className="pe-step">Slide 1</span>
          <span className="mut small">J–V curves</span>
          <Seg
            value={jvMode}
            on={setJvMode}
            small
            opts={[
              ['one', 'One plot'],
              ['sep', 'Separate plots'],
            ]}
          />
        </div>
        <div className="pe-preview" aria-label="Preview of slide 1">
          {slide1}
        </div>
        <div className="pe-pick">
          <span className="pe-step">Slide 2</span>
          <span className="mut small">Batches</span>
          <Seg
            value={which}
            on={setWhich}
            small
            opts={[
              ['every', 'Every batch'],
              ['latest', 'Latest batch'],
            ]}
          />
          <span className="mut small">Box plots</span>
          <Seg value={pick} on={setPick} small opts={BOX_PICKS} />
          <span className="mut small">Table</span>
          <Seg
            value={avg}
            on={setAvg}
            small
            opts={[
              ['median', 'Median'],
              ['mean', 'Mean'],
            ]}
          />
          {ok && <OutlierToggle v={outl} on={setOutl} />}
        </div>
        <div className="pe-preview" aria-label="Preview of slide 2">
          {slide2}
        </div>
        <ul className="pe-list">
          {row(
            'slides',
            'Both slides',
            'A PowerPoint file; each figure, the table and the title can be moved or edited',
            [
              [
                'PowerPoint',
                () => slidesToPptx([refs.s1.current!, refs.s2.current!].filter(Boolean), `lines-of-research-${file}`),
              ],
            ],
            ready,
          )}
          {row('s1', 'Slide 1', 'The lines of research and each line’s best J–V curve', [
            ['PNG', fig('s1', `lines-of-research-${file}-1`, 'png', 2)],
          ])}
          {row(
            's2',
            'Slide 2',
            'Box plots across the lines and the table',
            [['PNG', fig('s2', `lines-of-research-${file}-2`, 'png', 2)]],
            ready,
          )}
          {row('trend', trendTitle, 'Each batch at its best device, by line', [
            ['PNG', fig('trend', `lines-of-research-${file}`, 'png')],
            ['SVG', fig('trend', `lines-of-research-${file}`, 'svg')],
          ])}
          {row(
            'jv',
            'J–V curves of the best devices',
            best.length
              ? `${best.length} ${best.length === 1 ? 'line' : 'lines'} on one plot`
              : 'No working device yet',
            [
              ['PNG', fig('jv', `best-devices-jv-${file}`, 'png')],
              ['SVG', fig('jv', `best-devices-jv-${file}`, 'svg')],
            ],
            best.length > 0,
          )}
          {row(
            'box',
            'Box plots across the lines',
            rows.length ? BOX_PICKS.find(([k]) => k === pick)![1] : 'No working device yet',
            [
              ['PNG', fig('box', `lines-box-plots-${file}`, 'png')],
              ['SVG', fig('box', `lines-box-plots-${file}`, 'svg')],
            ],
            rows.length > 0,
          )}
        </ul>
        {err && <p className="err">{err}</p>}
      </div>
      {/* the single figures, drawn off screen at full size for export */}
      <div className="slide-holder" aria-hidden>
        <TrendFigure svgRef={refs.trend} lines={lines} points={points} title={trendTitle} note={trendNote} />
        {best.length > 0 && <CompareFigure svgRef={refs.jv} items={best} dir="both" logo={logo} />}
        {rows.length > 0 && (
          <div style={{ width: BFW }}>
            <BoxFigure svgRef={refs.box} panels={panels} logo={figLogo} outliers={outl} />
          </div>
        )}
      </div>
    </Modal>
  );
}
