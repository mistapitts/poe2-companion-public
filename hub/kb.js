const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'where', 'when',
  'which', 'who', 'why', 'how', 'does', 'did', 'can', 'could', 'should', 'would',
  'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had', 'into', 'onto',
  'your', 'you', 'our', 'their', 'they', 'them', 'there', 'here', 'about', 'only',
  'just', 'also', 'work', 'works', 'get', 'gets', 'make', 'use', 'using', 'used',
  'poe', 'poe2', 'path', 'exile', 'game', 'any', 'all', 'not', 'but', 'out',
]);

function extractActNumbers(text) {
  const acts = new Set();
  const str = String(text || '').toLowerCase();
  for (const m of str.matchAll(/\bacts?\s*([1-6](?:\s*(?:,|&|\band\b|[-–—])\s*[1-6])*)/g)) {
    const chunk = m[1];
    const range = chunk.match(/^([1-6])\s*[-–—]\s*([1-6])$/);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      for (let n = Math.min(a, b); n <= Math.max(a, b); n += 1) acts.add(String(n));
    } else {
      for (const n of chunk.matchAll(/[1-6]/g)) acts.add(n[0]);
    }
  }
  return acts;
}

function tokenize(text) {
  const str = String(text || '').toLowerCase();
  const raw = str.match(/[a-z0-9]{3,}/g) || [];
  const tokens = new Set(raw.filter((tok) => !STOP_WORDS.has(tok)));
  for (const act of extractActNumbers(str)) {
    tokens.add(`act${act}`);
  }
  return tokens;
}

function atomicWriteText(filePath, content) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

class KnowledgeBase {
  constructor(kbDir, personalNotesPath = null) {
    this.kbDir = path.resolve(kbDir);
    this.personalNotesPath = personalNotesPath
      ? path.resolve(personalNotesPath)
      : path.join(this.kbDir, 'personal_notes.md');
    this.sections = [];
    this.patchTag = 'poe2-launch';
    this.reload();
  }

  reload() {
    this.sections = [];
    const manifestPath = path.join(this.kbDir, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      this.patchTag = manifest.patch_tag || 'poe2-launch';
      const allowedFiles = Array.isArray(manifest.files) ? manifest.files : [];

      for (const relName of allowedFiles) {
        if (typeof relName !== 'string') continue;
        const candidate = path.resolve(this.kbDir, relName);
        if (!candidate.startsWith(this.kbDir + path.sep)) continue;
        if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue;
        const text = fs.readFileSync(candidate, 'utf8');
        this._parseMarkdown(path.basename(candidate), text);
      }
    }

    if (fs.existsSync(this.personalNotesPath) && fs.statSync(this.personalNotesPath).isFile()) {
      const text = fs.readFileSync(this.personalNotesPath, 'utf8');
      this._parseMarkdown('personal_notes.md', text);
    }
  }

  _parseMarkdown(filename, text) {
    let currentHeading = null;
    let buffer = [];

    const flush = () => {
      if (!currentHeading) return;
      const body = buffer.join('\n').trim();
      if (!body) return;
      const zoneMatch = body.match(/(?:^|\n)\s*(?:-\s*)?(?:\*\*Zone:\*\*|Zone:)\s*([^\n]+)/i);
      const tagsMatch = body.match(/(?:^|\n)\s*(?:-\s*)?(?:\*\*Tags:\*\*|Tags:)\s*([^\n]+)/i);
      const id = sha256(`${filename}::${currentHeading}`).slice(0, 12);
      this.sections.push({
        id,
        sourceFile: filename,
        heading: currentHeading,
        body,
        zone: zoneMatch ? zoneMatch[1].trim() : null,
        tags: tagsMatch ? tagsMatch[1].split(',').map((t) => t.trim()).filter(Boolean) : [],
        digest: sha256(body).slice(0, 16),
      });
    };

    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('## ')) {
        flush();
        currentHeading = line.replace(/^##\s+/, '').trim();
        buffer = [];
      } else if (line.startsWith('# ')) {
        continue;
      } else if (currentHeading) {
        buffer.push(line);
      }
    }
    flush();
  }

  listAll() {
    return this.sections.map((s) => ({ ...s }));
  }

  findByZone(zoneName) {
    if (!zoneName) return [];
    const target = String(zoneName).trim().toLowerCase();
    if (!target) return [];
    return this.sections.filter((sec) => {
      const z = (sec.zone || '').toLowerCase();
      const h = sec.heading.toLowerCase();
      return (z && (z.includes(target) || target.includes(z))) || h.includes(target);
    });
  }

  search(query, { maxSections = 4, zone = null } = {}) {
    const qTokens = tokenize(query);
    if (qTokens.size === 0 && !zone) {
      return this.sections.slice(0, maxSections);
    }

    const queryActs = extractActNumbers(query);
    const zoneLower = zone ? String(zone).trim().toLowerCase() : '';
    const scored = [];

    for (let idx = 0; idx < this.sections.length; idx++) {
      const sec = this.sections[idx];
      const headingLower = sec.heading.toLowerCase();
      const secActs = extractActNumbers(`${sec.heading} ${(sec.tags || []).join(' ')}`);
      let sharesAct = false;
      if (queryActs.size > 0 && secActs.size > 0) {
        sharesAct = [...queryActs].some((a) => secActs.has(a));
        if (!sharesAct) continue;
      }
      const secTokens = tokenize(`${sec.heading} ${sec.body} ${(sec.tags || []).join(' ')}`);

      let overlap = 0;
      let topicalHits = 0;
      for (const tok of qTokens) {
        if (tok === 'act' || tok === 'acts' || /^[1-6]$/.test(tok) || /^act[1-6]$/.test(tok)) continue;
        let hitThisToken = false;
        if (secTokens.has(tok)) {
          overlap += 1;
          hitThisToken = true;
        }
        if (headingLower.includes(tok)) {
          overlap += 2;
          hitThisToken = true;
        }
        if (hitThisToken) topicalHits += 1;
      }
      // Require substantive non-Act topical relevance before applying Act/Zone boosts,
      // and keep topicalScore separate so Act/Zone boosts never auto-answer unrelated questions!
      const actBoost = sharesAct && topicalHits >= 1 ? 2 : 0;

      let zoneBoost = 0;
      if (zoneLower) {
        const secZone = (sec.zone || '').toLowerCase();
        if ((secZone && (secZone.includes(zoneLower) || zoneLower.includes(secZone))) || headingLower.includes(zoneLower)) {
          zoneBoost = 3;
        }
      }

      const score = overlap + zoneBoost + actBoost;
      if (score > 0) scored.push({ score, topicalScore: overlap, topicalHits, idx, sec });
    }

    scored.sort((a, b) => b.score - a.score || b.topicalScore - a.topicalScore || a.idx - b.idx);
    return scored.slice(0, maxSections).map((item) => ({ ...item.sec, score: item.score, topicalScore: item.topicalScore, topicalHits: item.topicalHits }));
  }

  selectAutoAnswerHits(query, { zone = null, maxSections = 2 } = {}) {
    const effectiveQuery = String(query || '').trim();
    if (!effectiveQuery) return [];
    // Static personal KB notes must never hijack live economy/pricing, trade, or dynamic gear-shopping questions.
    if (/\b(?:how\s+much|price|cost|worth|value|divine\s+orb|exalted\s+orb|chaos\s+orb|mirror\s+of|trade|buy|sell|market|economy|poe\.ninja|best\s+(?:weapon|gear|item|ring|belt|boots|gloves|helmet|armour|armor|amulet|wand|bow|spear|staff|shield|focus|flask|support|gem|build))\b/i.test(effectiveQuery)) {
      return [];
    }
    const qTokens = tokenize(effectiveQuery);
    const nonActTokens = [...qTokens].filter((tok) => tok !== 'act' && tok !== 'acts' && !/^[1-6]$/.test(tok) && !/^act[1-6]$/.test(tok));
    if (nonActTokens.length < 2) return [];
    const queryActs = extractActNumbers(effectiveQuery);
    const zoneTokens = tokenize(zone || '');
    const limit = Math.max(maxSections, queryActs.size > 1 ? queryActs.size * 2 : 4);
    const hits = this.search(effectiveQuery, { maxSections: limit, zone });
    if (!hits.length) return [];

    const qualifies = (hit) => {
      if (!hit || hit.score < 6) return false;
      const topicalScore = hit.topicalScore ?? hit.score;
      const topicalHits = hit.topicalHits ?? 0;
      if (topicalScore < 3 || topicalHits < 2) return false;
      const coverage = topicalHits / nonActTokens.length;
      if (coverage < 0.45) return false;
      const secTokens = tokenize(`${hit.heading} ${hit.body} ${(hit.tags || []).join(' ')}`);
      const nonZoneMatched = nonActTokens.filter((tok) => !zoneTokens.has(tok) && secTokens.has(tok)).length;
      if (zoneTokens.size > 0 && nonZoneMatched < 1 && coverage < 0.8) return false;
      return true;
    };

    const qualified = hits.filter(qualifies);
    if (!qualified.length) return [];

    if (queryActs.size >= 2) {
      const pickedByAct = new Map();
      for (const hit of qualified) {
        const secActs = extractActNumbers(`${hit.heading} ${(hit.tags || []).join(' ')}`);
        for (const a of queryActs) {
          if (secActs.has(a) && !pickedByAct.has(a)) {
            pickedByAct.set(a, hit);
          }
        }
      }
      if (pickedByAct.size >= 2) {
        const orderedActs = [...queryActs].sort((a, b) => a - b);
        const unique = [];
        const seenIds = new Set();
        for (const a of orderedActs) {
          const sec = pickedByAct.get(a);
          if (sec && !seenIds.has(sec.id)) {
            seenIds.add(sec.id);
            unique.push(sec);
          }
        }
        return unique;
      }
    }
    return [qualified[0]];
  }

  formatAutoAnswerResponse(hits, effectiveQuery) {
    if (!Array.isArray(hits) || !hits.length) return null;
    const primary = hits[0];
    const firstBullet = primary.body.split('\n').find((l) => l.trim().startsWith('-')) || primary.body.slice(0, 140);
    const answer = hits.length === 1
      ? `**From Your PoE2 Knowledge Base — ${primary.heading}**\n\n${primary.body}`
      : hits.map((sec) => `**From Your PoE2 Knowledge Base — ${sec.heading}**\n\n${sec.body}`).join('\n\n---\n\n');
    return {
      provider: 'local-kb',
      model: 'Personal PoE2 KB',
      answeredFromKb: true,
      kbCitations: hits.map((sec) => sec.heading),
      transcript: effectiveQuery,
      answer,
      tldr: firstBullet.replace(/^-\s*/, '').replace(/\*\*/g, ''),
      sources: [],
    };
  }

  formatContext(query, opts = {}) {
    const hits = this.search(query, opts);
    if (!hits.length) return '';
    return hits.map((sec) => `[${sec.sourceFile} :: ${sec.heading}]\n${sec.body}`).join('\n\n');
  }

  publishEntry({ title, body, zone = '', tags = [] }) {
    const cleanTitle = String(title || '').trim().replace(/^#+\s*/, '');
    const cleanBody = String(body || '').trim();
    if (!cleanTitle || !cleanBody) {
      throw new Error('Title and body are required to save a Knowledge Base note.');
    }

    let existing = '';
    if (fs.existsSync(this.personalNotesPath)) {
      existing = fs.readFileSync(this.personalNotesPath, 'utf8').trimEnd();
    } else {
      existing = '# Personal PoE2 Knowledge Base Notes\n\nSaved AI answers and custom PoE2 notes appear here.';
    }

    const metaLines = [];
    if (zone && String(zone).trim()) metaLines.push(`- **Zone:** ${String(zone).trim()}`);
    const cleanTags = Array.isArray(tags)
      ? tags.map((t) => String(t).trim()).filter(Boolean)
      : String(tags || '').split(',').map((t) => t.trim()).filter(Boolean);
    if (cleanTags.length) metaLines.push(`- **Tags:** ${cleanTags.join(', ')}`);
    metaLines.push(`- **Saved:** ${new Date().toISOString().slice(0, 10)}`);

    const block = `\n\n## ${cleanTitle}\n${metaLines.join('\n')}\n\n${cleanBody}\n`;
    atomicWriteText(this.personalNotesPath, existing + block);
    this.reload();

    const created = this.sections.find((s) => s.sourceFile === 'personal_notes.md' && s.heading === cleanTitle);
    return created || {
      id: sha256(`personal_notes.md::${cleanTitle}`).slice(0, 12),
      sourceFile: 'personal_notes.md',
      heading: cleanTitle,
      body: cleanBody,
      zone: zone || null,
      tags: cleanTags,
    };
  }
}

module.exports = { KnowledgeBase, atomicWriteText, sha256, extractActNumbers };
