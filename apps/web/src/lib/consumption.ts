import { forecast, periodStart, series, toBase, amountIn, type Period } from '@psc/core';
import type { Chemical } from '../views/common';

/**
 * What the lab used, per substance (0.42, Inventory › Consumption). Shared since 0.62 with the Lab manager page's consumption at a
 * glance, so both say the same about what is left and how long it lasts.
 */

/** What the modules report they took (0.42): one entry per record (a batch), with its planned amounts per chemical. */
export type UseReport = {
  basis: string[];
  events: { label: string; date: string; uses: { name: string; mg?: number; ul?: number }[] }[];
};
type Container = {
  name: string;
  chem_id: number | null;
  amount: number | null;
  unit: string;
  status: string;
};
export type UseRow = {
  name: string;
  base: 'mg' | 'µL';
  s: { start: string; v: number }[];
  stock: number | null;
  f: ReturnType<typeof forecast>;
  batches: { code: string; date: string; v: number }[];
};

export const today = () => new Date().toISOString().slice(0, 10);

/**
 * One row per substance used in the last `n` periods (this one included): use per period, the stock in containers not marked empty,
 * and the forecast over the last `rateOver` complete periods (8 weeks or 6 months by default). Those running out first come first.
 */
export function consumptionRows(
  rep: UseReport,
  containers: Container[],
  chems: Chemical[],
  p: Period,
  n = p === 'week' ? 26 : 12,
  rateOver?: number,
): UseRow[] {
  const by = new Map<string, { date: string; code: string; u: { mg?: number; ul?: number } }[]>();
  for (const b of rep.events)
    for (const u of b.uses) {
      const k = u.name.trim();
      if (!by.has(k)) by.set(k, []);
      by.get(k)!.push({ date: b.date, code: b.label, u });
    }
  let start = periodStart(today(), p);
  for (let i = 1; i < n; i++) {
    const d = new Date(start + 'T00:00:00Z');
    if (p === 'week') d.setUTCDate(d.getUTCDate() - 7);
    else d.setUTCMonth(d.getUTCMonth() - 1);
    start = d.toISOString().slice(0, 10);
  }
  return [...by.entries()]
    .map(([name, ev]) => {
      const c = chems.find((x) => x.name.toLowerCase() === name.toLowerCase()),
        dens = c?.d ?? null;
      const liquid = c?.role === 'solvent' || ev.every((e) => !e.u.mg);
      const base: 'mg' | 'µL' = liquid ? 'µL' : 'mg';
      const s = series(
        ev.map((e) => ({ date: e.date, v: amountIn(e.u, base, dens) })),
        p,
        start,
        today(),
      ).filter((x) => x.start >= start);
      const boxes = containers.filter(
        (b) =>
          b.status !== 'empty' &&
          b.amount !== null &&
          (b.chem_id === c?.id || b.name.toLowerCase() === name.toLowerCase()),
      );
      const parts = boxes.map((b) => toBase(b.amount!, b.unit, base, dens)),
        stock = boxes.length ? parts.reduce<number>((a, v) => a + (v ?? 0), 0) : null;
      return {
        name,
        base,
        s,
        stock,
        f: forecast(s, stock ?? 0, p, rateOver),
        batches: ev.map((e) => ({ code: e.code, date: e.date, v: amountIn(e.u, base, dens) })),
      };
    })
    .filter((r) => r.s.some((x) => x.v > 0))
    .sort(
      (a, b) =>
        (a.stock === null ? 1 : 0) - (b.stock === null ? 1 : 0) || a.f.days - b.f.days || a.name.localeCompare(b.name),
    );
}
