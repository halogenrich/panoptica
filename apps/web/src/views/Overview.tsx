import EquipmentArt, { artOf } from '../lib/EquipmentArt';
import { useContext, useEffect, useMemo, useState } from 'react';
import { fmtAmount } from '@psc/core';
import { consumptionRows, type UseReport, type UseRow } from '../lib/consumption';
import { chemShort, type Chemical } from './common';
import { useRefresh } from '../lib/trash';
import { api } from '../api';
import Avatar from '../lib/Avatar';
import { Seg } from '../lib/ui';
import { INK, MUT, RULE, SlideButtons, SlideFrame, useSlide } from './overview/slides';
import { More, Stats, endOf, hrs, periodName, plural, seen, startOf, type Unit } from './overview/parts';
import { MeCtx, type Tag } from '../ctx';
import type { CoreDash, Open, OverviewPart, Stat, Who } from '../modules/types';

/**
 * The Overview section (0.60, Richard: one menu section; each person sees only what they may):
 * - Lab: the lab's numbers for a week or a month and its best work; everyone (the lab screen shows the same). Those who do not
 *   see everything get shared work and their own (the server decides).
 * - Students: one card per person the viewer may follow; a card opens their progress. Professors, admins and Lab managers see
 *   everyone; a supervisor or co-supervisor their own students.
 * - My progress: one person's work over all time, and its slide. Their own for everyone; anyone's from Students.
 * - Lab manager (0.62, was Equipment use): consumption at a glance, the modules' part (where lines of research split), and how
 *   busy each equipment was by day, with the steps that did not go as planned.
 * The Summary of 0.42 (opening sentences, efficiency over time, Export for a presentation) is gone (Richard, 18 Nov).
 */

/** A module's part of the Overview, with the key its numbers come under (`m.devices`). */
export type Part = OverviewPart & { id: string };
type Person = {
  id: number;
  name: string;
  username: string;
  photoV?: number;
  last_seen: string | null;
  role: string;
  tags: Tag[];
  hours: number;
  supervisor?: string;
  cosupervisor?: string;
  mine?: boolean;
  m: Record<string, any>;
};
type Eq = {
  id: number;
  name: string;
  color: string;
  hours: number;
  /** booked inside the working hours, overlaps once (0.62) */
  inHours: number;
  use: number;
  /** booked time on each of the period's days, minutes from midnight (0.62) */
  busy: [number, number][][];
  bookings: number;
  byUser: { name: string; hours: number }[];
  done: number;
  postponed: number;
  canceled: number;
};
type Dash = CoreDash & {
  /** the period's days with their working hours in minutes (null: the lab does not work that day) (0.62) */
  days: { day: string; hours: [number, number] | null }[];
  people: Person[];
  equipment: Eq[];
  m: Record<string, any>;
};
type PersonPage = {
  id: number;
  name: string;
  username: string;
  photoV?: number;
  last_seen: string | null;
  created_at: string;
  supervisor: string;
  cosupervisor: string;
  tags: Tag[];
  hours: { name: string; color: string; hours: number; n: number }[];
  setbacks: { outcome: string; reason: string; start: string; step: string; equipment: string; subject: string }[];
  m: Record<string, any>;
};

/** Sees every student and the whole lab: admins, professors and Lab managers (the server's rule, 0.60). */
export const seesAll = (me: { role: string; manager?: boolean; professor?: boolean }) =>
  me.role === 'admin' || !!me.manager || !!me.professor;

// ------------------------------------------------------------------ the period (Lab, Lab manager › Equipment use)
/** Week or month, remembered in this browser; ‹ › move by one; "This week" comes back. */
function usePeriod() {
  const [unit, setUnit] = useState<Unit>(() => {
    try {
      return (localStorage.getItem('psc-ov-unit') as Unit) || 'week';
    } catch {
      return 'week';
    }
  });
  // from today in the remembered unit (0.61.1: it began at this week's Monday, so a remembered Month could open last month)
  const [start, setStart] = useState(() => startOf(new Date(), unit));
  const s = startOf(start, unit),
    e = endOf(s, unit),
    label = periodName(s, unit);
  const pick = (u: Unit) => {
    setUnit(u);
    // 0.61.1: the period shown keeps today when it holds it; else a week's month is the one its Thursday is in. It took the
    // week's Monday, so on 2 Dec (week from 30 Nov) Month opened November.
    const now = new Date(),
      at = now >= s && now < e ? now : unit === 'week' ? new Date(s.getFullYear(), s.getMonth(), s.getDate() + 3) : s;
    setStart(startOf(at, u));
    try {
      localStorage.setItem('psc-ov-unit', u);
    } catch {
      /* ignore */
    }
  };
  const step = (k: number) =>
    setStart(
      unit === 'month'
        ? new Date(s.getFullYear(), s.getMonth() + k, 1)
        : new Date(s.getFullYear(), s.getMonth(), s.getDate() + 7 * k),
    );
  const bar = (
    <div className="cal-bar">
      <div className="cal-nav">
        <button className="btn secondary" onClick={() => setStart(startOf(new Date(), unit))}>
          This {unit}
        </button>
        <button className="iconbtn" aria-label={`Previous ${unit}`} onClick={() => step(-1)}>
          ‹
        </button>
        <button className="iconbtn" aria-label={`Next ${unit}`} onClick={() => step(1)}>
          ›
        </button>
        <h2 className="cal-title">{label}</h2>
      </div>
      <div className="grow" />
      <Seg
        value={unit}
        on={pick}
        small
        opts={[
          ['week', 'Week'],
          ['month', 'Month'],
        ]}
      />
    </div>
  );
  return { unit, s, e, label, bar };
}
function useDash(scope: string, p: { s: Date; e: Date; unit: Unit }) {
  const [d, setD] = useState<Dash | null>(null),
    [err, setErr] = useState('');
  const load = () =>
    api<Dash>(`/dashboard?from=${p.s.toISOString()}&to=${p.e.toISOString()}&unit=${p.unit}&scope=${scope}`)
      .then(setD)
      .catch((x) => setErr(x.message));
  useEffect(() => {
    setD(null);
    setErr('');
    load();
  }, [p.s.getTime(), p.unit, scope]);
  useRefresh(load, ['batches', 'iv', 'calendar', 'users']);
  return { d, err };
}

// ------------------------------------------------------------------ Lab
const LAB: Who = { subj: 'The lab', title: 'in the lab', record: 'New lab record' };
export function LabOverview({ open, parts }: { open: Open; parts: Part[] }) {
  const p = usePeriod(),
    { d, err } = useDash('lab', p),
    period = p.unit === 'week' ? 'this week' : 'this month';
  const shown = d ? parts.filter((x) => d.m[x.id]) : [];
  const stats: Stat[] = d
    ? [
        ...shown.flatMap((x) => x.stats(d.m[x.id])),
        {
          label: 'Equipment time',
          value: d.lab.hours ? hrs(d.lab.hours) : '0 h',
          note: d.lab.workHours
            ? `${Math.round((d.lab.hours / d.lab.workHours) * 100)} % of the lab’s ${d.lab.workHours} working hours`
            : `booked ${period}`,
        },
      ]
    : [];
  return (
    <div className="ov">
      {p.bar}
      {err && <p className="err">{err}</p>}
      {!d ? (
        !err && <p className="mut">Loading…</p>
      ) : (
        <div className="ov-body">
          <Stats items={stats} />
          {shown.map((x) => x.Lab && <x.Lab key={x.id} m={d.m[x.id]} d={d} who={LAB} label={p.label} open={open} />)}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Students
/** What a person did, in words: each module's part, then equipment time. */
function doing(p: Person, parts: Part[], none: string) {
  const bits = [
    ...parts.flatMap((x) => x.doing(p.m[x.id] ?? {})),
    p.hours ? `${hrs(p.hours)} on equipment` : '',
  ].filter(Boolean);
  return bits.length ? bits.join(' · ') : none;
}
const activeIn = (p: Person, parts: Part[]) =>
  p.hours > 0 || parts.some((x) => (x.active ? x.active(p.m[x.id] ?? {}) : x.doing(p.m[x.id] ?? {}).length > 0));
const supOf = (p: { supervisor?: string; cosupervisor?: string }) =>
  [p.supervisor, p.cosupervisor].map((x) => (x ?? '').trim()).filter(Boolean);

function PersonCard({ p, parts, onOpen }: { p: Person; parts: Part[]; onOpen: (id: number) => void }) {
  const sup = supOf(p);
  return (
    <button className="ov-pcard" onClick={() => onOpen(p.id)}>
      <Avatar id={p.id} name={p.name} photoV={p.photoV} size={40} />
      <span className="ov-pcard-t">
        <b>{p.name}</b>
        <span className="mut small">
          {[p.tags.map((t) => t.name).join(', '), sup.length ? `with ${sup.join(' and ')}` : '']
            .filter(Boolean)
            .join(', ') || `last seen ${seen(p.last_seen)}`}
        </span>
        <span className="ov-pcard-d">{doing(p, parts, 'Nothing in the last 30 days')}</span>
      </span>
      <span className="ov-chev" aria-hidden>
        ›
      </span>
    </button>
  );
}

/** The viewer's own students first; then, for those who see everyone, one section per supervisor; then the rest. */
export function Students({ parts, onOpen }: { parts: Part[]; onOpen: (id: number) => void }) {
  const [list, setList] = useState<Person[] | null>(null),
    [err, setErr] = useState(''),
    { me } = useContext(MeCtx);
  const load = () =>
    api<{ people: Person[] }>('/dashboard/students')
      .then((r) => setList(r.people))
      .catch((e) => setErr(e.message));
  useEffect(() => {
    load();
  }, []);
  useRefresh(load, ['users']);
  if (err) return <p className="err">{err}</p>;
  if (!list) return <p className="mut">Loading…</p>;
  const mine = list.filter((p) => p.mine),
    rest = list.filter((p) => !p.mine),
    bySup = new Map<string, Person[]>();
  for (const p of rest) {
    const k = supOf(p)[0] ?? '';
    bySup.set(k, [...(bySup.get(k) ?? []), p]);
  }
  const sections: [string, Person[]][] = [
    ...(mine.length ? [['Your students', mine] as [string, Person[]]] : []),
    ...[...bySup.entries()]
      .filter(([k]) => k)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [`Supervised by ${k}`, v] as [string, Person[]]),
    ...(bySup.get('') ? [['No supervisor named', bySup.get('')!] as [string, Person[]]] : []),
  ];
  return (
    <div className="ov-body">
      {!list.length && (
        <p className="mut">{seesAll(me) ? 'Nobody else has an account yet.' : 'Nobody names you as supervisor yet.'}</p>
      )}
      {sections.map(([title, people]) => (
        <section key={title} className="ov-sec">
          <h4 className="ov-h">
            {title} <span className="mut">{people.length}</span>
          </h4>
          <div className="ov-people">
            {[...people]
              .sort((a, b) => Number(activeIn(b, parts)) - Number(activeIn(a, parts)))
              .map((p) => (
                <PersonCard key={p.id} p={p} parts={parts} onOpen={onOpen} />
              ))}
          </div>
        </section>
      ))}
      {list.length > 0 && (
        <p className="mut small">What each person did in the last 30 days. Open one to see their progress.</p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ My progress
export function Progress({
  id,
  parts,
  open,
  onBack,
}: {
  id: number;
  parts: Part[];
  open: Open;
  /** opened from Students: the way back */
  onBack?: () => void;
}) {
  const [p, setP] = useState<PersonPage | null>(null),
    [err, setErr] = useState(''),
    [exporting, setExporting] = useState(false);
  const load = () =>
    api<PersonPage>('/dashboard/person/' + id)
      .then(setP)
      .catch((e) => setErr(e.message));
  useEffect(() => {
    setP(null);
    load();
  }, [id]);
  useRefresh(load, ['batches', 'iv', 'calendar']);
  if (err) return <p className="err">{err}</p>;
  if (!p) return <p className="mut">Loading…</p>;
  const shown = parts.filter((x) => p.m[x.id]),
    exporter = shown.find((x) => x.PersonExport),
    sup = supOf(p),
    hours = p.hours.reduce((a, x) => a + x.hours, 0);
  return (
    <div className="ov-body">
      {onBack && (
        <button className="link back" onClick={onBack}>
          ‹ Students
        </button>
      )}
      <header className="ov-person">
        <Avatar id={p.id} name={p.name} photoV={p.photoV} size={56} />
        <div>
          <h2>{p.name}</h2>
          <span className="mut">
            {[p.tags.map((t) => t.name).join(', '), sup.length ? `supervised by ${sup.join(' and ')}` : '']
              .filter(Boolean)
              .join(', ') || `@${p.username}`}
            {' · '}last seen {seen(p.last_seen)}
          </span>
        </div>
        <div className="grow" />
        {exporter && (
          <button className="btn secondary small-btn" onClick={() => setExporting(true)}>
            Export for a presentation
          </button>
        )}
      </header>
      {shown.map((x) => x.Person && <x.Person key={x.id} m={p.m[x.id]} open={open} />)}
      <More title={`Equipment time${hours ? `, ${hrs(hours)}` : ''}`} count={p.hours.length}>
        {p.hours.length ? (
          <div className="bars">
            {p.hours.map((h) => (
              <div key={h.name} className="bar-row" style={{ '--eq': h.color } as React.CSSProperties}>
                <span>{h.name}</span>
                <span className="bar">
                  <i style={{ width: `${(h.hours / Math.max(...p.hours.map((x) => x.hours))) * 100}%` }} />
                </span>
                <span className="mut small">
                  {hrs(h.hours)}, {plural(h.n, 'booking')}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="mut">No bookings yet.</p>
        )}
      </More>
      {p.setbacks.length > 0 && <Setbacks list={p.setbacks} title="Postponed or canceled steps" />}
      {exporting && exporter?.PersonExport && (
        <exporter.PersonExport m={p.m[exporter.id]} who={p} onClose={() => setExporting(false)} />
      )}
    </div>
  );
}

function Setbacks({
  list,
  title,
}: {
  list: { outcome: string; reason: string; equipment: string; subject: string; step: string; user?: string }[];
  title: string;
}) {
  return (
    <More title={title} count={list.length}>
      <ul className="ov-list">
        {list.map((x, i) => (
          <li key={i}>
            <span className={'oc oc-' + x.outcome}>{x.outcome === 'postponed' ? 'Postponed' : 'Canceled'}</span>
            <span>
              {x.user ? `${x.user}: ` : ''}
              {x.equipment}
              {x.subject ? `, ${x.subject}` : ''}
              {x.step ? ` (${x.step})` : ''}
            </span>
            <span className="mut small">{x.reason}</span>
          </li>
        ))}
      </ul>
    </More>
  );
}

// ------------------------------------------------------------------ Lab manager
/**
 * Lab manager (0.62, replacing Equipment use; admins, professors and Lab managers): what the lab is using up, what changed where a
 * line of research split (a module's part), and how busy each equipment was.
 */
export function LabManager({ open, parts }: { open: Open; parts: Part[] }) {
  const { me } = useContext(MeCtx);
  if (!seesAll(me)) return <p className="mut">Admins, professors and Lab managers see the Lab manager page.</p>;
  return (
    <div className="ov-body mgr">
      <ConsumptionGlance open={open} />
      {parts.map((x) => x.Manager && <x.Manager key={x.id} open={open} />)}
      <EquipmentUse />
    </div>
  );
}

// ------------------------------------------------------------------ consumption at a glance
type InvLite = {
  containers: { name: string; chem_id: number | null; amount: number | null; unit: string; status: string }[];
};
/** How long the stock lasts, in words: the weeks at the last 12 weeks' rate. */
function lasts(r: UseRow) {
  if (r.stock === null) return { text: 'No container', tone: 'mut' };
  if (r.stock <= 0) return { text: 'Out of stock', tone: 'err' };
  const w = r.f.periods;
  if (!Number.isFinite(w)) return { text: 'Not used lately', tone: 'mut' };
  if (w < 1) return { text: 'Lasts less than a week', tone: 'err' };
  if (w > 104) return { text: 'Lasts over two years', tone: '' };
  const n = Math.round(w);
  return { text: `Lasts about ${n} week${n === 1 ? '' : 's'}`, tone: w < 4 ? 'err' : w < 8 ? 'warn' : '' };
}
/**
 * Consumption at a glance (0.62, the group's feedback): each substance used in the last 13 weeks (about 90 days) as a small chart
 * by week, and how long what is left lasts at the rate of the last 12 complete weeks. Those running out first come first; a card
 * opens Inventory › Consumption on it.
 */
function ConsumptionGlance({ open }: { open: Open }) {
  const [rep, setRep] = useState<UseReport | null>(null),
    [inv, setInv] = useState<InvLite | null>(null),
    [chems, setChems] = useState<Chemical[]>([]),
    [all, setAll] = useState(false),
    [err, setErr] = useState('');
  const load = () => {
    Promise.all([api<UseReport>('/inventory/use'), api<InvLite>('/inventory'), api<Chemical[]>('/chemicals')])
      .then(([u, i, c]) => {
        setRep(u);
        setInv(i);
        setChems(c);
      })
      .catch((e) => setErr(e.message));
  };
  useEffect(load, []);
  useRefresh(load, ['inventory', 'batches']);
  const rows = useMemo(
    () => (rep && inv ? consumptionRows(rep, inv.containers, chems, 'week', 13, 12) : []),
    [rep, inv, chems],
  );
  const shown = all ? rows : rows.slice(0, 8);
  return (
    <section className="ov-sec">
      <div className="inline mgr-head">
        <h3 className="ov-h">Consumption, last 90 days</h3>
        <div className="grow" />
        <button className="link small" onClick={() => open('chem', null, { use: '' })}>
          All consumption
        </button>
      </div>
      {err ? (
        <p className="err">{err}</p>
      ) : !rep || !inv ? (
        <p className="mut">Reading what was used…</p>
      ) : !rows.length ? (
        <p className="mut">Nothing taken from the inventory in the last 90 days.</p>
      ) : (
        <>
          <div className="use-cards">
            {shown.map((r) => {
              const l = lasts(r),
                max = Math.max(...r.s.map((x) => x.v), 1e-9);
              return (
                <button key={r.name} className="use-card" onClick={() => open('chem', null, { use: r.name })}>
                  <b className="use-card-n" title={r.name}>
                    {chemShort(chems, r.name)}
                  </b>
                  <svg className="use-card-c" viewBox="0 0 130 34" preserveAspectRatio="none" aria-hidden>
                    {r.s.map((x, i) => (
                      <rect
                        key={x.start}
                        x={i * 10 + 0.5}
                        y={34 - Math.max(x.v > 0 ? 2 : 1, (x.v / max) * 32)}
                        width={8}
                        height={Math.max(x.v > 0 ? 2 : 1, (x.v / max) * 32)}
                        className={x.v > 0 ? (i === r.s.length - 1 ? 'cur' : '') : 'z'}
                      />
                    ))}
                  </svg>
                  <span className={'use-card-l t-' + (l.tone || 'ok')}>{l.text}</span>
                  <span className="use-card-s mut small">
                    {r.stock !== null ? `${fmtAmount(r.stock, r.base)} left` : 'Not in a container'}
                    {r.f.rate > 0 ? ` · ${fmtAmount(r.f.rate, r.base)} a week` : ''}
                  </span>
                </button>
              );
            })}
          </div>
          {rows.length > 8 && (
            <button className="link small mgr-more" onClick={() => setAll(!all)}>
              {all ? 'Show the first 8' : `Show all ${rows.length}`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ Equipment use
const pad2 = (n: number) => String(n).padStart(2, '0');
const dm = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const wd = (day: string) => WD[(new Date(day + 'T12:00:00').getDay() + 6) % 7];
const hm = (m: number) => `${pad2(Math.floor(m / 60) % 24)}:${pad2(m % 60)}`;
/** The hours the strips show: from the earliest start to the latest end of the lab's working days (8 to 18 when none). */
function span(days: Dash['days']) {
  const on = days.filter((d) => d.hours);
  return on.length
    ? [Math.min(...on.map((d) => d.hours![0])), Math.max(...on.map((d) => d.hours![1]))]
    : [8 * 60, 18 * 60];
}
const minutes = (spans: [number, number][]) => spans.reduce((a, [x, y]) => a + y - x, 0);

/**
 * One equipment's days (0.62, the group's feedback, Richard: "C"): a column per day, time going down over the lab's working hours;
 * the booked time in the equipment's colour. A day the lab does not work is left blank unless something was booked.
 */
function Strip({ e, days, unit }: { e: Eq; days: Dash['days']; unit: Unit }) {
  const [a, b] = span(days);
  return (
    <div
      className={'eq-strip' + (unit === 'month' ? ' month' : '')}
      role="img"
      aria-label={`${e.name}, booked time by day`}
    >
      {days.map((d, i) => {
        const busy = e.busy[i] ?? [],
          shown = busy.map(([x, y]) => [Math.max(x, a), Math.min(y, b)]).filter(([x, y]) => y > x);
        return (
          <span
            key={d.day}
            className={'eq-day' + (d.hours ? '' : ' off')}
            title={`${wd(d.day)} ${dm(d.day)}: ${busy.length ? `${hrs(minutes(busy) / 60)} booked (${busy.map(([x, y]) => `${hm(x)}–${hm(y)}`).join(', ')})` : 'nothing booked'}${d.hours ? '' : ', not a working day'}`}
          >
            {shown.map(([x, y], k) => (
              <i key={k} style={{ top: `${((x - a) / (b - a)) * 100}%`, height: `${((y - x) / (b - a)) * 100}%` }} />
            ))}
          </span>
        );
      })}
    </div>
  );
}

function EquipmentUse() {
  const p = usePeriod(),
    { d, err } = useDash('lab', p),
    sl = useSlide(),
    period = p.unit === 'week' ? 'this week' : 'this month',
    g = d?.digest;
  const used = d ? d.equipment.reduce((a, e) => a + e.inHours, 0) : 0,
    cap = d ? d.lab.workHours * Math.max(1, d.equipment.length) : 0;
  return (
    <section className="ov-sec">
      <h3 className="ov-h">Equipment use</h3>
      {p.bar}
      {err && <p className="err">{err}</p>}
      {!d ? (
        !err && <p className="mut">Loading…</p>
      ) : (
        <>
          <div className="ov-intro">
            <p className="ov-lede">
              {d.lab.hours
                ? `${hrs(d.lab.hours)} of equipment time booked ${period}${cap ? `, ${Math.round((used / cap) * 100)} % of all equipment's working hours` : ''}.`
                : `No equipment booked ${period}.`}
            </p>
            <SlideButtons
              onMake={(as) =>
                sl.make(
                  <SlideFrame
                    svgRef={sl.ref}
                    title="Equipment use"
                    sub={`${p.label}, share of the lab's working hours booked, and the booked time by day`}
                  >
                    <EquipmentSlide d={d} />
                  </SlideFrame>,
                  `equipment-${d.from.slice(0, 10)}`,
                  as,
                )
              }
            />
          </div>
          <section className="group">
            <div className="eq-use">
              <div className="eq-use-row eq-use-days" aria-hidden>
                <span />
                <div className={'eq-strip' + (p.unit === 'month' ? ' month' : '')}>
                  {d.days.map((x) => (
                    <span key={x.day} className={'eq-dlab' + (x.hours ? '' : ' off')}>
                      {p.unit === 'week' ? `${wd(x.day)} ${x.day.slice(8, 10)}` : +x.day.slice(8, 10)}
                    </span>
                  ))}
                </div>
                <span />
              </div>
              {d.equipment.map((e) => (
                <div key={e.id} className="eq-use-row" style={{ '--eq': e.color } as React.CSSProperties}>
                  <div className="eq-use-name">
                    <EquipmentArt kind={artOf(e)} size={36} />
                    <b className="eq-use-title">{e.name}</b>
                  </div>
                  <Strip e={e} days={d.days} unit={p.unit} />
                  <div className="eq-use-num">
                    <b>{e.inHours || e.hours ? `${Math.round(e.use * 100)} %` : '—'}</b>
                    <span className="mut small">
                      {e.hours
                        ? `${hrs(e.inHours)} of ${hrs(d.lab.workHours)}${e.hours - e.inHours >= 0.5 ? `, ${hrs(e.hours - e.inHours)} outside` : ''}`
                        : 'not booked'}
                    </span>
                  </div>
                  {e.byUser.length > 0 && (
                    <div className="eq-use-who mut small">
                      {e.byUser.map((u) => `${u.name.split(' ')[0]} ${hrs(u.hours)}`).join(' · ')}
                      {e.postponed || e.canceled ? ` · ${e.postponed + e.canceled} postponed or canceled` : ''}
                    </div>
                  )}
                </div>
              ))}
            </div>
            <p className="mut small ov-foot">
              100 % is booked for all of every working day ({hrs(d.lab.workHours)} this {d.unit}, set under Lab setup).
              People booked at the same time count once.
            </p>
          </section>
          {g && g.setbacks.length > 0 && (
            <Setbacks list={g.setbacks} title={`${plural(g.setbacks.length, 'step')} postponed or canceled`} />
          )}
          {g && g.waiting > 0 && (
            <p className="mut small">
              {g.waiting === 1 ? 'One booked step has ended and its' : `${g.waiting} booked steps have ended and their`}{' '}
              outcome is not filled in yet. The person who booked it is asked when they open the app.
            </p>
          )}
        </>
      )}
      {sl.holder}
    </section>
  );
}

/** The slide: a row per equipment with its share of the working hours and its days, as on the page. */
function EquipmentSlide({ d }: { d: Dash }) {
  const [a, b] = span(d.days),
    n = d.equipment.length,
    rowH = Math.min(96, Math.floor(700 / Math.max(1, n))),
    x0 = 760,
    W = 1810 - x0,
    cw = W / d.days.length,
    gap = Math.min(6, cw * 0.18),
    month = d.unit === 'month';
  return (
    <g transform="translate(0 300)">
      {d.days.map((x, i) =>
        !month || i % 2 === 0 || d.days.length < 20 ? (
          <text key={x.day} x={x0 + i * cw + cw / 2} y={-14} fontSize={month ? 20 : 24} fill={MUT} textAnchor="middle">
            {month ? +x.day.slice(8, 10) : `${wd(x.day)} ${x.day.slice(8, 10)}`}
          </text>
        ) : null,
      )}
      {d.equipment.map((e, i) => {
        const y = i * rowH,
          h = rowH - 18;
        return (
          <g key={e.id} transform={`translate(0 ${y})`}>
            <text x={110} y={h / 2 + 4} fontSize={Math.min(34, rowH * 0.4)} fill={INK} dominantBaseline="middle">
              {e.name.length > 26 ? e.name.slice(0, 25) + '…' : e.name}
            </text>
            <text
              x={720}
              y={h / 2 + 4}
              fontSize={Math.min(34, rowH * 0.4)}
              fontWeight={700}
              fill={INK}
              textAnchor="end"
              dominantBaseline="middle"
            >
              {e.inHours || e.hours ? `${Math.round(e.use * 100)} %` : '—'}
            </text>
            {d.days.map((x, k) => (
              <g key={x.day} transform={`translate(${x0 + k * cw + gap / 2} 0)`}>
                <rect
                  width={cw - gap}
                  height={h}
                  fill={x.hours ? '#f1f2f4' : '#fff'}
                  stroke={x.hours ? 'none' : RULE}
                  strokeDasharray={x.hours ? undefined : '4 4'}
                />
                {(e.busy[k] ?? [])
                  .map(([p, q]) => [Math.max(p, a), Math.min(q, b)])
                  .filter(([p, q]) => q > p)
                  .map(([p, q], j) => (
                    <rect
                      key={j}
                      y={((p - a) / (b - a)) * h}
                      width={cw - gap}
                      height={((q - p) / (b - a)) * h}
                      fill={e.color}
                    />
                  ))}
              </g>
            ))}
          </g>
        );
      })}
      <text x={110} y={n * rowH + 30} fontSize={24} fill={MUT}>
        100 % = booked for all of every working day ({hm(a)}–{hm(b)} shown, time going down)
      </text>
    </g>
  );
}
