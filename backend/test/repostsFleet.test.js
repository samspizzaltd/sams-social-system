// node --test backend/test   (no network, no database: db.query is faked)
// 13 Dec 2026: TikTok ran dry while Instagram, Facebook and YouTube were
// booked for days (the 12 videos fetched from TikTok went back to TikTok as
// they were). The Agent Fleet lights that tell the owner about it, and the
// montage edits that waited for a name since 3 Dec.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const HOUR = 3600e3;
const NOW = Date.UTC(2026, 11, 13, 6, 30); // 13 Dec 10:30 Tbilisi
const tb = (d, h, mi) => Date.UTC(2026, 11, d, h - 4, mi || 0);

let world = {};
const dbFile = require.resolve(path.join(__dirname, '..', 'src', 'database', 'db'));
require.cache[dbFile] = {
  id: dbFile, filename: dbFile, loaded: true,
  exports: {
    query: async (sql, params) => {
      const P = params || [];
      world.sql.push(sql);
      if (/status = 'approved_publishing' GROUP BY platform/.test(sql)) return world.booked || [];
      if (/status = 'pending_review' GROUP BY platform/.test(sql)) return world.pending || [];
      if (/MAX\(published_at\)/.test(sql)) return [{ t: NOW - 3 * HOUR }];
      if (/SELECT media_id FROM media_prep WHERE output_media_id = \?/.test(sql)) return world.prepOf[P[0]] ? [{ media_id: world.prepOf[P[0]] }] : [];
      if (/SELECT \* FROM media WHERE id = \?/.test(sql)) return world.media[P[0]] ? [Object.assign({}, world.media[P[0]])] : [];
      if (/^INSERT INTO render_jobs/.test(sql)) { world.jobs.push({ template: 'Describe', params: P[0] }); return { insertId: 990 + world.jobs.length }; }
      if (/^UPDATE media/.test(sql)) return { affectedRows: 1 };
      if (/^DELETE FROM render_jobs/.test(sql)) return { affectedRows: 0 };
      return [];
    }
  }
};
const fleet = require('../src/services/fleet');
const reposts = require('../src/services/reposts');
const namer = require('../src/services/mediaNamer');

const ALL = ['instagram', 'facebook_page', 'tiktok', 'youtube'];
const ctx = () => ({ now: NOW, on: true, ap: { connected: ALL }, routes: {} });
function reset(w) { world = Object.assign({ sql: [], jobs: [], media: {}, prepOf: {} }, w || {}); }

test('booked ahead: a platform with posts left today says when its last one goes out, not "nothing booked"', async () => {
  reset({
    booked: [
      { platform: 'instagram', n: 6, until: tb(15, 9, 30) }, { platform: 'facebook_page', n: 7, until: tb(15, 9, 40) },
      { platform: 'youtube', n: 6, until: tb(14, 19, 0) }, { platform: 'tiktok', n: 2, until: tb(13, 18, 0) }
    ]
  });
  const a = await fleet._scheduleAgent(ctx());
  assert.strictEqual(a.light, 'red');
  assert.strictEqual(a.status, "TikTok's last booked post goes out today 18:00 - nothing waiting for your review");
  reset({ booked: [{ platform: 'instagram', n: 6, until: tb(15, 9, 30) }, { platform: 'facebook_page', n: 7, until: tb(15, 9, 40) }, { platform: 'youtube', n: 6, until: tb(14, 19, 0) }] });
  assert.strictEqual((await fleet._scheduleAgent(ctx())).status, 'TikTok has nothing booked - nothing waiting for your review');
  // a TikTok repost waiting for the owner turns it amber
  reset({ booked: [{ platform: 'instagram', n: 6, until: tb(15, 9, 30) }, { platform: 'facebook_page', n: 7, until: tb(15, 9, 40) }, { platform: 'youtube', n: 6, until: tb(14, 19, 0) }, { platform: 'tiktok', n: 2, until: tb(13, 18, 0) }], pending: [{ platform: 'tiktok', n: 1 }] });
  const b = await fleet._scheduleAgent(ctx());
  assert.strictEqual(b.light, 'amber');
  assert.match(b.status, /^TikTok runs out within 24 hours - posts are waiting for your review$/);
});

test('reposts light: TikTok topped up while the other three have a new video waiting', async () => {
  reset();
  const base = { enabled: true, gap_days: 21, per_day: 1, good: 39, free: 21, next_free_at: null, waiting_review: 0, booked: 0, last: null, next_up: [], platforms: ALL };
  reposts.status = async () => Object.assign({}, base, { material: { waiting: 0, preparing: 0, fresh: 1, out: false }, short: ['tiktok'] });
  const a = await fleet._repostsAgent(ctx());
  assert.strictEqual(a.light, 'green');
  assert.strictEqual(a.status, 'TikTok has no new videos - 21 past posts that did well ready to go back into your review');
  assert.ok(a.details.includes('Topping up TikTok - less than two days of posts booked there'));
  reposts.status = async () => Object.assign({}, base, { material: { waiting: 0, preparing: 0, fresh: 1, out: false }, short: [] });
  assert.strictEqual((await fleet._repostsAgent(ctx())).status, 'Not needed - 1 new video waiting for your review');
  reposts.status = async () => Object.assign({}, base, { material: { waiting: 0, preparing: 0, fresh: 0, out: true }, short: ['tiktok'], waiting_review: 1 });
  assert.strictEqual((await fleet._repostsAgent(ctx())).status, 'No new videos - circulating past posts that did well: 1 repost waiting for your review');
});

test('an edit made from a montage is named from its own frames, not left waiting for the montage', async () => {
  reset({
    prepOf: { 278: 260 },
    media: {
      278: { id: 278, kind: 'rendered', title: 'Stacked Pizza Burger Build', ai_status: 'queued', ai_job_id: null, ai_requested_at: new Date(Date.UTC(2026, 11, 3, 17, 9)) },
      260: { id: 260, kind: 'montage', title: 'Montage: pizza burger', ai_status: null, title_source: null }
    }
  });
  const r = await namer.request(278);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.step, 'waiting-for-worker', 'a Describe job for the PC');
  assert.deepStrictEqual(world.jobs.map((j) => JSON.parse(j.params)), [{ describe_media_id: 278 }]);
  // an edit of a normal Library video still waits for (and takes) its video's name
  reset({
    prepOf: { 347: 305 },
    media: {
      347: { id: 347, kind: 'rendered', title: 'x', ai_status: 'queued', ai_job_id: null, ai_requested_at: new Date(Date.UTC(2026, 11, 3, 17, 9)) },
      305: { id: 305, kind: 'video', title: 'Halal food', ai_status: 'queued', ai_requested_at: new Date(NOW), title_source: null }
    }
  });
  assert.strictEqual((await namer.request(347)).body.step, 'waiting-for-video');
  assert.strictEqual(world.jobs.length, 0);
});
