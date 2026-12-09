// Sam's own TikTok videos, fetched on THIS PC without TikTok's logo
// (owner 2026-12-09: "when harvesting from tiktok it asks me to upload the
// saved video, i do not have the saved video ... find a work around ... so
// that i get the video without the tiktok watermarks").
//
// Why the PC and not the server: TikTok's business connection hands apps only
// the post link, and the server that holds that connection must not take the
// file any other way (it could cost the connection - services/harvest.js).
// This PC fetches the PUBLIC post anonymously (no TikTok login), the way a
// browser plays it, with yt-dlp: TikTok's playback copy carries no logo; only
// its "Save video" copy has one (that format is never taken here).
//
// Needs Python with yt-dlp on this PC (python -m pip install -U yt-dlp).
// PYTHON_BIN in video/.env picks another Python. ffmpeg comes with Remotion.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 58 * 1024 * 1024; // the server takes uploads up to 60 MB

// Where the fetched copies stay on this PC (FETCH_DIR in video/.env), with list.csv.
export function fetchDir() {
  return path.resolve(process.env.FETCH_DIR || path.join('D:', path.sep, 'TikTok', 'samspizzaltd'));
}

const csvCell = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""').replace(/\r?\n/g, ' ') + '"';
export function addToList(dir, row) {
  const list = path.join(dir, 'list.csv');
  if (!fs.existsSync(list)) fs.writeFileSync(list, '﻿date,tiktok_id,views,file,size_mb,resolution,library_media,caption\n');
  fs.appendFileSync(list, [row.date, row.id, row.views, row.file, row.sizeMb, row.resolution, row.media, row.caption].map(csvCell).join(',') + '\n');
}

// Only a TikTok post link whose video id is the job's id - nothing else ever
// reaches yt-dlp's command line.
export function tiktokLink(url, id) {
  const u = String(url || '').split('?')[0];
  const m = /^https:\/\/www\.tiktok\.com\/@([A-Za-z0-9._]{2,30})\/video\/(\d{5,30})$/.exec(u);
  return m && m[2] === String(id) ? u : null;
}

function run(cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const why = String(stderr || '').trim().split('\n').filter(Boolean).pop() || err.message;
        reject(new Error(why.slice(0, 300)));
      } else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

const isH264 = (f) => /^(h264|avc)/i.test(String(f.vcodec || ''));

// The copy to take: the sharpest one without the logo; at the same size the
// H.264 one (every player and platform reads it), then the higher bitrate.
export function pickFormat(formats) {
  const ok = (formats || []).filter((f) => f && f.format_id && f.vcodec && f.vcodec !== 'none' &&
    f.format_id !== 'download' && !/watermark/i.test(String(f.format_note || '') + ' ' + String(f.format_id)));
  ok.sort((a, b) => (b.height || 0) - (a.height || 0) || (isH264(b) ? 1 : 0) - (isH264(a) ? 1 : 0) || (b.tbr || 0) - (a.tbr || 0));
  return ok[0] || null;
}

// Fetch one video. Returns { file, bytes, width, height, codec, format, date }.
// dir = where the copy is kept (named <date>_<id>.mp4).
export async function fetchTiktok({ url, id, python = process.env.PYTHON_BIN || 'python', ffmpeg, dir, log = () => {} }) {
  const link = tiktokLink(url, id);
  if (!link) throw new Error('Not a TikTok post link of video ' + id);
  fs.mkdirSync(dir, { recursive: true });
  // -E -P: no environment tweaks, and never import Python files from the current folder
  const py = ['-E', '-P', '-m', 'yt_dlp', '--no-playlist', '--no-warnings', '--socket-timeout', '30'];
  let info;
  try {
    info = JSON.parse((await run(python, py.concat(['-J', link]), 120e3)).stdout);
  } catch (err) {
    if (/No module named yt_dlp|not recognized|ENOENT/i.test(err.message)) {
      throw new Error('yt-dlp is not installed on this PC - run: python -m pip install -U yt-dlp');
    }
    throw new Error('TikTok did not give the video: ' + err.message + ' (if this keeps happening: python -m pip install -U yt-dlp)');
  }
  const pick = pickFormat(info.formats);
  if (!pick) throw new Error('TikTok offered no copy without its logo');
  const date = /^\d{8}$/.test(String(info.upload_date || '')) ? info.upload_date.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : 'undated';
  const base = path.join(dir, date + '_' + id);
  const src = base + '.src.' + (pick.ext || 'mp4');
  await run(python, py.concat(['--no-part', '--force-overwrites', '-f', pick.format_id, '-o', src, link]), 300e3);
  if (!fs.existsSync(src) || fs.statSync(src).size < 10000) throw new Error('The download came back empty');
  log('got ' + pick.format_id + ' (' + (pick.width || '?') + 'x' + (pick.height || '?') + ', ' + pick.vcodec + ')');

  // H.264 for every player (TikTok often serves H.265 at the best size)
  const out = base + '.mp4';
  let file = src;
  let converted = false;
  if (!isH264(pick) && ffmpeg) {
    for (const crf of ['20', '26']) {
      try {
        await run(ffmpeg, ['-v', 'error', '-y', '-i', src, '-c:v', 'libx264', '-preset', 'medium', '-crf', crf,
          '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-c:a', 'copy', out], 600e3);
        file = out;
        converted = true;
        if (fs.statSync(out).size <= MAX_BYTES) break;
      } catch (err) {
        log('could not make an H.264 copy (' + err.message + ') - keeping TikTok\'s');
        file = src;
        converted = false;
        break;
      }
    }
  }
  if (file === src) {
    fs.renameSync(src, out);
    file = out;
  } else {
    fs.rmSync(src, { force: true });
  }
  const bytes = fs.statSync(file).size;
  if (bytes > MAX_BYTES) throw new Error('The video is ' + Math.round(bytes / 1048576) + ' MB - over the 60 MB upload limit');
  return { file, bytes, width: pick.width || null, height: pick.height || null, codec: converted ? 'h264' : pick.vcodec, format: pick.format_id, date };
}
