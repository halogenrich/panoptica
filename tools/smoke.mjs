// Security and data-safety checks against a real server with a throw-away database. Run: npm run test:server
// Starts a fake GitHub API too, to test the update download and its checksum.
import { spawn, execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect, createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'psc-smoke-')),
  // free ports from the system (fixed ones can fall in ranges Windows reserves)
  freePort = () =>
    new Promise((res) => {
      const s = createNetServer().listen(0, '127.0.0.1', () => {
        const p = s.address().port;
        s.close(() => res(p));
      });
    }),
  PORT = await freePort(),
  GH = await freePort();
const base = `http://127.0.0.1:${PORT}`,
  PW = 'Admin-pass-for-tests-26';
let failed = 0;
const ok = (cond, what) => {
  console.log(`${cond ? '  ok  ' : '  FAIL'} ${what}`);
  if (!cond) failed++;
};

// ---- fake GitHub: one release with a zip, its checksum and its signature (and a wrong checksum or signature on demand)
let zip = Buffer.from('PK fake zip for the update test');
const good = createHash('sha256').update(zip).digest('hex');
let sum = good;
// releases are signed; the test signs with a key of its own and gives the server its public half
const testKey = generateKeyPairSync('ed25519'),
  goodSig = sign(null, zip, testKey.privateKey).toString('base64');
let sig = goodSig; // null: a release with no signature
const published = new Date().toISOString();
const fetched = []; // the assets the app downloaded
const gh = createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer test-token') {
    res.writeHead(404);
    return res.end('{}');
  }
  if (req.url === '/repos/lab/app/releases/latest') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(
      JSON.stringify({
        tag_name: 'v99.0.0',
        name: 'v99.0.0',
        body: 'notes',
        published_at: published,
        html_url: 'x',
        // 0.46: a package per combination of modules, and panoptica.zip with every module (ids 11-13, 21-23, 31-33)
        assets: ['panoptica.zip', 'panoptica-devices.zip', 'panoptica-core.zip'].flatMap((n, i) => [
          { id: 10 * (i + 1) + 1, name: n, size: zip.length },
          { id: 10 * (i + 1) + 2, name: n + '.sha256', size: 64 },
          ...(sig ? [{ id: 10 * (i + 1) + 3, name: n + '.sig', size: 89 }] : []),
        ]),
      }),
    );
  }
  const a = req.url.match(/^\/repos\/lab\/app\/releases\/assets\/(\d+)$/);
  if (a) {
    fetched.push(+a[1]);
    const k = +a[1] % 10;
    if (k === 1 || k === 2 || (k === 3 && sig)) {
      res.writeHead(200);
      return res.end(k === 1 ? zip : k === 2 ? `${sum}  panoptica.zip\n` : sig + '\n');
    }
  }
  res.writeHead(404);
  res.end('{}');
}).listen(GH, '127.0.0.1');

const env = {
  ...process.env,
  PORT: String(PORT),
  HOST: '127.0.0.1',
  DB_PATH: join(tmp, 'data.db'),
  BACKUP_DIR: join(tmp, 'backups'),
  CONFIG_DIR: join(tmp, 'config'),
  UPDATES_DIR: join(tmp, 'updates'),
  ADMIN_USER: 'admin',
  ADMIN_PASSWORD: PW,
  UPDATE_API: `http://127.0.0.1:${GH}`,
  UPDATE_REPO: 'lab/app',
  PANOPTICA_TEST: '1',
  // a module that exists only in the tests, next to Electronic Devices (0.41); the packaged server runs without it
  ...(process.argv.includes('--built') ? {} : { PANOPTICA_TEST_MODULE: join(root, 'tools/fake-module.ts') }),
  // --core (0.43): the core alone, without Electronic Devices (with the test module when run from source)
  ...(process.argv.includes('--core') && !process.argv.includes('--built') ? { PANOPTICA_MODULES: 'none' } : {}),
  UPDATE_PUBLIC_KEY: testKey.publicKey.export({ type: 'spki', format: 'pem' }),
};
// --built: the same checks against the packaged server (out/panoptica, made by tools/package.mjs), the file labs run.
// --core: the core alone (0.43); with --built, the package made with no module (out/core/panoptica).
const BUILT = process.argv.includes('--built'),
  CORE = process.argv.includes('--core'),
  MODULES = CORE ? [] : ['devices'],
  DEV = MODULES.includes('devices'),
  serverCwd = BUILT
    ? join(root, CORE ? 'out/core/panoptica/apps/server' : 'out/panoptica/apps/server')
    : join(root, 'apps/server'),
  serverArgs = BUILT ? ['--no-warnings', 'dist/server.mjs'] : ['--import', 'tsx', 'src/index.ts'];
const srv = spawn(process.execPath, serverArgs, {
  cwd: serverCwd,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
srv.stdout.on('data', (d) => {
  log += d;
});
srv.stderr.on('data', (d) => {
  log += d;
});
const done = (code) => {
  srv.kill();
  gh.close();
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* Windows */
  }
  process.exit(code);
};
// up to a minute: from source, a cold Windows runner compiles the core and the modules on the first start
for (let i = 0; i < 300 && !log.includes('Server listening'); i++) await new Promise((r) => setTimeout(r, 200));
if (!log.includes('Server listening')) {
  console.error('the server did not start in a minute:\n' + log);
  done(1);
}

let cookie = '';
const call = async (method, path, body, headers = {}) => {
  const r = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  let j;
  try {
    j = JSON.parse(t);
  } catch {
    j = t;
  }
  return { s: r.status, j, h: r.headers };
};

console.log('Sign-in');
ok((await call('POST', '/api/login', { username: 'admin', password: 'wrong' })).s === 401, 'wrong password refused');
ok(
  (await call('POST', '/api/login', { username: 'nobody', password: 'wrong' })).s === 401,
  'unknown user refused the same way',
);
const li = await call('POST', '/api/login', { username: 'admin', password: PW });
ok(li.s === 200, 'right password accepted');
const set = li.h.get('set-cookie') ?? '';
cookie = set.split(';')[0];
ok(/HttpOnly/i.test(set) && /SameSite=Lax/i.test(set), 'session cookie is HttpOnly and SameSite=Lax');
const raw = cookie.split('=')[1];
const { DatabaseSync } = await import('node:sqlite');
const db = new DatabaseSync(env.DB_PATH, { timeout: 5000 }); // wait for the server's writes instead of failing on a lock
ok(
  !db.prepare('SELECT 1 FROM sessions WHERE token=?').get(raw) && !!db.prepare('SELECT 1 FROM sessions').get(),
  'session stored as a hash, not the cookie value',
);
ok(
  !/admin|Admin-pass/.test(db.prepare('SELECT hash FROM users WHERE username=?').get('admin').hash),
  'password stored as a hash',
);

console.log('Headers');
const me = await call('GET', '/api/me');
ok(me.s === 200, 'signed in');
ok(
  (me.h.get('content-security-policy') ?? '').includes("script-src 'self'") &&
    (me.h.get('content-security-policy') ?? '').includes("frame-ancestors 'none'"),
  'Content-Security-Policy',
);
ok(
  me.h.get('x-content-type-options') === 'nosniff' &&
    me.h.get('x-frame-options') === 'DENY' &&
    me.h.get('referrer-policy') === 'same-origin',
  'nosniff, no framing, no referrer',
);
ok(me.h.get('cache-control') === 'no-store', 'API answers are not cached');

console.log('Cross-site requests and permissions');
ok(
  (await call('POST', '/api/backups', null, { origin: 'https://evil.example' })).s === 403,
  'change from another website refused',
);
ok((await call('POST', '/api/backups', null, { origin: base })).s === 200, 'change from the app itself accepted');
const c0 = cookie;
cookie = '';
ok((await call('GET', '/api/users')).s === 401, 'not signed in: refused');
cookie = c0;

console.log('Accounts and passwords');
{
  const pub = (await call('GET', '/api/lab/public')).j;
  ok(pub.setup === null, 'set up already (an admin exists): no setup screens');
  ok((await call('POST', '/api/setup', { admin: {}, lab: {} })).s === 409, 'the setup cannot run again');
}
const photo = 'data:image/png;base64,iVBORw0KGgo=';
const askBody = {
  firstNames: 'Ana',
  surnames: 'de Souza',
  surname: 'Souza',
  email: 'ana@lab.example',
  birthDate: '1999-04-02',
  department: 'Applied Physics',
  supervisor: 'Prof. Lima',
  photo,
};
const asked = await call('POST', '/api/access-requests', askBody);
ok(
  asked.s === 200 && asked.j.username === 'anas',
  `access request: username ${asked.j.username} (first name + surname letter)`,
);
ok((await call('POST', '/api/access-requests', askBody)).s === 409, 'one waiting request per email');
const asked2 = await call('POST', '/api/access-requests', { ...askBody, firstNames: 'Ána', email: 'ana2@lab.example' });
ok(asked2.j.username === 'anaso', 'same name: the next letter of the surname, never a number');
ok((await call('POST', '/api/login/check', { username: 'anas' })).j.next === 'pending', 'waiting for an admin');
ok((await call('POST', '/api/login/check', { username: 'nobody' })).s === 404, 'unknown username: no such user');
ok(
  db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind='access'").get().n === 2,
  'admins are told about each request',
);
const reqs = (await call('GET', '/api/access-requests')).j;
const r1 = reqs.find((r) => r.username === 'anas'),
  r2 = reqs.find((r) => r.username === 'anaso');
ok((await call('POST', `/api/access-requests/${r2.id}/decline`, { reason: 'Not in the lab' })).s === 200, 'declined');
const dc = (await call('POST', '/api/login/check', { username: 'anaso' })).j;
ok(dc.next === 'declined' && dc.reason === 'Not in the lab', 'the declined person sees the reason');
ok((await call('POST', `/api/access-requests/${r1.id}/accept`, { tags: [] })).s === 200, 'accepted');
const setNext = (await call('POST', '/api/login/check', { username: 'anas' })).j;
ok(setNext.next === 'set' && setNext.hasPhoto === true, 'accepted: chooses a password (the photo sent is on file)');
ok(
  (await fetch(base + '/api/login/photo/anas')).status === 200,
  'the photo sent with the request shows on the set-password screen',
);
// the birth date alone confirms the account (no email)
const choose = (password, extra = {}) =>
  call('POST', '/api/login/set', {
    username: 'anas',
    birthDate: '1999-04-02',
    password,
    ...extra,
  });
ok((await choose('Glass-at-noon7', { birthDate: '1999-04-03' })).s === 401, 'wrong birth date: refused');
ok((await choose('Ab1!')).s === 400, 'short password refused');
ok((await choose('Glassatnoon7')).s === 400, 'password without a special character refused');
ok((await choose('glass-at-noon7')).s === 400, 'password without an upper case letter refused');
ok((await choose('Anas-glass-7')).s === 400, 'password with the username refused');
const chosen = await choose('Ação-Solar 7');
ok(chosen.s === 200 && /sid=/.test(chosen.h.get('set-cookie') ?? ''), 'accented password accepted, signed in');
ok((await call('POST', '/api/login/check', { username: 'anas' })).j.next === 'password', 'then asks for the password');
ok((await fetch(base + '/api/login/photo/anas')).status === 404, 'and the photo is no longer public');
const noPhoto = await call('POST', '/api/access-requests', {
  ...askBody,
  firstNames: 'Bea',
  email: 'bea@lab.example',
  photo: '',
});
ok(noPhoto.s === 200, 'a request without a photo is accepted (the photo is optional when asking)');
const ana = await fetch(base + '/api/login', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'anas', password: 'Ação-Solar 7' }), // the same, typed decomposed
});
ok(ana.status === 200, 'the same password typed with combining accents signs in');
const anaCookie = (ana.headers.get('set-cookie') ?? '').split(';')[0];
ok(
  (await fetch(base + '/api/users', { headers: { cookie: anaCookie } })).status === 403,
  'member cannot open admin pages',
);
const vis = await call('POST', '/api/users', {
  firstNames: 'Vic',
  surnames: 'Tor',
  surname: 'Tor',
  email: 'vic@guest.example',
  birthDate: '1990-01-01',
  until: '2099-12-31',
});
ok(vis.s === 200 && vis.j.username === 'vict', 'admins add visitors, with the same username rule');
ok(
  (
    await call('POST', '/api/users', {
      ...{ firstNames: 'Old', surnames: 'Visit', surname: 'Visit', email: 'o@x.example', birthDate: '1990-01-01' },
      until: '2001-01-01',
    })
  ).s === 400,
  'a visit that already ended is refused',
);
const vNo = await call('POST', '/api/login/set', {
  username: 'vict',
  birthDate: '1990-01-01',
  password: 'Visit-2099!',
});
ok(vNo.s === 400 && /photo/.test(vNo.j.error), 'without a photo on file, the first password asks for one');
const vset = await call('POST', '/api/login/set', {
  username: 'vict',
  birthDate: '1990-01-01',
  photo,
  password: 'Visit-2099!',
});
ok(vset.s === 200, 'visitor chooses a password, with a photo');
ok((await call('PATCH', '/api/users/' + vis.j.id, { resetPassword: true })).s === 200, 'admin resets a password');
ok(
  (await call('POST', '/api/login/check', { username: 'vict' })).j.next === 'set',
  'after a reset the person chooses a new one',
);
db.prepare("UPDATE users SET visitor_until='2001-01-01' WHERE id=?").run(vis.j.id);
ok((await call('POST', '/api/login/check', { username: 'vict' })).j.next === 'ended', 'an ended visit is told apart');
for (let i = 0; i < 5; i++) await call('POST', '/api/login', { username: 'anas', password: 'nope' + i });
ok(
  (await call('POST', '/api/login', { username: 'anas', password: 'Ação-Solar 7' })).s === 429,
  'sign-in paused after 5 failures',
);

console.log('Backups');
const b = await call('POST', '/api/backups');
ok(b.s === 200, 'backup made');
const bl = await call('GET', '/api/backups');
ok(bl.j.check?.ok === true, `backup checked: ${bl.j.check?.msg}`);
const mirror = join(tmp, 'second');
(await import('node:fs')).mkdirSync(mirror);
const m = await call('PUT', '/api/backups/mirror', { dir: mirror, encrypt: true });
ok(m.j.last?.ok === true && /encrypted and checked/.test(m.j.last.msg), `second copy: ${m.j.last?.msg}`);
const encs = readdirSync(mirror).filter((f) => f.endsWith('.db.enc'));
ok(
  encs.length > 0 && !readFileSync(join(mirror, encs[0])).includes(Buffer.from('SQLite format')),
  'second copy is encrypted (no readable database inside)',
);
const k = await call('GET', '/api/backups/key');
ok(/^[0-9a-f]{64}$/.test(k.j.key), 'backup key shown to admins');
rmSync(env.BACKUP_DIR, { recursive: true, force: true });
const out = execFileSync(process.execPath, ['db-tools.cjs', 'decrypt', join(mirror, encs[0]), k.j.key], {
  cwd: join(root, 'apps/server'),
  env: { ...env, CONFIG_DIR: join(tmp, 'nokey') },
}).toString();
ok(
  /Decrypted/.test(out) && existsSync(join(env.BACKUP_DIR, encs[0].replace(/\.enc$/, ''))),
  'encrypted copy restores with the key',
);
let wrong = '';
try {
  execFileSync(process.execPath, ['db-tools.cjs', 'decrypt', join(mirror, encs[0]), 'ab'.repeat(32)], {
    cwd: join(root, 'apps/server'),
    env: { ...env, BACKUP_DIR: join(tmp, 'b2'), CONFIG_DIR: join(tmp, 'nokey') },
  });
} catch (e) {
  wrong = e.stdout.toString();
}
ok(/Wrong key/.test(wrong), 'wrong key refused');

console.log('Activity log');
const a = await call('GET', '/api/audit');
const acts = a.j.rows.map((r) => r.action);
ok(
  acts.includes('Signed in') &&
    acts.includes('Failed sign-in') &&
    acts.includes('Chose a password (first sign-in)') &&
    acts.some((x) => x.startsWith('Accepted the access request')) &&
    acts.includes('Made a backup') &&
    acts.includes('Viewed the backup key'),
  'sign-ins, changes and sensitive reads logged',
);
ok(
  acts.some((x) => x.startsWith('Refused')),
  'refused requests logged',
);
ok(!JSON.stringify(a.j).includes('Solar 7'), 'no passwords in the log');
ok((await call('GET', '/api/audit/verify')).j.ok === true, 'log chain intact');
db.prepare("UPDATE audit SET username='someone' WHERE id=2").run();
const v = (await call('GET', '/api/audit/verify')).j;
ok(v.ok === false && v.brokenAt?.id === 2, 'edited log entry detected');

console.log('Live updates');
{
  const ac = new AbortController();
  const es = await fetch(base + '/api/events', { headers: { cookie }, signal: ac.signal });
  ok(
    es.status === 200 && (es.headers.get('content-type') ?? '').startsWith('text/event-stream'),
    'event stream opens for a signed-in user',
  );
  const reader = es.body.getReader(),
    dec = new TextDecoder();
  let got = '';
  const wait = (async () => {
    for (let i = 0; i < 20 && !got.includes('"topics"'); i++) {
      const { value, done } = await reader.read();
      if (done) break;
      got += dec.decode(value);
    }
  })();
  await call('POST', '/api/tags', { name: 'live-test', kind: 'label' }, { 'x-tab': 'other-tab' });
  await Promise.race([wait, new Promise((r) => setTimeout(r, 3000))]);
  ok(
    /"topics":\["users"\]/.test(got) && got.includes('"tab":"other-tab"'),
    'a change is announced to open pages, without its data',
  );
  ac.abort();
  const anon = await fetch(base + '/api/events');
  ok(anon.status === 401, 'no event stream without signing in');
}

if (DEV) {
  console.log('Measurements and comparisons');
  // a diode-like cell: the quick check sweep (0.05 V, forward only) is better than the real measurement (0.02 V, both ways),
  // so it would be "best" if it were counted
  const cell = (step, jsc, sample = 'Batch_ref') => {
    const V = [];
    for (let v = 0; v <= 1.15 + 1e-9; v += step) V.push(+v.toFixed(3));
    return { V, J: V.map((v) => jsc - 1e-10 * (Math.exp(v / 0.04) - 1)), sample };
  };
  const curve = (c, scan, dir, substrate = '1') => ({
    file: `${c.sample}_${substrate}_${scan}`,
    sample: c.sample,
    substrate,
    scan,
    pixel: '1',
    dir,
    area: 0.1,
    pin: 100,
    V: dir === 'rev' ? [...c.V].reverse() : c.V,
    J: dir === 'rev' ? [...c.J].reverse() : c.J,
  });
  const quick = cell(0.05, 30),
    real = cell(0.02, 22),
    mod = cell(0.02, 24, 'Batch_mod');
  const r = await call('POST', '/api/iv', {
    name: 'smoke J-V',
    date: '2026-11-06',
    system: 'csv',
    visibility: 'shared',
    curves: [
      curve(quick, '01', 'fwd'),
      curve(real, '02', 'fwd'),
      curve(real, '02', 'rev'),
      curve(mod, '01', 'fwd', '2'),
      curve(mod, '01', 'rev', '2'),
    ],
  });
  ok(r.s === 200, 'measurement imported');
  const full = (await call('GET', '/api/iv/' + r.j.id)).j;
  const kinds = Object.fromEntries(full.curves.map((c) => [`${c.substrate}|${c.scan}|${c.dir}`, c.kind]));
  ok(
    kinds['1|01|fwd'] === 'check' && !kinds['1|02|fwd'] && !kinds['2|01|fwd'],
    'quick scan before the real one is a check sweep',
  );
  const pce = (f) => Math.max(...full.curves.filter(f).map((c) => c.m.pce));
  ok(
    full.best === pce((c) => c.kind !== 'check') && full.best < pce((c) => c.kind === 'check'),
    'a check sweep never gives the best PCE',
  );
  const devs = (await call('GET', '/api/comparisons/devices')).j;
  ok(devs.length === 2 && devs.every((d) => d.pixels === 1), 'devices to compare listed, check sweeps not counted');
  const cmp = await call('POST', '/api/comparisons', {
    name: 'smoke comparison',
    data: {
      groups: [{ id: 'a', name: 'ref', ref: true, members: [{ set: r.j.id, sample: 'Batch_ref', substrate: '1' }] }],
    },
  });
  ok(cmp.s === 200, 'comparison saved');
  // 0.52.1: the tables' statistic (median or mean) is kept with the comparison; nothing else is accepted
  {
    const data = { ...(await call('GET', '/api/comparisons/' + cmp.j.id)).j.data, stat: 'mean' };
    await call('PATCH', '/api/comparisons/' + cmp.j.id, { data });
    ok((await call('GET', '/api/comparisons/' + cmp.j.id)).j.data.stat === 'mean', 'the tables’ statistic is saved');
    ok(
      (await call('PATCH', '/api/comparisons/' + cmp.j.id, { data: { ...data, stat: 'mode' } })).s === 400,
      'and only median or mean is accepted',
    );
  }
  const asAna = (path, method = 'GET', body) =>
    fetch(base + path, {
      method,
      headers: { cookie: anaCookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  ok((await asAna('/api/comparisons/' + cmp.j.id)).status === 404, 'a comparison is private by default');
  await call('PATCH', '/api/comparisons/' + cmp.j.id, { visibility: 'shared' });
  ok((await asAna('/api/comparisons/' + cmp.j.id)).status === 200, 'shared comparison readable by others');
  ok(
    (await asAna('/api/comparisons/' + cmp.j.id, 'PATCH', { name: 'mine now' })).status === 403,
    'but only its owner (or an admin) can change it',
  );
  ok((await call('DELETE', '/api/comparisons/' + cmp.j.id)).s === 200, 'comparison moved to the trash');
  ok(
    (await call('GET', '/api/trash')).j.items.some((i) => i.kind === 'cmp' && i.id === cmp.j.id),
    'and listed there, to restore',
  );

  // a pixel that works forward but shorts backward is a shorted pixel: neither scan counts
  {
    const good = cell(0.02, 22, 'Shorty'),
      bad = { ...good, J: good.V.map((v) => 20 - 100 * v) }; // Voc 0.2 V: shorted
    const sr = await call('POST', '/api/iv', {
      name: 'smoke short',
      date: '2026-11-09',
      system: 'csv',
      visibility: 'shared',
      curves: [
        curve(good, '01', 'fwd'),
        curve(bad, '01', 'rev'),
        curve(good, '01', 'fwd', '2'),
        curve(good, '01', 'rev', '2'),
      ],
    });
    const sc = (await call('GET', '/api/iv/' + sr.j.id)).j.curves;
    const st = (sub, dir) => sc.find((c) => c.substrate === sub && c.dir === dir).m;
    ok(
      st('1', 'fwd').status === 'short' && st('1', 'fwd').shortBy === 'pixel' && st('1', 'rev').status === 'short',
      'a pixel shorted backward counts as shorted forward too',
    );
    ok(st('2', 'fwd').status === 'ok' && st('2', 'rev').status === 'ok', 'a pixel working both ways stays working');
    await call('DELETE', '/api/iv/' + sr.j.id);
  }

  // a lifetime run: the same pixel read three times; only the first reading counts (here the later ones are better, so they
  // would be the best if they were counted)
  const age = (k) => ({
    ...curve(cell(0.02, 22 + 4 * k, 'Aged_cell'), String(k + 1).padStart(4, '0'), 'rev'),
    t: k * 60,
  });
  const life = await call('POST', '/api/iv', {
    name: 'smoke lifetime',
    date: '2026-11-05',
    system: 'csv',
    visibility: 'shared',
    kind: 'lifetime',
    life: {
      run: 'aged',
      start: '2026-11-05T19:44:57',
      settings: { 'Interval (mins)': '1' },
      times: [0, 60, 120],
      light: [],
      sensors: false,
    },
    curves: [age(0), age(1), age(2)],
  });
  ok(life.s === 200, 'lifetime run imported');
  const lf = (await call('GET', '/api/iv/' + life.j.id)).j;
  ok(lf.kind === 'lifetime' && lf.lifeRun?.run === 'aged', 'it is kept as a lifetime run, with its settings');
  ok(
    lf.curves.map((c) => [c.t, c.kind ?? null].join()).join(';') === '0,;60,life;120,life',
    'later readings are marked as ageing, with their times',
  );
  ok(Math.abs(lf.best - lf.curves.find((c) => c.t === 0).m.pce) < 1e-9, 'best PCE is the first reading');
  const lsum = (await call('GET', '/api/iv')).j.find((s) => s.id === life.j.id);
  ok(
    lsum?.kind === 'lifetime' && lsum.life?.points === 3 && lsum.life.span === 120,
    'listed with its readings and span',
  );
  ok(lf.measuredAt?.startsWith('2026-11-05'), 'measured when the run started');
}

if (DEV) {
  console.log('Calendar: shortest booking and cleanup');
  const b = await call('POST', '/api/batches', {
    name: 'Smoke calendar',
    visibility: 'shared',
    stack: { arch: 'n-i-p', sl: [] },
  });
  ok(b.s === 200, 'batch for bookings made');
  const eq = await call('POST', '/api/equipment', { name: 'Smoke box', cleanup: 20 });
  const plain = await call('POST', '/api/equipment', { name: 'Smoke profilometer' });
  const eqs = (await call('GET', '/api/calendar?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z')).j.equipment;
  ok(
    eqs.find((e) => e.id === eq.j.id)?.cleanup === 20 && eqs.find((e) => e.id === plain.j.id)?.cleanup === 0,
    'cleanup is set per equipment (none unless given)',
  );
  const book = (equipment_id, s, e) =>
    call('POST', '/api/bookings', {
      equipment_id,
      batch_id: b.j.id,
      start: `2030-03-04T${s}:00.000Z`,
      end: `2030-03-04T${e}:00.000Z`,
    });
  ok((await book(eq.j.id, '10:00', '10:30')).s === 400, 'a booking shorter than 1 hour is refused');
  ok((await book(eq.j.id, '10:00', '11:00')).s === 200, 'a 1-hour booking is accepted');
  ok((await book(eq.j.id, '11:10', '12:10')).s === 409, 'nobody can book during the cleanup after it');
  ok((await book(eq.j.id, '08:45', '09:45')).s === 409, 'nor end so late that their own cleanup runs into it');
  ok((await book(eq.j.id, '11:20', '12:20')).s === 200, 'right after the cleanup is fine');
  ok((await book(plain.j.id, '11:00', '12:00')).s === 200, 'equipment without cleanup can be booked back to back');
  ok((await book(plain.j.id, '12:00', '13:00')).s === 200, '(second booking)');
  const order = eqs.map((e) => e.id).reverse();
  ok((await call('PUT', '/api/equipment/order', { ids: order })).s === 200, 'equipment reordered (admin)');
  const after = (await call('GET', '/api/calendar?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z')).j.equipment;
  ok(after.map((e) => e.id).join() === order.join(), 'the calendar lists equipment in the new order');
  ok((await call('PATCH', '/api/equipment/' + eq.j.id, { art: 'glovebox' })).s === 200, 'equipment drawing chosen');
  ok((await call('PATCH', '/api/equipment/' + eq.j.id, { art: 'rocket' })).s === 400, 'unknown drawing refused');
  const withArt = (await call('GET', '/api/calendar?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z')).j.equipment;
  ok(withArt.find((e) => e.id === eq.j.id)?.art === 'glovebox', 'the calendar sends the drawing');
  const bl = (await call('GET', '/api/batches')).j.find((x) => x.id === b.j.id);
  ok(bl.steps === 4 && bl.concluded === 0, 'batch progress counts its booked steps and concluded ones');
  const box = await call('POST', '/api/inventory/containers', {
    name: 'Smoke salt',
    amount: 5,
    size: 10,
    unit: 'g',
    lot: 'L-7',
  });
  ok(
    (await call('GET', '/api/search?q=L-7')).j.hits.some(
      (h) => h.key === 'container:' + box.j.id && h.label === 'Smoke salt, lot L-7' && h.link.view === 'chem',
    ),
    'search also looks in containers (by lot)',
  );
  // working hours (local time of the computer that runs the app): Monday to Friday 08–18 unless set otherwise
  const at = (d, h) => new Date(2030, 2, d, h).toISOString();
  const bookAt = (d, h) =>
    call('POST', '/api/bookings', { equipment_id: plain.j.id, batch_id: b.j.id, start: at(d, h), end: at(d, h + 1) });
  ok((await bookAt(11, 9)).j.offHours === false, 'a booking in working hours is just booked');
  const sun = await bookAt(10, 3);
  ok(sun.s === 200 && sun.j.offHours === true, 'a booking outside working hours is allowed, and flagged');
  const hours = Array.from({ length: 7 }, (_, i) => ({ on: true, from: i === 6 ? '02:00' : '08:00', to: '18:00' }));
  ok((await call('PUT', '/api/lab', { hours })).s === 200, 'working days and hours set (Sundays too)');
  ok((await bookAt(10, 5)).j.offHours === false, 'then a Sunday booking in the hours is not flagged');
  const memberBook = await fetch(base + '/api/bookings', {
    method: 'POST',
    headers: { cookie: anaCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ equipment_id: plain.j.id, batch_id: b.j.id, start: at(12, 22), end: at(12, 23) }),
  });
  ok(memberBook.status !== 500, '(a member books at night)');
  ok(
    (await call('GET', '/api/lab/birthdays')).j.some((x) => x.md === '04-02'),
    'birthdays for the calendar: day and month',
  );

  // a batch is not Done while a block of its plan is not booked and answered
  {
    const pb = await call('POST', '/api/batches', {
      name: 'Smoke plan',
      visibility: 'shared',
      stack: { arch: 'n-i-p', sl: [] },
    });
    ok((await call('PUT', `/api/batches/${pb.j.id}/plan`, { steps: ['Spin', 'Metal'] })).s === 200, 'the plan is kept');
    const me0 = (await call('GET', '/api/me')).j.id;
    const kid = db
      .prepare(
        "INSERT INTO bookings(equipment_id,subject,subject_id,user_id,step,start,end) VALUES(?,'batch',?,?,'Spin','2026-01-05T09:00:00.000Z','2026-01-05T10:00:00.000Z')",
      )
      .run(plain.j.id, pb.j.id, me0).lastInsertRowid;
    ok((await call('POST', `/api/bookings/${kid}/outcome`, { outcome: 'done' })).s === 200, 'one step concluded');
    const st = db.prepare('SELECT status FROM batches WHERE id=?').get(pb.j.id).status;
    ok(st !== 'done', `with a block still unplaced the batch stays ${st}, not Done`);
  }
  // bookings start from now on
  const ago = new Date(Date.now() - 2 * 3.6e6).toISOString(),
    soon = new Date(Date.now() + 3.6e6).toISOString();
  const pastB = await call('POST', '/api/bookings', {
    equipment_id: plain.j.id,
    purpose: 'Late',
    start: ago,
    end: soon,
  });
  ok(pastB.s === 400 && /passed/.test(pastB.j.error), 'a booking cannot start in the past');
  // outside a batch: allowed with a purpose
  const free = (body) =>
    call('POST', '/api/bookings', { equipment_id: plain.j.id, start: at(13, 9), end: at(13, 10), ...body });
  ok((await free({})).s === 400, 'a booking outside a batch needs to say what it is for');
  const fr = await free({ purpose: 'Testing a new holder' });
  ok(fr.s === 200, 'with a purpose it is booked');
  const listed = (await call('GET', `/api/calendar?from=${at(13, 0)}&to=${at(14, 0)}`)).j.bookings;
  ok(
    listed.some(
      (k) => k.id === fr.j.id && k.subject === '' && k.subject_id === null && k.purpose === 'Testing a new holder',
    ),
    'and listed with it',
  );
  // the solar simulator (J–V measurement): a finished batch or a reason
  const sim = await call('POST', '/api/equipment', { name: 'Smoke solar simulator', role: 'measure' });
  const simBook = (body) =>
    call('POST', '/api/bookings', { equipment_id: sim.j.id, start: at(14, 9), end: at(14, 10), ...body });
  ok((await simBook({ batch_id: b.j.id })).s === 400, 'the solar simulator refuses a batch that is not finished');
  ok((await simBook({})).s === 400, 'and a booking without a batch or a reason');
  ok((await simBook({ purpose: 'Lamp calibration' })).s === 200, 'a reason is enough');
  db.prepare("UPDATE batches SET status='done', done_at='2020-01-01T00:00:00Z' WHERE id=?").run(b.j.id);
  const stepsBefore = (await call('GET', '/api/batches')).j.find((x) => x.id === b.j.id).steps;
  const simDone = await call('POST', '/api/bookings', {
    equipment_id: sim.j.id,
    batch_id: b.j.id,
    start: at(15, 9),
    end: at(15, 10),
  });
  ok(simDone.s === 200, 'a finished (even locked) batch can be measured');
  ok(
    (await call('GET', '/api/bookings/pending')).j.every((k) => k.subject === 'batch' && k.equipment_id !== sim.j.id),
    'no outcome is asked for bookings outside a batch nor for measurements',
  );
  const bl2 = (await call('GET', '/api/batches')).j.find((x) => x.id === b.j.id);
  ok(bl2.steps === stepsBefore, 'measurements do not count as fabrication steps');
  ok((await call('DELETE', '/api/bookings/' + simDone.j.id)).s === 200, 'and its booking can be removed');
}

if (DEV) {
  console.log('Batches: variants, lock, mentions');
  const sl = [
    { n: 'Substrate', m: 'Substrate', a: '', b: '', t: '' },
    { n: 'Perovskite', m: 'Spin', a: '', b: '', t: '' },
    { n: 'BCP', m: 'Organic evap', a: '', b: '', t: '' },
  ];
  const b = await call('POST', '/api/batches', {
    name: 'Smoke variants',
    visibility: 'shared',
    stack: { arch: 'p-i-n', sl },
  });
  const put = (list) => call('PUT', `/api/batches/${b.j.id}/variants`, { control: '1 to 4', list });
  ok((await put([{ id: 'A', name: 'Empty' }])).s === 400, 'a variant without a stack or changes is refused');
  ok(
    (await put([{ id: 'A', name: 'Far', changes: [{ t: 'remove', slot: 7 }] }])).s === 400,
    'a change on a layer the batch does not have is refused',
  );
  const v = await put([
    {
      id: 'A',
      name: '5 % MACl',
      substrates: '5 to 8',
      changes: [
        { t: 'additive', slot: 1, name: 'MACl', amount: '5 %' },
        { t: 'remove', slot: 2 },
      ],
    },
  ]);
  ok(v.s === 200 && v.j.list[0].changes.length === 2, 'variant saved');
  const got = (await call('GET', '/api/batches/' + b.j.id)).j;
  ok(got.variants.control === '1 to 4' && got.variants.list[0].name === '5 % MACl', 'variants come with the batch');
  ok((await call('GET', '/api/batches')).j.find((x) => x.id === b.j.id).variants[0].id === 'A', 'list names them');

  // lock: done more than 14 days ago
  db.prepare("UPDATE batches SET status='done', done_at='2020-01-01T00:00:00Z' WHERE id=?").run(b.j.id);
  ok((await call('PATCH', '/api/batches/' + b.j.id, { name: 'x' })).s === 423, 'a finished batch locks by itself');
  ok((await put([])).s === 423, 'variants of a locked batch cannot change');
  ok((await call('DELETE', '/api/batches/' + b.j.id)).s === 423, 'a locked batch cannot go to the trash');
  ok((await call('PATCH', '/api/batches/' + b.j.id, { visibility: 'private' })).s === 200, 'sharing stays open');
  ok((await call('POST', `/api/batches/${b.j.id}/unlock`, {})).s === 200, 'admin unlocks');
  ok((await call('PATCH', '/api/batches/' + b.j.id, { name: 'unlocked' })).s === 200, 'unlocked batch can change');
  ok((await call('POST', `/api/batches/${b.j.id}/lock`, {})).s === 200, 'admin locks again');
  ok((await call('GET', '/api/batches/' + b.j.id)).j.lock.locked, 'locked again');
  ok(
    db.prepare("SELECT COUNT(*) n FROM audit WHERE action='Unlocked a finished batch'").get().n === 1,
    'unlocking is in the activity log',
  );

  // @mentions: ana is told; a name that is no user is ignored
  await call('PATCH', '/api/batches/' + b.j.id, { visibility: 'shared' });
  const ana = db.prepare("SELECT id FROM users WHERE username='anas'").get().id;
  const c = await call('POST', `/api/comments/batch/${b.j.id}`, { text: 'Look at this @anas, and @nobody.' });
  ok(c.s === 200, 'comment with mentions saved');
  ok(
    db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind='mention' AND user_id=?").get(ana).n === 1,
    'the person mentioned is notified',
  );
  const people = (await call('GET', `/api/comments/batch/${b.j.id}/people`)).j;
  ok(people.some((p) => p.username === 'anas') && people.some((p) => p.me), 'people who can open it are offered');
}

if (DEV) {
  console.log('Batches by name, equipment, training, atmosphere and overviews (0.38)');
  const stack = { arch: 'n-i-p', sl: [] };
  const n1 = await call('POST', '/api/batches', { name: 'Smoke named', visibility: 'shared', stack });
  ok(n1.s === 200, 'a batch is started by name');
  const twin = await call('POST', '/api/batches', { name: 'smoke NAMED ', visibility: 'shared', stack });
  ok(twin.s === 409 && /another batch has this name/.test(twin.j.error), 'names tell batches apart (0.45: no codes)');
  ok(
    (await call('POST', '/api/batches', { name: ' ', visibility: 'shared', stack })).s === 400,
    'a batch needs a name',
  );
  const n2 = await call('POST', '/api/batches', { name: 'Smoke named 2', visibility: 'shared', stack });
  ok((await call('PATCH', '/api/batches/' + n2.j.id, { name: 'Smoke Named' })).s === 409, 'nor renamed to one in use');
  ok(
    (await call('PATCH', '/api/batches/' + n2.j.id, { name: ' Smoke renamed ' })).s === 200 &&
      (await call('GET', '/api/batches/' + n2.j.id)).j.name === 'Smoke renamed',
    'renamed',
  );
  ok(
    (await call('GET', '/api/search?q=Smoke renamed')).j.hits.some(
      (h) => h.key === 'batch:' + n2.j.id && h.label === 'Smoke renamed',
    ),
    'search finds a batch by its name and shows only the name',
  );
  ok(
    (await call('PUT', `/api/batches/${n1.j.id}/plan`, { steps: ['Spin', 'Spin anneal'], split: ['s1'] })).s === 200 &&
      (await call('GET', '/api/batches/' + n1.j.id)).j.plan_split === '["s1"]',
    'the runs annealed elsewhere are kept with the plan',
  );

  // equipment: a place, a glovebox that records its atmosphere, and a spin coater inside it
  const asAna = async (method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: { cookie: anaCookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  const anaId = db.prepare("SELECT id FROM users WHERE username='anas'").get().id;
  const place = await call('POST', '/api/places', { name: 'Smoke room' });
  ok(place.s === 200, 'a place is added');
  const gb = await call('POST', '/api/equipment', { name: 'Smoke glovebox', place_id: place.j.id, atmosphere: true });
  const sc = await call('POST', '/api/equipment', { name: 'Smoke spin coater', parent_id: gb.j.id, steps: ['spin'] });
  ok(gb.s === 200 && sc.s === 200, 'a glovebox and the spin coater inside it are added');
  ok((await asAna('POST', '/api/equipment', { name: 'Mine' })).s === 403, 'members cannot add equipment');
  const at = (d, h) => new Date(2031, 0, d, h).toISOString();
  const book = (who, eq, d, h) =>
    who('POST', '/api/bookings', { equipment_id: eq, purpose: 'Smoke test', start: at(d, h), end: at(d, h + 1) });
  ok((await book(call, sc.j.id, 6, 9)).s === 403, 'what is inside a glovebox is booked with it, not on its own');
  const untrained = await book(asAna, gb.j.id, 6, 9);
  ok(untrained.s === 403 && /trained/.test(untrained.j.error), 'booking needs training on the equipment');
  ok((await call('POST', `/api/equipment/${gb.j.id}/training/${anaId}`)).s === 200, 'an admin records the training');
  ok((await book(asAna, gb.j.id, 6, 9)).s === 200, 'then the trained member books it');
  const off = await call('POST', `/api/equipment/${gb.j.id}/off`, {
    start: at(7, 0),
    end: at(8, 0),
    reason: 'Regeneration',
  });
  ok(off.s === 200, 'an out-of-service period is set');
  ok((await book(asAna, gb.j.id, 7, 10)).s === 409, 'no bookings while it is out of service');
  ok((await call('DELETE', '/api/equipment/off/' + off.j.id)).s === 200, 'and it can be removed');
  ok((await book(asAna, gb.j.id, 7, 10)).s === 200, 'then the time can be booked');
  // atmosphere: a step done in the glovebox asks for its O₂ and H₂O
  const kid = db
    .prepare(
      "INSERT INTO bookings(equipment_id,subject,subject_id,user_id,step,start,end) VALUES(?,'batch',?,?,'Spin','2026-01-05T09:00:00.000Z','2026-01-05T10:00:00.000Z')",
    )
    .run(gb.j.id, n2.j.id, (await call('GET', '/api/me')).j.id).lastInsertRowid;
  ok((await call('POST', `/api/bookings/${kid}/outcome`, { outcome: 'done' })).s === 400, 'done needs the atmosphere');
  ok(
    (await call('POST', `/api/bookings/${kid}/outcome`, { outcome: 'done', atmo: { o2: 0.4, h2o: 0.2 } })).s === 200,
    'with O₂ and H₂O in ppm it is done',
  );

  // overviews (0.60): everyone opens the lab and their own progress; Lab manager (the old Lab overview) opens everyone's
  const per = 'from=2026-01-05T00:00:00.000Z&to=2026-01-12T00:00:00.000Z&unit=week';
  const sc0 = (await asAna('GET', '/api/dashboard/scopes')).j;
  ok(sc0.lab === true && sc0.all === false, 'a member opens the lab, but does not see everyone');
  const mine = await asAna('GET', `/api/dashboard?${per}&scope=me`);
  ok(mine.s === 200 && mine.j.scope === 'one', 'a member opens their own overview');
  const theirLab = await asAna('GET', `/api/dashboard?${per}&scope=lab`);
  ok(
    theirLab.s === 200 && theirLab.j.people.length === 0 && theirLab.j.equipment.length === 0,
    'and the lab’s, without the people and the equipment use',
  );
  ok((await asAna('GET', '/api/dashboard/person/1')).s === 403, 'nor someone else’s page');
  const labView = (await call('GET', `/api/dashboard?${per}&scope=lab`)).j;
  ok(labView.scope === 'lab', 'an admin opens the lab');
  ok(
    labView.m.devices.lab && labView.people.every((p) => p.m.devices && typeof p.hours === 'number'),
    'the overview has the core’s numbers and the Electronic Devices part (for the period and each person)',
  );
  const tag = await call('POST', '/api/tags', { name: 'Smoke overview', perms: ['overview'] });
  ok((await call('PUT', `/api/users/${anaId}/tags`, { tags: [tag.j.id] })).s === 200, 'a tag with Lab manager given');
  ok(
    (await asAna('GET', `/api/dashboard?${per}&scope=lab`)).j.equipment.length > 0,
    'then the member sees the lab’s equipment use',
  );
  await call('PUT', `/api/users/${anaId}/tags`, { tags: [] });
  // 0.62, Lab manager › Equipment use: the booked time by day, and the share of the working hours booked in them
  const wk31 = `from=${new Date(2031, 0, 6).toISOString()}&to=${new Date(2031, 0, 13).toISOString()}&unit=week`;
  const eu = (await call('GET', `/api/dashboard?${wk31}&scope=lab`)).j,
    gbu = eu.equipment.find((e) => e.id === gb.j.id);
  ok(
    eu.days.length === 7 &&
      eu.days[0].day === '2031-01-06' &&
      eu.days.every((d) => d.hours === null || d.hours.length === 2),
    'Equipment use: the week’s days, each with its working hours',
  );
  ok(
    JSON.stringify(gbu.busy.slice(0, 2)) === JSON.stringify([[[540, 600]], [[600, 660]]]) &&
      gbu.busy.slice(2).every((d) => d.length === 0),
    'each equipment’s booked time by day, in minutes from midnight',
  );
  ok(
    gbu.inHours <= gbu.hours && Math.abs(gbu.use - gbu.inHours / eu.lab.workHours) < 1e-9,
    'busy is the booked share of the working hours',
  );
}

console.log('Updates');
ok(
  (await call('POST', '/api/updates/check')).j.error?.includes('token'),
  'repository refused without a token: clear message',
);
const u = await call('PUT', '/api/updates/settings', { token: 'test-token' });
ok(u.j.tokenSet && u.j.available && u.j.latest?.version === '99.0.0', 'new version found with the token');
ok(!JSON.stringify(u.j).includes('test-token'), 'token never sent back to the browser');
ok(!readFileSync(env.DB_PATH).includes(Buffer.from('test-token')), 'token not stored in the database');
sum = 'f'.repeat(64);
ok((await call('POST', '/api/updates/download')).s === 400, 'download with a wrong checksum refused');
sum = good;
sig = null;
await call('PUT', '/api/updates/settings', {}); // reads the release again, without telling the admins
const unsigned = await call('POST', '/api/updates/download');
ok(unsigned.s === 400 && /not signed/.test(unsigned.j.error), 'a release with no signature is refused');
sig = sign(null, zip, generateKeyPairSync('ed25519').privateKey).toString('base64');
await call('PUT', '/api/updates/settings', {}); // reads the release again, without telling the admins
const forged = await call('POST', '/api/updates/download');
ok(forged.s === 400 && /signature/.test(forged.j.error), 'a release signed with another key is refused');
// 0.53: a package that needs a newer Node than this install will run is refused before it is installed, with what to do
const fake = zip;
zip = Buffer.from(zipSync({ 'panoptica/package.json': new TextEncoder().encode(JSON.stringify({ node: 99 })) }));
sum = createHash('sha256').update(zip).digest('hex');
sig = sign(null, zip, testKey.privateKey).toString('base64');
await call('PUT', '/api/updates/settings', {});
const tooNew = await call('POST', '/api/updates/download');
ok(
  tooNew.s === 400 && /needs Node 99/.test(tooNew.j.error) && /nodejs\.org/.test(tooNew.j.error),
  'a package that needs a newer Node is refused, saying what to do (0.53)',
);
zip = fake;
sum = good;
sig = goodSig;
await call('PUT', '/api/updates/settings', {}); // reads the release again, without telling the admins
const d = await call('POST', '/api/updates/download');
ok(d.s === 200 && d.j.downloaded?.version === '99.0.0', 'download checked against its checksum and signature');
ok(
  readFileSync(join(root, 'release.pub'), 'utf8').replace(/\s/g, '') ===
    readFileSync(join(root, 'apps/server/src/signature.ts'), 'utf8')
      .match(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/)[0]
      .replace(/\s/g, ''),
  'the key in release.pub (update scripts) is the key built into the app',
);
ok(
  db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind='update'").get().n === 0,
  'no notification for a version found while saving settings',
);

console.log('Licence (0.46; tiers, no last day of updates, 0.49)');
// licences signed with the test's key, by the builder PANOPTICA's staff use, or by hand for what the builder never makes
const keys = join(tmp, 'keys');
mkdirSync(keys, { recursive: true });
writeFileSync(join(keys, 'key.pem'), testKey.privateKey.export({ type: 'pkcs8', format: 'pem' }));
writeFileSync(join(keys, 'pub.pem'), env.UPDATE_PUBLIC_KEY);
const built = (...a) => {
  const o = mkdtempSync(join(tmp, 'lab-'));
  execFileSync(
    process.execPath,
    [
      join(root, 'tools/builder/builder.mjs'),
      '--key',
      join(keys, 'key.pem'),
      '--pub',
      join(keys, 'pub.pem'),
      '--out',
      o,
      ...a,
    ],
    { stdio: 'pipe' },
  );
  const d = join(o, readdirSync(o)[0]);
  return {
    text: readFileSync(join(d, 'licence.json'), 'utf8'),
    sheet: readFileSync(join(d, 'install-sheet.md'), 'utf8'),
  };
};
const byHand = (l) => {
  const body = JSON.stringify({ v: 1, issued: '2026-11-13', ...l });
  return JSON.stringify({ body, sig: sign(null, Buffer.from(body), testKey.privateKey).toString('base64') });
};
{
  const own = (mods) => `panoptica-${[...mods].sort().join('+') || 'core'}.zip`,
    names = ['panoptica.zip', 'panoptica-devices.zip', 'panoptica-core.zip'],
    running = (await call('GET', '/api/version')).j.modules;
  // without a licence: the package for the modules it has, else the one with every module
  const pick = (mods) => (names.includes(own(mods)) ? names.indexOf(own(mods)) : 0) * 10 + 11;
  ok(
    fetched.includes(pick(running)),
    `the update was the package for its modules (${own(running)}, else panoptica.zip)`,
  );
  ok((await call('GET', '/api/licence')).j.licence === null, 'no licence: every module in the package runs');
  const first = built(
    '--lab',
    'Smoke Laboratory',
    '--acronym',
    'SL',
    '--modules',
    'devices',
    '--tier',
    '1',
    '--no-setup',
  );
  const body1 = JSON.parse(JSON.parse(first.text).body);
  ok(
    body1.tier === 1 && body1.users === 10 && body1.acronym === 'SL' && !('updatesUntil' in body1),
    'the builder writes the tier, its number of people and the acronym; no last day of updates',
  );
  const forged = JSON.parse(first.text);
  forged.body = forged.body.replace('"users": 10', '"users": 1000');
  ok(
    /not signed/.test((await call('POST', '/api/licence', { text: JSON.stringify(forged) })).j.error),
    'a licence changed after PANOPTICA signed it is refused',
  );
  ok(
    /not signed/.test(
      (
        await call('POST', '/api/licence', {
          text: byHand({ id: 'L-x', lab: 'x', labId: 'x', modules: [] }).replace(/"sig":"[^"]+/, '"sig":"' + goodSig),
        })
      ).j.error,
    ),
    'and one signed by anyone else',
  );
  ok(
    (await call('POST', '/api/licence', { text: first.text }, { 'x-test-remote': '1' })).s === 403 &&
      (await call('GET', '/api/licence', undefined, { 'x-test-remote': '1' })).j.here === false,
    'the licence file is chosen only on the computer that runs PANOPTICA',
  );
  const i1 = await call('POST', '/api/licence', { text: first.text });
  ok(
    i1.s === 200 &&
      i1.j.licence.lab === 'Smoke Laboratory' &&
      i1.j.licence.acronym === 'SL' &&
      i1.j.labId === body1.labId &&
      i1.j.state === 'ok' &&
      !i1.j.critical &&
      i1.j.here === true &&
      !('setup' in i1.j.licence && i1.j.licence.setup),
    'the builder’s licence is installed for its lab',
  );
  const u1 = await call('PUT', '/api/updates/settings', {});
  ok(u1.j.available && !('beyondLicence' in u1.j), 'updates are free: the newer release is offered');
  ok(
    readFileSync(join(root, 'tools/builder/builder.mjs'), 'utf8').includes('--tier') &&
      /tier 3 needs the number/.test(
        (() => {
          try {
            built('--lab', 'Big Lab', '--modules', 'devices', '--tier', '3');
            return '';
          } catch (e) {
            return String(e.stderr);
          }
        })(),
      ),
    'tier 3 needs the number of people agreed with the lab',
  );
  const other = built('--lab', 'Another Lab', '--modules', 'devices', '--tier', '2', '--no-setup');
  ok(
    /another lab/.test((await call('POST', '/api/licence', { text: other.text })).j.error),
    'a licence for another lab is refused',
  );
  const renewed = built(
    '--lab',
    'Smoke Laboratory',
    '--lab-id',
    body1.labId,
    '--modules',
    'devices',
    '--tier',
    '2',
    '--no-setup',
  );
  ok((await call('POST', '/api/licence', { text: renewed.text })).s === 200, 'a renewal for the same lab is installed');
  const u2 = await call('PUT', '/api/updates/settings', {});
  ok(
    u2.j.available && u2.j.latest.zip.name === 'panoptica-devices.zip',
    'updates again, as the package for its licence’s modules',
  );
  const n0 = fetched.length;
  ok((await call('POST', '/api/updates/download')).s === 200 && fetched.slice(n0).includes(21), 'downloaded');
  ok(
    /newer licence/.test((await call('POST', '/api/licence', { text: first.text })).j.error),
    'an older licence does not replace a newer one',
  );
  ok(
    !readFileSync(env.DB_PATH).includes(Buffer.from('BEGIN PRIVATE')) && !first.text.includes('PRIVATE'),
    'no key in the licence or the database',
  );
  ok(
    /Setup code: `[2-9A-HJKMNP-Z]{4}(-[2-9A-HJKMNP-Z]{4}){3}`/.test(
      built('--lab', 'Smoke Lab', '--modules', 'devices', '--tier', '1').sheet,
    ),
    'the builder puts a setup code on the install sheet',
  );

  // the tier (0.49): at the licence's number of people, no one new is let in; everyone else keeps working
  const today = new Date().toISOString().slice(0, 10),
    tierLicence = (users) =>
      byHand({
        id: 'L-TIER-' + users,
        lab: 'Smoke Laboratory',
        labId: body1.labId,
        modules: MODULES,
        tier: 3,
        users,
        issued: today,
        made: new Date().toISOString(),
      });
  const guest = await call('POST', '/api/users', {
    firstNames: 'Tia',
    surnames: 'Guest',
    surname: 'Guest',
    email: 'tia@guest.example',
    birthDate: '1990-01-01',
    until: '2099-12-31',
  });
  await call('PATCH', `/api/users/${guest.j.id}`, { active: false });
  const active = (await call('GET', '/api/licence')).j.active;
  ok(
    (await call('POST', '/api/licence', { text: tierLicence(active) })).s === 200,
    'a licence at its number of people',
  );
  const lv = (await call('GET', '/api/licence')).j;
  ok(lv.full && lv.active === active && lv.licence.users === active, 'counts the people with a working account');
  const noVisitor = await call('POST', '/api/users', {
    firstNames: 'Una',
    surnames: 'More',
    surname: 'More',
    email: 'una@guest.example',
    birthDate: '1990-01-01',
    until: '2099-12-31',
  });
  ok(
    noVisitor.s === 402 && noVisitor.j.error === `Your licence covers ${active} people. Contact PANOPTICA to upgrade`,
    'at the limit a visitor is refused, with a note to contact PANOPTICA',
  );
  ok((await call('PATCH', `/api/users/${guest.j.id}`, { active: true })).s === 402, 'and so is enabling an account');
  let waiting = (await call('GET', '/api/access-requests')).j.find((r) => r.status === 'pending');
  if (!waiting) {
    await call('POST', '/api/access-requests', { ...askBody, firstNames: 'Ivo', email: 'ivo@lab.example' });
    waiting = (await call('GET', '/api/access-requests')).j.find((r) => r.status === 'pending');
  }
  const acc = await call('POST', `/api/access-requests/${waiting.id}/accept`, { tags: [] });
  const cnt = (await call('GET', '/api/access-requests/count')).j;
  ok(
    acc.s === 402 && cnt.n >= 1 && /covers/.test(cnt.full),
    'and accepting a request: it stays waiting, and the requests list says why',
  );
  ok((await call('GET', '/api/me')).s === 200, 'everyone who has an account keeps working');
  ok((await call('POST', '/api/licence', { text: tierLicence(active + 50) })).s === 200, 'an upgrade');
  ok(
    (await call('POST', `/api/access-requests/${waiting.id}/accept`, { tags: [] })).s === 200 &&
      (await call('PATCH', `/api/users/${guest.j.id}`, { active: true })).s === 200 &&
      (await call('GET', '/api/access-requests/count')).j.full === '',
    'after the upgrade, people are let in again',
  );
}

if (DEV) {
  console.log('Batches take their amounts from the containers (0.45)');
  const box = (b) =>
    call('POST', '/api/inventory/containers', { name: 'Smoke antisolvent', amount: 50, size: 100, unit: 'mL', ...b });
  const main = await box({ supplier: 'Main', use: true }),
    spare = await box({ supplier: 'Spare', amount: 80 });
  const left = (id) => db.prepare('SELECT amount FROM containers WHERE id=?').get(id).amount;
  // a spin program that dispenses 100 µL of antisolvent on each of 10 substrates: 1 mL
  const spin = await call('POST', '/api/presets', {
    segment: 's2',
    name: 'Smoke quench',
    visibility: 'shared',
    data: { steps: [], dp: [{ src: 'Solvent: Smoke antisolvent', v: 100, when: 'before', at: 0 }], N: 10, ov: 0 },
  });
  const tk = await call('POST', '/api/batches', {
    name: 'Smoke takes',
    visibility: 'shared',
    stack: { arch: 'n-i-p', sl: [{ n: 'Quench', m: 'Spin', a: '', b: String(spin.j.id), t: '' }] },
  });
  const snap = (await call('GET', '/api/batches/' + tk.j.id)).j.snapshot;
  ok(
    snap.takes && snap.chems.find((c) => c.name === 'Smoke antisolvent')?.bottle?.id === main.j.id,
    'a batch records the container its recipes use when it starts',
  );
  ok(left(main.j.id) === 50, 'a planned batch takes nothing yet');
  const status = (s) => call('PATCH', '/api/batches/' + tk.j.id, { status: s });
  await status('running');
  ok(left(main.j.id) === 49 && left(spare.j.id) === 80, 'running, it takes 1 mL from that container only');
  const took = (await call('GET', '/api/inventory/draws/batch/' + tk.j.id)).j;
  ok(
    took.length === 1 && took[0].container_id === main.j.id && took[0].amount === 1 && took[0].unit === 'mL',
    'what it took is recorded, in the container’s unit',
  );
  // run data: what was really dispensed replaces the plan (0.45.1), from the same container and under the same date
  const code = (await call('GET', '/api/batches/' + tk.j.id)).j.code;
  const rd = await call('POST', `/api/presets/${spin.j.id}/runs`, { batch: code, values: { 'dp:0': '150', n: '10' } });
  ok(rd.s === 200 && left(main.j.id) === 48.5, 'run data take what was dispensed instead (1.5 mL)');
  const took2 = (await call('GET', '/api/inventory/draws/batch/' + tk.j.id)).j;
  ok(
    took2.length === 1 && took2[0].basis === 'run' && took2[0].at === took[0].at,
    'marked as from run data, same date',
  );
  await call('POST', `/api/presets/${spin.j.id}/runs`, { batch: code, values: { n: '8' } });
  ok(left(main.j.id) === 48.8, 'a later entry changes only what it gives (1.2 mL for 8 substrates)');
  for (const r of (await call('GET', `/api/presets/${spin.j.id}/runs`)).j) await call('DELETE', '/api/runs/' + r.id);
  ok(left(main.j.id) === 49, 'without run data, the planned amount again');
  await status('done');
  ok(left(main.j.id) === 49, 'once: Done takes nothing more');
  const hist = (await call('GET', `/api/inventory/containers/${main.j.id}/draws`)).j;
  ok(
    hist[0]?.what === 'batch Smoke takes' && hist[0].link?.view === 'batches',
    'the container lists what took from it',
  );
  await call('DELETE', '/api/batches/' + tk.j.id);
  ok(left(main.j.id) === 50, 'a batch moved to the trash puts it back');
  ok(
    (await call('POST', `/api/trash/batch/${tk.j.id}/restore`, {})).s === 200 && left(main.j.id) === 49,
    'restored, it takes it again',
  );
  await status('planned');
  ok(left(main.j.id) === 50, 'back to Planned, it puts it back');
  await call('PUT', '/api/inventory/containers/' + main.j.id, {
    name: 'Smoke antisolvent',
    amount: 0,
    size: 100,
    unit: 'mL',
    status: 'empty',
  });
  await status('running');
  ok(left(spare.j.id) === 79, 'its container empty, it takes from the one recipes use now');
  // a batch started before 0.45 takes nothing: its containers' amounts are what people typed
  const old = db
    .prepare("INSERT INTO batches(owner_id,code,name,visibility,snapshot) VALUES(?,?,?,'shared',?)")
    .run(
      db.prepare("SELECT id FROM users WHERE username='admin'").get().id,
      'OLD-1',
      'Smoke older batch',
      JSON.stringify({ ...snap, takes: undefined }),
    ).lastInsertRowid;
  await call('PATCH', '/api/batches/' + old, { status: 'running' });
  ok(
    left(spare.j.id) === 79 && !(await call('GET', '/api/inventory/draws/batch/' + old)).j.length,
    'an older batch takes nothing',
  );
}

if (DEV) {
  console.log('A salt worked out as PbI2 is taken from the substance named in full (0.55.4)');
  // no CAS number here: a later section uses PbI2's; the short name is set below
  const pb = await call('POST', '/api/inventory/containers', {
    name: 'Lead(II) iodide',
    amount: 10,
    size: 10,
    unit: 'g',
  });
  const left = () => db.prepare('SELECT amount FROM containers WHERE id=?').get(pb.j.id).amount;
  // its short name, and its molar mass so the recipe has a mass to take
  db.prepare(
    "UPDATE chemicals SET data=json_set(data, '$.s', 'PbI2', '$.M', 461.01) WHERE id=(SELECT chem_id FROM containers WHERE id=?)",
  ).run(pb.j.id);
  const sol = await call('POST', '/api/presets', {
    segment: 's1',
    name: 'Smoke PbI2 by its short name',
    visibility: 'shared',
    data: { mode: 'Perovskite', A: { Cs: 1 }, X: { I: 1 }, M: 1, V: 1, sv: [] },
  });
  const b = await call('POST', '/api/batches', {
    name: 'Smoke full names',
    visibility: 'shared',
    stack: { arch: 'n-i-p', sl: [{ n: 'Perovskite', m: 'Spin', a: String(sol.j.id), b: '', t: '' }] },
  });
  await call('PATCH', '/api/batches/' + b.j.id, { status: 'running' });
  const took = (await call('GET', '/api/inventory/draws/batch/' + b.j.id)).j.find(
    (x) => x.substance === 'Lead(II) iodide',
  );
  ok(took?.container_id === pb.j.id && left() < 10, 'the batch takes its PbI2 from the "Lead(II) iodide" container');
}

console.log('Database changes in order (0.40)');
{
  // the core's list and each module's (0.43): one sequence 1, 2, 3… with no gaps or repeats, each change recorded once here
  const listed = (f, owner) =>
    [...readFileSync(join(root, f), 'utf8').matchAll(/^ {4}id: (\d+),\r?\n {4}owner: '(\w+)',\r?$/gm)].map((m) => {
      if (m[2] !== owner) throw new Error(`${f}: change ${m[1]} is owned by ${m[2]}`);
      return +m[1];
    });
  const core = listed('apps/server/src/schema.ts', 'core'),
    dev = listed('modules/devices/server/src/schema.ts', 'devices'),
    ids = [...core, ...dev].sort((a, b) => a - b);
  ok(
    core.length > 20 && dev.length > 10 && ids.every((n, i) => n === i + 1),
    `changes numbered 1…${ids.length} across the core (${core.length}) and Electronic Devices (${dev.length})`,
  );
  const rec = db.prepare('SELECT id, owner FROM migrations WHERE id < 10000 ORDER BY id').all();
  ok(
    rec.length === (MODULES.includes('devices') ? ids.length : core.length) &&
      rec.every((r) => (r.owner === 'core' ? core : dev).includes(r.id)),
    'every change of the core and the loaded modules recorded once in the database, under its owner',
  );
  ok(
    rec.every((r) => r.owner === 'core' || r.owner === 'devices'),
    'each change belongs to the core or the Electronic Devices module',
  );
}

if (CORE) {
  console.log('The core alone, without Electronic Devices (0.43)');
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((r) => r.name);
  ok(
    !['presets', 'batches', 'run_data', 'iv_sets', 'iv_curves', 'comparisons'].some((t) => tables.includes(t)),
    'no Electronic Devices tables in the database',
  );
  ok((await call('GET', '/api/batches')).s === 404 && (await call('GET', '/api/presets')).s === 404, 'nor its routes');
  ok((await call('GET', '/api/chemicals')).j.length === 0, 'no substances before any container');
  const box = await call('POST', '/api/inventory/containers', {
    name: 'Core salt',
    amount: 1,
    size: 2,
    unit: 'g',
    lot: 'C-1',
  });
  ok(
    (await call('GET', '/api/search?q=C-1')).j.hits.some((h) => h.key === 'container:' + box.j.id),
    'search finds containers',
  );
  const use = (await call('GET', '/api/inventory/use')).j;
  ok(
    BUILT ? use.basis.length === 0 && use.events.length === 0 : true,
    'consumption has nothing to sum without a module',
  );
  const scale = await call('POST', '/api/equipment', { name: 'Core balance', role: 'scale' });
  ok(
    scale.s === 200 && db.prepare('SELECT role, steps FROM equipment WHERE id=?').get(scale.j.id).steps === '[]',
    'equipment is added; an old procedure name means nothing without its module',
  );
  const t = (h) => new Date(Date.UTC(2032, 2, 3, h)).toISOString();
  ok(
    (await call('POST', '/api/bookings', { equipment_id: scale.j.id, purpose: 'Calibration', start: t(9), end: t(10) }))
      .s === 200,
    'a booking says what it is for',
  );
  const ov = (
    await call('GET', '/api/dashboard?from=2032-03-01T00:00:00.000Z&to=2032-03-08T00:00:00.000Z&unit=week&scope=lab')
  ).j;
  ok(
    ov.scope === 'lab' && !ov.m.devices && ov.lab.hours >= 1 && ov.equipment.some((e) => e.id === scale.j.id),
    'the Overview has the core’s people and equipment time',
  );
  await call('POST', '/api/backups');
  const chk = (await call('GET', '/api/backups')).j.check;
  ok(
    chk?.ok && /users/.test(chk.msg) && !/recipes/.test(chk.msg),
    `a backup is checked by the core alone: ${chk?.msg}`,
  );
}

console.log('Substances made from containers (0.44)');
{
  const add = (b) => call('POST', '/api/inventory/containers', { amount: 5, size: 10, unit: 'g', ...b });
  const sub = async (id) => (await call('GET', '/api/chemicals')).j.find((c) => c.id === id);
  const chemOf = (box) => db.prepare('SELECT chem_id FROM containers WHERE id=?').get(box).chem_id;
  const a = await add({ name: 'Smoke iodide', cas: '0010101-63-0', supplier: 'Acme', lot: 'A-1', purity: 99.99 });
  const id = chemOf(a.j.id);
  let s = await sub(id);
  ok(
    a.s === 200 && s?.cas === '10101-63-0',
    'a container makes its substance, with the CAS number written the usual way',
  );
  ok(s.bottle?.id === a.j.id && s.pur === 99.99 && s.brand === 'Acme', 'recipes take the purity of its only container');
  const b = await add({ name: 'PbI2 from Beta', cas: '10101-63-0', supplier: 'Beta', lot: 'B-1', purity: 99.9 });
  ok(chemOf(b.j.id) === id, 'another container with the same CAS number is of the same substance');
  ok(
    db.prepare('SELECT name FROM containers WHERE id=?').get(b.j.id).name === 'Smoke iodide',
    'and carries the substance’s name',
  );
  s = await sub(id);
  ok(s.bottles.length === 2 && s.bottle.id === b.j.id, 'with none marked, recipes use the newest container');
  ok((await call('PUT', `/api/inventory/containers/${a.j.id}/use`, { use: true })).s === 200, 'the first one marked');
  s = await sub(id);
  ok(
    s.bottle.id === a.j.id && s.pur === 99.99 && s.bottles.filter((x) => x.use).length === 1,
    'recipes use it, and only it is marked',
  );
  const c = await add({ name: 'Smoke iodide', supplier: 'Gamma', use: true });
  s = await sub(id);
  ok(chemOf(c.j.id) === id && s.bottle.id === c.j.id, 'a container added as the one recipes use takes over (by name)');
  await call('PUT', `/api/inventory/containers/${c.j.id}`, {
    name: 'Smoke iodide',
    amount: 0,
    size: 10,
    unit: 'g',
    status: 'empty',
  });
  s = await sub(id);
  ok(s.bottles.length === 2 && !s.bottles.some((x) => x.id === c.j.id), 'an empty container is no longer in stock');
  const other = await add({ name: 'Smoke iodide', cas: '7790-80-9' });
  const o = await sub(chemOf(other.j.id));
  ok(
    o.id !== id && o.name === 'Smoke iodide (7790-80-9)',
    'the same name with another CAS number is another substance',
  );
  ok(
    (
      await call('PUT', `/api/chemicals/${id}`, {
        name: 'Smoke iodide',
        cas: '10101-63-0',
        f: 'PbI2',
        M: 0,
        roles: ['metal', 'salt'],
        pf: true,
      })
    ).s === 200,
    'a substance’s identity is edited',
  );
  s = await sub(id);
  ok(
    s.M === 461.01 && s.roles.join() === 'metal,salt' && s.role === 'metal' && s.pf,
    'molar mass from the formula, roles and controls kept',
  );
  ok(
    (await call('GET', '/api/search?q=10101-63-0')).j.hits.some(
      (h) => h.key === 'chemical:' + id && h.hint === 'Substance',
    ),
    'search finds substances by CAS number',
  );
  const imp = await call('POST', '/api/inventory/import', {
    substances: [
      {
        key: '10101-63-0',
        name: 'Lead(II) iodide',
        cas: '10101-63-0',
        f: 'PbI2',
        d: 6.16,
        mp: 402,
        ghs: ['GHS07', 'GHS08'],
      },
      { key: 'smoke solvent', name: 'Smoke solvent', f: 'C3H7NO', roles: ['solvent'], army: true },
    ],
    containers: [
      {
        key: '10101-63-0',
        amount: 25,
        size: 50,
        unit: 'g',
        lot: 'I-1',
        barcode: 'SMK-0001',
        area: 'Smoke cabinet',
        shelf: 'Top',
      },
      { key: 'smoke solvent', amount: 1, size: 1, unit: 'L', area: 'Smoke cabinet' },
      { key: 'nobody', amount: 1, size: 1 },
    ],
  });
  ok(imp.s === 200 && imp.j.imported === 2 && imp.j.substances === 2, 'an import: substances, then their containers');
  s = await sub(id);
  ok(
    s.name === 'Smoke iodide' &&
      s.d === 6.16 &&
      s.mp === 402 &&
      s.ghs.join() === 'GHS07,GHS08' &&
      s.bottles.length === 3,
    'an imported container joins its substance by CAS number, filling what it did not know',
  );
  const solv = (await call('GET', '/api/chemicals')).j.find((x) => x.name === 'Smoke solvent');
  ok(
    Math.abs(solv?.M - 73.09) < 0.02 && solv.army && solv.bottle?.place === 'Smoke cabinet',
    'a new substance, its molar mass and storage place',
  );
  ok(
    (await call('GET', '/api/search?q=SMK-0001')).j.hits.some((h) => h.key.startsWith('container:')),
    'search finds containers by barcode',
  );
  for (const x of [a, b, c, other]) await call('DELETE', '/api/inventory/containers/' + x.j.id);
}

console.log('Substances: short names, trash, possible duplicates, merge (0.54)');
{
  const add = (b) => call('POST', '/api/inventory/containers', { amount: 1, size: 1, unit: 'L', ...b });
  const all = async () => (await call('GET', '/api/chemicals')).j;
  const chemOf = (box) => db.prepare('SELECT chem_id FROM containers WHERE id=?').get(box).chem_id;
  const dmf = await add({ name: 'N,N-Dimethylformamide', cas: '68-12-2' });
  let s = (await all()).find((c) => c.id === chemOf(dmf.j.id));
  ok(
    s.s === 'DMF' && s.roles.includes('solvent') && s.aka.includes('Dimetilformamida'),
    'a common compound gets its short name, other names and role from the reference list',
  );
  const notes0 = (await call('GET', '/api/notifications')).j.items.length;
  const dup = await add({ name: 'DMF' });
  const dupId = chemOf(dup.j.id);
  let pairs = (await call('GET', '/api/chemicals/duplicates')).j;
  ok(
    pairs.some((p) => p.why === 'name' && [p.a.id, p.b.id].includes(dupId) && [p.a.id, p.b.id].includes(s.id)),
    'a name that is another substance’s short name is a possible duplicate',
  );
  const notes = (await call('GET', '/api/notifications')).j.items;
  ok(
    notes.length === notes0 + 1 &&
      notes[0].link.view === 'duplicates' &&
      /may be the same substance/.test(notes[0].text),
    'the inventory’s editors are told once',
  );
  await add({ name: 'DMF', supplier: 'Again' });
  ok((await call('GET', '/api/notifications')).j.items.length === notes0 + 1, 'and not again for the same pair');
  ok(
    (await call('POST', '/api/chemicals/duplicates/not', { a: dupId, b: s.id })).s === 200 &&
      !(await call('GET', '/api/chemicals/duplicates')).j.some((p) => [p.a.id, p.b.id].includes(dupId)),
    '“Not a duplicate” stops showing the pair',
  );
  // the same atoms written two ways, no CAS numbers: merge one into the other
  await call('POST', '/api/inventory/import', {
    substances: [
      { key: 'x', name: 'Smoke MACl', f: 'CH6ClN', roles: ['additive'] },
      { key: 'y', name: 'Smoke methylamine HCl', s: 'SMA', f: 'CH3NH3Cl', notes: 'old bottle' },
    ],
    containers: [
      { key: 'x', amount: 5, size: 10 },
      { key: 'y', amount: 2, size: 10 },
    ],
  });
  const [x, y] = ['Smoke MACl', 'Smoke methylamine HCl'].map(
    (n) => db.prepare('SELECT id FROM chemicals WHERE name=?').get(n).id,
  );
  pairs = (await call('GET', '/api/chemicals/duplicates')).j;
  ok(
    pairs.some((p) => p.why === 'formula' && p.a.id === x && p.b.id === y),
    'the same formula is a possible duplicate',
  );
  let recipe = null;
  if (DEV)
    recipe = await call('POST', '/api/presets', {
      segment: 's2',
      name: 'Smoke merge quench',
      visibility: 'shared',
      data: { steps: [], dp: [{ src: 'Solvent: Smoke methylamine HCl', v: 10, when: 'before', at: 0 }], N: 1, ov: 0 },
    });
  ok((await call('POST', `/api/chemicals/${y}/merge`, { into: x })).s === 200, 'one substance merged into the other');
  s = (await all()).find((c) => c.id === x);
  ok(
    !(await all()).some((c) => c.id === y) &&
      s.bottles.length === 2 &&
      s.s === 'SMA' &&
      s.aka.includes('Smoke methylamine HCl') &&
      s.notes === 'old bottle',
    'the kept one has both containers, the other’s names as other names, and what it did not know',
  );
  if (DEV)
    ok(
      JSON.parse(db.prepare('SELECT data FROM presets WHERE id=?').get(recipe.j.id).data).dp[0].src ===
        'Solvent: Smoke MACl',
      'recipes that named the merged one name the kept one',
    );
  const dmso = await add({ name: 'Dimethyl sulfoxide', cas: '67-68-5' });
  ok(
    (await call('POST', `/api/chemicals/${chemOf(dmf.j.id)}/merge`, { into: chemOf(dmso.j.id) })).s === 409,
    'two substances with different CAS numbers are not merged',
  );
  ok(
    (
      await call('PUT', `/api/chemicals/${x}`, {
        name: 'Smoke MACl renamed',
        s: 'MACl',
        aka: ['MACl', 'Smoke MACl', 'Old smoke name', 'old smoke name'],
      })
    ).s === 200 &&
      (!DEV ||
        JSON.parse(db.prepare('SELECT data FROM presets WHERE id=?').get(recipe.j.id).data).dp[0].src ===
          'Solvent: Smoke MACl renamed'),
    'a renamed substance: recipes follow',
  );
  ok(
    (await all()).find((c) => c.id === x).aka.join() === 'Smoke MACl,Old smoke name',
    'other names keep one of each, none that is its own name',
  );
  // the trash: with its containers, and back
  ok((await call('DELETE', `/api/chemicals/${x}`)).s === 200, 'a substance moved to the trash');
  const inv = (await call('GET', '/api/inventory')).j;
  ok(
    !(await all()).some((c) => c.id === x) && !inv.containers.some((c) => c.chem_id === x),
    'it and its containers leave the inventory',
  );
  const tr = (await call('GET', '/api/trash')).j.items.find((i) => i.kind === 'substance' && i.id === x);
  ok(tr?.type === 'Substance' && tr.name === 'Smoke MACl renamed', 'it is in the trash');
  ok((await call('POST', `/api/trash/substance/${x}/restore`)).s === 200, 'restored');
  ok((await all()).find((c) => c.id === x)?.bottles.length === 2, 'it comes back with its containers');
  await call('DELETE', `/api/chemicals/${x}`);
  const again = await add({ name: 'Smoke MACl renamed', amount: 3 });
  s = (await all()).find((c) => c.id === x);
  ok(
    chemOf(again.j.id) === x &&
      s?.bottles.length === 1 &&
      !db.prepare('SELECT 1 FROM containers WHERE chem_id=? AND deleted_at IS NOT NULL').get(x),
    'a container of a substance in the trash brings it back, without the containers thrown away with it',
  );
  ok(
    (await call('GET', '/api/search?q=Old%20smoke')).j.hits.some((h) => h.key === 'chemical:' + x),
    'search finds substances by their other names',
  );
  await call('DELETE', `/api/chemicals/${x}`);
  await call('DELETE', `/api/trash/substance/${x}`);
  ok(!db.prepare('SELECT 1 FROM containers WHERE chem_id=?').get(x), 'emptied from the trash: its containers go too');
  if (recipe) await call('DELETE', '/api/presets/' + recipe.j.id);
}

if (!BUILT) {
  console.log(
    DEV
      ? 'A second module next to Electronic Devices (a test module, 0.41)'
      : 'A module on the core alone (the test module)',
  );
  const eqs = (await call('GET', '/api/equipment')).j;
  ok(
    eqs.steps.some((x) => x.key === 'fake-mix' && x.module === 'fake') &&
      (!DEV || eqs.steps.some((x) => x.key === 'spin' && x.module === 'devices')) &&
      (DEV || eqs.steps.every((x) => x.module === 'fake')),
    DEV ? 'equipment steps come from every module' : 'the core has no steps of its own: only the test module’s',
  );
  ok(
    (await call('POST', '/api/equipment', { name: 'Fake nothing', steps: ['no-such-step'] })).s === 400,
    'a step no module defines is refused',
  );
  const mix = await call('POST', '/api/equipment', { name: 'Fake mixer', steps: ['fake-mix'] }),
    reader = await call('POST', '/api/equipment', { name: 'Fake reader', steps: ['fake-read'] });
  ok(mix.s === 200 && reader.s === 200, 'equipment that does the test module’s steps');
  const smp = await call('POST', '/api/m/fake/samples', { name: 'First sample' });
  ok(smp.s === 200 && smp.j.code === 'S-1', 'the test module’s own route and table');
  ok(
    db.prepare("SELECT 1 FROM migrations WHERE id=10001 AND owner='fake'").get(),
    'its database change is recorded under its own name',
  );
  const cal = (await call('GET', '/api/calendar?from=2031-02-01T00:00:00.000Z&to=2031-02-08T00:00:00.000Z')).j;
  ok(
    cal.open.some((c) => c.subject === 'sample' && c.id === smp.j.id && c.noun === 'sample') &&
      cal.open.some((c) => c.subject === 'batch') === DEV,
    DEV ? 'the booking form offers batches and samples' : 'the booking form offers samples only',
  );
  const t = (d, h) => new Date(Date.UTC(2031, 1, d, h)).toISOString();
  const bk = (eq, d, h, extra) =>
    call('POST', '/api/bookings', { equipment_id: eq, start: t(d, h), end: t(d, h + 1), ...extra });
  const one = await bk(mix.j.id, 3, 9, { subject: 'sample', subject_id: smp.j.id });
  ok(one.s === 200, 'equipment is booked for a sample');
  const shown = (await call('GET', '/api/calendar?from=2031-02-01T00:00:00.000Z&to=2031-02-08T00:00:00.000Z')).j
    .bookings;
  ok(
    shown.some(
      (k) => k.id === one.j.id && k.subject === 'sample' && k.subject_code === 'S-1' && k.subject_noun === 'sample',
    ),
    'the calendar shows it as sample S-1',
  );
  const over = await bk(mix.j.id, 3, 9, { purpose: 'something else' });
  ok(over.s === 409 && /for sample S-1/.test(over.j.error), 'an overlap names the sample');
  ok(
    (await bk(reader.j.id, 4, 9, { subject: 'sample', subject_id: smp.j.id })).j.error === 'read finished samples only',
    'measuring equipment of the test module takes finished samples only',
  );
  ok(
    (await bk(mix.j.id, 5, 9, { subject: 'sample', subject_id: 999 })).s === 400 &&
      (await bk(mix.j.id, 5, 9, { subject: 'nothing', subject_id: 1 })).s === 400,
    'an unknown sample or kind of subject is refused',
  );
  // an ended step of the sample: its owner gives the outcome, and the module hears of it
  const me = (await call('GET', '/api/me')).j.id;
  const kid = db
    .prepare(
      "INSERT INTO bookings(equipment_id,subject,subject_id,user_id,step,start,end) VALUES(?,'sample',?,?,'Mix','2026-01-06T09:00:00.000Z','2026-01-06T10:00:00.000Z')",
    )
    .run(mix.j.id, smp.j.id, me).lastInsertRowid;
  ok(
    (await call('GET', '/api/bookings/pending')).j.some((k) => k.id === Number(kid) && !k.atmoOnly),
    'the ended sample step asks its outcome',
  );
  ok((await call('POST', `/api/bookings/${kid}/outcome`, { outcome: 'done' })).s === 200, 'outcome given');
  ok(
    db.prepare('SELECT status FROM fake_samples WHERE id=?').get(smp.j.id).status === 'finished',
    'the test module was told (its sample is finished)',
  );
  ok((await bk(reader.j.id, 6, 9, { subject: 'sample', subject_id: smp.j.id })).s === 200, 'then the reader takes it');

  // 0.42: samples as a record type (comments, search, trash), what they used, and their part of the Overview
  ok(
    (await call('GET', '/api/version')).j.modules.join() === [...MODULES, 'fake'].join(),
    'the server lists its modules',
  );
  ok(
    (await call('POST', `/api/comments/sample/${smp.j.id}`, { text: 'Looks fine' })).s === 200,
    'a sample takes comments',
  );
  ok((await call('GET', `/api/comments-count/sample/${smp.j.id}`)).j.n === 1, 'and counts them');
  ok((await call('POST', '/api/comments/nothing/1', { text: 'x' })).s === 404, 'an unknown record type takes none');
  const found = (await call('GET', '/api/search?q=S-1')).j.hits;
  ok(
    found.some((h) => h.key === 'sample:' + smp.j.id && h.hint === 'Sample' && h.link.view === 'fake'),
    'search finds samples',
  );
  const use = (await call('GET', '/api/inventory/use')).j;
  ok(
    use.basis.some((b) => /finished test sample/.test(b)) &&
      use.events.some((e) => e.label === 'S-1' && e.uses[0].name === 'Test salt'),
    'the inventory sums what the test module reports it used',
  );
  const ov = (
    await call('GET', `/api/dashboard?from=2026-01-05T00:00:00.000Z&to=2026-01-12T00:00:00.000Z&unit=week&scope=lab`)
  ).j;
  ok(
    ov.m.fake.samples >= 1 && !!ov.m.devices === DEV && ov.people.some((p) => p.m.fake.samples >= 1),
    DEV
      ? 'the Overview has the test module’s part next to Electronic Devices'
      : 'the Overview has the test module’s part',
  );
  ok((await call('GET', '/api/dashboard/person/' + me)).j.m.fake.samples >= 1, 'and a person’s page too');
  await call('DELETE', '/api/m/fake/samples/' + smp.j.id);
  const after = (await call('GET', '/api/calendar?from=2031-02-01T00:00:00.000Z&to=2031-02-08T00:00:00.000Z')).j
    .bookings;
  ok(!after.some((k) => k.subject === 'sample'), 'bookings of a deleted sample are hidden');
  const inTrash = (await call('GET', '/api/trash')).j.items.find((i) => i.kind === 'sample' && i.id === smp.j.id);
  ok(inTrash?.type === 'Sample' && inTrash.name === 'S-1 First sample', 'the deleted sample is in the trash');
  ok(!(await call('GET', '/api/search?q=S-1')).j.hits.some((h) => h.key === 'sample:' + smp.j.id), 'and out of search');
  ok((await call('POST', `/api/trash/sample/${smp.j.id}/restore`, {})).s === 200, 'restored');
  ok((await call('GET', `/api/comments-count/sample/${smp.j.id}`)).j.n === 1, 'with its comment');
  await call('DELETE', '/api/m/fake/samples/' + smp.j.id);
  ok((await call('DELETE', `/api/trash/sample/${smp.j.id}`)).s === 200, 'then deleted for good');
  ok(
    !db.prepare('SELECT 1 FROM fake_samples WHERE id=?').get(smp.j.id) &&
      !db.prepare("SELECT 1 FROM comments WHERE target='sample' AND target_id=?").get(smp.j.id) &&
      !db.prepare("SELECT 1 FROM bookings WHERE subject='sample' AND subject_id=?").get(smp.j.id),
    'with its comments and bookings',
  );
  ok((await call('DELETE', '/api/trash/nothing/1')).s === 404, 'an unknown record type is not in the trash');
}

console.log('Purging the inventory, undoing an import (0.54.2)');
{
  const imp = (file, rows) =>
    call('POST', '/api/inventory/import', {
      file,
      substances: rows.map(([key, name, cas]) => ({ key, name, ...(cas ? { cas } : {}) })),
      containers: rows.map(([key, , , area, shelf]) => ({ key, amount: 1, size: 1, area, shelf })),
    });
  const purge = async () => (await call('GET', '/api/inventory/purge')).j;
  // the log line is written once the answer is sent: wait for it
  const logged = async (action, like) => {
    for (let i = 0; i < 50; i++) {
      const r = db.prepare('SELECT target FROM audit WHERE action=? AND target LIKE ?').get(action, like);
      if (r) return r.target;
      await new Promise((go) => setTimeout(go, 100));
    }
    return '';
  };
  const kept = () => db.prepare('SELECT COUNT(*) n FROM containers').get().n;
  const p0 = await purge();
  ok(
    p0.all.containers > 0 && p0.all.containers === kept() && Array.isArray(p0.imports),
    'the counts and the imports are listed',
  );
  ok(
    (await call('GET', '/api/inventory/purge', null, { cookie: anaCookie })).s === 403 &&
      (await call('POST', '/api/inventory/purge', { scope: 'all' }, { cookie: anaCookie })).s === 403,
    'only admins see them and purge',
  );
  ok((await call('POST', '/api/inventory/purge', { scope: 'year' })).s === 400, 'only everything or the last 7 days');
  // a wrong import: a new place with a division, a new substance, and a container of a substance the lab already has
  const before = db.prepare("SELECT id FROM chemicals WHERE cas='68-12-2'").get()?.id;
  const r1 = await imp('wrong file.xlsx', [
    ['a', 'Smoke purge salt', '', 'Smoke purge cabinet', 'Top'],
    ['b', 'N,N-Dimethylformamide', '68-12-2', 'Smoke purge cabinet', 'Top'],
  ]);
  ok(r1.s === 200 && r1.j.id > 0, 'an import is recorded');
  let e = (await purge()).imports.find((x) => x.id === r1.j.id);
  ok(
    e.file === 'wrong file.xlsx' &&
      e.username === 'admin' &&
      e.containers === 2 &&
      e.substances === 1 &&
      e.left.containers === 2 &&
      e.left.substances === 1 &&
      e.left.places === 1 &&
      e.left.divisions === 1,
    'with its file, person and counts; undoing it would remove its containers, its new substance, place and division',
  );
  const boxes = db.prepare('SELECT id FROM containers WHERE import_id=?').all(r1.j.id);
  const area = db.prepare("SELECT id FROM storage_areas WHERE name='Smoke purge cabinet'").get().id;
  // one of its containers edited by hand; a container typed in by hand in the place it made
  db.prepare('UPDATE containers SET updated_at=CURRENT_TIMESTAMP WHERE id=?').run(boxes[0].id);
  const hand = await call('POST', '/api/inventory/containers', {
    name: 'Smoke purge hand',
    amount: 1,
    size: 1,
    unit: 'g',
    area_id: area,
  });
  e = (await purge()).imports.find((x) => x.id === r1.j.id);
  ok(
    e.left.changed === 1 && e.left.places === 0 && e.left.divisions === 1,
    'it says how many were edited since; a place someone else used stays',
  );
  const nBackups = async () =>
    (await call('GET', '/api/backups')).j.files.filter((f) => f.kind === 'before-purge').length;
  const b0 = await nBackups();
  const u = await call('POST', `/api/inventory/imports/${r1.j.id}/undo`);
  ok(
    u.s === 200 && u.j.containers === 2 && u.j.substances === 1 && u.j.places === 0 && u.j.divisions === 1,
    'undone: its two containers, its substance and the empty division',
  );
  ok(
    !db.prepare('SELECT 1 FROM containers WHERE import_id=?').get(r1.j.id) &&
      !db.prepare("SELECT 1 FROM chemicals WHERE name='Smoke purge salt'").get() &&
      db.prepare("SELECT id FROM chemicals WHERE cas='68-12-2'").get()?.id === before &&
      db.prepare('SELECT 1 FROM containers WHERE id=?').get(hand.j.id) &&
      db.prepare('SELECT 1 FROM storage_areas WHERE id=?').get(area),
    'the substance the lab already had, the hand-made container and its place stay',
  );
  ok((await nBackups()) === b0 + 1 && /before-purge/.test(u.j.backup), 'a backup was made first');
  ok(
    /^wrong file\.xlsx of .+: 2 containers, 1 substance, 1 division$/.test(
      await logged('Undid an import', 'wrong file.xlsx%'),
    ),
    'in the activity log, with the counts',
  );
  e = (await purge()).imports.find((x) => x.id === r1.j.id);
  ok(e.undone_how === 'undo' && !!e.undone_at && e.left === null, 'the list says it was undone');
  ok((await call('POST', `/api/inventory/imports/${r1.j.id}/undo`)).s === 409, 'and it cannot be undone twice');
  ok((await call('POST', '/api/inventory/imports/99999/undo')).s === 404, 'an unknown import is not found');

  // the last 7 days: an old container and its substance stay; what came this week goes, also in the trash
  const old = await call('POST', '/api/inventory/containers', {
    name: 'Smoke purge old',
    amount: 1,
    size: 1,
    unit: 'g',
  });
  const oldChem = db.prepare('SELECT chem_id FROM containers WHERE id=?').get(old.j.id).chem_id;
  db.prepare("UPDATE containers SET added_at=datetime('now','-30 days'), updated_at=CURRENT_TIMESTAMP WHERE id=?").run(
    old.j.id,
  );
  db.prepare("UPDATE chemicals SET created_at=datetime('now','-30 days') WHERE id=?").run(oldChem);
  const newer = await call('POST', '/api/inventory/containers', {
    name: 'Smoke purge old',
    amount: 2,
    size: 1,
    unit: 'g',
  });
  const r2 = await imp('week.xlsx', [['c', 'Smoke purge week', '', 'Smoke purge shelf', '']]);
  const weekChem = db.prepare("SELECT id FROM chemicals WHERE name='Smoke purge week'").get().id;
  await call('DELETE', '/api/chemicals/' + weekChem); // in the trash with its container
  const w = (await purge()).week;
  ok(
    w.containers ===
      db.prepare("SELECT COUNT(*) n FROM containers WHERE added_at >= datetime('now','-7 days')").get().n &&
      w.containers >= 3,
    'the last 7 days counts what was added in that time',
  );
  const pw = await call('POST', '/api/inventory/purge', { scope: 'week' });
  ok(pw.s === 200 && pw.j.containers === w.containers && pw.j.substances === w.substances, 'purged as counted');
  ok(
    db.prepare('SELECT 1 FROM containers WHERE id=?').get(old.j.id) &&
      db.prepare('SELECT 1 FROM chemicals WHERE id=?').get(oldChem) &&
      !db.prepare('SELECT 1 FROM containers WHERE id=?').get(newer.j.id) &&
      !db.prepare('SELECT 1 FROM chemicals WHERE id=?').get(weekChem) &&
      db.prepare("SELECT 1 FROM storage_areas WHERE name='Smoke purge shelf'").get(),
    'the older container and its substance stay, even edited; the new ones go, from the trash too; places stay',
  );
  ok(
    (await purge()).imports.find((x) => x.id === r2.j.id).undone_how === 'purge',
    'an import with nothing left is marked',
  );

  // everything
  const places = db.prepare('SELECT COUNT(*) n FROM storage_areas').get().n,
    divisions = db.prepare('SELECT COUNT(*) n FROM shelves').get().n;
  const pa = await call('POST', '/api/inventory/purge', { scope: 'all' });
  ok(
    pa.s === 200 &&
      !db.prepare('SELECT 1 FROM containers').get() &&
      !db.prepare('SELECT 1 FROM chemicals').get() &&
      !db.prepare('SELECT 1 FROM chem_pairs').get(),
    'everything: no container, substance or possible duplicate left',
  );
  ok(
    db.prepare('SELECT COUNT(*) n FROM storage_areas').get().n === places &&
      db.prepare('SELECT COUNT(*) n FROM shelves').get().n === divisions,
    'storage places and divisions stay',
  );
  const p1 = await purge();
  ok(p1.all.containers === 0 && p1.week.containers === 0, 'nothing left to purge');
  const line = await logged('Purged the inventory', 'Everything%');
  ok(/^Everything: 1 container, 1 substance$/.test(line), 'the purge is in the activity log');
}

// Electronic Devices only: the core alone has no J–V curves
if (!CORE) {
  console.log('Scan direction from the voltages (0.55.3)');
  const up = Array.from({ length: 30 }, (_, i) => +(-0.1 + i * 0.045).toFixed(3)),
    jOf = (v) => 22 - 1e-9 * (Math.exp(v / 0.045) - 1);
  const one = (pixel, dir, V) => ({
    file: `Bwd_1_01_${pixel}_${dir}`,
    sample: 'Bwd',
    substrate: '1',
    scan: '01',
    pixel,
    dir,
    area: 0.1,
    pin: 100,
    V,
    J: V.map(jOf),
  });
  // a client that still trusts the names: the first sweep (backward) sent as forward, the second as backward
  const r = await call('POST', '/api/iv', {
    name: 'Backward first',
    date: '2026-11-17',
    system: 'csv',
    visibility: 'shared',
    curves: [one('1', 'fwd', [...up].reverse()), one('1', 'rev', up)],
  });
  const rows = db.prepare('SELECT dir, data FROM iv_curves WHERE set_id=?').all(r.j.id);
  ok(
    r.s === 200 &&
      rows.length === 2 &&
      rows.every((x) => {
        const V = JSON.parse(x.data).V;
        return x.dir === (V[0] > V[V.length - 1] ? 'rev' : 'fwd');
      }),
    'the server keeps the direction the voltages give, whatever the client sent',
  );
}

console.log('Structures from SMILES (0.57)');
{
  const add = (b) => call('POST', '/api/inventory/containers', { amount: 1, size: 1, unit: 'g', ...b });
  const get = async (id) => (await call('GET', '/api/chemicals')).j.find((c) => c.id === id);
  const chemOf = (box) => db.prepare('SELECT chem_id FROM containers WHERE id=?').get(box).chem_id;
  const bcp = chemOf((await add({ name: 'Smoke bathocuproine', cas: '4733-39-5' })).j.id);
  ok(
    (await get(bcp)).smiles === 'Cc1cc(-c2ccccc2)c2ccc3c(-c4ccccc4)cc(C)nc3c2n1',
    'a common organic compound gets its SMILES from the reference list',
  );
  const lead = chemOf((await add({ name: 'Smoke lead iodide', cas: '10101-63-0' })).j.id);
  ok((await get(lead)).smiles === '', 'a salt of a metal gets none');
  const s = await get(bcp);
  ok(
    (await call('PUT', '/api/chemicals/' + bcp, { name: s.name, cas: s.cas, smiles: '  CCO  ' })).s === 200 &&
      (await get(bcp)).smiles === 'CCO',
    'a SMILES typed on the substance is kept, trimmed',
  );
  await add({ name: 'Smoke bathocuproine', cas: '4733-39-5', supplier: 'Again' });
  ok((await get(bcp)).smiles === 'CCO', 'and a new container does not put the reference SMILES back');
  ok(
    (await call('PUT', '/api/chemicals/' + bcp, { name: s.name, smiles: 'C'.repeat(2001) })).s === 400,
    'a SMILES longer than 2000 characters is refused',
  );
  await call('POST', '/api/inventory/import', {
    substances: [{ key: 'z', name: 'Smoke imported SAM', smiles: 'OP(=O)(O)CCn1c2ccccc2c2ccccc21' }],
    containers: [{ key: 'z', amount: 1, size: 1, unit: 'g' }],
  });
  const imp = (await call('GET', '/api/chemicals')).j.find((c) => c.name === 'Smoke imported SAM');
  ok(imp?.smiles === 'OP(=O)(O)CCn1c2ccccc2c2ccccc21', 'the SMILES column of an import is kept');
}

console.log('Cleaning role, Edit designs, architectures (0.58)');
{
  const add = (b) => call('POST', '/api/inventory/containers', { amount: 1, size: 1, unit: 'L', ...b });
  const chemOf = (box) => db.prepare('SELECT chem_id FROM containers WHERE id=?').get(box).chem_id;
  const ipa = chemOf((await add({ name: 'Smoke 2-propanol', cas: '67-63-0' })).j.id);
  const roles = (await call('GET', '/api/chemicals')).j.find((c) => c.id === ipa).roles;
  ok(
    roles.includes('solvent') && roles.includes('cleaning'),
    'IPA from the reference list is a solvent and a cleaning substance',
  );
  ok(
    (await call('POST', '/api/tags', { name: 'Smoke flying', perms: ['flying'] })).s === 400,
    'a tag cannot give a permission that does not exist',
  );
  const tag = await call('POST', '/api/tags', { name: 'Smoke designs', perms: ['designs'] });
  ok(
    CORE ? tag.s === 400 : tag.s === 200,
    CORE ? 'without Electronic Devices there is no designs permission' : 'a tag can give Edit designs',
  );
  if (!CORE) {
    const anaId = db.prepare("SELECT id FROM users WHERE username='anas'").get().id;
    const asAna = async (method, path, body) => {
      const r = await fetch(base + path, {
        method,
        headers: { cookie: anaCookie, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { s: r.status, j: await r.json().catch(() => null) };
    };
    const archs = (await call('GET', '/api/presets?segment=arch')).j;
    const pin = archs.find((a) => a.name === 'p-i-n'),
      nip = archs.find((a) => a.name === 'n-i-p');
    ok(
      pin?.data.pol === 'p-i-n' &&
        pin.data.layers.map((l) => l.n).join('/') ===
          'Substrate/HTL / SAM/Perovskite/Passivation/ETL (C60)/BCP/Metal contact' &&
        nip?.data.pol === 'n-i-p' &&
        nip.data.layers.length === 5 &&
        pin.visibility === 'shared',
      'every lab starts with the p-i-n and n-i-p architectures, shared',
    );
    const arch = { segment: 'arch', name: 'Smoke tandem', visibility: 'private', data: { pol: 'n-i-p', layers: [] } };
    ok((await asAna('POST', '/api/presets', arch)).s === 403, 'a member without Edit designs cannot make one');
    ok(
      (await asAna('PUT', '/api/presets/' + pin.id, { ...arch, name: 'p-i-n' })).s === 403 &&
        (await asAna('DELETE', '/api/presets/' + pin.id)).s === 403,
      'nor change or remove one',
    );
    ok((await asAna('GET', '/api/presets/' + pin.id)).s === 200, 'but opens it');
    const mine = await call('POST', '/api/presets', { ...arch, segment: 'sub', data: { w: 25, h: 25, ito: [] } });
    ok(
      db.prepare('SELECT visibility FROM presets WHERE id=?').get(mine.j.id).visibility === 'shared',
      'a design saved as private is the lab’s all the same',
    );
    await call('PUT', `/api/users/${anaId}/tags`, { tags: [tag.j.id] });
    ok((await asAna('GET', '/api/me')).j.grants?.includes('designs'), 'the tag’s permission reaches the person');
    const made = await asAna('POST', '/api/presets', arch);
    ok(made.s === 200, 'with Edit designs a member makes an architecture');
    const ed = await asAna('PUT', '/api/presets/' + pin.id, {
      segment: 'arch',
      name: 'p-i-n',
      visibility: 'shared',
      data: { ...pin.data, layers: [...pin.data.layers, { n: 'Capping', m: 'Spin' }] },
    });
    ok(ed.s === 200 && ed.j.forked === false, 'and changes the admin’s in place: designs are the lab’s');
    ok((await asAna('DELETE', '/api/presets/' + made.j.id)).s === 200, 'and moves one to the trash');
    await call('PUT', `/api/users/${anaId}/tags`, { tags: [] });
    await call('PUT', '/api/presets/' + pin.id, {
      segment: 'arch',
      name: 'p-i-n',
      visibility: 'shared',
      data: pin.data,
    });
  }
  if (tag.s === 200) await call('DELETE', '/api/tags/' + tag.j.id);
}

console.log('The lab screen (0.59)');
{
  // the TV's own cookie: only read here, never sent to the app's other routes
  let screen = '';
  const asTv = async (method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: { ...(screen ? { cookie: screen } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { s: r.status, j: await r.json().catch(() => null), h: r.headers };
  };
  ok((await call('GET', '/api/lab/public')).j.screen === false, 'the sign-in screen does not offer it while it is off');
  const off = await asTv('GET', '/api/screen');
  ok(off.s === 401 && off.j.on === false, 'nobody opens it while it is off');
  ok((await call('PUT', '/api/screen/settings', { on: true })).s === 400, 'it cannot be turned on without a password');
  ok(
    (await call('PUT', '/api/screen/settings', { password: 'short' })).s === 400 &&
      (await call('PUT', '/api/screen/settings', { password: 'password123' })).s === 400,
    'a short or common password is refused',
  );
  ok(
    (await call('PUT', '/api/screen/settings', { interval: 5 })).s === 400 &&
      (await call('PUT', '/api/screen/settings', { theme: 'pink' })).s === 400,
    'pages shorter than 10 seconds, or an unknown theme, are refused',
  );
  const memberTry = await fetch(base + '/api/screen/settings', { headers: { cookie: anaCookie } });
  ok(memberTry.status === 403, 'only admins change it');
  const st = await call('PUT', '/api/screen/settings', { password: 'Lab-screen-2026', on: true });
  ok(st.s === 200 && st.j.on && st.j.theme === 'light' && st.j.interval === 20, 'turned on: Light and 20 s by default');
  ok((await call('GET', '/api/lab/public')).j.screen === true, 'the sign-in screen offers it');
  ok(
    (await asTv('POST', '/api/screen/open', { password: 'Lab-screen-2025' })).s === 401,
    'a wrong password is refused',
  );
  const open = await asTv('POST', '/api/screen/open', { password: 'Lab-screen-2026' });
  const sc = open.h.get('set-cookie') ?? '';
  screen = sc.split(';')[0];
  ok(
    open.s === 200 && /Path=\/api\/screen/i.test(sc) && /HttpOnly/i.test(sc),
    'the right one gives the TV a cookie kept to the screen',
  );
  ok(
    JSON.stringify((await call('GET', '/api/audit')).j).includes('Opened the lab screen'),
    'opening it is in the activity log',
  );
  const eq = await call('POST', '/api/equipment', { name: 'Smoke screen glovebox' });
  await call('PATCH', '/api/equipment/' + eq.j.id, { atmosphere: true });
  const anaId = db.prepare("SELECT id FROM users WHERE username='anas'").get().id;
  const iso = (ms) => new Date(Date.now() + ms).toISOString();
  const add = db.prepare(
    "INSERT INTO bookings(equipment_id,subject,user_id,purpose,start,end,atmo,outcome) VALUES(?,'',?,'smoke',?,?,?,?)",
  );
  add.run(eq.j.id, anaId, iso(-30 * 6e4), iso(60 * 6e4), '', null); // running now
  add.run(eq.j.id, anaId, iso(-3 * 864e5), iso(-3 * 864e5 + 36e5), JSON.stringify({ o2: 0.4, h2o: 0.7 }), 'done');
  add.run(eq.j.id, anaId, iso(-9 * 864e5), iso(-9 * 864e5 + 36e5), JSON.stringify({ o2: 9, h2o: 9 }), 'done');
  const canceled = add.run(eq.j.id, anaId, iso(3 * 36e5), iso(4 * 36e5), '', 'canceled').lastInsertRowid;
  const anaName = db.prepare('SELECT name FROM users WHERE id=?').get(anaId).name;
  await call('PUT', '/api/screen/settings', { limits: { [eq.j.id]: { o2: 1, h2o: null } } });
  const d = await asTv('GET', '/api/screen');
  const mine = d.j?.equipment?.find((e) => e.id === eq.j.id),
    box = d.j?.atmosphere?.find((e) => e.id === eq.j.id);
  ok(d.s === 200 && Array.isArray(d.j.hours) && d.j.hours.length === 7, 'the TV reads the screen with its cookie');
  ok(mine?.state === 'use' && mine.by === anaName && !!mine.until, 'equipment in use says who and until when');
  const week = (box?.readings ?? []).filter((r) => new Date(r.at).getTime() >= Date.now() - 7 * 864e5);
  ok(
    week.length === 1 && week[0].o2 === 0.4 && box.limits.o2 === 1 && box.limits.h2o === null,
    'the glovebox shows the readings of the last 7 days, with its limits',
  );
  ok(
    box.readings.length === 2 && box.readings[0].o2 === 9,
    'and the one before them, so the line comes in from the left (0.60.2)',
  );
  ok(
    !d.j.week.some((k) => k.id === Number(canceled)) && !mine.next,
    'canceled bookings are left out of the week and the next booking',
  );
  ok(
    (await asTv('GET', '/api/me')).s === 401 && (await asTv('GET', '/api/users')).s === 401,
    'the screen’s cookie opens nothing else',
  );
  ok((await call('GET', '/api/screen')).s === 200, 'an admin signed in opens it too');
  ok(
    (await fetch(base + '/api/screen', { headers: { cookie: anaCookie } })).status === 200,
    'a member signed in sees it too (Display mode in the side menu, 0.60.1)',
  );
  ok(DEV ? 'devices' in d.j.modules : !('devices' in d.j.modules), 'the best device comes from Electronic Devices');
  if (DEV) {
    const V = Array.from({ length: 116 }, (_, i) => +(i * 0.01).toFixed(2)),
      J = V.map((v) => 23 * (1 - Math.exp((v - 1.12) / 0.035))),
      today = new Date(),
      ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const curve = (dir, pixel, k = 1) => ({
      file: `scr_${pixel}_${dir}`,
      sample: 'Screen_ref',
      substrate: '1',
      scan: '01',
      pixel,
      dir,
      area: 0.1,
      pin: 100,
      V: dir === 'rev' ? [...V].reverse() : V,
      J: (dir === 'rev' ? [...J].reverse() : J).map((j) => j * k),
    });
    const priv = await call('POST', '/api/iv', {
      name: 'smoke screen private',
      date: ymd,
      system: 'csv',
      visibility: 'private',
      curves: [curve('rev', '1', 1.3)],
    });
    const shared = await call('POST', '/api/iv', {
      name: 'smoke screen',
      date: ymd,
      system: 'csv',
      visibility: 'shared',
      curves: [curve('rev', '2'), curve('fwd', '2', 0.97), curve('rev', '3', 0.9)],
    });
    const b = (await asTv('GET', '/api/screen')).j.modules.devices.best;
    ok(
      priv.s === 200 && shared.s === 200 && b?.set.id === shared.j.id && b.pixel === '2',
      'the best device of the week is the highest PCE among shared measurements',
    );
    ok(
      b.curves.length === 2 && b.curves.every((c) => c.pixel === '2' && c.V.length === 116),
      'with both scans of its pixel for the J–V figure',
    );
    const top = (await asTv('GET', '/api/screen')).j.modules.devices.top;
    ok(
      top.length >= 1 &&
        top.length <= 5 &&
        top[0].set === 'smoke screen' &&
        Math.abs(top[0].pce - b.pce) < 1e-9 &&
        top.filter((t) => t.set === 'smoke screen').length === 1 &&
        !top.some((t) => t.set === 'smoke screen private') &&
        top.every((t, i) => !i || top[i - 1].pce >= t.pce),
      'the week’s best devices: one per device at its best pixel, shared measurements only (0.60.2)',
    );
  }
  const n = (await call('GET', '/api/screen/settings')).j.screens;
  ok(n === 1, 'Admin settings counts the screens it is open on');
  await call('PUT', '/api/screen/settings', { password: 'Lab-screen-2027' });
  ok((await asTv('GET', '/api/screen')).s === 401, 'a new password signs the TVs out');
  await asTv('POST', '/api/screen/open', { password: 'Lab-screen-2027' }).then((r) => {
    screen = (r.h.get('set-cookie') ?? '').split(';')[0];
  });
  await call('PUT', '/api/screen/settings', { on: false });
  ok((await asTv('GET', '/api/screen')).s === 401, 'and so does turning it off');
  db.prepare("DELETE FROM bookings WHERE purpose='smoke'").run();
}

console.log('People at the same time; Display mode (0.60.1)');
{
  const eq = await call('POST', '/api/equipment', { name: 'Smoke substrate cleaner' });
  const lone = await call('POST', '/api/equipment', { name: 'Smoke lone cleaner' });
  const at = (h, m = 0) => new Date(2031, 2, 3, h, m).toISOString();
  const book = (id, a, z) =>
    call('POST', '/api/bookings', { equipment_id: id, subject: '', purpose: 'smoke capacity', start: a, end: z });
  ok((await call('PATCH', '/api/equipment/' + eq.j.id, { capacity: 2 })).s === 200, 'people at the same time set to 2');
  ok((await call('PATCH', '/api/equipment/' + eq.j.id, { capacity: 0 })).s === 400, 'and never under 1');
  ok((await call('GET', '/api/equipment/' + eq.j.id)).j.capacity === 2, 'the equipment says it');
  const b1 = await book(eq.j.id, at(9), at(11));
  const b2 = await book(eq.j.id, at(10), at(12));
  ok(b1.s === 200 && b2.s === 200, 'two people book it at overlapping times');
  const b3 = await book(eq.j.id, at(10, 30), at(11, 30));
  ok(
    b3.s === 409 && /already has 2 people booked/.test(b3.j.error),
    'a third at a time both hold is refused, naming the number',
  );
  ok((await book(eq.j.id, at(11), at(12))).s === 200, 'once the first has ended, another fits beside the second');
  ok(
    (await book(lone.j.id, at(9), at(11))).s === 200 && (await book(lone.j.id, at(10), at(12))).s === 409,
    'equipment for one person still takes one booking at a time',
  );
  db.prepare("DELETE FROM bookings WHERE purpose='smoke capacity'").run();

  // Display mode: the screens, their timing and the top left
  const s0 = (await call('GET', '/api/screen/settings')).j;
  ok(
    s0.atmoSwitch === 10 && s0.pages.join() === '1,2,3' && s0.labShow === 'both' && s0.inst === 'none',
    'by default: today for 10 s, all three screens, the lab’s logo and name, no institution',
  );
  ok((await call('PUT', '/api/screen/settings', { pages: [] })).s === 400, 'at least one screen shows');
  ok((await call('PUT', '/api/screen/settings', { atmoSwitch: 3 })).s === 400, 'today shows at least 5 seconds');
  const s1 = (
    await call('PUT', '/api/screen/settings', { pages: [3, 1], atmoSwitch: 15, labShow: 'logo', inst: 'name' })
  ).j;
  ok(
    s1.pages.join() === '1,3' && s1.atmoSwitch === 15 && s1.labShow === 'logo' && s1.inst === 'name',
    'are saved, screens in order',
  );
  const d = (await call('GET', '/api/screen')).j;
  ok(
    d.pages.join() === '1,3' &&
      d.atmoSwitch === 15 &&
      d.labShow === 'logo' &&
      d.inst.show === 'name' &&
      'hasLogo' in d.inst,
    'and the screen reads them',
  );
  await call('PUT', '/api/screen/settings', { pages: [1, 2, 3], atmoSwitch: 10, labShow: 'both', inst: 'none' });
}

console.log('The Overview section (0.60)');
{
  const asAna = async (method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: { cookie: anaCookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  const anaId = db.prepare("SELECT id FROM users WHERE username='anas'").get().id,
    anaName = db.prepare('SELECT name FROM users WHERE id=?').get(anaId).name,
    adminId = (await call('GET', '/api/me')).j.id;
  ok((await asAna('GET', '/api/dashboard/students')).s === 403, 'a student does not open Students');
  ok((await asAna('GET', '/api/me')).j.supervises === 0, 'nobody names the member as supervisor');
  // the admin's account names the member as co-supervisor: the member follows that one person
  db.prepare('UPDATE users SET cosupervisor=? WHERE id=?').run(` ${anaName.toUpperCase()} `, adminId);
  ok((await asAna('GET', '/api/me')).j.supervises === 1, 'a co-supervisor named on an account (case and spaces aside)');
  const st = await asAna('GET', '/api/dashboard/students');
  ok(
    st.s === 200 && st.j.people.length === 1 && st.j.people[0].id === adminId && st.j.people[0].mine,
    'opens Students with their one student',
  );
  ok((await asAna('GET', '/api/dashboard/person/' + adminId)).s === 200, 'and that student’s progress');
  db.prepare("UPDATE users SET cosupervisor='' WHERE id=?").run(adminId);
  ok((await asAna('GET', '/api/dashboard/person/' + adminId)).s === 403, 'not once the name is gone');
  const prof = await call('POST', '/api/tags', { name: 'Smoke professor', perms: ['comments'] });
  await call('PUT', `/api/users/${anaId}/tags`, { tags: [prof.j.id] });
  const all = await asAna('GET', '/api/dashboard/students');
  ok(
    all.s === 200 && all.j.people.some((p) => p.id === adminId) && !all.j.people.some((p) => p.id === anaId),
    'a professor sees everyone else in Students',
  );
  ok(
    all.j.people.every((p) => typeof p.hours === 'number' && 'supervisor' in p && (!DEV || p.m.devices)),
    'with their supervisor, equipment hours and what they did in the last 30 days',
  );
  ok((await asAna('GET', '/api/dashboard/scopes')).j.all === true, 'and the lab whole');
  await call('PUT', `/api/users/${anaId}/tags`, { tags: [] });
  await call('DELETE', '/api/tags/' + prof.j.id);
  const pg = (await call('GET', '/api/dashboard/person/' + adminId)).j;
  ok('supervisor' in pg && 'cosupervisor' in pg, 'a progress page names the supervisors');
  if (DEV) {
    // a private and a shared measurement this week: a student sees the lab with the shared one only
    const V = Array.from({ length: 116 }, (_, i) => +(i * 0.01).toFixed(2)),
      J = V.map((v) => 23 * (1 - Math.exp((v - 1.12) / 0.035))),
      today = new Date(),
      ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const curve = (sample, pixel, k = 1) => ({
      file: `ov_${sample}_${pixel}`,
      sample,
      substrate: '1',
      scan: '01',
      pixel,
      dir: 'rev',
      area: 0.1,
      pin: 100,
      V: [...V].reverse(),
      J: [...J].reverse().map((j) => j * k),
    });
    const bid = Number(
        db
          .prepare("INSERT INTO batches(owner_id,code,name,visibility,snapshot) VALUES(?,?,?,'shared',?)")
          .run(adminId, 'OV-1', 'Smoke progress batch', JSON.stringify({ stack: { sl: [] }, resolved: {} }))
          .lastInsertRowid,
      ),
      b = { s: 200, j: { id: bid } };
    const priv = await call('POST', '/api/iv', {
      name: 'smoke overview private',
      date: ymd,
      system: 'csv',
      visibility: 'private',
      curves: [curve('Ov_a', '1', 1.4)],
    });
    const shared = await call('POST', '/api/iv', {
      name: 'smoke overview',
      date: ymd,
      system: 'csv',
      visibility: 'shared',
      curves: [curve('Ov_b', '1', 1.2), curve('Ov_b', '2', 1.1), curve('Ov_c', '1', 0.8)],
      links: { Ov_b: { kind: 'batch', id: bid } },
    });
    const now = new Date(),
      mon = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
    const wk = `from=${mon.toISOString()}&to=${new Date(mon.getTime() + 7 * 864e5).toISOString()}&unit=week`;
    const theirs = (await asAna('GET', `/api/dashboard?${wk}&scope=lab`)).j.m.devices,
      ours = (await call('GET', `/api/dashboard?${wk}&scope=lab`)).j.m.devices;
    ok(
      priv.s === 200 &&
        shared.s === 200 &&
        !theirs.top.some((t) => t.setId === priv.j.id) &&
        theirs.top[0]?.setId === shared.j.id,
      'a student’s Lab page counts shared measurements only',
    );
    ok(ours.top[0]?.setId === priv.j.id, 'while an admin’s counts the private one too');
    const me = (await call('GET', '/api/dashboard/person/' + adminId)).j.m.devices;
    const bp = me.points.find((x) => x.kind === 'batch' && x.id === b.j.id),
      sp = me.points.find((x) => x.kind === 'set' && x.id === priv.j.id);
    ok(
      b.s === 200 && bp?.devices === 1 && Math.abs(bp.best - ours.top.find((t) => t.sample === 'Ov_b').pce) < 1e-9,
      'My progress: a batch’s point is its best linked device',
    );
    ok(!!sp && sp.devices === 1, 'a device linked to no batch counts with its measurement');
    ok(me.best?.setId === priv.j.id && me.best.batchId === null, 'the best device ever, for the slide');
    ok(
      me.batches.find((x) => x.id === b.j.id)?.best === bp?.best,
      'and each batch in the list carries its best device',
    );
    // 0.61.1: best devices, one per batch; a second device of the same batch, better than the first, takes its place
    const twin = await call('POST', '/api/iv', {
      name: 'smoke overview twin',
      date: ymd,
      system: 'csv',
      visibility: 'private',
      curves: [{ ...curve('Ov_e', '1', 1.3), substrate: '2' }],
      links: { Ov_e: { kind: 'batch', id: bid } },
    });
    const top2 = (await call('GET', `/api/dashboard?${wk}&scope=lab`)).j.m.devices.top;
    ok(
      twin.s === 200 &&
        top2.filter((t) => t.setId === twin.j.id || (t.setId === shared.j.id && t.sample === 'Ov_b')).length === 1 &&
        top2.some((t) => t.setId === twin.j.id) &&
        top2.some((t) => t.sample === 'Ov_c'),
      'best devices: one per batch, and a measurement linked to no batch on its own (0.61.1)',
    );
    // 0.61.1: a supervisor opens the private measurement their student's progress page lists (the slide needs its curves)
    ok(
      (await asAna('GET', '/api/iv/' + priv.j.id)).s === 404 &&
        !(await asAna('GET', `/api/batches/${bid}/iv`)).j.some((x) => x.id === twin.j.id),
      'a private measurement stays closed to others',
    );
    db.prepare('UPDATE users SET cosupervisor=? WHERE id=?').run(anaName, adminId);
    ok((await asAna('GET', '/api/iv/' + priv.j.id)).s === 200, 'but opens for the supervisor of its owner (0.61.1)');
    ok(
      (await asAna('GET', `/api/batches/${bid}/iv`)).j.some((x) => x.id === twin.j.id),
      'and so does the list of the batch’s measurements',
    );
    db.prepare("UPDATE users SET cosupervisor='' WHERE id=?").run(adminId);
    await call('DELETE', '/api/iv/' + twin.j.id);
    await call('DELETE', '/api/iv/' + priv.j.id);
    await call('DELETE', '/api/iv/' + shared.j.id);
    db.prepare('DELETE FROM batches WHERE id=?').run(bid);
  }
}

console.log('Groups (0.63)');
{
  const asAna = async (method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: { cookie: anaCookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  const adminId = (await call('GET', '/api/me')).j.id,
    anaId = (await asAna('GET', '/api/me')).j.id;
  ok((await asAna('POST', '/api/groups', { name: '', color: '#123456' })).s === 400, 'a group needs a name');
  const g = (
    await asAna('POST', '/api/groups', { name: 'Smoke evaporators', color: '#0F8B5F', about: 'Perovskite layer' })
  ).j;
  ok(
    g.id && g.public === false && g.color === '#0f8b5f' && g.me === 'member' && g.members[0]?.owner === true,
    'anyone creates a group, private by default, and is its first member',
  );
  ok(
    (await call('GET', '/api/groups')).j.groups.some((x) => x.id === g.id),
    'those who see everything see a private group',
  );
  // invitations: any member invites; the person accepts or declines
  ok(
    (await asAna('POST', `/api/groups/${g.id}/invite`, { ids: [adminId, adminId] })).j.invited === 1,
    'a member invites',
  );
  ok(
    db
      .prepare("SELECT COUNT(*) n FROM notifications WHERE kind='group' AND user_id=? AND text LIKE '%invited you%'")
      .get(adminId).n === 1,
    'the person invited is told',
  );
  const mine = (await call('GET', '/api/groups')).j.groups.find((x) => x.id === g.id);
  ok(mine.me === 'invited' && mine.invitedBy, 'and sees the invitation, with who sent it');
  ok(
    (await call('POST', `/api/groups/${g.id}/invite`, { ids: [anaId] })).s === 403,
    'someone only invited cannot invite',
  );
  ok(
    (await asAna('POST', `/api/groups/${g.id}/answer`, { accept: true })).s === 400,
    'only the person invited answers',
  );
  ok((await call('POST', `/api/groups/${g.id}/answer`, { accept: true })).s === 200, 'accepted');
  ok(
    db
      .prepare(
        "SELECT COUNT(*) n FROM notifications WHERE kind='group' AND user_id=? AND text LIKE '%joined the group%'",
      )
      .get(anaId).n === 1,
    'whoever invited is told',
  );
  const page = (await call('GET', '/api/groups/' + g.id)).j;
  ok(page.members.filter((m) => m.state === 'member').length === 2 && page.full === true, 'the group’s page');
  // managing: only the owner; handing over; leaving
  ok(
    (await call('PATCH', '/api/groups/' + g.id, { name: 'Taken' })).s === 200,
    'an admin can change a group (never stuck)',
  );
  ok(
    (await asAna('PATCH', '/api/groups/' + g.id, { name: 'Smoke evaporators', public: true })).j.public === true,
    'the owner makes it public',
  );
  ok((await asAna('PATCH', '/api/groups/' + g.id, { owner: 99999 })).s === 400, 'handed over only to a member');
  ok(
    (await asAna('DELETE', `/api/groups/${g.id}/members/${anaId}`)).s === 400,
    'the owner hands the group over before leaving',
  );
  ok((await asAna('PATCH', '/api/groups/' + g.id, { owner: adminId })).j.ownerId === adminId, 'handed over');
  ok((await asAna('DELETE', `/api/groups/${g.id}/members/${anaId}`)).s === 200, 'any member leaves');
  ok(
    (await asAna('GET', '/api/groups/' + g.id)).s === 200 &&
      (await asAna('GET', '/api/groups/' + g.id)).j.full === false,
    'a public group opens for someone outside it, without private work',
  );
  ok((await call('POST', `/api/groups/${g.id}/invite`, { ids: [anaId] })).j.invited === 1, 'invited again');
  ok((await call('DELETE', `/api/groups/${g.id}/members/${anaId}`)).s === 200, 'the invitation taken back');
  ok((await asAna('POST', `/api/groups/${g.id}/answer`, { accept: true })).s === 400, 'and can no longer be accepted');
  // a private group stays out of sight of people outside it
  const priv = (await call('POST', '/api/groups', { name: 'Smoke private group', color: '#d7263d' })).j;
  ok(
    (await asAna('GET', '/api/groups/' + priv.id)).s === 404 &&
      !(await asAna('GET', '/api/groups')).j.groups.some((x) => x.id === priv.id),
    'a private group is hidden from people outside it',
  );
  ok((await asAna('DELETE', '/api/groups/' + priv.id)).s === 404, 'and cannot be moved to the trash by them');
  ok((await call('DELETE', '/api/groups/' + priv.id)).j.trash === true, 'moved to the trash by its owner');
  ok(
    (await call('GET', '/api/trash')).j.items.some((i) => i.kind === 'group' && i.id === priv.id) &&
      (await call('POST', `/api/trash/group/${priv.id}/restore`)).s === 200 &&
      (await call('GET', '/api/groups/' + priv.id)).s === 200,
    'and comes back from the trash',
  );
}

if (DEV) {
  console.log('Lines of research (0.61)');
  const asAna = async (method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: { cookie: anaCookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  const adminId = (await call('GET', '/api/me')).j.id;
  const stk = async (name, parent_id, visibility = 'shared', as = call) =>
    (
      await as('POST', '/api/presets', {
        segment: 'stk',
        name,
        visibility,
        data: { arch: 'p-i-n', sl: [] },
        ...(parent_id ? { parent_id } : {}),
      })
    ).j.id;
  const S1 = await stk('Line smoke start'),
    S2 = await stk('Line smoke v2', S1),
    S3 = await stk('Line smoke branch', S1),
    S4 = await stk('Line smoke v3', S2),
    P = await stk('Line smoke private', null, 'private');
  // synthetic J–V: one device per batch, its PCE set by the current
  const V = Array.from({ length: 116 }, (_, i) => +(i * 0.01).toFixed(2));
  const batch = async (name, source, date, k, visibility = 'shared') => {
    const b = await call('POST', '/api/batches', {
      name,
      visibility,
      ...(source ? { source } : {}),
      stack: { arch: 'p-i-n', sl: [] },
    });
    const sample = 'Ln_' + b.j.id;
    const set = await call('POST', '/api/iv', {
      name: name + ' J–V',
      date,
      system: 'csv',
      visibility,
      curves: [
        {
          file: sample,
          sample,
          substrate: '1',
          scan: '01',
          pixel: '1',
          dir: 'rev',
          area: 0.1,
          pin: 100,
          V: [...V].reverse(),
          J: V.map((v) => 23 * k * (1 - Math.exp((v - 1.12) / 0.035))).reverse(),
        },
      ],
      links: { [sample]: { kind: 'batch', id: b.j.id } },
    });
    return { id: b.j.id, set: set.j.id };
  };
  const b1 = await batch('Line smoke 1', S1, '2026-01-05', 0.9),
    b2 = await batch('Line smoke 2', S2, '2026-02-05', 1.0),
    b4 = await batch('Line smoke 4', S4, '2026-03-05', 1.1),
    b3 = await batch('Line smoke branch 1', S3, '2026-02-20', 1.05),
    bp = await batch('Line smoke private 1', P, '2026-02-25', 1.0, 'private'),
    bn = await batch('Line smoke no stack', null, '2026-03-01', 0.95);
  const lines = async (as = call) => (await as('GET', '/api/lines')).j;
  let L = await lines();
  const pt = (d, id) => d.points.find((p) => p.batch === id);
  ok(
    pt(L, b1.id)?.line === S1 && pt(L, b2.id)?.line === S1 && pt(L, b4.id)?.line === S1,
    'a stack and the stacks made from it, one after another, are one line',
  );
  ok(pt(L, b3.id)?.line === S3, 'where it branches, the oldest continues; the other starts a line of its own');
  ok(!pt(L, bn.id), 'a batch started from no stack is in no line');
  ok(
    pt(L, b1.id).devices === 1 && pt(L, b1.id).best < pt(L, b2.id).best && pt(L, b1.id).day === '2026-01-05',
    'each batch at its best device, on the day it was measured',
  );
  const l1 = L.lines.find((l) => l.id === S1);
  ok(
    l1?.name === 'Line smoke start' && /^#[0-9a-f]{6}$/.test(l1.color),
    'named after its starting stack, with a colour',
  );
  ok(L.shown === null, 'nobody has picked lines yet');
  const theirs = await lines(asAna);
  ok(
    !pt(theirs, bp.id) && !!pt(L, bp.id),
    'a member’s Lab page has shared batches only; an admin’s the private one too',
  );
  ok(
    L.lines.find((l) => l.id === P)?.name === 'Line smoke private' &&
      !theirs.lines.some((l) => l.id === P) &&
      (await asAna('GET', '/api/presets/' + S1)).j.family.find((f) => f.id === S3)?.line?.id === S3,
    'the family of a stack tells each stack’s line',
  );
  // the branch: only the owner of the stack where it branches chooses
  ok((await asAna('PUT', `/api/presets/${S1}/line`, { next: S3 })).s === 403, 'someone else cannot choose the branch');
  ok((await call('PUT', `/api/presets/${S1}/line`, { next: S4 })).s === 400, 'only a stack made from it continues it');
  ok((await call('PUT', `/api/presets/${S1}/line`, { next: S3 })).s === 200, 'the owner chooses which continues');
  L = await lines();
  ok(
    pt(L, b3.id).line === S1 && pt(L, b2.id).line === S2 && pt(L, b4.id).line === S2,
    'the chosen branch joins the line; the other one, and what came after it, start a line',
  );
  ok(
    (await call('GET', '/api/presets/' + S1)).j.family.find((f) => f.id === S1)?.next === S3,
    'and its History says so',
  );
  // name and colour, by the owner of the starting stack
  ok((await asAna('PUT', '/api/lines/' + S1, { name: 'Ana’s name' })).s === 403, 'only its owner names a line');
  ok((await call('PUT', '/api/lines/' + S1, { color: 'red' })).s === 400, 'a colour is #rrggbb');
  const named = await call('PUT', '/api/lines/' + S1, { name: 'Smoke line', color: '#123ABC' });
  ok(named.j.name === 'Smoke line' && named.j.color === '#123abc', 'the owner names it and picks its colour');
  ok((await lines(asAna)).lines.find((l) => l.id === S1)?.name === 'Smoke line', 'everyone sees them');
  ok(
    (await call('PUT', '/api/lines/' + S1, { name: null })).j.name === 'Line smoke start',
    'an empty name gives back the starting stack’s',
  );
  ok((await call('PUT', '/api/lines/' + bn.id + 9999, {})).s === 404, 'no such line');
  // the lines a person shows on the Lab page
  ok((await call('PUT', '/api/lines/shown', { ids: [S2, S2, S1] })).s === 200, 'lines picked for the Lab page');
  ok(JSON.stringify((await lines()).shown) === JSON.stringify([S2, S1]), 'and kept for that person');
  ok((await lines(asAna)).shown === null, 'each person picks their own');
  // My progress: their batches with their lines; the rest is not in a line
  const me = (await call('GET', '/api/dashboard/person/' + adminId)).j.m.devices;
  const mp = (id) => me.points.find((x) => x.kind === 'batch' && x.id === id);
  ok(mp(b3.id)?.line === S1 && mp(b2.id)?.line === S2 && mp(bn.id)?.line === null, 'My progress: each batch’s line');
  ok(
    me.lines.some((l) => l.id === S1 && l.color === '#123abc') && me.lines.some((l) => l.id === S2),
    'with the lines’ names and colours',
  );
  // someone else's stack made from one that already has stacks made from it: its owner hears it now branches
  const before = db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind='fork' AND user_id=?").get(adminId).n;
  const S5 = await stk('Line smoke Ana', S1, 'shared', asAna);
  const told = db
    .prepare("SELECT text FROM notifications WHERE kind='fork' AND user_id=? ORDER BY id DESC LIMIT 1")
    .get(adminId);
  ok(
    db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind='fork' AND user_id=?").get(adminId).n === before + 1 &&
      /branches: choose which continues its line/.test(told?.text ?? ''),
    'the owner of a stack that branches is told they can choose',
  );
  // 0.62, Lab manager: where lines split, with the devices on each side
  ok((await asAna('GET', '/api/lines/splits')).s === 403, 'only those who see everything read where lines split');
  const splits = (await call('GET', '/api/lines/splits')).j,
    sp2 = splits.find((x) => x.to.id === S2);
  ok(splits[0]?.to.id === S5 && splits[0].parent.id === S1, 'the newest split first, with the stack it came from');
  ok(
    sp2?.from.id === S1 &&
      sp2.before.spread?.n === 1 &&
      sp2.after.spread?.n === 2 &&
      sp2.after.first === '2026-02-05' &&
      sp2.after.spread.min <= sp2.after.spread.median &&
      sp2.after.spread.median <= sp2.after.spread.max,
    'before: the devices made from the stack it came from; after: the new line’s, with their spread',
  );
  ok(
    splits[0].after.spread === null && splits[0].after.batches === 0,
    'a new line with nothing measured has no spread',
  );
  // 0.63: a group follows lines its members pick; members see each other's private batches, others only shared ones
  {
    const anaId = (await asAna('GET', '/api/me')).j.id;
    const grp = (
      await call('POST', '/api/groups', { name: 'Smoke line group', color: '#1b4f9c', public: true, invite: [anaId] })
    ).j;
    let gp = (await call('GET', '/api/groups/' + grp.id)).j.m.devices;
    ok(
      gp.followed.length === 0 &&
        gp.points.length === 0 &&
        gp.offered.some((l) => l.id === S1) &&
        gp.offered.some((l) => l.id === P),
      'a new group follows no line yet, and offers its members’ lines',
    );
    ok((await asAna('PUT', `/api/groups/${grp.id}/lines`, { ids: [S1] })).s === 403, 'only members pick its lines');
    ok((await call('PUT', `/api/groups/${grp.id}/lines`, { ids: [S1, P] })).s === 200, 'a member picks them');
    gp = (await call('GET', '/api/groups/' + grp.id)).j.m.devices;
    ok(
      gp.points.some((x) => x.id === b1.id && x.kind === 'batch' && x.top) &&
        gp.points.some((x) => x.id === bp.id) &&
        !gp.points.some((x) => x.id === bn.id) &&
        gp.batches.some((b) => b.id === bp.id),
      'its page: the members’ batches in the lines it follows, private ones included for members',
    );
    const out = (await asAna('GET', '/api/groups/' + grp.id)).j.m.devices;
    ok(
      out.points.some((x) => x.id === b1.id) &&
        !out.points.some((x) => x.id === bp.id) &&
        !out.batches.some((b) => b.id === bp.id),
      'someone outside the public group sees only its shared batches',
    );
    ok(
      (await asAna('GET', '/api/batches/' + bp.id)).s === 404 && (await asAna('GET', '/api/iv/' + bp.set)).s === 404,
      'and cannot open a member’s private batch or measurement',
    );
    ok((await asAna('POST', `/api/groups/${grp.id}/answer`, { accept: true })).s === 200, 'once a member');
    ok(
      (await asAna('GET', '/api/groups/' + grp.id)).j.m.devices.points.some((x) => x.id === bp.id) &&
        (await asAna('GET', '/api/batches/' + bp.id)).s === 200 &&
        (await asAna('GET', '/api/iv/' + bp.set)).s === 200 &&
        (await asAna('GET', `/api/batches/${bp.id}/iv`)).j.some((x) => x.id === bp.set),
      'the other members’ private batches and measurements open, for the slides',
    );
    ok((await asAna('PATCH', '/api/batches/' + bp.id, { name: 'Taken' })).s === 404, 'to read only');
    ok(
      (await call('GET', '/api/groups')).j.groups.find((x) => x.id === grp.id)?.m?.devices?.lab,
      'a group’s card carries what its members did in the last 30 days',
    );
    await call('DELETE', `/api/groups/${grp.id}/members/${anaId}`);
    ok((await asAna('GET', '/api/batches/' + bp.id)).s === 404, 'out of the group, private work closes again');
  }
  // 0.61.2: the lines as the lab screen's fourth screen, picked in Display mode; shared batches only
  console.log('Lines on the lab screen; a pixel left out from the drawing (0.61.2)');
  ok((await asAna('GET', '/api/lines/screen')).s === 403, 'only admins list the lines for the screen');
  const offered = (await call('GET', '/api/lines/screen')).j;
  ok(
    offered.some((l) => l.id === S1) && !offered.some((l) => l.id === P),
    'Display mode offers the lines with a shared batch, not one with only a private batch',
  );
  const wasPages = (await call('GET', '/api/screen/settings')).j.pages;
  ok(
    (await call('PUT', '/api/screen/settings', { pages: [4, 1], lines: [S1, S1] })).j.lines?.join() === String(S1),
    'the fourth screen turned on with the lines picked',
  );
  ok(
    (await call('PUT', '/api/screen/settings', { lines: Array.from({ length: 13 }, (_, i) => i + 1) })).s === 400,
    'at most 12 lines',
  );
  let tv = (await call('GET', '/api/screen')).j;
  const tl = tv.modules?.devices?.lines;
  ok(
    tv.pages.join() === '1,4' && tl?.lines.map((l) => l.id).join() === String(S1) && tl.picked === true,
    'the screen reads the picked line',
  );
  ok(
    tl.points.every((x) => x.line === S1) && !tl.points.some((x) => x.batch === bp.id) && tl.points.length >= 2,
    'with its shared batches only',
  );
  ok(
    tl.best.length === 1 &&
      tl.best[0].line === S1 &&
      tl.best[0].curves.length === 1 &&
      Math.abs(tl.best[0].pce - Math.max(...tl.points.map((x) => x.best))) < 1e-6,
    'and its best device with its curves',
  );
  await call('PUT', '/api/screen/settings', { lines: null });
  tv = (await call('GET', '/api/screen')).j;
  ok(
    tv.modules.devices.lines.picked === false && tv.modules.devices.lines.lines.length <= 3,
    'until an admin picks: the three measured most recently',
  );
  await call('PUT', '/api/screen/settings', { pages: [1, 2, 3] });
  ok((await call('GET', '/api/screen')).j.modules.devices.lines === null, 'not read when the fourth screen is off');
  await call('PUT', '/api/screen/settings', { pages: wasPages, lines: null });
  // a pixel left out from the drawing (right-click or long press): every curve of it excluded, then back to auto
  const px = { sample: 'Ln_' + b1.id, substrate: '1', pixel: '1' };
  ok(
    (await asAna('PATCH', `/api/iv/${b1.set}/pixel`, { ...px, out: true })).s === 403,
    'only the owner leaves a pixel out',
  );
  ok((await call('PATCH', `/api/iv/${b1.set}/pixel`, { ...px, pixel: '9', out: true })).s === 404, 'no such pixel');
  const outR = await call('PATCH', `/api/iv/${b1.set}/pixel`, { ...px, out: true });
  ok(
    outR.s === 200 &&
      outR.j.curves === 1 &&
      (await call('GET', '/api/iv/' + b1.set)).j.curves.every((c) => c.use === false),
    'a pixel left out: its curves are excluded',
  );
  ok(!pt(await lines(), b1.id), 'and it counts nowhere (the batch had no other device)');
  await call('PATCH', `/api/iv/${b1.set}/pixel`, { ...px, out: false });
  ok(
    (await call('GET', '/api/iv/' + b1.set)).j.curves.every((c) => c.use === null) && !!pt(await lines(), b1.id),
    'brought back: the automatic choice again',
  );
  // clean up: batches, measurements and stacks made here
  for (const b of [b1, b2, b3, b4, bp, bn]) {
    await call('DELETE', '/api/iv/' + b.set);
    db.prepare('DELETE FROM batches WHERE id=?').run(b.id);
  }
  db.prepare('DELETE FROM line_picks').run();
  db.prepare('DELETE FROM stack_lines').run();
  for (const id of [S5, S4, S3, S2, S1, P]) db.prepare('DELETE FROM presets WHERE id=?').run(id);
}

console.log('First setup (a fresh install)');
{
  const port2 = await freePort(),
    base2 = `http://127.0.0.1:${port2}`;
  const env2 = { ...env, PORT: String(port2), DB_PATH: join(tmp, 'fresh.db'), ADMIN_PASSWORD: '' };
  const s2 = spawn(process.execPath, serverArgs, {
    cwd: serverCwd,
    env: env2,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log2 = '';
  s2.stdout.on('data', (x) => (log2 += x));
  s2.stderr.on('data', (x) => (log2 += x));
  // the setup message is printed just after "Server listening", so wait for it rather than for the listen line
  for (let i = 0; i < 300 && !log2.includes('not set up yet'); i++) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 300));
  ok(
    /not set up yet/.test(log2) && !/password/i.test(log2.split('not set up yet')[1] ?? ''),
    'no admin password printed: it asks for the setup',
  );
  const j = (m, path, body) =>
    fetch(base2 + path, {
      method: m,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  ok(
    (await (await j('GET', '/api/lab/public')).json()).setup === 'here',
    'setup offered on the computer that runs the app',
  );
  ok((await j('POST', '/api/access-requests', askBody)).status === 409, 'no requests before the setup');
  const setup = {
    admin: {
      firstNames: 'Marie',
      surnames: 'Curie',
      surname: 'Curie',
      email: 'r@lab.example',
      birthDate: '1995-06-01',
      password: 'Perov-Ç4ke',
    },
    lab: {
      name: 'Test Lab',
      institution: 'Example University',
      domains: ['lab.example'],
      departments: ['Applied Physics'],
      hours: Array.from({ length: 7 }, (_, i) => ({ on: i < 6, from: '08:00', to: '18:00' })),
    },
  };
  ok(
    (await j('POST', '/api/setup', { ...setup, admin: { ...setup.admin, password: 'weakpass' } })).status === 400,
    'setup: weak password refused',
  );
  const st = await j('POST', '/api/setup', setup);
  const sj = await st.json();
  ok(
    st.status === 200 && sj.username === 'mariec' && /sid=/.test(st.headers.get('set-cookie') ?? ''),
    'setup makes the first admin and signs in',
  );
  ok((await j('POST', '/api/setup', setup)).status === 409, 'and cannot run again');
  const pub2 = await (await j('GET', '/api/lab/public')).json();
  ok(
    pub2.name === 'Test Lab' && pub2.setup === null && pub2.domains[0] === 'lab.example',
    'the lab name and domains are kept',
  );
  ok(
    (await j('POST', '/api/access-requests', { ...askBody, email: 'ana@gmail.com' })).status === 400,
    'requests only from the lab domains',
  );
  ok(
    (await j('POST', '/api/access-requests', { ...askBody, email: 'ana@sub.lab.example' })).status === 200,
    'subdomains count',
  );
  if (!CORE) {
    const sid = (st.headers.get('set-cookie') ?? '').split(';')[0];
    const archs = await (await fetch(base2 + '/api/presets?segment=arch', { headers: { cookie: sid } })).json();
    ok(
      archs
        .map((a) => a.name)
        .sort()
        .join() === 'n-i-p,p-i-n' &&
        (await (await fetch(base2 + '/api/presets', { headers: { cookie: sid } })).json()).length === 2,
      'a new install has the p-i-n and n-i-p architectures once its first admin exists, and no other design or recipe (0.58)',
    );
  }
  s2.kill();
}

console.log('A new lab: its licence at the first start, and the setup code (0.46)');
{
  const port3 = await freePort(),
    base3 = `http://127.0.0.1:${port3}`,
    cfg = join(tmp, 'config3');
  mkdirSync(cfg, { recursive: true });
  // the licence the installer leaves next to the app: the core alone, and the hash of a setup code
  writeFileSync(
    join(cfg, 'licence.json'),
    byHand({
      id: 'L-SMOKE-3',
      lab: 'New Lab',
      labId: 'new-lab',
      modules: [],
      setup: createHash('sha256').update('ABCDEFGHJKMNPQRS').digest('hex'),
    }),
  );
  const s3 = spawn(process.execPath, serverArgs, {
    cwd: serverCwd,
    env: { ...env, PORT: String(port3), DB_PATH: join(tmp, 'fresh3.db'), ADMIN_PASSWORD: '', CONFIG_DIR: cfg },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log3 = '';
  s3.stdout.on('data', (x) => (log3 += x));
  s3.stderr.on('data', (x) => (log3 += x));
  for (let i = 0; i < 300 && !log3.includes('not set up yet'); i++) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 300));
  ok(
    /Licence L-SMOKE-3 installed for New Lab/.test(log3),
    'the licence left by the installer is installed at the first start',
  );
  const j3 = (m, path, body, remote = true) =>
    fetch(base3 + path, {
      method: m,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(remote ? { 'x-test-remote': '1' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  ok((await (await j3('GET', '/api/version')).json()).modules.length === 0, 'only the modules it lists start');
  ok(
    (await (await j3('GET', '/api/lab/public')).json()).setup === 'code' &&
      (await (await j3('GET', '/api/lab/public', undefined, false)).json()).setup === 'here',
    'from another computer the setup asks for the code; on the server it does not',
  );
  ok(
    (await j3('POST', '/api/setup/code', { code: 'AAAA-BBBB-CCCC-DDDD' })).status === 403,
    'a wrong setup code is refused',
  );
  const lab3 = {
    admin: {
      firstNames: 'Rosalind',
      surnames: 'Franklin',
      surname: 'Franklin',
      email: 'rf@new.example',
      birthDate: '1990-07-25',
      password: 'Perov-Ç4ke',
    },
    lab: {
      name: 'New Lab',
      institution: '',
      domains: [],
      departments: [],
      hours: Array.from({ length: 7 }, (_, i) => ({ on: i < 5, from: '08:00', to: '18:00' })),
    },
  };
  ok((await j3('POST', '/api/setup', lab3)).status === 403, 'no setup from another computer without the code');
  ok(
    (await j3('POST', '/api/setup/code', { code: 'abcd efgh jkmn pqrs' })).status === 200,
    'the code is read without case or spaces',
  );
  const st3 = await j3('POST', '/api/setup', { ...lab3, code: 'ABCD-EFGH-JKMN-PQRS' });
  ok(
    st3.status === 200 && (await st3.json()).username === 'rosalindf',
    'the first admin is made from another computer with the code',
  );
  ok((await j3('POST', '/api/setup/code', { code: 'ABCD-EFGH-JKMN-PQRS' })).status === 409, 'and the code works once');
  s3.kill();
}

console.log('An install made by PANOPTICA Setup needs its licence (0.49)');
{
  const port4 = await freePort(),
    base4 = `http://127.0.0.1:${port4}`,
    cfg = join(tmp, 'config4');
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'install.json'), JSON.stringify({ by: 'setup' }));
  const s4 = spawn(process.execPath, serverArgs, {
    cwd: serverCwd,
    env: { ...env, PORT: String(port4), DB_PATH: join(tmp, 'fresh4.db'), CONFIG_DIR: cfg },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log4 = '';
  s4.stdout.on('data', (x) => (log4 += x));
  s4.stderr.on('data', (x) => (log4 += x));
  for (let i = 0; i < 300 && !log4.includes('Server listening'); i++) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 300));
  let c4 = '';
  const j4 = async (m, path, body) => {
    const r = await fetch(base4 + path, {
      method: m,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(c4 ? { cookie: c4 } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.headers.get('set-cookie')) c4 = r.headers.get('set-cookie').split(';')[0];
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  await j4('POST', '/api/login', { username: 'admin', password: PW });
  const l4 = (await j4('GET', '/api/licence')).j;
  ok(l4?.state === 'none' && l4.critical, 'no licence: a critical file missing, shown to admins');
  const visitor = {
    firstNames: 'Sam',
    surnames: 'Visit',
    surname: 'Visit',
    email: 'sam@guest.example',
    birthDate: '1990-01-01',
    until: '2099-12-31',
  };
  const v4 = await j4('POST', '/api/users', visitor);
  ok(v4.s === 402 && /licence file is missing/.test(v4.j.error), 'no one new is let in until it is installed');
  ok((await j4('GET', '/api/me')).s === 200, 'the admin keeps working');
  const fixed = await j4('POST', '/api/licence', {
    text: byHand({ id: 'L-SMOKE-4', lab: 'Setup Lab', labId: 'setup-lab', modules: MODULES, tier: 1, users: 10 }),
  });
  ok(fixed.s === 200 && fixed.j.state === 'ok' && !fixed.j.critical, 'installed again on the server computer');
  ok((await j4('POST', '/api/users', visitor)).s === 200, 'and people are let in again');
  // the lab's own names (0.49), independent of the licence's
  await j4('PUT', '/api/lab', { name: 'Laboratory of Thin Films', acronym: 'LTF', show: 'acronym' });
  const p4 = (await j4('GET', '/api/lab/public')).j;
  ok(
    p4.name === 'LTF' && p4.fullName === 'Laboratory of Thin Films' && p4.acronym === 'LTF',
    'the lab shows the name it chose: its acronym here',
  );
  await j4('PUT', '/api/lab', { acronym: '' });
  ok(
    (await j4('GET', '/api/lab/public')).j.name === 'Laboratory of Thin Films' &&
      (await j4('GET', '/api/lab')).j.show === 'name',
    'without an acronym it shows the full name',
  );
  s4.kill();
}

// the builder's page (0.50): the same licences as the command line, kept in a folder the person chooses. Once is enough: it
// does not depend on how the app was started
if (!BUILT && !CORE) {
  console.log('The builder’s page and its list of licences (0.50)');
  const bport = await freePort(),
    bbase = `http://127.0.0.1:${bport}`,
    list = join(tmp, 'issued');
  const ui = spawn(
    process.execPath,
    [join(root, 'tools/builder/ui.mjs'), '--port', String(bport), '--no-open', '--pub', join(keys, 'pub.pem')],
    { env: { ...process.env, PANOPTICA_BUILDER_SETTINGS: join(tmp, 'builder.json') }, stdio: 'pipe' },
  );
  let ulog = '';
  ui.stdout.on('data', (d) => (ulog += d));
  ui.stderr.on('data', (d) => (ulog += d));
  const b = async (method, path, body, headers = {}) => {
    const r = await fetch(bbase + path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json', origin: bbase } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const t = await r.text();
    let j = null;
    try {
      j = JSON.parse(t);
    } catch {
      /* a page or a file */
    }
    return { s: r.status, j, t };
  };
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(bbase + '/api/state')).ok) break;
    } catch {
      /* not up yet */
    }
    if (i > 240) throw new Error('the builder’s page did not start:\n' + ulog);
    await new Promise((r) => setTimeout(r, 250));
  }
  const s0 = (await b('GET', '/api/state')).j;
  ok(s0.folder === null && s0.labs.length === 0, 'it starts with no folder: the person chooses where the list is kept');
  ok(
    (await b('GET', '/')).t.includes('Licence builder') && (await b('GET', '/app.js')).s === 200,
    'the page is served with the app’s own styles and components',
  );
  ok(
    (await b('POST', '/api/folder', { path: list }, { origin: 'http://evil.example' })).s === 403 &&
      // under another name (a site that points its own name at 127.0.0.1); fetch cannot set Host, so a plain request
      (await new Promise((done) =>
        // read to the end and on a connection of its own: one left open is reset when the builder stops (Windows)
        request(
          { port: bport, host: '127.0.0.1', path: '/api/state', headers: { host: 'evil.example' }, agent: false },
          (r) => {
            r.resume();
            r.on('end', () => done(r.statusCode));
          },
        )
          .on('error', () => done(0))
          .end(),
      )) === 403,
    'it answers only to its own page, on this computer',
  );
  ok(
    /inside the repository/.test((await b('POST', '/api/folder', { path: join(root, 'out/issued') })).j.error) &&
      !existsSync(join(root, 'out/issued')),
    'a folder inside the repository is refused: the list holds lab names',
  );
  ok((await b('POST', '/api/folder', { path: list })).j.folder === list, 'the chosen folder is created and used');
  const keyText = readFileSync(join(keys, 'key.pem'), 'utf8'),
    want = { lab: 'Builder Page Laboratory', acronym: 'BPL', modules: ['devices'], tier: 1 };
  ok(/signing key/.test((await b('POST', '/api/licences', want)).j.error), 'the key is asked for with every licence');
  const stranger = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  ok(
    /not PANOPTICA’s signing key/.test((await b('POST', '/api/licences', { ...want, key: stranger })).j.error) &&
      /not a signing key/.test((await b('POST', '/api/licences', { ...want, key: 'hello' })).j.error) &&
      (await b('GET', '/api/state')).j.labs.length === 0,
    'another key, or a file that is no key, makes nothing',
  );
  ok(
    /more than 50/.test((await b('POST', '/api/licences', { ...want, tier: 3, users: 40, key: keyText })).j.error),
    'tier 3 is for more than 50 people',
  );
  const m1 = (await b('POST', '/api/licences', { ...want, key: keyText })).j;
  ok(
    /^L-\d{6}-[0-9a-f]{4}$/.test(m1.id) &&
      /^[2-9A-HJKMNP-Z]{4}(-[2-9A-HJKMNP-Z]{4}){3}$/.test(m1.code) &&
      m1.labs.length === 1 &&
      m1.labs[0].licences[0].setup,
    'a new lab gets a licence with a setup code, and is in the list',
  );
  const f1 = await b('GET', `/api/licences/${m1.id}/licence.json`),
    body50 = JSON.parse(f1.j.body);
  ok(
    body50.lab === 'Builder Page Laboratory' && body50.acronym === 'BPL' && body50.tier === 1 && body50.users === 10,
    'the licence carries the names, the modules and the tier of the form',
  );
  ok(
    (await call('POST', '/api/licence', { text: f1.t })).j?.error?.includes('another lab'),
    'PANOPTICA reads it as a signed licence (of another lab here)',
  );
  ok(
    (await b('GET', `/api/licences/${m1.id}/licence.json`)).t === f1.t,
    'a lab that lost its file gets the same file again',
  );
  const sheet50 = await b('GET', `/api/licences/${m1.id}/sheet`);
  ok(
    sheet50.t.includes(m1.code) &&
      sheet50.t.includes('<ol>') &&
      (await b('GET', `/api/licences/${m1.id}/install-sheet.md`)).t.includes(m1.code),
    'the install sheet is kept, with the setup code, and opens as a page to print',
  );
  const m2 = (await b('POST', '/api/licences', { ...want, tier: 2, labId: m1.labId, key: keyText })).j,
    body51 = JSON.parse((await b('GET', `/api/licences/${m2.id}/licence.json`)).j.body);
  ok(
    m2.labs.length === 1 &&
      m2.labs[0].licences.length === 2 &&
      m2.labs[0].licences[0].id === m2.id &&
      body51.labId === body50.labId &&
      body51.users === 50 &&
      !body51.setup &&
      m2.code === '',
    'a new licence for a lab in the list keeps its lab id and has no setup code',
  );
  ok(
    (await b('POST', '/api/licences', { ...want, labId: 'no-such-lab', key: keyText })).s === 404,
    'a lab id that is not in the list is refused',
  );
  const everything = readdirSync(list, { recursive: true })
    .map((f) => {
      try {
        return readFileSync(join(list, String(f)), 'utf8');
      } catch {
        return ''; // a folder
      }
    })
    .join('\n');
  ok(
    !everything.includes('PRIVATE KEY') &&
      !readFileSync(join(tmp, 'builder.json'), 'utf8').includes('key') &&
      !ulog.includes('PRIVATE'),
    'the key is nowhere: not in the list’s folder, not in what is remembered, not in the log',
  );
  ui.kill();
  // the builder started again remembers the folder, and reads the list from the licence files themselves
  const ui2 = spawn(
    process.execPath,
    [join(root, 'tools/builder/ui.mjs'), '--port', String(bport), '--no-open', '--pub', join(keys, 'pub.pem')],
    { env: { ...process.env, PANOPTICA_BUILDER_SETTINGS: join(tmp, 'builder.json') }, stdio: 'ignore' },
  );
  let s2 = null;
  for (let i = 0; i < 240 && !s2; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      s2 = await (await fetch(bbase + '/api/state')).json();
    } catch {
      /* not up yet */
    }
  }
  ok(
    s2?.folder === list && s2.labs[0]?.licences.length === 2,
    'started again, it opens the same folder and shows the same list',
  );
  ui2.kill();
}

console.log('Network settings and HTTPS, the tray icon (0.51)');
{
  const port5 = await freePort(),
    cfg = join(tmp, 'config5'),
    trayDir = join(tmp, 'tray5'),
    fw = join(tmp, 'firewall5.log');
  mkdirSync(cfg, { recursive: true });
  mkdirSync(trayDir, { recursive: true });
  let base5 = `http://127.0.0.1:${port5}`;
  const s5 = spawn(process.execPath, serverArgs, {
    cwd: serverCwd,
    env: {
      ...env,
      PORT: String(port5),
      DB_PATH: join(tmp, 'fresh5.db'),
      CONFIG_DIR: cfg,
      PANOPTICA_TRAY_DIR: trayDir,
      PANOPTICA_TEST_FIREWALL: fw,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log5 = '';
  s5.stdout.on('data', (x) => (log5 += x));
  s5.stderr.on('data', (x) => (log5 += x));
  for (let i = 0; i < 300 && !log5.includes('Server listening'); i++) await new Promise((r) => setTimeout(r, 200));
  let c5 = '';
  const j5 = async (m, path, body, headers = {}, b = base5) => {
    const r = await fetch(b + path, {
      method: m,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(c5 ? { cookie: c5 } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.headers.get('set-cookie')) c5 = r.headers.get('set-cookie').split(';')[0];
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  await j5('POST', '/api/login', { username: 'admin', password: PW });
  const n0 = (await j5('GET', '/api/network')).j;
  ok(
    n0?.open === 'computer' && n0.port === port5 && !n0.https && n0.url === '' && n0.here,
    'before any setting: as it was started (this computer, its port, no address)',
  );
  const st0 = JSON.parse(readFileSync(join(trayDir, 'server.json'), 'utf8'));
  ok(st0.port === port5 && st0.local === `http://localhost:${port5}`, 'the tray icon is told the port and the address');
  // only on this computer
  ok(
    (await j5('PUT', '/api/network', { open: 'network' }, { 'x-test-remote': '1' })).s === 403 &&
      (await j5('GET', '/api/network', undefined, { 'x-test-remote': '1' })).j.here === false,
    'from another computer the settings are shown, not changed',
  );
  // refused, and nothing changes
  const bad = await j5('PUT', '/api/network', { open: 'network', address: 'lab server' });
  ok(bad.s === 400 && /letters, digits/.test(bad.j.error), 'an address with a space is refused');
  const held = createNetServer();
  const heldPort = await freePort();
  await new Promise((r) => held.listen(heldPort, '127.0.0.1', r));
  const taken = await j5('PUT', '/api/network', { open: 'computer', port: heldPort });
  ok(taken.s === 400 && /used by another program/.test(taken.j.error), 'a port another program holds is refused');
  held.close();
  ok(
    (await j5('PUT', '/api/network', { open: 'network', address: 'lab.example', https: true })).j?.error?.includes(
      'choose the certificate',
    ),
    'HTTPS without a certificate is refused',
  );
  ok(
    (await j5('GET', '/api/version')).s === 200 && !existsSync(join(cfg, 'network.json')),
    'after refusals: still on its port, nothing saved',
  );
  // the address alone: nothing listens again
  const a = await j5('PUT', '/api/network', { open: 'network', address: 'https://Lab.Example:9/x', port: port5 });
  ok(
    a.s === 200 && a.j.address === 'lab.example' && a.j.url === `http://lab.example:${port5}`,
    'the address is saved, cleaned',
  );
  ok((await j5('GET', '/api/lab/public')).j.url === `http://lab.example:${port5}`, 'the sign-in screen has it');
  ok(readFileSync(fw, 'utf8').includes(`localport=${port5}`), 'the firewall lets the network reach the port');
  // another port: PANOPTICA moves while it runs
  const port6 = await freePort();
  const moved = await j5('PUT', '/api/network', { open: 'computer', address: 'lab.example', port: port6 });
  // open connections stay a moment (the answer to the change travels on one); a new one is refused
  await new Promise((r) => setTimeout(r, 3000));
  const old = await new Promise((r) => {
    const sock = connect(port5, '127.0.0.1', () => {
      sock.destroy();
      r('open');
    });
    sock.on('error', () => r('closed'));
  });
  base5 = `http://127.0.0.1:${port6}`;
  ok(moved.s === 200 && moved.j.port === port6 && old === 'closed', 'moved to another port; the old one is closed');
  ok((await j5('GET', '/api/me')).s === 200, 'and the session still works there');
  ok(
    /delete rule name=PANOPTICA\s*$/.test(readFileSync(fw, 'utf8')),
    'this computer alone: the firewall rule is removed',
  );
  ok(JSON.parse(readFileSync(join(trayDir, 'server.json'), 'utf8')).port === port6, 'the tray icon follows the port');
  // the tray: a backup and an update check with its token, nothing without it
  const token = readFileSync(join(trayDir, 'token'), 'utf8');
  ok(
    (await j5('POST', '/api/tray/backup', {}, { cookie: '' })).s === 403 &&
      (await j5('POST', '/api/tray/backup', {}, { 'x-tray-token': token, 'x-test-remote': '1' })).s === 403,
    'the tray’s requests need its token, from this computer',
  );
  const tb = await j5('POST', '/api/tray/backup', {}, { 'x-tray-token': token });
  ok(tb.s === 200 && /manual/.test(tb.j.name), 'the tray icon makes a backup');
  const tu = await j5('POST', '/api/tray/updates', {}, { 'x-tray-token': token });
  ok(tu.s === 200 && tu.j.current && 'available' in tu.j, 'the tray icon checks for updates');
  const acts = (await j5('GET', '/api/audit?limit=20')).j;
  const list = JSON.stringify(acts);
  ok(
    list.includes('Made a backup from the tray icon on the server computer') &&
      list.includes('Changed the network settings'),
    'the activity log has the tray’s backup and the network changes',
  );
  // HTTPS with a certificate made here (when openssl is on this computer)
  let ossl = true;
  const certs = join(tmp, 'certs5');
  mkdirSync(certs, { recursive: true });
  const mk = (name, cn, days) =>
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        `${name}.key`,
        '-out',
        `${name}.pem`,
        '-days',
        String(days),
        '-subj',
        `/CN=${cn}`,
        '-addext',
        `subjectAltName=DNS:${cn}`,
      ],
      { cwd: certs, stdio: 'ignore' },
    );
  try {
    mk('lab', 'lab.example', 20);
    mk('other', 'other.example', 20);
  } catch {
    ossl = false;
  }
  if (!ossl) console.log('  (no openssl here: HTTPS checks skipped; the Installer workflow runs them on Windows)');
  else {
    const pem = readFileSync(join(certs, 'lab.pem'), 'utf8'),
      key = readFileSync(join(certs, 'lab.key'), 'utf8');
    const wrong = await j5('PUT', '/api/network', {
      open: 'computer',
      address: 'lab.example',
      https: true,
      cert: { pem, key: readFileSync(join(certs, 'other.key'), 'utf8') },
    });
    ok(wrong.s === 400 && /does not belong/.test(wrong.j.error), 'a key that is not the certificate’s is refused');
    const name = await j5('PUT', '/api/network', {
      open: 'computer',
      address: 'lab2.example',
      https: true,
      cert: { pem, key },
    });
    ok(
      name.s === 400 && /for lab\.example, not for lab2\.example/.test(name.j.error),
      'a certificate for another name is refused',
    );
    const port7 = await freePort();
    const h = await j5('PUT', '/api/network', {
      open: 'computer',
      address: 'lab.example',
      https: true,
      port: port7,
      cert: { pem, key },
    });
    ok(h.s === 200 && h.j.https && h.j.certificate?.days <= 20, 'HTTPS with the certificate and its key');
    const https = await import('node:https');
    const got = await new Promise((res) =>
      https
        .get(`https://127.0.0.1:${port7}/api/lab/public`, { rejectUnauthorized: false }, (r) => {
          let d = '';
          r.on('data', (x) => (d += x));
          r.on('end', () => res(JSON.parse(d)));
        })
        .on('error', () => res(null)),
    );
    ok(got?.url === `https://lab.example:${port7}`, 'it answers with HTTPS, and gives the https address');
    ok(
      existsSync(join(cfg, 'tls-cert.pem')) && existsSync(join(cfg, 'tls-key.pem')),
      'the certificate is kept on this computer',
    );
    const notes = new DatabaseSync(join(tmp, 'fresh5.db'))
      .prepare("SELECT text FROM notifications WHERE kind='certificate'")
      .all();
    ok(
      notes.length === 1 && /expires on .*days left/.test(notes[0].text),
      'admins are told the certificate expires within 30 days',
    );
  }
  s5.kill();
}

// 0.52: a release carries Node as a file of its own; an install made by Setup on Windows takes it with the update when it is
// not the Node it runs. Here on any system with PANOPTICA_TEST_RUNTIME: what the app shows, the checks before anything changes
// (each refusal keeps the update going without Node), and what the update script left when it gave a swap up. The swap itself
// is proven on Windows by the Installer workflow (tools/installer-e2e.mjs).
console.log('The update carries Node (0.52)');
{
  const port6 = await freePort(),
    gh6port = await freePort(),
    cfg = join(tmp, 'config6'),
    upd = join(tmp, 'updates6'),
    other = process.versions.node.replace(/^(\d+)\..*/, (_, m) => `${m}.99.0`);
  mkdirSync(cfg, { recursive: true });
  mkdirSync(upd, { recursive: true });
  writeFileSync(join(cfg, 'install.json'), JSON.stringify({ by: 'setup' }));
  // what update.bat leaves when PANOPTICA did not start on the new Node and the old one went back
  writeFileSync(join(upd, 'runtime-failed.txt'), `to=${other}\r\nfrom=${process.versions.node}\r\nreason=start\r\n`);
  // the release: the package and Node; the runtime file's content changes per check
  let runtime = Buffer.from(
    zipSync({ 'node/node.exe': Buffer.from('MZ not really Node'), 'node/LICENSE': Buffer.from('x') }),
  );
  const runtimeSum = () => createHash('sha256').update(runtime).digest('hex'),
    runtimeSig = () => sign(null, runtime, testKey.privateKey).toString('base64');
  let sumOf = runtimeSum,
    sigOf = runtimeSig,
    nodeVersion = other;
  const files6 = () => ({
    'panoptica.zip': zip,
    'panoptica.zip.sha256': `${good}  panoptica.zip\n`,
    'panoptica.zip.sig': goodSig + '\n',
    [`panoptica-node-${nodeVersion}-win-x64.zip`]: runtime,
    [`panoptica-node-${nodeVersion}-win-x64.zip.sha256`]: `${sumOf()}  x\n`,
    [`panoptica-node-${nodeVersion}-win-x64.zip.sig`]: sigOf() + '\n',
  });
  const gh6 = createServer((q, r) => {
    const names = Object.keys(files6());
    if (q.url === '/repos/lab/app/releases/latest')
      return r.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          tag_name: 'v99.1.0',
          name: 'v99.1.0',
          body: 'notes',
          published_at: published,
          html_url: 'x',
          assets: names.map((name, i) => ({ id: 100 + i, name, size: Buffer.byteLength(files6()[name]) })),
        }),
      );
    const a = q.url.match(/\/releases\/assets\/(\d+)$/);
    if (a && names[+a[1] - 100]) return r.writeHead(200).end(files6()[names[+a[1] - 100]]);
    r.writeHead(404).end('{}');
  }).listen(gh6port, '127.0.0.1');
  const s6 = spawn(process.execPath, serverArgs, {
    cwd: serverCwd,
    env: {
      ...env,
      PORT: String(port6),
      DB_PATH: join(tmp, 'fresh6.db'),
      CONFIG_DIR: cfg,
      UPDATES_DIR: upd,
      UPDATE_API: `http://127.0.0.1:${gh6port}`,
      PANOPTICA_TEST_RUNTIME: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log6 = '';
  s6.stdout.on('data', (x) => (log6 += x));
  s6.stderr.on('data', (x) => (log6 += x));
  for (let i = 0; i < 300 && !log6.includes('Server listening'); i++) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 300));
  let c6 = '';
  const j6 = async (m, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port6}${path}`, {
      method: m,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(c6 ? { cookie: c6 } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.headers.get('set-cookie')) c6 = r.headers.get('set-cookie').split(';')[0];
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  await j6('POST', '/api/login', { username: 'admin', password: PW });
  const db6 = new DatabaseSync(join(tmp, 'fresh6.db'));
  const notes6 = () => db6.prepare("SELECT text FROM notifications WHERE kind='update' ORDER BY id").all();
  let v6 = (await j6('GET', '/api/updates')).j;
  ok(
    v6.runtime?.node === process.versions.node && v6.runtime.swaps && v6.runtime.failed?.reason === 'start',
    'Updates shows the Node it runs, and that the last update put the old Node back',
  );
  ok(
    notes6().some((n) => new RegExp(`did not start on Node ${other.replace(/\./g, '\\.')}`).test(n.text)) &&
      !existsSync(join(upd, 'runtime-failed.txt')),
    'the admins are told once, at the start after the update',
  );
  v6 = (await j6('POST', '/api/updates/check')).j;
  ok(
    v6.available && v6.runtime.carries?.version === other && v6.runtime.carries.size === runtime.length,
    'a release that carries another Node: its version and size are shown',
  );
  // each refusal: the update is downloaded all the same, Node is kept, the admins are told why
  const refused = async (what, re) => {
    const n0 = notes6().length,
      d = await j6('POST', '/api/updates/download');
    ok(
      d.s === 200 &&
        d.j.downloaded?.version === '99.1.0' &&
        re.test(d.j.runtime.refused?.reason ?? '') &&
        !d.j.runtime.ready &&
        !existsSync(join(upd, 'runtime')) &&
        notes6().length === n0 + 1 &&
        /keeps Node/.test(notes6().at(-1).text),
      `${what}: refused (${d.j.runtime?.refused?.reason}); the update keeps this Node, and the admins are told`,
    );
    return d.j;
  };
  sumOf = () => 'f'.repeat(64);
  await refused('a Node file that does not match its checksum', /checksum/);
  sumOf = runtimeSum;
  sigOf = () => sign(null, runtime, generateKeyPairSync('ed25519').privateKey).toString('base64');
  await refused('a Node file signed with another key', /not signed by PANOPTICA/);
  sigOf = runtimeSig;
  const notNode = await refused('a Node file whose node.exe is not Node for Windows', /not Node for Windows/);
  ok(!notNode.runtime.failed, 'a new download forgets the failure of the last update');
  runtime = Buffer.from(zipSync({ 'node/LICENSE': Buffer.from('x') }));
  await refused('a Node file without node.exe', /holds no node\.exe/);
  // the same Node as this one: nothing to download
  nodeVersion = process.versions.node;
  v6 = (await j6('POST', '/api/updates/check')).j;
  ok(v6.available && v6.runtime.carries === null, 'a release with the Node this install runs: Node is not downloaded');
  const d6 = await j6('POST', '/api/updates/download');
  ok(d6.s === 200 && !d6.j.runtime.refused && !d6.j.runtime.ready, 'and the update is downloaded without it');
  db6.close();
  s6.kill();
  gh6.close();
}

console.log('Restore a lab from a backup, the recovery file (0.53)');
{
  // a server of its own: a database, config folder and backups folder, with the licence a Setup install leaves
  const lic = byHand({
    id: 'L-RESTORE-1',
    lab: 'Restore Laboratory',
    acronym: 'RL',
    labId: 'restore-lab',
    modules: MODULES,
    setup: createHash('sha256').update('ABCDEFGHJKMNPQRS').digest('hex'),
  });
  const start = async (name) => {
    const port = await freePort(),
      cfg = join(tmp, name + '-config'),
      bk = join(tmp, name + '-backups');
    mkdirSync(cfg, { recursive: true });
    writeFileSync(join(cfg, 'licence.json'), lic);
    const s = spawn(process.execPath, serverArgs, {
      cwd: serverCwd,
      env: {
        ...env,
        PORT: String(port),
        DB_PATH: join(tmp, name + '.db'),
        ADMIN_PASSWORD: '',
        CONFIG_DIR: cfg,
        BACKUP_DIR: bk,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    s.stdout.on('data', (x) => (log += x));
    s.stderr.on('data', (x) => (log += x));
    for (let i = 0; i < 300 && !log.includes('not set up yet'); i++) await new Promise((r) => setTimeout(r, 200));
    await new Promise((r) => setTimeout(r, 300));
    let cookie = '';
    const j = async (m, path, body, o = {}) => {
      const raw = Buffer.isBuffer(body);
      const r = await fetch(`http://127.0.0.1:${port}` + path, {
        method: m,
        headers: {
          ...(body ? { 'content-type': raw ? 'application/octet-stream' : 'application/json' } : {}),
          ...(cookie ? { cookie } : {}),
          ...(o.remote ? { 'x-test-remote': '1' } : {}),
          ...(o.code ? { 'x-setup-code': o.code } : {}),
        },
        body: body ? (raw ? body : JSON.stringify(body)) : undefined,
      });
      if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
      const text = await r.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not JSON */
      }
      return { s: r.status, j: json, text, headers: r.headers };
    };
    return { s, j, cfg, bk, db: join(tmp, name + '.db') };
  };
  const hours = Array.from({ length: 7 }, (_, i) => ({ on: i < 5, from: '08:00', to: '18:00' }));
  // lab A: set up, some data, a backup and an encrypted second copy
  const A = await start('labA');
  const setupA = await A.j('POST', '/api/setup', {
    admin: {
      firstNames: 'Lise',
      surnames: 'Meitner',
      surname: 'Meitner',
      email: 'lm@a.example',
      birthDate: '1990-11-07',
      password: 'Perov-Ç4ke',
    },
    lab: {
      name: 'Restore Laboratory',
      acronym: 'RL',
      show: 'acronym',
      institution: '',
      domains: [],
      departments: [],
      hours,
    },
  });
  ok(setupA.s === 200, 'lab A is set up');
  ok(
    (await A.j('GET', '/api/me')).j.recovery === true,
    'after the first setup the admin is asked for the recovery file',
  );
  ok((await A.j('POST', '/api/backups/recovery/saved')).s === 409, 'it cannot be confirmed before it is downloaded');
  const rf = await A.j('GET', '/api/backups/recovery');
  ok(
    rf.s === 200 &&
      rf.j.type === 'PANOPTICA recovery file' &&
      /^[0-9a-f]{64}$/.test(rf.j.key) &&
      rf.j.labId === 'restore-lab' &&
      /attachment; filename="PANOPTICA-recovery-RL\.json"/.test(rf.headers.get('content-disposition')),
    'the recovery file holds the backup key and the lab id',
  );
  ok(
    readFileSync(join(A.cfg, 'backup.key'), 'utf8').trim() === rf.j.key,
    'its key is the one the copies are encrypted with',
  );
  ok((await A.j('POST', '/api/backups/recovery/saved')).s === 200, 'once downloaded, the admin confirms it is saved');
  ok(!(await A.j('GET', '/api/me')).j.recovery, 'and is not asked again');
  const logA = (await A.j('GET', '/api/audit')).j;
  ok(JSON.stringify(logA).includes('Downloaded the recovery file'), 'the download is in the activity log');
  ok((await A.j('POST', '/api/tags', { name: 'Perovskite team' })).s < 300, 'lab A has a tag');
  const mirror = join(tmp, 'labA-share');
  mkdirSync(mirror, { recursive: true });
  ok((await A.j('PUT', '/api/backups/mirror', { dir: mirror, encrypt: true })).s === 200, 'a second copy is set');
  const made = await A.j('POST', '/api/backups');
  ok(made.s === 200, 'lab A is backed up');
  const plain = join(A.bk, made.j.name),
    enc = readdirSync(mirror).find((f) => f.endsWith('.enc'));
  ok(!!enc, 'the second copy is encrypted');
  A.s.kill();

  // lab B: a fresh install of the same lab (a new computer)
  const B = await start('labB');
  ok(
    (await B.j('POST', '/api/setup/restore/folder', { dir: mirror }, { remote: true })).s === 403,
    'from another computer, no restore without the setup code',
  );
  const list = await B.j('POST', '/api/setup/restore/folder', { dir: mirror });
  ok(
    list.s === 200 && list.j.files.length === 1 && list.j.files[0].enc && list.j.files[0].name === enc,
    'the backups in a folder are listed, by date',
  );
  ok(
    (await B.j('POST', '/api/setup/restore/folder', { dir: join(tmp, 'nowhere') })).s === 400,
    'a folder that does not exist is said so',
  );
  ok(
    (await B.j('POST', '/api/setup/restore', { dir: mirror, name: '../labA.db' })).s === 400,
    'only a backup the folder lists is read',
  );
  const noKey = await B.j('POST', '/api/setup/restore', { dir: mirror, name: enc });
  ok(noKey.s === 400 && /encrypted/.test(noKey.j.error), 'an encrypted backup asks for the key');
  const wrong = await B.j('POST', '/api/setup/restore', { dir: mirror, name: enc, key: 'ab'.repeat(32) });
  ok(wrong.s === 400 && /does not open/.test(wrong.j.error), 'a wrong key is refused');
  // a damaged backup: the first half of the plain file
  const half = readFileSync(plain).subarray(0, Math.floor(readFileSync(plain).length / 2));
  ok((await B.j('POST', '/api/setup/restore/upload', half)).s === 200, 'a file is sent from the browser');
  const dmg = await B.j('POST', '/api/setup/restore', { upload: true, name: 'half.db' });
  ok(dmg.s === 400 && /damaged|not a PANOPTICA backup/.test(dmg.j.error), 'a damaged backup is refused');
  ok(
    (await B.j('POST', '/api/setup/restore/upload', Buffer.from('just some text, not a backup at all'))).s === 400,
    'a file that is not a backup is refused',
  );
  // a backup from a newer PANOPTICA, and one of another lab
  const variant = (name, sql) => {
    const f = join(tmp, name);
    writeFileSync(f, readFileSync(plain));
    const c = new DatabaseSync(f);
    c.exec(sql);
    c.close();
    return readFileSync(f);
  };
  await B.j(
    'POST',
    '/api/setup/restore/upload',
    variant('newer.db', "INSERT INTO migrations VALUES(9999,'core','later','x')"),
  );
  const newer = await B.j('POST', '/api/setup/restore', { upload: true });
  ok(newer.s === 409 && /newer PANOPTICA/.test(newer.j.error), 'a backup from a newer PANOPTICA is refused');
  await B.j(
    'POST',
    '/api/setup/restore/upload',
    variant('other.db', "UPDATE meta SET value='other-lab' WHERE key='lab_id'"),
  );
  const other = await B.j('POST', '/api/setup/restore', { upload: true });
  ok(other.s === 409 && /another lab/.test(other.j.error), 'a backup of another lab is refused');
  ok((await B.j('GET', '/api/lab/public')).j.setup === 'here', 'after refusals the install is still new');
  // over HTTP from another computer, with the setup code: the encrypted copy and the recovery file
  ok(
    (await B.j('POST', '/api/setup/restore/upload', readFileSync(join(mirror, enc)), { remote: true })).s === 403,
    'sending a file from another computer needs the setup code',
  );
  ok(
    (
      await B.j('POST', '/api/setup/restore/upload', readFileSync(join(mirror, enc)), {
        remote: true,
        code: 'ABCD-EFGH-JKMN-PQRS',
      })
    ).s === 200,
    'with the code it is taken',
  );
  const back = await B.j(
    'POST',
    '/api/setup/restore',
    { upload: true, name: enc, recovery: rf.j, code: 'ABCD-EFGH-JKMN-PQRS' },
    { remote: true },
  );
  ok(back.s === 200 && back.j.users === 1 && back.j.lab === 'RL', 'the lab is restored with the recovery file');
  ok((await B.j('GET', '/api/lab/public')).j.setup === null, 'it is set up: the sign-in screen shows');
  const login = await B.j('POST', '/api/login', { username: 'lisem', password: 'Perov-Ç4ke' });
  ok(login.s === 200, 'the admin signs in with the same account');
  ok(JSON.stringify((await B.j('GET', '/api/tags')).j).includes('Perovskite team'), 'the data came back');
  ok((await B.j('GET', '/api/licence')).j.licence?.id === 'L-RESTORE-1', 'and the licence');
  ok(
    readFileSync(join(B.cfg, 'backup.key'), 'utf8').trim() === rf.j.key,
    'this computer now uses the lab’s backup key: the same recovery file opens its copies',
  );
  ok(
    !(await B.j('GET', '/api/me')).j.recovery,
    'restored with the key: the admin is not asked for a new recovery file',
  );
  ok(
    JSON.stringify((await B.j('GET', '/api/audit')).j).includes('Restored this lab from a backup'),
    'the restore is in the activity log',
  );
  ok((await B.j('GET', '/api/audit/verify')).j.ok === true, 'the activity log’s chain still checks');
  ok((await B.j('POST', '/api/setup/restore', { upload: true })).s === 409, 'no restore once the lab is set up');
  B.s.kill();

  // lab C: restored from the plain backup file, without a key: a new recovery file is asked for
  const C = await start('labC');
  await C.j('POST', '/api/setup/restore/upload', readFileSync(plain));
  const c = await C.j('POST', '/api/setup/restore', { upload: true, name: made.j.name });
  ok(c.s === 200 && c.j.users === 1, 'a backup that is not encrypted needs no key');
  await C.j('POST', '/api/login', { username: 'lisem', password: 'Perov-Ç4ke' });
  ok(
    (await C.j('GET', '/api/me')).j.recovery === true,
    'this computer has another key: the admin downloads a new recovery file',
  );
  ok((await C.j('POST', '/api/backups/recovery/saved')).s === 409, 'the old download does not count');
  C.s.kill();
}

db.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
done(failed ? 1 : 0);
