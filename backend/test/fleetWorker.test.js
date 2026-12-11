// node --test backend/test   (no network, no database: db.query is faked)
// The PC render worker's light on the Agent Fleet page. The worker checks in
// only between batches, so a long batch must not read as "Offline" (12 Dec:
// red mid-batch, and red is texted to the owner).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const MIN = 60e3;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 12, 8, 0); // 12 Dec 12:00 Tbilisi

let jobs = {};
const dbFile = require.resolve(path.join(__dirname, '..', 'src', 'database', 'db'));
require.cache[dbFile] = {
  id: dbFile, filename: dbFile, loaded: true,
  exports: {
    query: async (sql) => {
      if (/status = 'queued'/.test(sql)) return [{ n: jobs.queued || 0, oldest: jobs.oldest || null }];
      if (/status = 'rendering'/.test(sql)) return [{ n: jobs.rendering || 0, latest: jobs.startedAt || null }];
      if (/status = 'failed'/.test(sql)) return [{ n: jobs.failed || 0, last_id: jobs.failed ? 361 : null }];
      if (/WHERE id = \?/.test(sql)) return [{ template: 'MagicCut', error: 'fetch failed' }];
      return [];
    }
  }
};
const fleet = require('../src/services/fleet');

async function light(seenS, j) {
  jobs = j || {};
  return fleet._workerAgent({ ap: { worker_last_seen_s: seenS }, now: NOW, uptime: 10 * HOUR });
}

test('checked in a minute ago: online', async () => {
  const a = await light(60, { queued: 0 });
  assert.strictEqual(a.light, 'green');
  assert.match(a.status, /^Online - checked in 60 s ago$/);
});

test('mid-batch (last check-in 15 min ago, a job started 4 min ago): busy, not offline', async () => {
  const a = await light(900, { queued: 5, oldest: NOW - 2 * HOUR, rendering: 1, startedAt: NOW - 4 * MIN });
  assert.strictEqual(a.light, 'green');
  assert.match(a.status, /^Busy - working on a video it started 4 min ago$/);
  assert.ok(a.details.includes('5 jobs waiting, 1 in progress'));
});

test('a job marked in progress 45 min ago and no check-in: offline (the worker died mid-job)', async () => {
  const a = await light(3000, { queued: 5, oldest: NOW - 2 * HOUR, rendering: 1, startedAt: NOW - 45 * MIN });
  assert.strictEqual(a.light, 'red');
  assert.match(a.status, /^Offline - 5 jobs waiting for it since /);
});

test('PC off: nothing in progress, jobs waiting for over 10 minutes: offline, red', async () => {
  const a = await light(2 * 86400, { queued: 3, oldest: NOW - 30 * MIN });
  assert.strictEqual(a.light, 'red');
  assert.match(a.action, /START_WORKER\.bat/);
});

test('busy, but a job failed in the last day: amber with the error', async () => {
  const a = await light(900, { queued: 2, oldest: NOW - HOUR, rendering: 1, startedAt: NOW - 2 * MIN, failed: 1 });
  assert.strictEqual(a.light, 'amber');
  assert.match(a.status, /^1 job failed in the last 24 hours: fetch failed$/);
});
