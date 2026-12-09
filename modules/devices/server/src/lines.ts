import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { canSee, db, groupAccess, type GroupScope } from '@psc/server/api';
import { lineColor, lineTree } from '@psc/devices';

/**
 * Lines of research (0.61): a starting stack and the stacks that came from it (see `lineTree`). Each batch is in the line of the
 * stack it was started from (`snapshot.source`), at its best device. The Lab page shows the lines each person picks; My progress
 * the lines of the person's own batches (`personLines`). The owner of a stack where it branches picks which stack continues; the
 * owner of a line's starting stack names it and picks its colour (Richard, 25 Nov).
 */

type StackRow = {
  id: number;
  name: string;
  owner_id: number;
  owner: string;
  visibility: string;
  parent_id: number | null;
  line_next: number | null;
};
export type LineMeta = {
  id: number;
  name: string;
  color: string;
  /** the starting stack's name, which the line has until its owner names it (empty when the viewer cannot open it) */
  stack: string;
  /** the line's starting stack: its owner names the line and picks its colour */
  ownerId: number;
  owner: string;
  /** the starting stack is one the viewer cannot open: the line shows as "Private stack (owner)" */
  hidden: boolean;
  /** a name or colour the owner chose (else the starting stack's name and a colour by its place) */
  custom: { name: boolean; color: boolean };
};

/** Every stack (in the trash too: they keep the chains whole, and their batches still count) sorted into lines. */
export function stackLines() {
  const rows = db
    .prepare(
      `SELECT p.id,p.name,p.owner_id,u.name AS owner,p.visibility,p.parent_id,p.line_next FROM presets p
       JOIN users u ON u.id=p.owner_id WHERE p.segment='stk' ORDER BY p.id`,
    )
    .all() as StackRow[];
  const byId = new Map(rows.map((r) => [r.id, r])),
    tree = lineTree(rows),
    own = new Map(
      (
        db.prepare('SELECT stack_id,name,color FROM stack_lines').all() as {
          stack_id: number;
          name: string | null;
          color: string | null;
        }[]
      ).map((r) => [r.stack_id, r]),
    ),
    ids = [...tree.lines.keys()];
  const meta = (id: number, viewer: { id: number; all?: boolean }): LineMeta => {
    const s = byId.get(id)!,
      o = own.get(id),
      hidden = !canSee(viewer, s);
    return {
      id,
      name: hidden ? `Private stack (${s.owner})` : o?.name || s.name,
      stack: hidden ? '' : s.name,
      color: o?.color || lineColor(ids, id),
      ownerId: s.owner_id,
      owner: s.owner,
      hidden,
      custom: { name: !!o?.name, color: !!o?.color },
    };
  };
  return { tree, byId, meta };
}

type Curve = {
  set_id: number;
  sample: string;
  substrate: string;
  metrics: string;
  use: number | null;
  kind: string | null;
};
type SetRow = {
  id: number;
  name: string;
  date: string;
  created_at: string;
  links: string;
  owner_id: number;
  visibility?: string;
};
export const dayOf = (s: { date: string; created_at: string }) =>
  s.date && /^\d{4}-\d{2}-\d{2}$/.test(s.date) ? s.date : s.created_at.slice(0, 10);
export const median = (a: number[]) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The device that counts in each set: its best counted pixel (as the Overview counts: ok, not left out, check sweeps only if ticked in). */
function devicesOf(curves: Curve[]) {
  const by = new Map<string, number>();
  for (const c of curves) {
    const m = JSON.parse(c.metrics);
    if (m.status !== 'ok' || c.use === 0 || (c.kind && c.use !== 1) || !Number.isFinite(m.pce)) continue;
    const k = `${c.set_id}|${c.sample}|${c.substrate}`;
    by.set(k, Math.max(by.get(k) ?? 0, m.pce));
  }
  return by;
}

export type Top = { pce: number; setId: number; set: string; sample: string; substrate: string; day: string };
export type Group = { kind: 'batch' | 'set'; id: number; day: string; pces: number[]; top: Top };

/**
 * The batch a device counts for: the one its sample is linked to, else its own measurement (0.60). Lists of best devices keep one
 * per key (0.61.1, the group's feedback), so one good batch does not fill the list with its own devices.
 */
export function batchKey(s: { id: number; links?: string | null }, sample: string) {
  const link = (JSON.parse(s.links || '{}') as Record<string, { kind: string; id: number } | null>)[sample];
  return link?.kind === 'batch' ? 'b' + link.id : 's' + s.id;
}

/** The best devices, one per batch (`batchKey`), best first, at most `n`. */
export function onePerBatch<T>(devs: T[], pce: (d: T) => number, key: (d: T) => string, n: number) {
  const seen = new Set<string>(),
    out: T[] = [];
  for (const d of [...devs].sort((a, b) => pce(b) - pce(a))) {
    const k = key(d);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(d);
    if (out.length === n) break;
  }
  return out;
}

/**
 * Devices grouped by the batch their sample is linked to; devices linked to no batch by their measurement (0.60, My progress), so
 * nothing measured is left off a chart. The day is the first measurement's.
 */
export function groupDevices(sets: SetRow[]) {
  const curves = sets.length
    ? (db
        .prepare(
          `SELECT set_id,sample,substrate,metrics,use,kind FROM iv_curves WHERE set_id IN (${sets.map(() => '?').join(',')})`,
        )
        .all(...sets.map((s) => s.id)) as Curve[])
    : [];
  const dev = devicesOf(curves),
    setOf = new Map(sets.map((s) => [s.id, s])),
    groups = new Map<string, Group>();
  for (const [k, pce] of dev) {
    const [sid, sample, substrate] = k.split('|'),
      s = setOf.get(+sid)!,
      key = batchKey(s, sample),
      batch = key[0] === 'b',
      day = dayOf(s),
      top: Top = { pce, setId: s.id, set: s.name, sample, substrate, day };
    const g = groups.get(key);
    if (!g) groups.set(key, { kind: batch ? 'batch' : 'set', id: +key.slice(1), day, pces: [pce], top });
    else {
      g.pces.push(pce);
      if (day < g.day) g.day = day;
      if (pce > g.top.pce) g.top = top;
    }
  }
  return { dev, groups };
}

type BatchRow = {
  id: number;
  name: string;
  owner_id: number;
  owner: string;
  visibility: string;
  source: number | null;
};
const batchRows = () =>
  db
    .prepare(
      `SELECT b.id,b.name,b.owner_id,u.name AS owner,b.visibility,json_extract(b.snapshot,'$.source') AS source
       FROM batches b JOIN users u ON u.id=b.owner_id WHERE b.deleted_at IS NULL`,
    )
    .all() as BatchRow[];

/** A batch on a line's chart. */
export type LinePoint = {
  batch: number;
  name: string;
  owner: string;
  day: string;
  best: number;
  median: number | null;
  devices: number;
  /** the stack it was started from, and the line that stack is in */
  stack: number | null;
  line: number | null;
  top: Top;
};

/**
 * The Lab page's lines: every line with a batch the viewer may see (shared ones and their own; everything for those who see
 * everything, as the rest of the Lab page), each with those batches at their best device.
 */
export function labLines(viewer: { id: number; all?: boolean }, seeAll: boolean) {
  const visible = (r: { owner_id: number; visibility: string }) =>
    seeAll || r.visibility === 'shared' || r.owner_id === viewer.id;
  const sets = (
    db
      .prepare(
        'SELECT id,name,date,created_at,links,owner_id,visibility FROM iv_sets WHERE deleted_at IS NULL AND stability_of IS NULL',
      )
      .all() as SetRow[]
  ).filter((s) => visible({ owner_id: s.owner_id, visibility: s.visibility ?? 'private' }));
  const { groups } = groupDevices(sets),
    { tree, meta } = stackLines(),
    points: LinePoint[] = [];
  for (const b of batchRows()) {
    if (!visible(b)) continue;
    const g = groups.get('b' + b.id),
      line = b.source != null ? (tree.lineOf.get(b.source) ?? null) : null;
    if (!g || line == null) continue;
    points.push(pointOf(b, g, line));
  }
  const ids = [...new Set(points.map((p) => p.line!))];
  return {
    lines: ids.map((id) => ({ ...meta(id, viewer), last: max(points.filter((p) => p.line === id).map((p) => p.day)) })),
    points: points.sort((a, b) => a.day.localeCompare(b.day)),
  };
}
/**
 * The lab screen's fourth screen (0.61.2, the group's feedback): the lines an admin picked in Display mode, with shared batches
 * only (the TV is not signed in), and each line's best device with its curves for the J–V figure. Until an admin picks, the
 * three lines measured most recently, as the Lab page.
 */
export function screenLines(picked: number[] | null) {
  const all = labLines({ id: 0 }, false),
    latest = [...all.lines]
      .sort((a, b) => b.last.localeCompare(a.last))
      .slice(0, 3)
      .map((l) => l.id),
    ids = (picked ?? latest).filter((id) => all.lines.some((l) => l.id === id));
  const lines = ids.map((id) => all.lines.find((l) => l.id === id)!),
    points = all.points.filter((p) => p.line != null && ids.includes(p.line));
  const curvesOf = db.prepare(
    'SELECT id,sample,substrate,scan,pixel,dir,data,metrics,use,kind FROM iv_curves WHERE set_id=? AND sample=? AND substrate=?',
  );
  const best = lines.flatMap((l) => {
    const p = points
      .filter((x) => x.line === l.id)
      .reduce<LinePoint | null>((a, x) => (!a || x.best > a.best ? x : a), null);
    if (!p) return [];
    // the device's best counted scan, both directions of that scan (as the J–V figures everywhere)
    const cs = (curvesOf.all(p.top.setId, p.top.sample, p.top.substrate) as any[]).map((c) => ({
      ...c,
      m: JSON.parse(c.metrics),
    }));
    const top = cs
      .filter((c) => c.m.status === 'ok' && c.use !== 0 && (!c.kind || c.use === 1))
      .reduce<any>((a, c) => (!a || c.m.pce > a.m.pce ? c : a), null);
    if (!top) return [];
    return [
      {
        line: l.id,
        pce: top.m.pce,
        voc: top.m.voc,
        jsc: top.m.jsc,
        ff: top.m.ff,
        owner: p.owner,
        batch: p.name,
        day: p.day,
        curves: cs
          .filter((c) => c.pixel === top.pixel && c.scan === top.scan)
          .map((c) => {
            const d = JSON.parse(c.data);
            return {
              id: c.id,
              sample: c.sample,
              substrate: c.substrate,
              scan: c.scan,
              pixel: c.pixel,
              dir: c.dir,
              V: d.V,
              J: d.J,
              m: c.m,
              use: c.use === null ? null : !!c.use,
              kind: c.kind ?? null,
            };
          }),
      },
    ];
  });
  return { lines, points, best, picked: picked !== null };
}
const max = (a: string[]) => a.reduce((m, x) => (x > m ? x : m), '');
const pointOf = (
  b: { id: number; name: string; owner: string; source: number | null },
  g: Group,
  line: number | null,
) => ({
  batch: b.id,
  name: b.name,
  owner: b.owner,
  day: g.day,
  best: Math.max(...g.pces),
  median: median(g.pces),
  devices: g.pces.length,
  stack: b.source,
  line,
  top: g.top,
});

/**
 * A person's lines (My progress): the lines their own batches are in, with only their batches (Richard: lines shared across people
 * are for groups, 0.63). Names as that person may see them, since the page is theirs.
 */
export function personLines(uid: number, batchIds: number[]) {
  const { tree, meta } = stackLines(),
    src = new Map(batchRows().map((b) => [b.id, b.source])),
    lineOfBatch = new Map<number, number | null>();
  for (const id of batchIds) {
    const s = src.get(id);
    lineOfBatch.set(id, s != null ? (tree.lineOf.get(s) ?? null) : null);
  }
  const ids = [...new Set([...lineOfBatch.values()].filter((x): x is number => x != null))];
  return { lineOfBatch, lines: ids.map((id) => meta(id, { id: uid })) };
}

/**
 * A group's lines (0.63): the lines of research the group follows (picked by its members, Richard), with the members' batches in
 * them, each with its owner. `offered`: every line a member has a batch in, for the members to pick from. Members (and those who see
 * everything) see the members' private work; anyone else only shared work (Richard: "Yes").
 */
export function groupLines(g: GroupScope) {
  const members = new Set(g.members),
    visible = (r: { owner_id: number; visibility: string | null }) =>
      members.has(r.owner_id) && (g.full || r.visibility === 'shared');
  const sets = (
    db
      .prepare(
        'SELECT id,name,date,created_at,links,owner_id,visibility FROM iv_sets WHERE deleted_at IS NULL AND stability_of IS NULL',
      )
      .all() as SetRow[]
  ).filter((s) => visible({ owner_id: s.owner_id, visibility: s.visibility ?? 'private' }));
  const { groups } = groupDevices(sets),
    { tree, meta } = stackLines(),
    all: LinePoint[] = [],
    batches: { id: number; name: string; owner: string; line: number | null }[] = [];
  for (const b of batchRows()) {
    if (!visible(b)) continue;
    const line = b.source != null ? (tree.lineOf.get(b.source) ?? null) : null;
    batches.push({ id: b.id, name: b.name, owner: b.owner, line });
    const gr = groups.get('b' + b.id);
    if (gr && line != null) all.push(pointOf(b, gr, line));
  }
  const pick = db.prepare('SELECT ids FROM group_lines WHERE group_id=?').get(g.id) as { ids: string } | undefined,
    followed = pick ? (JSON.parse(pick.ids) as number[]).filter((id) => tree.lines.has(id)) : [];
  // offered: lines a member has a batch in, measured or not, and those already followed
  const offered = [...new Set([...batches.map((b) => b.line).filter((x): x is number => x != null), ...followed])];
  const points = all.filter((p) => followed.includes(p.line!)).sort((a, b) => a.day.localeCompare(b.day));
  return {
    followed,
    offered: offered
      .map((id) => ({ ...meta(id, g.viewer), last: max(all.filter((p) => p.line === id).map((p) => p.day)) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    lines: followed.map((id) => meta(id, g.viewer)),
    points: points.map((p) => ({ ...p, kind: 'batch' as const, id: p.batch })),
    // the batches in the followed lines, newest first, with their best device when measured
    batches: batches
      .filter((b) => b.line != null && followed.includes(b.line))
      .map((b) => {
        const p = points.find((x) => x.batch === b.id);
        return { ...b, day: p?.day ?? null, best: p?.best ?? null, devices: p?.devices ?? 0 };
      })
      .sort((a, b) => String(b.day ?? '9').localeCompare(String(a.day ?? '9')) || b.id - a.id),
  };
}

/** Min, quartiles, median and max of the device PCEs on one side of a split (null when none was measured). */
function spread(v: number[]) {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b),
    q = (p: number) => {
      const i = (s.length - 1) * p,
        lo = Math.floor(i);
      return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo);
    };
  return { n: s.length, min: s[0], q1: q(0.25), median: q(0.5), q3: q(0.75), max: s[s.length - 1] };
}

/**
 * Where lines of research split (0.62, Lab manager, Richard: "Variation I meant the modification on devices, what makes a line
 * split into two, but adding a spread bar would be interesting"): each line that started from a stack of another line, newest first,
 * at most `n`. Before: the devices of the batches made from the stack it came from; after: the devices of the new line's batches.
 * What changed is read by the page (the two stacks' recipes, as the lines chart's hover). Every batch counts: only those who see
 * everything open this page.
 */
export function lineSplits(viewer: { id: number; all?: boolean }, n = 10) {
  const { tree, byId, meta } = stackLines();
  // newest first: stacks have no creation date, but their ids grow as they are made
  const starts = [...tree.lines.keys()]
    .map((id) => ({ id, parent: byId.get(id)!.parent_id }))
    .filter((x): x is { id: number; parent: number } => x.parent != null && x.parent !== x.id && byId.has(x.parent))
    .sort((a, b) => b.id - a.id)
    .slice(0, n);
  if (!starts.length) return [];
  const sets = db
    .prepare(
      'SELECT id,name,date,created_at,links,owner_id,visibility FROM iv_sets WHERE deleted_at IS NULL AND stability_of IS NULL',
    )
    .all() as SetRow[];
  const { groups } = groupDevices(sets),
    batches = batchRows(),
    pcesOf = (stacks: Set<number>) => {
      const bs = batches.filter((b) => b.source != null && stacks.has(b.source));
      const v = bs.flatMap((b) => groups.get('b' + b.id)?.pces ?? []);
      const days = bs.map((b) => groups.get('b' + b.id)?.day).filter((d): d is string => !!d);
      return { batches: days.length, first: days.sort()[0] ?? null, spread: spread(v) };
    };
  return starts.map(({ id, parent }) => {
    const p = byId.get(parent)!,
      s = byId.get(id)!,
      from = tree.lineOf.get(parent)!;
    return {
      from: meta(from, viewer),
      to: meta(id, viewer),
      parent: { id: parent, name: canSee(viewer, p) ? p.name : `Private stack (${p.owner})` },
      stack: { id, name: canSee(viewer, s) ? s.name : `Private stack (${s.owner})`, owner: s.owner },
      before: pcesOf(new Set([parent])),
      after: pcesOf(new Set(tree.lines.get(id) ?? [id])),
    };
  });
}

const Pick = z.object({ ids: z.array(z.number().int().positive()).max(200) });
const Own = z.object({
  name: z.string().trim().max(80).nullable().optional(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .nullable()
    .optional(),
});
const Next = z.object({ next: z.number().int().positive() });

export function registerLines(app: FastifyInstance, auth: (need?: any) => any, bad: (reply: any, p: any) => any) {
  /** The Lab page's lines, and which the viewer shows (null: not chosen yet, so the page shows the latest ones). */
  app.get('/api/lines', { preHandler: auth() }, async (req: any) => {
    const u = req.user,
      seeAll = u.role === 'admin' || !!u.manager || !!u.professor;
    const pick = db.prepare('SELECT ids FROM line_picks WHERE user_id=?').get(u.id) as { ids: string } | undefined;
    return { ...labLines(u, seeAll), shown: pick ? (JSON.parse(pick.ids) as number[]) : null };
  });
  /** Where lines split (0.62): the Lab manager page, for those who see everything. */
  app.get('/api/lines/splits', { preHandler: auth() }, async (req: any, reply) => {
    const u = req.user;
    if (!(u.role === 'admin' || u.manager || u.professor))
      return reply.code(403).send({ error: 'only admins, professors and Lab managers' });
    return lineSplits(u);
  });
  /** Display mode's settings (admins): the lines the fourth screen can show, those with a shared batch (0.61.2). */
  app.get('/api/lines/screen', { preHandler: auth(true) }, async () =>
    labLines({ id: 0 }, false).lines.sort((a, b) => a.name.localeCompare(b.name)),
  );
  app.put('/api/lines/shown', { preHandler: auth() }, async (req: any, reply) => {
    const p = Pick.safeParse(req.body);
    if (!p.success) return bad(reply, p);
    db.prepare(
      'INSERT INTO line_picks(user_id,ids) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET ids=excluded.ids',
    ).run(req.user.id, JSON.stringify([...new Set(p.data.ids)]));
    return { ok: true };
  });
  /** A line's name and colour, by the owner of its starting stack; null puts back the starting stack's name or the usual colour. */
  app.put('/api/lines/:id', { preHandler: auth() }, async (req: any, reply) => {
    const p = Own.safeParse(req.body);
    if (!p.success) return bad(reply, p);
    const id = +req.params.id,
      { tree, byId } = stackLines();
    if (!tree.lines.has(id)) return reply.code(404).send({ error: 'no such line' });
    if (byId.get(id)!.owner_id !== req.user.id)
      return reply.code(403).send({ error: `only ${byId.get(id)!.owner} names this line and picks its colour` });
    const was = (db.prepare('SELECT name,color FROM stack_lines WHERE stack_id=?').get(id) as
      { name: string | null; color: string | null } | undefined) ?? { name: null, color: null };
    const name = p.data.name === undefined ? was.name : p.data.name || null,
      color = p.data.color === undefined ? was.color : p.data.color?.toLowerCase() || null;
    if (!name && !color) db.prepare('DELETE FROM stack_lines WHERE stack_id=?').run(id);
    else
      db.prepare(
        'INSERT INTO stack_lines(stack_id,name,color) VALUES(?,?,?) ON CONFLICT(stack_id) DO UPDATE SET name=excluded.name, color=excluded.color',
      ).run(id, name, color);
    return stackLines().meta(id, req.user);
  });
  /** The lines a group follows (0.63): any member picks them (Richard: "Group pick which line of research to follow"). */
  app.put('/api/groups/:id/lines', { preHandler: auth() }, async (req: any, reply) => {
    const p = Pick.safeParse(req.body);
    if (!p.success) return bad(reply, p);
    const a = groupAccess(req.user, +req.params.id);
    if (!a?.sees) return reply.code(404).send({ error: 'not found' });
    if (!a.member) return reply.code(403).send({ error: 'only members choose the lines a group follows' });
    db.prepare(
      'INSERT INTO group_lines(group_id,ids) VALUES(?,?) ON CONFLICT(group_id) DO UPDATE SET ids=excluded.ids',
    ).run(a.group.id, JSON.stringify([...new Set(p.data.ids)]));
    return { ok: true };
  });
  /** Which stack made from this one continues its line: chosen by the owner of this stack (Richard, 25 Nov). */
  app.put('/api/presets/:id/line', { preHandler: auth() }, async (req: any, reply) => {
    const p = Next.safeParse(req.body);
    if (!p.success) return bad(reply, p);
    const id = +req.params.id,
      { tree, byId } = stackLines(),
      s = byId.get(id);
    if (!s) return reply.code(404).send({ error: 'not found' });
    if (s.owner_id !== req.user.id)
      return reply.code(403).send({ error: `only ${s.owner}, who owns this stack, chooses which continues its line` });
    if (!(tree.kids.get(id) ?? []).includes(p.data.next))
      return reply.code(400).send({ error: 'that stack was not made from this one' });
    db.prepare('UPDATE presets SET line_next=? WHERE id=?').run(p.data.next, id);
    return { ok: true };
  });
}
