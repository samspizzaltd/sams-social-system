// node --test backend/test   (no network, no texts: every outside call is faked)
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
process.env.WATCHDOG_STATE_DIR = path.join(os.tmpdir(), 'sams-watchdog-test-' + process.pid); // never the real state
const wd = require('../src/services/watchdog');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
// a moment in Tbilisi time (UTC+4) -> epoch ms
const at = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h - 4, mi || 0);

function lights(over) {
  const base = { switch: 'green', schedule: 'green', review: 'green', publisher: 'green', worker: 'grey', montages: 'amber' };
  const all = { ...base, ...(over || {}) };
  const agents = Object.entries(all).map(([id, v]) => {
    const light = typeof v === 'string' ? v : v.light;
    return { id, name: id === 'schedule' ? 'Posts booked ahead' : id, light, status: (v && v.status) || light + ' status', action: (v && v.action) || null };
  });
  return { phases: [{ id: 'oversight', agents: [{ id: 'auditor', name: 'Auditor', light: 'red', status: 'x' }] }, { id: 'p', agents }] };
}

function world(opts) {
  const w = {
    now: at(2026, 12, 10, 10, 0),
    report: lights(),
    texts: [],
    restarts: 0,
    crontab: ['*/5 * * * * /bin/bash /home/samsge/api.sams-social-system.sams.ge/keepalive.sh',
      '*/5 * * * * cd /home/samsge/sams-chat-backend && /bin/bash keepalive.sh > /dev/null 2>&1',
      '* * * * * cd /home/samsge/portal && /opt/cpanel/ea-php83/root/usr/bin/php artisan schedule:run > /dev/null 2>&1'],
    written: null,
    backups: ['20261209_031503', '20261210_031502'],
    lastPost: at(2026, 12, 10, 9, 40),
    up: { api: true, samanthaLocal: true, samanthaPublic: true, site: true, portal: true },
    samanthaComesBack: true,
    ubillOk: true,
    ...(opts || {})
  };
  const json = (status, obj) => ({ status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(obj), json: async () => obj });
  Object.assign(wd._deps, {
    now: () => w.now,
    report: async () => w.report,
    query: async (sql) => {
      if (/MAX\(published_at\)/.test(sql)) return [{ t: w.lastPost }];
      if (/AS soon/.test(sql)) return [{ soon: w.bookedSoon || 0 }];
      if (/GROUP BY platform/.test(sql)) return [{ platform: 'instagram', n: 2 }, { platform: 'youtube', n: 1 }];
      if (/approved_publishing/.test(sql)) return [{ n: 4, until: w.now + 2 * DAY }];
      if (/pending_review/.test(sql)) return [{ n: 1 }];
      return [];
    },
    fetch: async (url, o) => {
      if (url.startsWith('https://api.ubill.dev/v1/sms/send')) {
        const body = JSON.parse(o.body);
        if (!w.ubillOk) return json(200, { statusID: 40, message: 'not enough credit' });
        w.texts.push({ text: body.text, to: body.numbers, brandID: body.brandID, key: o.headers.key, url });
        return json(200, { statusID: 0, smsID: w.texts.length });
      }
      if (url.startsWith('https://api.github.com/')) {
        // w.github: { state: 'active' | 'disabled_inactivity' | ..., lastRun: ms } or { down: true }; none = not set up
        if (!w.github) return json(404, {});
        if (w.github.down) throw new Error('getaddrinfo ENOTFOUND api.github.com');
        const wf = 'https://api.github.com/repos/samspizzaltd/sams-social-system/actions/workflows/watch.yml';
        if (url === wf) return json(200, { state: w.github.state, path: '.github/workflows/watch.yml' });
        if (url === wf + '/runs?per_page=1') {
          return json(200, { workflow_runs: w.github.lastRun ? [{ created_at: new Date(w.github.lastRun).toISOString(), conclusion: 'success' }] : [] });
        }
        throw new Error('unexpected fetch ' + url);
      }
      if (url === 'https://api.sams-social-system.sams.ge/health') return w.up.api ? json(200, { status: 'ok' }) : json(403, {});
      if (url === 'http://127.0.0.1:3001/health') return w.up.samanthaLocal ? json(200, { ok: true }) : json(502, {});
      if (url === 'https://sams.ge/chat-api/health') return w.up.samanthaPublic ? json(200, { ok: true }) : json(403, {});
      if (url === 'https://sams.ge/') return json(w.up.site ? 200 : 500, {});
      if (url === 'https://training.sams.ge/') return json(w.up.portal ? 302 : 503, {});
      throw new Error('unexpected fetch ' + url);
    },
    run: async (cmd, args) => {
      assert.strictEqual(cmd, 'crontab');
      if (args[0] === '-l') return { err: null, stdout: w.crontab.join('\n') + '\n', stderr: '' };
      w.crontab = w.written.trim().split('\n');
      return { err: null, stdout: '', stderr: '' };
    },
    writeFile: (p, s) => { w.written = s; },
    readdir: () => w.backups,
    exists: () => true,
    restart: () => { w.restarts++; if (w.samanthaComesBack) w.up.samanthaLocal = true; },
    sleep: async () => {},
    env: { UBILL_API_KEY: 'test-key', OWNER_NOTIFY_PHONE: '+995 555 12 34 56', UBILL_BRAND_ID: '6' },
    log: () => {}
  });
  wd._reset();
  return w;
}

const run = async (w, minutes) => { const r = await wd.runNow(); w.now += (minutes || 5) * 60e3; return r; };

test('healthy morning: one daily report, nothing else', async () => {
  const w = world();
  await run(w);
  await run(w);
  await run(w);
  assert.strictEqual(w.texts.length, 1);
  const t = w.texts[0].text;
  assert.match(t, /^Sam's social, Thu 10 Dec:/);
  assert.match(t, /Yesterday 3 posts \(Instagram 2, YouTube 1\)\./);
  assert.match(t, /Booked: 4 posts, until /);
  assert.match(t, /Waiting for your review: 1 video\./);
  assert.match(t, /Problems: none\./);
  assert.deepStrictEqual(w.texts[0].to, [995555123456]);
  assert.strictEqual(w.texts[0].brandID, 6);
  assert.strictEqual(w.texts[0].key, 'test-key');
  assert.ok(w.texts[0].url.includes('key=test-key'), 'key also in the query');
});

test('a problem is texted once after two rounds, reminded after a day, and its fix is texted', async () => {
  const w = world();
  await run(w); // daily report
  w.texts.length = 0;
  w.report = lights({ schedule: { light: 'red', status: 'Nothing booked - the last post went out Sat 28 Nov 18:30', action: 'Upload new videos or clips in the Media Library' } });
  await run(w);
  assert.strictEqual(w.texts.length, 0, 'not after one round');
  await run(w);
  assert.strictEqual(w.texts.length, 1);
  assert.match(w.texts[0].text, /PROBLEM: Posts booked ahead: Nothing booked - the last post went out Sat 28 Nov 18:30 Do: Upload new videos/);
  await run(w);
  await run(w);
  assert.strictEqual(w.texts.length, 1, 'no repeats');
  w.now += DAY;
  await run(w);
  assert.strictEqual(w.texts.length, 3, 'reminder + next daily report');
  assert.ok(w.texts.some((x) => /STILL: Posts booked ahead/.test(x.text)));
  w.report = lights();
  await run(w);
  assert.match(w.texts[w.texts.length - 1].text, /FIXED: Posts booked ahead/);
  const n = w.texts.length;
  await run(w);
  assert.strictEqual(w.texts.length, n, 'fixed is told once');
});

test('quiet at night: found at 23:30, texted at 08:00', async () => {
  const w = world({ now: at(2026, 12, 10, 23, 30) });
  w.up.api = false;
  await run(w);
  await run(w);
  await run(w);
  assert.strictEqual(w.texts.length, 0);
  w.now = at(2026, 12, 11, 8, 0);
  await run(w);
  assert.strictEqual(w.texts.length, 1);
  assert.match(w.texts[0].text, /PROBLEM: The panel's address does not reach the server \(answer HTTP 403\)/);
});

test('Samantha stopped: restarted by itself, mentioned in the daily report only', async () => {
  const w = world({ now: at(2026, 12, 10, 8, 30) });
  w.up.samanthaLocal = false;
  await run(w);
  assert.strictEqual(w.restarts, 1);
  assert.strictEqual(w.texts.length, 0);
  w.now = at(2026, 12, 10, 9, 0);
  await run(w);
  assert.strictEqual(w.texts.length, 1);
  assert.match(w.texts[0].text, /Done by itself: Samantha \(the sams\.ge chat\) had stopped and was restarted by itself\./);
});

test('Samantha does not come back: red, texted', async () => {
  const w = world();
  await run(w);
  w.texts.length = 0;
  w.up.samanthaLocal = false;
  w.samanthaComesBack = false;
  await run(w);
  await run(w);
  assert.strictEqual(w.texts.length, 1);
  assert.match(w.texts[0].text, /PROBLEM: Samantha \(the sams\.ge chat\) is not running and did not restart/);
});

test('missing scheduled jobs are put back from a file, keeping every other line, and texted', async () => {
  const w = world();
  await run(w);
  w.texts.length = 0;
  w.crontab = ['MAILTO=""', w.crontab[0]];
  await run(w);
  assert.deepStrictEqual(w.crontab.slice(0, 2), ['MAILTO=""', '*/5 * * * * /bin/bash /home/samsge/api.sams-social-system.sams.ge/keepalive.sh']);
  assert.strictEqual(w.crontab.length, 4);
  assert.ok(w.crontab.some((l) => l.includes('sams-chat-backend && /bin/bash keepalive.sh')));
  assert.ok(w.crontab.some((l) => l.includes('artisan schedule:run')));
  assert.strictEqual(w.texts.length, 1);
  assert.match(w.texts[0].text, /DONE BY ITSELF: Scheduled jobs were missing \(Samantha restart, portal jobs\) and were put back by themselves/);
  await run(w);
  assert.strictEqual(w.texts.length, 1, 'nothing more once they are back');
});

test('posting stopped with the switch ON: red with the reason', async () => {
  const w = world({ lastPost: at(2026, 11, 28, 18, 30) });
  w.report = lights({ schedule: { light: 'red', status: 'Nothing booked', action: 'Upload new videos' } });
  await run(w); // daily report names the problems
  assert.match(w.texts[0].text, /Yesterday 3 posts/);
  assert.match(w.texts[0].text, /Problems \(2\): Posts booked ahead: Nothing booked; Nothing has been posted for 12 days \(last post Sat 28 Nov 18:30\)\./);
  await run(w);
  await run(w);
  assert.strictEqual(w.texts.length, 1, 'the report already told him - no second text for the same problems');
});

test('posting gap of more than a day is fine while a post is booked to go out within a day', async () => {
  const w = world({ lastPost: at(2026, 12, 9, 9, 40), bookedSoon: 1 }); // last post 2 days before "now" below
  w.now = at(2026, 12, 11, 10, 0);
  await run(w);
  assert.doesNotMatch(w.texts[0].text, /Nothing has been posted/);
  w.bookedSoon = 0;
  await run(w);
  await run(w);
  assert.match(w.texts[w.texts.length - 1].text, /PROBLEM: Nothing has been posted for 2 days/);
});

test('another service can text the owner through the watchdog (reposts)', async () => {
  const w = world();
  await run(w); // daily report
  wd.note('No new videos left in the Library, so 1 past post that did well is back in your review', { textNow: true });
  await run(w);
  assert.strictEqual(w.texts.length, 2);
  assert.match(w.texts[1].text, /^Sam's social: DONE BY ITSELF: No new videos left in the Library, so 1 past post that did well is back in your review/);
  await run(w);
  assert.strictEqual(w.texts.length, 2, 'told once');
});

test('portal backup older than 30 hours: amber, texted', async () => {
  const w = world({ backups: ['20261006_031503', '20261007_031503'] });
  await run(w);
  assert.match(w.texts[0].text, /The portal's nightly backup has not run since Wed 7 Oct 03:15/);
});

test('switch OFF: texted (nothing posts), but no "nothing posted" alarm on top', async () => {
  const w = world({ lastPost: at(2026, 11, 28, 18, 30) });
  await run(w);
  w.texts.length = 0;
  w.report = lights({ switch: { light: 'amber', status: 'OFF - nothing is prepared or posted', action: 'Switch it on on the Dashboard' } });
  await run(w);
  await run(w);
  assert.strictEqual(w.texts.length, 1);
  assert.match(w.texts[0].text, /PROBLEM: switch: OFF - nothing is prepared or posted/);
  assert.doesNotMatch(w.texts[0].text, /Nothing has been posted/);
});

test('ubill refuses: nothing marked as told, tried again after 30 minutes', async () => {
  const w = world({ ubillOk: false });
  w.up.site = false;
  await run(w);
  await run(w);
  await run(w);
  assert.strictEqual(w.texts.length, 0);
  assert.match(wd.status().last_text.why, /statusID 40/);
  w.ubillOk = true;
  w.now += 30 * 60e3;
  await run(w);
  assert.ok(w.texts.some((x) => /PROBLEM: sams\.ge is not answering/.test(x.text)));
});

test('never more than 12 texts a day', async () => {
  const w = world();
  for (let i = 0; i < 40; i++) {
    w.up.site = i % 4 < 2; // flapping: broken two rounds, fine two rounds
    await run(w, 31);
  }
  const day = new Set(w.texts.map(() => 1));
  assert.ok(w.texts.length <= 12 + 1, 'got ' + w.texts.length);
  assert.ok(day.size >= 1);
});

test('texts are plain Latin letters and phone numbers are cleaned', () => {
  assert.strictEqual(wd._ascii('Booked · until → Fri… “ok” — სემი'), 'Booked - until > Fri... "ok" -');
  assert.deepStrictEqual(wd._phones({ OWNER_NOTIFY_PHONE: '+995 555 12 34 56, 555123456, 00995 599 11 22 33, 123' }), ['995555123456', '995599112233']);
  assert.deepStrictEqual(wd._phones({ WATCHDOG_SMS_TO: '599112233', OWNER_NOTIFY_PHONE: '555123456' }), ['995599112233']);
  assert.strictEqual(wd._stampTime('20261210_031502'), Date.UTC(2026, 11, 9, 23, 15, 2));
  assert.strictEqual(wd._stampTime('readme.txt'), null);
});

// ---------- the outside watcher on GitHub (12 Dec: a 3-hour rule texted a false "has stopped") ----------

test('outside watcher run late by hours is normal: no problem, and its note stays true after midnight', async () => {
  const w = world({ now: at(2026, 12, 10, 23, 30), github: { state: 'active', lastRun: at(2026, 12, 10, 15, 46) } });
  await run(w);
  await run(w);
  assert.ok(!wd._state().issues['watcher:github'], 'no problem after 8 hours');
  assert.strictEqual(w.texts.length, 0);
  assert.match(wd.status().github.note, /^last run today 15:46 \(success\) - GitHub starts it every few hours, not every 30 minutes$/);
  assert.strictEqual(wd.status().github.state, 'active');
  w.now = at(2026, 12, 11, 0, 20); // no new check from GitHub, only the clock moved on
  assert.match(wd.status().github.note, /^last run yesterday 15:46/);
});

test('outside watcher switched OFF by GitHub: texted, with the click that fixes it', async () => {
  const w = world({ github: { state: 'disabled_inactivity', lastRun: at(2026, 12, 1, 9, 9) } });
  await run(w);
  await run(w);
  const it = wd._state().issues['watcher:github'];
  assert.ok(it && it.notifiedAt, 'open and texted');
  assert.match(it.text, /^GitHub has switched the outside watcher off \(disabled inactivity\)$/);
  assert.match(it.action, /Enable workflow$/);
  assert.ok(w.texts.some((t) => /switched the outside watcher off/.test(t.text)), 'in a text');
});

test('outside watcher not started by GitHub for over 2 days while switched on: on the page only, never texted', async () => {
  const w = world({ github: { state: 'active', lastRun: at(2026, 12, 7, 15, 46) } });
  await run(w); // daily report
  await run(w);
  await run(w);
  const it = wd._state().issues['watcher:github'];
  assert.ok(it, 'open on the Agent Fleet page');
  assert.strictEqual(it.level, 'amber');
  assert.match(it.text, /has not started the outside watcher for 3 days \(last run Mon 7 Dec 15:46\) - it is switched on/);
  assert.strictEqual(it.action, null, 'nothing for the owner to click');
  assert.ok(!it.notifiedAt, 'never texted');
  assert.ok(!w.texts.some((t) => /outside watcher/.test(t.text)), 'not in any text, the daily report included');
});

test('an earlier false "has stopped" text is closed once GitHub shows the watcher on and running', async () => {
  const w = world({ github: { state: 'active', lastRun: at(2026, 12, 10, 7, 46) } });
  await run(w); // daily report
  w.texts.length = 0;
  // what the old rule left in the saved state on the server
  const s = wd._state();
  s.issues['watcher:github'] = { key: 'watcher:github', level: 'amber', text: 'The outside watcher on GitHub has stopped (last run today 15:46 (success))',
    action: 'GitHub > sams-social-system > Actions > Outside watcher > Enable workflow', textAmber: true,
    firstSeen: w.now - 5 * HOUR, lastSeen: w.now - 5 * 60e3, rounds: 50, notifiedAt: w.now - 4 * HOUR, remindedAt: null };
  s.github = { checkedAt: w.now - 10 * 60e3, issue: s.issues['watcher:github'], lastRunAt: at(2026, 12, 10, 7, 46), note: 'last run today 07:46 (success)',
    setUp: null, workflowState: null, lastConclusion: null, error: null };
  await run(w);
  await run(w);
  assert.ok(!wd._state().issues['watcher:github'], 'closed');
  assert.ok(wd._state().github.setUp, 'GitHub asked again straight after the update, not an hour later');
});

test('GitHub not reachable: no alarm, the note says so', async () => {
  const w = world({ github: { down: true } });
  await run(w);
  await run(w);
  assert.ok(!wd._state().issues['watcher:github']);
  assert.match(wd.status().github.note, /^GitHub not reachable: getaddrinfo ENOTFOUND/);
});
