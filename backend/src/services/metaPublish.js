const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const db = require('../database/db');

// Shared Meta publishing helpers used by the publish queue finisher.
// All functions return { ok, ... } and never throw to the caller.

const GRAPH = 'https://graph.facebook.com/v26.0';
const MEDIA_DIR = path.join(__dirname, '..', '..', '..', 'media');

async function account(platform) {
  const rows = await db.query(
    'SELECT business_account_id, access_token FROM accounts WHERE platform = ? AND status = ? ORDER BY id DESC LIMIT 1',
    [platform, 'active']
  );
  return rows && rows.length ? rows[0] : null;
}

// ---------- Instagram Reels ----------

// options.ig_audio (optional, set in the approve sheet): an Instagram trending
// sound the owner approved (trendSounds.js). Instagram's Audio API attaches its
// licensed track at creation: audio_configuration {audio_id, audio_volume,
// video_volume} - video_volume is the edit's own track under it. If Instagram
// refuses the sound and the owner allowed it (fallback, the default), the Reel
// is created once more with the video's own sound and the row says so.
// Retrying container creation is safe: a container publishes nothing by itself.
async function igCreateContainer(videoUrl, caption, options) {
  const ig = await account('instagram');
  if (!ig) return { ok: false, error: 'Instagram not connected' };
  const audio = options && options.ig_audio && options.ig_audio.audio_id ? options.ig_audio : null;
  const vol = (v, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(100, Math.max(1, n)) : d; };
  // A repost's own cover (covers.js): the frame at cover_ms, in milliseconds.
  const coverMs = options && Number.isFinite(Number(options.cover_ms)) && Number(options.cover_ms) > 0 ? Math.round(Number(options.cover_ms)) : null;
  let withCover = coverMs !== null;
  // Sam's location (Search & SEO agent, seo.js): the Facebook Page's id, only
  // when the review card showed it. Refused, the post goes without it.
  const locationId = options && options.location && /^\d{5,30}$/.test(String(options.location.id)) ? String(options.location.id) : null;
  let withLocation = locationId !== null;
  const create = async (withAudio) => {
    try {
      const params = new URLSearchParams({
        media_type: 'REELS',
        video_url: videoUrl,
        caption: String(caption || '').slice(0, 2200),
        access_token: ig.access_token
      });
      if (withCover) params.set('thumb_offset', String(coverMs));
      if (withLocation) params.set('location_id', locationId);
      if (withAudio) {
        params.set('audio_configuration', JSON.stringify({
          audio_id: String(audio.audio_id),
          audio_volume: vol(audio.audio_volume, 100),
          video_volume: vol(audio.video_volume, 10)
        }));
      }
      const r = await fetch(GRAPH + '/' + ig.business_account_id + '/media', { method: 'POST', body: params });
      const j = await r.json();
      if (!j.id) {
        // Meta marks passing trouble itself (is_transient); a container
        // publishes nothing, so the publisher may try again (scheduler.js).
        return { ok: false, transient: !!(j.error && j.error.is_transient) || r.status >= 500, error: (j.error && j.error.message) || 'container creation failed' };
      }
      return { ok: true, creationId: j.id };
    } catch (err) {
      return { ok: false, transient: true, error: err.message };
    }
  };
  let first = await create(!!audio);
  let coverNote = null;
  if (!first.ok && !first.transient && withCover && /thumb/i.test(String(first.error))) {
    // Refused over the cover moment itself: the post goes with Instagram's own cover.
    withCover = false;
    coverNote = 'Instagram refused the chosen cover moment (' + String(first.error).slice(0, 120) + ') - posted with its own cover';
    first = await create(!!audio);
  }
  let locationNote = null;
  if (!first.ok && !first.transient && withLocation) {
    // Refused with the location tag: the post goes without it (a container
    // publishes nothing by itself, so asking again is safe).
    withLocation = false;
    const again = await create(!!audio);
    if (again.ok) locationNote = 'Instagram refused the location tag (' + String(first.error).slice(0, 120) + ') - posted without it';
    first = again;
  }
  const notes = [coverNote, locationNote].filter(Boolean).join('; ');
  if (first.ok && notes) first = { ...first, uploadWarning: notes };
  // A passing failure is tried again later WITH the owner's sound - never a
  // reason to post without it.
  if (first.ok || !audio || audio.fallback === false || first.transient) return first;
  const again = await create(false);
  if (!again.ok) return again;
  return {
    ...again,
    uploadWarning: 'Instagram refused the trending sound "' + String(audio.title || audio.audio_id).slice(0, 80) + '" (' +
      String(first.error).slice(0, 160) + ') - posted with the video\'s own sound'
  };
}

// Returns {ok, done, error?, mediaId?, permalink?, maybePublished?}
// maybePublished=true means the publish request itself was SENT but its
// outcome is unknown (connection died, unparseable response). The caller must
// NOT turn that into a retryable failure - retrying would double-publish.
async function igTryPublish(creationId) {
  const ig = await account('instagram');
  if (!ig) return { ok: false, error: 'Instagram not connected' };

  // Status poll: failures here are clean - nothing was published yet.
  let sj;
  try {
    const st = await fetch(GRAPH + '/' + creationId + '?fields=status_code,status&access_token=' + encodeURIComponent(ig.access_token));
    sj = await st.json();
  } catch (err) {
    return { ok: false, error: 'status poll failed: ' + err.message };
  }
  if (sj.error) return { ok: false, error: sj.error.message };
  if (sj.status_code === 'ERROR') return { ok: false, error: 'processing failed: ' + (sj.status || '') };
  if (sj.status_code === 'EXPIRED') return { ok: false, error: 'container expired before publish' };
  if (sj.status_code === 'PUBLISHED') {
    // Already live (an earlier publish call landed but its result was lost).
    return { ok: true, done: true, mediaId: null, permalink: null, alreadyPublished: true };
  }
  if (sj.status_code !== 'FINISHED') return { ok: true, done: false };

  // Publish: from here on, an ambiguous outcome must never become retryable.
  let j;
  try {
    const params = new URLSearchParams({ creation_id: creationId, access_token: ig.access_token });
    const r = await fetch(GRAPH + '/' + ig.business_account_id + '/media_publish', { method: 'POST', body: params });
    j = await r.json();
  } catch (err) {
    return { ok: false, maybePublished: true, error: 'publish outcome unknown: ' + err.message };
  }
  if (!j.id) {
    // A parsed Graph error means Meta rejected the publish - that IS retryable.
    if (j.error && j.error.message) return { ok: false, error: j.error.message };
    return { ok: false, maybePublished: true, error: 'publish returned an unrecognized response' };
  }

  let permalink = null;
  try {
    const p = await fetch(GRAPH + '/' + j.id + '?fields=permalink&access_token=' + encodeURIComponent(ig.access_token));
    permalink = (await p.json()).permalink || null;
  } catch { /* permalink is cosmetic */ }
  return { ok: true, done: true, mediaId: j.id, permalink };
}

// ---------- Facebook Page Reels (3-phase) ----------

// The bytes are pushed straight from our disk when the file is local:
// Facebook's file_url fetcher refused our host once ("Restricted by
// robots.txt", 2026-10-14), and pushing removes that dependency entirely.
// Nothing publishes until the separate finish call, so an upload failure here
// is cleanly retryable.
async function pageStartReel(videoUrl, filename) {
  const page = await account('facebook_page');
  if (!page) return { ok: false, error: 'Facebook Page not connected' };
  try {
    const start = await fetch(GRAPH + '/' + page.business_account_id + '/video_reels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ upload_phase: 'start', access_token: page.access_token })
    });
    const sj = await start.json();
    if (!sj.video_id) {
      return { ok: false, transient: !!(sj.error && sj.error.is_transient) || start.status >= 500, error: (sj.error && sj.error.message) || 'start phase failed' };
    }

    const localPath = filename ? path.join(MEDIA_DIR, path.basename(filename)) : null;
    let size = 0;
    if (localPath) {
      try { size = fs.statSync(localPath).size; } catch { size = 0; }
    }
    // rupload wants the size up front: "either both Content-Length and
    // X-Entity-Length, or Transfer-Encoding alone" (2026-11-07: a streamed
    // body without Content-Length went out chunked next to file_size and was
    // refused). An explicit Content-Length makes fetch stream the file with
    // that length instead of chunking it.
    const up = size > 0
      ? await fetch('https://rupload.facebook.com/video-upload/v26.0/' + sj.video_id, {
        method: 'POST',
        headers: {
          Authorization: 'OAuth ' + page.access_token,
          offset: '0',
          file_size: String(size),
          'Content-Length': String(size),
          'X-Entity-Length': String(size),
          'Content-Type': 'application/octet-stream'
        },
        body: Readable.toWeb(fs.createReadStream(localPath)),
        duplex: 'half',
        signal: AbortSignal.timeout(5 * 60 * 1000)
      })
      : await fetch('https://rupload.facebook.com/video-upload/v26.0/' + sj.video_id, {
        method: 'POST',
        headers: { Authorization: 'OAuth ' + page.access_token, file_url: videoUrl }
      });
    const uj = await up.json();
    if (!uj.success) return { ok: false, transient: up.status >= 500, error: (uj.debug_info && uj.debug_info.message) || 'upload phase failed' };

    return { ok: true, creationId: sj.video_id };
  } catch (err) {
    // A network failure before the finish call: the reel was never published,
    // the publisher may start over shortly (scheduler.js).
    return { ok: false, transient: true, error: err.message };
  }
}

async function pageTryPublish(videoId, caption) {
  const page = await account('facebook_page');
  if (!page) return { ok: false, error: 'Facebook Page not connected' };

  // Status poll: failures here are clean - nothing was published yet.
  let sj;
  try {
    const st = await fetch(GRAPH + '/' + videoId + '?fields=status&access_token=' + encodeURIComponent(page.access_token));
    sj = await st.json();
  } catch (err) {
    return { ok: false, error: 'status poll failed: ' + err.message };
  }
  if (sj.error) return { ok: false, error: sj.error.message };
  const phase = sj.status && sj.status.uploading_phase && sj.status.uploading_phase.status;
  if (phase !== 'complete') return { ok: true, done: false }; // unreadable status = keep waiting, never publish blind

  // Finish (= publish): an ambiguous outcome must never become retryable.
  let fj;
  try {
    const fin = await fetch(GRAPH + '/' + page.business_account_id + '/video_reels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        upload_phase: 'finish',
        video_id: videoId,
        video_state: 'PUBLISHED',
        description: String(caption || '').slice(0, 5000),
        access_token: page.access_token
      })
    });
    fj = await fin.json();
  } catch (err) {
    return { ok: false, maybePublished: true, error: 'publish outcome unknown: ' + err.message };
  }
  if (fj.error) return { ok: false, error: fj.error.message };
  if (fj.success !== true) {
    // No error AND no success: unrecognizable finish response - the reel may
    // or may not have been published. Never record a success we cannot see.
    return { ok: false, maybePublished: true, error: 'finish returned an unrecognized response' };
  }
  return { ok: true, done: true, mediaId: videoId, permalink: 'https://www.facebook.com/reel/' + videoId };
}

// A repost's cover picture (covers.js) on a published Facebook reel: the Page
// video's custom thumbnail. Best effort - the reel is out either way.
async function pageSetThumbnail(videoId, imagePath) {
  const page = await account('facebook_page');
  if (!page) return { ok: false, error: 'Facebook Page not connected' };
  try {
    const form = new FormData();
    form.append('access_token', page.access_token);
    form.append('is_preferred', 'true');
    form.append('source', await fs.openAsBlob(imagePath, { type: 'image/jpeg' }), 'cover.jpg');
    const r = await fetch(GRAPH + '/' + encodeURIComponent(String(videoId)) + '/thumbnails', {
      method: 'POST', body: form, signal: AbortSignal.timeout(60 * 1000)
    });
    const j = await r.json().catch(() => ({}));
    if (j.error) return { ok: false, error: j.error.message || 'refused' };
    return j.success === true || j.id ? { ok: true } : { ok: false, error: 'HTTP ' + r.status + ' with no answer' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = { account, igCreateContainer, igTryPublish, pageStartReel, pageTryPublish, pageSetThumbnail };
