const express = require('express');
const housekeeping = require('../services/housekeeping');

// Storage housekeeping (services/housekeeping.js) - JWT only, mounted under /api.
const router = express.Router();

// GET /api/housekeeping - the settings, what is stored, the last look and
// what a look now would remove (nothing is removed by asking).
router.get('/housekeeping', async (req, res) => {
  try {
    res.json(await housekeeping.status());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/housekeeping/run {apply: true} - look now and remove what the
// rules say; without apply: true only the list of what would go.
router.post('/housekeeping/run', async (req, res) => {
  const apply = !!(req.body && req.body.apply === true);
  res.json(await housekeeping.tick(apply ? { manual: true } : { dryRun: true }));
});

module.exports = router;
