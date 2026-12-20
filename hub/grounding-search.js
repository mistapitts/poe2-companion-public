function decodeHtmlText(value) {
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (match, entity) => {
    if (entity[0] !== '#') return entities[entity.toLowerCase()] || match;
    const point = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });
}

function safeHttpUrl(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

function filterSearchEntryPoint(entryPoint) {
  const suggestions = [];
  const seen = new Set();
  for (const entry of Array.isArray(entryPoint?.suggestions) ? entryPoint.suggestions : []) {
    const url = safeHttpUrl(entry?.uri);
    if (!url || url.protocol !== 'https:' || url.port || !['www.google.com', 'google.com'].includes(url.hostname) || url.pathname !== '/search' || !url.searchParams.get('q')) continue;
    const title = typeof entry.title === 'string' ? entry.title.trim().slice(0, 300) : '';
    if (!title || seen.has(url.href)) continue;
    suggestions.push({ title, uri: url.href });
    seen.add(url.href);
    if (suggestions.length >= 20) break;
  }
  return suggestions.length ? { suggestions } : null;
}

function searchEntryPointFromMetadata(metadata) {
  // The provider supplies an HTML widget. Extract its suggestion labels and
  // explicit Google Search URLs instead of injecting executable markup.
  const renderedContent = metadata?.searchEntryPoint?.renderedContent;
  if (typeof renderedContent !== 'string' || renderedContent.length > 256 * 1024) return null;
  const suggestions = [];
  for (const match of renderedContent.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(match[1]);
    if (!href) continue;
    const title = decodeHtmlText(match[2].replace(/<[^>]*>/g, ''));
    suggestions.push({ title, uri: decodeHtmlText(href[1] ?? href[2]) });
  }
  return filterSearchEntryPoint({ suggestions });
}

module.exports = { safeHttpUrl, filterSearchEntryPoint, searchEntryPointFromMetadata };
