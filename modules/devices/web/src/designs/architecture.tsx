import { DragHandle, RemoveRow, useReorder } from '@web/views/common';
import { Seg } from '@web/lib/ui';
import { Section } from '../recipes/shared';
import type { Kind } from '../recipes/types';
import { METHODS, methodName, type Method } from '../stacks/model';
import { defaultLook } from '../stacks/appearance';

/**
 * An architecture (0.58): the layers a stack starts with, in order, and whether the device is p-i-n or n-i-p (J–V figures
 * state it). Stored bottom first, the substrate always at the bottom; shown top first, as the stack builder lists layers.
 * Picking one in the stack builder sets the stack's layers; stacks made from it keep their own after it changes.
 */
export type ArchLayer = { n: string; m: Method };
export type ArchD = { pol: 'p-i-n' | 'n-i-p'; layers: ArchLayer[] };

const defaults = (): ArchD => ({
  pol: 'p-i-n',
  layers: [
    { n: 'Substrate', m: 'Substrate' },
    { n: 'Metal contact', m: 'Metal evap' },
  ],
});
/** The substrate first, whatever was saved. */
export const archNorm = (d: Partial<ArchD>): ArchD => {
  const l = (d.layers ?? []).filter((x) => x && typeof x.n === 'string');
  const sub = l.find((x) => x.m === 'Substrate') ?? { n: 'Substrate', m: 'Substrate' as Method };
  return {
    pol: d.pol === 'n-i-p' ? 'n-i-p' : 'p-i-n',
    layers: [sub, ...l.filter((x) => x !== sub && x.m !== 'Substrate')],
  };
};
const LAYER_METHODS = METHODS.filter((m) => m !== 'Substrate');

function Editor({ d: raw, set }: { d: ArchD; set: (p: Partial<ArchD>) => void }) {
  const d = archNorm(raw),
    [sub, ...rest] = d.layers,
    top = [...rest].reverse(); // as listed: top layer first
  const put = (t: ArchLayer[]) => set({ layers: [sub, ...[...t].reverse()] });
  const up = (i: number, p: Partial<ArchLayer>) => put(top.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const r = useReorder(top, put, 'layer');
  return (
    <>
      <Section title="Type">
        <Seg
          value={d.pol}
          opts={[
            ['p-i-n', 'p-i-n'],
            ['n-i-p', 'n-i-p'],
          ]}
          on={(pol) => set({ pol })}
          small
        />
        <p className="small mut">J–V figures of stacks with this architecture state it.</p>
      </Section>
      <Section title="Layers, top to bottom">
        {top.map((x, i) => (
          <div className={'row arch-row' + (r.drag === i ? ' dragging' : '')} key={i} ref={r.rowRef(i)}>
            <DragHandle h={r.handle(i)} show={top.length > 1} />
            <input
              value={x.n}
              aria-label={`Layer ${i + 1} name`}
              placeholder="Layer name"
              onChange={(e) => up(i, { n: e.target.value })}
            />
            <select
              value={x.m}
              aria-label={`Layer ${i + 1} method`}
              onChange={(e) => up(i, { m: e.target.value as Method })}
            >
              {LAYER_METHODS.map((m) => (
                <option key={m} value={m}>
                  {methodName(m)}
                </option>
              ))}
            </select>
            <RemoveRow label={`Remove ${x.n || `layer ${i + 1}`}`} onClick={() => put(top.filter((_, j) => j !== i))} />
          </div>
        ))}
        <div className="row arch-row">
          <span className="drag-space" aria-hidden />
          <input
            value={sub.n}
            aria-label="Substrate layer name"
            placeholder="Substrate"
            onChange={(e) => set({ layers: [{ ...sub, n: e.target.value }, ...rest] })}
          />
          <span className="mut">{methodName('Substrate')}</span>
          <span className="drag-space" aria-hidden />
        </div>
        <button className="link add" onClick={() => put([{ n: '', m: 'Spin' }, ...top])}>
          Add a layer on top
        </button>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------- the drawing (0.62)
/** A layer's colour, as the stack's 3D view gives a layer of that kind (metal, perovskite, transport layers, glass). */
function colourOf(x: ArchLayer) {
  if (x.m === 'Substrate') return defaultLook({ kind: 'glass', name: x.n, mat: '' }).c;
  if (x.m === 'Metal evap') {
    const metal = /\b(au|ag|cu|al)\b|gold|silver|copper|alumin/i.exec(x.n)?.[0].toLowerCase() ?? '';
    const mat = { gold: 'au', silver: 'ag', copper: 'cu' }[metal] ?? (metal.startsWith('alumin') ? 'al' : metal);
    return defaultLook({ kind: 'metal', name: x.n, mat }).c;
  }
  return defaultLook({ kind: 'film', name: x.n, mat: '' }).c;
}
/** Light text on dark layers, dark on light ones (the colours are the 3D view's, not the theme's). */
const inkOn = (hex: string) => {
  const n = parseInt(hex.slice(1), 16),
    l = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return l > 0.6 ? '#1d2127' : '#ffffff';
};
const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

/**
 * The stack as a cross-section (0.62, the group's feedback: the architecture window was "too barebones"): each layer in the colour
 * the stack's 3D view gives its kind, the metal contact as two pads, the substrate with its conducting film when it names one (ITO,
 * FTO), light coming in through the substrate, each layer's name and method beside it.
 */
export function Drawing({ d: raw, small }: { d: ArchD; small?: boolean }) {
  const d = archNorm(raw),
    top = [...d.layers].reverse(),
    film = small ? Math.min(12, 70 / top.length) : 30,
    sub = small ? film * 1.5 : 44,
    W = small ? 150 : 620,
    dw = small ? 126 : 220,
    x0 = small ? 12 : 8,
    y0 = small ? Math.max(4, 92 - 10 - film * (top.length - 1) - sub) : 8;
  let y = y0;
  const rows = top.map((x) => {
    const h = x.m === 'Substrate' ? sub : film,
      r = { x, y, h };
    y += h;
    return r;
  });
  const H = small ? 92 : y + 46;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width={small ? W : '100%'}
      height={small ? H : undefined}
      className={'arch-draw' + (small ? ' small' : '')}
      role={small ? undefined : 'img'}
      aria-hidden={small || undefined}
      aria-label={
        small ? undefined : `${d.pol} stack, top to bottom: ${top.map((x) => x.n || 'unnamed layer').join(', ')}`
      }
    >
      {rows.map(({ x, y, h }, i) => {
        const c = colourOf(x),
          metal = x.m === 'Metal evap',
          conductor = x.m === 'Substrate' && /\b(ito|fto|azo|izo)\b/i.test(x.n),
          ito = defaultLook({ kind: 'ito', name: '', mat: '' }).c;
        return (
          <g key={i}>
            {metal ? (
              <>
                <rect x={x0 + dw * 0.08} y={y} width={dw * 0.34} height={h} fill={c} className="arch-layer" />
                <rect x={x0 + dw * 0.58} y={y} width={dw * 0.34} height={h} fill={c} className="arch-layer" />
              </>
            ) : (
              <rect x={x0} y={y} width={dw} height={h} fill={c} className="arch-layer" />
            )}
            {conductor && <rect x={x0} y={y} width={dw} height={Math.max(2, h * 0.16)} fill={ito} opacity={0.9} />}
            {!small && (
              <>
                <line x1={x0 + dw + 6} x2={x0 + dw + 22} y1={y + h / 2} y2={y + h / 2} className="arch-lead" />
                <text x={x0 + dw + 30} y={y + h / 2} dominantBaseline="central" className="arch-name">
                  {cut(x.n || 'Unnamed layer', 30)}
                  <tspan className="arch-method"> · {methodName(x.m)}</tspan>
                </text>
                {!metal && h >= 24 && (
                  <text
                    x={x0 + dw / 2}
                    y={y + h / 2}
                    dominantBaseline="central"
                    textAnchor="middle"
                    className="arch-in"
                    fill={inkOn(c)}
                  >
                    {cut(x.n, 22)}
                  </text>
                )}
              </>
            )}
          </g>
        );
      })}
      {!small && (
        <g className="arch-light" transform={`translate(${x0 + dw / 2} ${y + 8})`}>
          {[-50, 0, 50].map((dx) => (
            <path key={dx} d={`M${dx} 28 V4 M${dx - 5} 10 L${dx} 3 L${dx + 5} 10`} />
          ))}
          <text x={74} y={22} className="arch-method">
            light
          </text>
        </g>
      )}
    </svg>
  );
}

function Output({ d: raw }: { d: ArchD }) {
  const d = archNorm(raw);
  return (
    <>
      <p className="headline">
        {d.pol} <span className="mut">· {d.layers.length} layers</span>
      </p>
      <div className="arch-view">
        <Drawing d={d} />
      </div>
    </>
  );
}

export const architecture: Kind<ArchD> = {
  segment: 'arch',
  title: 'Architectures',
  noun: 'architecture',
  defaults,
  Editor,
  Output,
  noRuns: true,
  // the output is the whole design: a key-facts column would list the same layers again
  wideView: true,
  Visual: ({ d }) => <Drawing d={d} small />,
  summary: (raw) => {
    const d = archNorm(raw);
    return `${d.pol} · ${d.layers.length} layers`;
  },
  describe: (raw) => {
    const d = archNorm(raw);
    return {
      Type: d.pol,
      // one layer per line, top first, as on the screen
      Layers: [...d.layers]
        .reverse()
        .map((x) => `${x.n || 'Unnamed layer'} (${methodName(x.m).toLowerCase()})`)
        .join('\n'),
    };
  },
  runFields: () => [],
};
