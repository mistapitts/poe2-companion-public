const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { AGENT_FEATURES, AGENT_FEATURE_KEYS, getDefaultInboxDir, unsupportedFolderReason, folderProblem, inboxDirs, folderKey } = require('./inbox-folders');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function safeEnsureDir(dir) {
  try {
    ensureDir(dir);
    return true;
  } catch {
    return false;
  }
}

const VALID_QUESTION_ID_RE = /^q_\d{14}_[a-z0-9]{4,8}$/i;

function stripDataUrlPrefix(b64) {
  if (!b64) return '';
  return String(b64).replace(/^data:[^;]+;base64,/, '').trim();
}

function normalizeFeatureKey(feature) {
  const k = String(feature || '').trim();
  return AGENT_FEATURE_KEYS.includes(k) ? k : 'askAi';
}

function normalizeFeatureInboxes(raw) {
  const out = {};
  for (const k of AGENT_FEATURE_KEYS) {
    const val = raw && typeof raw === 'object' ? String(raw[k] || '').trim() : '';
    out[k] = val ? path.resolve(val) : '';
  }
  return out;
}

/** The folder of this feature's own agent, or '' if the main agent answers it. Naming the main inbox again is no own agent. */
function ownFolder(key, { singleInbox, featureInboxes, inboxDir }) {
  const root = singleInbox ? '' : featureInboxes[key];
  return root && folderKey(root) !== folderKey(inboxDir) ? root : '';
}

const MAX_SCREENSHOTS = 4;
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

/** Decodes the attached pictures. Throws before anything is written if one of them is too large. */
function decodeScreenshots(rawShots) {
  const pictures = [];
  for (const rawShot of rawShots.slice(0, MAX_SCREENSHOTS)) {
    const type = rawShot.match(/^data:image\/(png|jpeg|jpg|webp);base64,/i)?.[1].toLowerCase() || 'png';
    const bytes = Buffer.from(stripDataUrlPrefix(rawShot), 'base64');
    if (bytes.length > MAX_SCREENSHOT_BYTES) {
      throw Object.assign(new Error('Each attached screenshot must be 5 MB or smaller.'), { statusCode: 400 });
    }
    if (bytes.length) pictures.push({ ext: type === 'jpeg' ? 'jpg' : type, bytes });
  }
  return pictures;
}

function inboxUnavailableError(featureKey, reason) {
  return Object.assign(
    new Error(`Your ${AGENT_FEATURES[featureKey].label} question was not sent. ${reason} You can choose another folder in AI Setup.`),
    { code: 'INBOX_UNAVAILABLE', statusCode: 503 }
  );
}

function buildAgentInstructionsData({
  inboxDir,
  answersDir,
  apiBaseUrl,
  singleInbox = true,
  featureInboxes = {},
  pausedFeatures = {},
  focusFeature = null,
}) {
  const questionsDir = path.join(inboxDir, 'questions');
  const resolvedAnswersDir = answersDir || path.join(inboxDir, 'answers');
  const base = apiBaseUrl || 'http://127.0.0.1:4829';
  const normalizedFeatures = normalizeFeatureInboxes(featureInboxes);
  const featureRoutes = {};
  // Whoever watches a folder sees every question in it, so features that share a folder share one agent.
  const agentOf = {};
  for (const key of AGENT_FEATURE_KEYS) {
    const pausedReason = !singleInbox && pausedFeatures[key] ? pausedFeatures[key] : '';
    if (pausedReason) {
      agentOf[key] = `paused ${key}`;
      featureRoutes[key] = { ...AGENT_FEATURES[key], usesCustomFolder: true, paused: true, pausedReason, inboxDir: '', questionsDir: '', answersDir: '', openQuestionsUrl: '' };
      continue;
    }
    const customRoot = ownFolder(key, { singleInbox, featureInboxes: normalizedFeatures, inboxDir });
    const fRoot = customRoot || inboxDir;
    agentOf[key] = folderKey(fRoot);
    const fQuestions = path.join(fRoot, 'questions');
    const fAnswers = customRoot ? path.join(fRoot, 'answers') : resolvedAnswersDir;
    featureRoutes[key] = {
      ...AGENT_FEATURES[key],
      usesCustomFolder: Boolean(customRoot),
      inboxDir: fRoot,
      questionsDir: fQuestions,
      answersDir: fAnswers,
      openQuestionsUrl: `${base}/api/agent/questions?status=open&feature=${key}`,
    };
  }
  const activeRoute = featureRoutes[focusFeature] || null;
  const thisAgent = activeRoute ? agentOf[focusFeature] : folderKey(inboxDir);
  const features = AGENT_FEATURE_KEYS.filter((key) => agentOf[key] === thisAgent);
  const otherFeatures = AGENT_FEATURE_KEYS.filter((key) => !features.includes(key));
  const labels = features.map((key) => AGENT_FEATURES[key].label).join(', ');
  const allOpenUrl = `${base}/api/agent/questions?status=open`;
  const displayInboxDir = activeRoute ? activeRoute.inboxDir : inboxDir;
  const displayQuestionsDir = activeRoute ? activeRoute.questionsDir : questionsDir;
  const displayAnswersDir = activeRoute ? activeRoute.answersDir : resolvedAnswersDir;
  const displayOpenUrl = features.length === AGENT_FEATURE_KEYS.length ? allOpenUrl : `${allOpenUrl}&feature=${features.join(',') || 'none'}`;

  const agentGuides = {
    antigravity: {
      name: 'Google Antigravity',
      supportsWatcher: true,
      howToWatch:
        'Use a recurring /schedule cron (or background task) polling GET ' +
        `${displayOpenUrl} (or watching ${displayQuestionsDir}). ` +
        'Inspect question.json, screenshot.png, item.txt, and voice.webm (native multimodal audio!), ' +
        'verify Path of Exile 2 (NOT PoE1) mechanics, and POST the answer to ' +
        `${base}/api/agent/questions/<id>/answer or write ${displayAnswersDir}/<id>.json.`,
    },
    claude: {
      name: 'Claude Code',
      supportsWatcher: true,
      howToWatch:
        'Start a lightweight local file-watcher or loop script watching ' +
        `${displayQuestionsDir} (or polling ${displayOpenUrl}) that triggers your Claude Code session/hook. ` +
        'Claude can inspect question.md, item.txt, and screenshot.png directly (if voice.webm is present, run local whisper/STT or ask the user to type). ' +
        `Write the reply to ${displayAnswersDir}/<id>.json or POST to ${base}/api/agent/questions/<id>/answer.`,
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
        `Watch ${displayQuestionsDir} (or poll ${displayOpenUrl}) and pass question.md + screenshot.png + voice.webm to Gemini CLI. ` +
        `Write the verified PoE2 answer to ${displayAnswersDir}/<id>.json or POST to ${base}/api/agent/questions/<id>/answer.`,
      searchTip: 'Gemini CLI has built-in Google Search grounding — still explicitly target PoE2 1.0 sources (poe2db.tw, poe2wiki.net, r/PathOfExile2) and discard any PoE1 results.',
      recommendedSearchPlugins: [],
    },
    codex: {
      name: 'OpenAI Codex CLI',
      supportsWatcher: true,
      howToWatch:
        `Run a small local watcher script on ${displayQuestionsDir} (or poll ${displayOpenUrl}) that invokes Codex CLI on new question folders. ` +
        `Write the answer to ${displayAnswersDir}/<id>.json or POST to ${base}/api/agent/questions/<id>/answer. ` +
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
        `Open ${displayInboxDir} as a workspace or run a watcher polling ${displayOpenUrl}, then write answers to ${displayAnswersDir}/<id>.json (or .md) or POST to ${base}/api/agent/questions/<id>/answer.`,
    },
    other: {
      name: 'Any Local Agent / Custom Script',
      supportsWatcher: true,
      howToWatch:
        `Watch ${displayQuestionsDir} for new folders containing question.json (or poll GET ${displayOpenUrl}). ` +
        `Drop your response in ${displayAnswersDir}/<id>.json (or <id>.md) — PoE2 Companion watches that folder automatically and pops the answer onto the player's HUD! ` +
        'Note: Cloud-only web chats (ChatGPT Web, Grok Web) cannot run local background watchers; use a local CLI/desktop agent or Direct API Key mode instead.',
    },
  };

  const featureRoutingMd = singleInbox
    ? `- **Routing Mode:** Single shared inbox for all features (\`${displayInboxDir}\`). You can still filter via \`?feature=askAi|goalTriage|upgradeShopper|buildCoach\` on the HTTP API.`
    : [
        `- **Routing Mode:** Per-Feature Agent Inboxes. You answer: **${labels || 'nothing, every feature has its own agent'}**.${otherFeatures.length ? ' Leave the other features to their own agents:' : ''}`,
        ...otherFeatures.map((k) => {
          const r = featureRoutes[k];
          if (r.paused) return `  - **${r.label} (\`${k}\`):** Paused, no questions are written. ${r.pausedReason}`;
          return `  - **${r.label} (\`${k}\`):** Questions \`${r.questionsDir}\` → Answers \`${r.answersDir}\` · Poll \`${r.openQuestionsUrl}\``;
        }),
      ].join('\n');

  const markdown = `# PoE2 Companion — Local AI Agent Setup Instructions${activeRoute ? ` (${labels})` : ''}

PoE2 Companion is running locally on this PC and waiting for your AI agent to answer in-game Path of Exile 2 questions!

## Active Paths & Local API
- **Local API Base URL:** \`${base}\`
- **Inbox Root Folder:** \`${displayInboxDir}\`
- **Incoming Questions Folder:** \`${displayQuestionsDir}\`
- **Watched Answers Folder:** \`${displayAnswersDir}\`
- **Open Questions Endpoint:** \`${displayOpenUrl}\`
${featureRoutingMd}

## How Each Question Is Packaged
Whenever the player asks a question in the overlay, PoE2 Companion creates a new subfolder inside \`questions/\`:
\`\`\`
${displayQuestionsDir}/<question_id>/
  ├── question.json    # Structured metadata (id, feature, question, zone, buildCard, league, files)
  ├── question.md      # Easy-to-read summary
  ├── item.txt         # Hovered PoE2 item text (if captured with Alt+Q / Alt+A)
  ├── screenshot.png   # Full game screenshot (if captured with Alt+S / Alt+A)
  └── voice.webm       # Spoken voice recording (if recorded with Mic button)
\`\`\`

## How to Deliver an Answer (2 Easy Ways — Pick Either!)

### Option 1: Drop a File in the Watched Answers Folder (Zero HTTP needed)
Write \`${displayAnswersDir}/<question_id>.json\`:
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
*(You can also drop a plain Markdown file \`${displayAnswersDir}/<question_id>.md\` — PoE2 Companion will automatically match the filename to \`<question_id>\`!)*

### Option 2: POST Directly to the Local HTTP API
- **Fetch open questions:** \`GET ${displayOpenUrl}\`
- **Submit answer:** \`POST ${base}/api/agent/questions/<question_id>/answer\` with the JSON body above
- **Configure custom folders:** \`POST ${base}/api/agent/config\` with \`{ "agentInboxDir": "...", "agentAnswersDir": "...", "agentSingleInbox": true, "agentFeatureInboxes": { ... } }\`
- **Read machine-readable instructions:** \`GET ${base}/api/agent/instructions${activeRoute?.usesCustomFolder ? `?feature=${focusFeature}` : ''}\`

## Live Build Coach & Path of Building 2 Tool APIs (No Plugin Needed!)
When answering a \`buildCoach\` question (or any gear/passive/support question), **DO NOT guess DPS, EHP, or resistance numbers** — PoE2 Companion exposes its live local headless **Path of Building 2** calculation engine and **PoE 2 Trade** client right on \`${base}\` so any local subscription agent (Claude Code, Codex CLI, Gemini CLI, Antigravity, Cursor) can run exact calculations before replying!

- **Live Character Snapshot & Memory:** \`GET ${base}/api/agent/character\` (optional \`?name=<CharacterName>\`)
  - Returns the player's latest imported PoB2 stats, equipped gear, skill groups, saved memory notes, and PoB2 engine status.
- **Run What-If PoB2 Calculation:** \`POST ${base}/api/agent/pob/whatif\`
  \`\`\`json
  {
    "selectedSkillGroups": ["Lightning Spear"],
    "addNodeNames": ["Heart of Thunder"],
    "removeNodeNames": [],
    "anointNotable": "",
    "addSupportName": "Primal Armament",
    "removeSupportName": "",
    "gemChanges": [{ "action": "swap", "skillGroupName": "Lightning Spear", "gemName": "New Support", "replaceGemName": "Old Support" }],
    "slot": "",
    "itemText": "",
    "configOverrides": {},
    "exportCode": false
  }
  \`\`\`
- **Simulate a Single Gear Upgrade:** \`POST ${base}/api/agent/pob/simulate-item\`
  \`{ "slot": "Weapon 1", "itemText": "<PoE 2 item text>", "selectedSkillGroups": ["Lightning Spear"] }\`
- **Simulate a Multi-Slot Upgrade Bundle:** \`POST ${base}/api/agent/pob/simulate-bundle\`
  \`{ "items": [{ "slot": "Boots", "itemText": "..." }, { "slot": "Ring 1", "itemText": "..." }], "selectedSkillGroups": ["Lightning Spear"] }\`
- **Query PoB2 Full Game Database:** \`POST ${base}/api/agent/pob/query\`
  \`{ "queryType": "skills|gems|nodes|uniques|stats", "query": "Lightning", "limit": 15 }\`
- **Run Full PoB2 Lab Report (top supports + next passives + diagnostics):** \`POST ${base}/api/agent/pob/lab\`
- **Live PoE 2 Trade Price Search:** \`POST ${base}/api/agent/trade/search\`
  \`{ "itemText": "<PoE 2 item text>", "league": "<league from question.json>" }\`

### Build Coach Coaching Checklist
1. **Verify math in PoB2 first** using the endpoints above before recommending gem swaps, passives, anoints, or gear upgrades.
2. **Recognize the player's real damage skills independently** from their full skill list (don't assume the Shopper checkbox selection is right; tell them if it looks wrong).
3. **Catch PoB-warrior traps:** check charge/infusion sustain, Ambrosia/Concoct, Hit and Run/Volt/Close Combat, Elemental Focus disabling ailments, Rakiata's Flow vs Penetration/Curses, 0% Penetration floor, Chaos 2x damage to ES, Stun/Ailment threshold on ES, Ranged Accuracy drop-off, and Mana sustain.
4. **Audit Upgrade Shopper recommendations:** Build Coach questions include the player's current Upgrade Shopper plan — verify or call out anything questionable with real PoB2 math.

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
    inboxDir: displayInboxDir,
    questionsDir: displayQuestionsDir,
    answersDir: displayAnswersDir,
    singleInbox: Boolean(singleInbox),
    features,
    featureRoutes,
    endpoints: {
      instructions: `${base}/api/agent/instructions`,
      config: `${base}/api/agent/config`,
      openQuestions: displayOpenUrl,
      submitAnswer: `${base}/api/agent/questions/:id/answer`,
      character: `${base}/api/agent/character`,
      pobWhatIf: `${base}/api/agent/pob/whatif`,
      pobSimulateItem: `${base}/api/agent/pob/simulate-item`,
      pobSimulateBundle: `${base}/api/agent/pob/simulate-bundle`,
      pobQuery: `${base}/api/agent/pob/query`,
      pobLab: `${base}/api/agent/pob/lab`,
      tradeSearch: `${base}/api/agent/trade/search`,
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
  /**
   * `pausedFeatures` ({ buildCoach: 'why' }) are features whose own folder cannot be used: their questions are refused.
   * `notices` are messages about these settings that the player should see. Both come from resolveInboxSettings().
   */
  constructor({
    inboxDir,
    answersDir = '',
    singleInbox = true,
    featureInboxes = {},
    pausedFeatures = {},
    notices = [],
    apiBaseUrl = 'http://127.0.0.1:4829',
  } = {}) {
    super();
    Object.assign(this, this._nextSettings({
      inboxDir: inboxDir || getDefaultInboxDir(), answersDir, singleInbox: singleInbox !== false, featureInboxes, pausedFeatures, notices, apiBaseUrl,
    }));
    this.pollTimer = null;
    this.processedFiles = new Set();
    this.retainedTargets = new Map();
    this._routesStatePath = path.join(this.inboxDir, '.poe2-inbox-routes.json');
    this._loadPersistedTargets();
    this._ensureWorkspace();
  }

  /** The settings after this change. Throws, with nothing changed yet, if one of the folders cannot be used. */
  _nextSettings({ inboxDir, answersDir, singleInbox, featureInboxes, pausedFeatures, notices, apiBaseUrl }) {
    const clean = (raw) => String(raw || '').trim();
    const folder = (raw, what) => {
      const reason = unsupportedFolderReason(raw);
      if (reason) throw new Error(`Invalid ${what}. ${reason}`);
      return path.resolve(clean(raw));
    };
    const next = {
      inboxDir: clean(inboxDir) ? folder(inboxDir, 'inbox directory') : this.inboxDir,
      answersDir: this.answersDir,
      singleInbox: singleInbox === undefined ? this.singleInbox : Boolean(singleInbox),
      featureInboxes: normalizeFeatureInboxes(this.featureInboxes),
      // A feature that is given a folder is no longer paused, unless the caller says so.
      pausedFeatures: pausedFeatures || (featureInboxes ? {} : this.pausedFeatures),
      notices: notices || this.notices,
      apiBaseUrl: apiBaseUrl || this.apiBaseUrl,
    };
    next.questionsDir = path.join(next.inboxDir, 'questions');
    if (clean(answersDir)) next.answersDir = folder(answersDir, 'answers directory');
    else if (answersDir !== undefined || clean(inboxDir)) next.answersDir = path.join(next.inboxDir, 'answers');
    for (const key of AGENT_FEATURE_KEYS) {
      if (featureInboxes?.[key] === undefined) continue;
      next.featureInboxes[key] = clean(featureInboxes[key]) ? folder(featureInboxes[key], `feature inbox directory for ${key}`) : '';
    }
    return next;
  }

  _isSafeLocalPath(raw) {
    return !unsupportedFolderReason(raw);
  }

  _dirExists(dirPath) {
    try {
      return Boolean(dirPath && fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory());
    } catch {
      return false;
    }
  }

  _loadPersistedTargets() {
    const candidateFiles = Array.from(new Set([
      path.join(this.inboxDir, '.poe2-inbox-routes.json'),
      this._routesStatePath,
    ].filter(Boolean)));
    let prunedAny = false;
    for (const stateFile of candidateFiles) {
      try {
        if (!fs.existsSync(stateFile)) continue;
        const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        const list = Array.isArray(raw?.targets) ? raw.targets : [];
        for (const t of list) {
          if (!t || !this._isSafeLocalPath(t.inboxDir) || !this._isSafeLocalPath(t.questionsDir) || !this._isSafeLocalPath(t.answersDir)) {
            prunedAny = true;
            continue;
          }
          const resolvedInbox = path.resolve(t.inboxDir);
          const resolvedQ = path.resolve(t.questionsDir);
          const resolvedA = path.resolve(t.answersDir);
          // Prune deleted/missing old inbox folders instead of retaining or recreating them!
          if (!this._dirExists(resolvedInbox) && !this._dirExists(resolvedQ) && !this._dirExists(resolvedA)) {
            prunedAny = true;
            continue;
          }
          const key = `${resolvedQ.toLowerCase()}||${resolvedA.toLowerCase()}`;
          if (!this.retainedTargets.has(key)) {
            this.retainedTargets.set(key, {
              inboxDir: resolvedInbox,
              questionsDir: resolvedQ,
              answersDir: resolvedA,
              isCustom: Boolean(t.isCustom),
              featureKeys: [],
            });
          }
        }
      } catch { /* ignore unreadable routes file */ }
    }
    if (prunedAny) {
      this._savePersistedTargets();
    }
  }

  _savePersistedTargets() {
    // Prune dead routes that no longer exist on disk before persisting
    for (const [k, t] of this.retainedTargets.entries()) {
      if (
        !this._isSafeLocalPath(t?.inboxDir) ||
        !this._isSafeLocalPath(t?.questionsDir) ||
        !this._isSafeLocalPath(t?.answersDir) ||
        (!this._dirExists(t.inboxDir) && !this._dirExists(t.questionsDir) && !this._dirExists(t.answersDir))
      ) {
        this.retainedTargets.delete(k);
      }
    }
    const targets = Array.from(this.retainedTargets.values()).map((t) => ({
      inboxDir: t.inboxDir,
      questionsDir: t.questionsDir,
      answersDir: t.answersDir,
      isCustom: Boolean(t.isCustom),
    }));
    const currentStateFile = path.join(this.inboxDir, '.poe2-inbox-routes.json');
    const prevStateFile = this._routesStatePath;
    this._routesStatePath = currentStateFile;
    // Always prioritize persisting to the CURRENT inbox root first, and isolate each write so an unavailable old root never blocks saving!
    try {
      safeEnsureDir(path.dirname(currentStateFile));
      fs.writeFileSync(currentStateFile, JSON.stringify({ targets }, null, 2), 'utf8');
    } catch { /* best-effort persistence */ }
    if (prevStateFile && prevStateFile !== currentStateFile && this._dirExists(path.dirname(prevStateFile))) {
      try {
        fs.writeFileSync(prevStateFile, JSON.stringify({ targets }, null, 2), 'utf8');
      } catch { /* ignore unavailable historical root */ }
    }
  }

  _rememberTarget(t) {
    if (!t || !this._isSafeLocalPath(t.inboxDir) || !this._isSafeLocalPath(t.questionsDir) || !this._isSafeLocalPath(t.answersDir)) return;
    if (!this._dirExists(t.inboxDir) && !this._dirExists(t.questionsDir) && !this._dirExists(t.answersDir)) return;
    const key = `${t.questionsDir.toLowerCase()}||${t.answersDir.toLowerCase()}`;
    if (!this.retainedTargets.has(key)) {
      this.retainedTargets.set(key, {
        inboxDir: t.inboxDir,
        questionsDir: t.questionsDir,
        answersDir: t.answersDir,
        isCustom: Boolean(t.isCustom),
        featureKeys: [],
      });
      this._savePersistedTargets();
    }
  }

  _resolveFeatureTarget(feature = 'askAi') {
    const featureKey = normalizeFeatureKey(feature);
    if (!this.singleInbox && this.pausedFeatures[featureKey]) {
      return { featureKey, isCustom: true, pausedReason: this.pausedFeatures[featureKey], inboxDir: '', questionsDir: '', answersDir: '' };
    }
    const root = ownFolder(featureKey, this);
    if (root) {
      return {
        featureKey,
        isCustom: true,
        inboxDir: root,
        questionsDir: path.join(root, 'questions'),
        answersDir: path.join(root, 'answers'),
      };
    }
    return {
      featureKey,
      isCustom: false,
      inboxDir: this.inboxDir,
      questionsDir: this.questionsDir,
      answersDir: this.answersDir,
    };
  }

  _getAllActiveTargets() {
    const map = new Map();
    const addTarget = (t) => {
      const key = `${t.questionsDir.toLowerCase()}||${t.answersDir.toLowerCase()}`;
      if (!map.has(key)) {
        map.set(key, {
          inboxDir: t.inboxDir,
          questionsDir: t.questionsDir,
          answersDir: t.answersDir,
          isCustom: t.isCustom,
          featureKeys: [],
        });
      }
      if (t.featureKey) map.get(key).featureKeys.push(t.featureKey);
    };
    addTarget({
      inboxDir: this.inboxDir,
      questionsDir: this.questionsDir,
      answersDir: this.answersDir,
      isCustom: false,
      featureKey: null,
    });
    if (!this.singleInbox) {
      for (const fk of AGENT_FEATURE_KEYS) {
        if (this.featureInboxes[fk]) {
          addTarget(this._resolveFeatureTarget(fk));
        }
      }
    }
    for (const prev of this.retainedTargets.values()) {
      addTarget(prev);
    }
    return Array.from(map.values());
  }

  _ensureWorkspace() {
    // Only create directories for CURRENTLY configured active inbox roots — NEVER recreate deleted historical routes!
    safeEnsureDir(this.inboxDir);
    safeEnsureDir(this.questionsDir);
    safeEnsureDir(this.answersDir);
    if (!this.singleInbox) {
      for (const fk of AGENT_FEATURE_KEYS) {
        if (ownFolder(fk, this)) {
          const target = this._resolveFeatureTarget(fk);
          safeEnsureDir(target.inboxDir);
          safeEnsureDir(target.questionsDir);
          safeEnsureDir(target.answersDir);
        }
      }
    }
    this.writeInstructionsFile();
  }

  configure(patch = {}) {
    const next = this._nextSettings(patch);
    // Remember current primary & feature routes BEFORE switching folders so pending/replayable questions are never orphaned!
    this._rememberTarget({
      inboxDir: this.inboxDir,
      questionsDir: this.questionsDir,
      answersDir: this.answersDir,
      isCustom: false,
    });
    for (const fk of AGENT_FEATURE_KEYS) {
      if (this.featureInboxes[fk]) {
        const root = this.featureInboxes[fk];
        this._rememberTarget({ inboxDir: root, questionsDir: path.join(root, 'questions'), answersDir: path.join(root, 'answers'), isCustom: true });
      }
    }
    Object.assign(this, next);
    this._loadPersistedTargets();
    this._savePersistedTargets();
    this._ensureWorkspace();
    return this.getInstructions();
  }

  /** What the player should know about the inbox folders right now: `[{ feature, message }]`, empty when all is well. */
  getWarnings() {
    const warnings = [...this.notices];
    const advice = 'Questions cannot be sent until that is fixed. Reconnect the folder or choose another one in AI Setup.';
    const mainProblem = folderProblem(...inboxDirs(this.inboxDir, this.answersDir));
    if (mainProblem) warnings.push({ feature: 'global', message: `${mainProblem} ${advice}` });
    if (this.singleInbox) return warnings;
    for (const key of AGENT_FEATURE_KEYS) {
      const { label } = AGENT_FEATURES[key];
      const root = ownFolder(key, this);
      const problem = !this.pausedFeatures[key] && root ? folderProblem(...inboxDirs(root)) : '';
      if (this.pausedFeatures[key]) warnings.push({ feature: key, message: `${label} questions are paused. ${this.pausedFeatures[key]}` });
      else if (problem) warnings.push({ feature: key, message: `${label}: ${problem} ${advice}` });
    }
    return warnings;
  }

  getInstructions(focusFeature = null) {
    return buildAgentInstructionsData({
      inboxDir: this.inboxDir,
      answersDir: this.answersDir,
      apiBaseUrl: this.apiBaseUrl,
      singleInbox: this.singleInbox,
      featureInboxes: this.featureInboxes,
      pausedFeatures: this.pausedFeatures,
      focusFeature: focusFeature && AGENT_FEATURE_KEYS.includes(focusFeature) ? focusFeature : null,
    });
  }

  writeInstructionsFile() {
    for (const fk of [null, ...AGENT_FEATURE_KEYS.filter((key) => ownFolder(key, this))]) {
      const { inboxDir, markdown } = this.getInstructions(fk);
      try {
        fs.writeFileSync(path.join(inboxDir, 'AGENT_INSTRUCTIONS.md'), markdown, 'utf8');
      } catch {
        // Ignore if folder temporarily unavailable
      }
    }
  }

  createQuestion({
    feature = 'askAi',
    question = '',
    zone = null,
    buildCard = '',
    characterName = '',
    league = '',
    itemText = '',
    screenshotBase64 = null,
    screenshots = [],
    audioBase64 = null,
    audioMimeType = 'audio/webm',
  } = {}) {
    const rawShots = [];
    for (const shot of Array.isArray(screenshots) ? screenshots : []) {
      if (typeof shot === 'string' && shot.trim() && !rawShots.includes(shot)) rawShots.push(shot);
    }
    if (screenshotBase64 && typeof screenshotBase64 === 'string' && !rawShots.includes(screenshotBase64)) rawShots.unshift(screenshotBase64);
    const pictures = decodeScreenshots(rawShots);

    const target = this._resolveFeatureTarget(feature);
    if (target.pausedReason) throw inboxUnavailableError(target.featureKey, target.pausedReason);
    // Checked now, because a question whose answer cannot be written would wait forever.
    const problem = folderProblem(...inboxDirs(target.inboxDir, target.answersDir));
    if (problem) throw inboxUnavailableError(target.featureKey, problem);
    const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const rand = Math.random().toString(36).slice(2, 6);
    const id = `q_${ts}_${rand}`;
    const qDir = path.join(target.questionsDir, id);
    try {
      this._ensureWorkspace();
      ensureDir(qDir);
      this._rememberTarget(target);
      return this._writeQuestion({ id, target, qDir, question, zone, buildCard, characterName, league, itemText, pictures, audioBase64, audioMimeType });
    } catch (err) {
      // The chosen folder is the only place this question may go. Nothing half-written stays behind either.
      try { fs.rmSync(qDir, { recursive: true, force: true }); } catch { /* the drive is gone */ }
      throw inboxUnavailableError(target.featureKey, `The folder ${target.questionsDir} is not available (${err.code || err.message}).`);
    }
  }

  _writeQuestion({ id, target, qDir, question, zone, buildCard, characterName, league, itemText, pictures, audioBase64, audioMimeType }) {
    const files = { item: null, screenshot: null, screenshots: [], voice: null };
    if (itemText && String(itemText).trim()) {
      const itemPath = path.join(qDir, 'item.txt');
      fs.writeFileSync(itemPath, String(itemText), 'utf8');
      files.item = itemPath;
    }
    for (const [i, { ext, bytes }] of pictures.entries()) {
      const imgPath = path.join(qDir, pictures.length === 1 ? `screenshot.${ext}` : `screenshot_${i + 1}.${ext}`);
      fs.writeFileSync(imgPath, bytes);
      files.screenshots.push(imgPath);
      if (!files.screenshot) files.screenshot = imgPath;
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

    const answerTargetJson = path.join(target.answersDir, `${id}.json`);
    const answerTargetMd = path.join(target.answersDir, `${id}.md`);
    const apiAnswerUrl = `${this.apiBaseUrl}/api/agent/questions/${id}/answer`;

    const meta = {
      id,
      feature: target.featureKey,
      featureLabel: AGENT_FEATURES[target.featureKey]?.label || target.featureKey,
      inboxDir: target.inboxDir,
      questionDir: qDir,
      createdAt: new Date().toISOString(),
      status: 'open',
      question: String(question || '').trim(),
      zone: zone || null,
      buildCard: String(buildCard || '').trim(),
      characterName: String(characterName || '').trim() || null,
      league: String(league || '').replace(/\s+/g, ' ').trim().slice(0, 100) || null,
      hasItem: Boolean(files.item),
      hasScreenshot: files.screenshots.length > 0,
      screenshotCount: files.screenshots.length,
      hasVoice: Boolean(files.voice),
      files,
      answerTargetJson,
      answerTargetMd,
      apiAnswerUrl,
      answer: null,
    };

    fs.writeFileSync(path.join(qDir, 'question.json'), JSON.stringify(meta, null, 2), 'utf8');

    const mdLines = [
      `# PoE2 Question (${meta.featureLabel}): ${id}`,
      '',
      `- **Feature:** ${meta.featureLabel} (\`${meta.feature}\`)`,
      `- **Created:** ${meta.createdAt}`,
      `- **Current PoE2 Zone:** ${meta.zone || 'Unknown'}`,
      meta.buildCard ? `- **Character / Build:** ${meta.buildCard}` : null,
      meta.league ? `- **League (Trade searches and prices):** ${meta.league}` : null,
      '',
      '## Question',
      meta.question || '(See attached voice clip / screenshot / item file below)',
      '',
      '## Attached Files',
      files.item ? `- **Hovered Item:** \`${files.item}\`` : null,
      ...files.screenshots.map((sp, i) => `- **Screenshot ${files.screenshots.length > 1 ? i + 1 : ''}:** \`${sp}\``),
      files.voice ? `- **Voice Recording:** \`${files.voice}\`` : null,
      !files.item && !files.screenshots.length && !files.voice ? '- None' : null,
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

  /** `feature` can name several features, separated by commas. */
  listQuestions({ status = null, feature = null } = {}) {
    const features = feature ? String(feature).split(',') : null;
    const seen = new Set();
    const results = [];
    for (const target of this._getAllActiveTargets()) {
      try {
        if (!fs.existsSync(target.questionsDir)) continue;
        for (const entry of fs.readdirSync(target.questionsDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const jsonPath = path.join(target.questionsDir, entry.name, 'question.json');
          if (!fs.existsSync(jsonPath)) continue;
          try {
            const meta = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
            if (seen.has(meta.id)) continue;
            seen.add(meta.id);
            if (status && meta.status !== status) continue;
            if (features && !features.includes(meta.feature || 'askAi')) continue;
            results.push(meta);
          } catch {
            // skip corrupted entry
          }
        }
      } catch {
        // isolate unreadable/unplugged directories
      }
    }
    return results.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  _findQuestionRecord(id) {
    const cleanId = path.basename(String(id || ''));
    if (!cleanId) return null;
    for (const target of this._getAllActiveTargets()) {
      const jsonPath = path.join(target.questionsDir, cleanId, 'question.json');
      if (!fs.existsSync(jsonPath)) continue;
      try {
        return { meta: JSON.parse(fs.readFileSync(jsonPath, 'utf8')), jsonPath };
      } catch {
        // try next
      }
    }
    return null;
  }

  getQuestion(id) {
    const found = this._findQuestionRecord(id);
    return found ? found.meta : null;
  }

  recordAnswer(questionId, payload = {}) {
    const cleanId = path.basename(String(questionId || payload.questionId || ''));
    if (!cleanId) throw new Error('questionId is required');

    const found = this._findQuestionRecord(cleanId);
    const q = found ? found.meta : null;
    if (!q) {
      const err = new Error(`Unknown questionId "${cleanId}" — no tracked question exists for this ID.`);
      err.code = 'UNKNOWN_QUESTION_ID';
      throw err;
    }
    const answerText = String(payload.answer || payload.body || '').trim();
    if (!answerText) throw new Error('answer text is required');

    const incomingSource = payload.source === 'file' ? 'file' : 'api';
    const incomingMtimeMs = Number.isFinite(Number(payload.sourceMtimeMs)) ? Number(payload.sourceMtimeMs) : 0;
    const prevAnsweredAtMs = q?.answeredAt ? (Date.parse(q.answeredAt) || 0) : 0;
    const prevSourceMtimeMs = Number.isFinite(Number(q?.answer?.sourceMtimeMs)) ? Number(q.answer.sourceMtimeMs) : 0;
    const prevRev = Number.isInteger(Number(q?.answerRevision || q?.answer?.answerRevision))
      ? Number(q?.answerRevision || q?.answer?.answerRevision)
      : (q?.status === 'answered' ? 1 : 0);

    // Reject older file-based answers that would revert a newer API or file revision!
    if (q && q.status === 'answered' && incomingSource === 'file' && incomingMtimeMs > 0) {
      const highWaterMs = Math.max(prevAnsweredAtMs, prevSourceMtimeMs);
      if (incomingMtimeMs <= highWaterMs) {
        return q.answer;
      }
    }

    const nowMs = Math.max(Date.now(), prevAnsweredAtMs + 1, incomingMtimeMs || 0);
    const answeredAtIso = new Date(nowMs).toISOString();
    const nextRevision = prevRev + 1;

    const firstLine = answerText.split('\n').find((l) => l.trim()) || '';
    const record = {
      questionId: cleanId,
      feature: q?.feature || normalizeFeatureKey(payload.feature),
      title: String(payload.title || q?.question || `PoE2 Answer (${cleanId})`).trim().split(/\r?\n/)[0].slice(0, 80),
      answer: answerText,
      tldr: String(payload.tldr || firstLine.replace(/^\*\*TL;DR:?\*\*\s*/i, '').replace(/^[-*]\s*/, '')).slice(0, 170),
      zone: payload.zone !== undefined ? payload.zone : (q?.zone || ''),
      characterName: (q?.characterName && String(q.characterName).trim()) || (payload.characterName !== undefined ? payload.characterName : null),
      agentName: String(payload.agentName || 'Local AI Agent').trim(),
      // Only auto-publish to KB when answering a genuine tracked question
      saveToKb: Boolean(q) && payload.saveToKb !== false,
      answeredAt: answeredAtIso,
      answerRevision: nextRevision,
      answerSource: incomingSource,
      ...(incomingMtimeMs > 0 ? { sourceMtimeMs: incomingMtimeMs } : {}),
    };

    if (q && found?.jsonPath) {
      q.status = 'answered';
      q.answeredAt = record.answeredAt;
      q.answerRevision = nextRevision;
      q.answerSource = incomingSource;
      q.answer = record;
      fs.writeFileSync(found.jsonPath, JSON.stringify(q, null, 2), 'utf8');
    }

    this.emit('answer', record);
    return record;
  }

  scanAnswersFolder() {
    const delivered = [];
    const scannedDirs = new Set();
    const candidates = [];
    for (const target of this._getAllActiveTargets()) {
      const dirKey = target.answersDir.toLowerCase();
      if (scannedDirs.has(dirKey)) continue;
      scannedDirs.add(dirKey);

      let entries;
      try {
        if (!fs.existsSync(target.answersDir)) continue;
        entries = fs.readdirSync(target.answersDir);
      } catch {
        continue;
      }

      for (const name of entries) {
        if (name.endsWith('.tmp') || name.startsWith('.')) continue;
        const origExt = path.extname(name);
        const ext = origExt.toLowerCase();
        if (ext !== '.json' && ext !== '.md' && ext !== '.txt') continue;

        const fullPath = path.join(target.answersDir, name);
        let st;
        try {
          st = fs.lstatSync(fullPath);
        } catch {
          continue;
        }
        if (st.isSymbolicLink() || !st.isFile()) continue;

        const mtimeKey = `${fullPath}::${st.mtimeMs}`;
        if (this.processedFiles.has(mtimeKey)) continue;

        const baseId = path.basename(name, origExt);
        if (!VALID_QUESTION_ID_RE.test(baseId)) {
          this.processedFiles.add(mtimeKey);
          continue;
        }
        candidates.push({ fullPath, name, ext, baseId, mtimeMs: st.mtimeMs, mtimeKey });
      }
    }

    // Process newest answer files first so when both <id>.json and <id>.md exist,
    // only the latest file wins and older sibling files are marked processed without reverting it!
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));

    for (const cand of candidates) {
      const { fullPath, ext, baseId, mtimeMs, mtimeKey } = cand;
      const found = this._findQuestionRecord(baseId);
      const q = found ? found.meta : null;
      if (!q) {
        // Only mark orphan answers processed if ALL known question directories are currently accessible!
        // If any question directory is temporarily unavailable (e.g. disconnected drive), retry cleanly on reconnect!
        const allQuestionDirsAccessible = this._getAllActiveTargets().every((t) => {
          try {
            return Boolean(t?.questionsDir && fs.existsSync(t.questionsDir) && fs.statSync(t.questionsDir).isDirectory());
          } catch {
            return false;
          }
        });
        if (allQuestionDirsAccessible) {
          this.processedFiles.add(mtimeKey);
        }
        continue;
      }
      const savedAnsweredAtMs = q.answeredAt ? (Date.parse(q.answeredAt) || 0) : 0;
      const savedSourceMtimeMs = Number.isFinite(Number(q.answer?.sourceMtimeMs)) ? Number(q.answer.sourceMtimeMs) : 0;
      const highWaterMs = Math.max(savedAnsweredAtMs, savedSourceMtimeMs);
      // Never let an older or equal-mtime file on disk overwrite or re-announce an already-saved answer after restart!
      if (q.status === 'answered' && highWaterMs > 0 && mtimeMs <= highWaterMs) {
        this.processedFiles.add(mtimeKey);
        continue;
      }
      try {
        const raw = fs.readFileSync(fullPath, 'utf8').trim();
        if (!raw) {
          if (q.status === 'answered' && Date.now() - mtimeMs > 3000) this.processedFiles.add(mtimeKey);
          continue;
        }
        let payload;
        if (ext === '.json') {
          payload = JSON.parse(raw);
          const embeddedId = payload && typeof payload.questionId === 'string' ? payload.questionId.trim() : '';
          if (embeddedId && embeddedId !== baseId) {
            // Filename and embedded questionId disagree — refuse before touching watermarks, revisions, or delivery!
            this.processedFiles.add(mtimeKey);
            continue;
          }
          payload.questionId = baseId;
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
        const incomingAnswerText = String(payload.answer || payload.body || '').trim();
        if (!incomingAnswerText) {
          if (q.status === 'answered' && Date.now() - mtimeMs > 3000) this.processedFiles.add(mtimeKey);
          continue;
        }
        if (q.status === 'answered' && String(q.answer?.answer || '').trim() === incomingAnswerText) {
          // Advance & persist the newest valid file's mtime watermark even when text is identical
          // so an older sibling (.md/.json) file can never overwrite it on a subsequent scan or restart!
          if (mtimeMs > savedSourceMtimeMs && q.answer && typeof q.answer === 'object' && found?.jsonPath) {
            q.answer.sourceMtimeMs = mtimeMs;
            fs.writeFileSync(found.jsonPath, JSON.stringify(q, null, 2), 'utf8');
          }
          this.processedFiles.add(mtimeKey);
          continue;
        }
        const rec = this.recordAnswer(payload.questionId, {
          ...payload,
          answer: incomingAnswerText,
          source: 'file',
          sourceMtimeMs: mtimeMs,
        });
        this.processedFiles.add(mtimeKey);
        if (rec && rec.answerRevision > (Number(q.answerRevision || 0))) {
          delivered.push(rec);
        }
      } catch {
        // Broken stale file on an already-answered question should not be re-read on every poll forever
        if (q.status === 'answered' && Date.now() - mtimeMs > 3000) {
          this.processedFiles.add(mtimeKey);
        }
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
  AGENT_FEATURES,
  AGENT_FEATURE_KEYS,
  getDefaultInboxDir,
  buildAgentInstructionsData,
};
