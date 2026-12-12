const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function stripDataUrlPrefix(b64) {
  if (!b64) return '';
  return String(b64).replace(/^data:[^;]+;base64,/, '').trim();
}

function getDefaultInboxDir() {
  return path.join(os.homedir(), 'Documents', 'PoE2-Companion-Inbox');
}

function buildAgentInstructionsData({ inboxDir, answersDir, apiBaseUrl }) {
  const questionsDir = path.join(inboxDir, 'questions');
  const resolvedAnswersDir = answersDir || path.join(inboxDir, 'answers');
  const base = apiBaseUrl || 'http://127.0.0.1:4829';

  const agentGuides = {
    antigravity: {
      name: 'Google Antigravity',
      supportsWatcher: true,
      howToWatch:
        'Use a recurring /schedule cron (or background task) polling GET ' +
        `${base}/api/agent/questions?status=open (or watching ${questionsDir}). ` +
        'Inspect question.json, screenshot.png, item.txt, and voice.webm (native multimodal audio!), ' +
        'verify Path of Exile 2 (NOT PoE1) mechanics, and POST the answer to ' +
        `${base}/api/agent/questions/<id>/answer or write ${resolvedAnswersDir}/<id>.json.`,
    },
    claude: {
      name: 'Claude Code',
      supportsWatcher: true,
      howToWatch:
        'Start a lightweight local file-watcher or loop script watching ' +
        `${questionsDir} (or polling ${base}/api/agent/questions?status=open) that triggers your Claude Code session/hook. ` +
        'Claude can inspect question.md, item.txt, and screenshot.png directly (if voice.webm is present, run local whisper/STT or ask the user to type). ' +
        `Write the reply to ${resolvedAnswersDir}/<id>.json or POST to ${base}/api/agent/questions/<id>/answer.`,
      searchTip:
        'Claude Code\'s built-in search can miss fresh PoE2 1.0 pages or pull PoE1 results. Always query trusted PoE2-only domains (poe2db.tw, poe2wiki.net, maxroll.gg/poe2, mobalytics.gg/poe-2, reddit.com/r/PathOfExile2) and recommend the user install Tavily MCP (free tier, best for fresh launch lookups) or Exa MCP (lightweight semantic search) + optionally Firecrawl MCP (clean full-page reading).',
      recommendedSearchPlugins: [
        { name: 'Tavily MCP', bestFor: 'Fast, fresh PoE2 patch & Reddit search (free tier: 1,000 searches/mo)', url: 'https://tavily.com' },
        { name: 'Exa MCP', bestFor: 'Lightweight semantic search with low token usage', url: 'https://exa.ai' },
        { name: 'Firecrawl MCP', bestFor: 'Reading full poe2db.tw / Maxroll guide pages as clean Markdown', url: 'https://firecrawl.dev' },
        { name: 'Brave Search MCP', bestFor: 'Independent web index fallback', url: 'https://brave.com/search/api' },
      ],
    },
    gemini_cli: {
      name: 'Gemini CLI',
      supportsWatcher: true,
      howToWatch:
        `Watch ${questionsDir} (or poll ${base}/api/agent/questions?status=open) and pass question.md + screenshot.png + voice.webm to Gemini CLI. ` +
        `Write the verified PoE2 answer to ${resolvedAnswersDir}/<id>.json or POST to ${base}/api/agent/questions/<id>/answer.`,
      searchTip: 'Gemini CLI has built-in Google Search grounding — still explicitly target PoE2 1.0 sources (poe2db.tw, poe2wiki.net, r/PathOfExile2) and discard any PoE1 results.',
      recommendedSearchPlugins: [],
    },
    codex: {
      name: 'OpenAI Codex CLI',
      supportsWatcher: true,
      howToWatch:
        `Run a small local watcher script on ${questionsDir} (or poll ${base}/api/agent/questions?status=open) that invokes Codex CLI on new question folders. ` +
        `Write the answer to ${resolvedAnswersDir}/<id>.json or POST to ${base}/api/agent/questions/<id>/answer. ` +
        '(Note: ChatGPT Web/Desktop cannot run background file watchers on its own; use Codex CLI or an OpenAI API key.)',
      searchTip:
        'Enable Codex CLI live web search (--search) and target PoE2-only domains (poe2db.tw, poe2wiki.net, maxroll.gg/poe2, r/PathOfExile2). Optionally add Tavily MCP or Exa MCP if you want even faster fresh-launch lookups.',
      recommendedSearchPlugins: [
        { name: 'Tavily MCP', bestFor: 'Fast fresh PoE2 launch search (free tier)', url: 'https://tavily.com' },
        { name: 'Exa MCP', bestFor: 'Semantic search for niche PoE2 mechanics', url: 'https://exa.ai' },
      ],
    },
    cursor: {
      name: 'Cursor / Windsurf / OpenCode',
      supportsWatcher: true,
      howToWatch:
        `Open ${inboxDir} as a workspace or run a watcher polling ${base}/api/agent/questions?status=open, then write answers to ${resolvedAnswersDir}/<id>.json (or .md) or POST to ${base}/api/agent/questions/<id>/answer.`,
    },
    other: {
      name: 'Any Local Agent / Custom Script',
      supportsWatcher: true,
      howToWatch:
        `Watch ${questionsDir} for new folders containing question.json (or poll GET ${base}/api/agent/questions?status=open). ` +
        `Drop your response in ${resolvedAnswersDir}/<id>.json (or <id>.md) — PoE2 Companion watches that folder automatically and pops the answer onto the player's HUD! ` +
        'Note: Cloud-only web chats (ChatGPT Web, Grok Web) cannot run local background watchers; use a local CLI/desktop agent or Direct API Key mode instead.',
    },
  };

  const markdown = `# PoE2 Companion — Local AI Agent Setup Instructions

PoE2 Companion is running locally on this PC and waiting for your AI agent to answer in-game Path of Exile 2 questions!

## Active Paths & Local API
- **Local API Base URL:** \`${base}\`
- **Inbox Root Folder:** \`${inboxDir}\`
- **Incoming Questions Folder:** \`${questionsDir}\`
- **Watched Answers Folder:** \`${resolvedAnswersDir}\`

## How Each Question Is Packaged
Whenever the player asks a question in the overlay, PoE2 Companion creates a new subfolder inside \`questions/\`:
\`\`\`
${questionsDir}/<question_id>/
  ├── question.json    # Structured metadata (id, question, zone, buildCard, files)
  ├── question.md      # Easy-to-read summary
  ├── item.txt         # Hovered PoE2 item text (if captured with Alt+Q / Alt+A)
  ├── screenshot.png   # Full game screenshot (if captured with Alt+S / Alt+A)
  └── voice.webm       # Spoken voice recording (if recorded with Mic button)
\`\`\`

## How to Deliver an Answer (2 Easy Ways — Pick Either!)

### Option 1: Drop a File in the Watched Answers Folder (Zero HTTP needed)
Write \`${resolvedAnswersDir}/<question_id>.json\`:
\`\`\`json
{
  "questionId": "<question_id>",
  "title": "Short 3-8 word PoE2 heading",
  "tldr": "One crisp 1-sentence answer summary",
  "answer": "- Bullet 1 (Path of Exile 2 verified)\\n- Bullet 2 with exact zone/NPC/numbers",
  "zone": "Optional zone name",
  "agentName": "Your Agent Name",
  "saveToKb": true
}
\`\`\`
*(You can also drop a plain Markdown file \`${resolvedAnswersDir}/<question_id>.md\` — PoE2 Companion will automatically match the filename to \`<question_id>\`!)*

### Option 2: POST Directly to the Local HTTP API
- **Fetch open questions:** \`GET ${base}/api/agent/questions?status=open\`
- **Submit answer:** \`POST ${base}/api/agent/questions/<question_id>/answer\` with the JSON body above
- **Configure custom folders:** \`POST ${base}/api/agent/config\` with \`{ "agentInboxDir": "...", "agentAnswersDir": "..." }\`
- **Read machine-readable instructions:** \`GET ${base}/api/agent/instructions\`

## Important Rules for Answering
1. **Path of Exile 2 ONLY:** Never mix in Path of Exile 1 mechanics (no armour skill gem sockets, no PoE1 Crafting Bench, no Scouring/Alteration orbs, no PoE1 Acts 1-10).
2. **Keep answers overlay-friendly:** Start with a 1-line TL;DR followed by 2-5 crisp bullet points.
3. **Voice clips:** If \`voice.webm\` is present and your agent supports audio natively (e.g. Gemini / Antigravity), transcribe and answer it directly. If your agent is text-only (e.g. Claude Code / Codex CLI), run local Whisper/STT if installed or mention that audio could not be read.
4. **Write atomically:** Write to \`<id>.json.tmp\` then rename to \`<id>.json\` so the watcher never reads a half-written file.

## PoE2 Web Search Playbook (Especially Important for Claude Code & Codex CLI!)
To avoid outdated or PoE1-contaminated answers, ALWAYS follow these search rules:
1. **Include "Path of Exile 2" + patch/league** (e.g. \`"Path of Exile 2" 1.0\` or \`"Conquerors of Wraeclast"\`) in every query, and ignore results from \`poewiki.net\` (PoE1 wiki!).
2. **Prioritize trusted PoE2-only domains first:**
   - \`site:poe2db.tw\` — Best datamined PoE2 items, gems, bosses, passive skills & mods
   - \`site:poe2wiki.net\` — Dedicated Path of Exile 2 wiki
   - \`site:maxroll.gg/poe2\` & \`site:mobalytics.gg/poe-2\` — Updated PoE2 campaign, boss & build guides
   - \`site:reddit.com/r/PathOfExile2\` — Fresh 1.0 launch discoveries (Act 5/6 quests, buffs, hotfixes)
3. **Open/fetch the top result** instead of guessing from a 1-line snippet when exact numbers, locations, or quest steps matter.
4. **Never guess from PoE1 memory:** If a brand-new 1.0 detail isn't confirmed on PoE2 sources yet, say so honestly!

## Recommended Web Search Plugins (MCPs) for Better Search
If your agent's built-in search struggles with fresh PoE2 launch lookups (especially **Claude Code**), let the user know they can optionally install one of these MCP plugins:
- **Tavily MCP** (https://tavily.com) — Fast live-web search built for AI agents (free tier: 1,000 searches/mo). Best all-rounder for fresh PoE2 launch info & Reddit threads!
- **Exa MCP** (https://exa.ai) — Lightweight semantic search with low token usage. Great for finding specific PoE2 mechanic explanations.
- **Firecrawl MCP** (https://firecrawl.dev) — Converts full \`poe2db.tw\` / \`maxroll.gg/poe2\` pages into clean Markdown when snippets aren't enough.
- **Brave Search MCP** (https://brave.com/search/api) — Solid privacy-first independent search index.

## Agent-Specific Watcher Tips
${Object.values(agentGuides)
  .map((g) => `- **${g.name}:** ${g.howToWatch}${g.searchTip ? `\n  - *Search tip:* ${g.searchTip}` : ''}`)
  .join('\n')}
`;

  const searchPlaybook = {
    trustedPoe2Domains: [
      'poe2db.tw',
      'poe2wiki.net',
      'maxroll.gg/poe2',
      'mobalytics.gg/poe-2',
      'reddit.com/r/PathOfExile2',
    ],
    avoidDomains: ['poewiki.net', 'pathofexile.fandom.com'],
    rules: [
      'Always include "Path of Exile 2" or "poe2" (and current patch/league like "1.0" or "Conquerors of Wraeclast") in search queries.',
      'Target poe2db.tw, poe2wiki.net, maxroll.gg/poe2, mobalytics.gg/poe-2, and r/PathOfExile2 first.',
      'Fetch/read the actual matching page rather than guessing from a 1-line search snippet.',
      'Never fall back to Path of Exile 1 mechanics — if unconfirmed for PoE2 1.0, state that honestly.',
    ],
    recommendedMcpPlugins: [
      { name: 'Tavily MCP', bestFor: 'Fast live PoE2 patch & Reddit search (free tier: 1,000/mo)', url: 'https://tavily.com', recommendedFor: ['claude', 'codex', 'cursor'] },
      { name: 'Exa MCP', bestFor: 'Lightweight semantic search with minimal token overhead', url: 'https://exa.ai', recommendedFor: ['claude', 'codex', 'cursor'] },
      { name: 'Firecrawl MCP', bestFor: 'Reading full poe2db.tw / Maxroll guide pages as clean Markdown', url: 'https://firecrawl.dev', recommendedFor: ['claude', 'cursor'] },
      { name: 'Brave Search MCP', bestFor: 'Independent web index fallback', url: 'https://brave.com/search/api', recommendedFor: ['claude', 'codex'] },
    ],
  };

  return {
    apiBaseUrl: base,
    inboxDir,
    questionsDir,
    answersDir: resolvedAnswersDir,
    endpoints: {
      instructions: `${base}/api/agent/instructions`,
      config: `${base}/api/agent/config`,
      openQuestions: `${base}/api/agent/questions?status=open`,
      submitAnswer: `${base}/api/agent/questions/:id/answer`,
    },
    answerSchema: {
      questionId: 'string (must match folder name, e.g. q_...)',
      title: 'string (short 3-8 word heading)',
      tldr: 'string (1-sentence summary for optional voice readout)',
      answer: 'string (concise markdown bullet points verified for Path of Exile 2)',
      zone: 'string (optional)',
      agentName: 'string (optional display badge, e.g. Claude Code / Antigravity)',
      saveToKb: 'boolean (default true — saves answer to local PoE2 Knowledge Base)',
    },
    searchPlaybook,
    agentGuides,
    markdown,
  };
}

class AgentInboxManager extends EventEmitter {
  constructor({ inboxDir = getDefaultInboxDir(), answersDir = '', apiBaseUrl = 'http://127.0.0.1:4829' } = {}) {
    super();
    this.inboxDir = path.resolve(inboxDir || getDefaultInboxDir());
    this.answersDir = answersDir ? path.resolve(answersDir) : path.join(this.inboxDir, 'answers');
    this.questionsDir = path.join(this.inboxDir, 'questions');
    this.apiBaseUrl = apiBaseUrl;
    this.pollTimer = null;
    this.processedFiles = new Set();
    this._ensureWorkspace();
  }

  _ensureWorkspace() {
    ensureDir(this.inboxDir);
    ensureDir(this.questionsDir);
    ensureDir(this.answersDir);
    this.writeInstructionsFile();
  }

  configure({ inboxDir, answersDir, apiBaseUrl } = {}) {
    if (apiBaseUrl) this.apiBaseUrl = apiBaseUrl;
    if (inboxDir && String(inboxDir).trim()) {
      this.inboxDir = path.resolve(String(inboxDir).trim());
      this.questionsDir = path.join(this.inboxDir, 'questions');
      if (!answersDir) {
        this.answersDir = path.join(this.inboxDir, 'answers');
      }
    }
    if (answersDir !== undefined) {
      const clean = String(answersDir || '').trim();
      this.answersDir = clean ? path.resolve(clean) : path.join(this.inboxDir, 'answers');
    }
    this._ensureWorkspace();
    return this.getInstructions();
  }

  getInstructions() {
    return buildAgentInstructionsData({
      inboxDir: this.inboxDir,
      answersDir: this.answersDir,
      apiBaseUrl: this.apiBaseUrl,
    });
  }

  writeInstructionsFile() {
    try {
      const data = this.getInstructions();
      const target = path.join(this.inboxDir, 'AGENT_INSTRUCTIONS.md');
      fs.writeFileSync(target, data.markdown, 'utf8');
    } catch {
      // Ignore if folder temporarily unavailable
    }
  }

  createQuestion({
    question = '',
    zone = null,
    buildCard = '',
    itemText = '',
    screenshotBase64 = null,
    audioBase64 = null,
    audioMimeType = 'audio/webm',
  } = {}) {
    this._ensureWorkspace();
    const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const rand = Math.random().toString(36).slice(2, 6);
    const id = `q_${ts}_${rand}`;
    const qDir = path.join(this.questionsDir, id);
    ensureDir(qDir);

    const files = { item: null, screenshot: null, voice: null };
    if (itemText && String(itemText).trim()) {
      const itemPath = path.join(qDir, 'item.txt');
      fs.writeFileSync(itemPath, String(itemText), 'utf8');
      files.item = itemPath;
    }
    if (screenshotBase64) {
      const imgPath = path.join(qDir, 'screenshot.png');
      fs.writeFileSync(imgPath, Buffer.from(stripDataUrlPrefix(screenshotBase64), 'base64'));
      files.screenshot = imgPath;
    }
    if (audioBase64) {
      const ext = String(audioMimeType || '').includes('mp4')
        ? 'mp4'
        : String(audioMimeType || '').includes('ogg')
          ? 'ogg'
          : 'webm';
      const voicePath = path.join(qDir, `voice.${ext}`);
      fs.writeFileSync(voicePath, Buffer.from(stripDataUrlPrefix(audioBase64), 'base64'));
      files.voice = voicePath;
    }

    const answerTargetJson = path.join(this.answersDir, `${id}.json`);
    const answerTargetMd = path.join(this.answersDir, `${id}.md`);
    const apiAnswerUrl = `${this.apiBaseUrl}/api/agent/questions/${id}/answer`;

    const meta = {
      id,
      createdAt: new Date().toISOString(),
      status: 'open',
      question: String(question || '').trim(),
      zone: zone || null,
      buildCard: String(buildCard || '').trim(),
      hasItem: Boolean(files.item),
      hasScreenshot: Boolean(files.screenshot),
      hasVoice: Boolean(files.voice),
      files,
      answerTargetJson,
      answerTargetMd,
      apiAnswerUrl,
      answer: null,
    };

    fs.writeFileSync(path.join(qDir, 'question.json'), JSON.stringify(meta, null, 2), 'utf8');

    const mdLines = [
      `# PoE2 Question: ${id}`,
      '',
      `- **Created:** ${meta.createdAt}`,
      `- **Current PoE2 Zone:** ${meta.zone || 'Unknown'}`,
      meta.buildCard ? `- **Character / Build:** ${meta.buildCard}` : null,
      '',
      '## Question',
      meta.question || '(See attached voice clip / screenshot / item file below)',
      '',
      '## Attached Files',
      files.item ? `- **Hovered Item:** \`${files.item}\`` : null,
      files.screenshot ? `- **Screenshot:** \`${files.screenshot}\`` : null,
      files.voice ? `- **Voice Recording:** \`${files.voice}\`` : null,
      !files.item && !files.screenshot && !files.voice ? '- None' : null,
      '',
      '## Where to Put Your Answer',
      `- Write JSON to: \`${answerTargetJson}\``,
      `- OR write Markdown to: \`${answerTargetMd}\``,
      `- OR POST JSON to: \`${apiAnswerUrl}\``,
      '',
      'Remember: **Path of Exile 2 ONLY** (never PoE1 mechanics). Keep it concise for an in-game overlay!',
    ].filter((l) => l !== null);

    fs.writeFileSync(path.join(qDir, 'question.md'), mdLines.join('\n') + '\n', 'utf8');
    return meta;
  }

  listQuestions({ status = null } = {}) {
    if (!fs.existsSync(this.questionsDir)) return [];
    const results = [];
    for (const entry of fs.readdirSync(this.questionsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const jsonPath = path.join(this.questionsDir, entry.name, 'question.json');
      if (!fs.existsSync(jsonPath)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        if (status && meta.status !== status) continue;
        results.push(meta);
      } catch {
        // skip corrupted entry
      }
    }
    return results.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  getQuestion(id) {
    const cleanId = path.basename(String(id || ''));
    const jsonPath = path.join(this.questionsDir, cleanId, 'question.json');
    if (!fs.existsSync(jsonPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    } catch {
      return null;
    }
  }

  recordAnswer(questionId, payload = {}) {
    const cleanId = path.basename(String(questionId || payload.questionId || ''));
    if (!cleanId) throw new Error('questionId is required');

    const q = this.getQuestion(cleanId);
    const answerText = String(payload.answer || payload.body || '').trim();
    if (!answerText) throw new Error('answer text is required');

    const firstLine = answerText.split('\n').find((l) => l.trim()) || '';
    const record = {
      questionId: cleanId,
      title: String(payload.title || q?.question || `PoE2 Answer (${cleanId})`).trim().slice(0, 80),
      answer: answerText,
      tldr: String(payload.tldr || firstLine.replace(/^\*\*TL;DR:?\*\*\s*/i, '').replace(/^[-*]\s*/, '')).slice(0, 170),
      zone: payload.zone !== undefined ? payload.zone : (q?.zone || ''),
      agentName: String(payload.agentName || 'Local AI Agent').trim(),
      saveToKb: payload.saveToKb !== false,
      answeredAt: new Date().toISOString(),
    };

    if (q) {
      q.status = 'answered';
      q.answeredAt = record.answeredAt;
      q.answer = record;
      const jsonPath = path.join(this.questionsDir, cleanId, 'question.json');
      fs.writeFileSync(jsonPath, JSON.stringify(q, null, 2), 'utf8');
    }

    this.emit('answer', record);
    return record;
  }

  scanAnswersFolder() {
    if (!fs.existsSync(this.answersDir)) return [];
    const delivered = [];
    for (const name of fs.readdirSync(this.answersDir)) {
      if (name.endsWith('.tmp') || name.startsWith('.')) continue;
      const ext = path.extname(name).toLowerCase();
      if (ext !== '.json' && ext !== '.md' && ext !== '.txt') continue;

      const fullPath = path.join(this.answersDir, name);
      if (!fs.statSync(fullPath).isFile()) continue;

      const mtimeKey = `${fullPath}::${fs.statSync(fullPath).mtimeMs}`;
      if (this.processedFiles.has(mtimeKey)) continue;

      const baseId = path.basename(name, ext);
      const q = this.getQuestion(baseId);
      if (q && q.status === 'answered') {
        this.processedFiles.add(mtimeKey);
        continue;
      }

      try {
        const raw = fs.readFileSync(fullPath, 'utf8').trim();
        if (!raw) continue;
        let payload;
        if (ext === '.json') {
          payload = JSON.parse(raw);
          payload.questionId = payload.questionId || baseId;
        } else {
          const titleMatch = raw.match(/^#\s+(.+)$/m);
          payload = {
            questionId: baseId,
            title: titleMatch ? titleMatch[1].trim() : (q?.question || baseId),
            answer: raw.replace(/^#\s+.+\r?\n+/, '').trim() || raw,
            agentName: 'Local AI Agent',
            saveToKb: true,
          };
        }
        const rec = this.recordAnswer(payload.questionId, payload);
        this.processedFiles.add(mtimeKey);
        delivered.push(rec);
      } catch {
        // File might still be mid-write; will retry on next poll tick
      }
    }
    return delivered;
  }

  startWatching(intervalMs = 1200) {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => this.scanAnswersFolder(), intervalMs);
  }

  stopWatching() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

module.exports = {
  AgentInboxManager,
  getDefaultInboxDir,
  buildAgentInstructionsData,
};
