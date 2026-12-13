// node --test backend/test   (no network, no database: seo._deps is faked)
// The Search & SEO agent (owner 2026-12-13: "get another agent to create
// traffic into my social media, by automating the SEO ... without interfering
// with current operations").
const test = require('node:test');
const assert = require('node:assert');
const seo = require('../src/services/seo');

const NOW = Date.UTC(2026, 11, 13, 18, 0); // 13 Dec 22:00 Tbilisi

// ---------- a small in-memory database for the statements seo.js uses ----------

function fakeDb(w) {
  w.words = w.words || [];
  w.reports = w.reports || [];
  w.extras = w.extras || [];
  w.sql = [];
  let nextWord = w.words.reduce((m, k) => Math.max(m, k.id), 0) + 1;
  let nextReport = 1;
  return async (sql, params) => {
    const P = params || [];
    w.sql.push(sql);
    if (/^SELECT \* FROM seo_keywords WHERE status = 'active'/.test(sql)) {
      return w.words.filter((k) => k.status === 'active').sort((a, b) => (b.pinned - a.pinned) || (b.score - a.score) || (a.id - b.id));
    }
    if (/^SELECT COUNT\(\*\) AS n FROM seo_keywords/.test(sql)) return [{ n: w.words.length }];
    if (/^INSERT INTO seo_keywords/.test(sql)) {
      const [term, norm, language, kind, topic, topicWords, platforms, source, reason, status] = P;
      const old = w.words.find((k) => k.language === language && k.norm === norm);
      if (old) {
        old.topic = topic || old.topic;
        old.topic_words = topicWords || old.topic_words;
        if (old.source === source) old.reason = reason;
        return { affectedRows: 2 };
      }
      w.words.push({ id: nextWord++, term, norm, language, kind, topic, topic_words: topicWords, platforms, source, reason, status,
        pinned: 0, our_posts: null, our_avg_views: null, our_lift: null, yt_views: null, score: 0, confidence: null });
      return { affectedRows: 1, insertId: nextWord - 1 };
    }
    if (/^SELECT id, term, kind, source, pinned, yt_views/.test(sql)) return w.words.map((k) => Object.assign({}, k));
    if (/^UPDATE seo_keywords SET score = \?, confidence = \? WHERE id = \?/.test(sql)) {
      const k = w.words.find((x) => x.id === P[2]);
      if (k) { k.score = P[0]; k.confidence = P[1]; }
      return { affectedRows: 1 };
    }
    if (/^SELECT \* FROM seo_keywords ORDER BY/.test(sql)) return w.words.slice();
    if (/^SELECT id, term FROM seo_keywords/.test(sql)) return w.words.map((k) => ({ id: k.id, term: k.term }));
    if (/^UPDATE seo_keywords SET our_posts/.test(sql)) {
      const k = w.words.find((x) => x.id === P[3]);
      if (k) { k.our_posts = P[0]; k.our_avg_views = P[1]; k.our_lift = P[2]; }
      return { affectedRows: 1 };
    }
    if (/^UPDATE seo_keywords SET yt_views = NULL$/.test(sql)) { for (const k of w.words) k.yt_views = null; return { affectedRows: 1 }; }
    if (/^SELECT id FROM seo_keywords WHERE norm = \?/.test(sql)) return w.words.filter((k) => k.norm === P[0]).map((k) => ({ id: k.id }));
    if (/^UPDATE seo_keywords SET yt_views = \?, yt_seen_at = NOW\(\) WHERE id = \?/.test(sql)) {
      const k = w.words.find((x) => x.id === P[1]);
      if (k) k.yt_views = P[0];
      return { affectedRows: 1 };
    }
    if (/^UPDATE seo_keywords SET yt_views = \?, yt_seen_at = NOW\(\) WHERE language = \? AND norm = \?/.test(sql)) {
      const k = w.words.find((x) => x.language === P[1] && x.norm === P[2]);
      if (k) k.yt_views = P[0];
      return { affectedRows: 1 };
    }
    if (/^INSERT INTO seo_reports/.test(sql)) {
      const [kind, ok, trigger, summary, body, aiCalls, tin, tout] = P;
      w.reports.push({ id: nextReport++, kind, ok, trigger_by: trigger, summary, body, ai_calls: aiCalls, tokens_in: tin, tokens_out: tout, at: w.now });
      return { insertId: nextReport - 1 };
    }
    if (/^DELETE FROM seo_reports WHERE kind = \? AND id NOT IN/.test(sql)) return { affectedRows: 0 };
    if (/FROM seo_reports WHERE kind = \? ORDER BY id DESC LIMIT 1/.test(sql)) {
      const r = w.reports.filter((x) => x.kind === P[0]).slice(-1)[0];
      return r ? [r] : [];
    }
    if (/COALESCE\(SUM\(ai_calls\),0\)/.test(sql)) {
      return [{ calls: w.reports.reduce((n, r) => n + (r.ai_calls || 0), 0) + (w.callsBefore || 0), tin: 0, tout: 0 }];
    }
    if (/^SELECT id, title, original_title, ai_summary, ai_tags FROM media WHERE id = \?/.test(sql)) return w.media && w.media[P[0]] ? [w.media[P[0]]] : [];
    if (/^INSERT INTO seo_post_extras/.test(sql)) {
      const [queueId, platform, a, b] = P;
      w.extras = w.extras.filter((x) => x.queue_id !== queueId);
      w.extras.push(platform === 'youtube' ? { queue_id: queueId, platform, tags: a } : { queue_id: queueId, platform, location_id: a, location_name: b });
      return { affectedRows: 1 };
    }
    if (/^SELECT tags, location_id, location_name FROM seo_post_extras WHERE queue_id = \?/.test(sql)) return w.extras.filter((x) => x.queue_id === P[0]);
    if (/FROM seo_post_extras WHERE queue_id IN/.test(sql)) return w.extras.filter((x) => P.includes(x.queue_id));
    if (/^SELECT published_media_id FROM publish_queue/.test(sql)) return w.ttPosts || [];
    if (/FROM publish_queue/.test(sql)) return w.posts || [];
    return [];
  };
}

function world(cfg, more) {
  const w = Object.assign({ now: NOW, cfg: cfg || {}, logs: [] }, more || {});
  Object.assign(seo._deps, {
    query: fakeDb(w),
    config: async () => w.cfg,
    now: () => w.now,
    log: (m) => w.logs.push(m)
  });
  seo._forgetBank();
  seo._state.igLoc = { at: 0, value: null };
  seo._state.running = null;
  seo._state.tried = {};
  return w;
}

const word = (id, term, language, extra) => Object.assign({ id, term, norm: seo._norm(term), language, kind: 'dish', topic: null, topic_words: null,
  platforms: null, source: 'menu', reason: null, status: 'active', pinned: 0, our_posts: null, our_avg_views: null, our_lift: null,
  yt_views: null, score: 40, confidence: 'not measured' }, extra || {});

function falafelBank() {
  return [
    word(1, 'falafel tbilisi', 'en', { topic: 'falafel', topic_words: 'falafel' }),
    word(2, 'ფალაფელი თბილისი', 'ka', { topic: 'falafel', topic_words: 'falafel' }),
    word(3, 'фалафель тбилиси', 'ru', { topic: 'falafel', topic_words: 'falafel' }),
    word(4, 'فلافل تبليسي', 'ar', { topic: 'falafel', topic_words: 'falafel' }),
    word(5, 'pizza tbilisi', 'en', { topic: 'pizza', topic_words: 'pizza', score: 50 }),
    word(6, 'where to eat in tbilisi', 'en', { kind: 'question', score: 30 }),
    word(7, 'где поесть в тбилиси', 'ru', { kind: 'question', score: 30 }),
    word(8, 'best falafel tbilisi', 'en', { topic: 'falafel', topic_words: 'falafel', score: 90, source: 'youtube_search' })
  ];
}

// ---------- words ----------

test('a search word is found however the caption writes it', () => {
  const t = (s) => [seo._norm(s), seo._squash(s)];
  assert.ok(seo._has(...t('Fresh FALAFEL out of the fryer\n#tbilisi #tbilisifood'), 'falafel tbilisi'), 'both words, any order, hashtag city');
  assert.ok(seo._has(...t('#falafeltbilisi'), 'falafel tbilisi'), 'as one hashtag');
  assert.ok(seo._has(...t("Za'atar pie straight from the oven"), 'zaatar pie'), 'apostrophes do not matter');
  assert.ok(seo._has(...t('أفضل فلافل في تبليسي'), 'فلافل تبليسي'), 'Arabic');
  assert.ok(seo._has(...t('ფალაფელი თბილისში'), 'ფალაფელი თბილისი'), 'Georgian city in another case still holds the stem');
  assert.ok(!seo._has(...t('Pizza night in Batumi'), 'pizza tbilisi'));
  assert.ok(!seo._has(...t('Shawarma wrap'), 'falafel'));
  assert.ok(seo._has(...t('Лучшая пицца в Тбилисе'), 'пицца тбилиси'), 'Russian city in another case');
});

test('claims are never offered: best, cheapest, halal, delivery - in every language', () => {
  for (const c of ['best pizza tbilisi', 'cheap food tbilisi', 'halal food tbilisi', 'pizza delivery tbilisi', 'лучшая шаурма тбилиси',
    'доставка пиццы тбилиси', 'أفضل مطعم في تبليسي', 'مطعم حلال تبليسي', 'საუკეთესო პიცა']) {
    assert.ok(seo._isClaim(c), c);
  }
  for (const ok of ['pizza tbilisi', 'where to eat in tbilisi', 'stop motion pizza', 'фалафель тбилиси', 'فلافل تبليسي']) assert.ok(!seo._isClaim(ok), ok);
  assert.strictEqual(seo._languageOf('ფალაფელი'), 'ka');
  assert.strictEqual(seo._languageOf('шаурма'), 'ru');
  assert.strictEqual(seo._languageOf('شاورما'), 'ar');
  assert.strictEqual(seo._languageOf('shawarma'), 'en');
});

test('the score counts only what is measured, and says how sure it is', () => {
  const base = { term: 'falafel tbilisi', kind: 'dish', source: 'claude', pinned: 0 };
  assert.deepStrictEqual(seo._scoreOf(base), { score: 40, confidence: 'not measured' }, 'a dish (30) in Tbilisi (+10), no evidence');
  assert.deepStrictEqual(seo._scoreOf(Object.assign({}, base, { yt_views: 99 })), { score: 56, confidence: 'measured' }, '+16 for ~100 YouTube search views');
  assert.deepStrictEqual(seo._scoreOf(Object.assign({}, base, { our_posts: 5, our_lift: 1.5 })), { score: 50, confidence: 'measured' }, '+10 for 1.5x our usual views');
  assert.deepStrictEqual(seo._scoreOf(Object.assign({}, base, { our_posts: 2, our_lift: 3 })), { score: 40, confidence: 'early' }, 'two posts are not evidence yet');
  assert.deepStrictEqual(seo._scoreOf(Object.assign({}, base, { our_posts: 6, our_lift: 0.4 })), { score: 30, confidence: 'measured' }, 'a word that does worse loses points');
  assert.strictEqual(seo._scoreOf(Object.assign({}, base, { source: 'owner', pinned: 1 })).score, 70, "the owner's own word, pinned");
});

test('picking words for a video: one per language for what it shows, plus two that fit any video, never a claim', () => {
  const bank = falafelBank();
  const pick = seo._pickFrom(bank, 'Falafel balls fried golden and served with hummus').map((k) => k.term);
  assert.deepStrictEqual(pick, ['falafel tbilisi', 'ფალაფელი თბილისი', 'фалафель тбилиси', 'فلافل تبليسي', 'where to eat in tbilisi', 'где поесть в тбилиси']);
  assert.ok(!pick.includes('best falafel tbilisi'), 'the claim stays out even with the top score');
  const none = seo._pickFrom(bank, 'A chef waves at the camera').map((k) => k.term);
  assert.deepStrictEqual(none, ['where to eat in tbilisi', 'где поесть в тбилиси'], 'nothing fits: only the general ones');
});

test('YouTube tags: the words that fit plus the brand, within YouTube\'s size limit and without forbidden characters', () => {
  const tags = seo._tagsFrom(falafelBank(), 'Falafel <crispy>, "fresh"');
  assert.ok(tags.includes('falafel tbilisi') && tags.includes("Sam's") && tags.includes('Tbilisi'));
  assert.ok(!tags.some((t) => /[<>,"]/.test(t)));
  const size = tags.reduce((n, t, i) => n + Array.from(t).length + (t.includes(' ') ? 2 : 0) + (i ? 1 : 0), 0);
  assert.ok(size <= 400, 'size ' + size);
  assert.strictEqual(new Set(tags.map((t) => seo._norm(t))).size, tags.length, 'no duplicates');
});

test('the review card: which search words a caption has, and what would help', () => {
  const bank = falafelBank();
  const none = seo._checkText(bank, { platform: 'instagram', caption: 'So good!\n#yum', media_title: '✨ Falafel fried and plated' });
  assert.deepStrictEqual(none.found, []);
  assert.match(none.tips[0], /^No search word yet - e\.g\. "falafel tbilisi"/);
  const later = seo._checkText(bank, { platform: 'tiktok', caption: 'Crunchy and fresh\nFalafel made today in Tbilisi #falafel' });
  assert.deepStrictEqual(later.found, ['falafel tbilisi']);
  assert.deepStrictEqual(later.tips, ['No search word in the first line - search results show that line']);
  const yt = seo._checkText(bank, { platform: 'youtube', caption: 'Falafel in Tbilisi - would you try it?', post_options: JSON.stringify({ title: 'Would you eat this? #Shorts' }) });
  assert.deepStrictEqual(yt.tips, ['No search word in the YouTube title']);
  const tags = seo._checkText(bank, { platform: 'facebook_page', caption: 'Falafel tbilisi #a #b #c #d' });
  assert.deepStrictEqual(tags.tips, ['4 hashtags - 3 at most work better here']);
});

test('the live sams.ge menu is read as dishes in four languages, without prices', () => {
  const js = 'const SAMS_MENU = [\n{"type":"plain","category_key":"starters","category_label":"Starters","name":"Falafel 5 pcs","price":9.99,' +
    '"name_ka":"ფალაფელი 5 ც","name_ar":"فلافل ٥ قطع","name_ru":"Фалафель 5 шт"},\n' +
    '{"type":"sized","category_key":"pizza","category_label":"Pizza","name":"Papa Sam","description":"mozzarella, pepperoni","sizes":[{"price":20}]}\n];\n';
  const menu = seo._parseMenu(js);
  assert.strictEqual(menu.length, 2);
  assert.deepStrictEqual(menu[0], { key: 'starters', label: 'Starters', items: [{ en: 'Falafel 5 pcs', ka: 'ფალაფელი 5 ც', ru: 'Фалафель 5 шт', ar: 'فلافل ٥ قطع', about: null }] });
  assert.ok(!JSON.stringify(menu).includes('9.99'), 'no prices');
  assert.strictEqual(seo._parseMenu('not a menu'), null);
});

test('TikTok traffic sources: the search part of a video, whatever shape it comes in', () => {
  assert.strictEqual(seo._searchPart({ impression_sources: [{ impression_source: 'For You', percentage: 0.8 }, { impression_source: 'Search', percentage: 0.12 }] }), 0.12);
  assert.strictEqual(seo._searchPart({ impression_sources: [{ source: 'search', value: 25 }] }), 0.25);
  assert.strictEqual(seo._searchPart({ impression_sources: [{ impression_source: 'For You', percentage: 1 }] }), 0);
  assert.strictEqual(seo._searchPart({}), null, 'not given = unknown, never 0');
});

// ---------- the writer, the extras ----------

test('the caption writer gets the words that fit - and nothing when the switch is off', async () => {
  const w = world({}, { words: falafelBank() });
  const block = await seo.writerBlock({ title: '✨ Falafel fried golden', ai_summary: 'Falafel balls are fried and plated with hummus' });
  assert.match(block, /SEARCH WORDS/);
  for (const t of ['falafel tbilisi', 'ფალაფელი თბილისი', 'фалафель тбилиси', 'فلافل تبليسي', 'where to eat in tbilisi']) assert.ok(block.includes('"' + t + '"'), t);
  assert.ok(!block.includes('best falafel'), 'never a claim');
  assert.match(block, /#falafeltbilisi/);
  w.cfg.seo_caption_words = 'false';
  seo._forgetBank();
  assert.strictEqual(await seo.writerBlock({ title: 'Falafel' }), '');
  w.cfg.seo_caption_words = 'true';
  w.cfg.seo_enabled = 'false';
  assert.strictEqual(await seo.writerBlock({ title: 'Falafel' }), '', 'the whole agent off');
});

test('YouTube tags and the Instagram location are recorded only when switched on, and used only while still on', async () => {
  const w = world({}, { words: falafelBank(), media: { 40: { id: 40, title: '✨ Falafel fried and plated' } } });
  // both switches off (the default): nothing recorded
  assert.strictEqual(await seo.recordExtras([{ queueId: 501, platform: 'youtube' }, { queueId: 502, platform: 'instagram' }], { id: 40 }), 0);
  assert.strictEqual(w.extras.length, 0);
  // on, and the profile check found the Page's address
  w.cfg.seo_youtube_tags = 'true';
  w.cfg.seo_ig_location = 'true';
  w.reports.push({ id: 90, kind: 'profiles', ok: 1, summary: 'x', body: JSON.stringify({ ig_location: { id: '123456789012', name: "Sam's" } }), at: NOW });
  assert.strictEqual(await seo.recordExtras([{ queueId: 501, platform: 'youtube' }, { queueId: 502, platform: 'instagram' }, { queueId: 503, platform: 'tiktok' }], { id: 40 }), 2);
  const yt = await seo.extrasFor(501, 'youtube');
  assert.ok(yt.tags.includes('falafel tbilisi'));
  assert.deepStrictEqual(await seo.extrasFor(502, 'instagram'), { location: { id: '123456789012', name: "Sam's" } });
  assert.strictEqual(await seo.extrasFor(503, 'tiktok'), null);
  // the review card shows them
  const rows = [{ id: 501, platform: 'youtube', status: 'pending_review', caption: 'Falafel tbilisi', post_options: '{"title":"Falafel?"}' },
    { id: 502, platform: 'instagram', status: 'approved_publishing', caption: 'x' }];
  await seo.decorate(rows);
  assert.ok(rows[0].seo_extras.tags.length > 3);
  assert.deepStrictEqual(rows[1].seo_extras, { location: "Sam's" });
  assert.deepStrictEqual(rows[0].seo.found, ['falafel tbilisi']);
  // switched off after the review: not used at publish time
  w.cfg.seo_youtube_tags = 'false';
  w.cfg.seo_ig_location = 'false';
  assert.strictEqual(await seo.extrasFor(501, 'youtube'), null);
  assert.strictEqual(await seo.extrasFor(502, 'instagram'), null);
});

// ---------- the weekly words pass ----------

function menuFetch() {
  const js = 'const SAMS_MENU = [' + [
    ['starters', 'Starters', 'Falafel 5 pcs'], ['starters', 'Starters', 'Hummus Dip'], ['pizza', 'Pizza', 'Papa Sam'],
    ['sandwiches', 'Sandwiches', 'Chicken Shawarma Sandwich'], ['breakfast', 'Breakfast', 'Shakshuka']
  ].map(([k, l, n]) => JSON.stringify({ type: 'plain', category_key: k, category_label: l, name: n, price: 10 })).join(',') + '];';
  return async (url) => ({ ok: true, status: 200, text: async () => js, json: async () => ({}) });
}

test('the weekly pass: starting words from the menu, Claude\'s words checked against the menu and for claims, the monthly cap', async () => {
  const w = world({ seo_monthly_ai_calls: '2' });
  const calls = [];
  seo._deps.fetch = menuFetch();
  seo._deps.recommendations = () => ({ forArea: async () => [] });
  seo._deps.claude = () => ({
    status: () => ({ available: true }),
    generateJSON: async (args) => {
      calls.push(args);
      args.onUsage({ input_tokens: 1200, output_tokens: 800 });
      return {
        keywords: [
          { term: 'shawarma near me', language: 'en', kind: 'dish', topic: 'shawarma', topic_words: 'shawarma, wrap', platforms: 'all', reason: 'r' },
          { term: 'best shawarma tbilisi', language: 'en', kind: 'dish', topic: 'shawarma', topic_words: 'shawarma', platforms: 'all', reason: 'r' },
          { term: 'sushi tbilisi', language: 'en', kind: 'dish', topic: 'sushi', topic_words: 'sushi', platforms: 'all', reason: 'not on the menu' },
          { term: 'шаурма тбилиси', language: 'ru', kind: 'dish', topic: 'shawarma', topic_words: 'shawarma', platforms: 'tiktok,instagram', reason: 'r' }
        ],
        ideas: [{ term: 'shawarma near me', title: 'Shawarma off the spit', what_to_film: 'Slice the chicken, wrap it, cut it in half to the camera.', why: 'People search it; we have few posts.' }]
      };
    }
  });
  const r = await seo.run('keywords', 'schedule');
  assert.ok(r.ok, r.summary);
  const terms = w.words.map((k) => k.term);
  for (const t of ['falafel tbilisi', 'pizza tbilisi', 'shawarma tbilisi', 'hummus tbilisi', 'breakfast tbilisi', 'где поесть в тбилиси']) assert.ok(terms.includes(t), 'seeded: ' + t);
  assert.ok(!terms.includes('kebab tbilisi') && !terms.includes('burger tbilisi'), 'seeds only for dishes the menu has');
  assert.ok(terms.includes('shawarma near me'));
  assert.ok(!terms.includes('best shawarma tbilisi'), 'a claim is left out');
  assert.ok(!terms.includes('sushi tbilisi'), 'not on the menu');
  assert.strictEqual(w.words.filter((k) => k.term === 'шаурма тбилиси').length, 1, 'a word Claude repeats is kept once');
  assert.match(r.summary, /2 left out: a claim or not on the menu/);
  const rep = w.reports.find((x) => x.kind === 'keywords');
  assert.strictEqual(rep.ai_calls, 1);
  assert.strictEqual(rep.tokens_in, 1200);
  assert.strictEqual(JSON.parse(rep.body).ideas[0].title, 'Shawarma off the spit');
  assert.ok(calls[0].prompt.includes('Chicken Shawarma Sandwich'), 'Claude sees the real menu');
  assert.ok(!/\b10\b/.test(calls[0].prompt.split('TASK:')[0].split("SAM'S MENU")[1].split('SEARCH WORDS WE HAVE')[0]), 'and no prices');
  assert.ok(w.words.every((k) => k.score > 0), 'every word scored');
  // the cap: 2 calls a month - one more is fine, then it stops asking
  await seo.run('keywords', 'manual');
  assert.strictEqual(calls.length, 2);
  const third = await seo.run('keywords', 'manual');
  assert.strictEqual(calls.length, 2, 'no third call');
  assert.match(third.summary, /monthly limit of 2 Claude calls/);
});

test('YouTube search data: the share of views from search, and the searches themselves become words', async () => {
  const w = world({}, { words: falafelBank(), ttPosts: [{ published_media_id: '7708312841903688981' }] });
  seo._deps.youtube = () => ({ account: async () => ({ access_token: 'x' }) });
  seo._deps.tiktok = () => ({ trafficSources: async () => ({ ok: false, error: 'TikTok said: invalid field (code 40002)' }) });
  seo._deps.fetch = async (url) => {
    const u = String(url);
    const body = /insightTrafficSourceDetail/.test(u)
      ? { columnHeaders: [{ name: 'insightTrafficSourceDetail' }, { name: 'views' }], rows: [['falafel tbilisi', 30], ['sams pizza', 12], ['best pizza in tbilisi', 5]] }
      : { columnHeaders: [{ name: 'insightTrafficSourceType' }, { name: 'views' }], rows: [['SHORTS', 800], ['YT_SEARCH', 150], ['EXT_URL', 50]] };
    return { ok: true, status: 200, json: async () => body };
  };
  const r = await seo.run('search', 'schedule');
  assert.match(r.summary, /YouTube search 15%, 2 new search words/);
  const yt = JSON.parse(w.reports.find((x) => x.kind === 'youtube').body);
  assert.strictEqual(yt.search_share, 15);
  assert.strictEqual(w.words.find((k) => k.term === 'falafel tbilisi').yt_views, 30);
  const sams = w.words.find((k) => k.term === 'sams pizza');
  assert.strictEqual(sams.source, 'youtube_search');
  assert.strictEqual(sams.status, 'active');
  assert.strictEqual(w.words.find((k) => k.term === 'best pizza in tbilisi').status, 'muted', 'a claim people searched is kept as evidence, never offered');
  const search = JSON.parse(w.reports.find((x) => x.kind === 'search').body);
  assert.match(search.tiktok.error, /invalid field/, 'TikTok refusing the field is reported, nothing else breaks');
  // YouTube not connected: said plainly
  seo._deps.youtube = () => ({ account: async () => null });
  await seo.run('search', 'manual');
  assert.strictEqual(JSON.parse(w.reports.filter((x) => x.kind === 'youtube').slice(-1)[0].body).error, 'YouTube is not connected');
});

test('profiles: plain checks, and the Facebook Page address makes Sam\'s location available to Instagram', () => {
  const bank = falafelBank();
  const cur = {
    instagram: { name: "Sam's", bio: 'More Than Pizza', website: '' },
    facebook_page: { name: "Sam's", about: '', website: 'https://sams.ge', address: '100 Mirian Mepe St, Tbilisi' },
    youtube: { name: "Sam's", description: 'Pizza', keywords: '' },
    tiktok: { name: "Sam's", bio: null }
  };
  const site = { ok: true, links: { instagram: true, facebook_page: true, tiktok: false, youtube: false }, structured_types: [], same_as: [] };
  const checks = seo._checksOf(cur, site, bank);
  const bad = checks.filter((c) => !c.ok).map((c) => c.platform + ': ' + c.text);
  assert.ok(bad.some((t) => /^instagram: The name field has no search word/.test(t)));
  assert.ok(bad.includes('instagram: No website link'));
  assert.ok(bad.some((t) => /^youtube: Channel description is short/.test(t)));
  assert.ok(bad.includes('website: sams.ge has no link to TikTok'));
  assert.ok(bad.some((t) => /^website: sams.ge does not tell Google/.test(t)));
  assert.ok(checks.some((c) => c.ok && /The Page has its address/.test(c.text)));
});

test('"Run now" runs in the background, one at a time, at most every 10 minutes', async () => {
  const w = world({});
  let release;
  const gate = new Promise((r) => { release = r; });
  seo._deps.youtube = () => ({ account: async () => { await gate; return null; } });
  seo._deps.tiktok = () => ({ trafficSources: async () => ({ ok: false, error: 'x' }) });
  const first = seo.runNow('search');
  assert.strictEqual(first.status, 202);
  assert.strictEqual(seo.runNow('profiles').status, 409, 'busy');
  release();
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(seo.runNow('search').status, 429, 'ran a moment ago');
  w.now += 11 * 60e3;
  assert.strictEqual(seo.runNow('nonsense').status, 400);
});

test('the timer: nothing runs without the database, and Claude is never asked when the monthly count cannot be read', async () => {
  const w = world({});
  const asked = [];
  seo._deps.claude = () => ({ status: () => ({ available: true }), generateJSON: async (a) => { asked.push(a); return { keywords: [], ideas: [] }; } });
  seo._deps.fetch = menuFetch();
  seo._deps.recommendations = () => ({ forArea: async () => [] });
  seo._deps.youtube = () => ({ account: async () => null });
  seo._deps.tiktok = () => ({ trafficSources: async () => ({ ok: false, error: 'x' }) });
  seo._deps.query = async () => null; // the database is down
  await seo.tick();
  assert.strictEqual(asked.length, 0);
  assert.deepStrictEqual(seo._state.tried, {}, 'no run started');
  // a run started anyway (the page): the count cannot be read, so no Claude call
  const r = await seo.run('keywords', 'manual');
  assert.strictEqual(asked.length, 0);
  assert.match(r.summary, /database is unavailable/);
  // back up, but the reports never saved: each run once, not again on the next ticks
  seo._deps.query = fakeDb(w);
  w.reports = [];
  seo._state.tried = {};
  const realSave = seo._deps.query;
  seo._deps.query = async (sql, p) => (/^INSERT INTO seo_reports/.test(sql) ? null : realSave(sql, p));
  await seo.tick();
  assert.strictEqual(asked.length, 2, 'keywords + profiles asked once each');
  await seo.tick();
  w.now += 31 * 60e3;
  await seo.tick();
  assert.strictEqual(asked.length, 2, 'not again 30 minutes later');
});
