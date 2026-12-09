import { useItemRoute } from '../lib/route';
import CopyLink from '../lib/CopyLink';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRefresh } from '../lib/trash';
import { fmtAmount, isMass, toBase, type Period } from '@psc/core';
import { consumptionRows, type UseReport, type UseRow } from '../lib/consumption';
import { api } from '../api';
import { Badge, Seg, fmtDate } from '../lib/ui';
import { ChemPicker, Dialog, chemShort, DragHandle, ROLES, ROLE_LABEL, useReorder, type Chemical } from './common';
import { Picker } from './Picker';
import {
  INVENTORY_TEMPLATE,
  normCas,
  readInventory,
  readInventoryRows,
  readXlsx,
  splitPlace,
  type ImportResult,
} from '@psc/core';
import { downloadBytes, xlsx } from '../lib/xlsx';
import Substances from './Substances';

type Shelf = { id: number; name: string; pos: number };
type Icon =
  'cabinet' | 'desiccator' | 'glovebox' | 'fridge' | 'freezer' | 'shelf' | 'box' | 'flask' | 'flame' | 'drawer';
type SType = { id: number; name: string; icon: Icon; n: number };
type Area = {
  id: number;
  name: string;
  type_id: number | null;
  place: string;
  notes: string;
  shelves: Shelf[];
  created_by_name?: string;
  created_at: string;
};
export type Box = {
  id: number;
  name: string;
  chem_id: number | null;
  cas: string;
  amount: number | null;
  size: number | null;
  unit: string;
  status: 'unopened' | 'in use' | 'empty';
  area_id: number | null;
  shelf_id: number | null;
  supplier: string;
  lot: string;
  purity: number | null;
  expires: string | null;
  opened: string | null;
  notes: string;
  /** the container recipes use for its substance */
  use: number;
  barcode: string;
  added_by_name?: string;
  added_at: string;
  updated_by_name?: string;
  updated_at: string | null;
};
type Inv = { types: SType[]; areas: Area[]; containers: Box[] };

const ICONS: Icon[] = [
  'cabinet',
  'drawer',
  'shelf',
  'desiccator',
  'glovebox',
  'fridge',
  'freezer',
  'flame',
  'flask',
  'box',
];
const ICON_NAME: Record<Icon, string> = {
  cabinet: 'Cabinet',
  drawer: 'Drawers',
  shelf: 'Open shelf',
  desiccator: 'Desiccator',
  glovebox: 'Glovebox',
  fridge: 'Fridge',
  freezer: 'Freezer',
  flame: 'Flammables',
  flask: 'Glassware',
  box: 'Box',
};
const UNITS = ['mg', 'g', 'kg', 'µL', 'mL', 'L'];
const STATUS: Box['status'][] = ['unopened', 'in use', 'empty'];
const today = () => new Date().toISOString().slice(0, 10);
const daysTo = (d: string) => Math.round((new Date(d + 'T00:00:00').getTime() - Date.now()) / 864e5);
const typeOf = (inv: Inv, a: Area) => inv.types.find((t) => t.id === a.type_id);

/** Line drawings for storage types. */
function StoreIcon({ k, size = 22 }: { k: Icon; size?: number }) {
  const p: Record<Icon, React.ReactNode> = {
    cabinet: (
      <>
        <rect x="5" y="3" width="14" height="18" rx="1.5" />
        <path d="M12 3v18M10 12h-.5M14 12h.5" />
      </>
    ),
    drawer: (
      <>
        <rect x="4" y="3" width="16" height="18" rx="1.5" />
        <path d="M4 9h16M4 15h16M10.5 6h3M10.5 12h3M10.5 18h3" />
      </>
    ),
    shelf: (
      <>
        <path d="M4 7h16M4 13h16M4 19h16M6 7v12M18 7v12" />
      </>
    ),
    desiccator: (
      <>
        <path d="M6 20h12M7 20l1-8h8l1 8M8 12a4 4 0 0 1 8 0" />
        <circle cx="12" cy="6.5" r="1.3" />
      </>
    ),
    glovebox: (
      <>
        <rect x="3" y="5" width="18" height="13" rx="1.5" />
        <circle cx="9" cy="13" r="2.3" />
        <circle cx="15" cy="13" r="2.3" />
        <path d="M3 9h18" />
      </>
    ),
    fridge: (
      <>
        <rect x="6" y="2.5" width="12" height="19" rx="1.5" />
        <path d="M6 9h12M9 5.5v1.5M9 12v3" />
      </>
    ),
    freezer: (
      <>
        <path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5 12 6l2.5-1.5M9.5 19.5 12 18l2.5 1.5" />
      </>
    ),
    flame: (
      <>
        <path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2.4 1.2-3.8 2.2-5 .3 1.6 1 2.6 2 3 0-3 .3-5.6.8-8z" />
      </>
    ),
    flask: (
      <>
        <path d="M9.5 3h5M10.5 3v6L5 19a1.5 1.5 0 0 0 1.3 2h11.4a1.5 1.5 0 0 0 1.3-2L13.5 9V3M7.5 15h9" />
      </>
    ),
    box: (
      <>
        <path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5zM3.5 7.5 12 12l8.5-4.5M12 12v9" />
      </>
    ),
  };
  return (
    <svg
      className="store-icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {p[k] ?? p.box}
    </svg>
  );
}

const amountText = (b: Box) =>
  b.amount === null
    ? b.size !== null
      ? `— of ${b.size} ${b.unit}`
      : '—'
    : `${+b.amount.toPrecision(4)}${b.size ? ` of ${b.size}` : ''} ${b.unit}`;
const fill = (b: Box) => (b.amount !== null && b.size ? Math.max(0, Math.min(1, b.amount / b.size)) : null);
const Fill = ({ b }: { b: Box }) => {
  const f = fill(b);
  return f === null ? null : (
    <span className={'fill' + (f < 0.15 ? ' low' : '')} title={`${Math.round(f * 100)} % left`}>
      <i style={{ width: `${f * 100}%` }} />
    </span>
  );
};

/** Inventory: storage places with divisions, containers, consumption, the substances the containers are of, the storage types. */
export default function Inventory({
  canEdit,
  openId = null,
  dups = 0,
  use = null,
}: {
  canEdit: boolean;
  /** the Lab manager page opened Consumption ('') or a substance's consumption (0.62) */
  use?: string | null;
  openId?: number | null;
  /** a notification asked to review possible duplicate substances (0.54) */
  dups?: number;
}) {
  type Tab = 'storage' | 'containers' | 'use' | 'chems' | 'types';
  const [tab, setTab] = useState<Tab>(() => {
    try {
      return (localStorage.getItem('psc-inv-tab') as Tab) || 'storage';
    } catch {
      return 'storage';
    }
  });
  const [inv, setInv] = useState<Inv | null>(null),
    [chems, setChems] = useState<Chemical[]>([]),
    [err, setErr] = useState(''),
    [edit, setEdit] = useState<Partial<Box> | null>(null),
    routeId = edit?.id ?? null,
    [area, setArea] = useState<number | null>(null);
  const load = () => {
    api<Inv>('/inventory')
      .then(setInv)
      .catch((e) => setErr(e.message));
    api<Chemical[]>('/chemicals')
      .then(setChems)
      .catch(() => {});
  };
  useEffect(() => {
    load();
  }, []);
  useRefresh(load, ['inventory', 'batches']);
  useItemRoute('chem', routeId);
  useEffect(() => {
    if (dups) go('chems');
  }, [dups]);
  useEffect(() => {
    // '' opens the tab, a name also opens that substance
    if (use !== null) go('use');
  }, [use]);
  // a container found with the search (Ctrl K) opens directly
  useEffect(() => {
    const c = openId && inv?.containers.find((x) => x.id === openId);
    if (c) setEdit(c);
  }, [openId, inv === null]);
  const go = (t: Tab) => {
    setTab(t);
    setArea(null);
    try {
      localStorage.setItem('psc-inv-tab', t);
    } catch {
      /* ignore */
    }
  };
  const where = (b: Box) => {
    const a = inv?.areas.find((x) => x.id === b.area_id),
      s = a?.shelves.find((x) => x.id === b.shelf_id);
    return a ? a.name + (s ? ', ' + s.name : '') : '—';
  };
  const tabs: [Tab, string][] = [
    ['storage', 'Storage'],
    ['containers', 'Containers'],
    ['use', 'Consumption'],
    ['chems', 'Substances'],
    ...(canEdit ? [['types', 'Storage types'] as [Tab, string]] : []),
  ];
  return (
    <div className="inventory">
      <div className="inline toolbar-row">
        <Seg value={tab} on={go} small opts={tabs} />
        <div className="grow" />
        {!canEdit && tab !== 'use' && <span className="mut small">View only. Editing needs the Inventory tag.</span>}
      </div>
      {err && <p className="err">{err}</p>}
      {tab === 'chems' ? (
        <Substances chems={chems} canEdit={canEdit} reload={load} dups={dups} />
      ) : !inv ? (
        <p className="mut">Loading…</p>
      ) : tab === 'storage' ? (
        area !== null && inv.areas.some((a) => a.id === area) ? (
          <AreaView
            a={inv.areas.find((a) => a.id === area)!}
            inv={inv}
            chems={chems}
            canEdit={canEdit}
            onBack={() => setArea(null)}
            reload={load}
            onEdit={setEdit}
          />
        ) : (
          <Areas inv={inv} chems={chems} canEdit={canEdit} onOpen={setArea} onEdit={setEdit} reload={load} />
        )
      ) : tab === 'containers' ? (
        <Containers inv={inv} chems={chems} canEdit={canEdit} where={where} onEdit={setEdit} reload={load} />
      ) : tab === 'types' ? (
        <Types inv={inv} reload={load} />
      ) : (
        <Consumption inv={inv} chems={chems} first={use} />
      )}
      {edit && (
        <ContainerForm
          init={edit}
          inv={inv!}
          chems={chems}
          canEdit={canEdit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            load();
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ storage
/** The type picker: a segmented row of the storage types, each with its icon. */
function TypePick({ types, value, on }: { types: SType[]; value: number | null; on: (id: number) => void }) {
  return (
    <div className="type-pick" role="radiogroup" aria-label="Type">
      {types.map((t) => (
        <button
          key={t.id}
          type="button"
          role="radio"
          aria-checked={value === t.id}
          className={value === t.id ? 'on' : ''}
          onClick={() => on(t.id)}
        >
          <StoreIcon k={t.icon} size={18} />
          {t.name}
        </button>
      ))}
    </div>
  );
}

/**
 * A container matches a search by its name, its substance's name, short name or other names, its CAS or its barcode (0.62, the
 * group's feedback: people open the storage cards to look for a chemical). CAS also matches without its dashes.
 */
const findsBox = (b: Box, chems: Chemical[], q: string) => {
  const t = q.trim().toLowerCase();
  if (!t) return true;
  const c = chems.find((x) => x.id === b.chem_id),
    digits = t.replace(/-/g, '');
  return (
    [b.name, c?.name, c?.s, ...(c?.aka ?? []), b.barcode].some((x) => x?.toLowerCase().includes(t)) ||
    (/^\d[\d-]*$/.test(t) && [b.cas, c?.cas].some((x) => x?.replace(/-/g, '').includes(digits)))
  );
};
/** Where a container sits: storage › division. */
const placeOf = (inv: Inv, b: Box) => {
  const a = inv.areas.find((x) => x.id === b.area_id),
    sh = a?.shelves.find((x) => x.id === b.shelf_id);
  return a ? [a.name, sh?.name].filter(Boolean).join(' › ') : 'No place';
};

/** One container found by a search: what it is, where it is, what is left. */
function Found({ b, inv, chems, onEdit }: { b: Box; inv: Inv; chems: Chemical[]; onEdit: (b: Box) => void }) {
  const c = chems.find((x) => x.id === b.chem_id);
  return (
    <button className="box-row found" onClick={() => onEdit(b)}>
      <span className="box-name">
        <b>{b.name}</b>
        <span className="mut small">
          {placeOf(inv, b)}
          {c?.s && c.s !== b.name ? ` · ${c.s}` : ''}
          {b.cas ? ` · ${b.cas}` : ''}
        </span>
      </span>
      {b.expires && daysTo(b.expires) < 0 && <Badge tone="err">Expired</Badge>}
      {b.status === 'unopened' && <Badge>Unopened</Badge>}
      <span className={'amt' + ((fill(b) ?? 1) < 0.15 ? ' low' : '')}>{amountText(b)}</span>
    </button>
  );
}

function NewStorage({ types, onClose, onMade }: { types: SType[]; onClose: () => void; onMade: (id: number) => void }) {
  const [name, setName] = useState(''),
    [type, setType] = useState<number | null>(types[0]?.id ?? null),
    [err, setErr] = useState('');
  const make = (e: React.FormEvent) => {
    e.preventDefault();
    api<{ id: number }>('/inventory/areas', 'POST', { name: name.trim(), type_id: type })
      .then((r) => onMade(r.id))
      .catch((x) => setErr(x.message));
  };
  return (
    <Dialog title="New storage" onClose={onClose}>
      <form className="stack-form-sm" onSubmit={make}>
        <label className="fld">
          <span>Name</span>
          <input autoFocus value={name} placeholder="Flammables cabinet" onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="fld">
          <span>Type</span>
          <TypePick types={types} value={type} on={setType} />
        </div>
        <p className="mut small">Add its shelves, trays or drawers after creating it.</p>
        {err && <p className="err small">{err}</p>}
        <div className="dialog-actions">
          <button type="button" className="link" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" disabled={!name.trim()}>
            Create storage
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function Areas({
  inv,
  chems,
  canEdit,
  onOpen,
  onEdit,
  reload,
}: {
  inv: Inv;
  chems: Chemical[];
  canEdit: boolean;
  onOpen: (id: number) => void;
  onEdit: (b: Box) => void;
  reload: () => void;
}) {
  const [making, setMaking] = useState(false),
    // 0.62: one search across every storage (the group: they open the cards only to find a chemical); never focused by itself
    [q, setQ] = useState('');
  const loose = inv.containers.filter((c) => !c.area_id && c.status !== 'empty').length,
    found = q.trim()
      ? inv.containers
          .filter((b) => b.status !== 'empty' && findsBox(b, chems, q))
          .sort((x, y) => x.name.localeCompare(y.name) || placeOf(inv, x).localeCompare(placeOf(inv, y)))
      : null;
  return (
    <>
      <div className="inline inv-bar">
        {inv.areas.length > 0 || inv.containers.length > 0 ? (
          <input
            type="search"
            className="inv-search"
            placeholder="Find a chemical in every storage: name, short name, CAS or barcode"
            aria-label="Find a chemical in every storage"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQ('')}
          />
        ) : null}
        <div className="grow" />
        {canEdit && (
          <button className="btn" onClick={() => setMaking(true)}>
            New storage
          </button>
        )}
      </div>
      {found ? (
        <section className="inv-found" aria-live="polite">
          <p className="mut small">
            {found.length
              ? `${found.length} container${found.length === 1 ? '' : 's'} found`
              : `Nothing found for “${q.trim()}”. Empty containers are left out; find them under Containers.`}
          </p>
          {found.length > 0 && (
            <div className="div-body">
              {found.map((b) => (
                <Found key={b.id} b={b} inv={inv} chems={chems} onEdit={onEdit} />
              ))}
            </div>
          )}
        </section>
      ) : (
        <>
          {!inv.areas.length && (
            <div className="inv-empty">
              <p>
                {canEdit
                  ? 'Add the cabinets, desiccators and gloveboxes of the lab, then their shelves and the containers on them.'
                  : 'No storage yet. Someone with the Inventory tag can add the lab’s cabinets and gloveboxes.'}
              </p>
            </div>
          )}
          <div className="inv-areas">
            {inv.areas.map((a) => {
              const t = typeOf(inv, a),
                n = inv.containers.filter((c) => c.area_id === a.id && c.status !== 'empty').length;
              // 0.62: the name, the divisions and how many containers; the bars per division are gone (the group's feedback)
              return (
                <button key={a.id} className="area-card" onClick={() => onOpen(a.id)}>
                  <div className="area-top">
                    <span className="icon-tile" title={t?.name ?? 'No type'}>
                      <StoreIcon k={t?.icon ?? 'box'} />
                    </span>
                    <b className="area-name">{a.name}</b>
                  </div>
                  <p className="area-divs small">
                    {a.shelves.length ? a.shelves.map((x) => x.name).join(' · ') : 'No divisions'}
                  </p>
                  <span className="area-n small">
                    {n} container{n === 1 ? '' : 's'}
                  </span>
                </button>
              );
            })}
          </div>
          {loose > 0 && (
            <p className="mut small">
              {loose} container{loose === 1 ? ' has' : 's have'} no place yet. Find {loose === 1 ? 'it' : 'them'} under
              Containers.
            </p>
          )}
        </>
      )}
      {making && (
        <NewStorage
          types={inv.types}
          onClose={() => setMaking(false)}
          onMade={(id) => {
            setMaking(false);
            reload();
            onOpen(id);
          }}
        />
      )}
    </>
  );
}

function EditStorage({
  a,
  types,
  onClose,
  onSaved,
}: {
  a: Area;
  types: SType[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(a.name),
    [type, setType] = useState(a.type_id),
    [place, setPlace] = useState(a.place),
    [err, setErr] = useState('');
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    api('/inventory/areas/' + a.id, 'PATCH', { name: name.trim(), type_id: type, place })
      .then(onSaved)
      .catch((x) => setErr(x.message));
  };
  return (
    <Dialog title="Edit storage" onClose={onClose}>
      <form className="stack-form-sm" onSubmit={save}>
        <label className="fld">
          <span>Name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="fld">
          <span>Type</span>
          <TypePick types={types} value={type} on={setType} />
        </div>
        <label className="fld">
          <span>Where in the lab</span>
          <input value={place} placeholder="Room 12, by the fume hood" onChange={(e) => setPlace(e.target.value)} />
        </label>
        {err && <p className="err small">{err}</p>}
        <div className="dialog-actions">
          <button type="button" className="link" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" disabled={!name.trim()}>
            Save changes
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function AreaView({
  a,
  inv,
  chems,
  canEdit,
  onBack,
  reload,
  onEdit,
}: {
  a: Area;
  inv: Inv;
  chems: Chemical[];
  canEdit: boolean;
  onBack: () => void;
  reload: () => void;
  onEdit: (b: Partial<Box>) => void;
}) {
  const [err, setErr] = useState(''),
    [showEmpty, setShowEmpty] = useState(false),
    [editing, setEditing] = useState(false),
    [adding, setAdding] = useState(false),
    [newName, setNewName] = useState(''),
    [renaming, setRenaming] = useState<number | null>(null),
    // 0.62: a search in this storage only; not focused by itself (Richard: the cursor moves only when the person moves it)
    [q, setQ] = useState('');
  const key = 'psc-inv-closed-' + a.id;
  const [closed, setClosed] = useState<number[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? '[]');
    } catch {
      return [];
    }
  });
  const toggle = (id: number) => {
    const n = closed.includes(id) ? closed.filter((x) => x !== id) : [...closed, id];
    setClosed(n);
    try {
      localStorage.setItem(key, JSON.stringify(n));
    } catch {
      /* ignore */
    }
  };
  const run = (p: Promise<unknown>) =>
    p
      .then(() => {
        setErr('');
        reload();
      })
      .catch((e) => setErr(e.message));
  const t = typeOf(inv, a),
    searching = !!q.trim(),
    here = inv.containers.filter(
      (c) => c.area_id === a.id && (showEmpty || c.status !== 'empty') && findsBox(c, chems, q),
    );
  // divisions are reordered by dragging their handle ("Not in a division" stays last); saved when the dragging pauses
  const [local, setLocal] = useState<Shelf[] | null>(null),
    saveT = useRef(0);
  const shelves = local ?? a.shelves;
  const order = useReorder(
    shelves,
    (l) => {
      setLocal(l);
      window.clearTimeout(saveT.current);
      saveT.current = window.setTimeout(
        () =>
          run(api(`/inventory/areas/${a.id}/shelves/order`, 'PUT', { ids: l.map((x) => x.id) })).finally(() =>
            setLocal(null),
          ),
        500,
      );
    },
    'division',
  );
  const groups: { s: Shelf | null; list: Box[] }[] = [
    ...(local ?? a.shelves).map((s) => ({ s, list: here.filter((c) => c.shelf_id === s.id) })),
    { s: null, list: here.filter((c) => !c.shelf_id || !a.shelves.some((s) => s.id === c.shelf_id)) },
  ];
  const addDivision = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    run(api(`/inventory/areas/${a.id}/shelves`, 'POST', { name: newName.trim() })).then(() => {
      setNewName('');
      setAdding(false);
    });
  };
  return (
    <div className="area-page">
      <button className="link back" onClick={onBack}>
        ‹ All storage
      </button>
      <header className="area-head">
        <span className="icon-tile big">
          <StoreIcon k={t?.icon ?? 'box'} size={28} />
        </span>
        <div className="area-id">
          <h2>{a.name}</h2>
          <span className="mut">
            {t?.name ?? 'No type'}
            {a.place ? `, ${a.place}` : ''}
          </span>
        </div>
        <div className="grow" />
        {canEdit && (
          <button className="btn secondary" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
        {canEdit && (
          <button
            className="btn"
            onClick={() => onEdit({ area_id: a.id, shelf_id: null, unit: 'g', status: 'unopened' })}
          >
            Add container
          </button>
        )}
      </header>
      {err && <p className="err small">{err}</p>}
      {(a.shelves.length > 0 || here.length > 0 || searching) && (
        <div className="inline area-find">
          <input
            type="search"
            className="inv-search"
            placeholder={`Find in ${a.name}: name, short name, CAS or barcode`}
            aria-label={`Find in ${a.name}`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQ('')}
          />
          {searching && (
            <span className="mut small" aria-live="polite">
              {here.length ? `${here.length} found` : `Nothing found in ${a.name}`}
            </span>
          )}
        </div>
      )}
      <div className="divisions">
        {groups
          // while searching, only the divisions with something found, opened
          .filter((g) => (searching ? g.list.length : g.s || g.list.length))
          .map((g) => {
            const id = g.s?.id ?? 0,
              open = searching || !closed.includes(id),
              k = g.s ? shelves.indexOf(g.s) : -1;
            return (
              <section
                key={id}
                ref={k >= 0 ? order.rowRef(k) : undefined}
                className={'division' + (open ? ' open' : '') + (k >= 0 && order.drag === k ? ' dragging' : '')}
              >
                <div className="div-head">
                  {canEdit && <DragHandle h={order.handle(k)} show={k >= 0 && shelves.length > 1} />}
                  {renaming === id && g.s ? (
                    <form
                      className="div-rename"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const v = (e.currentTarget.elements.namedItem('n') as HTMLInputElement).value.trim();
                        if (v) run(api('/inventory/shelves/' + id, 'PATCH', { name: v })).then(() => setRenaming(null));
                      }}
                    >
                      <input
                        name="n"
                        autoFocus
                        defaultValue={g.s.name}
                        onBlur={() => setRenaming(null)}
                        onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
                      />
                    </form>
                  ) : (
                    <button className="div-toggle" aria-expanded={open} onClick={() => toggle(id)}>
                      <svg className="chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                        <path
                          d="M4 2.5 7.5 6 4 9.5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                      <span className="div-name">{g.s ? g.s.name : 'Not in a division'}</span>
                      <span className="div-n">{g.list.length}</span>
                    </button>
                  )}
                  <div className="grow" />
                  {canEdit && (
                    <span className="div-actions">
                      <button
                        className="link small"
                        onClick={() =>
                          onEdit({ area_id: a.id, shelf_id: g.s?.id ?? null, unit: 'g', status: 'unopened' })
                        }
                      >
                        Add here
                      </button>
                      {g.s && (
                        <button className="link small" onClick={() => setRenaming(id)}>
                          Rename
                        </button>
                      )}
                      {g.s && (
                        <button
                          className="link small danger-link"
                          onClick={() =>
                            window.confirm(`Remove the division “${g.s!.name}”? Its containers stay in ${a.name}.`) &&
                            run(api('/inventory/shelves/' + id, 'DELETE'))
                          }
                        >
                          Remove
                        </button>
                      )}
                    </span>
                  )}
                </div>
                {open && (
                  <div className="div-body">
                    {g.list.length ? (
                      g.list.map((b) => (
                        <button
                          key={b.id}
                          className={'box-row' + (b.status === 'empty' ? ' empty' : '')}
                          onClick={() => onEdit(b)}
                        >
                          <span className="box-name">
                            <b>{b.name}</b>
                            <span className="mut small">
                              {[b.supplier, b.lot && `lot ${b.lot}`].filter(Boolean).join(', ')}
                            </span>
                          </span>
                          {b.expires && daysTo(b.expires) < 30 && (
                            <Badge tone={daysTo(b.expires) < 0 ? 'err' : 'warn'}>
                              {daysTo(b.expires) < 0 ? 'Expired' : 'Expires soon'}
                            </Badge>
                          )}
                          {b.status !== 'in use' && <Badge>{b.status === 'unopened' ? 'Unopened' : 'Empty'}</Badge>}
                          <Fill b={b} />
                          <span className="amt">{amountText(b)}</span>
                        </button>
                      ))
                    ) : (
                      <p className="mut small div-empty">Nothing here yet.</p>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        {!a.shelves.length && !here.length && !searching && (
          <p className="mut">Divide this storage into shelves, trays or drawers, then add containers to them.</p>
        )}
      </div>
      <div className="inline area-tail">
        {canEdit &&
          (adding ? (
            <form className="inline add-div" onSubmit={addDivision}>
              <input
                autoFocus
                value={newName}
                placeholder="Top shelf, tray 2, left drawer…"
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setAdding(false)}
              />
              <button className="btn" disabled={!newName.trim()}>
                Add division
              </button>
              <button type="button" className="link" onClick={() => setAdding(false)}>
                Cancel
              </button>
            </form>
          ) : (
            <button className="btn secondary" onClick={() => setAdding(true)}>
              Add division
            </button>
          ))}
        <div className="grow" />
        <label className="inline small">
          <input type="checkbox" checked={showEmpty} onChange={(e) => setShowEmpty(e.target.checked)} /> Show empty
          containers
        </label>
        {canEdit && (
          <button
            className="link danger-link small"
            onClick={() =>
              window.confirm(
                `Delete “${a.name}” and its divisions? Its containers stay in the inventory, without a place.`,
              ) && run(api('/inventory/areas/' + a.id, 'DELETE')).then(onBack)
            }
          >
            Delete storage
          </button>
        )}
      </div>
      {editing && (
        <EditStorage
          a={a}
          types={inv.types}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            reload();
          }}
        />
      )}
    </div>
  );
}

/** The icon of a storage type: the tile opens a small grid of icons to choose from (Escape or a click outside closes it). */
function IconMenu({ v, on }: { v: Icon; on: (i: Icon) => void }) {
  const [open, setOpen] = useState(false),
    ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
        if (!ref.current?.contains(e.target as Node)) setOpen(false);
      },
      esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <span className="icon-menu" ref={ref}>
      <button
        type="button"
        className={'icon-tile btn-tile' + (open ? ' on' : '')}
        aria-label={`Icon: ${ICON_NAME[v]}. Change`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <StoreIcon k={v} />
      </button>
      {open && (
        <div className="icon-pop" role="listbox" aria-label="Choose an icon">
          {ICONS.map((i) => (
            <button
              key={i}
              type="button"
              role="option"
              aria-selected={v === i}
              className={v === i ? 'on' : ''}
              onClick={() => {
                on(i);
                setOpen(false);
              }}
            >
              <StoreIcon k={i} size={22} />
              <span>{ICON_NAME[i]}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** Storage types: the options in the type picker. Inventory people add, rename, change the icon or remove unused ones. */
function Types({ inv, reload }: { inv: Inv; reload: () => void }) {
  const [name, setName] = useState(''),
    [icon, setIcon] = useState<Icon>('cabinet'),
    [err, setErr] = useState('');
  const run = (p: Promise<unknown>) =>
    p
      .then(() => {
        setErr('');
        reload();
      })
      .catch((e) => setErr(e.message));
  return (
    <div className="types">
      <p className="mut">The options offered when someone creates or edits a storage place.</p>
      <section className="group">
        {inv.types.map((t) => (
          <div key={t.id} className="type-row">
            <IconMenu v={t.icon} on={(i) => run(api('/inventory/types/' + t.id, 'PATCH', { icon: i }))} />
            <input
              aria-label="Type name"
              defaultValue={t.name}
              onBlur={(e) =>
                e.target.value.trim() &&
                e.target.value.trim() !== t.name &&
                run(api('/inventory/types/' + t.id, 'PATCH', { name: e.target.value.trim() }))
              }
            />
            <span className="mut small type-n">{t.n ? `${t.n} in use` : 'Unused'}</span>
            <button
              className="link small danger-link"
              disabled={t.n > 0}
              title={t.n ? 'Change the storage places of this type first' : undefined}
              onClick={() => run(api('/inventory/types/' + t.id, 'DELETE'))}
            >
              Remove
            </button>
          </div>
        ))}
        <form
          className="type-row new"
          onSubmit={(e) => {
            e.preventDefault();
            run(api('/inventory/types', 'POST', { name: name.trim(), icon }).then(() => setName('')));
          }}
        >
          <IconMenu v={icon} on={setIcon} />
          <input
            value={name}
            placeholder="New type, for example Flammables cabinet"
            onChange={(e) => setName(e.target.value)}
          />
          <button className="btn" disabled={!name.trim()}>
            Add type
          </button>
        </form>
      </section>
      {err && <p className="err small">{err}</p>}
    </div>
  );
}

// ------------------------------------------------------------------ containers
function Containers({
  inv,
  chems,
  canEdit,
  where,
  onEdit,
  reload,
}: {
  inv: Inv;
  chems: Chemical[];
  canEdit: boolean;
  where: (b: Box) => string;
  onEdit: (b: Partial<Box>) => void;
  reload: () => void;
}) {
  const [q, setQ] = useState(''),
    [st, setSt] = useState<'' | Box['status']>(''),
    [role, setRole] = useState(''),
    [ctl, setCtl] = useState<'' | 'pf' | 'army'>(''),
    [imp, setImp] = useState(false);
  const ql = q.toLowerCase(),
    of = (b: Box) => chems.find((c) => c.id === b.chem_id);
  const list = inv.containers.filter(
    (b) =>
      (!st ? b.status !== 'empty' : b.status === st) &&
      (!role || !!of(b)?.roles.includes(role)) &&
      (!ctl || !!of(b)?.[ctl]) &&
      (!ql ||
        [b.name, b.cas, b.supplier, b.lot, b.barcode, where(b), of(b)?.s, ...(of(b)?.aka ?? [])].some((x) =>
          x?.toLowerCase().includes(ql),
        )),
  );
  return (
    <>
      <div className="inline" style={{ marginBottom: 12 }}>
        <input
          type="search"
          placeholder="Search name, short name, CAS, supplier, lot, barcode, place"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">
          <option value="">All roles</option>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </select>
        <select value={ctl} onChange={(e) => setCtl(e.target.value as typeof ctl)} aria-label="Controlled">
          <option value="">Controlled or not</option>
          <option value="pf">Federal Police</option>
          <option value="army">Army</option>
        </select>
        <select value={st} onChange={(e) => setSt(e.target.value as any)}>
          <option value="">Not empty</option>
          {STATUS.map((s) => (
            <option key={s} value={s}>
              {s[0].toUpperCase() + s.slice(1)}
            </option>
          ))}
        </select>
        <div className="grow" />
        {canEdit && (
          <button className="btn secondary" onClick={() => setImp(true)}>
            Import
          </button>
        )}
        {canEdit && (
          <button className="btn" onClick={() => onEdit({ unit: 'g', status: 'unopened' })}>
            Add container
          </button>
        )}
      </div>
      {imp && (
        <Import
          inv={inv}
          chems={chems}
          onClose={() => setImp(false)}
          onDone={() => {
            setImp(false);
            reload();
          }}
        />
      )}
      <section className="group scroll">
        <table className="list inv-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Left</th>
              <th>Where</th>
              <th>Supplier</th>
              <th>Lot</th>
              <th>Expires</th>
              <th>Added</th>
              <th>Last change</th>
            </tr>
          </thead>
          <tbody>
            {list.map((b) => (
              <tr key={b.id} className={'clickable' + (b.status === 'empty' ? ' mut' : '')} onClick={() => onEdit(b)}>
                <td>
                  <b>{of(b)?.s || b.name}</b>
                  {of(b)?.s && <div className="mut small">{b.name}</div>}
                  {b.cas && <div className="mut small">CAS {b.cas}</div>}
                  {b.status !== 'empty' && of(b)?.bottle?.id === b.id && (of(b)?.bottles.length ?? 0) > 1 && (
                    <div className="small">Used in recipes</div>
                  )}
                </td>
                <td className="nowrap">
                  <Fill b={b} /> {amountText(b)}
                  {b.status !== 'in use' && <div className="mut small">{b.status}</div>}
                </td>
                <td>{where(b)}</td>
                <td>{b.supplier}</td>
                <td>{b.lot}</td>
                <td className={b.expires && daysTo(b.expires) < 0 ? 'err' : ''}>
                  {b.expires ? fmtDate(b.expires) : '—'}
                </td>
                <td className="small">
                  {b.added_by_name ?? '—'}
                  <div className="mut">{fmtDate(b.added_at)}</div>
                </td>
                <td className="small">
                  {b.updated_at ? (
                    <>
                      {b.updated_by_name}
                      <div className="mut">{fmtDate(b.updated_at)}</div>
                    </>
                  ) : (
                    <span className="mut">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.length && <p className="mut">{inv.containers.length ? 'Nothing matches.' : 'No containers yet.'}</p>}
      </section>
    </>
  );
}

/** What records (batches) took from a container (0.45), newest first; its amount went down by these. */
function ContainerTakes({ id }: { id: number }) {
  const [list, setList] = useState<
    {
      id: number;
      at: string;
      what: string;
      link: { view: string; id: number | null } | null;
      amount: number | null;
      unit: string;
      note: string;
    }[]
  >([]);
  useEffect(() => {
    api<typeof list>(`/inventory/containers/${id}/draws`)
      .then(setList)
      .catch(() => {});
  }, [id]);
  if (!list.length) return null;
  return (
    <div className="takes-of">
      <h3 className="form-h">Taken by</h3>
      <ul className="plain small">
        {list.map((d) => (
          <li key={d.id}>
            <span className="mut">{fmtDate(d.at)}</span>{' '}
            {d.link ? <a href={`#/${d.link.view}/${d.link.id}`}>{d.what}</a> : d.what}
            {' · '}
            {d.amount !== null ? (
              fmtAmount(toBase(d.amount, d.unit, isMass(d.unit) ? 'mg' : 'µL') ?? 0, isMass(d.unit) ? 'mg' : 'µL', 4)
            ) : (
              <span className="err">not taken: {d.note}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ContainerForm({
  init,
  inv,
  chems,
  canEdit,
  onClose,
  onSaved,
}: {
  init: Partial<Box>;
  inv: Inv;
  chems: Chemical[];
  canEdit: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState<Partial<Box>>({
      name: '',
      cas: '',
      supplier: '',
      lot: '',
      notes: '',
      barcode: '',
      amount: null,
      size: null,
      purity: null,
      expires: null,
      opened: null,
      ...init,
    }),
    [err, setErr] = useState('');
  const set = (p: Partial<Box>) => setF((x) => ({ ...x, ...p }));
  const area = inv.areas.find((a) => a.id === f.area_id);
  const num = (v: string) => (v === '' ? null : +v);
  // the substance it is of: one already in the lab (by name), or a new one made with this container
  const picked = chems.find((c) => c.name.toLowerCase() === (f.name ?? '').trim().toLowerCase()),
    [useIt, setUseIt] = useState<boolean>(() => (init.id ? !!init.use : !picked?.bottle));
  const save = (over: Partial<Box> = {}) => {
    const g = { ...f, ...over };
    const body = {
      name: g.name,
      chem_id: picked?.id ?? null,
      use: useIt,
      barcode: g.barcode ?? '',
      cas: g.cas,
      amount: g.amount,
      size: g.size,
      unit: g.unit,
      status: g.status,
      area_id: g.area_id ?? null,
      shelf_id: g.shelf_id ?? null,
      supplier: g.supplier,
      lot: g.lot,
      purity: g.purity,
      expires: g.expires || null,
      opened: g.opened || null,
      notes: g.notes,
    };
    (g.id ? api('/inventory/containers/' + g.id, 'PUT', body) : api('/inventory/containers', 'POST', body))
      .then(onSaved)
      .catch((e) => setErr(e.message));
  };
  return (
    <Dialog title={f.id ? (f.name ?? 'Container') : 'Add container'} onClose={onClose} wide>
      <form
        className="box-form"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <fieldset disabled={!canEdit}>
          <div className="grid2">
            <label className="fld span2">
              <span>Substance</span>
              <ChemPicker
                chems={chems}
                label="Substance"
                empty="Pick one, or type a new one"
                value={f.name ?? ''}
                onChange={(name) => set({ name })}
              />
            </label>
            <p className="mut small span2">
              {!f.name?.trim()
                ? 'Pick a substance the lab has, or type a new one.'
                : picked
                  ? `Of ${picked.name}${picked.cas ? `, CAS ${picked.cas}` : ''}${picked.f ? `, ${picked.f}` : ''}. ${picked.bottles.length} other container${picked.bottles.length === 1 ? '' : 's'} in stock.`
                  : 'A new substance: it is made with this container. Set its formula and roles under Substances.'}
            </p>
            <label className="fld">
              <span>Supplier</span>
              <input value={f.supplier ?? ''} onChange={(e) => set({ supplier: e.target.value })} />
            </label>
            <label className="fld">
              <span>Lot</span>
              <input value={f.lot ?? ''} onChange={(e) => set({ lot: e.target.value })} />
            </label>
            <label className="fld">
              <span>CAS number</span>
              <input
                value={picked?.cas || f.cas || ''}
                disabled={!!picked?.cas}
                onChange={(e) => set({ cas: e.target.value })}
              />
            </label>
            <label className="fld">
              <span>Purity</span>
              <span className="with-unit">
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="any"
                  value={f.purity ?? ''}
                  onChange={(e) => set({ purity: num(e.target.value) })}
                />
                <i>%</i>
              </span>
            </label>
          </div>
          <h3 className="form-h">Amount</h3>
          <div className="grid3">
            <label className="fld">
              <span>Left</span>
              <input
                type="number"
                min={0}
                step="any"
                value={f.amount ?? ''}
                onChange={(e) => set({ amount: num(e.target.value) })}
              />
            </label>
            <label className="fld">
              <span>Of a container of</span>
              <input
                type="number"
                min={0}
                step="any"
                value={f.size ?? ''}
                onChange={(e) => set({ size: num(e.target.value) })}
              />
            </label>
            <label className="fld">
              <span>Unit</span>
              <select value={f.unit} onChange={(e) => set({ unit: e.target.value })}>
                {UNITS.map((u) => (
                  <option key={u}>{u}</option>
                ))}
              </select>
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={useIt} onChange={(e) => setUseIt(e.target.checked)} /> Used in recipes
            <span className="mut small">
              {' '}
              (the bottle recipes take: its purity sets the masses of solutions; one per substance)
            </span>
          </label>
          <div className="fld">
            <span>Status</span>
            <Seg
              value={f.status ?? 'unopened'}
              small
              on={(v) => set({ status: v, opened: v === 'in use' && !f.opened ? today() : f.opened })}
              opts={[
                ['unopened', 'Unopened'],
                ['in use', 'In use'],
                ['empty', 'Empty'],
              ]}
            />
          </div>
          <h3 className="form-h">Place and dates</h3>
          <div className="grid2">
            <label className="fld">
              <span>Storage</span>
              <Picker
                label="Storage"
                empty="None"
                value={f.area_id ? String(f.area_id) : ''}
                onChange={(v) => set({ area_id: v ? +v : null, shelf_id: null })}
                options={[
                  { value: '', label: 'None' },
                  ...inv.areas.map((a) => ({ value: String(a.id), label: a.name })),
                ]}
              />
            </label>
            <label className="fld">
              <span>Division</span>
              <Picker
                label="Division"
                disabled={!area?.shelves.length}
                empty={area?.shelves.length ? 'None' : 'No divisions'}
                value={f.shelf_id ? String(f.shelf_id) : ''}
                onChange={(v) => set({ shelf_id: v ? +v : null })}
                options={[
                  { value: '', label: 'None' },
                  ...(area?.shelves ?? []).map((x) => ({ value: String(x.id), label: x.name })),
                ]}
              />
            </label>
            <label className="fld">
              <span>Opened</span>
              <input type="date" value={f.opened ?? ''} onChange={(e) => set({ opened: e.target.value || null })} />
            </label>
            <label className="fld">
              <span>Expires</span>
              <input type="date" value={f.expires ?? ''} onChange={(e) => set({ expires: e.target.value || null })} />
            </label>
            <label className="fld">
              <span>Barcode</span>
              <input value={f.barcode ?? ''} onChange={(e) => set({ barcode: e.target.value })} />
            </label>
            <label className="fld span2">
              <span>Notes</span>
              <textarea rows={2} value={f.notes ?? ''} onChange={(e) => set({ notes: e.target.value })} />
            </label>
          </div>
        </fieldset>
        {f.id && (
          <p className="mut small">
            Added by {f.added_by_name ?? 'someone'} on {fmtDate(f.added_at!)}
            {f.updated_at ? `. Last changed by ${f.updated_by_name} on ${fmtDate(f.updated_at)}.` : '.'}
          </p>
        )}
        {f.id && <ContainerTakes id={f.id} />}
        {err && <p className="err small">{err}</p>}
        {!canEdit && f.id && (
          <div className="dialog-actions">
            <CopyLink view="chem" id={f.id} what={`this container of ${f.name}`} />
          </div>
        )}
        {canEdit && (
          <div className="dialog-actions">
            {f.id && <CopyLink view="chem" id={f.id} what={`this container of ${f.name}`} />}
            {f.id && (
              <button
                type="button"
                className="link danger-link"
                onClick={() =>
                  window.confirm(`Delete this container of ${f.name}? Mark it empty instead to keep its history.`) &&
                  api('/inventory/containers/' + f.id, 'DELETE')
                    .then(onSaved)
                    .catch((e) => setErr(e.message))
                }
              >
                Delete
              </button>
            )}
            <div className="grow" />
            {f.id && f.status !== 'empty' && (
              <button type="button" className="btn secondary" onClick={() => save({ status: 'empty', amount: 0 })}>
                Mark empty
              </button>
            )}
            <button className="btn" disabled={!f.name?.trim()}>
              {f.id ? 'Save changes' : 'Add container'}
            </button>
          </div>
        )}
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ import (an OpenEnventory export or a spreadsheet)
/**
 * Import (0.44): the export is read in the browser (packages/core inventoryCsv.ts), then checked before anything is saved: one
 * line per substance found (its name, as the export gives it in several languages, and its roles) and one per place (which
 * storage place and division it is). Substances already in the lab are found by CAS number or name.
 */
function Import({
  inv,
  chems,
  onClose,
  onDone,
}: {
  inv: Inv;
  chems: Chemical[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [res, setRes] = useState<ImportResult | null>(null),
    [subs, setSubs] = useState<Record<string, { name: string; roles: string[] }>>({}),
    [places, setPlaces] = useState<Record<string, { area: string; shelf: string }>>({}),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState(false),
    [file, setFile] = useState('');
  // an Excel file (the template, 0.54) or a CSV export
  const read = async (f?: File) => {
    if (!f) return;
    let r: ImportResult;
    try {
      r = /\.xlsx$/i.test(f.name)
        ? readInventoryRows(readXlsx(new Uint8Array(await f.arrayBuffer())))
        : readInventory(await f.text());
    } catch {
      return setErr('This file could not be read. Use the template saved as .xlsx, or a CSV file.');
    }
    if (!r.rows.length)
      return setErr('No containers found. Fill in the template, or export a CSV with a header line and a name column.');
    setErr('');
    setRes(r);
    setFile(f.name);
    setSubs(Object.fromEntries(r.substances.map((x) => [x.key, { name: x.name, roles: [] as string[] }])));
    setPlaces(
      Object.fromEntries(
        r.places.map((pl) => [
          pl,
          r.placeParts[pl] ??
            splitPlace(
              pl,
              inv.areas.map((a) => a.name),
            ),
        ]),
      ),
    );
  };
  const inLab = (x: ImportResult['substances'][number]) =>
    chems.find((c) => (x.cas && normCas(c.cas) === x.cas) || c.name.toLowerCase() === subs[x.key]?.name.toLowerCase());
  const go = () => {
    if (!res) return;
    setBusy(true);
    api<{ imported: number }>('/inventory/import', 'POST', {
      file,
      substances: res.substances.map((x) => ({
        key: x.key,
        name: subs[x.key].name.trim() || x.name,
        cas: x.cas,
        s: x.s || undefined,
        aka: x.aka,
        f: x.f,
        smiles: x.smiles || undefined,
        M: x.M ?? undefined,
        d: x.d,
        mp: x.mp,
        bp: x.bp,
        nD: x.nD,
        ghs: x.ghs,
        pf: x.pf,
        army: x.army,
        roles: subs[x.key].roles,
      })),
      containers: res.rows.map((r) => ({
        key: r.key,
        amount: r.amount,
        size: r.size,
        unit: r.unit,
        supplier: r.supplier,
        lot: r.lot,
        purity: r.purity,
        expires: r.expires,
        opened: r.opened,
        notes: r.notes,
        barcode: r.barcode,
        status: r.amount === 0 ? 'empty' : 'in use',
        area: (r.place && places[r.place]?.area.trim()) || undefined,
        shelf: (r.place && places[r.place]?.shelf.trim()) || undefined,
      })),
    })
      .then(onDone)
      .catch((e) => setErr(e.message))
      .finally(() => setBusy(false));
  };
  const toggle = (k: string, r: string) =>
    setSubs((x) => ({
      ...x,
      [k]: { ...x[k], roles: x[k].roles.includes(r) ? x[k].roles.filter((y) => y !== r) : [...x[k].roles, r] },
    }));
  return (
    <section className="group import">
      <div className="inline">
        <h3 className="sub">Import containers</h3>
        <div className="grow" />
        <button className="link" onClick={onClose}>
          Cancel
        </button>
      </div>
      <p className="mut small">
        Fill in the template, or use a CSV export (OpenEnventory, or any spreadsheet saved as CSV with a header line).
        Nothing is saved until you check the substances and places below.
      </p>
      <div className="inline">
        <input type="file" accept=".xlsx,.csv,.tsv,.txt,text/csv" onChange={(e) => read(e.target.files?.[0])} />
        <button type="button" className="link" onClick={downloadTemplate}>
          Download the template
        </button>
      </div>
      {res && (
        <>
          <p className="small">
            {res.rows.length} container{res.rows.length === 1 ? '' : 's'} of {res.substances.length} substance
            {res.substances.length === 1 ? '' : 's'}
            {res.skipped ? `; ${res.skipped} line${res.skipped === 1 ? '' : 's'} that are not containers left out` : ''}
            .<span className="mut"> Read from: {Object.values(res.columns).join(', ')}.</span>
          </p>
          <h4 className="form-h">Substances</h4>
          <div className="scroll">
            <table className="list small import-subs">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>CAS</th>
                  <th>Formula</th>
                  <th>M (g/mol)</th>
                  <th>Roles</th>
                  <th>In the lab</th>
                </tr>
              </thead>
              <tbody>
                {res.substances.map((x) => {
                  const had = inLab(x);
                  return (
                    <tr key={x.key}>
                      <td>
                        <input
                          aria-label={'Name of ' + x.name}
                          value={subs[x.key]?.name ?? ''}
                          onChange={(e) => setSubs({ ...subs, [x.key]: { ...subs[x.key], name: e.target.value } })}
                        />
                        <div className="mut">
                          {x.containers} container{x.containers === 1 ? '' : 's'}
                          {x.pf ? ', Federal Police' : ''}
                          {x.army ? ', Army' : ''}
                        </div>
                      </td>
                      <td>{x.cas || '—'}</td>
                      <td>{x.f || '—'}</td>
                      <td>{x.M ? x.M.toFixed(2) : <span className="err">missing</span>}</td>
                      <td>
                        <div className="chips compact">
                          {ROLES.filter((r) => r !== 'other').map((r) => (
                            <button
                              key={r}
                              type="button"
                              className={'chip' + (subs[x.key]?.roles.includes(r) ? ' on' : '')}
                              aria-pressed={subs[x.key]?.roles.includes(r)}
                              onClick={() => toggle(x.key, r)}
                            >
                              {ROLE_LABEL[r]}
                            </button>
                          ))}
                        </div>
                      </td>
                      <td>{had ? `Yes, as ${had.name}` : <span className="mut">New</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {res.places.length > 0 && (
            <>
              <h4 className="form-h">Places</h4>
              <p className="mut small">
                Which storage place and division each place in the export is ("Cabinet 2 - 07" is read as storage place
                Cabinet 2, division 07). A name that is not a storage place yet makes a new one:{' '}
                {
                  new Set(
                    Object.values(places)
                      .map((x) => x.area.trim().toLowerCase())
                      .filter((a) => a && !inv.areas.some((y) => y.name.toLowerCase() === a)),
                  ).size
                }{' '}
                new storage places as it stands.
              </p>
              <datalist id="imp-areas">
                {inv.areas.map((a) => (
                  <option key={a.id} value={a.name} />
                ))}
              </datalist>
              <div className="scroll">
                <table className="list small">
                  <thead>
                    <tr>
                      <th>In the export</th>
                      <th>Storage place</th>
                      <th>Division</th>
                    </tr>
                  </thead>
                  <tbody>
                    {res.places.map((pl) => (
                      <tr key={pl}>
                        <td>{pl}</td>
                        <td>
                          <input
                            list="imp-areas"
                            aria-label={'Storage place for ' + pl}
                            value={places[pl]?.area ?? ''}
                            onChange={(e) => setPlaces({ ...places, [pl]: { ...places[pl], area: e.target.value } })}
                          />
                        </td>
                        <td>
                          <input
                            aria-label={'Division for ' + pl}
                            value={places[pl]?.shelf ?? ''}
                            onChange={(e) => setPlaces({ ...places, [pl]: { ...places[pl], shelf: e.target.value } })}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <div className="inline">
            <button className="btn" disabled={busy} onClick={go}>
              Import {res.rows.length} container{res.rows.length === 1 ? '' : 's'}
            </button>
          </div>
        </>
      )}
      {err && <p className="err small">{err}</p>}
    </section>
  );
}

/**
 * The inventory template (0.54): an Excel file with one column per field the importer reads and an example row (left out on
 * import if it was not deleted), and a sheet saying what goes in each column.
 */
function downloadTemplate() {
  downloadBytes(
    'inventory-template.xlsx',
    xlsx([
      {
        name: 'Inventory',
        rows: [INVENTORY_TEMPLATE.map((c) => c.header), INVENTORY_TEMPLATE.map((c) => c.example)],
        widths: INVENTORY_TEMPLATE.map((c) => Math.max(12, c.header.length + 4, String(c.example).length + 2)),
      },
      {
        name: 'Notes',
        rows: [
          ['Column', 'What to write'],
          ...INVENTORY_TEMPLATE.map((c) => [c.header, c.note || 'As written on the container.']),
          [],
          ['', 'One row per container. Containers with the same CAS number, or the same name, are one substance.'],
          ['', 'Delete the example row. If it is left in, the import leaves it out.'],
          ['', 'Nothing is saved until you check the substances and places on the import screen.'],
        ],
        widths: [18, 100],
      },
    ]),
  );
}

// ------------------------------------------------------------------ consumption
type Row = UseRow;

function Consumption({ inv, chems, first }: { inv: Inv; chems: Chemical[]; first?: string | null }) {
  const [rep, setRep] = useState<UseReport | null>(null),
    [p, setP] = useState<Period>('week'),
    // 0.62: the Lab manager page opens a substance here
    [open, setOpen] = useState<string | null>(first ?? null),
    [err, setErr] = useState('');
  useEffect(() => {
    api<UseReport>('/inventory/use')
      .then(setRep)
      .catch((e) => setErr(e.message));
  }, []);
  useEffect(() => {
    if (first) setOpen(first);
  }, [first]);
  const rows = useMemo<Row[]>(() => (rep ? consumptionRows(rep, inv.containers, chems, p) : []), [rep, p, inv, chems]);
  if (err) return <p className="err">{err}</p>;
  if (!rep) return <p className="mut">Reading what was used…</p>;
  const label = p === 'week' ? 'week' : 'month',
    sel = rows.find((r) => r.name === open);
  return (
    <>
      <div className="inline" style={{ marginBottom: 10 }}>
        <Seg
          value={p}
          on={setP}
          small
          opts={[
            ['week', 'By week'],
            ['month', 'By month'],
          ]}
        />
        <span className="mut small">{rep.basis.join(' ')} Stock from the containers not marked empty.</span>
      </div>
      {!rows.length ? (
        <p className="mut">No reagent use in the last {p === 'week' ? '26 weeks' : '12 months'}.</p>
      ) : (
        <section className="group scroll">
          <table className="list use-table">
            <thead>
              <tr>
                <th>Substance</th>
                <th>Use per {label}</th>
                <th>This {label}</th>
                <th>Average</th>
                <th>In stock</th>
                <th>Lasts until</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const cur = r.s[r.s.length - 1]?.v ?? 0,
                  out = r.stock !== null && Number.isFinite(r.f.days) ? new Date(Date.now() + r.f.days * 864e5) : null,
                  warn = out && r.f.days < 30,
                  flag = r.f.unusual.some(Boolean);
                return (
                  <tr
                    key={r.name}
                    className={'clickable' + (open === r.name ? ' on' : '')}
                    onClick={() => setOpen(open === r.name ? null : r.name)}
                  >
                    <td>
                      <b title={r.name}>{chemShort(chems, r.name)}</b>
                      {flag && (
                        <>
                          {' '}
                          <Badge tone="warn">unusual use</Badge>
                        </>
                      )}
                    </td>
                    <td>
                      <Spark s={r.s} unusual={r.f.unusual} />
                    </td>
                    <td>{cur ? fmtAmount(cur, r.base) : '—'}</td>
                    <td>{r.f.rate ? fmtAmount(r.f.rate, r.base) : '—'}</td>
                    <td>{r.stock === null ? <span className="mut">no container</span> : fmtAmount(r.stock, r.base)}</td>
                    <td className={warn ? 'err' : ''}>
                      {r.stock === null
                        ? '—'
                        : out
                          ? `${fmtDate(out.toISOString())} (${Math.round(r.f.days)} d)`
                          : r.stock <= 0
                            ? 'out of stock'
                            : 'no recent use'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
      {sel && <UseDetail r={sel} p={p} />}
    </>
  );
}

const Spark = ({ s, unusual }: { s: { v: number }[]; unusual: boolean[] }) => {
  const m = Math.max(...s.map((x) => x.v), 1e-9),
    w = 4,
    g = 1.5;
  return (
    <svg className="spark" width={s.length * (w + g)} height={22} aria-hidden>
      {s.map((x, i) => (
        <rect
          key={i}
          x={i * (w + g)}
          y={22 - (x.v / m) * 20}
          width={w}
          height={Math.max(x.v > 0 ? 1.5 : 0.6, (x.v / m) * 20)}
          className={unusual[i] ? 'u' : x.v > 0 ? '' : 'z'}
        />
      ))}
    </svg>
  );
};

/** One chemical: use per period as bars (unusual ones marked), the average line, and the batches behind it. */
function UseDetail({ r, p }: { r: Row; p: Period }) {
  const W = 760,
    H = 220,
    L = 58,
    B = 28,
    T = 12,
    n = r.s.length,
    bw = (W - L - 10) / n,
    max = Math.max(...r.s.map((x) => x.v), r.f.rate, 1e-9) * 1.1;
  const Y = (v: number) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, 0.5, 1].map((k) => k * max);
  const lab = (s: string) =>
    p === 'month'
      ? new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { month: '2-digit', year: 'numeric', timeZone: 'UTC' })
      : new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const step = Math.ceil(n / 9);
  return (
    <section className="group use-detail">
      <div className="inline">
        <b className="use-title" title={r.name}>
          {r.name}
        </b>
        <span className="mut small">
          Average {fmtAmount(r.f.rate, r.base)} per {p} over the last {p === 'week' ? 8 : 6} complete {p}s
          {r.stock !== null ? `, ${fmtAmount(r.stock, r.base)} in stock` : ''}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        className="use-chart"
        role="img"
        aria-label={`Use of ${r.name} per ${p}`}
      >
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={L} x2={W - 10} y1={Y(t)} y2={Y(t)} className="grid" />
            <text x={L - 6} y={Y(t)} textAnchor="end" dominantBaseline="central">
              {fmtAmount(t, r.base)}
            </text>
          </g>
        ))}
        {r.s.map((x, i) => (
          <g key={x.start}>
            <rect
              x={L + i * bw + 1.5}
              y={Y(x.v)}
              width={Math.max(1, bw - 3)}
              height={Y(0) - Y(x.v)}
              className={r.f.unusual[i] ? 'u' : i === n - 1 ? 'cur' : ''}
            >
              <title>{`${lab(x.start)}: ${fmtAmount(x.v, r.base)}${r.f.unusual[i] ? ' (unusual)' : ''}${i === n - 1 ? ` (this ${p}, so far)` : ''}`}</title>
            </rect>
            {i % step === 0 && (
              <text x={L + i * bw + bw / 2} y={H - 10} textAnchor="middle">
                {lab(x.start)}
              </text>
            )}
          </g>
        ))}
        {r.f.rate > 0 && (
          <>
            <line x1={L} x2={W - 10} y1={Y(r.f.rate)} y2={Y(r.f.rate)} className="avg" />
            <text x={W - 12} y={Y(r.f.rate) - 5} textAnchor="end" className="avg-t">
              average
            </text>
          </>
        )}
      </svg>
      <p className="mut small">
        Used for:{' '}
        {r.batches
          .slice(-12)
          .reverse()
          .map((b) => `${b.code} (${fmtDate(b.date)}) ${fmtAmount(b.v, r.base)}`)
          .join(', ')}
        {r.batches.length > 12 ? ', …' : ''}
      </p>
    </section>
  );
}
