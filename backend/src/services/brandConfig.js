const db = require('../database/db');

// Owner-editable brand + audience configuration, stored in the branding table
// and edited from the control panel. Agents call get() when composing prompts
// so changes apply on the next cycle without a restart.

const DEFAULTS = {
  brand_voice:
    'Write like a real restaurant, not a marketing agency. Warm, direct, a little playful. ' +
    'No corporate filler, no excessive exclamation marks, no invented awards or claims.',
  posting_cadence: '',
  auto_approve_threshold: 'off', // owner reviews every draft unless a number is set
  audience_location: 'Tbilisi, Georgia',
  audience_age: '18-40',
  audience_gender: 'all',
  audience_notes: '',
  style_notes: '',
  music_notes: '',
  auto_cycle_enabled: 'false',
  auto_cycle_times: '09:30',
  auto_cycle_days: 'all',
  // Autopilot (2026-11-06). The master switch itself (system_enabled) is read
  // by services/autopilot.js directly, never through this 60 s cache.
  // Tbilisi posting windows (owner 2026-11-16: three posts a day); one post per
  // platform per window, Instagram first, then Facebook, TikTok, YouTube (dayparts.js)
  publish_slots: '09:30-10:00,12:45-13:00,16:00-19:00',
  sound_mode: 'rotate', // rotate = circulate the library's sounds; own = keep each video's sound
  autoprep_buffer: '5', // prepared videos allowed to wait for review at once
  // Reposts (services/reposts.js, owner 2026-12-09): with no new videos, past
  // posts that did well go back into review for every platform.
  reposts_enabled: 'true',
  repost_gap_days: '21', // a video comes back at the earliest this many days after it last went out
  repost_buffer: '3', // reposts waiting for the owner's review at once
  repost_per_day: 'auto', // auto = videos that did well / gap days (1 to one per posting window), or a number
  // Storage housekeeping (services/housekeeping.js, owner 2026-12-12): dropped
  // edits and older versions go; posted videos keep their files only among
  // the best keep_top, and within posted_mb so the shared account never fills.
  housekeeping_enabled: 'true',
  housekeeping_keep_top: '120',
  housekeeping_grace_days: '14', // a video out less than this keeps its files while its numbers come in
  housekeeping_posted_mb: '1000',
  // How approved TikTok posts go out while TikTok has not audited the app
  // (services/publicRoute.js): 'wait' = they wait; 'drafts' = they land in
  // the owner's TikTok drafts and he posts them from the TikTok app.
  tiktok_route: 'wait',
  // Owner, 13 Dec 2026: "when i add a video do not change the sound or
  // duration on it" - a video posted on its own goes out whole, with its own
  // sound (autopilot.js). Short ones still go into montages unless he presses
  // "Keep as it is" on that video (media.post_as). 'false' = the old edits.
  keep_videos_as_made: 'true',
  // Search & SEO agent (services/seo.js, owner 2026-12-13): search words go
  // into new captions; YouTube search tags and Sam's Instagram location stay
  // off until the owner turns them on; Claude calls for search work a month.
  seo_enabled: 'true',
  seo_caption_words: 'true',
  seo_youtube_tags: 'false',
  seo_ig_location: 'false',
  seo_monthly_ai_calls: '8'
};

let cache = null;
let cacheAt = 0;
const TTL_MS = 60 * 1000;

async function get() {
  const now = Date.now();
  if (cache && now - cacheAt < TTL_MS) return cache;

  const merged = Object.assign({}, DEFAULTS);
  const rows = await db.query('SELECT cfg_key, cfg_value FROM branding');
  if (rows) {
    for (const r of rows) {
      if (r.cfg_value !== null && r.cfg_value !== '') merged[r.cfg_key] = r.cfg_value;
    }
    // Only a successful read is cached; a DB outage retries next call.
    cache = merged;
    cacheAt = now;
  }
  return merged;
}

// One sentence the agents can drop into any prompt.
async function audienceLine() {
  const c = await get();
  const gender = c.audience_gender && c.audience_gender !== 'all'
    ? c.audience_gender
    : 'all genders';
  let line = 'Target audience: ' + gender + ', ages ' + c.audience_age +
    ', located in ' + c.audience_location + '.';
  if (c.audience_notes) line += ' ' + c.audience_notes;
  return line;
}

async function voiceLine() {
  const c = await get();
  return c.brand_voice;
}

// Observed posting style of the real accounts - injected into writer prompts.
async function styleLine() {
  const c = await get();
  const parts = [];
  if (c.style_notes) parts.push('Proven content style: ' + c.style_notes);
  if (c.posting_cadence) parts.push('Posting schedule: ' + c.posting_cadence);
  if (c.music_notes) parts.push('Music approach: ' + c.music_notes);
  return parts.join(' ');
}

function invalidate() {
  cache = null;
}

module.exports = { get, audienceLine, voiceLine, styleLine, invalidate, DEFAULTS };
