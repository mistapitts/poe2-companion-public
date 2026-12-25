/**
 * Multi-Provider Bring-Your-Own-Key (BYOK) AI Engine for PoE2 Companion (Public Edition).
 *
 * Supported Platforms:
 *  - gemini     : Google Gemini (Google AI Studio) — text, vision, native audio, Google Search grounding
 *  - openai     : OpenAI (ChatGPT) — text, vision, audio transcription
 *  - anthropic  : Anthropic (Claude) — text, vision
 *  - xai        : xAI (Grok) — text, vision
 *  - openrouter : OpenRouter (100+ models: Gemini, Claude, GPT, DeepSeek, Llama, etc.) — text, vision
 *  - ollama     : Ollama / Local OpenAI-Compatible (LM Studio, vLLM, llama.cpp) — local & free
 */

const { safeHttpUrl, searchEntryPointFromMetadata } = require('./grounding-search');

// OpenAI's transcription models: one for finished recordings, one for live dictation.
const OPENAI_TRANSCRIBE_MODEL = 'gpt-transcribe';
const OPENAI_LIVE_TRANSCRIBE_MODEL = 'gpt-live-transcribe';

const PROVIDERS = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    badge: 'Gemini',
    keyPlaceholder: 'AIza...',
    keyUrl: 'https://aistudio.google.com/apikey',
    requiresKey: true,
    supportsVision: true,
    supportsAudio: true,
    supportsSearchGrounding: true,
    defaultModel: 'gemini-3.5-flash-lite',
    notes: 'Supports screenshots, native voice clips, and optional live Google Search grounding.',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI (ChatGPT)',
    badge: 'OpenAI',
    keyPlaceholder: 'sk-...',
    keyUrl: 'https://platform.openai.com/api-keys',
    requiresKey: true,
    supportsVision: true,
    supportsAudio: true,
    supportsSearchGrounding: false,
    defaultModel: 'gpt-5.4-mini',
    notes: 'Supports screenshots and voice clips (voice is turned into text by OpenAI first).',
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    badge: 'Claude',
    keyPlaceholder: 'sk-ant-...',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    requiresKey: true,
    supportsVision: true,
    supportsAudio: false,
    supportsSearchGrounding: false,
    defaultModel: 'claude-sonnet-5-6',
    notes: 'Supports item text and screenshots (type your question or use browser dictation).',
  },
  xai: {
    id: 'xai',
    name: 'xAI (Grok)',
    badge: 'Grok',
    keyPlaceholder: 'xai-...',
    keyUrl: 'https://console.x.ai/',
    requiresKey: true,
    supportsVision: true,
    supportsAudio: false,
    supportsSearchGrounding: false,
    defaultModel: 'grok-4.3',
    notes: 'Fast Grok models via the xAI API with vision support on multimodal models.',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter (All Major Models)',
    badge: 'OpenRouter',
    keyPlaceholder: 'sk-or-v1-...',
    keyUrl: 'https://openrouter.ai/keys',
    requiresKey: true,
    supportsVision: true,
    supportsAudio: false,
    supportsSearchGrounding: false,
    defaultModel: 'google/gemini-3.5-flash-lite',
    notes: 'One API key unlocks Gemini, Claude, GPT, Grok, DeepSeek, Llama & 100+ models.',
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama / Local AI (Free)',
    badge: 'Local',
    keyPlaceholder: '(No key needed for Ollama)',
    keyUrl: 'https://ollama.com/download',
    requiresKey: false,
    supportsVision: true,
    supportsAudio: false,
    supportsSearchGrounding: false,
    defaultModel: 'llama3.2',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    notes: 'Works with Ollama, LM Studio, or any local OpenAI-compatible server — 100% offline & free.',
  },
};

function stripDataUrlPrefix(b64) {
  if (!b64) return '';
  return String(b64).replace(/^data:[^,]*;base64,/i, '').trim();
}

function ensureDataUrl(b64, mime = 'image/png') {
  if (!b64) return '';
  const s = String(b64).trim();
  if (s.startsWith('data:')) return s;
  return `data:${mime};base64,${s}`;
}

const { localServerBaseUrl, localChatModel, ollamaModelKey } = require('./local-server-url');

function nativeOllamaBase(base) {
  return base.replace(/\/(?:v1|api)$/i, '') + '/api';
}

function explicitLocalFallback(raw, base) {
  const literal = String(raw || '').trim().replace(/\/+$/, '');
  if (!/\/(?:models|chat\/completions|ollama|api)$/i.test(literal)) return '';
  const root = literal.replace(/\/(?:models|chat\/completions)$/i, '');
  const url = /^https?:\/\//i.test(root) ? root : 'http://' + root;
  if (base !== url) return url;
  if (/\/v1$/i.test(base)) return '';
  return base.replace(/\/api$/i, '') + '/v1';
}

function missingLocalRoute(status, detail = '') {
  if (![404, 405].includes(status) || /model[_ -]not[_ -]found|\bmodel\b.*\bnot found\b/i.test(detail)) return false;
  let message = detail.trim();
  try {
    const body = JSON.parse(message);
    message = String(body?.error?.message || body?.error || body?.detail || body?.message || message);
  } catch {}
  return status === 405 || !message || /^(?:missing|(?:404[: ]*)?(?:(?:page|route|endpoint|path) )?not found)[.!]?$/i.test(message)
    || /no route matches|cannot (?:post|get) \/|(?:unknown|missing|invalid) (?:route|endpoint)|<title>404/i.test(message);
}

// Node's fetch gives up when a reply takes longer than five minutes. Slow local models and high effort levels need more.
const REPLY_WAIT_MS = 30 * 60_000;
let patientDispatcher = null;

function getPatientDispatcher() {
  if (!patientDispatcher) {
    void Response; // Node registers its network agent when one of the fetch classes is used for the first time.
    const Agent = globalThis[Symbol.for('undici.globalDispatcher.1')]?.constructor;
    if (Agent) patientDispatcher = new Agent({ headersTimeout: REPLY_WAIT_MS, bodyTimeout: REPLY_WAIT_MS });
  }
  return patientDispatcher;
}

/** fetch() with a readable reason instead of "fetch failed" when no connection comes about. */
async function fetchFrom(meta, url, options, { fetchImpl, signal, baseUrl = '' }) {
  signal?.throwIfAborted();
  try {
    return await fetchImpl(url, { ...options, ...(signal ? { signal } : {}) });
  } catch (err) {
    if (signal?.aborted || err?.message !== 'fetch failed') throw err;
    throw new Error(meta.id === 'ollama'
      ? `Could not get a reply from the local AI server at ${localServerBaseUrl(baseUrl)}. Make sure Ollama or LM Studio is running.`
      : `Could not get a reply from ${meta.name}. Check your internet connection and try again.`, { cause: err });
  }
}

/** Sends one question and returns the parsed reply. An error that arrives inside a successful reply is an error too. */
async function requestReply(meta, { label = meta.name, url, headers, body, fetchImpl, signal, baseUrl }) {
  const dispatcher = getPatientDispatcher();
  const res = await fetchFrom(meta, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    ...(dispatcher ? { dispatcher } : {}),
  }, { fetchImpl, signal, baseUrl });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw Object.assign(new Error(`${label} API HTTP ${res.status}: ${detail.slice(0, 260)}`), { status: res.status, detail });
  }
  let data;
  try {
    data = await res.json();
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error(`The reply from ${meta.name} was damaged or cut off. Please try again.`, { cause: err });
  }
  const problem = data?.error || data?.choices?.[0]?.error || (data?.choices?.[0]?.finish_reason === 'error' ? 'the model stopped early' : null);
  if (problem) {
    const reason = typeof problem === 'string' ? problem : problem.message || problem.code || 'no reason given';
    throw new Error(`${meta.name} could not finish the answer: ${String(reason).slice(0, 260)}`);
  }
  return data;
}

const SEARCH_REFUSED_NOTICE = 'This answer was made without web search, because Google refused the search.';

/**
 * Free Gemini keys have no Google Search, and Google does not document how it refuses one. A refusal that names the
 * search, or a used-up quota without a named limit, can go away without the search. A normal rate limit names the limit
 * or the time to wait.
 */
function isSearchRefusal({ status, detail = '' }) {
  if (![400, 403, 429].includes(status) || /api[ _]key[ _](?:not[ _]valid|invalid|expired)/i.test(detail)) return false;
  if (/search|grounding|\btools?\b/i.test(detail)) return true;
  if (status !== 429) return false;
  const text = detail.replace(/https?:\/\/\S+/g, '');
  return /\blimit: 0\b/.test(text) || !/quota exceeded for|quotaMetric|quotaId|retryDelay|retry (?:in|after)|rate[ _-]?limit|too many requests|per[ _]?(?:minute|day|second)/i.test(text);
}

function listProviderMetadata() {
  return Object.values(PROVIDERS).map((p) => ({ ...p }));
}

function filterOpenAiChatModels(models) {
  // Models for other tasks, and models that OpenAI does not offer for chat completions (Codex, Pro, deep research).
  const deny = /embedding|whisper|tts|dall-e|moderation|realtime|transcribe|audio|live|sora|babbage|davinci|image|instruct|codex|deep-research|computer-use|search|-pro\b/i;
  const allow = /^(gpt-|o1|o3|o4|chatgpt-)/i;
  // "ft:gpt-4.1-mini:my-org:my-name:id": what a fine-tuned model can do depends on the model it was made from.
  const baseOf = (id) => (/^ft:/i.test(id) ? id.split(':')[1] || '' : id);
  return (models || [])
    .filter((m) => m && m.id && allow.test(baseOf(m.id)) && !deny.test(baseOf(m.id)))
    .sort((a, b) => (b.created || 0) - (a.created || 0) || a.id.localeCompare(b.id))
    .map((m) => ({
      id: m.id,
      label: m.id,
      description: m.owned_by ? `OpenAI · ${m.owned_by}` : 'OpenAI',
    }));
}

function filterGeminiModels(models) {
  return (models || [])
    .filter((m) => {
      const id = String(m.name || '').replace(/^models\//, '');
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      return methods.includes('generateContent') && /gemini/i.test(id) && !/(embedding|aqa|imagen|veo|robotics|transcribe|tts|image-generation|computer-use|deep-research)/i.test(id);
    })
    .map((m) => {
      const id = String(m.name || '').replace(/^models\//, '');
      return {
        id,
        label: m.displayName ? `${m.displayName} (${id})` : id,
        description: (m.description || '').slice(0, 120),
      };
    })
    .sort((a, b) => b.id.localeCompare(a.id));
}

/**
 * Fetches live available models directly from the chosen provider's official API.
 */
async function fetchAvailableModels({ provider, apiKey = '', baseUrl = '', fetchImpl = fetch }) {
  const meta = PROVIDERS[provider];
  if (!meta) throw new Error(`Unsupported provider: ${provider}`);
  const key = String(apiKey || '').trim();
  if (meta.requiresKey && !key) {
    throw new Error(`Enter your ${meta.name} API key first to fetch available models.`);
  }

  if (provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=100`;
    const res = await fetchFrom(meta, url, { method: 'GET' }, { fetchImpl });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Gemini API HTTP ${res.status}: ${txt.slice(0, 220)}`);
    }
    const data = await res.json();
    return filterGeminiModels(data.models || []);
  }

  if (provider === 'openai') {
    const res = await fetchFrom(meta, 'https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
    }, { fetchImpl });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`OpenAI API HTTP ${res.status}: ${txt.slice(0, 220)}`);
    }
    const data = await res.json();
    return filterOpenAiChatModels(data.data || []);
  }

  if (provider === 'anthropic') {
    const res = await fetchFrom(meta, 'https://api.anthropic.com/v1/models?limit=100', {
      headers: {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
    }, { fetchImpl });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Anthropic API HTTP ${res.status}: ${txt.slice(0, 220)}`);
    }
    const data = await res.json();
    return (data.data || []).map((m) => ({
      id: m.id,
      label: m.display_name ? `${m.display_name} (${m.id})` : m.id,
      description: 'Anthropic Claude',
    }));
  }

  if (provider === 'xai') {
    const res = await fetchFrom(meta, 'https://api.x.ai/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
    }, { fetchImpl });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`xAI API HTTP ${res.status}: ${txt.slice(0, 220)}`);
    }
    const data = await res.json();
    return (data.data || [])
      .filter((m) => m && m.id && !/image|video/i.test(m.id))
      .map((m) => ({
        id: m.id,
        label: m.id,
        description: 'xAI Grok',
      }))
      .sort((a, b) => b.id.localeCompare(a.id));
  }

  if (provider === 'openrouter') {
    const headers = key ? { Authorization: `Bearer ${key}` } : {};
    const res = await fetchFrom(meta, 'https://openrouter.ai/api/v1/models', { headers }, { fetchImpl });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`OpenRouter API HTTP ${res.status}: ${txt.slice(0, 220)}`);
    }
    const data = await res.json();
    return (data.data || [])
      .filter((m) => m && m.id)
      .map((m) => ({
        id: m.id,
        label: m.name ? `${m.name} (${m.id})` : m.id,
        description: m.context_length ? `${Math.round(m.context_length / 1000)}k ctx` : 'OpenRouter',
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  if (provider === 'ollama') {
    const base = localServerBaseUrl(baseUrl);
    const headers = key ? { Authorization: `Bearer ${key}` } : {};
    try {
      let res = await fetchImpl(base + '/models', { headers });
      const alternate = explicitLocalFallback(baseUrl, base);
      for (const next of [alternate, '']) {
        if (![404, 405].includes(res.status)) break;
        const detail = await res.text();
        if (!missingLocalRoute(res.status, detail)) throw Object.assign(new Error(detail), { localError: true });
        if (!next) break;
        res = await fetchImpl(next + '/models', { headers });
      }
      if (res.ok) {
        const data = await res.json();
        const rows = data.data || data.models;
        if (Array.isArray(rows)) {
          // The compatibility endpoint can expose an embedding model under an
          // arbitrary alias. Supplement its IDs with native family metadata.
          const native = new Map();
          if (rows.some(m => (m?.id || m?.name || m?.model) && !m.capabilities?.length && !m.details?.family && !m.family)) {
            try {
              const tags = await fetchImpl(nativeOllamaBase(base) + '/tags', { headers, signal: AbortSignal.timeout(3000) });
              if (tags.ok) for (const row of (await tags.json()).models || []) {
                native.set(ollamaModelKey(row.name || row.model), row);
              }
            } catch { /* OpenAI-compatible servers need not support Ollama tags. */ }
          }
          return rows.filter(m => {
            const id = m?.id || m?.name || m?.model;
            const details = native.get(ollamaModelKey(id));
            return localChatModel(id, m) && (!details || m.capabilities?.length || localChatModel(id, details));
          }).map((m) => {
            const id = m.id || m.name || m.model;
            return { id, label: id, description: 'Local Server', ...(Array.isArray(m.capabilities) && { capabilities: m.capabilities }) };
          });
        }
      }
    } catch (err) {
      if (err.localError) throw err;
      // Fall back to Ollama native /api/tags
    }
    const res2 = await fetchFrom(meta, nativeOllamaBase(base) + '/tags', { headers }, { fetchImpl, baseUrl });
    if (!res2.ok) {
      throw new Error(`Could not connect to local AI server at ${base}. Make sure Ollama or LM Studio is running.`);
    }
    const data2 = await res2.json();
    return (data2.models || []).filter(m => localChatModel(m?.name || m?.model, m)).map((m) => ({
      id: m.name || m.model,
      label: m.name || m.model,
      description: 'Ollama Local',
      ...(Array.isArray(m.capabilities) && { capabilities: m.capabilities }),
    }));
  }

  return [];
}

async function transcribeOpenAiAudio({ apiKey, audioBase64, audioMimeType = 'audio/webm', fetchImpl = fetch, signal }) {
  const bytes = Buffer.from(stripDataUrlPrefix(audioBase64), 'base64');
  const ext = audioMimeType.includes('mp4') ? 'mp4' : audioMimeType.includes('ogg') ? 'ogg' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: audioMimeType }), `question.${ext}`);
  form.append('model', OPENAI_TRANSCRIBE_MODEL);
  form.append('response_format', 'json');

  const res = await fetchFrom(PROVIDERS.openai, 'https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  }, { fetchImpl, signal });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`OpenAI transcription HTTP ${res.status}: ${txt.slice(0, 180)}`);
  }
  const data = await res.json();
  return String(data.text || '').trim();
}

function normalizeProviderScreenshots(screenshotBase64 = null, screenshots = []) {
  const raw = [];
  if (Array.isArray(screenshots)) {
    for (const s of screenshots) {
      if (typeof s === 'string' && s.trim()) raw.push(s.trim());
    }
  }
  if (typeof screenshotBase64 === 'string' && screenshotBase64.trim() && !raw.includes(screenshotBase64.trim())) {
    raw.unshift(screenshotBase64.trim());
  }
  const out = [];
  for (const item of raw.slice(0, 4)) {
    const m = item.match(/^data:(image\/(?:png|jpeg|jpg|webp))(?:;[^,]*)?;base64,(.+)$/i);
    if (m) {
      const mime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
      out.push({ mimeType: mime, data: m[2].trim() });
    } else {
      const data = stripDataUrlPrefix(item);
      if (data) out.push({ mimeType: 'image/png', data });
    }
  }
  return out;
}

/** Reasoning models on Ollama and OpenRouter think aloud before they answer. A reply that ends there has no answer. */
function withoutThinking(text) {
  return text.replace(/^(?:[\s\S]*?<\/think(?:ing)?>|<think(?:ing)?>[\s\S]*$)\s*/i, '');
}

/**
 * Executes a PoE2 question against whichever AI provider + model the user chose. With `needsSpeech` the question is only
 * in the recording, so a recording without words is refused instead of sending an empty question.
 */
// Unknown/older models retain their established provider defaults.
function coachOutputLimit(provider, model) {
  if (provider === 'gemini' && /^gemini-[3-9]/i.test(model)) return 32768;
  if (provider === 'openai' && /^(?:gpt-[56]|o[134])/i.test(model)) return 32768;
  if (provider === 'anthropic' && /^claude-(?:opus|sonnet|haiku|fable)-(?:4[-.][7-9]|[56])\b/i.test(model)) return 32768;
}
const validUsage = (input, output) => Number.isFinite(input) && input >= 0 && Number.isFinite(output) && output > 0;

async function callAiProvider({
  provider,
  apiKey = '',
  model = '',
  baseUrl = '',
  systemPrompt,
  userPrompt,
  screenshotBase64 = null,
  screenshots = [],
  audioBase64 = null,
  audioMimeType = 'audio/webm',
  needsSpeech = false,
  enableGeminiSearch = true,
  reasoningEffort = '',
  coachOutput = false,
  fetchImpl = fetch,
  signal = undefined,
}) {
  const meta = PROVIDERS[provider];
  if (!meta) throw new Error(`Unsupported AI provider: ${provider}`);
  const key = String(apiKey || '').trim();
  const chosenModel = String(model || meta.defaultModel).trim();
  const outputLimit = coachOutput ? coachOutputLimit(provider, chosenModel) : undefined;
  if (coachOutput) {
    const deadline = AbortSignal.timeout(295_000);
    signal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  }
  if (meta.requiresKey && !key) {
    throw new Error(`No API key saved for ${meta.name}. Open the "AI Setup" tab to add your key.`);
  }
  const imgs = normalizeProviderScreenshots(screenshotBase64, screenshots);

  // 1. GOOGLE GEMINI
  if (provider === 'gemini') {
    const parts = [{ text: userPrompt }];
    for (const img of imgs) {
      parts.push({
        inline_data: {
          mime_type: img.mimeType,
          data: img.data,
        },
      });
    }
    if (audioBase64) {
      parts.push({
        inline_data: {
          mime_type: audioMimeType || 'audio/webm',
          data: stripDataUrlPrefix(audioBase64),
        },
      });
    }

    const genCfg = { temperature: 0.25, ...(outputLimit ? { maxOutputTokens: outputLimit } : {}) };
    const effort = String(reasoningEffort || '').toLowerCase();
    if (['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
      if (/gemini-2\.5/i.test(chosenModel)) {
        const budgetMap = { low: 1024, medium: 4096, high: 12288, xhigh: 20480, max: 24576 };
        genCfg.thinkingConfig = { thinkingBudget: budgetMap[effort] };
      } else if (/gemini-(?:[3-9]|\d{2})/i.test(chosenModel)) {
        const levelMap = { low: 'LOW', medium: 'MEDIUM', high: 'HIGH', xhigh: 'HIGH', max: 'HIGH' };
        genCfg.thinkingConfig = { thinkingLevel: levelMap[effort] };
      }
    }
    const body = {
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts }],
      generationConfig: genCfg,
    };

    const request = {
      label: 'Gemini',
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chosenModel)}:generateContent?key=${encodeURIComponent(key)}`,
      body,
      fetchImpl,
      signal,
    };
    let searchNotice = '';
    let data;
    try {
      data = await requestReply(meta, enableGeminiSearch ? { ...request, body: { ...body, tools: [{ google_search: {} }] } } : request);
    } catch (err) {
      if (!enableGeminiSearch || !isSearchRefusal(err)) throw err;
      data = await requestReply(meta, request);
      searchNotice = SEARCH_REFUSED_NOTICE;
    }
    const candidate = data?.candidates?.[0];
    const text = (candidate?.content?.parts || []).map((p) => p.text || '').join('').trim();
    const finishReason = String(candidate?.finishReason || '');
    const truncated = finishReason === 'MAX_TOKENS';
    const refused = ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'SPII', 'BLOCKLIST'].includes(finishReason) || Boolean(data?.promptFeedback?.blockReason);
    const metadata = candidate?.groundingMetadata;
    const sources = [];
    const seenUris = new Set();
    for (const chunk of Array.isArray(metadata?.groundingChunks) ? metadata.groundingChunks : []) {
      const url = safeHttpUrl(chunk?.web?.uri);
      if (!url || url.protocol !== 'https:' || seenUris.has(url.href)) continue;
      const title = typeof chunk.web.title === 'string' ? chunk.web.title.trim().slice(0, 300) : '';
      sources.push({ title: title || url.href, uri: url.href });
      seenUris.add(url.href);
      if (sources.length >= 5) break;
    }
    const searchEntryPoint = enableGeminiSearch ? searchEntryPointFromMetadata(metadata) : null;
    return { text, sources, searchEntryPoint, searchNotice, provider, model: chosenModel, transcript: '', truncated, refused, stopReason: finishReason || null,
      ...(coachOutput ? { usageConfirmed: validUsage(data?.usageMetadata?.promptTokenCount, data?.usageMetadata?.candidatesTokenCount) } : {}) };
  }

  // 2. ANTHROPIC CLAUDE
  if (provider === 'anthropic') {
    const content = [];
    for (const img of imgs) {
      content.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mimeType,
          data: img.data,
        },
      });
    }
    content.push({ type: 'text', text: userPrompt });

    const effort = String(reasoningEffort || '').toLowerCase();
    // Model-accurate Anthropic effort capabilities:
    // - Claude 4.5 (Opus/Sonnet): low, medium, high
    // - Claude 4.6 (Opus/Sonnet): low, medium, high, max (xhigh unsupported -> clamp to high)
    // - Claude 4.7/4.8 & Claude 5+ (Opus/Sonnet/Haiku/Fable): low, medium, high, xhigh, max
    const isClaude45 = /claude-(?:opus|sonnet)-4(?:[-.]5)\b/i.test(chosenModel);
    const isClaude46 = /claude-(?:opus|sonnet)-4(?:[-.]6)\b/i.test(chosenModel);
    const isClaude47PlusOr5 = /claude-(?:opus|sonnet|haiku|fable)-(?:4[-.][7-9]|5\b|5[-.]|6\b|6[-.])/i.test(chosenModel);
    const supportsEffort = isClaude45 || isClaude46 || isClaude47PlusOr5;
    const anthropicBody = {
      model: chosenModel,
      max_tokens: outputLimit || ((isClaude47PlusOr5 || (supportsEffort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort))) ? 16384 : 4096),
      system: systemPrompt,
      messages: [{ role: 'user', content }],
    };
    if (supportsEffort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
      let mappedEffort = effort;
      if (isClaude45) {
        mappedEffort = ['xhigh', 'max'].includes(effort) ? 'high' : effort;
      } else if (isClaude46) {
        mappedEffort = effort === 'xhigh' ? 'high' : effort;
      }
      anthropicBody.output_config = { effort: mappedEffort };
    }
    const data = await requestReply(meta, {
      label: 'Anthropic',
      url: 'https://api.anthropic.com/v1/messages',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: anthropicBody,
      fetchImpl,
      signal,
    });
    const text = (data?.content || [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    const stopReason = String(data?.stop_reason || '');
    const truncated = stopReason === 'max_tokens';
    const refused = stopReason === 'refusal';
    return { text, sources: [], provider, model: chosenModel, transcript: '', truncated, refused, stopReason: stopReason || null,
      ...(coachOutput ? { usageConfirmed: validUsage(data?.usage?.input_tokens, data?.usage?.output_tokens) } : {}) };
  }

  // 3. OPENAI / XAI / OPENROUTER / OLLAMA (OpenAI-compatible Chat Completions)
  let transcript = '';
  let effectiveUserPrompt = userPrompt;
  if (audioBase64 && provider === 'openai') {
    transcript = await transcribeOpenAiAudio({ apiKey: key, audioBase64, audioMimeType, fetchImpl, signal });
    if (!transcript && needsSpeech) {
      throw new Error('No words were heard in the recording. Record your question again or type it.');
    }
    if (transcript) {
      effectiveUserPrompt = `${userPrompt}\n\n[Transcribed Voice Question]: ${transcript}`;
    }
  }

  const endpointMap = {
    openai: 'https://api.openai.com/v1/chat/completions',
    xai: 'https://api.x.ai/v1/chat/completions',
    openrouter: 'https://openrouter.ai/api/v1/chat/completions',
    ollama: `${localServerBaseUrl(baseUrl)}/chat/completions`,
  };
  const url = endpointMap[provider];

  const headers = {};
  if (key) headers.Authorization = `Bearer ${key}`;
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/mistapitts/poe2-companion-public';
    headers['X-Title'] = 'PoE2 Companion';
  }

  const userContent = imgs.length
    ? [
        { type: 'text', text: effectiveUserPrompt },
        ...imgs.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data}` } })),
      ]
    : effectiveUserPrompt;

  const bareModel = chosenModel.includes('/') ? chosenModel.split('/').pop() : chosenModel;
  const isOpenAiReasoningModel = /^(?:o1|o3|o4|gpt-5|gpt-6)/i.test(bareModel);
  // xAI API docs reject reasoning_effort on plain grok-4, while supporting grok-3-mini and grok-4.3+ (4.3/4.5/4.6/4.7/5).
  const isXaiReasoningModel = provider === 'xai' && /^(?:grok-3-mini\b|grok-4\.[3-9]\b|grok-5\b)/i.test(bareModel);
  const supportsXhighEffort = /^(?:gpt-6|gpt-5(?:\.[2-9]|-pro))/i.test(bareModel) && (!/mini|nano/i.test(bareModel) || /^gpt-5\.4-mini\b/i.test(bareModel));
  const effort = String(reasoningEffort || '').toLowerCase();
  const hasExplicitEffort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort);
  // Chat Completions (/v1/chat/completions) accepts low/medium/high (and xhigh on supported GPT-5.2+/GPT-5.4-mini/GPT-6 models); never send unsupported 'max'.
  const mappedOpenAiEffort = ['low', 'medium', 'high'].includes(effort)
    ? effort
    : ['xhigh', 'max'].includes(effort)
      ? (supportsXhighEffort ? 'xhigh' : 'high')
      : '';
  const mappedXaiEffort = !hasExplicitEffort
    ? ''
    : /^grok-3-mini\b/i.test(bareModel)
      ? (effort === 'low' ? 'low' : 'high')
      : /^grok-4\.3\b/i.test(bareModel)
        ? (effort === 'low' || effort === 'medium' || effort === 'high' ? effort : 'high')
        : (effort === 'max' ? 'high' : effort);
  const mappedOpenRouterEffort = !hasExplicitEffort
    ? ''
    : (effort === 'max' ? 'xhigh' : effort);
  const body = {
    model: chosenModel,
    ...(provider === 'openai' ? { store: false, ...(outputLimit ? { max_completion_tokens: outputLimit } : {}) } : {}),
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    ...(provider === 'openrouter'
      ? {
          ...(isOpenAiReasoningModel ? {} : { temperature: 0.25 }),
          ...(mappedOpenRouterEffort ? { reasoning: { effort: mappedOpenRouterEffort } } : {}),
        }
      : isOpenAiReasoningModel
        ? (mappedOpenAiEffort ? { reasoning_effort: mappedOpenAiEffort } : {})
        : isXaiReasoningModel
          ? {
              temperature: 0.25,
              ...(mappedXaiEffort ? { reasoning_effort: mappedXaiEffort } : {}),
            }
          : { temperature: 0.25 }),
  };

  const request = { url, headers, body, fetchImpl, signal, baseUrl };
  let data;
  try {
    data = await requestReply(meta, request);
  } catch (err) {
    if (provider === 'ollama' && missingLocalRoute(err.status, err.detail)) {
      const base = localServerBaseUrl(baseUrl);
      const alternate = explicitLocalFallback(baseUrl, base);
      if (alternate) {
        try {
          data = await requestReply(meta, { ...request, url: alternate + '/chat/completions' });
        } catch (fallbackError) {
          if (!missingLocalRoute(fallbackError.status, fallbackError.detail)) throw fallbackError;
        }
      }
      if (!data) {
        const user = { role: 'user', content: effectiveUserPrompt };
        if (imgs.length) user.images = imgs.map((img) => img.data);
        const native = await requestReply(meta, { ...request, url: nativeOllamaBase(base) + '/chat',
          body: { model: chosenModel, stream: false, messages: [body.messages[0], user], options: { temperature: 0.25 } } });
        data = { choices: [{ message: native.message, finish_reason: native.done_reason }] };
      }
    } else {
      // OpenRouter reserves credit for the longest reply. A smaller balance may cover a shorter one.
      if (provider !== 'openrouter' || err.status !== 402) throw err;
      const affordable = Number(err.detail.match(/can only afford (\d+)/i)?.[1] || 4096);
      if (affordable < 256) throw err;
      data = await requestReply(meta, { ...request, body: { ...body, max_tokens: affordable } });
    }
  }
  const choice = data?.choices?.[0];
  const msg = choice?.message?.content;
  const text = withoutThinking(Array.isArray(msg)
    ? msg.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('\n').trim()
    : String(msg || '').trim());
  const finishReason = String(choice?.finish_reason || '');
  const truncated = finishReason === 'length';
  const refused = Boolean(choice?.message?.refusal) || finishReason === 'content_filter';

  return { text, sources: [], provider, model: chosenModel, transcript, truncated, refused, stopReason: finishReason || null,
    ...(coachOutput ? { usageConfirmed: validUsage(data?.usage?.prompt_tokens, data?.usage?.completion_tokens) } : {}) };
}

module.exports = {
  PROVIDERS,
  OPENAI_TRANSCRIBE_MODEL,
  OPENAI_LIVE_TRANSCRIBE_MODEL,
  listProviderMetadata,
  fetchAvailableModels,
  callAiProvider,
  filterOpenAiChatModels,
  filterGeminiModels,
};
