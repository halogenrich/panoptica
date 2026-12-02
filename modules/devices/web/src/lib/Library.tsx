import { routeHash, useItemRoute } from '@web/lib/route';
import CopyLink from '@web/lib/CopyLink';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DESIGN_SEGMENTS, toChems, type Chem } from '@psc/devices';
import { api } from '@web/api';
import { MeCtx, PrefCtx } from '@web/ctx';
import { Dialog, useChems } from '@web/views/common';
import { norm, oneLine, type Ctx, type Design, type Kind, type Rec, type RunField } from '../recipes/types';
import { RunInput, fmtRun, runError } from './RunInputs';
import { Badge, Empty, LayoutToggle, Modal, Seg, fmtDate, useLayout, useToast } from '@web/lib/ui';
import { trashed, useRefresh } from '@web/lib/trash';
import Comments, { useCommentCount } from '@web/lib/Comments';
import { Picker } from '@web/views/Picker';
import { LineEdit, type LineMeta } from '../views/overview/lines';
import { usePeople } from '@web/lib/People';
const CommentsLabel = ({ id }: { id: number }) => {
  const n = useCommentCount('preset', id);
  return <>Comments{n ? ` (${n})` : ''}</>;
};

type Row = Rec;
type FamNode = {
  id: number;
  name: string;
  parent_id: number | null;
  owner: string;
  updated_at: string;
  data?: any;
  hidden?: boolean;
  /** stacks (0.61): which stack made from this one continues its line, whether the viewer may choose it, and its line */
  next?: number | null;
  mayChoose?: boolean;
  line?: LineMeta;
};
type Detail = Row & {
  usage: {
    stacks: { id: number; name: string }[];
    batches: { id: number; code: string; name: string }[];
    presets: { id: number; name: string; segment: string }[];
  };
  family: FamNode[];
};
type Draft = { name: string; visibility: 'private' | 'shared'; data: any; parent_id?: number };
type Open = { id: number } | { draft: Draft };

/** Chemical table + every visible preset (solution names for spin dispenses, designs for recipes, all presets for stacks). */
export function useRecipeCtx(openBatch?: (id: number) => void): Ctx {
  const chems = useChems(),
    [all, setAll] = useState<Rec[]>([]),
    [tick, setTick] = useState(0),
    ob = useRef(openBatch);
  ob.current = openBatch;
  useEffect(() => {
    api<Rec[]>('/presets')
      .then(setAll)
      .catch(() => {});
  }, [tick]);
  const cl: Chem[] = useMemo(() => toChems(chems), [chems]);
  return useMemo(
    () => ({
      chems,
      cl,
      all,
      openBatch: (id: number) => ob.current?.(id),
      refresh: () => setTick((t) => t + 1),
      solutions: all.filter((p) => p.segment === 's1').map((p) => p.name),
      designs: all
        .filter((p) => p.segment === 'sub' || p.segment === 'mask')
        .map((r) => ({ id: r.id, name: r.name, segment: r.segment as Design['segment'], data: r.data })),
    }),
    [chems, cl, all],
  );
}

/**
 * Designs (0.58: substrates, metal masks, architectures) are the lab's: everyone sees and uses them, admins and people with the
 * Edit designs permission make, change and remove them. They are never private.
 */
export const isDesign = (k: Kind) => DESIGN_SEGMENTS.includes(k.segment);
export function useCanDesign() {
  const { me } = useContext(MeCtx);
  return me.role === 'admin' || !!me.grants?.includes('designs');
}
/** Who can change a design, said where the buttons would be. */
const DESIGN_NOTE = 'Admins and people with Edit designs change designs.';

export default function Library({
  kind,
  openId,
  onOpenBatch,
}: {
  kind: Kind;
  openId?: number | null;
  onOpenBatch?: (id: number) => void;
}) {
  const ctx = useRecipeCtx(onOpenBatch),
    { prefs } = useContext(PrefCtx),
    canDesign = useCanDesign(),
    toast = useToast();
  const [rows, setRows] = useState<Row[] | null>(null),
    [scope, setScope] = useState<'all' | 'shared'>('all'),
    [q, setQ] = useState('');
  const [layout, setLayout] = useLayout();
  const [open, setOpen] = useState<Open | null>(openId ? { id: openId } : null);
  const load = () =>
    api<Row[]>('/presets?segment=' + kind.segment)
      .then(setRows)
      .catch(() => setRows([]));
  useEffect(() => {
    setRows(null);
    load();
  }, [kind.segment]);
  useRefresh(load, ['presets']);
  useEffect(() => {
    if (openId) setOpen({ id: openId });
  }, [openId]);

  // whose things show (0.61.2): replaces the Mine choice (pick only You)
  const people = usePeople('preset-' + kind.segment, rows);
  const shown = (rows ?? []).filter(
    (r) =>
      (scope === 'all' || r.visibility === 'shared') &&
      people.filter(r) &&
      r.name.toLowerCase().includes(q.toLowerCase()),
  );
  const design = isDesign(kind),
    canMake = !design || canDesign;
  const create = () =>
    setOpen({ draft: { name: '', visibility: design ? 'shared' : prefs.vis, data: kind.defaults() } });

  return (
    <>
      <div className="lib-bar">
        {!design && (
          <Seg
            value={scope}
            opts={[
              ['all', 'All'],
              ['shared', 'Shared'],
            ]}
            on={setScope}
            small
          />
        )}
        {people.node}
        <input
          className="lib-search"
          type="search"
          placeholder={`Search ${kind.title.toLowerCase()}`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="grow" />
        <LayoutToggle v={layout} on={setLayout} />
        {canMake && (
          <button className="btn" onClick={create}>
            New {kind.noun}
          </button>
        )}
      </div>

      {rows === null ? (
        <div className="cards">
          {[0, 1, 2].map((i) => (
            <div key={i} className="pcard skeleton" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        rows.length === 0 ? (
          <Empty
            title={`No ${kind.title.toLowerCase()} yet`}
            text={
              !canMake
                ? DESIGN_NOTE
                : design
                  ? `Create the lab’s first ${kind.noun}. Everyone can use it.`
                  : `Create your first ${kind.noun}. It is saved as a reusable preset.`
            }
            action={
              canMake ? (
                <button className="btn" onClick={create}>
                  New {kind.noun}
                </button>
              ) : undefined
            }
          />
        ) : (
          <Empty
            title="Nothing matches"
            text={
              people.narrowed ? 'Show everyone, or change the search text.' : 'Change the filter or the search text.'
            }
          />
        )
      ) : layout === 'cards' ? (
        <div className="cards">
          {shown.map((r) => {
            const d = norm(kind, r.data);
            return (
              <button key={r.id} className="pcard" onClick={() => setOpen({ id: r.id })}>
                <div className="pcard-art">
                  <kind.Visual d={d} ctx={ctx} />
                </div>
                <div className="pcard-body">
                  <div className="pcard-name">{r.name}</div>
                  <div className="pcard-sum">{kind.summary(d, ctx)}</div>
                  <div className="pcard-meta">
                    <span>{r.mine ? 'You' : r.owner}</span>
                    {r.visibility === 'shared' && !design && <Badge>Shared</Badge>}
                    {r.used > 0 && <Badge tone="ac">In use</Badge>}
                    {r.parent_id && <Badge>Version</Badge>}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <section className="group scroll flush">
          <table className="list">
            <thead>
              <tr>
                <th>Name</th>
                <th>Summary</th>
                <th>Owner</th>
                <th />
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="click" onClick={() => setOpen({ id: r.id })}>
                  <td>
                    <b>{r.name}</b>
                  </td>
                  <td className="mut">{kind.summary(norm(kind, r.data), ctx)}</td>
                  <td>{r.mine ? 'You' : r.owner}</td>
                  <td>
                    {r.visibility === 'shared' && !design && <Badge>Shared</Badge>}{' '}
                    {r.used > 0 && <Badge tone="ac">In use</Badge>}
                  </td>
                  <td className="mut">{fmtDate(r.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {open && (
        <PresetSheet
          key={'id' in open ? 'p' + open.id : 'new'}
          kind={kind}
          ctx={ctx}
          open={open}
          onClose={() => setOpen(null)}
          onOpen={(id) => setOpen({ id })}
          onDuplicate={(draft) => setOpen({ draft })}
          onChanged={(msg) => {
            load();
            ctx.refresh();
            if (msg) toast.show(msg);
          }}
        />
      )}
      {toast.node}
    </>
  );
}

export function PresetSheet({
  kind,
  ctx,
  open,
  onClose,
  onOpen,
  onDuplicate,
  onChanged,
}: {
  kind: Kind;
  ctx: Ctx;
  open: Open;
  onClose: () => void;
  onOpen: (id: number) => void;
  onDuplicate: (d: Draft) => void;
  onChanged: (msg?: string) => void;
}) {
  const isNew = !('id' in open);
  useItemRoute(kind.segment, 'id' in open ? open.id : null);
  const design = isDesign(kind),
    canDesign = useCanDesign(),
    canChange = !design || canDesign;
  const [det, setDet] = useState<Detail | null>(null),
    [err, setErr] = useState('');
  const [mode, setMode] = useState<'view' | 'edit'>(isNew ? 'edit' : 'view');
  const [draft, setDraft] = useState<Draft | null>(isNew ? open.draft : null),
    [base, setBase] = useState(isNew ? JSON.stringify(open.draft) : '');
  const [tab, setTab] = useState<'recipe' | 'runs' | 'history' | 'comments'>('recipe'),
    [pane, setPane] = useState<'in' | 'out'>('in'),
    [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [naming, setNaming] = useState<string | null>(null), // the "Name and save" box, open when not null
    [ask, setAsk] = useState<'edit' | 'trash' | null>(null); // the "in use" popup (0.61.1)

  const fetchDet = (id: number) =>
    api<Detail>('/presets/' + id)
      .then((d) => {
        setDet(d);
        setErr('');
      })
      .catch((e) => setErr(e.message));
  useEffect(() => {
    if ('id' in open) fetchDet(open.id);
  }, []);

  // 0.61.1: going back to editing after a click outside brings Save back by itself (no "Keep editing" click needed)
  useEffect(() => setConfirm(false), [draft]);
  const dirty = mode === 'edit' && draft !== null && JSON.stringify(draft) !== base;
  const edit = () => {
    if (!det) return;
    const d: Draft = { name: det.name, visibility: det.visibility, data: norm(kind, det.data) };
    setDraft(d);
    setBase(JSON.stringify(d));
    setMode('edit');
    setPane('in');
  };
  const leaveEdit = () => {
    setConfirm(false);
    if (isNew) onClose();
    else {
      setMode('view');
      setDraft(null);
    }
  };
  const tryClose = () => {
    if (dirty) setConfirm(true);
    else if (mode === 'edit' && !isNew) leaveEdit();
    else onClose();
  };
  const usage = det?.usage,
    uses = usage ? usage.stacks.length + usage.batches.length + (usage.presets?.length ?? 0) : 0,
    // a design is the lab's: someone else's is changed in place by whoever may change designs (0.58)
    forks = !isNew && det !== null && (uses > 0 || (!det.mine && !design)),
    // the server refuses to trash a preset that stacks or other presets use; batches keep their snapshot (0.61.1: said in a popup)
    blocksTrash = !!usage && (usage.stacks.length > 0 || (usage.presets?.length ?? 0) > 0);

  /** Saves the draft; `name` comes from the "Name and save" box when the title was left empty. */
  const save = async (name?: string) => {
    const nm = (name ?? draft?.name ?? '').trim();
    if (!draft || !nm) {
      setNaming('');
      return;
    }
    if (name !== undefined) setDraft({ ...draft, name: nm });
    setNaming(null);
    setBusy(true);
    try {
      const data = kind.prepareSave ? await kind.prepareSave(draft.data, ctx) : draft.data;
      const body = {
        segment: kind.segment,
        name: nm,
        visibility: draft.visibility,
        data,
        parent_id: draft.parent_id ?? null,
      };
      if (isNew) {
        const r = await api<{ id: number }>('/presets', 'POST', body);
        onChanged(`Saved “${body.name}”`);
        onOpen(r.id);
      } else {
        const r = await api<{ id: number; forked: boolean; name: string; reasons?: string[] }>(
          '/presets/' + det!.id,
          'PUT',
          body,
        );
        onChanged(
          r.forked ? `Saved as new version “${r.name}” (original ${r.reasons?.join(', ')})` : `Saved “${r.name}”`,
        );
        if (r.forked) onOpen(r.id);
        else {
          await fetchDet(r.id);
          setMode('view');
          setDraft(null);
        }
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const del = async () => {
    // no question: the toast offers Undo, and Trash keeps it for 30 days
    if (!det) return;
    try {
      await api('/presets/' + det.id, 'DELETE');
      onChanged();
      trashed('preset', det.id, det.name);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const dup = () =>
    det &&
    onDuplicate({
      name: det.name.replace(/ v\d+$/, '') + ' copy',
      visibility: det.visibility,
      data: norm(kind, det.data),
      parent_id: det.id,
    });

  if (!isNew && !det)
    return (
      <Modal onClose={onClose}>
        <div className="modal-body pad">
          <p className="mut">{err || 'Loading…'}</p>
        </div>
      </Modal>
    );

  // ---------- edit mode: two panes, inputs and live output ----------
  if (mode === 'edit' && draft) {
    const d = norm(kind, draft.data),
      set = (p: object) => setDraft({ ...draft, data: { ...draft.data, ...p } });
    return (
      <Modal onClose={tryClose} wide>
        <header className="modal-head">
          <input
            className="title-input"
            placeholder={`Name this ${kind.noun}`}
            value={draft.name}
            autoFocus={isNew}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          {!design && (
            <Seg
              value={draft.visibility}
              opts={[
                ['private', 'Private'],
                ['shared', 'Shared'],
              ]}
              on={(v) => setDraft({ ...draft, visibility: v })}
              small
            />
          )}
        </header>
        {kind.wideEditor ? (
          <div className="modal-body wide-editor" onFocusCapture={() => setConfirm(false)}>
            <kind.Editor d={d} set={set} ctx={ctx} />
          </div>
        ) : (
          <>
            <div className="phone-only pad-x">
              <Seg
                value={pane}
                opts={[
                  ['in', 'Inputs'],
                  ['out', 'Output'],
                ]}
                on={setPane}
              />
            </div>
            <div className="modal-body two" onFocusCapture={() => setConfirm(false)}>
              <div className={'pane form' + (pane === 'out' ? ' hide-phone' : '')}>
                <kind.Editor d={d} set={set} ctx={ctx} />
              </div>
              <div className={'pane out' + (pane === 'in' ? ' hide-phone' : '')}>
                <div className="pane-label">Output</div>
                <kind.Output d={d} ctx={ctx} />
              </div>
            </div>
          </>
        )}
        <footer className="modal-foot">
          {confirm ? (
            <>
              <span>Discard unsaved changes?</span>
              <div className="grow" />
              <button className="link" onClick={() => setConfirm(false)}>
                Keep editing
              </button>
              <button className="btn danger" onClick={leaveEdit}>
                Discard
              </button>
            </>
          ) : (
            <>
              {err && <span className="err">{err}</span>}
              <div className="grow" />
              <button className="link" onClick={tryClose}>
                Cancel
              </button>
              {draft.name.trim() ? (
                <button className="btn" disabled={busy} onClick={() => save()}>
                  {forks ? 'Save as new version' : 'Save'}
                </button>
              ) : (
                <div className="name-save">
                  {naming !== null && (
                    <form
                      className="name-pop"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (naming.trim()) save(naming);
                      }}
                    >
                      <label htmlFor="name-pop-input">Name this {kind.noun}</label>
                      <input
                        id="name-pop-input"
                        autoFocus
                        value={naming}
                        placeholder={`For example, ${kind.summary(norm(kind, draft.data), ctx).split(' · ')[0]}`}
                        onChange={(e) => setNaming(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.stopPropagation(); // closes this box, not the editor
                            setNaming(null);
                          }
                        }}
                      />
                      <div className="inline">
                        <span className="mut small">You can rename it later.</span>
                        <div className="grow" />
                        <button type="button" className="link" onClick={() => setNaming(null)}>
                          Cancel
                        </button>
                        <button className="btn" disabled={busy || !naming.trim()}>
                          Save
                        </button>
                      </div>
                    </form>
                  )}
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => setNaming(naming === null ? '' : null)}
                    aria-expanded={naming !== null}
                  >
                    Name and save
                  </button>
                </div>
              )}
            </>
          )}
        </footer>
      </Modal>
    );
  }

  // ---------- view mode ----------
  const p = det!,
    d = norm(kind, p.data),
    facts = kind.describe(d, ctx);
  return (
    <Modal onClose={onClose} wide>
      <header className="modal-head">
        <div className="title-block">
          <h2>{p.name}</h2>
          <div className="pcard-meta">
            <span>
              {p.mine ? 'You' : p.owner} · updated {fmtDate(p.updated_at)}
            </span>
            {p.visibility === 'shared' && !design && <Badge>Shared</Badge>}
            {uses > 0 && <Badge tone="ac">In use</Badge>}
          </div>
        </div>
        <div className="grow" />
        <div className="head-actions">
          {kind.viewActions?.({ id: p.id, name: p.name, d, ctx })}
          <CopyLink view={kind.segment} id={p.id} what={`“${p.name}”`} />
          {canChange ? (
            <>
              <button className="link" onClick={dup}>
                Duplicate
              </button>
              {(design || p.mine) && (
                <button className="link" onClick={() => (blocksTrash ? setAsk('trash') : del())}>
                  Move to trash
                </button>
              )}
              <button className="btn" onClick={() => (forks ? setAsk('edit') : edit())}>
                Edit
              </button>
            </>
          ) : (
            <span className="mut small">{DESIGN_NOTE}</span>
          )}
        </div>
        <button className="iconbtn head-close" aria-label="Close" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="pad-x">
        <Seg
          value={tab}
          opts={[
            ['recipe', kind.segment === 'stk' ? 'Stack' : design ? 'Design' : 'Recipe'],
            ...(kind.noRuns ? [] : [['runs', 'Run data'] as ['runs', string]]),
            ['history', 'History'],
            ['comments', <CommentsLabel key="c" id={p.id} />],
          ]}
          on={setTab}
          small
        />
      </div>
      {err && <p className="err pad-x">{err}</p>}
      <div className="modal-body">
        {tab === 'recipe' && kind.wideView && <kind.Output d={d} ctx={ctx} item={{ id: p.id, name: p.name }} />}
        {tab === 'recipe' && !kind.wideView && (
          <div className="view-grid">
            <aside className="facts">
              {!kind.noFactsArt && (
                <div className="facts-art">
                  <kind.Visual d={d} ctx={ctx} />
                </div>
              )}
              <dl>
                {Object.entries(facts).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>
                      {v.includes('\n') ? (
                        <ol className="facts-steps">
                          {v.split('\n').map((l, i) => (
                            <li key={i}>{l}</li>
                          ))}
                        </ol>
                      ) : (
                        v
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              {uses > 0 && (
                <div className="mut small">
                  Used by{' '}
                  {[
                    ...usage!.stacks.map((s) => 'stack ' + s.name),
                    ...usage!.batches.map((b) => 'batch ' + b.name),
                    ...(usage!.presets ?? []).map((p) => p.name),
                  ].join(', ')}
                </div>
              )}
            </aside>
            <div className="out">
              <kind.Output d={d} ctx={ctx} />
            </div>
          </div>
        )}
        {tab === 'runs' && <RunData kind={kind} ctx={ctx} id={p.id} d={d} />}
        {tab === 'history' && (
          <History kind={kind} ctx={ctx} det={p} onOpen={onOpen} onChanged={() => fetchDet(p.id)} />
        )}
        {tab === 'comments' && <Comments kind="preset" id={p.id} />}
      </div>
      {ask && (
        <InUse
          what={ask}
          name={p.name}
          noun={kind.noun}
          owner={uses > 0 ? null : p.owner}
          usage={usage!}
          onClose={() => setAsk(null)}
          onEdit={() => {
            setAsk(null);
            edit();
          }}
        />
      )}
    </Modal>
  );
}

/**
 * What uses a preset, as a popup (0.61.1, the group's feedback: it was a line of text in the editor). Before editing: saving makes a
 * new version and what uses it keeps this one. Before moving to the trash: stacks, designs and recipes that use it must drop it
 * first (the server refuses otherwise); batches keep their own copy, so they do not stop it.
 */
function InUse({
  what,
  name,
  noun,
  owner,
  usage,
  onClose,
  onEdit,
}: {
  what: 'edit' | 'trash';
  name: string;
  noun: string;
  /** someone else's preset that nothing uses: editing it makes your own version */
  owner: string | null;
  usage: Detail['usage'];
  onClose: () => void;
  onEdit: () => void;
}) {
  const presets = usage.presets ?? [],
    groups: [string, { key: string; href: string; label: string }[]][] = [
      ['Stacks', usage.stacks.map((x) => ({ key: 's' + x.id, href: routeHash('stk', x.id), label: x.name }))],
      [
        'Designs and recipes',
        presets.map((x) => ({ key: 'p' + x.id, href: routeHash(x.segment, x.id), label: x.name })),
      ],
      ...(what === 'edit'
        ? [
            [
              'Batches',
              usage.batches.map((x) => ({
                key: 'b' + x.id,
                href: routeHash('batches', x.id),
                label: x.code ? `${x.code} · ${x.name}` : x.name,
              })),
            ] as [string, { key: string; href: string; label: string }[]],
          ]
        : []),
    ];
  const shown = groups.filter(([, xs]) => xs.length);
  return (
    <Dialog title={owner ? `“${name}” is ${owner}’s` : `“${name}” is in use`} onClose={onClose}>
      <div className="stack-form-sm in-use">
        <p>
          {what === 'trash'
            ? `Remove this ${noun} from these first, then move it to the trash.`
            : owner
              ? `Editing it makes a new version for you. ${owner}’s stays as it is.`
              : 'Editing it makes a new version. These keep using the current one.'}
        </p>
        {shown.map(([h, xs]) => (
          <section key={h}>
            <h3 className="small mut">{h}</h3>
            <ul>
              {xs.map((x) => (
                <li key={x.key}>
                  <a className="link" href={x.href} onClick={onClose}>
                    {x.label}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {what === 'trash' && usage.batches.length > 0 && (
          <p className="mut small">Batches keep their own copy, so they do not stop it.</p>
        )}
        <div className="dialog-actions">
          {what === 'trash' ? (
            <button className="btn" autoFocus onClick={onClose}>
              Close
            </button>
          ) : (
            <>
              <button className="btn secondary" onClick={onClose}>
                Cancel
              </button>
              <button className="btn" autoFocus onClick={onEdit}>
                Edit a new version
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

type RunDraft = { batch: string; values: Record<string, string>; notes: string; deviation: string };

/** Form for one run-data entry: actual values next to the recipe values, deviation and notes. Batch codes are suggested. */
/** Staged fields as a grid (rows = stages, columns = measured quantities); the rest as a list. */
function splitFields(kind: Kind, d: any, fields: RunField[]) {
  const staged = fields.filter((f) => f.stage !== undefined),
    plain = fields.filter((f) => f.stage === undefined);
  const stages = staged.length ? (kind.runStages?.(d) ?? []) : [],
    cols = [...new Set(staged.map((f) => f.col ?? f.label))];
  const at = (i: number, c: string) => staged.find((f) => f.stage === i && (f.col ?? f.label) === c);
  return { plain, stages, cols, at, unitOf: (c: string) => staged.find((f) => (f.col ?? f.label) === c)?.unit };
}

/** Form for one run-data entry: actual values next to the recipe values, deviation and notes. Batch codes are suggested. */
export function RunForm({
  kind,
  ctx,
  d,
  presetId,
  batch = '',
  onDone,
  onCancel,
  required = false,
  onLater,
}: {
  kind: Kind;
  ctx: Ctx;
  d: any;
  presetId: number;
  batch?: string;
  onDone: () => void;
  onCancel: () => void;
  /** after a step is concluded: every value must be filled in (or the person chooses "Add it later") */
  required?: boolean;
  onLater?: () => void;
}) {
  const [form, setForm] = useState<RunDraft>({ batch, values: {}, notes: '', deviation: '' }),
    [err, setErr] = useState(''),
    [batches, setBatches] = useState<{ code: string; name: string }[]>([]);
  useEffect(() => {
    api<{ code: string; name: string }[]>('/batches')
      .then(setBatches)
      .catch(() => {});
  }, []);
  const fields = kind.runFields(d, ctx),
    g = splitFields(kind, d, fields);
  const val = (k: string) => form.values[k] ?? '',
    put = (k: string) => (v: string) => setForm((f) => ({ ...f, values: { ...f.values, [k]: v } }));
  // the exponent of the last pressure typed, so the next one starts there
  const ex = (() => {
    let e = -6;
    for (const f of fields)
      if (f.input === 'sci') {
        const m = val(f.key).split('e')[1];
        if (m && /^-?\d+$/.test(m)) e = +m;
      }
    return e;
  })();
  const problems = fields
    .map(
      (f) =>
        [
          f,
          runError(f, form.values[f.key]) || (required && !(form.values[f.key] ?? '').trim() ? 'fill this in' : ''),
        ] as const,
    )
    .filter(([, e]) => e);
  const save = () => {
    if (problems.length) return setErr(`${problems[0][0].label}: ${problems[0][1]}`);
    api(`/presets/${presetId}/runs`, 'POST', form)
      .then(onDone)
      .catch((e) => setErr(e.message));
  };
  const cell = (f: RunField) => {
    const e = runError(f, form.values[f.key]);
    return (
      <>
        <RunInput f={f} value={val(f.key)} on={put(f.key)} ex={ex} />
        {e && <div className="field-err">{e}</div>}
      </>
    );
  };
  return (
    <div className="run-form">
      <div className="inline">
        <label className="inline">
          Batch {/* run data keeps the batch's hidden key; people choose it by name */}
          <Picker
            label="Batch"
            value={form.batch}
            onChange={(batch) => setForm({ ...form, batch })}
            options={[{ value: '', label: 'None' }, ...batches.map((x) => ({ value: x.code, label: x.name }))]}
          />
        </label>
      </div>
      {g.stages.length > 0 && (
        <div className="run-stages">
          <table>
            <thead>
              <tr>
                <th>Stage</th>
                {g.cols.map((c) => (
                  <th key={c}>
                    {c}
                    {g.unitOf(c) ? ` (${g.unitOf(c)})` : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {g.stages.map((s, i) => (
                <tr key={i}>
                  <td>
                    <b>{s.label}</b>
                    {s.expected && <div className="mut small">{s.expected}</div>}
                  </td>
                  {g.cols.map((c) => {
                    const f = g.at(i, c);
                    return <td key={c}>{f ? cell(f) : null}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th>Value</th>
            <th>Recipe</th>
            <th>Actual</th>
          </tr>
        </thead>
        <tbody>
          {g.plain.map((f) => (
            <tr key={f.key}>
              <td>{f.label}</td>
              <td className="mut">{f.expected ?? ''}</td>
              <td>{cell(f)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {kind.runResult?.(d, form.values, ctx)}
      <textarea
        placeholder="Deviation from the procedure"
        value={form.deviation}
        onChange={(e) => setForm({ ...form, deviation: e.target.value })}
      />
      <textarea placeholder="Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      <div className="inline">
        {err && <span className="err">{err}</span>}
        <div className="grow" />
        {onLater ? (
          <button
            className="link"
            onClick={onLater}
            title="The step is marked as missing its run data until you add it"
          >
            Add it later
          </button>
        ) : (
          <button className="link" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button className="btn" onClick={save}>
          Save run data
        </button>
      </div>
    </div>
  );
}

export type Run = {
  id: number;
  batch?: string;
  /** the batch's name (run data keeps its hidden key) */
  batch_name?: string | null;
  created_at: string;
  author: string;
  mine: number;
  values: Record<string, string>;
  notes: string;
  deviation: string;
  preset?: string;
};

/** One saved run-data entry. */
export function RunEntry({
  kind,
  ctx,
  d,
  r,
  onDelete,
  title,
}: {
  kind: Kind;
  ctx: Ctx;
  d: any;
  r: Run;
  onDelete?: () => void;
  title?: React.ReactNode;
}) {
  const g = splitFields(kind, d, kind.runFields(d, ctx)),
    has = (f?: RunField) => !!(f && r.values[f.key]);
  const rows = g.stages.map((s, i) => ({ s, i })).filter(({ i }) => g.cols.some((c) => has(g.at(i, c))));
  return (
    <section className="group">
      <div className="inline">
        {title}
        <b>{fmtDate(r.created_at)}</b>
        <span className="mut">{r.author}</span>
        {r.batch && <Badge>{r.batch_name || 'A batch in the trash'}</Badge>}
        <div className="grow" />
        {r.mine && onDelete ? (
          <button
            className="link"
            onClick={() => window.confirm('Delete this entry?') && api('/runs/' + r.id, 'DELETE').then(onDelete)}
          >
            Delete
          </button>
        ) : null}
      </div>
      {rows.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Stage</th>
              {g.cols.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ s, i }) => (
              <tr key={i}>
                <td>{s.label}</td>
                {g.cols.map((c) => {
                  const f = g.at(i, c);
                  return <td key={c}>{f && has(f) ? <b>{fmtRun(f, r.values[f.key])}</b> : '—'}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {g.plain.some(has) && (
        <table>
          <thead>
            <tr>
              <th>Value</th>
              <th>Recipe</th>
              <th>Actual</th>
            </tr>
          </thead>
          <tbody>
            {g.plain.filter(has).map((f) => (
              <tr key={f.key}>
                <td>{f.label}</td>
                <td className="mut">{f.expected}</td>
                <td>
                  <b>{fmtRun(f, r.values[f.key])}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {kind.runResult?.(d, r.values, ctx)}
      {r.deviation && (
        <p>
          <span className="mut">Deviation:</span> {r.deviation}
        </p>
      )}
      {r.notes && (
        <p>
          <span className="mut">Notes:</span> {r.notes}
        </p>
      )}
    </section>
  );
}

function RunData({ kind, ctx, id, d }: { kind: Kind; ctx: Ctx; id: number; d: any }) {
  const [runs, setRuns] = useState<Run[] | null>(null),
    [adding, setAdding] = useState(false);
  const load = () => api<Run[]>(`/presets/${id}/runs`).then(setRuns);
  useEffect(() => {
    load();
  }, [id]);
  if (adding)
    return (
      <RunForm
        kind={kind}
        ctx={ctx}
        d={d}
        presetId={id}
        onCancel={() => setAdding(false)}
        onDone={() => {
          setAdding(false);
          load();
        }}
      />
    );
  return (
    <>
      <div className="inline" style={{ marginBottom: 12 }}>
        <span className="mut">Values recorded while running this recipe, from your lab notes.</span>
        <div className="grow" />
        <button className="btn" onClick={() => setAdding(true)}>
          Add run data
        </button>
      </div>
      {runs === null ? (
        <p className="mut">Loading…</p>
      ) : runs.length === 0 ? (
        <Empty title="No run data yet" text="Add an entry after running this recipe." />
      ) : (
        runs.map((r) => <RunEntry key={r.id} kind={kind} ctx={ctx} d={d} r={r} onDelete={load} />)
      )}
    </>
  );
}

function History({
  kind,
  ctx,
  det,
  onOpen,
  onChanged,
}: {
  kind: Kind;
  ctx: Ctx;
  det: Detail;
  onOpen: (id: number) => void;
  onChanged: () => void;
}) {
  const fam = det.family,
    byId = new Map(fam.map((f) => [f.id, f])),
    [err, setErr] = useState(''),
    [edit, setEdit] = useState<LineMeta | null>(null);
  const root = fam.find((f) => !f.parent_id || !byId.has(f.parent_id)) ?? fam[0];
  const diff = (f: FamNode) => {
    const par = f.parent_id ? byId.get(f.parent_id) : undefined;
    if (!par || par.hidden || f.hidden) return [];
    const a = kind.describe(norm(kind, par.data), ctx),
      b = kind.describe(norm(kind, f.data), ctx);
    return Object.keys({ ...a, ...b })
      .filter((k) => a[k] !== b[k])
      .map((k) => `${k}: ${oneLine(a[k] ?? '—')} → ${oneLine(b[k] ?? '—')}`);
  };
  // stacks (0.61): where a stack branches, its owner chooses which stack continues its line of research
  const continueHere = (parent: FamNode, f: FamNode) =>
    api(`/presets/${parent.id}/line`, 'PUT', { next: f.id })
      .then(() => {
        setErr('');
        onChanged();
      })
      .catch((e) => setErr(e.message));
  const node = (f: FamNode, depth: number): React.ReactNode => {
    const kids = fam.filter((c) => c.parent_id === f.id).sort((x, y) => x.id - y.id),
      ch = diff(f),
      par = f.parent_id ? byId.get(f.parent_id) : undefined,
      branches = !!f.line && !!par && fam.filter((c) => c.parent_id === par.id).length > 1;
    return (
      <div key={f.id}>
        <button
          className={'tree-node' + (f.id === det.id ? ' on' : '')}
          style={{ paddingLeft: 10 + depth * 24 }}
          disabled={f.hidden || f.id === det.id}
          onClick={() => onOpen(f.id)}
        >
          <span className="dot" style={f.line ? { background: f.line.color } : undefined} />
          <span>
            <b>{f.name}</b>{' '}
            <span className="mut">
              · {f.owner} · {fmtDate(f.updated_at)}
            </span>
            {ch.length > 0 && (
              <span className="tree-diff">
                {ch.slice(0, 4).join(' · ')}
                {ch.length > 4 ? ` · +${ch.length - 4} more` : ''}
              </span>
            )}
          </span>
        </button>
        {f.line && (branches || f === root) && (
          <div className="tree-line" style={{ paddingLeft: 29 + depth * 24 }}>
            {par && par.next === f.id ? (
              <span>Continues the line “{f.line.name}”</span>
            ) : (
              <>
                <span>Starts the line “{f.line.name}”</span>
                {par?.mayChoose && (
                  <button type="button" className="link small" onClick={() => continueHere(par, f)}>
                    Continue the line here
                  </button>
                )}
                {/* the owner of a line's starting stack names it and picks its colour (Richard, 25 Nov) */}
                {f.mayChoose && f.line.id === f.id && (
                  <button type="button" className="link small" onClick={() => setEdit(f.line!)}>
                    Name and colour
                  </button>
                )}
              </>
            )}
          </div>
        )}
        {kids.map((k) => node(k, depth + 1))}
      </div>
    );
  };
  return fam.length <= 1 ? (
    <Empty
      title="No other versions"
      text="Editing this preset while it is used by a stack or batch, or duplicating it, creates a new version here."
    />
  ) : (
    <>
      {kind.segment === 'stk' && root.line && (
        <p className="mut small tree-note">
          Each colour is a line of research. Where a stack branches, its owner chooses which stack continues the line;
          the others start lines of their own.
        </p>
      )}
      {err && <p className="err small">{err}</p>}
      <div className="tree">{node(root, 0)}</div>
      {edit && (
        <LineEdit
          l={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            onChanged();
          }}
        />
      )}
    </>
  );
}
