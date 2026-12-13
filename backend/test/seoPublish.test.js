// node --test backend/test   (no network, no database: every outside call is faked)
// The two publishing extras of the Search & SEO agent (seo.js, owner
// 2026-12-13: "... without interfering with current operations"): a platform
// refusing them must never stop a post - it goes out without them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

let accountRow = null;
const dbFile = require.resolve(path.join(__dirname, '..', 'src', 'database', 'db'));
require.cache[dbFile] = {
  id: dbFile, filename: dbFile, loaded: true,
  exports: { query: async (sql) => (/FROM accounts WHERE platform/.test(sql) ? (accountRow ? [accountRow] : []) : []) }
};
const metaPublish = require('../src/services/metaPublish');
const youtubePublish = require('../src/services/youtubePublish');
const fleet = require('../src/services/fleet');
const seo = require('../src/services/seo');

async function withFetch(fake, fn) {
  const real = global.fetch;
  global.fetch = fake;
  try { return await fn(); } finally { global.fetch = real; }
}

test("Instagram: Sam's location goes with the post; refused, the post goes without it", async () => {
  accountRow = { business_account_id: '17841400000000000', access_token: 't' };
  const sent = [];
  const answer = (seq) => async (url, init) => {
    const p = new URLSearchParams(init.body);
    sent.push(Object.fromEntries(p));
    const j = seq.shift();
    return { status: j.error ? 400 : 200, json: async () => j };
  };
  // accepted
  let r = await withFetch(answer([{ id: 'c1' }]), () =>
    metaPublish.igCreateContainer('https://x/media/a.mp4', 'cap', { location: { id: '123456789012', name: "Sam's" } }));
  assert.deepStrictEqual(r, { ok: true, creationId: 'c1' });
  assert.strictEqual(sent[0].location_id, '123456789012');
  // refused: asked again without it, and the row says so
  sent.length = 0;
  r = await withFetch(answer([{ error: { message: 'Invalid parameter location_id' } }, { id: 'c2' }]), () =>
    metaPublish.igCreateContainer('https://x/media/a.mp4', 'cap', { location: { id: '123456789012' } }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.creationId, 'c2');
  assert.match(r.uploadWarning, /^Instagram refused the location tag \(Invalid parameter location_id\) - posted without it$/);
  assert.strictEqual(sent.length, 2);
  assert.strictEqual(sent[1].location_id, undefined);
  // a passing failure is not a reason to drop it - the publisher tries again later
  sent.length = 0;
  r = await withFetch(answer([{ error: { message: 'Please retry', is_transient: true } }]), () =>
    metaPublish.igCreateContainer('https://x/media/a.mp4', 'cap', { location: { id: '123456789012' } }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.transient, true);
  assert.strictEqual(sent.length, 1);
  // no location asked: nothing about it in the call (unchanged)
  sent.length = 0;
  await withFetch(answer([{ id: 'c3' }]), () => metaPublish.igCreateContainer('https://x/media/a.mp4', 'cap', null));
  assert.strictEqual(sent[0].location_id, undefined);
  // not a Page id: ignored
  sent.length = 0;
  await withFetch(answer([{ id: 'c4' }]), () => metaPublish.igCreateContainer('https://x/media/a.mp4', 'cap', { location: { id: 'abc' } }));
  assert.strictEqual(sent[0].location_id, undefined);
});

test('YouTube: search tags go with the upload; refused, the upload goes without them', async (t) => {
  const mediaDir = path.join(__dirname, '..', '..', 'media');
  if (!fs.existsSync(mediaDir)) return t.skip('no media folder');
  const file = 'seo-test-' + process.pid + '.mp4';
  fs.writeFileSync(path.join(mediaDir, file), Buffer.alloc(64));
  accountRow = { id: 1, business_account_id: 'UC1', access_token: 'tok', refresh_token: 'r', expires_at: '2099-01-01 00:00:00' };
  const inits = [];
  const fake = (refuseTags) => async (url, init) => {
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      inits.push(body.snippet);
      if (refuseTags && body.snippet.tags) return { ok: false, status: 400, json: async () => ({ error: { message: 'invalid video keywords' } }) };
      return { ok: true, status: 200, headers: { get: () => 'https://upload.example/session1' } };
    }
    return { status: 200, json: async () => ({ id: 'vid12345678', status: { privacyStatus: 'public' } }) };
  };
  try {
    let r = await withFetch(fake(false), () => youtubePublish.startPost(file, 'Falafel in Tbilisi', { title: 'Falafel?', tags: ['falafel tbilisi', "Sam's", 'a<b>,c'] }, async () => true));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.publishedNow.mediaId, 'vid12345678');
    assert.deepStrictEqual(inits[0].tags, ['falafel tbilisi', "Sam's", 'a b  c']);
    inits.length = 0;
    r = await withFetch(fake(true), () => youtubePublish.startPost(file, 'Falafel', { title: 'Falafel?', tags: ['falafel tbilisi'] }, async () => true));
    assert.strictEqual(r.ok, true, 'uploaded without the tags');
    assert.strictEqual(inits.length, 2);
    assert.ok(inits[0].tags && !inits[1].tags);
    inits.length = 0;
    r = await withFetch(fake(true), () => youtubePublish.startPost(file, 'Falafel', { title: 'Falafel?' }, async () => true));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(inits.length, 1, 'no tags asked: one call, as before');
    assert.deepStrictEqual(Object.keys(inits[0]), ['title', 'description', 'categoryId']);
  } finally {
    fs.unlinkSync(path.join(mediaDir, file));
  }
});

test('Agent Fleet: the Search & SEO light', async () => {
  const NOW = Date.UTC(2026, 11, 13, 18, 0);
  const ctx = { now: NOW, on: true, ap: {}, routes: {} };
  const base = {
    on: true, running: null,
    settings: { enabled: true, captionWords: true, youtubeTags: false, igLocation: false, aiCap: 8 },
    words: { active: 34, muted: 1, languages: { en: 10, ka: 8, ru: 8, ar: 8 }, sources: {} },
    last: {
      search: { at: NOW - 3 * 3600e3, ok: true, summary: '120 of our posts measured; YouTube search 12.5%' },
      keywords: { at: NOW - 2 * 86400e3, ok: true, summary: '20 new search words from Claude; 4 video ideas' },
      profiles: { at: NOW - 5 * 86400e3, ok: true, summary: '5 of 12 checks need a look; 6 suggestions' }
    },
    yt_share: 12.5, yt_error: null, tt_share: null, tt_error: 'TikTok said: invalid field (code 40002)',
    ai: { calls: 2, cap: 8 }
  };
  const real = seo.light;
  try {
    seo.light = async () => base;
    let a = await fleet._seoAgent(ctx);
    assert.strictEqual(a.light, 'green');
    assert.strictEqual(a.status, '34 search words in 4 languages; YouTube search brought 12.5% of views (28 days)');
    assert.ok(a.details.includes('Claude calls for search work this month: 2 of 8'));
    assert.ok(a.details.some((d) => /^TikTok traffic sources: TikTok said: invalid field/.test(d)));
    seo.light = async () => Object.assign({}, base, { on: false });
    assert.strictEqual((await fleet._seoAgent(ctx)).light, 'grey');
    seo.light = async () => Object.assign({}, base, { words: { active: 0, muted: 0, languages: {} } });
    a = await fleet._seoAgent(ctx);
    assert.strictEqual(a.light, 'amber');
    assert.match(a.action, /Find search words/);
    seo.light = async () => Object.assign({}, base, { last: Object.assign({}, base.last, { search: { at: NOW - 3 * 86400e3, ok: true, summary: 'x' } }) });
    assert.match((await fleet._seoAgent(ctx)).status, /^Search data not refreshed since Thu 10 Dec/);
    seo.light = async () => Object.assign({}, base, { last: {} });
    assert.strictEqual((await fleet._seoAgent(ctx)).status, 'Starting - the first look is 10 minutes after a restart');
  } finally {
    seo.light = real;
  }
});
