# SEO_GROWTH_IMPLEMENTATION.md — Search & SEO agent

Progress document for the Search & SEO agent, kept so later sessions can resume
without repeating work. Last updated: **13 Dec 2026** (built, tested locally,
**not deployed yet**).

## 1. Original objective

The owner, 13 Dec 2026:

> "I want the social media platform to get another agent to create traffic into
> my social media, by automating the SEO not changing what we currently have but
> add to it and modify it without interfereing with current opperations"

The request came with a long reference specification ("MASTER PROMPT —
Autonomous SEO, Content Intelligence & Omnichannel Growth Engine", 45 sections).
That specification describes a general SEO platform for any business: websites,
blogs, CMS publishing, backlinks, paid SEO tools, revenue attribution and fully
autonomous publishing. This system is Sam's own social media system, so the
specification was used as a **reference**. What fits was built so that it really
works. Everything else is listed in section 4 with an honest status and the
reason.

## 2. Ground rules (these override the specification)

1. **Nothing posts without the owner's review.** He sees each exact video and
   caption and says yes (standing rule since Nov 2026). The specification's Mode B
   (semi-autonomous) and Mode C (fully autonomous publishing) are therefore not
   built. Only Mode A exists: manual approval in the Publishing Queue.
2. **Current operations must not change.**
   - Every addition has its own switch.
   - The two that touch publishing (YouTube tags, Instagram location) start
     **off**.
   - A platform refusing an SEO extra never stops a post: the post goes out
     without it, and the row says so.
   - The agent's hooks (writer, review list, scheduler, reposts) catch their own
     errors and fall back to the old behaviour.
3. **No invented numbers.**
   - No search volumes, keyword difficulty or rankings.
   - A score counts only measured evidence: how our posts that used a word did
     against our usual views, and the views YouTube search brought.
   - Anything not measured is labelled "not measured yet".
4. **No paid services without the owner's authorization.** Ahrefs, Semrush,
   SerpAPI, DataForSEO and Google Ads Keyword Planner are not connected.
5. **The sams.ge website is a separate project** (not in this repository, never
   on git). The agent **reads** sams.ge (the live menu, links, structured data)
   and gives advice. It never edits the site.
6. **Accounts and profiles are changed by the owner.** The agent suggests profile
   text with a Copy button. It never changes an account.
7. **Claude spending has a monthly cap.** The setting `seo_monthly_ai_calls`
   defaults to 8 calls a month. Every call's tokens are recorded.

## 3. What was built

### The agent — `backend/src/services/seo.js`

**Search word bank** (`seo_keywords`)
- Covers English, Georgian, Russian and Arabic.
- Each word records:
  - its kind: dish, category, place, question, brand or searched;
  - where it came from: menu, seed, Claude, YouTube search or owner;
  - the evidence behind it, a score and a confidence label.
- Claims are never offered for captions: best, cheapest, halal, delivery,
  discounts, "open now", in all four languages. A claim that people really
  searched is kept as evidence, muted.

**Starting words from the live menu**
- Read from `https://sams.ge/js/menu-data.js`, without prices.
- Only dishes that are on the menu get words. Example: no "burger" words unless
  the menu has burgers.

**Weekly pass** (one Claude call)
- New search words for Sam's dishes and for people looking for food in Tbilisi.
- Claims and dishes not on the menu are refused in code, not just by the prompt.
- Also returns up to 6 "videos worth filming" ideas.

**Daily search data**
- Our own posts: a word's lift is views against the per-platform median over 180
  days, with at least 3 posts.
- YouTube Analytics: the share of views from YouTube search, and the search
  terms people typed. Google allows this data to be kept 30 days at most, so it
  is deleted after 30 days, or straight away if YouTube is disconnected.
- TikTok: the share of impressions that came from search, when TikTok gives it.

**Monthly profile check**
- Reads:
  - Instagram: name, bio, website;
  - Facebook Page: about, website, address;
  - YouTube: channel description and keywords;
  - TikTok: profile;
  - sams.ge: links to each platform, schema.org data.
- Runs plain checks against the search words.
- Claude suggests profile text only where a check fails.

**Caption writer** (`autopilot.writeCopy`)
- Gets the search words that fit each new video: one per language for what it
  shows, plus up to two that fit any video.
- It weaves them in naturally. The owner still sees and approves every caption.

**Review card** (Publishing Queue)
- Shows which search words a caption has, plus tips. Examples: "No search word in
  the first line", "No search word in the YouTube title", "4 hashtags - 3 at most
  work better here".
- Shows the YouTube tags or Instagram location that will go with the post.

**Optional publishing extras**
- Stored in `seo_post_extras` and used only while their switch is still on.
- **YouTube search tags** (`seo_youtube_tags`):
  - at most 400 characters, no `< > , "`;
  - if YouTube refuses them with a 400, the upload is retried once without them.
- **Instagram location** (`seo_ig_location`):
  - the Facebook Page id, when the Page has an address;
  - if Instagram refuses it, the post goes without it and the row's warning says
    so.

**Runs and guards**
- Timer: first look 10 minutes after a restart, then a check every 30 minutes.
  Search data runs daily, words weekly, profiles monthly; a failed run retries
  after 6 hours.
- Without the database, nothing runs.
- The same run never repeats within 6 hours.
- Claude is never asked when the monthly count cannot be read.

### Where it shows

**API** (`backend/src/routes/seo.js`, owner login only)
- `GET /api/seo`
- `GET /api/seo/words?status=active|muted|all`
- `POST /api/seo/words`
- `PUT /api/seo/words/:id`
- `DELETE /api/seo/words/:id` (only words the owner added; the agent's own words
  are muted instead)
- `POST /api/seo/run {kind: search|keywords|profiles}`: runs in the background, at
  most once per 10 minutes per kind.

**Panel page**: Growth Intelligence → **Search & SEO**
(`frontend/src/panel/sections/seo.jsx`)
- The switches and the monthly Claude limit.
- Run buttons with each run's last result.
- Where views come from: YouTube and TikTok search shares, YouTube search terms.
  Instagram and Facebook do not give apps this data, and the page says so.
- The search word table: pin, mute, delete (the owner's own words only), add.
- Videos worth filming.
- Profile and website checks, with suggestions to copy.

**Agent Fleet**: a "Search & SEO" light in the Intelligence phase. It is never
red, because the agent never holds up a post.

## 4. Feature-by-feature status (all 45 sections of the specification)

Statuses follow the specification's own table. "Blocked (owner rule)" means the
feature conflicts with a standing rule from section 2.

| § | Specification | Status | What exists / why not |
|---|---|---|---|
| 1 | Integrate into the existing system, don't replace it | Implemented | Built as one more service, routes, panel page and Fleet light. No existing behaviour changed while the switches are at their defaults, except search words in new captions (on; the owner reviews them). |
| 2 | Role and objectives | Implemented | Goal: more people find Sam's videos through search on TikTok, Instagram, YouTube and Google. |
| 3 | Business intelligence / onboarding | Partially implemented | Sam's facts are built into the prompts: name, address, Tbilisi, "More Than Pizza", the live menu. No multi-business onboarding: this system serves one business. |
| 4 | Business website intelligence | Partially implemented | Reads sams.ge: links to each platform, schema.org `sameAs`/types, the title, the live menu. No crawl of every page and no Core Web Vitals. |
| 5 | Competitive intelligence | Pending | Would need a search or SEO data source (paid, or scraping that platforms forbid). The existing "Trends & Content Gaps" research cycle is unchanged. |
| 6 | Keyword research engine | Implemented | Bank in 4 languages from the menu, starting words, Claude, YouTube search terms and the owner. No search-volume numbers: no free source exists, so none are invented. |
| 7 | Opportunity scoring | Implemented | Score = base by kind + Tbilisi + measured evidence (YouTube search views, our posts' lift) + pinned. Confidence: measured / early / not measured. |
| 8 | Topical authority / clusters | Partially implemented | Words carry a topic (dish) and topic words; captions get the words that fit the video. No blog clusters (see §9-11). |
| 9 | Blog title and idea generator | Partially implemented | Video ideas ("videos worth filming") instead of blog posts: the channel is social video. |
| 10 | Autonomous content pipeline (30 steps) | Partially implemented | The existing pipeline already covers drafting, quality checks, approval, scheduling, publishing, tracking and repost optimisation. This agent adds search words, review tips and tags. CMS, indexing and article steps: not built (§11, §23). |
| 11 | Professional article generation | Blocked (owner rule) | sams.ge is a separate project, never on git. Writing articles for it needs the owner's decision first. |
| 12 | Fact-checking engine | Partially implemented | Hard rules in code: no claims, no prices, no dishes not on the menu. No external source verification (no articles to check). |
| 13 | On-page SEO | Partially implemented | Social equivalent: search word in the first line, YouTube title check, hashtag count, profile name/bio/description checks. No web pages edited. |
| 14 | Technical SEO | Pending | Belongs to the sams.ge project. Advice appears in the profile check (links, structured data). |
| 15 | AI search / generative engine optimisation | Partially implemented | Checks that sams.ge declares its social profiles (`sameAs`) and structured data, which AI answers rely on. Nothing else. |
| 16 | Local SEO | Implemented | Tbilisi words in 4 languages, "where to eat in Tbilisi" questions, the optional Instagram location from the Facebook Page address, and a check that the Page has its address. |
| 17 | Multilingual SEO | Implemented | English, Georgian, Russian and Arabic throughout. Matching handles case endings, Arabic marks and hashtags. |
| 18 | Visual and multimedia content | Not part of this agent | Already covered by the existing studio: montages, covers, trending sounds. |
| 19 | Content repurposing | Not part of this agent | Already covered by the existing system: one video goes to 4 platforms, plus reposts with new covers. |
| 20 | Social media content requirements | Implemented | Search words go into new captions; YouTube tags are optional. |
| 21 | Two-way social and SEO intelligence | Partially implemented | Social → SEO: YouTube search terms and our posts' results feed the bank. SEO → social: words feed the writer, and video ideas come from searched words. |
| 22 | Content calendar | Not part of this agent | The existing schedule and posting windows are unchanged. |
| 23 | CMS publishing, Modes A/B/C | Mode A only; B and C blocked (owner rule) | Every post waits for the owner's approval. No CMS is connected. |
| 24 | Backlinks and digital authority | Blocked | Needs paid data (Ahrefs/Semrush) or outreach on the owner's behalf; neither is authorised. |
| 25 | Conversion rate optimisation | Pending | Needs sales data linked to posts. Not available. |
| 26 | Automated A/B testing | Pending | Possible later with the existing reposts (same video, different caption words). Not built. |
| 27 | Content decay and refresh | Not part of this agent | The existing reposts already bring back posts that did well, with a different cover. |
| 28 | Trend discovery | Not part of this agent | Already covered by Trending Sounds, the Fairuz watch list and harvest. |
| 29 | Analytics dashboard | Partially implemented | Search share of views (YouTube, TikTok), YouTube search terms, evidence per word. Other analytics are unchanged. |
| 30 | Attribution and revenue | Pending | Needs order data linked to posts (e.g. tracked links or codes). Not available. |
| 31 | Autonomous learning | Implemented | Words are re-scored from measured results every day; words that do worse lose points. |
| 32 | 24 specialised AI agents | Partially implemented | One focused agent (this one) joins the existing fleet. No separate 24-agent architecture. |
| 33 | Quality score / publishing thresholds | Partially implemented | Review tips per post. The owner's approval stays the only gate. |
| 34 | Cost control | Implemented | Monthly Claude cap (setting), tokens recorded per run, "Run now" throttled, no calls without the database. |
| 35 | Automation schedule | Implemented | Search data daily, words weekly, profiles monthly; failed runs retry after 6 hours. |
| 36 | UI (32 SEO pages) | Partially implemented | One page (Growth Intelligence → Search & SEO), the review-card line and the Fleet light. |
| 37 | Database architecture | Implemented | 3 tables (section 6). |
| 38 | Integrations | Partially implemented | YouTube Analytics, TikTok business video list, Meta Graph (profiles, Page address), sams.ge. Not connected: Search Console, GA4, Ahrefs/Semrush, CMS. |
| 39 | Security and privacy | Implemented | Routes need the owner's login. No secrets in code. YouTube data deleted after 30 days. Profile changes stay with the owner. |
| 40 | Executive reporting | Partially implemented | Fleet light summary and run summaries. No separate PDF/e-mail report. |
| 41 | One-click autonomous growth | Blocked (owner rule) | Autonomous publishing conflicts with the review rule. The agent's own research runs by itself. |
| 42 | Implementation phases | — | This document. |
| 43 | Mandatory development rules | Followed | No fake data or buttons, no hard-coded credentials, errors handled, settings configurable, costs capped, existing features preserved, tests for each workflow. |
| 44 | Acceptance criteria | Partially implemented | Met: keywords, opportunities, local and multilingual search words, social distribution with search words, cost control, automation monitoring (Fleet), pause/resume (`seo_enabled`). Not met: articles, competitors, attribution, revenue. |
| 45 | Final execution | — | Deploy and live verification (section 11). |

## 5. Files

**New**
- `backend/src/services/seo.js`: the agent.
- `backend/src/routes/seo.js`: its API.
- `frontend/src/panel/sections/seo.jsx`: the Search & SEO page.
- `backend/test/seo.test.js`, `backend/test/seoPublish.test.js`.
- `SEO_GROWTH_IMPLEMENTATION.md`: this document.

**Changed** (small hooks; each falls back to the old behaviour)
- `backend/src/services/autopilot.js`: the writer gets the search-word block, and
  staged posts record their extras.
- `backend/src/services/reposts.js`: reposts record their extras.
- `backend/src/services/scheduler.js`: merges the extras into the post options at
  publish time, only while their switch is on.
- `backend/src/services/youtubePublish.js`: optional `tags`, one retry without
  them on a 400.
- `backend/src/services/metaPublish.js`: optional Instagram `location_id`, one
  retry without it.
- `backend/src/services/tiktokBusiness.js`: `trafficSources()` (read-only).
- `backend/src/services/claudeClient.js`: optional `onUsage` callback (token
  counting).
- `backend/src/services/fleet.js`: the Search & SEO light.
- `backend/src/services/brandConfig.js`: setting defaults.
- `backend/src/routes/control.js`: the settings the panel may change.
- `backend/src/routes/publishQueue.js`: review-card search lines.
- `backend/src/index.js`: route mount and `seo.start()`.
- `frontend/src/panel/ControlPanel.jsx`: menu entry.
- `frontend/src/panel/sections/publish.jsx`: the review-card line.
- `database/schema.mysql.sql`: 3 new tables.

## 6. Database changes

These are created at boot by `schema.mysql.sql` (`CREATE TABLE IF NOT EXISTS`).
No existing table is altered.

- `seo_keywords`
  - unique key on (language, norm);
  - holds the evidence columns, score and confidence.
- `seo_reports`
  - one row per run, keeping the last 30 per kind;
  - records Claude calls and tokens.
- `seo_post_extras`
  - YouTube tags or the Instagram location per queue row.

## 7. Settings and environment variables

Settings (Settings table, changed from the page):

| Key | Default | Meaning |
|---|---|---|
| `seo_enabled` | `true` | The whole agent. Off = nothing runs and nothing is added anywhere. |
| `seo_caption_words` | `true` | Search words offered to the caption writer. |
| `seo_youtube_tags` | `false` | Search tags on new YouTube uploads. |
| `seo_ig_location` | `false` | Sam's location on new Instagram posts. |
| `seo_monthly_ai_calls` | `8` | Claude calls a month for search work, from 0 to 100. |

Environment variables are optional, with defaults:
- `SEO_MENU_URL`: default `https://sams.ge/js/menu-data.js`.
- `SEO_SITE_URL`: default `https://sams.ge/`.

No new npm packages are needed.

## 8. Integration status

| Integration | Status |
|---|---|
| sams.ge live menu | Verified 13 Dec 2026 (HTTP 200, 152 dishes, 10 sections). |
| YouTube Analytics API (traffic sources, search terms) | **UNVERIFIED.** Uses the existing YouTube connection. The API may need enabling once in Google Cloud (the project that holds the YouTube connection). If it is refused, the page shows the reason and how to fix it. |
| TikTok `impression_sources` on the business video list | **UNVERIFIED.** The field name is not confirmed. If TikTok refuses it, the page shows TikTok's message and nothing else is affected. |
| Instagram `location_id` on Reels | **UNVERIFIED.** Off by default. If refused, posts go without it. |
| YouTube `snippet.tags` | Documented YouTube field. Off by default. If refused, the upload goes without the tags. |
| Meta profile fields (IG name/bio/website, Page about/website/location) | **UNVERIFIED.** Each field the app cannot read shows "(the app cannot read it)". |
| Search Console, GA4, Ahrefs/Semrush, CMS | Not connected (credentials or authorization needed). |

## 9. Known limitations

- Instagram and Facebook do not tell apps which views came from search.
- Search volumes are not shown, because no free source exists. Scores rest on
  measured results only, so early on most words read "not measured yet".
- A word's lift needs at least 3 posts that used it. It fills in over weeks.
- Matching is by words and stems, so a word written very differently is not
  recognised.
- Only new captions get search words. Existing and approved posts are untouched.

## 10. Testing results (13 Dec 2026, local)

- `npm test`: **83 of 83 pass**. That is 65 existing tests and 18 new ones.
- The new tests cover:
  - word matching (Georgian and Russian endings, Arabic, hashtags);
  - claim refusal in 4 languages;
  - scoring and word picking;
  - YouTube tag limits and review tips;
  - menu parsing without prices;
  - TikTok search share shapes;
  - the writer switch;
  - the extras only while switched on;
  - the weekly pass (menu-only dishes, claims refused, monthly cap);
  - YouTube search data (30-day data, claims muted);
  - profile checks and run throttling;
  - no runs and no Claude calls without the database;
  - the Instagram location fallback;
  - the YouTube tags fallback;
  - the Fleet light.
- The panel build (`vite build`) succeeds.

## 11. Next steps

1. Commit and push (done with this document).
2. The owner pastes the deploy command in an allowed window. Then check the
   Fleet `version` and that the tables exist.
3. Ten minutes after the restart, the first runs should show on the Search & SEO
   page:
   - starting words from the menu;
   - the YouTube Analytics answer (or the reason it was refused);
   - the TikTok answer;
   - the profile checks.
4. Change §8 statuses to verified or refused, based on what the live runs show.
5. The owner decides:
   - whether to turn on YouTube tags and the Instagram location;
   - whether to add true claims himself (e.g. "halal food tbilisi", if true).
6. Later, only if the owner wants it: caption-word A/B through reposts (§26),
   competitor research with an authorised data source (§5), and sams.ge articles
   (§11, a separate project).
