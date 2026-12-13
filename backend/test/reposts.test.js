// node --test backend/test   (no network, no database: every outside call is faked)
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const reposts = require('../src/services/reposts');

const DAY = 86400e3;
const at = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h - 4, mi || 0); // Tbilisi time -> epoch ms
const NOW = at(2026, 12, 9, 12, 0);
const IN_PLAY = ['pending_review', 'failed', 'approved_publishing', 'publishing', 'unknown', 'in_drafts'];
const HOLDS = ['approved_publishing', 'publishing', 'published', 'unknown', 'in_drafts'];
const PLATFORMS = ['instagram', 'facebook_page', 'tiktok', 'youtube'];

// Six past videos. Interactions per platform (instagram, facebook, tiktok, youtube):
//   10: 10 3 100 6   (best)            last out 30 days ago
//   11:  1 1   9 3   (below typical)
//   12:  0 0   2 1   (weak)
//   13:  5 2  50 5   (good, but out 5 days ago)
//   14:  3 1  20 -   (typical; never on YouTube - its YouTube cut is media 214)
//  515:  4 - - -     (hand-staged file 515, Instagram only)
// Typical (median) = Instagram 3, Facebook 1, TikTok 20, YouTube 3.
function world(opts) {
  const w = {
    now: NOW, queue: [], metrics: {}, media: {}, preps: {}, nextId: 1000, told: [], waiting: 0, preparing: 0,
    platforms: PLATFORMS.slice(), cfg: {}, missing: new Set(), ...(opts || {})
  };
  let id = 1;
  const post = (key, platform, inter, ageDays, extra) => {
    const r = { id: id++, platform, status: 'published', published_at: NOW - ageDays * DAY, caption: 'V' + key + ' ' + platform + ' caption\nmore', ...extra };
    w.queue.push(r);
    if (inter !== null) w.metrics[r.id] = { views: inter * 10, likes: inter, comments: 0, shares: 0, saves: 0 };
    return r;
  };
  const video = (key, nums, ageDays, ytCut) => {
    const prep = key;
    w.preps[prep] = { output_media_id: 100 + key, yt_output_media_id: ytCut ? 200 + key : null,
      copy_json: JSON.stringify({ instagram: 'copy ig ' + key, facebook_page: 'copy fb ' + key, tiktok: 'copy tt ' + key, youtube_description: 'copy yt desc ' + key, youtube_title: 'Copy YT title ' + key }) };
    w.media[100 + key] = { url_path: '/media/out' + key + '.mp4', filename: 'out' + key + '.mp4', title: '✨ Video ' + key + ' made, baked, cut and plated for our guests' };
    if (ytCut) w.media[200 + key] = { url_path: '/media/yt' + key + '.mp4', filename: 'yt' + key + '.mp4', title: '▶ YouTube cut ' + key };
    nums.forEach((n, i) => {
      if (n === null) return;
      const platform = PLATFORMS[i];
      const yt = platform === 'youtube';
      post(key, platform, n, ageDays, { media_id: yt && ytCut ? 200 + key : 100 + key, prep_media_id: prep,
        post_options: yt ? JSON.stringify({ title: 'V' + key + ' YouTube title', privacy_status: 'public' }) : null });
    });
  };
  video(10, [10, 3, 100, 6], 30, true);
  video(11, [1, 1, 9, 3], 30, true);
  video(12, [0, 0, 2, 1], 30, true);
  video(13, [5, 2, 50, 5], 5, true);
  video(14, [3, 1, 20, null], 40, true);
  w.media[515] = { url_path: '/media/hand515.mp4', filename: 'hand515.mp4', title: 'Falafel: from pot to plate' };
  post(15, 'instagram', 4, 25, { media_id: 515, prep_media_id: null });

  const key = (r) => String(r.prep_media_id || r.media_id);
  const distinct = (list) => new Set(list.map(key)).size;
  Object.assign(reposts._deps, {
    now: () => w.now,
    config: async () => ({ publish_slots: '09:30-10:00,12:45-13:00,16:00-19:00', ...w.cfg }),
    exists: (p) => !w.missing.has(path.basename(p)),
    autopilot: () => ({ libraryWaiting: async () => w.waiting, connectedPlatforms: async () => w.platforms }),
    tell: (text, o) => w.told.push({ text, textNow: !!(o && o.textNow) }),
    log: () => {},
    query: async (sql, params) => {
      const P = params || [];
      if (/COUNT\(DISTINCT CASE WHEN status IN \('approved_publishing','publishing'\)/.test(sql)) { // fillOf: per platform
        const by = {};
        for (const r of w.queue) {
          const b = (by[r.platform] = by[r.platform] || { platform: r.platform, booked: new Set(), until_ms: null, fresh: new Set(), reposts: new Set() });
          if (['approved_publishing', 'publishing'].includes(r.status)) {
            b.booked.add(key(r));
            if (r.scheduled_at) b.until_ms = Math.max(b.until_ms || 0, r.scheduled_at);
          } else if (r.status === 'pending_review') (r.repost_of ? b.reposts : b.fresh).add(key(r));
        }
        return Object.values(by).filter((b) => b.booked.size || b.fresh.size || b.reposts.size)
          .map((b) => ({ platform: b.platform, booked: b.booked.size, until_ms: b.until_ms, fresh: b.fresh.size, reposts: b.reposts.size }));
      }
      if (/LEFT JOIN post_metrics pm ON pm.queue_id = q.id\s+WHERE q.status = 'published'/.test(sql)) {
        return w.queue.filter((r) => r.status === 'published' && r.published_at).map((r) => ({
          id: r.id, platform: r.platform, media_id: r.media_id, prep_media_id: r.prep_media_id || null, caption: r.caption,
          post_options: r.post_options || null, repost_of: r.repost_of || null, published_ms: r.published_at,
          media_title: (w.media[r.media_id] || {}).title || null, ...(w.metrics[r.id] || {})
        }));
      }
      if (/SELECT DISTINCT COALESCE\(prep_media_id, media_id\) AS k FROM publish_queue WHERE status IN/.test(sql)) {
        return [...new Set(w.queue.filter((r) => IN_PLAY.includes(r.status)).map(key))].map((k) => ({ k }));
      }
      if (/status = 'dropped' AND repost_of IS NOT NULL/.test(sql)) {
        const m = new Map();
        for (const r of w.queue.filter((x) => x.status === 'dropped' && x.repost_of)) m.set(key(r), Math.max(m.get(key(r)) || 0, r.updated_at));
        return [...m].map(([k, t]) => ({ k, t }));
      }
      if (/FROM media_prep WHERE status IN \('queued'/.test(sql)) return [{ n: w.preparing }];
      if (/status = 'pending_review' AND repost_of IS NULL/.test(sql)) {
        return [{ n: distinct(w.queue.filter((r) => r.status === 'pending_review' && !r.repost_of)) }];
      }
      if (/status = 'pending_review' AND repost_of IS NOT NULL/.test(sql)) {
        return [{ n: distinct(w.queue.filter((r) => r.status === 'pending_review' && r.repost_of)) }];
      }
      if (/status IN \('approved_publishing','publishing'\) AND repost_of IS NOT NULL/.test(sql)) {
        return [{ n: distinct(w.queue.filter((r) => ['approved_publishing', 'publishing'].includes(r.status) && r.repost_of)) }];
      }
      if (/status IN \('approved_publishing','publishing'\)/.test(sql)) {
        return [{ n: distinct(w.queue.filter((r) => ['approved_publishing', 'publishing'].includes(r.status))) }];
      }
      if (/SELECT url_path, filename FROM media WHERE id = \?/.test(sql)) return w.media[P[0]] ? [w.media[P[0]]] : [];
      if (/SELECT output_media_id, yt_output_media_id, copy_json FROM media_prep WHERE media_id = \?/.test(sql)) return w.preps[P[0]] ? [w.preps[P[0]]] : [];
      if (/^INSERT INTO publish_queue/.test(sql)) {
        const id2 = ++w.nextId;
        w.queue.push({ id: id2, platform: P[0], media_id: P[1], caption: P[2], status: 'pending_review', post_options: P[3], prep_media_id: P[4], repost_of: P[5] });
        return { insertId: id2, affectedRows: 1 };
      }
      if (/SELECT scheduled_at, repost_of FROM publish_queue WHERE platform = \?/.test(sql)) {
        return w.queue.filter((r) => r.platform === P[0] && r.scheduled_at && r.scheduled_at > P[1] && HOLDS.includes(r.status))
          .map((r) => ({ scheduled_at: r.scheduled_at, repost_of: r.repost_of || null }));
      }
      throw new Error('unexpected SQL: ' + sql);
    }
  });
  reposts._reset();
  return w;
}
const fresh = (w) => w.queue.filter((r) => r.status === 'pending_review' && r.repost_of);

test('ranking: interactions against a typical post of the same platform, best first', () => {
  const w = world();
  const posts = w.queue.map((r) => ({ ...r, published_ms: r.published_at, ...(w.metrics[r.id] || {}), media_title: (w.media[r.media_id] || {}).title }));
  const ranked = reposts._rank(posts);
  assert.deepStrictEqual(ranked.map((g) => g.key), ['10', '13', '515', '14', '11', '12']); // a hand-staged video is known by its file
  assert.strictEqual(Math.round(ranked[0].score * 100) / 100, 3.33); // (10/3 + 3/1 + 100/20 + 6/3) / 4
  assert.strictEqual(ranked[3].score, 1); // exactly typical counts as did well
  assert.strictEqual(ranked[0].title, '✨ Video 10 made, baked, cut and plated for our guests', 'the main edit names the video, not the YouTube cut');
});

test('pace: auto = videos that did well / gap days, 1 to one per window; a number is kept within that', () => {
  const s = (o) => reposts._settings(o || {});
  assert.strictEqual(reposts._perDayOf(s(), 4, 3), 1);
  assert.strictEqual(reposts._perDayOf(s(), 44, 3), 2);
  assert.strictEqual(reposts._perDayOf(s(), 200, 3), 3);
  assert.strictEqual(reposts._perDayOf(s({ repost_per_day: '2' }), 4, 3), 2);
  assert.strictEqual(reposts._perDayOf(s({ repost_per_day: '9' }), 4, 3), 3);
  assert.deepStrictEqual(s(), { on: true, gapDays: 21, buffer: 3, perDay: 'auto' });
  assert.strictEqual(s({ reposts_enabled: 'false' }).on, false);
});

test('out of material: the best free videos go back into review on every platform, and the owner is told once', async () => {
  const w = world();
  const r = await reposts.tick();
  // 4 videos did well -> 1 a day -> two days ahead = 2 videos; 13 went out 5 days ago (not free)
  assert.deepStrictEqual(r.queued.map((q) => q.key), ['10', '515']);
  assert.strictEqual(r.perDay, 1);
  const rows = fresh(w);
  assert.strictEqual(rows.length, 8);
  const v10 = Object.fromEntries(rows.filter((x) => x.prep_media_id === 10).map((x) => [x.platform, x]));
  assert.deepStrictEqual(Object.keys(v10).sort(), PLATFORMS.slice().sort());
  assert.strictEqual(v10.instagram.media_id, 110);
  assert.strictEqual(v10.instagram.caption, 'V10 instagram caption\nmore', 'each platform keeps the caption it had');
  assert.strictEqual(v10.youtube.media_id, 210, "YouTube keeps its own cut");
  assert.deepStrictEqual(JSON.parse(v10.youtube.post_options), { title: 'V10 YouTube title' }, 'title kept, visibility chosen again by the owner');
  assert.strictEqual(v10.instagram.post_options, null, 'no old trending sound');
  const orig = w.queue.find((x) => x.prep_media_id === 10 && x.platform === 'tiktok' && x.status === 'published');
  assert.strictEqual(v10.tiktok.repost_of, orig.id);
  // hand-staged, Instagram only: every platform gets it, with the Instagram caption
  const v15 = Object.fromEntries(rows.filter((x) => x.media_id === 515).map((x) => [x.platform, x]));
  assert.deepStrictEqual(Object.keys(v15).sort(), PLATFORMS.slice().sort());
  assert.strictEqual(v15.tiktok.caption, 'V15 instagram caption\nmore');
  assert.strictEqual(v15.tiktok.prep_media_id, null);
  assert.deepStrictEqual(JSON.parse(v15.youtube.post_options), { title: 'V15 instagram caption' });
  assert.deepStrictEqual(w.told, [{ textNow: true, text: 'No new videos left in the Library, so 2 past posts that did well are back in your review (Video 10 made, baked, cut and plated...; Falafel: from pot to plate) - nothing goes out without your OK (Publish Queue). New videos you upload always come first.' }]);

  assert.deepStrictEqual(await reposts.tick(), { skipped: 'looked less than 10 minutes ago' });
  const again = await reposts.tick({ manual: true });
  assert.strictEqual(again.queued.length, 0);
  assert.match(again.why, /enough is booked or waiting/);
  assert.strictEqual(w.told.length, 1);
});

test('a platform it never went out on gets the autopilot caption and YouTube its own cut', async () => {
  const w = world();
  w.queue = w.queue.filter((r) => String(r.prep_media_id) !== '10' && r.media_id !== 515); // only 14 is free now
  await reposts.tick();
  const yt = fresh(w).find((x) => x.platform === 'youtube');
  assert.strictEqual(yt.prep_media_id, 14);
  assert.strictEqual(yt.media_id, 214);
  assert.strictEqual(yt.caption, 'copy yt desc 14');
  assert.deepStrictEqual(JSON.parse(yt.post_options), { title: 'Copy YT title 14' });
});

test('new material comes first: nothing is reposted while a video waits to be prepared, is prepared or waits for review', async () => {
  for (const [field, value, why] of [['waiting', 2, /2 new videos waiting to be prepared/], ['preparing', 1, /1 new video being prepared/]]) {
    const w = world({ [field]: value });
    const r = await reposts.tick();
    assert.strictEqual(r.queued.length, 0);
    assert.match(r.why, why);
    assert.strictEqual(fresh(w).length, 0);
  }
  const w = world();
  PLATFORMS.forEach((p, i) => w.queue.push({ id: 900 + i, platform: p, media_id: 777, prep_media_id: 77, status: 'pending_review', caption: 'new' }));
  const r = await reposts.tick();
  assert.match(r.why, /1 new video waiting for your review/);
  assert.strictEqual(w.told.length, 0);
});

// 13 Dec 2026: the 12 videos fetched from TikTok went back to TikTok as they
// were; their edits were booked for days on the other three, TikTok had two
// posts left today and the all-platforms count said "enough is booked".
const booked = (w, platform, prep, inHours) => w.queue.push({
  id: ++w.nextId, platform, media_id: 300 + prep, prep_media_id: prep, status: 'approved_publishing', scheduled_at: NOW + inHours * 3600e3, caption: 'booked'
});

test('each platform is topped up on its own: TikTok runs dry while the other three are booked for days', async () => {
  const w = world();
  for (const p of ['instagram', 'facebook_page', 'youtube']) { booked(w, p, 30, 20); booked(w, p, 31, 46); }
  booked(w, 'tiktok', 40, 1); booked(w, 'tiktok', 41, 6); // two left today: 13:00 and 18:00
  const r = await reposts.tick();
  assert.deepStrictEqual(r.queued.map((q) => [q.key, q.platforms]), [['10', ['tiktok']]], 'one repost, for TikTok only');
  const rows = fresh(w);
  assert.deepStrictEqual(rows.map((x) => [x.platform, x.caption]), [['tiktok', 'V10 tiktok caption\nmore']]);
  assert.deepStrictEqual(w.told, [{ textNow: true, text: 'No new videos left for TikTok, so 1 past post that did well is back in your review (Video 10 made, baked, cut and plated...) - nothing goes out without your OK (Publish Queue). New videos you upload always come first.' }]);
  // waiting for the owner now: no second one
  const again = await reposts.tick({ manual: true });
  assert.strictEqual(again.queued.length, 0);
  assert.match(again.why, /enough is booked or waiting/);
  // the owner approved it for tomorrow 09:50: TikTok is more than a day ahead
  Object.assign(rows[0], { status: 'approved_publishing', scheduled_at: NOW + 26 * 3600e3 });
  assert.strictEqual((await reposts.tick({ manual: true })).queued.length, 0);
});

test('new videos waiting for review on the other three do not keep TikTok waiting', async () => {
  const w = world();
  ['instagram', 'facebook_page', 'youtube'].forEach((p, i) => w.queue.push({ id: 910 + i, platform: p, media_id: 377, prep_media_id: 77, status: 'pending_review', caption: 'new' }));
  const r = await reposts.tick();
  assert.deepStrictEqual(r.queued.map((q) => [q.key, q.platforms]), [['10', ['tiktok']], ['515', ['tiktok']]], 'two days ahead for TikTok');
  assert.deepStrictEqual(fresh(w).map((x) => x.platform), ['tiktok', 'tiktok'], 'nothing extra for the three with a new video');
  assert.match(w.told[0].text, /^No new videos left for TikTok, so 2 past posts that did well are back in your review/);
});

test('the repost status names the platforms being topped up', async () => {
  const w = world();
  for (const p of ['instagram', 'facebook_page', 'youtube']) { booked(w, p, 30, 20); booked(w, p, 31, 46); }
  booked(w, 'tiktok', 40, 1);
  w.queue.push({ id: 920, platform: 'instagram', status: 'approved_publishing', repost_of: 1, prep_media_id: 50, media_id: 350, scheduled_at: NOW + 50 * 3600e3 });
  const st = await reposts.status();
  assert.deepStrictEqual(st.platforms, PLATFORMS);
  assert.deepStrictEqual(st.short, ['tiktok']);
  assert.deepStrictEqual(reposts._needOf(['tiktok'], { tiktok: { booked: 3, until: NOW + 2 * DAY, fresh: 0, reposts: 0 } }, 1, NOW), {}, 'a day ahead and more: fine');
  assert.deepStrictEqual(reposts._needOf(['tiktok'], { tiktok: { booked: 0, until: null, fresh: 0, reposts: 0 } }, 1, NOW), { tiktok: 2 });
  assert.deepStrictEqual(reposts._needOf(['tiktok'], { tiktok: { booked: 0, until: null, fresh: 1, reposts: 0 } }, 1, NOW), {}, 'its new video comes first');
});

test('the owner dropping a repost keeps that video away for the gap', async () => {
  const w = world();
  w.queue.push({ id: 901, platform: 'instagram', media_id: 110, prep_media_id: 10, status: 'dropped', repost_of: 1, updated_at: NOW - 3 * DAY });
  const r = await reposts.tick();
  assert.deepStrictEqual(r.queued.map((q) => q.key), ['515', '14']);
});

test('a missing video file is skipped on that platform and reported', async () => {
  const w = world();
  w.missing.add('out10.mp4');
  const r = await reposts.tick();
  const v10 = fresh(w).filter((x) => x.prep_media_id === 10);
  assert.deepStrictEqual(v10.map((x) => x.platform), ['youtube'], 'its YouTube cut is still there');
  assert.match(r.problems[0], /#10 instagram: the video file is gone from the server/);
});

test('switched off, master switch matters elsewhere: off = nothing', async () => {
  const w = world({ cfg: { reposts_enabled: 'false' } });
  const r = await reposts.tick();
  assert.strictEqual(r.why, 'switched off');
  assert.strictEqual(fresh(w).length, 0);
});

test('nothing free: says when the next one is free', async () => {
  const w = world({ cfg: { repost_gap_days: '60' } });
  const r = await reposts.tick();
  assert.strictEqual(r.queued.length, 0);
  assert.strictEqual(r.nextFreeAt, NOW - 40 * DAY + 60 * DAY); // video 14 (out 40 days ago) comes free first
});

test('approved reposts are booked at the repost pace: a day with its repost takes no second one', async () => {
  const w = world(); // 4 videos did well -> 1 repost a day
  const tomorrow0930 = at(2026, 12, 10, 9, 30);
  assert.strictEqual(await reposts.nextSlot('instagram', 'morning'), tomorrow0930, 'today 09:30 has passed');
  w.queue.push({ id: 902, platform: 'instagram', status: 'approved_publishing', scheduled_at: at(2026, 12, 10, 16, 0), repost_of: 1 });
  assert.strictEqual(await reposts.nextSlot('instagram', 'morning'), at(2026, 12, 11, 9, 30), '10 Dec already has its repost');
  w.queue[w.queue.length - 1].repost_of = null; // a new video booked there instead holds only its own window
  assert.strictEqual(await reposts.nextSlot('instagram', 'morning'), tomorrow0930);
  assert.strictEqual(await reposts.nextSlot('facebook_page', 'evening'), at(2026, 12, 9, 12, 50), "Facebook's time in today's 12:45 window");
});

test('owner text: plain words, short titles', () => {
  assert.strictEqual(reposts._shortTitle('✨ Meat-filled flatbread made, baked, cut and plated for guests'), 'Meat-filled flatbread made, baked, cut...');
  assert.strictEqual(reposts._textFor([{ title: 'Kitchen At Work, Plates Out' }]),
    'No new videos left in the Library, so 1 past post that did well is back in your review (Kitchen At Work, Plates Out) - nothing goes out without your OK (Publish Queue). New videos you upload always come first.');
});
