/**
 * Multi-Provider Bring-Your-Own-Key (BYOK) AI Engine for PoE2 Companion (Public Edition).
 *
 * Supported Platforms:
 *  - gemini     : Google Gemini (Google AI Studio) — text, vision, native audio, Google Search grounding
 *  - openai     : OpenAI (ChatGPT) — text, vision, Whisper audio transcription
 *  - anthropic  : Anthropic (Claude) — text, vision
 *  - xai        : xAI (Grok) — text, vision
 *  - openrouter : OpenRouter (100+ models: Gemini, Claude, GPT, DeepSeek, Llama, etc.) — text, vision
 *  - ollama     : Ollama / Local OpenAI-Compatible (LM Studio, vLLM, llama.cpp) — local & free
 */

const { safeHttpUrl, searchEntryPointFromMetadata } = require('./grounding-search');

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
    defaultModel: 'gemini-2.5-flash',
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
    defaultModel: 'gpt-4o-mini',
    notes: 'Supports screenshots and voice clips (auto-transcribed via Whisper).',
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
    defaultModel: 'grok-3-mini',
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
    defaultModel: 'google/gemini-2.5-flash',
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
  return String(b64).replace(/^data:[^;]+;base64,/, '').trim();
}

function ensureDataUrl(b64, mime = 'image/png') {
  if (!b64) return '';
  const s = String(b64).trim();
  if (s.startsWith('data:')) return s;
  return `data:${mime};base64,${s}`;
}

function normalizeBaseUrl(url, fallback) {
  const clean = String(url || fallback || '').trim().replace(/\/+$/, '');
  return clean || fallback;
}

function listProviderMetadata() {
  return Object.values(PROVIDERS).map((p) => ({ ...p }));
}

function filterOpenAiChatModels(models) {
  const deny = /(embedding|whisper|tts|dall-e|moderation|realtime|transcribe|audio-preview|sora|babbage|davinci|omni-moderation|image|codex-mini-latest-internal)/i;
  const allow = /^(gpt-|o1|o3|o4|chatgpt-)/i;
  return (models || [])
    .filter((m) => m && m.id && allow.test(m.id) && !deny.test(m.id))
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
    const res = await fetchImpl(url, { method: 'GET' });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Gemini API HTTP ${res.status}: ${txt.slice(0, 220)}`);
    }
    const data = await res.json();
    return filterGeminiModels(data.models || []);
  }

  if (provider === 'openai') {
    const res = await fetchImpl('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`OpenAI API HTTP ${res.status}: ${txt.slice(0, 220)}`);
    }
    const data = await res.json();
    return filterOpenAiChatModels(data.data || []);
  }

  if (provider === 'anthropic') {
    const res = await fetchImpl('https://api.anthropic.com/v1/models?limit=100', {
      headers: {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
    });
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
    const res = await fetchImpl('https://api.x.ai/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
    });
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
    const res = await fetchImpl('https://openrouter.ai/api/v1/models', { headers });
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
    const base = normalizeBaseUrl(baseUrl, meta.defaultBaseUrl);
    const headers = key ? { Authorization: `Bearer ${key}` } : {};
    try {
      const res = await fetchImpl(`${base}/models`, { headers });
      if (res.ok) {
        const data = await res.json();
        const rows = data.data || data.models || [];
        if (rows.length) {
          return rows.map((m) => {
            const id = m.id || m.name || m.model;
            return { id, label: id, description: 'Local Server' };
          });
        }
      }
    } catch {
      // Fall back to Ollama native /api/tags
    }
    const nativeBase = base.replace(/\/v1$/i, '');
    const res2 = await fetchImpl(`${nativeBase}/api/tags`);
    if (!res2.ok) {
      throw new Error(`Could not connect to local AI server at ${base}. Make sure Ollama or LM Studio is running.`);
    }
    const data2 = await res2.json();
    return (data2.models || []).map((m) => ({
      id: m.name || m.model,
      label: m.name || m.model,
      description: 'Ollama Local',
    }));
  }

  return [];
}

async function transcribeOpenAiAudio({ apiKey, audioBase64, audioMimeType = 'audio/webm', fetchImpl = fetch }) {
  const bytes = Buffer.from(stripDataUrlPrefix(audioBase64), 'base64');
  const ext = audioMimeType.includes('mp4') ? 'mp4' : audioMimeType.includes('ogg') ? 'ogg' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: audioMimeType }), `question.${ext}`);
  form.append('model', 'gpt-4o-mini-transcribe');

  const res = await fetchImpl('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`OpenAI Whisper HTTP ${res.status}: ${txt.slice(0, 180)}`);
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
    const m = item.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i);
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

/**
 * Executes a PoE2 question against whichever AI provider + model the user chose.
 */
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
  enableGeminiSearch = true,
  reasoningEffort = '',
  fetchImpl = fetch,
}) {
  const meta = PROVIDERS[provider];
  if (!meta) throw new Error(`Unsupported AI provider: ${provider}`);
  const key = String(apiKey || '').trim();
  const chosenModel = String(model || meta.defaultModel).trim();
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

    const genCfg = { temperature: 0.25 };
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
    if (enableGeminiSearch) {
      body.tools = [{ google_search: {} }];
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chosenModel)}:generateContent?key=${encodeURIComponent(key)}`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 260)}`);
    }
    const data = await res.json();
    const candidate = data?.candidates?.[0];
    const text = (candidate?.content?.parts || []).map((p) => p.text || '').join('\n').trim();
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
    return { text, sources, searchEntryPoint, provider, model: chosenModel, transcript: '' };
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
    const supportsEffort = /claude-(?:opus|sonnet)-(?:4(?:-[56]|\.[56])|5)/i.test(chosenModel);
    const supportsMaxEffort = /claude-(?:opus|sonnet)-5|claude-opus-4(?:-[6]|\.6)/i.test(chosenModel);
    const anthropicBody = {
      model: chosenModel,
      max_tokens: supportsEffort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort) ? 16384 : 4096,
      system: systemPrompt,
      messages: [{ role: 'user', content }],
    };
    if (supportsEffort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
      const anthropicEffortMap = {
        low: 'low',
        medium: 'medium',
        high: 'high',
        xhigh: supportsMaxEffort ? 'xhigh' : 'high',
        max: supportsMaxEffort ? 'max' : 'high',
      };
      anthropicBody.output_config = { effort: anthropicEffortMap[effort] };
    }
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(anthropicBody),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Anthropic API HTTP ${res.status}: ${errText.slice(0, 260)}`);
    }
    const data = await res.json();
    const text = (data?.content || [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    return { text, sources: [], provider, model: chosenModel, transcript: '' };
  }

  // 3. OPENAI / XAI / OPENROUTER / OLLAMA (OpenAI-compatible Chat Completions)
  let transcript = '';
  let effectiveUserPrompt = userPrompt;
  if (audioBase64 && provider === 'openai') {
    transcript = await transcribeOpenAiAudio({ apiKey: key, audioBase64, audioMimeType, fetchImpl });
    if (transcript) {
      effectiveUserPrompt = `${userPrompt}\n\n[Transcribed Voice Question]: ${transcript}`;
    }
  }

  const endpointMap = {
    openai: 'https://api.openai.com/v1/chat/completions',
    xai: 'https://api.x.ai/v1/chat/completions',
    openrouter: 'https://openrouter.ai/api/v1/chat/completions',
    ollama: `${normalizeBaseUrl(baseUrl, PROVIDERS.ollama.defaultBaseUrl)}/chat/completions`,
  };
  const url = endpointMap[provider];

  const headers = { 'Content-Type': 'application/json' };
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
  const isReasoningModel = /^(?:o1|o3|o4|gpt-5|gpt-6)/i.test(bareModel);
  const supportsXhighEffort = /^(?:gpt-6|gpt-5(?:\.[2-9]|-pro))/i.test(bareModel) && !/mini|nano/i.test(bareModel);
  const supportsMaxEffortOpenAi = /^gpt-6/i.test(bareModel) && !/mini|nano/i.test(bareModel);
  const effort = String(reasoningEffort || '').toLowerCase();
  const mappedOpenAiEffort = ['low', 'medium', 'high'].includes(effort)
    ? effort
    : effort === 'xhigh'
      ? (supportsXhighEffort ? 'xhigh' : 'high')
      : effort === 'max'
        ? (supportsMaxEffortOpenAi ? 'max' : (supportsXhighEffort ? 'xhigh' : 'high'))
        : '';
  const body = {
    model: chosenModel,
    ...(provider === 'openai' ? { store: false } : {}),
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    ...(isReasoningModel
      ? (mappedOpenAiEffort ? { reasoning_effort: mappedOpenAiEffort } : {})
      : { temperature: 0.25 }),
  };

  const res = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`${meta.name} API HTTP ${res.status}: ${errText.slice(0, 260)}`);
  }
  const data = await res.json();
  const msg = data?.choices?.[0]?.message?.content;
  const text = Array.isArray(msg)
    ? msg.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('\n').trim()
    : String(msg || '').trim();

  return { text, sources: [], provider, model: chosenModel, transcript };
}

module.exports = {
  PROVIDERS,
  listProviderMetadata,
  fetchAvailableModels,
  callAiProvider,
  filterOpenAiChatModels,
  filterGeminiModels,
};
