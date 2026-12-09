// Fetch the TikTok videos the harvest listed "to save and upload", without
// TikTok's logo, and upload them for the owner (tiktok-fetch.mjs says why
// this runs on the PC). The same upload as the panel's "Upload saved video":
// the video goes into the library and waits for review; nothing is posted.
//
// Usage (in video/):
//   node fetch-harvest.mjs              fetch + upload everything listed
//   node fetch-harvest.mjs --dry        fetch only, keep the files, upload nothing
//   node fetch-harvest.mjs --only=ID    just that TikTok video
//
// Copies are kept in FETCH_DIR (video/.env; default D:\TikTok\samspizzaltd)
// with list.csv. The PC video worker does the same by itself for every new
// harvest (job "Fetch").

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { fetchTiktok, fetchDir, addToList } from './tiktok-fetch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(HERE, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const API = (process.env.API_URL || 'https://api.sams-social-system.sams.ge').replace(/\/$/, '');
const FETCH_DIR = fetchDir();

export function findFfmpeg() {
  try {
    const require2 = createRequire(import.meta.url);
    const dir = path.dirname(require2.resolve('@remotion/compositor-win32-x64-msvc/package.json', {
      paths: [path.dirname(require2.resolve('@remotion/renderer/package.json'))]
    }));
    const f = path.join(dir, 'ffmpeg.exe');
    return fs.existsSync(f) ? f : null;
  } catch {
    return null;
  }
}

// The same upload the panel makes (POST /api/harvest/upload).
export async function uploadHarvest(api, token, file, id) {
  const form = new FormData();
  form.append('platform', 'tiktok');
  form.append('id', String(id));
  form.append('via', 'pc');
  form.append('file', await fs.openAsBlob(file, { type: 'video/mp4' }), path.basename(file));
  const r = await fetch(api + '/api/harvest/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form });
  const body = await r.json().catch(() => ({}));
  if (r.status === 409) return { already: true, error: body.error };
  if (!r.ok) throw new Error('upload refused: HTTP ' + r.status + ' ' + (body.error || ''));
  return body;
}

async function main() {
  const dry = process.argv.includes('--dry');
  const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7) || null;
  const lr = await fetch(API + '/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: process.env.OWNER_EMAIL, password: process.env.OWNER_PASSWORD })
  });
  if (!lr.ok) throw new Error('login failed: HTTP ' + lr.status);
  const token = (await lr.json()).token;
  const st = await (await fetch(API + '/api/harvest/status', { headers: { Authorization: 'Bearer ' + token } })).json();
  const items = (st.manual || []).filter((m) => m.platform === 'tiktok' && (!only || m.id === only));
  if (!items.length) {
    console.log('Nothing to fetch: the harvest lists no TikTok video right now (run a harvest in the panel first).');
    return;
  }
  const ffmpeg = findFfmpeg();
  console.log((dry ? 'DRY RUN - ' : '') + items.length + ' TikTok video(s) to fetch into ' + FETCH_DIR + (ffmpeg ? '' : ' (no ffmpeg: H.265 copies stay H.265)'));
  let ok = 0;
  for (const [i, it] of items.entries()) {
    const tag = '[' + (i + 1) + '/' + items.length + '] ' + it.id + ' (' + it.views + ' views)';
    try {
      const f = await fetchTiktok({ url: it.permalink, id: it.id, ffmpeg, dir: FETCH_DIR, log: (m) => console.log('   ' + m) });
      const mb = Math.round(f.bytes / 104857.6) / 10;
      let media = '';
      if (!dry) {
        const up = await uploadHarvest(API, token, f.file, it.id);
        media = up.already ? 'already in the library' : '#' + up.media_id;
      }
      addToList(FETCH_DIR, { date: f.date, id: it.id, views: it.views, file: path.basename(f.file), sizeMb: mb, resolution: (f.width || '?') + 'x' + (f.height || '?') + ' ' + f.codec, media, caption: it.caption || it.title });
      console.log(tag + ': ' + path.basename(f.file) + ', ' + mb + ' MB, ' + (f.width || '?') + 'x' + (f.height || '?') + ' ' + f.codec + (dry ? '' : ' -> library ' + media));
      ok++;
    } catch (err) {
      console.log(tag + ': FAILED - ' + err.message);
    }
    if (i < items.length - 1) await new Promise((r) => setTimeout(r, 4000)); // gentle with TikTok
  }
  console.log('done: ' + ok + ' of ' + items.length + (dry ? ' fetched (nothing uploaded)' : ' fetched and uploaded'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error('stopped: ' + err.message); process.exit(1); });
}
