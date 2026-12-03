const express = require('express');
const fleet = require('../services/fleet');

// Agent Fleet status lights (services/fleet.js). JWT-only (mounted after
// verifyToken). Read-only: it reports, it never changes anything.
const router = express.Router();

// GET /api/fleet - every part of the system with its light, grouped by phase.
// ?fresh=1 skips the 10 s cache (the panel's Refresh button).
router.get('/fleet', async (req, res) => {
  try {
    res.json(await fleet.report({ fresh: req.query.fresh === '1' }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
