import { openDataPackage } from '../lib/DataPackage';
import { useItemRoute } from '@web/lib/route';
import CopyLink from '@web/lib/CopyLink';
import { applyVariant } from '@psc/devices';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@web/api';
import { trashed, useRefresh } from '@web/lib/trash';
import { Badge, Empty, LayoutToggle, Modal, Seg, fmtDate, useLayout } from '@web/lib/ui';
import { usePeople } from '@web/lib/People';
import { Check, Grip, useReorder } from '@web/views/common';
import { useFigureSettings, useLogoChoice } from '@web/lib/figure';
import { xlsx, downloadBytes, type Sheet } from '@web/lib/xlsx';
import {
  BFW,
  BoxFigure,
  BoxPanel,
  OutlierToggle,
  TITLES,
  combinePanels,
  commonLogoSpot,
  useOutliers,
} from '../iv/BoxFigure';
import { CompareFigure, bestScan, type CmpItem } from '../iv/Compare';
import { exportSvg } from '../iv/JvFigure';
import ExportMenu, { pngSvg } from '@web/lib/ExportMenu';
import type { BoxGroup } from '../iv/charts';
import {
  METRICS,
  SERIES,
  fmt,
  hasValue,
  seriesColor,
  summarize,
  type Dir,
  type IvSetFull,
  type MetricKey,
} from '../iv/model';
import type { Batch } from '../views/Batches';
import { SF, SlideFrame, useSlide } from '@web/views/overview/slides';
import {
  autoGroups,
  batchFacts,
  cmpRows,
  diffFacts,
  memberKey,
  newId,
  relative,
  splitName,
  type CRow,
  type CmpData,
  type CmpStat,
  type Comparison,
  type DeviceRow,
  type Group,
  type Member,
} from './model';
import { Picker } from '@web/views/Picker';

const ALL_KEYS: MetricKey[] = METRICS.map((m) => m.key);
const DIR_NAME = { rev: 'Backward', fwd: 'Forward', both: 'Both directions' } as const;
const gColor = (i: number) => SERIES[i % SERIES.length]; // figures (exported, always on white)
const safe = (s: string) => s.replace(/[^\w.-]+/g, '_').slice(0, 60) || 'comparison';
const STAT_NAME = { median: 'Median', mean: 'Mean' } as const;
// width of a text in the exported tables' font, to size their columns (0.52.1)
let measure: CanvasRenderingContext2D | null | undefined;
const textW = (s: string, px: number, weight = 400) => {
  if (measure === undefined) measure = document.createElement('canvas').getContext('2d');
  if (!measure) return s.length * px * 0.6;
  measure.font = `${weight} ${px}px ${SF}`;
  return measure.measureText(s).width;
};

/** Comparisons: groups of devices from any measurements, side by side. */
export default function Comparisons({
  openId,
  onOpen,
}: {
  openId: number | null;
  onOpen: (id: number | null) => void;
}) {
  return openId ? <Detail id={openId} onBack={() => onOpen(null)} /> : <List onOpen={onOpen} />;
}

// ------------------------------------------------------------------ list
type Summary = Omit<Comparison, 'data'> & { owner: string };
function List({ onOpen }: { onOpen: (id: number) => void }) {
  const [rows, setRows] = useState<Summary[] | null>(null),
    [err, setErr] = useState(''),
    [q, setQ] = useState(''),
    [layout, setLayout] = useLayout();
  const load = () =>
    api<Summary[]>('/comparisons')
      .then(setRows)
      .catch(() => setRows([]));
  useEffect(() => {
    load();
  }, []);
  useRefresh(load, ['comparisons']);
  const make = () =>
    api<{ id: number }>('/comparisons', 'POST', {
      name: 'New comparison',
      visibility: 'private',
      data: { groups: [{ id: newId(), name: 'Reference', ref: true, members: [] }], dir: 'rev' },
    })
      .then((r) => onOpen(r.id))
      .catch((e) => setErr(e.message));
  const people = usePeople('comparisons', rows);
  const shown = (rows ?? []).filter(
    (r) => people.filter(r) && (r.name + ' ' + r.owner).toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <>
      <div className="lib-bar">
        {people.node}
        <input
          className="lib-search"
          type="search"
          placeholder="Search comparisons"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="grow" />
        <LayoutToggle v={layout} on={setLayout} />
        <button className="btn" onClick={make}>
          New comparison
        </button>
      </div>
      {err && <p className="err">{err}</p>}
      {rows === null ? (
        <div className="cards">
          {[0, 1, 2].map((i) => (
            <div key={i} className="pcard skeleton" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <Empty
          title={rows.length ? 'Nothing matches' : 'No comparisons yet'}
          text={
            rows.length
              ? people.narrowed
                ? 'Show everyone, or change the search text.'
                : 'Change the search text.'
              : 'Put devices from any measurements into groups (for example a reference and two modifications) and see them side by side: box plots, J–V curves, a table and what changed between them. Private until you share it.'
          }
          action={
            !rows.length && (
              <button className="btn" onClick={make}>
                New comparison
              </button>
            )
          }
        />
      ) : layout === 'list' ? (
        <section className="group scroll flush">
          <table className="list">
            <thead>
              <tr>
                <th>Comparison</th>
                <th className="num">Groups</th>
                <th className="num">Devices</th>
                <th>Owner</th>
                <th />
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="click" onClick={() => onOpen(r.id)}>
                  <td>
                    <b>{r.name}</b>
                  </td>
                  <td className="num">{r.groups}</td>
                  <td className="num">{r.devices}</td>
                  <td>{r.mine ? 'You' : r.owner}</td>
                  <td>{r.visibility === 'shared' ? <Badge>Shared</Badge> : <Badge tone="ac">Private</Badge>}</td>
                  <td className="mut">{fmtDate(r.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : (
        <div className="cards">
          {shown.map((r) => (
            <button key={r.id} className="pcard" onClick={() => onOpen(r.id)}>
              <div className="pcard-art cx-art" aria-hidden>
                {Array.from({ length: Math.max(1, Math.min(r.groups, 5)) }, (_, i) => (
                  <i key={i} style={{ '--g': seriesColor(i), '--y': `${[18, 6, 12, 2, 14][i]}px` } as any} />
                ))}
              </div>
              <div className="pcard-body">
                <div className="pcard-name">{r.name}</div>
                <div className="pcard-sum">
                  {r.groups} group{r.groups === 1 ? '' : 's'}, {r.devices} device{r.devices === 1 ? '' : 's'}
                </div>
                <div className="pcard-meta">
                  <span>{r.mine ? 'You' : r.owner}</span>
                  {r.visibility === 'shared' ? <Badge>Shared</Badge> : <Badge tone="ac">Private</Badge>}
                  <span>{fmtDate(r.updated_at)}</span>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ one comparison
function Detail({ id, onBack }: { id: number; onBack: () => void }) {
  useItemRoute('cmp', id);
  const [c, setC] = useState<Comparison | null>(null),
    [err, setErr] = useState(''),
    [sets, setSets] = useState<Record<number, IvSetFull>>({}),
    [missing, setMissing] = useState<number[]>([]),
    [pick, setPick] = useState<string | null>(null), // group id the picker adds to ('' = by name)
    [odd, setOdd] = useState<{ dev: DeviceRow; why: string }[]>([]),
    [saved, setSaved] = useState<'' | 'saving' | 'saved'>(''),
    named = useRef(false);
  const load = () =>
    api<Comparison>('/comparisons/' + id)
      .then(setC)
      .catch((e) => setErr(e.message));
  useEffect(() => {
    load();
  }, [id]);
  // measurements used by the groups, loaded once each (and again when one changes)
  const setIds = useMemo(
    () => [...new Set((c?.data.groups ?? []).flatMap((g) => g.members.map((m) => m.set)))].sort((a, b) => a - b),
    [c],
  );
  const loadSets = (ids: number[], force = false) => {
    const need = force ? ids : ids.filter((x) => !sets[x]);
    if (!need.length) return;
    Promise.all(
      need.map((x) =>
        api<IvSetFull>('/iv/' + x)
          .then((s) => [x, s] as const)
          .catch(() => [x, null] as const),
      ),
    ).then((got) => {
      setSets((o) => {
        const n = { ...o };
        for (const [x, s] of got) if (s) n[x] = s;
        return n;
      });
      setMissing((o) => [
        ...new Set([
          ...o.filter((x) => !got.some(([g, s]) => g === x && s)),
          ...got.filter(([, s]) => !s).map(([x]) => x),
        ]),
      ]);
    });
  };
  useEffect(() => loadSets(setIds), [setIds.join(',')]);
  useRefresh(() => {
    load();
    loadSets(setIds, true);
  }, ['comparisons', 'iv']);

  // saving: every change goes to the server shortly after it is made
  const timer = useRef<number>(0);
  const patch = (p: Partial<Pick<Comparison, 'name' | 'visibility' | 'notes'>> & { data?: CmpData }) => {
    if (!c) return;
    setC({ ...c, ...p, data: p.data ?? c.data });
    if (!c.editable) return;
    setSaved('saving');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(
      () =>
        api('/comparisons/' + id, 'PATCH', p)
          .then(() => setSaved('saved'))
          .catch((e) => {
            setErr(e.message);
            setSaved('');
          }),
      p.data ? 500 : 700,
    );
  };
  const setData = (d: Partial<CmpData>) => c && patch({ data: { ...c.data, ...d } });
  const setGroups = (groups: Group[]) => setData({ groups });

  if (!c) return <p className="mut">{err || 'Loading…'}</p>;
  const groups = c.data.groups,
    dir = c.data.dir ?? 'rev',
    ref = groups.find((g) => g.ref),
    rel = !!c.data.relative && !!ref;
  const del = () =>
    api('/comparisons/' + id, 'DELETE')
      .then(() => {
        trashed('cmp', id, c.name);
        onBack();
      })
      .catch((e) => setErr(e.message));
  const copy = () =>
    api<{ id: number }>('/comparisons', 'POST', {
      name: `${c.name} (copy)`,
      visibility: 'private',
      notes: c.notes,
      data: c.data,
    })
      .then(() => onBack())
      .catch((e) => setErr(e.message));

  const addMembers = (gid: string | null, devs: DeviceRow[]) => {
    const ms: Member[] = devs.map((d) => ({ set: d.set, sample: d.sample, substrate: d.substrate }));
    const inAny = new Set(groups.flatMap((g) => g.members.map(memberKey)));
    if (gid === null) {
      // by name: one group per modification; joins groups of the same name, reference kept
      const { groups: made, odd: o } = autoGroups(devs.filter((d) => !inAny.has(memberKey(d))));
      const next = groups.filter((g) => g.members.length || g.name.trim() !== 'Reference' || !made.some((m) => m.ref));
      for (const m of made) {
        const same = next.find((g) => g.name.trim().toLowerCase() === m.name.trim().toLowerCase());
        if (same) same.members = [...same.members, ...m.members];
        else next.push({ ...m, ref: m.ref && !next.some((g) => g.ref) });
      }
      setGroups(next.map((g) => ({ ...g, members: [...g.members] })));
      setOdd(o);
    } else
      setGroups(
        groups.map((g) =>
          g.id === gid ? { ...g, members: [...g.members, ...ms.filter((m) => !inAny.has(memberKey(m)))] } : g,
        ),
      );
    setPick(null);
  };

  return (
    <>
      <div className="lib-bar cx-head">
        <button className="link" onClick={onBack}>
          ‹ Comparisons
        </button>
        <input
          className="title-input"
          aria-label="Name"
          ref={(el) => {
            // a new comparison opens with its name selected, ready to type over
            if (el && c.editable && c.name === 'New comparison' && !named.current) {
              named.current = true;
              el.focus();
              el.select();
            }
          }}
          value={c.name}
          readOnly={!c.editable}
          onChange={(e) => patch({ name: e.target.value || 'Comparison' })}
        />
        <span className="mut small cx-saved" aria-live="polite">
          {saved === 'saving' ? 'Saving…' : saved === 'saved' ? 'Saved' : ''}
        </span>
        {c.editable ? (
          <Seg
            small
            value={c.visibility}
            on={(v) => patch({ visibility: v })}
            opts={[
              ['private', 'Private'],
              ['shared', 'Shared'],
            ]}
          />
        ) : (
          <span className="mut small">By {c.owner} · read only</span>
        )}
        <CopyLink view="cmp" id={id} what="this comparison" />
        {!c.editable ? (
          <button className="btn secondary small-btn" onClick={copy}>
            Make a copy
          </button>
        ) : (
          <MoreMenu
            items={[
              ['Make a copy', copy],
              ['Move to the trash', del, true],
            ]}
          />
        )}
      </div>
      {err && <p className="err">{err}</p>}
      <div className="cx-layout">
        <GroupRail
          groups={groups}
          sets={sets}
          editable={c.editable}
          onChange={setGroups}
          onAdd={(gid) => setPick(gid)}
        />
        <Results
          c={c}
          groups={groups}
          sets={sets}
          dir={dir}
          rel={rel}
          refGroup={ref}
          missing={missing}
          odd={odd}
          onDismissOdd={() => setOdd([])}
          setDir={(d) => setData({ dir: d })}
          setRel={(r) => setData({ relative: r })}
          avg={c.data.stat ?? 'median'}
          setAvg={(v) => setData({ stat: v })}
          setMetrics={(m) => setData({ metrics: m })}
        />
      </div>
      {pick !== null && (
        <DevicePicker
          groups={groups}
          target={pick}
          onClose={() => setPick(null)}
          onAdd={(gid, devs) => addMembers(gid, devs)}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------ groups
function GroupRail({
  groups,
  sets,
  editable,
  onChange,
  onAdd,
}: {
  groups: Group[];
  sets: Record<number, IvSetFull>;
  editable: boolean;
  onChange: (g: Group[]) => void;
  onAdd: (gid: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const { drag, handle, rowRef } = useReorder(groups, onChange);
  const up = (id: string, p: Partial<Group>) => onChange(groups.map((g) => (g.id === id ? { ...g, ...p } : g)));
  const mods = (g: Group) => {
    const c = new Map<string, number>();
    for (const m of g.members) {
      const k = splitName(m.sample).mod.toLowerCase();
      c.set(k, (c.get(k) ?? 0) + 1);
    }
    return c;
  };
  return (
    <aside className="cx-rail" aria-label="Groups">
      <div className="cx-rail-head">
        <h3>Groups</h3>
        {editable && (
          <button className="btn secondary small-btn" onClick={() => onAdd('')}>
            Add devices
          </button>
        )}
      </div>
      {groups.length === 0 && <p className="mut small">No groups yet.</p>}
      <ol className="cx-groups">
        {groups.map((g, i) => {
          const mc = mods(g),
            main = [...mc.entries()].sort((a, b) => b[1] - a[1])[0]?.[0],
            strays = mc.size > 1 ? g.members.filter((m) => splitName(m.sample).mod.toLowerCase() !== main) : [];
          return (
            <li
              key={g.id}
              ref={rowRef(i)}
              className={'cx-group' + (g.ref ? ' ref' : '') + (drag === i ? ' dragging' : '')}
              style={{ '--eq': seriesColor(i) } as any}
            >
              <div className="cx-group-row">
                {editable && groups.length > 1 ? (
                  <span {...handle(i)} title="Drag to reorder" aria-label={`Reorder ${g.name}`}>
                    <Grip />
                  </span>
                ) : (
                  <span className="cx-grip-space" />
                )}
                <input
                  className="cx-gname"
                  aria-label={`Name of group ${i + 1}`}
                  value={g.name}
                  readOnly={!editable}
                  placeholder="Group name"
                  onChange={(e) => up(g.id, { name: e.target.value })}
                />
                <button
                  className={'cx-ref' + (g.ref ? ' on' : '')}
                  disabled={!editable}
                  aria-pressed={!!g.ref}
                  title="The reference: relative values and “what changed” are against this group"
                  onClick={() => onChange(groups.map((x) => ({ ...x, ref: x.id === g.id ? !g.ref : false })))}
                >
                  {g.ref ? 'Reference' : 'Set as reference'}
                </button>
              </div>
              {/* the colour bar as wide as the name (a hidden copy of the name sets its width) */}
              <span className="cx-gbar" aria-hidden>
                <span>{g.name || 'Unnamed group'}</span>
                <i className="cbar" />
              </span>
              <div className="cx-group-meta">
                <button
                  className="cx-disclose small"
                  aria-expanded={open === g.id}
                  onClick={() => setOpen(open === g.id ? null : g.id)}
                >
                  <span className="cx-chev" aria-hidden>
                    ›
                  </span>
                  {g.members.length} device{g.members.length === 1 ? '' : 's'}
                </button>
                {strays.length > 0 && (
                  <span
                    className="cx-warn small"
                    title="Their names suggest another modification than most of this group"
                  >
                    {strays.length} name{strays.length > 1 ? 's' : ''} differ
                  </span>
                )}
                <div className="grow" />
                {editable && (
                  <>
                    <button className="link small" onClick={() => onAdd(g.id)}>
                      + Add
                    </button>
                    <button
                      className="iconbtn small"
                      title="Remove the group"
                      aria-label={`Remove group ${g.name}`}
                      onClick={() =>
                        (!g.members.length || window.confirm(`Remove the group “${g.name}”?`)) &&
                        onChange(groups.filter((x) => x.id !== g.id))
                      }
                    >
                      ✕
                    </button>
                  </>
                )}
              </div>
              {open === g.id && (
                <ul className="cx-members">
                  {g.members.length === 0 && <li className="mut small">Empty: use + Add to pick devices.</li>}
                  {g.members.map((m) => {
                    const s = sets[m.set],
                      stray = strays.includes(m);
                    return (
                      <li key={memberKey(m)} className={stray ? 'stray' : ''}>
                        <span>
                          <b>{m.sample.replace(/_/g, ' ')}</b> · substrate {m.substrate}
                          <span className="mut"> · {s ? s.name : 'measurement not visible'}</span>
                          {stray && <span className="cx-warn"> · name differs</span>}
                        </span>
                        {editable && (
                          <button
                            className="iconbtn small"
                            aria-label={`Remove ${m.sample} ${m.substrate}`}
                            onClick={() =>
                              up(g.id, { members: g.members.filter((x) => memberKey(x) !== memberKey(m)) })
                            }
                          >
                            ✕
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
      {editable && (
        <button
          className="link"
          onClick={() =>
            onChange([...groups, { id: newId(), name: `Group ${groups.length + 1}`, ref: !groups.length, members: [] }])
          }
        >
          + New group
        </button>
      )}
    </aside>
  );
}

// ------------------------------------------------------------------ picking devices
function DevicePicker({
  groups,
  target,
  onAdd,
  onClose,
}: {
  groups: Group[];
  target: string;
  onAdd: (gid: string | null, d: DeviceRow[]) => void;
  onClose: () => void;
}) {
  const [all, setAll] = useState<DeviceRow[] | null>(null),
    [err, setErr] = useState(''),
    [q, setQ] = useState(''),
    [set, setSet] = useState(''),
    [who, setWho] = useState(''),
    [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [sel, setSel] = useState<Set<string>>(new Set()),
    [gid, setGid] = useState<string>(target || '__name');
  useEffect(() => {
    api<DeviceRow[]>('/comparisons/devices')
      .then(setAll)
      .catch((e) => setErr(e.message));
  }, []);
  const used = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of groups) for (const x of g.members) m.set(memberKey(x), g.name);
    return m;
  }, [groups]);
  const rows = (all ?? []).filter(
    (d) =>
      (!set || String(d.set) === set) &&
      (!who || d.owner === who) &&
      (!from || d.date >= from) &&
      (!to || d.date <= to) &&
      `${d.sample} ${d.substrate} ${d.setName} ${d.link?.label ?? ''} ${d.group}`
        .toLowerCase()
        .includes(q.toLowerCase()),
  );
  const measurements = [...new Map((all ?? []).map((d) => [d.set, d])).values()];
  const people = [...new Set((all ?? []).map((d) => d.owner))].sort();
  const free = rows.filter((d) => !used.has(memberKey(d)));
  const allOn = free.length > 0 && free.every((d) => sel.has(memberKey(d)));
  const toggle = (k: string) => setSel((s) => (s.has(k) ? new Set([...s].filter((x) => x !== k)) : new Set([...s, k])));
  const chosen = (all ?? []).filter((d) => sel.has(memberKey(d)));
  return (
    <Modal onClose={onClose} wide>
      <header className="modal-head">
        <h2>Add devices</h2>
        <div className="grow" />
        <button className="link" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="cx-filters pad-x">
        <input
          type="search"
          className="lib-search"
          placeholder="Sample, batch or measurement"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search devices"
        />
        <Picker
          className="narrow"
          label="Measurement"
          value={set}
          onChange={setSet}
          options={[
            { value: '', label: 'Every measurement' },
            ...measurements.map((m) => ({ value: String(m.set), label: m.setName, hint: m.date })),
          ]}
        />
        <Picker
          className="narrow"
          label="Measured by"
          value={who}
          onChange={setWho}
          options={[{ value: '', label: 'Anyone' }, ...people.map((p) => ({ value: p, label: p }))]}
        />
        <label className="inline small">
          From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="inline small">
          to <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      <div className="modal-body">
        {err && <p className="err">{err}</p>}
        {all === null ? (
          <p className="mut">{err ? '' : 'Loading devices…'}</p>
        ) : rows.length === 0 ? (
          <Empty title="No devices match" text="Change the filters above." />
        ) : (
          <table className="list cx-devs">
            <thead>
              <tr>
                <th>
                  <Check v={allOn} on={(v) => setSel(v ? new Set([...sel, ...free.map(memberKey)]) : new Set())} />
                </th>
                <th>Device</th>
                <th>Batch</th>
                <th>Measurement</th>
                <th className="num">Best PCE</th>
                <th className="num">Pixels</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => {
                const k = memberKey(d),
                  inG = used.get(k);
                return (
                  <tr key={k} className={inG ? 'mut' : ''} onClick={() => !inG && toggle(k)}>
                    <td onClick={(e) => e.stopPropagation()}>
                      {inG ? '' : <Check v={sel.has(k)} on={() => toggle(k)} />}
                    </td>
                    <td>
                      <b>{d.sample.replace(/_/g, ' ')}</b> · substrate {d.substrate}
                      {inG && <span className="small"> · in “{inG}”</span>}
                      {d.off && (
                        <span className="small cx-warn" title="Left out of the plots in its measurement">
                          {' '}
                          · left out there
                        </span>
                      )}
                    </td>
                    <td>{d.link?.label ?? <span className="mut">not linked</span>}</td>
                    <td>
                      {d.setName} <span className="mut small">{d.date}</span>
                    </td>
                    <td className="num">{d.best ? fmt(d.best) + ' %' : '—'}</td>
                    <td className="num">{d.pixels}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <footer className="cx-pick-foot">
        <span className="small">
          {chosen.length} selected{rows.length !== (all ?? []).length ? ` · ${rows.length} shown` : ''}
        </span>
        <div className="grow" />
        <label className="inline small">
          Put them in
          <Picker
            className="narrow"
            label="Group"
            value={gid}
            onChange={setGid}
            options={[
              { value: '__name', label: 'groups by name (batch_mod)' },
              ...groups.map((g) => ({ value: g.id, label: g.name || 'Unnamed group' })),
            ]}
          />
        </label>
        <button className="btn" disabled={!chosen.length} onClick={() => onAdd(gid === '__name' ? null : gid, chosen)}>
          Add {chosen.length || ''} device{chosen.length === 1 ? '' : 's'}
        </button>
      </footer>
    </Modal>
  );
}

// ------------------------------------------------------------------ results
/** The recipe source of a device: its batch (frozen snapshot) or its stack (recipes as they are now). */
const srcKey = (l: { kind: string; id: number; variant?: string } | null | undefined) =>
  l?.kind === 'batch' ? `b${l.id}${l.variant ? ':' + l.variant : ''}` : l?.kind === 'stack' ? `s${l.id}` : null;

function useBatches(groups: Group[], sets: Record<number, IvSetFull>) {
  const keys = [
    ...new Set(
      groups.flatMap((g) => g.members.map((m) => srcKey(sets[m.set]?.links[m.sample])).filter((x): x is string => !!x)),
    ),
  ].sort();
  const [b, setB] = useState<Record<string, Batch | null>>({});
  useEffect(() => {
    const need = keys.filter((x) => !(x in b));
    if (!need.length) return;
    Promise.all(
      need.map((x) => {
        // a batch variant: the batch's snapshot with the variant applied
        const [id, variant] = x.slice(1).split(':');
        return api<Batch>(x[0] === 'b' ? '/batches/' + id : `/stacks/${id}/snapshot`)
          .then((b) =>
            variant && b.variants
              ? {
                  ...b,
                  snapshot: applyVariant(
                    b.snapshot,
                    b.variants.list.find((v) => v.id === variant),
                  ),
                }
              : b,
          )
          .catch(() => null);
      }),
    ).then((got) => setB((o) => ({ ...o, ...Object.fromEntries(need.map((x, i) => [x, got[i]])) })));
  }, [keys.join(',')]);
  return b;
}

/** The recipe values of a group's batches or stacks; a value that differs between them is shown as varying. */
function groupFacts(g: Group, sets: Record<number, IvSetFull>, batches: Record<string, Batch | null>) {
  const ids = [
    ...new Set(g.members.map((m) => srcKey(sets[m.set]?.links[m.sample])).filter((x): x is string => !!x)),
  ].sort();
  const fs = ids
    .map((x) => batches[x])
    .filter((x): x is Batch => !!x)
    .map(batchFacts);
  if (!fs.length) return { ids, facts: null as Record<string, string> | null };
  const facts: Record<string, string> = {};
  for (const k of new Set(fs.flatMap((f) => Object.keys(f)))) {
    const v = new Set(fs.map((f) => f[k] ?? '—'));
    facts[k] = v.size === 1 ? [...v][0] : 'varies';
  }
  return { ids, facts };
}

function Results({
  c,
  groups,
  sets,
  dir,
  rel,
  refGroup,
  missing,
  odd,
  onDismissOdd,
  setDir,
  setRel,
  avg,
  setAvg,
  setMetrics,
}: {
  c: Comparison;
  groups: Group[];
  sets: Record<number, IvSetFull>;
  dir: Dir | 'both';
  rel: boolean;
  refGroup?: Group;
  missing: number[];
  odd: { dev: DeviceRow; why: string }[];
  onDismissOdd: () => void;
  setDir: (d: Dir | 'both') => void;
  setRel: (r: boolean) => void;
  avg: CmpStat;
  setAvg: (v: CmpStat) => void;
  setMetrics: (m: MetricKey[]) => void;
}) {
  const [dens, setDens] = useState(false),
    [outl, setOutl] = useOutliers(),
    [logo, setLogo] = useLogoChoice(),
    fs = useFigureSettings(),
    hasLogo = !!fs.watermark;
  const figs = useRef<Partial<Record<MetricKey, SVGSVGElement | null>>>({}),
    jvRef = useRef<SVGSVGElement>(null),
    jvOne = useRef<Record<string, SVGSVGElement | null>>({}),
    slide = useSlide(),
    vt = useSlide(),
    [figErr, setFigErr] = useState('');
  const batches = useBatches(groups, sets);
  // which parameters are plotted (saved with the comparison, so everyone sees the same plots); METRICS order
  const show = METRICS.map((m) => m.key).filter((k) => (c.data.metrics ?? ALL_KEYS).includes(k));
  const toggle = (k: MetricKey) => {
    const n = show.includes(k) ? show.filter((x) => x !== k) : [...show, k];
    if (n.length) setMetrics(METRICS.map((m) => m.key).filter((x) => n.includes(x)));
  };
  const all = useMemo(() => cmpRows(groups, sets), [groups, sets]);
  const anyRev = all.some((r) => r.dir === 'rev');
  const d: Dir | 'both' = anyRev ? dir : 'fwd';
  const dirs: Dir[] = d === 'both' ? ['rev', 'fwd'] : [d];
  const abs = all.filter((r) => dirs.includes(r.dir));
  const { rows, missing: noRef } = useMemo(
    () => (rel ? relative(abs, refGroup?.id, ALL_KEYS) : { rows: abs, missing: 0 }),
    [abs, rel, refGroup?.id],
  );
  const loading = groups.some((g) => g.members.some((m) => !sets[m.set] && !missing.includes(m.set)));
  const meta = (k: MetricKey) => METRICS.find((m) => m.key === k)!;
  const unit = (k: MetricKey) => (rel ? '× reference' : meta(k).unit);
  const digits = (k: MetricKey) => (rel ? 3 : meta(k).digits);
  const panel = (k: MetricKey) => ({
    key: k,
    title: rel ? <>{meta(k).label} relative to the reference</> : TITLES[k],
    unit: unit(k),
    digits: digits(k),
    groups: groups
      .map((g, gi) => ({ g, gi }))
      .filter(({ g }) => rows.some((r) => r.gid === g.id))
      .map(({ g, gi }): BoxGroup => ({
        label: g.name || 'Unnamed group',
        series: dirs.map((dd) => {
          const rs = rows.filter((r) => r.gid === g.id && r.dir === dd && hasValue(r, k)),
            best = rs.reduce<CRow | null>((b, r) => (!b || r.m.pce > b.m.pce ? r : b), null);
          return {
            label: dirs.length > 1 ? DIR_NAME[dd] : '',
            color: gColor(gi),
            light: dd === 'fwd' && dirs.length > 1,
            stats: summarize(rs, k),
            points: rs.map((r) => ({
              v: r.m[k] as number,
              best: r === best,
              tip: `${r.sample.replace(/_/g, ' ')} · substrate ${r.substrate} · pixel ${r.pixel} · ${r.set}`,
            })),
          };
        }),
      })),
  });
  const panels = show.map(panel);
  // J–V: the best pixel of each group (absolute values), in the group's colour
  const jvItems: CmpItem[] = groups.flatMap((g, gi) => {
    const rs = abs.filter((r) => r.gid === g.id),
      b = rs.reduce<CRow | null>((x, r) => (!x || r.m.pce > x.m.pce ? r : x), null);
    if (!b) return [];
    const s = sets[b.setId],
      cs = s.curves.filter((x) => x.sample === b.sample && x.substrate === b.substrate && x.pixel === b.pixel);
    return [
      {
        key: g.id,
        label: g.name || 'Unnamed group',
        curves: bestScan(cs).curves,
        link: s.links[b.sample] ?? null,
        color: gColor(gi),
      },
    ];
  });
  // table
  const stat = (g: Group, k: MetricKey) =>
    summarize(
      rows.filter((r) => r.gid === g.id && hasValue(r, k)),
      k,
    );
  const refStat = refGroup ? stat(refGroup, 'pce') : null;
  const table = groups.map((g, gi) => {
    const rs = rows.filter((r) => r.gid === g.id);
    return {
      g,
      gi,
      devices: new Set(rs.map((r) => r.dev)).size,
      listed: g.members.length,
      pixels: rs.length,
      // in relative mode a group whose measurements hold no reference device has nothing to show
      noRef: rel && !rs.length && abs.some((r) => r.gid === g.id),
      s: Object.fromEntries(ALL_KEYS.map((k) => [k, stat(g, k)])) as Record<MetricKey, ReturnType<typeof stat>>,
      best: Math.max(0, ...abs.filter((r) => r.gid === g.id).map((r) => r.m.pce)),
    };
  });
  // 0.52.1: the tables show the median or the mean (chosen per comparison), each with ± SD; the PCE relative to the
  // reference follows the same choice
  const delta = (t: (typeof table)[number]) =>
    !refGroup || t.g.id === refGroup.id || !t.s.pce || !refStat
      ? null
      : rel
        ? (t.s.pce[avg] - 1) * 100
        : ((t.s.pce[avg] - refStat[avg]) / refStat[avg]) * 100;
  /** one parameter of a group as the tables show it: the value, and ± SD when more than one pixel counts */
  const cell = (t: (typeof table)[number], k: MetricKey) =>
    t.s[k]
      ? { v: fmt(t.s[k]![avg], digits(k)), sd: t.s[k]!.n > 1 ? `± ${fmt(t.s[k]!.sd, digits(k))}` : '' }
      : { v: '—', sd: '' };
  const statLine = `${STAT_NAME[avg]} ± SD of the counted pixels`;
  const pct = (dl: number) => `${dl >= 0 ? '+' : '−'}${Math.abs(dl).toFixed(1)} %`;
  // what changed
  const refF = refGroup ? groupFacts(refGroup, sets, batches) : null;
  const changes = groups
    .filter((g) => refGroup && g.id !== refGroup.id && g.members.length)
    .map((g) => {
      const f = groupFacts(g, sets, batches),
        modR = [...new Set(refGroup!.members.map((m) => splitName(m.sample).mod))],
        modG = [...new Set(g.members.map((m) => splitName(m.sample).mod))];
      const same = !!refF && f.ids.length > 0 && f.ids.join() === refF.ids.join();
      return {
        g,
        same,
        noBatch: !f.facts || !refF?.facts,
        diff: f.facts && refF?.facts && !same ? diffFacts(refF.facts, f.facts) : [],
        names: modR.join(', ') !== modG.join(', ') ? [modR.join(', '), modG.join(', ')] : null,
      };
    });

  const nDev = new Set(rows.map((r) => r.dev)).size;
  const sub = `${new Set(rows.map((r) => r.gid)).size} groups · ${nDev} device${nDev === 1 ? '' : 's'} · ${DIR_NAME[d].toLowerCase()} scans${rel ? ` · relative to ${refGroup!.name}` : ''} · ${avg} ± SD`;
  const fileBase = safe(c.name);
  // the logo in the same place on every box plot, when one place is free on all of them
  const boxSpot = commonLogoSpot(panels, hasLogo && logo ? fs : undefined, { showDensity: dens, outliers: outl });
  // slide: box plots and J–V side by side, the table of parameters across the bottom
  const tRows = table.filter((t) => t.s.pce).slice(0, 6),
    tfs = tRows.length <= 4 ? 26 : 22,
    // the last column, PCE relative to the reference, needs about 160 px
    mEnd = refGroup ? 1660 : 1830,
    mw = (mEnd - 700) / Math.max(show.length, 1),
    // 0.52.1: ± SD after each value, smaller and grey as on the screen; when one does not fit its column, every SD
    // goes on a second line under its value (the rows get taller and the figures a little smaller)
    twoLine = tRows.some((t) =>
      show.some((k) => {
        const x = cell(t, k);
        return textW(x.v, tfs, k === 'pce' ? 700 : 400) + (x.sd ? 6 + textW(x.sd, tfs - 6) : 0) > mw - 18;
      }),
    ),
    rh = twoLine ? Math.round(tfs * 2.3) : tRows.length <= 4 ? 46 : 34,
    // the table sits at the bottom of the slide; the figures take the height above it, as large as the width allows
    tTop = 1040 - 36 - rh * tRows.length,
    hasJv = jvItems.length > 0,
    fh = tTop - 40 - 190,
    // 0.51.2: the box plots first, so each panel is a little wider than tall (wider with more groups: two boxes per group); the
    // J–V figure, at least 680 px wide, takes the rest. They were squashed when the J–V figure took its full 900 px first
    nP = panels.length,
    pCols = nP <= 2 ? Math.max(nP, 1) : nP <= 4 ? 2 : 3,
    pRows = Math.ceil(nP / pCols) || 1,
    aspect = Math.min(1.6, Math.max(1, 0.6 + 0.15 * new Set(rows.map((r) => r.gid)).size)),
    bw = Math.min(1740 - (hasJv ? 740 : 0), (fh * pCols * aspect) / pRows),
    bh = Math.min(fh, (bw * pRows) / (pCols * aspect)),
    jw = hasJv ? Math.min(1740 - 60 - bw, (760 / 520) * fh, 900) : 0,
    jh = hasJv ? (520 / 760) * jw : 0,
    // [label, unit, x of the right edge]; the first column (group) starts at the left margin
    cols: [string, string, number][] = [
      ['Devices', '', 600],
      ['Pixels', '', 700],
      ...show.map((k, i): [string, string, number] => [meta(k).label, unit(k), 700 + (i + 1) * mw]),
    ];
  const slideEl = (
    <SlideFrame svgRef={slide.ref} title={c.name} sub={sub} compact logoTop>
      <svg x={90} y={190} width={bw} height={bh} viewBox={`0 0 ${BFW} ${(BFW * bh) / bw}`}>
        <BoxFigure panels={panels} outliers={outl} height={(BFW * bh) / bw} />
      </svg>
      {hasJv && (
        <svg x={1830 - jw} y={190 + (fh - jh) / 2} width={jw} height={jh} viewBox="0 0 760 520">
          <CompareFigure items={jvItems} dir={d} logo={false} />
        </svg>
      )}
      {/* the table of parameters, one row per group (a picture of its own in the PowerPoint export) */}
      <g fontSize={tfs} fill="#15171a" data-part="Table">
        <text x={90} y={tTop} fill="#5f6570" fontSize={tfs - 4}>
          Group
        </text>
        {cols.map(([h, u, x]) => (
          <g key={h} textAnchor="end">
            <text x={x} y={tTop} fill="#5f6570" fontSize={tfs - 4}>
              {h}
            </text>
            {u && (
              <text x={x} y={tTop + 24} fill="#8a8f98" fontSize={tfs - 8}>
                {u}
              </text>
            )}
          </g>
        ))}
        {/* on two lines like the other headers with a unit: on one line it ran over the last parameters' headers (0.51.2) */}
        {refGroup && (
          <g textAnchor="end">
            <text x={1830} y={tTop} fill="#5f6570" fontSize={tfs - 4}>
              PCE relative
            </text>
            <text x={1830} y={tTop + 24} fill="#8a8f98" fontSize={tfs - 8}>
              to the reference
            </text>
          </g>
        )}
        <line x1={90} x2={1830} y1={tTop + 36} y2={tTop + 36} stroke="#c7cad1" strokeWidth={1.5} />
        {tRows.map((t, i) => {
          // with the SD on a second line the value sits higher in the row, the SD under it
          const y = tTop + 36 + (twoLine ? rh * i + tfs * 1.1 : rh * (i + 0.8)),
            dl = delta(t);
          const cells = [
            { v: String(t.devices), sd: '' },
            { v: String(t.pixels), sd: '' },
            ...show.map((k) => cell(t, k)),
          ];
          return (
            <g key={t.g.id}>
              {i > 0 && (
                <line
                  x1={90}
                  x2={1830}
                  y1={tTop + 36 + rh * i}
                  y2={tTop + 36 + rh * i}
                  stroke="#eceef1"
                  strokeWidth={1}
                />
              )}
              <rect x={90} y={y - tfs * 0.78} width={12} height={tfs * 0.95} rx={3} fill={gColor(t.gi)} />
              <text x={114} y={y} fontWeight={t.g.ref ? 600 : 400}>
                {(t.g.name || 'Unnamed group').slice(0, 26)}
                {t.g.ref ? ' (ref.)' : ''}
              </text>
              {cells.map((x, j) => (
                <g key={j} textAnchor="end">
                  <text x={cols[j][2]} y={y} fontWeight={show[j - 2] === 'pce' ? 700 : 400}>
                    {x.v}
                    {x.sd && !twoLine && (
                      <tspan dx={6} fontSize={tfs - 6} fontWeight={400} fill="#8a8f98">
                        {x.sd}
                      </tspan>
                    )}
                  </text>
                  {x.sd && twoLine && (
                    <text x={cols[j][2]} y={y + tfs * 0.95} fontSize={tfs - 6} fill="#8a8f98">
                      {x.sd}
                    </text>
                  )}
                </g>
              ))}
              {refGroup && dl !== null && (
                <text x={1830} y={y} textAnchor="end" fill={dl >= 0 ? '#1d7a34' : '#d70015'} fontWeight={600}>
                  {pct(dl)}
                </text>
              )}
            </g>
          );
        })}
      </g>
    </SlideFrame>
  );
  // 0.52.1: the table turned on its side (Richard's sketch): a column per group, the reference first, a row per
  // parameter; as an image (PNG, SVG) and as an Excel sheet with the same text
  const vGroups = [...table.filter((t) => t.g.ref), ...table.filter((t) => !t.g.ref)].filter(
    (t) => t.s.pce && !t.noRef,
  );
  type VCell = { v: string; sd: string; bold?: boolean; color?: string };
  const vRows: { label: string; unit: string; cells: VCell[]; rule?: boolean; sub?: string }[] = [
    { label: 'Devices', unit: '', cells: vGroups.map((t) => ({ v: String(t.devices), sd: '' })), rule: true },
    { label: 'Pixels', unit: '', cells: vGroups.map((t) => ({ v: String(t.pixels), sd: '' })), rule: true },
    ...show.map((k) => ({
      label: meta(k).label,
      unit: unit(k),
      cells: vGroups.map((t) => ({ ...cell(t, k), bold: k === 'pce' })),
    })),
    ...(refGroup
      ? [
          {
            // on two lines, as on the slide: on one it made the label column far wider than the others need
            label: 'PCE relative',
            sub: 'to the reference',
            unit: '',
            cells: vGroups.map((t): VCell => {
              const dl = delta(t);
              return dl === null
                ? { v: '', sd: '' }
                : { v: pct(dl), sd: '', bold: true, color: dl >= 0 ? '#1d7a34' : '#d70015' };
            }),
          },
        ]
      : []),
  ];
  const vName = (t: (typeof table)[number]) => (t.g.name || 'Unnamed group').slice(0, 30) + (t.g.ref ? ' (ref.)' : '');
  const vCaption = `${statLine} · ${DIR_NAME[d].toLowerCase()} scans${rel ? ` · each divided by the reference median of its own measurement` : ''}`;
  const vtEl = (() => {
    const fz = 22,
      sz = 17,
      pad = 36,
      rh = 50,
      hh = 64,
      labelW =
        Math.max(
          ...vRows.map((r) =>
            Math.max(textW(r.label, fz) + (r.unit ? 8 + textW(`(${r.unit})`, sz) : 0), r.sub ? textW(r.sub, sz) : 0),
          ),
        ) + 28,
      colW = vGroups.map(
        (t, i) =>
          Math.max(
            130,
            textW(vName(t), fz, 600),
            ...vRows.map((r) => {
              const x = r.cells[i];
              return textW(x.v, fz, x.bold ? 700 : 400) + (x.sd ? 6 + textW(x.sd, sz) : 0);
            }),
          ) + 36,
      ),
      x0 = pad + labelW,
      right = colW.map((_, i) => x0 + colW.slice(0, i + 1).reduce((a, b) => a + b, 0) - 14),
      W = Math.max(x0 + colW.reduce((a, b) => a + b, 0) + pad, pad * 2 + textW(vCaption, 15) + 4),
      bodyTop = pad + hh,
      // each row's top; a row with a second line under its label is taller
      tops = vRows.map((_, i) => bodyTop + vRows.slice(0, i).reduce((a, r) => a + rh + (r.sub ? 20 : 0), 0)),
      bottom = tops[vRows.length - 1] + rh + (vRows[vRows.length - 1].sub ? 20 : 0),
      H = bottom + 22 + 15 + pad;
    return (
      <svg
        ref={vt.ref}
        viewBox={`0 0 ${Math.ceil(W)} ${Math.ceil(H)}`}
        width={Math.ceil(W)}
        height={Math.ceil(H)}
        xmlns="http://www.w3.org/2000/svg"
        fontFamily={SF}
      >
        <rect width={Math.ceil(W)} height={Math.ceil(H)} fill="#fff" />
        <line x1={pad} x2={W - pad} y1={pad} y2={pad} stroke="#15171a" strokeWidth={2} />
        <text x={pad} y={pad + 38} fontSize={fz - 3} fill="#5f6570">
          Group
        </text>
        {/* each group's name over its column, its colour as a bar under the name */}
        {vGroups.map((t, i) => {
          const w = textW(vName(t), fz, 600);
          return (
            <g key={t.g.id}>
              <text x={right[i]} y={pad + 38} fontSize={fz} fontWeight={600} fill="#15171a" textAnchor="end">
                {vName(t)}
              </text>
              <rect x={right[i] - w} y={pad + 47} width={w} height={4} fill={gColor(t.gi)} />
            </g>
          );
        })}
        <line x1={pad} x2={W - pad} y1={bodyTop} y2={bodyTop} stroke="#15171a" strokeWidth={1.5} />
        <line x1={x0 - 4} x2={x0 - 4} y1={pad} y2={bottom} stroke="#c7cad1" strokeWidth={1} />
        {vRows.map((r, ri) => {
          const y = tops[ri] + rh * 0.64;
          return (
            <g key={r.label}>
              <text x={pad} y={y} fontSize={fz} fill="#15171a">
                {r.label}
                {r.unit && (
                  <tspan dx={8} fontSize={sz} fill="#8a8f98">
                    ({r.unit})
                  </tspan>
                )}
              </text>
              {r.sub && (
                <text x={pad} y={y + 24} fontSize={sz} fill="#8a8f98">
                  {r.sub}
                </text>
              )}
              {r.cells.map((x, i) => (
                <text
                  key={i}
                  x={right[i]}
                  y={y}
                  fontSize={fz}
                  textAnchor="end"
                  fontWeight={x.bold ? 700 : 400}
                  fill={x.color ?? '#15171a'}
                >
                  {x.v}
                  {x.sd && (
                    <tspan dx={6} fontSize={sz} fontWeight={400} fill="#8a8f98">
                      {x.sd}
                    </tspan>
                  )}
                </text>
              ))}
              {r.rule && <line x1={pad} x2={W - pad} y1={tops[ri] + rh} y2={tops[ri] + rh} stroke="#c7cad1" />}
            </g>
          );
        })}
        <line x1={pad} x2={W - pad} y1={bottom} y2={bottom} stroke="#15171a" strokeWidth={2} />
        <text x={pad} y={bottom + 30} fontSize={15} fill="#5f6570">
          {vCaption}
        </text>
      </svg>
    );
  })();
  const vExcel = () =>
    downloadBytes(
      `${fileBase}-table.xlsx`,
      xlsx([
        {
          name: 'Table',
          rows: [
            ['', ...vGroups.map(vName)],
            ...vRows.map((r) => [
              r.unit ? `${r.label} (${r.unit})` : r.sub ? `${r.label} ${r.sub}` : r.label,
              ...r.cells.map((x) =>
                r.label === 'Devices' || r.label === 'Pixels' ? Number(x.v) : x.sd ? `${x.v} ${x.sd}` : x.v,
              ),
            ]),
            [],
            [vCaption],
          ],
          widths: [30, ...vGroups.map(() => 22)],
        },
      ]),
    );
  const excel = () => {
    const sheets: Sheet[] = [
      {
        name: 'Groups',
        rows: [
          [
            'Group',
            'Reference',
            'Devices',
            'Pixels',
            ...ALL_KEYS.flatMap((k) => [`${k} median`, `${k} mean`, `${k} SD`]),
            'Best PCE (%)',
            'PCE median relative to the reference (%)',
          ],
          ...table.map((t) => [
            t.g.name,
            t.g.ref ? 'yes' : '',
            t.devices,
            t.pixels,
            ...ALL_KEYS.flatMap((k) => [t.s[k]?.median ?? null, t.s[k]?.mean ?? null, t.s[k]?.sd ?? null]),
            t.best || null,
            delta(t),
          ]),
          [],
          [`${DIR_NAME[d]} scans${rel ? `, values relative to ${refGroup!.name} (same measurement)` : ''}`],
        ],
        widths: [24, 10, 8, 8],
      },
      {
        name: 'Pixels',
        rows: [
          ['Group', 'Measurement', 'Date', 'Sample', 'Substrate', 'Pixel', 'Scan', 'Direction', ...ALL_KEYS],
          ...rows.map((r) => [
            r.group,
            r.set,
            r.date,
            r.sample,
            r.substrate,
            r.pixel,
            r.scan,
            r.dir === 'rev' ? 'backward' : 'forward',
            ...ALL_KEYS.map((k) => (Number.isFinite(r.m[k] as number) ? (r.m[k] as number) : null)),
          ]),
        ],
        widths: [20, 24, 11, 24, 9, 6, 6, 10],
      },
      {
        name: 'What changed',
        rows: [
          ['Group', 'What', `Reference${refGroup ? ` (${refGroup.name})` : ''}`, 'This group'],
          ...changes.flatMap((x) => [
            ...(x.names ? [[x.g.name, 'Sample names', x.names[0], x.names[1]]] : []),
            ...x.diff.map(([a, r, v]) => [x.g.name, a, r, v]),
          ]),
        ],
        widths: [20, 40, 30, 30],
      },
    ];
    downloadBytes(`${fileBase}.xlsx`, xlsx(sheets));
  };
  const save = (svg: SVGSVGElement | null | undefined, name: string, as: 'png' | 'svg') =>
    svg ? exportSvg(svg, name, as).catch((e) => setFigErr(e.message)) : Promise.resolve();
  // several files one after the other (browsers drop downloads started in the same instant)
  const each = async (list: [SVGSVGElement | null | undefined, string][], as: 'png' | 'svg') => {
    for (const [svg, name] of list) {
      await save(svg, name, as);
      await new Promise((r) => setTimeout(r, 350));
    }
  };
  const boxSvgs = () => show.map((k) => figs.current[k]).filter((x): x is SVGSVGElement => !!x);

  const nothing = !groups.some((g) => g.members.length);
  return (
    <section className="cx-results" aria-label="Results">
      <div className="cx-toolbar">
        {anyRev && (
          <Seg
            small
            value={d}
            on={setDir}
            opts={[
              ['rev', 'Backward'],
              ['fwd', 'Forward'],
              ['both', 'Both'],
            ]}
          />
        )}
        <Seg
          small
          value={rel ? 'rel' : 'abs'}
          on={(v) => setRel(v === 'rel')}
          opts={[
            ['abs', 'Absolute'],
            ['rel', 'Relative to reference'],
          ]}
        />
        <div className="grow" />
        <ExportMenu
          primary
          disabled={!rows.length}
          sections={[
            [
              'Slide (16:9)',
              [
                [
                  'Box plots, J–V and table',
                  [
                    ...pngSvg((as) => slide.make(slideEl, `${fileBase}-slide`, as)),
                    // 0.61.2: the slide's figures and table as pictures in a PowerPoint file
                    ['PowerPoint', () => slide.make(slideEl, `${fileBase}-slide`, 'pptx')],
                  ],
                ],
              ],
            ],
            [
              'Box plots',
              [
                [
                  'All in one image',
                  pngSvg(
                    (as) => void save(boxSvgs().length ? combinePanels(boxSvgs()) : null, `${fileBase}-boxplots`, as),
                  ),
                ],
                [
                  `Each plot (${show.length} files)`,
                  pngSvg((as) =>
                    each(
                      show.map((k) => [figs.current[k], `${fileBase}-${k}`]),
                      as,
                    ),
                  ),
                ],
              ],
            ],
            [
              'J–V curves',
              [
                ['All curves in one plot', pngSvg((as) => void save(jvRef.current, `${fileBase}-jv`, as))],
                [
                  `Each group (${jvItems.length} files)`,
                  pngSvg((as) =>
                    each(
                      jvItems.map((it) => [jvOne.current[it.key], `${fileBase}-jv-${safe(it.label)}`]),
                      as,
                    ),
                  ),
                ],
              ],
            ],
            [
              'Table',
              [['Groups as columns', [...pngSvg((as) => vt.make(vtEl, `${fileBase}-table`, as)), ['Excel', vExcel]]]],
            ],
            ['Spreadsheet', [['Groups, every pixel, what changed', [['Excel', excel]]]]],
            [
              'Data package',
              [['For a data repository, with its measurements', [['ZIP', () => openDataPackage({ cmp: [c.id] })]]]],
            ],
          ]}
        />
      </div>
      {!refGroup && c.data.relative && (
        <p className="cx-note small">Set one group as the reference to see values relative to it.</p>
      )}
      {rel && noRef > 0 && (
        <p className="cx-note small">
          {noRef} pixel curve{noRef > 1 ? 's are' : ' is'} left out: their measurements have no device of the reference
          group, so there is nothing to divide by.
        </p>
      )}
      {missing.length > 0 && (
        <p className="cx-note small">
          {missing.length} measurement{missing.length > 1 ? 's are' : ' is'} not visible to you (private or deleted);
          their devices are left out.
        </p>
      )}
      {odd.length > 0 && (
        <div className="cx-note small">
          <b>Check these names</b> (grouped by the part after the first underscore):
          <ul>
            {odd.slice(0, 8).map((o) => (
              <li key={memberKey(o.dev)}>
                {o.dev.sample} · substrate {o.dev.substrate} ({o.dev.setName}): {o.why}
              </li>
            ))}
            {odd.length > 8 && <li>and {odd.length - 8} more</li>}
          </ul>
          <button className="link small" onClick={onDismissOdd}>
            Done
          </button>
        </div>
      )}
      {figErr && <p className="err small">{figErr}</p>}
      {nothing ? (
        <Empty
          title="Pick the devices to compare"
          text="Use Add devices to choose devices from any measurement. Group them by name (batch_mod: one group per modification) or put them in a group yourself, then set the reference."
        />
      ) : loading && !rows.length ? (
        <p className="mut">Loading measurements…</p>
      ) : !rows.length ? (
        <p className="mut">
          No counted pixels in these devices{rel ? ' with a reference in the same measurement' : ''}.
        </p>
      ) : (
        <>
          <section className="cx-card" aria-labelledby="cx-box">
            <header className="cx-card-head">
              <h3 id="cx-box">Box plots</h3>
              <div className="chips" role="group" aria-label="Parameters to plot">
                {METRICS.map((m) => (
                  <button
                    key={m.key}
                    className={'chip' + (show.includes(m.key) ? ' on' : '')}
                    aria-pressed={show.includes(m.key)}
                    onClick={() => toggle(m.key)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <div className="grow" />
              <div className="cx-figopts">
                <label className="inline small">
                  <Check v={dens} on={setDens} /> Density curve
                </label>
                <OutlierToggle v={outl} on={setOutl} />
                {hasLogo && (
                  <label className="inline small">
                    <Check v={logo} on={setLogo} /> Lab logo
                  </label>
                )}
              </div>
            </header>
            <div className="plot-grid cx-plots">
              {panels.map((p) => (
                <figure key={p.key} className="plot-card">
                  <div className="fig-wrap">
                    <BoxPanel
                      svgRef={(el) => {
                        figs.current[p.key] = el;
                      }}
                      showDensity={dens}
                      outliers={outl}
                      log={p.key === 'rsh'}
                      logo={hasLogo && logo ? fs : undefined}
                      panel={p}
                      spot={boxSpot}
                    />
                  </div>
                  <figcaption className="inline">
                    <div className="grow" />
                    <button
                      className="link small"
                      onClick={() => save(figs.current[p.key], `${fileBase}-${p.key}`, 'png')}
                    >
                      PNG
                    </button>
                    <button
                      className="link small"
                      onClick={() => save(figs.current[p.key], `${fileBase}-${p.key}`, 'svg')}
                    >
                      SVG
                    </button>
                  </figcaption>
                </figure>
              ))}
            </div>
            <p className="mut small cx-caption">
              Dots: pixels (gold ring = best of the group) ·{' '}
              {outl
                ? 'triangles: outliers (beyond 1.5 × IQR)'
                : 'arrow with a number: outliers beyond the axis (still counted)'}
              {dirs.length > 1 ? ' · forward lighter' : ''}
              {show.includes('rsh') ? ' · Rsh on a log axis' : ''}
            </p>
          </section>

          <section className="cx-card cx-table" aria-labelledby="cx-tab">
            <header className="cx-card-head">
              <h3 id="cx-tab">Parameters</h3>
              <span className="mut small">
                {statLine}
                {rel ? ', each divided by the reference median of its own measurement' : ''}
              </span>
              <div className="grow" />
              <Seg
                small
                value={avg}
                on={setAvg}
                opts={[
                  ['median', 'Median'],
                  ['mean', 'Mean'],
                ]}
              />
            </header>
            <div className="scroll">
              <table className="stat-table">
                <thead>
                  <tr>
                    <th>Group</th>
                    <th className="num">Devices</th>
                    <th className="num">Pixels</th>
                    {show.map((k) => (
                      <th key={k} className="num">
                        {meta(k).label} <span className="mut">({unit(k)})</span>
                      </th>
                    ))}
                    {refGroup && <th className="num">PCE relative to the reference</th>}
                  </tr>
                </thead>
                <tbody>
                  {table.map((t) => {
                    const dl = delta(t);
                    return (
                      <tr key={t.g.id}>
                        <td>
                          <i className="cx-sw" style={{ background: seriesColor(t.gi) }} />
                          {t.g.name || 'Unnamed group'}
                          {t.g.ref && <span className="mut small"> · reference</span>}
                        </td>
                        <td className="num">
                          {t.devices}
                          {t.devices < t.listed && <span className="mut small"> of {t.listed}</span>}
                        </td>
                        <td className="num">{t.pixels}</td>
                        {t.noRef ? (
                          <td colSpan={show.length + (refGroup ? 1 : 0)} className="mut small">
                            No reference device in its measurements
                          </td>
                        ) : (
                          <>
                            {show.map((k) => (
                              <td key={k} className="num">
                                {t.s[k] ? (
                                  <>
                                    {k === 'pce' ? <b>{fmt(t.s[k]![avg], digits(k))}</b> : fmt(t.s[k]![avg], digits(k))}
                                    {t.s[k]!.n > 1 && (
                                      <span className="mut small"> ± {fmt(t.s[k]!.sd, digits(k))}</span>
                                    )}
                                  </>
                                ) : (
                                  '—'
                                )}
                              </td>
                            ))}
                            {refGroup && (
                              <td className={'num' + (dl === null ? '' : dl >= 0 ? ' up' : ' down')}>
                                {dl === null ? '' : pct(dl)}
                              </td>
                            )}
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <div className="cx-split">
            {jvItems.length > 0 && (
              <section className="cx-card" aria-labelledby="cx-jv">
                <header className="cx-card-head">
                  <h3 id="cx-jv">Best J–V of each group</h3>
                </header>
                <div className="fig-wrap cx-white">
                  <CompareFigure items={jvItems} dir={d} svgRef={jvRef} logo={logo && hasLogo} />
                </div>
                <p className="mut small cx-caption">The best pixel of each group, its best scan.</p>
                {/* one figure per group, for "Each group" in Export */}
                <div className="slide-holder" aria-hidden>
                  {jvItems.map((it) => (
                    <CompareFigure
                      key={it.key}
                      items={[it]}
                      dir={d}
                      logo={logo && hasLogo}
                      svgRef={(el: SVGSVGElement | null) => {
                        jvOne.current[it.key] = el;
                      }}
                    />
                  ))}
                </div>
              </section>
            )}
            {refGroup && changes.length > 0 && (
              <section className="cx-card cx-changes" aria-labelledby="cx-chg">
                <header className="cx-card-head">
                  <h3 id="cx-chg">What changed against {refGroup.name || 'the reference'}</h3>
                </header>
                {changes.map((x) => (
                  <div key={x.g.id} className="cx-change" style={{ '--eq': seriesColor(groups.indexOf(x.g)) } as any}>
                    <h4 className="named">
                      {x.g.name || 'Unnamed group'}
                      <i className="cbar" aria-hidden />
                    </h4>
                    {x.names && (
                      <p className="small">
                        Sample names: <s className="mut">{x.names[0]}</s> → <b>{x.names[1]}</b>
                      </p>
                    )}
                    {x.noBatch ? (
                      <p className="mut small">
                        These devices (or the reference) are not linked to a batch or a stack, so their recipes are
                        unknown: link the samples in the measurement.
                      </p>
                    ) : x.same ? (
                      <p className="mut small">
                        Same batch or stack as the reference: the recipes are the same, so what differs is not recorded
                        in the app{x.names ? ' beyond the sample names' : ''}.
                      </p>
                    ) : x.diff.length === 0 ? (
                      <p className="mut small">Different batches with the same recipes.</p>
                    ) : (
                      <table className="cx-diff">
                        <thead>
                          <tr>
                            <th />
                            <th>{refGroup.name || 'Reference'}</th>
                            <th>{x.g.name || 'This group'}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {x.diff.map(([a, r, v]) => (
                            <tr key={a}>
                              <th>{a}</th>
                              <td className="mut">{r}</td>
                              <td>{v}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                ))}
              </section>
            )}
          </div>
        </>
      )}
      {slide.holder}
      {vt.holder}
    </section>
  );
}

function MoreMenu({ items }: { items: [string, () => void, boolean?][] }) {
  const [open, setOpen] = useState(false),
    ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const f = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', f);
    return () => document.removeEventListener('mousedown', f);
  }, [open]);
  return (
    <div className="ov-exp" ref={ref}>
      <button className="iconbtn" aria-label="More" title="More" aria-expanded={open} onClick={() => setOpen(!open)}>
        ⋯
      </button>
      {open && (
        <div className="ov-exp-menu cx-more" role="menu">
          {items.map(([label, fn, danger]) => (
            <button
              key={label}
              role="menuitem"
              className={'cx-more-item' + (danger ? ' danger-link' : '')}
              onClick={() => {
                setOpen(false);
                fn();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
