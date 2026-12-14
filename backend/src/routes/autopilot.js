const express = require('express');
const db = require('../database/db');
const autopilot = require('../services/autopilot');
const scheduler = require('../services/scheduler');
const montage = require('../services/montage');

// Master switch + autopilot status for the dashboard, and the owner's
// per-video controls. All JWT-protected (mounted under /api).

const router = express.Router();

// GET /api/autopilot - is the system on, and what is it doing
router.get('/autopilot', async (req, res) => {
  try {
    res.json(await autopilot.status(scheduler.status()));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/autopilot {enabled: true|false} - the master switch
router.put('/autopilot', async (req, res) => {
  const b = req.body || {};
  if (typeof b.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false' });
  const ok = await autopilot.setOn(b.enabled);
  if (!ok) return res.status(503).json({ error: 'Database unavailable - the switch did not change' });
  res.json(await autopilot.status(scheduler.status()));
});

// GET /api/prep - preparation state of every library video
router.get('/prep', async (req, res) => {
  const rows = await autopilot.listPreps();
  if (rows === null) return res.status(503).json({ error: 'Database unavailable' });
  const left = await autopilot.handStaged();
  // Videos the autopilot leaves alone: already posted / on their way, or dropped.
  res.json({ preps: rows, left_alone: left });
});

// POST /api/prep/analysis - the render worker reports what it measured.
// Frames arrive base64-encoded, so this route has its own larger body limit
// (the global JSON parser skips it - see index.js).
router.post('/prep/analysis', express.json({ limit: '5mb' }), async (req, res) => {
  const r = await autopilot.saveAnalysis(req.body || {});
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.status(r.status).json(r.body);
});

// POST /api/prep/:mediaId/again {sound: 'own'|'rotate'|undefined}
router.post('/prep/:mediaId/again', async (req, res) => {
  const id = Number(req.params.mediaId);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid video id' });
  const sound = req.body && req.body.sound;
  if (sound !== undefined && sound !== 'own' && sound !== 'rotate') {
    return res.status(400).json({ error: 'sound must be "own" or "rotate"' });
  }
  const r = await autopilot.prepareAgain(id, sound);
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json(r.body);
});

// POST /api/prep/:mediaId/make {sound_id?, caption?, platforms?} - the owner
// makes a video himself with what he uploaded: one of his sounds under it
// (its own sound muted) and/or his own caption on the platforms he ticked
// (the Stage form). Back in his review queue when ready (autopilot.makeWith).
router.post('/prep/:mediaId/make', async (req, res) => {
  const id = Number(req.params.mediaId);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid video id' });
  const b = req.body || {};
  const r = await autopilot.makeWith(id, { soundId: b.sound_id, caption: b.caption, platforms: b.platforms });
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json(r.body);
});

// POST /api/prep/:mediaId/new-sounds - a montage gets new music and a new
// Instagram track (same cut and text) and comes back for review (montage.js).
// {music: 'upbeat'}: only the music changes, to an upbeat track.
router.post('/prep/:mediaId/new-sounds', async (req, res) => {
  const id = Number(req.params.mediaId);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid video id' });
  const music = req.body && req.body.music;
  if (music !== undefined && music !== 'upbeat') return res.status(400).json({ error: 'music must be "upbeat" (or left out)' });
  const r = await montage.newSounds(id, { upbeat: music === 'upbeat' });
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json(r.body);
});

// POST /api/prep/:mediaId/use-pair {pair: 1|2} - re-render the same edit
// with another of the writer's hook + end-line pairs.
router.post('/prep/:mediaId/use-pair', async (req, res) => {
  const id = Number(req.params.mediaId);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid video id' });
  const r = await autopilot.usePair(id, req.body && req.body.pair);
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json(r.body);
});

// POST /api/prep/:mediaId/daypart {daypart: 'morning'|'evening'} - the owner
// moves a video waiting for review to the other part of the day (its posting
// windows and its Instagram track - autopilot.moveDaypart).
router.post('/prep/:mediaId/daypart', async (req, res) => {
  const id = Number(req.params.mediaId);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid video id' });
  const r = await autopilot.moveDaypart(id, req.body && req.body.daypart);
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json(r.body);
});

// PUT /api/media/:id/post-as {as: 'as_is'|'montage'} - the owner's button for
// one video: posted on its own as he made it, or into a montage
// (autopilot.setPostAs, 13 Dec 2026).
router.put('/media/:id/post-as', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid video id' });
  const r = await autopilot.setPostAs(id, req.body && req.body.as);
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json(r.body);
});

// POST /api/prep/:mediaId/skip - never prepare or post this video
router.post('/prep/:mediaId/skip', async (req, res) => {
  const id = Number(req.params.mediaId);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid video id' });
  const r = await autopilot.skip(id);
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json(r.body);
});

// PUT /api/media/:id/circulate {on: true|false} - put a sound in or out of
// the circulation.
router.put('/media/:id/circulate', async (req, res) => {
  const on = req.body && req.body.on;
  if (typeof on !== 'boolean') return res.status(400).json({ error: 'on must be true or false' });
  const r = await db.query("UPDATE media SET circulate = ? WHERE id = ? AND kind = 'sound'", [on ? 1 : 0, req.params.id]);
  if (r === null) return res.status(503).json({ error: 'Database unavailable' });
  if (!r.affectedRows) return res.status(404).json({ error: 'Not a sound in the library' });
  res.json({ ok: true, circulate: on });
});

module.exports = router;
