const express = require('express');
const reposts = require('../services/reposts');

// Reposts (services/reposts.js) - JWT only, mounted under /api.
const router = express.Router();

// GET /api/reposts - is there new material, how many past videos did well,
// which go back into review next, what the last look did.
router.get('/reposts', async (req, res) => {
  try {
    res.json(await reposts.status());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/reposts/run - look now instead of within 10 minutes. Same rules:
// only while there is no new material, only into the owner's review.
router.post('/reposts/run', async (req, res) => {
  const r = await reposts.tick({ manual: true });
  res.json(r);
});

module.exports = router;
