import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { db } from './db.js';
import { modules } from './modules.js';

/**
 * Activity log: who changed what, when and from where. Every accepted change through the API is recorded (never the content of
 * the change, so no passwords or data end up here), plus sign-ins, failed sign-ins and refused requests.
 * Each row carries a hash of the previous row's hash and its own fields (a hash chain): editing or deleting a row in the database
 * breaks the chain from that row on, and the check in Admin settings › Security shows where.
 * Rows older than two years are removed once a day; the hash the oldest kept row links to is kept, so the check still works.
 */

export type AuditRow = {
  id: number;
  at: string;
  user_id: number | null;
  username: string;
  ip: string;
  action: string;
  target: string;
  status: number;
  prev: string;
  hash: string;
};
const fields = (r: Omit<AuditRow, 'id' | 'hash'>) =>
  [r.at, r.user_id ?? '', r.username, r.ip, r.action, r.target, r.status, r.prev].join('\u001f');
const digest = (r: Omit<AuditRow, 'id' | 'hash'>) => createHash('sha256').update(fields(r)).digest('hex');
const GENESIS = '0'.repeat(64);

export function audit(e: {
  user_id?: number | null;
  username?: string;
  ip?: string;
  action: string;
  target?: string;
  status?: number;
}) {
  const last = db.prepare('SELECT hash FROM audit ORDER BY id DESC LIMIT 1').get() as { hash: string } | undefined;
  const r = {
    at: new Date().toISOString(),
    user_id: e.user_id ?? null,
    username: e.username ?? '',
    ip: e.ip ?? '',
    action: e.action,
    target: (e.target ?? '').slice(0, 300),
    status: e.status ?? 200,
    prev: last?.hash ?? GENESIS,
  };
  db.prepare('INSERT INTO audit(at,user_id,username,ip,action,target,status,prev,hash) VALUES(?,?,?,?,?,?,?,?,?)').run(
    r.at,
    r.user_id,
    r.username,
    r.ip,
    r.action,
    r.target,
    r.status,
    r.prev,
    digest(r),
  );
}

/** Walks the whole chain; returns the first row that does not match (edited, inserted or deleted rows). */
export function verifyAudit(): { ok: boolean; rows: number; brokenAt?: { id: number; at: string } } {
  let prev: string | null =
      (db.prepare("SELECT value FROM meta WHERE key='audit_anchor'").get() as { value: string } | undefined)?.value ??
      GENESIS,
    n = 0;
  for (const r of db.prepare('SELECT * FROM audit ORDER BY id').iterate() as Iterable<AuditRow>) {
    n++;
    if ((prev !== null && r.prev !== prev) || digest(r) !== r.hash)
      return { ok: false, rows: n, brokenAt: { id: r.id, at: r.at } };
    prev = r.hash;
  }
  return { ok: true, rows: n };
}

/** Readable names for the core's API routes that change something (modules add theirs). Unknown routes are logged with their
 * method and path. */
const LABEL: Record<string, string> = {
  'POST /api/users': 'Created a user',
  'PATCH /api/users/:id': 'Changed a user',
  'DELETE /api/users/:id': 'Deleted a user',
  'PUT /api/users/:id/tags': 'Changed the tags of a user',
  'POST /api/tags': 'Created a tag',
  'PATCH /api/tags/:id': 'Changed a tag',
  'DELETE /api/tags/:id': 'Deleted a tag',
  'POST /api/equipment': 'Added equipment',
  'PATCH /api/equipment/:id': 'Changed equipment',
  'DELETE /api/equipment/:id': 'Removed equipment',
  'POST /api/equipment/:id/move': 'Moved equipment',
  'PUT /api/equipment/:id/people': 'Chose who is responsible for equipment',
  'POST /api/equipment/:id/training/:uid': 'Marked someone as trained on equipment',
  'DELETE /api/equipment/:id/training/:uid': 'Removed someone’s training on equipment',
  'POST /api/equipment/:id/off': 'Set equipment out of service',
  'DELETE /api/equipment/off/:oid': 'Ended an out-of-service period',
  'POST /api/places': 'Added a place',
  'PATCH /api/places/:id': 'Renamed a place',
  'DELETE /api/places/:id': 'Removed a place',
  'POST /api/groups': 'Created a group',
  'PATCH /api/groups/:id': 'Changed a group',
  'DELETE /api/groups/:id': 'Moved a group to the trash',
  'POST /api/groups/:id/invite': 'Invited people to a group',
  'POST /api/groups/:id/answer': 'Answered an invitation to a group',
  'DELETE /api/groups/:id/members/:uid': 'Left a group, or took someone out of it',
  'PATCH /api/me': 'Changed own profile',
  'POST /api/me/password': 'Changed own password',
  'POST /api/chemicals': 'Added a chemical',
  'PUT /api/chemicals/:id': 'Edited a substance',
  'DELETE /api/chemicals/:id': 'Moved a substance to the trash',
  'POST /api/chemicals/:id/merge': 'Merged two substances',
  'POST /api/chemicals/duplicates/not': 'Marked two substances as not the same',
  'POST /api/inventory/import': 'Imported containers',
  'POST /api/inventory/purge': 'Purged the inventory',
  'POST /api/inventory/imports/:id/undo': 'Undid an import',
  'POST /api/backups': 'Made a backup',
  'PUT /api/backups/mirror': 'Changed the backup copy folder',
  'GET /api/backups/:name': 'Downloaded a backup',
  'GET /api/backups/key': 'Viewed the backup key',
  'GET /api/backups/recovery': 'Downloaded the recovery file',
  'POST /api/backups/recovery/saved': 'Confirmed the recovery file is saved',
  'PUT /api/settings/figure': 'Changed the figure logo',
  'PUT /api/lab': 'Changed the lab setup',
  'PUT /api/screen/settings': 'Changed the lab screen',
  'POST /api/screen/close': 'Signed out the lab screens',
  'PUT /api/fun': 'Changed the funny settings',
  'POST /api/updates/check': 'Checked for updates',
  'PUT /api/updates/settings': 'Changed the update settings',
  'POST /api/updates/download': 'Downloaded an update',
  'POST /api/updates/install': 'Started installing an update',
  'GET /api/audit/export': 'Exported the activity log',
  'PUT /api/network': 'Changed the network settings',
};
/** Changes not worth a line: presence, personal view settings, marking notifications read. */
const SKIP = [
  /^POST \/api\/presence/,
  /^PUT \/api\/prefs/,
  /^POST \/api\/login$/,
  /^POST \/api\/logout$/,
  // logged by the handlers themselves, with who and what
  /^POST \/api\/login\//,
  /^POST \/api\/setup$/,
  /^POST \/api\/setup\/restore/,
  /^POST \/api\/tray\//,
  /^POST \/api\/screen\/open$/,
  /^POST \/api\/network\/check$/,
  /^POST \/api\/access-requests/,
  /^POST \/api\/users$/,
  /\/read$/,
  /^POST \/api\/notifications/,
];
/** Reads that are themselves sensitive and are logged. */
const LOGGED_READS = new Set([
  'GET /api/backups/:name',
  'GET /api/backups/key',
  'GET /api/backups/recovery',
  'GET /api/audit/export',
]);

/** What a row refers to, looked up before the handler runs (so a deleted item still has its name). */
function nameOf(route: string, params: Record<string, string>): string {
  const id = Number(params.id);
  const q = (sql: string) =>
    Number.isFinite(id) ? (db.prepare(sql).get(id) as { n: string } | undefined)?.n : undefined;
  // the core's records, then what the modules name (0.43)
  const own: [string, string][] = [
    ['/api/users/', "SELECT username || ' (' || name || ')' AS n FROM users WHERE id=?"],
    ['/api/chemicals/', 'SELECT name AS n FROM chemicals WHERE id=?'],
    ['/api/groups/', 'SELECT name AS n FROM lab_groups WHERE id=?'],
    ['/api/tags/', 'SELECT name AS n FROM tags WHERE id=?'],
    ['/api/equipment/:id', 'SELECT name AS n FROM equipment WHERE id=?'],
  ];
  const hit = [...own, ...modules().flatMap((m) => m.audit?.names ?? [])].find(([p]) => route.startsWith(p));
  const n = hit ? q(hit[1]) : route.startsWith('/api/backups/:name') ? params.name : undefined;
  const rest = Object.entries(params)
    .filter(([k]) => k !== 'id' && k !== 'name')
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');
  return [n ?? (params.id ? `#${params.id}` : ''), rest].filter(Boolean).join(' · ');
}

export const ipOf = (req: any) => String(req.ip ?? '').replace(/^::ffff:/, '');

export function registerAudit(app: FastifyInstance, auth: (need?: any) => any) {
  app.addHook('preHandler', async (req: any) => {
    const route = req.routeOptions?.url ?? '',
      key = `${req.method} ${route}`;
    if (!route.startsWith('/api/') || SKIP.some((r) => r.test(key))) return;
    if (req.method === 'GET' && !LOGGED_READS.has(key)) return;
    req.auditKey = key;
    req.auditTarget = nameOf(route, req.params ?? {});
  });
  app.addHook('onResponse', async (req: any, reply) => {
    let key = req.auditKey as string | undefined;
    if (!key) {
      // refused before the handler (not signed in, not allowed, cross-site): changes only
      const route = req.routeOptions?.url ?? '';
      if (
        !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ||
        !route.startsWith('/api/') ||
        ![401, 403].includes(reply.statusCode) ||
        SKIP.some((r) => r.test(`${req.method} ${route}`))
      )
        return;
      key = `${req.method} ${route}`;
    }
    const ok = reply.statusCode < 400;
    if (!ok && ![401, 403].includes(reply.statusCode)) return; // validation errors etc. change nothing
    audit({
      user_id: req.user?.id,
      username: req.user?.username,
      ip: ipOf(req),
      action:
        (ok ? '' : 'Refused: ') +
        (LABEL[key] ?? modules().find((m) => m.audit?.labels[key])?.audit?.labels[key] ?? key),
      target: req.auditTarget ?? nameOf(req.routeOptions?.url ?? '', req.params ?? {}),
      status: reply.statusCode,
    });
  });

  // ---- reading the log (admins) ----
  const where = (q: any) => {
    const w: string[] = [],
      a: (string | number)[] = [];
    if (q.user) {
      w.push('user_id=?');
      a.push(+q.user);
    }
    if (q.q) {
      w.push('(action LIKE ? OR target LIKE ? OR username LIKE ? OR ip LIKE ?)');
      const s = `%${String(q.q).replace(/[%_]/g, '')}%`;
      a.push(s, s, s, s);
    }
    if (q.refused === '1') w.push('status>=400');
    if (q.before) {
      w.push('id<?');
      a.push(+q.before);
    }
    return { sql: w.length ? 'WHERE ' + w.join(' AND ') : '', a };
  };
  app.get('/api/audit', { preHandler: auth(true) }, async (req: any) => {
    const { sql, a } = where(req.query);
    const rows = db
      .prepare(`SELECT id,at,user_id,username,ip,action,target,status FROM audit ${sql} ORDER BY id DESC LIMIT 101`)
      .all(...a) as any[];
    return { rows: rows.slice(0, 100), more: rows.length > 100 };
  });
  app.get('/api/audit/verify', { preHandler: auth(true) }, async () => verifyAudit());
  app.get('/api/audit/export', { preHandler: auth(true) }, async (req: any, reply) => {
    const { sql, a } = where(req.query);
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      'id,time (UTC),username,address,action,item,status,hash',
      ...(db.prepare(`SELECT * FROM audit ${sql} ORDER BY id`).all(...a) as AuditRow[]).map((r) =>
        [r.id, r.at, r.username, r.ip, r.action, r.target, r.status, r.hash].map(esc).join(','),
      ),
    ];
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="activity-log-${new Date().toISOString().slice(0, 10)}.csv"`)
      .send('﻿' + lines.join('\r\n'));
  });

  /** Old rows go; the hash the first kept row links to is remembered, so the check still starts from a known value. */
  const prune = () => {
    const cut = new Date(Date.now() - 730 * 864e5).toISOString();
    const first = db.prepare('SELECT id,prev FROM audit WHERE at>=? ORDER BY id LIMIT 1').get(cut) as
      { id: number; prev: string } | undefined;
    if (!first || !db.prepare('SELECT 1 FROM audit WHERE id<? LIMIT 1').get(first.id)) return;
    db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('audit_anchor',?)").run(first.prev);
    db.prepare('DELETE FROM audit WHERE id<?').run(first.id);
  };
  prune();
  setInterval(prune, 864e5).unref();
}
