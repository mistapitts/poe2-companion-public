const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');

const { ROOT_DIR, loadConfig, saveConfig, toPublicConfig } = require('./config');
const { KnowledgeBase } = require('./kb');
const { listProviderMetadata, fetchAvailableModels, callAiProvider, PROVIDERS } = require('./providers');
const { answerQuestion } = require('./ai');
const { parsePoe2Item, evaluateWaystoneDanger, DEFAULT_DANGER_MODS } = require('./item-parser');
const { Poe2TradeClient } = require('./trade');
const { CurrencyRatesClient } = require('./currency');

function createLocalHubServer({
  kbDir = path.join(ROOT_DIR, 'kb'),
  dataDir = path.join(ROOT_DIR, 'data'),
  tradeClient = null,
  currencyClient = null,
  fetchImpl = fetch,
} = {}) {
  const settingsPath = path.join(dataDir, 'settings.json');
  const personalNotesPath = path.join(dataDir, 'personal_notes.md');
  const cacheDir = path.join(dataDir, 'cache');
  const kb = new KnowledgeBase(kbDir, personalNotesPath);
  const trade = tradeClient || new Poe2TradeClient(cacheDir);
  const currency = currencyClient || new CurrencyRatesClient(cacheDir);
  const campaignZonesPath = path.join(kbDir, 'campaign_zones.json');

  let cachedCampaignZones = null;
  function loadCampaignZones() {
    if (cachedCampaignZones) return cachedCampaignZones;
    try {
      const data = JSON.parse(fs.readFileSync(campaignZonesPath, 'utf8'));
      cachedCampaignZones = Array.isArray(data.zones) ? data.zones : [];
    } catch {
      cachedCampaignZones = [];
    }
    return cachedCampaignZones;
  }

  function findCampaignZone(zoneName) {
    if (!zoneName) return null;
    const target = String(zoneName).trim().toLowerCase();
    if (!target) return null;
    const zones = loadCampaignZones();
    return (
      zones.find((z) => z.zone.toLowerCase() === target) ||
      zones.find((z) => (z.aliases || []).some((a) => a.toLowerCase() === target)) ||
      zones.find((z) => z.zone.toLowerCase().includes(target) || target.includes(z.zone.toLowerCase())) ||
      null
    );
  }

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    const cfg = loadConfig(settingsPath);
    res.json({
      ok: true,
      edition: 'public-byok',
      kbCount: kb.listAll().length,
      settings: toPublicConfig(cfg),
    });
  });

  app.get('/api/providers', (_req, res) => {
    res.json({ ok: true, providers: listProviderMetadata() });
  });

  app.post('/api/providers/models', async (req, res) => {
    const cfg = loadConfig(settingsPath);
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

  app.post('/api/providers/test', async (req, res) => {
    const cfg = loadConfig(settingsPath);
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
      res.json({ ok: true, reply: out.text, provider, model });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message || 'Connection test failed' });
    }
  });

  app.get('/api/settings', (_req, res) => {
    res.json({ ok: true, settings: toPublicConfig(loadConfig(settingsPath)) });
  });

  app.post('/api/settings', (req, res) => {
    const next = saveConfig(req.body || {}, settingsPath);
    res.json({ ok: true, settings: toPublicConfig(next) });
  });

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
    res.json({ zones: loadCampaignZones() });
  });

  app.post('/api/kb/publish', (req, res) => {
    try {
      const entry = kb.publishEntry(req.body || {});
      res.json({ ok: true, entry });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/ask', async (req, res) => {
    const cfg = loadConfig(settingsPath);
    const {
      question = '',
      zone = null,
      buildCard = '',
      itemText = '',
      screenshotBase64 = null,
      audioBase64 = null,
      audioMimeType = 'audio/webm',
    } = req.body || {};

    try {
      const result = await answerQuestion({
        question,
        zone,
        buildCard,
        itemText,
        screenshotBase64,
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

  app.post('/api/item/parse', async (req, res) => {
    const rawText = String(req.body?.itemText || '');
    const avoidMods = Array.isArray(req.body?.avoidMods) ? req.body.avoidMods : DEFAULT_DANGER_MODS;
    const parsed = parsePoe2Item(rawText);
    if (!parsed) {
      return res.status(400).json({ error: 'Clipboard text does not look like a Path of Exile 2 item.' });
    }
    const enriched = await trade.matchItemMods(parsed);
    const waystoneDanger = evaluateWaystoneDanger(enriched, avoidMods);
    res.json({ ok: true, item: enriched, waystoneDanger });
  });

  app.get('/api/trade/leagues', async (_req, res) => {
    const leagues = await trade.getLeagues();
    res.json({ leagues });
  });

  app.get('/api/currency/rates', async (req, res) => {
    const cfg = loadConfig(settingsPath);
    const league = String(req.query.league || cfg.poe2League || 'Conquerors of Wraeclast');
    const data = await currency.getRates(league);
    res.json({ ok: true, ...data });
  });

  app.post('/api/trade/search', async (req, res) => {
    try {
      const cfg = loadConfig(settingsPath);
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

  const server = http.createServer(app);
  return { app, server, kb, trade, settingsPath };
}

if (require.main === module) {
  const cfg = loadConfig();
  const { server } = createLocalHubServer();
  server.listen(cfg.port, '127.0.0.1', () => {
    console.log(`[poe2-companion-public] Local API listening on http://127.0.0.1:${cfg.port}`);
  });
}

module.exports = { createLocalHubServer };
