const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const db = require('../database/db');

// The Auditor and the Manager (owner 2026-12-09). Posting stopped on 28 Nov and
// the panel went unreachable on 4 Dec, and nobody told the owner: the Agent
// Fleet lights only showed on a page nobody had open. This file is the part
// that tells him.
//
//   Auditor - every 5 minutes: every light on the Agent Fleet page, plus what
//             that page cannot see from inside the app - the public addresses
//             (panel API, Samantha's chat, sams.ge, the portal), the scheduled
//             jobs on the hosting account, the portal's nightly backup, whether
//             anything was posted lately, and the outside watcher on GitHub.
//             Puts missing scheduled jobs back and restarts Samantha by itself.
//             Texts the owner when something stops, once more each day it stays
//             stopped, and when it is fixed.
//   Manager - texts the owner a short report every morning at 09:00.
//
// Texts go through ubill.ge (Sam's sender "Sams"), plain Latin letters so one
// text holds 160 characters. Quiet 23:00-08:00 Tbilisi: anything found at night
// waits for the morning. At most 12 texts a day. Runs only on the server
// (Linux); on a PC it stays off.

const MIN = 60e3;
const HOUR = 3600e3;
const DAY = 86400e3;
const TBILISI_MS = 4 * HOUR; // Georgia keeps UTC+4 all year

const EVERY_MS = 5 * MIN;
const FIRST_AFTER_MS = 3 * MIN; // let the other services start first
const CONFIRM_ROUNDS = 2; // a problem must be seen twice in a row (10 min) before a text
const QUIET_FROM = 23;
const QUIET_UNTIL = 8;
const BRIEF_HOUR = 9;
const MAX_TEXTS_PER_DAY = 12;
const REMIND_MS = { red: DAY, amber: 2 * DAY };
const SEND_RETRY_MS = 30 * MIN;
const POSTING_STALE_MS = 26 * HOUR;
const BACKUP_STALE_MS = 30 * HOUR;
const GITHUB_EVERY_MS = HOUR;
// The outside watcher is booked every 30 minutes, but GitHub starts scheduled
// jobs late or skips them when it is busy: in Dec 2026 it ran every 13-17 hours.
const GITHUB_LATE_MS = 2 * DAY;
const TEXT_MAX = 600; // about 4 texts' worth; the rest is on the Agent Fleet page

// Amber lights worth a text: left alone, each of them stops posts.
const TEXT_AMBER = new Set(['switch', 'review', 'schedule', 'publisher', 'worker', 'autopilot',
  'pf_instagram', 'pf_facebook_page', 'pf_tiktok', 'pf_youtube']);
const OWN_ROWS = new Set(['auditor', 'manager']);

const HOME = os.homedir();
const CFG = {
  apiUrl: (process.env.WATCHDOG_API_URL || 'https://api.sams-social-system.sams.ge').replace(/\/+$/, ''),
  samanthaLocal: process.env.WATCHDOG_SAMANTHA_LOCAL || 'http://127.0.0.1:3001/health',
  samanthaPublic: process.env.WATCHDOG_SAMANTHA_PUBLIC || 'https://sams.ge/chat-api/health',
  samanthaDir: process.env.WATCHDOG_SAMANTHA_DIR || path.join(HOME, 'sams-chat-backend'),
  siteUrl: process.env.WATCHDOG_SITE_URL || 'https://sams.ge/',
  portalUrl: process.env.WATCHDOG_PORTAL_URL || 'https://training.sams.ge/',
  portalBackups: process.env.WATCHDOG_PORTAL_BACKUPS || path.join(HOME, 'portal', 'storage', 'backups'),
  githubRepo: process.env.WATCHDOG_GITHUB_REPO || 'samspizzaltd/sams-social-system',
  githubWorkflow: process.env.WATCHDOG_GITHUB_WORKFLOW || 'watch.yml',
  cronRepair: String(process.env.WATCHDOG_CRON_REPAIR || 'true').toLowerCase() !== 'false'
};
const STATE_DIR = process.env.WATCHDOG_STATE_DIR || path.join(__dirname, '..', '..', 'state');
const STATE_FILE = path.join(STATE_DIR, 'watchdog.json');

// The scheduled jobs the hosting account must always have (memory: samsge-crontab).
function requiredJobs() {
  return [
    { name: 'social system restart', match: '/api.sams-social-system.sams.ge/keepalive.sh',
      line: '*/5 * * * * /bin/bash ' + HOME + '/api.sams-social-system.sams.ge/keepalive.sh' },
    { name: 'Samantha restart', match: 'sams-chat-backend && /bin/bash keepalive.sh',
      line: '*/5 * * * * cd ' + HOME + '/sams-chat-backend && /bin/bash keepalive.sh > /dev/null 2>&1' },
    { name: 'portal jobs', match: 'artisan schedule:run',
      line: '* * * * * cd ' + HOME + '/portal && /opt/cpanel/ea-php83/root/usr/bin/php artisan schedule:run > /dev/null 2>&1' }
  ];
}

// ---------- what the outside world is, for tests to replace ----------

const deps = {
  now: () => Date.now(),
  report: (opts) => require('./fleet').report(opts),
  query: (sql, params) => db.query(sql, params || []),
  fetch: (url, opts) => fetch(url, opts),
  run: (cmd, args, opts) => new Promise((resolve) => {
    execFile(cmd, args, { timeout: 20e3, ...(opts || {}) }, (err, stdout, stderr) =>
      resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  }),
  restart: (dir) => {
    const p = spawn('/bin/bash', ['keepalive.sh'], { cwd: dir, detached: true, stdio: 'ignore' });
    p.on('error', () => {});
    p.unref();
  },
  readdir: (dir) => fs.readdirSync(dir),
  exists: (p) => fs.existsSync(p),
  writeFile: (p, s) => fs.writeFileSync(p, s),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  env: process.env,
  log: (msg) => console.log('[watchdog] ' + msg)
};

// ---------- small helpers ----------

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const pl = (n, one, many) => n + ' ' + (n === 1 ? one : (many || one + 's'));
const clip = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join('');
};
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const tb = (ms) => new Date(ms + TBILISI_MS); // read with getUTC*
const tbDay = (ms) => tb(ms).toISOString().slice(0, 10);
const tbHour = (ms) => tb(ms).getUTCHours();
const isQuiet = (ms) => { const h = tbHour(ms); return h >= QUIET_FROM || h < QUIET_UNTIL; };

// "today 12:16", "Sat 28 Nov 18:30" - Tbilisi time
function when(ms, now) {
  const d = tb(ms);
  const n = tb(now);
  const hm = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  const days = Math.round((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) -
    Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate())) / DAY);
  if (days === 0) return 'today ' + hm;
  if (days === -1) return 'yesterday ' + hm;
  return DAYS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + hm;
}
function dur(ms) {
  const h = Math.round(ms / HOUR);
  if (h < 48) return pl(Math.max(h, 1), 'hour');
  return pl(Math.round(ms / DAY), 'day');
}

// Texts stay in plain Latin letters: one Georgian or curly character would
// switch the whole text to the 70-character format and double the cost.
function ascii(s) {
  return String(s == null ? '' : s)
    .replace(/[…]/g, '...').replace(/[·•]/g, '-').replace(/[→]/g, '>').replace(/[—–]/g, '-')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ').trim();
}

// 555123456 / +995 555 12 34 56 / 995555123456 -> 995555123456 (ubill wants digits, no +)
function phones(env) {
  const raw = String(env.WATCHDOG_SMS_TO || env.OWNER_NOTIFY_PHONE || '');
  const out = [];
  for (const part of raw.split(',')) {
    let d = part.replace(/\D/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    if (/^5\d{8}$/.test(d)) d = '995' + d;
    if (/^9955\d{8}$/.test(d) && !out.includes(d)) out.push(d);
  }
  return out;
}

function smsReady(env) {
  return !!(env.UBILL_API_KEY && phones(env).length);
}

// ---------- state (a small file next to the code; survives restarts and deploys) ----------

function freshState() {
  return {
    issues: {}, // open problems: key -> { level, text, action, firstSeen, lastSeen, rounds, notifiedAt, remindedAt }
    fixed: [], // problems that were texted and are now fixed - waiting to be announced
    events: [], // things done by itself: { at, text, text_now }
    lastRunAt: null,
    lastError: null,
    lastFindings: [],
    texts: { day: null, count: 0, last: null, retryAt: 0 },
    brief: { day: null, at: null, text: null },
    // setUp null = not checked yet; workflowState is GitHub's own word ('active', 'disabled_inactivity', ...)
    github: { checkedAt: 0, setUp: null, workflowState: null, lastRunAt: null, lastConclusion: null, error: null }
  };
}
let state = freshState();
let loaded = false;

function load() {
  if (loaded) return;
  loaded = true;
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    state = { ...freshState(), ...s, texts: { ...freshState().texts, ...(s.texts || {}) },
      brief: { ...freshState().brief, ...(s.brief || {}) }, github: { ...freshState().github, ...(s.github || {}) } };
  } catch {
    state = freshState();
  }
}
function save() {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    deps.log('could not save state: ' + err.message);
  }
}

// ---------- the checks ----------

function issue(key, level, text, action, opts) {
  return { key, level, text: clip(text, 220), action: action ? clip(action, 140) : null, textAmber: !!(opts && opts.textAmber) };
}

async function probe(url, good) {
  try {
    const r = await deps.fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15e3), headers: { 'User-Agent': 'sams-watchdog/1' } });
    const body = await r.text();
    let j = null;
    try { j = JSON.parse(body); } catch { /* not JSON */ }
    return good(r.status, j) ? { ok: true, status: r.status } : { ok: false, status: r.status, why: 'answer HTTP ' + r.status };
  } catch (err) {
    return { ok: false, status: null, why: err && err.name === 'TimeoutError' ? 'no answer in 15 s' : 'no answer (' + clip(err && err.message, 60) + ')' };
  }
}

function lightsOf(rep) {
  const byId = {};
  for (const ph of (rep && rep.phases) || []) for (const a of ph.agents) byId[a.id] = a;
  return byId;
}

function fleetIssues(rep, found) {
  for (const ph of rep.phases || []) {
    for (const a of ph.agents) {
      if (OWN_ROWS.has(a.id)) continue;
      if (a.light === 'red') found.push(issue('fleet:' + a.id, 'red', a.name + ': ' + a.status, a.action));
      else if (a.light === 'amber') found.push(issue('fleet:' + a.id, 'amber', a.name + ': ' + a.status, a.action, { textAmber: TEXT_AMBER.has(a.id) }));
    }
  }
}

async function checkPosting(rep, now, found, silent) {
  const lights = lightsOf(rep);
  if (!lights.switch || lights.switch.light !== 'green') {
    silent.add('posting:stale'); // the switch's own text says it: no "fixed" for this one
    return;
  }
  const r = await deps.query("SELECT UNIX_TIMESTAMP(MAX(published_at)) * 1000 AS t FROM publish_queue WHERE status = 'published'");
  const t = num(r && r[0] && r[0].t);
  if (t === null || now - t <= POSTING_STALE_MS) return;
  // Not stopped while a post is booked to go out within a day (reposts go out
  // once a day, so a gap of more than a day can be normal). A booked post that
  // is more than 30 minutes late does not count - then posting IS stuck.
  const soon = await deps.query(
    "SELECT COUNT(*) AS soon FROM publish_queue WHERE status = 'approved_publishing' AND scheduled_at BETWEEN ? AND ?",
    [now - 30 * MIN, now + DAY]);
  if (num(soon && soon[0] && soon[0].soon)) return;
  const why = ['schedule', 'review', 'worker', 'autopilot', 'publisher', 'pf_instagram', 'pf_facebook_page', 'pf_tiktok', 'pf_youtube']
    .map((id) => lights[id]).find((a) => a && (a.light === 'red' || a.light === 'amber'));
  found.push(issue('posting:stale', 'red', 'Nothing has been posted for ' + dur(now - t) + ' (last post ' + when(t, now) + ')',
    why ? 'Why: ' + why.name + ' - ' + why.status : 'See the Agent Fleet page'));
}

async function checkAddresses(found, events, now) {
  const api = await probe(CFG.apiUrl + '/health', (s, j) => s === 200 && j && j.status === 'ok');
  if (!api.ok) {
    found.push(issue('route:api', 'red', "The panel's address does not reach the server (" + api.why + ') - the panel and the PC worker are cut off',
      'Check the PHP route: forward.php and .htaccess in the api.sams-social-system.sams.ge folder'));
  }
  let local = await probe(CFG.samanthaLocal, (s, j) => s === 200 && j && j.ok === true);
  if (!local.ok && deps.exists(path.join(CFG.samanthaDir, 'keepalive.sh'))) {
    deps.restart(CFG.samanthaDir);
    await deps.sleep(10e3);
    local = await probe(CFG.samanthaLocal, (s, j) => s === 200 && j && j.ok === true);
    if (local.ok) events.push({ at: now, text: 'Samantha (the sams.ge chat) had stopped and was restarted by itself', textNow: false });
  }
  if (!local.ok) {
    found.push(issue('samantha:down', 'red', 'Samantha (the sams.ge chat) is not running and did not restart (' + local.why + ')',
      'Run keepalive.sh in the sams-chat-backend folder and read its keepalive.log'));
  } else {
    const pub = await probe(CFG.samanthaPublic, (s, j) => s === 200 && j && j.ok === true);
    if (!pub.ok) {
      found.push(issue('route:chat', 'red', 'The sams.ge chat does not reach Samantha (' + pub.why + ')',
        'Check the PHP route: chat-forward.php and .htaccess in public_html'));
    }
  }
  const site = await probe(CFG.siteUrl, (s) => s === 200);
  if (!site.ok) found.push(issue('site:sams', 'red', 'sams.ge is not answering (' + site.why + ')', 'Check the hosting (cPanel)'));
  const portal = await probe(CFG.portalUrl, (s) => s >= 200 && s < 400);
  if (!portal.ok) found.push(issue('site:portal', 'red', 'training.sams.ge (the portal) is not answering (' + portal.why + ')', 'Check the portal in cPanel'));
}

function cronLines(out) {
  return out.split('\n').map((s) => s.replace(/\r$/, '')).filter((s) => s.trim() !== '');
}

async function checkCron(found, events, now) {
  const l = await deps.run('crontab', ['-l']);
  let lines;
  if (l.err) {
    if (!/no crontab/i.test(l.stderr)) {
      found.push(issue('cron:check', 'amber', 'Could not read the scheduled jobs: ' + clip(l.stderr || (l.err && l.err.message), 100)));
      return;
    }
    lines = [];
  } else {
    lines = cronLines(l.stdout);
  }
  const active = lines.filter((x) => !x.trim().startsWith('#'));
  const missing = requiredJobs().filter((j) => !active.some((x) => x.includes(j.match)));
  if (!missing.length) return;
  const names = missing.map((j) => j.name).join(', ');
  if (!CFG.cronRepair) {
    found.push(issue('cron:missing', 'red', 'Scheduled jobs missing: ' + names, 'Put them back (memory note samsge-crontab)'));
    return;
  }
  // Install the whole list from a file - never through a pipe (two jobs lists
  // were lost that way on this host, 7 Oct and 9 Dec 2026).
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const file = path.join(STATE_DIR, 'crontab.next');
  deps.writeFile(file, lines.concat(missing.map((j) => j.line)).join('\n') + '\n');
  const w = await deps.run('crontab', [file]);
  const v = await deps.run('crontab', ['-l']);
  const after = v.err ? [] : cronLines(v.stdout);
  const ok = !w.err && missing.every((j) => after.some((x) => x.includes(j.match))) && lines.every((x) => after.includes(x));
  if (ok) {
    events.push({ at: now, text: 'Scheduled jobs were missing (' + names + ') and were put back by themselves', textNow: true });
  } else {
    found.push(issue('cron:missing', 'red', 'Scheduled jobs are missing (' + names + ') and could not be put back',
      'Put them back in the cPanel Terminal (memory note samsge-crontab)'));
  }
}

function stampTime(name) {
  const m = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})$/.exec(name);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - TBILISI_MS : null;
}

function checkPortalBackup(found, now) {
  let names;
  try {
    names = deps.readdir(CFG.portalBackups);
  } catch {
    found.push(issue('portal:backup', 'amber', "The portal's backup folder cannot be read", null, { textAmber: true }));
    return;
  }
  const times = names.map(stampTime).filter((t) => t !== null);
  const last = times.length ? Math.max(...times) : null;
  if (last === null || now - last > BACKUP_STALE_MS) {
    found.push(issue('portal:backup', 'amber', "The portal's nightly backup has not run since " + (last ? when(last, now) : 'ever'),
      'It runs at 03:15 with the portal jobs - check the scheduled jobs', { textAmber: true }));
  }
}

// The outside watcher on GitHub. Only a workflow GitHub has switched OFF is
// worth a text (GitHub does that after 60 days without a commit, and the owner
// fixes it with one click). GitHub starting it late is not something the owner
// can fix, so that shows on the Agent Fleet page only, and only after 2 days.
// (Until 12 Dec a 3-hour rule texted "has stopped - Enable workflow" while the
// workflow was on and GitHub was merely late.)
async function checkGithub(found, now) {
  const g = state.github;
  if (g.setUp === null || now - (g.checkedAt || 0) >= GITHUB_EVERY_MS) {
    g.checkedAt = now;
    const base = 'https://api.github.com/repos/' + CFG.githubRepo + '/actions/workflows/' + CFG.githubWorkflow;
    const get = (url) => deps.fetch(url, { signal: AbortSignal.timeout(15e3), headers: { 'User-Agent': 'sams-watchdog/1', Accept: 'application/vnd.github+json' } });
    try {
      const r = await get(base);
      if (r.status === 404) {
        g.setUp = false;
        g.error = null;
      } else if (r.ok) {
        const wf = await r.json();
        g.setUp = true;
        g.workflowState = (wf && wf.state) || null;
        g.error = null;
        const rr = await get(base + '/runs?per_page=1');
        if (rr.ok) {
          const j = await rr.json();
          const run = j && j.workflow_runs && j.workflow_runs[0];
          const t = run ? Date.parse(run.created_at) : NaN;
          if (Number.isFinite(t)) {
            g.lastRunAt = t;
            g.lastConclusion = run.conclusion || null;
          }
        }
      } else {
        g.error = 'GitHub answered HTTP ' + r.status; // keep the last verdict
      }
    } catch (err) {
      g.error = 'GitHub not reachable: ' + clip(err && err.message, 60);
    }
  }
  const problem = githubIssue(now);
  if (problem) found.push(problem);
}

// Worked out each time from the stored facts, so "today" stays true after midnight.
function githubIssue(now) {
  const g = state.github;
  if (!g.setUp) return null;
  if (g.workflowState && g.workflowState !== 'active') {
    return issue('watcher:github', 'amber', 'GitHub has switched the outside watcher off (' + g.workflowState.replace(/_/g, ' ') + ')',
      'GitHub > sams-social-system > Actions > Outside watcher > Enable workflow', { textAmber: true });
  }
  if (!g.lastRunAt) return issue('watcher:github', 'amber', 'GitHub has not started the outside watcher yet - it is switched on', null);
  if (now - g.lastRunAt > GITHUB_LATE_MS) {
    return issue('watcher:github', 'amber', 'GitHub has not started the outside watcher for ' + dur(now - g.lastRunAt) +
      ' (last run ' + when(g.lastRunAt, now) + ') - it is switched on; GitHub starts it late when busy', null);
  }
  return null;
}

function githubNote(now) {
  const g = state.github;
  if (g.setUp === false) return 'not set up on GitHub yet';
  if (g.setUp === null) return g.error || null;
  const parts = [];
  if (g.workflowState && g.workflowState !== 'active') parts.push('switched OFF on GitHub (' + g.workflowState.replace(/_/g, ' ') + ')');
  parts.push(g.lastRunAt ? 'last run ' + when(g.lastRunAt, now) + (g.lastConclusion ? ' (' + g.lastConclusion + ')' : '') : 'no runs yet');
  if (g.workflowState === 'active') parts.push('GitHub starts it every few hours, not every 30 minutes');
  if (g.error) parts.push(g.error);
  return parts.join(' - ');
}

// ---------- who hears what ----------

// Pure: compares what this round found with what was open, and says what to
// tell the owner. Nothing is marked as told here - that happens only after a
// text actually went out.
function planRound(prev, found, now, quiet, silent) {
  const issues = {};
  const fixed = prev.fixed.slice();
  const tell = { fresh: [], still: [], fixed: [] };
  for (const f of found) {
    const old = prev.issues[f.key] || fixed.find((x) => x.key === f.key) || null;
    if (old && !prev.issues[f.key]) fixed.splice(fixed.indexOf(old), 1); // back again before "fixed" was sent
    const it = old
      ? { ...old, level: f.level, text: f.text, action: f.action, textAmber: f.textAmber, lastSeen: now, rounds: (prev.issues[f.key] ? old.rounds || 0 : 0) + 1 }
      : { key: f.key, level: f.level, text: f.text, action: f.action, textAmber: f.textAmber, firstSeen: now, lastSeen: now, rounds: 1, notifiedAt: null, remindedAt: null };
    delete it.fixedAt;
    issues[f.key] = it;
    if (quiet || !(it.level === 'red' || it.textAmber)) continue;
    if (!it.notifiedAt) {
      if (it.rounds >= CONFIRM_ROUNDS) tell.fresh.push(it);
    } else if (now - (it.remindedAt || it.notifiedAt) >= REMIND_MS[it.level === 'red' ? 'red' : 'amber']) {
      tell.still.push(it);
    }
  }
  for (const key of Object.keys(prev.issues)) {
    if (issues[key]) continue;
    const old = prev.issues[key];
    if (silent && silent.has(key)) continue; // covered by another text (e.g. the master switch is OFF)
    if (old.notifiedAt) fixed.push({ ...old, fixedAt: now }); // the owner was told it broke - tell him it is fixed
  }
  if (!quiet) tell.fixed = fixed.slice();
  return { issues, fixed, tell };
}

function line(it) {
  return it.text + (it.action ? ' Do: ' + it.action : '');
}

function composeAlert(tell, events) {
  const parts = [];
  for (const it of tell.fresh) parts.push('PROBLEM: ' + line(it));
  for (const e of events) parts.push('DONE BY ITSELF: ' + e.text);
  for (const it of tell.still) parts.push('STILL: ' + line(it) + ' (since ' + it.sinceText + ')');
  for (const it of tell.fixed) parts.push('FIXED: ' + it.text);
  if (!parts.length) return null;
  const head = "Sam's social: ";
  const tail = ' More: panel > Agent Fleet.';
  let body = '';
  let shown = 0;
  for (const p of parts) {
    const next = (body ? body + ' | ' : '') + ascii(p);
    if ((head + next + tail).length > TEXT_MAX && shown > 0) break;
    body = next;
    shown++;
  }
  if (shown < parts.length) body += ' | +' + (parts.length - shown) + ' more';
  return ascii(head + body + tail).slice(0, TEXT_MAX + 40);
}

async function composeBrief(rep, now, openIssues, notes) {
  const lights = lightsOf(rep);
  const d = tb(now);
  const today0 = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - TBILISI_MS;
  const y0 = today0 - DAY;
  const NAMES = { instagram: 'Instagram', facebook_page: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube' };
  const parts = [];
  parts.push("Sam's social, " + DAYS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ':');
  if (lights.switch && lights.switch.light !== 'green') parts.push('MASTER SWITCH IS OFF - nothing is posted.');
  const posted = (await deps.query(
    "SELECT platform, COUNT(*) AS n FROM publish_queue WHERE status = 'published' AND published_at >= FROM_UNIXTIME(?) AND published_at < FROM_UNIXTIME(?) GROUP BY platform",
    [Math.floor(y0 / 1000), Math.floor(today0 / 1000)])) || [];
  const total = posted.reduce((s, r) => s + (num(r.n) || 0), 0);
  if (total) {
    parts.push('Yesterday ' + pl(total, 'post') + ' (' + posted.map((r) => (NAMES[r.platform] || r.platform) + ' ' + r.n).join(', ') + ').');
  } else {
    const last = (await deps.query("SELECT UNIX_TIMESTAMP(MAX(published_at)) * 1000 AS t FROM publish_queue WHERE status = 'published'")) || [];
    const t = num(last[0] && last[0].t);
    parts.push('Yesterday NO posts' + (t ? ' (last post ' + when(t, now) + ').' : '.'));
  }
  const booked = ((await deps.query(
    "SELECT COUNT(*) AS n, UNIX_TIMESTAMP(MAX(scheduled_at)) * 1000 AS until FROM publish_queue WHERE status = 'approved_publishing'")) || [])[0];
  const nb = num(booked && booked.n) || 0;
  parts.push(nb ? 'Booked: ' + pl(nb, 'post') + (num(booked.until) && num(booked.until) > now ? ', until ' + when(num(booked.until), now) : '') + '.' : 'Booked: nothing.');
  const wait = ((await deps.query(
    "SELECT COUNT(DISTINCT COALESCE(prep_media_id, media_id)) AS n FROM publish_queue WHERE status = 'pending_review'")) || [])[0];
  const nw = num(wait && wait.n) || 0;
  parts.push(nw ? 'Waiting for your review: ' + pl(nw, 'video') + '.' : 'Nothing waiting for your review.');
  const problems = openIssues.filter((it) => it.level === 'red' || it.textAmber);
  if (problems.length) {
    parts.push('Problems (' + problems.length + '): ' + problems.slice(0, 3).map((it) => it.text).join('; ') + (problems.length > 3 ? '; ...' : '') + '.');
  } else {
    parts.push('Problems: none.');
  }
  if (notes.length) parts.push('Done by itself: ' + notes.map((e) => e.text).join('; ') + '.');
  return ascii(parts.join(' ')).slice(0, TEXT_MAX);
}

async function sendText(text) {
  const env = deps.env;
  const to = phones(env);
  if (!env.UBILL_API_KEY || !to.length) return { ok: false, why: 'texts are not set up on the server (UBILL_API_KEY / OWNER_NOTIFY_PHONE)' };
  const base = String(env.UBILL_BASE_URL || 'https://api.ubill.dev/v1').replace(/\/+$/, '');
  const brandID = num(env.WATCHDOG_UBILL_BRAND_ID) || num(env.UBILL_BRAND_ID) || 6;
  try {
    // ubill reads the key from the header on some endpoints and the query on
    // others - it goes both ways (skill ubill-sms).
    const r = await deps.fetch(base + '/sms/send?key=' + encodeURIComponent(env.UBILL_API_KEY), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', key: env.UBILL_API_KEY },
      body: JSON.stringify({ brandID, numbers: to.map(Number), text, stopList: false, otp: false }),
      signal: AbortSignal.timeout(20e3)
    });
    let j = null;
    try { j = await r.json(); } catch { /* not JSON */ }
    const statusID = j ? num(j.statusID) : null;
    if (r.ok && statusID === 0) return { ok: true, smsID: j.smsID || null };
    return { ok: false, why: 'ubill answered HTTP ' + r.status + (statusID !== null ? ', statusID ' + statusID : '') + (j && j.message ? ' (' + clip(j.message, 60) + ')' : '') };
  } catch (err) {
    return { ok: false, why: 'ubill not reachable: ' + clip(err && err.message, 80) };
  }
}

function canText(now) {
  const day = tbDay(now);
  if (state.texts.day !== day) state.texts = { ...state.texts, day, count: 0 };
  return state.texts.count < MAX_TEXTS_PER_DAY && now >= (state.texts.retryAt || 0);
}

async function text(kind, body, now) {
  const r = await sendText(body);
  state.texts.last = { at: now, kind, ok: r.ok, why: r.ok ? null : r.why, chars: body.length };
  if (r.ok) {
    state.texts.count++;
    state.texts.retryAt = 0;
    deps.log('texted the owner (' + kind + ', ' + body.length + ' chars)');
  } else {
    state.texts.retryAt = now + SEND_RETRY_MS;
    deps.log('could not text the owner: ' + r.why);
  }
  return r.ok;
}

// ---------- one round ----------

let busy = false;

async function tick() {
  if (busy) return { skipped: 'already running' };
  busy = true;
  load();
  const now = deps.now();
  const found = [];
  const events = [];
  const silent = new Set();
  let rep = null;
  try {
    try {
      rep = await deps.report({ fresh: true });
    } catch (err) {
      found.push(issue('fleet:check', 'red', 'The status check itself failed: ' + err.message, 'Needs a technical look'));
    }
    if (rep) {
      fleetIssues(rep, found);
      await checkPosting(rep, now, found, silent).catch((err) => deps.log('posting check failed: ' + err.message));
    }
    await checkAddresses(found, events, now).catch((err) => deps.log('address check failed: ' + err.message));
    await checkCron(found, events, now).catch((err) => deps.log('cron check failed: ' + err.message));
    checkPortalBackup(found, now);
    await checkGithub(found, now).catch((err) => deps.log('github check failed: ' + err.message));

    state.events = state.events.concat(events);
    const quiet = isQuiet(now);
    const plan = planRound(state, found, now, quiet, silent);
    state.issues = plan.issues;
    state.fixed = plan.fixed;
    state.lastFindings = found.map((f) => ({ key: f.key, level: f.level, text: f.text }));

    const due = state.events.filter((e) => e.textNow);
    for (const it of plan.tell.still) it.sinceText = when(it.firstSeen, now);
    const alert = quiet ? null : composeAlert(plan.tell, due);
    if (alert && canText(now) && await text('alert', alert, now)) {
      for (const it of plan.tell.fresh) state.issues[it.key].notifiedAt = now;
      for (const it of plan.tell.still) state.issues[it.key].remindedAt = now;
      state.fixed = state.fixed.filter((x) => !plan.tell.fixed.includes(x));
      state.events = state.events.filter((e) => !due.includes(e));
    }

    const day = tbDay(now);
    if (rep && !quiet && tbHour(now) >= BRIEF_HOUR && state.brief.day !== day && canText(now)) {
      const notes = state.events.filter((e) => !e.textNow);
      const brief = await composeBrief(rep, now, Object.values(state.issues), notes);
      if (await text('daily report', brief, now)) {
        state.brief = { day, at: now, text: brief };
        state.events = state.events.filter((e) => !notes.includes(e));
        // the report named the open problems - no separate text for them
        for (const it of Object.values(state.issues)) {
          if ((it.level === 'red' || it.textAmber) && !it.notifiedAt) it.notifiedAt = now;
        }
      }
    }
    state.events = state.events.filter((e) => now - e.at < 3 * DAY); // never pile up
    state.lastError = null;
    return { found: state.lastFindings, texted: state.texts.last };
  } catch (err) {
    state.lastError = err.message;
    deps.log('round failed: ' + err.message);
    return { error: err.message };
  } finally {
    state.lastRunAt = now;
    save();
    busy = false;
  }
}

// Another service tells the owner something through the watchdog (reposts.js:
// "no new videos - past posts that did well wait for your OK"). textNow = in
// the next round's text (after the quiet hours); otherwise in the next daily
// report.
function note(text, opts) {
  load();
  state.events.push({ at: deps.now(), text: String(text), textNow: !!(opts && opts.textNow) });
  save();
}

// ---------- what the panel and the outside watcher see ----------

function enabled() {
  return process.platform === 'linux' && String(deps.env.WATCHDOG_OFF || '').toLowerCase() !== 'true';
}

function status() {
  load();
  return {
    enabled: enabled(),
    texts_ready: smsReady(deps.env),
    every_minutes: EVERY_MS / MIN,
    last_run_at: state.lastRunAt,
    last_error: state.lastError,
    open: Object.values(state.issues).map((it) => ({ key: it.key, level: it.level, text: it.text, action: it.action, since: it.firstSeen, told: !!it.notifiedAt })),
    last_text: state.texts.last,
    texts_today: state.texts.day === tbDay(deps.now()) ? state.texts.count : 0,
    brief: state.brief,
    github: { note: githubNote(deps.now()), last_run_at: state.github.lastRunAt, state: state.github.workflowState || null }
  };
}

// For the outside watcher on GitHub - no details, just "alive and how it looks".
function publicStatus() {
  load();
  const red = Object.values(state.issues).filter((it) => it.level === 'red').length;
  return { watchdog: enabled() ? 'on' : 'off', checked_at: state.lastRunAt ? new Date(state.lastRunAt).toISOString() : null, red };
}

async function testText() {
  load();
  const now = deps.now();
  const last = state.texts.lastTestAt || 0;
  if (now - last < 10 * MIN) return { ok: false, why: 'a test text was sent less than 10 minutes ago' };
  state.texts.lastTestAt = now;
  const ok = await text('test', "Sam's social: test text from your watchdog. It checks everything every 5 minutes and texts you when something stops.", now);
  save();
  return ok ? { ok: true } : { ok: false, why: state.texts.last && state.texts.last.why };
}

let timers = [];
function start() {
  if (!enabled()) {
    deps.log('off (runs on the server only)');
    return;
  }
  load();
  deps.log('on - checks every ' + EVERY_MS / MIN + ' min; texts ' + (smsReady(deps.env) ? 'ready' : 'NOT set up (UBILL_API_KEY / OWNER_NOTIFY_PHONE missing)'));
  timers.push(setTimeout(() => { tick().catch(() => {}); }, FIRST_AFTER_MS));
  timers.push(setInterval(() => { tick().catch(() => {}); }, EVERY_MS));
}

module.exports = {
  start, status, publicStatus, testText, note, runNow: tick, EVERY_MS,
  _deps: deps, _planRound: planRound, _composeAlert: composeAlert, _composeBrief: composeBrief,
  _ascii: ascii, _phones: phones, _stampTime: stampTime, _isQuiet: isQuiet,
  _reset: () => { state = freshState(); loaded = true; busy = false; },
  _state: () => state,
  _stop: () => { for (const t of timers) { clearTimeout(t); clearInterval(t); } timers = []; }
};
