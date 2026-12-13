const fs = require('fs');
const path = require('path');
const db = require('../database/db');
const brandConfig = require('./brandConfig');
const dayparts = require('./dayparts');

// Reposts (owner, 2026-12-09): "Once you are out of material and looking for
// me to add new material, circulate what you have posted in the past, choose
// the ones that made good interactions and repost them to all social media
// platforms accordingly."
//
// Why it exists: posting stopped on 28 Nov 2026 because the Library ran out of
// new videos - the system sat waiting for new material for 11 days.
//
// - Only while there is no new material: no Library video waiting to be
//   prepared, none being prepared, no new video waiting for the owner's
//   review. New videos always come first.
// - "Did well" = more likes + comments + shares + saves than a typical post on
//   the same platform (its median), averaged over the platforms the video went
//   out on (score 1 = typical). Only videos at or above typical; best first.
// - A video comes back at the earliest repost_gap_days (21) after it last went
//   out - or after the owner dropped its repost.
// - Every repost goes back into the owner's review, one post per connected
//   platform, with the caption that platform carried before (rule: nothing
//   posts without his yes). The watchdog texts him that reposts are waiting.
// - Pace: repost_per_day ('auto' = the videos that did well / the gap, 1 to
//   one per posting window) - the best videos circulate evenly instead of all
//   at once. Approved reposts are booked at that pace (nextSlot).
// - Every repost shows a cover of its own (covers.js, owner 2026-12-12: "always
//   use a different point in from the video, so when someone is looking at the
//   main page does not see the same cover photo of the video").
// - Each platform is topped up on its own (owner 2026-12-13, "fix tiktok"):
//   the 12 videos fetched from TikTok went back to TikTok as they were, so their
//   edits went only to Instagram, Facebook and YouTube - those were booked for
//   days while TikTok ran dry, and the old all-platforms count saw "enough".
//   A platform with a new video waiting for the owner is left to it.

const DAY = 86400e3;
const NAMES = { instagram: 'Instagram', facebook_page: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube' };
const EVERY_MS = 10 * 60e3; // the autopilot loop calls every minute; one look per 10 min is plenty
const CAPTION_LIMIT = { instagram: 2200, facebook_page: 5000, tiktok: 2200, youtube: 5000 };
const MEDIA_DIR = path.join(__dirname, '..', '..', '..', 'media');
// A video with a row in one of these is already on its way, or waits for the owner.
const IN_PLAY = "('pending_review','failed','approved_publishing','publishing','unknown','in_drafts')";
// Rows that hold a posting window (as in autopilot.nextFreeSlot).
const HOLDS_SLOT = "('approved_publishing','publishing','published','unknown','in_drafts')";

const deps = {
  query: (sql, params) => db.query(sql, params),
  config: () => brandConfig.get(),
  now: () => Date.now(),
  exists: (p) => fs.existsSync(p),
  // loaded on use: autopilot.js calls this file from its loop, watchdog.js reads the fleet
  autopilot: () => require('./autopilot'),
  covers: () => require('./covers'), // a cover of its own for every repost
  seo: () => require('./seo'), // YouTube search tags / Sam's Instagram location, when switched on
  tell: (text, opts) => require('./watchdog').note(text, opts),
  log: (msg) => console.log('[reposts] ' + msg)
};

const state = { lastRunAt: 0, busy: false, last: null };

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const parseJson = (t) => { try { return JSON.parse(t || 'null'); } catch { return null; } };
const pl = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

async function rows(sql, params) {
  const r = await deps.query(sql, params || []);
  return Array.isArray(r) ? r : null; // null = the database did not answer
}
async function count(sql, params) {
  const r = await rows(sql, params);
  return r ? (r.length ? num(r[0].n) || 0 : 0) : null;
}

function settings(cfg) {
  const on = cfg.reposts_enabled === undefined || cfg.reposts_enabled === null ? 'true' : String(cfg.reposts_enabled);
  return {
    on: on.trim().toLowerCase() !== 'false',
    gapDays: clamp(Math.round(num(cfg.repost_gap_days) || 21), 3, 365),
    buffer: clamp(Math.round(num(cfg.repost_buffer) || 3), 1, 10),
    perDay: String(cfg.repost_per_day || 'auto').trim().toLowerCase()
  };
}

function interactions(p) {
  const parts = ['likes', 'comments', 'shares', 'saves'].map((k) => num(p[k])).filter((v) => v !== null);
  return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
}

function median(list) {
  const s = list.slice().sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : 0;
}

// One video = one prepared library video (or, for hand-staged posts, one file):
// its main edit and YouTube's own cut are the same video.
const keyOf = (p) => String(num(p.prep_media_id) || num(p.media_id));

// posts: every published post with its numbers (loadPosts). Returns the
// videos that have numbers, best first: { key, prep, title, posts, best:
// {platform: {score, post, interactions}}, lastOut, score }.
function rank(posts) {
  const per = {};
  for (const p of posts) {
    const i = interactions(p);
    if (i !== null) (per[p.platform] = per[p.platform] || []).push(i);
  }
  const typical = {};
  for (const k of Object.keys(per)) typical[k] = Math.max(1, median(per[k]));
  const groups = new Map();
  for (const p of posts) {
    const key = keyOf(p);
    let g = groups.get(key);
    if (!g) {
      g = { key, prep: num(p.prep_media_id), title: null, posts: [], best: {}, lastOut: 0, score: null };
      groups.set(key, g);
    }
    g.posts.push(p);
    // the main edit's name, not YouTube's cut
    if (p.media_title && (!g.title || p.platform !== 'youtube')) g.title = p.media_title;
    g.lastOut = Math.max(g.lastOut, num(p.published_ms) || 0);
    const i = interactions(p);
    if (i === null || !typical[p.platform]) continue;
    const s = i / typical[p.platform];
    if (!g.best[p.platform] || s > g.best[p.platform].score) g.best[p.platform] = { score: s, post: p, interactions: i };
  }
  const list = [];
  for (const g of groups.values()) {
    const b = Object.values(g.best);
    if (!b.length) continue;
    g.score = b.reduce((sum, x) => sum + x.score, 0) / b.length;
    list.push(g);
  }
  return list.sort((a, b) => b.score - a.score || b.lastOut - a.lastOut);
}

function perDayOf(s, good, windowsPerDay) {
  const max = Math.max(1, windowsPerDay || 1);
  if (/^\d+$/.test(s.perDay)) return clamp(Number(s.perDay), 1, max);
  return clamp(Math.floor(good / s.gapDays), 1, max);
}

async function loadPosts() {
  return rows(
    'SELECT q.id, q.platform, q.media_id, q.prep_media_id, q.caption, q.post_options, q.repost_of,' +
    ' UNIX_TIMESTAMP(q.published_at) * 1000 AS published_ms, m.title AS media_title,' +
    ' pm.views, pm.likes, pm.comments, pm.shares, pm.saves' +
    ' FROM publish_queue q LEFT JOIN media m ON m.id = q.media_id LEFT JOIN post_metrics pm ON pm.queue_id = q.id' +
    " WHERE q.status = 'published' AND q.published_at IS NOT NULL"
  );
}

// The videos that did well, and which of them may go back into review now.
async function candidates(ranked, s, now) {
  const inPlayRows = await rows('SELECT DISTINCT COALESCE(prep_media_id, media_id) AS k FROM publish_queue WHERE status IN ' + IN_PLAY);
  const droppedRows = await rows(
    "SELECT COALESCE(prep_media_id, media_id) AS k, UNIX_TIMESTAMP(MAX(updated_at)) * 1000 AS t FROM publish_queue" +
    ' WHERE status = \'dropped\' AND repost_of IS NOT NULL GROUP BY COALESCE(prep_media_id, media_id)'
  );
  if (!inPlayRows || !droppedRows) return null;
  const inPlay = new Set(inPlayRows.map((r) => String(r.k)));
  const dropped = new Map(droppedRows.map((r) => [String(r.k), num(r.t) || 0]));
  const good = ranked.filter((g) => g.score >= 1);
  const free = [];
  let nextFreeAt = null;
  for (const g of good) {
    if (inPlay.has(g.key)) continue;
    const freeAt = Math.max(g.lastOut, dropped.get(g.key) || 0) + s.gapDays * DAY;
    if (freeAt <= now) free.push(g);
    else nextFreeAt = nextFreeAt === null ? freeAt : Math.min(nextFreeAt, freeAt);
  }
  return { good, free, nextFreeAt };
}

// What each connected platform has coming: videos booked (and when the last
// goes out), new videos and reposts waiting for the owner's review. One video
// = its main edit and YouTube's own cut.
async function fillOf(platforms) {
  const r = await rows(
    'SELECT platform,' +
    " COUNT(DISTINCT CASE WHEN status IN ('approved_publishing','publishing') THEN COALESCE(prep_media_id, media_id) END) AS booked," +
    " MAX(CASE WHEN status IN ('approved_publishing','publishing') THEN scheduled_at END) AS until_ms," +
    " COUNT(DISTINCT CASE WHEN status = 'pending_review' AND repost_of IS NULL THEN COALESCE(prep_media_id, media_id) END) AS fresh," +
    " COUNT(DISTINCT CASE WHEN status = 'pending_review' AND repost_of IS NOT NULL THEN COALESCE(prep_media_id, media_id) END) AS reposts" +
    " FROM publish_queue WHERE status IN ('approved_publishing','publishing','pending_review') GROUP BY platform"
  );
  if (!r) return null;
  const by = new Map(r.map((x) => [x.platform, x]));
  const out = {};
  for (const p of platforms) {
    const x = by.get(p) || {};
    const booked = num(x.booked) || 0;
    // scheduled_at NULL = "as soon as possible"
    out[p] = { booked, until: booked ? Math.max(num(x.until_ms) || 0, deps.now()) : null, fresh: num(x.fresh) || 0, reposts: num(x.reposts) || 0 };
  }
  return out;
}

// How many reposted videos each platform needs now: two days ahead at the
// repost pace (booked or waiting for review), and never dry within a day -
// when its last booked post goes out in less than 24 hours and nothing waits
// for review, one more goes into review (the Agent Fleet's red line).
function needOf(platforms, fill, perDay, now) {
  const need = {};
  for (const p of platforms) {
    const f = fill[p];
    if (!f || f.fresh) continue; // its new video comes first
    let n = perDay * 2 - f.booked - f.reposts;
    if (n <= 0 && !f.reposts && f.until !== null && f.until < now + DAY) n = 1;
    if (n > 0) need[p] = n;
  }
  return need;
}

// Is there new material? (owner: "once you are out of material")
async function material() {
  const waiting = await deps.autopilot().libraryWaiting();
  const preparing = await count("SELECT COUNT(*) AS n FROM media_prep WHERE status IN ('queued','analyzing','writing','rendering')");
  const fresh = await count(
    "SELECT COUNT(DISTINCT COALESCE(prep_media_id, media_id)) AS n FROM publish_queue WHERE status = 'pending_review' AND repost_of IS NULL");
  if (waiting === null || preparing === null || fresh === null) return null;
  return { waiting, preparing, fresh, out: !waiting && !preparing && !fresh };
}

async function fileThere(mediaId) {
  const m = ((await rows('SELECT url_path, filename FROM media WHERE id = ?', [mediaId])) || [])[0];
  if (!m || !m.url_path) return false; // publishing needs a file the platforms can fetch from the server
  return deps.exists(path.join(MEDIA_DIR, path.basename(String(m.filename || m.url_path))));
}

function firstLine(text) {
  return String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
}

function shortTitle(title) {
  const t = String(title || '').replace(/^[^A-Za-z0-9]+/, '').replace(/\s+/g, ' ').trim();
  if (t.length <= 40) return t;
  const cut = t.slice(0, 40);
  return cut.slice(0, cut.lastIndexOf(' ') > 20 ? cut.lastIndexOf(' ') : 40) + '...';
}

// One video back into review: a post per connected platform. A platform keeps
// its own earlier post's video and caption (YouTube: its title too); one it
// never had gets the autopilot's caption for it, or Instagram's.
async function queueVideo(g, platforms) {
  const prep = g.prep
    ? ((await rows('SELECT output_media_id, yt_output_media_id, copy_json FROM media_prep WHERE media_id = ?', [g.prep])) || [])[0] || null
    : null;
  const copy = (prep && parseJson(prep.copy_json)) || {};
  const top = Object.values(g.best).sort((a, b) => b.score - a.score)[0].post; // where it did best
  const latest = (platform) => g.posts.filter((x) => x.platform === platform)
    .sort((a, b) => (num(b.published_ms) || 0) - (num(a.published_ms) || 0))[0] || null;
  const main = g.posts.find((x) => x.platform !== 'youtube') || top;
  const made = [];
  const skipped = [];
  const posted = new Map(); // media id -> [{queueId, platform}]
  for (const platform of platforms) {
    const own = (g.best[platform] && g.best[platform].post) || latest(platform);
    let mediaId;
    let caption;
    let options = null;
    let of;
    if (own) {
      of = own.id;
      mediaId = num(own.media_id);
      caption = own.caption;
      if (platform === 'youtube') {
        const o = parseJson(own.post_options) || {};
        options = { title: String(o.title || copy.youtube_title || firstLine(caption)).slice(0, 100) };
      }
    } else if (platform === 'youtube') {
      of = top.id;
      mediaId = num(prep && (prep.yt_output_media_id || prep.output_media_id)) || num(main.media_id);
      caption = copy.youtube_description || main.caption;
      options = { title: String(copy.youtube_title || firstLine(main.caption)).replace(/[<>]/g, '').slice(0, 100) };
    } else {
      of = top.id;
      mediaId = num(prep && prep.output_media_id) || num(main.media_id);
      caption = copy[platform] || (latest('instagram') || main).caption;
    }
    if (!mediaId || !String(caption || '').trim()) { skipped.push(platform + ': no caption'); continue; }
    if (!(await fileThere(mediaId))) { skipped.push(platform + ': the video file is gone from the server'); continue; }
    const r = await deps.query(
      "INSERT INTO publish_queue (platform, media_id, caption, status, post_options, prep_media_id, repost_of) VALUES (?,?,?,'pending_review',?,?,?)",
      [platform, mediaId, String(caption).slice(0, CAPTION_LIMIT[platform]), options ? JSON.stringify(options) : null, g.prep || null, of]
    );
    if (r && r.insertId) {
      made.push(platform);
      posted.set(mediaId, (posted.get(mediaId) || []).concat([{ queueId: r.insertId, platform }]));
    } else skipped.push(platform + ': the database refused it');
  }
  // A cover moment of its own for each video file: not the first frame (what
  // the earlier post showed), not a moment an earlier repost showed.
  for (const [mediaId, list] of posted) {
    try {
      const m = ((await rows('SELECT url_path, filename FROM media WHERE id = ?', [mediaId])) || [])[0];
      const at = m ? await deps.covers().momentFor(Object.assign({ id: mediaId }, m)) : null;
      if (at !== null && at !== undefined) await deps.covers().remember(mediaId, at, list);
    } catch (err) {
      deps.log('#' + g.key + ': no cover chosen for media #' + mediaId + ' - ' + err.message);
    }
    if (deps.seo) await deps.seo().recordExtras(list, { id: mediaId }); // never throws
  }
  return { platforms: made, skipped };
}

const listOf = (items) => (items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1]);

// platforms: the connected ones - a repost for only some of them says which.
function textFor(queued, platforms) {
  const n = queued.length;
  const names = queued.slice(0, 2).map((q) => shortTitle(q.title)).filter(Boolean);
  const used = [...new Set(queued.flatMap((q) => q.platforms || []))];
  const some = platforms && used.length && used.length < platforms.length ? listOf(used.map((p) => NAMES[p] || p)) : null;
  return (some ? 'No new videos left for ' + some + ', so ' : 'No new videos left in the Library, so ') +
    (n === 1 ? '1 past post that did well is' : n + ' past posts that did well are') +
    ' back in your review' + (names.length ? ' (' + names.join('; ') + (n > 2 ? '; ...' : '') + ')' : '') +
    ' - nothing goes out without your OK (Publish Queue). New videos you upload always come first.';
}

function done(result) {
  state.last = Object.assign({ at: deps.now() }, result);
  return state.last;
}

// One look: out of material and running low? Then the next videos that did
// well go back into review. manual = the panel's "run now" (no 10-min wait).
async function tick(opts) {
  const manual = !!(opts && opts.manual);
  const now = deps.now();
  if (state.busy) return { skipped: 'already running' };
  if (!manual && now - state.lastRunAt < EVERY_MS) return { skipped: 'looked less than 10 minutes ago' };
  state.busy = true;
  state.lastRunAt = now;
  try {
    const cfg = await deps.config();
    const s = settings(cfg);
    if (!s.on) return done({ queued: [], why: 'switched off' });
    const m = await material();
    if (!m) return done({ queued: [], why: 'the database did not answer' });
    if (m.waiting || m.preparing) {
      return done({
        queued: [],
        why: m.waiting ? pl(m.waiting, 'new video') + ' waiting to be prepared' : pl(m.preparing, 'new video') + ' being prepared'
      });
    }
    const platforms = await deps.autopilot().connectedPlatforms();
    if (!platforms || !platforms.length) return done({ queued: [], why: 'no platform is connected' });
    const fill = await fillOf(platforms);
    if (!fill) return done({ queued: [], why: 'the database did not answer' });
    if (platforms.every((p) => fill[p].fresh)) return done({ queued: [], why: pl(m.fresh, 'new video') + ' waiting for your review' });
    const posts = await loadPosts();
    if (!posts) return done({ queued: [], why: 'the database did not answer' });
    const c = await candidates(rank(posts), s, now);
    if (!c) return done({ queued: [], why: 'the database did not answer' });
    const windows = dayparts.parseWindows(cfg.publish_slots).length || 3;
    const perDay = perDayOf(s, c.good.length, windows);
    const pending = await count(
      "SELECT COUNT(DISTINCT COALESCE(prep_media_id, media_id)) AS n FROM publish_queue WHERE status = 'pending_review' AND repost_of IS NOT NULL");
    if (pending === null) return done({ queued: [], why: 'the database did not answer' });
    // Each platform two days ahead (needOf) - and never more than `buffer`
    // reposted videos waiting for the owner at once.
    const need = needOf(platforms, fill, perDay, now);
    let room = s.buffer - pending;
    if (!Object.keys(need).length || room <= 0) return done({ queued: [], perDay, why: 'enough is booked or waiting for your review' });
    if (!c.free.length) {
      return done({ queued: [], perDay, short: Object.keys(need), why: 'no past post that did well is free to repost yet', nextFreeAt: c.nextFreeAt });
    }
    const queued = [];
    const problems = [];
    for (const g of c.free) {
      const targets = platforms.filter((p) => need[p] > 0); // only the platforms that run short
      if (!targets.length || room <= 0) break;
      const r = await queueVideo(g, targets);
      if (r.skipped.length) problems.push('#' + g.key + ' ' + r.skipped.join(', '));
      if (!r.platforms.length) continue;
      for (const p of r.platforms) need[p] -= 1;
      room -= 1;
      queued.push({ key: g.key, title: g.title, platforms: r.platforms, score: Math.round(g.score * 100) / 100 });
    }
    if (queued.length) {
      deps.log('back in review: ' + queued.map((q) => '#' + q.key + ' (' + q.platforms.join(', ') + ')').join('; '));
      deps.tell(textFor(queued, platforms), { textNow: true });
    }
    return done({ queued, perDay, problems, why: queued.length ? null : 'the videos that did well have no file on the server any more' });
  } catch (err) {
    deps.log('look failed: ' + err.message);
    return done({ queued: [], why: 'failed: ' + err.message });
  } finally {
    state.busy = false;
  }
}

// The posting time for an approved repost on `platform`: the first free
// posting window (as for any post) on a day that has fewer than perDay
// reposts on that platform - so reposts go out at an even pace.
async function nextSlot(platform, daypart) {
  const cfg = await deps.config();
  const s = settings(cfg);
  const windows = dayparts.parseWindows(cfg.publish_slots);
  const now = deps.now();
  const taken = (await rows(
    'SELECT scheduled_at, repost_of FROM publish_queue WHERE platform = ? AND scheduled_at IS NOT NULL AND scheduled_at > ? AND status IN ' + HOLDS_SLOT,
    [platform, now - DAY])) || [];
  const held = new Set(taken.map((r) => dayparts.windowKey(num(r.scheduled_at), windows)).filter(Boolean));
  const ranked = rank((await loadPosts()) || []);
  const perDay = perDayOf(s, ranked.filter((g) => g.score >= 1).length, windows.length);
  const repostsOn = {};
  for (const r of taken) {
    if (!r.repost_of) continue;
    const d = dayparts.dayStart(num(r.scheduled_at));
    repostsOn[d] = (repostsOn[d] || 0) + 1;
  }
  for (const [d, n] of Object.entries(repostsOn)) {
    if (n >= perDay) windows.forEach((w, i) => held.add(d + '#' + i));
  }
  const t = dayparts.firstFreeTime(platform, windows, dayparts.slotsFor(windows, daypart), held, now + 60 * 1000);
  return t === null ? now : t; // 90 days full - as soon as possible
}

// For the Agent Fleet page and GET /api/reposts.
async function status() {
  const cfg = await deps.config();
  const s = settings(cfg);
  const now = deps.now();
  const m = await material();
  const posts = await loadPosts();
  const c = posts ? await candidates(rank(posts), s, now) : null;
  const windows = dayparts.parseWindows(cfg.publish_slots).length || 3;
  const waiting = await count(
    "SELECT COUNT(DISTINCT COALESCE(prep_media_id, media_id)) AS n FROM publish_queue WHERE status = 'pending_review' AND repost_of IS NOT NULL");
  const booked = await count(
    "SELECT COUNT(DISTINCT COALESCE(prep_media_id, media_id)) AS n FROM publish_queue WHERE status IN ('approved_publishing','publishing') AND repost_of IS NOT NULL");
  const perDay = perDayOf(s, c ? c.good.length : 0, windows);
  // The platforms reposts top up right now (each platform on its own).
  const platforms = (await deps.autopilot().connectedPlatforms()) || [];
  const fill = platforms.length ? await fillOf(platforms) : null;
  const short = m && !m.waiting && !m.preparing && fill ? Object.keys(needOf(platforms, fill, perDay, now)) : [];
  return {
    enabled: s.on,
    gap_days: s.gapDays,
    buffer: s.buffer,
    per_day: perDay,
    platforms,
    short,
    per_day_setting: s.perDay,
    material: m,
    good: c ? c.good.length : null,
    free: c ? c.free.length : null,
    next_free_at: c ? c.nextFreeAt : null,
    waiting_review: waiting,
    booked,
    next_up: c ? c.free.slice(0, 5).map((g) => ({ video: g.key, title: g.title, score: Math.round(g.score * 100) / 100, last_out: g.lastOut })) : [],
    last: state.last
  };
}

module.exports = {
  tick, nextSlot, status, EVERY_MS,
  loadPosts, rank, // housekeeping.js keeps the files of the posts that did best
  _deps: deps, _rank: rank, _perDayOf: perDayOf, _settings: settings, _textFor: textFor, _shortTitle: shortTitle, _needOf: needOf,
  _reset: () => { state.lastRunAt = 0; state.busy = false; state.last = null; }
};
