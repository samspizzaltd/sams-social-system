const express = require('express');
const seo = require('../services/seo');

// Search & SEO agent (services/seo.js) - JWT only, mounted under /api.
// Reads, the search word list, and "Run now". Nothing here posts, approves or
// changes an account.
const router = express.Router();

const send = (res, r) => res.status(r.status).json(r.error ? { error: r.error } : Object.assign({ ok: true }, r));

// GET /api/seo - switches, the last runs, where views come from, profile and
// website checks, video ideas, Claude calls this month.
router.get('/seo', async (req, res) => {
  try {
    res.json(await seo.status());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/seo/words?status=active|muted|all - the search word bank with the
// evidence behind each word.
router.get('/seo/words', async (req, res) => {
  try {
    const words = await seo.listWords(String(req.query.status || 'active'));
    if (words === null) return res.status(503).json({ error: 'Database unavailable' });
    res.json({ words });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/seo/words {term, language?, topic?} - the owner's own search word
// (always offered first where it fits).
router.post('/seo/words', async (req, res) => {
  try {
    send(res, await seo.addWord(req.body || {}));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/seo/words/:id {pinned?, status?: active|muted, topic?}
router.put('/seo/words/:id', async (req, res) => {
  try {
    send(res, await seo.updateWord(Number(req.params.id), req.body || {}));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/seo/words/:id - only words the owner added; the agent's are muted.
router.delete('/seo/words/:id', async (req, res) => {
  try {
    send(res, await seo.removeWord(Number(req.params.id)));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/seo/run {kind: search|keywords|profiles} - runs in the background;
// the page reads the result from GET /api/seo.
router.post('/seo/run', (req, res) => {
  send(res, seo.runNow(String((req.body && req.body.kind) || '')));
});

module.exports = router;
