import type { FC, ReactNode } from 'react';
import type { Me } from '../ctx';
import type { Booking, Eq } from '../views/Calendar';

/**
 * What a module adds to the app's screens (0.42): its pages, grouped in the side menu, and its part of the Overview. The core
 * (Shell, Overview) only knows modules through this, never by name.
 */

/** Opens a page, and an item on it; `extra` carries what a page needs besides the id (the calendar's batch to schedule). */
export type Open = (view: string, id?: number | null, extra?: Record<string, unknown>) => void;
export type PageProps = {
  me: Me;
  openId: number | null;
  onOpen: (id: number | null) => void;
  open: Open;
  extra: Record<string, unknown>;
  /** the installed modules (the Calendar looks for a tray among them) */
  modules: WebModule[];
};
export type Page = { key: string; label: string; short?: string; render: (p: PageProps) => ReactNode };
/**
 * A heading in the side menu. `pages` are the module's own, or the key of a core page to show in this group ('cal'): a core page
 * no module places keeps its own spot. `tab` makes the group a tab on phones.
 */
export type Group = { group: string; tab?: string; pages: (Page | string)[] };

/** One number on the Overview: a plain label, one big value, one line of context. */
export type Stat = { label: string; value: string; note?: ReactNode; tone?: 'best' | 'median' };
/** How the Overview names whose it is ('The lab', 'You'). */
export type Who = { subj: string; title: string; record: string };
/** The core's part of the period overview (people, equipment, steps that did not go as planned), as the server sends it. */
export type CoreDash = {
  from: string;
  to: string;
  unit: 'week' | 'month';
  lab: { hours: number; workHours: number };
  digest: {
    setbacks: {
      id: number;
      outcome: string;
      reason: string;
      equipment: string;
      subject: string;
      step: string;
      user: string;
      start: string;
    }[];
    waiting: number;
  };
};
export type SumProps<M = any> = { m: M; d: CoreDash; who: Who; label: string; open: Open };
export type PersonProps<M = any> = { m: M; open: Open };
/** Who a My progress page is about (0.60), for its slide. */
export type PersonHead = { id: number; name: string; username: string; tags: { name: string }[] };
/** The group a group's page is about (0.63), for its module parts and its slides. */
export type GroupHead = {
  id: number;
  name: string;
  color: string;
  members: { id: number; name: string }[];
  /** the viewer is a member: picks the lines the group follows, sees the members' private work */
  member: boolean;
};
export type GroupProps<M = any> = { m: M; group: GroupHead; open: Open; reload: () => void };

/**
 * A module's part of the Overview (0.42; reworked in 0.60): its numbers and body on the Lab page, a person's activity in a few
 * words on Students, and its part of My progress with that page's slide.
 */
export type OverviewPart<M = any, PM = any, P = any> = {
  /** the Lab page's numbers for the period */
  stats(m: M): Stat[];
  /** what one person did in a period, in a few words each (empty: nothing) */
  doing(pm: PM): string[];
  /** they did something in the period (by default: `doing` says something) */
  active?(pm: PM): boolean;
  /** the Lab page under the numbers: the period's best work, its lists */
  Lab?: FC<SumProps<M>>;
  /** My progress: numbers, charts and lists */
  Person?: FC<PersonProps<P>>;
  /** My progress › Export: the slide of this person's progress (null: nothing to export) */
  PersonExport?: FC<{ m: P; who: PersonHead; onClose: () => void }>;
  /** its section of the Lab manager page (0.62; it reads what it needs itself) */
  Manager?: FC<{ open: Open }>;
  /** a group's page (0.63): what the group follows, from what its server part sent */
  Group?: FC<GroupProps>;
  /** a group's page › Export: the group's slides (0.63) */
  GroupExport?: FC<{ m: any; group: GroupHead; onClose: () => void }>;
  /** there is something to export on a group's page */
  groupExports?(m: any): boolean;
};

/** A block a module's calendar tray hands to the Calendar to drag onto a day and time (0.43). */
export type TrayDrag = {
  eq: number;
  /** minutes */
  dur: number;
  color: string;
  label: string;
  /** where the pointer holds it, in minutes from its start */
  grab: number;
  /** books it at the time it was dropped on */
  book(start: string, end: string): Promise<{ offHours?: boolean }>;
};
export type TrayProps = {
  /** what the Calendar was opened with (the batch to schedule) */
  id: number;
  eqs: Eq[];
  trained: number[];
  isAdmin: boolean;
  /** a phone: the tray does not fit */
  narrow: boolean;
  /** changes when bookings did: read them again */
  version: number;
  onDrag(d: TrayDrag): void;
  close(): void;
  open: Open;
};

/**
 * The phone layout (0.55): on a screen narrower than 760 px the app opens a layout of its own with a bar at the bottom
 * (Today, the modules' tabs, Inventory, Schedule). A module adds a tab (Electronic Devices: Run sheet) and its part of Today.
 */
export type PhoneProps = {
  me: Me;
  /** opens a tab of the phone layout, and an item on it */
  go: (tab: string, id?: number | null) => void;
  /** the item open on this tab */
  openId: number | null;
  /** opens what a desktop page shows ('batches', id): its phone tab when there is one, else the full app */
  view: (view: string, id?: number | null) => void;
};
export type PhoneTab = { key: string; label: string; Icon: FC<{ size?: number }>; render: FC<PhoneProps> };

export type WebModule = {
  id: string;
  groups: Group[];
  /** permissions a tag can give besides the core's (0.58), shown in the tag's window */
  perms?: { key: string; label: string; note: string }[];
  overview?: OverviewPart;
  /** a tray under the Calendar, when the Calendar is opened with `extra[param]` (Electronic Devices: a batch to schedule) */
  calendarTray?: { param: string; Tray: FC<TrayProps> };
  /** after "Concluded" for one of its subjects ('batch'): what the module asks next (the run data); `onClose` when done */
  afterOutcome?: Record<string, FC<{ booking: Booking; onClose: () => void }>>;
  /** always mounted next to the pages (windows a module opens from anywhere, such as the data package) */
  Overlay?: FC;
  /** its part of the lab screen's second page (0.59), from what its server part sent (`m`); `logo`: the lab logo's address, or '' */
  screen?: FC<{ m: any; logo: string }>;
  /** the second page's top right (0.60.2): the week's best devices */
  screenTop?: FC<{ m: any }>;
  /**
   * a fourth screen of its own (0.61.2: Electronic Devices' lines of research): its name under Display mode › Show, the screen
   * from what its server part sent, and the choice of what it shows (ids an admin picks; null: the module's default)
   */
  screenPage?: {
    label: string;
    Page: FC<{ m: any }>;
    Settings?: FC<{ value: number[] | null; on: (v: number[] | null) => void }>;
  };
  /** its place in the phone layout (0.55): a tab in the bottom bar, its part of Today, where its notifications open */
  phone?: { tab?: PhoneTab; Today?: FC<PhoneProps>; views?: Record<string, string> };
};
