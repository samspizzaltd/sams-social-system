import React, { useState, useEffect, useCallback, useRef } from 'react';
import api from '../api';
import { ErrorBox, Loading, ConfirmButton, PLATFORM_NAME, fmtSlot, SoundPick, soundLength } from './core';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000';
// MySQL dateStrings ("YYYY-MM-DD HH:MM:SS") are not parseable on every
// browser (iOS Safari) - normalize to ISO before Date().
const fmtDate = (d) => {
  if (!d) return '—';
  const t = new Date(String(d).replace(' ', 'T'));
  return Number.isNaN(t.getTime()) ? String(d) : t.toLocaleString();
};

// Views over the queue; "Needs you" is what waits for the owner.
const QUEUE_VIEWS = [
  { id: 'needs', label: 'Needs you', test: (q) => ['pending_review', 'failed', 'unknown', 'in_drafts'].includes(q.status) },
  { id: 'scheduled', label: 'Scheduled & publishing', test: (q) => ['approved_publishing', 'publishing'].includes(q.status) },
  { id: 'published', label: 'Published', test: (q) => q.status === 'published' },
  { id: 'dropped', label: 'Dropped', test: (q) => q.status === 'dropped' },
  { id: 'all', label: 'All', test: () => true }
];
const COMMIT_ON_UPLOAD = ['tiktok', 'youtube'];

// Harvested TikTok videos are fetched by the video worker on the owner's PC
// (2026-12-09) - m.fetch is where that stands.
const fetching = (m) => !!(m.fetch && (m.fetch.status === 'queued' || m.fetch.status === 'rendering'));
function manualSummary(list) {
  const busy = list.filter(fetching).length;
  const rest = list.length - busy;
  return [busy ? busy + ' TikTok being fetched by your PC' : '', rest ? rest + ' to save from TikTok/YouTube' : '']
    .filter(Boolean).join(' · ');
}

const parseJson = (t) => { try { return JSON.parse(t || 'null'); } catch { return null; } };

// What the autopilot did to this video, and the remake buttons.
const sec = (n) => (Math.round(Number(n) * 10) / 10) + ' s';

// The writer's edit plan, in plain words.
function planText(plan) {
  if (!plan) return null;
  const parts = (plan.segments || []).map((s) => sec(s.from) + '-' + sec(s.to)).join(' + ');
  return (plan.cut ? 'keeps ' + parts : 'whole video') +
    ' · hook ' + sec(plan.hook_start) + '-' + sec(plan.hook_end) +
    ' · payoff + end line from ' + sec(plan.end_start) +
    (plan.hold > 0 ? ' · closing shot held ' + sec(plan.hold) : '') +
    ' · ' + sec(plan.duration) + ' in total';
}

function MagicNote({ prep, busy, onRemake, onUsePair, onMove, onPostAs, sounds, onMakeWith }) {
  const copy = parseJson(prep.copy_json) || {};
  const options = Array.isArray(copy.hook_options) ? copy.hook_options : [];
  const chosen = Number(copy.chosen_pair || 0);
  const sound = copy.chosen_sound
    ? 'your sound "' + (copy.chosen_sound.title || prep.sound_title || 'sound #' + copy.chosen_sound.id) + '" (its own sound muted)'
    : prep.sound_choice === 'rotated'
      ? 'circulated sound "' + (prep.sound_title || 'sound #' + prep.sound_media_id) + '"'
      : 'its own sound';
  return (
    <div className="cp-magic-note">
      {copy.what_it_shows && <div><strong>What it shows:</strong> {copy.what_it_shows}</div>}
      <div>
        <strong>Edit:</strong>{' '}
        {copy.hook ? 'hook "' + copy.hook + '" · ' : ''}
        {copy.end_line ? 'end line "' + copy.end_line + '" · ' : ''}
        Sam's logo · 🎵 {sound}
        {prep.writer === 'template' ? ' · captions are TEMPLATES (Claude was offline) - edit them before approving' : ''}
      </div>
      {copy.ig_audio && (
        <div>
          <strong>Instagram:</strong> {copy.daypart === 'morning' ? 'Fairouz song' : 'trending sound'} "{copy.ig_audio.title || copy.ig_audio.audio_id}"
          {copy.ig_audio.artist ? ' - ' + copy.ig_audio.artist : ''} (Instagram adds it when it posts)
        </div>
      )}
      {copy.youtube_cut && (prep.yt_render_job_id || prep.yt_output_media_id) && (
        <div>
          <strong>YouTube:</strong> its own {sec(copy.youtube_cut.duration)} cut{copy.youtube_cut.best_first ? ' that opens on the best shot' : ''}, with a
          question and a call to subscribe and share - {prep.yt_output_media_id ? 'in its own card' : 'being made on your PC…'}
        </div>
      )}
      {prep.status === 'staged' && onMove && (copy.daypart === 'morning' || copy.daypart === 'evening') && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 2 }}>
          <span><strong>Posts in:</strong> {copy.daypart === 'morning' ? 'the morning window' : 'the afternoon/evening windows'}</span>
          <ConfirmButton className="cp-btn small ghost" disabled={!!busy}
            label={copy.daypart === 'morning' ? 'Move to afternoon/evening' : 'Move to the morning window'}
            confirmLabel={copy.own_sound ? 'Move it?' : copy.daypart === 'morning' ? 'Move it? Instagram gets a trending sound' : 'Move it? Instagram gets a Fairouz song'}
            onConfirm={() => onMove(prep.media_id, copy.daypart === 'morning' ? 'evening' : 'morning')} />
        </div>
      )}
      {copy.sound_reason && <div><strong>{copy.own_sound ? 'Sound:' : copy.montage ? 'Why these clips and this music:' : 'Why these sounds:'}</strong> {copy.sound_reason}</div>}
      {copy.montage && (
        <div>
          <strong>🎬 Montage of {(copy.montage.clips || []).length} clips:</strong>{' '}
          {(copy.montage.clips || []).map((c, i) => (i ? ' → ' : '') + (c.title || 'clip #' + c.id) + ' (' + sec(c.from) + '-' + sec(c.to) + ')').join('')}
          <div className="cp-muted">
            {copy.montage.music
              ? 'Cut to "' + copy.montage.music.title + '"' + (copy.montage.beat ? ' on the beat (a cut every ' + sec(copy.montage.beat) + ' or a multiple of it)' : '')
              : 'The clips keep their own sound (no music in the library was long enough)'}
            {copy.edit_plan ? ' · ' + sec(copy.edit_plan.duration) + ' in total' : ''}
          </div>
          {copy.edit_plan && copy.edit_plan.note ? <div className="cp-muted">{copy.edit_plan.note}</div> : null}
        </div>
      )}
      {copy.edit_plan && !copy.montage && (
        <div>
          <strong>Edit plan:</strong> {planText(copy.edit_plan)}
          {copy.edit_plan.note ? <div className="cp-muted">{copy.edit_plan.note}</div> : null}
        </div>
      )}
      {options.length > 1 && (
        <div style={{ marginTop: 4 }}>
          <strong>Hook options:</strong>
          {options.map((o, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 2 }}>
              <span>{i + 1}. "{o.hook}" → "{o.end_line}"</span>
              {i === chosen ? (
                <span className="cp-pill ok">in the video</span>
              ) : prep.status === 'staged' && onUsePair ? (
                <ConfirmButton className="cp-btn small ghost" disabled={!!busy}
                  label="Use this one" confirmLabel="Re-edit with it?" onConfirm={() => onUsePair(prep.media_id, i)} />
              ) : null}
            </div>
          ))}
        </div>
      )}
      {prep.sound_choice === 'rotated' && prep.sound_url && (
        <audio controls preload="none" src={API_BASE + prep.sound_url} style={{ height: 30, marginTop: 6, maxWidth: '100%' }} />
      )}
      {prep.status === 'staged' && copy.montage && (
        <div className="cp-content-actions" style={{ marginTop: 6 }}>
          <ConfirmButton className="cp-btn small ghost" disabled={!!busy}
            label="Make another montage" confirmLabel="Drop this one and make a new one from the clips?"
            onConfirm={() => onRemake(prep.media_id, 'rotate')} />
        </div>
      )}
      {prep.status === 'staged' && copy.montage && onPostAs && (copy.montage.clips || []).length > 0 && (
        // the owner's button per video (13 Dec 2026): a clip can leave the montage and go out on its own
        <div style={{ marginTop: 4 }}>
          <span className="cp-muted">Post one of these videos on its own instead, as you made it (still with Sam's logo, hook and end line) - this montage is taken apart and the other clips go into the next one:</span>
          <div className="cp-content-actions" style={{ flexWrap: 'wrap', marginTop: 2 }}>
            {[...new Map(copy.montage.clips.map((c) => [c.id, c])).values()].map((c) => (
              <ConfirmButton key={c.id} className="cp-btn small ghost" disabled={!!busy}
                label={'Keep #' + c.id + ' as it is'} confirmLabel="Take this montage apart?"
                onConfirm={() => onPostAs(c.id, 'as_is')} />
            ))}
          </div>
        </div>
      )}
      {prep.status === 'staged' && !copy.montage && (
        <div className="cp-content-actions" style={{ marginTop: 6 }}>
          <ConfirmButton className="cp-btn small ghost" disabled={!!busy}
            label={prep.sound_choice === 'rotated' ? 'Remake with its own sound' : 'Remake with a circulated sound'}
            confirmLabel="Replace the posts below?"
            onConfirm={() => onRemake(prep.media_id, prep.sound_choice === 'rotated' ? 'own' : 'rotate')} />
          {prep.sound_choice === 'rotated' && (
            <ConfirmButton className="cp-btn small ghost" disabled={!!busy}
              label="Remake with the next sound" confirmLabel="Replace the posts below?"
              onConfirm={() => onRemake(prep.media_id, 'rotate')} />
          )}
          {onPostAs && !(copy.full_length && copy.own_sound) && (
            <ConfirmButton className="cp-btn small ghost" disabled={!!busy}
              label="Make it again as it is" confirmLabel="Whole, its own sound - replace the posts below?"
              onConfirm={() => onPostAs(prep.media_id, 'as_is')} />
          )}
          {onPostAs && (
            <ConfirmButton className="cp-btn small ghost" disabled={!!busy}
              label="🎬 Put it into a montage instead" confirmLabel="Withdraw the posts below and use it in a montage?"
              onConfirm={() => onPostAs(prep.media_id, 'montage')} />
          )}
        </div>
      )}
      {prep.status === 'staged' && onMakeWith && (sounds || []).length > 0 && (
        // the owner's own sound (14 Dec 2026), the video's sound muted under it
        <div style={{ marginTop: 6 }}>
          <span className="cp-muted">{copy.montage ? 'Or cut it to one of your own sounds:' : 'Or make it with one of your own sounds (its own sound is muted):'}</span>
          <SoundPick sounds={sounds} busy={busy} label={copy.montage ? 'Use this music' : 'Remake with this sound'}
            confirmLabel="Replace the posts below?" onUse={(sid) => onMakeWith(prep.media_id, sid)} />
        </div>
      )}
      {prep.status !== 'staged' && <div className="cp-muted">A new version is being made ({prep.status})…</div>}
    </div>
  );
}

// YouTube's own shorter cut (backend youtubeCut.js, owner 2026-11-18): best
// shot first, a question to answer in the comments, a call to subscribe and
// share. Instagram, Facebook and TikTok get the full edit.
function YouTubeCutNote({ prep }) {
  const c = (parseJson(prep.copy_json) || {}).youtube_cut || {};
  return (
    <div className="cp-magic-note">
      <div>
        <strong>YouTube's own cut:</strong> {c.duration ? sec(c.duration) + ', ' : ''}
        {c.best_first ? 'opens on its best shot' : 'the start of the edit'} - Instagram, Facebook and TikTok get the full edit.
      </div>
      {c.question && <div><strong>On screen:</strong> "{c.question}" at the start → "{c.end_line}" at the end</div>}
    </div>
  );
}

// A repost (backend reposts.js, owner 2026-12-09): with no new videos in the
// Library, a past post that did well comes back - every platform keeps the
// caption it had. Shows how each earlier post did.
const big = (n) => Number(n).toLocaleString('en-US');
function RepostNote({ rows }) {
  const seen = new Set();
  const before = [];
  for (const q of rows) {
    const o = q.repost;
    if (!o || !o.id || seen.has(o.id)) continue;
    seen.add(o.id);
    const nums = [['views', 'views'], ['likes', 'likes'], ['comments', 'comments'], ['shares', 'shares'], ['saves', 'saves']]
      .filter(([k]) => o[k] !== null && o[k] !== undefined && Number(o[k]) > 0)
      .map(([k, label]) => big(o[k]) + ' ' + label);
    before.push({ id: o.id, text: (PLATFORM_NAME[o.platform] || o.platform || 'post') + (o.published_at ? ' ' + fmtDate(o.published_at) : '') +
      ': ' + (nums.length ? nums.join(' · ') : 'no numbers yet'), link: o.permalink });
  }
  return (
    <div className="cp-magic-note">
      <div>
        <strong>🔁 Repost:</strong> the Library has no new videos, so this past post that did well comes back.
        Each platform keeps the caption it had - edit it below if you like. Nothing goes out without your OK.
      </div>
      {before.length > 0 && (
        <div style={{ marginTop: 4 }}>
          <strong>Before:</strong>{' '}
          {before.map((b, i) => (
            <span key={b.id}>{i ? ' | ' : ''}{b.link ? <a href={b.link} target="_blank" rel="noopener noreferrer">{b.text}</a> : b.text}</span>
          ))}
        </div>
      )}
      <CoverNote rows={rows} />
      <div className="cp-muted" style={{ marginTop: 4 }}>New videos you upload to the Media Library always come first.</div>
    </div>
  );
}

// A repost's own cover (backend services/covers.js): a moment of the video
// the earlier posts did not show, so the profile page does not show the same
// picture twice. Instagram and TikTok take the moment, Facebook and YouTube
// the picture the PC cut out of the video.
function CoverNote({ rows }) {
  const withCover = rows.filter((q) => q.cover && q.cover.cover_ms !== null && q.cover.cover_ms !== undefined);
  if (!withCover.length) return null;
  const c = withCover[0].cover;
  const results = withCover.filter((q) => q.cover.result && (q.platform === 'facebook_page' || q.platform === 'youtube'))
    .map((q) => (PLATFORM_NAME[q.platform] || q.platform) + ': ' + q.cover.result);
  return (
    <div style={{ marginTop: 6, display: 'flex', gap: 8, alignItems: 'flex-start' }}>
      {c.image_url && <img src={API_BASE + c.image_url} alt="cover" style={{ height: 96, borderRadius: 6, border: '1px solid var(--cp-border, #ddd)' }} />}
      <div>
        <strong>🖼 New cover:</strong> the frame at {c.at} of the video - not the first frame the earlier post showed,
        so the profile page does not show the same picture twice.
        {!c.image_url && <span className="cp-muted"> (the PC is cutting the picture out of the video)</span>}
        {results.length > 0 && <div className="cp-muted">{results.join(' | ')}</div>}
      </div>
    </div>
  );
}

// Search & SEO agent (backend services/seo.js): the search words a caption
// has, what would help people searching find it, and the search extras that
// go out with the post (YouTube tags, Sam's Instagram location) - shown here
// before the owner approves.
function SeoLine({ q }) {
  const s = q.seo;
  const ex = q.seo_extras;
  if (!s && !ex) return null;
  const found = (s && s.found) || [];
  const tips = (s && s.tips) || [];
  return (
    <div className="cp-muted" style={{ margin: '4px 0' }}>
      {(found.length > 0 || tips.length > 0) && (
        <div>
          🔎 {found.length > 0 ? 'Search words: ' + found.map((w) => '"' + w + '"').join(', ') : ''}
          {found.length > 0 && tips.length > 0 ? ' · ' : ''}{tips.join(' · ')}
        </div>
      )}
      {ex && ex.tags && ex.tags.length > 0 && <div>🏷 YouTube search tags: {ex.tags.join(', ')}</div>}
      {ex && ex.location && <div>📍 Instagram location tag: {ex.location}</div>}
    </div>
  );
}

// Where a card's video preview starts: a repost at its cover moment.
function coverStart(rows) {
  const q = rows.find((r) => r.cover && Number(r.cover.cover_ms) > 0);
  return q ? '#t=' + (Number(q.cover.cover_ms) / 1000).toFixed(1) : '';
}

// The Instagram trending sound of one Instagram post (Content Studio →
// Trending Sounds). Instagram adds the licensed track when it publishes the
// Reel; the edit's own sound plays under it at the level picked here.
function IgSoundPicker({ value, trends, onChange, disabled }) {
  const list = trends.slice();
  if (value && !list.some((t) => String(t.audio_id) === String(value.audio_id))) {
    list.unshift({ audio_id: value.audio_id, title: value.title, artist: value.artist, missing: true });
  }
  const cur = value ? list.find((t) => String(t.audio_id) === String(value.audio_id)) : null;
  return (
    <div className="cp-magic-note" style={{ marginTop: 6 }}>
      <div className="cp-form">
        <label className="cp-form-wide">🎵 Instagram trending sound
          <select value={value ? String(value.audio_id) : ''} disabled={disabled}
            onChange={(e) => {
              const t = list.find((x) => String(x.audio_id) === e.target.value);
              onChange(t ? {
                audio_id: t.audio_id, title: t.title, artist: t.artist,
                audio_volume: 100, video_volume: value ? value.video_volume : 10
              } : null);
            }}>
            <option value="">None - the video's own sound</option>
            {list.map((t) => (
              <option key={t.audio_id} value={String(t.audio_id)}>
                {(t.title || 'untitled') + (t.artist ? ' - ' + t.artist : '') + (t.missing ? ' (no longer approved)' : '')}
              </option>
            ))}
          </select>
        </label>
        {value && (
          <label>The video's own sound under it
            <select value={String(value.video_volume || 10)} disabled={disabled}
              onChange={(e) => onChange({ ...value, video_volume: Number(e.target.value) })}>
              {[1, 10, 25, 35, 50, 75, 100].map((v) => <option key={v} value={v}>{v === 1 ? 'off' : v + '%'}</option>)}
            </select>
          </label>
        )}
      </div>
      {value && cur && cur.preview_url && (
        <audio controls preload="none" src={cur.preview_url} style={{ height: 30, marginTop: 6, maxWidth: '100%' }} />
      )}
      {value && (
        <div className="cp-muted" style={{ marginTop: 4 }}>
          Instagram adds this licensed track when it publishes the Reel (Instagram only). If Instagram refuses it, the Reel goes out with the video's own sound.
          {cur && cur.missing ? ' This sound is no longer approved - pick another one or none, or approving will fail.' : ''}
        </div>
      )}
    </div>
  );
}

const STATUS_PILL = {
  pending_review: 'warn',
  approved_publishing: 'warn',
  publishing: 'warn',
  published: 'ok',
  in_drafts: 'warn',
  failed: 'err',
  unknown: 'err',
  dropped: 'err'
};

// YouTube: "public" when the channel may post publicly, else nothing preset.
const publicIfAllowed = (options) => (Array.isArray(options) && options.includes('public') ? 'public' : '');

export function PublishQueue() {
  const [queue, setQueue] = useState(null);
  const [media, setMedia] = useState([]);
  const [sounds, setSounds] = useState([]); // the owner's Sound Library (the Stage form + review cards)
  const [content, setContent] = useState([]);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(0);
  const [form, setForm] = useState({ media_id: '', sound_id: '', caption: '', instagram: true, facebook_page: false, tiktok: false, youtube: false });
  // TikTok approve sheet: TikTok's rules require showing the creator info and
  // letting the owner pick privacy + interaction settings per post. Through the
  // business interface every post is public, so "Everyone (public)" is preset.
  const [tkSheet, setTkSheet] = useState(null);
  // YouTube approve sheet: a title (YouTube requires one) and who can watch.
  const [ytSheet, setYtSheet] = useState(null);
  const pollRef = useRef(null);
  const aliveRef = useRef(true);
  const [systemOn, setSystemOn] = useState(null);
  const [preps, setPreps] = useState({}); // source library video id -> autopilot preparation
  const [editing, setEditing] = useState(null); // {id, caption}
  const [view, setView] = useState('needs');
  // "Approve all" sheet for one video: every post of it that waits for review.
  const [groupSheet, setGroupSheet] = useState(null);
  // How each platform's posts go out: direct | drafts (TikTok) | wait
  const [routes, setRoutes] = useState({});
  const tiktokDrafts = routes.tiktok === 'drafts';
  // Approved Instagram trending sounds, and the owner's change per Instagram
  // post (row id -> sound | 'none'); no entry = what the autopilot picked.
  const [igTrends, setIgTrends] = useState([]);
  const [igPick, setIgPick] = useState({});
  const igAudioFor = (q) => {
    const pick = igPick[q.id];
    if (pick === 'none') return null;
    const staged = (parseJson(q.post_options) || {}).ig_audio || null;
    const a = pick || staged;
    if (!a || !a.audio_id) return null;
    return {
      audio_id: a.audio_id, title: a.title, artist: a.artist,
      audio_volume: a.audio_volume || 100, video_volume: a.video_volume || 10, fallback: a.fallback !== false
    };
  };

  const load = useCallback(() => {
    api.get('/api/publish-queue')
      .then((r) => {
        if (!aliveRef.current) return; // response landed after unmount
        setError(null); // a stale failure banner must clear once polling recovers
        setQueue(r.data.queue);
        setRoutes(r.data.routes || {});
        // Keep polling while anything is mid-publish (slower while rows only
        // wait for a later posting slot).
        const soon = Date.now() + 60000;
        const fast = r.data.queue.some((q) => q.status === 'publishing' ||
          (q.status === 'approved_publishing' && (!q.scheduled_at || Number(q.scheduled_at) <= soon || q.creation_id)));
        const slow = r.data.queue.some((q) => q.status === 'approved_publishing');
        clearTimeout(pollRef.current);
        if (fast) pollRef.current = setTimeout(load, 15000);
        else if (slow) pollRef.current = setTimeout(load, 60000);
      })
      .catch((e) => {
        if (!aliveRef.current) return;
        setError(e.response?.data?.error || e.message);
        // One failed poll must not end polling - a row may still be mid-publish.
        clearTimeout(pollRef.current);
        pollRef.current = setTimeout(load, 30000);
      });
    api.get('/api/media').then((r) => {
      if (!aliveRef.current) return;
      setMedia(r.data.media.filter((m) => m.url_path && (m.kind === 'rendered' || m.kind === 'video')));
      setSounds(r.data.media.filter((m) => m.url_path && m.kind === 'sound'));
    }).catch(() => {});
    api.get('/api/content?status=approved').then((r) => { if (aliveRef.current) setContent(r.data.content); }).catch(() => {});
    api.get('/api/trend-sounds?status=approved').then((r) => { if (aliveRef.current) setIgTrends(r.data.sounds || []); }).catch(() => {});
    api.get('/api/autopilot').then((r) => { if (aliveRef.current) setSystemOn(!!r.data.enabled); }).catch(() => {});
    api.get('/api/prep').then((r) => {
      if (!aliveRef.current) return;
      const map = {};
      for (const p of r.data.preps || []) map[p.media_id] = p;
      setPreps(map);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    load();
    return () => {
      aliveRef.current = false;
      clearTimeout(pollRef.current);
    };
  }, [load]);

  const CAPTION_LIMIT = { instagram: 2200, facebook_page: 5000, tiktok: 2200, youtube: 5000 };

  const [staging, setStaging] = useState(false);
  const stage = async (e) => {
    e.preventDefault();
    if (staging) return; // double-click must not stage duplicate rows
    setError(null); setNotice(null);
    const platforms = [form.instagram && 'instagram', form.facebook_page && 'facebook_page', form.tiktok && 'tiktok', form.youtube && 'youtube'].filter(Boolean);
    if (!platforms.length) { setError('Pick at least one platform'); return; }
    // Validate the caption against every selected platform BEFORE posting, so
    // a partial batch never starts with a request that is guaranteed to fail.
    const tooLong = platforms.find((p) => form.caption.length > CAPTION_LIMIT[p]);
    if (tooLong) {
      setError('Caption is ' + form.caption.length + ' characters - too long for ' + tooLong + ' (max ' + CAPTION_LIMIT[tooLong] + '). Shorten it or untick that platform.');
      return;
    }
    // With one of his sounds, or a Library upload (owner, 14 Dec 2026: every
    // video is branded): the video is made first - the whole video, his sound
    // under it (its own sound muted) or its own, Sam's logo, hook and end
    // line - and comes back here with his caption on the platforms he ticked.
    const chosenVideo = media.find((m) => String(m.id) === String(form.media_id));
    if (form.sound_id || (chosenVideo && chosenVideo.kind === 'video')) {
      setStaging(true);
      try {
        const r = await api.post(`/api/prep/${form.media_id}/make`, {
          sound_id: form.sound_id ? Number(form.sound_id) : null, caption: form.caption, platforms
        });
        setNotice((r.data && r.data.done) || 'It is being made - it appears in the review queue when ready.');
        setForm((f) => ({ ...f, media_id: '', sound_id: '', caption: '', instagram: true, facebook_page: false, tiktok: false, youtube: false }));
      } catch (err) {
        setError(err.response?.data?.error || err.message);
      }
      setStaging(false);
      load();
      return;
    }
    setStaging(true);
    const staged = [];
    let failedPlatform = null;
    let failure = null;
    for (const platform of platforms) {
      try {
        await api.post('/api/publish-queue', {
          platform,
          media_id: Number(form.media_id),
          caption: form.caption
        });
        staged.push(platform);
        setForm((f) => ({ ...f, [platform]: false })); // a resubmit retries only what failed
      } catch (err) {
        failedPlatform = platform;
        failure = err.response?.data?.error || err.message;
        break;
      }
    }
    if (failure) {
      setError((staged.length ? 'Staged for ' + staged.join(' + ') + ', but ' : '') +
        failedPlatform + ' failed: ' + failure +
        (staged.length ? ' - press Stage again to retry only the failed platform.' : ''));
    } else {
      setNotice('Staged for review. Nothing publishes until you approve it below.');
      setForm((f) => ({ ...f, caption: '', instagram: true }));
    }
    setStaging(false);
    load();
  };

  const act = async (id, action, body) => {
    setBusy(id); setError(null); setNotice(null);
    try {
      const r = await api.post(`/api/publish-queue/${id}/${action}`, body || {});
      if (r.data && r.data.note) setNotice('#' + id + ': ' + r.data.note);
      setTkSheet(null);
      setYtSheet(null);
      load();
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(0);
    }
  };

  // Open the TikTok options sheet for a row (fetches creator info first).
  const openTkSheet = async (row) => {
    const id = row.id;
    setError(null);
    setGroupSheet(null);
    setTkSheet({ id, loading: true, privacy_level: '', disable_comment: false, disable_duet: false, disable_stitch: false, brand_organic: true, when: row.prep_media_id || row.repost_of ? 'slot' : 'now' });
    try {
      const r = await api.get('/api/tiktok/creator-info');
      // Business interface: TikTok posts are always public, so "Everyone" is the only choice - preselect it.
      const biz = !!(r.data.creator && r.data.creator.business);
      setTkSheet((s) => (s && s.id === id ? { ...s, loading: false, creator: r.data.creator, privacy_level: biz ? 'PUBLIC_TO_EVERYONE' : s.privacy_level } : s));
    } catch (err) {
      setTkSheet((s) => (s && s.id === id ? { ...s, loading: false, error: err.response?.data?.error || err.message } : s));
    }
  };

  // Open the YouTube options sheet (fetches the connected channel first, so
  // the owner sees exactly which channel the video goes to).
  const openYtSheet = async (row) => {
    setError(null);
    setGroupSheet(null);
    const firstLine = Array.from(String(row.caption || '').split('\n')[0].replace(/[<>]/g, '').trim()).slice(0, 100).join('');
    // Autopilot rows carry the title Claude wrote for them.
    const preset = parseJson(row.post_options);
    const title = preset && preset.title ? String(preset.title) : firstLine;
    setYtSheet({ id: row.id, loading: true, title, privacy_status: '', when: row.prep_media_id || row.repost_of ? 'slot' : 'now' });
    try {
      const r = await api.get('/api/youtube/channel-info');
      // Owner 2026-11-16: approve with one tap - Public is preselected when the
      // channel may post publicly; he changes it himself when a post needs it.
      setYtSheet((s) => (s && s.id === row.id ? { ...s, loading: false, channel: r.data.channel, audited: r.data.audited, options: r.data.privacy_options, privacy_status: s.privacy_status || publicIfAllowed(r.data.privacy_options) } : s));
    } catch (err) {
      setYtSheet((s) => (s && s.id === row.id ? { ...s, loading: false, error: err.response?.data?.error || err.message } : s));
    }
  };

  // One decision per video: watch it once, read the captions, approve them all.
  // TikTok and YouTube still get their explicit choices (who can watch).
  const openGroupSheet = async (g) => {
    const pending = g.rows.filter((q) => q.status === 'pending_review');
    const yt = pending.find((q) => q.platform === 'youtube');
    const preset = yt ? parseJson(yt.post_options) : null;
    // Drafts route: who can watch etc. is chosen in the TikTok app itself.
    const wantTk = pending.some((q) => q.platform === 'tiktok') && !tiktokDrafts;
    setError(null);
    setTkSheet(null);
    setYtSheet(null);
    setGroupSheet({
      media_id: g.media_id,
      ids: pending.map((q) => q.id),
      // autopilot posts (also YouTube's own cut, whose card has no g.prep) go
      // out at their posting slot
      when: g.prep || g.ytPrep || pending.some((q) => q.prep_media_id || q.repost_of) ? 'slot' : 'now',
      tk: wantTk ? { loading: true, privacy_level: '', disable_comment: false, disable_duet: false, disable_stitch: false, brand_organic: true } : null,
      yt: yt ? {
        loading: true,
        privacy_status: '',
        title: preset && preset.title ? String(preset.title)
          : Array.from(String(yt.caption || '').split('\n')[0].replace(/[<>]/g, '').trim()).slice(0, 100).join('')
      } : null
    });
    const patch = (key, fields) => setGroupSheet((gs) => (gs && gs.media_id === g.media_id && gs[key]
      ? { ...gs, [key]: { ...gs[key], ...fields } } : gs));
    if (wantTk) {
      api.get('/api/tiktok/creator-info')
        .then((r) => patch('tk', { loading: false, creator: r.data.creator, ...(r.data.creator && r.data.creator.business ? { privacy_level: 'PUBLIC_TO_EVERYONE' } : {}) }))
        .catch((err) => patch('tk', { loading: false, error: err.response?.data?.error || err.message }));
    }
    if (yt) {
      api.get('/api/youtube/channel-info')
        .then((r) => patch('yt', { loading: false, channel: r.data.channel, audited: r.data.audited, options: r.data.privacy_options, privacy_status: publicIfAllowed(r.data.privacy_options) }))
        .catch((err) => patch('yt', { loading: false, error: err.response?.data?.error || err.message }));
    }
  };

  const approveGroup = async () => {
    const gs = groupSheet;
    if (!gs) return;
    setBusy(-1); setError(null); setNotice(null);
    const rows = (queue || []).filter((q) => gs.ids.includes(q.id) && q.status === 'pending_review');
    const done = [];
    const failed = [];
    for (const q of rows) {
      const body = { when: gs.when };
      if (q.platform === 'tiktok' && gs.tk) {
        Object.assign(body, {
          privacy_level: gs.tk.privacy_level,
          disable_comment: gs.tk.disable_comment,
          disable_duet: gs.tk.disable_duet,
          disable_stitch: gs.tk.disable_stitch,
          brand_organic: gs.tk.brand_organic !== false
        });
      }
      if (q.platform === 'youtube') Object.assign(body, { title: gs.yt.title, privacy_status: gs.yt.privacy_status });
      if (q.platform === 'instagram') body.ig_audio = igAudioFor(q);
      try {
        await api.post(`/api/publish-queue/${q.id}/approve`, body);
        done.push(PLATFORM_NAME[q.platform] || q.platform);
      } catch (err) {
        failed.push((PLATFORM_NAME[q.platform] || q.platform) + ': ' + (err.response?.data?.error || err.message));
      }
    }
    setGroupSheet(null);
    setBusy(0);
    if (failed.length) {
      setError('Approved: ' + (done.join(', ') || 'nothing') + '. Not approved - ' + failed.join(' | '));
    } else {
      setNotice('Approved ' + done.join(', ') +
        (gs.when === 'slot' ? ' - each goes out in its next posting slot.' : ' - publishing right away.') +
        (systemOn === false ? ' The system is OFF, so they wait until you switch it ON on the Dashboard.' : ''));
    }
    load();
  };

  // TikTok drafts carry no caption - the owner pastes it in the TikTok app.
  const copyCaption = async (q) => {
    setError(null);
    try {
      await navigator.clipboard.writeText(String(q.caption || ''));
      setNotice('#' + q.id + ': caption copied - open the video from your TikTok inbox and paste it.');
    } catch {
      setError('Could not copy automatically - press and hold the caption text to copy it.');
    }
  };

  const saveCaption = async () => {
    if (!editing) return;
    setBusy(editing.id); setError(null);
    try {
      await api.put(`/api/publish-queue/${editing.id}/caption`, { caption: editing.caption });
      setEditing(null);
      load();
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(0);
    }
  };

  const remake = async (mediaId, sound) => {
    setBusy(-mediaId); setError(null); setNotice(null);
    try {
      await api.post(`/api/prep/${mediaId}/again`, { sound });
      setNotice('A new version is being made - it replaces the posts waiting for review and appears here when ready (a few minutes, the video worker on your PC must be running).');
      load();
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(0);
    }
  };

  // Re-render the same edit with another of the writer's hook + end-line pairs.
  const usePair = async (mediaId, pair) => {
    setBusy(-mediaId); setError(null); setNotice(null);
    try {
      await api.post(`/api/prep/${mediaId}/use-pair`, { pair });
      setNotice('Re-editing with that hook - the new version replaces the posts waiting for review and appears here when ready (a few minutes, the video worker on your PC must be running).');
      load();
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(0);
    }
  };

  // One of his own sounds for a video on its card (14 Dec 2026): made again
  // with it, the video's own sound muted; a montage is cut to it.
  const makeWith = async (mediaId, soundId) => {
    setBusy(-mediaId); setError(null); setNotice(null);
    try {
      const r = await api.post(`/api/prep/${mediaId}/make`, { sound_id: soundId });
      setNotice((r.data && r.data.done) || 'It is being made with your sound - it replaces the posts below when ready.');
      load();
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(0);
    }
  };

  // The owner's button per video (13 Dec 2026): posted on its own as he made
  // it, or into a montage (autopilot.setPostAs).
  const postAs = async (mediaId, as) => {
    setBusy(-mediaId); setError(null); setNotice(null);
    try {
      const r = await api.put(`/api/media/${mediaId}/post-as`, { as });
      setNotice('Video #' + mediaId + ': ' + ((r.data && r.data.done) || 'saved.'));
      load();
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(0);
    }
  };

  // Move a video waiting for review to the other part of the day: its posts
  // then book that part's windows when approved, and Instagram gets a track of
  // that part (a Fairouz song in the morning).
  const moveDaypart = async (mediaId, daypart) => {
    setBusy(-mediaId); setError(null); setNotice(null);
    try {
      const r = await api.post(`/api/prep/${mediaId}/daypart`, { daypart });
      const d = r.data || {};
      const a = d.ig_audio;
      const where = daypart === 'morning' ? 'the morning window' : 'the afternoon/evening windows';
      const name = { instagram: 'Instagram', facebook_page: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube' };
      const when = (ms) => new Date(Number(ms)).toLocaleString('en-GB', { timeZone: 'Asia/Tbilisi', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      setNotice(d.moved === false ? 'It already posts in ' + where + '.' :
        'Moved to ' + where + '.' +
        ((d.retimed || []).length ? ' New times: ' + d.retimed.map((x) => (name[x.platform] || x.platform) + ' ' + when(x.scheduled_at)).join(', ') + '.' : '') +
        ((d.back_to_review || []).length ? ' The Instagram post is back here for your OK - it has a new sound.' : '') +
        (a ? ' Instagram: "' + (a.title || a.audio_id) + '".' : ' No approved ' + (daypart === 'morning' ? 'Fairouz song' : 'trending sound') + ' is free - pick one when you approve.'));
      load();
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(0);
    }
  };

  const useCaption = (id) => {
    const c = content.find((x) => String(x.id) === String(id));
    if (c) setForm((f) => ({ ...f, caption: c.caption }));
  };

  // ----- harvest of the account's own top videos -----
  const [harvest, setHarvest] = useState(null);
  const harvestPollRef = useRef(null);
  const harvestLeftRef = useRef(null); // TikTok/YouTube videos still listed at the last look
  // TikTok / YouTube video whose saved file is being uploaded ("platform:id")
  const [harvestUp, setHarvestUp] = useState(null);

  const pollHarvest = useCallback(() => {
    api.get('/api/harvest/status')
      .then((r) => {
        if (!aliveRef.current) return;
        setHarvest(r.data);
        clearTimeout(harvestPollRef.current);
        if (r.data.running) {
          harvestLeftRef.current = null;
          harvestPollRef.current = setTimeout(pollHarvest, 5000);
        } else if (r.data.finishedAt) {
          const left = (r.data.manual || []).length;
          // staged rows just landed in the queue below (and one more each time the PC stages a TikTok video)
          if (harvestLeftRef.current === null || left < harvestLeftRef.current) load();
          harvestLeftRef.current = left;
          // TikTok videos the video worker on the PC is still fetching: look again shortly
          if ((r.data.manual || []).some(fetching)) harvestPollRef.current = setTimeout(pollHarvest, 20000);
        }
      })
      .catch(() => {
        if (!aliveRef.current) return;
        // One failed poll must not freeze the card mid-harvest.
        clearTimeout(harvestPollRef.current);
        harvestPollRef.current = setTimeout(pollHarvest, 30000);
      });
  }, [load]);

  useEffect(() => {
    // Pick up an already-running harvest on mount (reload, second device) -
    // the poll self-stops when idle.
    pollHarvest();
    return () => clearTimeout(harvestPollRef.current);
  }, [pollHarvest]);

  const startHarvest = async () => {
    setError(null); setNotice(null);
    // Optimistic lock so a double-click cannot fire a second POST and show a
    // confusing "already running" error right after starting.
    setHarvest((h) => ({ ...(h || {}), running: true, scanned: 0, staged: 0 }));
    try {
      await api.post('/api/harvest/top', { min_views: 5000, limit: 12 });
      setNotice('Harvest started - your 5K+ view videos are being pulled in. They will appear below as pending review.');
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    }
    pollHarvest();
  };

  // TikTok and YouTube give no video file to apps (owner 2026-11-16: "add
  // YouTube and TikTok to the places where harvesting can happen"): the
  // harvest lists their top videos, the owner saves the file and uploads it
  // here, and it is staged below like a harvested Instagram reel.
  const uploadHarvested = async (item, file) => {
    if (!file) return;
    setError(null); setNotice(null);
    setHarvestUp(item.platform + ':' + item.id);
    try {
      const form = new FormData();
      form.append('platform', item.platform);
      form.append('id', item.id);
      form.append('file', file);
      await api.post('/api/harvest/upload', form, { timeout: 180000 });
      setNotice((item.platform === 'tiktok' ? 'TikTok' : 'YouTube') + ' video added to the library and staged below for your review. The autopilot also makes its edit of it for every platform.');
      load();
      pollHarvest();
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setHarvestUp(null);
    }
  };

  if (error && queue === null) return <ErrorBox error={error} />;

  // One card per video: watch it once, then approve each platform's post.
  const viewTest = (QUEUE_VIEWS.find((v) => v.id === view) || QUEUE_VIEWS[0]).test;
  const groups = [];
  const byMedia = new Map();
  for (const q of (queue || []).filter(viewTest)) {
    let g = byMedia.get(q.media_id);
    if (!g) {
      g = { media_id: q.media_id, url_path: q.url_path, title: q.media_title, rows: [], prep: null };
      byMedia.set(q.media_id, g);
      groups.push(g);
    }
    g.rows.push(q);
    if (q.repost && q.status === 'pending_review') g.repost = true;
    if (q.prep_media_id && preps[q.prep_media_id] && Number(preps[q.prep_media_id].output_media_id) === Number(q.media_id)) {
      g.prep = preps[q.prep_media_id];
    } else if (q.prep_media_id && preps[q.prep_media_id] && Number(preps[q.prep_media_id].yt_output_media_id) === Number(q.media_id)) {
      g.ytPrep = preps[q.prep_media_id]; // YouTube's own cut - its own card, its own video
    }
  }

  const statusLabel = (q) => {
    if (q.status === 'in_drafts') return 'in your TikTok inbox - post it from the TikTok app';
    if (q.status === 'approved_publishing') {
      const committed = q.creation_id && COMMIT_ON_UPLOAD.includes(q.platform);
      if (committed || q.creation_id) return 'publishing';
      // TikTok / YouTube do not show this system's posts publicly yet - the
      // post waits instead of being refused or locked Private.
      if (q.waiting_route) return 'approved - waiting until ' + (PLATFORM_NAME[q.platform] || q.platform) + ' allows public posting';
      if (systemOn === false) return 'approved - waiting (system OFF)';
      if (q.scheduled_at && Number(q.scheduled_at) > Date.now()) return 'scheduled ' + fmtSlot(q.scheduled_at);
      return 'publishing soon';
    }
    return q.status.replace('_', ' ');
  };

  const whenSelect = (sheet, setSheet) => (
    <label>When
      <select value={sheet.when} onChange={(e) => setSheet({ ...sheet, when: e.target.value })}>
        <option value="slot">Next free posting slot</option>
        <option value="now">Right away</option>
      </select>
    </label>
  );

  const groupReady = (gs) => !!gs &&
    (!gs.tk || (!gs.tk.loading && !gs.tk.error && gs.tk.privacy_level)) &&
    (!gs.yt || (!gs.yt.loading && !gs.yt.error && gs.yt.privacy_status && String(gs.yt.title || '').trim()));

  const renderGroupSheet = (g) => {
    const pending = g.rows.filter((q) => q.status === 'pending_review');
    if (pending.length < 2) return null;
    const gs = groupSheet && groupSheet.media_id === g.media_id ? groupSheet : null;
    if (!gs) {
      return (
        <div className="cp-content-actions" style={{ marginTop: 8 }}>
          <button className="cp-btn small" disabled={!!busy} onClick={() => openGroupSheet(g)}>
            Approve all {pending.length} posts of this video…
          </button>
        </div>
      );
    }
    return (
      <div className="cp-card" style={{ marginTop: 10, background: 'var(--cp-bg, #faf7f4)' }}>
        <strong>Approve all {gs.ids.length} posts: {pending.map((q) => PLATFORM_NAME[q.platform] || q.platform).join(', ')}</strong>
        <p className="cp-muted" style={{ margin: '6px 0' }}>Each post goes out with the caption shown above it.</p>
        {pending.some((q) => q.platform === 'instagram' && igAudioFor(q)) && (
          <p className="cp-muted" style={{ margin: '6px 0' }}>
            Instagram: with the trending sound picked on its post above ("{(igAudioFor(pending.find((q) => q.platform === 'instagram')) || {}).title || 'trending sound'}").
          </p>
        )}
        {tiktokDrafts && pending.some((q) => q.platform === 'tiktok') && (
          <p className="cp-muted" style={{ margin: '6px 0' }}>
            TikTok: at its slot the video arrives in your TikTok inbox (Inbox → System notifications) - tap it, paste the caption and post it from the TikTok app.
          </p>
        )}
        <div className="cp-form">
          {whenSelect(gs, setGroupSheet)}
          {gs.tk && (gs.tk.loading ? <Loading /> : gs.tk.error ? (
            <p className="cp-muted">TikTok: could not load creator info - {gs.tk.error}</p>
          ) : (
            <>
              <label>TikTok - who can watch
                <select value={gs.tk.privacy_level}
                  onChange={(e) => setGroupSheet({ ...gs, tk: { ...gs.tk, privacy_level: e.target.value } })}>
                  <option value="">— choose —</option>
                  {((gs.tk.creator && gs.tk.creator.privacy_level_options) || ['SELF_ONLY']).map((p) => (
                    <option key={p} value={p}>{{
                      PUBLIC_TO_EVERYONE: 'Everyone (public)',
                      MUTUAL_FOLLOW_FRIENDS: 'Friends (mutual follows)',
                      FOLLOWER_OF_CREATOR: 'Followers',
                      SELF_ONLY: 'Only me (private)'
                    }[p] || p}</option>
                  ))}
                </select>
              </label>
              {gs.tk.creator && (
                <p className="cp-muted" style={{ margin: '4px 0' }}>
                  TikTok posts as <strong>{gs.tk.creator.creator_nickname || gs.tk.creator.creator_username || 'the connected account'}</strong>
                  {gs.tk.creator.unaudited ? ' - only "Only me (private)" until TikTok approves our app review.' : ''}
                  {gs.tk.creator.business ? ' - a public post through TikTok\'s business interface.' : ''}
                </p>
              )}
              {gs.tk.creator && gs.tk.creator.business && (
                <label className="cp-check">
                  <input type="checkbox" checked={gs.tk.brand_organic !== false}
                    onChange={(e) => setGroupSheet({ ...gs, tk: { ...gs.tk, brand_organic: e.target.checked } })} /> TikTok: label it as promotional content (your own business)
                </label>
              )}
              <label className="cp-check">
                <input type="checkbox" checked={gs.tk.disable_comment}
                  disabled={!!(gs.tk.creator && gs.tk.creator.comment_disabled)}
                  onChange={(e) => setGroupSheet({ ...gs, tk: { ...gs.tk, disable_comment: e.target.checked } })} /> TikTok: turn off comments
              </label>
              <label className="cp-check">
                <input type="checkbox" checked={gs.tk.disable_duet}
                  disabled={!!(gs.tk.creator && gs.tk.creator.duet_disabled)}
                  onChange={(e) => setGroupSheet({ ...gs, tk: { ...gs.tk, disable_duet: e.target.checked } })} /> TikTok: turn off Duet
              </label>
              <label className="cp-check">
                <input type="checkbox" checked={gs.tk.disable_stitch}
                  disabled={!!(gs.tk.creator && gs.tk.creator.stitch_disabled)}
                  onChange={(e) => setGroupSheet({ ...gs, tk: { ...gs.tk, disable_stitch: e.target.checked } })} /> TikTok: turn off Stitch
              </label>
            </>
          ))}
          {gs.yt && (gs.yt.loading ? <Loading /> : gs.yt.error ? (
            <p className="cp-muted">YouTube: could not load the channel - {gs.yt.error}</p>
          ) : (
            <>
              <label className="cp-form-wide">YouTube title (max 100 characters)
                <input type="text" value={gs.yt.title} maxLength={100}
                  onChange={(e) => setGroupSheet({ ...gs, yt: { ...gs.yt, title: e.target.value } })} />
              </label>
              <label>YouTube - who can watch
                <select value={gs.yt.privacy_status}
                  onChange={(e) => setGroupSheet({ ...gs, yt: { ...gs.yt, privacy_status: e.target.value } })}>
                  <option value="">— choose —</option>
                  {(gs.yt.options || ['private']).map((p) => (
                    <option key={p} value={p}>{{
                      private: 'Private (only you)',
                      unlisted: 'Unlisted (anyone with the link)',
                      public: 'Public (everyone)'
                    }[p] || p}</option>
                  ))}
                </select>
              </label>
              {gs.yt.channel && (
                <p className="cp-muted" style={{ margin: '4px 0' }}>
                  YouTube uploads to <strong>{gs.yt.channel.title}</strong>{gs.yt.audited ? '' : ' - public uploads are switched off on the server, so Private only.'}
                  {' '}By uploading you agree to the{' '}
                  <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Terms of Service</a>.
                </p>
              )}
            </>
          ))}
        </div>
        <div className="cp-content-actions">
          <button className="cp-btn small ghost" onClick={() => setGroupSheet(null)}>Cancel</button>
          <ConfirmButton className="cp-btn small" disabled={!!busy || !groupReady(gs)}
            label={'Approve all ' + gs.ids.length + (gs.when === 'slot' ? ' · next slots' : ' · publish now')}
            confirmLabel="Tap again - these post for real"
            onConfirm={approveGroup} />
        </div>
      </div>
    );
  };

  const renderRow = (q) => (
    <div className="cp-post-row" key={q.id}>
      <div className="cp-content-head">
        <strong>{PLATFORM_NAME[q.platform] || q.platform} · #{q.id}</strong>
        <span className={`cp-pill ${STATUS_PILL[q.status] || 'warn'}`}>{statusLabel(q)}</span>
      </div>
      {q.platform === 'tiktok' && tiktokDrafts && ['pending_review', 'failed', 'approved_publishing'].includes(q.status) && (
        <p className="cp-muted" style={{ margin: '4px 0' }}>Arrives in your TikTok inbox at its slot (Inbox → System notifications) - you post it from the TikTok app on your phone; it does not show on tiktok.com.</p>
      )}
      {q.status === 'in_drafts' && (() => {
        // TikTok's inbox upload carries the video only (its API takes no
        // caption or settings for inbox videos) - so the panel hands the owner
        // the caption with every hashtag, and the settings to tick in the app.
        const o = parseJson(q.post_options) || {};
        const onOff = (off) => (off ? 'off' : 'on');
        return (
          <div className="cp-magic-note" style={{ marginTop: 6 }}>
            <div><strong>In your TikTok inbox</strong> (TikTok app on your phone → Inbox → System notifications → tap the video. It does not show on tiktok.com, and it is not in your profile's Drafts folder).</div>
            <div style={{ marginTop: 4 }}>1. <strong>Copy caption</strong> below (all the hashtags are in it) and paste it as the TikTok description.</div>
            <div>2. Set: Who can watch → <strong>Everyone</strong> · Comments → <strong>{onOff(o.disable_comment)}</strong> · Duet → <strong>{onOff(o.disable_duet)}</strong> · Stitch → <strong>{onOff(o.disable_stitch)}</strong>.</div>
            <div>3. Post. The panel marks it published within about 10 minutes.</div>
          </div>
        );
      })()}
      {q.platform === 'youtube' && parseJson(q.post_options) && parseJson(q.post_options).title && (
        <p className="cp-muted" style={{ margin: '4px 0' }}>Title: {parseJson(q.post_options).title}</p>
      )}
      {q.platform === 'instagram' && ['pending_review', 'failed'].includes(q.status) && (igTrends.length > 0 || igAudioFor(q)) && (
        <IgSoundPicker value={igAudioFor(q)} trends={igTrends} disabled={busy === q.id}
          onChange={(v) => setIgPick((p) => ({ ...p, [q.id]: v || 'none' }))} />
      )}
      {q.platform === 'instagram' && !['pending_review', 'failed'].includes(q.status) && (() => {
        const a = (parseJson(q.post_options) || {}).ig_audio;
        return a ? (
          <p className="cp-muted" style={{ margin: '4px 0' }}>
            🎵 Instagram trending sound: {a.title || a.audio_id}{a.artist ? ' - ' + a.artist : ''}
          </p>
        ) : null;
      })()}
      {editing && editing.id === q.id ? (
        <div>
          <textarea rows={5} value={editing.caption} maxLength={5000} style={{ width: '100%' }}
            onChange={(e) => setEditing({ ...editing, caption: e.target.value })} />
          <div className="cp-content-actions">
            <button className="cp-btn small" disabled={busy === q.id} onClick={saveCaption}>Save caption</button>
            <button className="cp-btn small ghost" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </div>
      ) : (
        <p className="cp-caption">{q.caption}</p>
      )}
      <SeoLine q={q} />
      <div className="cp-content-actions">
        <span className="cp-muted">
          {fmtDate(q.created_at)}
          {q.error ? ' · ' + String(q.error).slice(0, 140) : ''}
          {q.permalink ? <> · <a href={q.permalink} target="_blank" rel="noreferrer">view post</a></> : null}
        </span>
        {['pending_review', 'failed'].includes(q.status) && (
          q.platform === 'tiktok' && !tiktokDrafts ? (
            <button className="cp-btn small" disabled={busy === q.id} onClick={() => openTkSheet(q)}>
              {q.status === 'failed' ? 'Retry' : 'Approve…'}
            </button>
          ) : q.platform === 'youtube' ? (
            <button className="cp-btn small" disabled={busy === q.id} onClick={() => openYtSheet(q)}>
              {q.status === 'failed' ? 'Retry' : 'Approve…'}
            </button>
          ) : (
            <>
              <ConfirmButton className="cp-btn small" disabled={busy === q.id}
                label={q.status === 'failed' ? 'Retry · next slot' : 'Approve · next slot'}
                confirmLabel="Tap again to approve"
                onConfirm={() => act(q.id, 'approve', { when: 'slot', ...(q.platform === 'instagram' ? { ig_audio: igAudioFor(q) } : {}) })} />
              <ConfirmButton className="cp-btn small ghost" disabled={busy === q.id}
                label="Approve · publish now"
                confirmLabel="Publish for real?"
                onConfirm={() => act(q.id, 'approve', { when: 'now', ...(q.platform === 'instagram' ? { ig_audio: igAudioFor(q) } : {}) })} />
            </>
          )
        )}
        {['pending_review', 'failed'].includes(q.status) && !(editing && editing.id === q.id) && (
          <button className="cp-btn small ghost" disabled={busy === q.id}
            onClick={() => setEditing({ id: q.id, caption: q.caption })}>Edit caption</button>
        )}
        {q.status === 'approved_publishing' && !q.creation_id && !q.waiting_route && q.scheduled_at && Number(q.scheduled_at) > Date.now() && (
          <ConfirmButton className="cp-btn small ghost" disabled={busy === q.id}
            label="Publish now instead" confirmLabel="Publish for real?"
            onConfirm={() => act(q.id, 'now')} />
        )}
        {q.status === 'unknown' && (
          <span className="cp-muted">Check the account before acting - this post may already be live.</span>
        )}
        {q.status === 'in_drafts' && (
          <>
            <button className="cp-btn" disabled={busy === q.id} onClick={() => copyCaption(q)}>Copy caption</button>
            <ConfirmButton className="cp-btn small ghost" disabled={busy === q.id}
              label="I posted it" confirmLabel="Posted on TikTok?" onConfirm={() => act(q.id, 'posted')} />
          </>
        )}
        {['pending_review', 'failed', 'approved_publishing', 'unknown', 'in_drafts'].includes(q.status) && (
          <ConfirmButton className="cp-btn small ghost" disabled={busy === q.id}
            label={q.status === 'in_drafts' ? 'Not posting it' : 'Drop'} confirmLabel="Really drop?" onConfirm={() => act(q.id, 'drop')} />
        )}
      </div>
      {ytSheet && ytSheet.id === q.id && (
        <div className="cp-card" style={{ marginTop: 10, background: 'var(--cp-bg, #faf7f4)' }}>
          <strong>YouTube upload options</strong>
          {ytSheet.loading ? <Loading /> : ytSheet.error ? (
            <p className="cp-muted">Could not load the channel: {ytSheet.error}</p>
          ) : (
            <>
              {ytSheet.channel && (
                <p className="cp-muted" style={{ margin: '6px 0' }}>
                  Uploading to channel <strong>{ytSheet.channel.title}</strong>
                </p>
              )}
              {!ytSheet.audited && (
                <p className="cp-muted" style={{ margin: '6px 0' }}>
                  Public YouTube uploads are switched off on the server right now, so only <strong>Private</strong> can be picked.
                </p>
              )}
              <div className="cp-form">
                <label className="cp-form-wide">Title (max 100 characters)
                  <input type="text" value={ytSheet.title} maxLength={100}
                    onChange={(e) => setYtSheet({ ...ytSheet, title: e.target.value })} />
                </label>
                <label>Who can watch this video
                  <select value={ytSheet.privacy_status}
                    onChange={(e) => setYtSheet({ ...ytSheet, privacy_status: e.target.value })}>
                    <option value="">— choose —</option>
                    {(ytSheet.options || ['private']).map((p) => (
                      <option key={p} value={p}>{{
                        private: 'Private (only you)',
                        unlisted: 'Unlisted (anyone with the link)',
                        public: 'Public (everyone)'
                      }[p] || p}</option>
                    ))}
                  </select>
                </label>
                {whenSelect(ytSheet, setYtSheet)}
              </div>
              <p className="cp-muted" style={{ margin: '6px 0' }}>The caption above becomes the video description. Marked "not made for kids".</p>
              <p className="cp-muted" style={{ margin: '6px 0' }}>
                By uploading you agree to the{' '}
                <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Terms of Service</a>.
              </p>
            </>
          )}
          <div className="cp-content-actions">
            <button className="cp-btn small ghost" onClick={() => setYtSheet(null)}>Cancel</button>
            <ConfirmButton className="cp-btn small"
              disabled={busy === q.id || ytSheet.loading || !!ytSheet.error || !ytSheet.privacy_status || !String(ytSheet.title || '').trim()}
              label={ytSheet.when === 'slot' ? 'Confirm · upload at next slot' : 'Confirm & upload to YouTube'}
              confirmLabel="Tap again - this uploads for real"
              onConfirm={() => act(q.id, 'approve', {
                title: ytSheet.title,
                privacy_status: ytSheet.privacy_status,
                when: ytSheet.when
              })} />
          </div>
        </div>
      )}
      {tkSheet && tkSheet.id === q.id && (
        <div className="cp-card" style={{ marginTop: 10, background: 'var(--cp-bg, #faf7f4)' }}>
          <strong>TikTok posting options</strong>
          {tkSheet.loading ? <Loading /> : tkSheet.error ? (
            <p className="cp-muted">Could not load creator info: {tkSheet.error}</p>
          ) : (
            <>
              {tkSheet.creator && (
                <p className="cp-muted" style={{ margin: '6px 0' }}>
                  Posting as <strong>{tkSheet.creator.creator_nickname || tkSheet.creator.creator_username || 'connected account'}</strong>
                  {tkSheet.creator.creator_username ? ' (@' + tkSheet.creator.creator_username + ')' : ''}
                </p>
              )}
              {tkSheet.creator && tkSheet.creator.business && (
                <p className="cp-muted" style={{ margin: '6px 0' }}>
                  A public post through TikTok's business interface - it goes out by itself at its slot, with the caption.
                </p>
              )}
              {tkSheet.creator && tkSheet.creator.unaudited && (
                <p className="cp-muted" style={{ margin: '6px 0' }}>
                  Until TikTok approves our app review, TikTok only accepts <strong>Only me (private)</strong> posts.
                  The video still lands on the profile - visible to the account only.
                </p>
              )}
              <div className="cp-form">
                <label>Who can watch this video
                  <select value={tkSheet.privacy_level}
                    onChange={(e) => setTkSheet({ ...tkSheet, privacy_level: e.target.value })}>
                    <option value="">— choose —</option>
                    {((tkSheet.creator && tkSheet.creator.privacy_level_options) || ['SELF_ONLY']).map((p) => (
                      <option key={p} value={p}>{{
                        PUBLIC_TO_EVERYONE: 'Everyone (public)',
                        MUTUAL_FOLLOW_FRIENDS: 'Friends (mutual follows)',
                        FOLLOWER_OF_CREATOR: 'Followers',
                        SELF_ONLY: 'Only me (private)'
                      }[p] || p}</option>
                    ))}
                  </select>
                </label>
                {whenSelect(tkSheet, setTkSheet)}
                <label className="cp-check">
                  <input type="checkbox" checked={tkSheet.disable_comment}
                    disabled={!!(tkSheet.creator && tkSheet.creator.comment_disabled)}
                    onChange={(e) => setTkSheet({ ...tkSheet, disable_comment: e.target.checked })} /> Turn off comments
                </label>
                <label className="cp-check">
                  <input type="checkbox" checked={tkSheet.disable_duet}
                    disabled={!!(tkSheet.creator && tkSheet.creator.duet_disabled)}
                    onChange={(e) => setTkSheet({ ...tkSheet, disable_duet: e.target.checked })} /> Turn off Duet
                </label>
                <label className="cp-check">
                  <input type="checkbox" checked={tkSheet.disable_stitch}
                    disabled={!!(tkSheet.creator && tkSheet.creator.stitch_disabled)}
                    onChange={(e) => setTkSheet({ ...tkSheet, disable_stitch: e.target.checked })} /> Turn off Stitch
                </label>
                {tkSheet.creator && tkSheet.creator.business && (
                  <label className="cp-check">
                    <input type="checkbox" checked={tkSheet.brand_organic !== false}
                      onChange={(e) => setTkSheet({ ...tkSheet, brand_organic: e.target.checked })} /> Label it as promotional content (your own business)
                  </label>
                )}
              </div>
            </>
          )}
          <div className="cp-content-actions">
            <button className="cp-btn small ghost" onClick={() => setTkSheet(null)}>Cancel</button>
            <ConfirmButton className="cp-btn small"
              disabled={busy === q.id || tkSheet.loading || !tkSheet.privacy_level}
              label={tkSheet.when === 'slot' ? 'Confirm · post at next slot' : 'Confirm & publish to TikTok'}
              confirmLabel="Tap again - this posts for real"
              onConfirm={() => act(q.id, 'approve', {
                privacy_level: tkSheet.privacy_level,
                disable_comment: tkSheet.disable_comment,
                disable_duet: tkSheet.disable_duet,
                disable_stitch: tkSheet.disable_stitch,
                brand_organic: tkSheet.brand_organic !== false,
                when: tkSheet.when
              })} />
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div>
      <ErrorBox error={error} />
      {notice && <div className="cp-success">{notice}</div>}

      <div className="cp-card">
        <h3>Harvest your top posts</h3>
        <p className="cp-muted">
          Finds your own videos with 5,000+ views on Instagram, Facebook, TikTok and YouTube.
          Instagram and Facebook videos are pulled into the media library and staged below as reposts.
          {harvest && harvest.pc_fetch
            ? ' TikTok videos are fetched by the video worker on your PC (START_WORKER.bat), without the TikTok logo, and staged the same way.' +
              ' YouTube does not hand its video file to apps: its top videos are listed here to save and upload.'
            : ' TikTok and YouTube do not hand the video file to apps, so their top videos are listed here:' +
              ' save the file and upload it next to the video, and it is staged the same way.'}
          {' '}Nothing publishes without your Approve.
        </p>
        <button className="cp-btn" onClick={startHarvest} disabled={harvest && harvest.running}>
          {harvest && harvest.running ? 'Harvesting…' : 'Harvest 5K+ view videos'}
        </button>
        {harvest && (
          <p className="cp-muted" style={{ marginTop: 8 }}>
            {harvest.running ? 'Running… ' : harvest.finishedAt ? 'Last run: ' : ''}
            scanned {harvest.scanned} · {harvest.dryRun ? 'check only, ' + (harvest.wouldStage || 0) + ' Instagram/Facebook to stage on a real run' : 'staged ' + harvest.staged}
            {harvest.error ? ' · failed: ' + harvest.error : ''}
            {harvest.manual && harvest.manual.length > 0 ? ' · ' + manualSummary(harvest.manual) : ''}
            {!harvest.running && harvest.skipped && harvest.skipped.length > 0 && (
              <> · skipped {harvest.skipped.length}: {harvest.skipped.slice(-3).join('; ')}</>
            )}
          </p>
        )}
        {harvest && !harvest.running && harvest.manual && harvest.manual.length > 0 && (
          <div style={{ marginTop: 10 }}>
            <strong>{harvest.pc_fetch ? 'TikTok and YouTube videos from this harvest' : 'Save these from TikTok / YouTube, then upload them here'}</strong>
            <p className="cp-muted" style={{ margin: '4px 0 8px' }}>
              {harvest.pc_fetch && 'TikTok: the video worker on your PC fetches each one without the TikTok logo and stages it below - keep START_WORKER.bat running. '}
              YouTube: YouTube Studio → Content → ⋮ next to the video → Download.
              {!harvest.pc_fetch && " TikTok: best the original from your phone - TikTok's own download adds the TikTok logo, and Instagram shows videos with another app's logo to fewer people."}
            </p>
            <ul className="cp-list">
              {harvest.manual.map((m) => {
                const key = m.platform + ':' + m.id;
                const name = m.platform === 'tiktok' ? 'TikTok' : 'YouTube';
                const f = m.fetch || null;
                const busy = fetching(m);
                return (
                  <li key={key} style={{ marginBottom: 8 }}>
                    <strong>{name} · {Number(m.views).toLocaleString('en-US')} views</strong>
                    {m.title ? ' · ' + m.title : ''}
                    {f && (
                      <div className="cp-muted" style={{ marginTop: 2 }}>
                        {f.status === 'queued' ? '⏳ Waiting for the video worker on your PC'
                          : f.status === 'rendering' ? '⬇ Your PC is fetching it now'
                            : f.status === 'done' ? '✓ Fetched by your PC'
                              : '✗ Your PC could not fetch it' + (f.error ? ': ' + f.error : '') + ' - upload a saved copy, or harvest again to retry'}
                      </div>
                    )}
                    <div className="cp-content-actions" style={{ marginTop: 4 }}>
                      {m.permalink && <a className="cp-btn small ghost" href={m.permalink} target="_blank" rel="noopener noreferrer">Open on {name}</a>}
                      <label className={'cp-btn small' + (busy ? ' ghost' : '') + (harvestUp ? ' disabled' : '')} style={{ cursor: harvestUp ? 'wait' : 'pointer' }}>
                        {harvestUp === key ? 'Uploading…' : busy ? 'Upload a saved copy instead' : 'Upload the saved file'}
                        <input type="file" accept="video/*" style={{ display: 'none' }} disabled={!!harvestUp}
                          onChange={(e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; uploadHarvested(m, f); }} />
                      </label>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      <div className="cp-card">
        <h3>Stage a post for review</h3>
        <p className="cp-muted">
          Staging is safe - a staged post sits here until you watch it and press Approve.
          Only server-hosted videos (rendered output or uploads) can be published.
        </p>
        <form onSubmit={stage}>
          <div className="cp-form">
            <label>Video
              <select value={form.media_id} required onChange={(e) => setForm({ ...form, media_id: e.target.value })}>
                <option value="">— pick a video —</option>
                {media.map((m) => <option key={m.id} value={m.id}>#{m.id} {m.title || m.kind}</option>)}
              </select>
            </label>
            <label>Sound
              <select value={form.sound_id} onChange={(e) => setForm({ ...form, sound_id: e.target.value })}>
                <option value="">— the video's own sound —</option>
                {sounds.map((s) => {
                  const len = soundLength(s);
                  return <option key={s.id} value={s.id}>🎵 #{s.id} {String(s.title || 'sound').slice(0, 60)}{len ? ' (' + len + ')' : ''}</option>;
                })}
              </select>
            </label>
            <label>Copy caption from approved content
              <select onChange={(e) => useCaption(e.target.value)} defaultValue="">
                <option value="">— optional —</option>
                {content.map((c) => <option key={c.id} value={c.id}>#{c.id} {c.title}</option>)}
              </select>
            </label>
            <label className="cp-check"><input type="checkbox" checked={form.instagram}
              onChange={(e) => setForm({ ...form, instagram: e.target.checked })} /> Instagram</label>
            <label className="cp-check"><input type="checkbox" checked={form.facebook_page}
              onChange={(e) => setForm({ ...form, facebook_page: e.target.checked })} /> Facebook Page</label>
            <label className="cp-check"><input type="checkbox" checked={form.tiktok}
              onChange={(e) => setForm({ ...form, tiktok: e.target.checked })} /> TikTok</label>
            <label className="cp-check"><input type="checkbox" checked={form.youtube}
              onChange={(e) => setForm({ ...form, youtube: e.target.checked })} /> YouTube</label>
          </div>
          <label className="cp-caption-label">Caption
            <textarea
              required
              rows={3}
              value={form.caption}
              maxLength={5000}
              onChange={(e) => setForm({ ...form, caption: e.target.value })}
              placeholder="Exactly what will appear under the post"
            />
          </label>
          {(() => {
            // what happens to this video when it is staged
            const v = media.find((m) => String(m.id) === String(form.media_id));
            const s = sounds.find((x) => String(x.id) === String(form.sound_id));
            if (!v && !s) return null;
            const makeFirst = !!s || (v && v.kind === 'video');
            return (
              <div className="cp-muted" style={{ margin: '6px 0' }}>
                {s && <audio controls preload="none" src={API_BASE + s.url_path} style={{ height: 30, maxWidth: 320, display: 'block', marginBottom: 4 }} />}
                {makeFirst
                  ? <>It is made first: the whole video{s ? <> with your sound <strong>"{s.title || 'sound #' + s.id}"</strong> - <strong>its own sound muted</strong> (a shorter sound repeats)</> : ' with its own sound'}, Sam's logo, a hook and an end line.
                    Then it appears in the review queue below with your caption (a few minutes - the video worker on your PC must be running).</>
                  : 'This video is already made - it is staged as it is.'}
              </div>
            );
          })()}
          <button className="cp-btn" type="submit" disabled={staging}>{staging ? 'Staging…' : 'Stage for review'}</button>
        </form>
      </div>

      <div className="cp-card">
        <h3>Review queue</h3>
        {systemOn === false && queue && queue.some((q) => q.status === 'approved_publishing') && (
          <div className="cp-magic-note">
            The system is switched <strong>OFF</strong> - approved posts are waiting and will go out once you
            switch it ON on the Dashboard.
          </div>
        )}
        <div className="cp-content-actions" style={{ marginBottom: 12 }}>
          {QUEUE_VIEWS.map((v) => (
            <button key={v.id} type="button" className={'cp-btn small' + (view === v.id ? '' : ' ghost')} onClick={() => setView(v.id)}>
              {v.label} ({queue ? queue.filter(v.test).length : 0})
            </button>
          ))}
        </div>
        {queue === null ? <Loading /> : groups.length === 0 ? (
          <p className="cp-muted">
            {queue.length === 0
              ? 'Nothing staged. Content only reaches the real accounts through this queue.'
              : 'Nothing in this view.'}
          </p>
        ) : (
          <div className="cp-content-list">
            {groups.map((g) => (
              <div className="cp-card cp-content-item" key={g.media_id}>
                <div className="cp-content-head">
                  <strong>{g.title || 'video #' + g.media_id}</strong>
                  {g.repost && <span className="cp-pill ok">🔁 repost of a post that did well</span>}
                  {g.prep && !g.repost && <span className="cp-pill ok">✨ prepared by autopilot</span>}
                  {g.ytPrep && <span className="cp-pill ok">▶ YouTube's own cut</span>}
                </div>
                <div className="cp-video-group">
                  <div>
                    {g.url_path ? (
                      <video controls preload="metadata" className="cp-review-video" src={API_BASE + g.url_path + coverStart(g.rows)} />
                    ) : g.rows.every((q) => q.status === 'published' || q.status === 'dropped') ? (
                      <span className="cp-muted">removed from the server to save space - the posts stay live on the platforms</span>
                    ) : <span className="cp-muted">video file missing on the server</span>}
                  </div>
                  <div>
                    {g.repost && <RepostNote rows={g.rows} />}
                    {g.prep && !g.repost && <MagicNote prep={g.prep} busy={busy} onRemake={remake} onUsePair={usePair} onMove={moveDaypart} onPostAs={postAs} sounds={sounds} onMakeWith={makeWith} />}
                    {g.ytPrep && !g.repost && <YouTubeCutNote prep={g.ytPrep} />}
                    {g.rows.map(renderRow)}
                    {renderGroupSheet(g)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
