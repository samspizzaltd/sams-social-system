const fs = require('fs');
const path = require('path');
const db = require('../database/db');
const brandConfig = require('./brandConfig');
const autopilot = require('./autopilot');
const scheduler = require('./scheduler');
const claude = require('./claudeClient');
const trendSounds = require('./trendSounds');
const harvest = require('./harvest');
const mediaNamer = require('./mediaNamer');
const montage = require('./montage');
const youtubeCut = require('./youtubeCut');
const dayparts = require('./dayparts');
const publicRoute = require('./publicRoute');
const tiktokBusiness = require('./tiktokBusiness');
const metrics = require('./metrics');
const reposts = require('./reposts');
const housekeeping = require('./housekeeping');
const seo = require('./seo');

// Agent Fleet status lights (owner 2026-12-03: "start with the status lights").
// One light per working part of the system, grouped by phase. Plain checks on
// real state - the database and each service's own status. No AI, no calls to
// the platforms, nothing changes: this file only reads.
//
// green = working | amber = needs a look soon | red = stopped or broken, posts
// are affected | grey = off, or idle on purpose. A phase shows its worst light;
// grey never outranks a colour.

const MIN = 60e3;
const HOUR = 3600e3;
const DAY = 86400e3;
const TBILISI_MS = 4 * HOUR; // Georgia keeps UTC+4 all year
const CACHE_MS = 10e3;
const RANK = { grey: 0, green: 1, amber: 2, red: 3 };
const NAMES = { instagram: 'Instagram', facebook_page: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube' };
const PLATFORMS = ['instagram', 'facebook_page', 'tiktok', 'youtube'];
const PLATFORM_SETTING = {
  instagram: 'platform_instagram_enabled',
  facebook_page: 'platform_facebook_enabled',
  tiktok: 'platform_tiktok_enabled',
  youtube: 'platform_youtube_enabled'
};

// ---------- the running version (the checkout's commit, read once at start) ----------

function readVersion(root) {
  try {
    const git = path.join(root, '.git');
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head.slice(0, 7);
    const m = /^ref: (refs\/[\w./-]+)$/.exec(head);
    if (!m) return null;
    const loose = path.join(git, ...m[1].split('/'));
    if (fs.existsSync(loose)) return fs.readFileSync(loose, 'utf8').trim().slice(0, 7);
    const packed = fs.readFileSync(path.join(git, 'packed-refs'), 'utf8').split('\n');
    const line = packed.find((l) => l.trim().endsWith(' ' + m[1]));
    return line ? line.trim().slice(0, 7) : null;
  } catch {
    return null;
  }
}
const VERSION = readVersion(path.join(__dirname, '..', '..', '..'));

// ---------- small helpers ----------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const pl = (n, one, many) => n + ' ' + (n === 1 ? one : (many || one + 's'));
const fmt = (n) => Number(n).toLocaleString('en-US');
const clip = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join('');
};

// A moment in Tbilisi time, said the short way: "today 12:16", "Thu 28 Nov 09:51".
function when(ms, now) {
  const t = num(ms);
  if (t === null) return 'unknown';
  const d = new Date(t + TBILISI_MS);
  const n = new Date((now || Date.now()) + TBILISI_MS);
  const hm = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  const days = Math.round((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) -
    Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate())) / DAY);
  if (days === 0) return 'today ' + hm;
  if (days === -1) return 'yesterday ' + hm;
  if (days === 1) return 'tomorrow ' + hm;
  return DAYS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + hm;
}

// A length of time: "40 s", "12 min", "5 h", "3 days".
function dur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return s + ' s';
  const m = Math.round(s / 60);
  if (m < 90) return m + ' min';
  const h = Math.round(m / 60);
  if (h < 36) return h + ' h';
  return pl(Math.round(h / 24), 'day');
}

async function one(sql, params) {
  const r = await db.query(sql, params || []);
  return r && r.length ? r[0] : null;
}
async function all(sql, params) {
  return (await db.query(sql, params || [])) || [];
}

function agent(id, name, does, link) {
  return { id, name, does, link: link || null, light: 'grey', status: '', details: [], waiting: null, action: null, last_run: null };
}
function set(a, light, status, extra) {
  a.light = light;
  a.status = status;
  if (extra) Object.assign(a, extra);
  return a;
}
const worst = (lights) => lights.reduce((w, l) => (RANK[l] > RANK[w] ? l : w), 'grey');

// One part failing to check must never blank the whole page.
async function safe(build, id, name, does, link) {
  try {
    return await build();
  } catch (err) {
    return set(agent(id, name, does, link), 'grey', 'Could not be checked: ' + clip(err.message, 160));
  }
}

// ---------- Phase 1: Foundation ----------

function serverAgent(ctx) {
  const a = agent('server', 'Server', 'Runs everything below, around the clock', 'settings/system');
  const d = db.status();
  a.last_run = ctx.upSince;
  a.details.push('Running since ' + when(ctx.upSince, ctx.now) + (VERSION ? ' · version ' + VERSION : ''));
  if (!d.available) {
    return set(a, 'red', 'The database cannot be reached - nothing can be booked or posted', { action: 'Needs a technical look (hosting → MySQL)' });
  }
  if (!d.migrated) return set(a, 'amber', 'Running, but the database update has not finished');
  return set(a, 'green', 'Running, database connected');
}

function switchAgent(ctx) {
  const a = agent('switch', 'Master switch', 'Turns preparing and posting on or off', 'dashboard/overview');
  if (ctx.on) return set(a, 'green', 'ON - preparing and posting');
  return set(a, 'amber', 'OFF - nothing is prepared or posted', { action: 'Switch it on on the Dashboard' });
}

function claudeAgent(ctx) {
  const a = agent('claude', 'Claude (writer)', 'Writes the captions, plans the edits and montages, names library items', 'settings/system');
  const s = claude.status();
  if (!s.available) {
    return set(a, 'amber', 'Not available - captions fall back to simple templates', {
      details: s.lastError ? ['Reason: ' + clip(s.lastError, 160)] : [],
      action: 'Check the Claude key on the server'
    });
  }
  a.details.push(pl(s.calls, 'request') + ' since the server started' +
    (s.failures ? ', ' + s.failures + ' failed' : '') + (s.refusals ? ', ' + s.refusals + ' declined' : ''));
  const lastFailed = s.lastErrorAt && (!s.lastOkAt || s.lastErrorAt > s.lastOkAt);
  if (lastFailed) {
    return set(a, 'amber', 'The last request failed: ' + clip(s.lastError, 160), { last_run: s.lastErrorAt });
  }
  return set(a, 'green', s.lastOkAt ? 'Ready - last answer ' + when(s.lastOkAt, ctx.now) : 'Ready', { last_run: s.lastOkAt || null });
}

// ---------- Phase 2: Intelligence ----------

async function trendsAgent(ctx) {
  const a = agent('trends', 'Trending sounds + Fairouz watch', "Reads Instagram's trending sounds every 6 hours and looks for Fairouz songs", 'content/sounds');
  if (!ctx.accounts.instagram || ctx.accounts.instagram.status !== 'active') return set(a, 'grey', 'Needs Instagram connected');

  // what Instagram's sounds give the next Instagram posts (the same split the approval uses)
  const fresh = (await trendSounds.approvedFresh(500)) || [];
  const morning = fresh.filter((t) => dayparts.isFairouz(t)).length;
  const evening = fresh.filter((t) => t.source === 'trending' && !dayparts.isFairouz(t)).length;
  a.details.push('Ready for Instagram: ' + pl(morning, 'Fairouz song') + ' for mornings, ' +
    pl(evening, 'trending sound') + ' for afternoons and evenings');
  const waiting = await one(
    "SELECT COUNT(*) AS n FROM trend_sounds WHERE status = 'new'" +
    ' AND (last_seen_at > NOW() - INTERVAL 7 DAY OR watch_seen_at > NOW() - INTERVAL 7 DAY)'
  );
  const newN = num(waiting && waiting.n) || 0;
  if (newN) a.waiting = { n: newN, label: pl(newN, 'new sound') + ' waiting for your yes or no' };

  // the backup key (the owner's Meta sign-in) - Instagram's own key is tried first
  const user = ctx.accounts.meta_user;
  let keyWarning = null;
  if (user && user.status === 'active' && user.exp) {
    const left = user.exp - ctx.now;
    if (left < 14 * DAY) {
      a.details.push('Your Meta sign-in (the backup key for this) runs out ' + when(user.exp, ctx.now));
      if (trendSounds._state.preferToken === 'user' && left < 7 * DAY) keyWarning = 'It reads with your Meta sign-in, which runs out ' + when(user.exp, ctx.now);
    }
  }

  const st = trendSounds.status();
  const last = st.last_run; // this server run only
  const seen = await one('SELECT UNIX_TIMESTAMP(MAX(run_at)) * 1000 AS t FROM trend_sightings');
  const lastOk = num(seen && seen.t);
  if (lastOk) a.last_run = lastOk;
  const lists = last && last.lists ? last.lists : {};
  const read = ['music', 'original_sound'].filter((k) => lists[k] && lists[k].ok)
    .map((k) => lists[k].seen + (k === 'music' ? ' songs' : ' original sounds')).join(' + ');
  if (lists.watch) {
    a.details.push(lists.watch.ok === false
      ? 'Fairouz search failed: ' + clip((lists.watch.errors || [])[0] || 'no answer', 120)
      : 'Fairouz search: ' + pl(num(lists.watch.seen) || 0, 'match', 'matches') + ' (' + (num(lists.watch.new) || 0) + ' new)');
  }

  const supplyAction = 'Say yes to some sounds in Content Studio → Trending Sounds';
  let light = 'green';
  let status;
  if (st.running) status = 'Reading now';
  else if (last && last.error) { light = 'amber'; status = 'The last read failed: ' + clip(last.error, 160); }
  else if (!lastOk) {
    if (ctx.uptime < 10 * MIN) { light = 'grey'; status = 'First read a few minutes after start-up'; } else { light = 'amber'; status = 'No read recorded yet'; }
  } else if (ctx.now - lastOk > 7 * HOUR) { light = 'amber'; status = 'Last read ' + when(lastOk, ctx.now) + ' - it should read every 6 hours'; }
  else {
    const failedList = ['music', 'original_sound'].find((k) => lists[k] && lists[k].ok === false);
    if (failedList) { light = 'amber'; status = 'Read ' + when(lastOk, ctx.now) + ', but one list failed: ' + clip(lists[failedList].error, 120); }
    else status = 'Read ' + when(lastOk, ctx.now) + (read ? ': ' + read : '');
  }
  if (lists.watch && lists.watch.ok === false && light === 'green') light = 'amber';
  if (keyWarning && light !== 'red') { light = 'amber'; a.action = 'Reconnect Meta in Settings → Platform Connections'; a.details.push(keyWarning); }
  if ((!morning || !evening) && light !== 'red') {
    light = 'amber';
    a.details.unshift(!morning && !evening
      ? 'No approved sound from the last 7 days - Instagram posts would go out with the edit\'s own sound'
      : (!morning ? 'No approved Fairouz song from the last 7 days for the morning posts' : 'No approved trending sound from the last 7 days for the afternoon and evening posts'));
    a.action = a.action || supplyAction;
  }
  return set(a, light, status);
}

async function namingAgent(ctx) {
  const a = agent('naming', 'Library naming', 'Gives every upload a clear name and description', 'media/library');
  const s = await mediaNamer.status();
  const done = num(s.counts && s.counts.done) || 0;
  a.details.push(fmt(done) + ' named' + (s.named_by_owner ? ', ' + fmt(s.named_by_owner) + ' of them by you' : ''));
  if (!s.auto) return set(a, 'grey', 'Off - new uploads are named only when you ask (Media Library)');
  if (s.running) return set(a, 'green', 'Naming now' + (s.waiting_in_line ? ' - ' + s.waiting_in_line + ' more in line' : ''));
  const stuck = await one(
    "SELECT COUNT(*) AS n, UNIX_TIMESTAMP(MIN(ai_requested_at)) * 1000 AS since FROM media" +
    " WHERE ai_status IN ('queued','working') AND ai_requested_at < NOW() - INTERVAL 30 MINUTE"
  );
  const stuckN = num(stuck && stuck.n) || 0;
  if (stuckN) {
    a.waiting = { n: stuckN, label: pl(stuckN, 'item') + ' waiting to be named' };
    return set(a, 'amber', pl(stuckN, 'item') + ' waiting to be named since ' + when(stuck.since, ctx.now));
  }
  if (s.last_error) return set(a, 'amber', 'Last problem: ' + clip(s.last_error, 160));
  return set(a, 'green', 'Up to date');
}

function harvestAgent(ctx) {
  const a = agent('harvest', 'Harvest', 'Finds your best older videos (5K+ views) to post again', 'media/publish');
  const s = harvest.status();
  if (s.running) return set(a, 'green', 'Running now - ' + pl(s.scanned || 0, 'video') + ' checked so far');
  if (!s.finishedAt) return set(a, 'grey', 'Runs when you start it (Publish Queue → Harvest)');
  const fin = Date.parse(s.finishedAt);
  a.last_run = Number.isFinite(fin) ? fin : null;
  if (s.error) return set(a, 'amber', 'The last run failed: ' + clip(s.error, 160));
  const by = Object.entries(s.lookupFailuresBy || {}).map(([p, n]) => (NAMES[p] || p) + ' ' + n).join(', ');
  if (s.viewLookupFailures) {
    return set(a, 'amber', pl(s.viewLookupFailures, 'view number') + ' could not be read in the last run' + (by ? ' (' + by + ')' : ''));
  }
  return set(a, 'grey', 'Last run ' + when(fin, ctx.now) + ': ' +
    (s.dryRun ? pl(s.wouldStage || 0, 'video') + ' found (check only)' : pl(s.staged || 0, 'video') + ' staged'));
}

async function researchAgent(ctx) {
  const a = agent('research', 'Old research cycle', 'The original text-draft research (trends, ideas, captions)', 'cycles/run');
  const c = await one('SELECT COUNT(*) AS n, UNIX_TIMESTAMP(MAX(started_at)) * 1000 AS last FROM cycles');
  const lastRow = await one('SELECT status, error FROM cycles ORDER BY started_at DESC LIMIT 1');
  const auto = String(ctx.cfg.auto_cycle_enabled).toLowerCase() === 'true';
  const last = num(c && c.last);
  a.last_run = last;
  a.details.push("Its drafts don't reach the posting queue - the autopilot makes the real posts");
  const status = (auto ? 'Runs on its own at ' + (ctx.cfg.auto_cycle_times || '?') : 'Runs only when you press Run cycle') +
    (last ? ' - last run ' + when(last, ctx.now) : ' - never run');
  if (lastRow && lastRow.status === 'failed') return set(a, 'amber', status, { details: a.details.concat('The last run failed: ' + clip(lastRow.error, 140)) });
  return set(a, auto ? 'green' : 'grey', status);
}

// ---------- Phase 3: Production ----------

async function autopilotAgent(ctx) {
  const a = agent('autopilot', 'Autopilot', 'Prepares your videos: looks at them, writes the captions, orders the edit', 'media/library');
  const h = autopilot.health();
  if (h.activity && h.activity.text) a.details.push('Last step: ' + clip(h.activity.text, 140) + ' (' + when(Date.parse(h.activity.at), ctx.now) + ')');
  if (!ctx.on) return set(a, 'grey', 'Paused - the master switch is OFF');
  const loopAge = h.lastLoopAt ? ctx.now - h.lastLoopAt : null;
  if (loopAge === null) {
    return ctx.uptime < 3 * MIN ? set(a, 'grey', 'Starting') : set(a, 'red', 'Has not run since the server started', { action: 'Needs a technical look' });
  }
  a.last_run = h.lastLoopAt;
  // a round runs every minute; one that waits on Claude can take a few
  if (h.busy && loopAge > 15 * MIN) return set(a, 'red', 'Stuck - its current round started ' + dur(loopAge) + ' ago', { action: 'Needs a technical look' });
  if (!h.busy && loopAge > 5 * MIN) return set(a, 'red', 'Stopped - its last round was ' + dur(loopAge) + ' ago', { action: 'Needs a technical look' });

  const c = ctx.ap.counts || {};
  const waiting = num(c.library_waiting) || 0;
  const preparing = num(c.preparing) || 0;
  if (waiting) a.waiting = { n: waiting, label: pl(waiting, 'video') + ' waiting to be prepared' };
  if (h.lastErrorAt && (!h.lastOkAt || h.lastErrorAt > h.lastOkAt)) {
    return set(a, 'amber', 'Its last round failed: ' + clip(h.lastError, 160));
  }
  const stuck = await one(
    "SELECT COUNT(*) AS n, UNIX_TIMESTAMP(MIN(updated_at)) * 1000 AS since FROM media_prep" +
    " WHERE status IN ('queued','analyzing','writing','rendering') AND updated_at < NOW() - INTERVAL 2 HOUR"
  );
  if (num(stuck && stuck.n)) return set(a, 'amber', pl(num(stuck.n), 'video') + ' stuck half-way since ' + when(stuck.since, ctx.now));
  const failed = await one("SELECT COUNT(*) AS n FROM media_prep WHERE status = 'failed' AND updated_at > NOW() - INTERVAL 7 DAY");
  if (num(failed && failed.n)) {
    return set(a, 'amber', pl(num(failed.n), 'video') + ' could not be prepared this week - the Media Library says why');
  }
  if (preparing) return set(a, 'green', 'Working - ' + preparing + ' being prepared');
  if (waiting) {
    const buffer = num(ctx.ap.settings && ctx.ap.settings.autoprep_buffer) || 5;
    const ready = await one("SELECT COUNT(DISTINCT prep_media_id) AS n FROM publish_queue WHERE status = 'pending_review' AND prep_media_id IS NOT NULL");
    if ((num(ready && ready.n) || 0) >= buffer) return set(a, 'green', 'Waiting for your review before it prepares more (up to ' + buffer + ' at a time)');
    return set(a, 'green', 'Working - ' + pl(waiting, 'video') + ' in line');
  }
  return set(a, 'green', 'Idle - no new videos in the Library');
}

// Storage clean-up (housekeeping.js, owner 2026-12-12). The hosting account
// is 3,000 MB shared with the website, the portal and email; the media folder
// is the part that grows. Red (texted by the watchdog) only when it nears the
// whole account.
const STORAGE_AMBER_MB = 1800;
const STORAGE_RED_MB = 2200;
// Search & SEO agent (seo.js, owner 2026-12-13): the words people search
// for, in new captions; where views come from; profile checks. Never red - it
// never holds up a post.
async function seoAgent(ctx) {
  const a = agent('seo', 'Search & SEO',
    'Keeps the words people search for (English, Georgian, Russian, Arabic), gives the caption writer the ones that fit each new video, and measures where views come from',
    'growth/seo');
  const s = await seo.light();
  if (!s.on) return set(a, 'grey', 'Switched off on the Search & SEO page (seo_enabled)');
  const w = s.words || { active: 0, muted: 0, languages: {} };
  const langs = Object.keys(w.languages || {});
  const L = s.last || {};
  const runs = [['search', 'Search data'], ['keywords', 'Search words'], ['profiles', 'Profiles']].filter(([k]) => L[k] && L[k].at);
  if (runs.length) a.last_run = Math.max(...runs.map(([k]) => L[k].at));
  if (s.running) a.details.push('Working now: ' + s.running);
  a.details.push('Search words in use: ' + w.active + (langs.length ? ' (' + langs.map((l) => (seo.LANG_NAMES[l] || l) + ' ' + w.languages[l]).join(', ') + ')' : '') +
    (w.muted ? ', ' + w.muted + ' muted' : ''));
  const st = s.settings || {};
  a.details.push('New captions: ' + (st.captionWords ? 'the writer gets the search words that fit each video' : 'off') +
    ' · YouTube search tags: ' + (st.youtubeTags ? 'on' : 'off') + " · Sam's location on Instagram: " + (st.igLocation ? 'on' : 'off'));
  for (const [k, label] of runs) a.details.push(label + ' ' + when(L[k].at, ctx.now) + ': ' + clip(L[k].summary || (L[k].ok ? 'done' : 'failed'), 160));
  if (s.yt_error) a.details.push('YouTube search data: ' + clip(s.yt_error, 160));
  if (s.tt_error) a.details.push('TikTok traffic sources: ' + clip(s.tt_error, 160));
  a.details.push('Claude calls for search work this month: ' + s.ai.calls + ' of ' + s.ai.cap);
  if (!runs.length) return set(a, 'green', 'Starting - the first look is 10 minutes after a restart');
  if (!w.active) {
    return set(a, 'amber', 'No search words yet' + (L.keywords ? ' - ' + clip(L.keywords.summary, 120) : ''),
      { action: 'Open Growth Intelligence → Search & SEO and press "Find search words"' });
  }
  if (L.keywords && !L.keywords.ok) return set(a, 'amber', 'The last search-word pass did not finish: ' + clip(L.keywords.summary, 120));
  if (L.search && ctx.now - L.search.at > 2 * DAY + HOUR) return set(a, 'amber', 'Search data not refreshed since ' + when(L.search.at, ctx.now));
  if (L.keywords && ctx.now - L.keywords.at > 9 * DAY) return set(a, 'amber', 'Search words not refreshed since ' + when(L.keywords.at, ctx.now));
  const parts = [pl(w.active, 'search word') + ' in ' + pl(langs.length, 'language')];
  if (s.yt_share !== null && s.yt_share !== undefined) parts.push('YouTube search brought ' + s.yt_share + '% of views (28 days)');
  if (s.tt_share !== null && s.tt_share !== undefined) parts.push('TikTok search ' + s.tt_share + '%');
  return set(a, 'green', parts.join('; '));
}

async function storageAgent(ctx) {
  const a = agent('storage', 'Storage clean-up',
    'Keeps the shared hosting account from filling up: removes dropped edits and older versions, and keeps files only for the best posted videos', 'media/library');
  const h = await housekeeping.light();
  if (!h.stored) return set(a, 'amber', 'Could not read the database');
  const MBYTES = 1048576;
  const mbOf = (b) => Math.round((Number(b) || 0) / MBYTES);
  const total = h.stored.reduce((sum, r) => sum + (Number(r.bytes) || 0), 0);
  const label = { rendered: 'edits', video: 'Library videos', sound: 'sounds', photo: 'photos', cover: 'cover pictures' };
  a.details.push('On the server: ' + fmt(mbOf(total)) + ' MB of media (' +
    h.stored.slice().sort((x, y) => Number(y.bytes) - Number(x.bytes)).map((r) => (label[r.kind] || r.kind) + ' ' + fmt(mbOf(r.bytes)) + ' MB').join(', ') +
    ') - the hosting account holds 3,000 MB with the website, the portal and email');
  const s = h.settings;
  a.details.push('Dropped edits and older versions go; posted videos keep their files only among the best ' + s.keepTop +
    ', within ' + fmt(s.postedMb) + ' MB (a video out less than ' + s.graceDays + ' days keeps them) - the posts stay live on the platforms, and the PC keeps a copy of every edit');
  if (h.removed && h.removed.files) a.details.push('Removed so far: ' + pl(h.removed.files, 'file') + ' (' + fmt(mbOf(h.removed.bytes)) + ' MB)');
  const last = h.last;
  if (last && last.at) {
    a.last_run = last.at;
    a.details.push('Last look ' + when(last.at, ctx.now) + ': ' +
      (last.removed ? 'removed ' + pl(last.removed, 'file') + ' (' + fmt(last.mb) + ' MB)' : clip(last.why || 'nothing to remove', 120)));
  }
  if (mbOf(total) >= STORAGE_RED_MB) {
    return set(a, 'red', 'The media folder holds ' + fmt(mbOf(total)) + ' MB - the 3,000 MB hosting account is nearly full',
      { action: 'Delete Library videos you no longer need, or lower housekeeping_posted_mb (Settings)' });
  }
  if (!s.on) return set(a, 'grey', 'Switched off - nothing is removed (setting housekeeping_enabled)');
  if (last && /^failed/.test(String(last.why || ''))) return set(a, 'amber', 'The last look failed: ' + clip(last.why, 120));
  if (mbOf(total) >= STORAGE_AMBER_MB) {
    return set(a, 'amber', 'The media folder holds ' + fmt(mbOf(total)) + ' MB - the hosting account is getting full',
      { action: 'Delete Library videos you no longer need, or lower housekeeping_posted_mb (Settings)' });
  }
  if (!last) return set(a, 'green', 'First look an hour after a restart, then every 6 hours - ' + fmt(mbOf(total)) + ' MB of media on the server');
  return set(a, 'green', 'Working - ' + fmt(mbOf(total)) + ' MB of media on the server');
}

async function repostsAgent(ctx) {
  const a = agent('reposts', 'Reposts',
    'When the Library has no new videos, puts past posts that did well back in your review - one post for every platform', 'media/publish');
  let r;
  try {
    r = await reposts.status();
  } catch (err) {
    return set(a, 'amber', 'Could not check: ' + clip(err.message, 140));
  }
  if (!r.enabled) return set(a, 'grey', 'Switched off');
  if (r.good !== null) {
    a.details.push(pl(r.good, 'past video') + ' did at least as well as a typical post · ' + r.per_day + ' a day' +
      ' · a video comes back ' + r.gap_days + ' days after it last went out at the earliest');
  }
  const last = r.last;
  if (last && last.queued && last.queued.length) {
    a.last_run = last.at;
    a.details.push('Last put back: ' + when(last.at, ctx.now) + ' - ' + last.queued.map((q) => clip(q.title || 'video #' + q.key, 60)).join(' · '));
  }
  if (r.next_up && r.next_up.length) a.details.push('Next up: ' + r.next_up.slice(0, 3).map((x) => clip(x.title || 'video #' + x.video, 50)).join(' · '));
  if (!ctx.on) return set(a, 'grey', 'Paused - the master switch is OFF');
  const m = r.material;
  if (!m) return set(a, 'amber', 'Could not read the database');
  // Each platform is topped up on its own (reposts.js, 13 Dec): TikTok can be
  // out of new videos while the other three have one waiting for review.
  const short = r.short || [];
  if (m.waiting || m.preparing || (!m.out && !short.length)) {
    return set(a, 'green', 'Not needed - ' + (m.waiting ? pl(m.waiting, 'new video') + ' waiting to be prepared'
      : m.preparing ? pl(m.preparing, 'new video') + ' being prepared' : pl(m.fresh, 'new video') + ' waiting for your review'));
  }
  if (short.length && short.length < (r.platforms || []).length) {
    a.details.push('Topping up ' + short.map((p) => NAMES[p] || p).join(', ') + ' - less than two days of posts booked there');
  }
  const lacking = !m.out ? short.map((p) => NAMES[p] || p).join(', ') + (short.length === 1 ? ' has' : ' have') + ' no new videos' : 'No new videos';
  const busy = [r.waiting_review ? pl(r.waiting_review, 'repost') + ' waiting for your review' : null, r.booked ? r.booked + ' booked' : null].filter(Boolean);
  if (busy.length) return set(a, 'green', lacking + ' - circulating past posts that did well: ' + busy.join(', '));
  if (r.free) return set(a, 'green', lacking + ' - ' + pl(r.free, 'past post') + ' that did well ready to go back into your review');
  return set(a, 'amber', lacking + ', and no past post that did well can be reposted' + (r.next_free_at ? ' before ' + when(r.next_free_at, ctx.now) : ' yet'),
    { action: 'Upload new videos or clips in the Media Library' });
}

async function workerAgent(ctx) {
  const a = agent('worker', 'PC render worker', 'Makes the edits and montages on your PC (video/START_WORKER.bat)', 'media/renders');
  const seenS = num(ctx.ap.worker_last_seen_s);
  const q = await one("SELECT COUNT(*) AS n, UNIX_TIMESTAMP(MIN(created_at)) * 1000 AS oldest FROM render_jobs WHERE status = 'queued'");
  const r = await one("SELECT COUNT(*) AS n, UNIX_TIMESTAMP(MAX(updated_at)) * 1000 AS latest FROM render_jobs WHERE status = 'rendering'");
  const f = await one("SELECT COUNT(*) AS n, MAX(id) AS last_id FROM render_jobs WHERE status = 'failed' AND updated_at > NOW() - INTERVAL 1 DAY");
  const queued = num(q && q.n) || 0;
  const rendering = num(r && r.n) || 0;
  const failed = num(f && f.n) || 0;
  if (queued || rendering) a.details.push(pl(queued, 'job') + ' waiting, ' + rendering + ' in progress');
  if (queued) a.waiting = { n: queued, label: pl(queued, 'job') + ' waiting for the PC' };
  const online = seenS !== null && seenS <= 120;
  // The worker checks in only between batches. While it works through a batch,
  // the job it marked 'rendering' in the last 30 minutes shows it is alive.
  // (12 Dec: mid-batch the light went red "Offline", and red is texted.)
  const startedAt = num(r && r.latest);
  const busy = !online && rendering > 0 && startedAt !== null && ctx.now - startedAt <= 30 * MIN;
  if (seenS !== null) a.last_run = ctx.now - seenS * 1000;
  if (online || busy) {
    if (failed) {
      const lf = await one('SELECT template, error FROM render_jobs WHERE id = ?', [f.last_id]);
      return set(a, 'amber', pl(failed, 'job') + ' failed in the last 24 hours' + (lf && lf.error ? ': ' + clip(lf.error, 120) : ''));
    }
    return set(a, 'green', online ? 'Online - checked in ' + dur(seenS * 1000) + ' ago'
      : 'Busy - working on a video it started ' + dur(Math.max(0, ctx.now - startedAt)) + ' ago');
  }
  const oldest = num(q && q.oldest);
  if (queued && oldest && ctx.now - oldest > 10 * MIN) {
    return set(a, 'red', 'Offline - ' + pl(queued, 'job') + ' waiting for it since ' + when(oldest, ctx.now), { action: 'Start video/START_WORKER.bat on the PC' });
  }
  if (seenS === null && ctx.uptime < 2 * MIN) return set(a, 'grey', 'Checking…');
  return set(a, 'grey', 'Offline - only needed when there are new videos to edit' +
    (seenS !== null ? ' (last seen ' + when(ctx.now - seenS * 1000, ctx.now) + ')' : ''));
}

async function montagesAgent(ctx) {
  const a = agent('montages', 'Montages', 'Joins your short clips into one video with music', 'media/library');
  if (!montage.montageOn(ctx.cfg)) return set(a, 'grey', 'Off');
  const c = ctx.ap.counts || {};
  const waiting = num(c.clips_waiting) || 0;
  const used = num(c.clips_in_montages) || 0;
  const need = montage.MIN_CLIPS;
  if (used) a.details.push(fmt(used) + ' clips used in montages so far');
  const making = await one(
    "SELECT COUNT(*) AS n FROM media_prep p JOIN media m ON m.id = p.media_id" +
    " WHERE m.kind = 'montage' AND p.status IN ('queued','analyzing','writing','rendering')"
  );
  if (num(making && making.n)) return set(a, 'green', 'Making ' + pl(num(making.n), 'montage') + ' now');
  if (waiting >= need) return set(a, 'green', waiting + ' clips ready - the next montage starts soon');
  if (waiting) {
    a.waiting = { n: waiting, label: pl(waiting, 'clip') + ' waiting' };
    return set(a, 'amber', pl(waiting, 'clip') + ' waiting - a montage needs ' + need + ', upload ' + (need - waiting) + ' more',
      { action: 'Upload clips in the Media Library' });
  }
  return set(a, 'grey', 'No clips waiting');
}

async function youtubeCutAgent(ctx) {
  const a = agent('ytcut', "YouTube's own cut", 'A shorter version for YouTube: best shot first, a question, subscribe and share', 'media/publish');
  if (!(await youtubeCut.youtubeOn())) return set(a, 'grey', 'Off - YouTube is not connected or switched off');
  const stuck = await one(
    'SELECT COUNT(*) AS n, UNIX_TIMESTAMP(MIN(j.created_at)) * 1000 AS since FROM media_prep p JOIN render_jobs j ON j.id = p.yt_render_job_id' +
    ' WHERE p.yt_output_media_id IS NULL AND (' +
    " (j.status IN ('queued','rendering') AND j.created_at < NOW() - INTERVAL 2 HOUR)" +
    " OR (j.status IN ('done','failed') AND j.updated_at < NOW() - INTERVAL 10 MINUTE))"
  );
  if (num(stuck && stuck.n)) return set(a, 'amber', pl(num(stuck.n), 'YouTube cut') + ' not finished since ' + when(stuck.since, ctx.now));
  const made = await one('SELECT COUNT(*) AS n, UNIX_TIMESTAMP(MAX(updated_at)) * 1000 AS last FROM media_prep WHERE yt_output_media_id IS NOT NULL');
  const n = num(made && made.n) || 0;
  if (n) a.details.push(pl(n, 'cut') + ' made so far');
  return set(a, 'green', 'Ready - every new edit gets one');
}

function soundsAgent(ctx) {
  const a = agent('sounds', 'Sound circulation', 'Rotates the songs in your Sound Library across the edits', 'media/library');
  if (String(ctx.cfg.sound_mode || 'rotate') === 'own') return set(a, 'grey', 'Off - each video keeps its own sound');
  const n = num(ctx.ap.counts && ctx.ap.counts.sounds_circulating) || 0;
  if (!n) {
    return set(a, 'amber', 'No songs in circulation - edits keep their own sound',
      { action: 'Add songs, or put them back in circulation, in the Media Library' });
  }
  return set(a, 'green', pl(n, 'song') + ' in circulation');
}

// ---------- Phase 4: Distribution ----------

async function reviewAgent(ctx) {
  const a = agent('review', 'Your review', 'Every post waits for your yes before it is booked', 'media/publish');
  const r = await one(
    "SELECT COUNT(*) AS n, COUNT(DISTINCT COALESCE(prep_media_id, media_id)) AS videos, UNIX_TIMESTAMP(MIN(created_at)) * 1000 AS oldest" +
    " FROM publish_queue WHERE status = 'pending_review'"
  );
  const n = num(r && r.n) || 0;
  if (!n) return set(a, 'green', 'Nothing waiting for you');
  const videos = num(r.videos) || n;
  a.waiting = { n: videos, label: pl(videos, 'video') + ' (' + pl(n, 'post') + ') waiting for your review' };
  a.action = 'Review them in the Publish Queue';
  const oldest = num(r.oldest);
  if (oldest && ctx.now - oldest > DAY) return set(a, 'amber', pl(videos, 'video') + ' waiting for you since ' + when(oldest, ctx.now));
  return set(a, 'green', pl(videos, 'video') + ' waiting for your review');
}

async function scheduleAgent(ctx) {
  const a = agent('schedule', 'Posts booked ahead', 'How far ahead each platform has approved posts', 'growth/schedule');
  const platforms = ctx.ap.connected ? ctx.ap.connected.filter((p) => ctx.routes[p] !== 'wait') : [];
  if (!platforms.length) return set(a, 'grey', 'No platform connected');
  const rows = await all(
    "SELECT platform, COUNT(*) AS n, MAX(scheduled_at) AS until FROM publish_queue WHERE status = 'approved_publishing' GROUP BY platform"
  );
  const pend = await all("SELECT platform, COUNT(*) AS n FROM publish_queue WHERE status = 'pending_review' GROUP BY platform");
  const booked = Object.fromEntries(rows.map((r) => [r.platform, r]));
  const pending = Object.fromEntries(pend.map((r) => [r.platform, num(r.n) || 0]));
  const lastPub = await one("SELECT UNIX_TIMESTAMP(MAX(published_at)) * 1000 AS t FROM publish_queue WHERE status = 'published'");

  const short = [];
  const soon = [];
  let earliestEnd = null;
  for (const p of platforms) {
    const b = booked[p];
    const n = b ? num(b.n) || 0 : 0;
    // NULL scheduled_at = "as soon as possible"
    const until = n ? Math.max(num(b.until) || ctx.now, ctx.now) : null;
    a.details.push(NAMES[p] + ': ' + (n ? pl(n, 'post') + ', until ' + when(until, ctx.now) : 'nothing booked') +
      (pending[p] ? ' · ' + pending[p] + ' waiting for your review' : ''));
    if (!n || until < ctx.now + DAY) short.push(p);
    else if (until < ctx.now + 2 * DAY) soon.push(p);
    if (n) earliestEnd = earliestEnd === null ? until : Math.min(earliestEnd, until);
  }
  const names = (list) => list.map((p) => NAMES[p]).join(', ');
  const totalBooked = platforms.reduce((s, p) => s + (booked[p] ? num(booked[p].n) || 0 : 0), 0);
  const totalPending = platforms.reduce((s, p) => s + (pending[p] || 0), 0);
  const uploadAction = 'Upload new videos or clips in the Media Library';
  if (!totalBooked && !totalPending) {
    const t = num(lastPub && lastPub.t);
    return set(a, 'red', 'Nothing booked' + (t ? ' - the last post went out ' + when(t, ctx.now) : ''), { action: uploadAction });
  }
  if (short.length) {
    const fillable = short.filter((p) => pending[p]);
    const empty = short.filter((p) => !pending[p]);
    if (empty.length) {
      // 13 Dec: TikTok still had two posts that day and read "nothing booked".
      const what = empty.map((p) => {
        const n = booked[p] ? num(booked[p].n) || 0 : 0;
        return n ? NAMES[p] + "'s last booked post goes out " + when(Math.max(num(booked[p].until) || ctx.now, ctx.now), ctx.now)
          : NAMES[p] + ' has nothing booked';
      });
      return set(a, 'red', what.join('; ') + ' - nothing waiting for your review', { action: uploadAction });
    }
    return set(a, 'amber', names(fillable) + ' ' + (fillable.length === 1 ? 'runs' : 'run') + ' out within 24 hours - posts are waiting for your review',
      { action: 'Review them in the Publish Queue' });
  }
  if (soon.length) return set(a, 'amber', names(soon) + ' ' + (soon.length === 1 ? 'runs' : 'run') + ' out within 2 days', { action: uploadAction });
  return set(a, 'green', 'Booked until at least ' + when(earliestEnd, ctx.now));
}

async function publisherAgent(ctx) {
  const a = agent('publisher', 'Publisher', 'Sends each approved post out at its time and checks it arrived', 'media/publish');
  const s = scheduler.status();
  const last = await one(
    "SELECT platform, permalink, UNIX_TIMESTAMP(published_at) * 1000 AS t FROM publish_queue WHERE status = 'published' ORDER BY published_at DESC, id DESC LIMIT 1"
  );
  if (last && last.t) a.details.push('Last post: ' + (NAMES[last.platform] || last.platform) + ', ' + when(last.t, ctx.now) + (last.permalink ? ' - ' + last.permalink : ''));
  const retrying = await all("SELECT platform, error FROM publish_queue WHERE status = 'approved_publishing' AND error LIKE 'trying again%' ORDER BY id LIMIT 5");
  for (const r of retrying) a.details.push((NAMES[r.platform] || r.platform) + ': ' + clip(r.error, 120));

  const tickAge = s.lastFinisherTickAt ? ctx.now - s.lastFinisherTickAt : null;
  if (tickAge === null) return ctx.uptime < MIN ? set(a, 'grey', 'Starting') : set(a, 'red', 'Not running', { action: 'Needs a technical look' });
  a.last_run = s.lastFinisherTickAt;
  if (tickAge > 2 * MIN) return set(a, 'red', 'Stopped - its last check was ' + dur(tickAge) + ' ago', { action: 'Needs a technical look' });
  if (!ctx.on) return set(a, 'grey', 'Paused - the master switch is OFF (approved posts wait)');

  const failed = await one("SELECT COUNT(*) AS n, MAX(id) AS last_id FROM publish_queue WHERE status = 'failed' AND updated_at > NOW() - INTERVAL 7 DAY");
  const unknown = await one("SELECT COUNT(*) AS n FROM publish_queue WHERE status = 'unknown' AND updated_at > NOW() - INTERVAL 30 DAY");
  const stuck = await one("SELECT COUNT(*) AS n FROM publish_queue WHERE status = 'publishing' AND updated_at < NOW() - INTERVAL 2 HOUR");
  const nFailed = num(failed && failed.n) || 0;
  if (nFailed) {
    const lf = await one('SELECT platform, error FROM publish_queue WHERE id = ?', [failed.last_id]);
    return set(a, 'amber', pl(nFailed, 'post') + ' failed this week' + (lf ? ' - last: ' + (NAMES[lf.platform] || lf.platform) + ', ' + clip(lf.error, 120) : ''),
      { action: 'Open the Publish Queue to try again or drop them' });
  }
  if (num(unknown && unknown.n)) {
    return set(a, 'amber', pl(num(unknown.n), 'post') + ' may or may not have gone out', { action: 'Check them on the platform, then mark them in the Publish Queue' });
  }
  if (num(stuck && stuck.n)) return set(a, 'amber', pl(num(stuck.n), 'post') + ' stuck uploading for over 2 hours');
  return set(a, 'green', retrying.length ? 'Working - ' + pl(retrying.length, 'post') + ' trying again after a passing problem' : 'Working');
}

async function platformAgent(p, ctx) {
  const name = NAMES[p];
  const a = agent('pf_' + p, name, 'Your ' + name + ' connection and its posts', 'settings/connections');
  const enabled = String(ctx.cfg[PLATFORM_SETTING[p]] || '').toLowerCase() !== 'false';
  const acc = ctx.accounts[p];
  const booked = ctx.bookedBy[p] || 0;
  const last = await one(
    "SELECT UNIX_TIMESTAMP(MAX(published_at)) * 1000 AS t FROM publish_queue WHERE platform = ? AND status = 'published'", [p]
  );
  const lastT = num(last && last.t);
  if (lastT) { a.last_run = lastT; a.details.push('Last post ' + when(lastT, ctx.now)); }
  if (!enabled) return set(a, 'grey', 'Switched off in Settings' + (booked ? ' - ' + pl(booked, 'booked post') + ' wait' : ''));
  if (!acc) {
    return set(a, booked ? 'red' : 'amber', 'Not connected' + (booked ? ' - ' + pl(booked, 'booked post') + ' cannot go out' : ''),
      { action: 'Connect it in Settings → Platform Connections' });
  }
  if (acc.status !== 'active') {
    return set(a, booked ? 'red' : 'amber', 'The connection ran out' + (booked ? ' - ' + pl(booked, 'booked post') + ' cannot go out' : ''),
      { action: 'Reconnect it in Settings → Platform Connections' });
  }
  const route = ctx.routes[p];
  if (route === 'wait') return set(a, 'amber', publicRoute.reason(p, ctx.routes));
  if (route === 'drafts') a.details.push('Posts go to your TikTok drafts - you post them in the TikTok app');
  if (p === 'tiktok') {
    const st = await tiktokBusiness.readState();
    const refreshEnd = st && st.refresh_expires_at ? Date.parse(st.refresh_expires_at) : NaN;
    if (Number.isFinite(refreshEnd) && refreshEnd - ctx.now < 14 * DAY) {
      return set(a, 'amber', 'The TikTok sign-in runs out ' + when(refreshEnd, ctx.now), { action: 'Reconnect TikTok in Settings → Platform Connections before then' });
    }
  }
  // the newest outcome on this platform this week
  const latest = await one(
    "SELECT status, error FROM publish_queue WHERE platform = ? AND status IN ('published','failed') AND updated_at > NOW() - INTERVAL 7 DAY" +
    ' ORDER BY updated_at DESC, id DESC LIMIT 1', [p]
  );
  if (latest && latest.status === 'failed') {
    return set(a, 'amber', 'The last post failed: ' + clip(latest.error, 140), { action: 'Open the Publish Queue to try again' });
  }
  return set(a, 'green', 'Connected' + (booked ? ' - ' + pl(booked, 'post') + ' booked' : ''));
}

// ---------- Phase 5: Analytics ----------

async function numbersAgent(ctx) {
  const a = agent('numbers', 'Numbers collector', 'Reads views, likes and followers from all 4 platforms every 3 hours', 'analytics/platforms');
  let last = metrics._state.lastRun;
  if (!last) {
    const row = await one("SELECT cfg_value FROM branding WHERE cfg_key = 'metrics_last_run'");
    try { last = row ? JSON.parse(row.cfg_value) : null; } catch { last = null; }
  }
  const fol = await all(
    'SELECT a.platform, a.followers FROM account_metrics a JOIN (SELECT platform, MAX(day) AS day FROM account_metrics WHERE followers IS NOT NULL GROUP BY platform) b' +
    ' ON a.platform = b.platform AND a.day = b.day'
  );
  if (fol.length) {
    a.details.push('Followers: ' + PLATFORMS.filter((p) => fol.some((f) => f.platform === p))
      .map((p) => NAMES[p] + ' ' + fmt(num(fol.find((f) => f.platform === p).followers) || 0)).join(' · '));
  }
  if (metrics._state.running) return set(a, 'green', 'Reading now');
  if (!last || !last.at) {
    return ctx.uptime < 15 * MIN ? set(a, 'grey', 'First read a few minutes after start-up') : set(a, 'amber', 'No read recorded yet');
  }
  const at = Date.parse(last.at);
  a.last_run = Number.isFinite(at) ? at : null;
  if (last.error) return set(a, 'amber', 'The last read failed: ' + clip(last.error, 160));
  const problems = [];
  let posts = 0;
  for (const p of PLATFORMS) {
    const r = last.platforms && last.platforms[p];
    if (!r) continue;
    posts += num(r.posts) || 0;
    if (num(r.failed)) problems.push(NAMES[p] + ': ' + r.failed + ' of ' + r.posts + ' could not be read');
    else if (r.connected === false && num(r.posts)) problems.push(NAMES[p] + ': not connected');
  }
  if (problems.length) return set(a, 'amber', problems.join('; '));
  if (ctx.now - at > 4 * HOUR) return set(a, 'amber', 'Last read ' + when(at, ctx.now) + ' - it reads every 3 hours');
  return set(a, 'green', 'Read ' + when(at, ctx.now) + ' - ' + pl(posts, 'post'));
}

// ---------- Phase 6: Optimization ----------

async function whatWorkedAgent(ctx) {
  const a = agent('whatworked', 'What worked', 'Finds your best posts and best posting windows from the real numbers', 'growth/schedule');
  const rows = await all(
    'SELECT q.platform, UNIX_TIMESTAMP(q.published_at) * 1000 AS t, m.views FROM post_metrics m JOIN publish_queue q ON q.id = m.queue_id' +
    " WHERE q.status = 'published' AND q.published_at > NOW() - INTERVAL 14 DAY AND m.views IS NOT NULL"
  );
  if (rows.length < 3) return set(a, 'grey', 'Not enough numbers yet - it needs a few posts from the last 2 weeks');
  const best = rows.reduce((b, r) => (num(r.views) > num(b.views) ? r : b), rows[0]);
  const windows = dayparts.parseWindows(ctx.cfg.publish_slots);
  const byWin = windows.map((w) => ({ label: dayparts.windowLabel(w), views: 0, posts: 0 }));
  for (const r of rows) {
    const d = new Date(num(r.t) + TBILISI_MS);
    const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
    // a post that goes out a little late still belongs to its window
    const i = windows.findIndex((w) => minute >= w.start && minute <= w.end + 30);
    if (i >= 0) { byWin[i].views += num(r.views) || 0; byWin[i].posts++; }
  }
  const avg = byWin.filter((w) => w.posts).map((w) => w.label + ': ' + fmt(Math.round(w.views / w.posts)));
  if (avg.length) a.details.push('Average views per post by window: ' + avg.join(' · '));
  return set(a, 'green', 'Best in the last 2 weeks: ' + (NAMES[best.platform] || best.platform) + ', ' + fmt(num(best.views)) + ' views (' + when(best.t, ctx.now) + ')');
}

// ---------- Phase 7: Monetization ----------

async function revenueAgent(ctx) {
  const a = agent('revenue', 'Revenue ledger', 'The income you record from the platforms', 'money/ledger');
  const rows = await all('SELECT currency, COUNT(*) AS n, SUM(amount) AS total, UNIX_TIMESTAMP(MAX(recorded_at)) * 1000 AS last FROM revenue GROUP BY currency');
  if (!rows.length) return set(a, 'grey', 'No income recorded yet');
  const n = rows.reduce((s, r) => s + (num(r.n) || 0), 0);
  const last = Math.max(...rows.map((r) => num(r.last) || 0));
  a.last_run = last || null;
  return set(a, 'green', pl(n, 'entry', 'entries') + ': ' + rows.map((r) => fmt(num(r.total) || 0) + ' ' + (r.currency || 'GEL')).join(' + ') +
    (last ? ' - last ' + when(last, ctx.now) : ''));
}

function readinessAgent() {
  const a = agent('readiness', 'Monetization readiness', "How close each platform is to its programme's bars", 'money/opportunities');
  return set(a, 'grey', 'See Monetization → Opportunities - the Dashboard tells you when a bar is reached');
}

// ---------- Oversight: the Auditor and the Manager (services/watchdog.js) ----------

// Loaded on use: watchdog.js reads this file's report, this file reads its status.
const watchdogStatus = () => require('./watchdog').status();

function auditorAgent(ctx) {
  const a = agent('auditor', 'Auditor (watchdog)',
    'Every 5 minutes checks every light on this page, the public addresses, Samantha, the websites, the scheduled jobs and the portal backup - and texts you when something stops', 'growth/fleet');
  const w = watchdogStatus();
  if (!w.enabled) return set(a, 'grey', 'Off - it runs on the server only');
  if (!w.last_run_at) {
    return ctx.uptime < 8 * MIN ? set(a, 'grey', 'Starting - the first check runs 3 minutes after the server starts')
      : set(a, 'red', 'Has not run since the server started', { action: 'Needs a technical look' });
  }
  a.last_run = w.last_run_at;
  const age = ctx.now - w.last_run_at;
  if (age > 15 * MIN) return set(a, 'red', 'Stopped - its last check was ' + dur(age) + ' ago', { action: 'Needs a technical look' });
  if (w.last_text) {
    a.details.push('Last text to you: ' + when(w.last_text.at, ctx.now) + ' (' + w.last_text.kind + ', ' +
      (w.last_text.ok ? 'sent' : 'NOT sent - ' + clip(w.last_text.why, 100)) + ')');
  }
  if (w.github && w.github.note) a.details.push('Outside watcher on GitHub: ' + w.github.note);
  // what only the auditor can see - the rest already has its own light on this page
  const outside = w.open.filter((x) => !x.key.startsWith('fleet:'));
  for (const x of outside) a.details.push((x.level === 'red' ? 'Stopped: ' : 'Look at: ') + x.text);
  if (!w.texts_ready) {
    return set(a, 'amber', 'Checking, but it cannot text you - the SMS settings are missing on the server',
      { action: 'Add UBILL_API_KEY and OWNER_NOTIFY_PHONE to the server .env' });
  }
  if (w.last_text && !w.last_text.ok) return set(a, 'amber', 'Checking, but its last text did not go out: ' + clip(w.last_text.why, 120));
  const red = outside.filter((x) => x.level === 'red');
  if (red.length) return set(a, 'red', red.map((x) => x.text).join(' · '), { action: red[0].action || null });
  const amber = outside.filter((x) => x.level === 'amber');
  if (amber.length) return set(a, 'amber', amber.map((x) => x.text).join(' · '), { action: amber[0].action || null });
  return set(a, 'green', 'Watching - last check ' + when(w.last_run_at, ctx.now) +
    (w.open.length ? ', ' + pl(w.open.length, 'problem') + ' on this page' : ', nothing wrong'));
}

function managerAgent(ctx) {
  const a = agent('manager', 'Manager (daily report)',
    "Texts you a short report every morning at 09:00: yesterday's posts, what is booked, what waits for your review, any problems", 'growth/fleet');
  const w = watchdogStatus();
  if (!w.enabled) return set(a, 'grey', 'Off - it runs on the server only');
  if (w.brief && w.brief.at) {
    a.last_run = w.brief.at;
    a.details.push(w.brief.text);
  }
  if (!w.texts_ready) {
    return set(a, 'amber', 'Cannot text you - the SMS settings are missing on the server',
      { action: 'Add UBILL_API_KEY and OWNER_NOTIFY_PHONE to the server .env' });
  }
  if (w.brief && w.brief.at) return set(a, 'green', 'Last report ' + when(w.brief.at, ctx.now) + ' - the next one tomorrow 09:00');
  return set(a, 'green', 'The first report goes out at the next 09:00 check');
}

// ---------- the report ----------

let cache = { at: 0, report: null };

async function build() {
  const now = Date.now();
  const cfg = await brandConfig.get();
  let ap;
  try {
    ap = await autopilot.status(scheduler.status());
  } catch (err) {
    ap = { enabled: false, counts: {}, connected: [], routes: {}, settings: {}, worker_last_seen_s: null, failed: err.message };
  }
  const accRows = await all(
    "SELECT platform, status, UNIX_TIMESTAMP(expires_at) * 1000 AS exp FROM accounts ORDER BY (status = 'active') ASC, id ASC"
  );
  const accounts = {};
  for (const r of accRows) accounts[r.platform] = { status: r.status, exp: num(r.exp) }; // active rows win (sorted last)
  const bookedRows = await all("SELECT platform, COUNT(*) AS n FROM publish_queue WHERE status = 'approved_publishing' GROUP BY platform");
  const bookedBy = Object.fromEntries(bookedRows.map((r) => [r.platform, num(r.n) || 0]));
  const uptime = Math.round(process.uptime() * 1000);
  const ctx = {
    now, cfg, ap, accounts, bookedBy, uptime,
    upSince: now - uptime,
    on: !!ap.enabled,
    routes: ap.routes || {}
  };

  const run = (id, name, does, link, fn) => safe(() => fn(ctx), id, name, does, link);
  const phases = [
    { id: 'oversight', number: 0, name: 'Oversight', agents: [
      await run('auditor', 'Auditor (watchdog)', '', 'growth/fleet', auditorAgent),
      await run('manager', 'Manager (daily report)', '', 'growth/fleet', managerAgent)
    ] },
    { id: 'foundation', number: 1, name: 'Foundation', agents: [
      await run('server', 'Server', '', 'settings/system', serverAgent),
      await run('switch', 'Master switch', '', 'dashboard/overview', switchAgent),
      await run('claude', 'Claude (writer)', '', 'settings/system', claudeAgent),
      await run('storage', 'Storage clean-up', '', 'media/library', storageAgent)
    ] },
    { id: 'intelligence', number: 2, name: 'Intelligence', agents: [
      await run('trends', 'Trending sounds + Fairouz watch', '', 'content/sounds', trendsAgent),
      await run('naming', 'Library naming', '', 'media/library', namingAgent),
      await run('seo', 'Search & SEO', '', 'growth/seo', seoAgent),
      await run('harvest', 'Harvest', '', 'media/publish', harvestAgent),
      await run('research', 'Old research cycle', '', 'cycles/run', researchAgent)
    ] },
    { id: 'production', number: 3, name: 'Production', agents: [
      await run('autopilot', 'Autopilot', '', 'media/library', autopilotAgent),
      await run('reposts', 'Reposts', '', 'media/publish', repostsAgent),
      await run('worker', 'PC render worker', '', 'media/renders', workerAgent),
      await run('montages', 'Montages', '', 'media/library', montagesAgent),
      await run('ytcut', "YouTube's own cut", '', 'media/publish', youtubeCutAgent),
      await run('sounds', 'Sound circulation', '', 'media/library', soundsAgent)
    ] },
    { id: 'distribution', number: 4, name: 'Distribution', agents: [
      await run('review', 'Your review', '', 'media/publish', reviewAgent),
      await run('schedule', 'Posts booked ahead', '', 'growth/schedule', scheduleAgent),
      await run('publisher', 'Publisher', '', 'media/publish', publisherAgent),
      ...(await Promise.all(PLATFORMS.map((p) => run('pf_' + p, NAMES[p], '', 'settings/connections', (c) => platformAgent(p, c)))))
    ] },
    { id: 'analytics', number: 5, name: 'Analytics', agents: [
      await run('numbers', 'Numbers collector', '', 'analytics/platforms', numbersAgent)
    ] },
    { id: 'optimization', number: 6, name: 'Optimization', agents: [
      await run('whatworked', 'What worked', '', 'growth/schedule', whatWorkedAgent)
    ] },
    { id: 'monetization', number: 7, name: 'Monetization', agents: [
      await run('revenue', 'Revenue ledger', '', 'money/ledger', revenueAgent),
      await run('readiness', 'Monetization readiness', '', 'money/opportunities', readinessAgent)
    ] }
  ];

  const counts = { red: 0, amber: 0, green: 0, grey: 0 };
  for (const ph of phases) {
    ph.light = worst(ph.agents.map((x) => x.light));
    for (const x of ph.agents) counts[x.light]++;
  }
  const light = worst(phases.map((ph) => ph.light));
  const summary = counts.red || counts.amber
    ? [counts.red ? counts.red + ' stopped or broken' : null, counts.amber ? counts.amber + ' to look at' : null].filter(Boolean).join(', ')
    : 'Everything is working';
  return {
    generated_at: new Date(now).toISOString(),
    light,
    summary,
    counts,
    version: VERSION,
    up_since: new Date(now - uptime).toISOString(),
    phases
  };
}

// The panel asks every 30 s; a few open tabs share one check.
async function report(opts) {
  if (!(opts && opts.fresh) && cache.report && Date.now() - cache.at < CACHE_MS) return cache.report;
  const r = await build();
  cache = { at: Date.now(), report: r };
  return r;
}

module.exports = { report, VERSION, _when: when, _dur: dur, _readVersion: readVersion, _workerAgent: workerAgent,
  _scheduleAgent: scheduleAgent, _repostsAgent: repostsAgent, _seoAgent: seoAgent, _reset: () => { cache = { at: 0, report: null }; } };
