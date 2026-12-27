'use strict';

require('./helpers/isolated-env');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLocalHubServer } = require('../hub/server');

test('Randy 2026-12-26 18:23 PST: solo Build Coach routes through the chosen Coach / Arbiter slot and falls back cleanly when unready', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-pub-arbiter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const seenRequests = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    seenRequests.push({ url: String(url), model: body.model || '' });
    if (String(url).includes('api.anthropic.com')) {
      return new Response(JSON.stringify({
        content: [{ type: 'text', text: JSON.stringify({ answer: 'Anthropic Coach Arbiter reply.', simRequests: [], clarifyingQuestions: [] }) }],
        stop_reason: 'end_turn',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (String(url).includes('api.openai.com')) {
      const payload = JSON.stringify({ answer: 'OpenAI Coach Arbiter reply.', simRequests: [], clarifyingQuestions: [] });
      return new Response(JSON.stringify({
        choices: [{ message: { content: payload }, finish_reason: 'stop' }],
        output_text: payload,
        output: [{ type: 'message', content: [{ type: 'output_text', text: payload }] }],
        status: 'completed',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      candidates: [{
        content: { parts: [{ text: JSON.stringify({ answer: 'Gemini default reply.', simRequests: [], clarifyingQuestions: [] }) }] },
        finishReason: 'STOP',
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const { server } = createLocalHubServer({
    dataDir: dir,
    watchAnswers: false,
    localAuthToken: 'arbiter-tok',
    isLegalAccepted: () => true,
    fetchImpl,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'Content-Type': 'application/json', 'x-poe2-local-token': 'arbiter-tok' };
  const saveRes = await (await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      aiMode: 'api',
      aiProvider: 'gemini',
      apiKeys: { gemini: 'gem-key', openai: 'oa-key', anthropic: '' },
      aiModels: { gemini: 'gemini-4-neon', openai: 'gpt-6.3-astra', anthropic: 'claude-opus-5-6' },
    }),
  })).json();
  assert.equal(saveRes.ok, true);
  const sampleBuild = {
    characterName: 'ArbiterTester',
    level: 85,
    className: 'Witch',
    ascendClassName: 'Stormweaver',
    mainSkillName: 'Spark',
    skills: [{ activeSkill: { name: 'Spark' }, enabled: true, supports: [] }],
  };

  // 1. Solo Build Coach turn with Slot 1 (OpenAI gpt-6.3-astra) selected as Coach / Arbiter
  const res1 = await (await fetch(`${base}/api/build/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      build: sampleBuild,
      question: 'Should I keep Spark?',
      useCouncil: false,
      councilSlotCount: 3,
      councilArbiterSlotIndex: 1,
      councilSlots: [
        { provider: 'gemini', model: 'gemini-4-neon', effort: 'high' },
        { provider: 'openai', model: 'gpt-6.3-astra', effort: 'high' },
        { provider: 'anthropic', model: 'claude-opus-5-6', effort: 'medium' },
      ],
    }),
  })).json();
  assert.equal(res1.ok, true, JSON.stringify(res1));
  assert.equal(res1.councilUsed, false);
  assert.equal(res1.arbiterSlotIndex, 1);
  assert.match(res1.modelLabel, /openai.*gpt-6\.3-astra/i);
  assert.ok(seenRequests.some((r) => r.url.includes('api.openai.com')), 'solo Build Coach must call chosen Arbiter provider (OpenAI)');

  // 2. When chosen Arbiter slot (Slot 2: Anthropic) has NO API key, fall back cleanly to default BYOK provider (Gemini)
  seenRequests.length = 0;
  const res2 = await (await fetch(`${base}/api/build/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      build: sampleBuild,
      question: 'What about defenses?',
      useCouncil: false,
      councilSlotCount: 3,
      councilArbiterSlotIndex: 2,
      councilSlots: [
        { provider: 'gemini', model: 'gemini-4-neon', effort: 'high' },
        { provider: 'openai', model: 'gpt-6.3-astra', effort: 'high' },
        { provider: 'anthropic', model: 'claude-opus-5-6', effort: 'medium' },
      ],
    }),
  })).json();
  assert.equal(res2.ok, true);
  assert.equal(res2.arbiterSlotIndex, null);
  assert.match(res2.modelLabel, /gemini/i);
  assert.ok(seenRequests.some((r) => r.url.includes('generativelanguage.googleapis.com')), 'must fall back cleanly to default BYOK provider when chosen Arbiter lacks a key');

  // 3. UI labels reflect Coach / Arbiter cleanly
  const html = fs.readFileSync(path.join(__dirname, '..', 'overlay', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /Coach \/ Arbiter:/);
  assert.match(html, /Coach \/ Arbiter \(Final Say\)/);
});
