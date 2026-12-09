import type { FastifyInstance } from 'fastify';
import { db, tagsOf } from './db.js';
import { minutesOf, workDayOf } from '@psc/core';
import { lab } from './lab.js';
import { measuring, modules, subject } from './modules.js';
import { withSubjects } from './calendar.js';
import { shareGroup } from './groups.js';

/**
 * Overview: what a person, a supervisor's students or the lab did in a week or a month, in one request. The core counts people,
 * equipment time and steps that did not go as planned; each module adds its own numbers (0.42: `overview` in its manifest), under
 * `m.<module>` for the period and under each person.
 */
const iso = (d: Date) => d.toISOString();

/** Working hours in a period (the lab's working days and hours, Lab setup): the base for how busy each equipment was. */
function workHours(from: Date, to: Date) {
  const hours = lab().hours;
  let h = 0;
  for (let d = new Date(from); d < to; d.setDate(d.getDate() + 1)) {
    const w = workDayOf(hours, d);
    if (w.on) h += Math.max(0, minutesOf(w.to) - minutesOf(w.from)) / 60;
  }
  return h;
}
type Day = { day: string; start: number; on: boolean; from: number; to: number };
/** The period's days, each with its working hours (Lab setup), in the server's time, as the lab's calendar. */
function dayGrid(from: Date, to: Date): Day[] {
  const hours = lab().hours,
    out: Day[] = [];
  for (let d = new Date(from); d < to; d.setDate(d.getDate() + 1)) {
    const w = workDayOf(hours, d),
      p = (n: number) => String(n).padStart(2, '0');
    out.push({
      day: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
      start: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(),
      on: !!w.on,
      from: minutesOf(w.from),
      to: minutesOf(w.to),
    });
  }
  return out;
}
/**
 * When an equipment was booked on each day (0.62, Equipment use's strips): minutes from midnight, overlapping bookings merged, so
 * two people at the same time count once.
 */
function busyByDay(days: Day[], ks: { start: string; end: string }[]): [number, number][][] {
  return days.map((d) => {
    const end = d.start + 864e5,
      spans = ks
        .map((k) => [Math.max(new Date(k.start).getTime(), d.start), Math.min(new Date(k.end).getTime(), end)])
        .filter(([a, b]) => b > a)
        .map(([a, b]) => [Math.round((a - d.start) / 6e4), Math.round((b - d.start) / 6e4)] as [number, number])
        .sort((x, y) => x[0] - y[0]),
      out: [number, number][] = [];
    for (const s of spans) {
      const last = out[out.length - 1];
      if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
      else out.push([...s]);
    }
    return out;
  });
}
/** Minutes of `spans` inside a day's working hours (none on a day the lab does not work). */
const inWindow = (spans: [number, number][], d: Day) =>
  d.on ? spans.reduce((a, [x, y]) => a + Math.max(0, Math.min(y, d.to) - Math.max(x, d.from)), 0) : 0;

/** An outcome is asked for this booking when it ends (a step of something; measuring equipment asks none). */
const asksOutcome = (k: any) =>
  !!k.subject &&
  !!subject(k.subject)?.asksOutcome({
    id: k.equipment_id,
    name: k.equipment,
    measuring: measuring(JSON.parse(k.eq_steps || '[]')),
  });

/**
 * Sees every student and the whole lab (0.60): admins, professors ("Professor is the supervisor, they see everything", Richard)
 * and Lab managers (the permission called Lab overview before 0.60).
 */
export const seesAll = (u: { role: string; manager?: boolean; professor?: boolean }) =>
  u.role === 'admin' || !!u.manager || !!u.professor;
/** The people who name this person as supervisor or co-supervisor on their account. */
export const studentsOf = (u: { id: number; name: string }) =>
  (
    db
      .prepare(
        `SELECT id FROM users WHERE deleted=0 AND id<>? AND (lower(trim(supervisor))=lower(?) OR lower(trim(cosupervisor))=lower(?))`,
      )
      .all(u.id, u.name.trim(), u.name.trim()) as { id: number }[]
  ).map((r) => r.id);
/** A person's progress page opens for themselves, their supervisors, and whoever sees everything. */
const mayOpen = (u: any, id: number) => seesAll(u) || id === u.id || studentsOf(u).includes(id);
/**
 * 0.61.1: what a progress page lists opens for whoever may open that page. A supervisor or Lab manager saw a student's private
 * measurement on the page, but its curves were refused, so the slide's J–V curve and box plot could not be drawn. 0.63: also for
 * the other members of a group both are in (Richard: members see each other's private work on the group's page).
 */
export const mayOpenProgress = (u: any, ownerId: number) => mayOpen(u, ownerId) || shareGroup(u.id, ownerId);

export function registerDashboard(app: FastifyInstance, auth: (need?: any) => any) {
  /** The people a scope covers, or null for the whole lab; undefined when the viewer may not open it. */
  const scopeIds = (req: any): number[] | null | undefined => {
    const u = req.user,
      sc = String(req.query.scope ?? 'lab');
    if (sc === 'me') return [u.id];
    if (sc === 'students') return studentsOf(u);
    // 0.60: everyone opens the lab (the lab screen shows the same); who does not see everything gets shared work and their own
    if (sc === 'lab') return null;
    const m = sc.match(/^user:(\d+)$/);
    if (m) return mayOpen(u, +m[1]) ? [+m[1]] : undefined;
    return undefined;
  };
  const NO = 'you can open your own progress and your students’';
  const allowed = async (req: any, reply: any) => {
    if (req.routeOptions?.url === '/api/dashboard/person/:id') {
      if (!mayOpen(req.user, +req.params.id)) return reply.code(403).send({ error: NO });
      return;
    }
    if (scopeIds(req) === undefined) return reply.code(403).send({ error: NO });
  };
  /** What the viewer may open in the Overview (0.60): the lab, their own progress, Students and Equipment use. */
  app.get('/api/dashboard/scopes', { preHandler: auth() }, async (req: any) => {
    const u = req.user;
    const people = seesAll(u)
      ? db.prepare('SELECT id,name FROM users WHERE deleted=0 AND active=1 ORDER BY name COLLATE NOCASE').all()
      : [];
    return { lab: true, all: seesAll(u), students: studentsOf(u).length, people };
  });
  /**
   * Students (0.60): the people the viewer may follow, each with what they did in the last 30 days. Admins, professors and Lab
   * managers see everyone; a supervisor or co-supervisor their own students (named on the student's account).
   */
  app.get('/api/dashboard/students', { preHandler: auth() }, async (req: any, reply) => {
    const u = req.user,
      all = seesAll(u),
      mine = studentsOf(u);
    if (!all && !mine.length) return reply.code(403).send({ error: 'only supervisors, professors and Lab managers' });
    const users = (
      db
        .prepare(
          'SELECT id,name,username,photo_v AS photoV,last_seen,role,supervisor,cosupervisor FROM users WHERE deleted=0 AND active=1 AND id<>? ORDER BY name COLLATE NOCASE',
        )
        .all(u.id) as any[]
    )
      .filter((p) => all || mine.includes(p.id))
      .map((p) => ({ ...p, tags: tagsOf(p.id), mine: mine.includes(p.id) }));
    const to = new Date(),
      from = new Date(to.getTime() - 30 * 864e5),
      ids = new Set(users.map((p) => p.id));
    const hours: Record<number, number> = {};
    for (const k of db
      .prepare('SELECT user_id, start, end FROM bookings WHERE end > ? AND start < ?')
      .all(iso(from), iso(to)) as { user_id: number; start: string; end: string }[])
      if (ids.has(k.user_id))
        hours[k.user_id] =
          (hours[k.user_id] ?? 0) +
          (Math.min(new Date(k.end).getTime(), to.getTime()) - Math.max(new Date(k.start).getTime(), from.getTime())) /
            3.6e6;
    const m: Record<string, any> = {};
    for (const x of modules())
      if (x.overview)
        m[x.id] = x.overview.period({
          from,
          to,
          unit: 'month',
          inScope: (id) => ids.has(id),
          users,
          viewer: u.id,
          seeAll: true,
        }).people;
    return {
      people: users.map((p) => ({
        ...p,
        hours: hours[p.id] ?? 0,
        m: Object.fromEntries(Object.entries(m).map(([id, v]) => [id, v[p.id] ?? {}])),
      })),
    };
  });
  app.get('/api/dashboard', { preHandler: [auth(), allowed] }, async (req: any, reply) => {
    const from = new Date(String(req.query.from)),
      to = new Date(String(req.query.to)),
      unit = req.query.unit === 'month' ? 'month' : 'week';
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from)
      return reply.code(400).send({ error: 'choose a period' });
    const f = iso(from),
      t = iso(to);
    const ids = scopeIds(req),
      inScope = (id: number) => ids === null || !!ids?.includes(id);
    const users = (
      db
        .prepare(
          'SELECT id,name,username,photo_v AS photoV,last_seen,role FROM users WHERE deleted=0 AND active=1 ORDER BY name',
        )
        .all() as any[]
    )
      .filter((u) => inScope(u.id))
      .map((u) => ({ ...u, tags: tagsOf(u.id) }));
    // bookings in the period; those for something deleted or in the trash are left out
    const books = withSubjects(
      db
        .prepare(
          `SELECT k.*, e.name AS equipment, e.color, e.steps AS eq_steps, u.name AS user_name FROM bookings k JOIN equipment e ON e.id=k.equipment_id JOIN users u ON u.id=k.user_id
      WHERE k.end > ? AND k.start < ?`,
        )
        .all(f, t) as any[],
    ).filter((k: any) => inScope(k.user_id));
    const hoursOf = (k: any) =>
      (Math.min(new Date(k.end).getTime(), to.getTime()) - Math.max(new Date(k.start).getTime(), from.getTime())) /
      3.6e6;

    // ---- the modules' numbers
    const m: Record<string, any> = {};
    // the lab as someone who does not see everything sees it: shared work and their own (0.60); a person or students: all of it
    const seeAll = ids !== null || seesAll(req.user);
    for (const x of modules())
      if (x.overview) m[x.id] = x.overview.period({ from, to, unit, inScope, users, viewer: req.user.id, seeAll });

    // ---- people
    const people = users.map((u) => ({
      ...u,
      hours: books.filter((k) => k.user_id === u.id).reduce((a, k) => a + hoursOf(k), 0),
      m: Object.fromEntries(Object.entries(m).map(([id, v]) => [id, v.people[u.id] ?? {}])),
    }));

    // ---- equipment
    const wh = workHours(from, to),
      days = dayGrid(from, to);
    const equipment = (
      db.prepare('SELECT id,name,color,role,art FROM equipment WHERE active=1 ORDER BY pos,id').all() as any[]
    ).map((e) => {
      const ks = books.filter((k) => k.equipment_id === e.id),
        hours = ks.reduce((a, k) => a + hoursOf(k), 0),
        busy = busyByDay(days, ks),
        // 0.62 (the group's feedback, Richard: "C"): busy = the working hours it was booked in, so 100 % is booked all of every
        // working day. Overlapping bookings (people at the same time) count once; time booked outside the hours is not in it.
        inHours = busy.reduce((a, b, i) => a + inWindow(b, days[i]), 0) / 60;
      const by: Record<string, number> = {};
      for (const k of ks) by[k.user_name] = (by[k.user_name] ?? 0) + hoursOf(k);
      return {
        ...e,
        hours,
        inHours,
        use: wh ? inHours / wh : 0,
        busy,
        bookings: ks.length,
        byUser: Object.entries(by)
          .sort((x, y) => y[1] - x[1])
          .map(([name, h]) => ({ name, hours: h })),
        done: ks.filter((k) => k.outcome === 'done').length,
        postponed: ks.filter((k) => k.outcome === 'postponed').length,
        canceled: ks.filter((k) => k.outcome === 'canceled').length,
      };
    });

    // ---- steps that did not go as planned, and those still waiting for their outcome
    const digest = {
      setbacks: books
        .filter((k) => k.outcome === 'postponed' || k.outcome === 'canceled')
        .map((k) => ({
          id: k.id,
          outcome: k.outcome,
          reason: k.reason,
          equipment: k.equipment,
          subject: k.subject_code,
          step: k.step,
          user: k.user_name,
          start: k.start,
        })),
      waiting: books.filter((k) => !k.outcome && asksOutcome(k) && k.end < iso(new Date())).length,
    };
    // people, equipment use and setbacks are for those who see everything (Students, Equipment use); the lab's totals for all
    const lead = seeAll;
    return {
      from: f,
      to: t,
      unit,
      lab: { hours: books.reduce((a, k) => a + hoursOf(k), 0), workHours: wh },
      // the period's days with their working hours (minutes from midnight; null on a day the lab does not work): Equipment use
      days: days.map((d) => ({ day: d.day, hours: d.on ? [d.from, d.to] : null })),
      people: lead ? people : [],
      // the lab's equipment for the lab; only what the people in view used, otherwise
      equipment: !lead ? [] : ids === null ? equipment : equipment.filter((e) => e.bookings > 0),
      digest: lead ? digest : { setbacks: [], waiting: 0 },
      m: Object.fromEntries(Object.entries(m).map(([id, { people: _, ...v }]) => [id, v])),
      scope: ids === null ? 'lab' : ids?.length === 1 ? 'one' : 'group',
    };
  });

  /** One person's page: equipment time and steps that did not go as planned (all time), and each module's part. */
  app.get('/api/dashboard/person/:id', { preHandler: [auth(), allowed] }, async (req: any, reply) => {
    const u = db
      .prepare(
        'SELECT id,name,username,photo_v AS photoV,last_seen,role,created_at,supervisor,cosupervisor FROM users WHERE id=? AND deleted=0',
      )
      .get(+req.params.id) as any;
    if (!u) return reply.code(404).send({ error: 'not found' });
    const hours = db
      .prepare(
        `SELECT e.name, e.color, SUM((julianday(k.end) - julianday(k.start)) * 24) AS hours, COUNT(*) AS n FROM bookings k JOIN equipment e ON e.id=k.equipment_id WHERE k.user_id=? GROUP BY e.id ORDER BY hours DESC`,
      )
      .all(u.id);
    const setbacks = withSubjects(
      db
        .prepare(
          `SELECT k.outcome, k.reason, k.start, k.step, k.subject, k.subject_id, e.name AS equipment FROM bookings k JOIN equipment e ON e.id=k.equipment_id WHERE k.user_id=? AND k.outcome IN ('postponed','canceled') ORDER BY k.start DESC`,
        )
        .all(u.id) as any[],
    )
      .slice(0, 10)
      .map((k) => ({
        outcome: k.outcome,
        reason: k.reason,
        start: k.start,
        step: k.step,
        equipment: k.equipment,
        subject: k.subject_code,
      }));
    const m: Record<string, unknown> = {};
    for (const x of modules()) if (x.overview) m[x.id] = x.overview.person(u.id);
    return { ...u, tags: tagsOf(u.id), hours, setbacks, m };
  });
}
