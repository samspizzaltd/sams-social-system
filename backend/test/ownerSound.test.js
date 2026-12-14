// node --test backend/test   (no network, no database: every outside call is faked)
// Owner, 14 Dec 2026: "I NEED TO ADD A VIDEO AND A SOUND MY SELF FROM WHAT I
// HAVE UPLOADED TO YOUR SYSTEM", "YOU HAVE IT IN STAAGING A POST BUT NO WHERE
// WHERE I PICK MY SOUND" and "WHEN PICKING MY SOUND FROM THE MEDIA LIBRARY, IT
// SHOULD MUTE THE ORIGINAL SOUND OF THE VIDEO".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

let handler = async () => [];
const dbFile = require.resolve(path.join(__dirname, '..', 'src', 'database', 'db'));
require.cache[dbFile] = {
  id: dbFile, filename: dbFile, loaded: true,
  exports: { query: (sql, params) => handler(String(sql), params || []), status: () => ({ available: true }), init: async () => true }
};

const autopilot = require('../src/services/autopilot');
const brandConfig = require('../src/services/brandConfig');
const claude = require('../src/services/claudeClient');
const trendSounds = require('../src/services/trendSounds');
const recommendations = require('../src/services/recommendations');
const seo = require('../src/services/seo');
const dayparts = require('../src/services/dayparts');
const youtubeCut = require('../src/services/youtubeCut');
const montage = require('../src/services/montage');

const SLOTS = '09:30-10:00,12:45-13:00,16:00-19:00';
let cfg = {};
brandConfig.get = async () => cfg;
brandConfig.voiceLine = async () => '';
brandConfig.audienceLine = async () => '';
brandConfig.styleLine = async () => '';
recommendations.forArea = async () => [];
const TREND = { audio_id: '111', title: 'Trend mix', artist: '@dj', audio_type: 'music', badge: 'climbing', age_hours: 5, uses: 0 };
trendSounds.approvedFresh = async () => [TREND];
trendSounds.markUsed = async () => {};
let igCalls = 0;
dayparts.next = async () => 'evening';
dayparts.igTracks = async () => { igCalls++; return [TREND]; };
seo.writerBlock = async () => '';
seo.recordExtras = async () => {};
youtubeCut.youtubeOn = async () => true;
let asked = [];
const PLAN = {
  what_it_shows: 'Hummus plates and pizzas', hook: 'Guess what comes next', end_line: 'Come hungry',
  instagram: 'Writer caption IG', facebook_page: 'Writer caption FB', tiktok: 'Writer caption TT',
  youtube_title: 'Writer title #Shorts', youtube_description: 'Writer description',
  sound_pick: '402', instagram_sound_pick: 'none', sound_reason: '',
  alt_hook_1: 'Hungry yet', alt_end_line_1: 'See you soon', alt_hook_2: 'Watch this', alt_end_line_2: 'Come by today',
  cut_1_start: 2.5, cut_1_end: 14, cut_2_start: 17, cut_2_end: 30, cut_3_start: 40, cut_3_end: 59.5,
  hook_start: 0, hook_end: 2.5, end_line_start: 40, hold_end: 1.5, edit_plan_note: 'x',
  yt_best_start: -1, yt_best_end: -1, yt_next_1_start: -1, yt_next_1_end: -1, yt_next_2_start: -1, yt_next_2_end: -1,
  yt_question: '', yt_end_line: ''
};
claude.generateJSON = async (args) => { asked.push(args); return PLAN; };

const IDS = [990400, 990401, 990402];
test.before(() => {
  for (const id of IDS) {
    fs.mkdirSync(path.join(autopilot.PREP_DIR, String(id)), { recursive: true });
    fs.writeFileSync(path.join(autopilot.PREP_DIR, String(id), '0.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  }
});
test.after(() => {
  for (const id of IDS) fs.rmSync(path.join(autopilot.PREP_DIR, String(id)), { recursive: true, force: true });
});

const analysisOf = (seconds, hasAudio) => JSON.stringify({ duration: seconds, width: 1080, height: 1920, has_audio: hasAudio !== false, frames: 1, frame_times: null });
const SOUND = { id: 402, title: 'Oud groove' };
const promptText = (a) => a.prompt.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
function reset(over) {
  cfg = Object.assign({ publish_slots: SLOTS, sound_mode: 'rotate', autoprep_buffer: '5', platform_youtube_enabled: 'true' }, over || {});
  asked = [];
  igCalls = 0;
}

function writeWorld(prep, o) {
  const w = { jobs: [], mediaIds: [], updates: [], sql: [] };
  handler = async (sql, p) => {
    w.sql.push(sql);
    if (/^SELECT COUNT\(\*\) AS n FROM media_prep WHERE status IN \('queued','analyzing'\)/.test(sql)) return [{ n: 0 }];
    if (/^SELECT COUNT\(\*\) AS n FROM media_prep p WHERE p\.status IN \('writing','rendering'\)/.test(sql)) return [{ n: (o && o.inFlight) || 0 }];
    if (/^SELECT p\.\*, m\.kind AS m_kind/.test(sql)) return [Object.assign({}, prep)];
    if (/^UPDATE media_prep SET status = 'writing'/.test(sql)) return { affectedRows: 1 };
    if (/^SELECT id, title FROM media WHERE id = \? AND kind = 'sound'/.test(sql)) return p[0] === SOUND.id ? [Object.assign({}, SOUND)] : [];
    if (/^SELECT \* FROM media WHERE id = \?/.test(sql)) return [{ id: prep.media_id, kind: 'video', title: 'Hummus and pizzas' }];
    if (/FROM media m WHERE m\.kind = 'sound'/.test(sql)) return [{ id: 317, title: 'Walk-in bed', uses: 0, from_copy: null }];
    if (/^INSERT INTO render_jobs/.test(sql)) { w.jobs.push(JSON.parse(p[0])); w.mediaIds.push(p[1]); return { insertId: 700 + w.jobs.length }; }
    if (/^UPDATE media_prep SET status = 'rendering'/.test(sql)) { w.updates.push(p); return { affectedRows: 1 }; }
    return [];
  };
  return w;
}
const prepRow = (id, seconds, extra) => Object.assign({
  media_id: id, status: 'analyzed', sound_choice: null, own_sound_id: null, picked_sound_id: null, owner_post: null,
  analysis: analysisOf(seconds), copy_json: null, m_kind: 'video', m_note: null, m_post_as: 'as_is'
}, extra || {});

// ---------- making the video ----------

test('his sound goes under the whole video - the video\'s own sound muted, still branded', async () => {
  reset();
  const w = writeWorld(prepRow(990400, 61.72, { picked_sound_id: 402 }));
  await autopilot._writeNext();
  assert.strictEqual(w.jobs.length, 1, 'one edit - no shorter YouTube cut');
  const job = w.jobs[0];
  assert.strictEqual(job.sound, 'rotated', 'a sound laid under the video - MagicCut mutes the video under it');
  assert.deepStrictEqual(w.mediaIds[0].split(','), ['990400', '402'], 'his sound goes to the editor');
  assert.strictEqual(job.duration, 61.72, 'the whole video');
  assert.strictEqual(job.segments, undefined);
  assert.strictEqual(job.hook, 'Guess what comes next');
  assert.strictEqual(job.end_line, 'Come hungry');
  const [, , soundId, choice, copyJson] = w.updates[0];
  assert.strictEqual(soundId, 402);
  assert.strictEqual(choice, 'rotated');
  const copy = JSON.parse(copyJson);
  assert.deepStrictEqual(copy.chosen_sound, SOUND);
  assert.strictEqual(copy.ig_audio, undefined, 'no Instagram track over his sound');
  assert.strictEqual(copy.own_sound, undefined);
  assert.match(copy.sound_reason, /Your sound: "Oud groove" - you chose it for this video\. It plays on every platform with the video's own sound muted/);
  assert.strictEqual(igCalls, 0);
  assert.deepStrictEqual(asked[0].schema.properties.sound_pick.enum, ['402']);
  assert.deepStrictEqual(asked[0].schema.properties.instagram_sound_pick.enum, ['none']);
  assert.match(promptText(asked[0]), /the owner chose the sound for this video himself: "Oud groove"/);
});

test('a sound removed from the Library meanwhile: the video keeps its own sound', async () => {
  reset();
  const w = writeWorld(prepRow(990401, 40, { picked_sound_id: 999 }));
  await autopilot._writeNext();
  assert.strictEqual(w.jobs[0].sound, 'own');
  assert.strictEqual(JSON.parse(w.updates[0][4]).own_sound, true);
});

test('his own requests skip the review buffer and go first', async () => {
  reset();
  let w = writeWorld(prepRow(990402, 40), { inFlight: 9 });
  await autopilot._writeNext();
  assert.strictEqual(w.jobs.length, 0, 'the autopilot\'s own videos wait while 5+ wait for review');
  w = writeWorld(prepRow(990402, 40, { picked_sound_id: 402 }), { inFlight: 9 });
  await autopilot._writeNext();
  assert.strictEqual(w.jobs.length, 1, 'his request is never held back');
  assert.ok(w.sql.some((s) => /ORDER BY \(p\.picked_sound_id IS NOT NULL OR p\.owner_post IS NOT NULL\) DESC, p\.media_id ASC/.test(s)));
  w = writeWorld(prepRow(990402, 40, { owner_post: JSON.stringify({ caption: 'Mine', platforms: ['instagram'] }) }), { inFlight: 9 });
  await autopilot._writeNext();
  assert.strictEqual(w.jobs.length, 1, 'his own post too');
});

test('his caption: the writer fits the hook to it, and it is posted as written on the platforms he ticked', async () => {
  reset();
  const post = { caption: 'My own words\n#tbilisi #food', platforms: ['instagram', 'tiktok', 'youtube'] };
  const w = writeWorld(prepRow(990400, 61.72, { picked_sound_id: 402, owner_post: JSON.stringify(post) }));
  await autopilot._writeNext();
  const copy = JSON.parse(w.updates[0][4]);
  assert.deepStrictEqual(copy.owner_post, post);
  assert.match(promptText(asked[0]), /CAPTION - the owner wrote the caption for this post himself and it is used as written: "My own words/);

  const rows = [];
  handler = async (sql, p) => {
    if (/FROM accounts WHERE status = 'active'/.test(sql)) return ['instagram', 'facebook_page', 'tiktok', 'youtube'].map((x) => ({ platform: x }));
    if (/^INSERT INTO publish_queue/.test(sql)) { rows.push(p); return { insertId: 500 + rows.length }; }
    if (/^UPDATE/.test(sql)) return { affectedRows: 1 };
    return [];
  };
  delete copy.youtube_title; // the writer was unavailable: YouTube's title comes from his first line
  await autopilot._stage({ media_id: 990400, copy_json: JSON.stringify(copy), sound_choice: 'rotated' }, 361);
  assert.deepStrictEqual(rows.map((r) => r[0]), ['instagram', 'tiktok', 'youtube'], 'only his platforms - not Facebook');
  for (const r of rows) assert.strictEqual(r[2], post.caption, 'his caption as written');
  assert.deepStrictEqual(rows.map((r) => r[1]), [361, 361, 361]);
  assert.strictEqual(rows[0][3], null, 'no Instagram track');
  assert.deepStrictEqual(JSON.parse(rows[2][3]), { title: 'My own words' });
});

// ---------- the button / the Stage form ----------

function makeWorld(o) {
  const w = { sql: [], params: [] };
  handler = async (sql, p) => {
    w.sql.push(sql);
    w.params.push(p);
    if (/^SELECT id, title FROM media WHERE id = \? AND kind = 'sound'/.test(sql)) return p[0] === SOUND.id ? [Object.assign({}, SOUND)] : [];
    if (/^SELECT id, kind, (note, )?post_as FROM media WHERE id = \?/.test(sql)) return (o.media || {})[p[0]] ? [Object.assign({ id: p[0], note: null, post_as: null }, o.media[p[0]])] : [];
    if (/^SELECT \* FROM media_prep WHERE media_id = \?/.test(sql)) return (o.preps || {})[p[0]] ? [Object.assign({}, o.preps[p[0]])] : [];
    if (/^SELECT media_id FROM media_prep WHERE output_media_id = \?/.test(sql)) return o.source ? [{ media_id: o.source }] : [];
    if (/^SELECT COUNT\(\*\) AS n FROM publish_queue WHERE prep_media_id = \?/.test(sql)) return [{ n: o.out || 0 }];
    if (/^SELECT cfg_value FROM branding WHERE cfg_key = 'system_enabled'/.test(sql)) return [{ cfg_value: 'true' }];
    if (/^SELECT id FROM media WHERE id = \? AND kind = 'montage'/.test(sql)) return [];
    if (/^(UPDATE|INSERT)/.test(sql)) return { affectedRows: 1, insertId: 1 };
    return [];
  };
  return w;
}
const at = (w, re) => w.sql.findIndex((s) => re.test(s));

test('"Remake with this sound" on a video waiting for review: its waiting posts give way, it is made again with his sound', async () => {
  reset();
  const w = makeWorld({ media: { 990400: { kind: 'video', post_as: 'as_is' } }, preps: { 990400: { media_id: 990400, status: 'staged', analysis: analysisOf(61.72), copy_json: '{}' } } });
  const r = await autopilot.makeWith(990400, { soundId: 402 });
  assert.strictEqual(r.status, 200);
  assert.match(r.body.done, /^Video #990400 is being made with your sound "Oud groove" \(its own sound muted\) - the whole video, with Sam's logo/);
  assert.ok(at(w, /error = 'replaced by a newer version'/) > -1);
  const upd = w.params[at(w, /^UPDATE media_prep SET status = \?, sound_choice = NULL, picked_sound_id = \?, owner_post = COALESCE\(\?, owner_post\)/)];
  assert.deepStrictEqual(upd, ['analyzed', 402, null, 990400]);
});

test('the Stage form with a Library upload: posted on its own, his sound, his caption, his platforms', async () => {
  reset();
  const w = makeWorld({ media: { 990401: { kind: 'video', post_as: null } }, preps: {} });
  const r = await autopilot.makeWith(990401, { soundId: 402, caption: '  My own words #tbilisi ', platforms: ['instagram', 'tiktok'] });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(w.params[at(w, /^UPDATE media SET post_as/)], ['as_is', 990401], 'not into a montage');
  const ins = w.params[at(w, /^INSERT INTO media_prep \(media_id, status, sound_choice, picked_sound_id, owner_post\)/)];
  assert.deepStrictEqual([ins[0], ins[1], JSON.parse(ins[2])], [990401, 402, { caption: 'My own words #tbilisi', platforms: ['instagram', 'tiktok'] }]);
  assert.match(r.body.done, /and your caption on Instagram, TikTok\. It appears in the review queue when ready/);
  // with its own sound (no sound picked)
  const w2 = makeWorld({ media: { 990401: { kind: 'video', post_as: 'as_is' } }, preps: {} });
  const r2 = await autopilot.makeWith(990401, { soundId: null, caption: 'Mine', platforms: ['facebook_page'] });
  assert.match(r2.body.done, /is being made with its own sound/);
  assert.strictEqual(w2.params[at(w2, /^INSERT INTO media_prep/)][1], null);
});

test('a finished video picked in the Stage form is made again from its Library original', async () => {
  reset();
  makeWorld({
    media: { 777: { kind: 'rendered' }, 990400: { kind: 'video', post_as: 'as_is' } },
    preps: { 990400: { media_id: 990400, status: 'staged', analysis: analysisOf(61.72), copy_json: '{}' } },
    source: 990400
  });
  const r = await autopilot.makeWith(777, { soundId: 402 });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.media_id, 990400);
  assert.match(r.body.done, /^Made from its original upload, video #990400 - it is being made with your sound/);
  makeWorld({ media: { 778: { kind: 'rendered' } } });
  assert.strictEqual((await autopilot.makeWith(778, { soundId: 402 })).status, 409, 'a template render has no Library original');
});

test('a montage gets his sound as its music; captions stay with the montage', async () => {
  reset();
  const calls = [];
  const orig = montage.newSounds;
  montage.newSounds = async (id, o) => { calls.push([id, o]); return { status: 200, body: { ok: true, status: 'rendering' } }; };
  try {
    makeWorld({ media: { 880: { kind: 'montage' } } });
    const r = await autopilot.makeWith(880, { soundId: 402 });
    assert.deepStrictEqual(calls, [[880, { soundId: 402 }]]);
    assert.match(r.body.done, /A new cut of this montage is being made to your sound "Oud groove"/);
    assert.strictEqual((await autopilot.makeWith(880, { soundId: 402, caption: 'x', platforms: ['instagram'] })).status, 400);
    assert.strictEqual((await autopilot.makeWith(880, {})).status, 400);
  } finally {
    montage.newSounds = orig;
  }
});

test('the button refuses what cannot work', async () => {
  reset();
  makeWorld({ media: { 990400: { kind: 'video', post_as: 'as_is' } }, preps: {} });
  assert.strictEqual((await autopilot.makeWith(990400, { soundId: 999 })).status, 404, 'not in his Sound Library');
  assert.strictEqual((await autopilot.makeWith(990400, { soundId: 'abc' })).status, 400);
  assert.strictEqual((await autopilot.makeWith(990400, { caption: 'x'.repeat(2300), platforms: ['instagram'] })).status, 400, 'too long for Instagram');
  assert.strictEqual((await autopilot.makeWith(990400, { caption: 'hi', platforms: [] })).status, 400);
  assert.strictEqual((await autopilot.makeWith(990400, { caption: '   ', platforms: ['instagram'] })).status, 400);
  assert.strictEqual((await autopilot.makeWith(990400, { caption: 'hi', platforms: ['myspace'] })).status, 400);
  makeWorld({ media: { 990400: { kind: 'video', post_as: 'as_is' } }, preps: { 990400: { media_id: 990400, status: 'rendering', analysis: analysisOf(20) } } });
  assert.strictEqual((await autopilot.makeWith(990400, { soundId: 402 })).status, 409, 'being made right now');
  makeWorld({ media: { 990400: { kind: 'video', post_as: 'as_is' } }, preps: { 990400: { media_id: 990400, status: 'analyzed', analysis: analysisOf(2) } } });
  assert.strictEqual((await autopilot.makeWith(990400, { soundId: 402 })).status, 409, 'under 3 s cannot go out alone');
  makeWorld({ media: { 55: { kind: 'photo' } } });
  assert.strictEqual((await autopilot.makeWith(55, { soundId: 402 })).status, 400);
  makeWorld({ media: {} });
  assert.strictEqual((await autopilot.makeWith(56, { soundId: 402 })).status, 404);
});

test('"Remake with its own sound" drops his picked sound', async () => {
  reset();
  const w = makeWorld({ preps: { 990400: { media_id: 990400, status: 'staged', analysis: analysisOf(40) } } });
  await autopilot.prepareAgain(990400, 'own');
  assert.ok(w.sql.some((s) => /sound_choice = \?, picked_sound_id = NULL/.test(s)));
});

test('a video with his sound moves to the morning without a Fairouz track', async () => {
  reset();
  const copy = { daypart: 'evening', chosen_sound: SOUND, full_length: true, sound_reason: 'Afternoon/evening post (12:45–13:00 / 16:00–19:00). Your sound: "Oud groove" - you chose it for this video.' };
  const sql = [];
  handler = async (s) => {
    sql.push(s);
    if (/^SELECT \* FROM media_prep WHERE media_id = \?/.test(s)) return [{ media_id: 990400, status: 'staged', sound_choice: 'rotated', copy_json: JSON.stringify(copy) }];
    if (/^SELECT id, platform, status, post_options, creation_id FROM publish_queue/.test(s)) return [{ id: 1, platform: 'instagram', status: 'pending_review', post_options: null, creation_id: null }];
    if (/^UPDATE/.test(s)) return { affectedRows: 1 };
    return [];
  };
  const r = await autopilot.moveDaypart(990400, 'morning');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.ig_audio, null);
  assert.strictEqual(igCalls, 0);
  assert.ok(!sql.some((s) => /SET post_options/.test(s)), 'the Instagram post keeps his sound');
});

test('a montage is cut to his sound - its clips muted, no Instagram track over it', async () => {
  reset();
  const copy = {
    daypart: 'evening', hook: 'Look', end_line: 'Come by', ig_audio: { audio_id: '111', title: 'Trend mix' },
    montage: { clips: [{ id: 11, from: 0, to: 2 }, { id: 12, from: 1, to: 3 }, { id: 13, from: 0, to: 2.5 }, { id: 14, from: 0.5, to: 2.5 }], music: { id: 300, title: 'Old', bpm: 100 } },
    edit_plan: { duration: 9 }
  };
  const jobs = [];
  let saved = null;
  handler = async (sql, p) => {
    if (/^SELECT p\.media_id, p\.status, p\.copy_json FROM media_prep p JOIN media m/.test(sql)) return [{ media_id: 880, status: 'staged', copy_json: JSON.stringify(copy) }];
    if (/^SELECT COUNT\(\*\) AS n FROM publish_queue WHERE prep_media_id = \? AND \(status = 'publishing'/.test(sql)) return [{ n: 0 }];
    if (/^SELECT media_id, analysis FROM media_prep WHERE montage_id = \?/.test(sql)) {
      return [11, 12, 13, 14].map((id) => ({ media_id: id, analysis: JSON.stringify({ duration: 6, width: 1080, height: 1920 }) }));
    }
    if (/FROM media m WHERE m\.kind = 'sound' AND m\.circulate = 1/.test(sql)) {
      return [{ id: 300, title: 'Old', ai_facts: JSON.stringify({ duration: 60, sound_type: 'music', beat_bpm: 100 }), uses: 1 }];
    }
    if (/^SELECT id, title, ai_facts FROM media WHERE id = \? AND kind = 'sound'/.test(sql)) return p[0] === 402 ? [{ id: 402, title: 'Oud groove', ai_facts: JSON.stringify({ duration: 5 }) }] : [];
    if (/^INSERT INTO render_jobs/.test(sql)) { jobs.push({ params: JSON.parse(p[0]), ids: p[1] }); return { insertId: 900 }; }
    if (/^UPDATE media_prep SET status = 'rendering'/.test(sql)) { saved = JSON.parse(p[4]); return { affectedRows: 1 }; }
    if (/^UPDATE/.test(sql)) return { affectedRows: 1 };
    return [];
  };
  const r = await montage.newSounds(880, { soundId: 402 });
  assert.strictEqual(r.status, 200, JSON.stringify(r));
  assert.strictEqual(jobs.length, 1);
  assert.ok(jobs[0].ids.split(',').includes('402'), 'his sound goes to the editor');
  assert.strictEqual(jobs[0].params.sound, 'rotated', 'the clips are muted under his music');
  assert.deepStrictEqual(saved.chosen_sound, SOUND);
  assert.strictEqual(saved.ig_audio, undefined);
  assert.match(saved.sound_reason, /Your music: "Oud groove" - you chose it/);
  assert.strictEqual(igCalls, 0);
  assert.ok(saved.edit_plan.duration > 5, 'a shorter sound repeats - the cut keeps its length (' + saved.edit_plan.duration + ')');
});
