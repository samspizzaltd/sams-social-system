// node --test backend/test   (no network, no database: every outside call is faked)
// Storage housekeeping (owner, 12 Dec 2026): "keep the media files intact ...
// also the scheduled for publishing and published, but remove all dropped ones
// ... when a redo is finished, remove and delete the older version
// automatically ... keep only 120 of the top performing videos".
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const hk = require('../src/services/housekeeping');

const DAY = 86400e3;
const MB = 1048576;
const NOW = Date.UTC(2026, 11, 12, 8, 0);
const S = (o) => Object.assign(hk.settings({}), o || {});

// A small world: media rows, publish queue rows, preps, MagicCut jobs.
function world() {
  const media = [];
  const queue = [];
  const preps = [];
  const jobs = [];
  let q = 1;
  const edit = (id, o) => media.push(Object.assign({ id, kind: 'rendered', title: '✨ Edit ' + id, size_bytes: 10 * MB, created_ms: NOW - 30 * DAY }, o || {}));
  const row = (mediaId, status, o) => queue.push(Object.assign({ id: q++, media_id: mediaId, status, platform: 'instagram', published_ms: status === 'published' ? NOW - 30 * DAY : null }, o || {}));
  return { media, queue, preps, jobs, covers: [], ranked: [], edit, row };
}
const ids = (p, rule) => p.purge.filter((x) => !rule || x.rule === rule).map((x) => x.id).sort((a, b) => a - b);

test('dropped: an edit whose every post was dropped goes; waiting, booked, failed or published ones stay', () => {
  const w = world();
  w.edit(1); w.row(1, 'dropped'); w.row(1, 'dropped', { platform: 'tiktok' });
  w.edit(2); w.row(2, 'dropped'); w.row(2, 'pending_review', { platform: 'tiktok' });
  w.edit(3); w.row(3, 'approved_publishing');
  w.edit(4); w.row(4, 'failed');
  w.edit(5); w.row(5, 'unknown');
  w.edit(6); w.row(6, 'dropped'); w.row(6, 'published', { platform: 'tiktok' });
  const p = hk.plan(w, S(), NOW);
  assert.deepStrictEqual(ids(p), [1]);
  assert.match(p.purge[0].reason, /all its posts were dropped/);
});

test('the owner\'s Library is never touched: only rendered edits are candidates', () => {
  const w = world();
  w.media.push({ id: 7, kind: 'video', title: 'raw', size_bytes: 50 * MB, created_ms: NOW - 90 * DAY });
  w.row(7, 'dropped');
  w.media.push({ id: 8, kind: 'sound', title: 'track', size_bytes: MB, created_ms: NOW - 90 * DAY });
  w.media.push({ id: 9, kind: 'photo', title: 'pic', size_bytes: MB, created_ms: NOW - 90 * DAY });
  assert.deepStrictEqual(hk.plan(w, S(), NOW).purge, []);
});

test('replaced: an older version with no post goes once a day old - never the current version or the owner\'s own edit', () => {
  const w = world();
  w.preps.push({ media_id: 305, status: 'staged', output_media_id: 347, yt_output_media_id: 348 });
  w.edit(347); w.row(347, 'pending_review', { prep_media_id: 305 });
  w.edit(348); w.row(348, 'pending_review', { prep_media_id: 305, platform: 'youtube' });
  w.edit(333, { title: '✨ Restaurant tour' }); // leftover of the failed edit (its job never reported it)
  w.edit(334, { title: '✨ YouTube: old cut' }); w.jobs.push({ output_media_id: 334, prep_media_id: 305 });
  w.edit(400, { created_ms: NOW - 3600e3 }); // made an hour ago - may still get its posts
  w.edit(401, { title: 'MenuCard #12' }); // the owner's own render (no ✨, no video)
  w.edit(402, { title_source: 'owner' }); // renamed by the owner
  w.edit(403, { content_id: 5 });
  w.preps.push({ media_id: 500, status: 'staged', output_media_id: 404, yt_output_media_id: null });
  w.edit(404); // current version, no platform connected yet
  const p = hk.plan(w, S(), NOW);
  assert.deepStrictEqual(ids(p), [333, 334]);
  assert.match(p.purge.find((x) => x.id === 334).reason, /older version of video #305, replaced by a redo/);
  assert.match(p.purge.find((x) => x.id === 333).reason, /left over from an edit that failed/);
});

test('"when a redo is finished": an older version waits while its video is being made again', () => {
  const w = world();
  w.preps.push({ media_id: 20, status: 'rendering', output_media_id: null, yt_output_media_id: null });
  w.edit(21); w.row(21, 'dropped', { prep_media_id: 20 });
  w.edit(22); w.jobs.push({ output_media_id: 22, prep_media_id: 20 });
  let p = hk.plan(w, S(), NOW);
  assert.deepStrictEqual(ids(p), []);
  assert.strictEqual(p.waiting.length, 2);
  w.preps[0].status = 'staged'; // the new version is ready
  w.preps[0].output_media_id = 23;
  w.edit(23); w.row(23, 'pending_review', { prep_media_id: 20 });
  p = hk.plan(w, S(), NOW);
  assert.deepStrictEqual(ids(p), [21, 22]);
});

test('a dropped current version stays while another post of the same video still waits for the owner', () => {
  const w = world();
  w.preps.push({ media_id: 30, status: 'staged', output_media_id: 31, yt_output_media_id: 32 });
  w.edit(31); w.row(31, 'dropped', { prep_media_id: 30 });
  w.edit(32); w.row(32, 'pending_review', { prep_media_id: 30, platform: 'youtube' });
  assert.deepStrictEqual(ids(hk.plan(w, S(), NOW)), []);
  w.queue[1].status = 'dropped';
  assert.deepStrictEqual(ids(hk.plan(w, S(), NOW)), [31, 32]);
});

test('cap: only the best keep_top posted videos keep their files; recent and re-booked ones always do', () => {
  const w = world();
  // four posted videos (main edit + YouTube cut each), ranked 41 > 42 > 43 > 44
  for (const k of [41, 42, 43, 44]) {
    w.preps.push({ media_id: k, status: 'staged', output_media_id: k * 10, yt_output_media_id: k * 10 + 1 });
    w.edit(k * 10); w.row(k * 10, 'published', { prep_media_id: k });
    w.edit(k * 10 + 1); w.row(k * 10 + 1, 'published', { prep_media_id: k, platform: 'youtube' });
  }
  w.ranked = [{ key: '41', score: 3 }, { key: '42', score: 2 }, { key: '43', score: 1.5 }, { key: '44', score: 0.5 }];
  let p = hk.plan(w, S({ keepTop: 2 }), NOW);
  assert.deepStrictEqual(ids(p, 'cap'), [430, 431, 440, 441]);
  assert.match(p.purge[0].reason, /not among the 2 best \(place 3\) - the posts stay live/);
  assert.deepStrictEqual(p.kept, { videos: 2, bytes: 40 * MB, recent: 0, recentBytes: 0, booked: 0, bookedBytes: 0 });
  // 44 went out yesterday: its numbers are still coming in; 43 is booked again (a repost)
  for (const r of w.queue.filter((x) => x.prep_media_id === 44)) r.published_ms = NOW - DAY;
  w.row(430, 'approved_publishing', { prep_media_id: 43, repost_of: 7 });
  p = hk.plan(w, S({ keepTop: 2 }), NOW);
  assert.deepStrictEqual(ids(p), []);
  assert.strictEqual(p.kept.recent, 1);
  assert.strictEqual(p.kept.booked, 1);
});

test('space: the kept posted videos stay within posted_mb, the lowest ranked go first; no numbers = after the ranked ones', () => {
  const w = world();
  for (const k of [51, 52, 53]) {
    w.edit(k); w.row(k, 'published', { prep_media_id: null, published_ms: NOW - (100 - k) * DAY });
  }
  w.ranked = [{ key: '52', score: 2 }, { key: '51', score: 1 }]; // 53 has no numbers
  const p = hk.plan(w, S({ keepTop: 120, postedMb: 25 }), NOW); // room for two 10 MB videos
  assert.deepStrictEqual(ids(p), [53]);
  assert.strictEqual(p.purge[0].rule, 'space');
  assert.match(p.purge[0].reason, /would pass 25 MB/);
});

test('cover pictures go 3 days after their posts are out - not while a post still waits', () => {
  const w = world();
  w.media.push({ id: 60, kind: 'cover', title: 'cover a', size_bytes: 200000, created_ms: NOW - 5 * DAY });
  w.media.push({ id: 61, kind: 'cover', title: 'cover b', size_bytes: 200000, created_ms: NOW - 5 * DAY });
  w.media.push({ id: 62, kind: 'cover', title: 'cover c', size_bytes: 200000, created_ms: NOW - DAY });
  w.row(1000, 'published'); w.row(1000, 'approved_publishing');
  w.covers = [{ queue_id: 1, image_media_id: 60 }, { queue_id: 2, image_media_id: 61 }];
  assert.deepStrictEqual(ids(hk.plan(w, S(), NOW)), [60]);
  w.covers = null; // the table did not answer: no cover picture is removed
  assert.deepStrictEqual(ids(hk.plan(w, S(), NOW)), []);
});

test('settings: defaults 120 / 14 days / 1,000 MB; a bad value falls back; off is off', () => {
  assert.deepStrictEqual(hk.settings({}), { on: true, keepTop: 120, graceDays: 14, postedMb: 1000 });
  assert.deepStrictEqual(hk.settings({ housekeeping_keep_top: 'x', housekeeping_grace_days: '0', housekeeping_posted_mb: '5' }),
    { on: true, keepTop: 120, graceDays: 0, postedMb: 100 });
  assert.strictEqual(hk.settings({ housekeeping_enabled: 'false' }).on, false);
});

test('a run: each file is checked again right before it goes; the row stays with its old size, the file is deleted', async () => {
  const w = world();
  w.edit(1, { filename: 'aaa.mp4', url_path: '/media/aaa.mp4' }); w.row(1, 'dropped');
  w.edit(2, { filename: 'bbb.mp4', url_path: '/media/bbb.mp4' }); w.row(2, 'dropped');
  const updates = [];
  const unlinked = [];
  let approvedMeanwhile = false;
  Object.assign(hk._deps, {
    now: () => NOW,
    config: async () => ({}),
    log: () => {},
    unlink: (p) => unlinked.push(path.basename(p)),
    reposts: () => ({ loadPosts: async () => [], rank: () => [] }),
    query: async (sql, params) => {
      const P = params || [];
      if (/FROM media WHERE kind IN \('rendered','cover'\) AND purged_at IS NULL/.test(sql)) return w.media;
      if (/FROM publish_queue$/.test(sql)) return w.queue;
      if (/FROM media_prep$/.test(sql)) return w.preps;
      if (/FROM render_jobs WHERE template = 'MagicCut'/.test(sql)) return [];
      if (/FROM post_covers/.test(sql)) return [];
      if (/SELECT id FROM publish_queue WHERE media_id = \?/.test(sql)) {
        approvedMeanwhile = true;
        return P[0] === 2 ? [{ id: 99 }] : []; // media 2 was approved since the plan was made
      }
      if (/SELECT media_id FROM media_prep WHERE \(output_media_id = \?/.test(sql)) return [];
      if (/SELECT filename, url_path, size_bytes FROM media WHERE id = \?/.test(sql)) {
        const m = w.media.find((x) => x.id === P[0]);
        return m ? [m] : [];
      }
      if (/^UPDATE media SET purged_at = NOW\(\)/.test(sql)) { updates.push(P); return { affectedRows: 1 }; }
      throw new Error('unexpected SQL: ' + sql);
    }
  });
  hk._reset();
  const r = await hk.tick({ manual: true });
  assert.ok(approvedMeanwhile);
  assert.strictEqual(r.removed, 1);
  assert.strictEqual(r.skipped_at_the_last_check, 1);
  assert.strictEqual(r.mb, 10);
  assert.deepStrictEqual(unlinked, ['aaa.mp4']);
  assert.deepStrictEqual(updates[0].slice(1), [10 * MB, 1]);
  assert.match(updates[0][0], /all its posts were dropped/);
  // a dry run removes nothing
  updates.length = 0;
  unlinked.length = 0;
  const d = await hk.tick({ dryRun: true });
  assert.strictEqual(d.dry_run, true);
  assert.strictEqual(d.files, 2);
  assert.deepStrictEqual([updates.length, unlinked.length], [0, 0]);
});
