// node --test backend/test   (no network, no database: every outside call is faked)
// Repost covers (owner, 12 Dec 2026): "when reposting a best performing
// content, always use a different point in from the video, so when someone is
// looking at the main page does not see the same cover photo of the video".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// A fake database for the files that load db directly (metaPublish).
let accountRow = null;
const dbFile = require.resolve(path.join(__dirname, '..', 'src', 'database', 'db'));
require.cache[dbFile] = {
  id: dbFile, filename: dbFile, loaded: true,
  exports: { query: async (sql) => (/FROM accounts WHERE platform = \?/.test(sql) ? (accountRow ? [accountRow] : []) : []) }
};
const covers = require('../src/services/covers');
const metaPublish = require('../src/services/metaPublish');
const reposts = require('../src/services/reposts');

// A minimal MP4: ftyp, then moov holding mvhd (version 0 or 1).
function mp4(seconds, version) {
  const box = (type, body) => {
    const b = Buffer.alloc(8);
    b.writeUInt32BE(8 + body.length, 0);
    b.write(type, 4, 'latin1');
    return Buffer.concat([b, body]);
  };
  const scale = 1000;
  let mvhd;
  if (version === 1) {
    mvhd = Buffer.alloc(32);
    mvhd[0] = 1;
    mvhd.writeUInt32BE(scale, 20);
    mvhd.writeBigUInt64BE(BigInt(Math.round(seconds * scale)), 24);
  } else {
    mvhd = Buffer.alloc(20);
    mvhd.writeUInt32BE(scale, 12);
    mvhd.writeUInt32BE(Math.round(seconds * scale), 16);
  }
  const trak = box('trak', Buffer.alloc(16));
  return Buffer.concat([box('ftyp', Buffer.from('isom0000isommp41', 'latin1')), box('free', Buffer.alloc(4)),
    box('moov', Buffer.concat([trak, box('mvhd', Buffer.concat([mvhd, Buffer.alloc(80)]))]))]);
}

test('the length of an MP4 comes from its movie header (no ffmpeg on the server)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covers-test-'));
  try {
    const a = path.join(dir, 'a.mp4');
    const b = path.join(dir, 'b.mp4');
    const c = path.join(dir, 'c.mp4');
    fs.writeFileSync(a, mp4(31.4, 0));
    fs.writeFileSync(b, mp4(12.25, 1));
    fs.writeFileSync(c, Buffer.from('not a video at all'));
    assert.strictEqual(covers.mp4DurationMs(a), 31400);
    assert.strictEqual(covers.mp4DurationMs(b), 12250);
    assert.strictEqual(covers.mp4DurationMs(c), null);
    assert.strictEqual(covers.mp4DurationMs(path.join(dir, 'missing.mp4')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a real edit, when this PC has one: the same length ffprobe reads', () => {
  const out = path.join(__dirname, '..', '..', 'video', 'out');
  const file = fs.existsSync(out) && fs.readdirSync(out).find((f) => /MagicCut\.mp4$/.test(f));
  if (!file) return; // not on the PC
  const ms = covers.mp4DurationMs(path.join(out, file));
  assert.ok(ms > 3000 && ms < 10 * 60e3, 'length ' + ms);
});

test('each repost shows a moment of its own: not the first frame, not an earlier repost\'s moment, not the end card', () => {
  assert.strictEqual(covers.pickCover(30000, []), 15000); // the middle first
  assert.strictEqual(covers.pickCover(30000, [15000]), 9000);
  assert.strictEqual(covers.pickCover(30000, [15000, 9000]), 21000);
  assert.strictEqual(covers.pickCover(30000, [15000, 9000, 21000]), 12000);
  // never the first second (the hook's title card) nor the last 3.5 s (logo)
  for (let used = [], i = 0; i < 12; i++) {
    const t = covers.pickCover(30000, used);
    assert.ok(t >= 1500 && t <= 26500, 'moment ' + t);
    used.push(t);
  }
  assert.strictEqual(covers.pickCover(8000, []), 4000);
  assert.ok(covers.pickCover(8000, [4000]) <= 8000 - 2000);
  assert.strictEqual(covers.pickCover(2500, []), null); // too short for another moment
  assert.strictEqual(covers.pickCover(null, []), null);
  assert.strictEqual(covers.clock(75400), '1:15');
});

test('Instagram gets the moment as thumb_offset; refused over it, the reel goes with its own cover and says so', async () => {
  accountRow = { business_account_id: '1784', access_token: 'tok' };
  const sent = [];
  let refuseCover = false;
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    const p = new URLSearchParams(init.body);
    sent.push(Object.fromEntries(p));
    if (refuseCover && p.has('thumb_offset')) return { status: 400, json: async () => ({ error: { message: 'Invalid parameter thumb_offset' } }) };
    return { status: 200, json: async () => ({ id: 'C' + sent.length }) };
  };
  try {
    let r = await metaPublish.igCreateContainer('https://x/media/a.mp4', 'cap', { cover_ms: 15000 });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(sent[0].thumb_offset, '15000');
    r = await metaPublish.igCreateContainer('https://x/media/a.mp4', 'cap', null);
    assert.strictEqual(sent[1].thumb_offset, undefined, 'a new post keeps Instagram\'s own cover');
    refuseCover = true;
    sent.length = 0;
    r = await metaPublish.igCreateContainer('https://x/media/a.mp4', 'cap', { cover_ms: 9000 });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(sent.length, 2);
    assert.strictEqual(sent[1].thumb_offset, undefined);
    assert.match(r.uploadWarning, /refused the chosen cover moment/);
  } finally {
    global.fetch = realFetch;
  }
});

test('a repost: one cover moment per video file - Instagram, Facebook and TikTok share the edit\'s, YouTube its cut\'s', async () => {
  const told = [];
  const queue = [];
  let id = 1;
  const pub = (platform, mediaId, nums) => {
    queue.push({ id: id++, platform, media_id: mediaId, prep_media_id: 10, caption: platform + ' caption', post_options: null,
      repost_of: null, published_ms: Date.UTC(2026, 10, 1), media_title: '✨ Video 10', likes: nums, comments: 0, shares: 0, saves: 0 });
  };
  pub('instagram', 110, 10); pub('facebook_page', 110, 3); pub('tiktok', 110, 100); pub('youtube', 210, 6);
  const inserted = [];
  const asked = [];
  const remembered = [];
  Object.assign(reposts._deps, {
    now: () => Date.UTC(2026, 11, 12, 8, 0),
    config: async () => ({ publish_slots: '09:30-10:00,12:45-13:00,16:00-19:00' }),
    exists: () => true,
    autopilot: () => ({ libraryWaiting: async () => 0, connectedPlatforms: async () => ['instagram', 'facebook_page', 'tiktok', 'youtube'] }),
    tell: (t) => told.push(t),
    log: () => {},
    covers: () => ({
      momentFor: async (m) => { asked.push(m.id); return m.id === 110 ? 15000 : 7000; },
      remember: async (mediaId, at, posts) => { remembered.push({ mediaId, at, posts: posts.map((p) => p.platform) }); }
    }),
    query: async (sql, params) => {
      const P = params || [];
      if (/WHERE q.status = 'published'/.test(sql)) return queue;
      if (/AS k FROM publish_queue WHERE status IN/.test(sql)) return [];
      if (/status = 'dropped' AND repost_of IS NOT NULL/.test(sql)) return [];
      if (/FROM media_prep WHERE status IN \('queued'/.test(sql)) return [{ n: 0 }];
      if (/COUNT\(DISTINCT/.test(sql)) return [{ n: 0 }];
      if (/SELECT url_path, filename FROM media WHERE id = \?/.test(sql)) return [{ url_path: '/media/f' + P[0] + '.mp4', filename: 'f' + P[0] + '.mp4' }];
      if (/SELECT output_media_id, yt_output_media_id, copy_json FROM media_prep/.test(sql)) return [{ output_media_id: 110, yt_output_media_id: 210, copy_json: '{}' }];
      if (/^INSERT INTO publish_queue/.test(sql)) { inserted.push(P); return { insertId: 900 + inserted.length }; }
      throw new Error('unexpected SQL: ' + sql);
    }
  });
  reposts._reset();
  const r = await reposts.tick({ manual: true });
  assert.strictEqual(r.queued.length, 1, JSON.stringify(r));
  assert.deepStrictEqual(asked.sort(), [110, 210]);
  assert.deepStrictEqual(remembered, [
    { mediaId: 110, at: 15000, posts: ['instagram', 'facebook_page', 'tiktok'] },
    { mediaId: 210, at: 7000, posts: ['youtube'] }
  ]);
  assert.ok(inserted.every((p) => !/cover/.test(String(p[3]))), 'the cover is not in post_options (approving rewrites those)');
});

test('after a Facebook or YouTube repost is out, its cover picture is set; a refusal is noted, never thrown', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covers-test-'));
  const notes = [];
  const calls = [];
  const realMediaDir = path.join(__dirname, '..', '..', 'media');
  const img = path.join(realMediaDir, 'cover-test-' + process.pid + '.jpg');
  let created = false;
  try {
    if (!fs.existsSync(realMediaDir)) fs.mkdirSync(realMediaDir, { recursive: true });
    fs.writeFileSync(img, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    created = true;
    Object.assign(covers._deps, {
      log: () => {},
      query: async (sql, params) => {
        if (/SELECT cover_ms, image_media_id FROM post_covers WHERE queue_id = \?/.test(sql)) return params[0] === 3 ? [{ cover_ms: 15000, image_media_id: null }] : [{ cover_ms: 15000, image_media_id: 77 }];
        if (/SELECT filename, url_path FROM media WHERE id = \?/.test(sql)) return [{ filename: path.basename(img), url_path: '/media/' + path.basename(img) }];
        if (/^UPDATE post_covers SET result = \?/.test(sql)) { notes.push(params); return { affectedRows: 1 }; }
        return [];
      },
      meta: () => ({ pageSetThumbnail: async (v, f) => { calls.push(['fb', v, path.basename(f)]); return { ok: true }; } }),
      youtube: () => ({ setThumbnail: async (v) => { calls.push(['yt', v]); return { ok: false, error: 'custom thumbnails need a verified channel' }; } })
    });
    await covers.afterPublish({ id: 1, platform: 'facebook_page' }, { mediaId: 'FB1' });
    await covers.afterPublish({ id: 2, platform: 'youtube' }, { mediaId: 'YT1' });
    await covers.afterPublish({ id: 3, platform: 'facebook_page' }, { mediaId: 'FB2' });
    await covers.afterPublish({ id: 4, platform: 'instagram' }, { mediaId: 'IG1' }); // took the moment at upload
    assert.deepStrictEqual(calls, [['fb', 'FB1', path.basename(img)], ['yt', 'YT1']]);
    assert.deepStrictEqual(notes.map((n) => [n[1], n[0]]), [
      [1, 'cover set (0:15)'],
      [2, 'refused: custom thumbnails need a verified channel'],
      [3, 'the PC had not made the cover picture in time - the platform keeps its own cover']
    ]);
  } finally {
    if (created) fs.rmSync(img, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
