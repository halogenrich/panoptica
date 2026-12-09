import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, tx } from './db.js';
import { addCoreItem, modules } from './modules.js';
import { notify } from './social.js';

/**
 * Groups (0.63, Richard: "a student creates a group and invites people, who accept or decline; a page per group"): people who work
 * and present together, such as the five evaporating the perovskite layer. Anyone signed in creates one; any member invites
 * (Richard: "Any member can invite"); the creator (the owner) renames it, removes members, hands it over or moves it to the trash;
 * any member leaves. A group is seen by its members and the people invited, by everyone when it is public ('shared'), and by those
 * who see everything (admins, professors, Lab managers). Members see each other's private work on the group's page; anyone else,
 * even on a public group, sees only shared work (Richard: "Yes"). Which work: the lines of research the group follows, picked by
 * its members (Richard: "Group pick which line of research to follow"); the module keeps them.
 */

export type GroupRow = {
  id: number;
  owner_id: number;
  name: string;
  about: string;
  color: string;
  visibility: 'private' | 'shared';
  created_at: string;
};
type Viewer = { id: number; role: string; manager?: boolean; professor?: boolean };
/** Sees every group, as everything else (the dashboard's rule, 0.60). */
const seesAll = (u: { role: string; manager?: boolean; professor?: boolean }) =>
  u.role === 'admin' || !!u.manager || !!u.professor;
type MemberRow = { user_id: number; state: 'invited' | 'member'; invited_by: number | null; at: string };

const groupRow = (id: number) =>
  db.prepare('SELECT * FROM lab_groups WHERE id=? AND deleted_at IS NULL').get(id) as GroupRow | undefined;
const memberRows = (id: number) =>
  db.prepare('SELECT user_id,state,invited_by,at FROM group_members WHERE group_id=?').all(id) as MemberRow[];

/** What one person may do with a group: see it, see its members' private work, invite and pick lines, manage it. */
export function groupAccess(u: Viewer, id: number) {
  const g = groupRow(id);
  if (!g) return null;
  const rows = memberRows(id),
    mine = rows.find((r) => r.user_id === u.id),
    member = mine?.state === 'member',
    all = seesAll(u);
  return {
    group: g,
    members: rows.filter((r) => r.state === 'member').map((r) => r.user_id),
    invited: mine?.state === 'invited',
    member,
    owner: g.owner_id === u.id,
    /** the page opens: members, people invited, everyone when public, those who see everything */
    sees: member || !!mine || g.visibility === 'shared' || all,
    /** the members' private work shows: to members, and to those who see everything anyway */
    full: member || all,
  };
}

/**
 * Two people share a group as members (0.63): what the group's page lists (private batches and measurements of the members) opens
 * for the other members, as a progress page's does for a supervisor (0.61.1).
 */
export const shareGroup = (a: number, b: number) =>
  a === b ||
  !!db
    .prepare(
      `SELECT 1 FROM group_members x JOIN group_members y ON y.group_id=x.group_id JOIN lab_groups g ON g.id=x.group_id
       WHERE x.user_id=? AND y.user_id=? AND x.state='member' AND y.state='member' AND g.deleted_at IS NULL LIMIT 1`,
    )
    .get(a, b);

/** A group in the trash (0.63): kind 'group'; its members and their invitations come back with it. */
addCoreItem({
  kind: 'group',
  module: 'core',
  table: 'lab_groups',
  cols: 'name',
  describe: (r) => ({ name: r.name, type: 'Group', link: { view: 'groups', id: r.id } }),
});

const people = () =>
  new Map(
    (
      db.prepare('SELECT id,name,username,photo_v AS photoV,deleted,active FROM users').all() as {
        id: number;
        name: string;
        username: string;
        photoV: number | null;
        deleted: number;
        active: number;
      }[]
    ).map((p) => [p.id, p]),
  );

/** A group as lists and its page show it: members first (the owner first among them), then the people invited. */
function shape(g: GroupRow, u: Viewer, who = people()) {
  const rows = memberRows(g.id),
    me = rows.find((r) => r.user_id === u.id),
    name = (id: number | null) => (id == null ? '' : (who.get(id)?.name ?? 'someone'));
  const list = rows
    .filter((r) => who.get(r.user_id) && !who.get(r.user_id)!.deleted)
    .map((r) => {
      const p = who.get(r.user_id)!;
      return {
        id: p.id,
        name: p.name,
        username: p.username,
        photoV: p.photoV ?? undefined,
        state: r.state,
        owner: p.id === g.owner_id,
        invitedBy: r.state === 'invited' ? name(r.invited_by) : undefined,
      };
    })
    .sort(
      (a, b) =>
        +(a.state === 'invited') - +(b.state === 'invited') || +b.owner - +a.owner || a.name.localeCompare(b.name),
    );
  return {
    id: g.id,
    name: g.name,
    about: g.about,
    color: g.color,
    public: g.visibility === 'shared',
    ownerId: g.owner_id,
    owner: name(g.owner_id),
    created: g.created_at,
    members: list,
    me: me?.state ?? null,
    invitedBy: me?.state === 'invited' ? name(me.invited_by) : undefined,
  };
}

const GroupIn = z.object({
  name: z.string().trim().min(1, 'give the group a name').max(80),
  about: z.string().trim().max(400).optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i, 'pick a colour'),
  public: z.boolean().optional(),
  invite: z.array(z.number().int().positive()).max(200).optional(),
});
const GroupPatch = z.object({
  name: z.string().trim().min(1, 'give the group a name').max(80).optional(),
  about: z.string().trim().max(400).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i, 'pick a colour')
    .optional(),
  public: z.boolean().optional(),
  /** hand the group over to another member */
  owner: z.number().int().positive().optional(),
});
const Invite = z.object({ ids: z.array(z.number().int().positive()).min(1, 'choose someone to invite').max(200) });
const Answer = z.object({ accept: z.boolean() });

export function registerGroups(app: FastifyInstance, auth: (need?: any) => any, bad: (reply: any, p: any) => any) {
  const ago30 = () => new Date(Date.now() - 30 * 864e5);
  /** Invites people who are not in the group yet (active accounts only); tells each one. */
  const invite = (g: GroupRow, by: { id: number; name: string }, ids: number[]) => {
    const have = new Set(memberRows(g.id).map((r) => r.user_id)),
      ok = new Set(
        (db.prepare('SELECT id FROM users WHERE deleted=0 AND active=1').all() as { id: number }[]).map((r) => r.id),
      ),
      fresh = [...new Set(ids)].filter((id) => ok.has(id) && !have.has(id) && id !== by.id);
    const ins = db.prepare("INSERT INTO group_members(group_id,user_id,state,invited_by) VALUES(?,?,'invited',?)");
    for (const id of fresh) ins.run(g.id, id, by.id);
    notify(fresh, 'group', `${by.name} invited you to the group ${g.name}`, { view: 'groups', id: g.id }, by.name);
    return fresh.length;
  };

  /** The groups the viewer sees, each with what its members did in the last 30 days (the modules' numbers). */
  app.get('/api/groups', { preHandler: auth() }, async (req: any) => {
    const u = req.user,
      all = seesAll(u),
      who = people();
    const rows = (
      db.prepare('SELECT * FROM lab_groups WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE').all() as GroupRow[]
    ).filter((g) => all || g.visibility === 'shared' || memberRows(g.id).some((r) => r.user_id === u.id));
    const to = new Date(),
      from = ago30();
    return {
      groups: rows.map((g) => {
        const s = shape(g, u, who),
          ids = new Set(s.members.filter((m) => m.state === 'member').map((m) => m.id)),
          full = s.me === 'member' || all;
        const m: Record<string, unknown> = {};
        for (const x of modules())
          if (x.overview) {
            const { people: _, ...rest } = x.overview.period({
              from,
              to,
              unit: 'month',
              inScope: (id) => ids.has(id),
              users: s.members.filter((p) => ids.has(p.id)).map((p) => ({ id: p.id, name: p.name })),
              viewer: u.id,
              seeAll: full,
            });
            m[x.id] = rest;
          }
        return { ...s, m };
      }),
    };
  });

  /** One group's page: the group, its members' equipment time (all time) and each module's part (the lines it follows). */
  app.get('/api/groups/:id', { preHandler: auth() }, async (req: any, reply) => {
    const a = groupAccess(req.user, +req.params.id);
    if (!a?.sees) return reply.code(404).send({ error: 'not found' });
    const ids = a.members;
    const hours = ids.length
      ? db
          .prepare(
            `SELECT e.name, e.color, SUM((julianday(k.end) - julianday(k.start)) * 24) AS hours, COUNT(*) AS n FROM bookings k
             JOIN equipment e ON e.id=k.equipment_id WHERE k.user_id IN (${ids.map(() => '?').join(',')}) AND k.start < ?
             GROUP BY e.id ORDER BY hours DESC`,
          )
          .all(...ids, new Date().toISOString())
      : [];
    const m: Record<string, unknown> = {};
    for (const x of modules())
      if (x.overview?.group)
        m[x.id] = x.overview.group({ id: a.group.id, members: ids, viewer: req.user, full: a.full });
    return { ...shape(a.group, req.user), full: a.full, hours, m };
  });

  app.post('/api/groups', { preHandler: auth() }, async (req: any, reply) => {
    const p = GroupIn.safeParse(req.body);
    if (!p.success) return bad(reply, p);
    const u = req.user,
      d = p.data;
    const id = tx(() => {
      const r = db
        .prepare('INSERT INTO lab_groups(owner_id,name,about,color,visibility) VALUES(?,?,?,?,?)')
        .run(u.id, d.name, d.about ?? '', d.color.toLowerCase(), d.public ? 'shared' : 'private');
      const gid = Number(r.lastInsertRowid);
      db.prepare("INSERT INTO group_members(group_id,user_id,state) VALUES(?,?,'member')").run(gid, u.id);
      if (d.invite?.length) invite(groupRow(gid)!, u, d.invite);
      return gid;
    });
    return shape(groupRow(id)!, u);
  });
  /** Name, description, colour, public or private, and handing over: the owner (admins too, so a group is never stuck). */
  app.patch('/api/groups/:id', { preHandler: auth() }, async (req: any, reply) => {
    const p = GroupPatch.safeParse(req.body);
    if (!p.success) return bad(reply, p);
    const a = groupAccess(req.user, +req.params.id);
    if (!a?.sees) return reply.code(404).send({ error: 'not found' });
    if (!a.owner && req.user.role !== 'admin')
      return reply.code(403).send({ error: 'only the person who runs the group changes it' });
    const d = p.data,
      g = a.group;
    if (d.owner !== undefined && !a.members.includes(d.owner))
      return reply.code(400).send({ error: 'hand the group over to one of its members' });
    db.prepare('UPDATE lab_groups SET name=?, about=?, color=?, visibility=?, owner_id=? WHERE id=?').run(
      d.name ?? g.name,
      d.about ?? g.about,
      (d.color ?? g.color).toLowerCase(),
      d.public === undefined ? g.visibility : d.public ? 'shared' : 'private',
      d.owner ?? g.owner_id,
      g.id,
    );
    if (d.owner !== undefined && d.owner !== g.owner_id)
      notify(
        [d.owner],
        'group',
        `${req.user.name} handed the group ${d.name ?? g.name} over to you`,
        { view: 'groups', id: g.id },
        req.user.name,
      );
    return shape(groupRow(g.id)!, req.user);
  });
  app.delete('/api/groups/:id', { preHandler: auth() }, async (req: any, reply) => {
    const a = groupAccess(req.user, +req.params.id);
    if (!a?.sees) return reply.code(404).send({ error: 'not found' });
    if (!a.owner && req.user.role !== 'admin')
      return reply.code(403).send({ error: 'only the person who runs the group moves it to the trash' });
    db.prepare('UPDATE lab_groups SET deleted_at=? WHERE id=?').run(new Date().toISOString(), a.group.id);
    return { ok: true, trash: true };
  });
  /** Any member invites (Richard: "Any member can invite"). */
  app.post('/api/groups/:id/invite', { preHandler: auth() }, async (req: any, reply) => {
    const p = Invite.safeParse(req.body);
    if (!p.success) return bad(reply, p);
    const a = groupAccess(req.user, +req.params.id);
    if (!a?.sees) return reply.code(404).send({ error: 'not found' });
    if (!a.member) return reply.code(403).send({ error: 'only members invite people' });
    return { invited: invite(a.group, req.user, p.data.ids) };
  });
  /** The person invited accepts or declines; whoever invited them is told. */
  app.post('/api/groups/:id/answer', { preHandler: auth() }, async (req: any, reply) => {
    const p = Answer.safeParse(req.body);
    if (!p.success) return bad(reply, p);
    const a = groupAccess(req.user, +req.params.id);
    if (!a?.sees) return reply.code(404).send({ error: 'not found' });
    if (!a.invited)
      return reply.code(400).send({ error: a.member ? 'you are already in this group' : 'no invitation' });
    const row = memberRows(a.group.id).find((r) => r.user_id === req.user.id)!;
    if (p.data.accept)
      db.prepare("UPDATE group_members SET state='member', at=? WHERE group_id=? AND user_id=?").run(
        new Date().toISOString(),
        a.group.id,
        req.user.id,
      );
    else db.prepare('DELETE FROM group_members WHERE group_id=? AND user_id=?').run(a.group.id, req.user.id);
    const tell = row.invited_by != null && row.invited_by !== req.user.id ? [row.invited_by] : [a.group.owner_id];
    notify(
      tell.filter((id) => id !== req.user.id),
      'group',
      `${req.user.name} ${p.data.accept ? 'joined' : 'declined to join'} the group ${a.group.name}`,
      { view: 'groups', id: a.group.id },
      req.user.name,
    );
    return { ok: true };
  });
  /**
   * Someone leaves the group, or is taken out of it: anyone leaves (the owner hands the group over first); the owner removes
   * members and takes back invitations; whoever invited someone takes their invitation back.
   */
  app.delete('/api/groups/:id/members/:uid', { preHandler: auth() }, async (req: any, reply) => {
    const a = groupAccess(req.user, +req.params.id);
    if (!a?.sees) return reply.code(404).send({ error: 'not found' });
    const uid = +req.params.uid,
      row = memberRows(a.group.id).find((r) => r.user_id === uid);
    if (!row) return reply.code(404).send({ error: 'not in this group' });
    const self = uid === req.user.id;
    if (uid === a.group.owner_id)
      return reply.code(400).send({
        error:
          a.members.length > 1
            ? 'hand the group over to another member before leaving it'
            : 'you are its only member: move the group to the trash instead',
      });
    if (!self && !a.owner && req.user.role !== 'admin' && !(row.state === 'invited' && row.invited_by === req.user.id))
      return reply.code(403).send({ error: 'only the person who runs the group removes people' });
    db.prepare('DELETE FROM group_members WHERE group_id=? AND user_id=?').run(a.group.id, uid);
    if (!self && row.state === 'member')
      notify(
        [uid],
        'group',
        `${req.user.name} took you out of the group ${a.group.name}`,
        { view: 'groups', id: null },
        req.user.name,
      );
    return { ok: true };
  });
}
