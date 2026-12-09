import { useContext, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import Avatar from '../lib/Avatar';
import { useRefresh } from '../lib/trash';
import { useItemRoute } from '../lib/route';
import { Seg } from '../lib/ui';
import { MeCtx } from '../ctx';
import { Dialog } from './common';
import { More, hrs, plural } from './overview/parts';
import { seesAll, type Part } from './Overview';
import type { GroupHead, Open } from '../modules/types';

/**
 * Overview › Groups (0.63, Richard: "a student creates a group and invites people, who accept or decline; a page per group"):
 * people who work and present together. The list: invitations first, then the viewer's groups, then public ones (and, for those
 * who see everything, the rest). A group's page: its members, the lines of research it follows (a module's part, picked by its
 * members), their equipment time, and the group's slides. Members see each other's private work there; anyone else only shared work.
 */

type Member = {
  id: number;
  name: string;
  username: string;
  photoV?: number;
  state: 'invited' | 'member';
  owner: boolean;
  invitedBy?: string;
};
export type Group = {
  id: number;
  name: string;
  about: string;
  color: string;
  public: boolean;
  ownerId: number;
  owner: string;
  members: Member[];
  /** the viewer: a member, invited, or neither */
  me: 'member' | 'invited' | null;
  invitedBy?: string;
  m: Record<string, any>;
};
type Page = Group & { full: boolean; hours: { name: string; color: string; hours: number; n: number }[] };
type Person = { id: number; name: string; username: string; photoV?: number };

/** A group's colour is a bar under its name (the house rule for an item's colour). */
const GroupName = ({ g }: { g: { name: string; color: string } }) => (
  <span className="group-name" style={{ '--c': g.color } as React.CSSProperties}>
    {g.name}
  </span>
);
const members = (g: Group) => g.members.filter((m) => m.state === 'member');

/** Up to five faces, then "+N". */
function Faces({ list }: { list: Person[] }) {
  return (
    <span className="group-faces" aria-label={list.map((p) => p.name).join(', ')}>
      {list.slice(0, 5).map((p) => (
        <Avatar key={p.id} id={p.id} name={p.name} photoV={p.photoV} size={26} />
      ))}
      {list.length > 5 && <span className="group-more">+{list.length - 5}</span>}
    </span>
  );
}

// ------------------------------------------------------------------ the list
export function Groups({ parts, id, open }: { parts: Part[]; id: number | null; open: Open }) {
  return id ? (
    <GroupPage id={id} parts={parts} open={open} />
  ) : (
    <GroupList parts={parts} onOpen={(g) => open('groups', g)} />
  );
}

function GroupList({ parts, onOpen }: { parts: Part[]; onOpen: (id: number) => void }) {
  const [list, setList] = useState<Group[] | null>(null),
    [err, setErr] = useState(''),
    [making, setMaking] = useState(false),
    { me } = useContext(MeCtx);
  const load = () =>
    api<{ groups: Group[] }>('/groups')
      .then((r) => setList(r.groups))
      .catch((e) => setErr(e.message));
  useEffect(() => {
    load();
  }, []);
  useRefresh(load, ['groups', 'batches', 'iv']);
  if (err) return <p className="err">{err}</p>;
  if (!list) return <p className="mut">Loading…</p>;
  const invites = list.filter((g) => g.me === 'invited'),
    mine = list.filter((g) => g.me === 'member'),
    open = list.filter((g) => !g.me && g.public),
    rest = list.filter((g) => !g.me && !g.public);
  const sections: [string, Group[], string][] = [
    ['Your groups', mine, ''],
    ['Public groups', open, 'quiet'],
    ['Other groups', rest, 'quiet'],
  ];
  const doing = (g: Group) =>
    parts.flatMap((x) => (g.m[x.id]?.lab ? x.doing(g.m[x.id].lab) : [])).join(' · ') || 'Nothing in the last 30 days';
  return (
    <div className="ov-body">
      <div className="inline group-bar">
        <p className="mut small grow">
          A group gathers people who work and present together.{' '}
          {seesAll(me) ? 'You see every group.' : 'You see your groups and the public ones.'}
        </p>
        <button className="btn" onClick={() => setMaking(true)}>
          New group
        </button>
      </div>
      {invites.length > 0 && (
        <section className="ov-sec">
          <h4 className="ov-h">
            Invitations <span className="mut">{invites.length}</span>
          </h4>
          <div className="ov-people">
            {invites.map((g) => (
              <Invitation key={g.id} g={g} onOpen={() => onOpen(g.id)} onDone={load} />
            ))}
          </div>
        </section>
      )}
      {!list.length && <p className="mut">No groups yet. Create one and invite the people you work with.</p>}
      {sections
        .filter(([, gs]) => gs.length)
        .map(([title, gs, cls]) => (
          <section key={title} className="ov-sec">
            <h4 className="ov-h">
              {title} <span className="mut">{gs.length}</span>
            </h4>
            <div className={'ov-people ' + cls}>
              {gs.map((g) => (
                <button key={g.id} className="ov-pcard group-card" onClick={() => onOpen(g.id)}>
                  <span className="ov-pcard-t">
                    <b>
                      <GroupName g={g} />
                    </b>
                    <span className="mut small">
                      {plural(members(g).length, 'member')} · {g.public ? 'public' : 'private'}
                    </span>
                    <span className="ov-pcard-d">{doing(g)}</span>
                  </span>
                  <Faces list={members(g)} />
                  <span className="ov-chev" aria-hidden>
                    ›
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))}
      {list.length > invites.length && <p className="mut small">What each group did in the last 30 days.</p>}
      {making && (
        <GroupForm
          onClose={() => setMaking(false)}
          onSaved={(g) => {
            setMaking(false);
            onOpen(g.id);
          }}
        />
      )}
    </div>
  );
}

/** An invitation: who sent it, the group, Accept and Decline. */
function Invitation({ g, onOpen, onDone }: { g: Group; onOpen: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false),
    [err, setErr] = useState('');
  const answer = (accept: boolean) => {
    setBusy(true);
    api(`/groups/${g.id}/answer`, 'POST', { accept })
      .then(() => (accept ? onOpen() : onDone()))
      .catch((e) => setErr(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="ov-pcard group-invite">
      <span className="ov-pcard-t">
        <button className="link group-invite-name" onClick={onOpen}>
          <GroupName g={g} />
        </button>
        <span className="mut small">
          {g.invitedBy ? `${g.invitedBy} invited you` : 'You are invited'} · {plural(members(g).length, 'member')}
        </span>
        {err && <span className="err small">{err}</span>}
      </span>
      <span className="inline">
        <button className="btn secondary small-btn" disabled={busy} onClick={() => answer(false)}>
          Decline
        </button>
        <button className="btn small-btn" disabled={busy} onClick={() => answer(true)}>
          Accept
        </button>
      </span>
    </div>
  );
}

// ------------------------------------------------------------------ creating and changing a group
/** People to invite: a search and the matches as toggles (the app's multi-pick: plain text, an accent fill when picked). */
function PeoplePick({ skip, value, on }: { skip: number[]; value: number[]; on: (ids: number[]) => void }) {
  const [people, setPeople] = useState<Person[]>([]),
    [q, setQ] = useState('');
  useEffect(() => {
    api<Person[]>('/people')
      .then(setPeople)
      .catch(() => setPeople([]));
  }, []);
  const shown = useMemo(() => {
    const f = q.trim().toLowerCase(),
      left = people.filter((p) => !skip.includes(p.id));
    return f ? left.filter((p) => p.name.toLowerCase().includes(f) || p.username.toLowerCase().includes(f)) : left;
  }, [people, q, skip]);
  return (
    <div className="group-pick">
      <input
        type="search"
        placeholder="Search people"
        aria-label="Search people"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="people-chips group-pick-list">
        {shown.map((p) => {
          const isOn = value.includes(p.id);
          return (
            <button
              key={p.id}
              type="button"
              className={'chip' + (isOn ? ' on' : '')}
              aria-pressed={isOn}
              onClick={() => on(isOn ? value.filter((x) => x !== p.id) : [...value, p.id])}
            >
              <span className="inline">
                <Avatar id={p.id} name={p.name} photoV={p.photoV} size={22} />
                {p.name}
              </span>
              <span className="mut small">@{p.username}</span>
            </button>
          );
        })}
        {!shown.length && <p className="mut small">{q ? 'Nobody by that name.' : 'Everyone is already in it.'}</p>}
      </div>
    </div>
  );
}

const PALETTE = ['#1b4f9c', '#0f8b5f', '#d7263d', '#e08e0b', '#7b3fa0', '#0e9aa7', '#a15c2a', '#c2185b'];

/** New group, or the owner changing one: name, description, colour, private or public; people to invite (new only). */
function GroupForm({ g, onClose, onSaved }: { g?: Page; onClose: () => void; onSaved: (g: Group) => void }) {
  const [name, setName] = useState(g?.name ?? ''),
    [about, setAbout] = useState(g?.about ?? ''),
    [color, setColor] = useState(g?.color ?? PALETTE[Math.floor(Math.random() * PALETTE.length)]),
    [vis, setVis] = useState<'private' | 'public'>(g?.public ? 'public' : 'private'),
    [invite, setInvite] = useState<number[]>([]),
    [owner, setOwner] = useState(g?.ownerId ?? 0),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState(false),
    { me } = useContext(MeCtx);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    const body = { name, about, color, public: vis === 'public' };
    (g
      ? api<Group>('/groups/' + g.id, 'PATCH', { ...body, ...(owner !== g.ownerId ? { owner } : {}) })
      : api<Group>('/groups', 'POST', { ...body, invite })
    )
      .then(onSaved)
      .catch((x) => setErr(x.message))
      .finally(() => setBusy(false));
  };
  const trash = () => {
    if (!g) return;
    setBusy(true);
    api('/groups/' + g.id, 'DELETE')
      .then(() => onSaved({ ...g, id: 0 }))
      .catch((x) => setErr(x.message))
      .finally(() => setBusy(false));
  };
  const others = g ? members(g).filter((m) => m.id !== g.ownerId) : [];
  return (
    <Dialog title={g ? 'Group' : 'New group'} onClose={onClose}>
      <form className="box-form" onSubmit={save}>
        <div className="inline line-edit-row">
          <input type="color" aria-label="Colour" value={color} onChange={(e) => setColor(e.target.value)} />
          <label className="fld grow">
            <span>Name</span>
            <input autoFocus value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} />
          </label>
        </div>
        <label className="fld">
          <span>Description</span>
          <textarea
            rows={2}
            maxLength={400}
            value={about}
            placeholder="What the group works on"
            onChange={(e) => setAbout(e.target.value)}
          />
        </label>
        <div className="fld">
          <span>Who sees it</span>
          <Seg
            value={vis}
            opts={[
              ['private', 'Private'],
              ['public', 'Public'],
            ]}
            on={setVis}
          />
          <span className="mut small">
            {vis === 'private'
              ? 'Only its members and the people invited.'
              : 'Everyone in the lab. People outside the group see only shared work.'}
          </span>
        </div>
        {!g && (
          <div className="fld">
            <span>Invite{invite.length ? ` (${invite.length})` : ''}</span>
            <PeoplePick skip={[me.id]} value={invite} on={setInvite} />
          </div>
        )}
        {g && others.length > 0 && (
          <label className="fld">
            <span>Runs the group</span>
            <select value={owner} onChange={(e) => setOwner(+e.target.value)}>
              <option value={g.ownerId}>{g.owner}</option>
              {others.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {err && <p className="err small">{err}</p>}
        <div className="dialog-actions">
          {g && (
            <button type="button" className="link danger" disabled={busy} onClick={trash}>
              Move to trash
            </button>
          )}
          <span className="grow" />
          <button type="button" className="link" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" disabled={busy || !name.trim()}>
            {g ? 'Save' : 'Create group'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function InviteForm({ g, onClose }: { g: Page; onClose: () => void }) {
  const [ids, setIds] = useState<number[]>([]),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState(false);
  const send = (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    api(`/groups/${g.id}/invite`, 'POST', { ids })
      .then(onClose)
      .catch((x) => setErr(x.message))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog title={`Invite to ${g.name}`} onClose={onClose}>
      <form className="box-form" onSubmit={send}>
        <PeoplePick skip={g.members.map((m) => m.id)} value={ids} on={setIds} />
        <p className="mut small">Each person gets a notification and joins once they accept.</p>
        {err && <p className="err small">{err}</p>}
        <div className="dialog-actions">
          <button type="button" className="link" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" disabled={busy || !ids.length}>
            {ids.length > 1 ? `Invite ${ids.length} people` : 'Invite'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ a group's page
function GroupPage({ id, parts, open }: { id: number; parts: Part[]; open: Open }) {
  const [g, setG] = useState<Page | null>(null),
    [err, setErr] = useState(''),
    [dlg, setDlg] = useState<'' | 'edit' | 'invite' | 'leave' | 'export'>(''),
    [busy, setBusy] = useState(false),
    { me } = useContext(MeCtx);
  // its own address (#/groups/3), so a group's page can be sent and comes back after a reload
  useItemRoute('groups', id);
  const load = () =>
    api<Page>('/groups/' + id)
      .then(setG)
      .catch((e) => setErr(e.message));
  useEffect(() => {
    setG(null);
    setErr('');
    load();
  }, [id]);
  useRefresh(load, ['groups', 'batches', 'iv', 'lines', 'calendar']);
  const back = (
    <button className="link back" onClick={() => open('groups')}>
      ‹ Groups
    </button>
  );
  if (err)
    return (
      <div className="ov-body">
        {back}
        <p className="err">{err === 'not found' ? 'This group is private, or was moved to the trash.' : err}</p>
      </div>
    );
  if (!g) return <p className="mut">Loading…</p>;
  const runs = g.ownerId === me.id || me.role === 'admin',
    member = g.me === 'member',
    head: GroupHead = { id: g.id, name: g.name, color: g.color, members: members(g), member },
    shown = parts.filter((x) => g.m[x.id] && x.Group),
    exporter = parts.find((x) => g.m[x.id] && x.GroupExport && (x.groupExports?.(g.m[x.id]) ?? true)),
    hours = g.hours.reduce((a, x) => a + x.hours, 0);
  const act = (job: Promise<unknown>, after: () => void = load) => {
    setBusy(true);
    job
      .then(after)
      .catch((e) => setErr(e.message))
      .finally(() => setBusy(false));
  };
  const remove = (m: Member) => act(api(`/groups/${g.id}/members/${m.id}`, 'DELETE'));
  return (
    <div className="ov-body">
      {back}
      <header className="ov-person group-head">
        <div className="grow">
          <h2>
            <GroupName g={g} />
          </h2>
          <span className="mut">
            {g.public ? 'Public group' : 'Private group'} · run by {g.owner}
            {g.about ? ` · ${g.about}` : ''}
          </span>
        </div>
        <span className="inline">
          {exporter && (
            <button className="btn secondary small-btn" onClick={() => setDlg('export')}>
              Export for a presentation
            </button>
          )}
          {member && (
            <button className="btn secondary small-btn" onClick={() => setDlg('invite')}>
              Invite people
            </button>
          )}
          {runs && (
            <button className="btn secondary small-btn" onClick={() => setDlg('edit')}>
              Edit
            </button>
          )}
        </span>
      </header>
      {g.me === 'invited' && (
        <div className="group-banner">
          <span className="grow">{g.invitedBy ? `${g.invitedBy} invited you to this group.` : 'You are invited.'}</span>
          <button
            className="btn secondary small-btn"
            disabled={busy}
            onClick={() => act(api(`/groups/${g.id}/answer`, 'POST', { accept: false }), () => open('groups'))}
          >
            Decline
          </button>
          <button
            className="btn small-btn"
            disabled={busy}
            onClick={() => act(api(`/groups/${g.id}/answer`, 'POST', { accept: true }))}
          >
            Accept
          </button>
        </div>
      )}
      {!g.full && <p className="mut small">You are not in this group: only its members’ shared work shows here.</p>}
      <section className="group">
        <h4 className="ov-h">
          Members <span className="mut">{members(g).length}</span>
        </h4>
        <ul className="group-members">
          {g.members.map((m) => (
            <li key={m.id} className={m.state === 'invited' ? 'invited' : ''}>
              <Avatar id={m.id} name={m.name} photoV={m.photoV} size={32} />
              <span className="grow">
                <b>{m.name}</b>
                <span className="mut small">
                  {m.owner ? 'Runs the group' : m.state === 'invited' ? `Invited by ${m.invitedBy || 'someone'}` : ''}
                </span>
              </span>
              {m.id === me.id && member && !m.owner && (
                <button className="link small" onClick={() => setDlg('leave')}>
                  Leave
                </button>
              )}
              {m.id !== me.id && !m.owner && (runs || (m.state === 'invited' && m.invitedBy === me.name)) && (
                <button className="link small" disabled={busy} onClick={() => remove(m)}>
                  {m.state === 'invited' ? 'Take back' : 'Remove'}
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
      {shown.map((x) => x.Group && <x.Group key={x.id} m={g.m[x.id]} group={head} open={open} reload={load} />)}
      <More title={`Equipment time${hours ? `, ${hrs(hours)}` : ''}`} count={g.hours.length}>
        {g.hours.length ? (
          <div className="bars">
            {g.hours.map((h) => (
              <div key={h.name} className="bar-row" style={{ '--eq': h.color } as React.CSSProperties}>
                <span>{h.name}</span>
                <span className="bar">
                  <i style={{ width: `${(h.hours / Math.max(...g.hours.map((x) => x.hours))) * 100}%` }} />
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
      {dlg === 'edit' && (
        <GroupForm
          g={g}
          onClose={() => setDlg('')}
          onSaved={(x) => {
            setDlg('');
            if (!x.id) open('groups');
            else load();
          }}
        />
      )}
      {dlg === 'invite' && (
        <InviteForm
          g={g}
          onClose={() => {
            setDlg('');
            load();
          }}
        />
      )}
      {dlg === 'leave' && (
        <Dialog title={`Leave ${g.name}?`} onClose={() => setDlg('')}>
          <p>
            {g.public
              ? 'Your private work no longer shows on its page.'
              : 'You will need a new invitation to see it again.'}
          </p>
          <div className="dialog-actions">
            <button className="link" onClick={() => setDlg('')}>
              Cancel
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={() => act(api(`/groups/${g.id}/members/${me.id}`, 'DELETE'), () => open('groups'))}
            >
              Leave group
            </button>
          </div>
        </Dialog>
      )}
      {dlg === 'export' && exporter?.GroupExport && (
        <exporter.GroupExport m={g.m[exporter.id]} group={head} onClose={() => setDlg('')} />
      )}
    </div>
  );
}
