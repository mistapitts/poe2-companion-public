const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { AGENT_FEATURES, AGENT_FEATURE_KEYS, getDefaultInboxDir, unsupportedFolderReason, folderProblem, inboxDirs, folderKey } = require('./inbox-folders');
const { atomicWriteText } = require('./kb');
const { formatVerificationPreview, byImportance } = require('./coach-action-verifier');
const { verifyAgentCoachAnswer, withoutWarnings, keepEarlierCheck, recordedCoachFooter, coachPlanIdentity, coachCheckMetadata } = require('./coach-agent-verification');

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

// Older or more crowded out unanswered questions are no longer offered to agents. Their files stay.
const OPEN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const OPEN_MAX_COUNT = 20;
/** An answer file that is still unusable this long after its last change is not just being written. */
const SETTLE_MS = 5000;
/** Next to question.json: what the Hub checks a Build Coach answer against. Not part of the question. */
const VERIFICATION_FILE = 'coach-verification.json';
const ROUTES_FILE = '.poe2-inbox-routes.json';
const MAX_ROUTES = 50;
const AGENT_TAG_RE = /^(?:mainAgent|agent_[0-9a-f]{8})$/;

/** Text as Windows tools write it: UTF-8, or UTF-16 as PowerShell 5.1 does by default, with or without a byte order mark. */
function readTextFile(filePath) {
  let bytes = fs.readFileSync(filePath);
  const isBigEndian = (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] > 0);
  const isUtf16 = isBigEndian || (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] > 0 && bytes[1] === 0);
  if (isBigEndian) bytes = bytes.subarray(0, bytes.length - (bytes.length % 2)).swap16();
  return bytes.toString(isUtf16 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
}

function readQuestion(jsonPath) {
  const meta = JSON.parse(readTextFile(jsonPath));
  if (!meta || typeof meta !== 'object') throw new Error('not a question record');
  // Answers saved by earlier versions do not name the league of their question.
  if (meta.answer && meta.league && !meta.answer.league) meta.answer.league = meta.league;
  return meta;
}

function saveQuestion(jsonPath, meta) {
  atomicWriteText(jsonPath, JSON.stringify(meta, null, 2));
}

function answerTextOf(payload) {
  const value = typeof payload.answer === 'number' ? payload.answer : payload.answer || (payload.body ?? '');
  if (Array.isArray(value) && value.every((line) => typeof line === 'string')) return value.join('\n').trim();
  // The answer to "how many" can be a plain number.
  return ['string', 'number'].includes(typeof value) ? String(value).trim() : '';
}

/** `detail` is for the agent only. */
function answerProblem(message, detail = '') {
  return Object.assign(new Error(message), { isAnswerProblem: true, detail });
}

/** What an agent's answer file says. Fields it does not name are left out. */
function readAnswerFile(filePath, questionId) {
  const raw = readTextFile(filePath).trim();
  if (!raw) throw answerProblem('The file is empty.');
  if (path.extname(filePath).toLowerCase() !== '.json') {
    const title = raw.match(/^#\s+(.+)$/m)?.[1].trim();
    return { ...(title ? { title } : {}), answer: raw.replace(/^#\s+.+\r?\n+/, '').trim() || raw };
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (err) {
    throw answerProblem('It is not valid JSON.', err.message);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw answerProblem('It must hold one JSON object with an "answer" text.');
  const namedId = typeof payload.questionId === 'string' ? payload.questionId.trim() : '';
  if (namedId && namedId.toLowerCase() !== questionId.toLowerCase()) throw answerProblem(`Its "questionId" is ${namedId}, but the file name says ${questionId}.`);
  if (!answerTextOf(payload)) throw answerProblem('It has no "answer" text.');
  return payload;
}

/**
 * The change time up to which this question's answer files have been dealt with. A file is compared with the file
 * before it, not with the moment that one was read: an agent can correct its answer while the first one is read.
 */
function deliveredUpTo(meta) {
  if (meta.status !== 'answered') return 0;
  const fileMs = Number(meta.answer?.sourceMtimeMs) || 0;
  if (meta.answer?.answerSource === 'file' && fileMs) return fileMs;
  return Math.max(Date.parse(meta.answeredAt) || 0, fileMs);
}

/** Whether `next` changes nothing of what was delivered. Only what the sender actually named counts. */
function isSameAnswer(prev, next, sent) {
  return Boolean(prev) && String(prev.answer || '').trim() === next.answer
    && ['title', 'tldr', 'zone', 'agentName', 'saveToKb'].every((key) => sent[key] === undefined || prev[key] === next[key]);
}

/** How an agent's URL names it, so that the URL still means "my questions" after features moved to other folders. */
function agentTag(ownRoot) {
  return ownRoot ? `agent_${crypto.createHash('sha1').update(folderKey(ownRoot)).digest('hex').slice(0, 8)}` : 'mainAgent';
}

function stripDataUrlPrefix(b64) {
  if (!b64) return '';
  return String(b64).replace(/^data:[^,]*;base64,/i, '').trim();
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
    const type = rawShot.match(/^data:image\/(png|jpeg|jpg|webp)(?:;[^,]*)?;base64,/i)?.[1].toLowerCase() || 'png';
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
      featureRoutes[key] = { ...AGENT_FEATURES[key], usesCustomFolder: true, paused: true, pausedReason, inboxDir: '', questionsDir: '', answersDir: '' };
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
    };
  }
  const allOpenUrl = `${base}/api/agent/questions?status=open`;
  const openUrlOf = (agent, tag) => `${allOpenUrl}&feature=${[...AGENT_FEATURE_KEYS.filter((key) => agentOf[key] === agent), tag].join(',')}`;
  for (const key of AGENT_FEATURE_KEYS) {
    const route = featureRoutes[key];
    route.openQuestionsUrl = route.paused ? '' : openUrlOf(agentOf[key], agentTag(route.usesCustomFolder ? route.inboxDir : ''));
  }
  const activeRoute = featureRoutes[focusFeature] || null;
  const thisAgent = activeRoute ? agentOf[focusFeature] : folderKey(inboxDir);
  const features = AGENT_FEATURE_KEYS.filter((key) => agentOf[key] === thisAgent);
  const otherFeatures = AGENT_FEATURE_KEYS.filter((key) => !features.includes(key));
  const labels = features.map((key) => AGENT_FEATURES[key].label).join(', ');
  const displayInboxDir = activeRoute ? activeRoute.inboxDir : inboxDir;
  const displayQuestionsDir = activeRoute ? activeRoute.questionsDir : questionsDir;
  const displayAnswersDir = activeRoute ? activeRoute.answersDir : resolvedAnswersDir;
  const displayOpenUrl = openUrlOf(thisAgent, agentTag(activeRoute?.usesCustomFolder ? activeRoute.inboxDir : ''));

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
  ├── question.json    # Structured metadata (id, feature, question, zone, characterName, buildCard, league, files)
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

Always name the character the question is about: \`"characterName"\` from \`question.json\` goes into the body of every PoB2 call below, and \`?name=\` into the snapshot. The player may be on another character by now, and the calculation would then be about that one.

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
  \`{ "itemText": "<PoE 2 item text>", "league": "<league from question.json>", "selectedMods": [{ "text": "+90 to maximum Life", "min": 80 }] }\`
  - \`selectedMods\` are the modifiers a listing must have. Leave it out and PoE2 Companion picks them like its own Price Check; send \`[]\` to search without any.
  - The reply names the modifiers it searched for in \`filteredMods\` and the others in \`unfilteredMods\`: compare those on each listing yourself. If there is a \`warning\`, tell the player what it says.

### Build Coach Coaching Checklist
1. **Verify math in PoB2 first** using the endpoints above before recommending gem swaps, passives, anoints, or gear upgrades.
2. **Recognize the player's real damage skills independently** from their full skill list (don't assume the Shopper checkbox selection is right; tell them if it looks wrong).
3. **Catch PoB-warrior traps:** check charge/infusion sustain, Ambrosia/Concoct, Hit and Run/Volt/Close Combat, Elemental Focus disabling ailments, Rakiata's Flow vs Penetration/Curses, 0% Penetration floor, Chaos 2x damage to ES, Stun/Ailment threshold on ES, Ranged Accuracy drop-off, and Mana sustain.
4. **Audit Upgrade Shopper recommendations:** Build Coach questions include the player's current Upgrade Shopper plan — verify or call out anything questionable with real PoB2 math.
5. **List your changes (optional):** Add \`"changes"\` to a JSON answer so PoE2 Companion can check them, for example \`[{ "kind": "gem_level", "gemName": "exact name", "targetLevel": 18 }, { "kind": "gear_swap", "slot": "Ring 1", "itemName": "exact name" }, { "kind": "passive_add", "nodeName": "exact name" }]\`. Unverified changes are shown to the player with a warning.

## Important Rules for Answering
1. **Path of Exile 2 ONLY:** Never mix in Path of Exile 1 mechanics (no armour skill gem sockets, no PoE1 Crafting Bench, no Scouring/Alteration orbs, no PoE1 Acts 1-10).
2. **Keep answers overlay-friendly:** Start with a 1-line TL;DR followed by 2-5 crisp bullet points.
3. **Voice clips:** If \`voice.webm\` is present and your agent supports audio natively (e.g. Gemini / Antigravity), transcribe and answer it directly. If your agent is text-only (e.g. Claude Code / Codex CLI), run local Whisper/STT if installed or mention that audio could not be read.
4. **Write atomically:** Write to \`<id>.json.tmp\` then rename to \`<id>.json\` so the watcher never reads a half-written file.
5. **Save as UTF-8.** If PoE2 Companion cannot use an answer file, it writes the reason to \`<file name>.error.txt\` next to it.
6. **Answer only open questions** (\`"status": "open"\` in \`question.json\`). An unanswered one turns \`expired\` after a day, or when ${OPEN_MAX_COUNT} newer ones wait. Its files stay, and an answer to it still arrives.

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

### Don't Enable Every Search Tool
Pick one tight search setup instead of turning on every search MCP at once:
- **Models without native web search** (e.g., Claude Code, Cursor): pair **Exa + Firecrawl** (or use **Tavily** alone) for fresh lookups and clean page reading.
- **Models with native web search** (e.g., Gemini CLI, Codex CLI / OpenAI): keep **native search only** unless you need a specific fallback.
- Enabling every search tool simultaneously causes **tool bloat**, **redundant cost**, **slower latency**, and **conflicting snippets**.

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
    alsoWatch,
    dataDir,
  } = {}) {
    super();
    Object.assign(this, this._nextSettings({
      inboxDir: inboxDir || getDefaultInboxDir(), answersDir, singleInbox: singleInbox !== false, featureInboxes, pausedFeatures, notices, apiBaseUrl, alsoWatch, dataDir,
    }));
    this.pollTimer = null;
    this.processedFiles = new Set();
    /** Answer files that cannot be used as they are, by path. */
    this.answerProblems = new Map();
    /** Earlier folder pairs that may still hold questions, oldest first. */
    this.routes = new Map();
    this._loadRoutes();
    this._ensureWorkspace();
  }

  /** The settings after this change. Throws, with nothing changed yet, if one of the folders cannot be used. */
  _nextSettings({ inboxDir, answersDir, singleInbox, featureInboxes, pausedFeatures, notices, apiBaseUrl, alsoWatch, dataDir }) {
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
      alsoWatch: alsoWatch || this.alsoWatch || { inboxDirs: [], answersDirs: [] },
      // Where the app keeps its own files. The record of earlier folders is safest there.
      dataDir: dataDir || this.dataDir || '',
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

  _routesFile() {
    return this.dataDir ? path.join(this.dataDir, 'agent-inbox-routes.json') : path.join(this.inboxDir, ROUTES_FILE);
  }

  /** Also reads the records that earlier versions left inside the inbox folders. */
  _loadRoutes() {
    const roots = [this.inboxDir, ...this.alsoWatch.inboxDirs].filter((root) => !unsupportedFolderReason(root));
    const own = this._routesFile();
    this.areRoutesUnread = false;
    for (const file of [...roots.map((root) => path.join(root, ROUTES_FILE)), own]) {
      try {
        for (const target of JSON.parse(readTextFile(file)).targets) this._addRoute(target);
      } catch (err) {
        // Without a code it was read, but is no record. A record that another program holds must not be replaced.
        if (file === own && err.code && err.code !== 'ENOENT') this.areRoutesUnread = true;
      }
    }
  }

  _addRoute({ inboxDir, questionsDir, answersDir } = {}) {
    if (![inboxDir, questionsDir, answersDir].every((dir) => typeof dir === 'string' && dir)) return;
    const key = `${questionsDir}||${answersDir}`.toLowerCase();
    this.routes.delete(key);
    this.routes.set(key, { inboxDir, questionsDir, answersDir });
    if (this.routes.size > MAX_ROUTES) this.routes.delete(this.routes.keys().next().value);
  }

  _rememberRoutes(targets) {
    if (this.areRoutesUnread) this._loadRoutes();
    for (const target of targets) this._addRoute(target);
    if (this.areRoutesUnread) return;
    try {
      atomicWriteText(this._routesFile(), JSON.stringify({ targets: [...this.routes.values()] }, null, 2));
    } catch { /* the next question records it */ }
  }

  /**
   * Every folder a question or its answer can be in: those in use, the saved and stand-in ones, and earlier ones.
   * One that is not there right now stays on the list. A network folder is never touched.
   */
  _watchedDirs() {
    if (this.areRoutesUnread) this._rememberRoutes([]);
    const roots = [this.inboxDir, ...Object.values(this.featureInboxes), ...this.alsoWatch.inboxDirs].filter(Boolean);
    const routes = [...this.routes.values()];
    // Each folder is checked once, however many of these name it.
    const usable = (dirs) => [...new Map(dirs.filter(Boolean).map((dir) => [path.resolve(dir).toLowerCase(), path.resolve(dir)])).values()]
      .filter((dir) => !unsupportedFolderReason(dir));
    return {
      questionsDirs: usable([...roots.map((root) => path.join(root, 'questions')), ...routes.map((route) => route.questionsDir)]),
      answersDirs: usable([...roots.map((root) => path.join(root, 'answers')), this.answersDir, ...this.alsoWatch.answersDirs, ...routes.map((route) => route.answersDir)]),
    };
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

  /** The features whose questions the agent with this tag answers now. */
  _featuresOf(tag) {
    return AGENT_FEATURE_KEYS.filter((key) => {
      const target = this._resolveFeatureTarget(key);
      return !target.pausedReason && agentTag(target.isCustom ? target.inboxDir : '') === tag;
    });
  }

  _ensureWorkspace() {
    // Only the folders in use are created, never an earlier one the player has removed.
    const targets = [this, ...AGENT_FEATURE_KEYS.filter((key) => ownFolder(key, this)).map((key) => this._resolveFeatureTarget(key))];
    for (const { inboxDir, questionsDir, answersDir } of targets) {
      for (const dir of [inboxDir, questionsDir, answersDir]) if (!unsupportedFolderReason(dir)) safeEnsureDir(dir);
    }
    this.writeInstructionsFile();
  }

  configure(patch = {}) {
    const next = this._nextSettings(patch);
    // Recorded BEFORE switching folders, so that open questions in them are not forgotten.
    const previous = [this, ...AGENT_FEATURE_KEYS.filter((key) => this.featureInboxes[key]).map((key) => {
      const root = this.featureInboxes[key];
      return { inboxDir: root, questionsDir: path.join(root, 'questions'), answersDir: path.join(root, 'answers') };
    })];
    Object.assign(this, next);
    this._rememberRoutes(previous);
    this._ensureWorkspace();
    return this.getInstructions();
  }

  /** What the player should know about the inbox folders right now: `[{ feature, message }]`, empty when all is well. */
  getWarnings() {
    const warnings = [...this.notices];
    const advice = 'Questions cannot be sent until that is fixed. Reconnect the folder or choose another one in AI Setup.';
    const mainProblem = folderProblem(...inboxDirs(this.inboxDir, this.answersDir));
    if (mainProblem) warnings.push({ feature: 'global', message: `${mainProblem} ${advice}` });
    for (const [file, { feature, message }] of this.answerProblems) {
      if (fs.existsSync(file)) warnings.push({ feature, message });
    }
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
    askPobMeasured = false,
    coachTradeContext = null,
    coachVerification = null,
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
      this._rememberRoutes([target]);
      return this._writeQuestion({ id, target, qDir, question, zone, buildCard, characterName, league, itemText, askPobMeasured, coachTradeContext, coachVerification, pictures, audioBase64, audioMimeType });
    } catch (err) {
      // The chosen folder is the only place this question may go. Nothing half-written stays behind either.
      try { fs.rmSync(qDir, { recursive: true, force: true }); } catch { /* the drive is gone */ }
      throw inboxUnavailableError(target.featureKey, `The folder ${target.questionsDir} is not available (${err.code || err.message}).`);
    }
  }

  _writeQuestion({ id, target, qDir, question, zone, buildCard, characterName, league, itemText, askPobMeasured, coachTradeContext, coachVerification, pictures, audioBase64, audioMimeType }) {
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
      ...(target.featureKey === 'askAi' ? { askPobMeasured: askPobMeasured === true,
        askItemRarity: /^Rarity:\s*(Normal|Magic|Rare|Unique)\b/im.exec(String(itemText))?.[1],
        askItemWidowhail: /\bWidowhail\b/i.test(String(itemText)) } : {}),
      ...(target.featureKey === 'buildCoach' && coachTradeContext ? { coachTradeContext } : {}),
      hasScreenshot: files.screenshots.length > 0,
      screenshotCount: files.screenshots.length,
      hasVoice: Boolean(files.voice),
      files,
      answerTargetJson,
      answerTargetMd,
      apiAnswerUrl,
      answer: null,
    };

    // First, so that an agent that answers at once never meets a question without it.
    if (target.featureKey === 'buildCoach' && coachVerification) {
      fs.writeFileSync(path.join(qDir, VERIFICATION_FILE), JSON.stringify(coachVerification), 'utf8');
    }
    fs.writeFileSync(path.join(qDir, 'question.json'), JSON.stringify(meta, null, 2), 'utf8');

    const mdLines = [
      `# PoE2 Question (${meta.featureLabel}): ${id}`,
      '',
      `- **Feature:** ${meta.featureLabel} (\`${meta.feature}\`)`,
      `- **Created:** ${meta.createdAt}`,
      `- **Current PoE2 Zone:** ${meta.zone || 'Unknown'}`,
      meta.buildCard ? `- **Character / Build:** ${meta.buildCard}` : null,
      meta.characterName ? `- **Name for the PoB2 tools (\`characterName\`):** ${meta.characterName}` : null,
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

  /** Every question record that can be read right now, newest first. */
  _readQuestions() {
    const found = new Map();
    for (const dir of this._watchedDirs().questionsDirs) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.isDirectory() || found.has(entry.name)) continue;
        const jsonPath = path.join(dir, entry.name, 'question.json');
        try {
          found.set(entry.name, { meta: readQuestion(jsonPath), jsonPath });
        } catch {
          // Not complete yet, locked or damaged.
        }
      }
    }
    return [...found.values()].sort((a, b) => String(b.meta.createdAt).localeCompare(String(a.meta.createdAt)));
  }

  _retireStale(records) {
    let open = 0;
    for (const { meta, jsonPath } of records) {
      if (meta.status !== 'open') continue;
      open += 1;
      if (open <= OPEN_MAX_COUNT && !(Date.now() - Date.parse(meta.createdAt) > OPEN_MAX_AGE_MS)) continue;
      meta.status = 'expired';
      try { saveQuestion(jsonPath, meta); } catch { /* the next look tries again */ }
    }
  }

  /** `feature` can name several features, separated by commas, or the tag of one agent. */
  listQuestions({ status = null, feature = null } = {}) {
    let features = feature ? String(feature).split(',') : null;
    const tag = features?.find((name) => AGENT_TAG_RE.test(name));
    if (tag) features = this._featuresOf(tag);
    const records = this._readQuestions();
    this._retireStale(records);
    return records.map(({ meta:{coachCheck,...meta} }) => meta)
      .filter((meta) => (!status || meta.status === status) && (!features || features.includes(meta.feature || 'askAi')));
  }

  /** null if there is no such question. Throws if there is one that cannot be read right now. */
  _findQuestionRecord(id, questionsDirs = this._watchedDirs().questionsDirs) {
    const cleanId = path.basename(String(id || ''));
    if (!cleanId) return null;
    let unreadable = null;
    for (const dir of questionsDirs) {
      const jsonPath = path.join(dir, cleanId, 'question.json');
      try {
        return { meta: readQuestion(jsonPath), jsonPath };
      } catch (err) {
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') unreadable = err;
      }
    }
    if (unreadable && VALID_QUESTION_ID_RE.test(cleanId)) throw new Error(`Question ${cleanId} cannot be read right now (${unreadable.code || unreadable.message}). Try again.`);
    return null;
  }

  getQuestion(id) {
    try {
      return this._findQuestionRecord(id)?.meta || null;
    } catch {
      return null;
    }
  }

  recordAnswer(questionId, payload = {}, questionsDirs) {
    const cleanId = path.basename(String(questionId || payload.questionId || ''));
    if (!cleanId) throw new Error('questionId is required');

    const found = this._findQuestionRecord(cleanId, questionsDirs);
    if (!found) {
      const err = new Error(`Unknown questionId "${cleanId}" — no tracked question exists for this ID.`);
      err.code = 'UNKNOWN_QUESTION_ID';
      throw err;
    }
    const q = found.meta;
    const feature = q.feature || normalizeFeatureKey(payload.feature);
    const sentText = answerTextOf(payload);
    const replayingDelivered = feature==='buildCoach' && q.status==='answered' &&
      String(q.answer?.answer || '').replace(/\r\n/g,'\n').trim()===sentText.replace(/\r\n/g,'\n').trim();
    const answerText = replayingDelivered
      ? withoutWarnings(sentText,recordedCoachFooter(q.answer.answer,q.coachCheck)) : sentText;
    if (!answerText) throw new Error('answer text is required');

    const incomingSource = payload.source === 'file' ? 'file' : 'api';
    const incomingMtimeMs = Number.isFinite(Number(payload.sourceMtimeMs)) ? Number(payload.sourceMtimeMs) : 0;
    const prevAnsweredAtMs = Date.parse(q.answeredAt) || 0;
    const prevRev = Number.isInteger(Number(q.answerRevision || q.answer?.answerRevision))
      ? Number(q.answerRevision || q.answer?.answerRevision)
      : (q.status === 'answered' ? 1 : 0);

    // Reject older file-based answers that would revert a newer API or file revision!
    if (incomingSource === 'file' && incomingMtimeMs > 0 && incomingMtimeMs <= deliveredUpTo(q)) return q.answer;

    const nowMs = Math.max(Date.now(), prevAnsweredAtMs + 1, incomingMtimeMs || 0);
    const answeredAtIso = new Date(nowMs).toISOString();
    const nextRevision = prevRev + 1;

    const firstLine = answerText.split('\n').find((l) => l.trim()) || '';
    // Build Coach puts the player's question behind everything about the character.
    const asked = String(q.question || '').match(/^Question: .+$/gm)?.at(-1).slice('Question: '.length) || q.question;
    const summary = String(payload.tldr || firstLine.replace(/^\*\*TL;DR:?\*\*\s*/i, '').replace(/^[-*]\s*/, '')).slice(0, 300);
    const itemContext = [q.askItemRarity && 'Rarity: ' + q.askItemRarity, q.askItemWidowhail && 'Widowhail'].filter(Boolean).join('\n');
    let guarded = { answer: answerText, summary };
    let coachFields = {}, coachCheck;
    if (feature === 'askAi') guarded = require('./ask-mechanics').guardAnswer(guarded, asked, itemContext,
      { pobUnavailable: q.askPobMeasured !== true });
    if (feature === 'buildCoach') {
      // Do not treat an agent's claimed results as locally verified work.
      const check = require('./coach-trade-proof').checkCoachTradeOff({
        answer: [answerText, summary].filter(Boolean).join('\n'), question: asked, memory: q.question, build: q.coachTradeContext,
      });
      if (check.blocked) guarded = { answer: answerText + '\n\n' + check.caveat, summary: check.caveat };
      let context = null;
      try { context = JSON.parse(readTextFile(path.join(path.dirname(found.jsonPath), VERIFICATION_FILE))); } catch { /* checked as an unknown build */ }
      const changes = Array.isArray(payload.changes) ? payload.changes : undefined;
      // The short copy can make a recommendation the written answer never makes.
      const advice=[answerText,summary===firstLine.trim()?'':summary].filter(Boolean).join('\n\n');
      const checked = verifyAgentCoachAnswer({ context, characterName: q.characterName, answer: advice, changes });
      const { warningText, importedAt } = checked;
      let kept = q.status === 'answered'
        ? keepEarlierCheck(q.answer, { answer:answerText, guardedAnswer:guarded.answer, changes, checked, metadata:q.coachCheck }) : null;
      if (kept && warningText) {
        // An unchanged answer with a new TL;DR must not discard its newly identified warnings.
        const lines=text=>String(text || '').split('\n').filter(line=>line.startsWith('- '));
        const oldLines=lines(kept.warningText), union=[...new Set([...oldLines,...lines(warningText)])];
        const oldChecks=kept.coachBugBundle?.checks || [];
        const checks=[...new Map([...oldChecks,...(checked.coachBugBundle?.checks || [])].map(row=>[JSON.stringify(row),row])).values()];
        if (union.length>oldLines.length || checks.length>oldChecks.length) {
          const footer=['**Check before making these changes**',...union.slice(0,40)].join('\n');
          kept={...kept,answer:[guarded.answer,footer].filter(Boolean).join('\n\n'),warningText:footer,
            coachBugBundle:{...kept.coachBugBundle,checks:byImportance(checks).slice(0,16)},metadata:coachCheckMetadata(footer,'')};
        }
      }
      const coachBugBundle = (kept || checked).coachBugBundle;
      const baseAnswer=kept?.answer || [guarded.answer,warningText].filter(Boolean).join('\n\n');
      guarded={...guarded,answer:coachBugBundle?.checks?.length ? baseAnswer.replace(/\b(?:this(?: change| swap| replacement)?|it) is a straight upgrade\b/gi,
        'Check the trade-offs before treating this as an upgrade') : baseAnswer};
      coachCheck = kept ? kept.metadata : coachCheckMetadata(warningText,coachPlanIdentity(changes));
      const verificationPreview = formatVerificationPreview(coachBugBundle?.checks);
      if (verificationPreview) guarded.summary=verificationPreview;
      coachFields = { coachBugBundle, ...(verificationPreview ? {verificationPreview} : {}), ...(importedAt ? { importedAt } : {}) };
    }
    const record = {
      questionId: cleanId,
      feature,
      title: String(payload.title || asked || `PoE2 Answer (${cleanId})`).trim().split(/\r?\n/)[0].slice(0, 80),
      answer: guarded.answer,
      tldr: String(guarded.summary || guarded.answer.split(/\r?\n/).find(line => line.trim()) || '').slice(0, 170),
      zone: String(payload.zone || '').trim().replace(/^Optional zone name$/i, '') || q.zone || '',
      characterName: (q.characterName && String(q.characterName).trim()) || (payload.characterName !== undefined ? payload.characterName : null),
      ...coachFields,
      league: q.league || null,
      agentName: String(payload.agentName || 'Local AI Agent').trim(),
      saveToKb: payload.saveToKb !== false,
      answeredAt: answeredAtIso,
      answerRevision: nextRevision,
      answerSource: incomingSource,
      ...(incomingMtimeMs > 0 ? { sourceMtimeMs: incomingMtimeMs } : {}),
    };

    // The same answer sent again, for example as a file and over the API, is not delivered twice.
    if (q.status === 'answered' && isSameAnswer(q.answer, record, payload)) {
      // The newest file's time is kept, so that an older sibling (.md/.json) can never replace the answer.
      if (incomingMtimeMs > (Number(q.answer.sourceMtimeMs) || 0)) {
        q.answer.sourceMtimeMs = incomingMtimeMs;
        saveQuestion(found.jsonPath, q);
      }
      return q.answer;
    }

    q.status = 'answered';
    q.answeredAt = record.answeredAt;
    q.answerRevision = nextRevision;
    q.answerSource = incomingSource;
    q.answer = record;
    if (coachCheck) q.coachCheck = coachCheck;
    saveQuestion(found.jsonPath, q);

    this.emit('answer', record);
    return record;
  }

  _reportProblem({ fullPath, name, mtimeMs }, feature, { message, detail }) {
    if (Date.now() - mtimeMs < SETTLE_MS || this.answerProblems.get(fullPath)?.mtimeMs === mtimeMs) return;
    const label = AGENT_FEATURES[normalizeFeatureKey(feature)].label;
    this.answerProblems.set(fullPath, { mtimeMs, feature, message: `${label}: your agent's answer file ${fullPath} cannot be used. ${message}` });
    try {
      const lines = [`PoE2 Companion cannot use ${name}. ${message}`, detail, 'Fix the file and save it again.'];
      fs.writeFileSync(`${fullPath}.error.txt`, `${lines.filter(Boolean).join('\n')}\n`, 'utf8');
    } catch { /* the warning in the app still says it */ }
  }

  _clearProblem(fullPath) {
    this.answerProblems.delete(fullPath);
    try { fs.rmSync(`${fullPath}.error.txt`, { force: true }); } catch { /* only a note */ }
  }

  scanAnswersFolder() {
    const delivered = [];
    const { questionsDirs, answersDirs } = this._watchedDirs();
    const candidates = [];
    for (const answersDir of answersDirs) {
      let entries;
      try {
        entries = fs.readdirSync(answersDir);
      } catch {
        continue;
      }

      for (const name of entries) {
        if (name.endsWith('.tmp') || name.startsWith('.')) continue;
        const origExt = path.extname(name);
        const ext = origExt.toLowerCase();
        if (ext !== '.json' && ext !== '.md' && ext !== '.txt') continue;

        const fullPath = path.join(answersDir, name);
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
        candidates.push({ fullPath, name, baseId, mtimeMs: st.mtimeMs, mtimeKey });
      }
    }

    // Process newest answer files first so when both <id>.json and <id>.md exist,
    // only the latest file wins and older sibling files are marked processed without reverting it!
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));

    let knownIds = null;
    for (const cand of candidates) {
      // A file is only marked as handled once it is. One whose question is not reachable, that is locked or half
      // written is looked at again.
      // For Windows capitals make no difference in a file name.
      knownIds ||= new Map(questionsDirs.flatMap((dir) => { try { return fs.readdirSync(dir); } catch { return []; } }).map((name) => [name.toLowerCase(), name]));
      const id = knownIds.get(cand.baseId.toLowerCase());
      if (!id) continue;
      let q = null;
      try {
        q = this._findQuestionRecord(id, questionsDirs)?.meta;
        if (!q) continue;
        if (cand.mtimeMs > deliveredUpTo(q)) {
          const payload = readAnswerFile(cand.fullPath, id);
          const rec = this.recordAnswer(id, { ...payload, source: 'file', sourceMtimeMs: cand.mtimeMs }, questionsDirs);
          if (rec.answerRevision > Number(q.answerRevision || 0)) delivered.push(rec);
        }
        this.processedFiles.add(cand.mtimeKey);
        this._clearProblem(cand.fullPath);
      } catch (err) {
        if (err.isAnswerProblem) this._reportProblem(cand, q.feature, err);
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
