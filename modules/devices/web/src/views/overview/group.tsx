import { useEffect, useState } from 'react';
import { api } from '@web/api';
import { fmtDate } from '@web/lib/ui';
import type { GroupHead, GroupProps } from '@web/modules/types';
import { pct, plural } from '@web/views/overview/parts';
import { PresentationExport } from './export';
import { LineKey, LinesChart, type LineMeta, type LinePt } from './lines';

/**
 * Electronic Devices on a group's page (0.63): the lines of research the group follows, picked by its members (Richard: "Group pick
 * which line of research to follow"), with the members' batches in them on one chart (each batch's owner on hover); the best
 * devices, one per batch; the batches. The slides are My progress' two, for the group (they present together).
 */
export type GroupM = {
  followed: number[];
  offered: (LineMeta & { last: string })[];
  lines: LineMeta[];
  points: (LinePt & { batch: number; owner: string })[];
  batches: { id: number; name: string; owner: string; line: number | null; day: string | null; best: number | null }[];
};

export function GroupPart({ m, group, open, reload }: GroupProps<GroupM>) {
  const [followed, setFollowed] = useState(m.followed),
    [err, setErr] = useState('');
  useEffect(() => setFollowed(m.followed), [m.followed.join()]);
  const pick = (ids: number[]) => {
    setFollowed(ids);
    setErr('');
    api(`/groups/${group.id}/lines`, 'PUT', { ids })
      .then(reload)
      .catch((e) => setErr(e.message));
  };
  const lines = m.lines.filter((l) => followed.includes(l.id)),
    points = m.points.filter((p) => p.line != null && followed.includes(p.line)),
    best = [...points].sort((a, b) => b.best - a.best).slice(0, 5);
  return (
    <>
      <section className="group">
        <h4 className="ov-h">Lines of research</h4>
        {group.member && (
          <div className="lines-pick">
            <span className="mut small">Follows</span>
            {m.offered.length ? (
              <div className="chips">
                {m.offered.map((l) => {
                  const on = followed.includes(l.id);
                  return (
                    <button
                      key={l.id}
                      type="button"
                      className={'chip' + (on ? ' on' : '')}
                      aria-pressed={on}
                      onClick={() => pick(on ? followed.filter((x) => x !== l.id) : [...followed, l.id])}
                    >
                      <LineKey l={l} />
                    </button>
                  );
                })}
              </div>
            ) : (
              <span className="mut small">No lines yet: they start when a member makes a batch from a stack.</span>
            )}
          </div>
        )}
        {err && <p className="err small">{err}</p>}
        {followed.length ? (
          <>
            <LinesChart
              lines={lines}
              points={points}
              open={open}
              empty="No batch in these lines has a device measured yet."
              keys={!group.member}
            />
            <p className="mut small ov-foot">
              Each dot is a member’s batch at its best device, on the day it was first measured.
            </p>
          </>
        ) : (
          <p className="mut">
            {group.member
              ? 'Pick the lines of research the group follows.'
              : 'This group follows no line of research yet.'}
          </p>
        )}
      </section>
      {followed.length > 0 && (
        <div className="ov-two">
          <section className="group">
            <h4 className="ov-h">Best devices</h4>
            {best.length ? (
              <ol className="ov-list num">
                {best.map((p) => (
                  <li key={p.batch}>
                    <button className="link ov-clip" onClick={() => open('batches', p.batch)}>
                      {p.name}
                    </button>
                    <span className="mut small">
                      {p.owner}, {fmtDate(p.day)}
                    </span>
                    <span className="grow" />
                    <b>{pct(p.best, 2)}</b>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mut">No devices measured yet.</p>
            )}
          </section>
          <section className="group">
            <h4 className="ov-h">
              Batches <span className="mut">{m.batches.length}</span>
            </h4>
            {m.batches.length ? (
              <ul className="ov-list">
                {m.batches.slice(0, 12).map((b) => (
                  <li key={b.id}>
                    <button className="link ov-clip" onClick={() => open('batches', b.id)}>
                      {b.name}
                    </button>
                    <span className="mut small">{b.owner}</span>
                    <span className="grow" />
                    {b.best != null ? <b>{pct(b.best, 2)}</b> : <span className="mut small">not measured</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mut">No batches in these lines yet.</p>
            )}
          </section>
        </div>
      )}
    </>
  );
}

/** The group's two slides (My progress' slides, 0.61.2): its lines with the best device of each, then the lines compared. */
export function GroupExport({ m, group, onClose }: { m: GroupM; group: GroupHead; onClose: () => void }) {
  const devs = m.points.reduce((a, p) => a + p.devices, 0),
    top = m.points.reduce<number | null>((a, p) => (a == null || p.best > a ? p.best : a), null);
  const sub = [
    group.members.map((p) => p.name).join(', '),
    `up to ${fmtDate(new Date().toISOString())}`,
    top != null ? `best device ${pct(top, 2)}` : '',
    `${plural(devs, 'device')} in ${plural(m.points.length, 'batch', 'batches')}`,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <PresentationExport
      title={group.name}
      sub={sub}
      lines={m.lines}
      points={m.points}
      trendTitle="Lines of research"
      trendNote="Each dot is a member’s batch at its best device, on the day it was first measured"
      file={group.name.replace(/[^\w-]+/g, '-').toLowerCase() || 'group'}
      onClose={onClose}
    />
  );
}
