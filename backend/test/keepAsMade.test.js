// node --test backend/test   (no network, no database: every outside call is faked)
// Owner, 13 Dec 2026: "when i add a video do not change the sound or duration
// on it like the last video i just uploaded" - then: "keep the old rule but
// with a button for every video to allow me to keep it as it is or go into
// montage" and "all video although needs to go to branding".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// ---------- a fake database every module below shares ----------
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
youtubeCut.youtubeOn = async () => true;
let asked = [];
let answer = null;
claude.generateJSON = async (args) => { asked.push(args); return answer; };

// What the writer really planned for library video #355 (61.7 s) on 13 Dec:
// three cuts to 45.5 s with a 1.5 s hold, a 9.5 s YouTube cut, a circulated
// sound and a trending track on Instagram.
const PLAN_355 = {
  what_it_shows: 'Sesame buns, hummus plates, pizzas and the dining room', hook: 'Guess what comes next', end_line: 'Come hungry',
  instagram: 'Fresh from the oven\n#tbilisi #food', facebook_page: 'Fresh from the oven', tiktok: 'Fresh #tbilisi #fyp',
  youtube_title: 'Hummus or pizza? #Shorts', youtube_description: 'Which one would you pick?',
  sound_pick: '317', instagram_sound_pick: '111', sound_reason: 'An upbeat mix for the fast cuts',
  alt_hook_1: 'Hungry yet', alt_end_line_1: 'See you soon', alt_hook_2: 'Watch this', alt_end_line_2: 'Come by today',
  cut_1_start: 2.5, cut_1_end: 14, cut_2_start: 17, cut_2_end: 30, cut_3_start: 40, cut_3_end: 59.5,
  hook_start: 0, hook_end: 2.5, end_line_start: 40, hold_end: 1.5, edit_plan_note: 'Cut the slow opening seconds',
  yt_best_start: 48.5, yt_best_end: 52, yt_next_1_start: 26, yt_next_1_end: 29, yt_next_2_start: 10.5, yt_next_2_end: 13.5,
  yt_question: 'Kabab, pizza or hummus?', yt_end_line: 'Subscribe'
};

// writeCopy reads the frames from disk - one tiny frame per test video.
const IDS = [990355, 990356, 990357, 990020, 990021];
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

function writeWorld(prep) {
  const w = { jobs: [], updates: [], sql: [] };
  handler = async (sql, p) => {
    w.sql.push(sql);
    if (/^SELECT COUNT\(\*\) AS n FROM media_prep WHERE status IN \('queued','analyzing'\)/.test(sql)) return [{ n: 0 }];
    if (/^SELECT COUNT\(\*\) AS n FROM media_prep p WHERE p\.status IN \('writing','rendering'\)/.test(sql)) return [{ n: 0 }];
    if (/^SELECT p\.\*, m\.kind AS m_kind/.test(sql)) return [Object.assign({}, prep)];
    if (/^UPDATE media_prep SET status = 'writing'/.test(sql)) return { affectedRows: 1 };
    if (/^SELECT \* FROM media WHERE id = \?/.test(sql)) return [{ id: prep.media_id, kind: 'video', title: 'Sesame buns, hummus plates, pizzas and dining room' }];
    if (/FROM media m WHERE m\.kind = 'sound'/.test(sql)) return [{ id: 317, title: 'Walk-in bed', uses: 0, from_copy: null }];
    if (/^INSERT INTO render_jobs/.test(sql)) { w.jobs.push(JSON.parse(p[0])); return { insertId: 700 + w.jobs.length }; }
    if (/^UPDATE media_prep SET status = 'rendering'/.test(sql)) { w.updates.push(p); return { affectedRows: 1 }; }
    return [];
  };
  return w;
}
const prepRow = (id, seconds, extra) => Object.assign({
  media_id: id, status: 'analyzed', sound_choice: null, own_sound_id: 356, analysis: analysisOf(seconds),
  copy_json: null, m_kind: 'video', m_note: null, m_post_as: null
}, extra || {});
const promptText = (a) => a.prompt.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

function reset(over) {
  cfg = Object.assign({ publish_slots: SLOTS, sound_mode: 'rotate', autoprep_buffer: '5', platform_youtube_enabled: 'true' }, over || {});
  asked = [];
  answer = PLAN_355;
  igCalls = 0;
}

// ---------- the edit ----------

test('a video posted on its own is kept as made: the whole video, its own sound, still branded', async () => {
  reset();
  const w = writeWorld(prepRow(990355, 61.72));
  await autopilot._writeNext();
  assert.strictEqual(w.jobs.length, 1, 'one edit - no shorter YouTube cut');
  const job = w.jobs[0];
  assert.strictEqual(job.sound, 'own');
  assert.strictEqual(job.duration, 61.72, 'the full length');
  assert.strictEqual(job.segments, undefined, 'nothing cut');
  assert.strictEqual(job.hold, undefined, 'no held closing shot');
  // branding: the hook, the end line (and the logo, which MagicCut always draws)
  assert.strictEqual(job.hook, 'Guess what comes next');
  assert.strictEqual(job.end_line, 'Come hungry');
  assert.ok(job.hook_start <= 1.5 && job.hook_end <= 5, 'the hook at the start');
  assert.ok(job.end_start >= 57.7 && job.end_start <= 60.3, 'the end card only over the last 4 s, not from 0:40 (' + job.end_start + ')');
  const [, ytJob, soundId, choice, copyJson] = w.updates[0];
  assert.strictEqual(ytJob, null);
  assert.strictEqual(soundId, null, 'no other video\'s sound');
  assert.strictEqual(choice, 'own');
  const copy = JSON.parse(copyJson);
  assert.strictEqual(copy.ig_audio, undefined, 'no Instagram track');
  assert.strictEqual(copy.youtube_cut, undefined);
  assert.strictEqual(copy.own_sound, true);
  assert.strictEqual(copy.full_length, true);
  assert.deepStrictEqual([copy.edit_plan.cut, copy.edit_plan.hold, copy.edit_plan.duration], [false, 0, 61.7]);
  assert.match(copy.edit_plan.note, /^Nothing cut - the whole video at its full length/);
  assert.match(copy.sound_reason, /^Afternoon\/evening post \(12:45–13:00 \/ 16:00–19:00\)\. Its own sound on every platform/);
  assert.strictEqual(igCalls, 0, 'no Instagram track looked up');
  // the writer is told the same
  const text = promptText(asked[0]);
  assert.match(text, /posted WHOLE, at their full length - cut nothing/);
  assert.match(text, /YouTube posts the same whole video/);
  assert.match(text, /keep their own sound everywhere/);
  assert.doesNotMatch(text, /YouTube gets its own SHORTER cut/);
  assert.deepStrictEqual(asked[0].schema.properties.sound_pick.enum, ['own']);
  assert.deepStrictEqual(asked[0].schema.properties.instagram_sound_pick.enum, ['none']);
});

test('switched off (keep_videos_as_made = false): the old edit, unchanged', async () => {
  reset({ keep_videos_as_made: 'false' });
  const w = writeWorld(prepRow(990355, 61.72));
  await autopilot._writeNext();
  assert.strictEqual(w.jobs.length, 2, 'the edit and the YouTube cut');
  assert.strictEqual(w.jobs[0].sound, 'rotated');
  assert.strictEqual(w.jobs[0].duration, 45.5);
  assert.strictEqual(w.jobs[0].segments.length, 3);
  assert.strictEqual(w.jobs[0].hold, 1.5);
  const copy = JSON.parse(w.updates[0][4]);
  assert.strictEqual(w.updates[0][2], 317);
  assert.strictEqual(copy.ig_audio.audio_id, '111');
  assert.ok(copy.youtube_cut);
  assert.strictEqual(copy.own_sound, undefined);
});

test('his "Remake with the next sound" still wins for the sound - never for the length', async () => {
  reset();
  const w = writeWorld(prepRow(990356, 61.72, { sound_choice: 'rotated' }));
  await autopilot._writeNext();
  assert.strictEqual(w.jobs.length, 1);
  assert.strictEqual(w.jobs[0].sound, 'rotated');
  assert.strictEqual(w.updates[0][2], 317);
  assert.strictEqual(w.jobs[0].duration, 61.72);
  assert.strictEqual(w.jobs[0].segments, undefined);
});

test('a silent video stays silent, and the card says so', async () => {
  reset();
  const w = writeWorld(prepRow(990357, 40, { analysis: analysisOf(40, false) }));
  await autopilot._writeNext();
  assert.strictEqual(w.updates[0][2], null);
  assert.strictEqual(w.updates[0][3], 'own');
  assert.match(JSON.parse(w.updates[0][4]).sound_reason, /no sound of its own and none was added/);
});

test('the 15 Nov rule stays: a short video waits for a montage - unless he chose "As it is"', async () => {
  reset({ keep_videos_as_made: 'false' }); // even with the old edits, "As it is" keeps it whole
  let w = writeWorld(prepRow(990020, 20));
  await autopilot._writeNext();
  assert.strictEqual(w.jobs.length, 0, 'montage material - not written up alone');
  w = writeWorld(prepRow(990020, 20, { m_post_as: 'as_is' }));
  await autopilot._writeNext();
  assert.strictEqual(w.jobs.length, 1);
  assert.strictEqual(w.jobs[0].sound, 'own');
  assert.strictEqual(w.jobs[0].duration, 20);
  assert.strictEqual(w.jobs[0].segments, undefined);
  // and a long one he sent to a montage is not written up alone
  w = writeWorld(prepRow(990021, 61.72, { m_post_as: 'montage' }));
  await autopilot._writeNext();
  assert.strictEqual(w.jobs.length, 0);
});

test('montage material: the length decides until he chooses', () => {
  const c = { montage_enabled: 'true' };
  assert.strictEqual(montage.isClip('video', null, 20, c), true);
  assert.strictEqual(montage.isClip('video', null, 61.7, c), false);
  assert.strictEqual(montage.isClip('video', null, 20, c, 'as_is'), false);
  assert.strictEqual(montage.isClip('video', null, 61.7, c, 'montage'), true);
  assert.strictEqual(montage.isClip('video', 'harvest:tiktok', 20, c), false);
  assert.strictEqual(montage.isClip('video', 'harvest:tiktok', 20, c, 'montage'), true);
  assert.strictEqual(montage.isClip('video', null, 20, { montage_enabled: 'false' }, 'montage'), false, 'montages off');
  assert.strictEqual(montage.isClip('video', null, null, c, 'montage'), false, 'not measured yet');
  assert.strictEqual(montage.montageOn({}), true, 'montages stay on by default');
});

// ---------- the button ----------

function buttonWorld(opts) {
  const w = { sql: [], params: [] };
  handler = async (sql, p) => {
    w.sql.push(sql);
    w.params.push(p);
    if (/^SELECT id, kind, post_as FROM media WHERE id = \?/.test(sql)) return [{ id: p[0], kind: opts.kind || 'video', post_as: null }];
    if (/^SELECT \* FROM media_prep WHERE media_id = \?/.test(sql)) return opts.prep ? [Object.assign({}, opts.prep)] : [];
    if (/^SELECT status FROM media_prep WHERE media_id = \?/.test(sql)) return [{ status: opts.montageStatus || 'staged' }];
    if (/^SELECT COUNT\(\*\) AS n FROM publish_queue WHERE prep_media_id = \?/.test(sql)) return [{ n: (opts.out || {})[p[0]] || 0 }];
    if (/^SELECT id FROM media WHERE id = \? AND kind = 'montage'/.test(sql)) return [];
    if (/^(UPDATE|INSERT)/.test(sql)) return { affectedRows: 1 };
    return [];
  };
  return w;
}
const idx = (w, re) => w.sql.findIndex((s) => re.test(s));

test('"As it is" on a clip waiting in the pool: saved, it is written up alone next', async () => {
  reset();
  const w = buttonWorld({ prep: { media_id: 41, status: 'analyzed', analysis: analysisOf(20), sound_choice: 'rotated' } });
  const r = await autopilot.setPostAs(41, 'as_is');
  assert.strictEqual(r.status, 200);
  assert.match(r.body.done, /posted on its own, as it is - whole, with its own sound/);
  assert.deepStrictEqual(w.params[idx(w, /^UPDATE media SET post_as/)], ['as_is', 41]);
  assert.ok(idx(w, /SET sound_choice = NULL/) > -1, 'its own sound again');
});

test('"As it is" on a clip inside a montage waiting for review takes that montage apart', async () => {
  reset();
  const w = buttonWorld({ prep: { media_id: 42, status: 'in_montage', montage_id: 900, analysis: analysisOf(12) } });
  const r = await autopilot.setPostAs(42, 'as_is');
  assert.strictEqual(r.status, 200);
  const saved = idx(w, /^UPDATE media SET post_as/);
  const dropped = idx(w, /^UPDATE publish_queue SET status = 'dropped'/);
  assert.ok(saved > -1 && dropped > saved, 'saved first, so the planner never takes it again');
  assert.strictEqual(w.params[dropped][1], 900, 'the montage\'s waiting posts are withdrawn');
  assert.ok(idx(w, /SET status = 'analyzed', montage_id = NULL WHERE montage_id = \?/) > -1, 'its clips go back to the pool');
  // an approved montage is never taken apart
  const w2 = buttonWorld({ prep: { media_id: 42, status: 'in_montage', montage_id: 900, analysis: analysisOf(12) }, out: { 900: 1 } });
  const r2 = await autopilot.setPostAs(42, 'as_is');
  assert.strictEqual(r2.status, 409);
  assert.strictEqual(idx(w2, /^UPDATE/), -1, 'nothing changed');
});

test('"In a montage" on a video waiting for review withdraws its posts; refused once a post is approved', async () => {
  reset();
  const w = buttonWorld({ prep: { media_id: 43, status: 'staged', analysis: analysisOf(61.72), copy_json: '{}' } });
  const r = await autopilot.setPostAs(43, 'montage');
  assert.strictEqual(r.status, 200);
  assert.match(r.body.done, /goes into the next montage/);
  assert.ok(idx(w, /error = 'moved into a montage by the owner'/) > -1);
  assert.ok(idx(w, /^UPDATE media_prep SET status = \?, render_job_id = NULL/) > -1);
  buttonWorld({ prep: { media_id: 43, status: 'staged', analysis: analysisOf(61.72), copy_json: '{}' }, out: { 43: 2 } });
  assert.strictEqual((await autopilot.setPostAs(43, 'montage')).status, 409);
});

test('"As it is" on a video made the old way makes it again; one already made as it is stays', async () => {
  reset();
  let w = buttonWorld({ prep: { media_id: 355, status: 'staged', analysis: analysisOf(61.72), copy_json: JSON.stringify({ edit_plan: { cut: true } }) } });
  let r = await autopilot.setPostAs(355, 'as_is');
  assert.strictEqual(r.status, 200);
  assert.match(r.body.done, /made again as it is/);
  assert.ok(idx(w, /error = 'replaced by a newer version'/) > -1, 'its waiting posts are replaced');
  w = buttonWorld({ prep: { media_id: 355, status: 'staged', analysis: analysisOf(61.72), copy_json: JSON.stringify({ full_length: true, own_sound: true }) } });
  r = await autopilot.setPostAs(355, 'as_is');
  assert.match(r.body.done, /already made as it is/);
  assert.strictEqual(idx(w, /replaced by a newer version/), -1);
});

test('the button refuses what cannot work', async () => {
  reset();
  buttonWorld({ prep: { media_id: 44, status: 'analyzed', analysis: analysisOf(2) } });
  assert.strictEqual((await autopilot.setPostAs(44, 'as_is')).status, 409, 'under 3 s cannot go out alone');
  buttonWorld({ prep: { media_id: 45, status: 'rendering', analysis: analysisOf(20) } });
  assert.strictEqual((await autopilot.setPostAs(45, 'montage')).status, 409, 'being made right now');
  buttonWorld({ kind: 'photo' });
  assert.strictEqual((await autopilot.setPostAs(46, 'as_is')).status, 400);
  assert.strictEqual((await autopilot.setPostAs(46, 'whatever')).status, 400);
  reset({ montage_enabled: 'false' });
  buttonWorld({ prep: null });
  assert.strictEqual((await autopilot.setPostAs(47, 'montage')).status, 409, 'montages switched off');
});

// ---------- moving it to another part of the day ----------

test('a video with its own sound moves to the morning without getting a Fairouz track', async () => {
  reset();
  const copy = { daypart: 'evening', own_sound: true, full_length: true, sound_reason: 'Afternoon/evening post (12:45–13:00 / 16:00–19:00). Its own sound on every platform, as you made it - no track is added on Instagram either.' };
  let savedCopy = null;
  const sql = [];
  handler = async (s, p) => {
    sql.push(s);
    if (/^SELECT \* FROM media_prep WHERE media_id = \?/.test(s)) return [{ media_id: 355, status: 'staged', sound_choice: 'own', copy_json: JSON.stringify(copy) }];
    if (/^SELECT id, platform, status, post_options, creation_id FROM publish_queue/.test(s)) {
      return [{ id: 1, platform: 'instagram', status: 'pending_review', post_options: null, creation_id: null },
        { id: 2, platform: 'tiktok', status: 'approved_publishing', post_options: null, creation_id: null }];
    }
    if (/^UPDATE media_prep SET copy_json = \?/.test(s)) { savedCopy = JSON.parse(p[0]); return { affectedRows: 1 }; }
    if (/^UPDATE/.test(s)) return { affectedRows: 1 };
    return [];
  };
  const r = await autopilot.moveDaypart(355, 'morning');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.ig_audio, null);
  assert.strictEqual(igCalls, 0, 'no track looked up');
  assert.ok(!sql.some((s) => /SET status = 'pending_review'|SET post_options/.test(s)), 'the Instagram post keeps its own sound');
  assert.match(savedCopy.sound_reason, /^Morning post \(09:30–10:00\)\. Moved here by the owner\. Its own sound on every platform/);
  assert.doesNotMatch(savedCopy.sound_reason, /Fairouz/);
  assert.deepStrictEqual(r.body.retimed.map((x) => x.platform), ['tiktok']);
});

test('the Library ticks what really happens to each video', async () => {
  reset();
  const made = (c) => JSON.stringify(c);
  const rows = [
    { media_id: 1, status: 'analyzed', analysis: analysisOf(20), media_kind: 'video', media_note: null, post_as: null },
    { media_id: 2, status: 'analyzed', analysis: analysisOf(61.7), media_kind: 'video', media_note: null, post_as: null },
    { media_id: 3, status: 'staged', analysis: analysisOf(61.7), media_kind: 'video', media_note: null, post_as: null, copy_json: made({ edit_plan: { cut: true } }) },
    { media_id: 4, status: 'staged', analysis: analysisOf(61.7), media_kind: 'video', media_note: null, post_as: null, copy_json: made({ full_length: true, own_sound: true }) },
    { media_id: 5, status: 'in_montage', analysis: analysisOf(12), media_kind: 'video', media_note: null, post_as: null },
    { media_id: 6, status: 'analyzed', analysis: analysisOf(20), media_kind: 'video', media_note: null, post_as: 'as_is' },
    { media_id: 7, status: 'queued', analysis: null, media_kind: 'video', media_note: null, post_as: null }
  ];
  handler = async (sql) => (/^SELECT p\.media_id, p\.status, p\.error/.test(sql) ? rows.map((r) => Object.assign({}, r)) : []);
  const out = await autopilot.listPreps();
  assert.deepStrictEqual(out.map((r) => [r.media_id, r.clip, r.post_mode]), [
    [1, true, 'montage'], [2, false, 'as_is'], [3, false, null], [4, false, 'as_is'], [5, true, 'montage'], [6, false, 'as_is'], [7, false, null]
  ]);
  cfg.keep_videos_as_made = 'false';
  assert.strictEqual((await autopilot.listPreps())[1].post_mode, null, 'the old edits: neither ticked');
});
