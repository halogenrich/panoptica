import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function Seg<T extends string>({
  value,
  opts,
  on,
  small,
}: {
  value: T;
  opts: [T, ReactNode][];
  on: (v: T) => void;
  small?: boolean;
}) {
  return (
    <div className={'seg' + (small ? ' sm' : '')} role="tablist">
      {opts.map(([k, l]) => (
        <button
          key={k}
          // never submits the form it sits in (0.51: the sign-in footer toggle in Lab setup saved the form when clicked)
          type="button"
          role="tab"
          aria-selected={k === value}
          className={k === value ? 'on' : ''}
          onClick={() => on(k)}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

const openModals: number[] = [];
let modalSeq = 0;

/**
 * Centered sheet on desktop, full screen on phones, rendered on top of the page so sheets can open inside other sheets.
 * Escape and the backdrop close only the topmost one (the caller guards unsaved changes).
 */
/**
 * Escape closes the top-most sheet or dialog only. Modals and dialogs share one stack (0.61.1: a dialog opened over a sheet
 * used to close the sheet under it, whose listener came first).
 */
export function useTopEscape(onClose: () => void) {
  const id = useRef(++modalSeq).current,
    close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    openModals.push(id);
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openModals[openModals.length - 1] === id) {
        e.stopImmediatePropagation();
        close.current();
      }
    };
    window.addEventListener('keydown', h);
    return () => {
      window.removeEventListener('keydown', h);
      openModals.splice(openModals.indexOf(id), 1);
    };
  }, []);
}

export function Modal({
  children,
  onClose,
  wide,
  className = '',
}: {
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  className?: string;
}) {
  useTopEscape(onClose);
  return createPortal(
    <div
      className="scrim modal-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={'modal' + (wide ? ' wide' : '') + (className ? ' ' + className : '')}
        role="dialog"
        aria-modal="true"
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Prints one piece of content on its own (for example a run sheet from inside a sheet), instead of the whole screen. */
export function usePrint() {
  const [node, setNode] = useState<ReactNode>(null);
  /*
   * The sheet stays in the page (hidden on screen, the only thing printed) until the person is back in the app. Clearing it
   * right after window.print() returned printed the page itself in browsers whose print() does not wait for the dialog
   * (Safari): by the time they laid out the print, the sheet was gone. A later click or key press ends print mode.
   */
  useEffect(() => {
    if (!node) return;
    const body = document.body;
    body.classList.add('print-mode');
    let wait = 0;
    const end = () => setNode(null);
    const t = setTimeout(() => {
      window.print();
      wait = window.setTimeout(() => {
        window.addEventListener('pointerdown', end, true);
        window.addEventListener('keydown', end, true);
      }, 1000);
    }, 80);
    return () => {
      clearTimeout(t);
      clearTimeout(wait);
      window.removeEventListener('pointerdown', end, true);
      window.removeEventListener('keydown', end, true);
      body.classList.remove('print-mode');
    };
  }, [node]);
  return {
    print: (n: ReactNode) => setNode(n),
    portal: node ? createPortal(<div className="print-portal">{node}</div>, document.body) : null,
  };
}

export function useToast() {
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(''), 4500);
    return () => clearTimeout(t);
  }, [msg]);
  return {
    show: setMsg,
    node: msg ? (
      <div className="toast" role="status">
        {msg}
      </div>
    ) : null,
  };
}

export const Badge = ({ children, tone }: { children: ReactNode; tone?: 'ac' | 'warn' | 'err' }) => (
  <span className={'badge' + (tone ? ' ' + tone : '')}>{children}</span>
);

export function Empty({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <svg
        width="56"
        height="56"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M9 3h6M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3" />
        <path d="M7.5 15h9" />
      </svg>
      <h3>{title}</h3>
      <p className="mut">{text}</p>
      {action}
    </div>
  );
}

export const fmtDate = (s: string) => {
  // a date without a time (a measurement day) is that calendar day, not midnight UTC (the day before in Brazil)
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (day) return `${day[3]}/${day[2]}/${day[1]}`;
  const d = new Date(s.replace(' ', 'T') + (s.includes('Z') ? '' : 'Z'));
  return isNaN(+d) ? s : d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
};
/** Dates are English with the day first (06/11/2026) and times 24 h, whatever the browser's language. */
export const fmtDateTime = (s: string) => {
  const d = new Date(s.replace(' ', 'T') + (s.includes('Z') || /[+-]\d\d:\d\d$/.test(s) ? '' : 'Z'));
  return isNaN(+d)
    ? s
    : `${d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' })} ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
};

/** Cards or list for the item screens; one choice for the whole app, remembered in this browser. */
export function useLayout(): ['cards' | 'list', (v: 'cards' | 'list') => void] {
  const [v, setV] = useState<'cards' | 'list'>(() => {
    try {
      return (localStorage.getItem('psc.layout') as 'cards' | 'list') || 'cards';
    } catch {
      return 'cards';
    }
  });
  useEffect(() => {
    const f = () => {
      try {
        setV((localStorage.getItem('psc.layout') as 'cards' | 'list') || 'cards');
      } catch {
        /* storage unavailable */
      }
    };
    window.addEventListener('psc-layout', f);
    return () => window.removeEventListener('psc-layout', f);
  }, []);
  return [
    v,
    (x) => {
      setV(x);
      try {
        localStorage.setItem('psc.layout', x);
      } catch {
        /* storage unavailable */
      }
      window.dispatchEvent(new Event('psc-layout'));
    },
  ];
}
export function LayoutToggle({ v, on }: { v: 'cards' | 'list'; on: (v: 'cards' | 'list') => void }) {
  return (
    <span className="hide-phone">
      <Seg
        value={v}
        opts={[
          ['cards', 'Cards'],
          ['list', 'List'],
        ]}
        on={on}
        small
      />
    </span>
  );
}
