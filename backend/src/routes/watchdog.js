const express = require('express');
const watchdog = require('../services/watchdog');

// The Auditor and the Manager (services/watchdog.js).

// Public, no details: the outside watcher on GitHub asks "are you alive?".
const publicRouter = express.Router();
publicRouter.get('/status/watchdog', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(watchdog.publicStatus());
});

// JWT-only (mounted after verifyToken).
const apiRouter = express.Router();

// GET /api/watchdog - what it found, what it texted, the last daily report
apiRouter.get('/watchdog', (req, res) => res.json(watchdog.status()));

// POST /api/watchdog/run - one round now (it may text the owner, as any round may)
apiRouter.post('/watchdog/run', async (req, res) => {
  try {
    res.json(await watchdog.runNow());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/watchdog/test-text - one test text to the owner (at most every 10 min)
apiRouter.post('/watchdog/test-text', async (req, res) => {
  const r = await watchdog.testText();
  res.status(r.ok ? 200 : 502).json(r);
});

module.exports = { publicRouter, apiRouter };
