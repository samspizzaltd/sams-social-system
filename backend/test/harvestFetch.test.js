// node --test backend/test   (no network, no database: every outside call is faked)
// TikTok videos listed by the harvest are fetched by the video worker on the
// owner's PC (2026-12-09): one 'Fetch' render job per video.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');

// ---- a fake database, in place before harvest.js loads it ----
const w = { jobs: [], media: [], queue: [], deleted: [], nextId: 500, down: false };
const fakeDb = {
  async query(sql, params) {
    if (w.down) return null;
    if (/^SELECT id, status, error, params, output_media_id FROM render_jobs WHERE template = 'Fetch'/.test(sql)) {
      return w.jobs.filter((j) => j.template === 'Fetch').sort((a, b) => b.id - a.id).map((j) => ({ ...j }));
    }
    if (/^INSERT INTO render_jobs/.test(sql)) {
      assert.match(sql, /'Fetch'/);
      const id = ++w.nextId;
      w.jobs.push({ id, template: 'Fetch', status: 'queued', params: params[0], error: null, output_media_id: null });
      return { insertId: id, affectedRows: 1 };
    }
    if (/^SELECT id FROM media WHERE note LIKE/.test(sql)) {
      const tag = params[0].replace(/\\(.)/g, '$1').replace(/%$/, '');
      return w.media.filter((m) => m.note.startsWith(tag)).map((m) => ({ id: m.id }));
    }
    if (/^INSERT INTO media/.test(sql)) {
      const id = ++w.nextId;
      w.media.push({ id, title: params[1], filename: params[2], note: params[5] });
      return { insertId: id, affectedRows: 1 };
    }
    if (/^INSERT INTO publish_queue/.test(sql)) {
      const id = ++w.nextId;
      w.queue.push({ id, platform: params[0], media_id: params[1], caption: params[2], status: params[3] });
      return { insertId: id, affectedRows: 1 };
    }
    if (/^DELETE FROM render_jobs WHERE template = 'Fetch' AND status = 'queued' AND params LIKE/.test(sql)) {
      const inner = params[0].replace(/^%|%$/g, '');
      const gone = w.jobs.filter((j) => j.template === 'Fetch' && j.status === 'queued' && j.params.includes(inner));
      w.jobs = w.jobs.filter((j) => !gone.includes(j));
      w.deleted.push(...gone.map((j) => j.id));
      return { affectedRows: gone.length };
    }
    throw new Error('unexpected query in test: ' + sql.slice(0, 80));
  }
};
function stub(rel, exports) {
  const file = require.resolve(path.join(__dirname, '..', 'src', rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
stub('database/db', fakeDb);
stub('services/metaPublish', {});
stub('services/tiktokBusiness', {});
stub('services/youtubePublish', {});
const harvest = require('../src/services/harvest');

const A = '7674961023958256914';
const B = '7639997927368183047';
const C = '7682330033872030983';
const link = (id) => 'https://www.tiktok.com/@samspizzaltd/video/' + id;
const tt = (id, views, extra) => ({ platform: 'tiktok', id, views, title: 'Video ' + id.slice(-3), permalink: link(id), caption: 'Caption ' + id.slice(-3) + ' #samspizza', timestamp: null, ...extra });
const job = (id, status, p) => ({ id: ++w.nextId, template: 'Fetch', status, error: status === 'failed' ? 'TikTok did not give the video' : null, output_media_id: null,
  params: JSON.stringify({ platform: 'tiktok', id, url: link(id), views: 1000, title: 'T', caption: 'C', ...(p || {}) }) });
const file = (name) => ({ filename: 'up-' + name + '.mp4', originalname: name + '.mp4', mimetype: 'video/mp4', size: 123456 });
function reset() {
  w.jobs = []; w.media = []; w.queue = []; w.deleted = []; w.down = false;
  harvest._state.manual = [];
}

test('a harvest hands each listed TikTok video to the PC once; failed ones are tried again; YouTube stays manual', async () => {
  reset();
  w.jobs.push(job(B, 'queued'), job(C, 'failed'));
  const n = await harvest.queueFetches([tt(A, 59188), tt(B, 42525), tt(C, 36657), { platform: 'youtube', id: 'abcdefghijk', views: 9000, permalink: 'https://www.youtube.com/shorts/abcdefghijk' }]);
  assert.strictEqual(n, 2);
  const made = w.jobs.filter((j) => j.status === 'queued').map((j) => JSON.parse(j.params));
  assert.deepStrictEqual(made.map((p) => p.id).sort(), [A, B, C].filter((id) => id !== B).concat(B).sort());
  const a = made.find((p) => p.id === A);
  assert.strictEqual(a.platform, 'tiktok');
  assert.strictEqual(a.url, link(A));
  assert.strictEqual(a.views, 59188);
  assert.strictEqual(a.caption, 'Caption 914 #samspizza');
  assert.strictEqual(typeof a.id, 'string');
  // asking again changes nothing: all three are on their way
  assert.strictEqual(await harvest.queueFetches([tt(A, 59188), tt(B, 42525), tt(C, 36657)]), 0);
});

test('no database: nothing is queued and nothing breaks', async () => {
  reset();
  w.down = true;
  assert.strictEqual(await harvest.queueFetches([tt(A, 59188)]), 0);
});

test('a video without a proper id or link is never handed to the PC', async () => {
  reset();
  assert.strictEqual(await harvest.queueFetches([tt('12ab', 9000), tt(A, 9000, { permalink: '' })]), 0);
  assert.strictEqual(w.jobs.length, 0);
});

test("the PC's upload after a server restart still gets the video's views, title and caption from its job", async () => {
  reset();
  w.jobs.push(job(A, 'rendering', { views: 59188, title: 'Uncle Sami kebab', caption: 'Kebab in Tbilisi 🔥' }));
  const r = await harvest.stageUpload(file('2026-08-17_' + A), 'tiktok', A, 'pc');
  assert.strictEqual(r.status, 201);
  assert.strictEqual(w.media.length, 1);
  assert.strictEqual(w.media[0].title, 'Repost 59K views - Uncle Sami kebab');
  assert.ok(w.media[0].note.startsWith('harvest:tiktok:' + A + ' | 59188 views | ' + link(A)), w.media[0].note);
  assert.deepStrictEqual(w.queue.map((q) => [q.platform, q.caption, q.status]), [['tiktok', 'Kebab in Tbilisi 🔥', 'pending_review']]);
  assert.deepStrictEqual(w.deleted, [], 'the running job is the worker\'s own - it is never deleted');
  // the same video again: already in the library
  const again = await harvest.stageUpload(file('again'), 'tiktok', A, 'pc');
  assert.strictEqual(again.status, 409);
});

test('saved by hand while the PC still waited: the waiting fetch is cancelled', async () => {
  reset();
  harvest._state.manual = [tt(B, 42525)];
  const waiting = job(B, 'queued');
  const other = job(C, 'queued');
  w.jobs.push(waiting, other);
  const r = await harvest.stageUpload(file('my-copy'), 'tiktok', B, 'owner');
  assert.strictEqual(r.status, 201);
  assert.deepStrictEqual(w.deleted, [waiting.id]);
  assert.ok(w.jobs.includes(other));
  assert.strictEqual(w.media[0].title, 'Repost 43K views - Video 047');
  assert.strictEqual(harvest._state.manual.length, 0);
});

test('the status shows where each TikTok fetch stands', async () => {
  reset();
  harvest._state.manual = [tt(A, 59188), tt(C, 36657), { platform: 'youtube', id: 'abcdefghijk', views: 9000, title: 'Short', permalink: '' }];
  w.jobs.push(job(A, 'rendering'), job(C, 'failed'));
  const s = await harvest.statusFull();
  assert.strictEqual(s.pc_fetch, true);
  assert.deepStrictEqual(s.manual.map((m) => m.fetch ? m.fetch.status : null), ['rendering', 'failed', null]);
  assert.match(s.manual[1].fetch.error, /did not give/);
});

// ---- the PC side (video/tiktok-fetch.mjs) ----
const fetchMod = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'video', 'tiktok-fetch.mjs')).href);

test('only a TikTok post link of that very video reaches yt-dlp', async () => {
  const { tiktokLink } = await fetchMod();
  assert.strictEqual(tiktokLink(link(A) + '?is_from_webapp=1&sender_device=pc', A), link(A));
  assert.strictEqual(tiktokLink(link(A), B), null);
  assert.strictEqual(tiktokLink('https://evil.example/@samspizzaltd/video/' + A, A), null);
  assert.strictEqual(tiktokLink('https://www.tiktok.com/@sams;calc/video/' + A, A), null);
  assert.strictEqual(tiktokLink('http://www.tiktok.com/@samspizzaltd/video/' + A, A), null);
  assert.strictEqual(tiktokLink('', A), null);
});

test("the copy taken is the sharpest one without TikTok's logo, H.264 first at the same size", async () => {
  const { pickFormat } = await fetchMod();
  const f = (format_id, height, vcodec, tbr, extra) => ({ format_id, height, width: Math.round(height * 9 / 16), vcodec, tbr, ext: 'mp4', ...extra });
  const formats = [
    f('download', 1920, 'h264', 4000, { format_note: 'watermarked' }),
    f('h264_540p_628952-0', 1024, 'h264', 628),
    f('h264_540p_1575878-0', 1024, 'h264', 1575),
    f('bytevc1_540p_699086-0', 1024, 'h265', 699),
    f('bytevc1_720p_839450-0', 1280, 'h265', 839),
    f('audio', null, 'none', 128)
  ];
  assert.strictEqual(pickFormat(formats).format_id, 'bytevc1_720p_839450-0'); // sharpest (made H.264 afterwards)
  assert.strictEqual(pickFormat(formats.filter((x) => !x.format_id.startsWith('bytevc1_720p'))).format_id, 'h264_540p_1575878-0');
  assert.strictEqual(pickFormat([f('h264_1080p_9-0', 1920, 'h264', 900, { format_note: 'Watermarked' })]), null);
  assert.strictEqual(pickFormat([]), null);
  assert.strictEqual(pickFormat(undefined), null);
});
