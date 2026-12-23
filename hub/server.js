const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');

const { ROOT_DIR, atomicWriteJson, loadConfig, createConfigStore, resolveFeatureAi, toPublicConfig, normalizeModelCouncil } = require('./config');
const { KnowledgeBase } = require('./kb');
const { AgentInboxManager } = require('./agent-inbox');
const { listProviderMetadata, fetchAvailableModels, callAiProvider, PROVIDERS } = require('./providers');
const { answerQuestion, consolidateBuildMemory, filterCiShoppingPlan, isForbiddenCiLifeProse, parseStructuredCoachJson, looksLikeMalformedStructuredJson, runPublicModelCouncil } = require('./ai');
const { formatMandatoryMemoryBlock, sanitizeCoreProfilePatch } = require('./coach-memory');
const {
  parsePoe2Item,
  evaluateWaystoneDanger,
  evaluateItemCraftAndValue,
  DEFAULT_DANGER_MODS,
} = require('./item-parser');
const { Poe2TradeClient } = require('./trade');
const { CurrencyRatesClient } = require('./currency');
const {
  resolvePobInputToXml,
  parsePobXml,
  analyzeBuild,
  summarizeBuildForAi,
  formatShopperPlanForCoach,
  formatSimulationResultsForCoach,
  normalizeCoachAppFeedback,
  normalizeRecommendedMainSkills,
  buildTradeSearchUrl,
  parseBudgetToTradeCap,
  normalizeShoppingItemPrice,
  parseTargetBuildInput,
  diffCurrentVsTargetBuild,
  normalizeUniqueName,
  isUniqueItemCard,
  isChaosInoculationBuild,
  FOCUS_LABELS,
} = require('./pob-parser');

const LIVE_GUIDE_URL =
  'https://raw.githubusercontent.com/mistapitts/poe2-companion-public/main/kb/campaign_zones.json';

function createLocalHubServer({
  kbDir = path.join(ROOT_DIR, 'kb'),
  dataDir = path.join(ROOT_DIR, 'data'),
  tradeClient = null,
  currencyClient = null,
  pobService = null,
  fetchImpl = fetch,
  watchAnswers = true,
  localAuthToken = null,
  safeStorage,
  isLegalAccepted = () => true,
} = {}) {
  const { buildUpgradeTradeQuery } = require('./pob-parser');
  const settingsPath = path.join(dataDir, 'settings.json');
  const configStore = createConfigStore(settingsPath, safeStorage);
  let settingsRevision = 0;
  const personalNotesPath = path.join(dataDir, 'personal_notes.md');
  const liveCampaignZonesPath = path.join(dataDir, 'campaign_zones_live.json');
  const cacheDir = path.join(dataDir, 'cache');

  const kb = new KnowledgeBase(kbDir, personalNotesPath);
  const trade = tradeClient || new Poe2TradeClient(cacheDir);
  const currency = currencyClient || new CurrencyRatesClient(cacheDir, { fetchImpl });
  const bundledCampaignZonesPath = path.join(kbDir, 'campaign_zones.json');

  const initialCfg = configStore.load();
  const agentInbox = new AgentInboxManager({
    inboxDir: initialCfg.agentInboxDir,
    answersDir: initialCfg.agentAnswersDir,
    singleInbox: initialCfg.agentSingleInbox,
    featureInboxes: initialCfg.agentFeatureInboxes,
    apiBaseUrl: `http://127.0.0.1:${initialCfg.port || 4829}`,
  });

  // SSE clients for real-time local overlay updates (e.g., when a local AI agent drops an answer!)
  const sseClients = new Set();
  function emitEvent(event, payload) {
    const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(data);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  agentInbox.on('answer', (record) => {
    if (record.saveToKb) {
      try {
        kb.publishEntry({
          title: record.title,
          body: record.answer,
          zone: record.zone || '',
          tags: ['agent-answer'],
          sourceQuestionId: record.questionId || '',
          answerRevision: record.answerRevision || null,
        });
      } catch {
        // ignore duplicate/empty
      }
    }
    emitEvent('agent:answer', record);
  });

  if (watchAnswers && isLegalAccepted() === true) {
    agentInbox.startWatching(1200);
  }

  function loadCampaignData() {
    const readJson = (filePath) => {
      if (!fs.existsSync(filePath)) return null;
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        const validZones = Array.isArray(parsed?.zones)
          ? parsed.zones.filter((z) => z && typeof z.name === 'string' && z.name.trim())
          : [];
        if (!validZones.length) return null;
        return {
          zones: validZones,
          extraBosses: Array.isArray(parsed.extraBosses) ? parsed.extraBosses : [],
          sourceDirectory: parsed.sourceDirectory && typeof parsed.sourceDirectory === 'object' ? parsed.sourceDirectory : null,
          updatedAt: parsed.updatedAt || null,
          patchTag: parsed.patch_tag || 'poe2-1.0',
        };
      } catch {
        return null;
      }
    };
    const live = readJson(liveCampaignZonesPath);
    const bundled = readJson(bundledCampaignZonesPath);
    if (live && bundled) {
      const liveTs = live.updatedAt ? Date.parse(live.updatedAt) || 0 : 0;
      const bundledTs = bundled.updatedAt ? Date.parse(bundled.updatedAt) || 0 : 0;
      // Never let an older/smaller cached live file hide a newer expanded bundled release catalog!
      if (live.zones.length >= bundled.zones.length && liveTs >= bundledTs) {
        return { ...live, source: 'live-github' };
      }
      return { ...bundled, source: 'bundled' };
    }
    if (live) return { ...live, source: 'live-github' };
    if (bundled) return { ...bundled, source: 'bundled' };
    return { zones: [], extraBosses: [], updatedAt: null, patchTag: 'poe2-1.0', source: 'bundled' };
  }

  function normZoneKey(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/\s*\([^)]*\)\s*$/g, '')
      .replace(/^the\s+/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function findCampaignZone(zoneName) {
    const { zones } = loadCampaignData();
    const target = String(zoneName || '').trim().toLowerCase();
    const normTarget = normZoneKey(zoneName);
    if (!target || !normTarget) return null;
    const exact = zones.find((z) => {
      if (z.name.toLowerCase() === target) return true;
      return Array.isArray(z.aliases) && z.aliases.some((a) => String(a || '').toLowerCase() === target);
    });
    const normExact = !exact
      ? zones.find((z) => {
          if (normZoneKey(z.name) === normTarget) return true;
          return Array.isArray(z.aliases) && z.aliases.some((a) => normZoneKey(a) === normTarget);
        })
      : null;
    // Canonical exact or explicit alias match only — prevents false collisions like "Pit" -> "The Bone Pits"!
    const hit = exact || normExact;
    if (!hit) return null;

    const connectedDetails = (hit.connectedZones || []).map((czName) => {
      const cz = zones.find((z) => z.name.toLowerCase() === czName.toLowerCase());
      return {
        name: czName,
        act: cz?.act || hit.act,
        nextZone: cz?.nextZone || null,
        rewards: cz?.rewards || [],
      };
    });
    return { ...hit, connectedDetails };
  }

  const app = express();

  function computeAiRoutingSignature(cfg = {}) {
    return JSON.stringify({
      aiMode: cfg?.aiMode || '',
      aiProvider: cfg?.aiProvider || '',
      aiModel: cfg?.aiModel || '',
      aiModels: cfg?.aiModels || {},
      apiKeys: cfg?.apiKeys || {},
      ollamaBaseUrl: cfg?.ollamaBaseUrl || '',
      aiFeatureOverrides: cfg?.aiFeatureOverrides || {},
      aiDefaultEffort: cfg?.aiDefaultEffort || '',
      aiReasoningEffort: cfg?.aiReasoningEffort || '',
      modelCouncil: cfg?.modelCouncil || null,
    });
  }

  function collectInboxDirsToValidate(source = {}, fallbackCfg = {}) {
    const dirs = [];
    const seen = new Set();
    const pushDir = (raw) => {
      const s = String(raw || '').trim();
      if (!s || seen.has(s)) return;
      seen.add(s);
      dirs.push(s);
    };
    const rawInbox = source.agentInboxDir !== undefined ? source.agentInboxDir : fallbackCfg.agentInboxDir;
    const rawAnswers = source.agentAnswersDir !== undefined ? source.agentAnswersDir : fallbackCfg.agentAnswersDir;
    const singleInbox = source.agentSingleInbox !== undefined ? Boolean(source.agentSingleInbox) : (fallbackCfg.agentSingleInbox !== false);
    const featInboxes = source.agentFeatureInboxes !== undefined
      ? { ...(fallbackCfg.agentFeatureInboxes || {}), ...(source.agentFeatureInboxes || {}) }
      : (fallbackCfg.agentFeatureInboxes || {});
    const touchedInboxConfig = (
      source.agentInboxDir !== undefined ||
      source.agentAnswersDir !== undefined ||
      source.agentSingleInbox !== undefined ||
      source.agentFeatureInboxes !== undefined
    );

    if (touchedInboxConfig && String(rawInbox || '').trim()) {
      const base = String(rawInbox).trim();
      pushDir(base);
      pushDir(path.join(base, 'questions'));
      if (!String(rawAnswers || '').trim()) pushDir(path.join(base, 'answers'));
    }
    if (touchedInboxConfig && String(rawAnswers || '').trim()) {
      pushDir(String(rawAnswers).trim());
    }
    // Custom per-feature inboxes ALWAYS use <featureRoot>/questions and <featureRoot>/answers
    // regardless of the global agentAnswersDir, so validate BOTH whenever multi-inbox mode is active!
    if (touchedInboxConfig && !singleInbox && featInboxes && typeof featInboxes === 'object') {
      for (const v of Object.values(featInboxes)) {
        const s = String(v || '').trim();
        if (!s) continue;
        pushDir(s);
        pushDir(path.join(s, 'questions'));
        pushDir(path.join(s, 'answers'));
      }
    }
    return dirs;
  }

  function validateInboxDirs(dirs) {
    for (const rawCandidate of dirs) {
      const candidate = String(rawCandidate || '').trim();
      if (!candidate) continue;
      if (candidate.includes('\0')) {
        return `Invalid folder path containing null character: ${candidate}`;
      }
      if (/^(?:\\\\|\/\/)/.test(candidate)) {
        return `Network (UNC) paths are not supported for local inbox polling: ${candidate}`;
      }
      const resolved = path.resolve(candidate);
      if (fs.existsSync(resolved)) {
        if (!fs.statSync(resolved).isDirectory()) {
          return `Folder path is a file, not a folder: ${resolved}`;
        }
      } else {
        fs.mkdirSync(resolved, { recursive: true });
      }
      const probe = path.join(resolved, `.poe2_write_probe_${process.pid}.tmp`);
      fs.writeFileSync(probe, 'ok', 'utf8');
      fs.unlinkSync(probe);
    }
    return null;
  }

  function hasValidLocalToken(req) {
    if (!localAuthToken) return false;
    const headerTok = String(req.header('x-poe2-local-token') || '');
    const queryTok = req.method === 'GET' && req.path === '/api/events' ? String(req.query?.token || '') : '';
    return headerTok === localAuthToken || (queryTok && queryTok === localAuthToken);
  }

  function requireLocalTokenIfSet(req, res, next) {
    if (!localAuthToken) return next();
    if (!hasValidLocalToken(req)) {
      return res.status(403).json({ error: 'Local app session token required.' });
    }
    return next();
  }

  function validateScreenshotAttachments(shots, maxEachBytes = 5 * 1024 * 1024) {
    for (const rawShot of shots) {
      const b64 = String(rawShot || '').replace(/^data:[^;]+;base64,/i, '');
      const decodedBytes = Buffer.byteLength(b64, 'base64');
      if (decodedBytes > maxEachBytes) {
        return `Each attached screenshot must be ${Math.round(maxEachBytes / (1024 * 1024))} MB or smaller.`;
      }
    }
    return null;
  }

  // Global loopback Host & browser Origin/Token guard (blocks DNS rebinding, Origin: null sandboxed iframes,
  // no-preflight cross-site POSTs, and unauthenticated browser access in standalone mode!)
  app.use((req, res, next) => {
    const host = String(req.headers.host || '').trim();
    if (host && !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host)) {
      return res.status(403).json({ error: 'Forbidden host header.' });
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!localAuthToken) {
        return res.status(403).json({ error: 'Browser-origin access is disabled without an authenticated local session token.' });
      }
      const isAllowedCorsOrigin =
        origin === 'null' ||
        /^file:\/\//i.test(origin) ||
        /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(origin);
      if (!isAllowedCorsOrigin) {
        return res.status(403).json({ error: 'Cross-origin request blocked.' });
      }
      if (req.method !== 'OPTIONS' && !hasValidLocalToken(req)) {
        return res.status(403).json({ error: 'Local app session token required for browser-origin requests.' });
      }
    }
    return next();
  });

  app.use(cors({
    origin(origin, cb) {
      // Allow Electron renderer (file:// / null origin — authenticated above via x-poe2-local-token) and loopback tools; block arbitrary websites & unauthenticated standalone browser origins!
      if (!origin) return cb(null, true);
      if (!localAuthToken) return cb(null, false);
      if (origin === 'null' || /^file:\/\//i.test(origin) || /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(origin)) {
        return cb(null, true);
      }
      return cb(null, false);
    },
  }));
  // The desktop app starts the loopback service after clickwrap acceptance.
  // This second gate protects direct API callers while acceptance is pending.
  app.use((req, res, next) => {
    if (isLegalAccepted() !== true) {
      return res.status(403).json({ ok: false, error: 'Please accept the Terms of Use in the desktop app before using features.' });
    }
    return next();
  });
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    const cfg = configStore.load();
    res.json({
      ok: true,
      edition: 'public-byok-agent',
      kbCount: kb.listAll().length,
      openAgentQuestions: agentInbox.listQuestions({ status: 'open' }).length,
      settings: toPublicConfig(cfg),
    });
  });

  // Server-Sent Events stream so Electron overlay instantly receives answers written by local AI agents
  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
  });

  // ==========================================================
  // LOCAL AI AGENT SELF-SETUP API & INBOX ENDPOINTS
  // ==========================================================
  app.get('/api/agent/instructions', (req, res) => {
    const feature = req.query.feature ? String(req.query.feature) : null;
    res.json({ ok: true, ...agentInbox.getInstructions(feature) });
  });

  app.get('/api/agent/config', (_req, res) => {
    const cfg = configStore.load();
    res.json({
      ok: true,
      aiMode: cfg.aiMode,
      agentInboxDir: agentInbox.inboxDir,
      questionsDir: agentInbox.questionsDir,
      agentAnswersDir: agentInbox.answersDir,
      agentSingleInbox: agentInbox.singleInbox,
      agentFeatureInboxes: agentInbox.featureInboxes,
      apiBaseUrl: agentInbox.apiBaseUrl,
    });
  });

  app.post('/api/agent/config', (req, res) => {
    const patch = {};
    if (req.body?.agentInboxDir !== undefined) patch.agentInboxDir = req.body.agentInboxDir;
    if (req.body?.agentAnswersDir !== undefined) patch.agentAnswersDir = req.body.agentAnswersDir;
    if (req.body?.agentSingleInbox !== undefined) patch.agentSingleInbox = Boolean(req.body.agentSingleInbox);
    if (req.body?.agentFeatureInboxes && typeof req.body.agentFeatureInboxes === 'object') {
      patch.agentFeatureInboxes = req.body.agentFeatureInboxes;
    }
    if (req.body?.aiMode === 'agent-inbox' || req.body?.aiMode === 'api') patch.aiMode = req.body.aiMode;

    // Validate candidate paths BEFORE persisting so an unavailable/invalid folder can never break startup!
    const prevCfg = configStore.load();
    const dirsToCheck = collectInboxDirsToValidate(patch, prevCfg);
    try {
      const errMsg = validateInboxDirs(dirsToCheck);
      if (errMsg) return res.status(400).json({ ok: false, error: errMsg });
    } catch (err) {
      return res.status(400).json({ ok: false, error: `Cannot access or create inbox folder: ${err.message}` });
    }

    const next = configStore.save(patch);
    if (computeAiRoutingSignature(prevCfg) !== computeAiRoutingSignature(next)) {
      settingsRevision += 1;
    }
    const instructions = agentInbox.configure({
      inboxDir: next.agentInboxDir,
      answersDir: next.agentAnswersDir,
      singleInbox: next.agentSingleInbox,
      featureInboxes: next.agentFeatureInboxes,
    });
    res.json({ ok: true, settings: { ...toPublicConfig(next), settingsRevision }, instructions });
  });

  app.get('/api/agent/questions', (req, res) => {
    const status = req.query.status ? String(req.query.status) : null;
    const feature = req.query.feature ? String(req.query.feature) : null;
    res.json({ ok: true, questions: agentInbox.listQuestions({ status, feature }) });
  });

  app.post('/api/agent/questions/:id/answer', (req, res) => {
    try {
      const record = agentInbox.recordAnswer(req.params.id, req.body || {});
      res.json({ ok: true, answer: record });
    } catch (err) {
      const status = err?.code === 'UNKNOWN_QUESTION_ID' ? 404 : 400;
      res.status(status).json({ ok: false, ...(err?.code ? { code: err.code } : {}), error: err.message });
    }
  });

  // Live Local Build Coach & PoB2 Tool Endpoints for Subscription Agents (Claude Code, Codex CLI, Gemini CLI, Antigravity, Cursor)
  app.get('/api/agent/character', async (req, res) => {
    if (!pobService || typeof pobService.getCharacterSnapshot !== 'function') {
      return res.status(503).json({
        ok: false,
        error: 'Local PoB2 character service is unavailable in standalone mode. Run inside PoE2 Companion desktop app.',
      });
    }
    try {
      const charName = req.query.name ? String(req.query.name).trim() : '';
      const snap = await pobService.getCharacterSnapshot(charName);
      res.json(snap);
    } catch (err) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed to load saved PoB2 character snapshot.' });
    }
  });

  app.post('/api/agent/pob/whatif', async (req, res) => {
    if (!pobService || typeof pobService.simulateWhatIf !== 'function') {
      return res.status(503).json({ ok: false, error: 'Local PoB2 calculation engine is unavailable.' });
    }
    try {
      const result = await pobService.simulateWhatIf(req.body || {});
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err?.message || 'PoB2 what-if calculation failed.' });
    }
  });

  app.post('/api/agent/pob/simulate-item', async (req, res) => {
    if (!pobService || typeof pobService.simulateItem !== 'function') {
      return res.status(503).json({ ok: false, error: 'Local PoB2 calculation engine is unavailable.' });
    }
    try {
      const result = await pobService.simulateItem(req.body || {});
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err?.message || 'PoB2 item simulation failed.' });
    }
  });

  app.post('/api/agent/pob/simulate-bundle', async (req, res) => {
    if (!pobService || typeof pobService.simulateBundle !== 'function') {
      return res.status(503).json({ ok: false, error: 'Local PoB2 calculation engine is unavailable.' });
    }
    try {
      const result = await pobService.simulateBundle(req.body || {});
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err?.message || 'PoB2 bundle simulation failed.' });
    }
  });

  app.post('/api/agent/pob/query', async (req, res) => {
    if (!pobService || typeof pobService.queryPobData !== 'function') {
      return res.status(503).json({ ok: false, error: 'Local PoB2 calculation engine is unavailable.' });
    }
    try {
      const result = await pobService.queryPobData(req.body || {});
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err?.message || 'PoB2 database query failed.' });
    }
  });

  app.post('/api/agent/pob/lab', async (req, res) => {
    if (!pobService || typeof pobService.runLabReport !== 'function') {
      return res.status(503).json({ ok: false, error: 'Local PoB2 calculation engine is unavailable.' });
    }
    try {
      const result = await pobService.runLabReport(req.body || {});
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err?.message || 'PoB2 Lab report failed.' });
    }
  });

  app.post('/api/agent/trade/search', async (req, res) => {
    try {
      const cfg = configStore.load();
      const league = String(req.body?.league || cfg.poe2League || 'Conquerors of Wraeclast').trim();
      let parsedItem = req.body?.parsedItem || null;
      if (!parsedItem && req.body?.itemText) {
        parsedItem = parsePoe2Item(String(req.body.itemText));
      }
      if (!parsedItem || typeof parsedItem !== 'object') {
        return res.status(400).json({ ok: false, error: 'Provide either itemText (raw PoE 2 Ctrl+C item) or parsedItem.' });
      }
      const selectedMods = Array.isArray(req.body?.selectedMods) ? req.body.selectedMods : undefined;
      const options = req.body?.options && typeof req.body.options === 'object' ? req.body.options : {};
      const result = await trade.search({ league, parsedItem, selectedMods, options });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(502).json({ ok: false, error: err?.message || 'PoE2 Trade search failed.' });
    }
  });

  // ==========================================================
  // BYOK PROVIDERS & SETTINGS
  // ==========================================================
  app.get('/api/providers', (_req, res) => {
    res.json({ ok: true, providers: listProviderMetadata() });
  });

  app.post('/api/providers/models', requireLocalTokenIfSet, async (req, res) => {
    const cfg = configStore.load();
    const provider = String(req.body?.provider || cfg.aiProvider || 'gemini');
    const rawKey = req.body?.apiKey;
    const apiKey = rawKey && rawKey !== '__KEEP__' ? String(rawKey).trim() : (cfg.apiKeys?.[provider] || '');
    const baseUrl = req.body?.baseUrl || cfg.ollamaBaseUrl;

    try {
      const models = await fetchAvailableModels({ provider, apiKey, baseUrl, fetchImpl });
      res.json({ ok: true, provider, models });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message || 'Could not fetch models' });
    }
  });

  app.post('/api/providers/test', requireLocalTokenIfSet, async (req, res) => {
    const cfg = configStore.load();
    const provider = String(req.body?.provider || cfg.aiProvider || 'gemini');
    const rawKey = req.body?.apiKey;
    const apiKey = rawKey && rawKey !== '__KEEP__' ? String(rawKey).trim() : (cfg.apiKeys?.[provider] || '');
    const model = String(req.body?.model || cfg.aiModels?.[provider] || PROVIDERS[provider]?.defaultModel || '');
    const baseUrl = req.body?.baseUrl || cfg.ollamaBaseUrl;

    try {
      const out = await callAiProvider({
        provider,
        apiKey,
        model,
        baseUrl,
        systemPrompt: 'Reply in 5 words or fewer.',
        userPrompt: 'Say "Connected to PoE2 Companion!"',
        enableGeminiSearch: false,
        fetchImpl,
      });
      if (out?.refused) {
        return res.status(400).json({ ok: false, error: `${provider} (${model || 'default'}) refused the connection test request.` });
      }
      if (!String(out?.text || '').trim()) {
        return res.status(400).json({ ok: false, error: `${provider} (${model || 'default'}) returned an empty connection test response.` });
      }
      res.json({ ok: true, reply: out.text, provider, model });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message || 'Connection test failed' });
    }
  });

  app.get('/api/settings', (_req, res) => {
    res.json({ ok: true, settings: { ...toPublicConfig(configStore.load()), settingsRevision } });
  });

  app.post('/api/settings', requireLocalTokenIfSet, (req, res) => {
    const body = req.body || {};
    const prevCfg = configStore.load();
    const dirsToCheck = collectInboxDirsToValidate(body, prevCfg);
    try {
      const errMsg = validateInboxDirs(dirsToCheck);
      if (errMsg) return res.status(400).json({ ok: false, error: errMsg });
    } catch (err) {
      return res.status(400).json({ ok: false, error: `Cannot access or create inbox folder: ${err.message}` });
    }
    const next = configStore.save(body);
    if (computeAiRoutingSignature(prevCfg) !== computeAiRoutingSignature(next)) {
      settingsRevision += 1;
    }
    if (
      body.agentInboxDir !== undefined ||
      body.agentAnswersDir !== undefined ||
      body.agentSingleInbox !== undefined ||
      body.agentFeatureInboxes !== undefined
    ) {
      agentInbox.configure({
        inboxDir: next.agentInboxDir,
        answersDir: next.agentAnswersDir,
        singleInbox: next.agentSingleInbox,
        featureInboxes: next.agentFeatureInboxes,
      });
    }
    res.json({ ok: true, settings: { ...toPublicConfig(next), settingsRevision } });
  });

  // ==========================================================
  // KNOWLEDGE BASE & LIVE-SYNCING 6-ACT CAMPAIGN GUIDE
  // ==========================================================
  app.get('/api/kb', (_req, res) => {
    res.json({ patchTag: kb.patchTag, entries: kb.listAll() });
  });

  app.get('/api/kb/search', (req, res) => {
    const q = String(req.query.q || '');
    const zone = req.query.zone ? String(req.query.zone) : null;
    res.json({ results: kb.search(q, { maxSections: 8, zone }) });
  });

  app.get('/api/kb/zone', (req, res) => {
    const name = String(req.query.name || '');
    res.json({
      zone: name,
      entries: kb.findByZone(name),
      campaignGuide: findCampaignZone(name),
    });
  });

  app.get('/api/campaign/zones', (_req, res) => {
    res.json(loadCampaignData());
  });

  app.post('/api/campaign/sync', async (_req, res) => {
    try {
      const r = await fetchImpl(LIVE_GUIDE_URL, { headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const parsed = await r.json();
      const validZones = Array.isArray(parsed?.zones)
        ? parsed.zones.filter((z) => z && typeof z.name === 'string' && z.name.trim())
        : [];
      if (validZones.length < 10) {
        throw new Error('Remote guide payload invalid');
      }
      parsed.zones = validZones;
      atomicWriteJson(liveCampaignZonesPath, parsed);
      res.json({ ok: true, ...loadCampaignData() });
    } catch (err) {
      res.status(502).json({ ok: false, error: err.message, ...loadCampaignData() });
    }
  });

  app.post('/api/kb/publish', (req, res) => {
    try {
      const entry = kb.publishEntry(req.body || {});
      res.json({ ok: true, entry });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ==========================================================
  // ASK AI (LOCAL KB FIRST -> LOCAL AGENT INBOX OR DIRECT API KEY)
  // ==========================================================
  app.post('/api/ask', requireLocalTokenIfSet, async (req, res) => {
    const cfg = configStore.load();
    const {
      question = '',
      zone = null,
      buildCard = '',
      itemText = '',
      screenshotBase64 = null,
      screenshots = [],
      audioBase64 = null,
      audioMimeType = 'audio/webm',
    } = req.body || {};

    try {
      const effectiveQuery = String(question || '').trim();
      const rawShotList = Array.isArray(screenshots) ? screenshots : [];
      if (rawShotList.length > 4) {
        return res.status(400).json({ error: 'You can attach up to 4 screenshots per question.' });
      }
      const shotList = rawShotList.filter((s) => typeof s === 'string' && s.trim());
      if (shotList.reduce((acc, s) => acc + s.length, 0) > 10_500_000) {
        return res.status(400).json({ error: 'Attached screenshots are too large combined (max ~8 MB total).' });
      }
      const singleShotList = screenshotBase64 && typeof screenshotBase64 === 'string' && !shotList.includes(screenshotBase64)
        ? [screenshotBase64, ...shotList]
        : shotList;
      const shotSizeErr = validateScreenshotAttachments(singleShotList);
      if (shotSizeErr) {
        return res.status(400).json({ error: shotSizeErr });
      }
      const primaryShot = screenshotBase64 || shotList[0] || null;
      // 1. Instant $0 Personal KB check for text-only questions (shared gate with answerQuestion)
      if (cfg.checkLocalKbFirst !== false && effectiveQuery && !itemText && !primaryShot && !audioBase64) {
        const hits = typeof kb?.selectAutoAnswerHits === 'function'
          ? kb.selectAutoAnswerHits(effectiveQuery, { zone })
          : [];
        if (hits.length) {
          return res.json({ ok: true, ...kb.formatAutoAnswerResponse(hits, effectiveQuery) });
        }
      }

      // 2. Default Local Agent Inbox mode (no API key needed!)
      if (cfg.aiMode !== 'api') {
        const qMeta = agentInbox.createQuestion({
          feature: 'askAi',
          question,
          zone,
          buildCard,
          itemText,
          screenshotBase64: primaryShot,
          screenshots: shotList,
          audioBase64,
          audioMimeType,
        });
        emitEvent('agent:question', qMeta);
        return res.json({
          ok: true,
          provider: 'agent-inbox',
          model: 'Local AI Agent',
          queuedToInbox: true,
          questionId: qMeta.id,
          questionDir: qMeta.questionDir || path.join(agentInbox.questionsDir, qMeta.id),
          answerTargetJson: qMeta.answerTargetJson,
          answer: `Sent to your Local Agent Inbox (\`${qMeta.id}\`)!\n\n- Saved question + any attached screenshot/item/voice inside \`${qMeta.questionDir}\`.\n- Waiting for your AI agent to drop the answer in \`${qMeta.answerTargetJson}\` (it will pop up right here automatically!).`,
          tldr: 'Question saved to your Local Agent Inbox — waiting for your AI agent to reply.',
          sources: [],
        });
      }

      // 3. Direct BYOK API Key mode
      const result = await answerQuestion({
        question,
        zone,
        buildCard,
        itemText,
        screenshotBase64: primaryShot,
        screenshots: shotList,
        audioBase64,
        audioMimeType,
        kb,
        cfg,
        fetchImpl,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err.message || 'AI request failed' });
    }
  });

  // ==========================================================
  // PRICE CHECK, WAYSTONE DANGER & CURRENCY RATES
  // ==========================================================
  app.post('/api/item/parse', async (req, res) => {
    try {
      const rawText = String(req.body?.itemText || '');
      const avoidMods = Array.isArray(req.body?.avoidMods) ? req.body.avoidMods : DEFAULT_DANGER_MODS;
      const parsed = parsePoe2Item(rawText);
      if (!parsed) {
        return res.status(400).json({ error: 'Clipboard text does not look like a Path of Exile 2 item.' });
      }
      const cfg = configStore.load();
      const league = String(req.body?.league || cfg.poe2League || 'Conquerors of Wraeclast');
      const enriched = await trade.matchItemMods(parsed);
      const waystoneDanger = evaluateWaystoneDanger(enriched, avoidMods);
      const craftEval = evaluateItemCraftAndValue(enriched);

      let ninjaMatch = null;
      try {
        const lookupName = enriched.name && enriched.rarity === 'Unique' ? enriched.name : (enriched.baseType || enriched.name);
        // Use parsed.baseType (pre-catalog-normalization) so special variants like Runemastered/Foil keep exact variant identity!
        const lookupBase = parsed.baseType || enriched.baseType;
        const hit = await currency.lookupItem(league, lookupName, enriched.itemClass, enriched.gemLevel, enriched.rarity, lookupBase);
        if (hit) {
          const roundKeepSmall = (v, decimals = 2) => {
            if (!Number.isFinite(v) || v <= 0) return 0;
            return v >= 0.05 ? Number(v.toFixed(decimals)) : Number(v.toPrecision(3));
          };
          const stackCount = craftEval.stackCount || 1;
          const hasVerifiedEx = hit.exaltedConversionVerified === true && hit.exaltedValue != null && Number.isFinite(Number(hit.exaltedValue)) && Number(hit.exaltedValue) > 0;
          const unitEx = hasVerifiedEx ? Number(hit.exaltedValue) : null;
          const stackTotalExalted = hasVerifiedEx
            ? (stackCount > 1 ? roundKeepSmall(unitEx * stackCount, 1) : unitEx)
            : null;
          const divRate = hit.divineExaltedRate && Number(hit.divineExaltedRate) > 0 ? Number(hit.divineExaltedRate) : null;
          const stackTotalDivine = hasVerifiedEx && divRate && stackTotalExalted >= divRate
            ? roundKeepSmall(stackTotalExalted / divRate, 2)
            : (hit.divineValue != null && Number.isFinite(Number(hit.divineValue)) && Number(hit.divineValue) > 0
              ? roundKeepSmall(Number(hit.divineValue) * stackCount, 2)
              : null);
          const origVal = hit.originalValue != null && Number.isFinite(Number(hit.originalValue)) && Number(hit.originalValue) > 0
            ? Number(hit.originalValue)
            : null;
          const stackTotalOriginalValue = origVal != null
            ? roundKeepSmall(origVal * stackCount, 2)
            : null;
          ninjaMatch = {
            ...hit,
            exaltedValue: unitEx,
            exaltedConversionVerified: hasVerifiedEx,
            stackCount,
            stackTotalExalted,
            stackTotalDivine,
            originalCurrency: hit.originalCurrency || (hit.divineValue != null ? 'divine' : null),
            originalValue: origVal,
            stackTotalOriginalValue,
          };
        }
      } catch {
        // non-fatal
      }

      const { isAutoPriceEligible } = require('./rare-auto-pricer');
      res.json({ ok: true, item: enriched, waystoneDanger, craftEval, ninjaMatch, autoPriceEligible: isAutoPriceEligible(enriched) });
    } catch (err) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed to parse item.' });
    }
  });

  app.get('/api/trade/leagues', async (_req, res) => {
    const leagues = await trade.getLeagues();
    res.json({ leagues });
  });

  app.get('/api/currency/rates', async (req, res) => {
    const cfg = configStore.load();
    const league = String(req.query.league || cfg.poe2League || 'Conquerors of Wraeclast');
    const data = await currency.getRates(league);
    res.json({ ok: true, ...data });
  });

  app.get('/api/ninja/categories', (_req, res) => {
    res.json({ ok: true, ...currency.getCategories() });
  });

  app.get('/api/ninja/overview', async (req, res) => {
    const cfg = configStore.load();
    const league = String(req.query.league || cfg.poe2League || 'Conquerors of Wraeclast');
    const type = String(req.query.type || 'Currency');
    const forceRefresh = String(req.query.refresh || '') === '1';
    const data = await currency.getCategory(league, type, { forceRefresh });
    res.json({ ok: true, ...data });
  });

  app.get('/api/ninja/lookup', async (req, res) => {
    const cfg = configStore.load();
    const league = String(req.query.league || cfg.poe2League || 'Conquerors of Wraeclast');
    const name = String(req.query.name || '');
    const itemClass = String(req.query.itemClass || '');
    const gemLevel = req.query.gemLevel ? Number(req.query.gemLevel) : null;
    const rarity = String(req.query.rarity || '');
    const baseType = String(req.query.baseType || '');
    const match = await currency.lookupItem(league, name, itemClass, gemLevel, rarity, baseType);
    res.json({ ok: true, match });
  });

  app.get('/api/ninja/search', async (req, res) => {
    const cfg = configStore.load();
    const league = String(req.query.league || cfg.poe2League || 'Conquerors of Wraeclast');
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (!q) return res.json({ ok: true, league, query: '', totalMatches: 0, matchedCategories: 0, rates: [] });
    try {
      const data = await currency.searchAll(league, q, { limit: 120 });
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(502).json({ ok: false, error: err.message || 'poe.ninja search failed', rates: [] });
    }
  });

  app.post('/api/trade/search', async (req, res) => {
    try {
      const cfg = configStore.load();
      const league = req.body?.league || cfg.poe2League || 'Conquerors of Wraeclast';
      const parsedItem = req.body?.item;
      const selectedMods = Array.isArray(req.body?.selectedMods) ? req.body.selectedMods : [];
      const options = req.body?.options || {};
      if (!parsedItem) {
        return res.status(400).json({ error: 'Parsed item payload is required.' });
      }
      const result = await trade.search({ league, parsedItem, selectedMods, options });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(502).json({ error: err.message || 'PoE2 Trade API search failed' });
    }
  });

  app.post('/api/trade/auto-price', requireLocalTokenIfSet, async (req, res) => {
    const { isAutoPriceEligible, normalizeProspectiveItem } = require('./rare-auto-pricer');
    try {
      const cfg = configStore.load();
      const raw = req.body?.rawText ?? req.body?.item?.raw;
      const league = req.body?.league ?? cfg.poe2League ?? 'Conquerors of Wraeclast';
      if (typeof raw !== 'string' || !raw.trim() || Buffer.byteLength(raw, 'utf8') > 32768 ||
          raw.split(/\r\n|\r|\n/).length > 256 || typeof league !== 'string' ||
          !league.trim() || league.length > 100 || /[\x00-\x1f\x7f]/.test(league)) {
        return res.status(400).json({ ok: false, error: 'A valid, bounded Path of Exile 2 item clipboard and league are required.', rateLimit: trade.getAutoPriceRateLimit() });
      }
      // Re-parse clipboard text on the Hub. Renderer-controlled stat IDs,
      // eligibility flags and computed item stats are never search authority.
      const item = parsePoe2Item(raw, { craftDetails: true });
      if (!isAutoPriceEligible(item)) {
        return res.status(400).json({ ok: false, error: 'Automatic price checking is available for identified rare equipment and uncorrupted, unmirrored normal or magic equipment at item level 65+.', rateLimit: trade.getAutoPriceRateLimit() });
      }
      const selectedLeague = league.trim();
      const lookup = async (category) => {
        try {
          const quote = await currency.getCategory(selectedLeague, category, { requireConversionEvidence: true });
          return quote?.exaltedConversionVerified === true ? quote : null;
        } catch { return null; }
      };
      const needsRuneQuote = normalizeProspectiveItem(item).runesAdded > 0;
      const [currencyQuote, runeQuote] = await Promise.all([
        lookup('Currency'),
        needsRuneQuote ? lookup('Runes') : null,
      ]);
      const currencyRates = {
        divineExaltedRate: currencyQuote?.divineExaltedRate ?? null,
        exaltedConversionVerified: Boolean(currencyQuote),
        rates: [...(currencyQuote?.rates || []), ...(runeQuote?.rates || [])],
      };
      const autoPrice = await trade.autoPriceItem(item, { league: selectedLeague, currencyRates });
      res.json({ ok: true, item, autoPrice, rateLimit: trade.getAutoPriceRateLimit() });
    } catch (error) {
      const rateLimit = trade.getAutoPriceRateLimit();
      const status = error.status === 400 ? 400 : error.status === 429 ? 429 : 502;
      if (status === 429) {
        rateLimit.retryAfterMs = Math.max(rateLimit.retryAfterMs, Number(error.retryAfterMs) || 0);
        if (rateLimit.retryAfterMs > 0) res.setHeader('Retry-After', String(Math.ceil(rateLimit.retryAfterMs / 1000)));
      }
      res.status(status).json({ ok: false, error: error.message || 'Automatic PoE2 price lookup failed.', rateLimit });
    }
  });

  // Build Advisor: Decode PoB2 code / XML / pobb.in link + instant deterministic bottleneck analysis
  app.post('/api/build/parse', async (req, res) => {
    try {
      const cfg = configStore.load();
      const rawCode = String(req.body?.code || req.body?.xml || '').trim();
      const characterNameHint = String(req.body?.characterName || '').trim();
      const focusTick = Math.max(1, Math.min(7, Number(req.body?.focusTick || 4)));
      const budget = String(req.body?.budget || '1-5 div');
      const league = String(req.body?.league || cfg.poe2League || 'Conquerors of Wraeclast');

      const xml = await resolvePobInputToXml(rawCode);
      if (!xml) return res.status(400).json({ error: 'Could not read that Path of Building 2 code or link.' });
      const build = parsePobXml(xml, { characterNameHint });
      if (!build) return res.status(400).json({ error: 'That text did not contain a valid Path of Building 2 build.' });
      const analysis = analyzeBuild(build, { focusTick, budget, league });
      res.json({ ok: true, build, analysis });
    } catch (err) {
      res.status(400).json({ error: err.message || 'Failed to decode PoB2 build.' });
    }
  });

  // Build Advisor: Parse & validate Target Build Guide URL or Target PoB2 Code / pobb.in link
  app.post('/api/build/target', async (req, res) => {
    try {
      const rawInput = String(req.body?.input || '').trim();
      if (!rawInput) return res.json({ ok: true, target: null });
      const target = await parseTargetBuildInput(rawInput);
      res.json({ ok: true, target });
    } catch (err) {
      res.status(400).json({ error: err.message || 'Could not read that guide link or PoB2 code.' });
    }
  });

  // Build Advisor: 4-Option A/B/C/D Shopping Plan with LIVE PoE 2 Trade API listings!
  app.post('/api/build/advise', requireLocalTokenIfSet, async (req, res) => {
    try {
      const cfg = configStore.load();
      const {
        build = null,
        pobLab = null,
        playstyle = null,
        focusTick = 4,
        budget = '1-5 div',
        league = cfg.poe2League || 'Conquerors of Wraeclast',
        targetBuildInput = '',
      } = req.body || {};
      if (!build || typeof build !== 'object' || Array.isArray(build)) return res.status(400).json({ error: 'Import your character first.' });
      if ((budget !== undefined && typeof budget !== 'string') || (league !== undefined && typeof league !== 'string') || (targetBuildInput !== undefined && typeof targetBuildInput !== 'string')) {
        return res.status(400).json({ error: 'Invalid budget, league, or targetBuildInput format.' });
      }

      const equippedCount = Array.isArray(build.equippedItems)
        ? build.equippedItems.length
        : Array.isArray(build.items)
          ? build.items.length
          : (build.equipped && typeof build.equipped === 'object' && !Array.isArray(build.equipped))
            ? Object.values(build.equipped).filter(Boolean).length
            : null;
      if (Number(build.level || 0) >= 5 && equippedCount === 0) {
        return res.json({
          ok: true,
          mode: 'import-incomplete',
          importIncomplete: true,
          modelLabel: 'Import Check ($0)',
          analysis: analyzeBuild(build, { focusTick: Math.max(1, Math.min(7, Number(focusTick || 4))), budget, league }),
          targetBuildInfo: null,
          plan: {
            summary: 'Your imported character shows 0 equipped gear items — re-import from Path of Building 2 before shopping so upgrades are accurate.',
            parseWarning: 'Zero equipped items detected on this character import. Re-import your build first.',
            recommendedOption: 'A',
            recommendedReason: 'Re-import your character with equipped gear first.',
            shoppingOptions: {},
            easyCrafts: [],
            skillAndSupportUpgrades: [],
            passiveAndAnoint: { nextNodes: [], bestAnoint: '', why: '' },
            buffsAndTattoos: '',
          },
          sources: [],
        });
      }

      const isCiBuild = isChaosInoculationBuild(build, req.body?.pobLab || null);
      const safeFocus = Math.max(1, Math.min(7, Number(focusTick || 4)));
      const analysis = analyzeBuild(build, { focusTick: safeFocus, budget, league, isCi: isCiBuild, pobLab: req.body?.pobLab || null });
      const targetBuildInfo = String(targetBuildInput || '').trim() ? await parseTargetBuildInput(targetBuildInput) : null;
      let divineExaltedRate = 120;
      let hasVerifiedDivineRate = false;
      const shopperCurrencyExMap = {};
      try {
        const rates = typeof currency.getCategory === 'function'
          ? await currency.getCategory(league, 'Currency', { requireConversionEvidence: true }).catch(() => null)
          : await currency.getRates(league).catch(() => null);
        const verified = rates && rates.exaltedConversionVerified === true;
        if (verified && Number.isFinite(Number(rates?.divineExaltedRate)) && Number(rates.divineExaltedRate) > 0) {
          divineExaltedRate = Number(rates.divineExaltedRate);
          hasVerifiedDivineRate = true;
          shopperCurrencyExMap.divine = divineExaltedRate;
        }
        if (verified && Array.isArray(rates?.rates)) {
          for (const row of rates.rates) {
            if (row?.exaltedConversionVerified === false) continue;
            const nm = String(row?.name || '').trim().toLowerCase();
            const exVal = Number(row?.exaltedValue);
            if (!nm || !Number.isFinite(exVal) || exVal <= 0) continue;
            if (nm === 'mirror of kalandra') shopperCurrencyExMap.mirror = exVal;
            else if (nm === 'divine orb') { shopperCurrencyExMap.divine = exVal; divineExaltedRate = exVal; hasVerifiedDivineRate = true; }
            else if (nm === 'chaos orb') shopperCurrencyExMap.chaos = exVal;
            else if (nm === 'orb of annulment') shopperCurrencyExMap.annul = exVal;
            else if (nm === 'vaal orb') shopperCurrencyExMap.vaal = exVal;
            else if (nm === 'orb of alchemy') shopperCurrencyExMap.alchemy = exVal;
            else if (nm === 'regal orb') shopperCurrencyExMap.regal = exVal;
          }
        }
      } catch { /* fallback */ }
      const budgetCap = parseBudgetToTradeCap(budget, divineExaltedRate, shopperCurrencyExMap, { verifiedRates: hasVerifiedDivineRate });
      const snapshot = summarizeBuildForAi(build, analysis, playstyle, req.body?.pobLab || null);

      const hasKey = cfg.aiMode === 'api' && (cfg.aiProvider === 'ollama' || Boolean(String(cfg.apiKeys?.[cfg.aiProvider] || '').trim()));
      const feat = resolveFeatureAi(cfg, 'upgradeShopper');
      const activeProvider = feat.provider;
      const activeApiKey = feat.apiKey;
      const activeModel = feat.model;
      const activeBaseUrl = feat.baseUrl;
      if (!hasKey) {
        let agentQuestionId = null;
        if (cfg.aiMode !== 'api' && (cfg.agentSingleInbox !== false || cfg.agentFeatureInboxes?.upgradeShopper)) {
          const queued = agentInbox.createQuestion({
            feature: 'upgradeShopper',
            question: `Generate a 4-option A/B/C/D upgrade shopping plan for ${build.characterName} in ${league} (Budget: ${budgetCap.label}, Focus: ${safeFocus}/7 ${FOCUS_LABELS[safeFocus]}).\n\n${snapshot}`,
            zone: 'Upgrade Shopper',
            buildCard: `${build.characterName} L${build.level} ${build.ascendClassName || build.className}`,
            characterName: build.characterName || '',
          });
          agentQuestionId = queued.id;
          emitEvent('agent:question', queued);
        }
        const isInsufficientOfflineBudget = Boolean(budgetCap.insufficientBudget || !Number.isFinite(Number(budgetCap.maxAmount)) || Number(budgetCap.maxAmount) <= 0);
        const makeOfflineTradeItem = (spec) => {
          if (isInsufficientOfflineBudget && !spec.isSaveUp) {
            return {
              ...spec.card,
              tradeUrl: null,
              liveListings: [],
              tradeSearchStatus: 'insufficient_budget',
              tradeSearchNote: `Budget (${budgetCap.label}) converts to under 1 Exalted Orb, so no Trade search link was generated.`,
            };
          }
          const maxP = spec.isSaveUp ? budgetCap.saveUpMax : spec.maxPrice;
          const minP = spec.isSaveUp ? budgetCap.saveUpMin : undefined;
          const cur = spec.isSaveUp ? budgetCap.saveUpCurrency : budgetCap.currency;
          const tradeUrl = Number.isFinite(Number(maxP)) && Number(maxP) > 0
            ? buildTradeSearchUrl({ league, category: spec.category, title: spec.card.title, targetMods: spec.targetMods, targetStats: spec.targetStats, maxPrice: maxP, minPrice: minP, priceCurrency: cur })
            : null;
          return {
            ...spec.card,
            tradeUrl,
            liveListings: [],
            ...(tradeUrl ? {} : { tradeSearchStatus: 'insufficient_budget', tradeSearchNote: `Budget (${budgetCap.label}) could not produce a bounded Trade cap.` }),
          };
        };
        const halfBudget = budgetCap.maxAmount >= 2 ? Math.floor(budgetCap.maxAmount / 2) : (budgetCap.maxAmount > 0 ? Math.floor(budgetCap.maxAmount * 50) / 100 : 0);
        const offlinePlan = {
          league,
          budget: String(budget || budgetCap.label || ''),
          insufficientBudget: isInsufficientOfflineBudget,
          summary: analysis.bottlenecks[0]?.title || `4-Option upgrade plan for ${build.characterName} (${budgetCap.label}).`,
          recommendedOption: isInsufficientOfflineBudget ? 'C' : (analysis.bottlenecks.length >= 2 ? 'B' : 'A'),
          recommendedReason: isInsufficientOfflineBudget
            ? `Your entered budget (${budgetCap.label}) is below 1 Exalted Orb — use Option C to save up or raise your budget.`
            : 'Offline blueprint preview using PoB2 math. Connect your AI key in Settings for live PoE 2 Trade listings & target-guide diffing.',
          shoppingOptions: {
            A: {
              title: `High-DPS ${build.mainSkillName} Weapon`,
              why: 'Weapon DPS multiplies every skill damage scaling bucket.',
              totalEstimatedCost: budgetCap.label,
              items: [makeOfflineTradeItem({
                category: 'weapon',
                maxPrice: budgetCap.maxAmount,
                card: { slot: 'Weapon 1', kind: 'Rare Blueprint', title: `Higher DPS ${build.mainSkillName} Weapon`, targetStats: ['High Local Damage', '+Skill Levels'], estimatedCost: budgetCap.label, why: 'Strongest single-slot DPS jump.' },
              })],
            },
            B: {
              title: 'Multi-Slot Resist & Speed Bundle',
              why: 'Fixes multiple bottlenecks together inside your budget.',
              totalEstimatedCost: budgetCap.label,
              items: [makeOfflineTradeItem({
                category: 'armour.boots',
                maxPrice: halfBudget,
                targetMods: [{ template: '#% increased Movement Speed', min: 25 }],
                targetStats: isCiBuild ? ['30% Movement Speed', '+80 Maximum Energy Shield'] : ['30% Movement Speed', '+60 Maximum Life'],
                card: { slot: 'Boots', kind: 'Rare Blueprint', title: isCiBuild ? '30% Movement Speed + Energy Shield + Res Boots' : '30% Movement Speed + Life + Res Boots', targetStats: isCiBuild ? ['30% Movement Speed', '+Energy Shield', '+Res'] : ['30% Movement Speed', '+Life', '+Res'], estimatedCost: `${halfBudget} ${budgetCap.currency === 'divine' ? 'div' : 'ex'}`, why: 'Movement speed + defense.' },
              })],
            },
            C: {
              title: 'Save Up for an Endgame Core Breakpoint',
              extraNeeded: `Save up to ~${budgetCap.saveUpMax} ${budgetCap.saveUpCurrency}`,
              why: 'Skipping an intermediate piece saves currency long-term.',
              totalEstimatedCost: `${budgetCap.saveUpMin}–${budgetCap.saveUpMax} ${budgetCap.saveUpCurrency}`,
              items: [makeOfflineTradeItem({
                isSaveUp: true,
                category: 'armour.chest',
                targetStats: isCiBuild ? ['+250 Maximum Energy Shield', '+Spirit'] : ['+100 Life', '+Spirit'],
                card: { slot: 'Body Armour', kind: 'Rare Blueprint', title: isCiBuild ? 'Endgame High-ES + Spirit Body Armour' : 'Endgame High-Defense + Spirit Body Armour', targetStats: isCiBuild ? ['High Energy Shield', '+Spirit'] : ['High Defence', '+Life', '+Spirit'], estimatedCost: `${budgetCap.saveUpMin}–${budgetCap.saveUpMax} ${budgetCap.saveUpCurrency}`, why: 'Endgame durability spike.' },
              })],
            },
            D: {
              title: 'Smart Off-Guide / Value Pick',
              why: 'High power-per-exalted without paying streamer-Unique markup.',
              totalEstimatedCost: budgetCap.label,
              items: [makeOfflineTradeItem({
                category: 'accessory.amulet',
                maxPrice: budgetCap.maxAmount,
                targetStats: ['+1 to Level of all Skill Gems', '+Spirit'],
                card: { slot: 'Amulet', kind: 'Rare Blueprint', title: isCiBuild ? '+Skill Levels + Spirit / ES Amulet' : '+Skill Levels + Spirit / Life Amulet', targetStats: isCiBuild ? ['+Skill Levels', '+Energy Shield / Spirit'] : ['+Skill Levels', '+Life/Spirit'], estimatedCost: budgetCap.label, why: '+Skill levels scale base damage hugely.' },
              })],
            },
          },
          easyCrafts: (analysis.easyCrafts || []).map((c) => ({ slot: c.slot, action: c.suggestions.join(' · '), why: `Direct upgrade on ${c.itemName}.` })),
          skillAndSupportUpgrades: (analysis.gemChecks || []).map((g) => ({ skill: g.skill, change: g.tip, why: 'Immediate guaranteed skill boost.' })),
          passiveAndAnoint: { nextNodes: [isCiBuild ? 'Path toward nearest Energy Shield + Main Damage Cluster' : 'Path toward nearest Life/ES + Main Damage Cluster'], bestAnoint: 'Connect an AI key in Settings for exact PoE 2 1.0 anoint lookup', why: 'Instant PoB math summary.' },
          buffsAndTattoos: (analysis.runeRecs || []).map((r) => `${r.label}: ${r.reason}`).join('\n'),
        };
        if (isCiBuild) filterCiShoppingPlan(offlinePlan);
        return res.json({
          ok: true,
          mode: 'local-math',
          agentQuestionId,
          modelLabel: agentQuestionId
            ? `Instant Math + Sent to Upgrade Shopper Inbox (${agentQuestionId})`
            : 'Path of Building Math (Add API Key in Settings for full 4-Option AI shopping)',
          analysis,
          targetBuildInfo: targetBuildInfo ? { kind: targetBuildInfo.kind, label: targetBuildInfo.label, guideUrl: targetBuildInfo.guideUrl } : null,
          plan: offlinePlan,
          sources: [],
        });
      }

      const targetSection = targetBuildInfo
        ? (targetBuildInfo.kind === 'pob2' && targetBuildInfo.targetBuild
            ? diffCurrentVsTargetBuild(build, targetBuildInfo.targetBuild)
            : `=== TARGET BUILD GUIDE ===\nURL: ${targetBuildInfo.guideUrl || 'N/A'}\nTitle: ${targetBuildInfo.label}\n${targetBuildInfo.guideExcerpt || ''}`)
        : '';

      const labLines = [];
      if (pobLab?.scenarios) {
        const bSc = pobLab.scenarios.bossing || pobLab.scenarios.mapping || pobLab.scenarios.unbuffed;
        if (bSc?.perSkill?.length) {
          labLines.push(`Per-Skill PoB2 Math: ${bSc.perSkill.map((sk) => `${sk.skillName || sk.shortName}=${sk.value} ${sk.metricLabel || 'DPS'}`).join(' | ')}`);
        }
      }
      if (pobLab?.statWeights?.length) {
        labLines.push(`PoB2 Stat Weights: ${pobLab.statWeights.slice(0, 6).map((w) => `${w.label} (+${w.dpsDeltaPct}% DPS / +${w.ehpDeltaPct}% EHP)`).join(' | ')}`);
      }
      if (playstyle?.primarySkills?.length) {
        labLines.push(`Checked Main Damage Skills: ${playstyle.primarySkills.join(', ')}`);
      }
      if (Number(playstyle?.maxSupportTier || 0) > 0) {
        labLines.push(`Player Max Support Gem Tier Available: Tier ${Number(playstyle.maxSupportTier)} (prioritize Tier 1–${Number(playstyle.maxSupportTier)} supports for immediate upgrades!)`);
      }
      const labSection = labLines.length ? `\n\n=== LOCAL PATH OF BUILDING 2 LAB MATH ===\n${labLines.join('\n')}` : '';

      const ciRule = isCiBuild
        ? ' CRITICAL CHAOS INOCULATION RULE: This character uses Chaos Inoculation (Maximum Life is locked to 1). NEVER recommend Maximum Life, Life Regen, Life Leech, or Life Flasks on any gear, craft, passive, or trade filter; prioritize Energy Shield, Spirit, resistances, and damage.'
        : '';
      const systemPrompt =
        `You are an elite Path of Exile 2 (PoE 2 1.0) Build Advisor & Trade Shopper. Return ONLY valid JSON (no markdown fences) with keys: summary, recommendedOption ("A"|"B"|"C"|"D"), recommendedReason, shoppingOptions ({A,B,C,D} each with title, why, totalEstimatedCost, optional extraNeeded for C, and items:[{slot,kind,title,uniqueName,tradeCategory,targetStats,tradeStatFilters:[{template,min}],maxPrice,priceCurrency,estimatedCost,why}]), easyCrafts ([{slot,action,why}]), skillAndSupportUpgrades ([{skill,change,why}]), passiveAndAnoint ({nextNodes,bestAnoint,why}), buffsAndTattoos (string). Path of Exile 2 1.0 ONLY — never mix in PoE 1!${ciRule}`;
      const userPrompt = `League: ${league} (Divine ≈ ${divineExaltedRate} ex)\nFocus: ${safeFocus}/7 (${FOCUS_LABELS[safeFocus]})\nBudget: ${budgetCap.label} (Save-Up C: ${budgetCap.saveUpMin}–${budgetCap.saveUpMax} ${budgetCap.saveUpCurrency})\n\n${snapshot}${labSection}${targetSection ? `\n\n${targetSection}` : ''}`;
      const raw = await callAiProvider({
        provider: activeProvider,
        apiKey: activeApiKey,
        model: activeModel,
        baseUrl: activeBaseUrl,
        reasoningEffort: feat.reasoningEffort,
        systemPrompt,
        userPrompt,
        enableGeminiSearch: cfg.geminiSearchGrounding !== false,
        fetchImpl,
      });
      const cleaned = String(raw.text || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
      let plan = null;
      try { plan = JSON.parse(cleaned); } catch {
        const m = cleaned.match(/\{[\s\S]*\}/);
        if (m) try { plan = JSON.parse(m[0]); } catch { /* ignore */ }
      }
      const normalizeShoppingOptions = (rawOpts) => {
        const clean = {};
        if (!rawOpts || typeof rawOpts !== 'object' || Array.isArray(rawOpts)) return clean;
        const genericUniqueRe = /^(?:unique|best|budget|recommended|upgrade|bis|endgame|cheap)\b/i;
        for (const k of ['A', 'B', 'C', 'D']) {
          const opt = rawOpts[k];
          if (!opt || typeof opt !== 'object' || Array.isArray(opt)) continue;
          const items = Array.isArray(opt.items)
            ? opt.items
                .filter((it) => it && typeof it === 'object' && !Array.isArray(it))
                .map((it) => {
                  const rawTitle = String(it.title || it.name || '').trim();
                  let uniqueName = normalizeUniqueName(it.uniqueName);
                  const isUniqueKind = /^unique(?:\b|$)/i.test(String(it.kind || '').trim());
                  if (!uniqueName && isUniqueKind && rawTitle && normalizeUniqueName(rawTitle) && !genericUniqueRe.test(rawTitle)) {
                    uniqueName = rawTitle.replace(/\s*\([^)]{1,30}\)\s*$/, '').trim();
                  }
                  const next = {
                    ...it,
                    uniqueName,
                    kind: (uniqueName || isUniqueKind) ? 'Unique' : (it.kind || 'Rare Blueprint'),
                  };
                  if (isUniqueKind && !uniqueName) {
                    next.tradeSearchStatus = 'invalid_unique';
                    next.tradeSearchNote = 'Unique item name was missing or a placeholder, so no generic Trade search was run.';
                  }
                  return next;
                })
            : [];
          clean[k] = { ...opt, items };
        }
        return clean;
      };
      if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
        plan = {
          summary: 'The AI returned a text summary instead of structured A/B/C/D upgrade cards — click Retry Plan to try again.',
          parseWarning: 'Structured shopping cards could not be parsed from the AI response. Click Retry Plan to try again.',
          recommendedOption: 'A',
          recommendedReason: '',
          shoppingOptions: {},
          easyCrafts: [],
          skillAndSupportUpgrades: [],
          passiveAndAnoint: { nextNodes: [], bestAnoint: '', why: cleaned.slice(0, 500) },
          buffsAndTattoos: '',
        };
      } else {
        plan.shoppingOptions = normalizeShoppingOptions(plan.shoppingOptions);
        if (isCiBuild) filterCiShoppingPlan(plan);
        if (!Object.keys(plan.shoppingOptions).some((k) => plan.shoppingOptions[k].items.length > 0)) {
          plan.parseWarning = 'The AI returned a partial summary without A/B/C/D gear cards. Click Retry Plan to try again.';
        }
      }

      // Enrich Options A, B, C, D with LIVE PoE 2 Trade listings (shared normalized prices + polite stagger + fail-fast 429 cooldown!)
      const tradeMode = String(playstyle?.tradeMode || 'both').toLowerCase();
      let tradeCalls = 0;
      let rateLimited = false;
      for (const key of ['A', 'B', 'C', 'D']) {
        const opt = plan.shoppingOptions?.[key];
        if (!opt || !Array.isArray(opt.items)) continue;
        opt.items = opt.items.filter((it) => it && typeof it === 'object').slice(0, key === 'B' ? 3 : 2);
        // Enforce aggregate budget across ALL multi-item finite options (A, B, D), not just B!
        let remainingBundleEx = key !== 'C' && opt.items.length > 1
          ? Math.max(0, Number(budgetCap.maxExalted || (budgetCap.currency === 'divine' ? budgetCap.maxAmount * divineExaltedRate : budgetCap.maxAmount)))
          : null;
        for (let idx = 0; idx < opt.items.length; idx += 1) {
          const item = opt.items[idx];
          const remainingSlots = Math.max(1, opt.items.length - idx);
          const { currency: priceCurrency, maxPrice, minPrice, insufficientBudget } = normalizeShoppingItemPrice({
            item,
            key,
            itemCount: opt.items.length,
            remainingBudgetEx: remainingBundleEx,
            remainingItems: remainingSlots,
            budgetCap,
            divineExaltedRate,
          });
          if (remainingBundleEx !== null && !insufficientBudget) {
            const usedEx = priceCurrency === 'divine' ? Number((Number(maxPrice || 0) * divineExaltedRate).toFixed(2)) : Number(maxPrice || 0);
            remainingBundleEx = Math.max(0, Number((remainingBundleEx - usedEx).toFixed(2)));
          }
          const targetMods = Array.isArray(item.tradeStatFilters) ? item.tradeStatFilters : [];
          const targetStats = Array.isArray(item.targetStats) ? item.targetStats : [];
          const cleanUnique = normalizeUniqueName(item.uniqueName);
          const itemIsUnique = isUniqueItemCard(item);
          const hasCiIncompatibleFilter = [targetMods, targetStats, item.targetMods]
            .some((arr) => Array.isArray(arr) && arr.some((e) => e && typeof e === 'object' && e.ciIncompatible === true));

          if (insufficientBudget) {
            item.tradeUrl = null;
            item.liveListings = [];
            item.extraListingIds = [];
            item.liveQueryId = '';
            item.tradeMode = tradeMode;
            item.tradeSearchStatus = 'insufficient_budget';
            item.tradeSearchNote = `Budget (${budgetCap.label}) converts to under 1 Exalted Orb, so no live Trade search was run.`;
            continue;
          }
          if (isCiBuild && hasCiIncompatibleFilter) {
            item.tradeUrl = null;
            item.liveListings = [];
            item.extraListingIds = [];
            item.liveQueryId = '';
            item.tradeMode = tradeMode;
            item.tradeSearchStatus = 'ci_blocked';
            item.tradeSearchNote = 'Contains a required Life modifier incompatible with Chaos Inoculation, so no Trade search was run.';
            continue;
          }
          if (itemIsUnique && !cleanUnique) {
            item.tradeUrl = null;
            item.liveListings = [];
            item.extraListingIds = [];
            item.liveQueryId = '';
            item.tradeMode = tradeMode;
            item.tradeSearchStatus = 'invalid_unique';
            item.tradeSearchNote = 'Unique item name was missing or a placeholder, so no generic Trade search was run.';
            continue;
          }

          const prebuiltQuery = buildUpgradeTradeQuery({
            uniqueName: itemIsUnique && cleanUnique ? cleanUnique : '',
            category: !itemIsUnique ? (item.tradeCategory || '') : '',
            title: item.title || '',
            targetMods,
            targetStats,
            maxPrice,
            minPrice,
            priceCurrency,
            tradeMode,
            statsIndex: trade?.statsIndex || null,
          });
          if (prebuiltQuery?.insufficientBudget) {
            item.tradeUrl = null;
            item.liveListings = [];
            item.extraListingIds = [];
            item.liveQueryId = '';
            item.tradeMode = tradeMode;
            item.tradeSearchStatus = 'insufficient_budget';
            item.tradeSearchNote = `Budget (${budgetCap.label}) is below the minimum enforceable Trade price cap; no live Trade search was run.`;
            continue;
          }
          const preUnresolved = Array.isArray(prebuiltQuery?.unresolvedTargetMods) ? prebuiltQuery.unresolvedTargetMods : [];
          item.unresolvedTargetMods = preUnresolved;
          item.tradeUrl = buildTradeSearchUrl({
            league,
            prebuiltQuery,
            itemName: itemIsUnique && cleanUnique ? cleanUnique : null,
            category: !itemIsUnique ? (item.tradeCategory || null) : null,
            title: item.title || '',
            targetMods,
            targetStats,
            maxPrice,
            minPrice,
            priceCurrency,
            tradeMode,
            statsIndex: trade?.statsIndex || null,
          });
          item.liveListings = [];
          item.extraListingIds = [];
          item.liveQueryId = '';
          item.tradeMode = tradeMode;
          item.tradeSearchStatus = 'pending';
          if (rateLimited) {
            item.tradeSearchStatus = 'rate_limited';
            const unresSuffix = item.unresolvedTargetMods.length
              ? ` Note: could not auto-filter (${item.unresolvedTargetMods.join('; ')}) — verify those rolls on Trade.`
              : '';
            item.tradeSearchNote = `PoE 2 Trade temporarily rate-limited live preview — click Open Trade Listing ↗ to view directly.${unresSuffix}`;
            continue;
          }
          if (tradeCalls > 0) {
            await new Promise((r) => setTimeout(r, 450));
          }
          tradeCalls += 1;
          try {
            const res = await trade.searchUpgradeListing({
              league,
              uniqueName: itemIsUnique ? cleanUnique : '',
              category: !itemIsUnique ? (item.tradeCategory || '') : '',
              title: item.title || '',
              targetMods,
              targetStats,
              maxPrice,
              minPrice,
              priceCurrency,
              tradeMode,
              divineExaltedRate,
              limit: 10,
            });
            if (res?.tradeUrl) item.tradeUrl = res.tradeUrl;
            item.liveListings = res?.listings || [];
            item.liveTotalMatches = res?.total || 0;
            item.liveQueryId = res?.queryId || '';
            item.continuationToken = res?.continuationToken || '';
            item.extraListingIds = res?.extraListingIds || [];
            item.relaxedSearch = Boolean(res?.relaxed);
            item.statlessFallback = Boolean(res?.statlessFallback);
            item.unresolvedTargetMods = Array.isArray(res?.unresolvedTargetMods) ? res.unresolvedTargetMods : preUnresolved;
            item.tradeSearchStatus = item.liveListings.length ? 'ok' : 'zero_matches';
            if (!item.liveListings.length) {
              const unresSuffix = item.unresolvedTargetMods.length
                ? ` Also note: requested mod(s) could not be auto-filtered (${item.unresolvedTargetMods.join('; ')}).`
                : '';
              item.tradeSearchNote = `No exact live listings matched right now — click Open Trade Listing ↗ to view or adjust filters.${unresSuffix}`;
            } else if (item.statlessFallback && item.unresolvedTargetMods.length) {
              item.tradeSearchNote = `Requested mod(s) could not be filtered on Trade (${item.unresolvedTargetMods.join('; ')}) — showing unfiltered category/price results; verify rolls carefully.`;
            } else if (item.unresolvedTargetMods.length) {
              item.tradeSearchNote = `Some requested mod(s) could not be auto-filtered (${item.unresolvedTargetMods.join('; ')}) — verify those rolls on Trade.`;
            }
          } catch (err) {
            const is429 = err?.status === 429 || /429/.test(String(err?.message || ''));
            if (is429) rateLimited = true;
            item.tradeSearchStatus = is429 ? 'rate_limited' : 'error';
            const unresSuffix = item.unresolvedTargetMods.length
              ? ` Note: could not auto-filter (${item.unresolvedTargetMods.join('; ')}) — verify those rolls on Trade.`
              : '';
            item.tradeSearchNote = is429
              ? `PoE 2 Trade temporarily rate-limited live preview — click Open Trade Listing ↗ to view directly.${unresSuffix}`
              : `Live preview unavailable — click Open Trade Listing ↗ to view directly.${unresSuffix}`;
          }
        }
      }

      res.json({
        ok: true,
        mode: 'byok-build-advisor',
        modelLabel: `${activeProvider} · ${activeModel || 'default'}`,
        analysis,
        targetBuildInfo: targetBuildInfo ? { kind: targetBuildInfo.kind, label: targetBuildInfo.label, guideUrl: targetBuildInfo.guideUrl } : null,
        plan,
        sources: raw.sources || [],
        searchEntryPoint: raw.searchEntryPoint || null,
      });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Build Advisor failed' });
    }
  });

  app.post('/api/trade/fetch-more', requireLocalTokenIfSet, async (req, res) => {
    try {
      const cfg = configStore.load();
      const {
        queryId = '',
        ids = [],
        continuationToken = '',
        league = cfg.poe2League || 'Conquerors of Wraeclast',
        tradeMode = 'both',
      } = req.body || {};
      const cleanQid = String(queryId || '').trim();
      const cleanIds = (Array.isArray(ids) ? ids : [])
        .map((x) => String(x || '').trim())
        .filter((x) => /^[a-z0-9]{8,128}$/i.test(x))
        .slice(0, 10);
      if (!cleanQid || !/^[a-z0-9_-]{1,4096}$/i.test(cleanQid) || !cleanIds.length) {
        return res.status(400).json({ error: 'Invalid Trade pagination request.' });
      }
      let divineExaltedRate = 120;
      const currencyRatesMap = {};
      try {
        const rates = await currency.getRates(league);
        if (rates?.divineExaltedRate && rates.divineExaltedRate > 10) divineExaltedRate = Math.round(rates.divineExaltedRate);
        for (const r of rates?.rates || []) {
          const nm = String(r?.name || '').toLowerCase().trim();
          const exVal = Number(r?.exaltedValue || 0);
          if (nm && exVal > 0) currencyRatesMap[nm] = exVal;
        }
      } catch { /* fallback 120 */ }
      const out = await trade.fetchMoreUpgradeListings({
        queryId: cleanQid,
        ids: cleanIds,
        continuationToken: String(continuationToken || '').trim().slice(0, 128),
        league,
        divineExaltedRate,
        currencyRatesMap,
        tradeMode,
      });
      if (out?.ok === false) {
        return res.status(out.expired ? 410 : 400).json({ error: out.error || 'Could not load more listings' });
      }
      res.json({ ok: true, listings: out.listings || [] });
    } catch (err) {
      res.status(err?.status === 429 ? 429 : 500).json({ error: err.message || 'Could not load more listings' });
    }
  });

  // Build Advisor: "💬 Ask About This" contextual what-if question
  app.post('/api/build/ask', requireLocalTokenIfSet, async (req, res) => {
    try {
      const cfg = configStore.load();
      const { build = null, taggedRec = '', question = '', focusTick = 4, budget = '1-5 div', league = cfg.poe2League || 'Conquerors of Wraeclast' } = req.body || {};
      if (!build || !String(question || '').trim()) return res.status(400).json({ error: 'Import your character and type a question first.' });
      const safeFocus = Math.max(1, Math.min(7, Number(focusTick || 4)));
      const pobLabForAsk = req.body?.pobLab || null;
      const isCiAsk = isChaosInoculationBuild(build, pobLabForAsk);
      const analysis = analyzeBuild(build, { focusTick: safeFocus, budget, league, isCi: isCiAsk, pobLab: pobLabForAsk });
      const snapshot = summarizeBuildForAi(build, analysis, req.body?.playstyle || null, pobLabForAsk);
      const fullQ = `${taggedRec ? `[Regarding: ${taggedRec}] ` : ''}${question}\n\n[Exact PoB2 Stats]\n${snapshot}`;

      const hasKey = cfg.aiMode === 'api' && (cfg.aiProvider === 'ollama' || Boolean(String(cfg.apiKeys?.[cfg.aiProvider] || '').trim()));
      const feat = resolveFeatureAi(cfg, 'buildCoach');
      const activeProvider = feat.provider;
      const activeApiKey = feat.apiKey;
      const activeModel = feat.model;
      const activeBaseUrl = feat.baseUrl;
      if (!hasKey) {
        if (cfg.aiMode === 'api') {
          return res.status(400).json({
            ok: false,
            code: 'API_KEY_MISSING',
            error: 'Your selected AI provider API key is missing or unavailable. Open Settings to configure your API key, or switch to Local Agent Inbox mode.',
          });
        }
        const queued = agentInbox.createQuestion({
          feature: 'buildCoach',
          question: fullQ,
          zone: 'Build Advisor',
          buildCard: `${build.characterName} L${build.level} ${build.ascendClassName || build.className}`,
          characterName: build.characterName || '',
        });
        emitEvent('agent:question', queued);
        return res.json({
          ok: true,
          modelLabel: 'Local Agent Inbox',
          answer: `Sent to your Local Agent Inbox (${queued.id}) with your full Path of Building 2 stats attached!`,
          tldr: 'Sent to Local Agent Inbox.',
          sources: [],
        });
      }

      const raw = await callAiProvider({
        provider: activeProvider,
        apiKey: activeApiKey,
        model: activeModel,
        baseUrl: activeBaseUrl,
        reasoningEffort: feat.reasoningEffort,
        systemPrompt: 'You are a Path of Exile 2 (PoE 2 1.0) Build Advisor. Use the exact Path of Building 2 stats provided (DPS, EHP, Phys/Fire/Cold/Lightning/Chaos Max Hit, Resistances, Skills) to answer the player clearly in plain English.',
        userPrompt: fullQ,
        enableGeminiSearch: cfg.geminiSearchGrounding !== false,
        fetchImpl,
      });
      res.json({ ok: true, modelLabel: `${activeProvider} · ${activeModel || 'default'}${feat.reasoningEffort ? ` (${feat.reasoningEffort})` : ''}`, answer: raw.text, tldr: String(raw.text || '').split('\n')[0].slice(0, 160), sources: raw.sources || [], searchEntryPoint: raw.searchEntryPoint || null });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Build question failed' });
    }
  });

  // Build Advisor: Live Liquid/Distilled Emotion prices from poe.ninja for Top 20 Anointments Tier List
  app.get('/api/build/emotion-prices', async (req, res) => {
    const cfg = configStore.load();
    const league = String(req.query.league || cfg.poe2League || 'Conquerors of Wraeclast');
    try {
      const del = await currency.getCategory(league, 'Delirium', { requireConversionEvidence: true });
      const conversionVerified = del?.exaltedConversionVerified === true && !del?.error;
      const emotions = {};
      const shortNames = ['Ire', 'Guilt', 'Greed', 'Paranoia', 'Envy', 'Disgust', 'Despair', 'Fear', 'Suffering', 'Isolation', 'Contempt', 'Ferocity', 'Melancholy'];
      const rows = conversionVerified ? (Array.isArray(del?.rates) ? del.rates : (Array.isArray(del?.items) ? del.items : [])) : [];
      for (const item of rows) {
        if (item?.exaltedConversionVerified === false) continue;
        const name = String(item.name || '');
        if (/ancient|splinter|simulacrum/i.test(name)) continue;
        for (const s of shortNames) {
          const re = new RegExp(`\\b${s}$`, 'i');
          if (re.test(name) && /(?:liquid|distilled)/i.test(name)) {
            emotions[s.toLowerCase()] = {
              shortName: s,
              fullName: name,
              exaltedValue: Number(item.exaltedValue || 0),
              divineValue: item.divineValue != null ? Number(item.divineValue) : null,
            };
          }
        }
      }
      res.json({ ok: true, league, divineExaltedRate: del?.divineExaltedRate || 100, exaltedConversionVerified: conversionVerified, emotions });
    } catch (err) {
      res.json({ ok: true, league, divineExaltedRate: 100, exaltedConversionVerified: false, emotions: {}, error: err.message });
    }
  });

  // Goal-First Quick Actions (Public Edition: Instant PoB2 Math ($0) OR user's API key with goalTriage model/effort!)
  app.post('/api/build/goal-triage', requireLocalTokenIfSet, async (req, res) => {
    try {
      const cfg = configStore.load();
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const {
        goal: rawGoal = 'dying',
        budgetText: rawBudgetText = '',
        mode = '',
        build = null,
        pobLab = null,
        shopperPlan = null,
        playstyle = null,
        league = cfg.poe2League || 'Conquerors of Wraeclast',
      } = body;
      if (!build || typeof build !== 'object') return res.status(400).json({ error: 'Import your character from Path of Building 2 first.' });

      const g = ['dying', 'bosses', 'budget'].includes(String(rawGoal || '').toLowerCase())
        ? String(rawGoal).toLowerCase()
        : 'dying';
      const budgetText = String(rawBudgetText || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 40);

      const isCiTriage = isChaosInoculationBuild(build, pobLab);
      const analysis = analyzeBuild(build, {
        focusTick: Math.max(1, Math.min(7, Number(playstyle?.focusTick || 4))),
        budget: budgetText || '1-5 div',
        league: String(league || 'Conquerors of Wraeclast').slice(0, 60),
        isCi: isCiTriage,
        pobLab,
      });

      const rawShopOpts = shopperPlan?.shoppingOptions || shopperPlan?.options || {};
      const effectiveShopperPlan = shopperPlan && typeof shopperPlan === 'object'
        ? (isCiTriage ? filterCiShoppingPlan(JSON.parse(JSON.stringify(shopperPlan))) : shopperPlan)
        : null;
      const shopOpts = effectiveShopperPlan?.shoppingOptions || effectiveShopperPlan?.options || {};
      const liveCurrencyExMap = { exalted: 1 };
      const unavailableLiveCurrencies = new Set();
      const nonExRe = /\b(?:mirrors?|mir|div(?:ine)?s?|chaos|annul(?:ment)?s?|vaal|alch(?:emy)?|regals?)\b|\b\d+(?:\.\d+)?\s*[dc]\b/i;
      const needsLiveTriageRate = (() => {
        if (g !== 'budget' || !budgetText) return false;
        if (nonExRe.test(String(budgetText))) return true;
        for (const opt of Object.values(shopOpts || {})) {
          if (nonExRe.test(String(opt?.totalEstimatedCost || opt?.totalEstimate || ''))) return true;
          if (Array.isArray(opt?.items) && opt.items.some((it) => nonExRe.test(String(it?.estimatedCost || '')))) return true;
        }
        if (Array.isArray(pobLab?.anointments) && pobLab.anointments.some((a) => nonExRe.test(String(a?.costLabel || a?.costText || '')))) return true;
        return false;
      })();
      if (needsLiveTriageRate) {
        let rateTimer = null;
        try {
          const lgStr = String(league || 'Conquerors of Wraeclast').slice(0, 60);
          const fetchRatesPromise = typeof currency.getCategory === 'function'
            ? currency.getCategory(lgStr, 'Currency', { requireConversionEvidence: true })
            : currency.getRates(lgStr);
          const rates = await Promise.race([
            fetchRatesPromise,
            new Promise((resolve) => { rateTimer = setTimeout(() => resolve(null), 2500); rateTimer.unref?.(); }),
          ]);
          const conversionVerified = Boolean(rates && rates.exaltedConversionVerified !== false);
          if (conversionVerified && rates?.divineExaltedRate && Number(rates.divineExaltedRate) > 0) {
            liveCurrencyExMap.divine = Number(rates.divineExaltedRate);
          }
          if (conversionVerified) {
            for (const row of (Array.isArray(rates?.rates) ? rates.rates : [])) {
              if (row?.exaltedConversionVerified === false) continue;
              const nm = String(row?.name || '').trim().toLowerCase();
              const exVal = Number(row?.exaltedValue);
              if (!nm || !Number.isFinite(exVal) || exVal <= 0) continue;
              if (nm === 'mirror of kalandra') liveCurrencyExMap.mirror = exVal;
              else if (nm === 'divine orb') liveCurrencyExMap.divine = exVal;
              else if (nm === 'chaos orb') liveCurrencyExMap.chaos = exVal;
              else if (nm === 'orb of annulment') liveCurrencyExMap.annul = exVal;
              else if (nm === 'vaal orb') liveCurrencyExMap.vaal = exVal;
              else if (nm === 'orb of alchemy') liveCurrencyExMap.alchemy = exVal;
              else if (nm === 'regal orb') liveCurrencyExMap.regal = exVal;
            }
          }
        } catch { /* live rates unavailable — handled fail-closed below */ } finally {
          if (rateTimer) clearTimeout(rateTimer);
        }
      }
      const normalizeCurrencyUnit = (rawUnit) => {
        const u = String(rawUnit || '').toLowerCase();
        if (u.startsWith('mir')) return 'mirror';
        if (u.startsWith('d')) return 'divine';
        if (u.startsWith('c')) return 'chaos';
        if (u.startsWith('annul')) return 'annul';
        if (u.startsWith('vaal')) return 'vaal';
        if (u.startsWith('alch')) return 'alchemy';
        if (u.startsWith('regal')) return 'regal';
        return 'exalted';
      };
      // Parse monetary expressions ("5 ex + 1 div", "10-20 ex", "15 vaal", "10 chaos (~25 ex)",
      // "~90 ex or 0.75 div", "1.5 div = 180 ex", "1.5 div / 180 ex", "100 ex + (50 ex crafting)")
      // while treating "or", "=", "≈", "/", and non-additive parentheticals as alternatives, preserving
      // additive parentheticals like "+ (50 ex crafting)", and rejecting uncapped "90+ ex" item costs
      // against a finite budget!
      const parseCostTerms = (rawCost, { allowOpenEnded = false } = {}) => {
        const unitPat = '(?:mirrors?|mir\\b|div(?:ine)?s?|d\\b|ex(?:alt(?:ed)?)?s?|exa\\b|ex\\b|e\\b|chaos|c\\b|annul(?:ment)?s?|vaal|regals?|alch(?:emy)?)';
        const numPat = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
        const pricePat = `(?:~|≈)?\\s*${numPat}(?:\\s*(?:-|to)\\s*${numPat})?\\s*${unitPat}`;
        let s = String(rawCost || '')
          .replace(/,/g, '')
          .replace(/[–—]/g, '-')
          // Strip leading approximation prefixes ("≈90 ex", "= 90 ex", "~90 ex") BEFORE stripping secondary alternatives!
          .replace(/^\s*(?:~|≈|=|approx\.?|about)\s*/i, '')
          // Unwrap ADDITIVE parentheticals like "100 ex + (50 ex crafting)" or "100 ex (+50 ex crafting)" BEFORE stripping equivalents!
          .replace(/([+&]|\band\b|\bplus\b)\s*\(([^)]*)\)/gi, '$1 $2')
          .replace(/\(\s*(?:\+|plus\b)\s*([^)]*)\)/gi, ' + $1')
          // Strip remaining non-additive parenthetical notes/equivalents like "(~25 ex)", "(~1.5 div / 72 chaos)", "(ring + amulet)"
          .replace(/\([^)]*\)/g, ' ')
          // Strip alternative currency representations joined by "or", "=", "≈", or "/" (keep primary price only!)
          .replace(new RegExp(`(?<!^\\s*)(?:\\s+(?:or)\\s+|\\s*(?:=|≈|\\/)\\s*)${pricePat}`, 'gi'), ' ')
          .toLowerCase()
          .trim();
        if (!s) return null;
        // Reject negative prices/budgets ("-10 ex", "-.5 div", "5 ex + -2 ex") while still allowing valid ranges like "10-20 ex"
        if (/(?:^|[\s(+&])-\s*(?:\d|\.\d)/.test(s)) return null;
        const openEndedCostRe = new RegExp(
          `(?:${numPat}\\s*\\+\\s*${unitPat}|${numPat}\\s*${unitPat}\\s*(?:\\+|\\bor\\s+more\\b|\\band\\s+up\\b|\\bminimum\\b|\\bmin\\b)|\\b(?:over|above|more\\s+than|at\\s+least|starting\\s+at|minimum)\\s+${numPat}\\s*${unitPat})`,
          'i'
        );
        if (openEndedCostRe.test(s)) {
          if (!allowOpenEnded) return null;
          s = s
            .replace(new RegExp(`(${numPat})\\+(?=\\s*${unitPat})`, 'gi'), '$1')
            .replace(new RegExp(`(${numPat}\\s*${unitPat})\\s*(?:\\+|\\bor\\s+more\\b|\\band\\s+up\\b|\\bminimum\\b|\\bmin\\b)`, 'gi'), '$1');
        }
        // Reject unpriced additive crafting/currency suffixes (e.g., "25 ex + craft", "80 ex + crafting cost") under finite budgets!
        if (!allowOpenEnded && /(?:[+&]|\band\b|\bplus\b)\s*(?:craft(?:ing)?|rolling|annul(?:ling)?|fractur(?:e|ing)|omen|currency|extra|more|fees?|costs?|unknown|unpriced|tbd)\b/i.test(s)) {
          return null;
        }
        const termRe = new RegExp(`(?:(${numPat})\\s*[x×]\\s*)?(${numPat})(?:\\s*(?:-|to)\\s*(${numPat}))?\\s*(${unitPat})`, 'gi');
        const terms = [];
        let m;
        while ((m = termRe.exec(s)) !== null) {
          const mult = m[1] ? Number(m[1]) : 1;
          const baseAmt = Number(m[3] || m[2]);
          const amt = baseAmt * mult;
          if (!Number.isFinite(amt) || amt <= 0) return null;
          terms.push({ amount: amt, unit: normalizeCurrencyUnit(m[4]) });
        }
        if (!terms.length) return null;
        const unparsedCompoundNumericRe = /(?:[+&]|\band\b|\bplus\b)\s*(?:~|≈)?\s*(?:\d|\.\d)/gi;
        const numericPlusCount = (s.match(unparsedCompoundNumericRe) || []).length;
        if (numericPlusCount > 0 && terms.length <= numericPlusCount) return null;
        if (/(?:[+&]|\band\b|\bplus\b)\s*(?:unknown|unpriced|tbd)\b/i.test(s)) return null;
        return terms;
      };
      const isOpenEndedBudget = g === 'budget' && !/^\s*-/.test(String(budgetText || '')) && /\b(?:\d+(?:\.\d+)?|\.\d+)\s*\+\s*(?:mirrors?|mir\b|div(?:ine)?s?|d\b|ex(?:alt(?:ed)?)?s?|exa\b|ex\b|chaos)/i.test(String(budgetText || ''));
      const budgetTerms = g === 'budget' && budgetText ? parseCostTerms(budgetText, { allowOpenEnded: isOpenEndedBudget }) : null;
      const singleBudgetUnit = budgetTerms && budgetTerms.every((t) => t.unit === budgetTerms[0].unit) ? budgetTerms[0].unit : null;
      const singleBudgetTotal = singleBudgetUnit ? budgetTerms.reduce((s, t) => s + t.amount, 0) : null;
      const parseCostToEx = (rawCost, opts = {}) => {
        const terms = parseCostTerms(rawCost, opts);
        if (!terms) return null;
        let total = 0;
        for (const t of terms) {
          const rate = liveCurrencyExMap[t.unit];
          if (!Number.isFinite(rate) || rate <= 0) {
            unavailableLiveCurrencies.add(t.unit);
            return null;
          }
          total += t.amount * rate;
        }
        return total;
      };
      const requestedBudgetEx = isOpenEndedBudget
        ? 1e9
        : (g === 'budget' && budgetText ? parseCostToEx(budgetText) : null);
      const costFitsBudget = (rawCost) => {
        if (g !== 'budget' || !budgetText) return true;
        if (isOpenEndedBudget) {
          return Boolean(parseCostTerms(rawCost, { allowOpenEnded: true }));
        }
        if (requestedBudgetEx !== null) {
          const c = parseCostToEx(rawCost);
          return c !== null && c <= requestedBudgetEx;
        }
        // Offline / missing-rate fallback: allow exact same-unit comparison including compound same-unit sums (e.g. "5 regal + 3 regal" <= "10 regal")!
        if (singleBudgetUnit && singleBudgetTotal !== null) {
          const terms = parseCostTerms(rawCost);
          if (terms && terms.every((t) => t.unit === singleBudgetUnit)) {
            const sum = terms.reduce((s, t) => s + t.amount, 0);
            return sum <= singleBudgetTotal;
          }
        }
        return false;
      };
      const optionFitsBudget = (opt) => {
        if (g !== 'budget' || !budgetText || !opt) return true;
        const hasAgg = Boolean(String(opt.totalEstimatedCost || opt.totalEstimate || '').trim());
        const hasItems = Array.isArray(opt.items) && opt.items.length > 0;
        if (isOpenEndedBudget) {
          if (hasItems) return opt.items.every((it) => Boolean(parseCostTerms(it?.estimatedCost, { allowOpenEnded: true })));
          return hasAgg && Boolean(parseCostTerms(opt.totalEstimatedCost || opt.totalEstimate, { allowOpenEnded: true }));
        }
        if (requestedBudgetEx !== null) {
          const aggCostEx = hasAgg ? parseCostToEx(opt.totalEstimatedCost || opt.totalEstimate) : null;
          if (hasAgg && aggCostEx === null) return false;
          if (hasItems) {
            let sum = 0;
            for (const it of opt.items) {
              const c = parseCostToEx(it?.estimatedCost);
              // Incomplete / unpriced items can NEVER pass an explicit budget cap, even when totalEstimatedCost is declared!
              if (c === null) return false;
              sum += c;
            }
            const effectiveTotal = aggCostEx !== null ? Math.max(aggCostEx, sum) : sum;
            return effectiveTotal <= requestedBudgetEx;
          }
          return aggCostEx !== null && aggCostEx <= requestedBudgetEx;
        }
        // Offline same-unit reconciliation (supports compound same-unit expressions like "4 regal + 2 regal" <= "10 regal")
        if (singleBudgetUnit && singleBudgetTotal !== null) {
          const sumSameUnit = (terms) => (terms && terms.every((t) => t.unit === singleBudgetUnit)
            ? terms.reduce((s, t) => s + t.amount, 0)
            : null);
          const aggAmt = hasAgg ? sumSameUnit(parseCostTerms(opt.totalEstimatedCost || opt.totalEstimate)) : null;
          if (hasAgg && aggAmt === null) return false;
          if (hasItems) {
            let sum = 0;
            for (const it of opt.items) {
              const itAmt = sumSameUnit(parseCostTerms(it?.estimatedCost));
              if (itAmt === null) return false;
              sum += itAmt;
            }
            const effectiveAmt = aggAmt !== null ? Math.max(aggAmt, sum) : sum;
            return effectiveAmt <= singleBudgetTotal;
          }
          return aggAmt !== null && aggAmt <= singleBudgetTotal;
        }
        return false;
      };
      const shopperLeague = String(shopperPlan?._league || shopperPlan?.league || '').trim().toLowerCase();
      const currentLeagueNorm = String(league || '').trim().toLowerCase();
      const isStaleShopperPlan = Boolean(
        shopperPlan?.staleAfterBuildUpdate ||
        (shopperLeague && currentLeagueNorm && shopperLeague !== currentLeagueNorm)
      );
      const normEquipSlot = (raw) => {
        const s = String(raw || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
        if (!s) return '';
        if (s === 'ring 1' || s === 'ring1' || s === 'left ring') return 'ring 1';
        if (s === 'ring 2' || s === 'ring2' || s === 'right ring') return 'ring 2';
        if (s === 'ring' || s === 'rings') return 'ring';
        if (s === 'weapon 1' || s === 'weapon1' || s === 'main hand') return 'weapon 1';
        if (s === 'weapon 2' || s === 'weapon2' || s === 'off hand' || s === 'offhand') return 'weapon 2';
        if (s === 'body' || s === 'chest' || s === 'body armor' || s === 'body armour') return 'body armour';
        if (s === 'helm' || s === 'helmet') return 'helmet';
        return s;
      };
      const itemRequestsRollOrVariantUpgrade = (it, eq) => {
        if (!it || typeof it !== 'object' || !eq || typeof eq !== 'object') return false;
        const safeStrEntry = (x) => {
          if (x === null || x === undefined) return '';
          if (typeof x === 'object') return String(x.template || x.text || x.label || '');
          return String(x);
        };
        const variantTokens = ['corrupted', 'double corrupted', 'foil', 'reliquary', 'runemastered', 'runeforged', 'foulborn', 'replica', 'anointed', 'socket', 'sockets'];
        const reqEntries = [
          ...(Array.isArray(it.targetStats) ? it.targetStats : []),
          ...(Array.isArray(it.targetMods) ? it.targetMods : []),
          ...(Array.isArray(it.tradeStatFilters) ? it.tradeStatFilters : []),
        ].filter((x) => x !== null && x !== undefined);
        const reqText = [
          it.title,
          it.why,
          it.variant,
          ...reqEntries.map(safeStrEntry),
        ].filter(Boolean).join(' ');
        const eqModLines = [
          ...(Array.isArray(eq.implicits) ? eq.implicits : []),
          ...(Array.isArray(eq.explicits) ? eq.explicits : []),
          ...(Array.isArray(eq.mods) ? eq.mods : []),
        ].filter((l) => typeof l === 'string' && l.trim());
        const eqText = [
          eq.name,
          eq.baseType,
          eq.variant,
          eq.corrupted ? 'corrupted' : '',
          ...eqModLines,
        ].filter(Boolean).join(' ').toLowerCase();
        const reqLower = reqText.toLowerCase();
        // If equipped item is corrupted, ONLY treat as an upgrade when recommendation explicitly asks for an uncorrupted/clean copy!
        const wantsUncorrupted = /\b(?:uncorrupted|non[- ]corrupted|not\s+corrupted|clean\s+copy|clean\s+base)\b/i.test(reqLower);
        if (eq.corrupted && wantsUncorrupted) {
          return true;
        }
        for (const tok of variantTokens) {
          if (tok === 'corrupted' && wantsUncorrupted) continue;
          if (new RegExp(`\\b${tok.replace(/\s+/g, '\\s+')}\\b`, 'i').test(reqLower) && !eqText.includes(tok)) {
            return true;
          }
        }
        // Check explicit roll-upgrade wording
        if (/\b(?:better\s+roll|higher\s+roll|well[- ]rolled|max[- ]roll|near[- ]max|roll\s+upgrade|upgrade\s+roll)\b/i.test(reqLower)) {
          return true;
        }
        const hasFinite = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
        const normModShape = (line) => String(line || '').toLowerCase().replace(/[+-]?\d+(?:\.\d+)?%?/g, '#').replace(/\s+/g, ' ').trim();
        const extractFirstNum = (line) => {
          const mm = String(line || '').match(/([+-]?\d+(?:\.\d+)?)/);
          return mm ? Number(mm[1]) : null;
        };
        for (const arr of [it.tradeStatFilters, it.targetMods]) {
          if (!Array.isArray(arr)) continue;
          for (const m of arr) {
            if (!m || typeof m !== 'object' || (!hasFinite(m.min) && !hasFinite(m.max))) continue;
            const shape = normModShape(m.template || m.text || m.label || '');
            const matchedEq = shape ? eqModLines.find((el) => normModShape(el) === shape || (shape.length >= 8 && normModShape(el).includes(shape.replace(/^#\s*/, '')))) : null;
            if (!matchedEq) return true;
            const eqVal = extractFirstNum(matchedEq);
            if (eqVal === null) return true;
            if (hasFinite(m.min) && eqVal < Number(m.min)) return true;
            if (hasFinite(m.max) && eqVal > Number(m.max)) return true;
          }
        }
        // Compare numeric roll thresholds in string targetStats (e.g. "+60% Fire Resistance" vs equipped "+40% Fire Resistance")
        for (const rawEntry of reqEntries) {
          if (rawEntry && typeof rawEntry === 'object') continue;
          const txt = safeStrEntry(rawEntry).trim();
          const reqVal = extractFirstNum(txt);
          if (reqVal === null || !Number.isFinite(reqVal)) continue;
          const shape = normModShape(txt);
          const matchedEq = eqModLines.find((el) => normModShape(el) === shape || (shape.length >= 8 && normModShape(el).includes(shape.replace(/^#\s*/, ''))));
          if (!matchedEq) return true;
          const eqVal = extractFirstNum(matchedEq);
          if (eqVal === null || Math.abs(eqVal) < Math.abs(reqVal)) return true;
        }
        return false;
      };
      const isOptionAlreadyEquippedOnCurrentBuild = (opt) => {
        if (!opt || !Array.isArray(opt.items) || !opt.items.length || !build?.equipped) return false;
        const eqEntries = Object.entries(build.equipped)
          .filter(([, eq]) => eq && typeof eq === 'object')
          .map(([slot, eq]) => ({ slotKey: normEquipSlot(slot), eq }));
        const isSingleItemAlreadyEquipped = (it) => {
          const uName = String(it?.uniqueName || '').trim().toLowerCase();
          if (!uName) return false;
          const targetSlot = normEquipSlot(it?.slot);
          if (targetSlot === 'ring') {
            const r1 = eqEntries.find((e) => e.slotKey === 'ring 1')?.eq;
            const r2 = eqEntries.find((e) => e.slotKey === 'ring 2')?.eq;
            const r1Same = Boolean(r1 && String(r1.name || '').trim().toLowerCase() === uName && !itemRequestsRollOrVariantUpgrade(it, r1));
            const r2Same = Boolean(r2 && String(r2.name || '').trim().toLowerCase() === uName && !itemRequestsRollOrVariantUpgrade(it, r2));
            return r1Same && r2Same;
          }
          if (targetSlot) {
            const matched = eqEntries.find((e) => e.slotKey === targetSlot)?.eq;
            if (!matched) return false;
            return String(matched.name || '').trim().toLowerCase() === uName && !itemRequestsRollOrVariantUpgrade(it, matched);
          }
          const sameNameMatches = eqEntries.filter((e) => String(e.eq.name || '').trim().toLowerCase() === uName);
          if (!sameNameMatches.length) return false;
          return sameNameMatches.every((e) => !itemRequestsRollOrVariantUpgrade(it, e.eq));
        };
        return opt.items.some(isSingleItemAlreadyEquipped);
      };
      const hasShopperPlan = Boolean(shopperPlan && typeof shopperPlan === 'object' && Object.keys(rawShopOpts).length > 0);
      const isOptionEligible = (opt) => Boolean(
        opt &&
        typeof opt === 'object' &&
        opt.title &&
        !isStaleShopperPlan &&
        !isOptionAlreadyEquippedOnCurrentBuild(opt) &&
        optionFitsBudget(opt) &&
        (!Array.isArray(opt.items) || (
          opt.items.length > 0 &&
          opt.items.every((item) => ![item?.targetStats, item?.targetMods, item?.tradeStatFilters].some((entries) => Array.isArray(entries) && entries.some((entry) => entry?.ciIncompatible)))
        ))
      );
      const eligibleOptionKeys = new Set();
      const eligibleItemTitles = new Set();
      const blockedOptionKeys = new Set();
      const rawBlockedTitles = [];
      const GENERIC_SLOT_TITLES = new Set(['helm', 'helmet', 'boots', 'gloves', 'belt', 'ring', 'amulet', 'weapon', 'weapon 1', 'weapon 2', 'shield', 'focus', 'quiver', 'chest', 'body armour', 'armour', 'flask', 'jewel', 'upgrades', 'upgrade']);
      for (const key of ['A', 'B', 'C', 'D']) {
        const opt = shopOpts[key];
        const rawOpt = rawShopOpts[key];
        const optSurvives = effectiveShopperPlan?.noEligibleRecommendation !== true && effectiveShopperPlan?.recommendedOption !== null && isOptionEligible(opt);
        if (optSurvives) {
          eligibleOptionKeys.add(key);
          if (opt.title) eligibleItemTitles.add(String(opt.title).trim().toLowerCase());
          const survivingSet = new Set();
          for (const it of (Array.isArray(opt.items) ? opt.items : [])) {
            const t = String(it?.title || '').trim().toLowerCase();
            if (t) {
              survivingSet.add(t);
              eligibleItemTitles.add(t);
            }
          }
          // Even when an option partially survives, collect titles of any CI-removed items from that option!
          for (const rawIt of (Array.isArray(rawOpt?.items) ? rawOpt.items : [])) {
            const rt = String(rawIt?.title || '').trim().toLowerCase();
            if (rt && !survivingSet.has(rt)) rawBlockedTitles.push(rt);
          }
        } else if (rawOpt && typeof rawOpt === 'object') {
          blockedOptionKeys.add(key);
          if (rawOpt.title) rawBlockedTitles.push(String(rawOpt.title).trim().toLowerCase());
          if (Array.isArray(rawOpt.items)) {
            for (const it of rawOpt.items) {
              if (it?.title) rawBlockedTitles.push(String(it.title).trim().toLowerCase());
            }
          }
        }
      }
      const blockedOptionTitles = [...new Set(rawBlockedTitles)].filter((t) => t.length >= 4 && !GENERIC_SLOT_TITLES.has(t) && !eligibleItemTitles.has(t));
      const fmtSignedPct = (val) => {
        const n = Number(val);
        if (!Number.isFinite(n)) return '0%';
        return `${n >= 0 ? '+' : ''}${n}%`;
      };
      const fmtPassivePts = (p) => `${Number(p?.pointsNeeded || p?.points || 1)} pt(s)`;
      const pickEligibleShopOption = (preferredKeys = []) => {
        if (!effectiveShopperPlan || effectiveShopperPlan.noEligibleRecommendation === true || effectiveShopperPlan.recommendedOption === null) {
          return null;
        }
        const tried = new Set();
        for (const key of [...preferredKeys, 'A', 'B', 'C', 'D']) {
          if (!key || tried.has(key)) continue;
          tried.add(key);
          if (isOptionEligible(shopOpts[key])) return { key, opt: shopOpts[key] };
        }
        return null;
      };
      const labScenarioStats = pobLab?.scenarios?.bossing || pobLab?.bossing || pobLab?.scenarios?.unbuffed || pobLab?.unbuffed || pobLab?.stats || null;
      const stats = labScenarioStats || build?.stats || {};
      const rawBlockedAnointNames = [];
      const rawBlockedSupportNames = [];
      const eligibleAnointNames = new Set();
      const eligibleSupportNames = new Set();
      const isAnointPriceValid = (a) => {
        if (!a || typeof a !== 'object') return false;
        if (a.priceStale === true || a.priceVerified === false || a.exaltedConversionVerified === false) return false;
        const pLeague = String(a.pricedLeague || a.league || '').trim().toLowerCase();
        if (pLeague && currentLeagueNorm && pLeague !== currentLeagueNorm) return false;
        const tsRaw = a.pricedAt ?? a.quotedAtMs ?? a.pricedAtMs;
        if (tsRaw !== undefined && tsRaw !== null && tsRaw !== '') {
          const ts = Number(tsRaw);
          if (!Number.isFinite(ts) || ts <= 0 || (Date.now() - ts) >= 15 * 60 * 1000) return false;
        }
        return true;
      };
      if (Array.isArray(pobLab?.anointments)) {
        for (const a of pobLab.anointments) {
          const nm = String(a?.name || '').trim().toLowerCase();
          if (!nm) continue;
          const numericEx = Number(a?.totalEx ?? a?.costExalted);
          const fits = (g !== 'budget' || !budgetText)
            ? isAnointPriceValid(a)
            : (isAnointPriceValid(a) && (Number.isFinite(numericEx) && numericEx > 0
                ? (requestedBudgetEx !== null && numericEx <= requestedBudgetEx)
                : costFitsBudget(a?.costLabel || a?.costText || '')));
          if (fits) eligibleAnointNames.add(nm);
          else rawBlockedAnointNames.push(nm);
        }
      }
      const maxSupportTierNow = Number(req.body?.playstyle?.maxSupportTier || 0);
      const allLabSupportLists = [
        pobLab?.supportGems?.availableNow,
        pobLab?.supportGems?.normal,
        pobLab?.supportGems?.synergySupports,
        pobLab?.supportGems?.utilitySupports,
        pobLab?.supportGems?.lineageSupports,
        ...((Array.isArray(pobLab?.additionalSkillSupports) ? pobLab.additionalSkillSupports : []).flatMap((sub) => [
          sub?.availableNow, sub?.synergySupports, sub?.utilitySupports, sub?.lineageSupports,
        ])),
      ];
      for (const list of allLabSupportLists) {
        if (!Array.isArray(list)) continue;
        for (const sg of list) {
          const nm = String(sg?.name || '').trim().toLowerCase();
          if (!nm) continue;
          const okDps = Number(sg?.dpsDeltaPct) > 0;
          const okTier = !(maxSupportTierNow > 0) || (!sg?.lineage && Number(sg?.tier) >= 1 && Number(sg.tier) <= maxSupportTierNow);
          if (okDps && okTier) eligibleSupportNames.add(nm);
          else rawBlockedSupportNames.push(nm);
        }
      }
      const blockedLabItemNames = [...new Set([...rawBlockedAnointNames, ...rawBlockedSupportNames])]
        .filter((nm) => nm.length >= 4 && !eligibleAnointNames.has(nm) && !eligibleSupportNames.has(nm) && !eligibleItemTitles.has(nm));
      const recs = [];
      if (g === 'dying') {
        const { getEffectiveActResistances } = require('./pob-parser');
        const effRes = getEffectiveActResistances(build, labScenarioStats);
        const resGaps = [];
        if (Number.isFinite(effRes.fireRes) && effRes.fireRes < effRes.target) resGaps.push(`Fire (${effRes.fireRes}%)`);
        if (Number.isFinite(effRes.coldRes) && effRes.coldRes < effRes.target) resGaps.push(`Cold (${effRes.coldRes}%)`);
        if (Number.isFinite(effRes.lightningRes) && effRes.lightningRes < effRes.target) resGaps.push(`Lightning (${effRes.lightningRes}%)`);
        if (resGaps.length) {
          recs.push({ source: 'PoB2 Lab · Defenses', title: `Raise ${resGaps.join(', ')} resistance (${effRes.target === 75 ? 'cap 75%' : `target ${effRes.target}%`})`, detail: 'Uncapped elemental resistances multiply incoming hits massively — fix with Runes, rings, or boots first.', actionTab: 'lab' });
        }
        for (const p of (pobLab?.nextPassives || []).filter((n) => Number(n.ehpDeltaPct) > 0).sort((a, b) => Number(b.ehpDeltaPct) - Number(a.ehpDeltaPct)).slice(0, 2)) {
          recs.push({ source: 'PoB2 Lab · Next Passives', title: `Allocate ${p.name} (${fmtSignedPct(p.ehpDeltaPct)} EHP)`, detail: fmtPassivePts(p), actionTab: 'lab' });
        }
        const survPick = pickEligibleShopOption(['B', effectiveShopperPlan?.recommendedOption]);
        if (survPick) {
          recs.push({ source: `Upgrade Shopper · Option ${survPick.key}`, title: survPick.opt.title, detail: survPick.opt.why || 'Multi-slot defense upgrade.', actionTab: 'shopper' });
        }
      } else if (g === 'bosses') {
        const maxTier = Number(req.body?.playstyle?.maxSupportTier || 0);
        const allSups = (pobLab?.supportGems?.availableNow || pobLab?.supportGems?.normal || [])
          .filter((x) => Number(x?.dpsDeltaPct) > 0);
        const tierSups = maxTier > 0
          ? allSups.filter((x) => !x?.lineage && Number(x?.tier) >= 1 && Number(x.tier) <= maxTier)
          : allSups;
        const topSup = tierSups[0] || (maxTier > 0 ? null : allSups[0]);
        if (topSup) {
          const tLbl = Number(topSup.tier) > 0 ? ` (Tier ${topSup.tier})` : '';
          recs.push({ source: 'PoB2 Lab · Support Gems', title: `Try ${topSup.name}${tLbl} (${fmtSignedPct(topSup.dpsDeltaPct)} Boss DPS)`, detail: topSup.warnings?.[0] || 'Top calculated support gain.', actionTab: 'lab' });
        }
        const topPas = (pobLab?.nextPassives || []).filter((n) => Number(n.dpsDeltaPct) > 0).sort((a, b) => Number(b.dpsDeltaPct) - Number(a.dpsDeltaPct))[0];
        if (topPas) recs.push({ source: 'PoB2 Lab · Next Passives', title: `Path to ${topPas.name} (${fmtSignedPct(topPas.dpsDeltaPct)} Boss DPS)`, detail: fmtPassivePts(topPas), actionTab: 'lab' });
        const dmgPick = pickEligibleShopOption(['A', effectiveShopperPlan?.recommendedOption]);
        if (dmgPick) recs.push({ source: `Upgrade Shopper · Option ${dmgPick.key}`, title: dmgPick.opt.title, detail: dmgPick.opt.why || 'Single big damage upgrade.', actionTab: 'shopper' });
      } else {
        const cleanBudget = String(budgetText || 'your budget').trim();
        const recKey = effectiveShopperPlan?.recommendedOption;
        const budgetPick = pickEligibleShopOption(recKey ? [recKey] : []);
        if (budgetPick) recs.push({ source: `Upgrade Shopper · Option ${budgetPick.key}`, title: `${budgetPick.opt.title} (${budgetPick.opt.totalEstimatedCost || cleanBudget})`, detail: budgetPick.opt.why || 'Strongest value upgrade.', actionTab: 'shopper' });
        const anointList = (Array.isArray(pobLab?.anointments) ? pobLab.anointments : []).filter(isAnointPriceValid);
        const affordableAnoints = (g === 'budget' && budgetText)
          ? anointList.filter((a) => {
              const num = Number(a?.totalEx ?? a?.costExalted);
              if (Number.isFinite(num) && num > 0) return requestedBudgetEx !== null && num <= requestedBudgetEx;
              return costFitsBudget(a?.costLabel || a?.costText || '');
            })
          : anointList;
        const anoint = affordableAnoints.find((a) => a.badge === 'budget') || affordableAnoints[0];
        if (anoint) recs.push({ source: 'PoB2 Lab · Anointments', title: `Anoint ${anoint.name} (${fmtSignedPct(anoint.dpsDeltaPct)} DPS / ${fmtSignedPct(anoint.ehpDeltaPct)} EHP)`, detail: anoint.costLabel || anoint.costText || 'Affordable amulet anoint.', actionTab: 'lab' });
      }
      if (!recs.length) {
        const missingRatesNote = unavailableLiveCurrencies.size
          ? ` Live exchange rates were unavailable for ${[...unavailableLiveCurrencies].join(', ')}, so cross-currency options could not be verified against your budget.`
          : '';
        recs.push({ source: 'PoB2 Lab', title: 'Refresh PoB2 Lab or run Upgrade Shopper', detail: `Run local PoB2 calculations to rank your exact passives, supports, and trade upgrades.${missingRatesNote}`, actionTab: g === 'budget' ? 'shopper' : 'lab' });
      }

      const fallback = {
        headline: g === 'dying' ? 'Top survival fixes from your Lab & Shopper data:' : g === 'bosses' ? 'Biggest boss-damage wins from your Lab & Shopper data:' : `Best moves for ${String(budgetText || 'your budget').trim()}:`,
        recommendations: recs.slice(0, 3),
        coachPromptSuggestion: g === 'dying' ? 'I keep dying — look at my defenses and tell me specifically what is killing me.' : g === 'bosses' ? 'Bosses take too long — what is holding back my single-target DPS?' : `I have ${String(budgetText || '80 ex').trim()} to spend — what gives me the biggest real jump?`,
      };

      // Enforce saved goalTriageMode from trusted local config (request may downgrade to 'math', never force paid 'api')
      const savedMode = cfg.goalTriageMode === 'api' ? 'api' : 'math';
      const chosenMode = mode === 'math' ? 'math' : savedMode;
      const hasKey = cfg.aiMode === 'api' && (cfg.aiProvider === 'ollama' || Boolean(String(cfg.apiKeys?.[cfg.aiProvider] || '').trim()));
      if (chosenMode !== 'api' || !hasKey) {
        let agentQuestionId = null;
        if (cfg.aiMode !== 'api' && (cfg.agentSingleInbox !== false || cfg.agentFeatureInboxes?.goalTriage)) {
          const snapshot = summarizeBuildForAi(build, analysis, req.body?.playstyle || null, pobLab);
          const queued = agentInbox.createQuestion({
            feature: 'goalTriage',
            question: `Quick Goal Help (${g}${budgetText ? ` · ${budgetText}` : ''})\n\n${snapshot}\n\nExisting Lab/Shopper Picks:\n${recs.map((r) => `- [${r.source}] ${r.title}: ${r.detail}`).join('\n')}`,
            zone: 'Quick Goal Help',
            buildCard: `${build.characterName} L${build.level} ${build.ascendClassName || build.className}`,
            characterName: build.characterName || '',
          });
          agentQuestionId = queued.id;
          emitEvent('agent:question', queued);
        }
        return res.json({
          ok: true,
          mode: 'local-math',
          agentQuestionId,
          modelLabel: agentQuestionId
            ? `Instant PoB2 Math ($0) + Sent to Quick Goal Inbox (${agentQuestionId})`
            : 'Instant PoB2 Math ($0)',
          ...fallback,
        });
      }

      const feat = resolveFeatureAi(cfg, 'goalTriage');
      const snapshot = summarizeBuildForAi(build, analysis, req.body?.playstyle || null, pobLab);
      const raw = await callAiProvider({
        provider: feat.provider,
        apiKey: feat.apiKey,
        model: feat.model,
        baseUrl: feat.baseUrl,
        reasoningEffort: feat.reasoningEffort,
        systemPrompt: 'You triage Path of Exile 2 build goals using ONLY the player\'s existing PoB2 Lab and Upgrade Shopper options. Return STRICT JSON ONLY: { "headline": "1 short sentence", "recommendations": [ { "source": "PoB2 Lab ...", "title": "...", "detail": "...", "actionTab": "lab|shopper" } ], "coachPromptSuggestion": "..." }.',
        userPrompt: `Goal: ${g}${budgetText ? ` (${budgetText})` : ''}\n\n${snapshot}\n\nExisting Picks:\n${recs.map((r) => `- [${r.source}] ${r.title}: ${r.detail}`).join('\n')}`,
        enableGeminiSearch: cfg.geminiSearchGrounding !== false,
        fetchImpl,
      });
      const cleaned = String(raw.text || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
      let parsed = null;
      try { parsed = JSON.parse(cleaned); } catch {
        const m = cleaned.match(/\{[\s\S]*\}/);
        if (m) try { parsed = JSON.parse(m[0]); } catch { /* ignore */ }
      }
      if (parsed && Array.isArray(parsed.recommendations) && parsed.recommendations.length) {
        const referencesDisallowedOptionOrTitle = (text) => {
          const s = String(text || '');
          const sLower = s.toLowerCase();
          const extractReferencedOptionKeys = (str) => {
            const keys = new Set();
            // Case-insensitive "option B/C/D" always refers to a Shopper Option letter
            for (const m of str.matchAll(/\boption\s+([b-d])\b/gi)) {
              keys.add(m[1].toUpperCase());
            }
            // Case-insensitive "option" + capital "A" ("Choose option A", "Option A")
            if (/\b[Oo][Pp][Tt][Ii][Oo][Nn]\s+A\b/.test(str)) {
              keys.add('A');
            }
            // Lowercase "option a" when used as a standalone label (end of clause or followed by verb/adverb/punctuation/conjunction),
            // while sparing ordinary English prose like "good option a player can take"!
            if (/(?:^|[\s([:])option\s+a(?=$|[.,;:!?)}\-\/–—]|\s+(?:first|second|next|now|right|instead|then|too|either|before|after|over|if|when|since|because|is|was|will|would|costs?|gives?|offers?|provides?|beats?|wins?|fits?|for|with|from|to|in|on|at|or|and|vs\.?|versus|—|-|:|\(|\[))/i.test(str)) {
              keys.add('A');
            }
            if (/\b(?:first|1st)\s+(?:shopper\s+|upgrade\s+)?option\b/i.test(str)) keys.add('A');
            if (/\b(?:second|2nd)\s+(?:shopper\s+|upgrade\s+)?option\b/i.test(str)) keys.add('B');
            if (/\b(?:third|3rd)\s+(?:shopper\s+|upgrade\s+)?option\b/i.test(str)) keys.add('C');
            if (/\b(?:fourth|4th)\s+(?:shopper\s+|upgrade\s+)?option\b/i.test(str)) keys.add('D');
            return keys;
          };
          const refKeys = extractReferencedOptionKeys(s);
          for (const rk of refKeys) {
            if (blockedOptionKeys.has(rk) || !eligibleOptionKeys.has(rk)) return true;
          }
          for (const bt of blockedOptionTitles) {
            if (bt.length >= 4 && sLower.includes(bt)) return true;
          }
          for (const bl of blockedLabItemNames) {
            const escBl = bl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (bl.length >= 4 && new RegExp(`(?<![a-z0-9])${escBl}(?![a-z0-9])`, 'i').test(sLower)) return true;
          }
          return false;
        };
        const normalizedRecs = parsed.recommendations.map((r) => ({
          source: String(r?.source || 'PoB2 Lab').slice(0, 60),
          title: String(r?.title || '').slice(0, 140),
          detail: String(r?.detail || '').slice(0, 260),
          actionTab: r?.actionTab === 'shopper' ? 'shopper' : 'lab',
        })).filter((r) => {
          if (!r.title.trim()) return false;
          const hay = `${r.source} ${r.title} ${r.detail}`;
          if (referencesDisallowedOptionOrTitle(hay)) return false;
          // Allow general Shopper refresh advice (e.g. "Run Upgrade Shopper again with a 20 ex budget") even when all saved options were over budget,
          // while still blocking any recommendation that names a blocked option/title!
          if (isCiTriage && isForbiddenCiLifeProse(hay)) return false;
          return true;
        }).slice(0, 3);
        if (normalizedRecs.length) {
          const rawHeadline = String(parsed.headline || fallback.headline).slice(0, 200);
          const safeHeadline = ((isCiTriage && isForbiddenCiLifeProse(rawHeadline)) || referencesDisallowedOptionOrTitle(rawHeadline))
            ? fallback.headline
            : rawHeadline;
          const rawPromptSug = String(parsed.coachPromptSuggestion || fallback.coachPromptSuggestion).slice(0, 260);
          const safePromptSug = ((isCiTriage && isForbiddenCiLifeProse(rawPromptSug)) || referencesDisallowedOptionOrTitle(rawPromptSug))
            ? fallback.coachPromptSuggestion
            : rawPromptSug;
          return res.json({
            ok: true,
            mode: 'byok-goal-triage',
            modelLabel: `${feat.provider} · ${feat.model || 'default'}${feat.reasoningEffort ? ` (${feat.reasoningEffort})` : ''}`,
            headline: safeHeadline,
            recommendations: normalizedRecs,
            coachPromptSuggestion: safePromptSug,
            sources: raw.sources || [],
            searchEntryPoint: raw.searchEntryPoint || null,
          });
        }
      }
      return res.json({ ok: true, mode: 'local-math', modelLabel: 'Instant PoB2 Math ($0)', ...fallback, sources: raw.sources || [], searchEntryPoint: raw.searchEntryPoint || null });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Goal triage failed' });
    }
  });

  // Build Coach 2.0 (Public Edition: BYOK or Local Agent Inbox + live PoB2 Lab math!)
  function safeParseCoachJson(rawText = '') {
    return parseStructuredCoachJson(rawText);
  }
  const coachSimTurnBindings = new Map();
  function computeCoachProviderFingerprint(cfg, { useCouncil = false, councilCheck = null, feat = null } = {}) {
    const keyTag = (prov) => {
      const k = String(cfg?.apiKeys?.[prov] || '').trim();
      return k ? `${k.length}:${k.slice(0, 4)}:${k.slice(-4)}` : '';
    };
    if (useCouncil === true && councilCheck) {
      const activeSlots = (councilCheck.slots || []).slice(0, councilCheck.slotCount).map((s, idx) => ({
        index: idx,
        provider: s.provider,
        model: s.model,
        effort: s.effort || '',
        ready: Boolean(s.provider === 'ollama' || String(cfg?.apiKeys?.[s.provider] || '').trim()),
        keySig: s.provider === 'ollama' ? '' : keyTag(s.provider),
        baseUrl: s.provider === 'ollama' ? (cfg?.ollamaBaseUrl || 'http://127.0.0.1:11434/v1') : '',
      }));
      return JSON.stringify({
        settingsRevision,
        aiMode: cfg?.aiMode || '',
        useCouncil: true,
        slotCount: councilCheck.slotCount,
        arbiterSlotIndex: councilCheck.arbiterSlotIndex,
        readySlotIndices: activeSlots.filter((s) => s.ready).map((s) => s.index),
        slots: activeSlots,
      });
    }
    const f = feat || resolveFeatureAi(cfg, 'buildCoach');
    return JSON.stringify({
      settingsRevision,
      aiMode: cfg?.aiMode || '',
      useCouncil: false,
      provider: f?.provider || '',
      model: f?.model || '',
      baseUrl: f?.baseUrl || '',
      ready: Boolean(f?.provider === 'ollama' || String(f?.apiKey || '').trim()),
      keySig: f?.provider === 'ollama' ? '' : keyTag(f?.provider || ''),
      reasoningEffort: f?.reasoningEffort || '',
    });
  }
  function pruneCoachSimTurnBindings() {
    const cutoff = Date.now() - 15 * 60 * 1000;
    for (const [tok, entry] of coachSimTurnBindings.entries()) {
      if (!entry || entry.createdAt < cutoff) coachSimTurnBindings.delete(tok);
    }
    while (coachSimTurnBindings.size > 200) {
      const firstKey = coachSimTurnBindings.keys().next().value;
      if (!firstKey) break;
      coachSimTurnBindings.delete(firstKey);
    }
  }

  app.post('/api/build/chat', requireLocalTokenIfSet, async (req, res) => {
    try {
      const cfg = configStore.load();
      const {
        build = null,
        pobLab = null,
        shopperPlan = null,
        bundleSimB = null,
        selectedMainSkills = [],
        playstyle = null,
        dreamNotes = [],
        characterMemory = null,
        recommendationHistory = [],
        attachments = [],
        screenshots = [],
        history = [],
        question = '',
        simulationResults = [],
        simRound = 0,
        isSimFollowup = false,
        simFollowupToken = '',
        pobEngineAvailable = true,
        focusTick = 4,
        budget = '1-5 div',
        league = cfg.poe2League || 'Conquerors of Wraeclast',
        useCouncil = false,
        councilSlotCount = null,
        councilArbiterSlotIndex = null,
        councilSlots = null,
      } = req.body || {};
      if (!build || !String(question || '').trim()) {
        return res.status(400).json({ error: 'Import your character and type a question first.' });
      }
      const safeFocus = Math.max(1, Math.min(7, Number(focusTick || 4)));
      const safeRound = Math.max(0, Math.min(2, Number(simRound || 0)));
      const isCiCoach = isChaosInoculationBuild(build, pobLab);
      const analysis = analyzeBuild(build, { focusTick: safeFocus, budget, league, isCi: isCiCoach, pobLab });
      const snapshot = summarizeBuildForAi(build, analysis, playstyle, pobLab);
      const mandatoryMemory = formatMandatoryMemoryBlock(characterMemory || { playstyle, dreamNotes });
      const shopperText = formatShopperPlanForCoach(shopperPlan, bundleSimB);
      const simText = formatSimulationResultsForCoach(simulationResults);
      const recentRecs = (Array.isArray(recommendationHistory) ? recommendationHistory : [])
        .slice(0, 8)
        .map((r) => `- [${r.kind || 'Rec'}] ${String(r.summary || '').slice(0, 160)}`)
        .join('\n');
      const checkedSkillsText = Array.isArray(selectedMainSkills) && selectedMainSkills.length
        ? selectedMainSkills.join(', ')
        : 'NONE SELECTED (Detect their real damage skill(s) yourself and offer recommendedMainSkills so Shopper & PoB2 Lab work accurately!)';
      const attachText = (attachments || []).map((a, i) => {
        const rawSnippet = a.itemText ? `\n   Item text:\n   ${String(a.itemText).slice(0, 1200).replace(/\r?\n/g, '\n   ')}` : '';
        return `${i + 1}. [${a.type || 'Item'}] ${a.label}${a.detail ? ` — ${a.detail}` : ''}${rawSnippet}`;
      }).join('\n');
      const labBits = [];
      if (pobLab?.stats) {
        const st = pobLab.stats;
        labBits.push(`Expanded Telemetry: Speed=${st.speed || 0}/s | ManaCost/s=${st.manaCostPerSec || 0} vs ManaRegen+Leech=${((st.manaRegen || 0) + (st.manaLeech || 0)).toFixed(1)}/s | Deflect=${st.deflectChance || 0}% | RunicWard=${st.ward || 0} | ESRechargeDelay=${st.esRechargeDelay || 0}s | StunThresh=${st.stunThreshold || 0} | MoveSpeed=${st.moveSpeedPct >= 0 ? '+' : ''}${st.moveSpeedPct || 0}% | UnreservedSpirit=${st.spiritUnreserved ?? 0}`);
      }
      if (pobLab?.mechanicProfile) {
        const mp = pobLab.mechanicProfile;
        const mFlags = [];
        if (mp.consumesFrenzy) mFlags.push('Consumes Frenzy Charges');
        if (mp.consumesPower) mFlags.push('Consumes Power Charges');
        if (mp.consumesEndurance) mFlags.push('Consumes Endurance Charges');
        if (mp.usesInfusions) mFlags.push('Uses Infusions/Remnants');
        if (mp.usesCombo) mFlags.push('Combo Stacking');
        if (mp.isRangedAttack) mFlags.push('Ranged Attack');
        if (mp.cannotPierce) mFlags.push('Cannot Pierce');
        if (mp.cannotFork) mFlags.push('Cannot Fork');
        if (mp.cannotChain) mFlags.push('Cannot Chain');
        if (mp.hasRakiataFlow) mFlags.push("Has Rakiata's Flow");
        labBits.push(`Mechanic Profile (${mp.mainSkill || 'Main Skill'}): ${mFlags.join(', ') || 'Standard'}`);
        if (mp.chargePayoffLines?.length) labBits.push(`Charge Payoff: ${mp.chargePayoffLines.join(' ; ')}`);
        if (mp.consumesAnyCharge || mp.usesInfusions) {
          labBits.push(`Generators — Passive: ${(mp.passiveGenerators || []).join(', ') || 'NONE'} | Manual: ${(mp.manualGenerators || []).join(', ') || 'NONE'}`);
        }
        if (mp.rangedAccuracyProbe) {
          labBits.push(`Ranged Accuracy: Close(1m)=${mp.rangedAccuracyProbe.closeHitChance}% vs Long-Range(12m)=${mp.rangedAccuracyProbe.rangedHitChance}%`);
        }
        if (mp.diagnostics?.length) {
          labBits.push('Deterministic Diagnostics: ' + mp.diagnostics.map((d) => `[${d.code}] ${d.title}: ${d.detail}`).join(' | '));
        }
      }
      const maxTier = Number(playstyle?.maxSupportTier || 0);
      const tierTag = (x) => (x?.lineage ? ' [Lineage]' : (Number(x?.tier) > 0 ? ` [T${x.tier}]` : ''));
      const withinTier = (list = []) => (maxTier > 0 ? list.filter((x) => !Number(x?.tier) || Number(x.tier) <= maxTier) : list);
      if (maxTier > 0) {
        labBits.push(`Player Max Support Gem Tier Available: Tier ${maxTier} (ONLY recommend Tier 1–${maxTier} supports for immediate use!)`);
      }
      if (pobLab?.supportGems?.availableNow?.length) {
        const availF = withinTier(pobLab.supportGems.availableNow);
        if (availF.length) {
          labBits.push('PoB2 Top Normal Supports: ' + availF.slice(0, 8).map((x) => `${x.name}${tierTag(x)} (+${x.dpsDeltaPct}%${x.warnings?.length ? `; WARN: ${x.warnings[0]}` : ''})`).join(', '));
        }
      }
      if (pobLab?.supportGems?.synergySupports?.length) {
        const synF = withinTier(pobLab.supportGems.synergySupports);
        if (synF.length) {
          labBits.push('PoB2 Charge/Infusion Synergy Supports: ' + synF.slice(0, 4).map((x) => `${x.name}${tierTag(x)} (${x.synergyReason || 'sustain'})`).join(', '));
        }
      }
      if (pobLab?.additionalSkillSupports?.length) {
        for (const sub of pobLab.additionalSkillSupports.slice(0, 3)) {
          const subF = withinTier(sub?.availableNow || []);
          if (sub?.mainSkill && subF.length) {
            labBits.push(`Secondary Skill (${sub.mainSkill}) Top Supports: ` + subF.slice(0, 4).map((x) => `${x.name}${tierTag(x)} (+${x.dpsDeltaPct}%)`).join(', '));
          }
        }
      }
      if (pobLab?.nextPassives?.length) {
        labBits.push('PoB2 Top Next Passives: ' + pobLab.nextPassives.slice(0, 6).map((x) => `${x.name} (${x.points}pts: +${x.dpsDeltaPct}% DPS / +${x.ehpDeltaPct}% EHP)`).join(', '));
      }
      const councilCheck = useCouncil === true && cfg.aiMode === 'api'
        ? normalizeModelCouncil({
            ...cfg.modelCouncil,
            ...(Array.isArray(councilSlots) ? { slots: councilSlots } : {}),
            ...(councilSlotCount !== null && councilSlotCount !== undefined ? { slotCount: councilSlotCount } : {}),
            ...(councilArbiterSlotIndex !== null && councilArbiterSlotIndex !== undefined ? { arbiterSlotIndex: councilArbiterSlotIndex } : {}),
          }, cfg)
        : null;
      const hasReadyCouncilSlot = Boolean(
        councilCheck &&
        councilCheck.slots.slice(0, councilCheck.slotCount).some((slot) =>
          slot.provider === 'ollama' || Boolean(String(cfg.apiKeys?.[slot.provider] || '').trim())
        )
      );
      const hasKey = cfg.aiMode === 'api' && (
        hasReadyCouncilSlot ||
        cfg.aiProvider === 'ollama' ||
        Boolean(String(cfg.apiKeys?.[cfg.aiProvider] || '').trim())
      );
      const localToolsAvailable = Boolean(pobService) && pobEngineAvailable !== false;
      const agentBase = agentInbox.apiBaseUrl || 'http://127.0.0.1:4829';
      const localCoachHarnessBlock = !hasKey
        ? [
            '[LOCAL BUILD COACH HARNESS — LIVE PoB2 & TRADE TOOLS]',
            localToolsAvailable
              ? `Live local Path of Building 2 calculation APIs are AVAILABLE on ${agentBase} — ALWAYS verify DPS/EHP/res math in PoB2 instead of guessing!`
              : `Local PoB2 calculation engine is currently unavailable (answer from the supplied PoB2 snapshot, Lab & Shopper data and note what could not be simulated).`,
            `- Live Character Snapshot & Memory: GET ${agentBase}/api/agent/character`,
            `- Run What-If Calculation (gems/supports/passives/anoints/gear/config): POST ${agentBase}/api/agent/pob/whatif`,
            `- Simulate Single Item Upgrade: POST ${agentBase}/api/agent/pob/simulate-item (body: { "slot": "Weapon 1", "itemText": "...", "selectedSkillGroups": ["Main Skill"] })`,
            `- Simulate Multi-Item Upgrade Bundle: POST ${agentBase}/api/agent/pob/simulate-bundle (body: { "items": [{ "slot": "...", "itemText": "..." }], "selectedSkillGroups": ["Main Skill"] })`,
            `- Query PoB2 Full Database (skills/gems/nodes/uniques/stats): POST ${agentBase}/api/agent/pob/query (body: { "queryType": "skills|gems|nodes|uniques|stats", "query": "...", "limit": 15 })`,
            `- Live PoE 2 Trade Market Lookup: POST ${agentBase}/api/agent/trade/search (body: { "itemText": "...", "league": "${league}" })`,
            `- Coaching Rules: (1) Path of Exile 2 (1.0) ONLY. (2) Identify their real damage skill(s) independently from their full skill list (don't blindly trust checked Shopper skills). (3) Verify DPS/EHP numbers with the PoB2 endpoints above before recommending swaps. (4) Check charge/infusion sustain & catch PoB-warrior traps (Ambrosia, Hit and Run, Elemental Focus, Rakiata's Flow, 0% pen floor, Chaos 2x to ES, ranged accuracy drop, mana sustain). (5) Audit the Upgrade Shopper plan below if anything looks off!`,
            `- Full endpoint schemas: GET ${agentBase}/api/agent/instructions`,
          ].join('\n')
        : '';
      const fullPrompt = [
        `League: ${league} | Budget: ${budget} | Mode: ${hasKey ? (pobEngineAvailable !== false ? 'Local PoB2 Engine AVAILABLE (use simRequests for verified math!)' : 'Local PoB2 Engine UNAVAILABLE') : (localToolsAvailable ? `Local Agent Inbox WITH LIVE PoB2 & Trade Tool APIs (${agentBase}/api/agent/pob/*)` : 'Local Agent Inbox (snapshot-only — PoB2 engine currently unavailable)')}${hasKey ? ` | Sim Round: ${safeRound}/2` : ''}`,
        localCoachHarnessBlock,
        `User's Currently Checked Main Damage Skills (for Shopper/Lab): ${checkedSkillsText}`,
        playstyle ? `Playstyle: ${JSON.stringify(playstyle)}` : '',
        recentRecs ? `[Past Saved Recommendations]\n${recentRecs}` : '',
        mandatoryMemory,
        `[Exact PoB2 Stats]\n${snapshot}`,
        labBits.length ? `[Live Local PoB2 Lab]\n${labBits.join('\n')}` : '',
        shopperText ? `[Current Upgrade Shopper Recommendations (Audit & Reference These!)]\n${shopperText}` : '',
        attachText ? `[Attached Items]\n${attachText}` : '',
        history?.length ? `[Recent Unified Conversation History]\n${history.slice(-14).map((m) => `${m.role === 'user' ? 'PLAYER' : 'COACH'}: ${String(m.text || '').slice(0, 650)}`).join('\n')}${hasKey ? '\n(Need older messages? Request { "kind": "history", "query": "keyword" } in simRequests!)' : ''}` : '',
        simText ? `[On-Demand Local PoB2 Simulations / Queries Executed So Far]\n${simText}\n(${safeRound >= 2 ? 'Final simulation round complete — write your thorough final answer and leave "simRequests": []!' : 'Use these verified numbers! Only request more simRequests if a crucial follow-up test is still needed.'})` : '',
        `Question: ${question}`,
      ].filter(Boolean).join('\n\n');

      const feat = resolveFeatureAi(cfg, 'buildCoach');
      const currentProviderFingerprint = computeCoachProviderFingerprint(cfg, {
        useCouncil: useCouncil === true,
        councilCheck,
        feat,
      });
      if (isSimFollowup === true || Boolean(String(simFollowupToken || '').trim()) || Number(simRound || 0) >= 1) {
        pruneCoachSimTurnBindings();
        const cleanTok = String(simFollowupToken || '').trim();
        const bound = cleanTok ? coachSimTurnBindings.get(cleanTok) : null;
        if (!bound || bound.fingerprint !== currentProviderFingerprint || bound.hasKey !== hasKey) {
          return res.status(409).json({
            error: 'AI provider settings changed while local PoB2 simulations were running; follow-up cancelled so your prompt and screenshots are never sent to a different provider.',
            code: 'PROVIDER_CHANGED',
          });
        }
      }
      const activeProvider = feat.provider;
      const activeApiKey = feat.apiKey;
      const activeModel = feat.model;
      const activeBaseUrl = feat.baseUrl;
      const rawCoachShots = Array.isArray(screenshots) ? screenshots : [];
      if (rawCoachShots.length > 4) {
        return res.status(400).json({ error: 'You can attach up to 4 screenshots per Build Coach turn.' });
      }
      const safeCoachShots = rawCoachShots.filter((s) => typeof s === 'string' && s.trim());
      if (safeCoachShots.reduce((acc, s) => acc + s.length, 0) > 10_500_000) {
        return res.status(400).json({ error: 'Attached screenshots are too large combined (max ~8 MB total).' });
      }
      const coachShotErr = validateScreenshotAttachments(safeCoachShots);
      if (coachShotErr) {
        return res.status(400).json({ error: coachShotErr });
      }
      if (!hasKey) {
        if (cfg.aiMode === 'api') {
          return res.status(400).json({
            ok: false,
            code: 'API_KEY_MISSING',
            error: 'Your selected AI provider API key is missing or unavailable. Open Settings to configure your API key, or switch to Local Agent Inbox mode.',
          });
        }
        const queued = agentInbox.createQuestion({
          feature: 'buildCoach',
          question: fullPrompt,
          zone: 'Build Coach',
          buildCard: `${build.characterName} L${build.level} ${build.ascendClassName || build.className}`,
          characterName: build.characterName || '',
          screenshots: safeCoachShots,
        });
        emitEvent('agent:question', queued);
        return res.json({
          ok: true,
          pendingQuestionId: queued.id,
          feature: 'buildCoach',
          modelLabel: 'Local Agent Inbox',
          answer: `Sent to your Local Agent Inbox (${queued.id}) with your full Path of Building 2 stats, local PoB2 Lab math, Upgrade Shopper plan${queued.screenshotCount ? ` & ${queued.screenshotCount} screenshot(s)` : ''} attached! Waiting for your local agent's reply...`,
          clarifyingQuestions: [],
          simRequests: [],
          recommendedMainSkills: null,
          coreProfilePatch: null,
          appFeedback: null,
          sources: [],
        });
      }

      const ciCoachRule = isCiCoach
        ? '\n9. CHAOS INOCULATION (CONFIRMED): This character has Chaos Inoculation active (Max Life locked to 1, immune to Chaos damage / 100% Chaos Resistance). NEVER recommend Maximum Life, Life Flasks, Soul Core of Jiquani, or Body Runes on armour; scale Energy Shield instead.'
        : '';
      const publicCoachSystemPrompt = `You are an expert Path of Exile 2 (1.0 "Conquerors of Wraeclast") Build Coach backed by FULL direct access to the player's LIVE local Path of Building 2 calculation engine, their Upgrade Shopper recommendations, and their unified conversation history.
1. PATH OF EXILE 2 (1.0) ONLY — never mix in PoE 1 mechanics.
2. CALCULATE IN LOCAL PoB2 FIRST — NEVER GUESS DPS/EHP NUMBERS! When Local PoB2 Engine is AVAILABLE and exact verified numbers aren't already provided, include up to 6 entries in "simRequests" (up to 2 rounds):
   - { "kind": "whatif", "label": "...", "selectedSkillGroups": ["Main Skill"], "addNodeNames": [], "removeNodeNames": [], "anointNotable": "", "addSupportName": "", "removeSupportName": "", "gemChanges": [{ "action": "add|remove|swap|toggle|setLevel", "skillGroupName": "", "gemName": "", "replaceGemName": "", "level": 20, "quality": 20, "enabled": true }], "slot": "", "itemText": "", "items": [], "configOverrides": {}, "exportCode": false }
   - { "kind": "item", "label": "...", "slot": "Weapon 1", "itemText": "...", "selectedSkillGroups": ["Main Skill"] }
   - { "kind": "bundle", "label": "...", "items": [{ "slot": "...", "itemText": "..." }], "selectedSkillGroups": ["Main Skill"] }
   - { "kind": "query", "label": "...", "queryType": "skills|gems|nodes|uniques|stats", "query": "...", "limit": 15 }
   - { "kind": "history", "label": "...", "query": "keyword from earlier chat" }
3. INDEPENDENT DAMAGE SKILL RECOGNITION: Inspect all imported skills/supports (or queryType:"skills") to identify their real damage skill(s) regardless of what's checked. If their checked Shopper/Lab Main Skill selection is missing or includes non-damage buffs/curses/triggers, point it out and set "recommendedMainSkills": ["Exact Skill Name", ...].
4. WEIGH CHARGE/INFUSION SUSTAIN & CATCH PoB-WARRIOR TRAPS (Ambrosia/Concoct, Hit and Run/Volt/Close Combat, Elemental Focus, Inhibitor, Rakiata's Flow vs Curses/Pen, Penetration 0% floor, Chaos 2x to ES, Stun/Ailment threshold on ES, Ranged Accuracy drop, Mana sustain).
5. UPGRADE SHOPPER & APP SELF-AUDIT: You see the player's entire Upgrade Shopper plan. If you suspect a Shopper calculation/trade filter/Lab/app bug or improvement, verify with PoB2, explain clearly, and optionally return "appFeedback": { "kind": "bug|suggestion", "area": "shopper|pob-lab|build-coach|trade|guide|overlay|other", "severity": "low|medium|high", "title": "...", "detail": "...", "evidence": "..." } (zero player/character names; null on normal turns).
6. SHARED CHARACTER MEMORY: Respect the supplied core character goals, hard constraints, and active decisions before recommending changes. Do not revive superseded decisions. Explicitly call out any conflict and ask the player before overriding a constraint.
7. Distinguish confirmed player choices from your suggestions and hypothetical build advice.
8. CHARACTER GOAL CORRECTIONS: ONLY when the player explicitly says their initial goals are wrong or explicitly chooses a new build path or preference, return a "coreProfilePatch" containing only the changed fields plus a brief plain-English "reason". Do not invent or infer a new goal from gear, recommendations, ordinary optimization, or an exploratory question. Otherwise return null. Allowed fields are targetContent (balanced|mapping|bossing), buttonComfort (chill|medium|combo), buildStyle (guided|diy|hybrid), economyMode (trade-budget|trade-high|ssf), plannedGoal, mustKeep, avoidThings and extraNotes. An explicitly requested removal can use an empty string for a text field. Keep plannedGoal and mustKeep at most 400 characters, avoidThings and extraNotes at most 300, and reason at most 200.${ciCoachRule}

Return STRICT JSON ONLY (no markdown fences):
{
  "answer": "Scannable plain-English Markdown coaching answer formatted for fast in-game reading: start with a 1-2 sentence TL;DR, then use short ### section headings, numbered steps (1. 2. 3.), and concise bullet points (- ) separated by blank lines — never a single dense wall of text. Cite verified PoB2 numbers.",
  "clarifyingQuestions": [],
  "simRequests": [],
  "recommendedMainSkills": null,
  "playstylePatch": null,
  "coreProfilePatch": null,
  "recommendationSummary": "",
  "appFeedback": null
}`;

      let raw;
      let councilMeta = null;
      if (useCouncil === true) {
        councilMeta = await runPublicModelCouncil({
          cfg,
          systemPrompt: publicCoachSystemPrompt,
          userPrompt: fullPrompt,
          screenshots: safeCoachShots,
          slotCount: councilSlotCount,
          arbiterSlotIndex: councilArbiterSlotIndex,
          slots: Array.isArray(councilSlots) ? councilSlots : null,
          fetchImpl,
          expectJson: true,
          allowSimOnly: safeRound < 2,
        });
        raw = {
          text: councilMeta.text,
          truncated: Boolean(councilMeta.truncated),
          stopReason: councilMeta.stopReason || null,
          sources: councilMeta.sources,
          searchEntryPoint: councilMeta.searchEntryPoint,
        };
      } else {
        raw = await callAiProvider({
          provider: activeProvider,
          apiKey: activeApiKey,
          model: activeModel,
          baseUrl: activeBaseUrl,
          reasoningEffort: feat.reasoningEffort,
          systemPrompt: publicCoachSystemPrompt,
          userPrompt: fullPrompt,
          screenshots: safeCoachShots,
          enableGeminiSearch: cfg.geminiSearchGrounding !== false,
          fetchImpl,
        });
        if (raw?.refused) {
          throw new Error(`${activeProvider} (${activeModel || 'default'}) refused the Build Coach request.`);
        }
        if (raw?.truncated && !safeParseCoachJson(raw.text)) {
          throw new Error(`${activeProvider} (${activeModel || 'default'}) returned a truncated Build Coach response (${raw.stopReason || 'max tokens'}).`);
        }
      }
      const parsed = safeParseCoachJson(raw.text);
      if (useCouncil === true && !parsed) {
        throw new Error('Model Council did not return a valid structured Build Coach answer.');
      }
      const rawFallbackText = String(raw.text || '').trim();
      if (!parsed && (!rawFallbackText || looksLikeMalformedStructuredJson(rawFallbackText))) {
        throw new Error('Build Coach returned an incomplete or malformed structured response.');
      }
      const answer = parsed
        ? (typeof parsed.answer === 'string' && parsed.answer.trim() ? parsed.answer.trim() : '')
        : rawFallbackText;
      const canRequestMoreSims = safeRound < 2;
      const rawSims = canRequestMoreSims && Array.isArray(parsed?.simRequests)
        ? parsed.simRequests.filter((sr) => sr && typeof sr === 'object').slice(0, 6)
        : [];
      const normalizedFeedback = normalizeCoachAppFeedback(parsed?.appFeedback, parsed?.sideThought, build);
      const normalizedMainSkills = normalizeRecommendedMainSkills(parsed?.recommendedMainSkills, build, selectedMainSkills);
      const safeClarifying = Array.isArray(parsed?.clarifyingQuestions)
        ? parsed.clarifyingQuestions
            .filter((cq) => cq && typeof cq.question === 'string' && cq.question.trim())
            .slice(0, 2)
            .map((cq) => {
              const rawChoices = Array.isArray(cq.quickReplies) && cq.quickReplies.length
                ? cq.quickReplies
                : (Array.isArray(cq.options) ? cq.options : []);
              const cleanChoices = rawChoices.map((r) => String(r || '').trim().slice(0, 80)).filter(Boolean).slice(0, 4);
              return {
                question: String(cq.question).trim().slice(0, 220),
                profileKey: typeof cq.profileKey === 'string' ? cq.profileKey.slice(0, 40) : '',
                quickReplies: cleanChoices,
                options: cleanChoices,
              };
            })
        : [];
      let nextSimFollowupToken = '';
      if (rawSims.length > 0 && canRequestMoreSims) {
        pruneCoachSimTurnBindings();
        const reuseTok = String(simFollowupToken || '').trim();
        nextSimFollowupToken = (reuseTok && coachSimTurnBindings.has(reuseTok))
          ? reuseTok
          : require('node:crypto').randomUUID();
        coachSimTurnBindings.set(nextSimFollowupToken, {
          fingerprint: currentProviderFingerprint,
          hasKey,
          createdAt: Date.now(),
        });
      } else if (String(simFollowupToken || '').trim()) {
        coachSimTurnBindings.delete(String(simFollowupToken).trim());
      }
      if (!answer && !safeClarifying.length && !rawSims.length) {
        throw new Error('Build Coach returned an empty answer after completing all calculation rounds.');
      }
      let safePlaystylePatch = null;
      if (parsed?.playstylePatch && typeof parsed.playstylePatch === 'object' && !Array.isArray(parsed.playstylePatch)) {
        const p = {};
        if (['balanced', 'mapping', 'bossing'].includes(parsed.playstylePatch.farmingGoal)) p.farmingGoal = parsed.playstylePatch.farmingGoal;
        if (['chill', 'medium', 'combo'].includes(parsed.playstylePatch.buttonComfort)) p.buttonComfort = parsed.playstylePatch.buttonComfort;
        if (typeof parsed.playstylePatch.deathPattern === 'string' && parsed.playstylePatch.deathPattern.trim()) {
          p.deathPattern = parsed.playstylePatch.deathPattern.trim().slice(0, 120);
        }
        if (Object.keys(p).length) safePlaystylePatch = p;
      }
      res.json({
        ok: true,
        edition: 'public',
        modelLabel: councilMeta ? councilMeta.modelLabel : `${activeProvider} · ${activeModel || 'default'}${feat.reasoningEffort ? ` (${feat.reasoningEffort})` : ''}`,
        councilUsed: Boolean(councilMeta?.councilUsed),
        councilStages: councilMeta?.stages || [],
        arbiterSlotIndex: councilMeta ? councilMeta.arbiterSlotIndex : null,
        arbiterLabel: councilMeta?.arbiterLabel || null,
        arbiterFallbackNotice: councilMeta?.arbiterFallbackNotice || '',
        skippedSlots: councilMeta?.skippedSlots || [],
        failedStages: councilMeta?.failedStages || [],
        answer,
        clarifyingQuestions: safeClarifying,
        simRequests: rawSims,
        simRound: safeRound,
        ...(nextSimFollowupToken ? { simFollowupToken: nextSimFollowupToken } : {}),
        recommendedMainSkills: normalizedMainSkills,
        playstylePatch: safePlaystylePatch,
        coreProfilePatch: sanitizeCoreProfilePatch(parsed?.coreProfilePatch),
        recommendationSummary: typeof parsed?.recommendationSummary === 'string' && parsed.recommendationSummary.trim()
          ? parsed.recommendationSummary.trim().slice(0, 220)
          : String(answer || '').split('\n')[0].replace(/[#*`]/g, '').slice(0, 180),
        appFeedback: normalizedFeedback,
        truncated: Boolean(raw?.truncated),
        stopReason: raw?.stopReason || null,
        sources: raw.sources || [],
        searchEntryPoint: raw.searchEntryPoint || null,
      });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Build Coach failed' });
    }
  });

  // BYOK GPT Live Streaming Dictation (uses the user's own OpenAI API key saved locally, 60s ephemeral TTL!)
  app.post('/api/transcribe/realtime-token', requireLocalTokenIfSet, async (req, res) => {
    const cfg = configStore.load();
    const apiKey = String(cfg.apiKeys?.openai || '').trim();
    if (!apiKey) {
      return res.status(503).json({ error: 'Add an OpenAI API key in AI Setup to enable GPT Live streaming dictation.' });
    }
    try {
      const r = await fetchImpl('https://api.openai.com/v1/realtime/client_secrets', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          expires_after: { anchor: 'created_at', seconds: 60 },
          session: {
            type: 'transcription',
            audio: {
              input: {
                transcription: {
                  model: 'gpt-4o-mini-transcribe',
                  language: 'en',
                  prompt: 'Path of Exile 2 (PoE 2) gaming terminology: Waystones, Verisium, Runestones, Runeshape Tome, Exalted, Divine, Chaos, Vaal, Sekhemas, Ascendancy, Spark, Comet, Stormweaver, Path of Building, DPS, EHP, Vorana, Olroth, Arbiter.',
                },
                turn_detection: {
                  type: 'server_vad',
                  threshold: 0.45,
                  prefix_padding_ms: 250,
                  silence_duration_ms: 480,
                },
              },
            },
          },
        }),
      });
      if (!r.ok) {
        const errTxt = await r.text().catch(() => '');
        return res.status(502).json({ error: `GPT Live token error (HTTP ${r.status}): ${errTxt.slice(0, 160)}` });
      }
      const data = await r.json();
      if (!data?.value) return res.status(502).json({ error: 'OpenAI returned no ephemeral dictation token.' });
      res.json({
        ok: true,
        clientSecret: data.value,
        expiresAt: data.expires_at || null,
        model: 'gpt-4o-mini-transcribe',
        callUrl: 'https://api.openai.com/v1/realtime/calls',
      });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Could not start GPT Live dictation.' });
    }
  });

  app.post('/api/transcribe', requireLocalTokenIfSet, async (req, res) => {
    const cfg = configStore.load();
    const apiKey = String(cfg.apiKeys?.openai || '').trim();
    if (!apiKey) {
      return res.status(503).json({ error: 'Add an OpenAI API key in AI Setup to transcribe dictation.' });
    }
    const { audioBase64 = '', audioMimeType = 'audio/webm' } = req.body || {};
    if (!audioBase64 || String(audioBase64).length > 5_200_000) {
      return res.status(400).json({ error: 'Invalid or oversized audio clip.' });
    }
    try {
      const rawB64 = String(audioBase64).replace(/^data:[^;]+;base64,/, '');
      const buf = Buffer.from(rawB64, 'base64');
      const ext = /ogg/i.test(audioMimeType) ? 'ogg' : /wav/i.test(audioMimeType) ? 'wav' : /mp4|m4a/i.test(audioMimeType) ? 'm4a' : 'webm';
      const form = new FormData();
      form.append('file', new Blob([buf], { type: audioMimeType || 'audio/webm' }), `dictation.${ext}`);
      form.append('model', 'gpt-4o-mini-transcribe');
      form.append('language', 'en');
      const r = await fetchImpl('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
      });
      if (!r.ok) {
        const errTxt = await r.text().catch(() => '');
        return res.status(502).json({ error: `Transcribe HTTP ${r.status}: ${errTxt.slice(0, 160)}` });
      }
      const data = await r.json();
      res.json({ ok: true, text: String(data?.text || '').trim(), model: 'gpt-4o-mini-transcribe' });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Audio transcription failed.' });
    }
  });

  app.post('/api/build/dream', requireLocalTokenIfSet, async (req, res) => {
    try {
      const { characterName = '', existingNotes = [], existingMemory = null, chatMessages = [], playstyle, allowProvider = false } = req.body || {};
      const safeMessages = (Array.isArray(chatMessages) ? chatMessages : []).slice(-30)
        .filter((m) => m && typeof m.text === 'string' && ['user', 'assistant'].includes(m.role))
        .map((m) => ({ role: m.role, text: m.text.slice(0, 2400) }));
      const result = await consolidateBuildMemory({
        characterName, existingNotes, existingMemory, chatMessages: safeMessages, playstyle,
        cfg: configStore.load(), allowProvider: allowProvider === true, fetchImpl,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Could not consolidate build memory.' });
    }
  });

  const server = http.createServer(app);
  server.on('close', () => agentInbox.stopWatching());

  return { app, server, kb, trade, agentInbox, settingsPath };
}

if (require.main === module) {
  const cfg = loadConfig();
  const hasExplicitEnvToken = Boolean(String(process.env.POE2_LOCAL_AUTH_TOKEN || '').trim());
  const standaloneToken = hasExplicitEnvToken
    ? String(process.env.POE2_LOCAL_AUTH_TOKEN).trim()
    : crypto.randomBytes(24).toString('hex');
  const { server, agentInbox } = createLocalHubServer({ localAuthToken: standaloneToken });
  server.listen(cfg.port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}`;
    agentInbox.configure({ apiBaseUrl: url });
    console.log(`[poe2-companion-public] Local API listening on ${url} (browser-origin & AI requests require x-poe2-local-token)`);
    if (!hasExplicitEnvToken) {
      console.log(`[poe2-companion-public] Generated standalone session token (x-poe2-local-token): ${standaloneToken}`);
    }
  });
}

module.exports = { createLocalHubServer };
