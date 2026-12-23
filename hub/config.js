const fs = require('fs');
const path = require('path');
const { PROVIDERS } = require('./providers');
const { getDefaultInboxDir, unsupportedFolderReason } = require('./inbox-folders');

const ROOT_DIR = path.resolve(__dirname, '..');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function atomicWriteJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

const VALID_EFFORTS = new Set(['', 'default', 'low', 'medium', 'high', 'xhigh', 'max']);

const RETIRED_MODEL_MIGRATIONS = Object.freeze({
  anthropic: {
    'claude-sonnet-4-5-20250929': PROVIDERS.anthropic.defaultModel,
    'claude-sonnet-4-5': PROVIDERS.anthropic.defaultModel,
    'claude-sonnet-4-20250514': PROVIDERS.anthropic.defaultModel,
    'claude-opus-4-20250514': PROVIDERS.anthropic.defaultModel,
    'claude-opus-4-1-20250805': PROVIDERS.anthropic.defaultModel,
    'claude-3-7-sonnet-20250219': PROVIDERS.anthropic.defaultModel,
    'claude-3-7-sonnet-latest': PROVIDERS.anthropic.defaultModel,
    'claude-3-5-haiku-20241022': 'claude-haiku-5-5',
    'claude-3-5-haiku-latest': 'claude-haiku-5-5',
    'claude-3-5-sonnet-20241022': PROVIDERS.anthropic.defaultModel,
    'claude-3-5-sonnet-20240620': PROVIDERS.anthropic.defaultModel,
    'claude-3-5-sonnet-latest': PROVIDERS.anthropic.defaultModel,
    'claude-3-sonnet-20240229': PROVIDERS.anthropic.defaultModel,
    'claude-3-opus-20240229': PROVIDERS.anthropic.defaultModel,
  },
  openai: {
    'gpt-4o-mini': PROVIDERS.openai.defaultModel,
  },
  gemini: {
    'gemini-2.5-flash': PROVIDERS.gemini.defaultModel,
  },
  openrouter: {
    'google/gemini-2.5-flash': PROVIDERS.openrouter.defaultModel,
  },
});

function isOllamaTagStyleModel(modelId) {
  const m = String(modelId || '').trim().toLowerCase();
  if (!m) return false;
  // OpenAI fine-tuned models ("ft:gpt-4.1-mini:org:name:id") use colons but belong to OpenAI, NOT Ollama!
  if (/^ft:/i.test(m)) return false;
  if (/^hf\.co\//i.test(m)) return true;
  const colonIdx = m.lastIndexOf(':');
  if (colonIdx <= 0) return false;
  const tag = m.slice(colonIdx + 1);
  // OpenRouter routing suffixes (:free, :beta, :extended, :nitro, :exacto, :floor, :online) are NOT Ollama tags;
  // local Ollama quantization/size/latest tags (:latest, :20b, :8b-instruct, :q4_k_m, :fp16, etc.) ARE Ollama models!
  if (/^(?:free|beta|extended|nitro|exacto|floor|online|thinking)$/.test(tag)) return false;
  return /^[a-z0-9][a-z0-9._-]{0,40}$/.test(tag);
}

function inferModelProviderFamily(modelId) {
  const m = String(modelId || '').trim().toLowerCase();
  if (!m) return null;
  if (/^ft:(?:gpt-|o1|o3|o4|babbage|davinci|chatgpt-)/.test(m)) return 'openai';
  if (isOllamaTagStyleModel(m)) return 'ollama';
  if (m.includes('/')) return 'openrouter';
  if (/^claude-/.test(m)) return 'anthropic';
  if (/^gemini-/.test(m)) return 'gemini';
  if (/^(?:gpt-|o1|o3|o4|chatgpt-)/.test(m)) return 'openai';
  if (/^grok-/.test(m)) return 'xai';
  return null;
}

function isModelCompatibleWithProvider(modelId, providerId, { explicitProviderBound = false } = {}) {
  const clean = String(modelId || '').trim();
  if (!clean || !providerId) return true;
  const family = inferModelProviderFamily(clean);
  if (providerId === 'openrouter') {
    // OpenRouter requires vendor-prefixed IDs (e.g. anthropic/claude-sonnet-5-6); reject bare native vendor IDs like claude-sonnet-5-6.
    if (family && family !== 'openrouter') return false;
    return true;
  }
  if (providerId === 'ollama') {
    // Honor explicitly provider-bound local Ollama model IDs AND Ollama-tagged / HuggingFace IDs
    // (e.g. "my-org/qwen-local:latest", "gpt-oss:20b", "mannix/llama3.1-8b-abliterated", "hf.co/...").
    if (explicitProviderBound || isOllamaTagStyleModel(clean)) return true;
    if (family === 'anthropic' || family === 'gemini' || family === 'xai' || family === 'openrouter') return false;
    return true;
  }
  if (!family) return true;
  return family === providerId;
}

function migrateRetiredModelId(modelId, providerId = null) {
  const clean = typeof modelId === 'string' ? modelId.trim() : '';
  if (!clean) return clean;
  if (providerId === 'ollama') return clean;
  const lower = clean.toLowerCase();
  if (providerId) {
    const provMap = RETIRED_MODEL_MIGRATIONS[providerId];
    return (provMap && provMap[lower]) || clean;
  }
  for (const provMap of Object.values(RETIRED_MODEL_MIGRATIONS)) {
    if (provMap[lower]) return provMap[lower];
  }
  return clean;
}

function getDefaultModelCouncil() {
  return {
    enabled: true,
    slotCount: 2,
    arbiterSlotIndex: 0,
    slots: [
      { provider: 'gemini', model: PROVIDERS.gemini.defaultModel, effort: 'high' },
      { provider: 'openai', model: PROVIDERS.openai.defaultModel, effort: 'high' },
      { provider: 'anthropic', model: PROVIDERS.anthropic.defaultModel, effort: 'high' },
      { provider: 'xai', model: PROVIDERS.xai.defaultModel, effort: 'medium' },
      { provider: 'openrouter', model: PROVIDERS.openrouter.defaultModel, effort: 'medium' },
    ],
  };
}

function normalizeModelCouncil(raw, fallbackCfg = null) {
  const defaults = getDefaultModelCouncil();
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawCount = Number(src.slotCount);
  const slotCount = Number.isInteger(rawCount) ? Math.max(1, Math.min(5, rawCount)) : defaults.slotCount;
  const rawArb = Number(src.arbiterSlotIndex);
  const arbiterSlotIndex = Number.isInteger(rawArb)
    ? Math.max(0, Math.min(slotCount - 1, rawArb))
    : Math.min(slotCount - 1, defaults.arbiterSlotIndex);

  const rawSlots = Array.isArray(src.slots) ? src.slots : [];
  const slots = [];
  for (let i = 0; i < 5; i += 1) {
    const base = defaults.slots[i];
    const incoming = rawSlots[i] && typeof rawSlots[i] === 'object' ? rawSlots[i] : {};
    const provider = PROVIDERS[incoming.provider] ? incoming.provider : base.provider;
    const defaultModelForProvider = migrateRetiredModelId(fallbackCfg?.aiModels?.[provider], provider) || PROVIDERS[provider]?.defaultModel || base.model;
    const rawIncomingModel = typeof incoming.model === 'string' && incoming.model.trim()
      ? migrateRetiredModelId(incoming.model.trim().slice(0, 120), provider)
      : '';
    const model = rawIncomingModel || defaultModelForProvider;
    const effortRaw = typeof incoming.effort === 'string' ? incoming.effort.trim().toLowerCase() : base.effort;
    const effort = VALID_EFFORTS.has(effortRaw) ? (effortRaw === 'default' ? '' : effortRaw) : base.effort;
    slots.push({ provider, model, effort });
  }
  return {
    enabled: src.enabled !== false,
    slotCount,
    arbiterSlotIndex,
    slots,
  };
}

function getDefaultConfig() {
  // Never auto-adopt host environment API keys or switch out of Local Agent Inbox without explicit opt-in!
  const allowEnvKeys = process.env.POE2_ALLOW_ENV_KEYS === '1';
  const hasAnyEnvKey = allowEnvKeys && Boolean(
    process.env.GEMINI_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.ANTHROPIC_API_KEY ||
      process.env.XAI_API_KEY ||
      process.env.OPENROUTER_API_KEY
  );
  return {
    port: Number(process.env.PORT || 4829),
    host: '127.0.0.1',
    // Default to Local Agent Inbox (no API key required!) unless explicit env opt-in is enabled
    aiMode: hasAnyEnvKey ? 'api' : 'agent-inbox',
    agentInboxDir: process.env.POE2_AGENT_INBOX_DIR || getDefaultInboxDir(),
    agentAnswersDir: process.env.POE2_AGENT_ANSWERS_DIR || '',
    agentSingleInbox: true,
    agentFeatureInboxes: {
      askAi: '',
      goalTriage: '',
      upgradeShopper: '',
      buildCoach: '',
    },
    aiProvider: 'gemini',
    aiModels: {
      gemini: PROVIDERS.gemini.defaultModel,
      openai: PROVIDERS.openai.defaultModel,
      anthropic: PROVIDERS.anthropic.defaultModel,
      xai: PROVIDERS.xai.defaultModel,
      openrouter: PROVIDERS.openrouter.defaultModel,
      ollama: PROVIDERS.ollama.defaultModel,
    },
    apiKeys: {
      gemini: allowEnvKeys ? (process.env.GEMINI_API_KEY || '') : '',
      openai: allowEnvKeys ? (process.env.OPENAI_API_KEY || '') : '',
      anthropic: allowEnvKeys ? (process.env.ANTHROPIC_API_KEY || '') : '',
      xai: allowEnvKeys ? (process.env.XAI_API_KEY || '') : '',
      openrouter: allowEnvKeys ? (process.env.OPENROUTER_API_KEY || '') : '',
      ollama: '',
    },
    ollamaBaseUrl: process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434/v1',
    geminiSearchGrounding: true,
    checkLocalKbFirst: true,
    goalTriageMode: 'math', // 'math' ($0 instant PoB2 Lab+Shopper) | 'api' (use API key)
    aiDefaultEffort: 'medium', // 'default' | 'low' | 'medium' | 'high'
    aiFeatureOverrides: {
      askAi: { model: '', effort: '' },
      goalTriage: { model: '', effort: 'medium' },
      upgradeShopper: { model: '', effort: 'high' },
      buildCoach: { model: '', effort: 'high' },
      memoryRollover: { model: '', effort: 'low' },
    },
    modelCouncil: getDefaultModelCouncil(),
    poe2League: process.env.POE2_LEAGUE || 'Conquerors of Wraeclast',
    poe2PatchTag: 'poe2-1.0-conquerors',
  };
}

// Single-inbox mode does not use the feature folders. A saved one that can never be used (older versions accepted
// network paths) is dropped there, because it would make every later save fail.
function usableFeatureInboxes(featureInboxes, singleInbox) {
  if (!singleInbox) return featureInboxes;
  return Object.fromEntries(Object.entries(featureInboxes || {}).map(([key, dir]) => [key, dir && unsupportedFolderReason(dir) ? '' : dir]));
}

function loadConfig(settingsPath) {
  const defaults = getDefaultConfig();
  if (settingsPath && fs.existsSync(settingsPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      const mergedAiModels = { ...defaults.aiModels, ...(saved.aiModels || {}) };
      for (const prov of Object.keys(mergedAiModels)) {
        mergedAiModels[prov] = migrateRetiredModelId(mergedAiModels[prov], prov) || defaults.aiModels[prov];
      }
      const savedProvider = PROVIDERS[saved.aiProvider] ? saved.aiProvider : defaults.aiProvider;
      const migrateOverride = (defOv, savedOv) => {
        const merged = { ...defOv, ...(savedOv || {}) };
        if (merged.model) {
          const modelStr = String(merged.model || '').trim();
          const isLocalOllamaAlias = isOllamaTagStyleModel(modelStr);
          // Clean up persisted legacy Ollama aliases (hf.co/..., my-org/qwen-local:latest, gpt-oss:20b)
          // that were erroneously stamped with inferredProvider openrouter/openai!
          if (isLocalOllamaAlias && merged.provider && merged.provider !== 'ollama' && (merged.inferredProvider === true || savedProvider === 'ollama' || String(saved.aiModels?.ollama || '').trim() === modelStr)) {
            delete merged.provider;
            delete merged.inferredProvider;
          }
          const explicitProv = PROVIDERS[merged.provider] ? merged.provider : null;
          const matchesExplicitOllamaSetting = !explicitProv && (
            isLocalOllamaAlias ||
            (savedProvider === 'ollama' && String(saved.aiModels?.ollama || '').trim() === modelStr)
          );
          const inferredCloudFamily = (!explicitProv && !matchesExplicitOllamaSetting) ? inferModelProviderFamily(merged.model) : null;
          const isLegacyOllamaName = !explicitProv && !inferredCloudFamily && (
            savedProvider === 'ollama' ||
            isLocalOllamaAlias ||
            String(saved.aiModels?.ollama || '').trim() === modelStr ||
            /^(?:llama\d|mistral|mixtral|qwen|deepseek|phi\d|gemma\d|codellama|starcoder|yi|vicuna|orca|dolphin|nous-hermes|solar|command-r|granite|llava|nomic-embed)/i.test(modelStr)
          );
          const matchesSavedOllamaModel = !explicitProv && (matchesExplicitOllamaSetting || isLegacyOllamaName);
          // Preserve explicit provider bindings and bind ambiguous legacy Ollama aliases (e.g. llama3.2)
          // to Ollama during migration so switching global provider to OpenAI never leaks them into cloud providers!
          const ovProv = explicitProv || (matchesSavedOllamaModel ? 'ollama' : null) || inferredCloudFamily || savedProvider;
          merged.model = migrateRetiredModelId(merged.model, ovProv);
          if (!explicitProv) {
            if (matchesSavedOllamaModel) {
              merged.provider = 'ollama';
              merged.inferredProvider = true;
            } else if (inferredCloudFamily) {
              merged.provider = inferredCloudFamily;
              merged.inferredProvider = true;
            } else {
              delete merged.provider;
              delete merged.inferredProvider;
            }
          }
        }
        return merged;
      };
      return {
        ...defaults,
        ...saved,
        aiModels: mergedAiModels,
        apiKeys: { ...defaults.apiKeys, ...(saved.apiKeys || {}) },
        agentSingleInbox: saved.agentSingleInbox !== false,
        agentFeatureInboxes: usableFeatureInboxes({
          ...defaults.agentFeatureInboxes,
          ...(saved.agentFeatureInboxes || {}),
        }, saved.agentSingleInbox !== false),
        aiFeatureOverrides: {
          askAi: migrateOverride(defaults.aiFeatureOverrides.askAi, saved.aiFeatureOverrides?.askAi),
          goalTriage: migrateOverride(defaults.aiFeatureOverrides.goalTriage, saved.aiFeatureOverrides?.goalTriage),
          upgradeShopper: migrateOverride(defaults.aiFeatureOverrides.upgradeShopper, saved.aiFeatureOverrides?.upgradeShopper),
          buildCoach: migrateOverride(defaults.aiFeatureOverrides.buildCoach, saved.aiFeatureOverrides?.buildCoach),
          memoryRollover: migrateOverride(defaults.aiFeatureOverrides.memoryRollover, saved.aiFeatureOverrides?.memoryRollover),
        },
        modelCouncil: normalizeModelCouncil(saved.modelCouncil, { aiModels: mergedAiModels }),
      };
    } catch {
      return defaults;
    }
  }
  return defaults;
}

function applyConfigPatch(current, patch) {
  const next = {
    ...current,
    aiModels: { ...current.aiModels },
    apiKeys: { ...current.apiKeys },
  };

  if (patch.aiMode === 'api' || patch.aiMode === 'agent-inbox') {
    next.aiMode = patch.aiMode;
  }
  if (patch.agentInboxDir !== undefined) {
    const clean = String(patch.agentInboxDir || '').trim();
    next.agentInboxDir = clean || getDefaultInboxDir();
  }
  if (patch.agentAnswersDir !== undefined) {
    next.agentAnswersDir = String(patch.agentAnswersDir || '').trim();
  }
  if (patch.agentSingleInbox !== undefined) {
    next.agentSingleInbox = Boolean(patch.agentSingleInbox);
    next.agentFeatureInboxes = usableFeatureInboxes(current.agentFeatureInboxes, next.agentSingleInbox);
  }
  if (patch.agentFeatureInboxes && typeof patch.agentFeatureInboxes === 'object') {
    next.agentFeatureInboxes = { ...(next.agentFeatureInboxes || { askAi: '', goalTriage: '', upgradeShopper: '', buildCoach: '' }) };
    for (const fk of ['askAi', 'goalTriage', 'upgradeShopper', 'buildCoach']) {
      if (patch.agentFeatureInboxes[fk] !== undefined) {
        next.agentFeatureInboxes[fk] = String(patch.agentFeatureInboxes[fk] || '').trim();
      }
    }
  }
  if (patch.aiProvider && PROVIDERS[patch.aiProvider]) {
    next.aiProvider = patch.aiProvider;
  }
  if (patch.aiModel && next.aiProvider) {
    next.aiModels[next.aiProvider] = migrateRetiredModelId(String(patch.aiModel).trim(), next.aiProvider);
  }
  if (patch.aiModels && typeof patch.aiModels === 'object') {
    for (const [prov, modelId] of Object.entries(patch.aiModels)) {
      if (PROVIDERS[prov] && typeof modelId === 'string' && modelId.trim()) {
        next.aiModels[prov] = migrateRetiredModelId(modelId.trim(), prov);
      }
    }
  }
  if (patch.apiKey !== undefined && next.aiProvider) {
    if (patch.apiKey !== '__KEEP__') {
      next.apiKeys[next.aiProvider] = String(patch.apiKey || '').trim();
    }
  }
  if (patch.apiKeys && typeof patch.apiKeys === 'object') {
    for (const [prov, keyVal] of Object.entries(patch.apiKeys)) {
      if (PROVIDERS[prov] && keyVal !== '__KEEP__') {
        next.apiKeys[prov] = String(keyVal || '').trim();
      }
    }
  }
  if (patch.ollamaBaseUrl !== undefined) {
    next.ollamaBaseUrl = String(patch.ollamaBaseUrl || 'http://127.0.0.1:11434/v1').trim();
  }
  if (patch.geminiSearchGrounding !== undefined) {
    next.geminiSearchGrounding = Boolean(patch.geminiSearchGrounding);
  }
  if (patch.checkLocalKbFirst !== undefined) {
    next.checkLocalKbFirst = Boolean(patch.checkLocalKbFirst);
  }
  if (patch.poe2League !== undefined && String(patch.poe2League).trim()) {
    next.poe2League = String(patch.poe2League).trim();
  }
  if (patch.goalTriageMode === 'math' || patch.goalTriageMode === 'api') {
    next.goalTriageMode = patch.goalTriageMode;
  }
  if (['default', 'low', 'medium', 'high', 'xhigh', 'max'].includes(String(patch.aiDefaultEffort || ''))) {
    next.aiDefaultEffort = patch.aiDefaultEffort;
  }
  if (patch.aiFeatureOverrides && typeof patch.aiFeatureOverrides === 'object') {
    next.aiFeatureOverrides = { ...(current.aiFeatureOverrides || {}) };
    const providerSwitched = Boolean(patch.aiProvider && PROVIDERS[patch.aiProvider] && patch.aiProvider !== current.aiProvider);
    for (const key of ['askAi', 'goalTriage', 'upgradeShopper', 'buildCoach', 'memoryRollover']) {
      if (patch.aiFeatureOverrides[key] && typeof patch.aiFeatureOverrides[key] === 'object') {
        const prev = next.aiFeatureOverrides[key] || { model: '', effort: '' };
        const incoming = patch.aiFeatureOverrides[key];
        const nextModelRaw = incoming.model !== undefined ? String(incoming.model || '').trim() : prev.model;
        const prevProv = PROVIDERS[prev.provider] ? prev.provider : (current.aiProvider || next.aiProvider);
        // If the user switched global provider and the form echoed back the exact previous model without a provider tag,
        // preserve the model's original provider (so e.g. Ollama's "llama3.2" is NEVER silently reassigned to OpenAI!).
        const unchangedEchoAcrossSwitch = providerSwitched && !PROVIDERS[incoming.provider] && nextModelRaw && nextModelRaw === prev.model;
        const explicitProv = PROVIDERS[incoming.provider]
          ? incoming.provider
          : unchangedEchoAcrossSwitch
            ? prevProv
            : (incoming.model !== undefined ? next.aiProvider : prev.provider);
        const nextModel = nextModelRaw ? migrateRetiredModelId(nextModelRaw, explicitProv || next.aiProvider) : '';
        next.aiFeatureOverrides[key] = {
          model: nextModel,
          effort: incoming.effort !== undefined ? String(incoming.effort || '').trim() : prev.effort,
          ...(nextModel && explicitProv ? { provider: explicitProv } : {}),
        };
      }
    }
  }
  if (patch.modelCouncil && typeof patch.modelCouncil === 'object') {
    const mergedSlots = Array.isArray(patch.modelCouncil.slots)
      ? patch.modelCouncil.slots
      : (current.modelCouncil?.slots || getDefaultModelCouncil().slots);
    next.modelCouncil = normalizeModelCouncil(
      {
        ...(current.modelCouncil || getDefaultModelCouncil()),
        ...patch.modelCouncil,
        slots: mergedSlots,
      },
      next
    );
  } else {
    next.modelCouncil = normalizeModelCouncil(current.modelCouncil, next);
  }

  return next;
}

function saveConfig(patch, settingsPath) {
  const next = applyConfigPatch(loadConfig(settingsPath), patch);
  atomicWriteJson(settingsPath, next);
  return next;
}

// The embedded Electron app supplies safeStorage. The standalone Node development
// server retains the existing config contract without an Electron dependency.
function createConfigStore(settingsPath, safeStorage) {
  if (safeStorage === undefined) {
    return {
      load: () => ({ ...loadConfig(settingsPath), keyStorageMode: 'plaintext' }),
      save: (patch) => ({ ...saveConfig(patch, settingsPath), keyStorageMode: 'plaintext' }),
    };
  }

  const sessionKeys = {};
  function canEncrypt() {
    try {
      return safeStorage?.isEncryptionAvailable() === true && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
    } catch { return false; }
  }
  function readDisk() {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch { return {}; }
  }
  function persist(cfg, existingEncrypted = {}) {
    const encryptedApiKeys = { ...existingEncrypted };
    const unencrypted = {};
    let mode = canEncrypt() ? 'encrypted' : 'session-only';
    for (const [provider, key] of Object.entries(cfg.apiKeys || {})) {
      if (!PROVIDERS[provider] || !key) continue;
      if (mode === 'encrypted') {
        try {
          encryptedApiKeys[provider] = safeStorage.encryptString(key).toString('base64');
          continue;
        } catch { mode = 'session-only'; }
      }
      unencrypted[provider] = key;
    }
    const { apiKeys, keyStorageMode, ...diskConfig } = cfg;
    atomicWriteJson(settingsPath, { ...diskConfig, encryptedApiKeys });
    // Only once it is written: after a failed save the earlier keys still have to work.
    for (const provider of Object.keys(sessionKeys)) delete sessionKeys[provider];
    Object.assign(sessionKeys, unencrypted);
    return { ...cfg, keyStorageMode: mode, encryptedApiKeys };
  }
  function load() {
    const disk = readDisk();
    const cfg = loadConfig(settingsPath);
    const encrypted = disk.encryptedApiKeys || {};
    const apiKeys = { ...cfg.apiKeys };
    let mode = canEncrypt() ? 'encrypted' : 'session-only';
    if (mode === 'encrypted') {
      for (const [provider, ciphertext] of Object.entries(encrypted)) {
        if (!PROVIDERS[provider] || typeof ciphertext !== 'string') continue;
        try { apiKeys[provider] = safeStorage.decryptString(Buffer.from(ciphertext, 'base64')); }
        catch { mode = 'session-only'; }
      }
    }
    Object.assign(apiKeys, sessionKeys);
    const loaded = { ...cfg, apiKeys, keyStorageMode: mode };
    // Scrub legacy plaintext immediately, including keys present in older files.
    // No write is necessary for ordinary encrypted reads.
    if (Object.prototype.hasOwnProperty.call(disk, 'apiKeys') || (canEncrypt() && Object.keys(sessionKeys).length)) {
      try {
        return persist(loaded, encrypted);
      } catch {
        // The file is read-only or locked. The app works with what it could read, and the next load tries again.
        return { ...loaded, keyStorageMode: Object.values(disk.apiKeys || {}).some(Boolean) ? 'plaintext' : mode };
      }
    }
    return loaded;
  }
  function save(patch) {
    const current = load();
    const next = applyConfigPatch(current, patch);
    const encrypted = { ...(readDisk().encryptedApiKeys || {}) };
    // Explicit changes (including a cleared key) discard obsolete ciphertext.
    for (const provider of Object.keys(PROVIDERS)) {
      const directlyChanged = next.aiProvider === provider && patch.apiKey !== undefined && patch.apiKey !== '__KEEP__';
      const mapChanged = patch.apiKeys && patch.apiKeys[provider] !== undefined && patch.apiKeys[provider] !== '__KEEP__';
      if (directlyChanged || mapChanged) {
        delete encrypted[provider];
      }
    }
    return persist(next, encrypted);
  }
  return { load, save };
}

function maskKey(k) {
  const s = String(k || '').trim();
  if (!s) return '';
  // Shown so a player can tell two keys apart. Never more than about a third of the key.
  if (s.length < 30) return '••••';
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

function isProviderReady(cfg, providerId = cfg.aiProvider) {
  const meta = PROVIDERS[providerId];
  if (!meta) return false;
  if (!meta.requiresKey) return true;
  return Boolean(String(cfg.apiKeys?.[providerId] || '').trim());
}

function resolveFeatureAi(cfg, featureKey = 'askAi') {
  const provider = cfg.aiProvider || 'gemini';
  const apiKey = cfg.apiKeys?.[provider] || '';
  const defaultModel = cfg.aiModels?.[provider] || PROVIDERS[provider]?.defaultModel || '';
  const override = cfg.aiFeatureOverrides?.[featureKey] || {};
  const rawOverrideModel = String(override.model || '').trim();
  const explicitProviderBound = Boolean(override.provider && override.provider === provider && override.inferredProvider !== true);
  const overrideProviderMatches = !override.provider || override.provider === provider;
  const usableOverrideModel = rawOverrideModel && overrideProviderMatches && isModelCompatibleWithProvider(rawOverrideModel, provider, { explicitProviderBound })
    ? rawOverrideModel
    : '';
  const model = usableOverrideModel || defaultModel;
  const effortRaw = String(override.effort || '').trim() || String(cfg.aiDefaultEffort || 'medium').trim();
  const reasoningEffort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(effortRaw) ? effortRaw : '';
  const baseUrl = provider === 'ollama' ? (cfg.ollamaBaseUrl || 'http://127.0.0.1:11434/v1') : '';
  return { provider, apiKey, model, reasoningEffort, baseUrl };
}

function toPublicConfig(cfg) {
  const keyStatus = {};
  for (const prov of Object.keys(PROVIDERS)) {
    const raw = cfg.apiKeys?.[prov] || '';
    keyStatus[prov] = {
      hasKey: Boolean(String(raw).trim()),
      masked: maskKey(raw),
      model: cfg.aiModels?.[prov] || PROVIDERS[prov].defaultModel,
    };
  }
  return {
    aiMode: cfg.aiMode || 'agent-inbox',
    agentInboxDir: cfg.agentInboxDir || getDefaultInboxDir(),
    agentAnswersDir: cfg.agentAnswersDir || '',
    agentSingleInbox: cfg.agentSingleInbox !== false,
    agentFeatureInboxes: {
      askAi: '',
      goalTriage: '',
      upgradeShopper: '',
      buildCoach: '',
      ...(cfg.agentFeatureInboxes || {}),
    },
    aiProvider: cfg.aiProvider,
    aiModel: cfg.aiModels?.[cfg.aiProvider] || PROVIDERS[cfg.aiProvider]?.defaultModel || '',
    aiReady: cfg.aiMode === 'agent-inbox' ? true : isProviderReady(cfg),
    apiKeyReady: isProviderReady(cfg),
    keyStatus,
    keyStorageMode: cfg.keyStorageMode || 'plaintext',
    ollamaBaseUrl: cfg.ollamaBaseUrl,
    geminiSearchGrounding: Boolean(cfg.geminiSearchGrounding),
    checkLocalKbFirst: cfg.checkLocalKbFirst !== false,
    goalTriageMode: cfg.goalTriageMode === 'api' ? 'api' : 'math',
    aiDefaultEffort: cfg.aiDefaultEffort || 'medium',
    aiFeatureOverrides: cfg.aiFeatureOverrides || {},
    modelCouncil: normalizeModelCouncil(cfg.modelCouncil, cfg),
    poe2League: cfg.poe2League,
  };
}

module.exports = {
  ROOT_DIR,
  ensureDir,
  atomicWriteJson,
  loadConfig,
  saveConfig,
  applyConfigPatch,
  isModelCompatibleWithProvider,
  migrateRetiredModelId,
  createConfigStore,
  isProviderReady,
  resolveFeatureAi,
  normalizeModelCouncil,
  toPublicConfig,
};
