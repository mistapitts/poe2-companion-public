'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');

const { createExchangeHistory, finishedHour } = require('../hub/ggg-exchange-history');

test('Opus R2 P3-2: cold-start 404 honors 60s unpublished retry pause (5 rapid calls = 1 fetch, retries after 60s)', async () => {
  let nowMs = Date.UTC(2026, 11, 27, 10, 15, 0);
  let calls = 0;
  let should404 = true;

  const getHistory = createExchangeHistory({
    now: () => nowMs,
    fetchImpl: async () => {
      calls += 1;
      if (should404) return new Response(null, { status: 404 });
      return new Response(JSON.stringify({
        markets: [{ league: 'Conquerors of Wraeclast', volume_traded: { divine: 2, exalted: 240 } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  // 5 rapid cold-start calls within 60s must only fire ONE upstream fetch
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(
      getHistory('Conquerors of Wraeclast', { forceRefresh: i === 2 }),
      /has not been published yet/
    );
    nowMs += 5_000;
  }
  assert.equal(calls, 1, 'Expected only 1 upstream fetch during cold-start 60s unpublished pause');

  // At 59s elapsed total (25s + 34s = 59s), still paused
  nowMs += 34_000;
  await assert.rejects(getHistory('Conquerors of Wraeclast'), /has not been published yet/);
  assert.equal(calls, 1);

  // At 60s elapsed, retry is allowed and succeeds
  nowMs += 1_000;
  should404 = false;
  const result = await getHistory('Conquerors of Wraeclast');
  assert.equal(calls, 2);
  assert.equal(result.divineExaltedRate, 120);
  assert.equal(result.cached, false);
});

test('Opus R2 P3-2: cold-start empty end-of-stream reply also honors 60s unpublished retry pause', async () => {
  let nowMs = Date.UTC(2026, 11, 27, 14, 10, 0);
  let calls = 0;

  const getHistory = createExchangeHistory({
    now: () => nowMs,
    fetchImpl: async () => {
      calls += 1;
      const hour = finishedHour(nowMs);
      return new Response(JSON.stringify({ markets: [], next_change_id: hour }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(getHistory('Conquerors of Wraeclast'), /has not been published yet/);
    nowMs += 2_000;
  }
  assert.equal(calls, 1);

  // Advance past 60s -> retries once
  nowMs += 60_000;
  await assert.rejects(getHistory('Conquerors of Wraeclast'), /has not been published yet/);
  assert.equal(calls, 2);
});
