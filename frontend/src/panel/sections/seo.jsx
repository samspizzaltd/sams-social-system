import React, { useState, useEffect, useCallback } from 'react';
import api from '../api';
import { ErrorBox, Loading, ConfirmButton } from './core';

// Growth Intelligence → Search & SEO (backend services/seo.js, owner
// 2026-12-13: "get another agent to create traffic into my social media, by
// automating the SEO not changing what we currently have but add to it").
// Every number here is real (the platforms' own, or our posts' own) or says
// it is not measured yet.

const LANG = { en: 'English', ka: 'Georgian', ru: 'Russian', ar: 'Arabic' };
const PF = { instagram: 'Instagram', facebook_page: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube', website: 'sams.ge' };
const SOURCE = {
  menu: 'from the menu', seed: 'starting word', claude: 'suggested by Claude', youtube_search: 'searched on YouTube', owner: 'added by you'
};
const SOURCES_YT = {
  SHORTS: 'Shorts feed', YT_SEARCH: 'YouTube search', SUBSCRIBER: 'subscribers', YT_CHANNEL: 'channel page', RELATED_VIDEO: 'suggested videos',
  EXT_URL: 'other websites', NO_LINK_OTHER: 'direct or unknown', PLAYLIST: 'playlists', NOTIFICATION: 'notifications', YT_OTHER_PAGE: 'other YouTube pages',
  HASHTAGS: 'hashtag pages', SOUND_PAGE: 'sound pages', END_SCREEN: 'end screens', ANNOTATION: 'cards'
};
const RUNS = [
  { kind: 'search', label: 'Refresh search data', what: 'our posts, YouTube and TikTok numbers - daily by itself' },
  { kind: 'keywords', label: 'Find search words', what: 'one Claude call - weekly by itself' },
  { kind: 'profiles', label: 'Check profiles', what: 'profiles and sams.ge, Claude suggests text - monthly by itself' }
];

const fmtWhen = (ms) => {
  if (!ms) return 'never';
  const t = new Date(Number(ms));
  return Number.isNaN(t.getTime()) ? '—' : t.toLocaleString();
};
const fmtN = (n) => Number(n || 0).toLocaleString('en-US');

function Switch({ label, hint, value, disabled, onChange }) {
  return (
    <label className="cp-check" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: '6px 0' }}>
      <input type="checkbox" checked={!!value} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span><strong>{label}</strong>{hint ? <span className="cp-muted"> - {hint}</span> : null}</span>
    </label>
  );
}

function Evidence({ w }) {
  const bits = [];
  if (w.our_posts) {
    bits.push(w.our_posts + ' of our posts' + (w.our_lift !== null && w.our_lift !== undefined ? ', ' + w.our_lift + '× usual views' : ''));
  }
  if (w.yt_views) bits.push(fmtN(w.yt_views) + ' views from YouTube search');
  return <span className="cp-muted">{bits.length ? bits.join(' · ') : 'not measured yet'}</span>;
}

function SearchTraffic({ s }) {
  const yt = s.youtube;
  const tt = s.tiktok;
  const ours = s.ours;
  return (
    <div className="cp-card">
      <h3>Where views come from</h3>
      <div className="cp-stat-row">
        <div className="cp-stat">
          <div className="cp-stat-value">{yt && yt.ok && yt.search_share !== null ? yt.search_share + '%' : '—'}</div>
          <div className="cp-stat-label">YouTube views from search</div>
          <div className="cp-stat-hint">{yt && yt.ok ? fmtN(yt.search_views) + ' of ' + fmtN(yt.total_views) + ', ' + yt.start + ' to ' + yt.end : 'not available'}</div>
        </div>
        <div className="cp-stat">
          <div className="cp-stat-value">{tt && tt.ok && tt.search_share !== null ? tt.search_share + '%' : '—'}</div>
          <div className="cp-stat-label">TikTok views from search</div>
          <div className="cp-stat-hint">{tt && tt.ok ? 'our last ' + tt.videos + ' videos' : 'not available'}</div>
        </div>
        <div className="cp-stat">
          <div className="cp-stat-value">{ours && ours.ok ? fmtN(ours.posts) : '—'}</div>
          <div className="cp-stat-label">our posts measured</div>
          <div className="cp-stat-hint">last 180 days, real views</div>
        </div>
      </div>
      {yt && !yt.ok && <p className="cp-muted">YouTube: {yt.error}{/not been used|disabled/i.test(String(yt.error))
        ? " - the YouTube Analytics API has to be switched on once in Google Cloud (the project that holds the YouTube connection → APIs → YouTube Analytics API → Enable)." : ''}</p>}
      {tt && !tt.ok && <p className="cp-muted">TikTok: {tt.error}</p>}
      <p className="cp-muted">Instagram and Facebook do not tell apps which views came from search - their search counts show only inside the Instagram and Facebook apps.</p>
      {yt && yt.ok && yt.sources && yt.sources.length > 0 && (
        <p className="cp-muted">YouTube, all views: {yt.sources.slice(0, 6).map((x) => (SOURCES_YT[x.type] || x.type) + ' ' + fmtN(x.views)).join(' · ')}</p>
      )}
      {yt && yt.ok && yt.terms && yt.terms.length > 0 && (
        <div>
          <div className="cp-muted" style={{ marginBottom: 4 }}>What people searched on YouTube before watching our videos:</div>
          <div className="cp-tags">{yt.terms.map((t) => <span className="cp-tag" key={t.term}>{t.term} · {fmtN(t.views)}</span>)}</div>
        </div>
      )}
      {yt && yt.ok && yt.terms_error && <p className="cp-muted">YouTube search terms: {yt.terms_error}</p>}
    </div>
  );
}

function Words({ onChanged }) {
  const [words, setWords] = useState(null);
  const [view, setView] = useState('active');
  const [lang, setLang] = useState('all');
  const [draft, setDraft] = useState({ term: '', language: 'en', topic: '' });
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(() => {
    api.get('/api/seo/words?status=' + view)
      .then((r) => { setWords(r.data.words); setError(null); })
      .catch((e) => setError(e.response?.data?.error || e.message));
  }, [view]);
  useEffect(load, [load]);

  const act = async (id, fn, msg) => {
    setBusy(id); setError(null); setNotice(null);
    try {
      await fn();
      if (msg) setNotice(msg);
      load();
      if (onChanged) onChanged();
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setBusy(0);
    }
  };

  const add = () => act(-1, async () => {
    await api.post('/api/seo/words', draft);
    setDraft({ term: '', language: draft.language, topic: '' });
  }, 'Added - it is offered first wherever it fits.');

  const shown = (words || []).filter((w) => lang === 'all' || w.language === lang);
  return (
    <div className="cp-card">
      <h3>Search words</h3>
      <p className="cp-muted" style={{ marginTop: 0 }}>
        The words people type when they look for food like ours. The caption writer gets the ones that fit each new video;
        the score counts only what is measured (how our posts with the word did, views YouTube search brought) - never a guessed search volume.
      </p>
      <div className="cp-content-actions" style={{ flexWrap: 'wrap', marginBottom: 8 }}>
        {[['active', 'In use'], ['muted', 'Muted'], ['all', 'All']].map(([v, l]) => (
          <button key={v} className={'cp-btn small' + (view === v ? '' : ' ghost')} onClick={() => setView(v)}>{l}</button>
        ))}
        <span className="cp-muted">·</span>
        {[['all', 'All languages']].concat(Object.entries(LANG)).map(([v, l]) => (
          <button key={v} className={'cp-btn small' + (lang === v ? '' : ' ghost')} onClick={() => setLang(v)}>{l}</button>
        ))}
      </div>
      <ErrorBox error={error} />
      {notice && <p className="cp-muted">{notice}</p>}
      {words === null ? <Loading /> : shown.length === 0 ? (
        <p className="cp-muted">{view === 'muted' ? 'No muted words.' : 'No search words yet - press "Find search words" above.'}</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="cp-table">
            <thead>
              <tr><th>Search word</th><th>For</th><th>Evidence</th><th>Score</th><th>Where from</th><th /></tr>
            </thead>
            <tbody>
              {shown.map((w) => (
                <tr key={w.id} style={{ opacity: w.status === 'muted' ? 0.6 : 1 }}>
                  <td dir="auto">
                    <strong>{w.term}</strong>{w.pinned ? ' 📌' : ''}
                    <div className="cp-muted">{LANG[w.language] || w.language}{w.platforms ? ' · ' + w.platforms.map((p) => PF[p] || p).join(', ') : ''}</div>
                    {w.claim && <div className="cp-muted">a claim - never offered for captions</div>}
                  </td>
                  <td className="cp-muted">{w.topic || w.kind}</td>
                  <td><Evidence w={w} /></td>
                  <td>
                    <strong>{w.score}</strong>
                    <div><span className={'cp-pill ' + (w.confidence === 'measured' ? 'ok' : 'warn')}>{w.confidence}</span></div>
                  </td>
                  <td className="cp-muted" title={w.reason || ''}>{SOURCE[w.source] || w.source}</td>
                  <td>
                    <div className="cp-content-actions" style={{ flexWrap: 'wrap' }}>
                      <button className="cp-btn small ghost" disabled={busy === w.id}
                        onClick={() => act(w.id, () => api.put('/api/seo/words/' + w.id, { pinned: !w.pinned }), w.pinned ? 'Unpinned.' : 'Pinned - offered first where it fits.')}>
                        {w.pinned ? 'Unpin' : 'Pin'}
                      </button>
                      <button className="cp-btn small ghost" disabled={busy === w.id}
                        onClick={() => act(w.id, () => api.put('/api/seo/words/' + w.id, { status: w.status === 'muted' ? 'active' : 'muted' }),
                          w.status === 'muted' ? 'In use again.' : 'Muted - never offered again.')}>
                        {w.status === 'muted' ? 'Use again' : 'Mute'}
                      </button>
                      {w.source === 'owner' && (
                        <ConfirmButton className="cp-btn small ghost" disabled={busy === w.id} label="Delete" confirmLabel="Delete it?"
                          onConfirm={() => act(w.id, () => api.delete('/api/seo/words/' + w.id), 'Deleted.')} />
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ marginTop: 12 }}>
        <div className="cp-muted">Add your own search word (for example one that is true for Sam's but the agent may not claim by itself):</div>
        <div className="cp-content-actions" style={{ flexWrap: 'wrap', marginTop: 4 }}>
          <input type="text" dir="auto" maxLength={120} placeholder='e.g. "falafel tbilisi"' value={draft.term}
            onChange={(e) => setDraft({ ...draft, term: e.target.value })} />
          <select value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value })}>
            {Object.entries(LANG).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <input type="text" maxLength={120} placeholder="shows (English): e.g. falafel" value={draft.topic}
            onChange={(e) => setDraft({ ...draft, topic: e.target.value })} />
          <button className="cp-btn small" disabled={busy === -1 || !draft.term.trim()} onClick={add}>Add</button>
        </div>
      </div>
    </div>
  );
}

function Profiles({ p }) {
  const [copied, setCopied] = useState(null);
  if (!p) {
    return (
      <div className="cp-card">
        <h3>Profiles &amp; website</h3>
        <p className="cp-muted">Not checked yet - press "Check profiles" above.</p>
      </div>
    );
  }
  const copy = async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
    } catch {
      setCopied('fail');
    }
  };
  const byPf = {};
  for (const c of p.checks || []) (byPf[c.platform] = byPf[c.platform] || []).push(c);
  return (
    <div className="cp-card">
      <h3>Profiles &amp; website</h3>
      <p className="cp-muted" style={{ marginTop: 0 }}>
        Checked {fmtWhen(p.at)}. Profile names, bios and descriptions are what platform search reads first. The agent never changes
        an account - copy a suggestion and paste it in the app yourself.
      </p>
      {Object.entries(byPf).map(([pf, list]) => (
        <div key={pf} style={{ marginBottom: 6 }}>
          <strong>{PF[pf] || pf}</strong>
          {list.map((c, i) => <div key={i} className="cp-muted">{c.ok ? '✓' : '✗'} {c.text}</div>)}
        </div>
      ))}
      {(p.items || []).length > 0 && (
        <div style={{ marginTop: 10 }}>
          <strong>Suggestions</strong>
          {p.items.map((it, i) => {
            const key = 'i' + i;
            return (
              <div className="cp-post-row" key={key}>
                <div className="cp-content-head">
                  <span>{PF[it.platform] || it.platform} · {it.field}</span>
                  <button className="cp-btn small ghost" onClick={() => copy(key, it.suggested)}>{copied === key ? 'Copied' : 'Copy'}</button>
                </div>
                <p className="cp-caption" dir="auto" style={{ whiteSpace: 'pre-wrap' }}>{it.suggested}</p>
                <div className="cp-muted">{it.why}</div>
              </div>
            );
          })}
          {copied === 'fail' && <p className="cp-muted">Could not copy automatically - press and hold the text to copy it.</p>}
        </div>
      )}
    </div>
  );
}

export function SearchSeo() {
  const [s, setS] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(null);
  const [cap, setCap] = useState('');
  const [wordsKey, setWordsKey] = useState(0);

  const load = useCallback(() => api.get('/api/seo')
    .then((r) => { setS(r.data); setError(null); })
    .catch((e) => setError(e.response?.status === 404
      ? 'The server has not been updated yet - this page starts working after the next deploy.'
      : (e.response?.data?.error || e.message))), []);
  useEffect(() => { load(); }, [load]);
  // While a run works in the background, look again every 5 seconds.
  useEffect(() => {
    if (!s || !s.running) return undefined;
    const t = setTimeout(() => { load().then(() => setWordsKey((k) => k + 1)); }, 5000);
    return () => clearTimeout(t);
  }, [s, load]);

  const setting = async (key, value, msg) => {
    setBusy(key); setError(null); setNotice(null);
    try {
      await api.put('/api/settings', { key, value: String(value) });
      setNotice(msg);
      await load();
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setBusy(null);
    }
  };

  const runNow = async (kind) => {
    setBusy(kind); setError(null); setNotice(null);
    try {
      await api.post('/api/seo/run', { kind });
      setNotice('Started - this page updates when it is done.');
      await load();
    } catch (e) {
      setError(e.response?.data?.error || e.message);
    } finally {
      setBusy(null);
    }
  };

  if (error && !s) return <ErrorBox error={error} />;
  if (!s) return <Loading />;
  const st = s.settings || {};
  const last = s.last || {};
  const loc = s.profiles && s.profiles.ig_location;

  return (
    <div>
      <div className="cp-card">
        <h3 style={{ marginTop: 0 }}>Search &amp; SEO</h3>
        <p className="cp-muted" style={{ margin: '4px 0' }}>
          People find food videos on TikTok, Instagram and YouTube by searching, and those searches read captions, titles and profiles.
          This agent keeps the words people search for (English, Georgian, Russian, Arabic), gives the caption writer the ones that fit each
          new video, and shows where views come from. It never posts, approves or changes an account - every post still waits for your OK.
        </p>
        <Switch label="Search & SEO agent on" value={st.enabled} disabled={busy === 'seo_enabled'}
          onChange={(v) => setting('seo_enabled', v, v ? 'Switched on.' : 'Switched off - nothing else changes.')} />
        <Switch label="Search words in new captions" hint="the writer works the fitting words in naturally; you still see and approve every caption"
          value={st.captionWords} disabled={!st.enabled || busy === 'seo_caption_words'}
          onChange={(v) => setting('seo_caption_words', v, v ? 'New captions get search words.' : 'New captions are written as before.')} />
        <Switch label="YouTube search tags" hint="hidden tags on each new YouTube upload, shown on its review card; if YouTube refuses them the video goes without"
          value={st.youtubeTags} disabled={!st.enabled || busy === 'seo_youtube_tags'}
          onChange={(v) => setting('seo_youtube_tags', v, v ? 'New YouTube posts get search tags (shown on the card).' : 'No more YouTube tags.')} />
        <Switch label="Sam's location on Instagram posts"
          hint={loc ? 'tags new Instagram posts with "' + loc.name + '" (the Facebook Page\'s address), shown on the card; if Instagram refuses it the post goes without'
            : 'needs the Facebook Page to have its address - press "Check profiles" first'}
          value={st.igLocation} disabled={!st.enabled || busy === 'seo_ig_location' || (!loc && !st.igLocation)}
          onChange={(v) => setting('seo_ig_location', v, v ? 'New Instagram posts get the location tag (shown on the card).' : 'No more location tags.')} />
        <div className="cp-content-actions" style={{ flexWrap: 'wrap', marginTop: 8 }}>
          <span className="cp-muted">Claude calls for search work this month: <strong>{s.ai.calls}</strong> of</span>
          <input type="number" min={0} max={100} style={{ width: 64 }} value={cap === '' ? s.ai.cap : cap} onChange={(e) => setCap(e.target.value)} />
          <button className="cp-btn small ghost" disabled={cap === '' || Number(cap) === s.ai.cap || busy === 'seo_monthly_ai_calls'}
            onClick={() => setting('seo_monthly_ai_calls', cap, 'Saved.').then(() => setCap(''))}>Save limit</button>
        </div>
      </div>

      <div className="cp-card">
        <h3>Runs</h3>
        {s.running && <p><span className="cp-pill warn">Working: {s.running}</span></p>}
        {RUNS.map((r) => (
          <div className="cp-content-actions" key={r.kind} style={{ flexWrap: 'wrap', margin: '6px 0' }}>
            <button className="cp-btn small" disabled={!st.enabled || !!s.running || busy === r.kind} onClick={() => runNow(r.kind)}>{r.label}</button>
            <span className="cp-muted">
              {r.what}. Last: {fmtWhen(last[r.kind] && last[r.kind].at)}
              {last[r.kind] ? ' - ' + (last[r.kind].ok ? '' : 'did not finish: ') + last[r.kind].summary : ''}
            </span>
          </div>
        ))}
        {s.menu && s.menu.ok && <p className="cp-muted">Menu read from sams.ge: {s.menu.items} dishes in {s.menu.categories} sections - search words only for food that is on it.</p>}
        <ErrorBox error={error} />
        {notice && <p className="cp-muted">{notice}</p>}
      </div>

      <SearchTraffic s={s} />

      <Words key={wordsKey} onChanged={load} />

      <div className="cp-card">
        <h3>Videos worth filming</h3>
        {(s.ideas || []).length === 0 ? (
          <p className="cp-muted">No ideas yet - they come with "Find search words".</p>
        ) : s.ideas.map((i, n) => (
          <div className="cp-post-row" key={n}>
            <strong>{i.title}</strong> <span className="cp-muted" dir="auto">· people search "{i.term}"</span>
            <p className="cp-caption" style={{ margin: '4px 0' }}>{i.what_to_film}</p>
            <div className="cp-muted">{i.why}</div>
          </div>
        ))}
        <p className="cp-muted">Upload what you film to the Media Library as usual - the autopilot does the rest, and you approve every post.</p>
      </div>

      <Profiles p={s.profiles} />
    </div>
  );
}
