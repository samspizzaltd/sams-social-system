const fs = require('fs');
const path = require('path');
const db = require('../database/db');

// Repost covers (owner, 2026-12-12): "when reposting a best performing
// content, always use a different point in from the video, so when someone is
// looking at the main page does not see the same cover photo of the video".
//
// - Every repost post gets a cover moment of its own (post_covers.cover_ms):
//   away from the first frame (the cover the first post showed) and from the
//   moments earlier reposts of the same video showed - never in the first
//   second, never on the end card.
// - Instagram and TikTok take the moment itself (Instagram thumb_offset,
//   TikTok thumbnail_offset / video_cover_timestamp_ms) - scheduler.js hands
//   it to the publisher as post option cover_ms.
// - Facebook and YouTube take only a picture: the PC worker cuts that frame
//   out of the video (a 'Cover' job: the clearest frame within half a second
//   of the moment, which then becomes the moment for every platform) and,
//   once the post is out, it is set as that post's cover. Best effort: a post
//   never waits for its cover and never fails over it.
// - The owner sees the cover on the repost's card before he approves it.

const MEDIA_DIR = path.join(__dirname, '..', '..', '..', 'media');
// Where in the video a repost's cover may come from, in order of preference.
const FRACTIONS = [0.5, 0.3, 0.7, 0.4, 0.6, 0.25, 0.75, 0.35, 0.65, 0.45, 0.55, 0.2, 0.8];
const PICTURE_PLATFORMS = ['facebook_page', 'youtube'];

const deps = {
  query: (sql, params) => db.query(sql, params),
  // loaded on use (they load this file)
  meta: () => require('./metaPublish'),
  youtube: () => require('./youtubePublish'),
  log: (msg) => console.log('[covers] ' + msg)
};

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function fileOf(m) {
  const name = m && (m.filename || m.url_path);
  return name ? path.join(MEDIA_DIR, path.basename(String(name))) : null;
}

// Length of an MP4 in milliseconds, read from its movie header (mvhd) - no
// ffmpeg on the server. null when the file is missing or not an MP4.
function mp4DurationMs(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const head = Buffer.alloc(16);
    // One box header at `at`: {len, type, hdr} - or null when it makes no sense.
    const box = (at, end) => {
      if (at + 8 > end) return null;
      fs.readSync(fd, head, 0, 16, at);
      let len = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      let hdr = 8;
      if (len === 1) { len = Number(head.readBigUInt64BE(8)); hdr = 16; } else if (len === 0) len = end - at;
      return len >= hdr && at + len <= end ? { len, type, hdr } : null;
    };
    for (let at = 0, b = box(0, size); b; at += b.len, b = box(at, size)) {
      if (b.type !== 'moov') continue;
      const end = at + b.len;
      for (let c = at + b.hdr, m = box(c, end); m; c += m.len, m = box(c, end)) {
        if (m.type !== 'mvhd') continue;
        const v = Buffer.alloc(32);
        fs.readSync(fd, v, 0, 32, c + m.hdr);
        const long = v[0] === 1; // version 1: 64-bit times
        const scale = long ? v.readUInt32BE(20) : v.readUInt32BE(12);
        const length = long ? Number(v.readBigUInt64BE(24)) : v.readUInt32BE(16);
        return scale ? Math.round((length * 1000) / scale) : null;
      }
      return null;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } }
  }
}

// The cover moment for a repost of a video `durationMs` long, given the
// moments its earlier posts showed (the first frame always counts as shown).
// null = too short to have another moment worth showing.
function pickCover(durationMs, used) {
  const d = num(durationMs);
  if (d === null || d < 3000) return null;
  const lo = Math.min(1500, d * 0.2); // the first second is the hook's title card
  const hi = Math.max(lo, d - Math.min(3500, d * 0.25)); // the end card (logo) is not a cover
  const gap = Math.max(1500, d * 0.12);
  const shown = [0].concat((used || []).map(num).filter((n) => n !== null && n >= 0));
  let best = null;
  let bestGap = -1;
  for (const f of FRACTIONS) {
    const t = Math.round(Math.min(hi, Math.max(lo, d * f)) / 100) * 100;
    const nearest = Math.min(...shown.map((u) => Math.abs(u - t)));
    if (nearest >= gap) return t;
    if (nearest > bestGap) { best = t; bestGap = nearest; }
  }
  return best;
}

const clock = (ms) => {
  const s = Math.max(0, Math.round(num(ms) / 1000) || 0);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

// The moments earlier posts of this video (file) showed as their cover:
// reposts that went out. null = the database did not answer.
async function shownFor(mediaId) {
  const r = await deps.query(
    "SELECT c.cover_ms FROM post_covers c JOIN publish_queue q ON q.id = c.queue_id WHERE c.media_id = ? AND q.status = 'published'",
    [mediaId]);
  return Array.isArray(r) ? r.map((x) => num(x.cover_ms)).filter((n) => n !== null) : null;
}

// A repost's cover: the moment for `media` (a media row with its file).
async function momentFor(media) {
  const file = fileOf(media);
  const duration = file ? mp4DurationMs(file) : null;
  if (duration === null) return null;
  const shown = await shownFor(media.id);
  return pickCover(duration, shown || []);
}

// The repost posts of one video file got their rows: remember each one's
// cover, and ask the PC worker for the picture when Facebook or YouTube is
// among them. posts: [{queueId, platform}].
async function remember(mediaId, coverMs, posts) {
  if (coverMs === null || coverMs === undefined || !posts.length) return null;
  for (const p of posts) {
    await deps.query('INSERT IGNORE INTO post_covers (queue_id, media_id, cover_ms) VALUES (?,?,?)', [p.queueId, mediaId, coverMs]);
  }
  // One picture for every platform: the worker also settles the exact frame
  // (the clearest within half a second), which Instagram and TikTok then use
  // too, and the owner sees it on the card.
  const job = await deps.query(
    "INSERT INTO render_jobs (template, params, media_ids, status) VALUES ('Cover', ?, ?, 'queued')",
    [JSON.stringify({ cover_for: mediaId, cover_ms: coverMs, queue_ids: posts.map((p) => p.queueId) }), String(mediaId)]);
  if (!job || !job.insertId) return null;
  await deps.query(
    'UPDATE post_covers SET job_id = ? WHERE queue_id IN (' + posts.map(() => '?').join(',') + ')',
    [job.insertId].concat(posts.map((p) => p.queueId)));
  return job.insertId;
}

// The worker's Cover job finished: its picture (and the exact moment it
// settled on) go to the posts that have not started uploading yet.
async function onJobStatus(jobId, status, outputMediaId, coverMs) {
  const id = num(jobId);
  if (id === null) return;
  const job = await deps.query("SELECT id FROM render_jobs WHERE id = ? AND template = 'Cover'", [id]);
  if (!Array.isArray(job) || !job.length) return;
  if (status !== 'done') {
    deps.log('job #' + id + ' failed - Instagram and TikTok still use the chosen moment; Facebook and YouTube keep their own cover');
    return;
  }
  const image = num(outputMediaId);
  const at = num(coverMs);
  if (image !== null && image > 0) {
    await deps.query('UPDATE post_covers SET image_media_id = ? WHERE job_id = ?', [image, id]);
  }
  // The settled moment only for posts not uploading yet: one already sent
  // keeps the moment it went out with.
  if (at !== null && at >= 0) {
    await deps.query(
      'UPDATE post_covers c JOIN publish_queue q ON q.id = c.queue_id SET c.cover_ms = ? WHERE c.job_id = ? AND q.creation_id IS NULL',
      [Math.round(at), id]);
  }
}

// The cover of one post, for the publisher (scheduler.js) - null when none.
async function forPost(queueId) {
  const r = await deps.query('SELECT cover_ms, image_media_id FROM post_covers WHERE queue_id = ?', [queueId]);
  if (!Array.isArray(r) || !r.length || num(r[0].cover_ms) === null) return null;
  return { cover_ms: num(r[0].cover_ms), image_media_id: num(r[0].image_media_id) };
}

// For the Publish Queue cards: queue id -> {cover_ms, at, image_url, result}.
async function forPosts(queueIds) {
  const ids = (queueIds || []).map(num).filter((n) => n !== null);
  if (!ids.length) return new Map();
  const r = await deps.query(
    'SELECT c.queue_id, c.cover_ms, c.result, m.url_path AS image_url FROM post_covers c LEFT JOIN media m ON m.id = c.image_media_id' +
    ' WHERE c.queue_id IN (' + ids.map(() => '?').join(',') + ')', ids);
  const out = new Map();
  for (const x of Array.isArray(r) ? r : []) {
    out.set(Number(x.queue_id), { cover_ms: num(x.cover_ms), at: clock(x.cover_ms), image_url: x.image_url || null, result: x.result || null });
  }
  return out;
}

async function note(queueId, text) {
  await deps.query('UPDATE post_covers SET result = ? WHERE queue_id = ?', [String(text).slice(0, 300), queueId]);
}

// A post is out: Facebook and YouTube get the cover picture now. Never throws;
// what the platform said is kept on the post's cover row.
async function afterPublish(row, result) {
  try {
    if (!row || !PICTURE_PLATFORMS.includes(row.platform)) return;
    const c = await forPost(row.id);
    if (!c) return;
    const videoId = String((result && result.mediaId) || '');
    if (!videoId) return note(row.id, 'no video id came back - the platform keeps its own cover');
    if (!c.image_media_id) return note(row.id, 'the PC had not made the cover picture in time - the platform keeps its own cover');
    const m = await deps.query('SELECT filename, url_path FROM media WHERE id = ?', [c.image_media_id]);
    const file = Array.isArray(m) && m.length ? fileOf(m[0]) : null;
    if (!file || !fs.existsSync(file)) return note(row.id, 'the cover picture is gone from the server - the platform keeps its own cover');
    const r = row.platform === 'youtube'
      ? await deps.youtube().setThumbnail(videoId, file)
      : await deps.meta().pageSetThumbnail(videoId, file);
    await note(row.id, r.ok ? 'cover set (' + clock(c.cover_ms) + ')' : 'refused: ' + String(r.error || 'no answer').slice(0, 250));
    deps.log('row #' + row.id + ' (' + row.platform + '): ' + (r.ok ? 'cover set' : 'cover refused - ' + r.error));
  } catch (err) {
    deps.log('row #' + (row && row.id) + ': cover not set - ' + err.message);
  }
}

module.exports = {
  mp4DurationMs, pickCover, momentFor, remember, onJobStatus, forPost, forPosts, afterPublish, clock,
  PICTURE_PLATFORMS, _deps: deps
};
