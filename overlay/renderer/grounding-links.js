(function (root) {
  'use strict';

  function validatedLink(uri, googleOnly = false) {
    if (typeof uri !== 'string' || uri.length > 8192) return null;
    try {
      const url = new URL(uri);
      if (url.protocol !== 'https:' || url.username || url.password) return null;
      if (googleOnly && (!['www.google.com', 'google.com'].includes(url.hostname) ||
        url.port || url.pathname !== '/search' || !url.searchParams.get('q'))) return null;
      return url.href;
    } catch { return null; }
  }

  function renderHtml(document, answer = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'grounding-attribution';

    function appendGroup(label, className, links, googleOnly, limit) {
      if (!Array.isArray(links)) return;
      const group = document.createElement('div');
      group.className = className;
      const seen = new Set();
      for (const entry of links) {
        const uri = validatedLink(entry?.uri, googleOnly);
        const title = typeof entry?.title === 'string' ? entry.title.trim().slice(0, 300) : '';
        if (!uri || !title || seen.has(uri)) continue;
        const link = document.createElement('a');
        link.href = '#';
        link.dataset.openExternal = uri;
        link.textContent = title;
        group.appendChild(link);
        seen.add(uri);
        if (seen.size >= limit) break;
      }
      if (group.childElementCount) {
        const heading = document.createElement('strong');
        heading.textContent = label;
        wrap.append(heading, group);
      }
    }

    appendGroup('Google Search suggestions', 'grounding-suggestions', answer.searchEntryPoint?.suggestions, true, 20);
    appendGroup('Sources', 'grounding-source-list', answer.sources, false, 5);
    // Serialize only locally created, validated anchors and text nodes: never the provider widget.
    return wrap.childElementCount ? wrap.outerHTML : '';
  }

  const api = { renderHtml, validatedLink };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.POE2_GROUNDING_LINKS = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
