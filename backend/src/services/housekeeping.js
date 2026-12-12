const fs = require('fs');
const path = require('path');
const db = require('../database/db');
const brandConfig = require('./brandConfig');

// Storage housekeeping (owner, 2026-12-12, after the hosting account reached
// 70% of its 3,000 MB - the social system's edits were 1.2 GB of it): "you can
// keep the media files intact and do not delete them, also the scheduled for
// publishing and published, but remove all dropped ones ... when a redo is
// finished, remove and delete the older version automatically ... keep only
// 120 of the top performing videos".
//
// Only the autopilot's rendered edits (and repost cover pictures) are ever
// removed - never a Library video, photo or sound the owner uploaded. The file
// goes, the media row stays (the post history keeps its name): url_path and
// filename NULL, size_bytes 0, purged_bytes = the size it had, purge_reason.
// Every PC-made edit also stays on the PC (video/out).
//
// Rules, every 6 hours and 2 minutes after a redo finishes:
//  - dropped: every post of the edit was dropped (by the owner, or replaced
//    by a newer version) - removed;
//  - replaced: an older version of a video that was made again (or the
//    leftover of an edit that failed), with no post at all - removed once it
//    is a day old;
//    both wait while their video is being remade ("when a redo is finished");
//  - cap: posted videos are ranked the way reposts pick "did well" (likes +
//    comments + shares + saves against a typical post of the platform); only
//    the best keep_top (120) keep their files - a video out less than
//    grace_days (14) ago keeps them while its numbers come in; a video with a
//    post waiting or booked (a repost) always keeps them;
//  - space: the kept posted videos also stay within posted_mb (1,000 MB) -
//    the lowest ranked go first - so the shared account can never fill up
//    (120 videos at today's ~25 MB each would be the whole 3,000 MB);
//  - cover: a repost's cover picture, 3 days after its posts are out.
// Anything waiting for the owner, approved, uploading, failed (retryable) or
// unconfirmed is never touched - checked again right before each removal.

const MEDIA_DIR = path.join(__dirname, '..', '..', '..', 'media');
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const EVERY_MS = 6 * HOUR;
const FIRST_RUN_MS = HOUR; // after a restart: the first look an hour later
const SOON_MS = 2 * 60e3; // after a redo finished
const ORPHAN_AGE_MS = DAY; // an edit with no post may still be about to get one
const COVER_AGE_MS = 3 * DAY;
const MB = 1048576;
const IN_PLAY = ['pending_review', 'approved_publishing', 'publishing', 'unknown', 'in_drafts', 'failed'];
const MID_WORK = ['queued', 'analyzing', 'analyzed', 'writing', 'rendering'];
const SQL_IN_PLAY = "('" + IN_PLAY.join("','") + "')";

const deps = {
  query: (sql, params) => db.query(sql, params),
  config: () => brandConfig.get(),
  now: () => Date.now(),
  unlink: (p) => fs.unlinkSync(p),
  reposts: () => require('./reposts'), // its ranking of what did well
  log: (msg) => console.log('[housekeeping] ' + msg)
};

const state = { lastRunAt: 0, busy: false, last: null, armed: false, soonTimer: null, startedAt: 0 };

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const mb = (b) => Math.round((Number(b) || 0) / MB);

function settings(cfg) {
  const c = cfg || {};
  const on = String(c.housekeeping_enabled === undefined || c.housekeeping_enabled === null ? 'true' : c.housekeeping_enabled);
  const grace = num(c.housekeeping_grace_days);
  return {
    on: on.trim().toLowerCase() !== 'false',
    keepTop: clamp(Math.round(num(c.housekeeping_keep_top) || 120), 1, 10000),
    graceDays: clamp(Math.round(grace === null ? 14 : grace), 0, 365),
    postedMb: clamp(Math.round(num(c.housekeeping_posted_mb) || 1000), 100, 100000)
  };
}

async function rows(sql, params) {
  const r = await deps.query(sql, params || []);
  return Array.isArray(r) ? r : null; // null = the database did not answer
}

// Everything the rules look at. null = the database did not answer.
async function load() {
  const media = await rows(
    "SELECT id, kind, title, filename, url_path, size_bytes, content_id, title_source, UNIX_TIMESTAMP(created_at) * 1000 AS created_ms" +
    " FROM media WHERE kind IN ('rendered','cover') AND purged_at IS NULL");
  const queue = await rows('SELECT id, platform, media_id, prep_media_id, status, UNIX_TIMESTAMP(published_at) * 1000 AS published_ms FROM publish_queue');
  const preps = await rows('SELECT media_id, status, output_media_id, yt_output_media_id FROM media_prep');
  // Which video an edit was made for: its MagicCut job's prep_media_id (read
  // without loading the whole edit plan).
  const jobs = await rows(
    "SELECT output_media_id, LOCATE('\"prep_media_id\":', params) AS at, SUBSTRING(params, LOCATE('\"prep_media_id\":', params) + 16, 12) AS hint" +
    " FROM render_jobs WHERE template = 'MagicCut' AND output_media_id IS NOT NULL");
  const covers = await rows('SELECT queue_id, image_media_id FROM post_covers WHERE image_media_id IS NOT NULL');
  const posts = await deps.reposts().loadPosts();
  if (!media || !queue || !preps || !jobs || !posts) return null;
  return {
    media, queue, preps,
    jobs: jobs.map((j) => ({ output_media_id: num(j.output_media_id), prep_media_id: num(j.at) ? parseInt(String(j.hint), 10) || null : null })),
    covers, // null = unknown (then no cover picture is removed)
    ranked: deps.reposts().rank(posts)
  };
}

function push(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
}

const keyOf = (q) => String(num(q.prep_media_id) || num(q.media_id));

// What to remove and why - no database, no files (tests call it directly).
function plan(d, s, now) {
  const rowsOf = new Map();
  for (const q of d.queue) push(rowsOf, num(q.media_id), q);
  const prepById = new Map(d.preps.map((p) => [num(p.media_id), p]));
  const current = new Set();
  const prepOf = new Map();
  for (const p of d.preps) {
    for (const k of ['output_media_id', 'yt_output_media_id']) {
      const id = num(p[k]);
      if (id) { current.add(id); prepOf.set(id, num(p.media_id)); }
    }
  }
  for (const j of d.jobs) if (j.output_media_id && j.prep_media_id && !prepOf.has(j.output_media_id)) prepOf.set(j.output_media_id, j.prep_media_id);
  for (const q of d.queue) {
    const id = num(q.media_id);
    if (id && num(q.prep_media_id) && !prepOf.has(id)) prepOf.set(id, num(q.prep_media_id));
  }
  const beingRemade = (id) => {
    const p = prepById.get(prepOf.get(id));
    return !!p && MID_WORK.includes(String(p.status));
  };
  const inPlayKeys = new Set(d.queue.filter((q) => IN_PLAY.includes(q.status)).map(keyOf));
  const lastOut = new Map();
  for (const q of d.queue) {
    if (q.status !== 'published') continue;
    const k = keyOf(q);
    lastOut.set(k, Math.max(lastOut.get(k) || 0, num(q.published_ms) || 0));
  }

  const purge = [];
  const waiting = [];
  const groups = new Map(); // posted videos: key -> {key, title, media, bytes, lastOut}
  const item = (m, rule, reason) => ({ id: num(m.id), title: m.title || null, bytes: num(m.size_bytes) || 0, rule, reason });

  for (const m of d.media) {
    if (m.kind !== 'rendered') continue;
    const id = num(m.id);
    const rs = rowsOf.get(id) || [];
    if (rs.some((q) => IN_PLAY.includes(q.status))) continue; // waiting for the owner, booked or on its way
    const out = rs.filter((q) => q.status === 'published');
    if (out.length) {
      const k = keyOf(out[0]);
      let g = groups.get(k);
      if (!g) { g = { key: k, title: null, media: [], bytes: 0, lastOut: lastOut.get(k) || 0 }; groups.set(k, g); }
      g.media.push(m);
      g.bytes += num(m.size_bytes) || 0;
      if (!g.title || out[0].platform !== 'youtube') g.title = m.title || g.title;
      continue;
    }
    if (rs.length && rs.every((q) => q.status === 'dropped')) {
      if (beingRemade(id)) { waiting.push(item(m, 'dropped', 'its video is being remade - removed once the new version is ready')); continue; }
      // The current version while another post of the same video still waits
      // for the owner: he may still use it (YouTube falls back to it).
      if (current.has(id) && inPlayKeys.has(String(prepOf.get(id)))) continue;
      const old = prepOf.has(id) && !current.has(id);
      purge.push(item(m, 'dropped', old ? 'an older version of video #' + prepOf.get(id) + ' (its posts were replaced by a redo)' : 'all its posts were dropped'));
      continue;
    }
    if (rs.length) continue; // some other state - left alone
    if (current.has(id)) continue; // the current version of a video
    const autopilots = prepOf.has(id) || /^✨/.test(String(m.title || ''));
    if (!autopilots || m.title_source === 'owner' || num(m.content_id)) continue; // an edit the owner made or named himself
    if (now - (num(m.created_ms) || now) < ORPHAN_AGE_MS) continue;
    if (beingRemade(id)) { waiting.push(item(m, 'replaced', 'its video is being remade - removed once the new version is ready')); continue; }
    purge.push(item(m, 'replaced', prepOf.has(id)
      ? 'an older version of video #' + prepOf.get(id) + ', replaced by a redo'
      : 'left over from an edit that failed'));
  }

  // Posted videos: best first (the reposts ranking), then those without
  // numbers, newest first.
  const order = [];
  for (const r of d.ranked || []) if (groups.has(String(r.key))) order.push(Object.assign(groups.get(String(r.key)), { score: r.score }));
  const ranked = new Set(order.map((g) => g.key));
  order.push(...[...groups.values()].filter((g) => !ranked.has(g.key)).sort((a, b) => b.lastOut - a.lastOut));
  const budget = s.postedMb * MB;
  let place = 0;
  let keptBytes = 0;
  let full = false;
  const kept = { videos: 0, bytes: 0, recent: 0, recentBytes: 0, booked: 0, bookedBytes: 0 };
  for (const g of order) {
    if (inPlayKeys.has(g.key)) { kept.booked += 1; kept.bookedBytes += g.bytes; continue; }
    if (now - g.lastOut < s.graceDays * DAY) { kept.recent += 1; kept.recentBytes += g.bytes; continue; }
    place += 1;
    let rule = null;
    let reason = null;
    if (place > s.keepTop) {
      rule = 'cap';
      reason = 'posted video #' + g.key + ' is not among the ' + s.keepTop + ' best (place ' + place + ') - the posts stay live on the platforms';
    } else if (full || keptBytes + g.bytes > budget) {
      full = true;
      rule = 'space';
      reason = 'posted video #' + g.key + ' (place ' + place + ') - the kept posted videos would pass ' + s.postedMb + ' MB - the posts stay live on the platforms';
    }
    if (rule) {
      for (const m of g.media) purge.push(item(m, rule, reason));
    } else {
      keptBytes += g.bytes;
      kept.videos += 1;
      kept.bytes += g.bytes;
    }
  }

  // Repost cover pictures, once their posts are out (or gone).
  if (d.covers) {
    const usedBy = new Map();
    for (const c of d.covers) push(usedBy, num(c.image_media_id), num(c.queue_id));
    const statusOf = new Map(d.queue.map((q) => [num(q.id), q.status]));
    for (const m of d.media) {
      if (m.kind !== 'cover') continue;
      if (now - (num(m.created_ms) || now) < COVER_AGE_MS) continue;
      if ((usedBy.get(num(m.id)) || []).some((qid) => IN_PLAY.includes(statusOf.get(qid)))) continue;
      purge.push(item(m, 'cover', 'a repost cover picture no longer needed'));
    }
  }
  return { purge, waiting, kept, settings: s };
}

function summary(p) {
  const byRule = {};
  let bytes = 0;
  for (const x of p.purge) {
    const r = (byRule[x.rule] = byRule[x.rule] || { files: 0, mb: 0, bytes: 0 });
    r.files += 1;
    r.bytes += x.bytes;
    bytes += x.bytes;
  }
  for (const r of Object.values(byRule)) { r.mb = mb(r.bytes); delete r.bytes; }
  return {
    files: p.purge.length,
    mb: mb(bytes),
    by_rule: byRule,
    waiting_for_a_redo: p.waiting.length,
    posted_kept: {
      best: p.kept.videos, best_mb: mb(p.kept.bytes),
      recent: p.kept.recent, recent_mb: mb(p.kept.recentBytes),
      booked_again: p.kept.booked, booked_again_mb: mb(p.kept.bookedBytes)
    },
    items: p.purge.slice(0, 300).map((x) => ({ id: x.id, title: x.title, mb: Math.round((x.bytes / MB) * 10) / 10, rule: x.rule, reason: x.reason }))
  };
}

// One file: checked again (nothing new may have claimed it), the row marked,
// then the file deleted. false = left alone.
async function purgeOne(x) {
  const busy = await rows('SELECT id FROM publish_queue WHERE media_id = ? AND status IN ' + SQL_IN_PLAY + ' LIMIT 1', [x.id]);
  if (!busy || busy.length) return false;
  if (x.rule === 'dropped' || x.rule === 'replaced') {
    // The current version of a video that is waiting for nothing yet - never.
    const cur = await rows(
      "SELECT media_id FROM media_prep WHERE (output_media_id = ? OR yt_output_media_id = ?) AND status IN ('staged','rendering') LIMIT 1", [x.id, x.id]);
    if (!cur || (cur.length && x.rule === 'replaced')) return false;
  }
  const m = await rows("SELECT filename, url_path, size_bytes FROM media WHERE id = ? AND kind IN ('rendered','cover') AND purged_at IS NULL", [x.id]);
  if (!m || !m.length) return false;
  const upd = await deps.query(
    'UPDATE media SET purged_at = NOW(), purge_reason = ?, purged_bytes = ?, size_bytes = 0, url_path = NULL, filename = NULL,' +
    // a naming the file never got is over (it would wait for ever on the Agent Fleet page)
    " ai_status = IF(ai_status IN ('queued','working'), 'failed', ai_status) WHERE id = ? AND purged_at IS NULL",
    [String(x.reason).slice(0, 200), num(m[0].size_bytes) || 0, x.id]);
  if (!upd || !upd.affectedRows) return false;
  const name = m[0].filename || m[0].url_path;
  if (name) {
    try {
      deps.unlink(path.join(MEDIA_DIR, path.basename(String(name))));
    } catch (err) {
      if (err.code !== 'ENOENT') deps.log('media #' + x.id + ': marked removed but the file could not be deleted (' + err.message + ') - the orphan sweep will take it');
    }
  }
  x.bytes = num(m[0].size_bytes) || 0;
  return true;
}

function done(result) {
  state.last = Object.assign({ at: deps.now() }, result);
  return state.last;
}

// One look. opts: {manual} = now, whatever the timer says; {dryRun} = only
// say what would go; {soon} = the look after a redo finished.
async function tick(opts) {
  const o = opts || {};
  const now = deps.now();
  if (state.busy) return { skipped: 'already running' };
  if (!o.manual && !o.dryRun && !o.soon && now - state.lastRunAt < EVERY_MS) return { skipped: 'looked less than 6 hours ago' };
  state.busy = true;
  try {
    const s = settings(await deps.config());
    if (!s.on && !o.dryRun) return done({ removed: 0, why: 'switched off (setting housekeeping_enabled)' });
    const d = await load();
    if (!d) return o.dryRun ? { why: 'the database did not answer' } : done({ removed: 0, why: 'the database did not answer' });
    const p = plan(d, s, now);
    if (o.dryRun) return Object.assign({ dry_run: true, settings: s }, summary(p));
    state.lastRunAt = now;
    state.armed = true;
    const removed = [];
    for (const x of p.purge) if (await purgeOne(x)) removed.push(x);
    const result = summary(Object.assign({}, p, { purge: removed }));
    if (removed.length) {
      deps.log('removed ' + removed.length + ' file' + (removed.length === 1 ? '' : 's') + ', ' + result.mb + ' MB freed (' +
        Object.entries(result.by_rule).map(([k, v]) => k + ' ' + v.files).join(', ') + ')');
    }
    return done(Object.assign({ removed: removed.length, skipped_at_the_last_check: p.purge.length - removed.length }, result));
  } catch (err) {
    deps.log('look failed: ' + err.message);
    return done({ removed: 0, why: 'failed: ' + err.message });
  } finally {
    state.busy = false;
  }
}

// A redo finished (autopilot.js): its older version goes in 2 minutes - not
// within the first hour after a restart, before the first full look.
function soon() {
  if (!state.armed || state.soonTimer) return;
  state.soonTimer = setTimeout(() => {
    state.soonTimer = null;
    tick({ soon: true }).catch(() => {});
  }, SOON_MS);
  if (state.soonTimer.unref) state.soonTimer.unref();
}

// For GET /api/housekeeping: the settings, what is stored, the last look and
// what the next one would remove.
async function status() {
  const s = settings(await deps.config());
  const stored = await rows(
    "SELECT kind, COUNT(*) AS files, COALESCE(SUM(size_bytes),0) AS bytes FROM media WHERE purged_at IS NULL AND kind <> 'montage' GROUP BY kind");
  const gone = await rows('SELECT COUNT(*) AS files, COALESCE(SUM(purged_bytes),0) AS bytes FROM media WHERE purged_at IS NOT NULL');
  const next = await tick({ dryRun: true });
  return {
    enabled: s.on,
    keep_top: s.keepTop,
    grace_days: s.graceDays,
    posted_limit_mb: s.postedMb,
    stored: stored ? stored.map((r) => ({ kind: r.kind, files: num(r.files), mb: mb(r.bytes) })) : null,
    removed_so_far: gone && gone.length ? { files: num(gone[0].files), mb: mb(gone[0].bytes) } : null,
    last: state.last,
    next_look_at: state.lastRunAt ? state.lastRunAt + EVERY_MS : state.startedAt + FIRST_RUN_MS,
    would_remove_now: next
  };
}

// For the Agent Fleet page (fleet.js): cheap - no plan, just what is stored
// and what the last look did.
async function light() {
  const s = settings(await deps.config());
  const stored = await rows(
    "SELECT kind, COUNT(*) AS files, COALESCE(SUM(size_bytes),0) AS bytes FROM media WHERE kind <> 'montage' AND url_path IS NOT NULL GROUP BY kind");
  const gone = await rows('SELECT COUNT(*) AS files, COALESCE(SUM(purged_bytes),0) AS bytes FROM media WHERE purged_at IS NOT NULL');
  return {
    settings: s,
    stored, // null = the database did not answer
    removed: gone && gone.length ? { files: num(gone[0].files) || 0, bytes: num(gone[0].bytes) || 0 } : null,
    last: state.last,
    startedAt: state.startedAt
  };
}

function start() {
  state.startedAt = deps.now();
  setTimeout(() => {
    state.armed = true;
    tick().catch(() => {});
    setInterval(() => tick().catch(() => {}), 15 * 60e3); // tick itself keeps the 6-hour pace
  }, FIRST_RUN_MS);
  console.log('[housekeeping] first look in an hour, then every 6 hours');
}

module.exports = {
  tick, soon, status, light, start, plan, settings,
  _deps: deps, _summary: summary,
  _reset: () => { state.lastRunAt = 0; state.busy = false; state.last = null; state.armed = false; }
};
