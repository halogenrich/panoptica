import { useEffect, useMemo, useRef, useState } from 'react';

/** A row of a list of things people make: who made it, and whether it is the viewer's. */
export type Owned = { owner: string; mine?: boolean | number };

// the viewer's own things are kept under this key, so the choice holds when their name changes
const ME = '\u0000me';

/**
 * Whose things a list shows (0.61.2, the group's feedback): a dropdown of toggle buttons, one per person who owns something
 * in the list, the viewer first. Nothing picked = everyone. The choice is remembered per list in this browser.
 */
export function usePeople<T extends Owned>(list: string, rows: T[] | null) {
  const key = 'psc-people-' + list;
  const [pick, setPick] = useState<string[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? '[]');
      return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const save = (v: string[]) => {
    setPick(v);
    try {
      if (v.length) localStorage.setItem(key, JSON.stringify(v));
      else localStorage.removeItem(key);
    } catch {
      /* private mode: the choice lasts this visit */
    }
  };
  const who = (r: Owned) => (r.mine ? ME : r.owner);
  const people = useMemo(() => {
    const n = new Map<string, number>();
    for (const r of rows ?? []) n.set(who(r), (n.get(who(r)) ?? 0) + 1);
    return [...n]
      .map(([k, count]) => ({ k, name: k === ME ? 'You' : k, count }))
      .sort((a, b) => (a.k === ME ? -1 : b.k === ME ? 1 : a.name.localeCompare(b.name)));
  }, [rows]);
  // people who no longer own anything in the list are ignored, so a stale choice never empties it
  const on = rows ? pick.filter((p) => people.some((x) => x.k === p)) : pick;
  return {
    filter: (r: T) => !on.length || on.includes(who(r)),
    /** true when the list is narrowed to some people: the empty state says so */
    narrowed: on.length > 0,
    node:
      people.length > 1 || on.length ? (
        <PeopleMenu
          people={people}
          on={on}
          set={(k) => save(on.includes(k) ? on.filter((x) => x !== k) : [...on, k])}
          clear={() => save([])}
        />
      ) : null,
  };
}

function PeopleMenu({
  people,
  on,
  set,
  clear,
}: {
  people: { k: string; name: string; count: number }[];
  on: string[];
  set: (k: string) => void;
  clear: () => void;
}) {
  const [open, setOpen] = useState(false),
    ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const f = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation(); // a sheet behind stays open
      setOpen(false);
    };
    document.addEventListener('mousedown', f);
    document.addEventListener('keydown', k, true);
    return () => {
      document.removeEventListener('mousedown', f);
      document.removeEventListener('keydown', k, true);
    };
  }, [open]);
  const names = people.filter((p) => on.includes(p.k)).map((p) => p.name);
  const label = !names.length ? 'Everyone' : names.length === 1 ? names[0] : `${names[0]} and ${names.length - 1} more`;
  return (
    <div className="people" ref={ref}>
      <button
        type="button"
        className={'btn small-btn secondary people-btn' + (names.length ? ' narrowed' : '')}
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={`Whose to show: ${label}`}
        onClick={() => setOpen(!open)}
      >
        <span className="people-label">{label}</span>
        <svg viewBox="0 0 12 12" aria-hidden width="10" height="10">
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <div className="people-menu" role="group" aria-label="Whose to show">
          <div className="people-head">
            <span>Show what these people made</span>
            {names.length > 0 && (
              <button type="button" className="link" onClick={clear}>
                Everyone
              </button>
            )}
          </div>
          <div className="people-chips">
            {people.map((p) => (
              <button
                key={p.k}
                type="button"
                className={'chip' + (on.includes(p.k) ? ' on' : '')}
                aria-pressed={on.includes(p.k)}
                onClick={() => set(p.k)}
              >
                <span>{p.name}</span>
                <span className="people-n">{p.count}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
