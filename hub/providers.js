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

async function transcribeOpenAiAudio({ apiKey, audioBase64, audioMimeType = 'audio/webm', fetchImpl = fetch, signal }) {
  const bytes = Buffer.from(stripDataUrlPrefix(audioBase64), 'base64');
  const ext = audioMimeType.includes('mp4') ? 'mp4' : audioMimeType.includes('ogg') ? 'ogg' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: audioMimeType }), `question.${ext}`);
  form.append('model', 'gpt-4o-mini-transcribe');

  const res = await fetchImpl('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    ...(signal ? { signal } : {}),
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
/** Reasoning models on Ollama and OpenRouter think aloud before they answer. A reply that ends there has no answer. */
function withoutThinking(text) {
  return text.replace(/^(?:[\s\S]*?<\/think(?:ing)?>|<think(?:ing)?>[\s\S]*$)\s*/i, '');
}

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
  signal = undefined,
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
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 260)}`);
    }
    const data = await res.json();
    const candidate = data?.candidates?.[0];
    const text = (candidate?.content?.parts || []).map((p) => p.text || '').join('\n').trim();
    const finishReason = String(candidate?.finishReason || '');
    const truncated = finishReason === 'MAX_TOKENS';
    const refused = ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'SPII', 'BLOCKLIST'].includes(finishReason);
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
    return { text, sources, searchEntryPoint, provider, model: chosenModel, transcript: '', truncated, refused, stopReason: finishReason || null };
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
      max_tokens: (isClaude47PlusOr5 || (supportsEffort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort))) ? 16384 : 4096,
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
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(anthropicBody),
      ...(signal ? { signal } : {}),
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
    const stopReason = String(data?.stop_reason || '');
    const truncated = stopReason === 'max_tokens';
    const refused = stopReason === 'refusal';
    return { text, sources: [], provider, model: chosenModel, transcript: '', truncated, refused, stopReason: stopReason || null };
  }

  // 3. OPENAI / XAI / OPENROUTER / OLLAMA (OpenAI-compatible Chat Completions)
  let transcript = '';
  let effectiveUserPrompt = userPrompt;
  if (audioBase64 && provider === 'openai') {
    transcript = await transcribeOpenAiAudio({ apiKey: key, audioBase64, audioMimeType, fetchImpl, signal });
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
    ...(provider === 'openai' ? { store: false } : {}),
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

  const res = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`${meta.name} API HTTP ${res.status}: ${errText.slice(0, 260)}`);
  }
  const data = await res.json();
  const choice = data?.choices?.[0];
  const msg = choice?.message?.content;
  const text = withoutThinking(Array.isArray(msg)
    ? msg.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('\n').trim()
    : String(msg || '').trim());
  const finishReason = String(choice?.finish_reason || '');
  const truncated = finishReason === 'length';
  const refused = Boolean(choice?.message?.refusal) || finishReason === 'content_filter';

  return { text, sources: [], provider, model: chosenModel, transcript, truncated, refused, stopReason: finishReason || null };
}

module.exports = {
  PROVIDERS,
  listProviderMetadata,
  fetchAvailableModels,
  callAiProvider,
  filterOpenAiChatModels,
  filterGeminiModels,
};
