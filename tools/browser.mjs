// Browser tests: the main flows clicked through in a real browser (Chromium), on a new install.
//   node --import tsx tools/browser.mjs            the server from source (apps/server/src) with the built web app (apps/web/dist)
//   node --import tsx tools/browser.mjs --built    the packaged server (out/panoptica, from tools/package.mjs)
// Flows: first setup (installed as PANOPTICA Setup does, with a licence), the licence in Admin settings, sign out and in, the side menu, equipment, a booking, a stack's run sheet, starting a batch and its run
// sheet, booking for the batch, search, a J–V import, the Overview, the trash, consumption, the builder's page; 0.52: the Node
// shown in Admin settings › Updates, and the Node a newer release brings (from a fake GitHub). On a failure it saves a screenshot and the page's errors in out/browser-failure.png and prints the server log.
import { chromium, devices, webkit } from 'playwright';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { unzipSync, zipSync } from 'fflate';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { txtFiles } from '../modules/devices/shared/src/ivfixtures.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const BUILT = process.argv.includes('--built'),
  // --core (0.43): the core alone, without Electronic Devices (the package made with --modules none, out/core/panoptica)
  CORE = process.argv.includes('--core');
const freePort = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
const PORT = await freePort(),
  base = `http://127.0.0.1:${PORT}`,
  tmp = mkdtempSync(join(tmpdir(), 'panoptica-browser-'));
const PW = 'Browser-test-1!';
// installed as PANOPTICA Setup does (0.49): config/install.json and the lab's licence, signed with a throwaway key
const testKey = generateKeyPairSync('ed25519'),
  licenceBody = JSON.stringify({
    v: 1,
    id: 'L-BROWSER-1',
    lab: 'Browser Laboratory of Thin Films',
    acronym: 'BLTF',
    labId: 'browser-lab',
    modules: CORE ? [] : ['devices'],
    tier: 1,
    users: 10,
    issued: '2026-11-14',
  });
mkdirSync(join(tmp, 'config'), { recursive: true });
// what the update script leaves when PANOPTICA did not start on a new Node and the old one went back (0.52)
mkdirSync(join(tmp, 'updates'), { recursive: true });
writeFileSync(join(tmp, 'updates/runtime-failed.txt'), 'to=99.0.0\r\nfrom=26.13.1\r\nreason=start\r\n');
writeFileSync(join(tmp, 'config/install.json'), JSON.stringify({ by: 'setup' }));
writeFileSync(
  join(tmp, 'config/licence.json'),
  JSON.stringify({
    body: licenceBody,
    sig: sign(null, Buffer.from(licenceBody), testKey.privateKey).toString('base64'),
  }),
);

// a fake GitHub with one newer release that carries another Node (0.52); nothing is downloaded from it here
const GH = await freePort(),
  otherNode = process.versions.node.replace(/^(\d+)\..*/, (_, m) => `${m}.99.0`);
// the package is a few bytes signed with the test key; the Node file is signed too, but its node.exe is not Node for Windows,
// so the app refuses it and the update goes on without it
const pkg = Buffer.from('a package for the browser test'),
  nodeZip = Buffer.from(zipSync({ 'node/node.exe': Buffer.from('MZ not Node') })),
  sha = (b) => createHash('sha256').update(b).digest('hex'),
  sig = (b) => sign(null, b, testKey.privateKey).toString('base64'),
  assetBody = [pkg, sha(pkg), sig(pkg), nodeZip, sha(nodeZip), sig(nodeZip)];
const gh = createHttpServer((q, r) => {
  const a = q.url.match(/\/releases\/assets\/(\d+)$/);
  if (a && assetBody[+a[1] - 1]) return r.writeHead(200).end(assetBody[+a[1] - 1]);
  if (q.url !== '/repos/lab/app/releases/latest') return r.writeHead(404).end('{}');
  r.writeHead(200, { 'content-type': 'application/json' }).end(
    JSON.stringify({
      tag_name: 'v99.0.0',
      name: 'PANOPTICA 99.0.0',
      body: 'What changed for the lab.',
      published_at: new Date().toISOString(),
      html_url: 'x',
      assets: [
        ['panoptica.zip', 2_400_000],
        ['panoptica.zip.sha256', 80],
        ['panoptica.zip.sig', 89],
        [`panoptica-node-${otherNode}-win-x64.zip`, 39_400_000],
        [`panoptica-node-${otherNode}-win-x64.zip.sha256`, 100],
        [`panoptica-node-${otherNode}-win-x64.zip.sig`, 89],
      ].map(([name, size], i) => ({ id: i + 1, name, size })),
    }),
  );
}).listen(GH, '127.0.0.1');

const srv = spawn(
  process.execPath,
  BUILT ? ['--no-warnings', 'dist/server.mjs'] : ['--import', 'tsx', 'src/index.ts'],
  {
    cwd: join(root, BUILT ? (CORE ? 'out/core/panoptica/apps/server' : 'out/panoptica/apps/server') : 'apps/server'),
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      DB_PATH: join(tmp, 'data.db'),
      BACKUP_DIR: join(tmp, 'backups'),
      CONFIG_DIR: join(tmp, 'config'),
      UPDATES_DIR: join(tmp, 'updates'),
      ADMIN_PASSWORD: '', // a new install: the first setup makes the admin
      PANOPTICA_TEST: '1',
      UPDATE_PUBLIC_KEY: testKey.publicKey.export({ type: 'spki', format: 'pem' }),
      UPDATE_API: `http://127.0.0.1:${GH}`,
      UPDATE_REPO: 'lab/app',
      // the Node part of updates, which applies to Setup installs on Windows (0.52)
      PANOPTICA_TEST_RUNTIME: '1',
      ...(CORE && !BUILT ? { PANOPTICA_MODULES: 'none' } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
let log = '';
srv.stdout.on('data', (d) => (log += d));
srv.stderr.on('data', (d) => (log += d));
for (let i = 0; ; i++) {
  try {
    if ((await fetch(base + '/api/version')).ok) break;
  } catch {
    /* not up yet */
  }
  if (i > 120) throw new Error('the server did not start:\n' + log);
  await new Promise((r) => setTimeout(r, 250));
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-GB', timezoneId: 'UTC' });
// the desktop flows keep the full app when they look at a phone width (0.55: the phone layout has its own flows below)
await ctx.addInitScript(() => {
  try {
    localStorage.setItem('psc-full-app', '1');
  } catch {
    /* a page without storage (about:blank) */
  }
});
const page = await ctx.newPage();
page.setDefaultTimeout(10_000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

let passed = 0;
const step = async (name, fn) => {
  process.stdout.write(`  ${name} … `);
  await fn();
  if (errors.length) throw new Error('errors in the page: ' + errors.join(' | '));
  passed++;
  console.log('ok');
};
/** Escape in a picker closes its list, not the dialog around it (0.54). */
const expectOpen = (dlg) => dlg.waitFor();
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const api = (method, path, body) =>
  page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p, {
        method: m,
        headers: b ? { 'content-type': 'application/json' } : {},
        body: b ? JSON.stringify(b) : undefined,
      });
      return { s: r.status, j: await r.json().catch(() => null) };
    },
    [method, '/api' + path, body],
  );
const nav = (label) => page.locator('nav.side').getByRole('button', { name: label, exact: true }).click();
/** Clicks the button, catching what would be printed: window.print is replaced, and the state of the page recorded then. */
const printOf = async (button) => {
  await page.evaluate(() => {
    window.__printed = null;
    window.print = () => {
      const portal = document.querySelector('.print-portal');
      window.__printed = {
        mode: document.body.classList.contains('print-mode'),
        title: portal?.querySelector('.sheet h2')?.textContent ?? '',
        text: portal?.textContent ?? '',
      };
    };
  });
  // clicked from the page: Playwright's own click can wait on a navigation the print button never makes (seen in CI), and a
  // click while the window is still opening can be lost, so click again if nothing was printed
  await button.waitFor();
  for (let i = 0; ; i++) {
    await button.evaluate((b) => b.click());
    const done = await page
      .waitForFunction(() => window.__printed !== null, null, { timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (done) break;
    if (i === 2) throw new Error('nothing was printed after three clicks');
  }
  // Safari's print() returns at once and lays the page out for printing afterwards: the sheet must still be there then
  await page.waitForTimeout(400);
  const after = await page.evaluate(
    () => document.body.classList.contains('print-mode') && !!document.querySelector('.print-portal .sheet'),
  );
  return { ...(await page.evaluate(() => window.__printed)), after };
};
/** "Later" on the "Complete your profile" window, when it shows. */
const later = async () => {
  const b = page.getByRole('button', { name: 'Later' });
  if (await b.isVisible().catch(() => false)) await b.click();
};

console.log(`Browser tests (${BUILT ? 'packaged server' : 'server from source'}${CORE ? ', the core alone' : ''})`);
try {
  let username = '';
  await step('first setup offers to restore the lab from a backup, and says what is wrong (0.53)', async () => {
    await page.goto(base);
    await page.getByRole('button', { name: 'Restore from a backup' }).click();
    await page.getByRole('heading', { name: 'Restore from a backup' }).waitFor();
    if (process.env.SHOTS) mkdirSync(join(root, 'out'), { recursive: true });
    const shot = async (name) => {
      if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', name), fullPage: true });
    };
    await shot('restore-file.png');
    // a file that is not a backup is said at once
    await page.locator('.setup-page input[type=file]').setInputFiles({
      name: 'notes.db',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('these are notes, not a PANOPTICA backup at all'),
    });
    await page.locator('.setup-page .err').getByText('This file is not a PANOPTICA backup.').waitFor();
    expect(
      await page.getByRole('button', { name: 'Restore the lab' }).isDisabled(),
      'Restore the lab is offered without a backup',
    );
    // a folder: the backups are listed by date; a folder that does not exist is said so
    await page.getByRole('tab', { name: 'A folder of backups' }).click();
    await page.getByLabel('Folder').fill(join(tmp, 'nowhere'));
    await page.getByRole('button', { name: 'List backups' }).click();
    await page
      .locator('.setup-page .err')
      .getByText(/the folder does not exist/)
      .waitFor();
    // an encrypted copy, made with a key of the test's: it asks for the key, and a wrong one is refused
    const share = join(tmp, 'share');
    mkdirSync(share, { recursive: true });
    const { createCipheriv, randomBytes } = await import('node:crypto');
    const iv = randomBytes(12),
      c = createCipheriv('aes-256-gcm', randomBytes(32), iv),
      body = Buffer.concat([c.update(Buffer.from('SQLite format 3\0 and more')), c.final()]);
    writeFileSync(
      join(share, 'data-20261116-213000-auto.db.enc'),
      Buffer.concat([Buffer.from('PLB1'), iv, body, c.getAuthTag()]),
    );
    await page.getByLabel('Folder').fill(share);
    await page.getByRole('button', { name: 'List backups' }).click();
    await page.locator('.restore-list').getByText('16/11/2026 21:30').waitFor();
    await page.locator('.restore-list').getByText(', encrypted').waitFor();
    await shot('restore-folder.png');
    if (process.env.SHOTS) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(600);
      await shot('restore-folder-390-dark.png');
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.emulateMedia({ colorScheme: 'light' });
    }
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('heading', { name: 'Backup key' }).waitFor();
    await page.getByRole('tab', { name: 'Type the key' }).click();
    await page.getByLabel('Backup key').fill('ab'.repeat(32));
    await shot('restore-key.png');
    await page.getByRole('button', { name: 'Restore the lab' }).click();
    await page
      .locator('.setup-page .err')
      .getByText(/The backup key does not open this backup/)
      .waitFor();
    expect(
      (await api('GET', '/lab/public')).j.setup === 'here',
      'the install is no longer new after a refused restore',
    );
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('heading', { name: 'Restore from a backup' }).waitFor();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('heading', { name: 'Set up PANOPTICA' }).waitFor();
  });

  await step('first setup makes the admin and the lab', async () => {
    await page.goto(base);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel(/First name/i).fill('Ada');
    await page.getByLabel(/Surname/i).fill('Lovelace');
    await page.locator('input[type=email]').fill('ada@example.edu');
    await page.locator('input[type=date]').fill('1990-12-10');
    await page.getByLabel('Department').fill('Physics');
    await page.locator('input[type=password]').nth(0).fill(PW);
    await page.locator('input[type=password]').nth(1).fill(PW);
    await page.getByRole('button', { name: 'Continue' }).click();
    // the lab's full name and acronym, shown by its acronym (0.49)
    await page.getByLabel('Full name', { exact: true }).fill('Test Laboratory of Thin Films');
    await page.getByLabel('Acronym', { exact: true }).fill('Test Lab');
    await page.locator('.setup-page').getByRole('tab', { name: 'Acronym' }).click();
    await page.locator('.setup-rail').getByText('Test Lab').waitFor();
    await page.getByLabel('Institution', { exact: true }).fill('Example University');
    await page.getByRole('button', { name: 'Continue' }).click();
    // the Network step (0.51): the lab's address, checked by the server before going on
    await page.getByRole('heading', { name: 'Network' }).waitFor();
    await page.getByLabel('The lab’s address').fill('HTTP://Panoptica-Browser.Example/');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('heading', { name: 'Sign-in screen' }).waitFor();
    for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Continue' }).click();
    await page.locator('.setup-foot .btn').click(); // finish
    // 0.53: the recovery file, downloaded and said to be kept elsewhere, before going on
    await page.getByRole('heading', { name: 'Save the recovery file' }).waitFor();
    if (process.env.SHOTS) {
      await page.screenshot({ path: join(root, 'out', 'recovery-file.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(root, 'out', 'recovery-file-390-dark.png') });
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.emulateMedia({ colorScheme: 'light' });
    }
    expect(await page.getByRole('checkbox').isDisabled(), 'the recovery file can be confirmed before it is downloaded');
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Download the recovery file' }).click(),
    ]);
    const rf = JSON.parse(readFileSync(await dl.path(), 'utf8'));
    expect(
      rf.type === 'PANOPTICA recovery file' && /^[0-9a-f]{64}$/.test(rf.key) && rf.labId === 'browser-lab',
      'the recovery file holds the key and the lab id',
    );
    expect(/^PANOPTICA-recovery-Test-Lab\.json$/.test(dl.suggestedFilename()), 'the recovery file’s name');
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.locator('.top .brand').getByText('Test Lab').waitFor();
    await later();
    username = (await api('GET', '/me')).j.username;
    expect(!!username, 'no account after the setup');
  });

  await step('Admin settings › Backups: the recovery file, and when it was downloaded (0.53)', async () => {
    await page.evaluate(() => (window.location.hash = '#/users'));
    await page.getByRole('tab', { name: 'Backups', exact: true }).click();
    await page.getByRole('heading', { name: 'Recovery file' }).waitFor();
    await page.getByText(/^Last downloaded /).waitFor();
    await page.getByText('Restore from a backup', { exact: true }).waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'backups-tab.png'), fullPage: true });
  });

  await step('Admin settings › Licence shows the licence’s lab, modules and people', async () => {
    await page.evaluate(() => (window.location.hash = '#/users'));
    await page.getByRole('tab', { name: 'Licence', exact: true }).click();
    const lic = page.locator('.lic');
    await lic.getByText('Browser Laboratory of Thin Films').waitFor();
    await lic.getByText('1 of 10').waitFor();
    await lic.getByText('Choose', { exact: false }).or(lic.getByText('Install a new licence…')).first().waitFor();
    await page.getByRole('tab', { name: 'Lab setup', exact: true }).click();
    expect(
      (await page.getByLabel('Acronym', { exact: true }).inputValue()) === 'Test Lab',
      'the lab’s own acronym is not in Lab setup',
    );
  });

  await step('Admin settings › Network shows the lab’s address; the sign-in footer is a toggle', async () => {
    const port = new URL(base).port;
    const url = `http://panoptica-browser.example${port && port !== '80' ? ':' + port : ''}`;
    await page.getByRole('tab', { name: 'Network', exact: true }).click();
    await page.locator('.net dd').getByText(url, { exact: true }).waitFor();
    expect((await api('GET', '/lab/public')).j.url === url, 'the lab’s address is not public');
    // nothing changed: Save stays off; a wrong address is named before saving
    const save = page.locator('.net-form').getByRole('button', { name: 'Save' });
    expect(await save.isDisabled(), 'Save is on with nothing changed');
    await page.getByLabel('The lab’s address').fill('lab server');
    await page
      .locator('.net-form .err')
      .getByText(/letters, digits/)
      .waitFor();
    await page.getByLabel('The lab’s address').fill('panoptica-browser.example');
    // the footer of the sign-in panel: Name / Logo / Both, shown once there is an institution logo
    await page.getByRole('tab', { name: 'Lab setup', exact: true }).click();
    await page
      .locator('.fld', { hasText: 'Institution logo' })
      .locator('input[type=file]')
      .setInputFiles({
        name: 'inst.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          'base64',
        ),
      });
    await page.getByRole('tab', { name: 'Both', exact: true }).click();
    // Lab setup saves section by section: the Save of the section that holds the footer
    await page
      .locator('section, form')
      .filter({ hasText: 'At the bottom of the sign-in panel' })
      .last()
      .getByRole('button', { name: 'Save', exact: true })
      .click();
    let foot = '';
    for (let i = 0; i < 40 && foot !== 'both'; i++, await page.waitForTimeout(250))
      foot = (await api('GET', '/lab/public')).j.foot;
    expect(foot === 'both', `the footer was saved as ${foot}, not Both`);
  });

  await step('Admin settings › Updates shows the Node it runs and the Node a newer release brings (0.52)', async () => {
    await page.getByRole('tab', { name: 'Updates', exact: true }).click();
    const upd = page.locator('.upd');
    await upd.getByText(`Node ${process.versions.node}`, { exact: true }).waitFor();
    await upd.getByRole('button', { name: 'Check now' }).click();
    await upd.getByText(`Node ${otherNode}`, { exact: true }).waitFor();
    await upd.getByText(`This update also brings Node ${otherNode}.`).waitFor();
    // the download counts the package and Node: 2.4 MB + 39.4 MB
    await upd.getByRole('button', { name: 'Download (39.9 MB)' }).waitFor();
    await upd
      .getByText('PANOPTICA did not start on Node 99.0.0, so the old Node was put back.', { exact: false })
      .waitFor();
    await upd.getByRole('button', { name: 'Download (39.9 MB)' }).click();
    await upd.getByText('Downloaded and checked').waitFor();
    await upd
      .getByText(`Node ${otherNode} was not accepted: its node.exe is not Node for Windows.`, { exact: false })
      .waitFor();
    if (process.env.SHOTS) {
      mkdirSync(join(root, 'out'), { recursive: true });
      const shot = async (name) => writeFileSync(join(root, 'out', name), await page.screenshot({ fullPage: false }));
      await shot('updates-1400.png');
      // after the theme's and the layout's transitions
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(600);
      await shot('updates-1400-dark.png');
      await page.emulateMedia({ colorScheme: 'light' });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(600);
      await shot('updates-390.png');
      await page.setViewportSize({ width: 1400, height: 900 });
    }
  });

  await step('sign out and sign in again', async () => {
    await page.getByRole('button', { name: 'Sign out' }).first().click();
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    await page.locator('.signin-address').getByText('panoptica-browser.example').waitFor();
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password').fill(PW);
    await page.keyboard.press('Enter');
    await page.locator('.top .brand').getByText('Test Lab').waitFor();
    await later();
  });

  await step(
    CORE
      ? 'the side menu has the core’s pages only'
      : 'the side menu has the core’s pages and Electronic Devices’ groups',
    async () => {
      const groups = await page.locator('nav.side .glabel').allTextContents();
      expect(
        groups.join(',') === (CORE ? 'Overview,Lab' : 'Overview,Fabrication,Measurements,Recipes,Designs,Lab'),
        'side menu groups: ' + groups.join(', '),
      );
      if (CORE) {
        const items = await page.locator('nav.side .navitem').allTextContents();
        expect(
          items.map((x) => x.trim()).join(',') ===
            'Lab,Students,My progress,Groups,Lab manager,Display mode,Calendar,Inventory,Equipment,Trash',
          'core menu: ' + items.join(', '),
        );
        return;
      }
      const fab = await page
        .locator('nav.side > div')
        .filter({ has: page.locator('.glabel', { hasText: 'Fabrication' }) })
        .locator('.navitem')
        .allTextContents();
      expect(fab.join(',') === 'Stacks,Batches,Calendar', 'Fabrication: ' + fab.join(', '));
    },
  );

  await step('the Calendar shows before the lab has equipment; nothing can be booked yet (0.55.1)', async () => {
    await nav('Calendar');
    await page.getByText(/No equipment yet, so nothing can be booked/).waitFor();
    expect(await page.getByRole('button', { name: 'New booking' }).isDisabled(), 'New booking with no equipment');
    for (const v of ['Day', 'Week', 'Month']) {
      await page.getByRole('tab', { name: v, exact: true }).click();
      await page
        .locator(v === 'Month' ? '.cal .month' : '.cal .tg-col')
        .first()
        .waitFor();
      if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', `calendar-no-equipment-${v}.png`) });
    }
    await page.getByRole('tab', { name: 'Week', exact: true }).click();
  });

  await step('equipment is added under Lab › Equipment', async () => {
    await nav('Equipment');
    await page.getByRole('button', { name: 'New equipment' }).click();
    const dlg = page.locator('.modal, .dialog').filter({ hasText: 'New equipment' }).last();
    await dlg.getByLabel('Name').fill('Spin coater A');
    // 0.55.3: the colour stays a circle, and the drawing is chosen from the name (click it to change it)
    const box = await dlg
      .getByRole('textbox', { name: 'Colour' })
      .or(dlg.locator('input[type=color]'))
      .first()
      .boundingBox();
    expect(box && Math.abs(box.width - box.height) < 2, `the colour is an oval (${box?.width} × ${box?.height})`);
    await dlg.getByRole('button', { name: 'Drawing of Spin coater A' }).click();
    await page.getByRole('listbox', { name: 'Drawing of Spin coater A' }).waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'equipment-new.png') });
    await page.keyboard.press('Escape');
    await page.getByRole('listbox', { name: 'Drawing of Spin coater A' }).waitFor({ state: 'detached' });
    if (!CORE) await dlg.getByRole('button', { name: 'Spin coating' }).click();
    await dlg.getByRole('button', { name: 'Add equipment' }).click();
    // the new equipment opens in its sheet, once it is saved: the "New equipment" window closes first (it also says "What it
    // can do", so waiting for that text alone could catch it still open while a slow server saves)
    await page.locator('.modal.eq-new').waitFor({ state: 'detached' });
    const sheet = page.locator('.modal-scrim').filter({ has: page.locator('.modal.eq-sheet') });
    await sheet.waitFor();
    expect(
      await sheet.evaluate((el) => [...el.querySelectorAll('input')].some((x) => x.value === 'Spin coater A')),
      'the sheet is not the new equipment’s',
    );
    // a window listens for Escape once it has been drawn and its effects have run: on a slow machine the first press can come
    // before that, so press again until it closes
    for (let i = 0; i < 10 && (await page.locator('.modal-scrim').count()); i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
    }
    await page.locator('.modal-scrim').waitFor({ state: 'detached' });
    await page.waitForTimeout(400);
    expect(!(await page.locator('.modal-scrim').count()), 'the equipment sheet opened again after closing');
    const eq = (await api('GET', '/equipment')).j;
    expect(
      (eq.equipment ?? eq).some((e) => e.name === 'Spin coater A'),
      'the equipment is not saved',
    );
  });

  await step('a booking outside a batch is saved and shown', async () => {
    await nav('Calendar');
    await page.getByRole('button', { name: 'New booking' }).click();
    const dlg = page.getByRole('dialog', { name: 'New booking' });
    await dlg.getByRole('radio', { name: /Spin coater A/ }).click();
    await dlg
      .getByPlaceholder(/For example/)
      .first()
      .fill('Browser test run');
    const day = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);
    await dlg.locator('input[type=date]').fill(day);
    await dlg.locator('input[type=time]').nth(0).fill('10:00');
    await dlg.locator('input[type=time]').nth(1).fill('11:00');
    await dlg.getByRole('button', { name: /^(Book|Save)/ }).click();
    await dlg.waitFor({ state: 'detached' });
    const bk = (await api('GET', `/calendar?from=${day}T00:00:00.000Z&to=${day}T23:59:59.000Z`)).j;
    expect(
      (bk.bookings ?? []).some((b) => b.purpose === 'Browser test run'),
      'the booking is not saved',
    );
  });

  let stackId = 0;
  if (!CORE)
    await step('a stack prints its run sheet, not the page', async () => {
      const r = await api('POST', '/presets', {
        segment: 'stk',
        name: 'Browser stack',
        visibility: 'shared',
        data: { arch: 'n-i-p', sl: [] },
      });
      expect(r.s === 200, 'stack not created: ' + JSON.stringify(r.j));
      stackId = r.j.id;
      await page.goto(`${base}/#/stk/${stackId}`);
      await later();
      const pr = await printOf(page.getByRole('button', { name: 'Print run sheet' }));
      expect(pr.mode && pr.after, 'the page, not the run sheet, would be printed');
      expect(pr.title.includes('Browser stack'), `the run sheet is not the stack's: "${pr.title}"`);
      // back in the app (a key press, a second after the print dialog), print mode ends
      await page.waitForTimeout(1100);
      await page.keyboard.press('Shift');
      await page.waitForFunction(
        () => !document.body.classList.contains('print-mode') && !document.querySelector('.print-portal'),
      );
    });

  if (!CORE)
    await step(
      'Export PNG of the 3D view is at least 1000 × 1000, with the legend and without it (0.51.1)',
      async () => {
        const layers = [
          ['Hole transport', 40],
          ['Perovskite', 500],
          ['Electron transport', 30],
          ['Top contact', 100],
        ].map(([n, th], i) => ({ id: 'x' + i, n, m: 'Manual', a: '', b: '', t: '', th }));
        const r = await api('POST', '/presets', {
          segment: 'stk',
          name: 'Browser stack in 3D',
          visibility: 'private',
          data: { arch: 'n-i-p', sl: layers },
        });
        expect(r.s === 200, 'stack not created: ' + JSON.stringify(r.j));
        await page.goto(`${base}/#/stk/${r.j.id}`);
        await later();
        await page.locator('.viewer canvas').waitFor();
        await page.locator('.lbl').first().waitFor();
        await page.waitForTimeout(1500); // the layers drop in and the camera settles
        const size = (b) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) });
        const exportPng = async (name) => {
          const [dl] = await Promise.all([
            page.waitForEvent('download'),
            page.getByRole('button', { name: 'Export PNG' }).click(),
          ]);
          const file = await dl.path(),
            png = (await import('node:fs')).readFileSync(file);
          expect(png.subarray(1, 4).toString() === 'PNG', 'the export is not a PNG');
          if (process.env.SHOTS) writeFileSync(join(root, 'out', name), png);
          return size(png);
        };
        // the stack page keeps the view's controls behind its cog
        const cog = page.getByRole('button', { name: 'View settings' });
        if (await cog.isVisible().catch(() => false)) await cog.click();
        const legend = page.locator('.viewer-bar input[type=checkbox]');
        for (const [name, on, lines] of [
          ['3d-tags.png', true, false],
          ['3d-lines.png', true, true],
          ['3d-no-legend.png', false, false],
        ]) {
          if ((await legend.isChecked()) !== on) await legend.click();
          if (on) await page.getByRole('button', { name: lines ? 'Lines' : 'Tags', exact: true }).click();
          await page.waitForTimeout(500);
          const s = await exportPng(name);
          expect(s.w >= 1000 && s.h >= 1000, `${name}: the export is ${s.w} × ${s.h} px`);
        }
        if (process.env.SHOTS) {
          // to look at (0.51.2): the ITO seen steeply from above, and the layers' order seen from below, exploded
          const view = page.locator('.viewer').first(),
            bb = await view.boundingBox(),
            cx = bb.x + bb.width / 2,
            cy = bb.y + bb.height / 2;
          await page.getByRole('button', { name: 'View settings' }).click(); // closed, so the stack fills the view
          await page.mouse.move(cx, cy);
          await page.mouse.wheel(0, -700);
          const drag = async (dx, dy) => {
            await page.mouse.move(cx, cy);
            await page.mouse.down();
            await page.mouse.move(cx + dx, cy + dy, { steps: 12 });
            await page.mouse.up();
            await page.waitForTimeout(1200);
          };
          for (const [name, dx, dy] of [
            ['view-steep.png', 0, 160],
            ['view-steep-turned.png', 220, 0],
            ['view-low.png', 0, -260],
            ['view-mid.png', 0, 90],
          ]) {
            await drag(dx, dy);
            await view.screenshot({ path: join(root, 'out', name) });
          }
          await page.getByRole('button', { name: 'View settings' }).click();
          await page.getByRole('button', { name: 'Flip: view from below' }).click();
          await page.getByRole('button', { name: 'View settings' }).click();
          await page.waitForTimeout(1500);
          await view.screenshot({ path: join(root, 'out', 'view-flipped.png') });
          await drag(0, 200);
          await view.screenshot({ path: join(root, 'out', 'view-flipped-steep.png') });
          await page.getByRole('button', { name: 'View settings' }).click();
          await page.getByRole('button', { name: 'Show top side' }).click();
        }
        // the legend switch is remembered in this browser: back as it was for the other flows
        if (!(await legend.isChecked())) await legend.click();
        await page.getByRole('button', { name: 'Tags', exact: true }).click();
      },
    );

  if (!CORE)
    await step('starting a batch asks only for its name and opens it', async () => {
      await page.getByRole('button', { name: 'Start batch' }).click();
      await page.getByLabel('Batch name').fill('Browser batch');
      await page.locator('.start-batch').getByRole('button', { name: 'Start batch' }).click();
      // the batch page, with its name as the title; no code anywhere (0.45). The dialog's field has the same name: it goes first
      await page.locator('.start-batch').waitFor({ state: 'detached' });
      await page.waitForURL(/#\/batches\/\d+/);
      await page.getByRole('textbox', { name: 'Batch name' }).waitFor({ timeout: 20000 });
      expect(
        (await page.getByRole('textbox', { name: 'Batch name' }).inputValue()) === 'Browser batch',
        'the batch page is not titled by its name',
      );
      expect(!/\bB-\d{6}-\d+\b/.test(await page.locator('body').innerText()), 'a batch code is shown');
      // what it will take from the inventory (0.45)
      await page.getByRole('heading', { name: 'From the inventory' }).waitFor();
    });

  if (!CORE)
    await step('the batch prints its run sheet, not the page', async () => {
      const pr = await printOf(page.getByRole('button', { name: 'Print run sheet' }));
      expect(pr.mode && pr.after, 'the page, not the run sheet, would be printed');
      expect(
        pr.text.includes('Browser batch') && !/B-\d{6}-\d+/.test(pr.text),
        'the run sheet does not name the batch',
      );
      await page.waitForTimeout(1100);
      await page.keyboard.press('Shift');
    });

  if (!CORE)
    await step('equipment is booked for the batch from the Calendar', async () => {
      await nav('Calendar');
      await page.getByRole('button', { name: 'New booking' }).click();
      const dlg = page.getByRole('dialog', { name: 'New booking' });
      await dlg.getByRole('radio', { name: /Spin coater A/ }).click();
      // the open batch is offered first, as "subject:id"
      // a picker since 0.54: a text box that shows the batch picked
      const sel = dlg.getByRole('combobox').first();
      expect((await sel.inputValue()).includes('Browser batch'), 'the batch is not offered');
      const day = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
      await dlg.locator('input[type=date]').fill(day);
      await dlg.locator('input[type=time]').nth(0).fill('14:00');
      await dlg.locator('input[type=time]').nth(1).fill('15:00');
      await dlg.getByRole('button', { name: /^(Book|Save)/ }).click();
      await dlg.waitFor({ state: 'detached' });
      const bk = (await api('GET', `/calendar?from=${day}T00:00:00.000Z&to=${day}T23:59:59.000Z`)).j.bookings;
      expect(
        bk.some((b) => b.subject === 'batch' && b.subject_name === 'Browser batch'),
        'the booking is not for the batch',
      );
    });

  if (!CORE)
    await step('search finds the batch and opens it', async () => {
      await nav('Stacks');
      await page.keyboard.press('Control+k');
      await page.getByPlaceholder('Search, or go to a page…').fill('Browser batch');
      const hit = page.locator('.palette .pitem').filter({ hasText: 'Batch' }).filter({ hasText: 'Browser batch' });
      await hit.first().click();
      await page.getByRole('textbox', { name: 'Batch name' }).waitFor();
      expect(/#\/batches\/\d+$/.test(page.url()), 'the address is not the batch’s: ' + page.url());
    });

  if (!CORE)
    await step(
      'a recipe in use says so in a popup before editing or the trash; Save comes back when editing goes on (0.61.1)',
      async () => {
        const rec = (
          await api('POST', '/presets', {
            segment: 's1',
            name: 'Solution in use',
            visibility: 'shared',
            data: {},
          })
        ).j.id;
        const used = (
          await api('POST', '/presets', {
            segment: 'stk',
            name: 'Stack that uses it',
            visibility: 'shared',
            data: { arch: 'p-i-n', sl: [{ id: 'u1', n: 'Perovskite', m: 'Spin', a: String(rec), b: '', t: '' }] },
          })
        ).j.id;
        await page.goto(`${base}/#/s1/${rec}`);
        await later();
        // the trash: what uses it, as links, and nothing removed
        await page.getByRole('button', { name: 'Move to trash' }).click();
        let dlg = page.getByRole('dialog', { name: '“Solution in use” is in use' });
        await dlg.getByText('Remove this solution from these first, then move it to the trash.').waitFor();
        expect(
          (await dlg.getByRole('link', { name: 'Stack that uses it' }).getAttribute('href')) === `#/stk/${used}`,
          'the stack is not a link to it',
        );
        if (process.env.SHOTS) {
          await page.waitForTimeout(300); // the popup fades in
          await page.screenshot({ path: join(root, 'out', 'in-use-trash.png') });
        }
        await page.keyboard.press('Escape'); // closes the popup only
        await dlg.waitFor({ state: 'detached' });
        await page.getByRole('button', { name: 'Edit', exact: true }).waitFor();
        expect((await api('GET', '/presets/' + rec)).s === 200, 'the recipe went to the trash');
        // editing: the popup first, then the editor with no line of text about versions
        await page.getByRole('button', { name: 'Edit', exact: true }).click();
        dlg = page.getByRole('dialog', { name: '“Solution in use” is in use' });
        await dlg.getByText('Editing it makes a new version. These keep using the current one.').waitFor();
        if (process.env.SHOTS) {
          await page.waitForTimeout(300); // the popup fades in
          await page.screenshot({ path: join(root, 'out', 'in-use-edit.png') });
        }
        await dlg.getByRole('button', { name: 'Edit a new version' }).click();
        const save = page.getByRole('button', { name: 'Save as new version' });
        await save.waitFor();
        expect(!(await page.getByText('saving creates a new version').count()), 'the old line of text is still there');
        // a change, a click away, then editing again: Save is back without "Keep editing"
        await page.getByRole('button', { name: 'MA', exact: true }).click();
        await page.keyboard.press('Escape');
        await page.getByText('Discard unsaved changes?').waitFor();
        await page.getByRole('button', { name: 'Cs', exact: true }).click();
        await save.waitFor();
        expect(!(await page.getByText('Discard unsaved changes?').count()), 'the question stays after editing again');
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
        await page.getByRole('button', { name: 'Discard', exact: true }).click();
        await page.getByRole('button', { name: 'Edit', exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await api('DELETE', '/presets/' + used);
        await api('DELETE', '/presets/' + rec);
      },
    );

  if (!CORE)
    await step('J–V files are imported and their parameters shown', async () => {
      await nav('J–V curves');
      await page.getByRole('button', { name: 'Import measurements' }).first().click();
      await page.locator('input[type=file][multiple]').setInputFiles(
        txtFiles().map((f) => ({
          name: f.name.split('/').pop(),
          mimeType: 'text/plain',
          buffer: Buffer.from(f.text),
        })),
      );
      // 0.61.1: Name and save asks the name in a box above the button, as a recipe's
      await page.getByRole('button', { name: 'Name and save' }).click();
      const nm = page.getByLabel('Name this measurement');
      expect((await nm.inputValue()).length > 0, 'the name box is empty');
      await nm.fill('Browser J–V');
      if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'iv-name-and-save.png') });
      await page.locator('.name-pop').getByRole('button', { name: 'Save' }).click();
      await page.getByRole('button', { name: 'Name and save' }).waitFor({ state: 'detached' });
      const sets = (await api('GET', '/iv')).j;
      const list = sets.sets ?? sets;
      expect(list.length === 1, 'the measurement is not saved');
      expect(list[0].name === 'Browser J–V', 'the name typed is not the measurement’s: ' + list[0].name);
      const one = (await api('GET', `/iv/${list[0].id}`)).j;
      expect((one.curves ?? []).length === 4, `expected 4 curves, got ${(one.curves ?? []).length}`);
      await page.getByText(/PCE/).first().waitFor();
    });

  if (!CORE)
    await step(
      'Lifetime: figures in the J–V figure’s style; the pixels to plot are picked and remembered (0.55.2)',
      async () => {
        // three pixels read four times, both directions; pixel 2 starts best and fades fastest
        const curveOf = (jsc, px, dir, k) => {
          const V = [];
          for (let v = 0; v <= 1.15 + 1e-9; v += 0.02) V.push(+v.toFixed(3));
          const J = V.map((v) => jsc - 1e-10 * (Math.exp(v / 0.04) - 1));
          return {
            file: `Life_1_${px}_${dir}_${k}`,
            sample: 'Life_cell',
            substrate: '1',
            scan: String(k + 1).padStart(4, '0'),
            pixel: String(px),
            dir,
            area: 0.1,
            pin: 100,
            V: dir === 'rev' ? [...V].reverse() : V,
            J: dir === 'rev' ? [...J].reverse() : J,
            t: k * 3600,
          };
        };
        const start = { 1: 21, 2: 23, 3: 20 },
          fade = { 1: 0.03, 2: 0.08, 3: 0.02 };
        const curves = [1, 2, 3].flatMap((px) =>
          [0, 1, 2, 3].flatMap((k) =>
            ['rev', 'fwd'].map((d) => curveOf(start[px] * (1 - fade[px] * k) - (d === 'fwd' ? 0.4 : 0), px, d, k)),
          ),
        );
        const r = await api('POST', '/iv', {
          name: 'Browser lifetime',
          date: '2026-11-10',
          system: 'csv',
          visibility: 'shared',
          kind: 'lifetime',
          life: {
            run: 'Browser_ageing',
            start: '2026-11-10T09:00:00',
            settings: {},
            times: [0, 3600, 7200, 10800],
            light: [],
            sensors: false,
          },
          curves,
        });
        expect(r.s === 200, 'the lifetime run was not imported');
        await page.evaluate((id) => (window.location.hash = '#/iv/' + id), r.j.id);
        const chips = page.getByRole('group', { name: 'Pixels to plot' }).getByRole('button');
        await chips.first().waitFor();
        expect((await chips.count()) === 3, 'one toggle per pixel');
        const on = async () =>
          (
            await chips.evaluateAll((bs) =>
              bs.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent),
            )
          ).join();
        expect((await on()) === 'P2', `it opens with the best pixel: ${await on()}`);
        const fig = page.locator('svg.jv-figure').first();
        expect((await fig.getAttribute('viewBox')) === '0 0 700 500', 'the time plot is 7 × 5 like the J–V figure');
        // the J–V figure's frame: ticks inward on top and right too
        const ticks = await fig.evaluate((s) => {
          const ls = [...s.querySelectorAll('line')].map((l) => [
            +l.getAttribute('x1'),
            +l.getAttribute('y1'),
            +l.getAttribute('y2'),
          ]);
          return {
            top: ls.filter(([, y1, y2]) => y1 === 48 && y2 === 55).length,
            right: ls.filter(([x]) => x === 678).length,
          };
        });
        expect(ticks.top > 2 && ticks.right > 2, `ticks on all four sides (${JSON.stringify(ticks)})`);
        expect((await fig.locator('path[stroke-dasharray]').count()) === 0, 'one direction: no dashed line');
        if (process.env.SHOTS) await fig.screenshot({ path: join(root, 'out', 'lifetime-one.png') });
        if (process.env.SHOTS) {
          await page.screenshot({ path: join(root, 'out', 'lifetime-page.png') });
          await page.setViewportSize({ width: 390, height: 844 });
          await page.waitForTimeout(400);
          await page.screenshot({ path: join(root, 'out', 'lifetime-page-390.png'), fullPage: true });
          await page.setViewportSize({ width: 1400, height: 900 });
        }
        await page.getByRole('button', { name: 'All', exact: true }).click();
        expect((await on()) === 'P1,P2,P3', 'All picks every pixel');
        await page.getByRole('tab', { name: 'Both', exact: true }).click();
        expect((await fig.locator('path[stroke-dasharray="8 5"]').count()) >= 3, 'forward dashed when both are shown');
        if (process.env.SHOTS) await fig.screenshot({ path: join(root, 'out', 'lifetime-all-both.png') });
        await page.getByRole('button', { name: 'None', exact: true }).click();
        await page.getByText('Pick a pixel above to plot it.').waitFor();
        await chips.nth(2).click();
        await page.reload();
        await chips.first().waitFor();
        expect((await on()) === 'P3', 'the choice is remembered for this run');
        const jv = page.locator('svg.jv-figure').nth(1);
        expect(
          (await jv.getByText('J (mA/cm²)').count()) === 1 &&
            (await jv.getByText('1.2', { exact: true }).count()) === 1,
          'the J–V curves over the run on the J–V figure’s axes',
        );
        if (process.env.SHOTS) await jv.screenshot({ path: join(root, 'out', 'lifetime-jv.png') });
        await api('DELETE', '/iv/' + r.j.id);
      },
    );

  let cmpId = 0;
  if (!CORE)
    await step('a comparison’s slide: box plots wider than tall, no table header over another (0.51.2)', async () => {
      const devs = (await api('GET', '/comparisons/devices')).j;
      expect(devs?.length > 0, 'no device to compare');
      const m = devs[0],
        member = { set: m.set, sample: m.sample, substrate: m.substrate };
      const r = await api('POST', '/comparisons', {
        name: 'Browser comparison',
        data: {
          groups: [
            { id: 'a', name: 'Reference', ref: true, members: [member] },
            { id: 'b', name: 'Without annealing', members: [member] },
            { id: 'c', name: 'With annealing', members: [member] },
          ],
        },
      });
      expect(r.s === 200, 'comparison not saved: ' + JSON.stringify(r.j));
      cmpId = r.j.id;
      await page.goto(`${base}/#/cmp/${r.j.id}`);
      await later();
      const slide = async (as) => {
        await page.getByRole('button', { name: 'Export', exact: true }).first().click();
        const row = page.locator('.ov-exp-row').filter({ hasText: 'Box plots, J–V and table' });
        const [dl] = await Promise.all([
          page.waitForEvent('download'),
          row.getByRole('menuitem', { name: as.toUpperCase() }).click(),
        ]);
        return (await import('node:fs')).readFileSync(await dl.path());
      };
      const svg = (await slide('svg')).toString('utf8');
      if (process.env.SHOTS) writeFileSync(join(root, 'out', 'comparison-slide.png'), await slide('png'));
      // laid out in a page of its own: the table's headers (grey) must not run into each other
      const p2 = await ctx.newPage();
      await p2.setContent(`<!doctype html><body style="margin:0">${svg}</body>`);
      const got = await p2.evaluate(() => {
        const root = document.querySelector('body > svg');
        const heads = [...root.querySelectorAll(':scope > g text')]
          .filter((t) => t.getAttribute('fill') === '#5f6570')
          .map((t) => ({ s: t.textContent, b: t.getBBox() }));
        const clash = [];
        for (let i = 0; i < heads.length; i++)
          for (let j = i + 1; j < heads.length; j++) {
            const a = heads[i].b,
              b = heads[j].b;
            if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height)
              clash.push(`${heads[i].s} / ${heads[j].s}`);
          }
        const box = root.querySelector(':scope > svg');
        return { clash, n: heads.length, w: +box.getAttribute('width'), h: +box.getAttribute('height') };
      });
      await p2.close();
      expect(got.n >= 4, `table headers not found (${got.n})`);
      expect(!got.clash.length, 'table headers overlap: ' + got.clash.join(', '));
      // six panels in three columns and two rows: the box plots' area at least 1.5 times as wide as tall
      expect(got.w / got.h >= 1.5, `the box plots are squashed: ${Math.round(got.w)} × ${Math.round(got.h)}`);
    });

  if (!CORE)
    await step(
      'a comparison’s tables: median or mean with ± SD, on the slide too; the table with groups as columns (0.52.1)',
      async () => {
        const { readFileSync } = await import('node:fs');
        const { unzipSync, strFromU8 } = await import('fflate');
        await page.goto(`${base}/#/cmp/${cmpId}`);
        await later();
        const card = page.locator('.cx-table');
        await card.getByText('Median ± SD of the counted pixels').waitFor();
        const exp = async (rowText, fmt) => {
          await page.getByRole('button', { name: 'Export', exact: true }).first().click();
          const row = page.locator('.ov-exp-row').filter({ hasText: rowText });
          const [dl] = await Promise.all([
            page.waitForEvent('download'),
            row.getByRole('menuitem', { name: fmt }).click(),
          ]);
          return readFileSync(await dl.path());
        };
        // the slide: ± SD after the values, and which statistic it is
        const slideSvg = (await exp('Box plots, J–V and table', 'SVG')).toString('utf8');
        expect(slideSvg.includes('± '), 'no ± SD on the slide');
        expect(slideSvg.includes('median ± SD'), 'the slide does not say which statistic');
        // the table turned on its side: a column per group (the reference first), a row per parameter
        const tSvg = (await exp('Groups as columns', 'SVG')).toString('utf8');
        const p2 = await ctx.newPage();
        await p2.setContent(`<!doctype html><body style="margin:0">${tSvg}</body>`);
        const got = await p2.evaluate(() => {
          const root = document.querySelector('body > svg');
          const texts = [...root.querySelectorAll(':scope > g > text, :scope > text')].map((t) => ({
            s: t.textContent,
            b: t.getBBox(),
          }));
          const clash = [];
          for (let i = 0; i < texts.length; i++)
            for (let j = i + 1; j < texts.length; j++) {
              const a = texts[i].b,
                b = texts[j].b;
              if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height)
                clash.push(`${texts[i].s} / ${texts[j].s}`);
            }
          const W = +root.getAttribute('width');
          const out = texts.filter((t) => t.b.x < 0 || t.b.x + t.b.width > W).map((t) => t.s);
          return { all: texts.map((t) => t.s), clash, out };
        });
        await p2.close();
        for (const s of ['Devices', 'Pixels', 'PCE', 'Voc', 'Rsh', 'PCE relative', 'to the reference'])
          expect(
            got.all.some((t) => t.startsWith(s)),
            `row ${s} missing in the table`,
          );
        const heads = got.all.filter((t) => /Reference|annealing/.test(t));
        expect(heads[0] === 'Reference (ref.)', 'the reference is not the first column: ' + heads.join(', '));
        expect(
          got.all.some((t) => t.includes('± ')),
          'no ± SD in the table',
        );
        expect(!got.clash.length, 'texts overlap in the table: ' + got.clash.join(', '));
        expect(!got.out.length, 'texts run out of the table: ' + got.out.join(', '));
        if (process.env.SHOTS)
          writeFileSync(join(root, 'out', 'comparison-table.png'), await exp('Groups as columns', 'PNG'));
        // the same table in Excel
        const x = unzipSync(new Uint8Array(await exp('Groups as columns', 'Excel')));
        const sheet = Object.entries(x)
          .filter(([n]) => n.startsWith('xl/'))
          .map(([, b]) => strFromU8(b))
          .join('');
        for (const s of ['Reference (ref.)', 'Without annealing', 'Devices', 'PCE relative to the reference', '± '])
          expect(sheet.includes(s), `${s} missing in the Excel table`);
        // Mean: the tables follow, and the choice is saved with the comparison
        await card.getByRole('tab', { name: 'Mean' }).click();
        await card.getByText('Mean ± SD of the counted pixels').waitFor();
        expect(
          (await exp('Box plots, J–V and table', 'SVG')).toString('utf8').includes('mean ± SD'),
          'the slide still says median',
        );
        expect(
          (await exp('Groups as columns', 'SVG')).toString('utf8').includes('Mean ± SD'),
          'the table still says median',
        );
        for (let i = 0; i < 20 && (await api('GET', '/comparisons/' + cmpId)).j?.data?.stat !== 'mean'; i++)
          await new Promise((r) => setTimeout(r, 150));
        expect(
          (await api('GET', '/comparisons/' + cmpId)).j?.data?.stat === 'mean',
          'Mean is not saved with the comparison',
        );
        if (process.env.SHOTS)
          await page.screenshot({ path: join(root, 'out', 'comparison-mean.png'), fullPage: true });
        // with values that fit their columns, the SD follows each value on the same line
        await page.locator('.cx-card').getByRole('button', { name: 'Rsh', exact: true }).click();
        const one = (await exp('Box plots, J–V and table', 'SVG')).toString('utf8');
        expect(/<tspan[^>]*>± /.test(one), 'the SD is not on the line of its value');
        if (process.env.SHOTS) {
          writeFileSync(
            join(root, 'out', 'comparison-slide-one-line.png'),
            await exp('Box plots, J–V and table', 'PNG'),
          );
          await page.emulateMedia({ colorScheme: 'dark' });
          await card.screenshot({ path: join(root, 'out', 'comparison-table-dark.png') });
          await page.emulateMedia({ colorScheme: 'light' });
          await page.setViewportSize({ width: 390, height: 844 });
          await card.scrollIntoViewIfNeeded();
          await card.screenshot({ path: join(root, 'out', 'comparison-table-390.png') });
          await page.setViewportSize({ width: 1400, height: 900 });
        }
        await page.locator('.cx-card').getByRole('button', { name: 'Rsh', exact: true }).click();
        await card.getByRole('tab', { name: 'Median' }).click();
      },
    );

  await step(
    CORE
      ? 'Overview: the Lab page’s equipment time; Students, Lab manager and Lab screen for an admin (0.60, 0.62)'
      : 'Overview: the Lab page’s numbers; My progress exports its slide with the box plot chosen (0.60)',
    async () => {
      const shot = async (name) => {
        if (!process.env.SHOTS) return;
        await page.screenshot({ path: join(root, 'out', name), fullPage: true });
      };
      await nav('Lab');
      await page.locator('.top h1').getByText('Lab overview', { exact: true }).waitFor();
      await page.locator('.ov-stat').filter({ hasText: 'Equipment time' }).waitFor();
      if (!CORE) {
        await page.locator('.ov-stat').filter({ hasText: 'Typical device' }).waitFor();
        await page.locator('.ov-best').waitFor();
      }
      expect(!(await page.locator('.ov-lede').count()), 'the Summary’s sentences are gone');
      await shot('overview-lab.png');
      await nav('My progress');
      await page.locator('.ov-person h2').waitFor();
      if (!CORE) {
        await page.locator('.ov-stat').filter({ hasText: 'Best device so far' }).waitFor();
        await page.getByRole('heading', { name: 'Lines of research' }).waitFor();
        await shot('overview-progress.png');
        // 0.61.2: two slides of the lines (checked with lines in the 0.61.2 step); here, before any line, both say so
        await page.getByRole('button', { name: 'Export for a presentation' }).click();
        const dlg = page.locator('.pe');
        await dlg.locator('.pe-preview svg').first().waitFor();
        expect((await dlg.locator('.pe-preview').count()) === 2, 'the export has not two slides');
        await dlg.locator('.pe-preview').nth(1).getByText('No batch in a line has a working device yet.').waitFor();
        await page.getByRole('button', { name: 'Close', exact: true }).click();
      } else await page.locator('.ov-more summary').filter({ hasText: 'Equipment time' }).waitFor();
      if (!CORE && process.env.SHOTS) {
        // the imported measurement is dated March: the month that holds it shows the best device with its J–V curve
        await nav('Lab');
        await page.locator('.ov').getByRole('tab', { name: 'Month' }).click();
        const march = page.locator('.cal-title').getByText('March 2026');
        for (let i = 0; i < 24 && !(await march.count()); i++)
          await page.getByRole('button', { name: 'Previous month' }).click();
        await page.locator('.ov-best-fig svg').first().waitFor();
        await shot('overview-lab-best.png');
        await page.emulateMedia({ colorScheme: 'dark' });
        await shot('overview-lab-best-dark.png');
        await page.setViewportSize({ width: 390, height: 844 });
        await shot('overview-lab-390.png');
        await page.evaluate(() => (location.hash = '#/progress'));
        await page.locator('.ov-person h2').waitFor();
        await shot('overview-progress-390-dark.png');
        await page.setViewportSize({ width: 1400, height: 900 });
        await shot('overview-progress-dark.png');
        await page.emulateMedia({ colorScheme: 'light' });
        await page.evaluate(() => localStorage.setItem('psc-ov-unit', 'week'));
      }
      // a student who names this admin as supervisor shows under Your students; the card opens their progress
      const me = (await api('GET', '/me')).j;
      await api('POST', '/access-requests', {
        firstNames: 'Grace',
        surnames: 'Hopper',
        surname: 'Hopper',
        email: 'grace@lab.example',
        birthDate: '2000-01-02',
        department: 'Physics',
        supervisor: me.name,
        photo: 'data:image/png;base64,iVBORw0KGgo=',
      });
      const rq = (await api('GET', '/access-requests')).j.find((r) => r.email === 'grace@lab.example');
      expect(
        rq && (await api('POST', `/access-requests/${rq.id}/accept`, {})).s === 200,
        'the student was not accepted',
      );
      await nav('Students');
      const yours = page.locator('.ov-sec').filter({ has: page.locator('.ov-h', { hasText: 'Your students' }) });
      await yours.locator('.ov-pcard').filter({ hasText: 'Grace Hopper' }).waitFor();
      await shot('overview-students.png');
      await yours.locator('.ov-pcard').filter({ hasText: 'Grace Hopper' }).click();
      await page.locator('.top h1').getByText('Progress', { exact: true }).waitFor();
      await page.locator('.ov-person h2').getByText('Grace Hopper').waitFor();
      await page.getByRole('button', { name: '‹ Students' }).click();
      await yours.waitFor();
      // Lab manager (0.62, was Equipment use): consumption at a glance, and each equipment's days as a strip
      await nav('Lab manager');
      await page.getByRole('heading', { name: 'Consumption, last 90 days' }).waitFor();
      await page.getByRole('heading', { name: 'Equipment use' }).waitFor();
      const spin = page.locator('.eq-use-row').filter({ hasText: 'Spin coater A' });
      await spin.waitFor();
      expect((await spin.locator('.eq-day').count()) === 7, 'a week’s strip is not seven days');
      await page.waitForTimeout(600); // the page fades in
      await shot('lab-manager.png');
      if (process.env.SHOTS) {
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.waitForTimeout(300);
        await shot('lab-manager-dark.png');
        await page.emulateMedia({ colorScheme: 'light' });
        const vp = page.viewportSize();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(300);
        await shot('lab-manager-390.png');
        await page.setViewportSize(vp);
      }
      // an address made before 0.62 still opens it
      await page.evaluate(() => (location.hash = '#/equse'));
      await page.reload();
      await page.getByRole('heading', { name: 'Equipment use' }).waitFor();
      // Display mode: the screen as on the TV, in this window, and back (0.60.1)
      await nav('Display mode');
      await page.locator('.ls-time').waitFor();
      await page.getByRole('button', { name: 'Back to PANOPTICA' }).click();
      await page.locator('nav.side').waitFor();
    },
  );

  if (!CORE)
    await step(
      'lines of research on My progress and the Lab page; the owner names a line, picks its colour and the branch that continues it (0.61)',
      async () => {
        const shot = async (name) => {
          if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', name), fullPage: true });
        };
        const stk = async (name, parent_id) =>
          (
            await api('POST', '/presets', {
              segment: 'stk',
              name,
              visibility: 'shared',
              data: { arch: 'p-i-n', sl: [{ n: 'Perovskite', m: 'Manual', a: '', b: '', t: name }] },
              ...(parent_id ? { parent_id } : {}),
            })
          ).j.id;
        const A = await stk('Line A'),
          A2 = await stk('Line A v2', A),
          B = await stk('Line A branch', A);
        const V = Array.from({ length: 116 }, (_, i) => +(i * 0.01).toFixed(2));
        const batch = async (name, source, date, k) => {
          const b = (
            await api('POST', '/batches', { name, visibility: 'shared', source, stack: { arch: 'p-i-n', sl: [] } })
          ).j;
          const sample = 'Line_' + b.id;
          await api('POST', '/iv', {
            name: name + ' J–V',
            date,
            system: 'csv',
            visibility: 'shared',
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
            links: { [sample]: { kind: 'batch', id: b.id } },
          });
          return b.id;
        };
        await batch('Line batch 1', A, '2026-04-02', 0.9);
        await batch('Line batch 2', A2, '2026-04-20', 1.0);
        await batch('Line branch batch', B, '2026-04-25', 1.05);
        // My progress: each line in the key, a dot per batch, what a batch changed on hover
        await nav('My progress');
        const keys = page.locator('.lines-keys');
        await keys.getByText('Line A', { exact: true }).waitFor();
        await keys.getByText('Line A branch', { exact: true }).waitFor();
        const dots = page.locator('.lines-viz .line-dot');
        expect((await dots.count()) >= 3, 'the batches have no dots');
        await page.locator('.lines-viz').scrollIntoViewIfNeeded();
        let tip = false;
        for (let i = 0; i < (await dots.count()) && !tip; i++) {
          const bx = await dots.nth(i).boundingBox();
          await page.mouse.move(bx.x + bx.width / 2, bx.y + bx.height / 2);
          tip = await page
            .locator('.line-tip')
            .filter({ hasText: 'Line batch 2' })
            .waitFor({ timeout: 800 })
            .then(() => true)
            .catch(() => false);
        }
        expect(tip, 'hovering the second batch shows nothing');
        await page
          .locator('.line-tip')
          .getByText(/Against Line A:|Same recipes as Line A/)
          .waitFor();
        await shot('lines-progress.png');
        await page.mouse.move(5, 5);
        // the owner names the line and picks its colour from its name in the key
        await keys.getByRole('button', { name: 'Line A', exact: true }).click();
        const dlg = page.getByRole('dialog', { name: 'Line of research' });
        await dlg.getByLabel('Name').fill('Main line');
        await dlg.getByLabel('Colour').fill('#112233');
        await dlg.getByRole('button', { name: 'Save' }).click();
        await keys.getByText('Main line', { exact: true }).waitFor();
        const bar = await keys
          .locator('.line-key', { hasText: 'Main line' })
          .evaluate((n) => getComputedStyle(n).borderBottomColor);
        expect(bar === 'rgb(17, 34, 51)', `the line's colour is ${bar}`);
        // the Lab page: each person picks the lines it shows, and the pick is kept
        await nav('Lab');
        const pick = page.locator('.lines-pick');
        await pick.locator('.chip', { hasText: 'Main line' }).waitFor();
        const branch = pick.locator('.chip', { hasText: 'Line A branch' });
        const was = await branch.getAttribute('aria-pressed');
        await branch.click();
        const shown = async () => (await api('GET', '/lines')).j.shown ?? [];
        for (let i = 0; i < 20 && (await shown()).includes(B) === (was === 'true'); i++) await page.waitForTimeout(100);
        expect((await shown()).includes(B) !== (was === 'true'), 'the pick was not kept');
        await shot('lines-lab.png');
        // the branch: the owner of the stack where it branches chooses which continues the line
        await page.evaluate((id) => (location.hash = '#/stk/' + id), A);
        await page.getByRole('tab', { name: 'History' }).click();
        await page.locator('.tree-line').getByText('Starts the line “Line A branch”').waitFor();
        await page.getByRole('button', { name: 'Continue the line here' }).click();
        await page.locator('.tree-line').getByText('Continues the line “Main line”').waitFor();
        await page.locator('.tree-line').getByText('Starts the line “Line A v2”').waitFor();
        await shot('lines-history.png');
        // Lab manager (0.62): where the lines split, what changed and each side's devices
        await page.keyboard.press('Escape');
        await nav('Lab manager');
        const split = page.locator('.split').filter({ has: page.locator('.line-key', { hasText: 'Line A v2' }) });
        await split.waitFor();
        await split.locator('.split-diff').getByText('by hand: Line A v2').waitFor();
        expect((await split.locator('.spread-row:not(.spread-axis)').count()) === 2, 'a split has no two spread bars');
        await page.waitForTimeout(600); // the page fades in
        await shot('lab-manager-splits.png');
        await page.evaluate((id) => (location.hash = '#/stk/' + id), A);
        const L = (await api('GET', '/lines')).j;
        expect(
          L.points.find((p) => p.name === 'Line branch batch')?.line === A &&
            L.points.find((p) => p.name === 'Line batch 2')?.line === A2,
          'the branch chosen does not continue the line',
        );
        await page.keyboard.press('Escape');
      },
    );

  if (!CORE)
    await step(
      'whose things a list shows; a pixel left out by right-click; the two slides of the lines and their PowerPoint; the lines as the lab screen’s fourth screen (0.61.2)',
      async () => {
        const shot = async (name, full = true) => {
          if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', name), fullPage: full });
        };
        // another person who makes things: Grace (accepted in the Overview step) chooses her password and saves a shared stack
        const grace = (await api('GET', '/users')).j.find((u) => u.email === 'grace@lab.example');
        expect(!!grace, 'Grace is not an account');
        const gc = await browser.newContext();
        const set = await gc.request.post(base + '/api/login/set', {
          data: { username: grace.username, birthDate: '2000-01-02', password: 'Grace-Hopper-1952!' },
        });
        expect(set.ok(), 'Grace could not choose her password: ' + (await set.text()));
        const gs = await gc.request.post(base + '/api/presets', {
          data: { segment: 'stk', name: 'Grace stack', visibility: 'shared', data: { arch: 'p-i-n', sl: [] } },
        });
        expect(gs.ok(), 'Grace’s stack was not saved');
        await gc.close();
        // Stacks: the person filter, Everyone at first; only You hides Grace's; kept after a reload; Everyone again
        await page.evaluate(() => localStorage.removeItem('psc-people-preset-stk'));
        await nav('Stacks');
        const people = page.locator('.people-btn');
        await people.getByText('Everyone').waitFor();
        await page.locator('.pcard-name', { hasText: 'Grace stack' }).waitFor();
        await page.locator('.pcard', { hasText: 'Grace stack' }).getByText(grace.name).waitFor();
        await people.click();
        const menu = page.locator('.people-menu');
        expect(
          (await menu.locator('.chip').first().innerText()).startsWith('You'),
          'the signed-in person is not first in the menu',
        );
        await menu.locator('.chip', { hasText: 'You' }).click();
        await page.locator('.pcard-name', { hasText: 'Grace stack' }).waitFor({ state: 'detached' });
        await people.getByText('You').waitFor();
        await shot('people-filter.png', false);
        await page.keyboard.press('Escape');
        await page.reload();
        await page.locator('.people-btn').getByText('You').waitFor();
        expect(!(await page.locator('.pcard-name', { hasText: 'Grace stack' }).count()), 'the choice was not kept');
        await page.locator('.people-btn').click();
        await page.locator('.people-menu').getByRole('button', { name: 'Everyone' }).click();
        await page.locator('.pcard-name', { hasText: 'Grace stack' }).waitFor();
        await page.keyboard.press('Escape');
        // J–V: right-click a pixel of the drawing leaves it out, again brings it back
        const sets = (await api('GET', '/iv')).j;
        const lineSet = (sets.sets ?? sets).find((x) => x.name === 'Line batch 1 J–V');
        await page.evaluate((id) => (location.hash = '#/iv/' + id), lineSet.id);
        const px = page.locator('g.px').first();
        await px.waitFor();
        await px.click({ button: 'right' });
        await page.locator('g.px.out').first().waitFor();
        expect(
          (await api('GET', '/iv/' + lineSet.id)).j.curves.every((c) => c.use === false),
          'the pixel’s curves are not left out',
        );
        await shot('pixel-left-out.png', false);
        await page.locator('g.px').first().click({ button: 'right' });
        await page.locator('g.px.out').waitFor({ state: 'detached' });
        expect(
          (await api('GET', '/iv/' + lineSet.id)).j.curves.every((c) => c.use === null),
          'the pixel did not come back',
        );
        // My progress › Export for a presentation: slide 1 with the lines and their best curves, slide 2 compared
        await page.evaluate(() => {
          for (const k of ['psc-slides-jv', 'psc-slides-batches', 'psc-slides-avg', 'psc-slides-box'])
            localStorage.removeItem(k);
        });
        await nav('My progress');
        await page.getByRole('button', { name: 'Export for a presentation' }).click();
        const dlg = page.locator('.pe');
        const s1 = dlg.locator('.pe-preview').nth(0),
          s2 = dlg.locator('.pe-preview').nth(1);
        await s1.locator('svg.jv-figure').first().waitFor();
        expect((await s1.locator('svg.jv-figure').count()) === 1, 'One plot draws more than one J–V figure');
        await dlg.getByRole('tab', { name: 'Separate plots' }).click();
        await s1.locator('svg.jv-figure').nth(1).waitFor();
        const lineCount = (await api('GET', '/dashboard/person/' + (await api('GET', '/me')).j.id)).j.m.devices.lines
          .length;
        expect(
          (await s1.locator('svg.jv-figure').count()) === Math.min(6, lineCount),
          'Separate plots does not draw one J–V figure per line',
        );
        await s2.getByText('Line batch 1', { exact: true }).waitFor();
        await s2.getByText(/^Median ± SD of the counted pixels/).waitFor();
        await shot('slides-lines.png');
        await dlg.getByRole('tab', { name: 'Latest batch' }).click();
        await s2.getByText('Line batch 1', { exact: true }).waitFor({ state: 'detached' });
        await dlg.getByRole('tab', { name: 'Mean' }).click();
        await s2.getByText(/^Mean ± SD of the counted pixels/).waitFor();
        await shot('slides-lines-latest.png');
        if (process.env.SHOTS) {
          await s1.screenshot({ path: join(root, 'out', 'slide-1.png') });
          await s2.screenshot({ path: join(root, 'out', 'slide-2.png') });
          await page.setViewportSize({ width: 390, height: 844 });
          await page.waitForTimeout(200);
          await shot('slides-390.png', false);
          await page.emulateMedia({ colorScheme: 'dark' });
          await shot('slides-390-dark.png', false);
          await page.emulateMedia({ colorScheme: 'light' });
          await page.setViewportSize({ width: 1400, height: 900 });
        }
        // PowerPoint: two slides, each figure a picture, the title a text box
        const [dl] = await Promise.all([
          page.waitForEvent('download'),
          dlg.getByRole('button', { name: 'PowerPoint' }).click(),
        ]);
        expect(dl.suggestedFilename().endsWith('.pptx'), 'the PowerPoint file is not a .pptx');
        const zip = unzipSync(new Uint8Array(readFileSync(await dl.path())));
        const slide1 = new TextDecoder().decode(zip['ppt/slides/slide1.xml'] ?? new Uint8Array());
        expect(
          !!zip['ppt/slides/slide2.xml'] && !!zip['ppt/presentation.xml'],
          'the PowerPoint file has no two slides',
        );
        expect(
          Object.keys(zip).filter((k) => k.startsWith('ppt/media/')).length >= 5 &&
            (slide1.match(/<p:pic>/g) ?? []).length >= 3 &&
            slide1.includes('<a:t>') &&
            slide1.includes('txBox="1"'),
          'the slides’ parts are not pictures with the title as text',
        );
        if (process.env.SHOTS)
          writeFileSync(join(root, 'out', 'lines-of-research.pptx'), readFileSync(await dl.path()));
        await page.getByRole('button', { name: 'Close', exact: true }).click();
        // Display mode: the fourth screen is turned on and shows the line picked
        await page.evaluate(() => (window.location.hash = '#/users'));
        await page.getByRole('tab', { name: 'Display mode', exact: true }).click();
        const fourth = page.locator('.chips[aria-label="Screens to show"] .chip', { hasText: 'Lines of research' });
        await fourth.click();
        await page.locator('.screen-lines').waitFor();
        const offered = page.locator('.screen-lines .chip');
        await offered.first().waitFor();
        await page.locator('.screen-lines').scrollIntoViewIfNeeded();
        await page.waitForTimeout(250);
        await shot('screen-lines-settings.png', false);
        const was = (await api('GET', '/screen/settings')).j.pages;
        expect(was.includes(4), 'the fourth screen was not saved');
        await api('PUT', '/screen/settings', { pages: [4] });
        await nav('Display mode');
        await page.locator('.ls-p4').waitFor();
        await page.locator('.ls-lines svg').waitFor();
        await page.locator('.ls-lbest-list li').first().waitFor();
        if (process.env.SHOTS) {
          await page.setViewportSize({ width: 1920, height: 1080 });
          await page.waitForTimeout(300);
          await shot('screen-4.png', false);
          await page.emulateMedia({ colorScheme: 'dark' });
          await shot('screen-4-dark.png', false);
          await page.emulateMedia({ colorScheme: 'light' });
          await page.setViewportSize({ width: 1400, height: 900 });
        }
        await page.mouse.move(40, 40); // the button shows while the pointer moves
        await page.getByRole('button', { name: 'Back to PANOPTICA' }).click();
        await api('PUT', '/screen/settings', { pages: was.filter((x) => x !== 4) });
      },
    );

  if (!CORE)
    await step('the trash names what each item is, and restores it', async () => {
      expect((await api('DELETE', '/presets/' + stackId)).s === 200, 'the stack was not deleted');
      await page.locator('nav.side').getByRole('button', { name: /Trash/ }).click();
      const row = page.locator('tr').filter({ hasText: 'Browser stack' });
      await row.getByText('Stack', { exact: true }).waitFor();
      await row.getByRole('button', { name: 'Restore' }).click();
      await row.waitFor({ state: 'detached' });
      expect((await api('GET', '/presets/' + stackId)).s === 200, 'the stack is not back');
    });

  await step('a container makes its substance; an export is reviewed before it is imported', async () => {
    await nav('Inventory');
    await page.getByRole('tab', { name: 'Containers', exact: true }).click();
    await page.getByRole('button', { name: 'Add container' }).click();
    const dlg = page.getByRole('dialog', { name: 'Add container' });
    // the substance picker (0.54): a name that is not in the lab yet is used as typed
    const box = dlg.getByRole('combobox', { name: 'Substance' });
    await box.fill('Browser salt');
    await page.getByRole('option', { name: /Use “Browser salt”/ }).waitFor();
    await box.press('Enter');
    await dlg.getByText('A new substance', { exact: false }).waitFor();
    await dlg.getByLabel('Supplier').fill('Acme');
    await dlg.getByLabel('CAS number').fill('7681-82-5');
    await dlg.getByRole('button', { name: 'Add container' }).click();
    await dlg.waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: 'Substances', exact: true }).click();
    await page.locator('tr').filter({ hasText: 'Browser salt' }).filter({ hasText: '7681-82-5' }).waitFor();
    // a made-up export in OpenEnventory's layout: a title line, "left / size" amounts, places as "compartment X"
    const csv = [
      'name,empirical formula,CAS number,purity/concentration,MW,amount,Lot no.,storage,supplier,comment on chemical',
      'Results from own database',
      '"Browser salt; sodium iodide (German: Natriumiodid)",INa,7681-82-5,99.5 %,149.89,"20 g / 50 g",BX-1,compartment Shelf 9,Beta,',
      '"Browser solvent",C2H6O,64-17-5,,,"0.5 l / 1 l",BX-2,compartment Shelf 9,Gamma,controlled by the Federal Police',
    ].join('\n');
    await page.getByRole('tab', { name: 'Containers', exact: true }).click();
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page
      .locator('section.import input[type=file]')
      .setInputFiles({ name: 'export.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await page.getByText(/2 containers of 2 substances; 1 line/).waitFor();
    await page
      .locator('.import-subs tr')
      .filter({ hasText: '7681-82-5' })
      .getByText(/Yes, as Browser salt/)
      .waitFor();
    await page.getByLabel('Storage place for Shelf 9').fill('Browser cabinet');
    await page
      .locator('section.import')
      .getByRole('button', { name: /^Import/ })
      .click();
    await page.locator('section.import').waitFor({ state: 'detached' });
    const subs = (await api('GET', '/chemicals')).j;
    const salt = subs.find((x) => x.name === 'Browser salt'),
      solv = subs.find((x) => x.name === 'Browser solvent');
    expect(salt?.bottles.length === 2 && salt.M === 149.89, 'the imported container did not join its substance');
    expect(
      solv?.pf && solv.bottle?.place === 'Browser cabinet',
      'the new substance, its control or its place is wrong',
    );
  });

  if (!CORE)
    await step(
      'Groups: a group made and someone invited, who accepts; the lines it follows on its page and its slides; the trash (0.63)',
      async () => {
        const shot = async (name, full = true, pg = page) => {
          if (process.env.SHOTS) await pg.screenshot({ path: join(root, 'out', name), fullPage: full });
        };
        await nav('Groups');
        await page.getByRole('button', { name: 'New group' }).click();
        const dlg = page.getByRole('dialog', { name: 'New group' });
        await dlg.getByLabel('Name').fill('Thin films');
        await dlg.getByLabel('Description').fill('Evaporated perovskite layers');
        await dlg.getByRole('tab', { name: 'Public' }).click();
        await dlg.getByLabel('Search people').fill('grace');
        await dlg.locator('.chip', { hasText: 'Grace' }).click();
        await shot('group-new.png', false);
        await dlg.getByRole('button', { name: 'Create group' }).click();
        await page.locator('.group-head h2', { hasText: 'Thin films' }).waitFor();
        await page.locator('.group-members li.invited', { hasText: 'Grace' }).getByText('Invited by').waitFor();
        // Grace accepts from Overview › Groups
        const grace = (await api('GET', '/users')).j.find((u) => u.email === 'grace@lab.example');
        const gc = await browser.newContext({
          viewport: { width: 390, height: 844 },
          locale: 'en-GB',
          timezoneId: 'UTC',
        });
        const signed = await gc.request.post(base + '/api/login', {
          data: { username: grace.username, password: 'Grace-Hopper-1952!' },
        });
        expect(signed.ok(), 'Grace could not sign in');
        // the full app at a phone's width (the phone layout has no Overview: a group's link opens the full app)
        await gc.addInitScript(() => localStorage.setItem('psc-full-app', '1'));
        const gp = await gc.newPage();
        await gp.goto(base + '/#/groups');
        const inv = gp.locator('.group-invite', { hasText: 'Thin films' });
        await inv.waitFor();
        await shot('group-invitation-390.png', false, gp);
        await inv.getByRole('button', { name: 'Accept' }).click();
        await gp.locator('.group-head h2', { hasText: 'Thin films' }).waitFor();
        await gp.getByRole('button', { name: 'Invite people' }).waitFor();
        await gc.close();
        // the lines the group follows: picked by a member; the chart and the slides follow
        await page.reload();
        await page.locator('.group-members li:not(.invited)', { hasText: 'Grace' }).waitFor();
        await page.getByText('Pick the lines of research the group follows.').waitFor();
        await page.locator('.lines-pick .chip', { hasText: 'Main line' }).click();
        await page.locator('.lines-viz').waitFor();
        await page.locator('.ov-list.num li').first().waitFor();
        await shot('group-page.png');
        if (process.env.SHOTS) {
          await page.evaluate(() => localStorage.setItem('psc-full-app', '1'));
          await page.setViewportSize({ width: 390, height: 844 });
          await page.locator('.lines-viz').waitFor();
          await shot('group-page-390.png');
          await page.setViewportSize({ width: 1400, height: 900 });
          await page.evaluate(() => localStorage.removeItem('psc-full-app'));
        }
        await page.getByRole('button', { name: 'Export for a presentation' }).click();
        await page.locator('.pe .pe-preview svg.jv-figure').first().waitFor();
        await page.keyboard.press('Escape');
        // the list: the card with its members and what they did
        await page.getByRole('button', { name: '‹ Groups' }).click();
        const card = page.locator('.group-card', { hasText: 'Thin films' });
        await card.getByText('2 members').waitFor();
        await shot('groups.png', false);
        if (process.env.SHOTS) {
          await card.click();
          await page.locator('.lines-viz').waitFor();
          await page.emulateMedia({ colorScheme: 'dark' });
          await page.waitForTimeout(600);
          await shot('group-page-dark.png');
          await page.emulateMedia({ colorScheme: 'light' });
          await page.getByRole('button', { name: '‹ Groups' }).click();
        }
        // moved to the trash from Edit, without asking; back from the trash
        await card.click();
        await page.getByRole('button', { name: 'Edit', exact: true }).click();
        await page.getByRole('dialog', { name: 'Group' }).getByRole('button', { name: 'Move to trash' }).click();
        await page.getByRole('button', { name: 'New group' }).waitFor();
        expect(!(await page.locator('.group-card', { hasText: 'Thin films' }).count()), 'the group is still listed');
        const g = (await api('GET', '/trash')).j.items.find((i) => i.kind === 'group');
        expect(!!g, 'the group is not in the trash');
        await api('POST', `/trash/group/${g.id}/restore`);
        await page.reload();
        await page.locator('.group-card', { hasText: 'Thin films' }).waitFor();
      },
    );

  await step(
    'Storage: one search across every storage, and one in a storage, neither taking the cursor (0.62)',
    async () => {
      // a division with a container in it (the import above puts its containers in the storage, in no division)
      const cab = (await api('GET', '/inventory')).j.areas.find((x) => x.name === 'Browser cabinet');
      const shelf = (await api('POST', `/inventory/areas/${cab.id}/shelves`, { name: 'Top shelf' })).j;
      expect(!!shelf?.id, 'the division was not added');
      const put = await api('POST', '/inventory/containers', {
        name: 'Browser iodide',
        cas: '7681-82-5',
        amount: 20,
        size: 50,
        unit: 'g',
        area_id: cab.id,
        shelf_id: shelf.id,
      });
      expect(put.s === 200, 'the container was not added to the division');
      await nav('Equipment');
      await nav('Inventory');
      await page.getByRole('tab', { name: 'Storage', exact: true }).click();
      const all = page.getByRole('searchbox', { name: 'Find a chemical in every storage' });
      await all.waitFor();
      expect(!(await all.evaluate((el) => el === document.activeElement)), 'the search took the cursor by itself');
      expect((await page.locator('.front').count()) === 0, 'the division bars are still on the cards');
      const card = page.locator('.area-card').filter({ hasText: 'Browser cabinet' });
      await card.locator('.area-divs', { hasText: 'Top shelf' }).waitFor();
      // by CAS without its dashes: the container, its storage › division and what is left
      await all.fill('7681825');
      const hit = page.locator('.box-row.found').filter({ hasText: 'Browser cabinet › Top shelf' });
      await hit.first().waitFor();
      await hit.first().locator('.amt', { hasText: '20' }).waitFor();
      if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'storage-search.png'), fullPage: true });
      await all.fill('');
      await card.click();
      const one = page.getByRole('searchbox', { name: 'Find in Browser cabinet' });
      await one.waitFor();
      expect(!(await one.evaluate((el) => el === document.activeElement)), 'the storage’s search took the cursor');
      await one.fill('solvent');
      await page.locator('.division .box-row').filter({ hasText: 'Browser solvent' }).waitFor();
      expect(
        (await page.locator('.division .box-row').filter({ hasText: 'Browser salt' }).count()) === 0,
        'the storage’s search did not narrow the list',
      );
      if (process.env.SHOTS)
        await page.screenshot({ path: join(root, 'out', 'storage-card-search.png'), fullPage: true });
      await page.getByRole('button', { name: '‹ All storage' }).click();
    },
  );

  await step('a substance is picked by typing its short name; a possible duplicate is merged (0.54)', async () => {
    await api('POST', '/inventory/containers', {
      name: 'N,N-Dimethylformamide',
      cas: '68-12-2',
      amount: 1,
      size: 1,
      unit: 'L',
    });
    // entered again under one of its other names, without a CAS number: a possible duplicate
    await api('POST', '/inventory/containers', { name: 'Dimetilformamida', amount: 1, size: 1, unit: 'L' });
    // a container's substance: "dmf" finds N,N-Dimethylformamide by its short name, first
    await nav('Inventory');
    await page.getByRole('tab', { name: 'Containers', exact: true }).click();
    await page.getByRole('button', { name: 'Add container' }).click();
    const dlg = page.getByRole('dialog', { name: 'Add container' });
    const box = dlg.getByRole('combobox', { name: 'Substance' });
    await box.fill('dmf');
    const first = page.getByRole('listbox', { name: 'Substance' }).getByRole('option').first();
    await first.filter({ hasText: /^DMF/ }).waitFor(); // the short name ranked first
    await box.press('ArrowDown');
    await box.press('Escape');
    expect((await box.inputValue()) === '', 'Escape kept what was typed');
    await expectOpen(dlg);
    await dlg.getByRole('button', { name: 'Close' }).click();
    // the notification opens the review
    await page.getByRole('button', { name: /Notifications/ }).click();
    await page
      .getByText(/may be the same substance/)
      .first()
      .click();
    const rev = page.getByRole('dialog', { name: 'Possible duplicates' });
    const pair = rev.locator('.dup-pair').filter({ hasText: 'Dimetilformamida' });
    await pair.getByText('A name of one is a name of the other').waitFor();
    page.once('dialog', (d) => d.accept()); // merging cannot be undone: it asks first
    await pair
      .locator('.dup-side')
      .filter({ hasText: 'N,N-Dimethylformamide' })
      .getByRole('button', { name: 'Keep this one' })
      .click();
    await pair.waitFor({ state: 'detached' });
    const subs = (await api('GET', '/chemicals')).j;
    const dmf = subs.find((x) => x.cas === '68-12-2');
    expect(
      !subs.some((x) => x.name === 'Dimetilformamida') && dmf.bottles.length === 2,
      'the merge did not move the container or keep the name',
    );
    await rev.getByRole('button', { name: 'Close' }).click();
  });

  await step('the template is downloaded, filled in and imported; a substance goes to the trash (0.54)', async () => {
    await nav('Inventory');
    await page.getByRole('tab', { name: 'Containers', exact: true }).click();
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download the template' }).click(),
    ]);
    const { readXlsx, INVENTORY_TEMPLATE } = await import('../packages/core/src/index.ts');
    const rows = readXlsx(new Uint8Array(readFileSync(await dl.path())));
    expect(
      rows[0].join() === INVENTORY_TEMPLATE.map((c) => c.header).join() && rows.length === 2,
      'the template is not its header and the example row',
    );
    // filled in: the example row left in (the import leaves it out) and one container
    const filled = [
      ...rows,
      rows[0].map(
        (h) =>
          ({
            Substance: 'Browser template salt',
            'Short name': 'BTS',
            'Amount left': '3',
            Size: '5',
            Unit: 'g',
            'Storage place': 'Browser cabinet',
            Division: 'Drawer 1',
          })[h] ?? '',
      ),
    ];
    const { xlsx } = await import('../apps/web/src/lib/xlsx.ts');
    await page.locator('section.import input[type=file]').setInputFiles({
      name: 'filled.xlsx',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(xlsx([{ name: 'Inventory', rows: filled }])),
    });
    await page.getByText(/1 container of 1 substance; 1 line/).waitFor();
    expect(
      (await page.getByLabel('Division for Browser cabinet - Drawer 1').inputValue()) === 'Drawer 1',
      'the division',
    );
    await page
      .locator('section.import')
      .getByRole('button', { name: /^Import 1/ })
      .click();
    await page.locator('section.import').waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: 'Substances', exact: true }).click();
    await page.locator('tr').filter({ hasText: 'Browser template salt' }).getByText('BTS').click();
    const dlg = page.getByRole('dialog', { name: 'Browser template salt' });
    await dlg.getByRole('button', { name: 'Move to trash' }).click();
    await dlg.waitFor({ state: 'detached' });
    await page.locator('nav.side').getByRole('button', { name: /Trash/ }).click();
    const row = page.locator('tr').filter({ hasText: 'Browser template salt' });
    await row.getByText('Substance', { exact: true }).waitFor();
    await row.getByRole('button', { name: 'Restore' }).click();
    await row.waitFor({ state: 'detached' });
    expect(
      (await api('GET', '/chemicals')).j.find((x) => x.name === 'Browser template salt')?.bottles.length === 1,
      'the substance did not come back with its container',
    );
  });

  await step(
    'Admin settings › Inventory: a wrong import is undone; a purge shows what it removes (0.54.2)',
    async () => {
      await page.evaluate(() => (window.location.hash = '#/users'));
      await page.getByRole('tab', { name: 'Inventory', exact: true }).click();
      const row = page.locator('table.imports tr').filter({ hasText: 'filled.xlsx' });
      await row.waitFor();
      expect((await row.locator('td.num').allInnerTexts()).join() === '1,1', 'the import’s counts');
      // the last 7 days: everything this test made; the count is the server's
      const week = (await api('GET', '/inventory/purge')).j.week;
      await page.locator('[data-purge-count]').getByText(`${week.containers} container`).waitFor();
      await page.getByRole('tab', { name: 'Everything', exact: true }).click();
      await page.getByText(/Storage places and divisions stay/).waitFor();
      await page.getByRole('tab', { name: 'Added in the last 7 days', exact: true }).click();
      if (process.env.SHOTS) {
        await page.screenshot({ path: join(root, 'out', 'inventory-tab.png'), fullPage: true });
        await page.getByRole('button', { name: 'Purge…' }).click();
        await page.getByRole('dialog', { name: /Purge what was added/ }).waitFor();
        await page.screenshot({ path: join(root, 'out', 'inventory-purge-dialog.png') });
        await page.getByRole('button', { name: 'Cancel' }).click();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.waitForTimeout(600);
        await page.screenshot({ path: join(root, 'out', 'inventory-tab-390-dark.png'), fullPage: true });
        await page.setViewportSize({ width: 1400, height: 900 });
        await page.emulateMedia({ colorScheme: 'light' });
      }
      await row.getByRole('button', { name: 'Undo' }).click();
      const dlg = page.getByRole('dialog', { name: 'Undo this import?' });
      await dlg.getByText(/added by filled\.xlsx/).waitFor();
      if (process.env.SHOTS) await page.waitForTimeout(400); // the dialog fades in
      if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'inventory-undo-dialog.png') });
      await dlg.getByRole('button', { name: 'Remove 1 container' }).click();
      await dlg.waitFor({ state: 'detached' });
      await row.getByText(/^Undone /).waitFor();
      await page.getByText(/^Removed 1 container, 1 substance/).waitFor();
      expect(
        !(await api('GET', '/chemicals')).j.some((x) => x.name === 'Browser template salt'),
        'the import’s substance is still there',
      );
    },
  );

  if (!CORE)
    await step('a batch shows its substances by short name, in its outputs and the run data (0.54.1)', async () => {
      const sol = await api('POST', '/presets', {
        segment: 's1',
        name: 'Browser short solution',
        visibility: 'shared',
        data: {
          mode: 'Solute',
          sol: 'N,N-Dimethylformamide',
          c: 1,
          u: 'mg/mL',
          V: 1,
          sv: [{ n: 'N,N-Dimethylformamide', p: 1 }],
        },
      });
      const spin = await api('POST', '/presets', {
        segment: 's2',
        name: 'Browser short spin',
        visibility: 'shared',
        data: {
          steps: [{ t: 30, rpm: 4000, n2: false, final: true }],
          dp: [{ src: 'Solvent: N,N-Dimethylformamide', v: 100, when: 'before', at: 0 }],
          N: 1,
          ov: 0,
        },
      });
      const sl = [{ id: 'x1', n: 'Short layer', m: 'Spin', a: String(sol.j.id), b: String(spin.j.id), t: '', th: 50 }];
      const b = await api('POST', '/batches', {
        name: 'Browser short batch',
        visibility: 'shared',
        stack: { arch: 'n-i-p', sl },
      });
      expect(b.s === 200, 'batch not made: ' + JSON.stringify(b.j));
      const snap = (await api('GET', '/batches/' + b.j.id)).j.snapshot;
      expect(
        snap.chems.find((c) => c.name === 'N,N-Dimethylformamide')?.s === 'DMF',
        'the batch did not keep the short name',
      );
      await page.goto(`${base}/#/batches/${b.j.id}`);
      // the run data form names the dispense by its short name (the second recipe of the layer is the spin program)
      await page.getByRole('button', { name: 'Add run data' }).nth(1).click();
      await page.getByText('DMF dispensed', { exact: false }).first().waitFor();
      await page.keyboard.press('Escape');
      // the printed run sheet too
      const pr = await printOf(page.getByRole('button', { name: 'Print run sheet' }));
      expect(
        /100 µL DMF/.test(pr.text) && !/µL N,N-Dimethylformamide/.test(pr.text),
        'the run sheet shows the full name',
      );
      await page.waitForTimeout(1100);
      await page.keyboard.press('Shift');
      await page.waitForFunction(() => !document.body.classList.contains('print-mode'));
    });

  if (!CORE)
    await step(
      'a recipe finds full-named substances by short name; additives on one line; C60 keeps its drawing (0.55.4)',
      async () => {
        // the inventory names them in full; the reference list gives them PbI2, FAI and C60 by their CAS numbers
        for (const [name, cas] of [
          ['Lead(II) iodide', '10101-63-0'],
          ['Formamidinium iodide', '879643-71-7'],
          ['Fullerene C60', '99685-96-8'],
        ])
          await api('POST', '/inventory/containers', { name, cas, amount: 5, size: 5, unit: 'g' });
        const sol = await api('POST', '/presets', {
          segment: 's1',
          name: 'Browser full names',
          visibility: 'shared',
          data: {
            mode: 'Perovskite',
            A: { FA: 1 },
            X: { I: 1 },
            M: 1.2,
            V: 1,
            sv: [{ n: 'N,N-Dimethylformamide', p: 1 }],
            ad: [
              { n: 'Lead(II) iodide', b: 'mol%', v: 5 },
              { n: 'MACl', b: 'mol%', v: 15 },
            ],
          },
        });
        await page.goto(`${base}/#/s1/${sol.j.id}`);
        await page.getByText('FAI', { exact: true }).first().waitFor();
        expect(
          (await page.getByText('Not in the inventory: add a container of it').count()) === 0,
          'a salt in stock under its full name is said not to be in the inventory',
        );
        await page.getByRole('button', { name: 'Edit', exact: true }).click();
        // each additive on one line: handle, substance, amount, unit and ✕ share a row
        const row = page.locator('.listrow').filter({ has: page.getByRole('combobox', { name: 'Additive 2' }) });
        const tops = await row.evaluate((r) =>
          [...r.children]
            .filter((c) => !c.classList.contains('listrow-more'))
            .map((c) => {
              const b = c.getBoundingClientRect();
              return b.top + b.height / 2;
            }),
        );
        expect(Math.max(...tops) - Math.min(...tops) < 6, 'an additive row is on more than one line');
        if (process.env.SHOTS) {
          await page.screenshot({ path: join(root, 'out', 'solution-full-names.png'), fullPage: true });
          await page.emulateMedia({ colorScheme: 'dark' });
          await page.waitForTimeout(600); // the colours fade over
          await page.screenshot({ path: join(root, 'out', 'solution-full-names-dark.png'), fullPage: true });
          await page.emulateMedia({ colorScheme: 'light' });
        }
        await page.getByRole('button', { name: 'Cancel' }).click();
        // the evaporation recipe of "Fullerene C60" draws C60
        const org = await api('POST', '/presets', {
          segment: 's3',
          name: 'Browser C60',
          visibility: 'shared',
          data: { mat: 'Fullerene C60', th: 22, rate: 0.1, u: 'Å/s' },
        });
        expect(org.s === 200, 'organic recipe not made: ' + JSON.stringify(org.j));
        await page.goto(`${base}/#/s3/${org.j.id}`);
        await page.locator('svg.molecule').first().waitFor();
        if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'organic-c60.png') });
        await page.keyboard.press('Escape');
        await page.waitForURL(/#\/s3$/);
      },
    );

  if (!CORE)
    await step(
      'a new composition starts as FAPbI3 with a B-site; SMILES structures on the substance and the SAM layer; formulas with subscripts (0.57)',
      async () => {
        // MeO-2PACz by its CAS number: the reference list gives its short name and its SMILES
        await api('POST', '/inventory/containers', {
          name: '[2-(3,6-Dimethoxy-9H-carbazol-9-yl)ethyl]phosphonic acid',
          cas: '2377770-18-6',
          amount: 1,
          size: 1,
          unit: 'g',
        });
        const sam = (await api('GET', '/chemicals')).j.find((x) => x.cas === '2377770-18-6');
        expect(sam?.s === 'MeO-2PACz' && /P\(=O\)/.test(sam.smiles), 'the reference list gave no SMILES');
        // its page draws the structure: the ring nitrogen, the phosphorus and its oxygens labelled, inside the dialog
        await nav('Inventory');
        await page.getByRole('tab', { name: 'Substances', exact: true }).click();
        await page.locator('tr', { hasText: 'MeO-2PACz' }).first().click();
        const dlg = page.getByRole('dialog', { name: sam.name });
        const svg = dlg.locator('svg.mol2d');
        await svg.waitFor();
        const labels = await svg.locator('text').allTextContents();
        expect(
          ['N', 'P', 'O'].every((l) => labels.includes(l)) && labels.includes('H'),
          'the structure has not its labels: ' + labels.join(' '),
        );
        const [b, d] = [await svg.boundingBox(), await dlg.boundingBox()];
        expect(b.width > 120 && b.x >= d.x && b.x + b.width <= d.x + d.width, 'the structure does not fit the dialog');
        if (process.env.SHOTS) {
          await dlg.screenshot({ path: join(root, 'out', 'substance-structure.png') });
          await page.emulateMedia({ colorScheme: 'dark' });
          await page.waitForTimeout(600);
          await dlg.screenshot({ path: join(root, 'out', 'substance-structure-dark.png') });
          await page.emulateMedia({ colorScheme: 'light' });
        }
        // on a phone's width a long IUPAC name wraps, and nothing makes the dialog wider than the screen
        const vp = page.viewportSize();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(300);
        if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'substance-structure-390.png') });
        expect(
          await page.evaluate(() => document.querySelector('.dialog').scrollWidth <= innerWidth),
          'the substance dialog is wider than the phone',
        );
        await page.setViewportSize(vp);
        // with no formula yet, the one the SMILES holds is offered; the molar mass follows from it
        await dlg.getByRole('button', { name: 'Use C16H18NO5P from the SMILES' }).click();
        expect(
          (await dlg.getByRole('textbox', { name: 'Formula' }).inputValue()) === 'C16H18NO5P',
          'the formula from the SMILES was not filled in',
        );
        await dlg.getByRole('button', { name: /Use 335\.\d\d g\/mol/ }).waitFor();
        // a SMILES that cannot be read says so and draws nothing
        await dlg.getByRole('textbox', { name: 'SMILES' }).fill('C1CC(');
        await dlg.getByText('This SMILES cannot be read').waitFor();
        await dlg.getByRole('button', { name: 'Close' }).click();
        // the HTL / SAM layer's step in the stack builder shows the solute's structure
        const sol = await api('POST', '/presets', {
          segment: 's1',
          name: 'Browser SAM',
          visibility: 'shared',
          data: { mode: 'HTL', sol: sam.name, c: 1, u: 'mg/mL', V: 1, sv: [{ n: 'Ethanol', p: 1 }], ad: [] },
        });
        const stk = await api('POST', '/presets', {
          segment: 'stk',
          name: 'Browser SAM stack',
          visibility: 'shared',
          data: {
            arch: 'p-i-n',
            sl: [
              { id: 'a', n: 'Substrate', m: 'Substrate', a: '', b: '', t: '' },
              { id: 'b', n: 'HTL / SAM', m: 'Spin', a: String(sol.j.id), b: '', t: '' },
            ],
          },
        });
        await page.goto(`${base}/#/stk/${stk.j.id}`);
        await page.getByRole('button', { name: 'Edit', exact: true }).click();
        await page
          .getByRole('button', { name: /HTL \/ SAM/ })
          .first()
          .click();
        await page.locator('.mol-card svg.mol2d').waitFor();
        expect((await page.locator('.mol-card figcaption').textContent()) === 'MeO-2PACz', 'not the SAM by short name');
        if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'stack-sam.png'), fullPage: true });
        await page.getByRole('button', { name: 'Cancel' }).click();
        // a new solution starts as FAPbI3; Sn for Pb gives FASnI3, with subscripts in the output
        await page.goto(`${base}/#/s1`);
        await page.getByRole('button', { name: 'New solution' }).first().click();
        for (const k of ['FA', 'Pb', 'I'])
          expect(
            (await page.getByRole('button', { name: k, exact: true }).getAttribute('aria-pressed')) === 'true',
            `${k} is not chosen in a new composition`,
          );
        await page.getByRole('button', { name: 'Sn', exact: true }).click();
        await page.getByRole('textbox', { name: 'Sn fraction on the B-site' }).fill('0.4');
        await page.getByRole('textbox', { name: 'Pb fraction on the B-site' }).fill('0.6');
        await page.locator('.headline').first().filter({ hasText: 'FA(Pb0.6Sn0.4)I3' }).waitFor();
        if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'solution-pb-sn.png') });
        await page.getByRole('button', { name: 'Pb', exact: true }).click();
        expect(
          (await page.getByRole('button', { name: 'Pb', exact: true }).getAttribute('aria-pressed')) === 'false',
          'Pb is still chosen',
        );
        const head = page.locator('.headline').first();
        await head.filter({ hasText: 'FASnI3' }).waitFor();
        expect((await head.locator('sub').first().textContent()) === '3', 'the formula has no subscript');
        await page.locator('td', { hasText: /^SnI2/ }).locator('sub').first().waitFor();
        if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'solution-tin.png'), fullPage: true });
        await page.getByRole('button', { name: 'Cancel' }).click();
        await page.getByRole('button', { name: 'Discard', exact: true }).click(); // leaving a changed recipe asks first
        await page.getByRole('button', { name: 'Sn', exact: true }).waitFor({ state: 'detached' });
      },
    );

  if (!CORE)
    await step(
      'sonication lists cleaning substances and solutions; architectures under Designs set a new stack’s layers (0.58)',
      async () => {
        await api('POST', '/inventory/containers', { name: 'Acetone', cas: '67-64-1', amount: 1, size: 1, unit: 'L' });
        await api('POST', '/presets', {
          segment: 's1',
          name: 'Browser soap solution',
          visibility: 'shared',
          data: { mode: 'Custom', cln: true, sol: 'Acetone', c: 2, u: 'mg/mL', V: 100, sv: [], ad: [] },
        });
        // a new substrate preparation: its sonication step offers the lab's cleaning substances, then its cleaning solutions
        await page.goto(`${base}/#/s0`);
        await page.getByRole('button', { name: 'New substrate preparation' }).first().click();
        await page.getByRole('button', { name: '+ Add step' }).first().click();
        const box = page.getByRole('combobox', { name: 'Sonication, step 1' });
        await box.click();
        const list = page.getByRole('listbox', { name: 'Sonication, step 1' });
        const heads = await list.locator('.picker-head').allTextContents();
        expect(
          heads[0] === 'Cleaning' && heads[1] === 'Cleaning solutions',
          'sonication does not list cleaning first: ' + heads.join(', '),
        );
        await list.getByRole('option', { name: /Browser soap solution/ }).click();
        await page.locator('.pane.out li', { hasText: 'Browser soap solution, 10 min' }).waitFor();
        if (process.env.SHOTS) {
          await page.screenshot({ path: join(root, 'out', 'substrate-cleaning.png') });
          const vp = page.viewportSize();
          await page.setViewportSize({ width: 390, height: 844 });
          await page.waitForTimeout(300);
          await page.screenshot({ path: join(root, 'out', 'substrate-cleaning-390.png') });
          await page.setViewportSize(vp);
        }
        await page.getByRole('button', { name: 'Cancel' }).click();
        await page.getByRole('button', { name: 'Discard', exact: true }).click();
        // Designs › Architectures: p-i-n and n-i-p come with the lab, and can be changed
        await nav('Architectures');
        await page.locator('.pcard', { hasText: 'n-i-p' }).first().waitFor();
        await page.locator('.pcard-name', { hasText: /^p-i-n$/ }).click();
        await page.getByRole('button', { name: 'Edit', exact: true }).click();
        expect(
          (await page.getByRole('textbox', { name: 'Layer 1 name' }).inputValue()) === 'Metal contact',
          'the layers are not listed top first',
        );
        // 0.62: the stack drawn in the output beside the list, following each change
        const drawing = page.locator('svg.arch-draw[role=img]');
        await drawing.locator('text.arch-name', { hasText: 'Metal contact' }).waitFor();
        await page.getByRole('textbox', { name: 'Layer 1 name' }).fill('Silver contact');
        await drawing.locator('text.arch-name', { hasText: 'Silver contact' }).waitFor();
        await page.getByRole('textbox', { name: 'Layer 1 name' }).fill('Metal contact');
        if (process.env.SHOTS) {
          await page.screenshot({ path: join(root, 'out', 'architecture-edit.png') });
          await page.emulateMedia({ colorScheme: 'dark' });
          await page.waitForTimeout(400);
          await page.screenshot({ path: join(root, 'out', 'architecture-edit-dark.png') });
          await page.emulateMedia({ colorScheme: 'light' });
          const vp = page.viewportSize();
          await page.setViewportSize({ width: 390, height: 844 });
          await page.waitForTimeout(300);
          await page.screenshot({ path: join(root, 'out', 'architecture-edit-390.png') });
          await page.setViewportSize(vp);
        }
        await page.getByRole('button', { name: 'Cancel' }).click();
        const discard = page.getByRole('button', { name: 'Discard', exact: true });
        if (await discard.count()) await discard.click();
        await page.locator('.arch-view svg.arch-draw[role=img]').waitFor();
        if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'architecture-view.png') });
        await page.getByRole('button', { name: 'Close' }).click();
        if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'architectures.png') });
        // a new stack starts from one of them
        await nav('Stacks');
        await page.getByRole('button', { name: 'New stack' }).first().click();
        await page.locator('button.arch', { hasText: 'n-i-p' }).click();
        await page.locator('.steps .step', { hasText: 'HTL' }).waitFor();
        expect((await page.locator('.steps .step').count()) === 7, 'n-i-p did not set five layers');
        await page.locator('.steps .step', { hasText: 'Architecture' }).click();
        await page.locator('button.arch.on', { hasText: 'n-i-p' }).waitFor();
        if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'stack-architectures.png') });
        await page.getByRole('button', { name: 'Cancel' }).click();
        await page.getByRole('button', { name: 'Discard', exact: true }).click();
      },
    );

  await step(
    CORE ? 'consumption has nothing to add up without a module' : 'consumption says where its amounts come from',
    async () => {
      await nav('Inventory');
      await page.getByRole('tab', { name: 'Consumption', exact: true }).click();
      if (CORE) await page.getByText('No reagent use in the last 26 weeks.').waitFor();
      else await page.getByText(/From the recipes of 0 running and done batches/).waitFor();
    },
  );

  await step(
    'Lab manager: consumption at a glance, those running out first; a card opens it in Inventory (0.62)',
    async () => {
      // what a module reports it took, made up here: the browser has no batch that used anything
      const day = (k) => new Date(Date.now() - k * 864e5).toISOString().slice(0, 10);
      const events = [];
      for (let k = 3; k < 88; k += 7)
        events.push({
          label: 'B' + k,
          date: day(k),
          uses: [
            { name: 'Browser salt', mg: 2500 + (k % 3) * 400 },
            { name: 'N,N-Dimethylformamide', ul: 900 },
          ],
        });
      await page.route('**/api/inventory/use', (r) =>
        r.fulfill({ json: { basis: ['Made up for the browser test.'], events } }),
      );
      await nav('Lab manager');
      const salt = page.locator('.use-card').filter({ hasText: 'Browser salt' });
      await salt.locator('.use-card-l', { hasText: /^Lasts about \d+ weeks?$/ }).waitFor();
      await page.locator('.use-card').filter({ hasText: 'DMF' }).waitFor();
      expect((await salt.locator('.use-card-c rect').count()) === 13, 'the chart is not 13 weeks');
      expect(
        (await page.locator('.use-card').first().textContent()).includes('Browser salt'),
        'the one running out first is not first',
      );
      if (process.env.SHOTS) {
        await page.waitForTimeout(600);
        await page.screenshot({ path: join(root, 'out', 'lab-manager-consumption.png') });
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(root, 'out', 'lab-manager-consumption-dark.png') });
        await page.emulateMedia({ colorScheme: 'light' });
        const vp = page.viewportSize();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(root, 'out', 'lab-manager-consumption-390.png') });
        await page.setViewportSize(vp);
      }
      await salt.click();
      await page.getByRole('tab', { name: 'Consumption', exact: true, selected: true }).waitFor();
      await page.locator('.use-detail .use-title', { hasText: 'Browser salt' }).waitFor();
      await page.unroute('**/api/inventory/use');
    },
  );

  await step(
    'the lab screen: set in Admin settings › Display mode, opened on a TV from the sign-in screen; the clock at the top middle, the three screens fit 1080p and 720p (0.59, 0.60.1)',
    async () => {
      await page.evaluate(() => (window.location.hash = '#/users'));
      await page.getByRole('tab', { name: 'Display mode', exact: true }).click();
      const on = page.getByLabel('Show “Open the lab screen” on the sign-in screen');
      expect(await on.isDisabled(), 'it can be turned on before it has a password');
      await page.getByLabel('New screen password').fill('Lab-screen-2026');
      await page.getByLabel('Type it again').fill('Lab-screen-2026');
      await page.getByRole('button', { name: 'Set password' }).click();
      await page.getByText('Password set.').waitFor();
      await on.check();
      await page.getByText('The sign-in screen now offers the lab screen.').waitFor();
      if (process.env.SHOTS) await page.screenshot({ path: join(root, 'out', 'screen-settings.png'), fullPage: true });
      // the TV: another browser, nobody signed in
      const tv = await browser.newContext({
        viewport: { width: 1920, height: 1080 },
        locale: 'en-GB',
        timezoneId: 'UTC',
      });
      const t = await tv.newPage();
      t.on('pageerror', (e) => errors.push('lab screen: ' + e.message));
      await t.goto(base);
      await t.getByRole('link', { name: 'Open the lab screen' }).click();
      await t.getByLabel('Screen password').fill('Lab-screen-2025');
      await t.getByRole('button', { name: 'Open the lab screen' }).click();
      await t.getByText('Wrong password.').waitFor();
      await t.getByLabel('Screen password').fill('Lab-screen-2026');
      await t.getByRole('button', { name: 'Open the lab screen' }).click();
      await t.locator('.ls-time').waitFor();
      const look = async (size) => {
        const r = await t.evaluate(() => {
          const c = document.querySelector('.ls-clock').getBoundingClientRect();
          return {
            time: document.querySelector('.ls-time').textContent,
            date: document.querySelector('.ls-date').textContent,
            centre: Math.abs(c.left + c.width / 2 - window.innerWidth / 2),
            top: c.top,
            fits:
              document.documentElement.scrollWidth <= window.innerWidth + 1 &&
              document.documentElement.scrollHeight <= window.innerHeight + 1,
            out: [...document.querySelectorAll('.ls-page:not([hidden]) *')]
              .filter((n) => {
                const b = n.getBoundingClientRect();
                return b.width && (b.right > window.innerWidth + 1 || b.bottom > window.innerHeight + 1);
              })
              .slice(0, 4)
              .map((n) => n.className)
              .join(', '),
          };
        });
        expect(/^\d\d:\d\d$/.test(r.time), `the clock reads "${r.time}"`);
        expect(/^[A-Z][a-z]{2} \d\d\/\d\d\/\d{4}$/.test(r.date), `the date reads "${r.date}" (dd/mm/yyyy)`);
        expect(r.centre < 2 && r.top < 60, `the clock is not at the top middle at ${size}`);
        expect(r.fits && !r.out, `the lab screen does not fit ${size}: ${r.out}`);
      };
      // shows one screen of the three (the timer is in code; the flow does not wait for it)
      const screen = (n) =>
        t.evaluate((n) => document.querySelectorAll('.ls-page').forEach((p, i) => (p.hidden = i !== n)), n);
      const second = () => screen(1);
      await t.getByRole('heading', { name: 'This week' }).waitFor();
      await t.getByRole('heading', { name: 'Equipment' }).waitFor();
      await look('1920 × 1080');
      if (process.env.SHOTS) await t.screenshot({ path: join(root, 'out', 'screen-1.png') });
      // in use: the row in a light shade of its colour, "In use" in red (0.60.1)
      const use = t.locator('.ls-eq.use').first();
      if (await use.count()) {
        const bg = await use.evaluate((n) => getComputedStyle(n).backgroundColor);
        expect(bg !== 'rgba(0, 0, 0, 0)', 'equipment in use has no background');
      }
      await t.locator('.ls-timer i').waitFor();
      // the bar under the dots fills from the same clock that switches the screens, and starts again when the seconds change
      // (0.61: Richard saw it go wrong after a change on the lab's TV)
      const fill = () => t.locator('.ls-timer i').evaluate((n) => new DOMMatrix(getComputedStyle(n).transform).a);
      expect((await api('PUT', '/screen/settings', { interval: 120 })).s === 200, 'the seconds were not changed');
      // the TV reads the settings again a moment after the change (it waits 0.8 s for a burst of changes to end)
      await t.waitForTimeout(2500);
      const f1 = await fill();
      expect(f1 < 0.08, `the bar did not start again with the new seconds: ${f1}`);
      await t.waitForTimeout(1500);
      const f2 = await fill();
      expect(f2 > f1 && f2 - f1 < 0.05, `the bar did not fill with the time: ${f1} then ${f2}`);
      expect((await api('PUT', '/screen/settings', { interval: 60 })).s === 200, 'the seconds were not changed again');
      await t.waitForFunction((was) => {
        const n = document.querySelector('.ls-timer i');
        return n && new DOMMatrix(getComputedStyle(n).transform).a < was;
      }, f2);
      await t.waitForTimeout(1500);
      const f3 = await fill();
      expect(f3 > 0.01 && f3 < 0.2, `after the change the bar is at ${f3} (1.5 s of 60)`);
      await api('PUT', '/screen/settings', { interval: 20 });
      await second();
      await t.getByRole('heading', { name: 'Today', exact: true }).waitFor();
      await t.locator('.ls-day-now').waitFor();
      // 0.60.2: two columns as the first screen; the birthdays here, the best devices of the week above them
      await t.getByRole('heading', { name: /^Birthdays in [A-Z][a-z]+$/ }).waitFor();
      if (!CORE) {
        await t.getByRole('heading', { name: 'Best device this week' }).waitFor();
        await t.getByRole('heading', { name: 'Best devices this week' }).waitFor();
      } else expect(!(await t.locator('.ls-best').count()), 'the core alone shows a best device');
      await look('1920 × 1080, second screen');
      if (process.env.SHOTS) await t.screenshot({ path: join(root, 'out', 'screen-2.png') });
      await screen(2);
      await t.getByRole('heading', { name: /^O₂ and H₂O, today$/ }).waitFor();
      await look('1920 × 1080, third screen');
      if (process.env.SHOTS) await t.screenshot({ path: join(root, 'out', 'screen-3.png') });
      // the password's click put the TV in full screen; the window is sized again outside it
      await t.evaluate(() => document.fullscreenElement && document.exitFullscreen());
      await t.setViewportSize({ width: 1280, height: 720 });
      await t.reload(); // the TV keeps the screen: no password again
      await t.locator('.ls-time').waitFor();
      await look('1280 × 720');
      await second();
      await look('1280 × 720, second screen');
      await screen(2);
      await look('1280 × 720, third screen');
      // Admin settings counts it; turned off, the TV says so
      await page.getByRole('tab', { name: 'Lab setup', exact: true }).click();
      await page.getByRole('tab', { name: 'Display mode', exact: true }).click();
      await page.getByText(/^Open on 1 screen/).waitFor();
      await page.getByLabel('Show “Open the lab screen” on the sign-in screen').uncheck();
      await page.getByText('Off. Every screen was signed out.').waitFor();
      await t.reload();
      await t.getByText('The lab screen is off.', { exact: false }).waitFor();
      await tv.close();
    },
  );

  /**
   * The phone layout (0.55), on a phone of each engine: Chrome on Android (Chromium, Pixel 7) always, Safari on iPhone
   * (WebKit, iPhone 14) with --webkit (CI installs WebKit; the cloud session cannot download it). Same server and account.
   */
  const phoneFlows = async (engine, device) => {
    const b = engine === 'webkit' ? await webkit.launch() : browser;
    const pc = await b.newContext({
      ...devices[device],
      locale: 'en-GB',
      timezoneId: 'UTC',
      // the sign-in only: the desktop context chose the full app
      storageState: { cookies: (await ctx.storageState()).cookies, origins: [] },
    });
    const ph = await pc.newPage();
    ph.setDefaultTimeout(10_000);
    ph.on('pageerror', (e) => errors.push(`${device}: ${e.message}`));
    const bar = (name) => ph.locator('nav.ph-bar').getByRole('button', { name, exact: true });
    // on failure it names what reaches past the screen's edge, as CI's WebKit cannot be run here
    const fits = async (what) => {
      const r = await ph.evaluate(() => ({
        ok: document.documentElement.scrollWidth <= window.innerWidth + 1,
        w: `${document.documentElement.scrollWidth} > ${window.innerWidth}`,
        past: [...document.querySelectorAll('body *')]
          .filter((n) => n.getBoundingClientRect().right > window.innerWidth + 1)
          .slice(0, 6)
          .map(
            (n) =>
              `${n.tagName.toLowerCase()}.${[...n.classList].join('.')} ${Math.round(n.getBoundingClientRect().right)}`,
          )
          .join(', '),
      }));
      expect(r.ok, `${what} is wider than the phone (${device}): ${r.w}; ${r.past}`);
    };
    const shot = async (name) => {
      if (!process.env.SHOTS) return;
      await ph.waitForTimeout(300);
      await ph.screenshot({ path: join(root, 'out', `phone-${engine}-${name}.png`) });
    };
    try {
      await step(`${device}: the phone layout opens, with Today, its tabs, Inventory and Schedule (0.55)`, async () => {
        await ph.goto(base);
        await ph.locator('nav.ph-bar').waitFor();
        const tabs = (await ph.locator('nav.ph-bar button').allInnerTexts()).map((t) => t.trim());
        expect(
          tabs.join() === (CORE ? 'Today,Inventory,Schedule' : 'Today,Run sheet,Inventory,Schedule'),
          `the bottom bar has ${tabs.join(', ')}`,
        );
        await ph.locator('.ph-hero').waitFor();
        await fits('Today');
        await shot('today');
        // the bars keep clear of the home indicator, and nothing in the page hides under the bottom bar
        const pad = await ph.evaluate(() =>
          parseFloat(getComputedStyle(document.querySelector('.ph-main')).paddingBottom),
        );
        const h = await ph.locator('nav.ph-bar').evaluate((n) => n.getBoundingClientRect().height);
        expect(pad >= h, 'the page ends under the bottom bar');
        const m = await (await ph.request.get(base + '/manifest.webmanifest')).json();
        expect(
          m.name === 'PANOPTICA' && m.display === 'standalone' && m.icons.some((i) => i.sizes === '512x512'),
          'the home-screen manifest',
        );
        expect(
          (await ph.request.get(base + '/apple-touch-icon.png')).ok() &&
            (await ph.locator('link[rel=apple-touch-icon]').count()) === 1,
          'the iPhone home-screen icon',
        );
      });

      await step(
        `${device}: Inventory finds a container by barcode; the amount is corrected and it is marked empty`,
        async () => {
          const code = `PH-${engine}`,
            name = `Phone salt ${engine}`;
          const area = (await api('GET', '/inventory')).j.areas[0];
          await api('POST', '/inventory/containers', {
            name,
            amount: 3,
            size: 5,
            unit: 'g',
            barcode: code,
            area_id: area?.id ?? null,
          });
          await bar('Inventory').click();
          const box = ph.getByRole('searchbox', { name: 'Find a substance' });
          expect(
            parseFloat(await box.evaluate((n) => getComputedStyle(n).fontSize)) >= 16,
            'the search box is under 16 px: Safari zooms in on it',
          );
          await box.fill(code);
          const res = ph.locator('section.ph-chem').filter({ hasText: name });
          await res.getByText('3 g').waitFor();
          if (area) await res.getByText(area.name).first().waitFor();
          await fits('Inventory');
          await shot('inventory');
          await res.getByRole('button', { name: 'Correct amount' }).click();
          await res.getByLabel(/Amount left/).fill('2,5');
          await shot('inventory-edit');
          await res.getByRole('button', { name: 'Save' }).click();
          await res.getByText('2.5 g').waitFor();
          await res.getByRole('button', { name: 'Mark empty' }).click();
          await res.getByText('Every container is empty.').waitFor();
        },
      );

      await step(`${device}: Schedule lists bookings and books with the Calendar's form`, async () => {
        await bar('Schedule').click();
        await ph.getByRole('tab', { name: 'My bookings' }).waitFor();
        await shot('schedule');
        await ph.getByRole('tab', { name: 'By equipment' }).click();
        // 0.56: By equipment opens on All equipment
        expect(
          (await ph.getByRole('combobox', { name: 'Equipment' }).inputValue()) === 'All equipment',
          'By equipment does not open on All equipment',
        );
        const eq = (
          await api('GET', `/calendar?from=${new Date().toISOString()}&to=${new Date().toISOString()}`)
        ).j.equipment.find((e) => e.active && e.booked !== false);
        const pick = ph.getByRole('combobox', { name: 'Equipment' });
        await pick.click();
        await pick.fill(eq.name);
        await pick.press('Enter');
        // the day as dd/mm/yyyy with its weekday, between ‹ and ›, overlapping neither (0.55.4); the weekday abbreviated (0.56)
        const day = ph.locator('.ph-day');
        // the phone's day (its time zone is UTC, as the context says)
        const dd = (d) => d.toLocaleDateString('en-GB', { timeZone: 'UTC' });
        await day.getByText(dd(new Date())).waitFor();
        await day.getByText(new Date().toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })).waitFor();
        await day.getByText('Today', { exact: true }).waitFor();
        const [l, m, r] = await Promise.all(
          [ph.getByRole('button', { name: 'Day before' }), day, ph.getByRole('button', { name: 'Day after' })].map(
            (x) => x.boundingBox(),
          ),
        );
        expect(l.x + l.width <= m.x && m.x + m.width <= r.x, 'the day overlaps its arrows');
        await fits('the day');
        await shot('schedule-day');
        await ph.getByRole('button', { name: 'Day after' }).click();
        await day.getByText(dd(new Date(Date.now() + 864e5))).waitFor();
        await day.getByText('Tomorrow', { exact: true }).waitFor();
        await ph.getByRole('button', { name: 'Day before' }).click();
        await ph.getByRole('button', { name: `Book ${eq.name}` }).click();
        const dlg = ph.getByRole('dialog', { name: 'New booking' });
        await dlg.waitFor();
        await fits('the booking form');
        await shot('book');
        await dlg.getByRole('button', { name: 'Cancel' }).click();
        await dlg.waitFor({ state: 'detached' });
      });

      await step(
        `${device}: Week shows the working days with the bookings on one scale; a day opens All equipment (0.56)`,
        async () => {
          // the next working day after today (Monday to Friday, the default hours) in the phone's time zone (UTC): today's
          // early hours may have passed already, and bookings start from now on (0.58: the test failed after 06:00 UTC)
          const t = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
          do t.setUTCDate(t.getUTCDate() + 1);
          while ([0, 6].includes(t.getUTCDay()));
          const monday = (d) => {
            const m = new Date(d);
            m.setUTCDate(m.getUTCDate() - ((m.getUTCDay() + 6) % 7));
            return m.toISOString().slice(0, 10);
          };
          const iso = t.toISOString().slice(0, 10),
            at = (h) => `${iso}T${h}:00.000Z`;
          const bookable = async () =>
            (await api('GET', `/calendar?from=${at('00:00')}&to=${at('23:59')}`)).j.equipment.filter(
              (e) => e.active && e.booked !== false,
            );
          // a second piece of equipment, so that two bookings at once take two lanes
          if ((await bookable()).length < 2)
            await api('POST', '/equipment', { name: `Hotplate ${engine}`, color: '#eb6834' });
          const eqs = await bookable();
          const [a, b = eqs[0]] = eqs;
          const made = [];
          // two at once on different equipment (two lanes when there are two), and an evening one past the scale
          for (const [e, s, z, what] of [
            [a, '06:00', '07:00', `Week early ${engine}`],
            [b, '06:30', '07:30', `Week overlap ${engine}`],
            [a, '17:00', '21:00', `Week evening ${engine}`],
          ]) {
            if (b === a && what.includes('overlap')) continue;
            const r = await api('POST', '/bookings', {
              equipment_id: e.id,
              purpose: what,
              start: at(s),
              end: at(z),
              force: true,
            });
            expect(r.s === 200, `${what} was not booked: ${r.s} ${JSON.stringify(r.j)}`);
            made.push(r.j.id);
          }
          await bar('Today').click();
          await bar('Schedule').click();
          await ph.getByRole('tab', { name: 'Week' }).click();
          await ph.locator('.ph-week').waitFor();
          // a Friday, Saturday or Sunday today means that working day is in next week
          if (monday(t) !== monday(new Date())) await ph.getByRole('button', { name: 'Week after' }).click();
          const labels = await ph.locator('.ph-wk-row .ph-wk-d b').allInnerTexts();
          expect(labels.join() === 'Mon,Tue,Wed,Thu,Fri', `the week's rows are ${labels.join(', ')}`);
          const ddmm = `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
          const row = ph.locator('.ph-wk-row').filter({ hasText: ddmm });
          await row
            .locator('.ph-wk-b')
            .nth(made.length - 1)
            .waitFor();
          const blocks = await row
            .locator('.ph-wk-b')
            .evaluateAll((l) => l.map((n) => ({ cut: n.className, top: n.style.top, left: parseFloat(n.style.left) })));
          expect(blocks.length === made.length, `the day shows ${blocks.length} of ${made.length} bookings`);
          // the scale is the working hours (08–18): the early ones are cut on the left, the evening one on the right
          expect(
            blocks.some((x) => x.cut.includes('cut-r') && x.left >= 80),
            'the evening booking is not cut at 18:00',
          );
          expect(blocks.filter((x) => x.cut.includes('cut-l')).length === made.length - 1, 'early bookings not cut');
          if (made.length === 3)
            expect(new Set(blocks.map((x) => x.top)).size > 1, 'overlapping bookings share a lane');
          expect(
            (await row.getAttribute('aria-label')).includes(`${made.length} bookings`),
            'the row does not say how many',
          );
          await ph.locator('.ph-wk-axis').getByText('08', { exact: true }).waitFor();
          await fits('the week');
          await shot('schedule-week');
          if (process.env.SHOTS) {
            await ph.emulateMedia({ colorScheme: 'dark' });
            await shot('schedule-week-dark');
            await ph.emulateMedia({ colorScheme: 'light' });
          }
          await row.click();
          expect(
            (await ph.getByRole('tab', { name: 'By equipment' }).getAttribute('aria-selected')) === 'true',
            'a day does not open By equipment',
          );
          await ph
            .locator('.ph-day')
            .getByText(`${ddmm}/${iso.slice(0, 4)}`)
            .waitFor();
          for (const w of ['early', 'evening']) await ph.getByText(`Week ${w} ${engine}`).waitFor();
          await fits('All equipment');
          await shot('schedule-all');
          for (const id of made) await api('DELETE', `/bookings/${id}`);
        },
      );

      if (!CORE)
        await step(`${device}: Run sheet opens a batch's layers with their procedure and run data`, async () => {
          await bar('Run sheet').click();
          const first = ph.locator('button.ph-batch').first();
          await first.waitFor();
          await shot('runs');
          await first.click();
          await ph.locator('.ph-layer').first().waitFor();
          await ph.locator('.ph-layer-h[aria-expanded=true]').waitFor();
          await fits('the run sheet');
          await shot('run-sheet');
          await ph.getByRole('button', { name: 'Batches' }).click();
          await first.waitFor();
        });

      await step(`${device}: the full app is one tap away, and the phone layout too`, async () => {
        await ph.getByRole('button', { name: 'Account' }).click();
        await ph.getByRole('button', { name: 'Open the full app' }).click();
        await ph.locator('.tabbar').waitFor();
        await ph.getByRole('button', { name: 'Menu' }).click();
        await ph.getByRole('button', { name: 'Phone layout' }).click();
        await ph.locator('nav.ph-bar').waitFor();
        // 0.55.4: in the full app on a phone, the profile's "Invite a phone" is "Phone layout"
        await ph.getByRole('button', { name: 'Account' }).click();
        await ph.getByRole('button', { name: 'Open the full app' }).click();
        await ph.locator('.tabbar').waitFor();
        await ph.getByRole('button', { name: 'Profile' }).click();
        expect(
          (await ph.getByRole('button', { name: 'Invite a phone (QR code)' }).count()) === 0,
          'a phone is asked to invite a phone',
        );
        await shot('full-app-profile');
        await ph.getByRole('button', { name: 'Phone layout', exact: true }).click();
        await ph.locator('nav.ph-bar').waitFor();
        if (process.env.SHOTS) {
          await ph.emulateMedia({ colorScheme: 'dark' });
          await bar('Inventory').click();
          await ph.getByRole('searchbox', { name: 'Find a substance' }).fill('Phone salt');
          await ph.locator('section.ph-chem').first().waitFor();
          await shot('inventory-dark');
        }
      });
    } finally {
      await pc.close();
      if (b !== browser) await b.close();
    }
  };
  await phoneFlows('chromium', 'Pixel 7');
  if (process.argv.includes('--webkit')) await phoneFlows('webkit', 'iPhone 14');
  await step('a tablet (768 px) keeps the full app', async () => {
    const tc = await browser.newContext({
      viewport: { width: 768, height: 1024 },
      locale: 'en-GB',
      timezoneId: 'UTC',
      storageState: { cookies: (await ctx.storageState()).cookies, origins: [] },
    });
    const tp = await tc.newPage();
    await tp.goto(base);
    await tp.locator('nav.side').waitFor();
    expect((await tp.locator('.phone').count()) === 0, 'the phone layout on a tablet');
    await tc.close();
  });

  // the builder's page (0.50) is not part of the package: it runs from the repository, on PANOPTICA's own computer
  if (!CORE)
    await step('the builder’s page makes a licence, keeps it in the list and gives it again', async () => {
      const bport = await freePort(),
        pub = join(tmp, 'builder-pub.pem'),
        list = join(tmp, 'issued');
      writeFileSync(pub, testKey.publicKey.export({ type: 'spki', format: 'pem' }));
      const ui = spawn(
        process.execPath,
        [join(root, 'tools/builder/ui.mjs'), '--port', String(bport), '--no-open', '--pub', pub],
        { env: { ...process.env, PANOPTICA_BUILDER_SETTINGS: join(tmp, 'builder.json') }, stdio: 'ignore' },
      );
      try {
        const bp = await ctx.newPage();
        bp.setDefaultTimeout(10_000);
        bp.on('pageerror', (e) => errors.push(e.message));
        for (let i = 0; ; i++) {
          try {
            await bp.goto(`http://127.0.0.1:${bport}/`);
            break;
          } catch {
            if (i > 120) throw new Error('the builder’s page did not start');
            await new Promise((r) => setTimeout(r, 250));
          }
        }
        await bp.getByRole('heading', { name: 'Where to keep the list of licences' }).waitFor();
        await bp.getByLabel('Folder').fill(list);
        await bp.getByRole('button', { name: 'Use this folder' }).click();
        await bp.getByText('No licences yet').waitFor();
        await bp.getByRole('button', { name: 'New lab' }).first().click();
        const dlg = bp.getByRole('dialog', { name: 'New lab' });
        await dlg.getByLabel('Full name').fill('Browser Builder Laboratory');
        await dlg.getByLabel('Acronym (optional)').fill('BBL');
        await dlg.getByRole('button', { name: 'Make licence' }).click();
        await dlg.getByText('Choose the signing key file.').waitFor();
        await dlg.locator('input[type=file]').setInputFiles({
          name: 'signing.pem',
          mimeType: 'application/x-pem-file',
          buffer: Buffer.from(testKey.privateKey.export({ type: 'pkcs8', format: 'pem' })),
        });
        await dlg.getByRole('button', { name: 'Make licence' }).click();
        const made = bp.getByRole('dialog', { name: 'Licence made' });
        expect(
          /^[2-9A-HJKMNP-Z]{4}(-[2-9A-HJKMNP-Z]{4}){3}$/.test(await made.locator('.b-code code').innerText()),
          'no setup code is shown for the new lab',
        );
        const [dl] = await Promise.all([
          bp.waitForEvent('download'),
          made.getByRole('link', { name: 'Download licence' }).click(),
        ]);
        expect(dl.suggestedFilename() === 'licence.json', 'the licence does not download as licence.json');
        await made.getByRole('button', { name: 'Done' }).click();
        const row = bp.locator('.b-list tbody').filter({ hasText: 'Browser Builder Laboratory' });
        await row.getByText('Up to 10 people').waitFor();
        // an upgrade: a new licence for the same lab, the earlier one still there to download
        await row.getByRole('button', { name: 'New licence' }).click();
        const up = bp.getByRole('dialog', { name: 'New licence for BBL' });
        await up.getByRole('tab', { name: 'Up to 50' }).click();
        await up.locator('input[type=file]').setInputFiles({
          name: 'signing.pem',
          mimeType: 'application/x-pem-file',
          buffer: Buffer.from(testKey.privateKey.export({ type: 'pkcs8', format: 'pem' })),
        });
        await up.getByRole('button', { name: 'Make licence' }).click();
        await bp.getByRole('dialog', { name: 'Licence made' }).getByText('No setup code').waitFor();
        await bp.getByRole('dialog', { name: 'Licence made' }).getByRole('button', { name: 'Done' }).click();
        await row.getByText('Up to 50 people').waitFor();
        await row.getByRole('button', { name: 'Show 1 earlier' }).click();
        await row.locator('tr.b-earlier').getByRole('link', { name: 'Download licence' }).waitFor();
        expect((await bp.locator('.b-list tbody').count()) === 1, 'the upgrade made a second lab');
        // on a phone the list fits the screen
        await bp.setViewportSize({ width: 390, height: 844 });
        expect(
          await bp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          'the list is wider than a phone',
        );
        await bp.close();
      } finally {
        ui.kill();
      }
    });

  console.log(`All ${passed} browser flows passed`);
  await browser.close();
  srv.kill();
  gh.close();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
} catch (e) {
  console.log('FAILED');
  console.error(e.message);
  mkdirSync(join(root, 'out'), { recursive: true });
  await page.screenshot({ path: join(root, 'out/browser-failure.png'), fullPage: true }).catch(() => {});
  if (errors.length) console.error('page errors:', errors.join('\n'));
  // what is on top (a window in the way is the usual cause), and where the app is
  const over = await page
    .locator('.scrim')
    .allInnerTexts()
    .catch(() => []);
  if (over.length) console.error('open windows:', over.map((t) => t.slice(0, 200).replace(/\s+/g, ' ')).join(' | '));
  console.error('address:', page.url());
  console.error('----- server log (last lines)\n' + log.split('\n').slice(-30).join('\n'));
  await browser.close();
  srv.kill();
  gh.close();
  process.exit(1);
}
