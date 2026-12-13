const db = require('../database/db');
const brandConfig = require('./brandConfig');

// Search & SEO agent (owner 2026-12-13: "get another agent to create traffic
// into my social media, by automating the SEO not changing what we currently
// have but add to it and modify it without interfering with current
// operations").
//
// TikTok, Instagram, YouTube and Google find videos by the words in their
// captions and titles. This agent keeps a bank of the words people search
// for when they look for food like Sam's - in English, Georgian, Russian and
// Arabic - and puts them to work:
//   - the caption writer (autopilot.js writeCopy) gets the search words that
//     fit each new video, to use naturally (switch: seo_caption_words);
//   - YouTube uploads can carry search tags, Instagram posts Sam's location
//     (switches seo_youtube_tags / seo_ig_location, both OFF until the owner
//     turns them on) - shown on the review card before he approves;
//   - the review card shows which search words a caption has, with tips;
//   - the Search & SEO page shows where views come from (YouTube's own
//     search terms when YouTube gives them), profile and website checks, and
//     videos worth filming for words people search.
//
// What it never does: post, approve, change a caption or an account by itself,
// or invent a number. Every search word shows the evidence behind it - how our
// own posts with it did, how many views YouTube search brought - or says it is
// not measured yet. Paid keyword tools are not used. Each post still goes out
// only after the owner's OK.

const LANGS = ['en', 'ka', 'ru', 'ar'];
const LANG_NAMES = { en: 'English', ka: 'Georgian', ru: 'Russian', ar: 'Arabic' };
const KINDS = ['dish', 'category', 'place', 'question', 'brand', 'searched'];
const GENERAL = new Set(['place', 'question', 'brand']); // fit any video
const PLATFORMS = ['instagram', 'facebook_page', 'tiktok', 'youtube'];
const SOURCES = ['menu', 'seed', 'claude', 'youtube_search', 'owner'];

const MIN = 60e3;
const HOUR = 3600e3;
const DAY = 86400e3;
const TBILISI_MS = 4 * HOUR; // Georgia keeps UTC+4 all year
const TICK_MS = 30 * MIN;
const FIRST_LOOK_MS = 10 * MIN; // after a restart
const EVERY = { search: DAY, keywords: 7 * DAY, profiles: 30 * DAY };
const MANUAL_GAP_MS = 10 * MIN; // "Run now" at most this often per kind
const YT_KEEP_DAYS = 30; // Google's rule for YouTube API data
const KEEP_REPORTS = 30;
const MENU_URL = process.env.SEO_MENU_URL || 'https://sams.ge/js/menu-data.js';
const SITE_URL = process.env.SEO_SITE_URL || 'https://sams.ge/';
const GRAPH = 'https://graph.facebook.com/v26.0';
const YT_ANALYTICS = 'https://youtubeanalytics.googleapis.com/v2/reports';
const YT_API = 'https://www.googleapis.com/youtube/v3';

// Field limits of the profile texts the agent suggests (the platforms' own).
const LIMITS = {
  instagram: { name: 64, bio: 150 },
  tiktok: { name: 30, bio: 80 },
  youtube: { description: 1000, keywords: 500 },
  facebook_page: { about: 255 },
  website: { advice: 400 }
};

// Words that make a claim (best, cheapest, halal, delivery...) - the caption
// writer must never invent one, so the agent never offers one. The owner can
// still add such a word himself when it is true.
const CLAIM_WORDS = [
  'best', 'cheapest', 'cheap', 'top', 'halal', 'discount', 'offer', 'free', 'delivery', 'open now', '24 7',
  'лучш', 'дешев', 'доставк', 'халял', 'скидк', 'бесплатн',
  'افضل', 'ارخص', 'رخيص', 'حلال', 'توصيل', 'خصم', 'مجان',
  'საუკეთესო', 'იაფ', 'მიტან', 'ჰალალ', 'ფასდაკლ', 'უფასო'
];
const TBILISI = ['tbilisi', 'თბილის', 'تبليس', 'تفليس', 'тбилис'];

// A first bank before the first Claude pass - each dish only when the live
// sams.ge menu has it. topic_words: how a video's description says it.
const SEED_DISHES = [
  { topic: 'pizza', words: 'pizza', en: 'pizza tbilisi', ka: 'პიცა თბილისი', ru: 'пицца тбилиси', ar: 'بيتزا تبليسي' },
  { topic: 'shawarma', words: 'shawarma', en: 'shawarma tbilisi', ka: 'შაურმა თბილისი', ru: 'шаурма тбилиси', ar: 'شاورما تبليسي' },
  { topic: 'falafel', words: 'falafel', en: 'falafel tbilisi', ka: 'ფალაფელი თბილისი', ru: 'фалафель тбилиси', ar: 'فلافل تبليسي' },
  { topic: 'hummus', words: 'hummus, houmous', en: 'hummus tbilisi', ka: 'ჰუმუსი თბილისი', ru: 'хумус тбилиси', ar: 'حمص تبليسي' },
  { topic: 'kebab', words: 'kebab, skewer, tawook', en: 'kebab tbilisi', ka: 'ქაბაბი თბილისი', ru: 'кебаб тбилиси', ar: 'كباب تبليسي' },
  { topic: 'burger', words: 'burger', en: 'burger tbilisi', ka: 'ბურგერი თბილისი', ru: 'бургер тбилиси', ar: 'برجر تبليسي' },
  { topic: 'breakfast', words: 'breakfast, omelette, shakshuka, eggs', en: 'breakfast tbilisi', ka: 'საუზმე თბილისი', ru: 'завтрак тбилиси', ar: 'فطور تبليسي' }
];
const SEED_PLACES = [
  { language: 'en', term: 'where to eat in tbilisi', kind: 'question' },
  { language: 'en', term: 'tbilisi food', kind: 'place' },
  { language: 'ka', term: 'სად ვჭამოთ თბილისში', kind: 'question' },
  { language: 'ru', term: 'где поесть в тбилиси', kind: 'question' },
  { language: 'ar', term: 'مطاعم في تبليسي', kind: 'place' }
];
// Always among a YouTube video's tags (when that switch is on).
const BRAND_TAGS = ["Sam's", 'Sams Pizza', 'More Than Pizza', 'Tbilisi', 'თბილისი', 'Тбилиси', 'تبليسي'];

// Loaded on use: autopilot.js and the scheduler load this file from their loops.
const deps = {
  query: (sql, params) => db.query(sql, params),
  config: () => brandConfig.get(),
  now: () => Date.now(),
  fetch: (...a) => fetch(...a),
  claude: () => require('./claudeClient'),
  youtube: () => require('./youtubePublish'),
  tiktok: () => require('./tiktokBusiness'),
  meta: () => require('./metaPublish'),
  recommendations: () => require('./recommendations'),
  log: (msg) => console.log('[seo] ' + msg)
};

const state = { running: null, manualAt: {}, tried: {}, timer: null, bank: { at: 0, rows: null }, igLoc: { at: 0, value: null } };

// ---------- words ----------

const ARABIC_MARKS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;

// The same word however it is written: case, Arabic marks and alef forms,
// ё, apostrophes (za'atar = zaatar), punctuation and the # of a hashtag.
function norm(s) {
  return String(s == null ? '' : s).normalize('NFKC').toLowerCase()
    .replace(ARABIC_MARKS, '')
    .replace(/[إأآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/ё/g, 'е')
    .replace(/['’`´]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
const squash = (s) => norm(s).replace(/\s+/g, '');
const len = (s) => Array.from(String(s || '')).length;
const cut = (s, n) => Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim()).slice(0, n).join('').trim();
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// Does the text carry the search word? A platform's search matches the words,
// not the exact phrase: "falafel tbilisi" is in "fresh falafel ... #tbilisi",
// and in the hashtag "#falafeltbilisi". A longer word also counts with another
// ending - Georgian and Russian change it by case ("თბილისში", "в Тбилисе").
function word(textNorm, w) {
  if (textNorm.includes(w)) return true;
  const a = Array.from(w);
  return a.length >= 5 && textNorm.includes(a.slice(0, -1).join(''));
}
function has(textNorm, textSquash, term) {
  const t = norm(term);
  if (!t) return false;
  if ((' ' + textNorm + ' ').includes(' ' + t + ' ')) return true;
  if (!t.includes(' ')) return word(textNorm, t);
  if (textSquash.includes(t.replace(/ /g, ''))) return true;
  const words = t.split(' ').filter((w) => len(w) >= 3);
  return words.length > 1 && words.every((w) => word(textNorm, w));
}

function isClaim(term) {
  const t = ' ' + norm(term) + ' ';
  return CLAIM_WORDS.some((w) => (/^[a-z0-9 ]+$/.test(w) ? t.includes(' ' + w + ' ') : t.includes(w)));
}

function languageOf(s) {
  const t = String(s || '');
  if (/[Ⴀ-ჿ]/.test(t)) return 'ka';
  if (/[؀-ۿ]/.test(t)) return 'ar';
  if (/[Ѐ-ӿ]/.test(t)) return 'ru';
  return 'en';
}

const local = (term) => TBILISI.some((w) => norm(term).includes(w));

// The English words that tell a video shows this word's dish.
function topicWords(k) {
  const raw = [k.topic_words, k.topic].filter(Boolean).join(',');
  return [...new Set(raw.split(/[,;]+/).map(norm).filter((w) => len(w) >= 3))];
}
function fits(k, textNorm) {
  const padded = ' ' + textNorm;
  return topicWords(k).some((w) => padded.includes(' ' + w));
}

// ---------- score: only what we can measure ----------

const BASE = { owner: 40, dish: 30, searched: 30, category: 25, place: 22, question: 20, brand: 18 };

// 0-100: how relevant the word is (a dish we serve, in Tbilisi) plus the real
// evidence behind it - views YouTube search brought, and how our posts that
// used it did against our usual views. No evidence = no points, never a guess.
function scoreOf(k) {
  let s = k.source === 'owner' ? BASE.owner : (BASE[k.kind] || 20);
  if (local(k.term)) s += 10;
  const yt = num(k.yt_views) || 0;
  if (yt > 0) s += Math.min(25, Math.round(8 * Math.log10(1 + yt)));
  const n = num(k.our_posts) || 0;
  const lift = num(k.our_lift);
  if (n >= 3 && lift !== null) s += Math.max(-10, Math.min(15, Math.round((lift - 1) * 20)));
  if (Number(k.pinned)) s += 20;
  s = Math.max(0, Math.min(100, s));
  const confidence = yt > 0 || n >= 3 ? 'measured' : n > 0 ? 'early' : 'not measured';
  return { score: s, confidence };
}

// ---------- settings ----------

async function settings() {
  const c = (await deps.config()) || {};
  const on = (k, d) => String(c[k] === undefined || c[k] === null || c[k] === '' ? d : c[k]).toLowerCase() === 'true';
  const cap = num(c.seo_monthly_ai_calls);
  return {
    enabled: on('seo_enabled', 'true'),
    captionWords: on('seo_caption_words', 'true'),
    youtubeTags: on('seo_youtube_tags', 'false'),
    igLocation: on('seo_ig_location', 'false'),
    aiCap: cap === null ? 8 : Math.max(0, Math.min(100, Math.round(cap)))
  };
}

// ---------- the bank ----------

async function activeBank(fresh) {
  if (!fresh && state.bank.rows && deps.now() - state.bank.at < MIN) return state.bank.rows;
  const rows = await deps.query("SELECT * FROM seo_keywords WHERE status = 'active' ORDER BY pinned DESC, score DESC, id ASC LIMIT 400");
  if (rows === null) return state.bank.rows || [];
  state.bank = { at: deps.now(), rows };
  return rows;
}
const forgetBank = () => { state.bank = { at: 0, rows: null }; };

async function upsert(k) {
  const term = cut(String(k.term || '').replace(/#/g, ' '), 120);
  const n = norm(term);
  if (!n || len(n) < 2 || n.split(' ').length > 6) return false;
  const language = LANGS.includes(k.language) ? k.language : languageOf(term);
  const kind = KINDS.includes(k.kind) ? k.kind : 'dish';
  const source = SOURCES.includes(k.source) ? k.source : 'claude';
  const r = await deps.query(
    'INSERT INTO seo_keywords (term, norm, language, kind, topic, topic_words, platforms, source, reason, status)' +
    ' VALUES (?,?,?,?,?,?,?,?,?,?)' +
    // An existing word keeps its status, pin and source (the owner's stay his);
    // the agent only fills in what it knows better.
    ' ON DUPLICATE KEY UPDATE topic = COALESCE(VALUES(topic), topic), topic_words = COALESCE(VALUES(topic_words), topic_words),' +
    ' reason = IF(source = VALUES(source), VALUES(reason), reason), updated_at = NOW()',
    [term, cut(n, 160), language, kind, k.topic ? cut(k.topic, 80) : null, k.topic_words ? cut(k.topic_words, 300) : null,
      k.platforms && k.platforms !== 'all' ? cut(k.platforms, 80) : null, source, k.reason ? cut(k.reason, 300) : null,
      k.status === 'muted' ? 'muted' : 'active']
  );
  if (!r) return false;
  return Number(r.affectedRows) === 1 ? 'new' : 'kept';
}

async function rescore() {
  const rows = await deps.query('SELECT id, term, kind, source, pinned, yt_views, our_posts, our_lift, score, confidence FROM seo_keywords');
  for (const k of rows || []) {
    const s = scoreOf(k);
    if (s.score !== Number(k.score) || s.confidence !== k.confidence) {
      await deps.query('UPDATE seo_keywords SET score = ?, confidence = ? WHERE id = ?', [s.score, s.confidence, k.id]);
    }
  }
  forgetBank();
}

// ---------- picking words for one video ----------

function videoText(media) {
  const m = media || {};
  return [m.title, m.original_title, m.ai_summary, m.ai_tags, m.text].filter(Boolean).join(' ').replace(/^✨\s*/, '');
}

// The bank's words that fit a video: the best one in each language for what
// it shows, one more English one, then two that fit any Sam's video.
function pickFrom(bank, text, max) {
  const t = norm(text);
  const usable = (bank || []).filter((k) => !isClaim(k.term));
  const dishes = usable.filter((k) => !GENERAL.has(k.kind) && fits(k, t));
  const out = [];
  const langs = new Set();
  for (const k of dishes) {
    if (langs.has(k.language)) continue;
    langs.add(k.language);
    out.push(k);
  }
  const moreEn = dishes.find((k) => k.language === 'en' && !out.includes(k));
  if (moreEn) out.push(moreEn);
  const general = usable.filter((k) => GENERAL.has(k.kind));
  const gen = [general.find((k) => k.language === 'en'), general.find((k) => k.language !== 'en')].filter(Boolean);
  return out.slice(0, 5).concat(gen).slice(0, max || 7);
}

async function pickFor(text, max) {
  return pickFrom(await activeBank(), text, max);
}

// The writer's brief (autopilot.js writeCopy): '' when switched off or empty.
async function writerBlock(media, extraText) {
  try {
    const s = await settings();
    if (!s.enabled || !s.captionWords) return '';
    const pick = await pickFor(videoText(media) + ' ' + (extraText || ''));
    if (!pick.length) return '';
    const example = pick.find((k) => k.language === 'en') || pick[0];
    return [
      '',
      "SEARCH WORDS (from Sam's Search & SEO agent): people find food videos on TikTok, Instagram and YouTube by searching, " +
      'and those searches read the captions and the YouTube title. Words people search for that may fit this video:',
      ...pick.map((k) => '- "' + k.term + '" (' + LANG_NAMES[k.language] + ')'),
      'Use them naturally, never as a list of keywords:',
      '- the best-fitting one in the first line of the Instagram and TikTok captions, and in the YouTube title question and the first line of its description;',
      '- one or two as hashtags (no spaces, e.g. #' + squash(example.term) + '), within the hashtag counts above - Georgian, Russian or Arabic ones work as hashtags too;',
      '- only words that match what is visible in the video; when none fits, leave them all out.'
    ].join('\n');
  } catch (err) {
    deps.log('writer brief: ' + err.message);
    return '';
  }
}

// ---------- YouTube tags, Instagram location ----------

function cleanTag(t) {
  return cut(String(t || '').replace(/[<>,"]/g, ' '), 30);
}

// YouTube caps a video's tags at 500 characters (a tag with a space counts
// its quotes too); 400 keeps clear of it.
function tagsFrom(bank, text) {
  const seen = new Set();
  const out = [];
  let size = 0;
  const words = pickFrom(bank, text, 8).map((k) => k.term).concat(BRAND_TAGS);
  for (const w of words) {
    const t = cleanTag(w);
    const key = norm(t);
    if (!t || !key || seen.has(key)) continue;
    const cost = len(t) + (t.includes(' ') ? 2 : 0) + (out.length ? 1 : 0);
    if (size + cost > 400) break;
    seen.add(key);
    out.push(t);
    size += cost;
  }
  return out;
}

function parseTags(v) {
  try {
    const a = JSON.parse(v);
    return Array.isArray(a) ? a.map(cleanTag).filter(Boolean) : [];
  } catch {
    return [];
  }
}

// Sam's Facebook Page, when it has an address: Instagram takes its id as the
// location of a post (found by the profile check).
async function igLocation() {
  if (state.igLoc.at && deps.now() - state.igLoc.at < 10 * MIN) return state.igLoc.value;
  const r = await latest('profiles');
  const loc = r && r.body && r.body.ig_location;
  const value = loc && /^\d{5,30}$/.test(String(loc.id)) ? { id: String(loc.id), name: cut(loc.name || "Sam's", 120) } : null;
  state.igLoc = { at: deps.now(), value };
  return value;
}

// After a post is put into review (autopilot.js stage, reposts.js): its
// search extras, shown on the review card. list: [{queueId, platform}];
// media: the video row, or {id, text}.
async function recordExtras(list, media) {
  try {
    const s = await settings();
    if (!s.enabled || (!s.youtubeTags && !s.igLocation)) return 0;
    const wants = (list || []).filter((it) => (it.platform === 'youtube' && s.youtubeTags) || (it.platform === 'instagram' && s.igLocation));
    if (!wants.length) return 0;
    let m = media || {};
    if (m.id && !m.title) {
      const rows = await deps.query('SELECT id, title, original_title, ai_summary, ai_tags FROM media WHERE id = ?', [m.id]);
      if (rows && rows[0]) m = Object.assign({}, rows[0], { text: m.text });
    }
    let n = 0;
    for (const it of wants) {
      if (it.platform === 'youtube') {
        const tags = tagsFrom(await activeBank(), videoText(m));
        if (!tags.length) continue;
        const r = await deps.query(
          'INSERT INTO seo_post_extras (queue_id, platform, tags) VALUES (?,?,?) ON DUPLICATE KEY UPDATE tags = VALUES(tags)',
          [it.queueId, 'youtube', JSON.stringify(tags)]);
        if (r) n++;
      } else {
        const loc = await igLocation();
        if (!loc) continue;
        const r = await deps.query(
          'INSERT INTO seo_post_extras (queue_id, platform, location_id, location_name) VALUES (?,?,?,?)' +
          ' ON DUPLICATE KEY UPDATE location_id = VALUES(location_id), location_name = VALUES(location_name)',
          [it.queueId, 'instagram', loc.id, loc.name]);
        if (r) n++;
      }
    }
    return n;
  } catch (err) {
    deps.log('extras: ' + err.message);
    return 0;
  }
}

// At publish time (scheduler.js): the extras the owner saw on the review card,
// while their switch is still on. Never throws; null = nothing to add.
async function extrasFor(queueId, platform) {
  try {
    if (platform !== 'youtube' && platform !== 'instagram') return null;
    const s = await settings();
    if (!s.enabled) return null;
    const rows = await deps.query('SELECT tags, location_id, location_name FROM seo_post_extras WHERE queue_id = ?', [queueId]);
    const r = rows && rows[0];
    if (!r) return null;
    if (platform === 'youtube' && s.youtubeTags && r.tags) {
      const tags = parseTags(r.tags);
      return tags.length ? { tags } : null;
    }
    if (platform === 'instagram' && s.igLocation && r.location_id) return { location: { id: String(r.location_id), name: r.location_name || "Sam's" } };
    return null;
  } catch {
    return null;
  }
}

// ---------- the review card ----------

function checkText(bank, q) {
  let opts = {};
  try { opts = q.post_options ? JSON.parse(q.post_options) : {}; } catch { opts = {}; }
  const title = q.platform === 'youtube' ? String(opts.title || '') : '';
  const caption = String(q.caption || '');
  const full = title + '\n' + caption;
  const tn = norm(full);
  const ts = squash(full);
  const words = bank.filter((k) => has(tn, ts, k.term));
  const found = [];
  for (const k of words) if (!found.includes(k.term) && found.length < 6) found.push(k.term);
  const in1 = (s) => { const n = norm(s); const q2 = squash(s); return bank.some((k) => has(n, q2, k.term)); };
  const tips = [];
  if (!found.length) {
    const sug = pickFrom(bank, q.media_title || '', 3).map((k) => k.term).slice(0, 2);
    tips.push('No search word yet' + (sug.length ? ' - e.g. "' + sug.join('", "') + '"' : ''));
  } else if (q.platform === 'youtube' && title && !in1(title)) {
    tips.push('No search word in the YouTube title');
  } else if ((q.platform === 'instagram' || q.platform === 'tiktok') && !in1(caption.split('\n')[0])) {
    tips.push('No search word in the first line - search results show that line');
  }
  const hashtags = (caption.match(/#[^\s#]+/g) || []).length;
  const most = { instagram: 7, tiktok: 6, facebook_page: 3 }[q.platform];
  if (most && hashtags > most) tips.push(hashtags + ' hashtags - ' + most + ' at most work better here');
  return { found, tips };
}

// GET /api/publish-queue: the search words of each post waiting for review,
// and the extras it carries. The card works the same without it.
async function decorate(rows) {
  try {
    if (!rows || !rows.length) return;
    const s = await settings();
    if (!s.enabled) return;
    const bank = await activeBank();
    if (bank.length) {
      for (const q of rows) if (q.status === 'pending_review' || q.status === 'failed') q.seo = checkText(bank, q);
    }
    if (!s.youtubeTags && !s.igLocation) return;
    const ids = rows.filter((q) => (q.platform === 'youtube' || q.platform === 'instagram') &&
      ['pending_review', 'failed', 'approved_publishing'].includes(q.status)).map((q) => Number(q.id));
    if (!ids.length) return;
    const ex = await deps.query('SELECT queue_id, tags, location_id, location_name FROM seo_post_extras WHERE queue_id IN (' +
      ids.map(() => '?').join(',') + ')', ids);
    const by = new Map((ex || []).map((r) => [Number(r.queue_id), r]));
    for (const q of rows) {
      const r = by.get(Number(q.id));
      if (!r) continue;
      if (q.platform === 'youtube' && s.youtubeTags && r.tags) q.seo_extras = { tags: parseTags(r.tags) };
      if (q.platform === 'instagram' && s.igLocation && r.location_id) q.seo_extras = { location: r.location_name || "Sam's" };
    }
  } catch (err) {
    deps.log('review card: ' + err.message);
  }
}

// ---------- reports ----------

async function saveReport(kind, r, trigger) {
  const body = r.body === undefined ? null : JSON.stringify(r.body);
  const out = await deps.query(
    'INSERT INTO seo_reports (kind, ok, trigger_by, summary, body, ai_calls, tokens_in, tokens_out) VALUES (?,?,?,?,?,?,?,?)',
    [kind, r.ok ? 1 : 0, trigger || null, cut(r.summary || '', 400), body, r.ai_calls || 0, num(r.tokens_in), num(r.tokens_out)]
  );
  await deps.query('DELETE FROM seo_reports WHERE kind = ? AND id NOT IN (SELECT id FROM (SELECT id FROM seo_reports WHERE kind = ? ORDER BY id DESC LIMIT ' +
    KEEP_REPORTS + ') keep)', [kind, kind]);
  return out;
}

async function latest(kind) {
  const rows = await deps.query(
    'SELECT id, kind, ok, trigger_by, summary, body, ai_calls, tokens_in, tokens_out, UNIX_TIMESTAMP(created_at) * 1000 AS at' +
    ' FROM seo_reports WHERE kind = ? ORDER BY id DESC LIMIT 1', [kind]);
  const r = rows && rows[0];
  if (!r) return null;
  let body = null;
  try { body = r.body ? JSON.parse(r.body) : null; } catch { body = null; }
  return { id: r.id, kind: r.kind, ok: !!Number(r.ok), trigger: r.trigger_by, summary: r.summary, body, at: num(r.at),
    ai_calls: num(r.ai_calls) || 0, tokens_in: num(r.tokens_in), tokens_out: num(r.tokens_out) };
}

// Calls to Claude this Tbilisi month (the owner's cap, seo_monthly_ai_calls).
async function aiThisMonth() {
  const t = new Date(deps.now() + TBILISI_MS);
  const start = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1) - TBILISI_MS;
  const rows = await deps.query(
    'SELECT COALESCE(SUM(ai_calls),0) AS calls, COALESCE(SUM(tokens_in),0) AS tin, COALESCE(SUM(tokens_out),0) AS tout' +
    ' FROM seo_reports WHERE UNIX_TIMESTAMP(created_at) * 1000 >= ?', [start]);
  if (rows === null) return { calls: 0, tokens_in: 0, tokens_out: 0, unknown: true }; // no database: the count cannot be read
  const r = rows[0] || {};
  return { calls: num(r.calls) || 0, tokens_in: num(r.tin) || 0, tokens_out: num(r.tout) || 0 };
}

// One Claude call within the monthly cap. Returns {out, usage} or {skipped}.
async function askClaude(args) {
  const s = await settings();
  const used = await aiThisMonth();
  if (used.unknown) return { skipped: 'the database is unavailable, so this month\'s Claude calls cannot be counted' };
  if (used.calls >= s.aiCap) return { skipped: 'the monthly limit of ' + s.aiCap + ' Claude calls for search work is used up' };
  const claude = deps.claude();
  if (!claude.status().available) return { skipped: 'Claude is not available (' + (claude.status().lastError || 'not set up') + ')' };
  let usage = null;
  const out = await claude.generateJSON(Object.assign({}, args, { onUsage: (u) => { usage = u; } }));
  return { out, usage, called: true };
}

// ---------- reading the business: the live menu ----------

function parseMenu(text) {
  const s = String(text || '');
  const a = s.indexOf('[');
  const b = s.lastIndexOf(']');
  if (a < 0 || b <= a) return null;
  let list;
  try { list = JSON.parse(s.slice(a, b + 1)); } catch { return null; }
  if (!Array.isArray(list)) return null;
  const cats = new Map();
  for (const it of list) {
    if (!it || !it.name) continue;
    const key = String(it.category_key || 'other');
    if (!cats.has(key)) cats.set(key, { key, label: String(it.category_label || key), items: [] });
    // names only - search words never carry prices
    cats.get(key).items.push({ en: String(it.name), ka: it.name_ka || null, ru: it.name_ru || null, ar: it.name_ar || null,
      about: it.description ? cut(it.description, 120) : null });
  }
  return [...cats.values()];
}

async function readMenu() {
  try {
    const r = await deps.fetch(MENU_URL, { signal: AbortSignal.timeout(20 * 1000) });
    if (!r.ok) return { ok: false, error: 'the menu at ' + MENU_URL + ' answered HTTP ' + r.status };
    const menu = parseMenu(await r.text());
    if (!menu || !menu.length) return { ok: false, error: 'could not read the menu at ' + MENU_URL };
    return { ok: true, menu, items: menu.reduce((n, c) => n + c.items.length, 0) };
  } catch (err) {
    return { ok: false, error: 'the menu at ' + MENU_URL + ' did not answer (' + err.message + ')' };
  }
}

const menuText = (menu) => norm(menu.map((c) => c.label + ' ' + c.items.map((i) => i.en + ' ' + (i.about || '')).join(' ')).join(' '));

async function seed(menu) {
  const mt = menu ? menuText(menu) : '';
  let n = 0;
  for (const d of SEED_DISHES) {
    if (menu && !mt.includes(d.topic)) continue;
    for (const lang of LANGS) {
      if ((await upsert({ term: d[lang], language: lang, kind: 'dish', topic: d.topic, topic_words: d.words, source: 'menu',
        reason: 'On the sams.ge menu; the way people search for it in ' + LANG_NAMES[lang] })) === 'new') n++;
    }
  }
  for (const p of SEED_PLACES) {
    if ((await upsert({ term: p.term, language: p.language, kind: p.kind, source: 'seed', reason: 'People looking for somewhere to eat in Tbilisi' })) === 'new') n++;
  }
  return n;
}

// ---------- evidence: our own posts, YouTube search, TikTok ----------

function median(list) {
  const a = list.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// How the posts that used each word did against our usual views on the same
// platform (lift 1.0 = usual). Real numbers only (post_metrics).
async function ourEvidence() {
  const posts = await deps.query(
    'SELECT q.platform, q.caption, q.post_options, pm.views FROM publish_queue q JOIN post_metrics pm ON pm.queue_id = q.id' +
    " WHERE q.status = 'published' AND pm.views IS NOT NULL AND q.published_at >= (NOW() - INTERVAL 180 DAY) ORDER BY q.id DESC LIMIT 2000");
  if (posts === null) return { ok: false, error: 'database unavailable' };
  const by = {};
  for (const p of posts) (by[p.platform] = by[p.platform] || []).push(Number(p.views));
  const med = {};
  for (const [pf, list] of Object.entries(by)) med[pf] = Math.max(1, median(list) || 1);
  const prepared = posts.map((p) => {
    let title = '';
    if (p.platform === 'youtube') { try { title = String((JSON.parse(p.post_options || '{}') || {}).title || ''); } catch { title = ''; } }
    const text = title + '\n' + String(p.caption || '');
    return { n: norm(text), s: squash(text), views: Number(p.views), ratio: Number(p.views) / med[p.platform] };
  });
  const words = await deps.query('SELECT id, term FROM seo_keywords');
  let touched = 0;
  for (const k of words || []) {
    const hits = prepared.filter((p) => has(p.n, p.s, k.term));
    const n = hits.length;
    const avg = n ? Math.round(hits.reduce((a, p) => a + p.views, 0) / n) : null;
    const lift = n ? Math.round((hits.reduce((a, p) => a + p.ratio, 0) / n) * 100) / 100 : null;
    await deps.query('UPDATE seo_keywords SET our_posts = ?, our_avg_views = ?, our_lift = ? WHERE id = ?', [n, avg, lift, k.id]);
    touched++;
  }
  const platforms = {};
  for (const [pf, list] of Object.entries(by)) platforms[pf] = { posts: list.length, usual_views: Math.round(med[pf]) };
  return { ok: true, posts: posts.length, platforms, words: touched };
}

function ymd(ms) {
  return new Date(ms + TBILISI_MS).toISOString().slice(0, 10);
}

// YouTube Analytics (read-only, the youtube.readonly permission): where the
// channel's views came from, and the searches that found its videos.
async function youtubeSearch() {
  const yt = deps.youtube();
  const acc = await yt.account();
  if (!acc) return { ok: false, error: 'YouTube is not connected' };
  const end = ymd(deps.now() - DAY);
  const start = ymd(deps.now() - 28 * DAY);
  const read = async (q) => {
    const r = await deps.fetch(YT_ANALYTICS + '?ids=channel%3D%3DMINE&startDate=' + start + '&endDate=' + end + q,
      { headers: { Authorization: 'Bearer ' + acc.access_token }, signal: AbortSignal.timeout(20 * 1000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error((j.error && j.error.message) || 'HTTP ' + r.status);
    const cols = (j.columnHeaders || []).map((c) => c.name);
    return (j.rows || []).map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
  };
  try {
    const sources = await read('&metrics=views&dimensions=insightTrafficSourceType&sort=-views');
    const total = sources.reduce((a, r) => a + (Number(r.views) || 0), 0);
    const search = sources.filter((r) => r.insightTrafficSourceType === 'YT_SEARCH').reduce((a, r) => a + (Number(r.views) || 0), 0);
    let terms = [];
    let termsError = null;
    if (search > 0) {
      try {
        terms = (await read('&metrics=views&dimensions=insightTrafficSourceDetail&filters=insightTrafficSourceType%3D%3DYT_SEARCH&maxResults=25&sort=-views'))
          .map((r) => ({ term: cut(r.insightTrafficSourceDetail, 120), views: Number(r.views) || 0 })).filter((t) => t.term);
      } catch (err) {
        termsError = err.message;
      }
    }
    return {
      ok: true, start, end, total_views: total, search_views: search,
      search_share: total ? Math.round((search / total) * 1000) / 10 : null,
      sources: sources.map((r) => ({ type: r.insightTrafficSourceType, views: Number(r.views) || 0 })),
      terms, terms_error: termsError
    };
  } catch (err) {
    return { ok: false, error: cut(err.message, 300), start, end };
  }
}

// TikTok: where each of our recent videos' views came from (For You, search,
// profile...). Not every app gets this from TikTok's business interface - when
// it does not, the page says so.
function searchPart(v) {
  const list = Array.isArray(v.impression_sources) ? v.impression_sources : [];
  for (const s of list) {
    const name = String(s.impression_source || s.source || s.type || s.name || '');
    if (/search/i.test(name)) {
      const p = Number(s.percentage !== undefined ? s.percentage : s.value);
      if (Number.isFinite(p)) return p > 1 ? p / 100 : p;
    }
  }
  return list.length ? 0 : null;
}

async function tiktokSearch() {
  const tt = deps.tiktok();
  if (typeof tt.trafficSources !== 'function') return { ok: false, error: 'not available' };
  const rows = await deps.query(
    "SELECT published_media_id FROM publish_queue WHERE platform = 'tiktok' AND status = 'published' AND published_media_id IS NOT NULL ORDER BY id DESC LIMIT 20");
  const ids = (rows || []).map((r) => String(r.published_media_id)).filter((x) => /^\d{5,30}$/.test(x));
  if (!ids.length) return { ok: false, error: 'no TikTok posts with numbers yet' };
  const r = await tt.trafficSources(ids);
  if (!r.ok) return { ok: false, error: cut(r.error, 300) };
  let views = 0;
  let fromSearch = 0;
  let counted = 0;
  for (const v of r.videos || []) {
    const part = searchPart(v);
    const n = Number(v.video_views) || 0;
    if (part === null) continue;
    counted++;
    views += n;
    fromSearch += n * part;
  }
  if (!counted) return { ok: false, error: 'TikTok did not say where the views came from' };
  return { ok: true, videos: counted, views, search_views: Math.round(fromSearch), search_share: views ? Math.round((fromSearch / views) * 1000) / 10 : null };
}

async function runSearch(trigger) {
  const ours = await ourEvidence();
  const yt = await youtubeSearch();
  let added = 0;
  if (yt.ok) {
    await deps.query('UPDATE seo_keywords SET yt_views = NULL');
    for (const t of yt.terms || []) {
      const n = norm(t.term);
      if (!n) continue;
      const rows = await deps.query('SELECT id FROM seo_keywords WHERE norm = ? LIMIT 1', [cut(n, 160)]);
      if (rows && rows[0]) {
        await deps.query('UPDATE seo_keywords SET yt_views = ?, yt_seen_at = NOW() WHERE id = ?', [t.views, rows[0].id]);
      } else {
        const claim = isClaim(t.term);
        const language = languageOf(t.term);
        if ((await upsert({ term: t.term, language, kind: 'searched', source: 'youtube_search',
          status: claim ? 'muted' : 'active',
          reason: claim ? 'Searched on YouTube - but a claim, so never offered for captions' : 'People searched this on YouTube and found our video' })) === 'new') {
          await deps.query('UPDATE seo_keywords SET yt_views = ?, yt_seen_at = NOW() WHERE language = ? AND norm = ?', [t.views, language, cut(n, 160)]);
          added++;
        }
      }
    }
  }
  await saveReport('youtube', { ok: yt.ok, summary: yt.ok
    ? 'YouTube search brought ' + yt.search_views + ' of ' + yt.total_views + ' views (' + (yt.search_share === null ? '-' : yt.search_share + '%') + ', 28 days)'
    : 'YouTube: ' + yt.error, body: yt }, trigger);
  const tt = await tiktokSearch();
  await rescore();
  const parts = [];
  parts.push(ours.ok ? ours.posts + ' of our posts measured' : 'our posts: ' + ours.error);
  if (yt.ok) parts.push('YouTube search ' + (yt.search_share === null ? '-' : yt.search_share + '%') + (added ? ', ' + added + ' new search words' : ''));
  if (tt.ok) parts.push('TikTok search ' + tt.search_share + '%');
  await saveReport('search', { ok: ours.ok, summary: parts.join('; '), body: { ours, tiktok: tt } }, trigger);
  return { ok: ours.ok, summary: parts.join('; ') };
}

// ---------- the weekly words pass (Claude) ----------

const KW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['keywords', 'ideas'],
  properties: {
    keywords: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['term', 'language', 'kind', 'topic', 'topic_words', 'platforms', 'reason'],
        properties: {
          term: { type: 'string' },
          language: { type: 'string', enum: LANGS },
          kind: { type: 'string', enum: ['dish', 'category', 'place', 'question', 'brand'] },
          topic: { type: 'string' },
          topic_words: { type: 'string' },
          platforms: { type: 'string' },
          reason: { type: 'string' }
        }
      }
    },
    ideas: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['term', 'title', 'what_to_film', 'why'],
        properties: { term: { type: 'string' }, title: { type: 'string' }, what_to_film: { type: 'string' }, why: { type: 'string' } }
      }
    }
  }
};

function evidenceLine(k) {
  const bits = [];
  if (num(k.our_posts)) bits.push('in ' + k.our_posts + ' of our posts, ' + (num(k.our_lift) === null ? '' : k.our_lift + 'x our usual views'));
  if (num(k.yt_views)) bits.push('YouTube search: ' + k.yt_views + ' views in 28 days');
  return '- "' + k.term + '" (' + LANG_NAMES[k.language] + ', ' + k.source + ')' + (bits.length ? ': ' + bits.join('; ') : ': not measured yet');
}

async function firstLines(order) {
  const rows = await deps.query(
    'SELECT q.platform, q.caption, pm.views FROM publish_queue q JOIN post_metrics pm ON pm.queue_id = q.id' +
    " WHERE q.status = 'published' AND pm.views IS NOT NULL AND q.platform IN ('instagram','tiktok') AND q.published_at >= (NOW() - INTERVAL 120 DAY)" +
    ' ORDER BY pm.views ' + (order === 'asc' ? 'ASC' : 'DESC') + ' LIMIT 8');
  return (rows || []).map((r) => '- ' + r.platform + ', ' + r.views + ' views: ' + cut(String(r.caption || '').split('\n')[0], 120));
}

async function runKeywords(trigger) {
  const m = await readMenu();
  const count = await deps.query('SELECT COUNT(*) AS n FROM seo_keywords');
  let seeded = 0;
  if (count && count[0] && !Number(count[0].n)) seeded = await seed(m.ok ? m.menu : null);
  if (!m.ok) {
    await rescore();
    const r = { ok: seeded > 0, summary: (seeded ? seeded + ' starting search words; ' : '') + 'no new words: ' + m.error, body: { menu: { ok: false, error: m.error }, ideas: [] } };
    await saveReport('keywords', r, trigger);
    return r;
  }
  const bank = await deps.query('SELECT * FROM seo_keywords ORDER BY pinned DESC, score DESC, id ASC LIMIT 80');
  const yt = await latest('youtube');
  const recs = await deps.recommendations().forArea('captions');
  const audience = await brandConfig.audienceLine();
  const menuLines = m.menu.map((c) => c.label + ': ' + c.items.slice(0, 14).map((i) =>
    i.en + (i.ka || i.ru || i.ar ? ' [' + [i.ka, i.ru, i.ar].filter(Boolean).join(' / ') + ']' : '')).join('; '));
  const system =
    "You are the search (SEO) specialist for Sam's (Sam's Pizza Ltd, brand line \"More Than Pizza\"), a restaurant at 100 Mirian Mepe St, Tbilisi, Georgia. " +
    "You find the words people type into TikTok, Instagram, YouTube and Google search when they look for food like Sam's, so that Sam's videos show up for them. " +
    'Hard rules: only words for food that is really on the menu below, for Tbilisi, or for Sam\'s itself. Never a claim: no best, cheapest, top, halal, discount, offer, ' +
    'free, delivery, open now - in any language. Never invent numbers or search volumes. Write each search word the way people really type it: lowercase, 1-4 words, ' +
    'no hashtags, no emoji, the city spelled as people of that language spell it.';
  const prompt = [
    audience,
    '',
    "SAM'S MENU (live from sams.ge; names in English, then [Georgian / Russian / Arabic]):",
    ...menuLines,
    '',
    'SEARCH WORDS WE HAVE, with what our own numbers say (lift 1.0 = our usual views):',
    ...(bank || []).map(evidenceLine),
    '',
    'SEARCHES THAT FOUND OUR YOUTUBE VIDEOS (last 28 days):',
    ...(yt && yt.ok && yt.body && yt.body.terms && yt.body.terms.length ? yt.body.terms.map((t) => '- "' + t.term + '": ' + t.views + ' views') : ['- (none known)']),
    '',
    'OUR POSTS THAT DID BEST (first line of the caption):',
    ...(await firstLines('desc')),
    'AND THE WEAKEST:',
    ...(await firstLines('asc')),
    '',
    recs.length ? "THE OWNER'S CAPTION RECOMMENDATIONS (follow them):\n" + recs.map((r) => '- ' + r).join('\n') : "The owner has no caption recommendations.",
    '',
    'TASK:',
    '1. keywords: 24-40 search words, 6-10 per language (English, Georgian, Russian, Arabic): dishes on the menu with the city, questions people ask ' +
    '("where to eat in tbilisi"), a few broader food words. Keep words that already work (same spelling); leave out ones that do not fit. For each: language; ' +
    'kind (dish / category / place / question / brand); topic (the menu dish or category in English, e.g. "falafel"); topic_words (English words a description ' +
    'of a video showing it would use, comma separated, e.g. "falafel, chickpea"); platforms ("all", or a comma list of instagram, tiktok, youtube, facebook_page); ' +
    'reason (one short sentence for the owner).',
    '2. ideas: 3-6 videos Sam\'s could film for a search word where our posts are missing or weak - only dishes on the menu. title (short), what_to_film ' +
    '(one or two sentences the cook can follow), why (one sentence).'
  ].join('\n');
  const ask = await askClaude({ system, prompt, schema: KW_SCHEMA, maxTokens: 6000, effort: 'medium' });
  const menuInfo = { ok: true, categories: m.menu.length, items: m.items };
  if (ask.skipped || !ask.out) {
    await rescore();
    const why = ask.skipped || 'Claude did not answer';
    const r = { ok: seeded > 0, summary: (seeded ? seeded + ' starting search words; ' : '') + 'no new words: ' + why, body: { menu: menuInfo, ideas: [] },
      ai_calls: ask.called ? 1 : 0 };
    await saveReport('keywords', r, trigger);
    return r;
  }
  const mt = menuText(m.menu);
  let added = 0;
  let refused = 0;
  for (const k of (ask.out.keywords || []).slice(0, 60)) {
    if (isClaim(k.term)) { refused++; continue; }
    if (k.kind === 'dish' && k.topic && !mt.includes(norm(k.topic).split(' ')[0])) { refused++; continue; } // not on the menu
    if ((await upsert(Object.assign({}, k, { source: 'claude' }))) === 'new') added++;
  }
  await rescore();
  const ideas = (ask.out.ideas || []).slice(0, 6).map((i) => ({ term: cut(i.term, 120), title: cut(i.title, 120),
    what_to_film: cut(i.what_to_film, 400), why: cut(i.why, 240) })).filter((i) => i.title && i.what_to_film);
  const u = ask.usage || {};
  const r = {
    ok: true,
    summary: (seeded ? seeded + ' starting search words; ' : '') + added + ' new search words from Claude' + (refused ? ' (' + refused + ' left out: a claim or not on the menu)' : '') +
      '; ' + ideas.length + ' video ideas',
    body: { menu: menuInfo, ideas },
    ai_calls: 1, tokens_in: num(u.input_tokens), tokens_out: num(u.output_tokens)
  };
  await saveReport('keywords', r, trigger);
  return r;
}

// ---------- profiles and the website (read-only checks, Claude suggests) ----------

async function graph(pathAndQuery, token) {
  const r = await deps.fetch(GRAPH + '/' + pathAndQuery + (pathAndQuery.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(token),
    { signal: AbortSignal.timeout(20 * 1000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error((j.error && j.error.message) || 'HTTP ' + r.status);
  return j;
}

async function readProfiles() {
  const cur = {};
  const meta = deps.meta();
  try {
    const ig = await meta.account('instagram');
    if (!ig) cur.instagram = { error: 'not connected' };
    else {
      const j = await graph(ig.business_account_id + '?fields=username,name,biography,website', ig.access_token);
      cur.instagram = { username: j.username || null, name: j.name || '', bio: j.biography || '', website: j.website || '' };
    }
  } catch (err) { cur.instagram = { error: cut(err.message, 200) }; }
  let igLoc = null;
  try {
    const page = await meta.account('facebook_page');
    if (!page) cur.facebook_page = { error: 'not connected' };
    else {
      let j;
      try {
        j = await graph(page.business_account_id + '?fields=id,name,about,category,website,location,single_line_address,link', page.access_token);
      } catch {
        j = await graph(page.business_account_id + '?fields=id,name,about,website,location', page.access_token);
      }
      const loc = j.location || null;
      cur.facebook_page = { name: j.name || '', about: j.about || '', category: j.category || null, website: j.website || '',
        address: j.single_line_address || (loc ? [loc.street, loc.city].filter(Boolean).join(', ') : null), link: j.link || null };
      if (loc && (loc.street || loc.latitude)) igLoc = { id: String(j.id || page.business_account_id), name: cut(j.name || "Sam's", 120) };
    }
  } catch (err) { cur.facebook_page = { error: cut(err.message, 200) }; }
  try {
    const acc = await deps.youtube().account();
    if (!acc) cur.youtube = { error: 'not connected' };
    else {
      const r = await deps.fetch(YT_API + '/channels?part=snippet,brandingSettings&mine=true',
        { headers: { Authorization: 'Bearer ' + acc.access_token }, signal: AbortSignal.timeout(20 * 1000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error((j.error && j.error.message) || 'HTTP ' + r.status);
      const ch = (j.items || [])[0] || {};
      const sn = ch.snippet || {};
      const br = (ch.brandingSettings && ch.brandingSettings.channel) || {};
      cur.youtube = { name: sn.title || '', description: sn.description || '', keywords: br.keywords || '' };
    }
  } catch (err) { cur.youtube = { error: cut(err.message, 200) }; }
  try {
    const p = await deps.tiktok().profile(true);
    cur.tiktok = p ? { username: p.username || null, name: p.display_name || '', bio: null } : { error: 'not connected' };
  } catch (err) { cur.tiktok = { error: cut(err.message, 200) }; }
  return { current: cur, ig_location: igLoc };
}

// The public sams.ge home page: does it point people to the four profiles,
// and does it tell Google they belong to Sam's (structured data "sameAs")?
async function readWebsite() {
  try {
    const r = await deps.fetch(SITE_URL, { signal: AbortSignal.timeout(20 * 1000) });
    if (!r.ok) return { ok: false, error: SITE_URL + ' answered HTTP ' + r.status };
    const html = await r.text();
    const links = {
      instagram: /instagram\.com\/[A-Za-z0-9_.]+/i.test(html),
      facebook_page: /facebook\.com\/[^"'\s<>]+/i.test(html),
      tiktok: /tiktok\.com\/@[A-Za-z0-9_.]+/i.test(html),
      youtube: /youtube\.com\/(@|channel\/|c\/)[^"'\s<>]+/i.test(html)
    };
    const ld = [];
    const re = /<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi;
    let mt;
    while ((mt = re.exec(html))) { try { ld.push(JSON.parse(mt[1])); } catch { /* unreadable block */ } }
    const flat = ld.flatMap((x) => (Array.isArray(x) ? x : x && x['@graph'] ? x['@graph'] : [x]));
    const types = flat.map((x) => x && x['@type']).filter(Boolean).map(String);
    const sameAs = flat.flatMap((x) => (x && x.sameAs ? [].concat(x.sameAs) : [])).map(String);
    const title = (/<title[^>]*>([^<]*)<\/title>/i.exec(html) || [])[1] || '';
    const desc = (/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(html) || [])[1] || '';
    return { ok: true, url: SITE_URL, links, structured_types: types.slice(0, 10), same_as: sameAs.slice(0, 10), title: cut(title, 160), description: cut(desc, 300) };
  } catch (err) {
    return { ok: false, error: SITE_URL + ' did not answer (' + err.message + ')' };
  }
}

const PF_NAME = { instagram: 'Instagram', facebook_page: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube', website: 'Website' };

// Plain checks, no AI: what a profile is missing for search.
function checksOf(cur, site, bank) {
  const out = [];
  const sw = (s) => { const n = norm(s); const q = squash(s); return bank.some((k) => has(n, q, k.term)) || TBILISI.some((w) => n.includes(w)); };
  const add = (platform, ok, text) => out.push({ platform, ok, text });
  const ig = cur.instagram || {};
  if (!ig.error) {
    add('instagram', sw(ig.name), sw(ig.name) ? 'The name field has a search word (Instagram search reads it)' : 'The name field has no search word - Instagram search reads it (e.g. "Sam\'s · Pizza & Shawarma Tbilisi")');
    add('instagram', !!ig.website, ig.website ? 'Website link set' : 'No website link');
  }
  const yt = cur.youtube || {};
  if (!yt.error) {
    add('youtube', len(yt.description) >= 100 && sw(yt.description), len(yt.description) >= 100 && sw(yt.description)
      ? 'Channel description has search words' : 'Channel description is short or has no search word - YouTube search reads it');
    add('youtube', !!String(yt.keywords || '').trim(), String(yt.keywords || '').trim() ? 'Channel keywords set' : 'No channel keywords');
  }
  const fb = cur.facebook_page || {};
  if (!fb.error) {
    add('facebook_page', !!fb.website, fb.website ? 'Website link set' : 'No website link on the Page');
    add('facebook_page', !!fb.address, fb.address ? 'The Page has its address (Instagram can tag the location)' : 'The Page has no address - Instagram cannot tag Sam\'s location');
  }
  if (site && site.ok) {
    for (const p of ['instagram', 'tiktok', 'youtube', 'facebook_page']) {
      add('website', !!site.links[p], (site.links[p] ? 'sams.ge links to ' : 'sams.ge has no link to ') + PF_NAME[p]);
    }
    const restaurant = site.structured_types.some((t) => /restaurant|localbusiness|foodestablishment/i.test(t));
    add('website', restaurant && site.same_as.length > 0, restaurant && site.same_as.length
      ? 'sams.ge tells Google which profiles are Sam\'s (structured data)' : 'sams.ge does not tell Google which profiles are Sam\'s (Restaurant structured data with "sameAs")');
  }
  return out;
}

const PROFILE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['platform', 'field', 'suggested', 'why'],
        properties: {
          platform: { type: 'string', enum: ['instagram', 'facebook_page', 'tiktok', 'youtube', 'website'] },
          field: { type: 'string' },
          suggested: { type: 'string' },
          why: { type: 'string' }
        }
      }
    }
  }
};

async function runProfiles(trigger) {
  const { current, ig_location: igLoc } = await readProfiles();
  const site = await readWebsite();
  const bank = await activeBank(true);
  const checks = checksOf(current, site, bank);
  const body = { current, ig_location: igLoc, website: site, checks, items: [] };
  const weak = checks.filter((c) => !c.ok).length;
  const top = bank.filter((k) => !isClaim(k.term)).slice(0, 14).map((k) => '"' + k.term + '" (' + LANG_NAMES[k.language] + ')');
  let summary = weak + ' of ' + checks.length + ' checks need a look';
  let ai = 0;
  let usage = {};
  if (weak > 0 && top.length) {
    const fields = (cur, pf) => (cur && !cur.error ? Object.entries(cur).filter(([k]) => !['username', 'link', 'category'].includes(k))
      .map(([k, v]) => pf + ' ' + k + ': ' + (v === null ? '(the app cannot read it)' : '"' + cut(v, 600) + '"')).join('\n') : pf + ': ' + ((cur && cur.error) || 'not read'));
    const prompt = [
      'CURRENT PROFILES (read today):',
      fields(current.instagram, 'instagram'), fields(current.facebook_page, 'facebook_page'), fields(current.youtube, 'youtube'), fields(current.tiktok, 'tiktok'),
      '',
      'WEBSITE sams.ge: ' + (site.ok ? JSON.stringify({ links: site.links, structured_data: site.structured_types, same_as: site.same_as, title: site.title }) : site.error),
      '',
      'WHAT IS MISSING (plain checks):',
      ...checks.filter((c) => !c.ok).map((c) => '- ' + PF_NAME[c.platform] + ': ' + c.text),
      '',
      'SEARCH WORDS THAT WORK FOR SAM\'S: ' + top.join(', '),
      '',
      'Suggest new text only where it is missing or weak, field by field (instagram: name, bio; tiktok: name, bio; youtube: description, keywords; ' +
      'facebook_page: about; website: advice - what to add to sams.ge, in plain words). Limits: instagram name 64 and bio 150 characters, tiktok name 30 and ' +
      'bio 80, youtube description 1000 and keywords 500 (space separated, multi-word ones in quotes), facebook about 255. Put the most searched words first. ' +
      'Keep Sam\'s voice. why: one short sentence for the owner.'
    ].join('\n');
    const system = "You improve Sam's social media profiles so people searching find them. Sam's (Sam's Pizza Ltd, \"More Than Pizza\") is a restaurant at " +
      '100 Mirian Mepe St, Tbilisi, Georgia. Hard rules: only facts given here; no prices, offers, opening hours, awards, phone numbers or claims ' +
      '(best, cheapest, halal, delivery...).';
    const ask = await askClaude({ system, prompt, schema: PROFILE_SCHEMA, maxTokens: 3000, effort: 'medium' });
    ai = ask.called ? 1 : 0;
    usage = ask.usage || {};
    if (ask.out && Array.isArray(ask.out.items)) {
      for (const it of ask.out.items.slice(0, 12)) {
        const lim = (LIMITS[it.platform] || {})[String(it.field || '').toLowerCase()] || 400;
        const suggested = it.platform === 'youtube' && /description/i.test(it.field) ? Array.from(String(it.suggested || '')).slice(0, lim).join('').trim() : cut(it.suggested, lim);
        if (!suggested || isClaim(suggested.replace(/sams|sam s/gi, ''))) continue;
        body.items.push({ platform: it.platform, field: cut(it.field, 40), suggested, why: cut(it.why, 240) });
      }
      summary += '; ' + body.items.length + ' suggestions';
    } else if (ask.skipped) {
      summary += '; no suggestions: ' + ask.skipped;
    }
  }
  if (igLoc) summary += "; Instagram can tag Sam's location";
  state.igLoc = { at: 0, value: null };
  const r = { ok: true, summary, body, ai_calls: ai, tokens_in: num(usage.input_tokens), tokens_out: num(usage.output_tokens) };
  await saveReport('profiles', r, trigger);
  return r;
}

// ---------- running ----------

// YouTube data is kept 30 days at most, and goes when YouTube is disconnected
// (Google's rules - youtubePublish.js says the same for its numbers).
async function purgeOld() {
  let connected = true;
  try { connected = !!(await deps.youtube().account()); } catch { connected = true; }
  const days = connected ? YT_KEEP_DAYS : 0;
  await deps.query("DELETE FROM seo_reports WHERE kind = 'youtube' AND created_at < (NOW() - INTERVAL " + days + ' DAY)');
  await deps.query('UPDATE seo_keywords SET yt_views = NULL, yt_seen_at = NULL WHERE yt_seen_at IS NOT NULL AND yt_seen_at < (NOW() - INTERVAL ' + days + ' DAY)');
  await deps.query("DELETE FROM seo_keywords WHERE source = 'youtube_search' AND pinned = 0 AND (yt_seen_at IS NULL OR yt_seen_at < (NOW() - INTERVAL " + days + ' DAY))');
}

const RUNNERS = { search: runSearch, keywords: runKeywords, profiles: runProfiles };

async function run(kind, trigger) {
  if (!RUNNERS[kind]) return { ok: false, error: 'unknown run' };
  if (state.running) return { ok: false, busy: state.running };
  state.running = kind;
  state.tried[kind] = deps.now();
  try {
    return await RUNNERS[kind](trigger || 'manual');
  } catch (err) {
    deps.log(kind + ' failed: ' + err.message);
    await saveReport(kind, { ok: false, summary: 'failed: ' + err.message }, trigger).catch(() => {});
    return { ok: false, error: err.message };
  } finally {
    state.running = null;
  }
}

// "Run now" from the Search & SEO page: in the background (a Claude pass can
// take a minute), at most once per 10 minutes per kind.
function runNow(kind) {
  if (!RUNNERS[kind]) return { status: 400, error: 'Pick search, keywords or profiles' };
  if (state.running) return { status: 409, error: 'Busy with ' + state.running + ' - try again in a minute' };
  const last = state.manualAt[kind] || 0;
  if (deps.now() - last < MANUAL_GAP_MS) return { status: 429, error: 'Ran a moment ago - try again in a few minutes' };
  state.manualAt[kind] = deps.now();
  run(kind, 'manual').catch(() => {});
  return { status: 202, started: kind };
}

async function tick() {
  await purgeOld().catch((err) => deps.log('purge: ' + err.message));
  const s = await settings();
  if (!s.enabled || state.running) return;
  if ((await deps.query('SELECT 1')) === null) return; // no database: nothing is due, nothing could be saved
  for (const kind of ['search', 'keywords', 'profiles']) {
    // Never the same run twice within 6 hours, even when its report could not
    // be saved (it would otherwise look "never run" every 30 minutes).
    if (deps.now() - (state.tried[kind] || 0) < Math.min(EVERY[kind], 6 * HOUR)) continue;
    const last = await latest(kind);
    const wait = last && !last.ok ? Math.min(EVERY[kind], 6 * HOUR) : EVERY[kind];
    if (!last || !last.at || deps.now() - last.at >= wait) await run(kind, 'schedule');
  }
}

function start() {
  if (state.timer) return;
  const go = () => tick().catch((err) => deps.log('tick: ' + err.message));
  const first = setTimeout(go, FIRST_LOOK_MS);
  if (first.unref) first.unref();
  state.timer = setInterval(go, TICK_MS);
  if (state.timer.unref) state.timer.unref();
}

// ---------- status (the page) and the light (Agent Fleet) ----------

async function wordCounts() {
  const rows = await deps.query('SELECT status, language, source, COUNT(*) AS n FROM seo_keywords GROUP BY status, language, source');
  const out = { active: 0, muted: 0, languages: {}, sources: {} };
  for (const r of rows || []) {
    const n = Number(r.n) || 0;
    if (r.status === 'active') {
      out.active += n;
      out.languages[r.language] = (out.languages[r.language] || 0) + n;
      out.sources[r.source] = (out.sources[r.source] || 0) + n;
    } else out.muted += n;
  }
  return out;
}

async function light() {
  const s = await settings();
  const [words, keywords, search, youtube, profiles, ai] = await Promise.all([
    wordCounts(), latest('keywords'), latest('search'), latest('youtube'), latest('profiles'), aiThisMonth()
  ]);
  const yt = youtube && youtube.body;
  const tt = search && search.body && search.body.tiktok;
  return {
    on: s.enabled, settings: s, running: state.running, words,
    last: {
      keywords: keywords && { at: keywords.at, ok: keywords.ok, summary: keywords.summary },
      search: search && { at: search.at, ok: search.ok, summary: search.summary },
      youtube: youtube && { at: youtube.at, ok: youtube.ok, summary: youtube.summary },
      profiles: profiles && { at: profiles.at, ok: profiles.ok, summary: profiles.summary }
    },
    yt_share: yt && yt.ok ? yt.search_share : null,
    yt_error: yt && !yt.ok ? yt.error : null,
    tt_share: tt && tt.ok ? tt.search_share : null,
    tt_error: tt && !tt.ok ? tt.error : null,
    ai: { calls: ai.calls, cap: s.aiCap, tokens_in: ai.tokens_in, tokens_out: ai.tokens_out },
    every: EVERY
  };
}

async function status() {
  const l = await light();
  const [keywords, search, youtube, profiles] = await Promise.all([latest('keywords'), latest('search'), latest('youtube'), latest('profiles')]);
  return Object.assign(l, {
    ideas: (keywords && keywords.body && keywords.body.ideas) || [],
    menu: (keywords && keywords.body && keywords.body.menu) || null,
    youtube: youtube && youtube.body ? Object.assign({ at: youtube.at }, youtube.body) : null,
    tiktok: search && search.body ? search.body.tiktok : null,
    ours: search && search.body ? search.body.ours : null,
    profiles: profiles && profiles.body ? Object.assign({ at: profiles.at }, profiles.body) : null
  });
}

// ---------- the bank, for the page ----------

const shapeWord = (k) => ({
  id: k.id, term: k.term, language: k.language, kind: k.kind, topic: k.topic, topic_words: k.topic_words,
  platforms: k.platforms ? String(k.platforms).split(',').map((s) => s.trim()).filter(Boolean) : null,
  source: k.source, reason: k.reason, status: k.status, pinned: !!Number(k.pinned),
  our_posts: num(k.our_posts), our_avg_views: num(k.our_avg_views), our_lift: num(k.our_lift),
  yt_views: num(k.yt_views), score: num(k.score) || 0, confidence: k.confidence || 'not measured', claim: isClaim(k.term)
});

async function listWords(status) {
  const where = status === 'muted' ? "WHERE status = 'muted'" : status === 'all' ? '' : "WHERE status = 'active'";
  const rows = await deps.query('SELECT * FROM seo_keywords ' + where + ' ORDER BY pinned DESC, score DESC, id ASC LIMIT 500');
  return rows === null ? null : rows.map(shapeWord);
}

async function addWord(input) {
  const term = cut(String((input && input.term) || '').replace(/#/g, ' '), 120);
  const n = norm(term);
  if (!n || len(n) < 2) return { status: 400, error: 'Write the search word first' };
  if (n.split(' ').length > 6) return { status: 400, error: 'Keep it to a few words, the way people type a search' };
  const language = LANGS.includes(input && input.language) ? input.language : languageOf(term);
  const exists = await deps.query('SELECT id FROM seo_keywords WHERE language = ? AND norm = ?', [language, cut(n, 160)]);
  if (exists === null) return { status: 503, error: 'Database unavailable' };
  if (exists.length) {
    await deps.query("UPDATE seo_keywords SET status = 'active', pinned = 1 WHERE id = ?", [exists[0].id]);
  } else {
    const ok = await upsert({ term, language, kind: 'dish', topic: input && input.topic ? cut(input.topic, 80) : null,
      topic_words: input && input.topic ? cut(input.topic, 300) : null, source: 'owner', reason: 'Added by the owner' });
    if (!ok) return { status: 503, error: 'Database unavailable' };
    await deps.query('UPDATE seo_keywords SET pinned = 1 WHERE language = ? AND norm = ?', [language, cut(n, 160)]);
  }
  await rescore();
  return { status: 201 };
}

async function updateWord(id, input) {
  const rows = await deps.query('SELECT id FROM seo_keywords WHERE id = ?', [id]);
  if (rows === null) return { status: 503, error: 'Database unavailable' };
  if (!rows.length) return { status: 404, error: 'Not found' };
  const sets = [];
  const params = [];
  if (input && input.pinned !== undefined) { sets.push('pinned = ?'); params.push(input.pinned ? 1 : 0); }
  if (input && input.status !== undefined) {
    if (!['active', 'muted'].includes(input.status)) return { status: 400, error: 'status is active or muted' };
    sets.push('status = ?');
    params.push(input.status);
  }
  if (input && input.topic !== undefined) { sets.push('topic_words = ?'); params.push(input.topic ? cut(input.topic, 300) : null); }
  if (!sets.length) return { status: 400, error: 'Nothing to change' };
  await deps.query('UPDATE seo_keywords SET ' + sets.join(', ') + ' WHERE id = ?', params.concat([id]));
  await rescore();
  return { status: 200 };
}

async function removeWord(id) {
  // Only the owner's own words go; the agent's are muted instead (it would
  // only suggest them again).
  const r = await deps.query("DELETE FROM seo_keywords WHERE id = ? AND source = 'owner'", [id]);
  if (r === null) return { status: 503, error: 'Database unavailable' };
  if (!r.affectedRows) return { status: 400, error: 'Only words you added can be deleted - mute this one instead' };
  forgetBank();
  return { status: 200 };
}

module.exports = {
  start, tick, run, runNow, status, light, settings,
  writerBlock, recordExtras, extrasFor, decorate,
  listWords, addWord, updateWord, removeWord,
  LANGS, LANG_NAMES, LIMITS,
  // test harness
  _deps: deps, _state: state, _norm: norm, _squash: squash, _has: has, _isClaim: isClaim, _languageOf: languageOf,
  _scoreOf: scoreOf, _pickFrom: pickFrom, _tagsFrom: tagsFrom, _checkText: checkText, _parseMenu: parseMenu,
  _searchPart: searchPart, _checksOf: checksOf, _forgetBank: forgetBank, _seed: seed
};
