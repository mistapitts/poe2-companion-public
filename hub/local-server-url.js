'use strict';

/** "127.0.0.1:11434", "http://localhost:11434/" and Ollama's own ".../api" all mean the server that answers under /v1. */
function localServerBaseUrl(rawUrl) {
  const typed = String(rawUrl || '').trim().replace(/\/+$/, '') || 'http://127.0.0.1:11434/v1';
  const url = /^[a-z][a-z\d+.-]*:\/\//i.test(typed) ? typed : `http://${typed}`;
  const endpoint = /\/(?:chat\/completions|models)$/i;
  if (endpoint.test(url)) {
    const root = url.replace(endpoint, '');
    // Preserve explicit proxy paths. Keep the conventional shorthand for desktop installs.
    if (/^https?:\/\/[^/]+:1234$/i.test(root)) return root + '/v1';
    if (!/^https?:\/\//i.test(typed) && /^https?:\/\/[^/]+:11434(?:\/api)?$/i.test(root)) return root.replace(/\/api$/i, '') + '/v1';
    return root;
  }
  if (/^https?:\/\/[^/]+\/api$/i.test(url) || /\/api\/(?:chat|generate|tags)$/i.test(url)) return url.replace(/\/api(?:\/[^/]+)?$/i, '/v1');
  if (/^https?:\/\/[^/]+$/i.test(url)) return url + '/v1';
  return url;
}

function localServerKey(value) {
  const endpoint = localServerBaseUrl(value);
  try { return new URL(endpoint).href.replace(/\/+$/, ''); } catch { return endpoint; }
}

function ollamaModelKey(value) {
  return String(value || '').trim().replace(/:latest$/, '');
}

// Both OpenAI-compatible servers and native Ollama may list non-chat models.
function localChatModel(id, metadata = {}) {
  if (!id || typeof id !== 'string') return false;
  if (Array.isArray(metadata.capabilities) && metadata.capabilities.length) {
    return metadata.capabilities.some(c => /^(?:chat|completion)$/i.test(c));
  }
  return !/(?:^|[-_/:. ])(?:embed(?:d?ings?(?:gemma)?|[0-9]+)?|rerank(?:er)?|bge|e5|bert|all[-_]minilm|paraphrase[-_]multilingual)(?:$|[-_/:. ])/i.test(
    [id, metadata.type, metadata.family, metadata.details?.family, ...(Array.isArray(metadata.details?.families) ? metadata.details.families : [])].join(' '));
}

if (typeof module !== 'undefined') module.exports = { localServerBaseUrl, localServerKey, ollamaModelKey, localChatModel };
