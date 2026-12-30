const api = window.poe2Overlay;

const state = {
  apiBase: 'http://127.0.0.1:4829',
  localApiToken: '',
  clientConfig: null,
  hubSettings: null,
  providers: [],
  providerModelsCache: {},
  agentInstructions: null,
  allCampaignZones: [],
  extraBosses: [],
  guideSubTab: 'zones',
  verisiumDialogueStatus: null,
  eventSource: null,
  currentZone: null,
  currentZoneGuide: null,
  currentZoneKbEntries: [],
  currentZoneUnconfirmed: false, // entered while the log had not confirmed who is playing
  previewZone: null,
  previewZoneReqSeq: 0,
  showConnectedZones: false,
  autoCharacter: null,
  characterSeen: false,
  modalOpen: false,
  legalStatus: null,
  tutorialOpen: false,
  tutorialSlideIdx: 0,
  hudEditMode: false,
  activeTab: 'ask',
  askAttachments: {
    itemText: '',
    screenshotBase64: null,
    screenshots: [],
    audioBase64: null,
    audioMimeType: 'audio/webm',
    audioDurationSec: 0,
  },
  liveDictation: {
    active: false,
    seq: 0,
    mode: null,
    phase: 'idle',
    countdownRemaining: 0,
    countdownTimer: null,
    readyFlashTimer: null,
    connectionReady: false,
    pendingFallback: false,
    recording: null, // the dictation whose words are not in its question yet
    finishPromise: null,
    pc: null,
    dc: null,
    stream: null,
    audioCtx: null,
    rafId: null,
    abortCtrl: null,
    connectTimer: null,
    maxDurationTimer: null,
    baseText: '',
    lastRenderedText: '',
    lastDictatedText: '',
    items: new Map(),
    itemOrder: [],
  },
  askInFlight: false,
  askDraftId: 1, // the question in the composer, see startNewAskDraft
  zoneReqSeq: 0,
  ninjaReqSeq: 0, // shared by the overview and the search: only the newest request may fill the tab
  priceParseSeq: 0,
  ritualEditVersion: 0,
  priceSearchSeq: 0,
  priceAutoSeq: 0,
  priceRequests: null, // the AbortController of everything running for the item and league on screen
  priceAutoEligible: false,
  priceManualTouched: false,
  priceAutoTradeUrl: null,
  priceAutoResult: null,
  priceAutoAction: null,
  priceRawText: '',
  priceSaleEntries: new Map(),
  priceSaleSummary: null,
  ninjaSearchResults: null,
  ninjaSearchTimer: null,
  lastAskQA: null,
  parsedItem: null,
  waystoneVerdictBy: '', // the danger filter that the verdict on screen comes from
  tradeDataMissing: false, // the item on screen came before Trade's list of modifiers
  ninjaPriceMissing: false, // and before its poe.ninja price
  priceLookupAgain: null,
  lastTradeUrl: null,
  whisperHideTimer: null,
  activeWhisper: null,
  waitingWhispers: [], // came in while another whisper was on screen
  regexInc: [],
  regexExc: [],
  zoneHudManualMinimized: false,
  zoneHudAutoMinimized: false,
  zoneHudPanelOverride: false,
  bossHudDrawer: {
    encounterKey: '',
    open: false,
    openAttackId: '',
  },
  ninjaCategories: [],
  ninjaActiveCategory: 'Currency',
  ninjaData: null,
  appVersion: '',
  latestRelease: null,
};

const $ = (id) => document.getElementById(id);

// The log takes private data out of an error text first and shortens it afterwards, so it needs the text uncut.
// The limit only keeps a runaway message out.
const MAX_LOGGED_TEXT = 4000;

function logAction(source, action, detail = null) {
  const sent = typeof detail === 'string' ? detail.slice(0, MAX_LOGGED_TEXT) : detail;
  try { api?.logAction?.(source, action, sent); } catch { /* ignore */ }
}

// An answer can arrive late: for another character, item, tab or filter. Of each kind only the newest request may
// change what is on screen.
const newestTickets = {};
function takeTicket(kind) {
  const ticket = (newestTickets[kind] || 0) + 1;
  newestTickets[kind] = ticket;
  return () => newestTickets[kind] === ticket;
}

// Some answers of the main process are the saved settings alone, without what it works out from them.
const WORKED_OUT_CONFIG_FIELDS = [
  'autoStartSupported', 'guideOffline', 'guideVisits', 'poe2WasdDetected', 'effectivePriceCheckHotkey', 'effectivePriceCheckHotkeyDisplay',
  'effectiveHotkeys', 'effectiveHotkeyDisplays', 'hotkeyErrors',
];
function adoptClientConfig(next) {
  if (!next) return state.clientConfig;
  const known = state.clientConfig || {};
  state.clientConfig = { ...next };
  for (const field of WORKED_OUT_CONFIG_FIELDS) {
    if (next[field] === undefined && known[field] !== undefined) state.clientConfig[field] = known[field];
  }
  renderAskPobToggle();
  return state.clientConfig;
}

async function saveClientConfig(patch) {
  return adoptClientConfig(await api.saveClientConfig(patch));
}

const DEFAULT_HOTKEYS = {
  itemAsk: 'Alt+Q',
  screenAsk: 'Alt+S',
  bothAsk: 'Alt+A',
  priceCheck: 'CommandOrControl+D',
  drawer: 'Alt+H',
  connectedZones: 'Alt+C',
  toggleZoneMinimize: 'Alt+Z',
  editHud: 'Alt+L',
};

// The key that really works for an action. It can differ from the saved one, because the main process picks others for
// players who move with WASD.
function getEffectiveHotkey(action, cfg = state.clientConfig) {
  return cfg?.effectiveHotkeys?.[action] || (action === 'priceCheck' && cfg?.effectivePriceCheckHotkey)
    || cfg?.hotkeys?.[action] || DEFAULT_HOTKEYS[action];
}

function formatHotkey(accelerator) {
  return String(accelerator || '').replace(/CommandOrControl/gi, 'Ctrl');
}

function getHotkeyDisplay(action, cfg = state.clientConfig) {
  return cfg?.effectiveHotkeyDisplays?.[action] || (action === 'priceCheck' && cfg?.effectivePriceCheckHotkeyDisplay)
    || formatHotkey(getEffectiveHotkey(action, cfg));
}

// "{itemAsk}" stands for the key of that action.
function nameHotkeys(text, format = (display) => display) {
  return String(text || '').replace(/\{(\w+)\}/g, (all, action) => (DEFAULT_HOTKEYS[action] ? format(getHotkeyDisplay(action)) : all));
}

window.addEventListener('error', (e) => {
  logAction('error', 'window:error', `${e.message || 'Unknown error'} @ ${e.filename || ''}:${e.lineno || 0}`);
});
window.addEventListener('unhandledrejection', (e) => {
  logAction('error', 'window:unhandledrejection', String(e?.reason?.message || e?.reason || 'Unhandled rejection'));
});

function getRendererDiagState() {
  const buildInfo = window.POE2_BUILD_COACH_BRIDGE?.getBuildInfo?.() || null;
  return {
    activeTab: state.activeTab || 'ask',
    guideSubTab: state.guideSubTab || 'zones',
    currentZone: state.currentZone || null,
    currentZoneGuideName: state.currentZoneGuide?.name || null,
    askCoachMode: Boolean(state.askCoachMode),
    characterName: state.autoCharacter?.name || buildInfo?.characterName || null,
    selectedMainSkills: Array.isArray(buildInfo?.selectedMainSkills) ? buildInfo.selectedMainSkills : [],
    maxSupportTier: Number(buildInfo?.maxSupportTier || 0),
    league: state.hubSettings?.poe2League || 'Conquerors of Wraeclast',
    aiMode: state.hubSettings?.aiMode || 'agent-inbox',
    aiProvider: state.hubSettings?.aiProvider || 'gemini',
  };
}

// The same rules as getVerisiumScopeKey and readVerisiumScope in verisium-tracker.js.
function getActiveVerisiumScopeKey(characterName = '') {
  const toKey = (value) => String(value || '').trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_');
  const lg = toKey(state.hubSettings?.poe2League || 'Conquerors of Wraeclast') || 'default';
  const chName = characterName || (state.clientConfig?.guideOffline && getLoadedBuildCharacterName()) || getShownCharacterName() || 'all';
  return `${lg}|${toKey(chName) || 'all'}`;
}

function savedVerisiumProgress(scopeKey) {
  if (scopeKey.endsWith('|all') && state.characterSeen && pendingLogin()) return {};
  const byScope = state.clientConfig?.verisiumProgressByScope || {};
  const scoped = byScope[scopeKey] || byScope[scopeKey.replace(/[^a-z0-9_|-]+/g, '_')];
  if (scoped && typeof scoped === 'object') return { ...scoped };
  const legacy = state.clientConfig?.verisiumProgress;
  const records = Object.keys(byScope).length === 0 && legacy && typeof legacy === 'object' ? { ...legacy } : {};
  if (state.clientConfig?.legacyVaultOwner === scopeKey.split('|').pop() && legacy?.v_a4_vault) records.v_a4_vault = legacy.v_a4_vault;
  else if (!scopeKey.endsWith('|all')) delete records.v_a4_vault;
  return records;
}

function getVerisiumProgress(scopeKey = getActiveVerisiumScopeKey()) {
  let progress = savedVerisiumProgress(scopeKey);
  for (const action of unnamedActions.values()) {
    if (action.scopeKey?.split('|')[0] !== scopeKey.split('|')[0]) continue;
    if (action.onlyOwner && getShownCharacterName() && action.onlyOwner !== getManualCharKey()) continue;
    if (action.incoming) progress = mergeVerisiumRecords(progress, action.incoming);
    else if (action.reset) delete progress[action.entryId];
    else progress[action.entryId] = { status: action.checked ? 'manual' : 'manual_off', source: 'user' };
  }
  return progress;
}

async function mergeVerisiumProgressAtomic(incoming, explicitScopeKey = '', confirmed = false, onlyOwner = '', historyLevel = 0) {
  const scopeKey = explicitScopeKey || getActiveVerisiumScopeKey();
  if (onlyOwner && !pendingLogin() && onlyOwner !== getManualCharKey()) return getVerisiumProgress(scopeKey);
  if (!confirmed && pendingLogin()) {
    unnamedActions.set(Symbol(), { scopeKey, incoming, onlyOwner, historyLevel, waiting: state.clientConfig.guideLogPending });
    await persistUnnamedActions();
    return getVerisiumProgress(scopeKey);
  }
  if (api.mergeVerisiumProgress) {
    const res = await api.mergeVerisiumProgress({ scopeKey, incoming, session: state.clientConfig?.guideSession });
    adoptClientConfig(res?.clientConfig);
    return res?.progress || getVerisiumProgress(scopeKey);
  }
  const merged = mergeVerisiumRecords(getVerisiumProgress(scopeKey), incoming);
  const byScope = { ...(state.clientConfig?.verisiumProgressByScope || {}), [scopeKey]: merged };
  await saveClientConfig({ verisiumProgressByScope: byScope });
  return merged;
}

async function toggleVerisiumEntryAtomic(entryId, checked, { reset = false, scopeKey = getActiveVerisiumScopeKey(), confirmed = false } = {}) {
  if (!confirmed && pendingLogin() && scopeKey === getActiveVerisiumScopeKey()) {
    const undo = reset || checked === null;
    if (undo) {
      for (const [key, action] of unnamedActions) {
        if (action.scopeKey?.split('|')[0] === scopeKey.split('|')[0] && action.entryId === entryId) unnamedActions.delete(key);
      }
    }
    if (!undo || savedVerisiumProgress(scopeKey)[entryId]?.status === 'manual_off') {
      unnamedActions.set(Symbol(), { scopeKey, entryId, checked, reset: undo, waiting: state.clientConfig.guideLogPending });
    }
    await persistUnnamedActions();
    return getVerisiumProgress(scopeKey);
  }
  if (api.toggleVerisiumEntry) {
    const res = await api.toggleVerisiumEntry({ scopeKey, entryId, checked: reset ? null : checked, reset });
    adoptClientConfig(res?.clientConfig);
    return res?.progress || getVerisiumProgress(scopeKey);
  }
  const cur = getVerisiumProgress(scopeKey);
  if (reset || checked === null) {
    delete cur[entryId];
  } else {
    cur[entryId] = checked
      ? { status: 'manual', source: 'user', evidence: 'Marked unlocked by you', updatedAt: new Date().toISOString() }
      : { status: 'manual_off', source: 'user', evidence: "Unchecked by you (won't auto-recheck)", updatedAt: new Date().toISOString() };
  }
  const byScope = { ...(state.clientConfig?.verisiumProgressByScope || {}), [scopeKey]: cur };
  await saveClientConfig({ verisiumProgressByScope: byScope });
  return cur;
}

function renderZoneDialogueWarning() {
  const wrap = $('zone-dialogue-warning');
  if (!wrap) return;
  const st = state.verisiumDialogueStatus;
  const shouldShow = Boolean(st && st.found && st.enabled === false && !state.zoneDialogueWarningHidden);
  wrap.classList.toggle('hidden', !shouldShow);
  if (!shouldShow) {
    $('zone-dialogue-warn-detail')?.classList.add('hidden');
  }
  if (typeof reconcileHudHoverPassthrough === 'function') reconcileHudHoverPassthrough();
}

function applyVerisiumDialogueStatus(status) {
  if (!status || !status.ok) return false;
  const prevTs = Number(state.verisiumDialogueStatus?.checkedAt || 0);
  const nextTs = Number(status.checkedAt || Date.now());
  if (prevTs && nextTs < prevTs) return false;
  state.verisiumDialogueStatus = { ...status, checkedAt: nextTs };
  renderZoneDialogueWarning();
  return true;
}

async function refreshVerisiumDialogueStatus({ rerender = true } = {}) {
  if (!api.getVerisiumDialogueStatus) return null;
  try {
    const status = await api.getVerisiumDialogueStatus();
    if (applyVerisiumDialogueStatus(status) && rerender && state.activeTab === 'guide' && state.guideSubTab === 'verisium') {
      renderPoE2GuideView();
    }
    return state.verisiumDialogueStatus;
  } catch {
    return null;
  }
}

const VERISIUM_ZONE_TO_ID = {
  'the grim tangle': 'v_a1_grim_tangle',
  'grim tangle': 'v_a1_grim_tangle',
  'hunting grounds': 'v_a1_hunting_grounds',
  'the hunting grounds': 'v_a1_hunting_grounds',
  'ogham farmlands': 'v_a1_ogham_farmlands',
  'lost catacombs': 'v_a1_vault',
  'the lost catacombs': 'v_a1_vault',
  'the bone pits': 'v_a2_bone_pits',
  'bone pits': 'v_a2_bone_pits',
  'keth': 'v_a2_keth',
  'deshar': 'v_a2_deshar',
  'skull of the titan': 'v_a2_vault',
  'cave mouth': 'v_a2_vault',
  'jungle ruins': 'v_a3_jungle_ruins',
  'the venom crypts': 'v_a3_venom_crypts',
  'venom crypts': 'v_a3_venom_crypts',
  'the azak bog': 'v_a3_azak_bog',
  'azak bog': 'v_a3_azak_bog',
  'mystic refuge': 'v_a3_vault',
  'isle of kin': 'v_a4_isle_of_kin',
  'whakapanu island': 'v_a4_whakapanu',
  'kedge bay': 'v_a4_kedge_bay',
  'shrike island': 'v_a4_shrike_island',
  "plunder's point": 'v_a4_vault',
  'deserted post': 'v_a4_vault',
};
const VERISIUM_STATUS_RANK = { missing: 0, visited: 1, nearby: 2, expedition: 2, auto: 3, verified: 4, manual: 5, manual_off: 6 };

function mergeVerisiumRecords(baseMap, incomingMap) {
  const next = { ...(baseMap || {}) };
  for (const [id, rec] of Object.entries(incomingMap || {})) {
    if (!rec || !rec.status) continue;
    const prev = next[id];
    const prevRank = VERISIUM_STATUS_RANK[prev?.status || 'missing'] ?? 0;
    const nextRank = VERISIUM_STATUS_RANK[rec.status] ?? 0;
    const manualPair = prevRank >= VERISIUM_STATUS_RANK.manual && nextRank >= VERISIUM_STATUS_RANK.manual;
    const elapsed = Date.parse(rec.updatedAt) - Date.parse(prev?.updatedAt);
    const useTime = manualPair && Number.isFinite(elapsed) && elapsed !== 0;
    if (useTime ? elapsed > 0 : nextRank >= prevRank) {
      next[id] = { ...(prev || {}), ...rec, updatedAt: rec.updatedAt || new Date().toISOString() };
    }
  }
  return next;
}

function downscaleImageDataUrl(rawUrl, maxW = 1400) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = img.width > maxW ? maxW / img.width : 1;
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.84));
      } catch {
        resolve(rawUrl);
      }
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderCleanMarkdown(md) {
  // A star between numbers is a multiplication sign: emphasis has to stand like a quoted word.
  const withEmphasis = (text) => escapeHtml(text)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s([{;>"'“‘«—–/-])\*(?=[^\s*])([^*\n]*[^\s*])\*(?=$|[\s)\]}.,:;!?"'”’»…—–/&<-])/g, '$1<em>$2</em>');
  const formatInline = (text) => {
    // Code, links, line breaks and escaped signs are set aside, so that nothing in them is read as emphasis.
    const kept = [];
    const keep = (html) => `\uE000${kept.push(html) - 1}\uE001`;
    const restore = (html) => html.replace(/\uE000(\d+)\uE001/g, (_, i) => restore(kept[i]));
    const rest = text.replace(
      /\\([\\`*_{}[\]()#+.!|<>~-])|(`{1,3})([^`\n]+)\2|!?\[([^\]\n]{0,300})\]\((https?:\/\/[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"\n]*")?\)|<br\s*\/?>/gi,
      (_, sign, _ticks, code, label, url) => {
        if (sign) return keep(escapeHtml(sign));
        if (code) return keep(`<code class="md-code">${escapeHtml(code.trim())}</code>`);
        if (url) return keep(`<a href="#" class="md-link" data-open-external="${escapeHtml(url)}" title="${escapeHtml(url)}">${withEmphasis(label.replace(/[\\`]/g, '').trim() || url)}</a>`);
        return keep('<br/>');
      },
    );
    return restore(withEmphasis(rest));
  };
  const splitTableRow = (line) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim());
  const isTableRule = (line = '') => line.includes('|') && splitTableRow(line).every((cell) => /^:?-+:?$/.test(cell));

  const normalized = String(md || '')
    .replace(/[\uE000\uE001]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/([.!?—])\s+(\d+\.\s+\*\*[^*\n]+\*\*)/g, '$1\n\n$2')
    .replace(/([.!?:—])\s+(-\s+\*\*[^*\n]+\*\*)/g, '$1\n$2');
  const lines = normalized.split('\n');
  const blocks = [];
  let para = [];
  let quote = [];
  let listType = null;
  let listItems = [];
  let listStart = 1;
  // The numbered steps so far, which go on after sub-points. Some answers number every step "1.".
  let steps = { shown: 0, written: 0 };

  const flushPara = () => {
    if (para.length) blocks.push(`<p class="md-p">${para.map(formatInline).join('<br/>')}</p>`);
    para = [];
    if (quote.length) blocks.push(`<blockquote class="md-quote">${quote.map(formatInline).join('<br/>')}</blockquote>`);
    quote = [];
  };
  const flushList = () => {
    if (!listItems.length) return;
    const tag = listType === 'ol' ? 'ol' : 'ul';
    const cls = listType === 'ol' ? 'md-list md-ol' : 'md-list';
    const start = listType === 'ol' && listStart !== 1 ? ` start="${listStart}"` : '';
    blocks.push(`<${tag} class="${cls}"${start}>${listItems.map((it) => `<li>${formatInline(it)}</li>`).join('')}</${tag}>`);
    listType = null;
    listItems = [];
  };
  const pushBlock = (html) => {
    flushPara();
    flushList();
    blocks.push(html);
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }
    const ulMatch = line.match(/^(?:[-*•])\s+(.+)$/);
    const olMatch = line.match(/^(\d{1,9})[.)]\s+(.+)$/);
    const isRuler = /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line);
    if (isRuler || (!ulMatch && !olMatch && !/^\s{2,}/.test(lines[i]))) steps = { shown: 0, written: 0 };

    const fence = line.match(/^(`{3,}|~{3,})[^`]*$/);
    if (fence) {
      const code = [];
      while (++i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i]);
      pushBlock(`<pre class="md-pre">${escapeHtml(code.join('\n'))}</pre>`);
      continue;
    }
    if (line.includes('|') && isTableRule(lines[i + 1])) {
      const head = splitTableRow(line);
      if (head.length === splitTableRow(lines[i + 1]).length) {
        const rows = [];
        for (i += 2; i < lines.length && lines[i].includes('|'); i += 1) rows.push(splitTableRow(lines[i]));
        i -= 1;
        // What a row has too much stays readable in its last cell.
        const cells = (tag, row) => `<tr>${head.map((_, c) => `<${tag}>${formatInline(c === head.length - 1 ? row.slice(c).join(' | ') : row[c] || '')}</${tag}>`).join('')}</tr>`;
        pushBlock(`<div class="md-table-wrap"><table class="md-table"><thead>${cells('th', head)}</thead><tbody>${rows.map((row) => cells('td', row)).join('')}</tbody></table></div>`);
        continue;
      }
    }
    if (isRuler) {
      pushBlock('<hr class="md-hr"/>');
      continue;
    }
    const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      pushBlock(`<div class="md-heading">${formatInline(headingMatch[1].replace(/\s#+$/, ''))}</div>`);
      continue;
    }
    if (ulMatch) {
      flushPara();
      if (listType && listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(ulMatch[1]);
      continue;
    }
    if (olMatch) {
      flushPara();
      if (listType && listType !== 'ol') flushList();
      const written = Number(olMatch[1]);
      if (listType !== 'ol') listStart = written === 1 && steps.written === 1 ? steps.shown + 1 : written;
      listType = 'ol';
      listItems.push(olMatch[2]);
      steps = { shown: listStart + listItems.length - 1, written };
      continue;
    }
    flushList();
    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      if (para.length) flushPara();
      quote.push(quoteMatch[1]);
      continue;
    }
    if (quote.length) flushPara();
    para.push(line);
  }
  flushPara();
  flushList();
  return blocks.join('');
}

function renderGroundingHtml(answer = {}) {
  return window.POE2_GROUNDING_LINKS.renderHtml(document, answer);
}

async function localFetch(endpoint, opts = {}) {
  const res = await fetch(`${state.apiBase}${endpoint}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(state.localApiToken ? { 'x-poe2-local-token': state.localApiToken } : {}),
      ...(opts.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || `HTTP ${res.status}`);
    error.status = res.status;
    error.code = data.code || '';
    error.rateLimit = data.rateLimit;
    error.tradeUrl = data.tradeUrl;
    throw error;
  }
  return data;
}

function showToast(title, detail = '') {
  const stack = $('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<div class="toast-title">${escapeHtml(title)}</div>${detail ? `<div class="muted">${escapeHtml(detail)}</div>` : ''}`;
  stack.prepend(el);
  while (stack.children.length > 4) {
    stack.lastElementChild?.remove();
  }
  setTimeout(() => el.remove(), 5500);
  return el;
}

// The main process reports a failed copy by returning false.
async function copyText(text) {
  let copied = false;
  try { copied = (await api.copyClipboard(text)) !== false; } catch { /* reported below */ }
  if (!copied) showToast('Could Not Copy', 'Windows did not accept the copy. Another program may be using the clipboard. Try again.');
  return copied;
}

// Copy the message itself, without timestamps, controls or simulation receipts.
function addMessageCopyButtons(thread, messages) {
  thread.querySelectorAll('.coach-msg-meta').forEach((header, i) => {
    const text = messages[i]?.text;
    if (!text) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chat-copy';
    button.setAttribute('aria-label', 'Copy message');
    button.dataset.label = 'Copy';
    button.title = 'Copy message';
    button.addEventListener('click', async () => {
      if (!await copyText(text)) return;
      button.dataset.label = 'Copied';
      setTimeout(() => { button.dataset.label = 'Copy'; }, 1400);
    });
    header.appendChild(button);
  });
}

// Returns whether the browser took the link.
async function openExternalLink(url) {
  let isOpened = false;
  try { isOpened = (await api.openExternal(url)) !== false; } catch { /* reported below */ }
  if (!isOpened) showToast('Web Page Not Opened', 'Windows did not open the page in your browser. Try again, or check your default browser in the Windows settings.');
  return isOpened;
}

function flashButtonFeedback(btn, label, { isError = false, durationMs = 1800, restoreLabel = '' } = {}) {
  if (!btn) return;
  if (restoreLabel) {
    btn.dataset.origLabel = restoreLabel;
  } else if (!btn.dataset.origLabel) {
    btn.dataset.origLabel = btn.textContent;
  }
  const orig = btn.dataset.origLabel;
  if (btn._feedbackTimer) clearTimeout(btn._feedbackTimer);
  btn.textContent = label;
  btn.classList.remove('btn-feedback-ok', 'btn-feedback-err');
  btn.classList.add(isError ? 'btn-feedback-err' : 'btn-feedback-ok');
  btn._feedbackTimer = setTimeout(() => {
    btn.textContent = orig;
    btn.classList.remove('btn-feedback-ok', 'btn-feedback-err');
    delete btn._feedbackTimer;
  }, durationMs);
}

function updateActiveProviderPill() {
  const pill = $('active-provider-pill');
  const s = state.hubSettings;
  if (!s) return;
  if (s.aiMode !== 'api') {
    pill.textContent = '🤖 Local Agent Inbox (No API Key)';
    pill.style.borderColor = 'rgba(104, 211, 136, 0.55)';
    pill.style.color = '#9df0b3';
    return;
  }
  const prov = state.providers.find((p) => p.id === s.aiProvider);
  const badge = prov?.badge || s.aiProvider;
  if (s.apiKeyReady) {
    pill.textContent = `AI: ${badge} · ${s.aiModel}`;
    pill.style.borderColor = 'rgba(104, 211, 136, 0.5)';
    pill.style.color = '#9df0b3';
  } else {
    pill.textContent = `🔑 Set Up AI Key (${badge})`;
    pill.style.borderColor = 'rgba(240, 195, 92, 0.7)';
    pill.style.color = '#f5d48e';
  }
}

// Every settings answer from the hub also lists the Agent Inbox folders that cannot be used right now.
function applyHubSettings({ settings, agentInboxWarnings = [] } = {}) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return;
  const warnings = Array.isArray(agentInboxWarnings) ? agentInboxWarnings : [];
  const previousLeague = state.hubSettings?.poe2League;
  const wasBrowserOnly = state.hubSettings?.tradeBrowserOnlyMode === true;
  state.hubSettings = settings;
  if (typeof window !== 'undefined') void window.POE2_TRADE_ADVISER?.onLeagueChanged?.();
  fillField('set-trade-browser-only', settings.tradeBrowserOnlyMode === true);
  updatePriceBrowserModeControls();
  if (wasBrowserOnly !== (settings.tradeBrowserOnlyMode === true) && state.parsedItem) {
    startPriceLookup();
    clearAutoPriceCard();
    clearTradeResults();
    if ($('price-search-btn')) $('price-search-btn').disabled = false;
    if ($('price-search-status')) $('price-search-status').textContent = settings.tradeBrowserOnlyMode === true
      ? '“Use the trade website only on this PC” is on. Select Prepare Trade link to prepare an official link.' : '';
  }
  followSettingsLeague();
  if (previousLeague && previousLeague !== settings.poe2League) {
    buildAdvisor?.onSettingsChanged?.({ leagueChanged: true, league: settings.poe2League });
  }
  updateActiveProviderPill();
  if ($('build-goal-mode-select')) $('build-goal-mode-select').value = settings.goalTriageMode || 'math';
  const box = $('agent-inbox-warnings');
  if (!box) return;
  box.textContent = warnings.map(w => w?.message).filter(Boolean).join('\n');
  box.classList.toggle('hidden', !box.textContent);
}

// Requests that read and save the settings can overlap. Saves go out one after the other, and what was read while a
// save was under way may be older than what the save returned.
let hubSettingsSaves = Promise.resolve();
let hubSettingsSaved = 0;

function saveHubSettings(patch, endpoint = '/api/settings') {
  // A direct save may still be discovering local models before joining this queue.
  if (patch.aiMode !== undefined || patch.apiKeys) takeTicket('ai-direct-save');
  const saving = hubSettingsSaves
    .then(() => localFetch(endpoint, { method: 'POST', body: JSON.stringify(patch) }))
    .then((res) => {
      hubSettingsSaved += 1;
      applyHubSettings(res);
      return res;
    });
  hubSettingsSaves = saving.catch(() => {});
  return saving;
}

async function refreshHubSettings() {
  const isNewest = takeTicket('hub-settings');
  const savedBefore = hubSettingsSaved;
  const res = await localFetch('/api/settings');
  let running;
  do {
    running = hubSettingsSaves;
    await running;
  } while (running !== hubSettingsSaves);
  if (isNewest() && savedBefore === hubSettingsSaved) applyHubSettings(res);
  return res;
}

// ==========================================
// AUTO CHARACTER & BUILD CONTEXT
// ==========================================
function getEffectiveBuildContext() {
  const parts = [];
  const ch = state.autoCharacter || state.clientConfig?.autoCharacter;
  if (ch) {
    const segs = [];
    if (ch.name) segs.push(ch.name);
    if (ch.level && ch.className) segs.push(`Lv ${ch.level} ${ch.className}`);
    else if (ch.level) segs.push(`Lv ${ch.level}`);
    if (ch.furthestAct) segs.push(ch.furthestAct);
    if (segs.length) parts.push(`${segs.join(' · ')}${state.autoCharacterUnverified ? ' (last seen, not confirmed since the last login)' : ''}`);
  }
  if (state.clientConfig?.buildCard) parts.push(state.clientConfig.buildCard);
  return parts.join(' | ');
}

function getTradeAdviserLeague() {
  const checked = value => typeof value === 'string' && value.trim() && value.trim().toLowerCase() !== 'unknown' ? value.trim() : null;
  const active = state.autoCharacter;
  const confirmed = state.autoCharacterUnverified !== true &&
    (active?.identityConfirmed === true || active?.characterConfidence === 'confirmed');
  return (confirmed && checked(active?.league)) || checked(state.hubSettings?.poe2League) || 'Conquerors of Wraeclast';
}

function renderAutoCharacterStrip() {
  if (typeof window !== 'undefined') void window.POE2_TRADE_ADVISER?.onLeagueChanged?.();
  const askEl = $('ask-char-banner');
  const setEl = $('settings-auto-char');
  const text = getEffectiveBuildContext();
  if (state.autoCharacterUnverified) {
    const known = Boolean(state.autoCharacter?.name);
    if (askEl) {
      askEl.textContent = known ? `Character: ${text}` : 'No character confirmed yet. The PoE2 log names yours at its next level-up.';
      askEl.classList.remove('hidden');
    }
    if (setEl) {
      setEl.textContent = known
        ? `${text}. The PoE2 log names a character only when it levels up. Until then, new zones, rewards and Verisium finds are not saved to it.`
        : 'No character confirmed yet. The PoE2 log names a character only when it levels up.';
    }
    return;
  }
  if (text) {
    askEl.textContent = `Auto-Tracked Character: ${text}`;
    askEl.classList.remove('hidden');
    if (setEl) setEl.textContent = `Auto-Tracked from PoE2: ${text}`;
  } else {
    askEl.classList.add('hidden');
    if (setEl) setEl.textContent = 'Auto-tracks character name, class, level & furthest Act automatically as you play PoE2.';
  }
}

// ==========================================
// HUD LAYOUT (DRAG + RESIZE + PERSISTENCE)
// ==========================================
function applyHudLayout() {
  const layout = state.clientConfig?.hudLayout;
  if (!layout) return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  for (const key of ['zoneGuide', 'whisperBar', 'toastStack']) {
    const el = $(`widget-${key}`);
    const box = layout[key];
    if (!el || !box) continue;
    const width = Math.min(box.width, Math.max(1, vw - 16));
    const height = Math.min(key === 'toastStack' && box.height <= 90 ? 150 : box.height, Math.max(1, vh - 16));
    const left = Math.max(8, Math.min(vw - width - 8, box.x < 0 ? vw + box.x : box.x));
    const top = Math.max(8, Math.min(vh - height - 8, box.y < 0 ? vh + box.y : box.y));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    if (key === 'zoneGuide') {
      const minimized = !state.previewZone && !state.hudEditMode && (state.zoneHudManualMinimized || state.zoneHudAutoMinimized);
      el.classList.toggle('zone-minimized', minimized);
      el.classList.toggle('hud-interactive', minimized);
      const minBtn = $('zone-minimize-btn');
      if (minBtn) {
        minBtn.textContent = minimized ? '+' : '—';
        minBtn.title = nameHotkeys(minimized ? 'Expand Zone Guide ({toggleZoneMinimize})' : 'Minimize to Left Wall ({toggleZoneMinimize})');
      }
      const vTab = $('zone-vertical-tab');
      const vLabel = $('zone-vtab-label');
      if (vTab) vTab.classList.toggle('hidden', !minimized);
      if (minimized) {
        const actText = ($('zone-widget-act')?.textContent || 'GUIDE').trim();
        const hasUpdate = $('zone-update-pill') && !$('zone-update-pill').classList.contains('hidden');
        if (vLabel) vLabel.textContent = `${hasUpdate ? '⬆ ' : ''}${actText} · GUIDE`;
        const dockY = Math.max(135, Math.min(vh - 210, top));
        el.style.left = '0px';
        el.style.top = `${dockY}px`;
        el.style.width = '24px';
        el.style.minWidth = '24px';
        el.style.maxWidth = '24px';
        el.style.height = 'auto';
        el.style.maxBlockSize = '';
        el.style.maxHeight = '210px';
      } else {
        el.style.width = `${width}px`;
        el.style.minWidth = '0';
        el.style.maxWidth = '';
        el.style.maxHeight = box.heightSet ? `${height}px` : 'none';
        el.style.maxBlockSize = box.heightSet ? '' : `${Math.max(1, vh - top - 8)}px`;
      }
    } else {
      el.style.width = `${width}px`;
      // 90 is what moving the empty notification area used to store. It would cut messages off.
      el.style.maxHeight = `${height}px`;
    }
  }
}

// Moving keeps the size: a widget is as high as its present content, which says nothing about the next.
async function persistWidgetRect(widgetKey, el, size = null) {
  const rect = el.getBoundingClientRect();
  await saveClientConfig({
    hudLayout: { [widgetKey]: { x: Math.round(rect.left), y: Math.round(rect.top), visible: true, ...size } },
  });
}

let lastHudOverInteractive = false;
let lastHudMouseX = -1;
let lastHudMouseY = -1;

function reconcileHudHoverPassthrough() {
  if (state.hudEditMode || state.modalOpen || state.tutorialOpen) {
    lastHudOverInteractive = false;
    return;
  }
  const elAtPoint = (lastHudMouseX >= 0 && lastHudMouseY >= 0)
    ? document.elementFromPoint(lastHudMouseX, lastHudMouseY)
    : null;
  const overInteractive = Boolean(elAtPoint?.closest?.('.hud-interactive'));
  if (overInteractive !== lastHudOverInteractive) {
    lastHudOverInteractive = overInteractive;
    api.setHoverPassthrough(overInteractive);
  }
}

function initDragAndResize() {
  document.querySelectorAll('.hud-widget').forEach((widget) => {
    const key = widget.dataset.widget;
    const handle = widget.querySelector('.drag-handle');
    const resizer = widget.querySelector('.resize-handle');

    if (handle) {
      handle.addEventListener('mousedown', (e) => {
        if (!state.hudEditMode) return;
        e.preventDefault();
        const startX = e.clientX;
        const startY = e.clientY;
        const rect = widget.getBoundingClientRect();
        const onMove = (mv) => {
          widget.style.left = `${Math.max(4, Math.min(window.innerWidth - 100, rect.left + (mv.clientX - startX)))}px`;
          widget.style.top = `${Math.max(4, Math.min(window.innerHeight - 60, rect.top + (mv.clientY - startY)))}px`;
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          persistWidgetRect(key, widget);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    }

    if (resizer) {
      resizer.addEventListener('mousedown', (e) => {
        if (!state.hudEditMode) return;
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startY = e.clientY;
        const rect = widget.getBoundingClientRect();
        let size = null;
        const onMove = (mv) => {
          const width = Math.max(220, Math.min(760, rect.width + (mv.clientX - startX)));
          const height = Math.max(95, Math.min(620, rect.height + (mv.clientY - startY)));
          widget.style.width = `${width}px`;
          widget.style.maxHeight = `${height}px`;
          widget.style.height = `${height}px`;
          size = { width: Math.round(width) };
          // A drag to the side is only about the width.
          if (Math.abs(mv.clientY - startY) >= 8) size = { ...size, height: Math.round(height), heightSet: true };
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          widget.style.height = '';
          // A height that cuts nothing off is no limit: the next zone can have more to say.
          if (size?.heightSet) size.heightSet = widget.scrollHeight > widget.clientHeight;
          if (size) persistWidgetRect(key, widget, size).catch(() => {}).then(applyHudLayout);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (state.modalOpen || state.hudEditMode || state.tutorialOpen) return;
    lastHudMouseX = e.clientX;
    lastHudMouseY = e.clientY;
    const overInteractive = Boolean(e.target?.closest?.('.hud-interactive'));
    if (overInteractive !== lastHudOverInteractive) {
      lastHudOverInteractive = overInteractive;
      api.setHoverPassthrough(overInteractive);
    }
  });

  document.querySelectorAll('.hud-interactive').forEach((el) => {
    el.addEventListener('mouseenter', () => {
      if (!state.modalOpen && !state.hudEditMode && !state.tutorialOpen) {
        lastHudOverInteractive = true;
        api.setHoverPassthrough(true);
      }
    });
    el.addEventListener('mouseleave', () => {
      if (!state.modalOpen && !state.hudEditMode && !state.tutorialOpen) {
        lastHudOverInteractive = false;
        api.setHoverPassthrough(false);
      }
    });
  });

  document.addEventListener('mousedown', (e) => {
    if (!state.hudEditMode) return;
    if (e.target.closest('.hud-widget') || e.target.closest('#hud-edit-bar')) return;
    setHudEditMode(false);
  });
}

function setHudEditMode(enabled) {
  state.hudEditMode = Boolean(enabled);
  document.body.classList.toggle('hud-edit-mode', state.hudEditMode);
  $('hud-edit-bar').classList.toggle('hidden', !state.hudEditMode);

  if (state.hudEditMode) {
    closeStarterGuide();
    closeModal(true);
    api.setInteractive(true);
    $('widget-zoneGuide').classList.remove('hidden');
    if (!state.currentZoneGuide) loadZoneGuide('Clearfell', { recordVisit: false });
    if (!state.activeWhisper) showWhisperExample();
  } else {
    state.previewZone = null;
    ++state.previewZoneReqSeq;
    if (!state.activeWhisper) $('widget-whisperBar').classList.add('hidden');
    renderZoneGuideWidget();
    api.setInteractive(false);
  }
  // A minimized Zone Guide is shown in full while it is moved and sized.
  applyHudLayout();
}

// ==========================================
// PER-CHARACTER QUEST PROGRESS & SMART ZONE GUIDE
// ==========================================
function getActiveCharKey() {
  if (state.autoCharacterUnverified) return '';
  const ch = state.autoCharacter || state.clientConfig?.autoCharacter;
  return (ch?.name || getLoadedBuildCharacterName() || 'default').trim().toLowerCase() || 'default';
}

function getLoadedBuildCharacterName() {
  const name = window.POE2_BUILD_COACH_BRIDGE?.getBuildInfo?.()?.characterName;
  return isRealCharacterName(name) ? String(name).trim() : '';
}

// The character on screen, or '' if none is known. Without a game log that is the one of the loaded build.
function getShownCharacterName() {
  const ch = state.autoCharacter || state.clientConfig?.autoCharacter;
  return String(ch?.name || getLoadedBuildCharacterName()).trim();
}

function getManualCharKey() {
  if (state.clientConfig?.guideOffline && getLoadedBuildCharacterName()) return getLoadedBuildCharacterName().toLowerCase();
  return getShownCharacterName().toLowerCase() || 'default';
}

function withoutZoneNote(value) {
  return String(value || '').trim().toLowerCase().replace(/\s*\([^)]*\)\s*$/g, '').replace(/\s+/g, ' ').trim();
}

function normalizeZoneKey(value) {
  return withoutZoneNote(value).replace(/^the\s+/, '');
}

// The article counts before it is ignored: "Molten Vault" is a map, "The Molten Vault" a zone of Act 3.
function findCampaignZoneByName(value, zones = state.allCampaignZones || []) {
  const exact = String(value || '').trim().toLowerCase();
  if (!exact) return null;
  const find = (toKey, key) => zones.find((zone) => [zone.name, ...(zone.aliases || [])].some((name) => toKey(name) === key));
  return find((name) => String(name || '').trim().toLowerCase(), exact)
    || find(withoutZoneNote, withoutZoneNote(value))
    || find(normalizeZoneKey, normalizeZoneKey(value)) || null;
}

function actRank(value) {
  const act = String(value ?? '').trim();
  if (/^Endgame\b/i.test(act)) return 99;
  const numeric = act.match(/^(?:Act\s*)?(\d+)$/i);
  return numeric ? Number(numeric[1]) : 0;
}

const CHARACTER_SEEN_STORAGE_KEY = 'poe2_public_character_seen_v1';

// Remembered across restarts: once the log has named a character on this PC, "no character" means that the
// log now belongs to somebody else, not that this is an offline player.
function noteCharacterSeen() {
  if (state.characterSeen) return;
  state.characterSeen = true;
  try { localStorage.setItem(CHARACTER_SEEN_STORAGE_KEY, '1'); } catch { /* ignore */ }
}

// Returns '' when the app cannot read its own version. It never guesses one: a wrong version would offer updates
// that are already installed and mislead bug reports.
async function readAppVersion() {
  try {
    const version = String((await api.getAppVersion?.()) || '').trim();
    if (/^\d+\.\d+/.test(version)) state.appVersion = version;
  } catch { /* stays unknown */ }
  return state.appVersion;
}

function clearZoneState() {
  cancelPendingQuestDwell();
  ++state.zoneReqSeq;
  ++state.previewZoneReqSeq;
  state.lastRecordedZoneKey = null;
  state.previewZone = null;
  state.currentZone = null;
  state.pendingVisits = [];
  state.confirmedClickZone = null;
  state.currentZoneGuide = null;
  state.currentZoneKbEntries = [];
  state.currentZoneUnconfirmed = false;
}

let charactersStartedOver = 0;

// The same name with a lower level is a new character. Nothing the page remembers of the old one may be shown or saved
// again. The main process has put its progress aside, so the saved settings tell what the new one has.
function forgetCharacterProgress(name) {
  charactersStartedOver += 1;
  cancelPendingQuestDwell();
  state.lastRecordedZoneKey = null;
  const cfg = state.clientConfig || {};
  delete cfg.characterProgress?.[String(name).trim().toLowerCase()];
  const owner = getActiveVerisiumScopeKey(name).split('|')[1];
  const owners = [owner, owner.replace(/[^a-z0-9_-]+/g, '_')];
  for (const scope of Object.keys(cfg.verisiumProgressByScope || {})) {
    if (owners.includes(scope.split('|')[1])) delete cfg.verisiumProgressByScope[scope];
  }
  api.getClientConfig?.().then((fresh) => {
    adoptClientConfig(fresh);
    renderZoneGuideWidget();
    renderGuideTabIfOpen();
  }).catch(() => {});
}

function saveAutoCharacter(patch) {
  state.autoCharacter = { ...state.autoCharacter, ...patch };
  api.saveClientConfig({ autoCharacter: state.autoCharacter });
  renderAutoCharacterStrip();
}

// Near the campaign boundary, use actual progress. A high-level character
// can already be mapping when the companion first starts recording visits.
function resistanceAct(character, progress, zoneAct) {
  if (actRank(character?.furthestAct) === 99 || progress?.visitedZones?.some(name => /\bziggurat refuge\b/i.test(name)) || Number(character?.level) >= 80) return 7;
  return Math.min(7, Math.max(actRank(zoneAct), actRank(character?.furthestAct)));
}

function noteReachedAct(act) {
  const cur = state.autoCharacter;
  const rank = actRank(act);
  if (!state.autoCharacterUnverified && cur?.name && rank > 0 && rank > actRank(cur.furthestAct)) {
    saveAutoCharacter({ furthestAct: rank === 99 ? 'Endgame' : `Act ${rank}` });
  }
}

// "Endgame" can come from an earlier version that took a campaign zone for a map. The zones the character has visited
// tell better. One that is not in the guide counts as a map, so nobody loses the mark without a reason.
function correctFurthestAct() {
  const ch = state.autoCharacter;
  if (state.autoCharacterUnverified || !ch?.name || !state.allCampaignZones.length) return;
  const previous = actRank(ch.furthestAct);
  const ranks = (getActiveCharProgress().visitedZones || []).filter((name) => !/\bhideout\b/i.test(name)).map((name) => {
    const zone = findCampaignZoneByName(name);
    return zone ? actRank(zone.progressAct || zone.act) : previous === 99 ? 99 : 0;
  });
  const reached = Math.max(0, ...ranks);
  if (reached > previous) noteReachedAct(reached === 99 ? 'Endgame' : reached);
  // Repair a legacy false label only when a lower-level character has known campaign visits and no Refuge/map evidence.
  else if (previous === 99 && reached > 0 && reached < 99 && Number(ch.level) > 0 && Number(ch.level) < 65) {
    saveAutoCharacter({ furthestAct: `Act ${reached}` });
  }
}

// Only replay explicit choices made since this login. Older anonymous data might belong to another character.
const unnamedActions = new Map();
const guideActionPrefix = Date.now() + '-' + Math.random().toString(36).slice(2);
let guideActionSequence = 0;
const guideActionId = () => guideActionPrefix + '-' + (++guideActionSequence);
const pendingGuideSaves = new Map();
const queuedMoves = () => [...unnamedActions.values()].flatMap(action => action.moves || []);
let loginGeneration = 0;
// The last known character is a read-only starting point until this login is identified.
// Offline builds without a game session still own their manual edits immediately.
function pendingLogin() {
  if (state.clientConfig?.guideOffline && getLoadedBuildCharacterName()) return false;
  return state.autoCharacterUnverified && Boolean(state.clientConfig?.guideSession);
}

async function persistUnnamedActions(click, toggle) {
  const session = state.clientConfig.guideSession;
  try {
    // Snapshot the newest queue before any round trip. Each offset belongs
    // to its original object. Publish only once every earlier click is ready.
    const batch = pendingGuideSaves.get(session) || { pending: 0 };
    pendingGuideSaves.set(session, batch);
    batch.actions = [...unnamedActions.values()];
    const manual = toggle?.patch.manualToggle;
    if ((click && !click.waiting) || (manual && !manual.checked)) {
      const at = Date.now();
      batch.pending++;
      try {
        const offset = await api.guideClickOffset();
        if (click) click.visitOffset = offset ?? click.visitOffset;
        else manual.boundary = toggle.waiting || offset == null ? { session, at } : { session, offset };
      } finally {
        batch.pending--;
      }
    }
    if (batch.pending) return;
    pendingGuideSaves.delete(session);
    // Only outage clicks can cross a log recovery. Main verifies the
    // original session against the recovery before accepting the batch.
    const actions = session === state.clientConfig.guideSession ? batch.actions
      : batch.actions.filter(action => action.waiting || action.moves?.some(move => move.waiting));
    if (!actions.length && batch.actions.length) return;
    const cfg = await saveClientConfig({ guideEdits: { session, actions } });
    if (cfg.guideEdits?.session === cfg.guideSession && cfg.autoCharacter?.identityConfirmed && !pendingLogin()) {
      restoreUnnamedActions();
      await assignUnnamedActions(cfg.autoCharacter.name);
    }
  } catch {
    showToast('Guide Save Failed', 'Windows blocked saving these changes. Try again before closing Companion.');
  }
}

function restoreUnnamedActions() {
  unnamedActions.clear();
  const edits = state.clientConfig?.guideEdits;
  if (!edits || edits.session !== state.clientConfig.guideSession) return;
  for (const action of edits.actions) {
    unnamedActions.set(Symbol(), action);
  }
}

// Replay visits in log order, including towns and optional branches. They
// affect routing even when they cannot advance the main campaign step.
const settledVisits = new Set();
function savedQuestOrder(progress) {
  if (progress?.questProgressOrder) return progress.questProgressOrder;
  return (progress?.visitedZones || []).reduce((order, name) => {
    const zone = findCampaignZoneByName(name);
    return zone?.stepOrder && !zone.isTown && !OPTIONAL_BRANCH_ZONE_KEYS.has(zone.name.toLowerCase())
      ? Math.max(order, zone.stepOrder) : order;
  }, 0);
}
// The same Client.txt visit may be replayed at startup, on logout, or
// after a read interruption. A manual move cancelled its whole dwell.
function cancelledVisit(offset, owner = getActiveCharKey()) {
  const assignment = state.clientConfig.guideAssignment;
  return offset != null && assignment?.owner === owner && assignment.session === state.clientConfig.guideSession
    && assignment.actions.some(action => action.moves?.some(move => move.visitOffset === offset));
}

function replayVisits(base, visits, start = 0, end = visits.length, owner = getActiveCharKey()) {
  const progress = { ...base, visitedZones: [...(base?.visitedZones || [])] };
  progress.questProgressOrder = savedQuestOrder(progress);
  for (let i = start; i < end; i++) {
    const visit = visits[i];
    const guide = findCampaignZoneByName(visit.zone);
    const name = guide?.name || visit.zone;
    progress.visitedZones = [...progress.visitedZones.filter((z) => z !== name), name];
    if (cancelledVisit(visit.offset, owner) || !guide?.stepOrder || guide.isTown || OPTIONAL_BRANCH_ZONE_KEYS.has(name.toLowerCase())) continue;
    const saved = progress.manualStepOrder || progress.questProgressOrder || 0;
    const elapsed = (i + 1 < end ? visits[i + 1].at : visit.endedAt || 0) - visit.at;
    if (saved && !settledVisits.has(visit.offset) && !(visit.at && elapsed >= QUEST_DWELL_MS)) continue;
    if (guide.stepOrder > saved) {
      progress.manualStepOrder = null;
      progress.questProgressOrder = Math.max(progress.questProgressOrder, guide.stepOrder);
    }
  }
  return progress;
}

function visitBoundary(visits, click) {
  if (click.visitOffset != null) {
    const later = visits.findIndex(({ offset }) => offset > click.visitOffset);
    return later < 0 ? visits.length : later;
  }
  // A legacy click may follow several visits to the same zone.
  if (click.zone === '') return 0;
  const index = visits.findLastIndex(({ zone }) => normalizeZoneKey(zone) === normalizeZoneKey(click.zone));
  return index < 0 ? visits.length : index + 1;
}

async function assignUnnamedActions(name, zonesSinceLogin = []) {
  if (!isRealCharacterName(name) || !unnamedActions.size) return;
  const key = name.trim().toLowerCase();
  // A delayed click can arrive after confirmation recorded later travel.
  // Replay the first unclaimed move against the pre-confirmation step.
  const baseline = state.guideBaseline;
  const saved = baseline?.session === state.clientConfig.guideSession && baseline.key === key
    && !state.clientConfig.guideAssignment?.actions?.some((action) => action.moves)
    ? baseline.progress : state.clientConfig?.characterProgress?.[key];
  const questPatches = [];
  const visits = state.clientConfig?.guideVisits || zonesSinceLogin.map((zone) => ({ zone }));
  let progress = progressWithPendingRewards(saved, []);
  let cursor = 0;
  const advance = end => {
    progress = replayVisits(progress, visits, cursor, end);
    cursor = Math.max(cursor, end);
    return { visitedZones: progress.visitedZones, manualStepOrder: progress.manualStepOrder, questProgressOrder: progress.questProgressOrder };
  };
  // Keep each move at its original position among checkbox corrections.
  // Recompute against the identified character, including intervening visits.
  for (const action of unnamedActions.values()) {
    if (!action.moves) {
      progress = progressWithPendingRewards(progress, [action]);
      continue;
    }
    for (const click of action.moves) {
      const { delta, zone, owner, checkedRewards } = click;
      const guide = findCampaignZoneByName(zone === '' ? visits[0]?.zone : zone);
      const end = visitBoundary(visits, click);
      for (const offset of click.settledOffsets || []) settledVisits.add(offset);
      const patch = click.afterKnownVisit ? {} : advance(end);
      cursor = Math.max(cursor, end);
      if (owner === key && checkedRewards) progress.checkedRewards = checkedRewards;
      mergeQuestMove(patch, progress, questMove(delta, progress, guide)?.patch);
      questPatches.push(patch);
      progress = { ...progress, ...patch };
    }
  }
  if (questPatches.length) Object.assign(questPatches.at(-1), advance(visits.length));
  const actionIds = [...unnamedActions.values()].map(action => action.moves ? action.moves.map(move => move.id) : action.id || null);
  unnamedActions.clear();
  try {
    const session = state.clientConfig.guideSession;
    const cfg = await api.claimGuideEdits({ session, name, questPatches, actionIds });
    if (session !== state.clientConfig.guideSession) return;
    if (cfg.retryGuideClaim) {
      adoptClientConfig(cfg.clientConfig);
      restoreUnnamedActions();
      return assignUnnamedActions(name, zonesSinceLogin);
    }
    adoptClientConfig(cfg);
    renderGuideTabIfOpen();
    renderZoneGuideWidget();
  } catch {
    restoreUnnamedActions();
    showToast('Check Your Guide', 'Some earlier check marks could not be saved for ' + name + '.');
  }
}

async function adoptFirstBuildVerisium(name) {
  if (!name || state.characterSeen || state.autoCharacter?.name || pendingLogin()) return;
  const scope = getActiveVerisiumScopeKey(name);
  const anonymous = scope.split('|')[0] + '|all';
  const map = state.clientConfig?.verisiumProgressByScope || {};
  if (!map[anonymous] || anonymous === scope) return;
  const next = { ...map, [scope]: mergeVerisiumRecords(map[scope], map[anonymous]) };
  delete next[anonymous];
  await saveClientConfig({ verisiumProgressByScope: next });
  renderGuideTabIfOpen();
}

function applyCharacterUpdate(update) {
  const { startedOver = false, zonesSinceLogin = [], resumedFrom, newLogin = false, clearZone = false, ...ch } = update || {};
  if (ch.reason === 'read-interrupted' && !ch.name) return;
  if (newLogin || !ch.name || ['character-select', 'path-changed', 'replaced', 'truncated'].includes(ch.reason)) {
    loginGeneration++;
    if (newLogin || ['character-select', 'path-changed', 'replaced', 'truncated'].includes(ch.reason)) {
      settledVisits.clear();
      cancelPendingQuestDwell();
      state.lastRecordedZoneKey = null;
      state.confirmedClickZone = null;
      state.guideVisitOffset = null;
      state.visitDwell = null;
    }
    state.currentZoneUnconfirmed = false;
  }
  restoreUnnamedActions();
  const wasUnverified = state.autoCharacterUnverified;
  const previous = state.autoCharacter;
  if (!String(ch?.name || '').trim()) {
    // Another log file, or nobody known yet. Nothing in this log may be credited to the previous character.
    clearZoneState();
    state.autoCharacter = null;
    state.autoCharacterUnverified = true;
    if (state.clientConfig) state.clientConfig.autoCharacter = null;
    renderZoneGuideWidget();
    renderAutoCharacterStrip();
    // When nobody was known before either, the loaded build was opened offline or by hand and stays.
    if (previous?.name) buildAdvisor?.onCharacterChanged?.(null);
    syncAskCoachWithBuild();
    renderGuideTabIfOpen();
    return;
  }
  noteCharacterSeen();
  state.autoCharacterUnverified = ch.identityConfirmed === false;
  if (state.autoCharacterUnverified) {
    // The character stays on screen, but whoever is playing now may be somebody else. The main process sends
    // the current zone again as soon as the log names a character, so nothing is lost by waiting.
    cancelPendingQuestDwell();
    state.lastRecordedZoneKey = null;
  }
  const sameCharacter = String(previous?.name || '').trim().toLowerCase() === String(ch.name).trim().toLowerCase();
  if (!sameCharacter || clearZone) clearZoneState();
  if (!sameCharacter || startedOver) {
    state.autoCharacter = { ...ch, furthestAct: !previous?.name && !startedOver && ch.identityConfirmed === true &&
      Number(ch.level) >= 65 && actRank(ch.furthestAct) === 99 ? 'Endgame' : null };
  } else {
    state.autoCharacter = { ...ch, furthestAct: actRank(previous?.furthestAct) > actRank(ch.furthestAct) ? previous.furthestAct : ch.furthestAct };
  }
  if (startedOver) {
    forgetCharacterProgress(ch.name);
    // The build that is open belongs to the old one.
    buildAdvisor?.onCharacterChanged?.(null);
  }
  if (!state.autoCharacterUnverified) {
    const moves = queuedMoves();
    if (wasUnverified) {
      const key = ch.name.trim().toLowerCase();
      state.guideBaseline = { key, session: state.clientConfig.guideSession, progress: state.clientConfig.characterProgress?.[key] };
    }
    if (moves?.length) {
      // Confirmation repeats the current zone. A manual Back there has
      // already cancelled its automatic advance for this visit.
      cancelPendingQuestDwell();
      const visits = state.clientConfig.guideVisits || [];
      const last = moves.at(-1);
      state.confirmedClickZone = visitBoundary(visits, last) === visits.length ? withoutZoneNote(last.zone || visits.at(-1)?.zone) : null;
    }
    void assignUnnamedActions(ch.name, zonesSinceLogin);
    const recovery = resumedFrom == null ? null : state.clientConfig.guideVisits?.filter(v =>
      v.offset > resumedFrom || (v.offset === resumedFrom && !state.visitDwell?.cancelled));
    if (recovery?.some(visit => visit.offset > resumedFrom)) {
      state.visitDwell = null;
      state.lastRecordedZoneKey = null;
    }
    recordZonesSinceLogin(recovery ? recovery.map(v => v.zone) : zonesSinceLogin, (wasUnverified || newLogin) && !moves?.length, recovery);
  }
  correctFurthestAct();
  renderAutoCharacterStrip();
  buildAdvisor?.onCharacterChanged?.(state.autoCharacter);
  if (state.askCoachChips.length) renderAskCoachChips();
  if (clearZone || !sameCharacter || startedOver || state.autoCharacterUnverified || wasUnverified !== state.autoCharacterUnverified) {
    renderZoneGuideWidget();
    renderGuideTabIfOpen();
  }
}

// The log names a character late, often after the player has gone through several zones.
function recordZonesSinceLogin(names, includeProgress, recovery, owner = getActiveCharKey()) {
  const zones = (Array.isArray(names) ? names : []).map((name) => findCampaignZoneByName(name) || { name });
  if (!zones.length) return;
  if (owner === getActiveCharKey()) for (const zone of zones) noteReachedAct(zone.progressAct || zone.act);
  const patch = { visitedZones: zones.map((zone) => zone.name) };
  if (includeProgress) {
    const saved = owner === getActiveCharKey() ? getActiveCharProgress() : state.clientConfig.characterProgress?.[owner] || {};
    const reached = replayVisits(saved, recovery || state.clientConfig.guideVisits || state.pendingVisits || [], 0, undefined, owner);
    if (reached.questProgressOrder && (reached.questProgressOrder !== saved.questProgressOrder || reached.manualStepOrder !== saved.manualStepOrder)) {
      Object.assign(patch, { questProgressOrder: reached.questProgressOrder, manualStepOrder: reached.manualStepOrder });
    }
  }
  patchCharProgressAtomic(owner, patch).then(() => {
    renderZoneGuideWidget();
    renderGuideTabIfOpen();
  }, () => {});
}

// What was ticked while no character was known is shown for a named build until that build has progress of its own. The
// rewards that an import from PoB2 has ticked are not that yet: earlier versions kept them apart from the player's marks.
function getUnnamedProgressFor(key) {
  const cfg = state.clientConfig || {};
  const { [key]: own, default: unnamed } = cfg.characterProgress || {};
  if (!unnamed || key === 'default' || state.autoCharacter?.name || cfg.autoCharacter?.name) return null;
  if (!own) return unnamed;
  const fromPob = own.checkedRewards || [];
  const isOnlyFromPob = !own.visitedZones?.length && !own.uncheckedRewards?.length && !own.manualStepOrder && !own.questProgressOrder
    && fromPob.every((id) => own.rewardSources?.[id] === 'pob2');
  if (!isOnlyFromPob) return null;
  const isWanted = (id) => !unnamed.uncheckedRewards?.includes(id);
  return {
    ...unnamed,
    checkedRewards: [...new Set([...(unnamed.checkedRewards || []), ...fromPob.filter(isWanted)])],
    rewardSources: { ...own.rewardSources, ...unnamed.rewardSources },
  };
}

function getActiveCharProgress() {
  const key = getActiveCharKey() || getManualCharKey() || 'default';
  const map = state.clientConfig?.characterProgress || {};
  const base = pendingLogin() ? (key === 'default' ? null : map[key]) : getUnnamedProgressFor(key) || map[key];
  let progress = progressWithPendingRewards(base, pendingLogin() ? unnamedActions.values() : []);
  if (pendingLogin() && state.currentZoneUnconfirmed) {
    const visits = state.pendingVisits || [];
    const click = queuedMoves().at(-1);
    progress = replayVisits(progress, visits, click ? visitBoundary(visits, click) : 0);
  }
  return progress;
}

function progressWithPendingRewards(base, actions = unnamedActions.values()) {
  const progress = { ...base, checkedRewards: [...(base?.checkedRewards || [])], visitedZones: base?.visitedZones || [],
    manualStepOrder: window.POE2_GUIDE?.campaignPin(base?.manualStepOrder, state.allCampaignZones || []) ?? base?.manualStepOrder ?? null };
  if (base?.questProgressOrder === 45) progress.questProgressOrder = window.POE2_GUIDE.campaignPin(45, state.allCampaignZones || []);
  for (const { patch, moves } of actions) {
    if (moves && patch) Object.assign(progress, patch);
    if (patch?.manualToggle) {
      const { rewardId, checked } = patch.manualToggle;
      progress.checkedRewards = progress.checkedRewards.filter((id) => id !== rewardId);
      progress.uncheckedRewards = (progress.uncheckedRewards || []).filter(id => id !== rewardId);
      if (checked) progress.checkedRewards.push(rewardId);
      else progress.uncheckedRewards.push(rewardId);
      if (rewardId.startsWith('pickup_weapon_piece_')) {
        progress.pieceOrder = (progress.pieceOrder || []).filter(id => id !== rewardId);
        if (checked) progress.pieceOrder.push(rewardId);
      }
      if (rewardId.startsWith('pickup_')) {
        progress.confirmedPickups = (progress.confirmedPickups || []).filter(id => id !== rewardId);
        progress.restorePickups = (progress.restorePickups || []).filter(id => id !== rewardId);
        progress.pickupCorrections = { ...progress.pickupCorrections };
        if (checked) delete progress.pickupCorrections[rewardId];
        else progress.pickupCorrections[rewardId] = patch.manualToggle.boundary || null;
      }
    }
  }
  return progress;
}

async function patchCharProgressAtomic(charKey, patch, { confirmed = false } = {}) {
  const safeKey = String(charKey || getActiveCharKey()).trim().toLowerCase() || 'default';
  if (patch.manualToggle && !confirmed && pendingLogin() && safeKey === getManualCharKey()) {
    // Reserve the click's position before waiting for its byte offset.
    const toggle = { id: guideActionId(), patch, waiting: state.clientConfig.guideLogPending };
    unnamedActions.set(Symbol(), toggle);
    await persistUnnamedActions(null, toggle);
    return getActiveCharProgress();
  }
  if (patch.manualToggle) {
    // Identification can overtake an uncheck's offset request. A newer
    // explicit correction supersedes only that reward in the pending list.
    for (const [session, batch] of pendingGuideSaves) {
      if (session === state.clientConfig.guideSession || batch.actions.some(action => action.waiting)) {
        batch.actions = batch.actions.filter(action => action.patch?.manualToggle?.rewardId !== patch.manualToggle.rewardId);
      }
    }
  }
  const unnamed = getUnnamedProgressFor(safeKey);
  if (unnamed) await saveClientConfig({ characterProgress: { [safeKey]: unnamed } });
  if (api.patchCharProgress) {
    const res = await api.patchCharProgress(safeKey, patch);
    adoptClientConfig(res?.clientConfig);
    return res?.entry || getActiveCharProgress();
  }
  const map = state.clientConfig?.characterProgress || {};
  const cur = map[safeKey] || { visitedZones: [], manualStepOrder: null, checkedRewards: [], uncheckedRewards: [], rewardSources: {} };
  const nextEntry = { ...cur, ...patch };
  await saveClientConfig({
    characterProgress: { [safeKey]: nextEntry },
  });
  return nextEntry;
}

async function saveActiveCharProgress(patch, { charKey = null } = {}) {
  return patchCharProgressAtomic(charKey || getActiveCharKey(), patch);
}

const QUEST_DWELL_MS = 30_000;
const OPTIONAL_BRANCH_ZONE_KEYS = window.POE2_GUIDE?.OPTIONAL_BRANCH_ZONES || new Set();

function cancelPendingQuestDwell() {
  state.questDwellGen = (state.questDwellGen || 0) + 1;
  if (state.questAdvanceTimer) {
    clearTimeout(state.questAdvanceTimer);
    state.questAdvanceTimer = null;
  }
}

async function recordVisitedZone(zoneName, matchedZone = null) {
  if (!zoneName) return;
  const zoneObj = matchedZone || findCampaignZoneByName(zoneName);
  zoneName = zoneObj?.name || zoneName;
  const ownerCharKey = getActiveCharKey();
  const dwellGen = state.questDwellGen;
  const cur = getActiveCharProgress();
  const latestVisit = (cur.visitedZones || []).at(-1);
  const isOptionalBranch = Boolean(zoneObj && OPTIONAL_BRANCH_ZONE_KEYS.has(zoneObj.name.toLowerCase()));

  const currentQuestOrder = savedQuestOrder(cur);

  // The main process adds the zone to the saved ones. The list itself is not sent back: it may be outdated here.
  const patch = { visitedZones: [zoneName] };
  const reachedPin = cur.manualStepOrder && zoneObj?.stepOrder > cur.manualStepOrder;
  const isNewForwardZone = zoneObj && !isOptionalBranch && typeof zoneObj.stepOrder === 'number'
    && !zoneObj.isTown && (zoneObj.stepOrder > currentQuestOrder || reachedPin);

  if (isNewForwardZone && currentQuestOrder === 0) {
    patch.questProgressOrder = zoneObj.stepOrder;
  } else if (currentQuestOrder > 0 && typeof cur.questProgressOrder !== 'number') {
    patch.questProgressOrder = currentQuestOrder;
  }

  // The saved zones are in the order of the latest visit, which tells the guide the branch of an act the player is in.
  if ((findCampaignZoneByName(latestVisit)?.name || latestVisit) !== zoneName || patch.questProgressOrder !== undefined) {
    await saveActiveCharProgress(patch, { charKey: ownerCharKey });
  }

  if (isNewForwardZone && (currentQuestOrder > 0 || reachedPin) && state.questDwellGen === dwellGen && getActiveCharKey() === ownerCharKey) {
    const targetZoneName = zoneObj.name;
    const targetOrder = zoneObj.stepOrder;
    const advance = async () => {
      if (state.questDwellGen !== dwellGen) return;
      if (getActiveCharKey() !== ownerCharKey) return;
      if (String(state.currentZone || '').toLowerCase() !== targetZoneName.toLowerCase()) return;
      const latest = getActiveCharProgress();
      const nextPatch = { questProgressOrder: Math.max(Number(latest.questProgressOrder || 0), targetOrder) };
      if (state.clientConfig.characterProgress?.[ownerCharKey]?.questProgressOrder === 45) nextPatch.allowQuestRewind = true;
      if (latest.manualStepOrder && targetOrder > latest.manualStepOrder) {
        nextPatch.manualStepOrder = null;
      }
      await saveActiveCharProgress(nextPatch, { charKey: ownerCharKey });
      renderZoneGuideWidget();
    };
    const dwell = state.visitDwell;
    if (!dwell) state.questAdvanceTimer = setTimeout(advance, QUEST_DWELL_MS);
    else if (dwell.cancelled || cancelledVisit(dwell.offset, ownerCharKey)) return;
    else if (dwell.settled) await advance();
    else dwell.advance = advance;
  }
}

// Keep the pin at the time of each detour. A later move can change it
// before the character is identified and the combined patch is saved.
function mergeQuestMove(patch, progress, move) {
  if (!move) return patch;
  Object.assign(patch, move);
  if (move.stepsMarkedDone) {
    const detours = { ...progress.detours };
    if (progress.optionalDetour) detours[progress.optionalDetour] = progress.detourOrder;
    if (move.optionalDetour) detours[move.optionalDetour] = progress.manualStepOrder;
    patch.detours = Object.fromEntries(Object.entries(detours).filter(([name]) => move.stepsMarkedDone.includes(name)));
    delete patch.optionalDetour;
  }
  if (move.confirmedPickups || move.restorePickups) {
    const confirmed = new Set(move.confirmedPickups || []);
    const restored = [...new Set([...(progress.restorePickups || []), ...(move.restorePickups || [])])];
    const pieces = new Set(progress.pieceOrder || []);
    for (const id of restored) pieces.delete(id);
    for (const id of confirmed) {
      if (id.startsWith('pickup_weapon_piece_')) {
        pieces.delete(id);
        pieces.add(id);
      }
    }
    patch.pieceOrder = [...pieces];
    patch.restorePickups = restored.filter(id => !confirmed.has(id));
    patch.uncheckedRewards = [...new Set([...(progress.uncheckedRewards || []), ...patch.restorePickups])].filter(id => !confirmed.has(id));
  }
  return patch;
}

async function nudgeQuestStep(delta) {
  if (state.previewZone) {
    state.previewZone = null;
    ++state.previewZoneReqSeq;
    applyHudLayout();
    renderZoneGuideWidget();
    showToast('Preview Closed', 'Your current quest is unchanged.');
    return;
  }
  cancelPendingQuestDwell();
  if (state.visitDwell) state.visitDwell.cancelled = true;
  const guide = state.currentZoneGuide;
  const progress = getActiveCharProgress();
  const move = questMove(delta, progress, guide);
  if (!move) return;
  const click = {
    id: guideActionId(), delta,
    zone: pendingLogin() && !state.currentZoneUnconfirmed ? '' : guide?.name || state.currentZone || null,
    visitOffset: state.guideVisitOffset ?? state.clientConfig.guideVisits?.at(-1)?.offset,
    afterKnownVisit: state.clientConfig.guideLogPending && !state.currentZoneUnconfirmed && Boolean(state.clientConfig.guideVisits?.length),
    settledOffsets: [...settledVisits],
    // Replay on the actual character with only the reward choices in effect at this click.
    owner: getManualCharKey(),
    checkedRewards: progress.checkedRewards,
    waiting: state.clientConfig.guideLogPending,
  };
  if (pendingLogin()) {
    const patch = { visitedZones: progress.visitedZones, questProgressOrder: progress.questProgressOrder };
    unnamedActions.set(Symbol(), { moves: [click], patch: mergeQuestMove(patch, progress, move.patch) });
    await persistUnnamedActions(click);
  } else {
    await saveActiveCharProgress({ ...move.patch, guideMove: click }, { charKey: getActiveCharKey() || getManualCharKey() });
  }
  renderZoneGuideWidget();
  if (move.step) showToast('Quest Step Updated', 'Active Quest: Act ' + move.step.act + ' · ' + move.step.name);
  else showToast('Campaign Complete', 'The guide now follows the zones you enter.');
}

function questMove(delta, progress, guide) {
  const orderedZones = (state.allCampaignZones || []).filter((z) => typeof z.stepOrder === 'number');
  const steps = orderedZones
    .filter((z) => !z.isTown)
    .map((z) => z.stepOrder)
    .filter((v, i, a) => a.indexOf(v) === i)
    .sort((a, b) => a - b);
  if (!steps.length) return;
  const viewWith = (changes) => window.POE2_GUIDE.resolveSmartZoneView({
    guide,
    allZones: state.allCampaignZones,
    charProgress: { ...progress, ...changes },
  });
  const view = viewWith({});
  // Where branches can be played in any order, the next number may lead past one of them. There the check mark is saved
  // with the name of the step on screen, and the guide finds the next open one. The back button takes the last mark back.
  const marked = progress.stepsMarkedDone || [];
  // On a detour the HUD shows the local objective, even when a different
  // island is still the active main quest. Never award that island's piece.
  const optional = guide && OPTIONAL_BRANCH_ZONE_KEYS.has(withoutZoneNote(guide.name));
  const backAtDetour = progress.detours?.[guide?.name] === progress.manualStepOrder
    || (progress.optionalDetour === guide?.name && (!progress.detourOrder || progress.detourOrder === progress.manualStepOrder));
  if (delta < 0 && optional && marked.at(-1) === guide.name && (!progress.manualStepOrder || backAtDetour)) {
    const patch = { stepsMarkedDone: marked.slice(0, -1) };
    return { patch, step: guide };
  }
  const local = optional && !marked.includes(guide.name) && !view.stageOverride && !view.isRevisitingEarlier
    && guide.name !== view.activeCampaignStep?.name;
  const shownStep = local ? guide.name : view.activeCampaignStep?.name;
  if (delta > 0 && local) {
    const patch = { stepsMarkedDone: [...marked, shownStep] };
    if (progress.manualStepOrder) patch.optionalDetour = shownStep;
    if (!view.activeCampaignStep) {
      const next = steps.find(order => order > guide.stepOrder);
      if (next) patch.questProgressOrder = next;
    }
    return { patch, step: viewWith(patch).activeCampaignStep };
  }
  const markChange = delta > 0
    ? { stepsMarkedDone: [...marked.filter((name) => name !== shownStep), shownStep], manualStepOrder: null }
    : { stepsMarkedDone: marked.slice(0, -1) };
  const shownZone = orderedZones.find(zone => zone.name === shownStep);
  const pickup = shownZone?.questDrops?.find(drop => drop.completedByZone === shownStep)?.checkId;
  if (delta > 0 && pickup) {
    markChange.confirmedPickups = [...(progress.confirmedPickups || []), pickup];
  } else if (delta < 0 && marked.length) {
    const prior = orderedZones.find(zone => zone.name === marked.at(-1));
    const id = prior?.questDrops?.find(drop => drop.completedByZone === prior.name)?.checkId;
    if (id && Object.hasOwn(progress.pickupCorrections || {}, id)) {
      markChange.restorePickups = [id];
      markChange.uncheckedRewards = [...(progress.uncheckedRewards || []), id];
      markChange.confirmedPickups = (progress.confirmedPickups || []).filter(value => value !== id);
    }
  }
  const automatic = viewWith({ manualStepOrder: null });
  const isAmongBranches = delta > 0
    ? automatic.openBranchStep && automatic.openBranchStep === shownStep
    : marked.length > 0 && !progress.manualStepOrder && viewWith(markChange).openBranchStep === marked.at(-1);
  // The last branch leads directly to Arastas. A reverse click must
  // retrace it even after a detour through later, manually pinned steps.
  if (delta < 0 && shownStep === 'Arastas') {
    const pieces = orderedZones.filter(zone => zone.act === 4 && zone.questDrops?.some(d => d.completedByZone === zone.name));
    const markedPiece = pieces.find(zone => zone.name === marked.at(-1));
    const lastPiece = [...(progress.checkedRewards || []), ...(progress.pieceOrder || [])].findLast(id => pieces.some(zone => zone.questDrops.some(d => d.checkId === id)));
    const lastBoss = progress.completedDialogueZones?.findLast(name => pieces.some(zone => zone.name === name));
    const checkedPiece = pieces.find(zone => lastPiece && zone.questDrops.some(d => d.checkId === lastPiece));
    const prior = (progress.pieceOrder?.length && checkedPiece) || markedPiece || checkedPiece || pieces.find(zone => zone.name === lastBoss);
    if (prior) {
      return { patch: { ...(prior === markedPiece && markChange), manualStepOrder: prior.stepOrder, questProgressOrder: prior.stepOrder, allowQuestRewind: true }, step: prior };
    }
  }
  if (delta > 0 && pickup?.startsWith('pickup_weapon_piece_') && automatic.activeCampaignStep?.name === 'Arastas') {
    return { patch: markChange, step: automatic.activeCampaignStep };
  }
  if (isAmongBranches) return { patch: markChange, step: viewWith(markChange).activeCampaignStep };

  const shownOrder = view.openBranchStep ? view.activeCampaignStep.stepOrder : view.effectiveOrder;
  const curOrder = shownOrder || (guide?.stepOrder || steps[0]);
  let idx = steps.findIndex((s) => s >= curOrder);
  if (idx === -1) idx = steps.length;
  let nextIdx = Math.max(0, idx + (delta > 0 && steps[idx] > curOrder ? 0 : delta));
  if (delta > 0) {
    const finished = new Set([...(progress.completedDialogueZones || []), ...marked].map(normalizeZoneKey));
    const visited = new Set((progress.visitedZones || []).map(normalizeZoneKey));
    const isDone = (z) => {
      const key = normalizeZoneKey(z.name);
      const rewards = (z.rewards || []).filter((r) => r.permanent && r.id);
      return OPTIONAL_BRANCH_ZONE_KEYS.has(withoutZoneNote(z.name)) && (finished.has(key) ||
        (visited.has(key) && rewards.length && rewards.every((r) => progress.checkedRewards?.includes(r.id))));
    };
    while (nextIdx < steps.length && orderedZones.filter((z) => !z.isTown && z.stepOrder === steps[nextIdx]).every(isDone)) nextIdx++;
  }
  if (nextIdx >= steps.length) {
    // Nothing is left to pin. The guide follows the player into the endgame.
    const campaignDone = Math.max(...orderedZones.map((z) => z.stepOrder));
    return { patch: { manualStepOrder: null, questProgressOrder: campaignDone, allowQuestRewind: true } };
  }
  const step = orderedZones.find(z => z.stepOrder === steps[nextIdx] && !z.isTown);
  const gate = delta > 0 ? ['Apex of Filth', "Jiquani's Sanctum", 'The Excavation'].includes(shownStep)
    : marked.length && marked.at(-1) === step?.name;
  return {
    patch: { ...((gate || (delta > 0 && pickup)) && markChange),
      manualStepOrder: steps[nextIdx], questProgressOrder: steps[nextIdx], allowQuestRewind: true },
    step,
  };
}

function isRealCharacterName(name = '') {
  const s = String(name || '').trim();
  if (!s) return false;
  if (/^(?:default|exile|unnamed|unknown)$/i.test(s)) return false;
  if (/\(lvl\s*\d+|\(lvl\s*\?\)/i.test(s)) return false;
  return true;
}

async function syncPobQuestBuffsIntoCharProgress(build) {
  const qb = build?.pobQuestBuffs;
  if (!qb || !qb.detected) return false;
  const src = String(build?.source || '').trim().toLowerCase();
  const impSrc = String(build?.importSource || '').trim().toLowerCase();
  // Block manual/pasted build imports (both canonical 'pob2-paste' and legacy 'manual-paste'); only sync verified 'pob2' character imports!
  if (src === 'pob2-paste' || src === 'manual-paste' || impSrc === 'pob2-paste' || impSrc === 'manual-paste') return false;
  if (src !== 'pob2') return false;
  const buildChar = String(build?.characterName || '').trim();
  if (!isRealCharacterName(buildChar)) return false;
  const targetKey = buildChar.toLowerCase();
  const collectedIds = Array.isArray(qb.collectedIds) ? qb.collectedIds : [];
  const missingIds = Array.isArray(qb.missingIds) ? qb.missingIds : [];
  if (!collectedIds.length && !missingIds.length) return false;

  await patchCharProgressAtomic(targetKey, {
    autoAddRewards: collectedIds,
    autoAddSource: 'pob2',
    reconcilePobMissing: missingIds,
  });
  if (state.guideSubTab === 'buffs' || state.guideSubTab === 'zones') renderGuideTabIfOpen();
  return true;
}

window.POE2_SYNC_POB_QUEST_BUFFS = (build) => {
  syncPobQuestBuffsIntoCharProgress(build).catch(() => {});
};

window.POE2_OPEN_GUIDE_SUBTAB = (subTab = 'buffs') => {
  state.guideSubTab = subTab;
  if ($('guide-search-input')) $('guide-search-input').value = '';
  document.querySelectorAll('.guide-subtab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.guideSub === subTab);
  });
  switchTab('guide');
  renderPoE2GuideView();
};

function renderGuideTabIfOpen() {
  if (state.activeTab === 'guide') renderPoE2GuideView();
}

let drawnGuideList = '';

function renderPoE2GuideView() {
  if (!window.POE2_GUIDE) return;
  // The list stays on screen while the log may name another character. Its controls work for the one it was drawn for.
  const ownerKey = getActiveCharKey() || getManualCharKey();
  const scopeKeyAtStart = getActiveVerisiumScopeKey();
  const scanLogin = loginGeneration;
  const scanSession = state.clientConfig?.guideSession;
  const changedLogin = () => scanSession ? state.clientConfig?.guideSession !== scanSession : scanLogin !== loginGeneration;
  const wasPending = pendingLogin();
  const scanScope = () => wasPending ? scopeKeyAtStart.split('|')[0] + '|' + getActiveVerisiumScopeKey().split('|')[1] : scopeKeyAtStart;
  const charName = getShownCharacterName();

  // Drawing the same list again must not close what the player has opened. Counts in the titles change, so they do not
  // identify a section.
  const list = `${state.guideSubTab}|${$('guide-search-input')?.value || ''}`;
  const sections = () => {
    const seen = {};
    return [...$('guide-accordion').querySelectorAll('details')].map((el) => {
      const title = (el.querySelector('summary')?.textContent || '').replace(/\([\d/]+\)/g, '');
      seen[title] = (seen[title] || 0) + 1;
      return { el, key: `${title}#${seen[title]}` };
    });
  };
  const wasOpen = new Map(drawnGuideList === list ? sections().map(({ el, key }) => [key, el.open]) : []);
  drawnGuideList = list;

  window.POE2_GUIDE.renderPoE2GuideTab({
    containerEl: $('guide-accordion'),
    allZones: state.allCampaignZones,
    extraBosses: state.extraBosses,
    sourceDirectory: state.sourceDirectory || null,
    subTab: state.guideSubTab,
    searchQuery: $('guide-search-input')?.value || '',
    charProgress: getActiveCharProgress(),
    verisiumProgress: getVerisiumProgress(),
    dialogueStatus: state.verisiumDialogueStatus,
    onToggleReward: async (rewardId, checked) => {
      await patchCharProgressAtomic(ownerKey, {
        manualToggle: { rewardId, checked: Boolean(checked) },
      }, { confirmed: !wasPending });
      renderPoE2GuideView();
      renderZoneGuideWidget();
    },
    onToggleVerisium: async (entryId, checked) => {
      await toggleVerisiumEntryAtomic(entryId, checked, { scopeKey: scopeKeyAtStart, confirmed: !wasPending });
      logAction('renderer', 'verisium:toggle', { entryId, checked });
      renderPoE2GuideView();
      renderZoneGuideWidget();
    },
    onResetVerisiumEntry: async (entryId) => {
      await toggleVerisiumEntryAtomic(entryId, null, { reset: true, scopeKey: scopeKeyAtStart, confirmed: !wasPending });
      logAction('renderer', 'verisium:reset', { entryId });
      renderPoE2GuideView();
      renderZoneGuideWidget();
    },
    onRefreshDialogueStatus: async (btnEl) => {
      const origTxt = btnEl?.textContent || '';
      if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Checking...'; }
      try {
        const st = await refreshVerisiumDialogueStatus({ rerender: true });
        if (st?.enabled === true) {
          showToast('✅ PoE 2 Dialogue Logging is ON!', 'Farrow’s dialogue can reveal progress. Check the Map Pieces and the final Kingsmarch hand-in manually.');
        } else if (st?.enabled === false) {
          showToast('Still OFF in PoE 2', 'In PoE 2 go to Options → UI → Chat → Output Dialogue to Chat (ON), hit Save, then click Re-check.');
        } else {
          showToast('Could Not Read PoE 2 Config', 'Check Options → UI → Chat → Output Dialogue to Chat (ON) directly in PoE 2.');
        }
      } finally {
        if (btnEl && btnEl.isConnected) { btnEl.disabled = false; btnEl.textContent = origTxt; }
      }
    },
    onDismissDialogueNotice: async () => {
      if (api.dismissVerisiumDialogueNotice) {
        const st = await api.dismissVerisiumDialogueNotice();
        if (st && st.ok) state.verisiumDialogueStatus = st;
      } else if (state.verisiumDialogueStatus) {
        state.verisiumDialogueStatus = { ...state.verisiumDialogueStatus, noticeDismissed: true };
      }
      renderPoE2GuideView();
    },
    onScanVerisiumLog: async (btnEl) => {
      if (!api.scanVerisiumLog) return;
      const origTxt = btnEl?.textContent || '';
      if (btnEl) { btnEl.disabled = true; btnEl.textContent = '🔍 Scanning PoE2 Log...'; }
      try {
        const startedOverBefore = charactersStartedOver;
        const res = await api.scanVerisiumLog(wasPending
          ? { currentLoginOnly: true, historyFor: charName }
          : { characterName: charName, onlyMatchingCharacter: Boolean(charName) });
        if (res?.dialogueLog) applyVerisiumDialogueStatus(res.dialogueLog);
        if (!res?.ok) {
          renderPoE2GuideView();
          showToast('Verisium Log Scan', res?.error || 'Could not read Client.txt');
          return;
        }
        if (charactersStartedOver !== startedOverBefore || changedLogin()) {
          showToast('Verisium Log Scan', 'The log has shown a new character meanwhile, so nothing was ticked. Scan it again for that one.');
          return;
        }
        const includeHistory = res.historyOwner && (pendingLogin() || (res.historyOwner.toLowerCase() === getManualCharKey()
          && !(res.historyLevel > state.autoCharacter?.level)));
        if (includeHistory) await mergeVerisiumProgressAtomic(res.history, scanScope(), false, res.historyOwner.toLowerCase(), res.historyLevel);
        if (changedLogin()) return;
        const saved = await mergeVerisiumProgressAtomic(res.detected || {}, scanScope(), !wasPending);
        renderPoE2GuideView();
        renderZoneGuideWidget();
        const scopeLabel = includeHistory ? ' including earlier finds for ' + res.historyOwner
          : res.filteredByCharacter && charName ? ' for ' + charName : '';
        const finds = mergeVerisiumRecords(includeHistory ? res.history : {}, res.detected || {});
        const count = (status) => Object.keys(finds).filter((id) => finds[id].status === status
          && saved[id]?.status !== 'manual_off' && VERISIUM_STATUS_RANK[saved[id]?.status] >= VERISIUM_STATUS_RANK[status]).length;
        const autoCount = count('auto');
        const visitedCount = count('visited');
        const visitedNote = visitedCount > 0 ? ` (+${visitedCount} visited zone${visitedCount === 1 ? '' : 's'})` : '';
        if (saved.v_a4_vault?.status === 'expedition' && count('expedition')) {
          showToast('Verisium Log Scan', window.POE2_GUIDE.returnToFarrow);
        } else if (res.dialogueLog?.found && res.dialogueLog?.enabled === false && autoCount === 0) {
          showToast(
            '⚠ PoE 2 Dialogue Logging is OFF',
            `Confirmed 0 Runestones/Vaults${visitedNote} because PoE 2's "Output Dialogue to Chat" is OFF. Turn it ON in PoE 2 (Options → UI → Chat), hit Save, and click Re-check — past runes won't populate retroactively.`
          );
        } else if (wasPending && !autoCount) {
          showToast('Verisium Log Scan', 'No confirmed finds for this login. Earlier logins could not be matched safely. Scan your Tome or tick recipes by hand.');
        } else {
          showToast(
            '🔮 Verisium Auto-Detect Complete!',
            `Confirmed ${autoCount} Runestones/Vaults${visitedNote}${scopeLabel} from Farrow's dialogue (${(res.scannedLines || 0).toLocaleString()} lines scanned).`
          );
        }
      } catch (err) {
        showToast('Verisium Scan Error', err.message);
      } finally {
        if (btnEl) { btnEl.disabled = false; btnEl.textContent = origTxt || '🔍 Auto-Detect from PoE2 Log'; }
      }
    },
    onScanVerisiumTome: async (btnEl) => {
      if (!api.scanVerisiumTomeOcr) return;
      const startedOverBefore = charactersStartedOver;
      const kbInfo = state.verisiumDialogueStatus?.runeshapeKeybind || null;
      const keyHint = kbInfo?.bound && kbInfo?.keyLabel ? ` (${kbInfo.keyLabel})` : '';
      const origTxt = btnEl?.textContent || '';
      if (btnEl) { btnEl.disabled = true; btnEl.textContent = `📷 Snip your Tome${keyHint}...`; }
      try {
        const res = await api.scanVerisiumTomeOcr();
        if (res?.needsManualPaste) {
          showToast('Tome Not Scanned', 'The app could not confirm that the new picture on your clipboard is this snip, so it was not read. Snip again, or tick your recipes below by hand.');
          return;
        }
        if (!res?.ok) {
          if (res?.error) showToast('Tome Scan', res.error);
          return;
        }
        const incoming = {};
        for (const m of res.matched || []) {
          incoming[m.id] = { status: 'verified', source: 'tome-ocr', evidence: m.evidence, updatedAt: new Date().toISOString() };
        }
        if (Object.keys(incoming).length) {
          if (charactersStartedOver !== startedOverBefore || changedLogin()) {
            showToast('Tome Scan', 'The login changed during the scan. Scan the Tome again.');
            return;
          }
          const tomeScope = scanSession ? scopeKeyAtStart.split('|')[0] + '|' + getActiveVerisiumScopeKey().split('|')[1] : scopeKeyAtStart;
          await mergeVerisiumProgressAtomic(incoming, tomeScope);
          renderPoE2GuideView();
          renderZoneGuideWidget();
          const namesPreview = (res.matched || []).slice(0, 4).map((m) => m.name).join(', ');
          showToast(
            '★ Runeshape Tome Scanned!',
            `Verified ${res.matched.length} unlocked recipe(s): ${namesPreview}${(res.matched || []).length > 4 ? '…' : ''}. Uncheck any false match below if needed!`
          );
        } else {
          showToast(
            'No Known Recipes Matched',
            `OCR read ${res.lineCount || 0} lines (${res.undiscoveredCount || 0} Undiscovered). Try snipping tightly around the recipe names inside your Runeshape Tome (B)!`
          );
        }
      } catch (err) {
        showToast('Tome OCR Error', err.message);
      } finally {
        if (btnEl) { btnEl.disabled = false; btnEl.textContent = origTxt || '📷 Scan Runeshape Tome (B)'; }
      }
    },
    onPreviewZone: (zoneName) => {
      loadZoneGuide(zoneName, { recordVisit: false });
      showToast('Zone HUD Preview', zoneName);
    },
  });
  if (wasOpen.size) {
    for (const { el, key } of sections()) {
      if (wasOpen.has(key)) el.open = wasOpen.get(key);
    }
  }
}

function renderZoneGuideWidget() {
  const opts = state.clientConfig?.zoneGuideOptions || {};
  const widget = $('widget-zoneGuide');
  const preview = state.previewZone;
  const g = preview ? preview.guide : state.currentZoneGuide;
  const zoneName = preview ? preview.name : state.currentZone;
  const zoneKbEntries = (preview ? preview.entries : state.currentZoneKbEntries)
    .filter((e) => !e.characterName || e.characterName.toLowerCase() === getShownCharacterName().toLowerCase());

  if (opts.enabled === false || (!g && !zoneKbEntries.length && !zoneName)) {
    if (!state.hudEditMode) widget.classList.add('hidden');
    return;
  }

  widget.classList.remove('hidden');
  widget.classList.toggle('chase-boss', Boolean(g?.isEndgameBossMap));
  const isHideoutZone = !g && /\bhideout\b/i.test(zoneName || '');
  const charLvl = Number(state.autoCharacter?.level || 0);
  const isLikelyEndgameFallback = !g && !isHideoutZone && charLvl >= 65;
  const progress = preview ? null : getActiveCharProgress();
  const penaltyAct = preview || state.currentZoneUnconfirmed ? Number(g?.act) || 1
    : resistanceAct(state.autoCharacter, progress, g?.act) || 1;
  const actLabel = g?.name === 'The Ziggurat Refuge' ? 'Endgame · −60% res' : g ? (typeof g.act === 'number' ? `Act ${g.act} · ${penaltyAct === 1 ? 0 : "−" + (penaltyAct - 1) * 10}% res` : String(g.act)) : (isHideoutZone ? 'Hideout' : isLikelyEndgameFallback ? 'Endgame Map' : 'Zone');
  $('zone-widget-act').textContent = preview ? `Preview · ${actLabel}` : g?.isEndgameBossMap ? '🔥 CHASE BOSS' : actLabel;
  $('zone-widget-name').textContent = g?.name || zoneName || 'Unknown Zone';

  const smart = window.POE2_GUIDE
    ? window.POE2_GUIDE.resolveSmartZoneView({
        guide: g,
        allZones: state.allCampaignZones,
        charProgress: progress,
        verisiumProgress: preview ? null : getVerisiumProgress(),
      })
    : { stageOverride: null, activeCampaignStep: null, isRevisitingEarlier: false, routeToQuest: null, infoPendingBanner: null };

  const parts = [];
  if (!g && zoneName) {
    const pkLabel = escapeHtml(getHotkeyDisplay('priceCheck'));
    if (isHideoutZone) {
      parts.push(`<div class="zone-section"><div class="zone-section-label">Hideout · Prep &amp; Waystones</div><div class="muted">Hover any Waystone and press <strong>${pkLabel}</strong> to check danger mods against your saved Regex before running it.</div></div>`);
    } else if (isLikelyEndgameFallback) {
      parts.push(`<div class="zone-section"><div class="zone-section-label">Atlas Waystone Map</div><div>Complete the Map objective (defeat the Map Boss or marked encounters) to finish this Atlas node.</div><div class="muted" style="margin-top:3px;">Special Chase Boss / Citadel maps highlight automatically in gold · Press <strong>${pkLabel}</strong> for Price Check or AI help anytime.</div></div>`);
    } else {
      parts.push(`<div class="zone-section"><div class="zone-section-label">Zone Info</div><div class="muted">No specific campaign checklist for this zone · Press <strong>${pkLabel}</strong> for Price Check or AI help anytime.</div></div>`);
    }
  }
  if (smart.infoPendingBanner) {
    parts.push(`<div class="guide-pending-banner">${escapeHtml(smart.infoPendingBanner)}</div>`);
  }
  if (g?.isEndgameBossMap && Array.isArray(g.chaseDrops) && g.chaseDrops.length) {
    const drops = g.chaseDrops.map((d) => `<div>★ ${escapeHtml(d)}</div>`).join('');
    parts.push(`<div class="chase-drop-banner"><strong>🔥 SPECIAL BOSS DROP MAP — ${escapeHtml(g.bossName || g.name)}</strong>${drops}</div>`);
  }
  if (g && opts.showRewardsAdvisor !== false) {
    parts.push(window.POE2_GUIDE.renderQuestDrops(g, getActiveCharProgress(), getVerisiumProgress()));
  }
  if (g?.verisiumNote && (!g.questDrops?.some((drop) => drop.verisiumId) || opts.showRewardsAdvisor === false)) {
    const vId = VERISIUM_ZONE_TO_ID[String(g.name || '').toLowerCase()];
    const { [vId]: vRec, v_a4_vault: vault } = getVerisiumProgress();
    const isDone = (rec) => ['auto', 'verified', 'manual'].includes(rec?.status);
    // Plunder's Point opens only with all 4 map pieces, so nothing is left to find on the islands and in Kingsmarch.
    const progress = getActiveCharProgress();
    const mapPiece = vId && vId !== 'v_a4_vault' && Number(g.act) === 4 && window.POE2_GUIDE.handedInMap(
      new Set(progress.visitedZones.map(normalizeZoneKey)), new Set(progress.checkedRewards), { v_a4_vault: vault });
    const vDone = isDone(vRec) || (Number(g.act) === 4 && vRec?.status !== 'manual_off' && (isDone(vault) || mapPiece));
    const vPrefix = vDone
      ? Number(g.act) === 4 && !isDone(vault) ? '✅ Map Piece Collected · ' : '✅ Verisium Unlocked Here: '
      : vRec?.status === 'nearby'
        ? '📡 Farrow Sensed Runestone Nearby — Click It! · '
        : '🔮 NOT FOUND YET — ';
    parts.push(`<div class="verisium-banner">${escapeHtml(Number(g.act) === 4 && vault?.status === 'expedition' && !mapPiece ? window.POE2_GUIDE.returnToFarrow : vPrefix + g.verisiumNote)}</div>`);
  }

  if (g && opts.showCampaignGuide !== false) {
    if (smart.weaponProgress) parts.push('<div class="zone-section"><strong>' + escapeHtml(smart.weaponProgress) + '</strong></div>');
    if (smart.stageOverride) {
      parts.push(`<div class="guide-active-quest-banner">
        <div class="zone-section-label" style="color:#f5d48e;">Active Quest · ${escapeHtml(smart.stageOverride.label || smart.stageOverride.questName || '')}</div>
        <div>${escapeHtml(smart.stageOverride.objective || smart.stageOverride.requiredObjective || '')}</div>
        ${smart.stageOverride.nextZone && !smart.routeToQuest ? `<div class="zone-next-line">→ Next: ${escapeHtml(smart.stageOverride.nextZone)}</div>` : ''}
      </div>`);
    } else if (smart.isRevisitingEarlier && smart.activeCampaignStep) {
      const cur = smart.activeCampaignStep;
      parts.push(`<div class="guide-active-quest-banner">
        <div class="zone-section-label" style="color:#f5d48e;">Your Current Quest (Act ${escapeHtml(cur.act)} · ${escapeHtml(cur.name)})</div>
        <div>${escapeHtml(cur.requiredObjective)}</div>
        ${cur.nextZone ? `<div class="muted small" style="margin-top:2px;">After ${escapeHtml(cur.name)} → ${escapeHtml(cur.nextZone)}</div>` : ''}
      </div>`);
    } else {
      parts.push(`<div class="zone-section">
        <div class="zone-section-label">${g.isEndgameBossMap ? 'Map Priority' : (g.questName ? `Quest · ${escapeHtml(g.questName)}` : 'Required Campaign Objective')}</div>
        <div>${escapeHtml(g.requiredObjective)}</div>
        ${g.nextZone ? `<div class="zone-next-line">→ Next: ${escapeHtml(g.nextZone)}</div>` : ''}
      </div>`);
    }
  }

  if (g && opts.showCampaignGuide !== false && smart.routeToQuest) {
    const r = smart.routeToQuest;
    const chainHtml = r.path
      .map((zName, idx) => {
        if (idx === 0) return `<span class="route-here">${escapeHtml(zName)}</span>`;
        if (idx === 1 && !r.waypointShortcut) return `<strong class="route-next">${escapeHtml(zName)}</strong>`;
        if (r.waypointShortcut && zName.toLowerCase() === r.waypointShortcut.toLowerCase()) {
          return `<strong class="route-wp">⚡ ${escapeHtml(zName)}</strong>`;
        }
        if (idx === r.path.length - 1) return `<strong class="route-dest">${escapeHtml(zName)}</strong>`;
        return `<span>${escapeHtml(zName)}</span>`;
      })
      .join(' <span class="muted">→</span> ');
    const stepsLabel = r.hops === 1 ? '1 Zone Away' : `${r.hops} Zones Away`;
    parts.push(`<div class="zone-route-box">
      <div class="zone-section-label" style="color:#8ec5ff;">🧭 Route From Here (${stepsLabel})</div>
      <div class="zone-route-chain">${chainHtml}</div>
      ${r.fromHereTip ? `<div class="zone-route-tip"><strong>Go Next:</strong> ${escapeHtml(r.fromHereTip)}</div>` : ''}
      ${r.nextHopTip && opts.showExitTips !== false ? `<div class="zone-route-subtip muted"><strong>In ${escapeHtml(r.nextHopTipZone)}:</strong> ${escapeHtml(r.nextHopTip)}</div>` : ''}
    </div>`);
  }

  const effectiveExitTip = smart.stageOverride
    ? (smart.stageOverride.exitTip || '')
    : (smart.isRevisitingEarlier && smart.activeCampaignStep)
      ? (smart.activeCampaignStep.exitTip || '')
      : (g?.exitTip || '');

  if (g && opts.showExitTips !== false && effectiveExitTip) {
    const exitLabel = (smart.isRevisitingEarlier && smart.activeCampaignStep)
      ? `Destination Tip (${smart.activeCampaignStep.name})`
      : 'Exit Layout Tip';
    parts.push(`<div class="zone-section"><div class="zone-section-label">${escapeHtml(exitLabel)}</div><div class="muted">${escapeHtml(effectiveExitTip)}</div></div>`);
  }

  const visibleRewards = (g?.rewards || []).filter((r) => {
    if (r.id && g.questDrops?.some((drop) => drop.rewardId === r.id || drop.pickupId === r.id)) return false;
    if (smart.isRevisitingEarlier && !r.permanent) return false;
    return true;
  });
  if (g && opts.showRewardsAdvisor !== false && visibleRewards.length) {
    const items = visibleRewards
      .map((r) => {
        const cls = getActiveCharProgress().checkedRewards.includes(r.id) ? 'quest-drop done' : r.permanent ? 'permanent' : r.priority === 'skip' ? 'skip' : '';
        const icon = r.permanent ? '★ ' : r.priority === 'skip' ? '↷ ' : '• ';
        return `<div class="reward-item ${cls}"><strong>${icon}${escapeHtml(r.target)}:</strong> ${escapeHtml(r.reward)}</div>`;
      })
      .join('');
    parts.push(`<div class="zone-section"><div class="zone-section-label">${smart.isRevisitingEarlier ? 'Permanent Buffs in This Zone' : 'Area Rewards'}</div>${items}</div>`);
  }

  if (g && opts.showBossTips !== false && g.bossTips) {
    parts.push(renderBossHudDrawerHtml(g.bossTips, g.name || zoneName || ''));
  } else if (state.bossHudDrawer.encounterKey) {
    state.bossHudDrawer = { encounterKey: '', open: false, openAttackId: '' };
  }

  if (g && g.endgameForeshadow) {
    parts.push(`<div class="foreshadow-note"><strong>Later in Endgame Maps:</strong> ${escapeHtml(g.endgameForeshadow)}</div>`);
  }

  if (g && state.showConnectedZones && Array.isArray(g.connectedDetails) && g.connectedDetails.length) {
    const connHtml = g.connectedDetails
      .map((c) => {
        const perm = (c.rewards || []).filter((r) => r.permanent || r.pickup);
        const summary = perm.length
          ? perm.map((p) => `${p.pickup ? "Pick up" : "★"} ${p.target}: ${p.reward}`).join(' | ')
          : c.nextZone ? `Leads → ${c.nextZone}` : 'No permanent buffs';
        return `<div class="reward-item ${perm.length ? 'permanent' : ''}"><strong>${escapeHtml(c.name)}:</strong> ${escapeHtml(summary)}</div>`;
      })
      .join('');
    parts.push(`<div class="connected-box"><div class="zone-section-label">Connected Zones (${escapeHtml(getHotkeyDisplay('connectedZones'))} to hide)</div>${connHtml}</div>`);
  }

  if (zoneKbEntries.length) {
    const notes = zoneKbEntries.slice(0, 2).map((e) => {
      const personal = e.sourceFile === 'personal_notes.md';
      const body = personal ? String(e.body || '').replace(/^(?:- \*\*(?:Zone|Tags|QuestionId|Revision|Character|Saved):\*\*[^\n]*\n)+/, '').trim() : '';
      return `<div class="reward-item"><strong>${personal ? 'Your note' : 'Guide'} · ${escapeHtml(e.heading)}</strong>${body ? '<br>' + escapeHtml(body) : ''}</div>`;
    }).join('');
    parts.push(`<div class="zone-section"><div class="zone-section-label">Zone Notes</div>${notes}</div>`);
  }

  $('zone-widget-body').innerHTML = parts.join('');
  renderZoneDialogueWarning();
  reconcileHudHoverPassthrough();
}

function sortBossHudAttacks(attacks = []) {
  const rank = { scripted_kill: 0, lethal_risk: 1, danger: 2, normal: 3 };
  return (Array.isArray(attacks) ? attacks : [])
    .map((atk, idx) => ({ atk, idx }))
    .sort((a, b) => {
      const ra = rank[a.atk?.risk] ?? 3;
      const rb = rank[b.atk?.risk] ?? 3;
      return ra !== rb ? ra - rb : a.idx - b.idx;
    })
    .map((x) => x.atk);
}

function getBossRiskBadgeMeta(risk = '') {
  if (risk === 'scripted_kill') return { cls: 'scripted-kill', label: 'INSTANT DEATH' };
  if (risk === 'lethal_risk') return { cls: 'lethal-risk', label: 'LETHAL RISK' };
  if (risk === 'danger') return { cls: 'danger', label: 'DANGER' };
  return { cls: 'normal', label: 'TIP' };
}

function renderBossHudDrawerHtml(bt, zoneName = '') {
  const encounterKey = String(bt.id || `${zoneName || ''}:${bt.boss || ''}`);
  if (state.bossHudDrawer.encounterKey !== encounterKey) {
    state.bossHudDrawer = { encounterKey, open: false, openAttackId: '' };
  }
  const attacks = sortBossHudAttacks(bt.attacks || []);
  const lethalCount = attacks.filter((a) => a?.risk === 'scripted_kill' || a?.risk === 'lethal_risk').length;
  const isOpen = Boolean(state.bossHudDrawer.open);
  const countBadge = lethalCount > 0
    ? `<span class="boss-hud-count-pill lethal">${lethalCount} Lethal</span>`
    : attacks.length > 0
      ? `<span class="boss-hud-count-pill">${attacks.length} Moves</span>`
      : '';

  const attackRowsHtml = attacks.length
    ? `<div class="boss-attack-list">${attacks.map((atk, idx) => {
        const atkId = String(atk?.id || `atk_${idx}`);
        const atkOpen = state.bossHudDrawer.openAttackId === atkId;
        const rm = getBossRiskBadgeMeta(atk?.risk);
        const metaParts = [atk?.phase, atk?.actor].filter(Boolean);
        return `<div class="boss-attack-item">
          <button type="button" class="boss-attack-toggle hud-interactive${atkOpen ? ' open' : ''}" data-boss-action="toggle-attack" data-attack-id="${escapeHtml(atkId)}" aria-expanded="${atkOpen ? 'true' : 'false'}">
            <span class="boss-risk-badge ${rm.cls}">${rm.label}</span>
            <span class="boss-attack-name">${escapeHtml(atk?.name || 'Attack')}</span>
            <span class="boss-hud-caret">${atkOpen ? '▾' : '▸'}</span>
          </button>
          ${atkOpen ? `<div class="boss-attack-detail">
            ${metaParts.length ? `<div class="boss-attack-meta muted">${escapeHtml(metaParts.join(' · '))}</div>` : ''}
            ${atk?.cue ? `<div><strong>Cue:</strong> ${escapeHtml(atk.cue)}</div>` : ''}
            ${atk?.response ? `<div><strong>Dodge:</strong> ${escapeHtml(atk.response)}</div>` : ''}
            ${atk?.effect ? `<div class="muted"><strong>Effect:</strong> ${escapeHtml(atk.effect)}</div>` : ''}
          </div>` : ''}
        </div>`;
      }).join('')}</div>`
    : '';

  const bodyHtml = isOpen
    ? `<div class="boss-hud-body">
        ${bt.damageType ? `<div class="boss-hud-dmg muted"><strong>Damage:</strong> ${escapeHtml(bt.damageType)}</div>` : ''}
        ${bt.watchOut ? `<div class="boss-hud-summary"><strong>Watch &amp; Dodge:</strong> ${escapeHtml(bt.watchOut)}</div>` : ''}
        ${attackRowsHtml}
        ${bt.special ? `<div class="muted" style="margin-top:3px;"><strong>Special:</strong> ${escapeHtml(bt.special)}</div>` : ''}
        ${bt.knownBug ? `<div class="boss-bug-warn">${escapeHtml(bt.knownBug)}</div>` : ''}
      </div>`
    : '';

  return `<div class="boss-tip-box boss-hud-drawer${isOpen ? ' open' : ''}">
    <button type="button" class="boss-hud-toggle hud-interactive" data-boss-action="toggle-drawer" aria-expanded="${isOpen ? 'true' : 'false'}" title="Click when you reach the boss to view attack tips">
      <span class="boss-hud-toggle-title">☠ Boss · ${escapeHtml(bt.boss || 'Area Boss')}</span>
      <span class="boss-hud-toggle-right">
        ${countBadge}
        <span class="boss-hud-click-hint">${isOpen ? 'Hide tips' : 'Click to see tips'} <span class="boss-hud-caret">${isOpen ? '▾' : '▸'}</span></span>
      </span>
    </button>
    ${bodyHtml}
  </div>`;
}

const ZONE_GUIDE_RETRY_MS = 5000;

// Reads the zones on screen again: the guide data was updated, or the first answer did not arrive.
async function refreshShownZoneGuides() {
  const isNewest = takeTicket('shown-zones');
  const { currentZone, zoneReqSeq, previewZone } = state;
  const readZone = (name) => localFetch(`/api/kb/zone?name=${encodeURIComponent(name)}`);
  try {
    const [current, preview] = await Promise.all([currentZone && readZone(currentZone), previewZone && readZone(previewZone.name)]);
    if (!isNewest()) return;
    if (current && zoneReqSeq === state.zoneReqSeq) {
      state.currentZoneGuide = current.campaignGuide || null;
      state.currentZoneKbEntries = current.entries || [];
    }
    if (preview && previewZone === state.previewZone) {
      state.previewZone = { ...previewZone, guide: preview.campaignGuide || null, entries: preview.entries || [] };
    }
    renderZoneGuideWidget();
  } catch {
    setTimeout(() => { if (isNewest() && zoneReqSeq === state.zoneReqSeq) refreshShownZoneGuides(); }, ZONE_GUIDE_RETRY_MS);
  }
}

function inTownOrHideout(zone) {
  const safety = state.lastZoneSafety;
  // When an areaCode was logged, inSafeZone is authoritative (distinguishes MapHideoutFelled_Claimable from HideoutFelled).
  if (safety?.zone === zone && typeof safety?.inSafeZone === 'boolean' && safety?.hasAreaCode) return safety.inSafeZone;
  if (/\bhideout\b/i.test(zone || '')) return true;
  if (safety?.zone === zone && typeof safety?.inSafeZone === 'boolean') return safety.inSafeZone;
  return Boolean(state.currentZoneGuide?.isTown);
}

function zoneContextKey(zoneName) {
  return inTownOrHideout(zoneName) ? 'townMinimized' : 'zoneMinimized';
}

function savedZoneMinimizedFor(zoneName) {
  const opts = state.clientConfig?.zoneGuideOptions || {};
  const key = zoneContextKey(zoneName);
  if (opts[key] !== undefined) return Boolean(opts[key]);
  return key === 'townMinimized' ? opts.autoMinimizeInTown !== false : false;
}

async function loadZoneGuide(zoneName, { recordVisit = true } = {}) {
  if (!zoneName) return;
  const known = findCampaignZoneByName(zoneName);
  zoneName = known?.name || zoneName;
  if (!recordVisit) {
    const previewSeq = ++state.previewZoneReqSeq;
    try {
      const data = await localFetch(`/api/kb/zone?name=${encodeURIComponent(zoneName)}`);
      if (previewSeq !== state.previewZoneReqSeq) return;
      state.previewZone = { name: data.campaignGuide?.name || zoneName, guide: data.campaignGuide || null, entries: data.entries || [] };
      applyHudLayout();
      renderZoneGuideWidget();
    } catch { /* leave the live guide intact */ }
    return;
  }
  ++state.previewZoneReqSeq;
  state.previewZone = null;
  const reqSeq = ++state.zoneReqSeq;
  const ownerCharKey = getActiveCharKey();
  const isNewZone = withoutZoneNote(state.currentZone) !== withoutZoneNote(zoneName);
  if (isNewZone) {
    cancelPendingQuestDwell();
    state.lastRecordedZoneKey = null;
    // What the app knows about the zone is shown at once. The last zone must not stay on screen until an answer comes.
    state.currentZoneGuide = known;
    state.currentZoneKbEntries = [];
    state.isAutoMinimizeDue = true;
  }
  state.currentZone = zoneName;
  state.currentZoneUnconfirmed = Boolean(state.autoCharacterUnverified);
  if (isNewZone) renderZoneGuideWidget();
  // The guide is shown to whoever is playing. Only the confirmed character that entered the zone is credited.
  const isOwnerPlaying = () => Boolean(ownerCharKey) && getActiveCharKey() === ownerCharKey;
  const data = await localFetch(`/api/kb/zone?name=${encodeURIComponent(zoneName)}`).catch(() => null);
  if (reqSeq !== state.zoneReqSeq) return;
  if (!data) setTimeout(() => { if (reqSeq === state.zoneReqSeq) refreshShownZoneGuides(); }, ZONE_GUIDE_RETRY_MS);
  try {
    if (data) {
      zoneName = data.campaignGuide?.name || zoneName;
      state.currentZone = zoneName;
      state.currentZoneGuide = data.campaignGuide || null;
      state.currentZoneKbEntries = data.entries || [];
    }
    const visitKey = `${ownerCharKey}|${withoutZoneNote(zoneName)}|${state.guideVisitOffset ?? ""}`;
    if (isOwnerPlaying() && state.lastRecordedZoneKey !== visitKey) {
      state.lastRecordedZoneKey = visitKey;
      const repeatedClick = state.confirmedClickZone === withoutZoneNote(zoneName);
      state.confirmedClickZone = null;
      if (!repeatedClick) await recordVisitedZone(zoneName, state.currentZoneGuide);
      if (reqSeq !== state.zoneReqSeq) return;
    }
    // Once per visit, whichever of its answers is the first to get here: the log reports the same zone again now and then,
    // and each context (Town/Hideout vs Maps/Campaign) remembers its own saved minimized state independently.
    if (state.isAutoMinimizeDue) {
      state.isAutoMinimizeDue = false;
      state.zoneHudManualMinimized = savedZoneMinimizedFor(zoneName);
      state.zoneHudAutoMinimized = false;
      state.zoneHudPanelOverride = false;
    }
    applyHudLayout();
    if (isOwnerPlaying()) noteReachedAct(state.currentZoneGuide?.progressAct || state.currentZoneGuide?.act);
    renderZoneGuideWidget();
    buildAdvisor?.onZoneChanged?.(zoneName);
  } catch { /* ignore */ }
}

function expandCampaignRewards(zones, rewardFacts = {}) {
  return (zones || []).map(zone => {
    if (!Array.isArray(zone.rewards)) return zone;
    return { ...zone, rewards: zone.rewards.flatMap(row => {
      const parts = Array.isArray(row.constituentRewardIds) ? row.constituentRewardIds.map(id => rewardFacts[id]) : [];
      if (rewardFacts[row.id]?.scope !== 'legacy_aggregate' || !parts?.length || !parts.every(Boolean)) return row;
      return parts.map(part => ({
        ...row, constituentRewardIds: undefined, id: part.rewardId, target: part.label,
        permanent: part.permanent, scope: part.scope, notFromBoss: row.notFromBoss === true || part.notFromBoss === true,
        reward: [part.choice?.options?.map(option => option.label).join(' / '), part.choice?.note].filter(Boolean).join(' · ') || row.reward,
      }));
    }) };
  });
}
async function populatePreviewZonesDropdown() {
  const sel = $('hud-preview-zone-select');
  try {
    const data = await localFetch('/api/campaign/zones');
    state.allCampaignZones = expandCampaignRewards(data.zones, data.rewardFacts || {});
    state.extraBosses = data.extraBosses || [];
    state.sourceDirectory = data.sourceDirectory || null;
    if ($('guide-sync-meta')) {
      $('guide-sync-meta').textContent = `Acts 1–6 (1.0 Launch · ${data.source === 'live-github' ? 'Live Synced' : 'Built-In'}${data.updatedAt ? ` ${data.updatedAt}` : ''})`;
    }
    sel.innerHTML = '<option value="">Preview Zone...</option>';
    for (const z of state.allCampaignZones) {
      const opt = document.createElement('option');
      opt.value = z.name;
      opt.textContent = `${typeof z.act === 'number' ? `Act ${z.act}` : z.act} · ${z.name}`;
      sel.appendChild(opt);
    }
    correctFurthestAct();
    renderGuideTabIfOpen();
    if (state.currentZone || state.previewZone) await refreshShownZoneGuides();
  } catch { /* ignore */ }
}

// ==========================================
// TRADE WHISPER BAR
// ==========================================
function renderWhisperBar(w, replies = state.clientConfig?.whisperOptions?.replies) {
  $('whisper-badge').textContent = w.isTrade ? 'Trade Whisper' : 'Whisper';
  $('whisper-sender').textContent = w.sender || 'Exile';
  $('whisper-price').textContent = w.price ? `· ${w.price}` : '';
  const details = [];
  if (w.item) details.push(w.item);
  if (w.stashTab) details.push(`Tab: "${w.stashTab}"`);
  if (!details.length && w.message) details.push(w.message);
  $('whisper-item-line').textContent = details.join('  ·  ');
  renderWaitingWhispers();

  const actionsEl = $('whisper-actions');
  actionsEl.innerHTML = '';
  const shownReplies = replies || [
    { label: 'Invite', template: '/invite {sender}' },
    { label: '1 min', template: '@{sender} 1 min, in a boss/map!' },
    { label: 'Sold', template: '@{sender} Sorry, already sold!' },
    { label: 'Ty', template: '@{sender} ty gl!' },
  ];
  shownReplies.forEach((rep, idx) => {
    if (!rep.label || !rep.template) return;
    const btn = document.createElement('button');
    btn.className = `btn ${idx === 0 ? 'btn-primary' : 'btn-secondary'} btn-sm`;
    btn.textContent = rep.label;
    btn.onclick = async () => {
      const cmd = rep.template.replace(/\{sender\}/gi, w.sender || '');
      if (state.whisperPreviewMode) {
        showToast('Whisper Bar Preview', `Would send in PoE 2: ${cmd}`);
        return;
      }
      const res = await api.sendChatCommand(cmd).catch(() => null);
      // The player is dealing with this buyer, so the bar stays on this whisper a while longer.
      if (state.activeWhisper === w) armWhisperHideTimer();
      if (res?.ok) {
        showToast(`Sent: ${rep.label}`, res.clipboardRestoreFailed
          ? `${cmd} was sent, but what you had copied before could not be put back. Copy it again before you paste.`
          : cmd);
        return;
      }
      // Meanwhile the bar may have closed or moved on to another whisper, which must not get this one's Copy button.
      const stillShown = state.activeWhisper === w;
      const copyHint = res?.clipboardProtected
        ? ' Or click Copy below, which replaces what is on your clipboard now.'
        : ' Or click Copy below and paste it yourself.';
      showToast(
        `${['timeout', 'bridge exited'].includes(res?.value) ? 'Not Confirmed' : 'Not Sent'}: ${rep.label}${w.sender ? ` (${w.sender})` : ''}`,
        `${res?.reason || 'Could not send the chat command to Path of Exile 2 right now.'}${stillShown ? copyHint : ''}`,
      );
      if (!stillShown) return;
      // Offer an explicit, user-activated manual Copy button instead of overwriting protected clipboard automatically!
      let manualCopyBtn = actionsEl.querySelector('.whisper-manual-copy-btn');
      if (!manualCopyBtn) {
        manualCopyBtn = document.createElement('button');
        manualCopyBtn.type = 'button';
        manualCopyBtn.className = 'btn btn-secondary btn-sm whisper-manual-copy-btn';
        actionsEl.appendChild(manualCopyBtn);
      }
      manualCopyBtn.textContent = `📋 Copy "${rep.label}"`;
      manualCopyBtn.title = `Explicitly copy "${cmd}" to your clipboard`;
      manualCopyBtn.onclick = async () => {
        if (await copyText(cmd)) showToast('Copied to Clipboard', 'Paste in PoE2 chat (Ctrl+V)');
      };
    };
    actionsEl.appendChild(btn);
  });
}

const WAITING_WHISPER_MAX_AGE_MS = 5 * 60 * 1000;
let whisperBarHovering = false;

function renderWaitingWhispers() {
  const count = state.whisperPreviewMode ? 0 : state.waitingWhispers.length;
  $('whisper-waiting').textContent = count ? `· ${count} more waiting` : '';
}

function armWhisperHideTimer() {
  clearTimeout(state.whisperHideTimer);
  const seconds = Math.max(10, Number(state.clientConfig?.whisperOptions?.autoHideSec || 45));
  const onTimeUp = () => {
    // The buttons must not change hands under the mouse of a player who is about to click one.
    if (whisperBarHovering) state.whisperHideTimer = setTimeout(onTimeUp, 2000);
    else showNextWhisper();
  };
  state.whisperHideTimer = setTimeout(onTimeUp, seconds * 1000);
}

function isWhisperWanted(whisper) {
  const opts = state.clientConfig?.whisperOptions || {};
  return opts.enabled !== false && (whisper.isTrade || !opts.tradeOnly);
}

// Ends the whisper on screen. One that is waiting takes its place, buyers first.
function showNextWhisper() {
  clearTimeout(state.whisperHideTimer);
  const waiting = state.waitingWhispers.filter((w) => isWhisperWanted(w) && Date.now() - w.receivedAt < WAITING_WHISPER_MAX_AGE_MS);
  const next = waiting.find((w) => w.isTrade) || waiting[0] || null;
  state.waitingWhispers = waiting.filter((w) => w !== next);
  state.activeWhisper = next;
  state.whisperPreviewMode = false;
  if (next) {
    renderWhisperBar(next);
    $('widget-whisperBar').classList.remove('hidden');
    armWhisperHideTimer();
  } else if (state.hudEditMode) {
    showWhisperExample();
  } else {
    $('widget-whisperBar').classList.add('hidden');
    whisperBarHovering = false;
    reconcileHudHoverPassthrough();
  }
}

function showWhisperExample(example = { sender: 'ExileBuyer', isTrade: true, item: 'Expert Dualstring Bow', price: '15 exalted', stashTab: 'Sell 1' }, replies = undefined) {
  state.whisperPreviewMode = true;
  renderWhisperBar(example, replies);
  $('widget-whisperBar').classList.remove('hidden');
}

function showWhisperBar(whisper) {
  if (!isWhisperWanted(whisper)) return;
  const active = state.activeWhisper;
  const isRepeated = (w) => w?.sender === whisper.sender && w.message === whisper.message;
  if (isRepeated(active)) {
    armWhisperHideTimer();
    return;
  }
  state.waitingWhispers = [...state.waitingWhispers.filter((w) => !isRepeated(w)), { ...whisper, receivedAt: Date.now() }];
  // The buttons belong to the buyer on screen, so other whispers wait. Only small talk gives way at once.
  if (active && (active.isTrade || whisperBarHovering)) renderWaitingWhispers();
  else showNextWhisper();
}

// ==========================================
// TOP-RIGHT AI / BUILD COACH RESPONSE POPUP
// ==========================================
let aiReadyPopupTimer = null;
let aiReadyPopupHovering = false;
let aiReadyPopupTarget = { tab: 'ask', subTab: null };

function stripMarkdownPreview(raw = '', maxLen = 190) {
  const el = document.createElement('div');
  el.innerHTML = renderCleanMarkdown(raw)
    .replace(/<pre class="md-pre">[^<]*<\/pre>/g, ' ')
    .replace(/<li>/g, '<li>• ')
    .replace(/<\/(?:p|li|div|blockquote|th|td)>|<br\/>/g, '$& ');
  // A summary is cut off after so many characters, also between two marks.
  const plain = el.textContent.replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
  if (plain.length <= maxLen) return plain;
  return `${plain.slice(0, maxLen - 1).trim()}…`;
}

function hideAiResponsePopup() {
  const el = $('ai-ready-popup');
  if (aiReadyPopupTimer) {
    clearTimeout(aiReadyPopupTimer);
    aiReadyPopupTimer = null;
  }
  const wasHovering = aiReadyPopupHovering;
  aiReadyPopupHovering = false;
  if (el) el.classList.add('hidden');
  if (wasHovering && !state.modalOpen && !state.hudEditMode && !state.tutorialOpen) {
    api.setHoverPassthrough?.(false);
  }
}

function scheduleAiReadyPopupAutoHide(delayMs = 20000) {
  if (aiReadyPopupTimer) clearTimeout(aiReadyPopupTimer);
  aiReadyPopupTimer = setTimeout(() => {
    if (!aiReadyPopupHovering) hideAiResponsePopup();
  }, delayMs);
}

function notifyAiResponseReady({ badge = '✨ AI Replied', meta = '', preview = '', targetTab = 'ask', targetSubTab = null, force = false } = {}) {
  const el = $('ai-ready-popup');
  if (!el) return;
  if (!force && state.modalOpen && state.activeTab === targetTab) {
    if (targetTab !== 'build' || !targetSubTab) return;
    const activeSub = document.querySelector('.build-subtab-btn.active')?.dataset?.bsub || '';
    if (activeSub === targetSubTab) return;
  }
  aiReadyPopupTarget = { tab: targetTab || 'ask', subTab: targetSubTab || null };
  const badgeEl = $('ai-ready-badge');
  if (badgeEl) {
    badgeEl.textContent = badge;
    badgeEl.className = `badge ${targetTab === 'build' || /coach/i.test(badge) ? 'badge-gold' : 'badge-blue'}`;
  }
  if ($('ai-ready-meta')) $('ai-ready-meta').textContent = meta || '';
  if ($('ai-ready-preview')) {
    $('ai-ready-preview').textContent = stripMarkdownPreview(preview) || 'Your answer is ready — click to view.';
  }
  el.classList.remove('hidden');
  scheduleAiReadyPopupAutoHide(20000);
}
window.POE2_NOTIFY_AI_READY = notifyAiResponseReady;

function wireAiReadyPopup() {
  const el = $('ai-ready-popup');
  if (!el || el.dataset.wired === '1') return;
  el.dataset.wired = '1';
  const jumpToTarget = () => {
    const t = aiReadyPopupTarget || { tab: 'ask', subTab: null };
    hideAiResponsePopup();
    openModal(t.tab || 'ask');
    if (t.tab === 'build' && t.subTab) {
      setTimeout(() => {
        document.querySelector(`.build-subtab-btn[data-bsub="${t.subTab}"]`)?.click();
      }, 30);
    }
  };
  el.addEventListener('click', (e) => {
    if (e.target.closest('#ai-ready-close-btn')) return;
    jumpToTarget();
  });
  $('ai-ready-open-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    jumpToTarget();
  });
  $('ai-ready-close-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    hideAiResponsePopup();
  });
  el.addEventListener('mouseenter', () => {
    aiReadyPopupHovering = true;
    if (aiReadyPopupTimer) clearTimeout(aiReadyPopupTimer);
  });
  el.addEventListener('mouseleave', () => {
    aiReadyPopupHovering = false;
    scheduleAiReadyPopupAutoHide(8000);
  });
}

// Reads the short version of an answer aloud when the player has asked for that in Settings. An answer without a summary
// comes with its first line as one, and that can be a heading.
function speakAnswer(summary, answer) {
  if (!state.clientConfig?.voiceTldrEnabled || !('speechSynthesis' in window)) return;
  const isSentence = (line) => /[\p{L}\p{N}]/u.test(line || '') && !/^\s*#{1,6}\s/.test(line);
  const lines = String(answer || '').split('\n');
  const correction = lines.find(line => /^(?:Do not use the Omen |Hold the refund\b|No Path of Building calculation was run\b)/i.test(line));
  const words = stripMarkdownPreview(correction || [summary, ...lines].find(isSentence) || summary, 300);
  if (!words) return;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(words);
    u.rate = 1.08;
    u.volume = 0.65;
    window.speechSynthesis.speak(u);
  } catch { /* ignore */ }
}

// ==========================================
// MODAL & TABS
// ==========================================
let buildAdvisor = null;
// Set in init(). The Starter Guide covers the other windows, so it closes when one of them opens.
let closeStarterGuide = () => {};

// What the main process said about the pause when it opened this window.
let pauseAnswer = null;

const NOT_PAUSED_ADVICE = {
  'needs-screenshot-consent': 'Auto-Pause has to look at the game window first, to see whether the game is already paused. Allow that here, and press Esc in PoE 2 if you are in a combat zone!',
  'allowed-just-now': 'Auto-Pause works from the next time you open this window. For now, press Esc in PoE 2 if you are in a combat zone!',
  'panel-open': 'A game panel such as your inventory or stash is open, and the pause key would only close it. Press Esc in PoE 2 until its pause menu opens!',
  'non-english-client': 'Auto-Pause can only read the English game. Press Esc in PoE 2 yourself if you are in a combat zone!',
};

function showPauseAnswer(answer) {
  pauseAnswer = answer;
  const { gamePaused, inSafeZone, pauseReason } = answer || {};
  const isUncertain = pauseReason === 'ocr-uncertain' || pauseReason === 'pause-dispatched-unconfirmed';
  $('not-paused-warning-banner').classList.toggle('hidden', Boolean(inSafeZone) || !(gamePaused === false || isUncertain));
  $('not-paused-warning-text').innerHTML = isUncertain
    ? '⚠️ <strong>PAUSE NOT CONFIRMED</strong> — Auto-pause could not confirm pause state. Check that PoE 2 is paused before continuing.'
    : `⚠️ <strong>WARNING: GAME NOT PAUSED!</strong> — ${escapeHtml(NOT_PAUSED_ADVICE[pauseReason] || 'Press Esc in PoE 2 if you are in a combat zone!')}`;
  $('allow-screen-capture-btn').classList.toggle('hidden', pauseReason !== 'needs-screenshot-consent');
}

function chatScrollParents(el) {
  const parents = [];
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (node.matches?.('.tab-view, .build-stage, #build-sub-coach, #build-main-content')) parents.push(node);
  }
  return parents;
}

function isChatFeedNearBottom(el) {
  if (!el || !el.scrollHeight || !el.clientHeight) return true;
  if (el.scrollHeight - el.scrollTop - el.clientHeight > 60) return false;
  const bottom = el.getBoundingClientRect?.().bottom;
  return !Number.isFinite(bottom) || chatScrollParents(el).every(parent => {
    if (!parent.clientHeight || parent.scrollHeight <= parent.clientHeight) return true;
    const parentTop = parent.getBoundingClientRect().top + (parent.clientTop || 0);
    const relBottom = bottom - parentTop;
    return relBottom >= 0 && relBottom - parent.clientHeight <= 60;
  });
}

const pendingChatScroll = new WeakMap();
function scrollChatFeedToBottom(el, { force = false, wasNearBottom = isChatFeedNearBottom(el) } = {}) {
  if (!el || (!force && !wasNearBottom)) return;
  const parents = chatScrollParents(el);
  // Do not move a tab that is no longer shown or the viewport outside the overlay.
  if (el.closest?.('.hidden, [hidden]')) return;
  pendingChatScroll.get(el)?.();
  const surfaces = [el, ...parents];
  const listenerTarget = parents.at(-1) || el;
  let stopped = false;
  const stop = () => {
    stopped = true;
    listenerTarget.removeEventListener?.('wheel', stop, true);
    listenerTarget.removeEventListener?.('touchmove', stop, true);
    if (pendingChatScroll.get(el) === stop) pendingChatScroll.delete(el);
  };
  const snap = () => {
    if (el.scrollHeight > 0) el.scrollTop = el.scrollHeight;
    const composer = el.id === 'build-coach-thread'
      ? el.parentElement?.querySelector?.('.build-coach-composer')
      : (el.id === 'ask-chat-thread' ? $('ask-input') : null);
    for (const parent of parents) {
      if (parent.scrollHeight <= parent.clientHeight || !parent.clientHeight) continue;
      const elBottom = el.getBoundingClientRect().bottom;
      const composerBottom = composer && !composer.closest?.('.hidden, [hidden]') ? composer.getBoundingClientRect().bottom : NaN;
      // Include the composer only when both the newest reply bottom and composer can fit together in the viewport;
      // on very short viewports (e.g. 1024x575), keep the newest reply bottom cleanly onscreen with zero oscillation.
      const bottom = Number.isFinite(composerBottom) && composerBottom >= elBottom && (composerBottom - elBottom <= parent.clientHeight - 96)
        ? composerBottom
        : elBottom;
      const viewport = parent.getBoundingClientRect();
      const viewTop = viewport.top + (parent.clientTop || 0);
      const viewBottom = viewTop + parent.clientHeight;
      const overflow = bottom - viewBottom;
      if (overflow > 0) {
        parent.scrollTop += Math.ceil(overflow) + 1;
      } else if (elBottom < viewTop + Math.min(80, parent.clientHeight)) {
        const desiredBottom = viewTop + Math.min(parent.clientHeight - 8, Math.max(120, el.clientHeight));
        parent.scrollTop = Math.max(0, parent.scrollTop - Math.ceil(desiredBottom - elBottom));
      }
    }
  };
  snap();
  if (typeof requestAnimationFrame !== 'function') return;
  pendingChatScroll.set(el, stop);
  listenerTarget.addEventListener?.('wheel', stop, { capture: true, passive: true });
  listenerTarget.addEventListener?.('touchmove', stop, { capture: true, passive: true });
  let lastTop = surfaces.map(node => node.scrollTop);
  const afterLayout = frame => {
    if (stopped || el.closest?.('.hidden, [hidden]') ||
        surfaces.some((node, i) => node.scrollTop < lastTop[i] - 2)) {
      stop();
      return;
    }
    snap();
    lastTop = surfaces.map(node => node.scrollTop);
    if (frame === 1) requestAnimationFrame(() => afterLayout(2));
    else stop();
  };
  requestAnimationFrame(() => afterLayout(1));
}
window.POE2_SCROLL_CHAT_NEAR_BOTTOM = isChatFeedNearBottom;
window.POE2_SCROLL_CHAT_BOTTOM = scrollChatFeedToBottom;
window.POE2_CHAT_SCROLL_PARENT = (el) => chatScrollParents(el).find((p) => p.scrollHeight > p.clientHeight && p.scrollTop > 0) || null;

function openModal(tab = 'ask') {
  if (state.hudEditMode) setHudEditMode(false);
  state.modalOpen = true;
  closeStarterGuide();
  $('modal-shell').classList.remove('hidden');
  api.setInteractive(true);
  syncHotkeyUi();
  switchTab(tab);
}

function closeFeedbackReviewModal() {
  $('feedback-review-modal')?.classList.add('hidden');
}

let activePauseConfirmGen = 0;
let pendingPauseConfirm = null;

function applyInitialPauseBanner(openGen, fallbackInfo) {
  activePauseConfirmGen = Number.isInteger(openGen) && openGen > 0 ? openGen : 0;
  if (pendingPauseConfirm && activePauseConfirmGen && pendingPauseConfirm.openGen === activePauseConfirmGen) {
    const buffered = pendingPauseConfirm;
    pendingPauseConfirm = null;
    showPauseAnswer(buffered);
    return;
  }
  if (pendingPauseConfirm && activePauseConfirmGen && pendingPauseConfirm.openGen < activePauseConfirmGen) {
    pendingPauseConfirm = null;
  }
  showPauseAnswer(fallbackInfo);
}

function closeModal(keepInteractive = false, dismissToGame = true) {
  if (state.activeTab === 'craft') window.POE2_CRAFT_HELPER?.onHidden?.();
  if (state.activeTab === 'trade-adviser') window.POE2_TRADE_ADVISER?.onHidden?.();
  closePriceItemPreview();
  closeFeedbackReviewModal();
  if (legalModalVisible('legal-document-modal')) closeLegalDocument();
  $('voice-dictation-notice').classList.add('hidden');
  buildAdvisor?.onHidden?.();
  state.modalOpen = false;
  activePauseConfirmGen = 0;
  pendingPauseConfirm = null;
  showPauseAnswer(null);
  $('modal-shell').classList.add('hidden');
  stopDictationOnLeave();
  lastHudOverInteractive = false;
  if (!keepInteractive && !state.hudEditMode && !state.tutorialOpen) {
    api.setInteractive(false, dismissToGame);
    reconcileHudHoverPassthrough();
  }
}

function switchTab(tab) {
  if (tab !== 'craft' && state.activeTab === 'craft') window.POE2_CRAFT_HELPER?.onHidden?.();
  if (tab !== 'trade-adviser' && state.activeTab === 'trade-adviser') window.POE2_TRADE_ADVISER?.onHidden?.();
  if (tab !== 'price') closePriceItemPreview();
  if (tab !== 'build') buildAdvisor?.onHidden?.();
  if (tab !== 'ask') {
    $('voice-dictation-notice').classList.add('hidden');
    stopDictationOnLeave();
  }
  state.activeTab = tab;
  logAction('renderer', 'tab:switch', { tab });
  if (state.modalOpen && aiReadyPopupTarget?.tab === tab && !aiReadyPopupTarget?.subTab) {
    hideAiResponsePopup();
  }
  document.querySelectorAll('.tab-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tab));
  document.querySelectorAll('.tab-view').forEach((sec) => sec.classList.toggle('hidden', sec.id !== `tab-${tab}`));
  if (tab === 'ask') {
    syncAskCoachWithBuild();
    scrollChatFeedToBottom($('ask-chat-thread'), { force: true });
    setTimeout(() => $('ask-input')?.focus({ preventScroll: true }), 30);
  }
  if (tab === 'build') buildAdvisor?.onTabOpened();
  if (tab === 'craft') window.POE2_CRAFT_HELPER?.onTabOpened();
  if (tab === 'trade-adviser') void window.POE2_TRADE_ADVISER?.onTabOpened?.();
  if (tab === 'kb') loadKbList();
  if (tab === 'regex') renderRegexCreator();
  if (tab === 'guide') {
    renderPoE2GuideView();
    if (state.guideSubTab === 'verisium') refreshVerisiumDialogueStatus({ rerender: true });
  }
  if (tab === 'ninja') loadNinjaHub();
  if (tab === 'aiSetup') populateAiSetupTab();
  if (tab === 'settings') populateSettingsForm();
}

// ==========================================
// CURRENCY RATES
// ==========================================
function formatQuoteNumber(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 10) return String(Number(n.toFixed(1)));
  if (n >= 0.05) return String(Number(n.toFixed(2)));
  return String(Number(n.toPrecision(3)));
}

function formatCurrencyRateDisplay(r, divineRate) {
  const hasVerifiedEx =
    r?.exaltedConversionVerified === true &&
    r?.exaltedValue !== null &&
    r?.exaltedValue !== undefined &&
    Number.isFinite(Number(r.exaltedValue)) &&
    Number(r.exaltedValue) > 0;
  if (!hasVerifiedEx) {
    const rawVal = Number(r?.originalValue ?? r?.primaryValue ?? r?.divineValue ?? 0);
    const rawCur = String(r?.originalCurrency || r?.primaryCurrency || (Number(r?.divineValue) > 0 ? 'divine' : '')).trim().toLowerCase();
    const curShort = rawCur === 'divine' ? 'div' : rawCur === 'chaos' ? 'chaos' : rawCur === 'exalted' ? 'ex' : (rawCur || 'unverified');
    if (Number.isFinite(rawVal) && rawVal > 0 && rawCur) {
      const valStr = formatQuoteNumber(rawVal);
      return rawCur === 'divine'
        ? `<span style="color:#f5d08a;font-weight:700;">${valStr} div</span>`
        : `${valStr} ${escapeHtml(curShort)}`;
    }
    return 'Price unavailable';
  }
  const ex = Number(r.exaltedValue);
  const exStr = `${formatQuoteNumber(ex)} ex`;
  const effectiveDivRate = Number(divineRate || 0);
  let divVal = Number(r?.divineValue || 0);
  if (!divVal && effectiveDivRate > 0 && ex >= effectiveDivRate) {
    divVal = ex / effectiveDivRate;
  }
  if (divVal >= 1) {
    return `<span style="color:#f5d08a;font-weight:700;">${formatQuoteNumber(divVal)} div</span> <span class="muted">(${exStr})</span>`;
  }
  return exStr;
}

function formatTrendBadge(changePct) {
  if (changePct === null || changePct === undefined || Number.isNaN(Number(changePct))) return '';
  const n = Math.round(Number(changePct));
  if (n > 0) return `<span class="trend-up" title="7-day price trend">▲ +${n}%</span>`;
  if (n < 0) return `<span class="trend-down" title="7-day price trend">▼ ${n}%</span>`;
  return `<span class="muted small">0%</span>`;
}

function getSelectedNinjaLeague() {
  return $('ninja-league-select')?.value || state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
}

function onNinjaLeagueChanged() {
  state.ninjaSearchResults = null;
  state.ninjaData = null;
  state.ninjaReqSeq += 1; // whatever is still loading belongs to the league before
  if (state.modalOpen && state.activeTab === 'ninja') loadNinjaHub(false);
}

function getNinjaSearchText() {
  return ($('ninja-search-input')?.value || '').trim();
}

function renderNinjaOverviewMeta() {
  const d = state.ninjaData;
  const title = `${d.league} · ${d.categoryLabel || d.category}`;
  if (d.unavailable || d.error) {
    $('ninja-meta').textContent = d.source === 'manual-trade-site'
      ? title + ' · Check the official trade site for this category.'
      : title + ' · Exchange prices are unavailable.';
    return;
  }
  const divNote = d.divineExaltedRate ? ' · 1 Divine = ' + formatQuoteNumber(d.divineExaltedRate) + ' ex' : '';
  const sourceNote = d.historyHour != null ? ' · completed exchange hour' : '';
  const coverageNote = d.possiblyTruncated ? ' · This exchange hour may be incomplete.' : '';
  $('ninja-meta').textContent = title + ' (' + (d.totalItems ?? d.rates?.length ?? 0) + ' items)' + divNote + sourceNote + coverageNote;
}

// Price reads must finish even if the local service stops answering.
async function exchangeFetch(endpoint, signal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  let timer;
  try {
    const timedOut = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error('The price service took too long to answer.'));
        controller.abort();
      }, 22000);
    });
    return await Promise.race([localFetch(endpoint, {signal: controller.signal}), timedOut]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

async function loadNinjaCategories(signal) {
  if (!state.ninjaCategories.length) {
    const meta = await exchangeFetch('/api/ninja/categories', signal);
    if (!Array.isArray(meta.categories)) throw new Error('The price category list did not arrive.');
    state.ninjaCategories = meta.categories;
    for (const l of meta.leagues || []) leagueOption($('ninja-league-select'), l.name);
  }
  return state.ninjaCategories;
}

async function loadNinjaHub(forceRefresh = false) {
  clearTimeout(state.ninjaSearchTimer);
  const reqSeq = ++state.ninjaReqSeq;
  const pillsEl = $('ninja-category-pills');
  // Without the list the most important categories are offered. The next click asks for all of them again.
  const categories = await loadNinjaCategories().catch(() => [
    { id: 'Currency', label: 'Currency', icon: '🪙' },
    { id: 'Fragments', label: 'Fragments & Keys', icon: '🗝️' },
    { id: 'LineageSupportGems', label: 'Lineage Supports', icon: '💎' },
  ]);
  if (reqSeq !== state.ninjaReqSeq) return;

  if (pillsEl) {
    pillsEl.innerHTML = '';
    const groups = ['General', 'Equipment', 'Atlas'];
    const byGroup = new Map(groups.map((g) => [g, []]));
    for (const cat of categories) {
      const g = cat.group && byGroup.has(cat.group) ? cat.group : 'General';
      byGroup.get(g).push(cat);
    }
    for (const gName of groups) {
      const cats = byGroup.get(gName) || [];
      if (!cats.length) continue;
      const row = document.createElement('div');
      row.className = 'ninja-group-row';
      const lbl = document.createElement('span');
      lbl.className = 'ninja-group-label';
      lbl.textContent = gName;
      row.appendChild(lbl);
      for (const cat of cats) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ninja-cat-btn ${!state.ninjaSearchResults && cat.id === state.ninjaActiveCategory ? 'active' : ''}`;
        btn.textContent = `${cat.icon || ''} ${cat.label}`.trim();
        btn.onclick = () => {
          state.ninjaActiveCategory = cat.id;
          state.ninjaSearchResults = null;
          if ($('ninja-search-input')) $('ninja-search-input').value = '';
          loadNinjaHub(false);
        };
        row.appendChild(btn);
      }
      pillsEl.appendChild(row);
    }
  }

  const activeSearchQ = getNinjaSearchText();
  if (activeSearchQ.length >= 2) {
    return runNinjaGlobalSearch(activeSearchQ, forceRefresh);
  }
  // Until the answer is here nothing on hand belongs to the selected league and category.
  state.ninjaSearchResults = null;
  state.ninjaData = null;

  const listEl = $('ninja-list');
  const metaEl = $('ninja-meta');
  if (!listEl || !metaEl) return;
  metaEl.textContent = 'Loading prices for ' + getSelectedNinjaLeague() + '…';
  listEl.innerHTML = '<div class="muted small">⏳ Loading completed prices from the Path of Exile 2 exchange history...</div>';

  try {
    const data = await exchangeFetch(
      `/api/ninja/overview?league=${encodeURIComponent(getSelectedNinjaLeague())}&type=${encodeURIComponent(state.ninjaActiveCategory)}${forceRefresh ? '&refresh=1' : ''}`
    );
    if (reqSeq !== state.ninjaReqSeq) return;
    if (!Array.isArray(data.rates)) throw new Error('No price list was returned.');
    state.ninjaData = data;
    renderNinjaOverviewMeta();
    renderNinjaList();
  } catch (err) {
    if (reqSeq !== state.ninjaReqSeq) return;
    metaEl.textContent = 'Exchange history is not available right now.';
    listEl.innerHTML = `<div class="muted small">Could not load exchange prices: ${escapeHtml(err.message)}</div>`;
  }
}

async function runNinjaGlobalSearch(q, forceRefresh = false) {
  const listEl = $('ninja-list');
  const metaEl = $('ninja-meta');
  if (!listEl || !metaEl) return;

  const reqSeq = ++state.ninjaReqSeq;
  metaEl.textContent = `Searching available exchange prices for "${q}"...`;
  listEl.innerHTML = '<div class="muted small">Searching completed Path of Exile 2 exchange trades...</div>';
  try {
    const data = await exchangeFetch(`/api/ninja/search?league=${encodeURIComponent(getSelectedNinjaLeague())}&q=${encodeURIComponent(q)}${forceRefresh ? '&refresh=1' : ''}`);
    if (reqSeq !== state.ninjaReqSeq) return;
    if (!Array.isArray(data.rates)) throw new Error('No search result was returned.');
    state.ninjaSearchResults = data;
    const divNote = data.divineExaltedRate ? ` · 1 Divine = ${formatQuoteNumber(data.divineExaltedRate)} ex` : '';
    const count = `${data.totalMatches || 0} match${data.totalMatches === 1 ? '' : 'es'}`;
    const noPrices = data.unavailable && !data.rates.length;
    const availableNote = noPrices ? 'The price service did not answer.'
      : count + (data.unavailable ? ' · Some prices were unavailable.'
        : data.possiblyTruncated ? ' · This exchange hour may be incomplete.' : '') + divNote;
    metaEl.textContent = `Search "${data.query}" (${data.league}) · ${availableNote}`;
    renderNinjaList();
  } catch (err) {
    if (reqSeq !== state.ninjaReqSeq) return;
    state.ninjaSearchResults = null;
    metaEl.textContent = 'The search did not work.';
    listEl.innerHTML = `<div class="muted small">Could not search exchange history: ${escapeHtml(err?.message || 'no answer')}. Click Refresh to try again.</div>`;
  }
}

function renderNinjaList() {
  const listEl = $('ninja-list');
  if (!listEl) return;
  const q = ($('ninja-search-input')?.value || '').trim().toLowerCase();
  const isGlobal = Boolean(q.length >= 2 && state.ninjaSearchResults);
  const data = isGlobal ? state.ninjaSearchResults : state.ninjaData;
  if (!data || !Array.isArray(data.rates) || !data.rates.length) {
    listEl.innerHTML = `<div class="muted small">${escapeHtml(
      isGlobal
        ? (data.unavailable ? 'Could not load prices. Click Refresh to try again.'
          : data.possiblyTruncated ? 'No match in the available exchange prices. This exchange hour may be incomplete.'
          : `No exchange prices matched "${q}".`)
        : !data ? 'No prices loaded yet. Click Refresh to try again.' : (data.error ||
          (data.unavailable ? 'Could not load prices. Click Refresh to try again.'
          : data.possiblyTruncated ? 'No prices from this category are shown. This exchange hour may be incomplete.'
          : 'No completed exchange prices for this category and league.'))
    )}</div>`;
    return;
  }
  const filtered = isGlobal
    ? data.rates
    : (q ? data.rates.filter((r) => `${r.name || ''} ${r.baseType || ''} ${r.variant || ''}`.toLowerCase().includes(q)) : data.rates);
  if (!filtered.length) {
    listEl.innerHTML = `<div class="muted small">No items matched "${escapeHtml(q)}". Type 2+ characters to search available exchange prices!</div>`;
    return;
  }
  const sameLeagueNinjaRate = (state.ninjaData && data && String(state.ninjaData.league || '').toLowerCase() === String(data.league || '').toLowerCase())
    ? state.ninjaData.divineExaltedRate
    : 0;
  const divRate = data.divineExaltedRate || sameLeagueNinjaRate || 0;
  listEl.innerHTML = '';
  for (const r of filtered.slice(0, 150)) {
    const row = document.createElement('div');
    row.className = 'ninja-row';
    const iconHtml = r.icon ? `<img class="ninja-icon" src="${escapeHtml(r.icon)}" alt="" loading="lazy" />` : '';
    const subHtml = r.subLabel ? `<span class="ninja-sublabel">${escapeHtml(r.subLabel)}</span>` : '';
    const catBadgeHtml = isGlobal && r.categoryLabel
      ? `<span class="ninja-cat-badge">${escapeHtml(`${r.categoryIcon || ''} ${r.categoryLabel}`.trim())}</span>`
      : '';
    row.innerHTML = `
      <div class="ninja-row-left">
        ${iconHtml}
        <span class="ninja-name" title="${escapeHtml(r.name)}${r.subLabel ? ` (${escapeHtml(r.subLabel)})` : ''}">${escapeHtml(r.name)}${subHtml}</span>
        ${catBadgeHtml}
      </div>
      <div class="ninja-row-right">
        <span class="currency-val">${formatCurrencyRateDisplay(r, divRate)}</span>
        ${formatTrendBadge(r.changePct)}
        <button type="button" class="ninja-link-btn" title="Open price source">↗</button>
      </div>
    `;
    row.querySelector('.ninja-link-btn').onclick = () => {
      if (r.ninjaUrl) openExternalLink(r.ninjaUrl);
    };
    listEl.appendChild(row);
  }
  const total = isGlobal ? Number(data.totalMatches) || filtered.length : filtered.length;
  const shown = Math.min(filtered.length, 150);
  if (total > shown) {
    const hint = document.createElement('div');
    hint.className = 'muted small';
    hint.textContent = `Showing ${shown} of ${total} items. Narrow your search to see more.`;
    listEl.prepend(hint);
  }
}

// ==========================================
// ASK AI + MULTI-SCREENSHOT PASTE + GPT LIVE DICTATION + SAVE TO KB
// ==========================================
function createAskAttachments() {
  return { itemText: '', screenshotBase64: null, screenshots: [], audioBase64: null, audioMimeType: 'audio/webm', audioDurationSec: 0 };
}

function setAskStatus(text) {
  const el = $('ask-status');
  if (!el) return;
  el.textContent = text;
  el.classList.remove('hidden');
}

function readBlobAsDataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.readAsDataURL(blob);
  });
}

// Called whenever the composer goes on to another question: a new capture, a starter prompt, a sent question.
function startNewAskDraft() {
  const rec = state.liveDictation.recording;
  if (rec && !rec.finishing) return; // the player is in the middle of speaking this question, so it goes on
  state.askDraftId += 1;
  // Words that are still being written down belong to the question before and must not hold up this one.
  if (rec) endDictation(rec, 'superseded');
}

// Hands the question to a request and leaves an empty composer for the next one, so the answer has nothing to clear.
function takeAskComposer() {
  const taken = { text: $('ask-input').value, attachments: state.askAttachments, coachChips: state.askCoachChips };
  $('ask-input').value = '';
  state.askAttachments = createAskAttachments();
  state.askCoachChips = [];
  startNewAskDraft();
  taken.nextDraftId = state.askDraftId;
  renderAskChips();
  renderAskCoachChips();
  return taken;
}

// Puts an unanswered question back, unless the next one has already been started.
function giveBackAskComposer(taken) {
  const { itemText, audioBase64 } = state.askAttachments;
  const nextStarted = state.askDraftId !== taken.nextDraftId || state.liveDictation.active || state.liveDictation.recording
    || $('ask-input').value.trim() || itemText || audioBase64 || getAskScreenshotsList().length || state.askCoachChips.length;
  if (nextStarted) return false;
  $('ask-input').value = taken.text;
  state.askAttachments = taken.attachments;
  state.askCoachChips = taken.coachChips;
  renderAskChips();
  renderAskCoachChips();
  return true;
}

function getAskScreenshotsList() {
  const list = Array.isArray(state.askAttachments.screenshots) ? [...state.askAttachments.screenshots] : [];
  if (state.askAttachments.screenshotBase64 && !list.includes(state.askAttachments.screenshotBase64)) {
    list.unshift(state.askAttachments.screenshotBase64);
  }
  return list.slice(0, 4);
}

function addAskScreenshotDataUrl(dataUrl, draftId = state.askDraftId) {
  if (!dataUrl || !String(dataUrl).startsWith('data:image/')) return false;
  if (draftId !== state.askDraftId) {
    showToast('Screenshot Not Attached', 'Another question was started while the screenshot was loading. Add it again if you still need it.');
    return false;
  }
  const list = getAskScreenshotsList();
  if (list.length >= 4) {
    showToast('Max 4 Screenshots', 'Remove an attached screenshot before adding another.');
    return false;
  }
  list.push(dataUrl);
  state.askAttachments.screenshots = list;
  state.askAttachments.screenshotBase64 = list[0] || null;
  renderAskChips({ flash: true });
  return true;
}

function renderAskChips({ flash = false } = {}) {
  const chips = $('ask-chips');
  if (!chips) return;
  chips.innerHTML = '';
  const summaryParts = [];
  const rawItemText = typeof state.askAttachments.itemText === 'string' ? state.askAttachments.itemText : '';
  if (rawItemText) {
    const firstLine = rawItemText.split(/\r?\n/).find((l) => l && !l.startsWith('Item Class:') && !l.startsWith('Rarity:')) || 'Hovered Item';
    const c = document.createElement('span');
    c.className = 'chip';
    c.innerHTML = `⚔ Item: ${escapeHtml(firstLine.slice(0, 32))} <button type="button" title="Remove item">×</button>`;
    c.querySelector('button').onclick = () => { state.askAttachments.itemText = ''; renderAskChips(); };
    chips.appendChild(c);
    summaryParts.push('1 item');
  }

  const shots = getAskScreenshotsList();
  const strip = $('ask-snips-strip');
  $('screenshot-preview-wrap')?.classList.add('hidden');
  if (shots.length) {
    const c = document.createElement('span');
    c.className = 'chip';
    c.innerHTML = `📷 ${shots.length} Screenshot${shots.length === 1 ? '' : 's'} ready <button type="button" title="Remove all screenshots">×</button>`;
    c.querySelector('button').onclick = () => {
      state.askAttachments.screenshots = [];
      state.askAttachments.screenshotBase64 = null;
      renderAskChips();
    };
    chips.appendChild(c);
    summaryParts.push(`${shots.length} screenshot${shots.length === 1 ? '' : 's'}`);
    if (strip) {
      strip.classList.remove('hidden');
      strip.innerHTML = shots
        .map((url, idx) => `<div class="idea-snip-thumb"><img src="${url}" alt="Attached screenshot ${idx + 1}" /><button type="button" class="idea-snip-remove" data-ask-snip-idx="${idx}" title="Remove screenshot">✕</button></div>`)
        .join('');
      strip.querySelectorAll('.idea-snip-remove').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = getAskScreenshotsList();
          next.splice(Number(btn.dataset.askSnipIdx), 1);
          state.askAttachments.screenshots = next;
          state.askAttachments.screenshotBase64 = next[0] || null;
          renderAskChips();
        });
      });
    }
  } else if (strip) {
    strip.classList.add('hidden');
    strip.innerHTML = '';
  }

  if (state.askAttachments.audioBase64) {
    const c = document.createElement('span');
    c.className = 'chip';
    c.innerHTML = `🎤 Voice clip (${state.askAttachments.audioDurationSec}s) <button type="button" title="Remove voice clip">×</button>`;
    c.querySelector('button').onclick = () => { state.askAttachments.audioBase64 = null; state.askAttachments.audioDurationSec = 0; renderAskChips(); };
    chips.appendChild(c);
    summaryParts.push('1 voice clip');
  }

  const bar = $('ask-attach-bar');
  const summaryEl = $('ask-attach-summary');
  const hasAny = summaryParts.length > 0;
  if (bar) {
    bar.classList.toggle('hidden', !hasAny);
    if (hasAny && summaryEl) {
      summaryEl.textContent = `✅ Attached & ready to send: ${summaryParts.join(' · ')}`;
    }
    if (hasAny && flash) {
      bar.classList.remove('attach-flash');
      void bar.offsetWidth;
      bar.classList.add('attach-flash');
    }
  }
  const sendBtn = $('ask-send-btn');
  if (sendBtn && !state.askInFlight) {
    if (shots.length) sendBtn.textContent = `Send · 📷${shots.length}`;
    else if (hasAny) sendBtn.textContent = 'Send · 📎';
    else sendBtn.textContent = 'Send';
  }
}

async function attachImageFromNativeClipboard({ silentIfEmpty = false } = {}) {
  if (!api.readClipboardImage) return false;
  const draftId = state.askDraftId;
  let res = null;
  try {
    res = await api.readClipboardImage();
  } catch (err) {
    res = { ok: false, error: err?.message || 'Could not read image from clipboard.' };
  }
  if (res?.error) {
    showToast('Clipboard Read Failed', res.error);
    flashButtonFeedback($('ask-paste-img-btn'), 'Read Failed', { isError: true, restoreLabel: '📋 Paste Image' });
    return false;
  }
  if (res?.ok && res.dataUrl) {
    if (addAskScreenshotDataUrl(res.dataUrl, draftId)) {
      showToast('Screenshot Attached!', `${getAskScreenshotsList().length}/4 screenshots ready to send.`);
      flashButtonFeedback($('ask-paste-img-btn'), `✓ Attached (${getAskScreenshotsList().length}/4)`, { restoreLabel: '📋 Paste Image' });
      return true;
    }
    return false;
  }
  if (!silentIfEmpty) {
    showToast('No Image on Clipboard', 'Take a screenshot with Win+Shift+S (or PrintScreen) first, then press Ctrl+V or click Paste Image!');
    flashButtonFeedback($('ask-paste-img-btn'), 'No Image', { isError: true, restoreLabel: '📋 Paste Image' });
  }
  return false;
}

// What an utterance adds to the text that the player has corrected: its words after the `kept` ones. The final text can
// have other words than the one shown until then ("twenty five" becomes "25"), so then it goes on after the words that the
// corrected text ends with, or else the words are counted.
function readWordsAfterKept({ text, kept }, corrected) {
  // Chinese, Japanese and Thai have no spaces between words.
  if (/^[^\s]*[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Thai}][^\s]*$/u.test(text.trim())) return text.slice(kept.length);
  if (!text.startsWith(kept)) {
    const toWords = (value) => value.trim().split(/\s+/);
    const toKey = (words) => words.map((word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')).join(' ');
    const [final, own, shown] = [toWords(text), toWords(corrected), toWords(kept)];
    // Only capitals and punctuation have changed, so a word that the player deleted at the end is known as well.
    if (toKey(final.slice(0, shown.length)).startsWith(toKey(shown))) return ` ${final.slice(shown.length).join(' ')}`;
    let count = Math.min(final.length, own.length);
    while (count && toKey(final.slice(0, count)) !== toKey(own.slice(-count))) count -= 1;
    return ` ${final.slice(count || shown.length).join(' ')}`;
  }
  const rest = text.slice(kept.length);
  // The end of a half-shown word belongs to that word, and the player may have replaced it.
  return corrected.endsWith(/\S*$/.exec(kept)[0]) ? rest : rest.replace(/^\S*/, '');
}

// Live words are added behind what the player has typed. Once the player changes the dictated part, everything on
// screen is theirs: `kept` is what of each utterance that covers, and only what follows it is still added.
function updateLiveDictationInputText() {
  const input = $('ask-input');
  if (!input) return;
  const ld = state.liveDictation;
  const items = ld.itemOrder.map((id) => ld.items.get(id));
  if (input.value !== ld.lastRenderedText) {
    if (ld.lastDictatedText && input.value.endsWith(ld.lastDictatedText)) {
      ld.baseText = input.value.slice(0, -ld.lastDictatedText.length).trim();
    } else {
      ld.baseText = input.value.trim();
      items.forEach((item) => { item.kept = item.shown; });
    }
  }
  let dictated = '';
  for (const item of items) {
    const words = (item.kept ? readWordsAfterKept(item, ld.baseText) : ` ${item.text.trim()}`).replace(/\s+/g, ' ').trimEnd();
    if (words.trim()) dictated += words;
    item.shown = item.text;
  }
  ld.lastDictatedText = dictated.trim();
  ld.lastRenderedText = `${ld.baseText}${dictated}`.trim();
  input.value = ld.lastRenderedText;
  input.scrollLeft = input.scrollWidth;
}

function getLiveDictationItem(itemId) {
  const ld = state.liveDictation;
  if (!ld.items.has(itemId)) {
    ld.itemOrder.push(itemId);
    ld.items.set(itemId, { text: '', shown: '', kept: '' });
  }
  return ld.items.get(itemId);
}

function handleLiveTranscriptEvent(rec, msg) {
  const itemId = String(msg.item_id || 'default');
  if (msg.type === 'input_audio_buffer.committed') {
    // Sent in spoken order; the texts can arrive in any order.
    getLiveDictationItem(itemId);
    rec.pendingItems.add(itemId);
    rec.awaitingCommit = false;
  } else if (msg.type === 'error') {
    rec.awaitingCommit = false; // for example because no speech was left to send
  } else if (msg.type === 'conversation.item.input_audio_transcription.delta' && typeof msg.delta === 'string') {
    getLiveDictationItem(itemId).text += msg.delta;
    updateLiveDictationInputText();
  } else if (msg.type === 'conversation.item.input_audio_transcription.completed' && typeof msg.transcript === 'string') {
    rec.pendingItems.delete(itemId);
    getLiveDictationItem(itemId).text = msg.transcript;
    updateLiveDictationInputText();
  } else if (msg.type === 'conversation.item.input_audio_transcription.failed') {
    rec.pendingItems.delete(itemId);
    rec.wordsMissing = true;
  }
  if (rec.finishing && !rec.awaitingCommit && !rec.pendingItems.size) rec.endStep?.();
}

function startMicLevelVisualizer(stream) {
  stopMicLevelVisualizer();
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const bars = Array.from(document.querySelectorAll('#ask-mic-level-meter .mic-level-bar'));
    state.liveDictation.audioCtx = ctx;
    const tick = () => {
      if (!state.liveDictation.active) return;
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (let i = 0; i < data.length; i += 1) {
        const v = Math.abs(data[i] - 128);
        if (v > peak) peak = v;
      }
      const norm = Math.min(1, peak / 48);
      bars.forEach((b, idx) => {
        const wobble = 0.65 + 0.35 * Math.sin(Date.now() / 90 + idx * 1.3);
        const h = Math.max(3, Math.round(3 + norm * 11 * wobble));
        b.style.height = `${h}px`;
      });
      state.liveDictation.rafId = requestAnimationFrame(tick);
    };
    state.liveDictation.rafId = requestAnimationFrame(tick);
  } catch { /* ignore */ }
}

function stopMicLevelVisualizer() {
  if (state.liveDictation.rafId) {
    cancelAnimationFrame(state.liveDictation.rafId);
    state.liveDictation.rafId = null;
  }
  if (state.liveDictation.audioCtx) {
    try { state.liveDictation.audioCtx.close(); } catch { /* ignore */ }
    state.liveDictation.audioCtx = null;
  }
}

const DICTATION_COUNTDOWN_SECONDS = 3;
const DICTATION_STOP_WAIT_MS = 4000;
const DICTATION_LIVE_WAIT_MS = 8000;
const DICTATION_TRANSCRIBE_WAIT_MS = 45000;
const DICTATION_STATUS = {
  text: 'Dictation ready. Check it, then press Enter or click Send.',
  clip: 'Voice clip attached. Press Enter or click Send.',
  'clip-replaced': 'Voice clip attached in place of the earlier one. Press Enter or click Send.',
  incomplete: 'Some of your words may be missing. Check the text before you send it.',
  empty: 'No speech was picked up. Check your microphone and try again.',
  cancelled: 'Voice dictation cancelled.',
};

function renderDictationCountdownUi(sec) {
  const btn = $('mic-btn');
  const bar = $('ask-live-dictation-bar');
  const rem = Math.max(0, Number(sec || 0));
  if (btn) {
    btn.classList.remove('recording', 'ready-flash');
    btn.classList.add('countdown');
    btn.textContent = rem > 0 ? `⏳ Speak in ${rem}…` : '⏳ Connecting…';
    btn.title = rem > 0
      ? `Warming up mic & dictation — begin speaking in ${rem}s (click to cancel)`
      : 'Finalizing dictation connection — click to cancel';
  }
  if (bar) {
    bar.classList.remove('hidden');
    bar.classList.add('countdown');
  }
  const label = $('ask-live-label');
  const hint = $('ask-live-hint');
  if (label) {
    label.textContent = rem > 0 ? `Get ready to speak in ${rem}…` : 'Almost ready — connecting…';
  }
  if (hint) {
    hint.textContent = rem > 0
      ? 'Warming up microphone & dictation — begin speaking when the countdown hits 0 (click button to cancel).'
      : 'Finishing connection — start speaking as soon as the button turns live!';
  }
}

function enterDictationListeningPhase(sid) {
  const ld = state.liveDictation;
  if (sid !== ld.seq || !ld.active || ld.phase === 'listening') return;
  if (ld.countdownTimer) { clearInterval(ld.countdownTimer); ld.countdownTimer = null; }

  if (ld.stream) {
    try { ld.stream.getAudioTracks().forEach((t) => { t.enabled = true; }); } catch { /* ignore */ }
  }

  // From here on everything spoken belongs to this recording and to the question it is spoken for.
  ld.recording = { draftId: state.askDraftId, finishing: false, cancelled: false, request: new AbortController(), endStep: null, awaitingCommit: false, pendingItems: new Set(), wordsMissing: false };
  const startingFallback = Boolean(ld.pendingFallback);
  if (startingFallback) {
    ld.pendingFallback = false;
    const started = startFallbackDictationRecorder(ld.stream, sid);
    if (!started || sid !== ld.seq || !ld.active) return;
  }

  ld.phase = 'listening';
  ld.countdownRemaining = 0;

  const btn = $('mic-btn');
  const bar = $('ask-live-dictation-bar');
  if (bar) {
    bar.classList.remove('hidden', 'countdown');
  }
  if (btn) {
    btn.classList.remove('countdown');
    btn.classList.add('recording', 'ready-flash');
    btn.textContent = '🎙️ Speak Now!';
    btn.title = 'Listening! Click to stop dictation';
    if (ld.readyFlashTimer) clearTimeout(ld.readyFlashTimer);
    ld.readyFlashTimer = setTimeout(() => {
      if (sid === ld.seq && ld.active && ld.phase === 'listening') {
        btn.classList.remove('ready-flash');
        btn.textContent = '⏹ Stop';
      }
      ld.readyFlashTimer = null;
    }, 1100);
  }

  if (ld.maxDurationTimer) { clearTimeout(ld.maxDurationTimer); ld.maxDurationTimer = null; }
  ld.maxDurationTimer = setTimeout(() => {
    if (sid === ld.seq && ld.active) {
      finishLiveDictation();
      showToast('Voice Dictation Stopped', 'Auto-stopped after 3 minutes.');
    }
  }, 180 * 1000);

  if (!startingFallback) {
    const label = $('ask-live-label');
    const hint = $('ask-live-hint');
    if (label) label.textContent = '🎙️ Speak now — GPT Live Listening!';
    if (hint) hint.textContent = 'Speak naturally — words stream live into the chat box below!';
  }
  $('ask-input')?.focus();
}

function tryBeginLiveListening(sid) {
  const ld = state.liveDictation;
  if (sid !== ld.seq || !ld.active || ld.phase === 'listening') return;
  if (ld.countdownRemaining <= 0 && ld.connectionReady) {
    enterDictationListeningPhase(sid);
  } else if (ld.countdownRemaining <= 0) {
    ld.phase = 'connecting';
    renderDictationCountdownUi(0);
  }
}

function renderDictationFinishingUi() {
  const btn = $('mic-btn');
  btn.classList.remove('recording', 'ready-flash');
  btn.textContent = '⏳ Finishing…';
  btn.title = 'Turning your recording into text';
  $('ask-live-dictation-bar').classList.remove('hidden', 'countdown');
  $('ask-live-stop-btn').classList.add('hidden');
  $('ask-live-label').textContent = 'Turning your recording into text…';
  $('ask-live-hint').textContent = 'The microphone is off. Your words appear in the chat box in a moment.';
}

function cleanupLiveDictation() {
  const ld = state.liveDictation;
  ld.seq += 1;
  ld.active = false;
  ld.mode = null;
  ld.phase = 'idle';
  ld.countdownRemaining = 0;
  ld.connectionReady = false;
  ld.pendingFallback = false;
  if (ld.countdownTimer) { clearInterval(ld.countdownTimer); ld.countdownTimer = null; }
  if (ld.readyFlashTimer) { clearTimeout(ld.readyFlashTimer); ld.readyFlashTimer = null; }
  if (ld.connectTimer) { clearTimeout(ld.connectTimer); ld.connectTimer = null; }
  if (ld.maxDurationTimer) { clearTimeout(ld.maxDurationTimer); ld.maxDurationTimer = null; }
  if (ld.abortCtrl) { try { ld.abortCtrl.abort(); } catch { /* ignore */ } ld.abortCtrl = null; }
  stopMicLevelVisualizer();
  if (ld.dc) { try { ld.dc.close(); } catch { /* ignore */ } ld.dc = null; }
  if (ld.pc) { try { ld.pc.close(); } catch { /* ignore */ } ld.pc = null; }
  if (ld.stream) {
    try { ld.stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    ld.stream = null;
  }
  const btn = $('mic-btn');
  if (btn) {
    btn.classList.remove('recording', 'countdown', 'ready-flash');
    btn.textContent = '🎤 Dictate';
    btn.title = 'Live voice dictation — 3s countdown, then your words appear directly in the chat box as you speak';
  }
  const bar = $('ask-live-dictation-bar');
  if (bar) {
    bar.classList.add('hidden');
    bar.classList.remove('countdown');
  }
  $('ask-live-stop-btn')?.classList.remove('hidden');
}

// The only place where a dictation ends: with its result, by Cancel, or because its question is gone.
function endDictation(rec, outcome) {
  const ld = state.liveDictation;
  if (ld.recording !== rec) return;
  ld.recording = null;
  ld.finishPromise = null;
  cleanupLiveDictation();
  if (DICTATION_STATUS[outcome]) setAskStatus(DICTATION_STATUS[outcome]);
  rec.settle?.(outcome);
}

// Drops whatever has not reached the question yet.
function cancelLiveDictation() {
  const rec = state.liveDictation.recording;
  if (!rec) {
    cleanupLiveDictation();
    return;
  }
  rec.cancelled = true;
  rec.request.abort();
  rec.endStep?.();
  endDictation(rec, 'cancelled');
}

// Leaving the Ask tab turns the microphone off. Words that are already being written down still reach their question.
function stopDictationOnLeave() {
  const rec = state.liveDictation.recording;
  if (rec?.finishing) return;
  if (rec?.recorder) showToast('Voice Dictation Stopped', 'You left Ask AI before clicking Done Speaking, so the recording was dropped.');
  cancelLiveDictation();
}

// Turns the microphone off and waits until the spoken words have reached the question they were spoken for.
// Resolves to a key of DICTATION_STATUS, to 'superseded' when another question took its place, or to 'idle'.
async function finishLiveDictation() {
  const ld = state.liveDictation;
  if (ld.finishPromise) return ld.finishPromise;
  if (!ld.active) return 'idle';
  if (ld.phase === 'countdown' || ld.phase === 'connecting') {
    cancelLiveDictation();
    return 'idle';
  }
  const rec = ld.recording;
  rec.finishing = true;
  clearTimeout(ld.readyFlashTimer);
  clearTimeout(ld.maxDurationTimer);
  const finished = new Promise((resolve) => { rec.settle = resolve; });
  ld.finishPromise = finished;
  renderDictationFinishingUi();
  (rec.recorder ? finishRecordedDictation(rec) : finishStreamedDictation(rec))
    .catch(() => 'empty')
    .then((outcome) => endDictation(rec, outcome));
  return finished;
}

// One step of finishing. It ends with its result, by Cancel, or when its time is up.
function waitForDictationStep(rec, step, maxMs) {
  let timer = null;
  const limit = new Promise((resolve) => {
    timer = setTimeout(resolve, maxMs);
    rec.endStep = resolve;
  });
  return Promise.race([step.catch(() => undefined), limit]).finally(() => clearTimeout(timer));
}

async function finishStreamedDictation(rec) {
  const ld = state.liveDictation;
  try { ld.stream?.getAudioTracks().forEach((t) => { t.enabled = false; }); } catch { /* ignore */ }
  if (ld.dc?.readyState === 'open') {
    // handleLiveTranscriptEvent ends this wait: first the rest of the audio is confirmed, then its text arrives.
    rec.awaitingCommit = true;
    const lastWords = waitForDictationStep(rec, new Promise(() => {}), DICTATION_LIVE_WAIT_MS);
    try { ld.dc.send(JSON.stringify({ type: 'input_audio_buffer.commit' })); } catch { rec.endStep(); }
    await lastWords;
  }
  if (rec.awaitingCommit || rec.pendingItems.size || rec.wordsMissing) return 'incomplete';
  return ld.recording === rec && ld.itemOrder.some((id) => ld.items.get(id).text.trim()) ? 'text' : 'empty';
}

async function finishRecordedDictation(rec) {
  const ld = state.liveDictation;
  if (rec.recorder.state !== 'inactive') {
    try { rec.recorder.stop(); } catch { /* the wait below has its own limit */ }
  }
  await waitForDictationStep(rec, rec.stopped, DICTATION_STOP_WAIT_MS);
  const durationSec = Math.max(1, Math.round((Date.now() - rec.startedAt) / 1000));
  if (ld.recording === rec) {
    cleanupLiveDictation(); // releases the microphone
    renderDictationFinishingUi();
  }
  if (rec.cancelled || !rec.chunks.length) return 'empty';
  const audioDataUrl = await waitForDictationStep(rec, readBlobAsDataUrl(new Blob(rec.chunks, { type: rec.mimeType })), DICTATION_STOP_WAIT_MS);
  if (rec.cancelled || !audioDataUrl) return 'empty';
  const audioMimeType = rec.mimeType.split(';')[0];
  const res = await waitForDictationStep(rec, localFetch('/api/transcribe', {
    method: 'POST',
    signal: rec.request.signal,
    body: JSON.stringify({ audioBase64: audioDataUrl, audioMimeType }),
  }), DICTATION_TRANSCRIBE_WAIT_MS);
  rec.request.abort(); // in case it was still running when its time was up
  if (rec.cancelled) return 'cancelled';
  const text = String(res?.text || '').trim();
  if (state.askDraftId !== rec.draftId) {
    showToast('Dictation Not Added', text ? `It belonged to your previous question: "${text}"` : 'The voice clip belonged to your previous question.');
    return 'superseded';
  }
  if (text) {
    $('ask-input').value = `${$('ask-input').value.trim()} ${text}`.trim();
    return 'text';
  }
  // Without a transcription the clip itself goes along, for an AI or an agent that can listen to it.
  const hadClip = Boolean(state.askAttachments.audioBase64);
  Object.assign(state.askAttachments, { audioBase64: audioDataUrl, audioMimeType, audioDurationSec: durationSec });
  renderAskChips();
  return hadClip ? 'clip-replaced' : 'clip';
}

function handleMicrophoneLost() {
  showToast('Microphone Disconnected', 'Voice dictation stopped.');
  finishLiveDictation();
}

function startFallbackDictationRecorder(stream, sid) {
  const ld = state.liveDictation;
  if (sid !== ld.seq || !ld.active || !stream) {
    try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    return false;
  }
  const btn = $('mic-btn');
  const rec = ld.recording;
  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  try { stream.getAudioTracks().forEach((t) => { t.enabled = true; }); } catch { /* ignore */ }
  let recorder = null;
  try {
    recorder = new MediaRecorder(stream, { mimeType });
  } catch (err) {
    cancelLiveDictation();
    setAskStatus(`Voice recorder unavailable: ${err?.message || 'unsupported audio format'}`);
    return false;
  }
  Object.assign(rec, { recorder, mimeType, chunks: [], startedAt: Date.now() });
  recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) rec.chunks.push(ev.data); };
  rec.stopped = new Promise((resolve) => {
    recorder.onstop = () => {
      resolve();
      if (ld.recording === rec && !rec.finishing) handleMicrophoneLost();
    };
  });
  ld.mode = 'http-fallback';
  ld.stream = stream;
  $('ask-live-label').textContent = '🎙️ Speak now — Listening (Voice Dictation)!';
  $('ask-live-hint').textContent = ld.phase === 'listening'
    ? 'The live connection dropped. If your last words are missing below, say them again, then click Done Speaking.'
    : 'Speak now, then click Done Speaking — words will fill the chat box (or attach for Gemini)!';
  $('ask-live-dictation-bar')?.classList.remove('hidden', 'countdown');
  startMicLevelVisualizer(stream);
  try {
    recorder.start();
  } catch (err) {
    cancelLiveDictation();
    setAskStatus(`Could not start voice recorder: ${err?.message || 'start failed'}`);
    return false;
  }
  if (btn) {
    btn.classList.remove('countdown');
    btn.classList.add('recording');
    if (!ld.readyFlashTimer) btn.textContent = '⏹ Stop';
  }
  return true;
}

async function toggleRecording() {
  const ld = state.liveDictation;
  if (ld.recording?.finishing) {
    setAskStatus('Your last recording is still being turned into text. Wait a moment or click Cancel.');
    return;
  }
  if (ld.active) {
    if (ld.phase === 'countdown' || ld.phase === 'connecting') {
      cancelLiveDictation();
      setAskStatus(DICTATION_STATUS.cancelled);
      return;
    }
    await finishLiveDictation();
    if (state.modalOpen && state.activeTab === 'ask') $('ask-input')?.focus();
    return;
  }

  if (!state.legalStatus?.jitSeen?.voiceDictation) {
    $('voice-dictation-notice-copy').textContent = 'Dictation may send microphone audio to OpenAI if configured (default API abuse-monitoring logs may be retained for up to 30 days), or attach a voice clip for your chosen AI provider or local agent. Only speak content you have permission to share.';
    $('voice-dictation-notice').classList.remove('hidden');
    $('accept-voice-dictation-notice').focus();
    return;
  }

  const sid = ++ld.seq;
  ld.active = true;
  ld.mode = 'webrtc';
  ld.phase = 'countdown';
  ld.countdownRemaining = DICTATION_COUNTDOWN_SECONDS;
  ld.connectionReady = false;
  ld.pendingFallback = false;
  ld.abortCtrl = new AbortController();
  ld.baseText = $('ask-input')?.value?.trim() || '';
  ld.lastRenderedText = ld.baseText;
  ld.lastDictatedText = '';
  ld.items.clear();
  ld.itemOrder = [];

  renderDictationCountdownUi(ld.countdownRemaining);
  ld.countdownTimer = setInterval(() => {
    if (sid !== ld.seq || !ld.active) {
      if (ld.countdownTimer) { clearInterval(ld.countdownTimer); ld.countdownTimer = null; }
      return;
    }
    ld.countdownRemaining -= 1;
    if (ld.countdownRemaining > 0) {
      renderDictationCountdownUi(ld.countdownRemaining);
    } else {
      if (ld.countdownTimer) { clearInterval(ld.countdownTimer); ld.countdownTimer = null; }
      tryBeginLiveListening(sid);
    }
  }, 1000);

  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    if (sid === ld.seq) {
      cleanupLiveDictation();
      setAskStatus(`Mic error: ${err.message}`);
    }
    return;
  }

  if (sid !== ld.seq || !ld.active) {
    try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    return;
  }

  if (ld.phase !== 'listening') {
    try { stream.getAudioTracks().forEach((t) => { t.enabled = false; }); } catch { /* ignore */ }
  }
  ld.stream = stream;
  startMicLevelVisualizer(stream);

  let fellBack = false;
  const triggerFallback = async () => {
    if (fellBack || sid !== ld.seq || !ld.active) return;
    fellBack = true;
    if (ld.connectTimer) { clearTimeout(ld.connectTimer); ld.connectTimer = null; }
    if (ld.dc) { try { ld.dc.close(); } catch { /* ignore */ } ld.dc = null; }
    if (ld.pc) { try { ld.pc.close(); } catch { /* ignore */ } ld.pc = null; }
    if (ld.recording?.finishing) {
      ld.recording.endStep?.(); // the microphone is off already and no more words can arrive
      return;
    }
    ld.mode = 'http-fallback';
    if (ld.phase === 'listening') {
      startFallbackDictationRecorder(stream, sid);
    } else {
      ld.pendingFallback = true;
      ld.connectionReady = true;
      tryBeginLiveListening(sid);
    }
  };

  // 12s overall connection deadline (covering token fetch + WebRTC SDP/ICE) so mic never stays stuck on "Connecting..."
  ld.connectTimer = setTimeout(() => {
    if (sid === ld.seq && ld.active && ld.mode === 'webrtc' && !ld.connectionReady) {
      try { ld.abortCtrl?.abort(); } catch { /* ignore */ }
      triggerFallback();
    }
  }, 12_000);

  try {
    const tokenRes = await localFetch('/api/transcribe/realtime-token', {
      method: 'POST',
      signal: ld.abortCtrl?.signal,
      body: JSON.stringify({}),
    });
    if (sid !== ld.seq || !ld.active) return;
    if (!tokenRes?.ok || !tokenRes.clientSecret) throw new Error(tokenRes?.error || 'OpenAI key not configured');

    const pc = new RTCPeerConnection();
    ld.pc = pc;
    stream.getTracks().forEach((track) => {
      pc.addTrack(track, stream);
      track.onended = () => {
        if (sid === ld.seq && ld.active && ld.mode === 'webrtc') handleMicrophoneLost();
      };
    });

    pc.oniceconnectionstatechange = () => {
      if (sid !== ld.seq || !ld.active) return;
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') triggerFallback();
    };
    pc.onconnectionstatechange = () => {
      if (sid !== ld.seq || !ld.active) return;
      if (pc.connectionState === 'failed') triggerFallback();
    };

    const dc = pc.createDataChannel('oai-events');
    ld.dc = dc;
    dc.onerror = () => triggerFallback();
    dc.onopen = () => {
      if (sid !== ld.seq || !ld.active) return;
      if (ld.connectTimer) { clearTimeout(ld.connectTimer); ld.connectTimer = null; }
      ld.connectionReady = true;
      tryBeginLiveListening(sid);
    };
    dc.onmessage = (event) => {
      if (sid !== ld.seq || !ld.active || ld.phase !== 'listening') return;
      try {
        handleLiveTranscriptEvent(ld.recording, JSON.parse(event.data));
      } catch { /* ignore */ }
    };

    const offer = await pc.createOffer();
    if (sid !== ld.seq || !ld.active) return;
    await pc.setLocalDescription(offer);
    if (sid !== ld.seq || !ld.active) return;
    const sdpRes = await fetch(tokenRes.callUrl || 'https://api.openai.com/v1/realtime/calls', {
      method: 'POST',
      signal: ld.abortCtrl?.signal,
      headers: {
        Authorization: `Bearer ${tokenRes.clientSecret}`,
        'Content-Type': 'application/sdp',
      },
      body: offer.sdp,
    });
    if (!sdpRes.ok) throw new Error(`GPT Live SDP HTTP ${sdpRes.status}`);
    const answerSdp = await sdpRes.text();
    if (sid !== ld.seq || !ld.active) return;
    await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    if (sid !== ld.seq || !ld.active) return;
    if (ld.phase === 'listening') $('ask-input')?.focus();
  } catch {
    if (sid !== ld.seq || !ld.active) return;
    await triggerFallback();
  }
}

const ASK_CHAT_STORAGE_KEY = 'poe2_public_ask_chat_v1';
const ASK_ARCHIVE_MAX_ACTIVE = 20;
const ASK_ARCHIVE_MAX_ARCHIVED = 120;
const ASK_ARCHIVE_AGE_MS = 24 * 60 * 60 * 1000;
const ASK_COACH_IDLE_MS = 5 * 60 * 1000;

state.askCoachMode = false;
state.askCoachIdleTimer = null;
state.askCoachChips = [];

// Old and surplus messages move from the chat to the archive. The archive is kept newest first, so an answer that
// arrives days late is filed by its own time and cannot push out newer messages.
function trimAskChatStore({ active, archived }) {
  const now = Date.now();
  const timeOf = (m) => new Date(m.ts || now).getTime() || now;
  const keep = active.filter((m) => now - timeOf(m) <= ASK_ARCHIVE_AGE_MS).slice(-ASK_ARCHIVE_MAX_ACTIVE);
  const moved = active.filter((m) => !keep.includes(m));
  return {
    active: keep,
    archived: [...moved.reverse(), ...archived].sort((a, b) => timeOf(b) - timeOf(a)).slice(0, ASK_ARCHIVE_MAX_ARCHIVED),
  };
}

// The chat while it cannot be saved. Without this copy an answer would be gone with the next message.
let unsavedAskChat = null;

function loadAskChatStore() {
  try {
    const saved = unsavedAskChat || JSON.parse(localStorage.getItem(ASK_CHAT_STORAGE_KEY) || '{}');
    const active = Array.isArray(saved.active) ? saved.active : [];
    const store = trimAskChatStore({ active, archived: Array.isArray(saved.archived) ? saved.archived : [] });
    if (store.active.length !== active.length) saveAskChatStore(store);
    return store;
  } catch {
    return { active: [], archived: [] };
  }
}

// Returns whether the chat is saved. When the storage is full, the oldest archived messages make room for it.
function saveAskChatStore(store) {
  for (let archived = store.archived; ; archived = archived.slice(0, -10)) {
    try {
      localStorage.setItem(ASK_CHAT_STORAGE_KEY, JSON.stringify({ active: store.active, archived }));
      store.archived = archived;
      unsavedAskChat = null;
      return true;
    } catch {
      if (!archived.length) break;
    }
  }
  unsavedAskChat = store;
  return false;
}

// Returns whether the message is now in the saved chat or its archive.
function appendAskChatMessage(msg, { force = false, wasNearBottom } = {}) {
  const { active, archived } = loadAskChatStore();
  const message = { ...msg, ts: msg.ts || new Date().toISOString() };
  const store = trimAskChatStore({ active: [...active, message], archived });
  const isSaved = saveAskChatStore(store) && (store.active.includes(message) || store.archived.includes(message));
  renderAskChatThread({ force: force || message.role === 'user', wasNearBottom });
  return isSaved;
}

function removeAskChatMessageByOptimisticId(optimisticId, { wasNearBottom } = {}) {
  if (!optimisticId) return;
  const store = loadAskChatStore();
  const prevLen = store.active.length + store.archived.length;
  store.active = store.active.filter((m) => m?.optimisticId !== optimisticId);
  store.archived = store.archived.filter((m) => m?.optimisticId !== optimisticId);
  if (store.active.length + store.archived.length !== prevLen) {
    saveAskChatStore(store);
    renderAskChatThread({ wasNearBottom });
  }
}

function updateAskChatMessage(isWanted, changes, { wasNearBottom } = {}) {
  const store = loadAskChatStore();
  const message = [...store.active, ...store.archived].find((m) => m && isWanted(m));
  if (!message) return null;
  Object.assign(message, changes);
  const saved = saveAskChatStore(store);
  renderAskChatThread({ wasNearBottom });
  return saved;
}

// The archived answers, each with the question it belongs to as far as that is known. An answer of the player's own
// agent can come long after its question, so there only the question's ID tells. Newest first, like the archive.
function listArchivedAnswers() {
  const { active, archived } = loadAskChatStore();
  return archived.flatMap((m, i) => {
    if (m?.role !== 'assistant') return [];
    const asked = m.sourceQuestionId
      ? [...archived, ...active].find((q) => q?.role === 'user' && q.questionId === m.sourceQuestionId)
      : archived.slice(i + 1).find((q) => q && !q.sourceQuestionId);
    return [{ ...m, question: asked?.role === 'user' ? String(asked.text || '') : '' }];
  });
}

function renderAskChatThread({ force = false, wasNearBottom: callerWasNearBottom } = {}) {
  const el = $('ask-chat-thread');
  if (!el) return;
  const wasNearBottom = typeof callerWasNearBottom === 'boolean'
    ? callerWasNearBottom
    : (window.POE2_SCROLL_CHAT_NEAR_BOTTOM?.(el) ?? true);
  let scrollAnchor = null;
  if (!force && !wasNearBottom && el.scrollTop > 0 && typeof el.getBoundingClientRect === 'function') {
    const elTop = el.getBoundingClientRect().top;
    for (const node of el.querySelectorAll?.('[data-msg-key]') || []) {
      const rect = node.getBoundingClientRect();
      if (rect.bottom > elTop + 1) {
        scrollAnchor = { key: node.dataset.msgKey, offset: rect.top - elTop };
        break;
      }
    }
  }
  const store = loadAskChatStore();
  if (!store.active.length && !state.askCoachMode) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  const blocks = [];
  if (store.archived.length > 0) {
    blocks.push(`<div class="ask-archive-divider" id="ask-archive-jump-btn">📦 Earlier Messages Have Been Archived — Check "Knowledge Base" Tab for Archived Messages</div>`);
  }
  for (let idx = 0; idx < store.active.length; idx += 1) {
    const m = store.active[idx];
    const msgKey = `${m.role || ''}|${m.ts || ''}|${m.optimisticId || m.sourceQuestionId || ''}|${String(m.text || '').slice(0, 48)}`;
    if (m.role === 'transfer') {
      blocks.push(`<div class="ask-transfer-card" data-msg-key="${escapeHtml(msgKey)}"><strong>⚔️ Transferring you to your Build Coach</strong><div class="small" style="margin-top:3px;">${escapeHtml(m.text)}</div></div>`);
    } else if (m.role === 'user') {
      blocks.push(`<div class="coach-msg user" data-msg-key="${escapeHtml(msgKey)}"><div class="coach-msg-meta"><strong>You</strong></div><div>${escapeHtml(m.text)}</div></div>`);
    } else {
      const preview=m.clarifyingQuestions?.length && window.POE2_BUILD_COACH_BRIDGE?.verificationEvidence?.(m)?.verificationPreview;
      const showPreview=preview && !m.text?.includes(preview) && !m.text?.includes('**Check before making these changes**');
      const vSims = window.POE2_BUILD_COACH_BRIDGE?.renderSimReceiptHtml?.(m.verifiedSims,
        m.verificationWarnings?.length ? m.verificationWarnings : m.coachBugBundle?.checks) || '';
      const recSkills = Array.isArray(m.recommendedMainSkills?.skillNames) && m.recommendedMainSkills.skillNames.length
        ? `<div class="coach-skill-fix-box"><span class="small">💎 <strong>Shopper/Lab Main Skill Fix:</strong> Build Coach detected <strong>${escapeHtml(m.recommendedMainSkills.skillNames.join(', '))}</strong>.</span><button type="button" class="btn btn-primary btn-sm ask-coach-fix-skills-btn" data-skills="${escapeHtml(JSON.stringify(m.recommendedMainSkills.skillNames))}" data-groups="${escapeHtml(JSON.stringify(m.recommendedMainSkills.socketGroupIndices || []))}" data-char="${escapeHtml(m.forChar || '')}" data-imported-at="${escapeHtml(m.forImportedAt || '')}">✓ Update Selected Main Skills</button></div>`
        : '';
      const codes = m.pobShareCodes?.length ? m.pobShareCodes : m.pobShareCode ? [{ code: m.pobShareCode }] : [];
      const codeBtn = codes.length
        ? `<div class="form-actions" style="margin-top:6px;">${codes.map(({ code, label }) => `<button type="button" class="btn btn-primary btn-sm ask-coach-copy-pob-btn" data-code="${escapeHtml(code)}">📋 Copy PoB2 Code${codes.length > 1 && label ? `: ${escapeHtml(label)}` : ''}</button>`).join('')}</div>`
        : '';
      const fbHtml = m.appFeedback?.title
        ? `<div class="coach-feedback-pill"><span>🛠 Coach spotted a potential ${escapeHtml(m.appFeedback.kind === 'bug' ? 'App Bug' : 'App Idea')}: <strong>${escapeHtml(m.appFeedback.title)}</strong></span><button type="button" class="btn btn-secondary btn-sm ask-coach-gh-issue-btn" data-feedback="${escapeHtml(JSON.stringify(m.appFeedback))}">🐛 Review &amp; Report</button></div>`
        : '';
      const clarifyHtml = Array.isArray(m.clarifyingQuestions) && m.clarifyingQuestions.length
        ? m.clarifyingQuestions.map((cq) => {
            const choices = Array.isArray(cq.quickReplies) && cq.quickReplies.length
              ? cq.quickReplies
              : (Array.isArray(cq.options) ? cq.options : []);
            return `
              <div class="coach-clarify-box">
                <div class="small gold-text"><strong>Quick Question:</strong> ${escapeHtml(cq.question || '')}</div>
                ${choices.length ? `<div class="coach-quick-replies">${choices.map((qr) => `<button type="button" class="btn btn-secondary btn-sm ask-coach-qr-btn" data-msg-idx="${idx}" data-reply="${escapeHtml(qr)}" data-char="${escapeHtml(m.forChar || '')}" data-imported-at="${escapeHtml(m.forImportedAt || '')}">${escapeHtml(qr)}</button>`).join('')}</div>` : ''}
              </div>
            `;
          }).join('')
        : '';
      const coachActions=m.coachReply===true ? window.POE2_BUILD_COACH_BRIDGE?.renderReplyActions?.(m,idx) || '' : '';
      blocks.push(`<div class="coach-msg assistant" data-msg-key="${escapeHtml(msgKey)}"><div class="coach-msg-meta"><strong>${escapeHtml(m.badge || 'PoE 2 AI')}</strong><span class="muted">${escapeHtml(m.meta || '')}</span></div><div>${renderCleanMarkdown(m.text || '')}</div>${renderGroundingHtml(m)}${vSims}${recSkills}${codeBtn}${fbHtml}${showPreview ? '<div class="small gold-text">'+escapeHtml(preview)+'</div>' : ''}${clarifyHtml}${coachActions}</div>`);
    }
  }
  if (unsavedAskChat) {
    blocks.push('<div class="ask-chat-unsaved">⚠ The app could not save this chat. It stays here until you close PoE2 Companion.</div>');
  }
  el.innerHTML = blocks.join('');
  addMessageCopyButtons(el, store.active.filter(m => m.role !== 'transfer'));
  window.POE2_BUILD_COACH_BRIDGE?.bindReplyActions?.(el,store.active,
    (question,message)=>submitAsk({overrideQuestion:question,forceCoachMode:true,answeringFor:message,coachCouncilOverride:true}));
  if (scrollAnchor) {
    const elTop = el.getBoundingClientRect().top;
    const target = [...(el.querySelectorAll?.('[data-msg-key]') || [])].find((n) => n.dataset.msgKey === scrollAnchor.key);
    if (target) el.scrollTop = Math.max(0, el.scrollTop + (target.getBoundingClientRect().top - elTop) - scrollAnchor.offset);
  }
  el.querySelector('#ask-archive-jump-btn')?.addEventListener('click', () => switchTab('kb'));
  el.querySelectorAll('.ask-coach-qr-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const reply = btn.dataset.reply || '';
      if (reply) {
        // Keep Build Coach clarifications routed to Coach mode even after idle timeout,
        // and send directly without overwriting any half-typed draft in the composer!
        submitAsk({
          overrideQuestion: reply,
          forceCoachMode: true,
          answeringFor: store.active[Number(btn.dataset.msgIdx)] ||
            { forChar: btn.dataset.char || '', forImportedAt: btn.dataset.importedAt || '' },
        });
      }
    });
  });
  el.querySelectorAll('.ask-coach-fix-skills-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await window.POE2_BUILD_COACH_BRIDGE?.applyRecommendedMainSkills?.(JSON.parse(btn.dataset.skills || '[]'), {
          socketGroupIndices: JSON.parse(btn.dataset.groups || '[]'),
          expectedChar: btn.dataset.char || '',
          expectedImportedAt: btn.dataset.importedAt || '',
        });
      } catch { /* ignore */ }
    });
  });
  el.querySelectorAll('.ask-coach-copy-pob-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (await copyText(btn.dataset.code || '')) showToast('PoB2 Code Copied!', 'Paste into Path of Building 2 → Import/Export Build to preview.');
    });
  });
  el.querySelectorAll('.ask-coach-gh-issue-btn').forEach((btn) => {
    btn.addEventListener('click', () => openPublicFeedbackReviewModal(JSON.parse(btn.dataset.feedback)));
  });
  scrollChatFeedToBottom(el, { force, wasNearBottom });
}

let savedCharacterNames = [];
// The report in the window as it was before the player changed it, and what it is about.
let feedbackDraft = null;
// Windows opens no longer links.
const MAX_LINK_LENGTH = 2000;

// GitHub issues are public, so every character name this PC knows is removed as well.
function scrubFeedbackTextLocally(raw) {
  const cfg = state.clientConfig || {};
  const names = [
    state.autoCharacter?.name,
    cfg.autoCharacter?.name,
    cfg.characterBefore?.name,
    ...Object.keys(cfg.characterProgress || {}),
    ...Object.keys(cfg.characterLevels || {}),
    ...(cfg.archivedProgress || []).map(entry => entry?.name),
    ...Object.keys(cfg.verisiumProgressByScope || {}).map((scope) => scope.split('|').pop()).filter((name) => name !== 'all'),
    ...savedCharacterNames,
  ];
  return window.POE2_PRIVACY.redactText(String(raw || '').trim(), { names, style: 'feedback' }).toWellFormed();
}

async function openPublicFeedbackReviewModal(fb) {
  if (!fb || !fb.title) return;
  const wasOverlayOpen = state.modalOpen;
  const status = await Promise.resolve(api.pobGetStatus?.()).catch(() => null);
  if (status?.savedBuilds) savedCharacterNames = status.savedBuilds.map((b) => b.characterName);
  if (wasOverlayOpen && !state.modalOpen) return;
  const modal = $('feedback-review-modal');
  const titleInp = $('feedback-review-title-input');
  const bodyInp = $('feedback-review-body-input');
  const prefix = fb.kind === 'bug' ? '[Bug]' : '[Suggestion]';
  const defaultTitle = Array.from(scrubFeedbackTextLocally(`${prefix} (${fb.area || 'shopper'}) ${fb.title}`)).slice(0, 180).join('');
  const defaultBody = scrubFeedbackTextLocally([
    `### Build Coach Self-Audit (${fb.kind === 'bug' ? 'Bug Report' : 'Improvement Suggestion'})`,
    `- **Area:** ${fb.area || 'shopper'}`,
    `- **Severity:** ${fb.severity || 'medium'}`,
    '',
    fb.detail || '',
    fb.evidence ? `\n### PoB2 / App Evidence\n${fb.evidence}` : '',
    '\n*Reviewed and submitted manually by user via PoE2 Companion.*',
  ].filter(Boolean).join('\n'));
  if (!modal || !titleInp || !bodyInp) return;
  // A report the player was writing is still there after the window had to close, for example for a look at the game.
  const topic = [fb.kind, fb.area, fb.title].join('|');
  const isBeingWritten = feedbackDraft?.topic === topic && (titleInp.value !== feedbackDraft.title || bodyInp.value !== feedbackDraft.body);
  if (!isBeingWritten) {
    titleInp.value = defaultTitle;
    bodyInp.value = defaultBody;
    feedbackDraft = { topic, title: titleInp.value, body: bodyInp.value };
  }
  modal.classList.remove('hidden');
  titleInp.focus();
}

async function submitFeedbackReview() {
  const title = Array.from(scrubFeedbackTextLocally($('feedback-review-title-input').value)).slice(0, 180).join('');
  const body = scrubFeedbackTextLocally($('feedback-review-body-input').value);
  if (!title) {
    showToast('Missing Title', 'Enter a short title before opening the GitHub Issue draft.');
    return;
  }
  const draftUrl = (heading, text) => 'https://github.com/mistapitts/poe2-companion-public/issues/new?title='
    + encodeURIComponent(heading) + '&body=' + encodeURIComponent(text);
  let url = draftUrl(title, body);
  if (url.length > MAX_LINK_LENGTH) {
    if (!await copyText(body)) return;
    const hint = 'Your report was too long for a link, so PoE2 Companion copied it. Delete this line and press Ctrl+V to paste it here.';
    let room = MAX_LINK_LENGTH - draftUrl('', hint).length;
    let heading = '';
    for (const character of title) {
      room -= encodeURIComponent(character).length;
      if (room < 0) break;
      heading += character;
    }
    url = draftUrl(heading, hint);
  }
  if (!await openExternalLink(url)) return;
  feedbackDraft = null;
  closeFeedbackReviewModal();
}
window.POE2_OPEN_FEEDBACK_REVIEW = openPublicFeedbackReviewModal;

function renderAskPobToggle() {
  const toggle = $('ask-use-pob');
  if (!toggle) return;
  toggle.disabled = state.clientConfig?.slimMode === true;
  toggle.checked = !toggle.disabled && state.clientConfig?.askAiUsePob === true;
}

function isCharacterBuildQuestion(q = '', askMath = false) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return false;
  const routing = globalThis.POE2_ASK_ROUTING;
  if (globalThis.POE2_BUILD_COACH_BRIDGE?.mentionsSavedBuild?.(q)) return true;
  if (routing?.isGeneralQuestion(s)) return false;
  if (routing?.needsCoachAdvice?.(s)) return true;
  const personalMath = routing?.needsCharacterMath(s);
  if ((routing?.route(s) && !personalMath) || /\b(?:sanctification|widowhail|morior invictus|enhanced effectiveness)\b/.test(s)) return false;
  if (personalMath) return !(askMath && routing?.supportsSnapshot(s));
  if (/^(where is|where do i find|how do i unlock|how to reroll|what does .* do\??|who drops|verisium|trial of sekhemas|trial of chaos|campaign quest)/i.test(s) && !/\b(my |i keep|should i|upgrade|for my)\b/i.test(s)) {
    return false;
  }
  const directBuildSignal = /\b(why do i keep dying|keep dying|dying so (much|fast|often)|am i dying|getting one[- ]?shot|1[- ]?shot|my\s+(?:(?:current|active|loaded|imported|equipped|saved)\s+)?build|my dps|my damage|my character|my gear|my weapon|my ring|my amulet|my boots|my chest|my gloves|my helmet|my resists|my resistance|my passive|my tree|my skill|my supports?|upgrade next|what should i upgrade|what should i buy|bosses take too long|survive bosses|fix my|improve my|for my build|cap my resists|more dps|more ehp|respec|shopper|upgrade plan|option [abcd])\b/i.test(s);
  if (directBuildSignal) return true;
  const personalIntent = /\b(should i|what .* should i|which .* should i|for me|this early|right now|on my|best .* (for|to use|to run|to grab|to get|to socket|to anoint))\b/i.test(s);
  const buildTopic = /\b(supports?|support gems?|gems?|passives?|passive tree|nodes?|keystones?|anoints?|anointments?|runes?|soul cores?|tattoos?|gear|items?|weapons?|rings?|amulets?|boots|gloves|helmets?|body armour|chest|belts?|flasks?|charms?|skills?|spirit|resists?|resistances?|defenses?|armour|evasion|energy shield|dps|damage|ascendancy|upgrades?)\b/i.test(s);
  return personalIntent && buildTopic;
}

function touchAskCoachIdleTimer() {
  if (!state.askCoachMode) return;
  if (state.askCoachIdleTimer) clearTimeout(state.askCoachIdleTimer);
  state.askCoachIdleTimer = setTimeout(() => { exitAskCoachMode({ silent: false }); }, ASK_COACH_IDLE_MS);
}

function renderAskCoachFreshness() {
  const wrap = $('ask-coach-freshness-wrap');
  if (!wrap) return;
  const info = window.POE2_BUILD_COACH_BRIDGE.getBuildInfo();
  if (info.confirmed) { wrap.classList.add('hidden'); return; }
  const when = info.updatedAt ? new Date(info.updatedAt).toLocaleString() : 'Unknown';
  wrap.dataset.character = info.characterName;
  wrap.classList.remove('hidden');
  wrap.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
    <div class="small"><strong>Build Check:</strong> <strong>${escapeHtml(info.characterName)}</strong> (Lvl ${escapeHtml(info.level)} ${escapeHtml(info.className)}) · Last updated <strong>${escapeHtml(when)}</strong>. Still up to date?</div>
    <div class="form-actions">
      <button id="ask-fresh-yes-btn" class="btn btn-secondary btn-sm">✅ Yes, Up to Date</button>
      <button id="ask-fresh-update-btn" class="btn btn-primary btn-sm">↻ Update Character</button>
    </div>
  </div>`;
  wrap.querySelector('#ask-fresh-yes-btn')?.addEventListener('click', () => {
    window.POE2_BUILD_COACH_BRIDGE?.confirmFreshNow?.();
    wrap.classList.add('hidden');
    touchAskCoachIdleTimer();
  });
  wrap.querySelector('#ask-fresh-update-btn')?.addEventListener('click', (event) => {
    window.POE2_BUILD_COACH_BRIDGE?.triggerUpdatePob?.(event?.currentTarget || $('ask-fresh-update-btn'));
    touchAskCoachIdleTimer();
  });
}

function renderAskCoachChips() {
  const el = $('ask-coach-chips');
  if (!el) return;
  // The items were attached for the character whose build was open, so they go when another one is opened.
  const openCharacter = getLoadedBuildCharacterName();
  state.askCoachChips = state.askCoachChips.filter((c) => c.forChar === openCharacter);
  const list = state.askCoachChips;
  if (!list.length) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  el.classList.remove('hidden');
  el.innerHTML = list.map((c, i) => `<span class="chip">${escapeHtml(c.label || 'Item')} <button type="button" data-coach-chip-rm="${i}" title="Remove">×</button></span>`).join('');
  el.querySelectorAll('[data-coach-chip-rm]').forEach((b) => {
    b.addEventListener('click', () => {
      state.askCoachChips.splice(Number(b.dataset.coachChipRm), 1);
      renderAskCoachChips();
    });
  });
}

// Ask AI shows the items and the check of the build that was open. By now it can be another one, or none.
function syncAskCoachWithBuild() {
  if (state.askCoachChips.length) renderAskCoachChips();
  if (!state.askCoachMode) return;
  const info = window.POE2_BUILD_COACH_BRIDGE.getBuildInfo();
  if (!info) exitAskCoachMode();
  else if (info.characterName !== $('ask-coach-freshness-wrap').dataset.character) renderAskCoachFreshness();
}

function enterAskCoachMode() {
  state.askCoachMode = true;
  $('ask-coach-mode-bar')?.classList.remove('hidden');
  $('ask-coach-controls')?.classList.remove('hidden');
  $('ask-no-memory-note').classList.add('hidden');
  renderAskCoachFreshness();
  renderAskChatThread({ force: true });
  touchAskCoachIdleTimer();
}

function exitAskCoachMode({ silent = true } = {}) {
  state.askCoachMode = false;
  if (state.askCoachIdleTimer) { clearTimeout(state.askCoachIdleTimer); state.askCoachIdleTimer = null; }
  $('ask-coach-mode-bar')?.classList.add('hidden');
  $('ask-coach-controls')?.classList.add('hidden');
  $('ask-no-memory-note').classList.remove('hidden');
  if (!silent) showToast('Ask AI Restored', 'Reverted to General Ask AI after 5 min idle (chat history preserved!).');
}

async function lookupRitualItemByName(rawInput = '', { isFreshScan = false } = {}) {
  const box = $('price-ritual-result');
  if (!box) return;
  const rawStr = String(rawInput || '').trim();
  if (isFreshScan) {
    state.ritualLastFullInput = '';
    state.ritualLastBaseQuery = '';
  }
  // Preserve multi-line OCR variant context (e.g. "Trampletoe\nRunemastered Trimmed Greaves")
  // ONLY when the player explicitly refreshes "Check Price" on the same visible item name without editing it!
  let effectiveInput = rawStr;
  if (!isFreshScan && rawStr && !rawStr.includes('\n') && state.ritualLastBaseQuery && state.ritualLastFullInput &&
      rawStr.toLowerCase() === state.ritualLastBaseQuery.toLowerCase()) {
    effectiveInput = state.ritualLastFullInput;
  }
  const cleaned = effectiveInput
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= 3 && !/^(rarity\s*:|item\s+class\s*:|item\s+level\s*:|tribute|favour|favor|defer|deferred|ritual|cost|click|right click|unique$|rare$|magic$|normal$|\d[\d,]*\s*tribute)/i.test(l));
  const bestQuery = cleaned[0] || effectiveInput;
  if (cleaned.length >= 2) {
    state.ritualLastFullInput = cleaned.join('\n');
    state.ritualLastBaseQuery = bestQuery;
  } else if (rawStr.toLowerCase() !== String(state.ritualLastBaseQuery || '').toLowerCase()) {
    state.ritualLastFullInput = '';
    state.ritualLastBaseQuery = '';
  }
  if (!bestQuery) {
    box.innerHTML = '<span>No item name detected. Type a Ritual item name above or click <strong>🔮 Snip Ritual Item (OCR)</strong>!</span>';
    box.classList.remove('hidden');
    return;
  }
  const priceSeq = startPriceLookup(() => lookupRitualItemByName(rawInput));
  state.priceAutoEligible = false;
  state.parsedItem = null;
  state.lastTradeUrl = null;
  clearAutoPriceCard();
  showPriceReadStatus(''); // an item that was still being read is not read any more
  if (isFreshScan && $('price-ritual-name-input')) $('price-ritual-name-input').value = bestQuery;
  $('price-content')?.classList.add('hidden');
  box.innerHTML = `<span>🔮 Looking up prices for <strong>${escapeHtml(bestQuery)}</strong>...</span>`;
  box.classList.remove('hidden');

  const league = getPriceLeague();
  const matches = [];
  let divRate = 0;
  const scoreMatch = (itemName, q, lineIdx) => {
    const nm = String(itemName || '').toLowerCase();
    const ql = String(q || '').toLowerCase();
    if (!nm || !ql || ql.length < 3) return null;
    if (nm === ql) return lineIdx * 10 + 0;
    if (nm.startsWith(ql)) return lineIdx * 10 + 1;
    const escRe = ql.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escRe}\\b`, 'i').test(nm)) return lineIdx * 10 + 2;
    if (nm.includes(ql) && ql.length >= 4) return lineIdx * 10 + 3;
    return null;
  };
  const versionWordRe = /\b(?:runemastered|runeforged|cultivated|reliquary|foil|replica)\b/gi;
  const findVersionWords = (text) => String(text || '').toLowerCase().match(versionWordRe) || [];
  // A version word in an item's own name says nothing about its version: "Wandering Reliquary" is an ordinary unique.
  const findVersionWordsBesidesName = (text, m) => {
    const words = findVersionWords(text);
    for (const word of findVersionWords(m.name)) {
      if (words.includes(word)) words.splice(words.indexOf(word), 1);
    }
    return words;
  };
  const scoreItemMatch = (it, q, lineIdx) => {
    const baseScore = scoreMatch(it.name, q, lineIdx);
    if (baseScore !== null) return baseScore;
    const ql = String(q || '').toLowerCase();
    const strippedVariantQ = ql.replace(versionWordRe, ' ').replace(/\s+/g, ' ').trim();
    if (strippedVariantQ && strippedVariantQ !== ql && strippedVariantQ.length >= 3) {
      const strippedScore = scoreMatch(it.name, strippedVariantQ, lineIdx);
      if (strippedScore !== null) {
        const hay = `${it.name || ''} ${it.baseType || ''} ${it.variant || ''} ${it.subLabel || ''} ${it.detailsId || ''}`.toLowerCase();
        return findVersionWords(ql).some((word) => hay.includes(word)) ? strippedScore : strippedScore + 5;
      }
    }
    const nmLower = String(it.name || '').trim().toLowerCase();
    // Only test combined variant/base labels when the query actually contains the Unique's name,
    // so a Rare item's base type (e.g. "Heavy Belt") never matches a Unique ("Headhunter").
    if (nmLower.length >= 3 && ql.includes(nmLower)) {
      const combinedLabels = [
        [it.variant, it.name].filter(Boolean).join(' '),
        [it.baseType, it.name].filter(Boolean).join(' '),
        [it.name, it.baseType, it.variant].filter(Boolean).join(' '),
      ];
      for (const lbl of combinedLabels) {
        const sc = scoreMatch(lbl, q, lineIdx);
        if (sc !== null) return sc + 1;
      }
    }
    return null;
  };
  const candidateLines = [bestQuery, ...cleaned.slice(1, 3)].map((s) => s.toLowerCase()).filter((c) => c.length >= 3);
  const signal = state.priceRequests.signal;
  const loadPriceList = (cat) => exchangeFetch(`/api/ninja/overview?league=${encodeURIComponent(league)}&type=${encodeURIComponent(cat.id)}`, signal).catch(() => null);
  const priceLists = await loadNinjaCategories(signal).then((cats) => Promise.all(cats.map(loadPriceList))).catch(() => []);
  if (priceSeq !== state.priceParseSeq) return;
  let answeredCount = 0;
  let someUnavailable = false;
  let someTruncated = false;
  for (const r of priceLists) {
    if (r?.source === 'manual-trade-site') continue; // intentionally outside the exchange
    if (!r || r.unavailable || r.error) someUnavailable = true;
    if (r?.possiblyTruncated) someTruncated = true;
    const list = Array.isArray(r?.rates) ? r.rates : Array.isArray(r?.items) ? r.items : [];
    if (!r || (!list.length && (r.unavailable || r.error))) continue;
    answeredCount += 1;
    if (r.exaltedConversionVerified === true && Number.isFinite(r.divineExaltedRate) && r.divineExaltedRate > 0) divRate = r.divineExaltedRate;
    for (const it of list) {
      let bestScore = null;
      for (let idx = 0; idx < candidateLines.length; idx += 1) {
        const sc = scoreItemMatch(it, candidateLines[idx], idx);
        if (sc !== null && (bestScore === null || sc < bestScore)) bestScore = sc;
      }
      if (bestScore !== null) {
        matches.push({ ...it, categoryLabel: r.categoryLabel || r.category || '', _score: bestScore });
      }
    }
  }
  const isIncomplete = someUnavailable || someTruncated;

  const queryJoined = candidateLines.join(' ');
  const isFoilWord = (word) => word === 'foil' || word === 'reliquary';
  const getVersionWords = (m) => [
    ...findVersionWords(`${m.baseType || ''} ${m.variant || ''} ${m.subLabel || ''}`),
    ...findVersionWordsBesidesName(m.detailsId, m),
  ];
  const getWantedVersionWords = (m) => findVersionWordsBesidesName(queryJoined, m);
  const normBaseForRitual = (s) => String(s || '').trim().replace(/^superior\s+/i, '').replace(/\b(?:reliquary|foil)\b/gi, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const findExplicitBaseForRow = (m) => {
    if (cleaned.length < 2) return '';
    // For 3-line OCR inputs (e.g. extra header/prefix line before name + base line), locate the line
    // that matched the item's name and use the subsequent non-stat line as the explicit base type!
    const nm = String(m?.name || '').trim().toLowerCase();
    let nameIdx = -1;
    if (nm) {
      nameIdx = cleaned.findIndex((ln) => {
        const ll = ln.toLowerCase();
        return ll === nm || ll.includes(nm);
      });
    }
    const candidateBase = nameIdx >= 0 && cleaned[nameIdx + 1]
      ? cleaned[nameIdx + 1]
      : (cleaned.length === 2 ? cleaned[1] : (cleaned.find((ln, idx) => idx > 0 && findVersionWords(ln).length) || cleaned[1]));
    return normBaseForRitual(candidateBase);
  };
  const isWantedVersion = (m) => {
    const wanted = getWantedVersionWords(m);
    const words = getVersionWords(m);
    if (wanted.some(isFoilWord) !== words.some(isFoilWord)) return false;
    // An extra special word counts, too: a Runemastered Foil must NEVER satisfy an ordinary Foil query!
    const others = (list) => [...new Set(list.filter((word) => !isFoilWord(word)))].sort().join(' ');
    if (others(wanted) !== others(words)) return false;
    // When OCR includes an explicit base type line (e.g. "Foil Runemastered Trimmed Greaves"),
    // require m.baseType to exist and match so missing or different bases cannot suppress mismatch warnings!
    const explicitBase = wanted.length ? findExplicitBaseForRow(m) : '';
    return !explicitBase || normBaseForRitual(m.baseType) === explicitBase;
  };
  const seen = new Set();
  const uniqueMatches = matches
    .sort((a, b) =>
      a._score - b._score ||
      Number(!isWantedVersion(a)) - Number(!isWantedVersion(b)) ||
      Number(Boolean(a.variant)) - Number(Boolean(b.variant)) ||
      Math.abs(String(a.name).length - bestQuery.length) - Math.abs(String(b.name).length - bestQuery.length) ||
      Number(b.volume || 0) - Number(a.volume || 0)
    )
    .filter((m) => {
      const k = `${String(m.name || '').toLowerCase()}|${String(m.baseType || '').toLowerCase()}|${String(m.variant || '').toLowerCase()}|${String(m.detailsId || '').toLowerCase()}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 5);

  if (uniqueMatches.length) {
    const wantedWords = [...new Set(getWantedVersionWords(uniqueMatches[0]))];
    const specialMismatchHtml = uniqueMatches.some(isWantedVersion)
      ? ''
      : wantedWords.length
        ? `<div class="small" style="color:#fcd34d;margin-bottom:4px;">⚠ No exact <strong>${escapeHtml(wantedWords.join(' / '))}</strong> variant price found — other prices are shown for reference only.</div>`
        : '<div class="small" style="color:#fcd34d;margin-bottom:4px;">⚠ Only special/Foil variant prices were returned by the configured source — verify the exact base type before pricing an ordinary item.</div>';
    const rows = uniqueMatches.map((m) => {
      const hasVerifiedEx = m.exaltedConversionVerified === true && m.exaltedValue !== null && m.exaltedValue !== undefined && Number.isFinite(Number(m.exaltedValue)) && Number(m.exaltedValue) > 0;
      let priceLabel = '';
      if (hasVerifiedEx) {
        const ex = Number(m.exaltedValue);
        const divVal = Number(m.divineValue) > 0
          ? Number(m.divineValue)
          : (divRate > 0 && ex >= divRate ? ex / divRate : 0);
        priceLabel = `${formatQuoteNumber(ex)} ex${divVal >= 1 ? ` (${formatQuoteNumber(divVal)} div)` : ''}`;
      } else {
        const rawPrimary = Number(m.originalValue ?? m.primaryValue ?? m.divineValue ?? 0);
        const rawCur = String(m.originalCurrency || m.primaryCurrency || (Number(m.divineValue) > 0 ? 'divine' : 'primary')).trim().toLowerCase();
        const curShort = rawCur === 'divine' ? 'div' : rawCur === 'chaos' ? 'chaos' : rawCur === 'exalted' ? 'ex' : rawCur;
        priceLabel = Number.isFinite(rawPrimary) && rawPrimary > 0
          ? `${formatQuoteNumber(rawPrimary)} ${curShort}`
          : 'Price unavailable';
      }
      const metaParts = [m.baseType, m.variant].filter((v) => v && String(v).toLowerCase() !== String(m.name || '').toLowerCase());
      const specialFromDetails = [...new Set(getVersionWords(m))]
        .filter((word) => !metaParts.some((p) => String(p).toLowerCase().includes(word)))
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
      const variantMeta = [...metaParts, ...specialFromDetails].join(' · ');
      const variantHtml = variantMeta ? ` <span class="muted small">(${escapeHtml(variantMeta)})</span>` : '';
      return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,0.06);"><div><strong>${escapeHtml(m.name)}</strong>${variantHtml} <span class="pill">${escapeHtml(m.categoryLabel || m.category || 'Exchange')}</span></div><strong class="gold-text">${escapeHtml(priceLabel)}</strong></div>`;
    }).join('');
    const incompleteHtml = isIncomplete
      ? '<div class="small" style="color:#fcd34d;margin-bottom:4px;">⚠ Some prices are unavailable, so a better match may be missing.</div>'
      : '';
    box.innerHTML = `<div style="width:100%;"><div class="small gold-text" style="margin-bottom:4px;"><strong>🔮 Ritual / Quick Price Check — ${escapeHtml(league)}</strong></div>${incompleteHtml}${specialMismatchHtml}${rows}</div>`;
  } else {
    const name = `<strong>${escapeHtml(bestQuery)}</strong>`;
    const result = !answeredCount
      ? `⚠ Could not load exchange prices for ${name}. Check your connection or open Trade directly:`
      : isIncomplete
        ? `⚠ No match for ${name} in the available prices. Some prices may be missing. Try again in a moment or open Trade directly:`
        : `No exact price found for ${name}. For equipment, check PoE 2 Trade:`;
    box.innerHTML = `<div style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><span>${result}</span><button id="price-ritual-open-trade-btn" class="btn btn-secondary btn-sm">Open PoE 2 Trade ↗</button></div>`;
    box.querySelector('#price-ritual-open-trade-btn')?.addEventListener('click', () => {
      openTradePage(`https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}`);
    });
  }
}

async function submitAsk({ overrideQuestion = null, forceCoachMode = false, answeringFor = null, coachCouncilOverride = false } = {}) {
  if (state.askInFlight) return;
  // Acquire submission lock BEFORE awaiting voice dictation finalization so double-Enter / double-click can NEVER duplicate requests!
  state.askInFlight = true;
  if ($('ask-send-btn')) $('ask-send-btn').disabled = true;
  try {
    // A quick reply goes out by itself. The composer, and a dictation that is filling it, belong to another question.
    const usingOverride = typeof overrideQuestion === 'string' && overrideQuestion.trim().length > 0;
    if (!usingOverride) {
      const draftId = state.askDraftId;
      const dictation = await finishLiveDictation();
      const notSent = {
        cancelled: 'Voice dictation cancelled. Your question was not sent.',
        empty: 'Not sent, because no speech was picked up. Check your microphone, or click Send again to send your question without it.',
        incomplete: 'Not sent yet, because some of your words may be missing. Check the text, then click Send again.',
      }[dictation];
      if (notSent) {
        setAskStatus(notSent);
        return;
      }
      if (state.askDraftId !== draftId) {
        setAskStatus('Not sent, because a new question was started before your dictation was ready.');
        return;
      }
    }
    syncAskCoachWithBuild();
    const question = usingOverride ? overrideQuestion.trim() : $('ask-input').value.trim();
    if (window.POE2_BUILD_COACH_BRIDGE?.refusesOffPcData?.(question)) {
      setAskStatus('Kept local. Nothing was sent off your PC.');
      return;
    }
    const attachments = usingOverride ? createAskAttachments() : state.askAttachments;
    const shots = usingOverride ? [] : getAskScreenshotsList();
    const chips = usingOverride ? [] : state.askCoachChips;
    if (!question && !attachments.audioBase64 && !attachments.itemText && !shots.length && !chips.length) {
      setAskStatus('Type a question, dictate voice, or paste/attach a screenshot or item first.');
      return;
    }
    const reqZone = state.currentZone || '';
    const characterName = pendingLogin() ? '' : getShownCharacterName();
    logAction('renderer', 'ask:submit', { hasQuestion: Boolean(question), shots: shots.length, coachMode: Boolean(state.askCoachMode || forceCoachMode) });
    const pairQuestion=answeringFor?.savedPairQuestion || question;
    const draftId=state.askDraftId;
    if (!attachments.audioBase64) await window.POE2_BUILD_COACH_BRIDGE?.ensureSavedBuildNames?.(pairQuestion);
    if (!usingOverride && (draftId!==state.askDraftId || question!==$('ask-input').value.trim())) return;
    // Explicit pairs go to Coach even when a save is missing. Only the
    // desktop catalog can confirm that, including before the first import.
    const hasBuild = Boolean(window.POE2_BUILD_COACH_BRIDGE?.hasBuild?.());
    const savedPair = window.POE2_BUILD_COACH_BRIDGE?.hasSavedPair?.(pairQuestion);
    if (!hasBuild && !savedPair && forceCoachMode) {
      setAskStatus('Not sent, because no character is open in the Build Advisor tab.');
      return;
    }
    const askMath = state.clientConfig?.askAiUsePob === true && state.clientConfig?.slimMode !== true;
    const shouldUseCoach = (hasBuild || savedPair) && !attachments.audioBase64
      && (savedPair || forceCoachMode || state.askCoachMode || isCharacterBuildQuestion(question, askMath));
    if (coachCouncilOverride===true && (!usingOverride || !shouldUseCoach || !answeringFor)) return;
    const taken = usingOverride ? null : takeAskComposer();
    const optimisticAskId = `ask_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const userShotNote = shots.length ? ` [📷 ${shots.length} screenshot${shots.length === 1 ? '' : 's'}]` : '';
    let thinkingEl = null;

    const addThinkingBubble = (label) => {
      const thread = $('ask-chat-thread');
      if (!thread) return null;
      thread.classList.remove('hidden');
      const el = document.createElement('div');
      el.className = 'ask-thinking-bubble';
      el.innerHTML = `<span>⏳</span><span>${escapeHtml(label)}</span>`;
      thread.appendChild(el);
      thread.scrollTop = thread.scrollHeight;
      return el;
    };

    // An unanswered question goes back into the composer, or stays readable in the chat when the next one is
    // already being written there.
    const reportUnanswered = (title, message, { wasNearBottom: callerWasNearBottom } = {}) => {
      const wasNearBottom = typeof callerWasNearBottom === 'boolean'
        ? callerWasNearBottom
        : (window.POE2_SCROLL_CHAT_NEAR_BOTTOM?.($('ask-chat-thread')) ?? true);
      thinkingEl?.remove();
      if (!taken || giveBackAskComposer(taken)) {
        removeAskChatMessageByOptimisticId(optimisticAskId, { wasNearBottom });
      } else {
        appendAskChatMessage({ role: 'assistant', badge: 'Not Answered', text: `${question ? `"${question}"` : 'Your last question'} was not answered: ${message}` }, { force: wasNearBottom, wasNearBottom });
      }
      setAskStatus(message);
      showToast(title, message);
    };

    if (shouldUseCoach) {
      const enteringNow = hasBuild && !state.askCoachMode;
      if (hasBuild) enterAskCoachMode();
      if (enteringNow) {
        appendAskChatMessage({ role: 'transfer', text: 'This looks like a character-specific build question — tapping in your Build Coach! Confirm your character sheet freshness above for the sharpest answer.' });
      }
      appendAskChatMessage({ optimisticId: optimisticAskId, role: 'user', text: `${question || 'Analyze my build'}${userShotNote}` });
      thinkingEl = addThinkingBubble('⚔️ Build Coach is checking your PoB2 stats & build...');
      $('ask-send-btn').textContent = '⏳ Thinking...';
      setAskStatus('⚔️ Build Coach is checking your PoB2 stats & build...');
      touchAskCoachIdleTimer();
      try {
        const extraChips = [...chips];
        if (attachments.itemText) {
          extraChips.push({ type: 'Item', label: 'Attached Item', detail: '', itemText: attachments.itemText });
        }
        const res = await window.POE2_BUILD_COACH_BRIDGE.askDirect({
          message: question,
          answeringFor,
          useCouncilOverride:coachCouncilOverride===true,
          extraChips,
          screenshots: shots,
          onStatus: (txt) => {
            $('ask-status').textContent = txt;
            if (thinkingEl) thinkingEl.textContent = txt;
          },
        });
        const coachWasNearBottom = window.POE2_SCROLL_CHAT_NEAR_BOTTOM?.($('ask-chat-thread')) ?? true;
        thinkingEl?.remove();
        if (res && res.ok === false) {
          reportUnanswered(res.stale ? 'Build Coach Answer Not Used' : 'Build Coach Error', res.error || res.reply || 'Build Coach could not answer right now.', { wasNearBottom: coachWasNearBottom });
          return;
        }
        const clarifyText = Array.isArray(res.clarifyingQuestions) && res.clarifyingQuestions.length
          ? res.clarifyingQuestions.map((cq) => {
              const choices = Array.isArray(cq.quickReplies) && cq.quickReplies.length ? cq.quickReplies : (Array.isArray(cq.options) ? cq.options : []);
              return `**Quick question:** ${cq.question}${choices.length ? `\n- ${choices.join('\n- ')}` : ''}`;
            }).join('\n\n')
          : '';
        const displayCoachReply = (res.reply && res.reply !== 'No response from Build Coach.' ? res.reply : '') || clarifyText || res.reply || '';
        // A question for the player's own agent is only filed so far. Its answer replaces this message.
        const filedId = res.pendingQuestionId || /Local Agent Inbox \((q_\w+)\)/.exec(displayCoachReply)?.[1];
        const bridge=window.POE2_BUILD_COACH_BRIDGE;
        const verification=bridge?.verificationEvidence?.(res);
        const verificationWarnings=verification?.verificationWarnings ||
          (res.verificationWarnings?.length ? [{code:'unstructured_advice'}] : []);
        if (filedId) updateAskChatMessage((m) => m.optimisticId === optimisticAskId, { questionId: filedId }, { wasNearBottom: coachWasNearBottom });
        const coachMessage = {
          role: 'assistant',
          badge: '⚔️ Build Coach',
          meta: res.modelLabel || 'Build Coach',
          text: displayCoachReply,
          clarifyingQuestions: res.clarifyingQuestions || [],
          verifiedSims: res.verifiedSims || [],
          ...(verificationWarnings.length ? {verificationWarnings,verificationPreview:verification?.verificationPreview} : {}),
          ...(verification?.coachBugBundle ? {coachBugBundle:verification.coachBugBundle} : {}),
          coachReply:!filedId,
          pendingLocalAgent:Boolean(filedId),
          modelLabel:res.modelLabel || 'Build Coach',
          actualExecutionMode:res.actualExecutionMode,
          nuanceDetected:res.nuanceDetected===true,
          councilRan:res.councilRan===true,
          coachQuestion:res.coachQuestion,
          ...(res.savedPairQuestion ? {savedPairQuestion:res.savedPairQuestion,savedPairNames:res.savedPairNames} : {}),
          recommendedMainSkills: res.recommendedMainSkills || null,
          forChar: res.forChar || '',
          forImportedAt: res.forImportedAt || '',
          pobShareCode: res.pobShareCode || '',
          pobShareCodes: res.pobShareCodes,
          appFeedback: res.appFeedback || null,
          searchEntryPoint: res.searchEntryPoint,
          sources: res.sources,
          sourceQuestionId: filedId,
          ...coachAgentAnswers.get(filedId),
        };
        // An immediate agent reply can arrive before the filing response.
        const alreadyShown = filedId && coachAgentAnswers.has(filedId) &&
          updateAskChatMessage(m=>m.role==='assistant' && m.sourceQuestionId===filedId,coachMessage)!==null;
        if (!alreadyShown) appendAskChatMessage(coachMessage, { force: coachWasNearBottom, wasNearBottom: coachWasNearBottom });
        if (!filedId) {
          notifyAiResponseReady({
            badge: '⚔️ Build Coach Replied',
            meta: res.modelLabel || 'Build Coach',
            preview: verificationWarnings.length
              ? bridge?.verificationPreview?.(verification?.verificationPreview,verificationWarnings) || 'Check Build Coach before making these changes.'
              : res.reply || '',
            targetTab: 'ask',
          });
        }
        $('ask-status').classList.add('hidden');
        touchAskCoachIdleTimer();
      } catch (err) {
        logAction('error', 'ask:coach-error', err.message);
        reportUnanswered('Build Coach Error', err.message);
      }
      return;
    }

    $('ask-send-btn').textContent = '⏳ Asking...';
    setAskStatus('⏳ Asking your configured AI model...');
    appendAskChatMessage({ optimisticId: optimisticAskId, role: 'user', text: `${question || (attachments.audioBase64 ? '🎤 Voice question' : 'PoE 2 Question')}${userShotNote}` });
    thinkingEl = addThinkingBubble(shots.length ? `⏳ Analyzing your question + ${shots.length} screenshot${shots.length === 1 ? '' : 's'}...` : '⏳ Asking your configured AI model...');

    try {
      const res = await localFetch('/api/ask', {
        method: 'POST',
        body: JSON.stringify({
          question,
          zone: reqZone,
          characterName,
          lookupCharacterName: getShownCharacterName(),
          askAiUsePob: askMath && Boolean(characterName) && !attachments.audioBase64,
          pobContext: askMath && characterName ? window.POE2_BUILD_COACH_BRIDGE?.getAskPobContext?.(characterName) : undefined,
          buildCard: getEffectiveBuildContext(),
          itemText: [attachments.itemText, ...chips.map((c) => c.itemText)].filter(Boolean).join('\n\n'),
          screenshots: shots,
          audioBase64: attachments.audioBase64,
          audioMimeType: attachments.audioMimeType,
        }),
      });
      const askWasNearBottom = window.POE2_SCROLL_CHAT_NEAR_BOTTOM?.($('ask-chat-thread')) ?? true;
      thinkingEl?.remove();

      if (res.needsSetup) {
        reportUnanswered('AI Not Set Up Yet', 'No API key is saved yet, so your question was not sent. Add one in AI Setup.', { wasNearBottom: askWasNearBottom });
        switchTab('aiSetup');
        return;
      }
      if (res.queuedToInbox) {
        updateAskChatMessage((m) => m.optimisticId === optimisticAskId, { questionId: res.questionId }, { wasNearBottom: askWasNearBottom });
        // A quick agent can answer before the app hears that its question was filed.
        if (loadAskChatStore().active.some((m) => m.sourceQuestionId === res.questionId)) {
          $('ask-status').classList.add('hidden');
          return;
        }
      }

      const badge = res.answeredFromKb
        ? 'Personal KB (Instant · $0)'
        : res.queuedToInbox
          ? `🤖 Local Agent Inbox (${res.questionId})`
          : `${res.provider.toUpperCase()} · ${res.model}`;
      // What was typed next to a recording belongs to the question too.
      const asked = res.transcript && res.transcript !== question ? `${question} ${res.transcript}`.trim() : question;
      state.lastAskQA = {
        title: (asked || `${reqZone || 'PoE2'} Note`).slice(0, 72),
        body: res.answer,
        zone: reqZone,
        characterName,
        tsMs: Date.now(),
      };

      $('ask-last-title').textContent = `${badge} — ${state.lastAskQA.title}`;
      $('ask-last-body').innerHTML = renderCleanMarkdown(res.answer) + renderGroundingHtml(res);
      $('ask-last-answer-box').classList.remove('hidden');
      if (asked !== question) updateAskChatMessage((m) => m.optimisticId === optimisticAskId, { text: `${asked}${userShotNote}` }, { wasNearBottom: askWasNearBottom });
      appendAskChatMessage({ role: 'assistant', badge, meta: res.model || '', text: res.answer || '', searchEntryPoint: res.searchEntryPoint, sources: res.sources }, { force: askWasNearBottom, wasNearBottom: askWasNearBottom });
      notifyAiResponseReady({
        badge: `✨ ${badge}`,
        meta: res.model || '',
        preview: res.tldr || res.answer || '',
        targetTab: 'ask',
      });
      $('ask-save-kb-btn').disabled = Boolean(res.answeredFromKb || res.queuedToInbox);
      $('ask-save-kb-btn').textContent = res.answeredFromKb
        ? '✓ Already in Knowledge Base'
        : res.queuedToInbox
          ? '⏳ Waiting for Agent Reply...'
          : '★ Save to Knowledge Base';

      if (!res.queuedToInbox) speakAnswer(res.tldr, res.answer);

      $('ask-status').classList.add('hidden');
    } catch (err) {
      reportUnanswered(err.code === 'INBOX_UNAVAILABLE' ? 'Question Not Sent' : 'Ask AI Error', err.message);
    }
  } finally {
    state.askInFlight = false;
    if ($('ask-send-btn')) $('ask-send-btn').disabled = false;
    renderAskChips();
  }
}

// ==========================================
// FORMS WITH A SAVE BUTTON
// ==========================================
// Such a form is filled again whenever its tab opens or the saved settings change. What the player changed in it stays
// until it is saved or discarded: those fields are marked with data-edited. Fields that are drawn anew share the mark of
// the data-edit-group around them.
function isEdited(id) {
  return Boolean($(id)?.dataset.edited);
}

function showUnsavedNote(form) {
  $(`${form.id}-unsaved`).classList.toggle('hidden', !form.querySelector('[data-edited]'));
}

function markEdited(field) {
  const form = field.closest?.('[data-edit-form]');
  if (!form || field.hasAttribute('data-not-saved')) return;
  (field.closest('[data-edit-group]') || field).dataset.edited = '1';
  showUnsavedNote(form);
}

function clearEdits(form, fields = [...form.querySelectorAll('[data-edited]')]) {
  for (const el of fields) delete el.dataset.edited;
  showUnsavedNote(form);
}

function readField(el) {
  if (el.hasAttribute('data-edit-group')) return JSON.stringify([...el.querySelectorAll('input, select')].map(readField));
  return el.type === 'checkbox' ? el.checked : el.value;
}

function fillField(id, value) {
  const el = $(id);
  if (!el || isEdited(id)) return;
  if (el.type === 'checkbox') el.checked = value;
  else el.value = value;
}

// For the moment before a save. Call the returned function when the save worked: it ends the edits that were saved. What
// the player changed in the meantime stays marked.
function noteSentEdits(formId) {
  const form = $(formId);
  const sent = [...form.querySelectorAll('[data-edited]')].map((el) => [el, readField(el)]);
  return () => clearEdits(form, sent.filter(([el, value]) => readField(el) === value).map(([el]) => el));
}

// ==========================================
// AI SETUP TAB (MULTI-PROVIDER + LIVE MODELS!)
// ==========================================
// The features that can have an agent folder and a model of their own.
const editedLocalSeats = new Set();
const AI_FEATURES = ['askAi', 'goalTriage', 'upgradeShopper', 'buildCoach'];
// What the player enters here belongs to the AI platform that was chosen at that moment.
const AI_PLATFORM_FIELDS = ['ai-api-key-input', 'ai-model-select', ...AI_FEATURES.map((fk) => `ai-ov-${fk}-model`)];

const ollamaUrl = (value = $('ai-ollama-url').value) => String(value || '').trim().replace(/\/+$/, '') || 'http://127.0.0.1:11434/v1';
let savedKeyRevision = 0;
const noLocalChat = 'No local chat models available. Install a chat model and fetch models again.';
let localDiscovery;
let savedLocalModels;
function savedLocalCatalog() {
  return savedLocalModels?.server === localServerKey(state.hubSettings?.ollamaBaseUrl) ? savedLocalModels.models : null;
}
function localModelAvailable(model) {
  const models = savedLocalCatalog();
  const key = ollamaModelKey(model);
  // A partial refresh cannot invalidate a saved Council choice. Keep
  // unconfirmed drafts and a genuinely empty server out of the picker.
  return !models || models.some(row => ollamaModelKey(row.id) === key)
    || Boolean(models.length && key && state.hubSettings?.modelCouncil?.slots?.some(slot =>
      slot?.provider === 'ollama' && ollamaModelKey(slot.model) === key));
}
function discoverModels(provider, baseUrl, apiKey) {
  const request = localFetch('/api/providers/models', {
    method: 'POST', body: JSON.stringify({ provider, baseUrl, apiKey }),
  });
  if (provider === 'ollama') {
    const discovery = { request, server: localServerKey(baseUrl), pending: true };
    localDiscovery = discovery;
    const finish = result => {
      discovery.pending = false;
      if (discovery === localDiscovery && discovery.server === localServerKey(state.hubSettings?.ollamaBaseUrl)) {
        savedLocalModels = { server: discovery.server, models: result?.models };
      }
    };
    request.then(finish, () => finish(null));
  }
  return request;
}
function selectedAiModel() {
  const provider = $('ai-provider-select').value;
  if (provider === 'ollama' && state.providerModelsCache.ollama?.length === 0) return '';
  return $('ai-model-select').value || state.hubSettings?.keyStatus?.[provider]?.model
    || (state.hubSettings?.aiProvider === provider && state.hubSettings.aiModel) || state.providers.find((p) => p.id === provider)?.defaultModel || '';
}

function syncEffortLimit(select, model) {
  const maximum = select?.querySelector?.('option[value="max"]');
  if (!maximum) return;
  const isSol = /^(?:openai\/)?gpt-6\.2-sol$/i.test(String(model || '').trim());
  maximum.disabled = isSol;
  maximum.hidden = isSol;
  if (isSol && select.value === 'max') {
    select.value = 'xhigh';
    if (select.dataset) select.dataset.solClampedFromMax = '1';
  } else if (!isSol && select.dataset?.solClampedFromMax === '1') {
    if (select.value === 'xhigh' && (typeof isEdited !== 'function' || !isEdited(select.id))) {
      select.value = 'max';
    }
    delete select.dataset.solClampedFromMax;
  } else if (select.value !== 'xhigh' && select.dataset?.solClampedFromMax) {
    delete select.dataset.solClampedFromMax;
  }
}

function syncAiEffortLimits() {
  const model = selectedAiModel();
  const curProv = $('ai-provider-select')?.value || '';
  syncEffortLimit($('ai-default-effort'), model, 'ai-model-select');
  for (const key of AI_FEATURES) {
    const ovInput = $('ai-ov-' + key + '-model');
    const ovVal = String(ovInput?.value || '').trim();
    if (!ovVal && typeof document !== 'undefined' && document.activeElement === ovInput) continue;
    syncEffortLimit($('ai-ov-' + key + '-effort'), ovVal || model, 'ai-ov-' + key + '-model');
  }
  for (let i = 0; i < 5; i += 1) {
    const pSel = $(`ai-council-slot-${i}-provider`);
    const mSel = $(`ai-council-slot-${i}-model`);
    const mCust = $(`ai-council-slot-${i}-model-custom`);
    const eSel = $(`ai-council-slot-${i}-effort`);
    if (!pSel || !mSel || !eSel) continue;
    const slotModel = mSel.value === '__custom__' ? (mCust?.value.trim() || '') : mSel.value.trim();
    const effective = slotModel || (pSel.value === curProv && model)
      || state.hubSettings?.aiModels?.[pSel.value]
      || state.hubSettings?.keyStatus?.[pSel.value]?.model
      || state.providers.find((p) => p.id === pSel.value)?.defaultModel || '';
    syncEffortLimit(eSel, effective);
    if (state._draftCouncilSlots?.[i]) state._draftCouncilSlots[i].effort = eSel.value;
  }
}

function renderModelDropdown() {
  const select = $('ai-model-select');
  const filter = ($('ai-model-filter').value || '').trim().toLowerCase();
  const providerId = $('ai-provider-select').value;
  if (providerId === 'ollama') state.modelServer = localServerKey(ollamaUrl());
  const newServer = providerId === 'ollama' && state.modelServer !== localServerKey(state.hubSettings?.ollamaBaseUrl);
  const savedModel = state.hubSettings?.keyStatus?.[providerId]?.model || (state.hubSettings?.aiProvider === providerId && state.hubSettings.aiModel)
      || state.providers.find((p) => p.id === providerId)?.defaultModel || '';
  const desired = (isEdited('ai-model-select') && select.value) || savedModel;
  const available = state.providerModelsCache.ollama;
  const currentModel = providerId === 'ollama' && (newServer || available?.length === 0) && !available?.some(m => ollamaModelKey(m.id) === ollamaModelKey(desired))
    ? available?.[0]?.id || '' : desired;

  const list = (state.providerModelsCache[providerId] || []).map(m =>
    providerId === 'ollama' && currentModel && ollamaModelKey(m.id) === ollamaModelKey(currentModel)
      ? { ...m, id: currentModel } : m).filter((m) => {
    if (!filter) return true;
    return `${m.id} ${m.label} ${m.description || ''}`.toLowerCase().includes(filter);
  });
  // The filter only shortens the list. It never picks another model.
  if (currentModel && !list.some((m) => m.id === currentModel)) list.unshift({ id: currentModel, label: `${currentModel} (Current)` });

  select.innerHTML = '';
  for (const m of list) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.label || m.id;
    select.appendChild(opt);
  }
  select.value = currentModel;
  syncAiEffortLimits();
}

function updateKeyStorageNotice() {
  const notice = $('ai-key-storage-notice');
  const mode = state.hubSettings?.keyStorageMode;
  notice.classList.toggle('hidden', mode !== 'session-only' && mode !== 'plaintext');
  if (mode === 'session-only') notice.textContent = 'OS encryption is unavailable, so API keys are available only for this session and must be entered again after restarting.';
  else if (mode === 'plaintext') notice.textContent = 'The local service is using unencrypted API key storage. Avoid saving private keys on a shared PC.';
}

async function fetchModelsForSelectedProvider({ silent = false } = {}) {
  const provider = $('ai-provider-select').value;
  const rawKey = $('ai-api-key-input').value.trim();
  const baseUrl = ollamaUrl();
  state._modelFetchSeq = (state._modelFetchSeq || 0) + 1;
  const reqSeq = state._modelFetchSeq;

  $('ai-fetch-models-btn').disabled = true;
  if (!silent) $('ai-models-status').textContent = 'Fetching live models...';

  try {
    const res = await discoverModels(provider, baseUrl, rawKey || '__KEEP__');
    if (reqSeq !== state._modelFetchSeq || $('ai-provider-select')?.value !== provider) return;
    state.providerModelsCache[provider] = Array.isArray(res.models) ? res.models : [];
    renderModelDropdown();
    renderPublicCouncilSettingsEditor();
    syncInlineBuildCouncilControls();
    $('ai-models-status').textContent = provider === 'ollama' && !state.providerModelsCache.ollama.length ? noLocalChat : `✓ Loaded ${state.providerModelsCache[provider].length} available models`;
  } catch (err) {
    if (reqSeq !== state._modelFetchSeq || $('ai-provider-select')?.value !== provider) return;
    if (provider === 'ollama') {
      delete state.providerModelsCache.ollama;
      renderModelDropdown();
      renderPublicCouncilSettingsEditor();
      syncInlineBuildCouncilControls();
    }
    if (!silent) $('ai-models-status').textContent = err.message;
  } finally {
    if (reqSeq === state._modelFetchSeq) {
      $('ai-fetch-models-btn').disabled = false;
    }
  }
}

function syncProviderUiFields({ reloadModels = true } = {}) {
  const providerId = $('ai-provider-select').value;
  const meta = state.providers.find((p) => p.id === providerId);
  if (!meta) return;

  $('ai-provider-notes').textContent = meta.notes || '';
  $('ai-api-key-input').placeholder = meta.keyPlaceholder || 'Paste your API key...';
  fillField('ai-api-key-input', '');
  $('ai-ollama-wrap').classList.toggle('hidden', providerId !== 'ollama');
  $('ai-key-wrap').classList.toggle('hidden', providerId === 'ollama');
  $('ai-gemini-search-wrap').classList.toggle('hidden', !meta.supportsSearchGrounding);
  $('ai-gemini-age-notice').classList.toggle('hidden', providerId !== 'gemini');
  updateKeyStorageNotice();
  fillField('ai-default-effort', state.hubSettings?.aiDefaultEffort || 'medium');
  fillField('ai-goal-triage-mode', state.hubSettings?.goalTriageMode || 'math');
  const ov = state.hubSettings?.aiFeatureOverrides || {};
  const savedGlobalProvider = state.hubSettings?.aiProvider || 'gemini';
  for (const fk of AI_FEATURES) {
    const entry = ov[fk] || {};
    // A model that was saved for another platform is not used with this one.
    const isForProvider = (entry.provider || savedGlobalProvider) === providerId;
    fillField(`ai-ov-${fk}-model`, (isForProvider && entry.model) || '');
    fillField(`ai-ov-${fk}-effort`, entry.effort || '');
  }
  renderPublicCouncilSettingsEditor({ resetFromSettings: !isEdited('ai-council-settings-details') });
  syncInlineBuildCouncilControls({ resetFromSettings: false });

  const st = state.hubSettings?.keyStatus?.[providerId];
  $('ai-key-status').textContent = st?.hasKey ? `(Saved: ${st.masked})` : '(Not set)';
  renderModelDropdown();

  if (!reloadModels) return;
  $('ai-models-status').textContent = '';
  if (st?.hasKey || !meta.requiresKey) {
    fetchModelsForSelectedProvider({ silent: true });
  }
}

function syncAiModePanels(mode) {
  const isApi = mode === 'api';
  $('ai-mode-agent').checked = !isApi;
  $('ai-mode-api').checked = isApi;
  $('ai-agent-panel').classList.toggle('hidden', isApi);
  $('ai-direct-panel').classList.toggle('hidden', !isApi);
  $('ai-mode-badge').textContent = isApi
    ? 'Mode: Direct API Key (BYOK)'
    : 'Mode: Local AI Agent Inbox (No API Key Needed)';
}

function updateAgentTypeTip() {
  const sel = $('agent-type-select')?.value || 'antigravity';
  const guide = state.agentInstructions?.agentGuides?.[sel];
  if ($('agent-type-tip')) {
    const parts = [];
    if (guide?.howToWatch) parts.push(guide.howToWatch);
    if (guide?.searchTip) parts.push(`Search Tip: ${guide.searchTip}`);
    $('agent-type-tip').textContent = parts.join(' — ');
  }
}

// Shows what is saved, except in fields the player is changing.
function fillAiSetup({ reloadModels = true } = {}) {
  const s = state.hubSettings;
  if (!s) return;
  for (const el of [$('ai-default-effort'), ...AI_FEATURES.map((fk) => $(`ai-ov-${fk}-effort`))]) {
    if (el?.dataset?.solClampedFromMax) delete el.dataset.solClampedFromMax;
  }
  syncAiModePanels(s.aiMode || 'agent-inbox');
  $('ai-check-kb-first').checked = s.checkLocalKbFirst !== false;

  fillField('agent-inbox-dir', s.agentInboxDir || state.agentInstructions?.inboxDir || '');
  fillField('agent-answers-dir', s.agentAnswersDir || '');
  fillField('agent-single-inbox-chk', s.agentSingleInbox !== false);
  $('agent-feature-inboxes-wrap').classList.toggle('hidden', $('agent-single-inbox-chk').checked);
  for (const fk of AI_FEATURES) fillField(`agent-feat-${fk}`, s.agentFeatureInboxes?.[fk] || '');
  updateAgentTypeTip();

  const sel = $('ai-provider-select');
  if (sel.options.length === 0) {
    for (const p of state.providers) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    }
  }
  if (!AI_PLATFORM_FIELDS.some(isEdited)) fillField('ai-provider-select', s.aiProvider || 'gemini');
  fillField('ai-ollama-url', s.ollamaBaseUrl || 'http://127.0.0.1:11434/v1');
  fillField('ai-gemini-search', s.geminiSearchGrounding !== false);
  syncProviderUiFields({ reloadModels });
}

// Each AI mode has its own panel with a status line. The next time that everything can be read, the message goes.
function showAiSetupLoadError(message) {
  const intro = 'Could not load AI setup: ';
  for (const id of ['ai-setup-status', 'agent-status-line']) {
    if (message) $(id).textContent = `${intro}${message}`;
    if ($(id).textContent.startsWith(intro)) $(id).classList.toggle('hidden', !message);
  }
}

async function populateAiSetupTab() {
  const isNewest = takeTicket('ai-setup');
  try {
    if (!state.providers.length) {
      const pRes = await localFetch('/api/providers');
      state.providers = pRes.providers || [];
    }
    const [, instRes, qRes] = await Promise.all([
      refreshHubSettings(),
      localFetch('/api/agent/instructions'),
      localFetch('/api/agent/questions'),
    ]);
    if (!isNewest()) return;
    state.agentInstructions = instRes;
    const qs = qRes.questions || [];
    const openCount = qs.filter((q) => q.status === 'open').length;
    $('agent-queue-summary').textContent = `Local API: ${instRes.apiBaseUrl}/api/agent/instructions · ${openCount} open / ${qs.length} total inbox questions`;
    fillAiSetup();
    showAiSetupLoadError('');
  } catch (err) {
    if (isNewest()) showAiSetupLoadError(err.message);
  }
}

const CURATED_COUNCIL_MODELS = {
  gemini: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.8-pro'],
  openai: ['gpt-5.4-mini', 'gpt-5.4', 'gpt-6.2-sol', 'gpt-6.3-astra'],
  anthropic: ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5'],
  xai: ['grok-4.3', 'grok-4.7'],
  openrouter: ['google/gemini-3.5-flash-lite', 'anthropic/claude-sonnet-5-6', 'openai/gpt-5.4-mini'],
  ollama: ['llama3.2', 'qwen2.5:14b'],
};

function getSelectableModelsForProvider(providerId, currentModel = '', inline = false) {
  const catalog = inline ? savedLocalCatalog() : state.providerModelsCache.ollama;
  if (providerId === 'ollama' && catalog) {
    return catalog.map(({ id }) => ollamaModelKey(id) === ollamaModelKey(currentModel) ? currentModel : id);
  }
  const out = [];
  const seen = new Set();
  const add = (id) => {
    const clean = String(id || '').trim();
    const key = providerId === 'ollama' ? ollamaModelKey(clean) : clean;
    if (!clean || seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  if (currentModel) add(currentModel);
  const saved = state.hubSettings?.aiModels?.[providerId] || state.hubSettings?.keyStatus?.[providerId]?.model;
  if (saved) add(saved);
  const metaDef = state.providers.find((p) => p.id === providerId)?.defaultModel;
  if (metaDef) add(metaDef);
  const discovered = inline && providerId === 'ollama' ? catalog : state.providerModelsCache[providerId];
  for (const m of (discovered || [])) {
    add(typeof m === 'string' ? m : m?.id);
  }
  for (const m of (CURATED_COUNCIL_MODELS[providerId] || [])) add(m);
  return out;
}

function getInlineAvailableCouncilOptions(currentSlot = null) {
  const opts = [];
  const seen = new Set();
  const providersList = state.providers.length
    ? state.providers
    : [
        { id: 'gemini', badge: 'Gemini', defaultModel: 'gemini-3.5-flash-lite' },
        { id: 'openai', badge: 'OpenAI', defaultModel: 'gpt-5.4-mini' },
        { id: 'anthropic', badge: 'Claude', defaultModel: 'claude-sonnet-5-6' },
        { id: 'xai', badge: 'Grok', defaultModel: 'grok-4.3' },
        { id: 'openrouter', badge: 'OpenRouter', defaultModel: 'google/gemini-3.5-flash-lite' },
        { id: 'ollama', badge: 'Local', defaultModel: 'llama3.2' },
      ];
  const pushOpt = (provider, model) => {
    const cleanProv = String(provider || '').trim();
    const cleanModel = String(model || '').trim();
    if (!cleanProv || !cleanModel || (cleanProv === 'ollama' && !localModelAvailable(cleanModel))) return;
    const key = `${cleanProv}::${cleanModel}`;
    const identity = cleanProv === 'ollama' ? ollamaModelKey(key) : key;
    if (seen.has(identity)) return;
    seen.add(identity);
    const badge = providersList.find((p) => p.id === cleanProv)?.badge || cleanProv;
    opts.push({ value: key, provider: cleanProv, model: cleanModel, label: `${badge} · ${cleanModel}` });
  };
  if (currentSlot?.provider && currentSlot?.model) pushOpt(currentSlot.provider, currentSlot.model);
  const configuredSlots = state.hubSettings?.modelCouncil?.slots || [];
  for (const s of configuredSlots) pushOpt(s?.provider, s?.model);
  for (const p of providersList) {
    const st = state.hubSettings?.keyStatus?.[p.id];
    const hasAccess = p.id === 'ollama' || Boolean(st?.hasKey);
    if (hasAccess || p.id === state.hubSettings?.aiProvider) {
      for (const m of getSelectableModelsForProvider(p.id, st?.model || p.defaultModel, true).slice(0, 6)) {
        pushOpt(p.id, m);
      }
    }
  }
  if (!opts.length) {
    for (const p of providersList) pushOpt(p.id, p.defaultModel);
  }
  return opts;
}

function renderPublicCouncilSettingsEditor({ resetFromSettings = false } = {}) {
  const editor = $('ai-council-slots-editor');
  const countSel = $('ai-council-slot-count');
  const arbSel = $('ai-council-arbiter-slot');
  if (!editor || !countSel || !arbSel) return;
  const mc = state.hubSettings?.modelCouncil || {
    slotCount: 2,
    arbiterSlotIndex: 0,
    slots: [
      { provider: 'gemini', model: 'gemini-3.5-flash-lite', effort: 'high' },
      { provider: 'openai', model: 'gpt-5.4-mini', effort: 'high' },
      { provider: 'anthropic', model: 'claude-sonnet-5-6', effort: 'high' },
      { provider: 'xai', model: 'grok-4.3', effort: 'medium' },
      { provider: 'openrouter', model: 'google/gemini-3.5-flash-lite', effort: 'medium' },
    ],
  };
  const slotCount = Math.max(1, Math.min(5, Number(!resetFromSettings && countSel.dataset.userEdited === '1' ? countSel.value : mc.slotCount) || 2));
  countSel.value = String(slotCount);
  const prevArb = Math.max(0, Math.min(slotCount - 1, Number(!resetFromSettings && arbSel.dataset.userEdited === '1' ? arbSel.value : mc.arbiterSlotIndex) || 0));

  const providersList = state.providers.length
    ? state.providers
    : [
        { id: 'gemini', name: 'Google Gemini', defaultModel: 'gemini-3.5-flash-lite' },
        { id: 'openai', name: 'OpenAI', defaultModel: 'gpt-5.4-mini' },
        { id: 'anthropic', name: 'Anthropic Claude', defaultModel: 'claude-sonnet-5-6' },
        { id: 'xai', name: 'xAI Grok', defaultModel: 'grok-4.3' },
        { id: 'openrouter', name: 'OpenRouter', defaultModel: 'google/gemini-3.5-flash-lite' },
        { id: 'ollama', name: 'Ollama Local', defaultModel: 'llama3.2' },
      ];
  const defaultModelForProvider = (pid) => {
    if ($('ai-provider-select')?.value === pid) {
      const unsaved = $('ai-model-select')?.value;
      if (unsaved) return unsaved;
    }
    const saved = state.hubSettings?.aiModels?.[pid] || state.hubSettings?.keyStatus?.[pid]?.model;
    if (saved) return saved;
    return providersList.find((p) => p.id === pid)?.defaultModel || '';
  };

  // Preserve unsaved edits across all 5 slots even when shrinking from 5 -> 2 -> 5,
  // unless resetFromSettings is explicitly requested (e.g. immediately after saveAiSettings normalizes retired IDs).
  if (resetFromSettings || !Array.isArray(state._draftCouncilSlots) || state._draftCouncilSlots.length !== 5) {
    state._draftCouncilSlots = Array.from({ length: 5 }, (_, i) => ({
      ...(mc.slots?.[i] || { provider: 'gemini', model: '', effort: 'high' }),
    }));
  }
  const currentDomSlots = [];
  for (let i = 0; i < 5; i += 1) {
    const pEl = resetFromSettings ? null : $(`ai-council-slot-${i}-provider`);
    const mEl = resetFromSettings ? null : $(`ai-council-slot-${i}-model`);
    const mCustomEl = resetFromSettings ? null : $(`ai-council-slot-${i}-model-custom`);
    const eEl = resetFromSettings ? null : $(`ai-council-slot-${i}-effort`);
    const draft = state._draftCouncilSlots[i] || mc.slots?.[i] || { provider: 'gemini', model: '', effort: 'high' };
    const selectedModel = mEl
      ? (mEl.value === '__custom__' ? (mCustomEl?.value.trim() || draft.model) : mEl.value.trim())
      : draft.model;
    const slotObj = {
      provider: pEl ? pEl.value : draft.provider,
      model: selectedModel,
      effort: eEl ? eEl.value : draft.effort,
    };
    if (slotObj.provider === 'ollama') {
      // A discovery response is not a selection. Preserve both saved IDs
      // and edits while an incomplete list is on screen.
      const empty = state.providerModelsCache.ollama?.length === 0;
      const saved = mc.slots?.[i];
      const sameServer = localServerKey(ollamaUrl()) === localServerKey(state.hubSettings?.ollamaBaseUrl);
      if (editedLocalSeats.has(i)) slotObj.model = draft.model;
      else if (empty) slotObj.model = '';
      else if (sameServer && saved?.provider === 'ollama') slotObj.model = saved.model;
    }
    state._draftCouncilSlots[i] = slotObj;
    currentDomSlots.push(slotObj);
  }

  editor.innerHTML = '';
  arbSel.innerHTML = '';
  for (let i = 0; i < slotCount; i += 1) {
    const slot = currentDomSlots[i];
    const row = document.createElement('div');
    row.style.cssText = 'display:grid;grid-template-columns:52px 110px 1fr 82px;gap:5px;align-items:center;';
    const provOpts = providersList.map((p) => `<option value="${escapeHtml(p.id)}"${p.id === slot.provider ? ' selected' : ''}>${escapeHtml(p.badge || p.name)}</option>`).join('');
    const modelList = getSelectableModelsForProvider(slot.provider, slot.model);
    const unavailable = slot.provider === 'ollama' && slot.model && !modelList.includes(slot.model);
    const modelOpts = [
      ...(unavailable ? ['<option selected disabled value="' + escapeHtml(slot.model) + '">' + escapeHtml(slot.model) + ' (unavailable)</option>'] : []),
      ...modelList.map((m) => `<option value="${escapeHtml(m)}"${m === slot.model ? ' selected' : ''}>${escapeHtml(m)}</option>`),
      `<option value="__custom__">Custom model ID…</option>`,
    ].join('');
    row.innerHTML = `
      <strong>Slot ${i + 1}</strong>
      <select id="ai-council-slot-${i}-provider">${provOpts}</select>
      <div style="display:flex;gap:4px;min-width:0;">
        <select id="ai-council-slot-${i}-model" style="flex:1;min-width:0;">${modelOpts}</select>
        <input id="ai-council-slot-${i}-model-custom" type="text" class="hidden" value="${escapeHtml(slot.model || '')}" placeholder="Custom Model ID" style="flex:1;min-width:0;" />
      </div>
      <select id="ai-council-slot-${i}-effort">
        <option value="">Default</option>
        <option value="low"${slot.effort === 'low' ? ' selected' : ''}>Low</option>
        <option value="medium"${slot.effort === 'medium' ? ' selected' : ''}>Medium</option>
        <option value="high"${slot.effort === 'high' ? ' selected' : ''}>High</option>
        <option value="xhigh"${slot.effort === 'xhigh' ? ' selected' : ''}>XHigh</option>
        <option value="max"${slot.effort === 'max' ? ' selected' : ''}>Max</option>
      </select>
    `;
    editor.appendChild(row);

    const aOpt = document.createElement('option');
    aOpt.value = String(i);
    aOpt.textContent = `Slot ${i + 1} (${slot.provider} · ${slot.model || 'default'})`;
    if (i === prevArb) aOpt.selected = true;
    arbSel.appendChild(aOpt);

    // Switching a slot's provider repopulates its model dropdown immediately with that provider's models!
    const pSel = $(`ai-council-slot-${i}-provider`);
    const mSel = $(`ai-council-slot-${i}-model`);
    const mCust = $(`ai-council-slot-${i}-model-custom`);
    const eSel = $(`ai-council-slot-${i}-effort`);
    const effectiveSlotModel = slot.model || (mSel && mSel.value !== '__custom__' ? mSel.value : '') || defaultModelForProvider(slot.provider);
    syncEffortLimit(eSel, effectiveSlotModel);
    if (eSel && state._draftCouncilSlots?.[i]) state._draftCouncilSlots[i].effort = eSel.value;
    const syncSlotModel = (val) => {
      syncEffortLimit(eSel, val || defaultModelForProvider(pSel.value));
      state._draftCouncilSlots[i] = { provider: pSel.value, model: val, effort: eSel ? eSel.value : '' };
      aOpt.textContent = `Slot ${i + 1} (${pSel.value} · ${val || 'default'})`;
    };
    if (pSel && mSel) {
      pSel.addEventListener('change', () => {
        const nextProv = pSel.value;
        if (nextProv === 'ollama') editedLocalSeats.add(i);
        else editedLocalSeats.delete(i);
        const preferred = defaultModelForProvider(nextProv);
        const nextModels = getSelectableModelsForProvider(nextProv, preferred);
        const nextModel = nextModels.includes(preferred) ? preferred : nextModels[0] || '';
        mSel.innerHTML = [
          ...nextModels.map((m) => `<option value="${escapeHtml(m)}"${m === nextModel ? ' selected' : ''}>${escapeHtml(m)}</option>`),
          `<option value="__custom__">Custom model ID…</option>`,
        ].join('');
        mSel.value = nextModel;
        if (mCust) { mCust.value = nextModel; mCust.classList.add('hidden'); }
        syncSlotModel(nextModel);
      });
      mSel.addEventListener('change', () => {
        if (pSel.value === 'ollama') editedLocalSeats.add(i);
        if (mSel.value === '__custom__') {
          if (mCust) { mCust.classList.remove('hidden'); mCust.focus(); }
          syncSlotModel(mCust?.value.trim() || '');
        } else {
          if (mCust) { mCust.classList.add('hidden'); mCust.value = mSel.value; }
          syncSlotModel(mSel.value.trim());
        }
      });
      mCust?.addEventListener('input', () => {
        if (pSel.value === 'ollama') editedLocalSeats.add(i);
        syncSlotModel(mCust.value.trim());
      });
      eSel?.addEventListener('change', () => {
        const curModel = mSel.value === '__custom__' ? (mCust?.value.trim() || '') : mSel.value.trim();
        syncSlotModel(curModel);
      });
    }
  }
  arbSel.value = String(prevArb);
}

function syncInlineBuildCouncilControls({ resetFromSettings = false } = {}) {
  const countSel = $('build-council-count-select');
  const arbSel = $('build-council-arbiter-select');
  const pickersWrap = $('build-council-slot-pickers');
  if (!countSel || !arbSel) return;
  const mc = state.hubSettings?.modelCouncil || { slotCount: 2, arbiterSlotIndex: 0, slots: [] };
  const slotCount = Math.max(1, Math.min(5, Number(!resetFromSettings && countSel.dataset.inlineEdited === '1' ? countSel.value : mc.slotCount) || 2));
  countSel.value = String(slotCount);
  const currentArb = Math.max(0, Math.min(slotCount - 1, Number(!resetFromSettings && arbSel.dataset.inlineEdited === '1' ? arbSel.value : mc.arbiterSlotIndex) || 0));

  if (resetFromSettings || !Array.isArray(state._inlineCouncilSlots) || state._inlineCouncilSlots.length !== 5) {
    state._inlineCouncilSlots = Array.from({ length: 5 }, (_, i) => ({
      ...(mc.slots?.[i] || { provider: 'gemini', model: 'gemini-3.5-flash-lite', effort: 'high' }),
    }));
  }

  arbSel.innerHTML = '';
  if (pickersWrap) pickersWrap.innerHTML = '';
  for (let i = 0; i < slotCount; i += 1) {
    const s = state._inlineCouncilSlots[i] || mc.slots?.[i] || { provider: 'gemini', model: '', effort: 'high' };
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = `Slot ${i + 1}: ${s.provider} · ${(s.model || 'default').slice(0, 22)}`;
    if (i === currentArb) opt.selected = true;
    arbSel.appendChild(opt);

    if (pickersWrap) {
      const choices = getInlineAvailableCouncilOptions(s);
      const curVal = `${s.provider}::${s.model}`;
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:5px;flex-wrap:wrap;';
      const unavailable = s.provider === 'ollama' && !localModelAvailable(s.model);
      const modelOptionsHtml = (unavailable ? '<option value="" selected disabled>Local model unavailable</option>' : '') + choices.map((c) => `<option value="${escapeHtml(c.value)}"${c.value === curVal ? ' selected' : ''}>${escapeHtml(c.label)}</option>`).join('');
      row.innerHTML = `
        <span class="small muted" style="min-width:44px;">Slot ${i + 1}:</span>
        <select id="build-council-slot-${i}-model" style="width:auto;max-width:240px;padding:2px 6px;font-size:11px;">${modelOptionsHtml}</select>
        <select id="build-council-slot-${i}-effort" style="width:auto;padding:2px 6px;font-size:11px;">
          <option value="">Default</option>
          <option value="low"${s.effort === 'low' ? ' selected' : ''}>Low</option>
          <option value="medium"${s.effort === 'medium' ? ' selected' : ''}>Medium</option>
          <option value="high"${s.effort === 'high' ? ' selected' : ''}>High</option>
          <option value="xhigh"${s.effort === 'xhigh' ? ' selected' : ''}>XHigh</option>
          <option value="max"${s.effort === 'max' ? ' selected' : ''}>Max</option>
        </select>
      `;
      pickersWrap.appendChild(row);
      const mEl = $(`build-council-slot-${i}-model`);
      const eEl = $(`build-council-slot-${i}-effort`);
      const inlineDefaultModel = (pid) => state.hubSettings?.aiModels?.[pid] || state.hubSettings?.keyStatus?.[pid]?.model
        || state.providers.find((p) => p.id === pid)?.defaultModel || '';
      syncEffortLimit(eEl, s.model || inlineDefaultModel(s.provider));
      mEl?.addEventListener('change', () => {
        const [prov, ...rest] = String(mEl.value || '').split('::');
        const mod = rest.join('::');
        syncEffortLimit(eEl, mod || s.model || inlineDefaultModel(prov || s.provider));
        state._inlineCouncilSlots[i] = { provider: prov || s.provider, model: mod || s.model, effort: eEl?.value || '' };
        opt.textContent = `Slot ${i + 1}: ${state._inlineCouncilSlots[i].provider} · ${(state._inlineCouncilSlots[i].model || 'default').slice(0, 22)}`;
        if (i === Number(arbSel.value)) arbSel.dataset.inlineEdited = '1';
      });
      eEl?.addEventListener('change', () => {
        state._inlineCouncilSlots[i] = { ...(state._inlineCouncilSlots[i] || s), effort: eEl.value };
        if (i === Number(arbSel.value)) arbSel.dataset.inlineEdited = '1';
      });
    }
  }
  arbSel.value = String(currentArb);
}

window.POE2_GET_ACTIVE_COUNCIL_SLOTS = () => {
  const mc = state.hubSettings?.modelCouncil || { slots: [] };
  const base = Array.isArray(state._inlineCouncilSlots) && state._inlineCouncilSlots.length === 5
    ? state._inlineCouncilSlots
    : (mc.slots || []);
  return Array.from({ length: 5 }, (_, i) => {
    const slot = base[i] || mc.slots?.[i] || { provider: 'gemini', model: 'gemini-3.5-flash-lite', effort: 'high' };
    const mEl = $(`build-council-slot-${i}-model`);
    const eEl = $(`build-council-slot-${i}-effort`);
    if (mEl && mEl.value && mEl.value.includes('::')) {
      const [prov, ...rest] = mEl.value.split('::');
      return { provider: prov, model: rest.join('::'), effort: eEl ? eEl.value : slot.effort };
    }
    return { ...slot };
  });
};

function collectModelCouncilFromEditor() {
  const prev = state.hubSettings?.modelCouncil || { slotCount: 2, arbiterSlotIndex: 0, slots: [] };
  const slotCount = Math.max(1, Math.min(5, Number($('ai-council-slot-count')?.value || prev.slotCount || 2)));
  const arbiterSlotIndex = Math.max(0, Math.min(slotCount - 1, Number($('ai-council-arbiter-slot')?.value ?? prev.arbiterSlotIndex ?? 0)));
  const slots = [];
  for (let i = 0; i < 5; i += 1) {
    const base = state._draftCouncilSlots?.[i] || prev.slots?.[i] || { provider: 'gemini', model: '', effort: 'high' };
    const mEl = $(`ai-council-slot-${i}-model`);
    const mCust = $(`ai-council-slot-${i}-model-custom`);
    const modelVal = mEl
      ? (mEl.value === '__custom__' ? (mCust?.value.trim() || base.model) : mEl.value.trim())
      : base.model;
    const saved = prev.slots?.[i];
    let model = modelVal;
    if (base.provider === 'ollama') {
      model = !editedLocalSeats.has(i) && saved?.provider === 'ollama' ? saved.model : base.model || modelVal;
    }
    slots.push({
      provider: $(`ai-council-slot-${i}-provider`)?.value || base.provider,
      model,
      effort: $(`ai-council-slot-${i}-effort`) ? $(`ai-council-slot-${i}-effort`).value : base.effort,
    });
  }
  return { enabled: true, slotCount, arbiterSlotIndex, slots };
}

async function saveAiSettings() {
  const isLatestSave = takeTicket('ai-direct-save');
  const address = ollamaUrl();
  const chosenProvider = $('ai-provider-select').value;
  const isCouncilEdited = isEdited('ai-council-settings-details');
  const savedCouncil = state.hubSettings?.modelCouncil;
  const council = isCouncilEdited ? collectModelCouncilFromEditor() : savedCouncil;
  const activeSeats = council?.slots?.slice(0, council.slotCount) || [];
  const selectedSeats = [...editedLocalSeats].filter(i => activeSeats[i]?.provider === 'ollama');
  if (isCouncilEdited) {
    for (const i of editedLocalSeats) {
      if (i >= council.slotCount && savedCouncil?.slots?.[i]) council.slots[i] = savedCouncil.slots[i];
    }
  }
  const server = localServerKey(address);
  const savedServer = localServerKey(state.hubSettings?.ollamaBaseUrl);
  const pending = localDiscovery?.pending && localDiscovery.server === server;
  // An empty test server must not prevent unrelated cloud changes.
  const isEditedAddress = isEdited('ai-ollama-url');
  const usableAddress = isEditedAddress && !pending && state.modelServer === server && state.providerModelsCache.ollama?.length > 0;
  const preferencesOnly = (isCouncilEdited || isEdited('ai-default-effort') || isEdited('ai-goal-triage-mode')
      || isEdited('ai-gemini-search') || AI_FEATURES.some(key => isEdited('ai-ov-' + key + '-effort')))
    && selectedSeats.every(i => savedCouncil?.slots?.[i]?.provider === 'ollama' && activeSeats[i].model)
    && !isEditedAddress
    && !['ai-provider-select', ...AI_PLATFORM_FIELDS].some(isEdited);
  const localSetup = !preferencesOnly && (chosenProvider === 'ollama' || selectedSeats.length > 0 || usableAddress);
  const serverEdited = localSetup && isEditedAddress;
  let catalog = localSetup ? state.providerModelsCache.ollama : null;
  const pickedDefault = isEdited('ai-model-select');
  const previousDefault = state.hubSettings?.keyStatus?.ollama?.model || state.hubSettings?.aiModel;
  const localDefaultWasActive = state.hubSettings?.aiProvider === 'ollama';
  // Editing only the spelling of the address is a no-op for model choices.
  if (serverEdited && server === savedServer && !isEdited('ai-model-select') && !isEdited('ai-council-settings-details')
      && !AI_FEATURES.some(key => isEdited('ai-ov-' + key + '-model'))) catalog = null;
  const isPlatformEdited = (serverEdited && chosenProvider === 'ollama') || ['ai-provider-select', ...AI_PLATFORM_FIELDS].some(isEdited);
  const aiFeatureOverrides = {};
  for (const fk of AI_FEATURES) {
    const override = {};
    if (isEdited(`ai-ov-${fk}-model`)) {
      override.model = $(`ai-ov-${fk}-model`).value.trim();
      if (override.model) override.provider = chosenProvider;
    }
    if (isEdited(`ai-ov-${fk}-effort`)) override.effort = $(`ai-ov-${fk}-effort`).value;
    if (Object.keys(override).length) aiFeatureOverrides[fk] = override;
  }

  const selectedFeatures = AI_FEATURES.filter(key => aiFeatureOverrides[key]?.provider === 'ollama');
  const endSentEdits = noteSentEdits('ai-direct-panel');
  // Only what the player changed: the rest of the form can show something older than what is saved.
  const patch = {
    ...(isPlatformEdited ? { aiProvider: chosenProvider } : {}),
    ...(isPlatformEdited && (!serverEdited || $('ai-model-select').value) ? { aiModel: selectedAiModel() } : {}),
    apiKey: $('ai-api-key-input').value.trim() || '__KEEP__',
    aiFeatureOverrides,
    ...(localSetup ? { ollamaSelections: { features: selectedFeatures, seats: selectedSeats } } : {}),
    ...(serverEdited ? { ollamaBaseUrl: address } : {}),
    ...(isEdited('ai-gemini-search') ? { geminiSearchGrounding: $('ai-gemini-search').checked } : {}),
    ...(isEdited('ai-default-effort') ? { aiDefaultEffort: $('ai-default-effort').value } : {}),
    ...(isEdited('ai-goal-triage-mode') ? { goalTriageMode: $('ai-goal-triage-mode').value } : {}),
    ...(isCouncilEdited ? { modelCouncil: council } : {}),
  };
  if (localSetup && (catalog || selectedSeats.length || pending || (serverEdited && server !== savedServer))) {
    const wanted = [
      chosenProvider === 'ollama' ? selectedAiModel() : state.hubSettings?.keyStatus?.ollama?.model,
      ...AI_FEATURES.map(key => {
        const override = state.hubSettings?.aiFeatureOverrides?.[key];
        return chosenProvider === 'ollama' ? $('ai-ov-' + key + '-model').value
          : (override?.provider || state.hubSettings?.aiProvider) === 'ollama' ? override?.model : '';
      }),
      ...activeSeats.filter(slot => slot.provider === 'ollama').map(slot => slot.model),
    ];
    const known = new Set(catalog?.map(m => ollamaModelKey(m.id)));
    const needsDiscovery = !catalog || (catalog.length && wanted.some(model => model && !known.has(ollamaModelKey(model))));
    if (pending || needsDiscovery) {
      // A later Fetch Models supersedes this discovery, even at the same address.
      if (chosenProvider === 'ollama') {
        state._modelFetchSeq = (state._modelFetchSeq || 0) + 1;
        $('ai-fetch-models-btn').disabled = false;
      }
      let request = pending && catalog ? localDiscovery.request : discoverModels('ollama', address, '__KEEP__');
      while (true) {
        const result = await request.catch(() => null);
        if (!isLatestSave()) return;
        if (localDiscovery.server !== server || localDiscovery.request === request) {
          catalog = Array.isArray(result?.models) ? result.models : null;
          break;
        }
        request = localDiscovery.request;
      }
      if (server === localServerKey(ollamaUrl())) {
        if (catalog) state.providerModelsCache.ollama = catalog;
        else delete state.providerModelsCache.ollama;
        if ($('ai-provider-select').value === 'ollama') {
          $('ai-models-status').textContent = !catalog ? 'Local server offline.' : !catalog.length ? noLocalChat
            : '✓ Loaded ' + catalog.length + ' available models';
        }
      }
    }
    if (catalog?.length === 0) {
      renderModelDropdown();
      renderPublicCouncilSettingsEditor();
      syncInlineBuildCouncilControls();
      throw new Error(noLocalChat);
    }
    if (catalog) Object.assign(patch, { ollamaModels: catalog, ollamaModelsUrl: address });
  }
  await saveHubSettings(patch);
  if (!isLatestSave()) return;
  if (catalog || (serverEdited && server !== savedServer)) savedLocalModels = { server, models: catalog || null };
  savedKeyRevision++;
  endSentEdits();
  if (!isEdited('ai-council-settings-details')) editedLocalSeats.clear();
  if (!localSetup && server !== savedServer && state.modelServer === server) delete state.providerModelsCache.ollama;
  if (isCouncilEdited || (serverEdited && server !== savedServer)) {
    $('build-council-count-select').dataset.inlineEdited = '0';
    $('build-council-arbiter-select').dataset.inlineEdited = '0';
    syncInlineBuildCouncilControls({ resetFromSettings: true });
  } else if (catalog) {
    // Keep temporary Coach choices, but follow corrections to unedited seats.
    for (const [i, slot] of (state._inlineCouncilSlots || []).entries()) {
      const before = savedCouncil?.slots?.[i];
      const after = state.hubSettings?.modelCouncil?.slots?.[i];
      if (slot.provider === 'ollama' && before?.provider === 'ollama' && after
          && ollamaModelKey(slot.model) === ollamaModelKey(before.model)) slot.model = after.model;
    }
  }
  fillAiSetup({ reloadModels: false });
  const { aiProvider = '', aiModel = '' } = state.hubSettings || {};
  const skippedAddress = !serverEdited && server !== savedServer && isEditedAddress;
  const changedDefault = localDefaultWasActive && aiProvider === 'ollama' && !pickedDefault && catalog?.length && server === savedServer && previousDefault
    && !catalog.some(m => ollamaModelKey(m.id) === ollamaModelKey(previousDefault));
  $('ai-setup-status').textContent = '✓ Saved! Active AI: ' + aiProvider + ' (' + aiModel + ')'
    + (skippedAddress ? '. The local server address was left unchanged because no chat models were confirmed.' : '')
    + (changedDefault ? '. ' + previousDefault + ' is no longer installed. The default is now ' + aiModel + '.' : '');
  $('ai-setup-status').classList.remove('hidden');
  showToast('AI Settings Saved', `${aiProvider} · ${aiModel}`);
}

// Receipts for agent replies that are safely stored in the app: question ID -> version of the reply.
const ASK_DELIVERED_VERSIONS_KEY = 'poe2_public_delivered_ask_v2';
const ASK_DELIVERED_MAX_RECEIPTS = 5000;

function loadDurableDeliveredAskVersions() {
  const receipts = new Map();
  try {
    const parsed = JSON.parse(localStorage.getItem(ASK_DELIVERED_VERSIONS_KEY) || '{}');
    for (const pair of Array.isArray(parsed?.entries) ? parsed.entries : []) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
        receipts.set(pair[0], pair[1]);
      }
    }
  } catch { /* without receipts every reply is checked against what is already stored */ }
  return receipts;
}

function saveDurableDeliveredAskVersions(receipts) {
  try {
    const entries = Array.from(receipts.entries()).slice(-ASK_DELIVERED_MAX_RECEIPTS);
    localStorage.setItem(ASK_DELIVERED_VERSIONS_KEY, JSON.stringify({ entries }));
  } catch { /* ignore */ }
}

function makeAskAnswerVersionKey(rec) {
  return `${Number(rec?.answerRevision || 0)}|${String(rec?.answeredAt || '')}|${String(rec?.answer || '').length}|${String(rec?.answer || '').slice(0, 64)}`;
}

function isNewerAnswerVersion(versionKey, knownKey) {
  if (!knownKey) return true;
  const [revision, answeredAt] = versionKey.split('|');
  const [knownRevision, knownAnsweredAt] = knownKey.split('|');
  if (Number(revision) > 0 && Number(knownRevision) > 0) return Number(revision) > Number(knownRevision);
  return (Date.parse(answeredAt) || 0) > (Date.parse(knownAnsweredAt) || 0);
}

// Puts an agent's reply in the Ask AI chat. Returns whether the saved chat has it.
function showAgentAnswerInAsk(rec, { questionId, versionKey, isReplay }) {
  const store = loadAskChatStore();
  const { archived } = store;
  const badge = `🤖 ${rec.agentName || 'Local AI Agent'}`;
  const answeredMs = Date.parse(rec.answeredAt || '') || 0;
  const messages = [...store.active, ...archived];
  if (messages.some((m) => m?.role === 'assistant' && m.sourceQuestionId === questionId && m.answerVersionKey === versionKey)) return !unsavedAskChat;
  // Up to v1.3.26 agent replies were saved without their question ID. One that was shown then gets its ID now,
  // so that it stands for this question only.
  const shownBefore = isReplay && messages.find((m) => m?.role === 'assistant' && !m.sourceQuestionId
    && m.badge === badge && m.meta === (rec.zone || questionId) && m.text === rec.answer && Date.parse(m.ts) >= answeredMs);
  if (shownBefore) {
    Object.assign(shownBefore, { sourceQuestionId: questionId, answerVersionKey: versionKey });
    return saveAskChatStore(store);
  }

  // A full archive keeps only newer messages than this one. It counts as delivered, or every start would offer it.
  const oldestKeptMs = archived.length >= ASK_ARCHIVE_MAX_ARCHIVED ? Date.parse(archived.at(-1).ts || '') || 0 : 0;
  if (isReplay && answeredMs && answeredMs < oldestKeptMs) return true;
  const askWasNearBottom = window.POE2_SCROLL_CHAT_NEAR_BOTTOM?.($('ask-chat-thread')) ?? true;
  if (!isReplay || !state.lastAskQA || answeredMs >= Number(state.lastAskQA.tsMs || 0)) {
    state.lastAskQA = {
      title: rec.title,
      body: rec.answer,
      zone: rec.zone || '',
      characterName: rec.characterName || '',
      tsMs: answeredMs || Date.now(),
      sourceQuestionId: questionId || undefined,
      ...(Number.isInteger(Number(rec.answerRevision)) && Number(rec.answerRevision) > 0
        ? { answerRevision: Number(rec.answerRevision) }
        : {}),
    };
    $('ask-last-title').textContent = `${badge} — ${rec.title}`;
    $('ask-last-body').innerHTML = renderCleanMarkdown(rec.answer);
    $('ask-last-answer-box').classList.remove('hidden');
    $('ask-save-kb-btn').disabled = rec.kbSaved === true;
    $('ask-save-kb-btn').textContent = rec.kbSaved === true ? '✓ Auto-Saved to Knowledge Base' : '★ Save to Knowledge Base';
  }
  const isSaved = appendAskChatMessage({
    role: 'assistant',
    badge,
    meta: rec.zone || questionId,
    text: rec.answer,
    ts: answeredMs ? rec.answeredAt : new Date().toISOString(),
    sourceQuestionId: questionId || undefined,
    answerVersionKey: versionKey,
  }, { force: askWasNearBottom });
  if (!isReplay) {
    notifyAiResponseReady({
      badge: `${badge} Replied`,
      meta: rec.zone ? `Zone: ${rec.zone}` : `Answered ${questionId}`,
      preview: rec.tldr || rec.answer,
      targetTab: 'ask',
    });
    speakAnswer(rec.tldr, rec.answer);
  }
  return isSaved;
}

// Replies to Build Coach questions, by question ID, as they are shown in the Ask AI chat.
const coachAgentAnswers = new Map();

// A Build Coach question that was asked in the Ask AI chat waits there for its answer, too.
function showCoachAnswerInAsk(rec, { questionId, versionKey, fallback = false, isReplay = false }) {
  const check=window.POE2_BUILD_COACH_BRIDGE?.verificationEvidence?.(rec);
  const answer = { meta: `🤖 ${rec.agentName || 'Local AI Agent'}`, text: rec.answer, answerVersionKey: versionKey,
    modelLabel:rec.agentName || 'Local AI Agent',verificationPreview:check?.verificationPreview,
    verificationWarnings:check?.verificationWarnings || [], coachReply:true, pendingLocalAgent:false,
    ...(check?.coachBugBundle ? {coachBugBundle:check.coachBugBundle} : {}) };
  if (questionId) coachAgentAnswers.set(questionId, answer);
  const saved = questionId ? updateAskChatMessage(m=>m.role==='assistant' && m.sourceQuestionId===questionId,answer) : null;
  if (!fallback) return saved;
  const stored = saved ?? appendAskChatMessage({
    role:'assistant', badge:'⚔️ Build Coach', sourceQuestionId:questionId || undefined, ...answer,
  }, { force:!isReplay });
  if (!isReplay) notifyAiResponseReady({
    badge:'⚔️ Build Coach Replied', meta:answer.modelLabel, targetTab:'ask',
    preview:answer.verificationWarnings.length ? answer.verificationPreview || 'Check Build Coach before making these changes.' : rec.tldr || rec.answer,
  });
  return stored;
}

// Every reply from the player's own agents goes through here, whether it arrives live or is picked up later. Quick
// Help and Shopper replies go to the character they were asked for, coach replies to that character's coach chat,
// the rest to Ask AI. The receipt comes last, so a reply that could not be stored is offered again.
async function deliverAgentAnswer(rec, { isReplay = false } = {}) {
  if (!rec?.answer) return;
  const receipts = state.deliveredAskQuestionVersions;
  const questionId = String(rec.questionId || '').trim();
  const versionKey = makeAskAnswerVersionKey(rec);
  if (!isNewerAnswerVersion(versionKey, receipts.get(questionId))) return;

  const bridge = window.POE2_BUILD_COACH_BRIDGE;
  const hasOwner = Boolean(String(rec.characterName || '').trim());
  const isFeatureReply = rec.feature === 'upgradeShopper' || rec.feature === 'goalTriage';
  const isCoachReply = !isFeatureReply
    && (rec.feature === 'buildCoach' || String(rec.zone || '').trim().toLowerCase() === 'build coach');
  let isStored = false;
  if (isCoachReply) {
    // A characterless comparison lives solely in Ask. Replace the pending
    // Coach entry by ID before attempting any saved character chat lookup.
    const ask=questionId && !hasOwner && loadAskChatStore();
    const inAsk=ask && [...ask.active,...ask.archived]
      .some(m=>m?.role==='assistant' && m.sourceQuestionId===questionId && m.savedPairQuestion);
    const inCoach = inAsk ? null : await bridge?.receiveLocalAgentAnswer(rec,{isReplay});
    const inThread = showCoachAnswerInAsk(rec,{questionId,versionKey,isReplay,fallback:inCoach==null});
    isStored = inCoach ?? inThread;
  } else if (isFeatureReply && hasOwner) isStored = await bridge?.receiveFeatureAgentAnswer(rec, { isReplay });
  else isStored = showAgentAnswerInAsk(rec, { questionId, versionKey, isReplay });

  if (!isStored) {
    if (!isReplay) {
      showToast('Agent Reply Not Saved', 'Your agent replied, but the app could not save the reply. It is still in your Agent Answers folder, and the app will try again the next time it starts.');
    }
    return;
  }
  // A newer version can have been stored while this one was being saved.
  if (questionId && isNewerAnswerVersion(versionKey, receipts.get(questionId))) {
    receipts.set(questionId, versionKey);
    if (!isReplay) saveDurableDeliveredAskVersions(receipts);
  }
}

// Picks up the replies that arrived while the app was closed or disconnected, oldest first.
let agentAnswerReplay = Promise.resolve();

function replayAgentAnswers() {
  agentAnswerReplay = agentAnswerReplay.then(async () => {
    try {
      const { questions } = await localFetch('/api/agent/questions');
      const answeredAtMs = (q) => Date.parse(q.answer.answeredAt || q.answeredAt || q.createdAt || '') || 0;
      const answered = (questions || []).filter((q) => q?.status === 'answered' && q.answer)
        .sort((a, b) => answeredAtMs(a) - answeredAtMs(b));
      for (const q of answered) {
        await deliverAgentAnswer({
          ...q.answer,
          questionId: q.answer.questionId || q.id,
          feature: q.feature || q.answer.feature || '',
          zone: q.zone || q.answer.zone || '',
          title: q.answer.title || q.question || q.id,
          answeredAt: q.answer.answeredAt || q.answeredAt || q.createdAt || '',
          characterName: q.characterName || q.answer.characterName || '',
        }, { isReplay: true });
      }
    } catch { /* the next connection tries again */ }
    saveDurableDeliveredAskVersions(state.deliveredAskQuestionVersions);
  });
}

function connectLocalEventStream() {
  if (state.eventSource) {
    try { state.eventSource.close(); } catch { /* ignore */ }
  }
  const tokenParam = state.localApiToken ? `?token=${encodeURIComponent(state.localApiToken)}` : '';
  const es = new EventSource(`${state.apiBase}/api/events${tokenParam}`);
  state.eventSource = es;
  if (!state.deliveredAskQuestionVersions) state.deliveredAskQuestionVersions = loadDurableDeliveredAskVersions();
  es.addEventListener('open', replayAgentAnswers);
  replayAgentAnswers();
  es.addEventListener('agent:answer', async (ev) => {
    await deliverAgentAnswer(JSON.parse(ev.data));
    loadKbList();
  });
}

// ==========================================
// PRICE CHECK + WAYSTONE DANGER
// ==========================================
function getActiveDangerFilter() {
  const filters = state.clientConfig?.dangerFilters || [];
  const activeId = state.clientConfig?.activeDangerFilterId;
  return filters.find((f) => f.id === activeId) || filters[0] || { id: 'default', name: 'Default Safe Waystones', rules: [] };
}

function safeOfficialPriceTradeUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 12000) return null;
  try {
    const url = new URL(raw);
    const pathOk = (url.origin === 'https://www.pathofexile.com' && /^\/trade2\/search\/poe2\/[^/]+\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) ||
      (url.origin === 'https://pathofexile2.com' && /^\/trade\/search\/poe2\/[^/]+\/[A-Za-z0-9_-]+\/?$/.test(url.pathname));
    return pathOk && !url.username && !url.password && !url.search && !url.hash ? url.href : null;
  } catch { return null; }
}

async function openTradePage(url) {
  const res = await (api.openTradeUrl ? api.openTradeUrl(url) : api.openExternal?.(url));
  if (res?.ok === false && !res.superseded) showToast('Trade Did Not Open', res.error);
}

function openOfficialPriceTradeUrl(raw) {
  const url = safeOfficialPriceTradeUrl(raw);
  if (url) return openTradePage(url);
}

function setPriceManualOpen() {
  const details = $('price-manual-details');
  if (details) details.open = true;
}

function clearAutoPriceCard() {
  state.priceAutoTradeUrl = null;
  state.priceAutoResult = null;
  if ($('price-auto-comps')?.contains?.(pricePreview.row) || $('price-auto-wider-wrap')?.contains?.(pricePreview.row)) closePriceItemPreview();
  const card = $('price-auto-card');
  if (card) card.className = 'price-auto-card hidden';
  for (const id of ['price-auto-bands', 'price-auto-mode', 'price-auto-chassis', 'price-auto-unique-ceiling', 'price-auto-drivers', 'price-auto-open-btn', 'price-auto-comps-wrap', 'price-auto-wider-btn', 'price-auto-anoint-btn', 'price-auto-anoint-note', 'price-auto-wider-wrap', 'price-auto-salelog-bar']) {
    $(id)?.classList.add('hidden');
  }
  for (const id of ['price-auto-disclosure', 'price-auto-chassis', 'price-auto-unique-ceiling', 'price-auto-drivers', 'price-auto-comps', 'price-auto-status', 'price-auto-confidence', 'price-auto-mode', 'price-auto-anoint-note', 'price-auto-wider-wrap', 'price-auto-salelog-bar']) {
    const node = $(id);
    if (node) node.textContent = '';
  }
}

function showAutoPriceStatus(level, text, label) {
  setPriceManualOpen();
  const card = $('price-auto-card');
  const confidence = $('price-auto-confidence');
  if (card) card.className = `price-auto-card ${level || ''}`.trim();
  if (confidence) {
    confidence.className = `price-auto-confidence ${level || ''}`.trim();
    confidence.textContent = label || ({ green: 'Good match', amber: 'Rough price', red: 'Few comparables' })[level] || 'Checking';
  }
  if ($('price-auto-status')) $('price-auto-status').textContent = text;
}

function formatAutoPriceValue(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value.toLocaleString(undefined, { maximumFractionDigits: value < 1 ? 4 : 2 }) : '—';
}

function autoPriceCooldownText(rateLimit = {}) {
  const remaining = Math.max(0, Number(rateLimit?.retryAfterMs) || 0, (Number(rateLimit?.cooldownUntil) || 0) - Date.now());
  return remaining > 0 ? `Trade cooldown: about ${Math.ceil(remaining / 1000)}s. Please wait before searching again.` : '';
}

function appendPriceAutoText(parent, tag, text, className = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = String(text ?? '');
  parent.appendChild(node);
  return node;
}


const PRICE_PREVIEW_MODS = [
  ['enchantMods','enchant'], ['implicitMods','implicit'], ['runeMods','rune'], ['bondedMods','bonded'],
  ['fracturedMods','fractured'], ['explicitMods','explicit'], ['desecratedMods','desecrated'],
  ['craftedMods','crafted'], ['sanctifiedMods','sanctified'],
];
const pricePreview = { show: null, hide: null, row: null, pinned: false, restoringFocus: false, index: 0 };
const pricePreviewRows = value => Array.isArray(value) ? value.slice(0,40) : [];
const priceLineText = line => typeof line === 'string' ? line : typeof line?.text === 'string' ? line.text : '';
const finitePrice = value => typeof value === 'number' && Number.isFinite(value);
const priceRarity = item => ['rare','unique','magic','normal'].includes(item.rarity) ? item.rarity : 'normal';

function listingPriceText(row) {
  return row.priceDisplay || (finitePrice(row.amount) ? row.amount + ' ' + (row.currency || '') : 'Unpriced');
}

function listingGoldFee(row) {
  if (!row.isInstantBuyout) return '';
  const value = row.goldFee ?? row.fee;
  return finitePrice(value) && value > 0 ? value.toLocaleString() + ' Gold fee' : '';
}

function closePriceItemPreview(restoreFocus = false) {
  clearTimeout(pricePreview.show);
  clearTimeout(pricePreview.hide);
  const old = pricePreview.row;
  const card = $('price-item-preview');
  const focusWasInCard = card?.contains?.(document.activeElement);
  old?.classList.remove('preview-active');
  old?.querySelector?.('.preview-pin-btn')?.setAttribute('aria-pressed', 'false');
  if (card) { card.className = 'poe-item-preview hidden'; card.textContent = ''; }
  pricePreview.row = null;
  pricePreview.pinned = false;
  if (restoreFocus && focusWasInCard && old?.isConnected) {
    pricePreview.restoringFocus = true;
    try { old.focus({ preventScroll: true }); } finally { pricePreview.restoringFocus = false; }
  }
}

function closePriceItemPreviewIfPinned() {
  const card = $('price-item-preview');
  if (!pricePreview.pinned || !card || card.classList.contains('hidden')) return false;
  closePriceItemPreview(true);
  return true;
}

function positionPriceItemPreview() {
  const card = $('price-item-preview');
  const row = pricePreview.row;
  if (!row || !card || card.classList.contains('hidden')) return;
  const edge = 8;
  const viewport = {left:0,top:0,right:window.innerWidth,bottom:window.innerHeight};
  const box = $('tab-price')?.getBoundingClientRect?.() || viewport;
  const left = Math.max(viewport.left, box.left) + edge;
  const top = Math.max(viewport.top, box.top) + edge;
  const right = Math.min(viewport.right, box.right) - edge;
  const bottom = Math.min(viewport.bottom, box.bottom) - edge;
  if (right <= left || bottom <= top) return;
  card.style.maxWidth = (right-left) + 'px';
  card.style.maxHeight = Math.min(bottom-top, window.innerHeight * .75) + 'px';
  const anchor = row.getBoundingClientRect();
  const rect = card.getBoundingClientRect();
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const x = anchor.right + edge + rect.width <= right ? anchor.right + edge :
    anchor.left - edge - rect.width >= left ? anchor.left - edge - rect.width : anchor.left;
  const y = anchor.bottom + edge + rect.height <= bottom ? anchor.bottom + edge :
    anchor.top - edge - rect.height >= top ? anchor.top - edge - rect.height : anchor.top;
  card.style.left = clamp(x,left,right-rect.width) + 'px';
  card.style.top = clamp(y,top,bottom-rect.height) + 'px';
}

function pricePreviewItemText(item) {
  const rarity = priceRarity(item);
  const sections = [];
  if (item.itemClass) sections.push(['Item Class: ' + item.itemClass]);
  const heading = ['Rarity: ' + rarity[0].toUpperCase() + rarity.slice(1),
    ...new Set([item.name,item.baseType || item.typeLine].filter(Boolean))];
  if (sections.length) sections[0].push(...heading);
  else sections.push(heading);
  sections.push(pricePreviewRows(item.properties).map(priceLineText));
  sections.push(pricePreviewRows(item.requirements).map(priceLineText));
  if (item.sockets?.total > 0) sections.push(['Sockets: ' + Array.from({length: Math.min(12,item.sockets.total)},()=> 'S').join(' ')]);
  if (finitePrice(item.ilvl)) sections.push(['Item Level: ' + item.ilvl]);
  for (const [field] of PRICE_PREVIEW_MODS) sections.push(pricePreviewRows(item[field]).map(priceLineText));
  sections.push([item.identified === false && 'Unidentified', item.twiceCorrupted ? 'Twice Corrupted' : item.corrupted && 'Corrupted',
    item.mirrored && 'Mirrored', item.sanctified && 'Sanctified', item.cultivated && 'Cultivated']);
  return sections.map(lines=>lines.filter(Boolean).join('\n')).filter(Boolean).join('\n--------\n');
}


function renderPricePreview(row, listing, rawUrl, pinned, focusCard = false) {
  const card = $('price-item-preview');
  const item = listing?.previewItem;
  if (!card || !item || typeof item !== 'object') return;
  closePriceItemPreview();
  const url = safeOfficialPriceTradeUrl(rawUrl);
  pricePreview.row = row;
  pricePreview.pinned = pinned;
  card.classList.add('rarity-' + priceRarity(item));
  card.classList.toggle('pinned', pinned);
  card.classList.toggle('is-foil', item.isFoil === true);
  row.classList.toggle('preview-active', pinned);
  row.querySelector('.preview-pin-btn')?.setAttribute('aria-pressed', String(pinned));
  let close;
  if (pinned) {
    const tools = appendPriceAutoText(card,'div','','poe-preview-pinbar');
    appendPriceAutoText(tools,'small','Pinned \u00b7 Click row or press Esc to close','muted');
    const copy = appendPriceAutoText(tools,'button','Copy Item Text','btn btn-secondary btn-sm');
    copy.type = 'button';
    copy.onclick = async () => { if (await copyText(pricePreviewItemText(item))) showToast('Item Text Copied'); };
    if (url) {
      const open = appendPriceAutoText(tools,'button','Open Trade \u2197','btn btn-secondary btn-sm');
      open.type = 'button';
      open.onclick = () => openOfficialPriceTradeUrl(url);
    }
    close = appendPriceAutoText(tools,'button','\u00d7','btn btn-secondary btn-sm');
    close.type = 'button';
    close.setAttribute('aria-label','Close item preview');
    close.onclick = () => closePriceItemPreview(true);
  }
  const heading = appendPriceAutoText(card,'div','','poe-preview-heading');
  const base = item.baseType || item.typeLine || '';
  appendPriceAutoText(heading,'strong',item.name || base || 'Listed item','poe-preview-title');
  if (item.name && base && base !== item.name) appendPriceAutoText(heading,'div',base);
  const pills = appendPriceAutoText(heading,'div','','poe-preview-pills');
  if (finitePrice(item.ilvl)) appendPriceAutoText(pills,'span','ilvl ' + item.ilvl,'pill');
  if (finitePrice(item.sockets?.total) && item.sockets.total > 0) {
    const count = finitePrice(item.sockets.filled) ? item.sockets.filled + '/' + item.sockets.total : item.sockets.total;
    appendPriceAutoText(pills,'span','Sockets: ' + count,'pill');
  }
  const alignment = item.alignment;
  if (finitePrice(alignment?.matchedCount) && finitePrice(alignment?.totalCriteria) && alignment.totalCriteria > 0) {
    const matches = alignment.matchedCount >= alignment.totalCriteria;
    const missing = pricePreviewRows(alignment.missingLabels).filter(label=>typeof label==='string').join(', ');
    appendPriceAutoText(heading,'span',(matches ? '\u2713 ' : '\u26a0 ') + 'Matches ' +
      alignment.matchedCount + '/' + alignment.totalCriteria + ' searched stats' +
      (!matches && missing ? ' \u00b7 Missing: ' + missing : ''),'poe-preview-alignment' + (matches ? '' : ' is-partial'));
  }
  const divider = () => appendPriceAutoText(card,'hr','','poe-preview-divider');
  const renderLine = (line, mode) => {
    if (!priceLineText(line) && !(mode === 'prop' && line?.name)) return;
    const el = appendPriceAutoText(card,'div','','mod-line mod-' + mode);
    if (mode === 'prop' && line?.name && line?.value && line.augmented === true) {
      el.textContent = line.name + ': ';
      appendPriceAutoText(el,'span',line.value,'augmented');
    } else el.textContent = priceLineText(line);
    if (line?.matchState === 'matched' || line?.matchState === 'partial') {
      const exact = line.matchState === 'matched';
      el.classList.add(exact ? 'match-exact' : 'match-partial');
      appendPriceAutoText(el,'span',(exact ? '\u2713 ' : '~ ') + (line.matchLabel || (exact ? 'Matches' : 'Below target')),'poe-preview-match-label');
    }
  };
  for (const [field,mode] of [['properties','prop'],['requirements','prop'],['grantedSkills','enchant'],...PRICE_PREVIEW_MODS]) {
    const lines = pricePreviewRows(item[field]);
    if (!lines.some(line=>priceLineText(line))) continue;
    divider();
    for (const line of lines) renderLine(line,mode);
  }
  const statuses = [[item.twiceCorrupted || item.corrupted, item.twiceCorrupted ? 'Twice Corrupted' : 'Corrupted','corrupted'],
    [item.mirrored,'Mirrored','mirrored'],[item.sanctified,'Sanctified','sanctified'],
    [item.cultivated,'Cultivated','cultivated'],[item.identified === false,'Unidentified','unidentified']];
  if (statuses.some(([on])=>on)) {
    divider();
    const bar = appendPriceAutoText(card,'div','','poe-preview-status');
    for (const [on,text,kind] of statuses) if (on) appendPriceAutoText(bar,'span',text,'state-' + kind);
  }
  divider();
  const footer = appendPriceAutoText(card,'div','','poe-preview-footer');
  for (const text of [listingPriceText(listing),listing.seller || listing.account,listing.age || listing.ageLabel,
    listing.isInstantBuyout ? 'Instant Buyout' : 'Whisper listing',listingGoldFee(listing)]) {
    if (text) appendPriceAutoText(footer,'span',text);
  }
  card.classList.remove('hidden');
  positionPriceItemPreview();
  if (pinned && focusCard) close?.focus();
}

function schedulePricePreviewHide(row) {
  if (pricePreview.pinned || pricePreview.row !== row) return;
  clearTimeout(pricePreview.hide);
  pricePreview.hide = setTimeout(() => {
    if (!pricePreview.pinned && pricePreview.row === row) closePriceItemPreview();
  },150);
}

function attachPriceItemPreview(row, listing, url, actions = row) {
  if (!listing?.previewItem || !$('price-item-preview')) return;
  row.tabIndex = 0;
  row.dataset.previewIdx = String(++pricePreview.index);
  row.classList.add('has-preview');
  const open = appendPriceAutoText(actions,'button','\u{1f441}','btn btn-secondary btn-sm preview-pin-btn');
  open.type = 'button';
  open.title = 'Pin item preview';
  open.setAttribute('aria-label','Pin item preview');
  open.setAttribute('aria-controls','price-item-preview');
  open.setAttribute('aria-pressed','false');
  const schedule = () => {
    if (pricePreview.pinned || pricePreview.restoringFocus) return;
    clearTimeout(pricePreview.hide);
    clearTimeout(pricePreview.show);
    if (pricePreview.row === row) return;
    pricePreview.show = setTimeout(() => {
      if (!pricePreview.pinned && row.isConnected) renderPricePreview(row,listing,url,false);
    },120);
  };
  const leave = () => {
    clearTimeout(pricePreview.show);
    schedulePricePreviewHide(row);
  };
  const toggle = focus => {
    if (pricePreview.pinned && pricePreview.row === row) closePriceItemPreview(true);
    else renderPricePreview(row,listing,url,true,focus);
  };
  row.addEventListener('mouseenter',schedule);
  row.addEventListener('focusin',schedule);
  row.addEventListener('mouseleave',leave);
  row.addEventListener('focusout',e=>{ if (!e.relatedTarget?.nodeType || !row.contains(e.relatedTarget)) leave(); });
  row.addEventListener('click',e=>{
    const action = e.target?.closest?.('button, a, .listing-seller-link');
    if (!action || action === open) toggle(e.detail === 0);
  });
  row.addEventListener('keydown',e=>{
    if (e.target === row && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      toggle(true);
    }
  });
}


const TRADE_BROWSER_ONLY_NOTE = '“Use the trade website only on this PC” is on. Click Open on Trade \u2197 to view listings in your browser.';
const TRADE_MANUAL_BROWSER_ONLY_NOTE = '“Use the trade website only on this PC” is on. Click Open Trade Listing \u2197 to view listings in your browser.';

function updatePriceBrowserModeControls() {
  const search = $('price-search-btn');
  if (search) search.textContent = state.hubSettings?.tradeBrowserOnlyMode === true ? 'Prepare Trade link' : 'Search PoE2 Trade';
}

function syncAutoPriceCriteria(autoPrice) {
  if (state.priceManualTouched || !Array.isArray(autoPrice?.searchedStatIds)) return;
  const selected = new Set(autoPrice.searchedStatIds);
  const floors = autoPrice.searchedFloors || {};
  const form = $('price-mods-list');
  for (const check of form?.querySelectorAll('input[type="checkbox"][data-mod-idx]') || []) {
    const idx = Number(check.dataset.modIdx);
    const id = state.parsedItem?.mods?.[idx]?.tradeStatId;
    if (!id || check.disabled) continue;
    check.checked = selected.has(id);
    const floor = check.checked && Object.hasOwn(floors,id) ? floors[id] : null;
    const row = check.closest('.mod-row');
    const min = row?.querySelector('.mod-min');
    const max = row?.querySelector('.mod-max');
    if (min) min.value = finitePrice(floor) ? floor : finitePrice(floor?.min) ? floor.min : '';
    if (max) max.value = finitePrice(floor?.max) ? floor.max : '';
  }
}

function renderPriceComparableRows(parent, comps) {
  for (const comp of comps) {
    if (!comp || typeof comp !== 'object') continue;
    const row = appendPriceAutoText(parent,'div','','price-auto-comp-row');
    appendPriceAutoText(row,'strong',listingPriceText(comp),'price-auto-comp-price');
    appendPriceAutoText(row,'span',comp.isInstantBuyout ? 'Instant Buyout' : 'Whisper',
      'price-auto-mode ' + (comp.isInstantBuyout ? 'buyout' : 'whisper'));
    if (comp.account) appendPriceAutoText(row,'span',comp.account);
    if (comp.ageLabel) appendPriceAutoText(row,'span',comp.ageLabel,'muted');
    if (comp.fracturedMatch) appendPriceAutoText(row,'span','Fracture matched','pill');
    const gold = listingGoldFee(comp);
    if (gold) appendPriceAutoText(row,'span',gold,'muted');
    const url = safeOfficialPriceTradeUrl(comp.tradeUrl);
    if (url) {
      const button = appendPriceAutoText(row,'button','Open Trade \u2197','btn btn-secondary btn-sm');
      button.type = 'button';
      button.onclick = () => openOfficialPriceTradeUrl(url);
    }
    attachPriceItemPreview(row,comp,url);
    if (Array.isArray(comp.deltas) && comp.deltas.length) appendPriceAutoText(row,'div',comp.deltas.join(' \u00b7 '),'price-auto-comp-deltas');
  }
}

function updatePriceProbeButtons(price = state.priceAutoResult) {
  const wider = $('price-auto-wider-btn');
  const anoint = $('price-auto-anoint-btn');
  const browserOnly = state.hubSettings?.tradeBrowserOnlyMode === true || price?.browserOnly === true;
  const enabled = Boolean(price && state.priceRawText && state.parsedItem && !browserOnly);
  if (wider) {
    wider.classList.toggle('hidden', !enabled || price.widerExhausted === true || price.widerDiscarded === true);
    wider.disabled = Boolean(state.priceAutoAction) || !enabled;
  }
  if (anoint) {
    anoint.classList.toggle('hidden', !enabled || price.anointInfo?.canCheckAnoint !== true || price.anointApplied === true);
    anoint.disabled = Boolean(state.priceAutoAction) || !enabled;
  }
}

function renderPriceProbeControls(price) {
  updatePriceProbeButtons(price);
  const anoint = $('price-auto-anoint-note');
  if (anoint && (price.anointStatus || price.anointInfo?.note)) {
    anoint.textContent = price.anointStatus || price.anointInfo.note;
    anoint.classList.remove('hidden');
  }
  const wider = $('price-auto-wider-wrap');
  const comparison = price.widerComparison;
  if (!wider || !(comparison || price.widerDescription || price.stepDescription || price.widerReason)) return;
  wider.classList.remove('hidden');
  const description = price.widerReason || price.widerDescription || price.stepDescription;
  if (description) appendPriceAutoText(wider,'div',description);
  if (!comparison) return;
  const band = comparison.band || {};
  appendPriceAutoText(wider,'strong','Wider comparison (original estimate unchanged)');
  const values = [['Price to beat',band.displayFast],['Likely price',band.displayFair],['Ask and wait',band.displayPatient]]
    .filter(([,value])=>value).map(([label,value])=>label + ': ' + value);
  if (values.length) appendPriceAutoText(wider,'div',values.join(' \u00b7 '));
  if (comparison.confidence?.reason) appendPriceAutoText(wider,'div',comparison.confidence.reason,'muted');
  renderPriceComparableRows(wider,pricePreviewRows(comparison.comparables).slice(0,10));
}

async function runPriceProbe(kind) {
  const price = state.priceAutoResult;
  const item = state.parsedItem;
  const rawText = state.priceRawText;
  if (!price || !item || !rawText || !state.priceRequests || state.priceAutoAction ||
      price.browserOnly || state.hubSettings?.tradeBrowserOnlyMode) return;
  if (kind === 'wider' && (price.widerExhausted || price.widerDiscarded)) return;
  if (kind === 'anoint' && (price.anointInfo?.canCheckAnoint !== true || price.anointApplied)) return;
  if (kind !== 'wider' && kind !== 'anoint') return;
  const action = {};
  const parseSeq = state.priceParseSeq;
  const league = getPriceLeague();
  const current = () => state.priceAutoAction === action && state.priceParseSeq === parseSeq && state.parsedItem === item && getPriceLeague() === league;
  const status = $(kind === 'anoint' ? 'price-auto-anoint-note' : 'price-auto-wider-wrap');
  state.priceAutoAction = action;
  updatePriceProbeButtons();
  try {
    const res = await localFetch('/api/trade/auto-price/' + kind, {
      method:'POST', signal:state.priceRequests.signal,
      body:JSON.stringify({ item,rawText,league,...(kind==='anoint' ? {notable:price.anointInfo?.notable} : {}) }),
    });
    if (!current()) return;
    if (kind === 'wider' && res?.ok && res.autoPrice) renderAutoPriceResult(res.autoPrice,res.rateLimit,league);
    else if (kind === 'anoint' && res?.ok && res.anointCheck) {
      const check = res.anointCheck;
      const anointStatus = check.applied === true ? 'Compared with ' + (check.notable || 'this anoint') : (check.reason || 'Not enough comparable anointed items.');
      renderAutoPriceResult(check.applied === true ? {...check,anointApplied:true,anointStatus} : {...price,anointStatus},res.rateLimit,league);
    } else throw new Error('No comparison was returned.');
  } catch (err) {
    if (current() && status) {
      appendPriceAutoText(status,'div',[err.message,autoPriceCooldownText(err?.rateLimit)].filter(Boolean).join(' '));
      status.classList.remove('hidden');
    }
  } finally {
    if (current()) {
      state.priceAutoAction = null;
      updatePriceProbeButtons();
    }
  }
}


function renderPriceSaleLog(price, league) {
  const bar = $('price-auto-salelog-bar');
  const item = state.parsedItem;
  const likely = price?.band?.fairMarketEx;
  if (!bar || !item || !state.priceRawText || !finitePrice(likely) || likely <= 0 || price.browserOnly) return;
  const key = JSON.stringify([league,state.priceRawText]);
  let entry = state.priceSaleEntries.get(key);
  if (entry?.expiresAt && Date.parse(entry.expiresAt) <= Date.now()) {
    state.priceSaleEntries.delete(key);
    entry = null;
  }
  if (typeof entry?.id !== 'string' || !/^sl_[a-z0-9]{8,32}$/i.test(entry.id)) entry = null;
  const current = () => state.parsedItem === item && getPriceLeague() === league && state.priceAutoResult === price;
  bar.textContent = '';
  bar.classList.remove('hidden');
  const actions = appendPriceAutoText(bar,'div','','form-actions');
  const summary = state.priceSaleSummary;
  appendPriceAutoText(bar,'small',finitePrice(summary?.totalGreen) && summary.totalGreen>=50 && finitePrice(summary.aboutRight)
    ? 'Green was about right ' + summary.aboutRight + ' of ' + summary.totalGreen + ' times'
    : 'Not yet tested against sales','muted');
  let busy = false;
  const button = (text, action) => {
    const btn = appendPriceAutoText(actions,'button',text,'btn btn-secondary btn-sm');
    btn.type = 'button';
    btn.onclick = action;
    return btn;
  };
  const send = async (btn,path,method,body) => {
    if (busy || !current()) return;
    busy = true;
    const buttons = [...actions.querySelectorAll('button')];
    for (const control of buttons) control.disabled = true;
    btn.disabled = true;
    try {
      const res = await localFetch(path,{method,body:JSON.stringify(body)});
      if (res?.ok !== true || !/^sl_[a-z0-9]{8,32}$/i.test(res.entry?.id || '')) throw new Error('No saved result was returned.');
      state.priceSaleEntries.set(key,res.entry);
      if (state.priceSaleEntries.size>50) state.priceSaleEntries.delete(state.priceSaleEntries.keys().next().value);
      state.priceSaleSummary = res.summary || state.priceSaleSummary;
      if (current()) renderPriceSaleLog(price,league);
    } catch (err) {
      if (current()) showToast('Sale note was not saved',err.message);
    } finally {
      busy = false;
      for (const control of buttons) control.disabled = false;
      btn.disabled = false;
    }
  };
  if (entry) {
    appendPriceAutoText(actions,'span',entry.status==='sold' ? 'Sold' : entry.status==='unsold' ? 'Still unsold' : 'Listed locally','muted');
    if (entry.status!=='sold') for (const [label,status] of [['Sold','sold'],['Still unsold','unsold']]) {
      button(label,e=>send(e.currentTarget,'/api/price/sale-log/' + entry.id,'PATCH',{status}));
    }
    return;
  }
  const label = appendPriceAutoText(actions,'label','Asking price (Ex) ');
  const asking = appendPriceAutoText(label,'input','');
  asking.type = 'number';
  asking.min = '0';
  asking.step = 'any';
  asking.value = String(likely);
  button('I listed this',e=>{
    const listed = Number(asking.value);
    if (!Number.isFinite(listed) || listed<=0) { showToast('Enter a positive asking price'); return; }
    return send(e.currentTarget,'/api/price/sale-log','POST',{
      itemClass:item.itemClass,baseType:item.baseType,rarity:item.rarity,likelyPriceEx:likely,listedPriceEx:listed,
      confidenceLevel:['green','amber','red'].find(level=>$('price-auto-card')?.classList.contains(level)) || 'amber',currency:'exalted',
    });
  });
  appendPriceAutoText(actions,'small','Optional local note. Does not list or sell the item.','muted');
}

function renderAutoPriceResult(autoPrice, rateLimit, league) {
  clearAutoPriceCard();
  if (!autoPrice) return;
  state.priceAutoResult = autoPrice;
  state.priceAutoTradeUrl = safeOfficialPriceTradeUrl(autoPrice.queryMeta?.tradeUrl || autoPrice.tradeUrl);
  $('price-auto-open-btn')?.classList.toggle('hidden', !state.priceAutoTradeUrl);
  setPriceManualOpen();
  if (autoPrice.browserOnly === true) {
    showAutoPriceStatus('red', TRADE_BROWSER_ONLY_NOTE, 'No price');
    return;
  }
  syncAutoPriceCriteria(autoPrice);
  const confidence = autoPrice?.confidence || {};
  const meta = autoPrice?.queryMeta || {};
  const band = autoPrice?.band || {};
  const reportedLevel = ['green', 'amber', 'red'].includes(confidence.level) ? confidence.level : 'red';
  const broadened = meta.usedRelaxedFallback === true || meta.usedCoreFallback === true || meta.usedOnlineFallback === true || Boolean(meta.rateLimitNote);
  const available = ['fastSellEx', 'fastSellDiv', 'fairMarketEx', 'fairMarketDiv', 'patientAskEx', 'patientAskDiv']
    .some(key => typeof band[key] === 'number' && Number.isFinite(band[key]) && band[key] >= 0) && autoPrice.available !== false;
  const level = !available || autoPrice.noExactModMatches || autoPrice.baseOnlyFallback ? 'red' : reportedLevel === 'green' && broadened ? 'amber' : reportedLevel;
  const sample = Number(confidence.sampleSize);
  const effective = Number(confidence.effectiveSampleSize);
  const parts = [league, meta.fromCache ? 'Cached estimate' : 'Live Trade estimate', confidence.reason];
  if (Number.isFinite(sample)) parts.push(`${sample} comparable listing${sample === 1 ? '' : 's'}`);
  if (Number.isFinite(effective) && effective !== sample) parts.push(`${effective} effective sample after weighting`);
  if (Number.isFinite(meta.totalFound)) parts.push(`${meta.totalFound} total matches`);
  if (!meta.fromCache && Number.isFinite(meta.probesUsed) && meta.probesUsed > 0) parts.push(`${meta.probesUsed} search${meta.probesUsed === 1 ? '' : 'es'}`);
  if (meta.usedCoreFallback === true) parts.push('Base item comparison');
  if (meta.usedRelaxedFallback === true) parts.push('Broader comparable search');
  if (!available) parts.push('Price estimate unavailable');
  if (meta.rateLimitNote) parts.push(meta.rateLimitNote);
  const cooldown = autoPriceCooldownText(rateLimit);
  if (cooldown) parts.push(cooldown);
  showAutoPriceStatus(level, parts.filter(Boolean).join(' · '), !available ? 'No price' : level === reportedLevel ? confidence.label : '');
  const disclosure = $('price-auto-disclosure');
  if (!available || autoPrice.noExactModMatches || autoPrice.baseOnlyFallback) {
    const warning = !available ? (meta.totalFound > 0
      ? meta.unknownFinishListings > 0 ? 'Listings matched, but their quality or runes could not be compared at a known cost.'
        : meta.partialFinishListings > 0 ? 'Listings matched, but some quality or rune upgrades were only partly finished.'
        : meta.unmatchedUpgrades ? 'Listings matched, but their quality or runes could not be compared at a known cost.'
        : meta.unconvertedListings ? 'Listings matched, but no comparable price was available. Check currency conversion rates.'
        : 'No comparable listings matched the item’s base, rarity and modification state.'
      : 'No matching listings found.')
      : autoPrice.baseOnlyFallback ? 'Base price only. No item modifiers were checked.'
      : 'No exact matches. This estimate uses a broader search.';
    appendPriceAutoText(disclosure, 'strong', meta.statCatalogUnavailable
      ? 'Trade could not load modifier details. ' + warning : warning, 'price-match-warning');
  }
  if (disclosure) {
    for (const [label, rows] of [['Must have', autoPrice.mustHave], ['One may be missing', autoPrice.oneMayBeMissing],
      ['Compared with', autoPrice.includedCriteria], ['Not priced', [...new Set([
        ...pricePreviewRows(autoPrice.notPriced || autoPrice.excludedModifiers), ...pricePreviewRows(autoPrice.notIncludedInPrice),
      ])]]]) {
      const detail = pricePreviewRows(rows).filter(value=>typeof value==='string');
      if (detail.length) appendPriceAutoText(disclosure, 'div', label + ': ' + detail.join(' \u00b7 '));
    }
    const evidence = autoPrice.evidence || {};
    const facts = [['totalFound','matches'],['opened','opened'],['good','good'],['sellers','sellers']].flatMap(([key,label])=>
      finitePrice(evidence[key]) ? [evidence[key] + ' ' + label] : []);
    if (finitePrice(evidence.checkedAtMs) && evidence.checkedAtMs > 0) {
      facts.push('read ' + Math.max(0,Math.floor((Date.now()-evidence.checkedAtMs)/60_000)) + ' min ago');
    }
    if (facts.length) appendPriceAutoText(disclosure,'div','Evidence: ' + facts.join(', '));
    const finish = autoPrice.finishNote;
    if (finish) appendPriceAutoText(disclosure,'div',/^finish it\b/i.test(finish) ? finish : 'Finish it: ' + finish);
    if (autoPrice.craftingSuggestion) appendPriceAutoText(disclosure,'div',autoPrice.craftingSuggestion);
    const bounds = autoPrice.bounds;
    for (const [label,value] of [['At least',bounds?.atLeastDisplay],['At most',bounds?.atMostDisplay]]) {
      if (value) appendPriceAutoText(disclosure,'div',label + ' ' + value);
    }
    if (bounds?.note) appendPriceAutoText(disclosure,'small',bounds.note,'muted');
    const whispers = evidence.whisperOffers;
    if (finitePrice(whispers) && whispers>0) appendPriceAutoText(disclosure,'div',whispers + ' whisper offers' +
      (finitePrice(evidence.whisperSellers) ? ' from ' + evidence.whisperSellers + ' sellers' : '') + ', not counted.');
  }
  renderPriceProbeControls(autoPrice);
  renderPriceSaleLog(autoPrice, league);

  const mode = $('price-auto-mode');
  if (mode) {
    mode.className = `price-auto-mode ${meta.usedOnlineFallback ? 'whisper' : 'buyout'}`;
    mode.textContent = meta.usedOnlineFallback ? 'Online fallback' : 'Instant Buyout';
    mode.classList.toggle('hidden', !meta.usedOnlineFallback && (!Array.isArray(autoPrice?.comparables) || !autoPrice.comparables.length));
  }

  for (const [id, exField, divField, displayField] of [
    ['fast', 'fastSellEx', 'fastSellDiv', 'displayFast'], ['fair', 'fairMarketEx', 'fairMarketDiv', 'displayFair'], ['patient', 'patientAskEx', 'patientAskDiv', 'displayPatient'],
  ]) {
    const ex = $(`price-auto-${id}-exalted`);
    const div = $(`price-auto-${id}-divine`);
    const unavailable = !Number.isFinite(band[exField]) && !Number.isFinite(band[divField]);
    ex?.closest?.('.price-auto-band')?.classList.toggle('unavailable', unavailable);
    if (ex) { ex.textContent = unavailable ? (band[displayField] || 'Unavailable') : formatAutoPriceValue(band[exField]); ex.title = String(band[displayField] || ''); }
    if (div) { div.textContent = formatAutoPriceValue(band[divField]); div.title = String(band[displayField] || ''); }
  }
  const card = $('price-auto-card');
  card?.classList.toggle('divine-primary', band.currencyUnit === 'divine');
  $('price-auto-bands')?.classList.remove('hidden');

  const chassis = $('price-auto-chassis');
  if (chassis && Array.isArray(autoPrice?.chassisAlerts) && autoPrice.chassisAlerts.length) {
    for (const alert of autoPrice.chassisAlerts) {
      if (!alert || (!alert.title && !alert.detail)) continue;
      const row = appendPriceAutoText(chassis, 'div', '', 'price-auto-alert');
      if (alert.title) appendPriceAutoText(row, 'strong', alert.title);
      if (alert.detail) appendPriceAutoText(row, 'div', alert.detail);
    }
    chassis.classList.remove('hidden');
  }
  const unique = $('price-auto-unique-ceiling');
  if (unique && autoPrice?.uniqueCeilingWarning) {
    unique.textContent = autoPrice.uniqueCeilingWarning;
    unique.classList.remove('hidden');
  }
  const drivers = $('price-auto-drivers');
  if (drivers && Array.isArray(autoPrice?.drivers) && autoPrice.drivers.length) {
    appendPriceAutoText(drivers, 'strong', 'Price drivers');
    for (const driver of autoPrice.drivers) appendPriceAutoText(drivers, 'div', `• ${driver}`);
    drivers.classList.remove('hidden');
  }

  const listings = $('price-auto-comps');
  const comps = pricePreviewRows(autoPrice.comparables).slice(0,10);
  if (listings && comps.length) {
    renderPriceComparableRows(listings, comps);
    $('price-auto-comps-wrap')?.classList.remove('hidden');
  }
}


/**
 * Starts looking up another item or league. What still runs for the one before is stopped, in the hub too. `again`
 * repeats the lookup after a change of the league. An item on screen has none, refreshShownItem() asks about it.
 */
function startPriceLookup(again = null) {
  closePriceItemPreview();
  state.priceRequests?.abort();
  state.priceRequests = new AbortController();
  state.priceAutoSeq += 1;
  state.priceAutoAction = null;
  state.priceSearchSeq += 1;
  state.priceLookupAgain = again;
  return ++state.priceParseSeq;
}

function getPriceLeague() {
  return $('price-league-select')?.value || state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
}

function clearTradeResults() {
  const listings = $('price-listings');
  if (listings?.contains?.(pricePreview.row)) closePriceItemPreview();
  if (listings) listings.textContent = '';
  const summary = $('price-summary-bar');
  if (summary) summary.textContent = '';
  state.lastTradeUrl = null;
  for (const id of ['price-results-wrap', 'price-open-web-btn', 'price-trade-browser-hint']) $(id).classList.add('hidden');
}

async function runAutomaticRarePrice(rawText, item, league, parseSeq) {
  const autoSeq = ++state.priceAutoSeq;
  const activePriceLeague = () => $('price-league-select')?.value || state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
  const isCurrent = () =>
    parseSeq === state.priceParseSeq &&
    autoSeq === state.priceAutoSeq &&
    state.parsedItem === item &&
    activePriceLeague() === league;
  clearAutoPriceCard();
  showAutoPriceStatus('', 'Checking comparable equipment on PoE 2 Trade…');
  try {
    const result = await localFetch('/api/trade/auto-price', {
      method: 'POST', body: JSON.stringify({ rawText, item, league }), signal: state.priceRequests.signal,
    });
    if (!isCurrent()) return;
    if (!result?.ok || !result.autoPrice) throw new Error('No automatic price estimate was returned.');
    renderAutoPriceResult(result.autoPrice, result.rateLimit, league);
  } catch (err) {
    if (!isCurrent()) return;
    clearAutoPriceCard();
    const cooldown = autoPriceCooldownText(err?.rateLimit);
    state.priceAutoTradeUrl = safeOfficialPriceTradeUrl(err?.tradeUrl);
    $('price-auto-open-btn')?.classList.toggle('hidden', !state.priceAutoTradeUrl);
    showAutoPriceStatus('red', [err?.message || 'Automatic price estimate unavailable.', cooldown, 'Manual Trade filters remain available.'].filter(Boolean).join(' · '));
    setPriceManualOpen();
  }
}

const dangerFilterKey = (filter) => JSON.stringify([filter.name, filter.rules || []]);
const NINJA_PRICE_MISSING = 'Exchange prices are unavailable right now. Try again or check the official trade site.';
const isNinjaUnavailable = (data) => data.ninjaUnavailable === true || data.ninjaMatch?.unavailable === true;

function showPriceReadStatus(text) {
  const bar = $('price-parse-status-bar');
  bar.textContent = text;
  bar.classList.toggle('hidden', !text);
}

async function loadPriceCheckItem(rawText) {
  openModal('price');
  await readPriceItem(rawText);
}

async function readPriceItem(rawText) {
  const seq = startPriceLookup(() => readPriceItem(rawText));
  state.priceAutoEligible = false;
  state.priceManualTouched = false;
  state.priceRawText = typeof rawText === 'string' ? rawText : '';
  state.parsedItem = null;
  clearAutoPriceCard();
  clearTradeResults();
  setPriceManualOpen();
  $('price-content').classList.add('hidden');
  $('price-ritual-result')?.classList.add('hidden');
  $('price-search-btn').disabled = false;
  $('price-search-status').textContent = '';

  if (!rawText?.trim()) {
    state.priceLookupAgain = null;
    showPriceReadStatus('');
    $('price-empty').classList.remove('hidden');
    return;
  }

  showPriceReadStatus('⏳ Reading item stats and checking exchange prices...');
  const activeFilter = getActiveDangerFilter();
  const league = getPriceLeague();
  try {
    const data = await localFetch('/api/item/parse', {
      method: 'POST',
      body: JSON.stringify({ itemText: rawText, avoidMods: activeFilter.rules || [], league }),
      signal: state.priceRequests.signal,
    });
    if (seq !== state.priceParseSeq) return;
    state.priceLookupAgain = null;
    showPriceReadStatus('');
    renderParsedItem(data.item, data, activeFilter);
    // The danger check does not wait for a slow Trade or poe.ninja. Their part is asked for once more.
    if (data.tradeDataPending || isNinjaUnavailable(data)) refreshShownItem();
    else recheckWaystone();
    state.priceAutoEligible = data.autoPriceEligible === true;
    if (state.hubSettings?.tradeBrowserOnlyMode === true) {
      showAutoPriceStatus('red','“Use the trade website only on this PC” is on. Click Prepare Trade link below, then Open Trade Listing ↗ to view this search on the official site.','No price');
    } else if (state.priceAutoEligible) await runAutomaticRarePrice(rawText, data.item, league, seq);
  } catch (err) {
    if (seq !== state.priceParseSeq) return;
    state.priceLookupAgain = null;
    state.parsedItem = null;
    $('price-empty').classList.remove('hidden');
    $('price-content').classList.add('hidden');
    showPriceReadStatus(`⚠ Could not read item: ${err?.message || 'Paste a valid PoE 2 item copy (Ctrl+C in game).'}`);
    showToast('Could Not Read Item', err?.message || `Hover a PoE 2 item and press ${getHotkeyDisplay('priceCheck')} (or paste Ctrl+C item text).`);
  }
}

/**
 * Asks the hub again about the item on screen: for another league or danger filter, or because Trade or poe.ninja were
 * late. What the player has set in the Trade filters stays.
 */
async function refreshShownItem() {
  const item = state.parsedItem;
  if (!item?.raw) return;
  const isNewest = takeTicket('shown-item');
  const filter = getActiveDangerFilter();
  const lacksVerdict = () => state.waystoneVerdictBy !== dangerFilterKey(filter);
  if (lacksVerdict()) renderWaystoneVerdict({ isWaystone: item.isWaystone, checking: true }, filter);
  const data = await localFetch('/api/item/parse', {
    method: 'POST',
    body: JSON.stringify({ itemText: item.raw, avoidMods: filter.rules || [], league: getPriceLeague() }),
    signal: state.priceRequests.signal,
  }).catch(() => null);
  if (!isNewest() || state.parsedItem !== item) return;

  if (state.tradeDataMissing) {
    state.tradeDataMissing = !data || data.tradeDataPending === true;
    if (!state.tradeDataMissing) {
      // The same object, because a price request that is running belongs to it.
      Object.assign(item, { tradeDataPending: undefined }, data.item);
      renderItemHeader(item);
      renderItemMods(item, data.craftEval);
      syncAutoPriceCriteria(state.priceAutoResult);
    }
    showItemModsNote(state.tradeDataMissing ? 'PoE 2 Trade did not send its list of modifiers, so none can be ticked. Check the item again in a moment.' : '');
  }
  if (data) {
    state.ninjaPriceMissing = isNinjaUnavailable(data);
    renderNinjaPrice(data.ninjaMatch, state.ninjaPriceMissing ? NINJA_PRICE_MISSING : '');
    renderWaystoneVerdict(data.waystoneDanger, filter);
  } else {
    if (state.ninjaPriceMissing) renderNinjaPrice(null, NINJA_PRICE_MISSING);
    if (lacksVerdict()) renderWaystoneVerdict({ isWaystone: item.isWaystone, failed: true }, filter);
  }
}

// The danger filter can be edited or switched while a waystone is on screen. Its verdict has to come from the filter in use.
function recheckWaystone() {
  if (state.parsedItem?.isWaystone && state.waystoneVerdictBy !== dangerFilterKey(getActiveDangerFilter())) refreshShownItem();
}

function onPriceLeagueChanged() {
  if (state.priceLookupAgain) {
    state.priceLookupAgain();
    return;
  }
  startPriceLookup();
  state.priceManualTouched = true;
  clearAutoPriceCard();
  clearTradeResults();
  renderNinjaPrice(null);
  $('price-search-status').textContent = '';
  $('price-search-btn').disabled = false;
  setPriceManualOpen();
  if (state.priceAutoEligible) showAutoPriceStatus('amber', `League changed. Press ${getHotkeyDisplay('priceCheck')} or check the pasted item again for a new automatic estimate.`);
  refreshShownItem();
}

// The entry of a league in a list. A league that the list does not know yet is added.
function leagueOption(select, id, text = id) {
  const known = [...select.options].find((opt) => opt.value.toLowerCase() === id.toLowerCase());
  if (known) return known;
  const opt = document.createElement('option');
  opt.value = id;
  opt.textContent = text;
  select.appendChild(opt);
  return opt;
}

// The Price and the Economy tab use the league from Settings, until the player picks another one there.
function followSettingsLeague() {
  const league = state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
  if (league === state.shownSettingsLeague) return;
  state.shownSettingsLeague = league;
  for (const [id, onChanged] of [['price-league-select', onPriceLeagueChanged], ['ninja-league-select', onNinjaLeagueChanged]]) {
    const select = $(id);
    const before = select.value;
    select.value = leagueOption(select, league).value;
    if (before && before !== select.value) onChanged();
  }
}

async function ensureLeaguesDropdown() {
  if (state.priceLeaguesLoaded || state.hubSettings?.tradeBrowserOnlyMode === true) return;
  try {
    const { leagues = [] } = await localFetch('/api/trade/leagues');
    for (const l of leagues) leagueOption($('price-league-select'), l.id, l.text);
    // Without Trade the hub only names the two permanent leagues. The next item asks again.
    state.priceLeaguesLoaded = leagues.some((l) => !['Standard', 'Hardcore'].includes(l.id));
  } catch { /* the league from Settings is there, and the next item asks again */ }
}

function renderItemHeader(item) {
  const header = $('price-item-header');
  header.className = `item-header rarity-${(item.rarity || 'normal').toLowerCase().replace(/\s+/g, '-')}`;
  $('price-item-name').textContent = item.name || item.baseType || 'Unknown Item';
  $('price-item-sub').textContent = [item.rarity, item.baseType !== item.name ? item.baseType : '', item.itemClass].filter(Boolean).join(' · ');

  const strip = $('price-stat-strip');
  strip.innerHTML = '';
  const addPill = (txt, extra = '') => {
    const s = document.createElement('span');
    s.className = `stat-pill ${extra}`;
    s.textContent = txt;
    strip.appendChild(s);
  };
  if (item.stackSize) addPill(`Stack ${item.stackSize}`);
  if (item.itemLevel) addPill(`ilvl ${item.itemLevel}`);
  if (item.quality) addPill(`Q +${item.quality}%`);
  if (item.waystoneTier) addPill(`Tier ${item.waystoneTier}`);
  if (item.waystoneDropChance) addPill(`Drop +${item.waystoneDropChance}%`);
  if (item.mapRarity) addPill(`Rarity +${item.mapRarity}%`);
  if (item.mapQuantity) addPill(`Quant +${item.mapQuantity}%`);
  if (item.mapPackSize) addPill(`Pack +${item.mapPackSize}%`);
  if (item.gemLevel) addPill(`Gem Lv ${item.gemLevel}`);
  if (item.weapon) {
    if (item.weapon.pDps) addPill(`pDPS ${item.weapon.pDps}`);
    if (item.weapon.eDps) addPill(`eDPS ${item.weapon.eDps}`);
    addPill(`Total DPS ${item.weapon.totalDps}`);
  }
  if (item.defences?.armour) addPill(`AR ${item.defences.armour}`);
  if (item.defences?.evasion) addPill(`EV ${item.defences.evasion}`);
  if (item.defences?.energyShield) addPill(`ES ${item.defences.energyShield}`);
  if (item.corrupted) addPill(item.twiceCorrupted ? 'Twice Corrupted' : 'Corrupted', 'corrupted');
  if (item.mirrored) addPill('Mirrored');
  if (item.sanctified) addPill('Sanctified');
}

function renderParsedItem(item, data, filter) {
  const { craftEval } = data;
  state.parsedItem = item;
  state.tradeDataMissing = data.tradeDataPending === true;
  $('price-empty').classList.add('hidden');
  $('price-content').classList.remove('hidden');
  ensureLeaguesDropdown();
  renderItemHeader(item);

  $('price-min-tier-wrap').classList.toggle('hidden', !item.isWaystone);
  $('price-min-tier').value = item.isWaystone ? (item.waystoneTier || '') : '';
  $('price-min-gem-level-wrap').classList.toggle('hidden', !item.gemLevel);
  $('price-min-gem-level').value = item.gemLevel || '';
  $('price-min-dps-wrap').classList.toggle('hidden', !(item.weapon && item.weapon.totalDps));
  $('price-min-dps').value = '';
  $('price-min-ilvl').value = '';

  state.ninjaPriceMissing = isNinjaUnavailable(data);
  renderNinjaPrice(data.ninjaMatch, state.ninjaPriceMissing ? '⏳ Still loading the exchange price...' : '');

  const craftBanner = $('price-craft-banner');
  if (craftBanner) {
    if (craftEval?.craftHint) {
      craftBanner.className = `craft-hint-banner ${craftEval.craftHint.tone || ''}`;
      craftBanner.innerHTML = `<strong>⚒ Craft Check:</strong> ${escapeHtml(craftEval.craftHint.summary)}`;
    } else {
      craftBanner.className = 'craft-hint-banner hidden';
      craftBanner.innerHTML = '';
    }
  }

  renderItemMods(item, craftEval);
  showItemModsNote(state.tradeDataMissing ? '⏳ Still loading the list of modifiers from PoE 2 Trade. They can be ticked in a moment.' : '');
  renderWaystoneVerdict(data.waystoneDanger, filter);
}

/** The poe.ninja price of the item on screen, or a note why there is none. */
function renderNinjaPrice(match, note = '') {
  const banner = $('price-ninja-banner');
  const hasPrice = Boolean(match) && !note;
  banner.classList.toggle('hidden', !hasPrice && !note);
  banner.textContent = note;
  if (!hasPrice) return;
  const unitHtml = formatCurrencyRateDisplay(match, match.divineExaltedRate);
  const trendHtml = formatTrendBadge(match.changePct);
  const stackHtml =
    match.stackCount > 1
      ? `<div style="margin-top:3px;color:#f5d48e;"><strong>Stack Total (${match.stackCount}x):</strong> ${formatCurrencyRateDisplay(
          {
            exaltedValue: match.stackTotalExalted,
            divineValue: match.stackTotalDivine,
            originalValue: match.stackTotalOriginalValue,
            originalCurrency: match.originalCurrency,
            exaltedConversionVerified: match.exaltedConversionVerified,
          },
          match.divineExaltedRate
        )}</div>`
      : '';
  const title = match.uniqueTraits?.isChoiceUnique ? 'Cheapest version' :
    match.source === 'Configured price feed' ? 'Configured price feed' : 'Exchange price';
  const lowerBound = match.category === 'PrecursorTablets' || /^Precursor Tablets$/i.test(match.categoryLabel || '');
  banner.innerHTML = `
    <div>
      <div style="font-size:12.5px;"><strong>💰 ${title} (${escapeHtml([match.categoryLabel || match.category, match.tabletRarity, match.variant].filter(Boolean).join(' · '))}):</strong> ${lowerBound ? 'at least ' : ''}${unitHtml} ${trendHtml}</div>
      ${stackHtml}
    </div>
    <div class="form-actions">
      <button type="button" id="price-ninja-chart-btn" class="btn btn-secondary btn-sm">View price source ↗</button>
    </div>
  `;
  const traits = match.uniqueTraits || {};
  const count = [traits.listingCount,match.listingCount,match.volume].find(value=>finitePrice(value) && value>=0);
  if (count !== undefined) appendPriceAutoText(banner,'div',count + ' listing' + (count===1 ? '' : 's') +
    (count<20 ? ' \u00b7 thin sample \u2014 rough guess' : ''),'small muted');
  const parsed = state.parsedItem || {};
  const ignored = new Set(pricePreviewRows(traits.ignoredTraits).filter(value=>typeof value==='string'));
  if (match.uniqueTraits || /^unique$/i.test(parsed.rarity || '')) {
    for (const [on,lbl] of [[match.twiceCorrupted || parsed.twiceCorrupted,'Twice Corrupted'],
      [(match.corrupted || parsed.corrupted) && !(match.twiceCorrupted || parsed.twiceCorrupted),'Corrupted'],
      [match.extraSocket || Number(parsed.runeSockets)>2,'Extra socket'],
      [match.anointed || pricePreviewRows(parsed.mods).some(mod=>mod?.type==='enchant' && /^Allocates\s+\D/i.test(mod.text || '')),'Anointed'], [match.cultivated || parsed.cultivated,'Cultivated'],
      [match.isFoil || parsed.isFoil,'Foil'], [match.unidentified || parsed.unidentified,'Unidentified (gamble)']]) if (on) ignored.add(lbl);
  }
  if (ignored.size) appendPriceAutoText(banner,'div','Not priced separately: ' + [...ignored].join(' \u00b7 '),'small muted');
  const sourceButton = $('price-ninja-chart-btn');
  if (match.ninjaUrl) sourceButton.onclick = () => openExternalLink(match.ninjaUrl);
  else if (match.league) sourceButton.onclick = () => openTradePage('https://www.pathofexile.com/trade2/search/poe2/' + encodeURIComponent(match.league));
  else sourceButton.classList.add('hidden');
}

function showItemModsNote(text) {
  $('price-mods-note').textContent = text;
  $('price-mods-note').classList.toggle('hidden', !text);
}

function renderItemMods(item, craftEval) {
  const highValueMap = new Map((craftEval?.highValueMods || []).map((h) => [h.modIndex, h.tag]));
  const eligibleMod = (m) => Boolean(m.tradeStatId) && /^(explicit|fractured|crafted|desecrated)$/.test(m.type);
  let eligibleIndex = 0;
  const hasAnyMatchedHighValue = (item.mods || []).some(
    (m, i) => eligibleMod(m) && highValueMap.has(i)
  );
  const modsEl = $('price-mods-list');
  modsEl.innerHTML = '';
  const isUnique = (item.rarity || '').toLowerCase() === 'unique';

  (item.mods || []).forEach((mod, idx) => {
    const row = document.createElement('div');
    const matched = Boolean(mod.tradeStatId);
    const hvTag = highValueMap.get(idx) || null;
    row.className = `mod-row ${matched ? '' : 'unmatched'}`;
    row.dataset.tag = mod.type === 'implicit' ? 'IMP' : mod.type === 'rune' ? 'RUNE' : mod.type === 'enchant' ? 'ENC' : 'EXP';
    const exactSockets = matched && mod.suggestedMax != null && mod.suggestedMin === mod.suggestedMax;
    const autoCheck = exactSockets || (!isUnique && !item.isWaystone &&
      (/^enchant\.stat_2954116742\|/.test(mod.tradeStatId) || (eligibleMod(mod) &&
      (hasAnyMatchedHighValue ? Boolean(hvTag) : eligibleIndex++ < 3))));
    row.innerHTML = `
      <input type="checkbox" data-mod-idx="${idx}" ${autoCheck ? 'checked' : ''} ${matched ? '' : 'disabled'} />
      <span class="mod-tag ${mod.type}">${row.dataset.tag}</span>
      <span title="${escapeHtml(mod.tradeStatId || 'Stat cannot be filtered on Trade')}">${escapeHtml(mod.text)}${hvTag ? ` <span class="mod-hv-badge">★ ${escapeHtml(hvTag)}</span>` : ''}</span>
      <input type="number" class="mod-min" data-mod-idx="${idx}" placeholder="min" value="${mod.suggestedMin ?? ''}" ${matched ? '' : 'disabled'} />
      <input type="number" class="mod-max" data-mod-idx="${idx}" placeholder="max" value="${mod.suggestedMax ?? ''}" ${matched ? '' : 'disabled'} />
    `;
    modsEl.appendChild(row);
  });
}

/** What the danger filter says about the waystone on screen, as a banner and as marks on its modifiers. */
function renderWaystoneVerdict(danger, filter) {
  const riskIndexes = new Set((danger?.matches || []).map((m) => m.modIndex));
  $('price-mods-list').querySelectorAll('.mod-row').forEach((row, idx) => {
    const isRisk = riskIndexes.has(idx);
    const highValueBadge = row.querySelector('.mod-hv-badge');
    row.classList.toggle('danger-mod', isRisk);
    row.classList.toggle('high-value-mod', Boolean(highValueBadge) && !isRisk);
    highValueBadge?.classList.toggle('hidden', isRisk);
    row.querySelector('.mod-tag').textContent = isRisk ? 'RISK' : row.dataset.tag;
  });
  state.waystoneVerdictBy = danger?.checking || danger?.failed ? '' : dangerFilterKey(filter);

  const banner = $('waystone-banner');
  const show = (tone, title, details) => {
    banner.className = `waystone-banner ${tone}`;
    $('waystone-banner-title').textContent = title;
    $('waystone-banner-details').textContent = details;
  };
  const invalidRules = danger?.invalidRules || [];
  if (!danger?.isWaystone) {
    banner.classList.add('hidden');
  } else if (danger.checking) {
    show('', `⏳ Checking this waystone with ${filter.name}...`, '');
  } else if (danger.failed) {
    show('', `WAYSTONE NOT CHECKED (${filter.name})`, 'The danger filter could not be applied. Check the waystone again.');
  } else if (danger.dangerous) {
    show('danger', `⚠ DANGER WAYSTONE (${filter.name}) — ${danger.matches.length} Brick Mod(s)`, danger.matches.map((m) => `• ${m.modText}`).join('   '));
  } else if (danger.unknown) {
    show('', `WAYSTONE NOT CHECKED (${filter.name})`, 'Its modifiers could not be read, for example because it is not identified. Do not take it for safe.');
  } else if (invalidRules.length) {
    show('danger', `⚠ DANGER FILTER INCOMPLETE (${filter.name}) — ${invalidRules.length} invalid rule(s) skipped`, `Fix invalid regex rule(s) in Regex Creator: ${invalidRules.slice(0, 3).join(', ')}`);
  } else if (!filter.rules?.length) {
    show('', `WAYSTONE NOT CHECKED (${filter.name})`, 'This danger filter has no rules.');
  } else {
    show('safe', `✓ SAFE WAYSTONE (${filter.name}) — No brick mods matched`, 'Manage or switch saved danger filters anytime in Regex Creator.');
  }
}

async function runTradeSearch() {
  if (!state.parsedItem) return;
  state.priceManualTouched = true;
  setPriceManualOpen();
  const searchSeq = ++state.priceSearchSeq;
  const searchedItem = state.parsedItem;
  const searchedLeague = $('price-league-select').value || 'Conquerors of Wraeclast';
  clearTradeResults();
  $('price-search-status').textContent = '⏳ Searching PoE 2 Trade...';
  $('price-search-btn').disabled = true;

  const selectedMods = (searchedItem.mods || []).map((mod, idx) => {
    const cb = document.querySelector(`input[type="checkbox"][data-mod-idx="${idx}"]`);
    const minEl = document.querySelector(`.mod-min[data-mod-idx="${idx}"]`);
    const maxEl = document.querySelector(`.mod-max[data-mod-idx="${idx}"]`);
    return {
      tradeStatId: mod.tradeStatId,
      tradeStatOption: mod.tradeStatOption,
      enabled: Boolean(cb && cb.checked),
      min: minEl ? minEl.value : '',
      max: maxEl ? maxEl.value : '',
    };
  });

  try {
    const res = await localFetch('/api/trade/search', {
      method: 'POST',
      signal: state.priceRequests.signal,
      body: JSON.stringify({
        league: searchedLeague,
        item: searchedItem,
        selectedMods,
        options: {
          onlineMode: $('price-online-only').checked ? ($('price-include-whispers')?.checked ? 'available' : 'securable') : 'any',
          matchBaseType: $('price-match-base').checked,
          minIlvl: $('price-min-ilvl').value,
          minWaystoneTier: $('price-min-tier').value,
          minGemLevel: searchedItem.gemLevel ? $('price-min-gem-level').value : undefined,
          minDps: $('price-min-dps').value,
        },
      }),
    });
    if (searchSeq !== state.priceSearchSeq || state.parsedItem !== searchedItem) return;

    state.lastTradeUrl = safeOfficialPriceTradeUrl(res.tradeUrl);
    $('price-open-web-btn').classList.toggle('hidden', !state.lastTradeUrl);
    if (res.browserOnly === true) {
      $('price-search-status').textContent = state.lastTradeUrl ? TRADE_MANUAL_BROWSER_ONLY_NOTE : '“Use the trade website only on this PC” is on, but a safe link was not returned.';
      return;
    }
    if ($('price-trade-browser-hint') && api.getTradeBrowsers) {
      api.getTradeBrowsers().then((info) => {
        if (searchSeq !== state.priceSearchSeq || state.parsedItem !== searchedItem) return;
        const el = $('price-trade-browser-hint');
        if (el && info?.resolvedLabel) {
          el.textContent = `Browser: ${info.resolvedLabel} (Change in Settings)`;
          el.classList.remove('hidden');
        }
      }).catch(() => {});
    }
    $('price-results-wrap').classList.remove('hidden');
    $('price-search-status').textContent = `${res.total} total matches${res.baseTypeBroadened ? ' (broadened across variants)' : res.hasMixedVariants ? ' (mixed normal/foil variants)' : ''}`;

    const summaryEl = $('price-summary-bar');
    const depth = res.priceSummary;
    const depthPrices = [['Price to beat',depth?.fastSellEx],['Likely price',depth?.likelyPriceEx],['Ask and wait',depth?.patientAskEx]]
      .filter(([,value])=>finitePrice(value) && value>=0).map(([label,value])=>label + ': ' + formatAutoPriceValue(value) + ' Ex');
    if (depthPrices.length && !res.baseTypeBroadened && !res.hasMixedVariants) {
      const count = finitePrice(depth.sampleSize) ? '(' + depth.sampleSize + ' compared, ' + (depth.totalFound ?? res.total) + ' matches)' : '';
      summaryEl.textContent = [depthPrices.join(' \u00b7 '),count,res.warning].filter(Boolean).join(' ');
    } else if (res.baseTypeBroadened || res.hasMixedVariants || res.warning) {
      const warnPrefix = `⚠ ${res.warning || 'Search results include multiple variants of this Unique.'}`;
      if (res.exactVariantSummary) {
        const exactLabel = res.exactCohortLabel || (
          res.hasMixedVariants && !res.baseTypeBroadened
            ? 'Standard (non-foil) listings'
            : `Exact-base match (${searchedItem.baseType || 'variant'})`
        );
        summaryEl.textContent = `${warnPrefix}  |  ${exactLabel}: Median ${res.exactVariantSummary.median} ${res.exactVariantSummary.currency} · Min ${res.exactVariantSummary.min} ${res.exactVariantSummary.currency} (${res.exactVariantSummary.sampleSize} of the listings below)`;
      } else if (res.summary) {
        summaryEl.textContent = `${warnPrefix}  |  ${res.baseTypeBroadened || res.hasMixedVariants ? 'Mixed-variant sample: ' : ''}Median ${res.summary.median} ${res.summary.currency} · Min ${res.summary.min} ${res.summary.currency} (Top ${res.summary.sampleSize} of ${res.total})`;
      } else {
        summaryEl.textContent = `${warnPrefix}  |  ${res.listings?.length ? 'So there is no median price' : 'No listings found'} (${res.total} total).`;
      }
    } else if (res.summary) {
      summaryEl.textContent = `Median: ${res.summary.median} ${res.summary.currency}  ·  Min: ${res.summary.min} ${res.summary.currency}  (Top ${res.summary.sampleSize} of ${res.total})`;
    } else {
      summaryEl.textContent = `No priced listings found (${res.total} total). Try unchecking a mod or lowering min rolls.`;
    }

    const listEl = $('price-listings');
    listEl.textContent = '';
    for (const listing of res.listings || []) {
      const row = appendPriceAutoText(listEl,'div','','listing-row');
      const url = safeOfficialPriceTradeUrl(listing.sellerTradeUrl) || state.lastTradeUrl;
      appendPriceAutoText(row,'span',listingPriceText(listing),'listing-price');
      appendPriceAutoText(row,'span',finitePrice(listing.ilvl) ? 'ilvl ' + listing.ilvl : '','muted');
      if (url) {
        const seller = appendPriceAutoText(row,'button',listing.seller || 'Seller','listing-seller-link');
        seller.type = 'button';
        seller.title = 'Open seller listing on official Trade';
        seller.onclick = () => openOfficialPriceTradeUrl(url);
      } else appendPriceAutoText(row,'span',listing.seller || 'Seller');
      const badges = appendPriceAutoText(row,'span','','price-listing-badges');
      const variants = [listing.isFoil && 'Foil',listing.twiceCorrupted && 'Twice Corrupted',
        listing.mirrored && 'Mirrored',listing.sanctified && 'Sanctified',listing.cultivated && 'Cultivated',
        listing.variant,(res.baseTypeBroadened || /\b(?:runemastered|runeforged|cultivated|replica)\b/i.test(listing.baseType || '')) && listing.baseType];
      const labels = [...new Set(variants.filter(label=>typeof label==='string' && label))];
      if (labels.length) appendPriceAutoText(badges,'span',labels.join(' \u00b7 '),'purchase-badge muted');
      const buy = listing.isInstantBuyout === true;
      const gold = listingGoldFee(listing);
      appendPriceAutoText(badges,'span',buy ? 'Instant Buyout' + (gold ? ' \u00b7 ' + gold : '') : 'Whisper listing',
        'purchase-badge ' + (buy ? 'buyout' : 'muted'));
      if (buy && typeof listing.supplyNote === 'string') appendPriceAutoText(badges,'span',listing.supplyNote,'pill');
      const comparison = listing.priceFixRisk;
      if (!buy && typeof comparison?.belowInstantBuyout === 'boolean') {
        appendPriceAutoText(badges,'span',comparison.belowInstantBuyout ? 'Below 40% of instant buyout \u2014 not counted' :
          'Whisper listing \u2014 not counted in instant-buyout band','pill');
      }
      appendPriceAutoText(row,'span',listing.age,'muted');
      const actions = appendPriceAutoText(row,'span','','price-listing-actions');
      const open = appendPriceAutoText(actions,'button',url ? 'Open Trade \u2197' : 'Unavailable','btn btn-secondary btn-sm');
      open.type = 'button';
      open.disabled = !url;
      if (url) open.onclick = () => openOfficialPriceTradeUrl(url);
      attachPriceItemPreview(row,listing,url,actions);
    }
  } catch (err) {
    if (searchSeq !== state.priceSearchSeq || state.parsedItem !== searchedItem) return;
    clearTradeResults();
    $('price-search-status').textContent = `Trade error: ${err.message}`;
  } finally {
    if (searchSeq === state.priceSearchSeq) $('price-search-btn').disabled = false;
  }
}

// ==========================================
// CUSTOM REGEX FILTER CREATOR
// ==========================================
const MAX_SAVED_REGEXES = 10;

function buildRegexString(incList = state.regexInc, excList = state.regexExc) {
  const parts = [];
  if (incList.length) parts.push(`"${incList.map((i) => i.token).join('|')}"`);
  if (excList.length) parts.push(`"!${excList.map((e) => e.token).join('|')}"`);
  return parts.join(' ');
}

// 'a|(b|c) d' -> ['a', '(b|c) d']
function splitRegexTokens(text = '') {
  const tokens = [''];
  let depth = 0;
  for (const part of text.match(/\\.|\[(?:\\.|[^\]\\])*\]|[^]/g) || []) {
    if (part === '(') depth += 1;
    if (part === ')') depth -= 1;
    if (part === '|' && !depth) tokens.push('');
    else tokens[tokens.length - 1] += part;
  }
  const compounds = (window.POE2_REGEX_CATALOG || []).flatMap((cat) => cat.subgroups || [])
    .flatMap((sub) => sub.options || []).map((opt) => opt.token).filter((t) => t?.includes('|'))
    .sort((a, b) => b.length - a.length);
  const picks = [];
  for (let i = 0; i < tokens.length;) {
    const match = compounds.find((t) => tokens.slice(i, i + t.split('|').length).join('|') === t);
    picks.push(match || tokens[i]);
    i += match ? match.split('|').length : 1;
  }
  return picks.filter(Boolean);
}

// The builder takes over the picks of a saved regex, so that what it shows is also what "Save as Waystone Danger Filter"
// saves. A regex it cannot take apart is only shown.
const waystoneRegexToken = rule => /^\s*minus maximum\s*$/i.test(rule) ? 'maximum player resistances' : rule;
function translateSavedRegex(input) {
  const text = String(input || '').trim();
  const translate = rules => splitRegexTokens(rules).map(waystoneRegexToken).join('|');
  if (text.startsWith('!') && !text.includes('"')) return '"!' + translate(text.slice(1)) + '"';
  return text.replace(/"!([^"]*)"/g, (_, rules) => '"!' + translate(rules) + '"');
}
function loadSavedRegex(input) {
  const regex = translateSavedRegex(input);
  const toPicks = (part) => splitRegexTokens(part).map((token) => ({ label: token, token }));
  const inc = toPicks(/"([^!"][^"]*)"/.exec(regex)?.[1]);
  const exc = toPicks(/"!([^"]*)"/.exec(regex)?.[1]);
  const isReadable = buildRegexString(inc, exc) === regex;
  state.regexInc = isReadable ? inc : [];
  state.regexExc = isReadable ? exc : [];
  $('regex-limit-error').classList.toggle('hidden', regex.length <= 250);
  renderRegexOutputAndChips(regex);
  return regex;
}
function canCopyStashRegex(regex) {
  if (regex.length <= 250) return true;
  showToast('Regex Is Too Long', 'Remove a rule before copying. The stash search allows up to 250 characters.');
  return false;
}

function tryAddRegexToken(mode, item) {
  const list = mode === 'inc' ? state.regexInc : state.regexExc;
  if (list.some((x) => x.token === item.token)) {
    if (mode === 'inc') state.regexInc = state.regexInc.filter((x) => x.token !== item.token);
    else state.regexExc = state.regexExc.filter((x) => x.token !== item.token);
    $('regex-limit-error').classList.add('hidden');
    renderRegexOutputAndChips();
    return;
  }
  const nextInc = mode === 'inc' ? [...state.regexInc, item] : state.regexInc;
  const nextExc = mode === 'exc' ? [...state.regexExc, item] : state.regexExc;
  if (buildRegexString(nextInc, nextExc).length > 250) {
    $('regex-limit-error').classList.remove('hidden');
    return;
  }
  $('regex-limit-error').classList.add('hidden');
  state.regexInc = nextInc;
  state.regexExc = nextExc;
  renderRegexOutputAndChips();
}

function renderRegexOutputAndChips(str = buildRegexString()) {
  $('regex-output').value = str;
  const counter = $('regex-char-count');
  counter.textContent = `${str.length} / 250`;
  counter.style.color = str.length >= 230 ? '#ff8b87' : '';

  const chipsEl = $('regex-active-chips');
  chipsEl.innerHTML = '';
  for (const item of state.regexInc) {
    const c = document.createElement('span');
    c.className = 'chip';
    c.style.borderColor = '#5cb874';
    c.style.color = '#9df0b3';
    c.innerHTML = `+ ${escapeHtml(item.label)} (<code>${escapeHtml(item.token)}</code>) <button type="button">×</button>`;
    c.querySelector('button').onclick = () => { state.regexInc = state.regexInc.filter((x) => x.token !== item.token); $('regex-limit-error').classList.add('hidden'); renderRegexOutputAndChips(); };
    chipsEl.appendChild(c);
  }
  for (const item of state.regexExc) {
    const c = document.createElement('span');
    c.className = 'chip';
    c.style.borderColor = '#e05252';
    c.style.color = '#ffb4b4';
    c.innerHTML = `! ${escapeHtml(item.label)} (<code>${escapeHtml(item.token)}</code>) <button type="button">×</button>`;
    c.querySelector('button').onclick = () => { state.regexExc = state.regexExc.filter((x) => x.token !== item.token); $('regex-limit-error').classList.add('hidden'); renderRegexOutputAndChips(); };
    chipsEl.appendChild(c);
  }
}

function renderDangerFilterDropdown() {
  const sel = $('active-danger-filter-select');
  sel.innerHTML = '';
  const filters = state.clientConfig?.dangerFilters || [];
  const activeId = state.clientConfig?.activeDangerFilterId;
  for (const f of filters) {
    const opt = document.createElement('option');
    opt.value = f.id;
    opt.textContent = `${f.name} (${(f.rules || []).length} rules)`;
    if (f.id === activeId) opt.selected = true;
    sel.appendChild(opt);
  }
}

async function saveDangerFilters(patch) {
  let isSaved = true;
  try {
    await saveClientConfig(patch);
  } catch (err) {
    isSaved = false;
    showToast('Danger Filter Not Saved', err.message);
  }
  renderDangerFilterDropdown();
  recheckWaystone();
  return isSaved;
}

async function saveRegexFavorites(savedRegexes) {
  let isSaved = true;
  try {
    await saveClientConfig({ savedRegexes });
  } catch (err) {
    isSaved = false;
    showToast('Favorites Not Saved', err.message);
  }
  renderRegexCreator();
  return isSaved;
}

function renderRegexCreator() {
  renderDangerFilterDropdown();
  renderRegexOutputAndChips();

  const savedEl = $('regex-saved-list');
  savedEl.innerHTML = '';
  for (const [savedIndex, fav] of (state.clientConfig?.savedRegexes || []).entries()) {
    const c = document.createElement('span');
    c.className = 'chip';
    c.innerHTML = `<button type="button" title="Copy this regex and load it into the builder">★ ${escapeHtml(fav.name)}</button><button type="button" class="regex-saved-remove" title="Remove this favorite">×</button>`;
    c.querySelector('button').onclick = async () => {
      const currentRegex = loadSavedRegex(fav.regex ?? fav.pattern);
      if (currentRegex && canCopyStashRegex(currentRegex) && await copyText(currentRegex)) showToast('Saved Regex Copied', fav.name);
    };
    c.querySelector('.regex-saved-remove').onclick = () => {
      const list = state.clientConfig?.savedRegexes || [];
      const pattern = value => translateSavedRegex(value?.regex ?? value?.pattern);
      const same = row => row?.name === fav.name && pattern(row) === pattern(fav);
      const matches = list.map((row, i) => same(row) ? i : -1).filter(i => i !== -1);
      const index = same(list[savedIndex]) ? savedIndex : matches.length === 1 ? matches[0] : -1;
      if (index >= 0) return saveRegexFavorites(list.filter((_x, i) => i !== index));
    };
    savedEl.appendChild(c);
  }

  const acc = $('regex-catalog-accordion');
  const query = ($('regex-search-input')?.value || '').trim().toLowerCase();
  acc.innerHTML = '';
  const catalog = window.POE2_REGEX_CATALOG || [];

  let anyVisible = false;
  for (const cat of catalog) {
    const det = document.createElement('details');
    det.className = 'rx-cat';
    det.innerHTML = `<summary>${cat.icon} ${escapeHtml(cat.itemType)} ▾</summary>`;
    let catMatches = 0;

    for (const sub of cat.subgroups || []) {
      const matchingOpts = (sub.options || []).filter((opt) => {
        if (!query) return true;
        return `${cat.itemType} ${sub.name} ${opt.label} ${opt.token} ${opt.tip || ''}`.toLowerCase().includes(query);
      });
      if (!matchingOpts.length) continue;
      catMatches += matchingOpts.length;

      const subDet = document.createElement('details');
      subDet.className = 'rx-subcat';
      subDet.open = Boolean(query);
      subDet.innerHTML = `<summary>${escapeHtml(sub.name)} (${matchingOpts.length}) ▾</summary>`;

      const listDiv = document.createElement('div');
      listDiv.className = 'rx-option-list';
      for (const opt of matchingOpts) {
        const row = document.createElement('div');
        row.className = 'rx-option-row';
        row.innerHTML = `
          <div>
            <strong>${escapeHtml(opt.label)}</strong>
            <code>${escapeHtml(opt.token)}</code>
            <span class="muted small">· ${escapeHtml(opt.tip || '')}</span>
          </div>
          <div class="form-actions">
            <button type="button" class="btn btn-secondary btn-sm btn-add-inc">+ Include</button>
            <button type="button" class="btn btn-secondary btn-sm btn-add-exc">+ Danger (!)</button>
          </div>
        `;
        row.querySelector('.btn-add-inc').onclick = () => tryAddRegexToken('inc', opt);
        row.querySelector('.btn-add-exc').onclick = () => tryAddRegexToken('exc', opt);
        listDiv.appendChild(row);
      }
      subDet.appendChild(listDiv);
      det.appendChild(subDet);
    }

    if (catMatches > 0) {
      det.open = Boolean(query);
      acc.appendChild(det);
      anyVisible = true;
    }
  }

  if (!anyVisible) acc.innerHTML = `<div class="muted small">No regex options matched "${escapeHtml(query)}".</div>`;
}

// ==========================================
// KNOWLEDGE BASE
// ==========================================
async function loadKbList() {
  const isNewest = takeTicket('kb-list');
  const query = $('kb-search-input').value.trim();
  try {
    const data = await localFetch(query ? `/api/kb/search?q=${encodeURIComponent(query)}` : '/api/kb');
    if (!isNewest()) return;
    const entries = data.results || data.entries || [];
    const archivedChat = listArchivedAnswers();
    const filteredArchived = query
      ? archivedChat.filter((m) => `${m.question}\n${m.text || ''}`.toLowerCase().includes(query.toLowerCase()))
      : archivedChat;
    if (!query) $('kb-count-badge').textContent = entries.length + archivedChat.length;
    const list = $('kb-list');
    list.innerHTML = '';
    if (!entries.length && !filteredArchived.length) {
      list.innerHTML = '<div class="muted">No matching Knowledge Base entries or archived chats found.</div>';
      return;
    }
    for (const e of entries) {
      const card = document.createElement('div');
      card.className = 'list-card';
      card.innerHTML = `
        <div class="list-card-head">
          <span class="list-card-title">${escapeHtml(e.heading)}</span>
          <span class="pill">${escapeHtml(e.zone || e.sourceFile)}</span>
        </div>
        <div class="list-card-body">${renderCleanMarkdown(e.body)}</div>
      `;
      list.appendChild(card);
    }
    for (const m of filteredArchived) {
      const card = document.createElement('div');
      card.className = 'list-card';
      card.innerHTML = `
        <div class="list-card-head">
          <span class="list-card-title">📦 Archived Chat · ${escapeHtml(m.badge || 'PoE 2 AI')}</span>
          <span class="pill">${escapeHtml(m.ts ? new Date(m.ts).toLocaleDateString() : 'Archived')}</span>
        </div>
        ${m.question ? `<div class="muted small">You asked: ${escapeHtml(m.question)}</div>` : ''}
        <div class="list-card-body">${renderCleanMarkdown(m.text || '')}${renderGroundingHtml(m)}</div>
      `;
      list.appendChild(card);
    }
  } catch (err) {
    if (isNewest()) $('kb-list').innerHTML = `<div class="muted">Error loading Knowledge Base: ${escapeHtml(err.message)}</div>`;
  }
}

// ==========================================
// SETTINGS TAB
// ==========================================
function fillEditorRows(id, rows, toHtml) {
  if (isEdited(id)) return;
  $(id).innerHTML = (rows || []).map((entry) => `<div class="mini-editor-row">${toHtml(entry)}</div>`).join('');
}

// The rows of an editor, each as the texts of its fields.
function readEditorRows(id) {
  return [...$(id).querySelectorAll('.mini-editor-row')].map((row) => [...row.querySelectorAll('input')].map((el) => el.value.trim()));
}

function readReplyEditor() {
  return readEditorRows('whisper-replies-editor').map(([label, template]) => ({ label, template }));
}

function renderSettingsEditors(c) {
  fillEditorRows('quick-hotkeys-editor', c.quickChatHotkeys, (h) => `
    <input type="text" class="qhk-key" value="${escapeHtml(h.key || '')}" placeholder="F5" />
    <input type="text" class="qhk-cmd" value="${escapeHtml(h.command || '')}" placeholder="/hideout, /deaths, /remaining..." />`);
  fillEditorRows('whisper-replies-editor', c.whisperOptions?.replies, (r) => `
    <input type="text" class="wr-label" value="${escapeHtml(r.label || '')}" placeholder="Button" />
    <input type="text" class="wr-tpl" value="${escapeHtml(r.template || '')}" placeholder="@{sender} 1 min!" />`);
}

// Slim Mode stands for "Manual only" in the Build Lab and turns off Auto-Pause. The player's own choices are kept and come back afterwards.
// Settings ("set") and the Starter Guide ("tut") each have both controls.
function showLabMode(prefix) {
  const labMode = $(`${prefix}-pob-lab-mode`);
  const isSlim = $(`${prefix}-slim-mode`).checked;
  labMode.disabled = isSlim;
  labMode.value = isSlim ? 'manual' : labMode.dataset.own;
  if (prefix === 'set') {
    const autoPause = $('set-auto-pause');
    if (autoPause) {
      autoPause.disabled = isSlim;
      autoPause.checked = isSlim ? false : (autoPause.dataset.own !== '0');
      autoPause.title = isSlim ? 'Disabled while Slim Mode is on' : '';
    }
    const skipTown = $('set-skip-pause-town');
    if (skipTown) skipTown.disabled = isSlim;
    const pauseKey = $('set-pause-key');
    if (pauseKey) pauseKey.disabled = isSlim;
  }
}

function fillSlimMode(prefix) {
  const c = state.clientConfig || {};
  const labMode = $(`${prefix}-pob-lab-mode`);
  const notEdited = (id) => typeof isEdited !== 'function' || !isEdited(id);
  if (notEdited(labMode.id)) labMode.dataset.own = (c.slimMode ? c.ownPobLabAutoMode : c.pobLabAutoMode) || 'town';
  if (prefix === 'set') {
    const autoPause = $('set-auto-pause');
    if (autoPause && notEdited('set-auto-pause')) autoPause.dataset.own = c.autoPauseOnOpen !== false ? '1' : '0';
  }
  fillField(`${prefix}-slim-mode`, Boolean(c.slimMode));
  showLabMode(prefix);
}

function readSlimMode(prefix) {
  const labMode = $(`${prefix}-pob-lab-mode`);
  return { slimMode: $(`${prefix}-slim-mode`).checked, pobLabAutoMode: labMode.value || labMode.dataset.own, ownPobLabAutoMode: labMode.dataset.own };
}

function applySlimModeConfig() {
  const enabled = Boolean(state.clientConfig?.slimMode);
  document.body.classList.toggle('slim-mode', enabled);
  for (const prefix of ['tut', 'set']) fillSlimMode(prefix);
  buildAdvisor?.onSlimModeChanged?.();
  if (typeof window !== 'undefined') window.POE2_TRADE_ADVISER?.onSlimModeChanged?.(enabled);
}

function fillTradeBrowsers(savedId = 'system') {
  const sel = $('set-trade-browser');
  const wanted = isEdited('set-trade-browser') ? sel.value : savedId;
  const opts = [
    { value: 'system', label: 'Normal Default Browser (Recommended)' },
    { value: 'in-overlay', label: 'Inside PoE2 Companion Window (Sign in once, stays on top)' },
    { value: 'auto-popup', label: 'Floating Browser Popup (Auto-Detect Chrome/Edge/Brave)' },
    ...(state.tradeBrowsers || []).map((b) => ({ value: b.id, label: b.supportsAppPopup ? `${b.name} (Floating Popup)` : `${b.name} (Window)` })),
  ];
  // Until the browsers of this PC are known, the saved one has no name.
  if (!state.tradeBrowsers && !opts.some((o) => o.value === wanted)) opts.push({ value: wanted, label: 'The browser you chose' });
  sel.innerHTML = opts.map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('');
  sel.value = opts.some((o) => o.value === wanted) ? wanted : 'system';
}

// Shows what is saved, except in fields the player is changing.
function fillSettingsForm() {
  const c = state.clientConfig || {};
  renderAutoCharacterStrip();
  renderSettingsEditors(c);

  fillField('set-build-card', c.buildCard || '');
  fillField('set-client-log', c.clientLogPath || '');
  fillField('set-poe2-league', state.hubSettings?.poe2League || 'Conquerors of Wraeclast');
  fillField('set-only-in-poe2', c.onlyShowInPoe2 !== false);
  fillField('set-autostart-poe2', Boolean(c.autoStartWithPoe2));
  $('set-autostart-poe2').disabled = c.autoStartSupported === false;
  fillField('set-trade-autoclose', c.autoCloseTradePopup !== false);
  fillField('set-trade-browser-only', state.hubSettings?.tradeBrowserOnlyMode === true);
  fillSlimMode('set');
  fillField('set-autoclose-pob', Boolean(c.autoClosePobAfterImport));
  fillTradeBrowsers(c.tradeBrowser);
  fillField('set-auto-check-updates-and-guides', c.autoCheckUpdatesAndGuides !== false);
  fillField('set-auto-pause', c.autoPauseOnOpen !== false);
  if ($('set-auto-pause') && (typeof isEdited !== 'function' || !isEdited('set-auto-pause'))) $('set-auto-pause').dataset.own = c.autoPauseOnOpen !== false ? '1' : '0';
  fillField('set-skip-pause-town', c.skipPauseInTown !== false);
  fillField('set-pause-key', c.pauseKey === 'p' ? 'p' : 'esc');
  if (typeof showLabMode === 'function') showLabMode('set');
  fillHotkeyFields();
  fillField('set-zone-enabled', c.zoneGuideOptions?.enabled !== false);
  fillField('set-zone-automin', Boolean(c.zoneGuideOptions?.autoMinimizeInTown));
  fillField('set-zone-campaign', c.zoneGuideOptions?.showCampaignGuide !== false);
  fillField('set-zone-rewards', c.zoneGuideOptions?.showRewardsAdvisor !== false);
  fillField('set-zone-exits', c.zoneGuideOptions?.showExitTips !== false);
  fillField('set-zone-boss', c.zoneGuideOptions?.showBossTips !== false);
  fillField('set-whisper-enabled', c.whisperOptions?.enabled !== false);
  fillField('set-whisper-trade-only', Boolean(c.whisperOptions?.tradeOnly));
  fillField('set-voice-tldr', Boolean(c.voiceTldrEnabled));
}

async function populateSettingsForm() {
  // The form is complete at once, because it can be saved at once. Looking for browsers can take a while.
  fillSettingsForm();
  try {
    adoptClientConfig(await api.getClientConfig());
    fillSettingsForm();
    state.tradeBrowsers = (await api.getTradeBrowsers())?.browsers || [];
    fillTradeBrowsers(state.clientConfig?.tradeBrowser);
  } catch { /* what is known stays */ }
}

// ==========================================
// INIT & EVENT WIRING
// ==========================================
// What fails in the background is tried again, each time after a longer wait. An app that starts together with Windows
// can be faster than the network.
const retryDelays = new Map();
function retryLater(task) {
  const delayMs = retryDelays.get(task) || 60 * 1000;
  retryDelays.set(task, Math.min(delayMs * 2, 60 * 60 * 1000));
  setTimeout(() => task(), delayMs);
}

// Gets newer guide data from GitHub, so that they need no new version of the app.
function syncGuideQuietly() {
  if (state.clientConfig?.autoCheckUpdatesAndGuides !== false) {
    localFetch('/api/campaign/sync', { method: 'POST' })
      .then(() => populatePreviewZonesDropdown())
      .catch(() => retryLater(syncGuideQuietly));
  }
}

const HOTKEY_FIELDS = {
  priceCheck: 'set-price-check-hotkey',
  itemAsk: 'set-item-ask-hotkey',
  screenAsk: 'set-screen-ask-hotkey',
  bothAsk: 'set-both-ask-hotkey',
};

function isOwnHotkey(action) {
  const c = state.clientConfig || {};
  if (action === 'priceCheck') return Boolean(c.priceCheckHotkeyCustomized);
  return Boolean(c.askHotkeysCustomized?.[action] || (c.hotkeys?.[action] && c.hotkeys[action] !== DEFAULT_HOTKEYS[action]));
}

// The value that stands for the saved key in Settings. Ask keys can be left to the app, which is ''.
function getHotkeyFieldValue(action) {
  if (action === 'priceCheck') return getEffectiveHotkey('priceCheck');
  return isOwnHotkey(action) ? state.clientConfig.hotkeys[action] : '';
}

function explainPriceKey() {
  const key = getEffectiveHotkey('priceCheck');
  if (isOwnHotkey('priceCheck') || !['F2', DEFAULT_HOTKEYS.priceCheck].includes(key)) return 'You chose this key yourself, so it does not change on its own.';
  if (key === 'F2') return 'It is F2 instead of Ctrl+D because of WASD movement in PoE 2.';
  return state.clientConfig?.poe2WasdDetected === true
    ? 'WASD movement is on in PoE 2, but F2 is already in use, so this key stays.'
    : 'If you turn on WASD movement in PoE 2, it changes to F2, unless F2 is already in use.';
}

function fillHotkeyFields() {
  for (const [action, id] of Object.entries(HOTKEY_FIELDS)) {
    const select = $(id);
    const options = Array.from(select.options || []);
    const value = getHotkeyFieldValue(action);
    const automatic = options.find((o) => o.value === '');
    if (automatic) automatic.textContent = value ? 'Automatic' : `Automatic (${getHotkeyDisplay(action)})`;
    if (!options.some((o) => o.value === value)) {
      const own = document.createElement('option');
      own.value = value;
      own.textContent = `${formatHotkey(value)} (Custom)`;
      select.appendChild(own);
    }
    fillField(id, value);
  }
  $('set-price-check-wasd-hint').textContent = explainPriceKey();
  const problems = state.clientConfig?.hotkeyErrors || [];
  $('hotkey-problems').textContent = problems.join('\n');
  $('hotkey-problems').classList.toggle('hidden', !problems.length);
}

// Shows the keys that really work, wherever the page names one.
function syncHotkeyUi() {
  document.querySelectorAll('.price-hotkey-display').forEach((el) => { el.textContent = getHotkeyDisplay('priceCheck'); });
  document.querySelectorAll('[data-hotkey]').forEach((el) => { el.textContent = getHotkeyDisplay(el.dataset.hotkey); });
  document.querySelectorAll('[data-hotkey-title]').forEach((el) => { el.title = nameHotkeys(el.dataset.hotkeyTitle); });
  fillHotkeyFields();
  showWasdKeyNotice();
}

// Tells a player once that WASD movement made the app pick other keys. It waits for a window, or it would be missed.
let isWasdNoticeShown = false;
function showWasdKeyNotice() {
  const c = state.clientConfig || {};
  if (!c.wasdAutoSwitchedNoticePending || c.poe2WasdDetected !== true) isWasdNoticeShown = false;
  else if ((state.modalOpen || state.tutorialOpen) && !isWasdNoticeShown) {
    const names = { priceCheck: 'Price Check', itemAsk: 'Ask Item', screenAsk: 'Ask Screen', bothAsk: 'Ask Both' };
    const changed = Object.keys(names).filter((action) => !isOwnHotkey(action) && getEffectiveHotkey(action) !== DEFAULT_HOTKEYS[action]);
    if (!changed.length) return;
    isWasdNoticeShown = true;
    showToast('Other Keys Because of WASD Movement', `The usual ones would get in your way. From now on: ${changed.map((action) => `${names[action]} ${getHotkeyDisplay(action)}`).join(', ')}. You can change them in Settings.`);
    saveClientConfig({ wasdAutoSwitchedNoticePending: false }).catch(() => {});
  }
}

function updateLegalState(response) {
  if (response?.config) {
    adoptClientConfig(response.config);
    state.legalStatus = {
      ...state.legalStatus,
      accepted: Boolean(response.config.legalAcceptance?.accepted),
      acceptance: response.config.legalAcceptance,
      jitSeen: response.config.jitSeen || {},
    };
  }
}

function legalModalVisible(id) {
  const modal = $(id);
  return Boolean(modal && !modal.classList.contains('hidden'));
}

let legalDocumentTrigger = null;
let legalDocumentRequest = 0;
function closeLegalDocument() {
  legalDocumentRequest += 1;
  $('legal-document-modal').classList.add('hidden');
  legalDocumentTrigger?.focus();
}
function wireLegalDocuments() {
  document.querySelectorAll('[data-legal-doc]').forEach((button) => {
    button.addEventListener('click', async () => {
      legalDocumentTrigger = button;
      const kind = button.dataset.legalDoc;
      const request = ++legalDocumentRequest;
      $('legal-document-title').textContent = button.textContent;
      $('legal-document-text').textContent = 'Loading bundled document...';
      $('legal-document-modal').classList.remove('hidden');
      $('legal-document-close-btn').focus();
      try {
        const doc = await api.getLegalDocument(kind);
        if (!doc?.ok) throw new Error('Bundled document unavailable.');
        if (request !== legalDocumentRequest) return;
        $('legal-document-title').textContent = doc.title;
        $('legal-document-text').textContent = doc.text;
      } catch {
        if (request === legalDocumentRequest) $('legal-document-text').textContent = 'Could not read the bundled document. Please reinstall the current release.';
      }
    });
  });
  $('legal-document-close-btn').addEventListener('click', closeLegalDocument);

  // The clickwrap is the only interactive surface before acceptance.
  document.addEventListener('keydown', (event) => {
    const active = legalModalVisible('legal-document-modal') ? $('legal-document-modal')
      : legalModalVisible('legal-welcome-modal') ? $('legal-welcome-modal') : null;
    if (!active) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (active.id === 'legal-document-modal') closeLegalDocument();
      return;
    }
    if (event.key === 'Tab') {
      const controls = [...active.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]')];
      const first = controls[0], last = controls[controls.length - 1];
      if (!controls.includes(document.activeElement) || (event.shiftKey && document.activeElement === first) ||
          (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
  }, true);
}

async function requireLegalAcceptance() {
  state.legalStatus = await api.getLegalStatus();
  if (state.legalStatus.accepted) return;
  const modal = $('legal-welcome-modal');
  if (state.legalStatus.acceptance?.termsVersion) {
    $('legal-welcome-title').textContent = 'Updated PoE2 Companion Terms';
  }
  const checkbox = $('legal-accept-checkbox');
  const accept = $('legal-accept-btn');
  const decline = $('legal-decline-btn');
  const status = $('legal-welcome-status');
  checkbox.checked = false;
  accept.disabled = true;
  const decision = new Promise((resolve) => {
    checkbox.onchange = () => { accept.disabled = !checkbox.checked; };
    accept.onclick = async () => {
      if (!checkbox.checked) return;
      checkbox.disabled = accept.disabled = decline.disabled = true;
      status.textContent = 'Saving your acceptance...';
      try {
        const result = await api.acceptLegalTerms(true);
        if (!result?.ok) throw new Error(result?.error || 'Acceptance could not be saved.');
        updateLegalState(result);
        modal.classList.add('hidden');
        resolve();
      } catch (error) {
        status.textContent = error.message;
        checkbox.disabled = decline.disabled = false;
        accept.disabled = !checkbox.checked;
      }
    };
    decline.onclick = () => api.declineLegalTerms();
  });
  modal.classList.remove('hidden');
  await api.showLegalWelcome();
  checkbox.focus();
  await decision;
}

async function init() {
  wireLegalDocuments();
  await requireLegalAcceptance();
  state.apiBase = await api.getLocalApiUrl();
  if (api.getLocalApiToken) state.localApiToken = await api.getLocalApiToken();
  adoptClientConfig(await api.getClientConfig());
  syncHotkeyUi();
  applySlimModeConfig();
  await readAppVersion();
  const footerVerEl = $('overlay-footer-version');
  if (footerVerEl && state.appVersion) footerVerEl.textContent = `PoE2 Companion v${state.appVersion}`;
  state.autoCharacter = state.clientConfig.autoCharacter || null;
  state.autoCharacterUnverified = !state.autoCharacter || state.autoCharacter.identityConfirmed === false;
  try { state.characterSeen = localStorage.getItem(CHARACTER_SEEN_STORAGE_KEY) === '1'; } catch { /* ignore */ }
  if (state.autoCharacter?.name) noteCharacterSeen();
  applyHudLayout();
  // The overlay moves along when the game goes to another monitor.
  window.addEventListener('resize', () => applyHudLayout());
  renderAutoCharacterStrip();
  initDragAndResize();
  // First of all listeners, so that everything else already knows which field the player changed.
  for (const type of ['input', 'change']) document.addEventListener(type, (e) => markEdited(e.target), true);
  document.querySelectorAll('[data-discard]').forEach((btn) => btn.addEventListener('click', () => {
    clearEdits($(btn.dataset.discard));
    if (btn.dataset.discard === 'settings-form') fillSettingsForm();
    else fillAiSetup();
  }));
  if (typeof window.createTradeAdviser === 'function' && window.poe2TradeAdviser) {
    window.POE2_TRADE_ADVISER = window.createTradeAdviser({
      document, api:window.poe2TradeAdviser,
      getLeague: getTradeAdviserLeague,
      saveLocalExport: ({text,filename}) => {
        if (typeof text !== 'string' || !/^exchange-fill-log\.(?:json|csv)$/.test(filename)) return false;
        const file=new Blob([text],{type:filename.endsWith('.csv')?'text/csv;charset=utf-8':'application/json;charset=utf-8'});
        const href=URL.createObjectURL(file);
        const link=document.createElement('a');
        link.href=href;
        link.download=filename;
        document.body.append(link);
        try{link.click();}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(href),1000);}
        return true;
      },
    });
    window.POE2_TRADE_ADVISER.init();
  }
  if (typeof window.createGuidedCraftHelper === 'function') {
    window.POE2_CRAFT_HELPER = window.createGuidedCraftHelper({ document, craftApi:window.poe2Craft,
      readClipboard: () => api.readClipboard(),
      copyClipboard: async text => (await api.copyClipboard(text)) === false ? false : true,
      storage:window.localStorage,
      getLeague: () => state.hubSettings?.poe2League || 'Conquerors of Wraeclast',
      getCraftPriceSnapshot: ({ league, manualAction }) => window.poe2Craft?.ratesV2?.({ league, manualAction }),
    });
    window.POE2_CRAFT_HELPER.init();
    if (typeof window !== 'undefined') {
      window.poe2Craft?.onHotkeyCapture?.(payload => {
        openModal('craft');
        window.POE2_CRAFT_HELPER?.onHotkeyCapture?.(payload);
      });
    }
  }
  if (typeof window.createBuildAdvisor === 'function') {
    buildAdvisor = window.createBuildAdvisor({
      api,
      state,
      hubFetch: localFetch,
      resistanceAct, localModelAvailable, savedLocalCatalog,
      showToast,
      copyText, addMessageCopyButtons,
      renderCleanMarkdown,
      renderGroundingHtml,
      onSavedBuildLoaded: () => {
        renderGuideTabIfOpen();
        void adoptFirstBuildVerisium(getLoadedBuildCharacterName());
        syncAskCoachWithBuild();
      },
    });
    buildAdvisor.init();
  }

  try {
    const [pRes, sRes] = await Promise.all([localFetch('/api/providers'), refreshHubSettings()]);
    state.providers = pRes.providers || [];
    updateActiveProviderPill();
    syncInlineBuildCouncilControls();
    // With a direct API key no question goes to a folder, so there is nothing to act on.
    const folderProblems = sRes.settings?.aiMode === 'api' ? [] : (sRes.agentInboxWarnings || []);
    if (folderProblems.length) {
      showToast('Agent Inbox Problem', `${folderProblems[0].message}${folderProblems.length > 1 ? ' Open AI Setup to see the other problems.' : ''}`);
    }
  } catch { /* ignore */ }

  if (!state.clientConfig?.slimMode) loadKbList();
  await populatePreviewZonesDropdown();
  connectLocalEventStream();
  syncGuideQuietly();

  $('active-provider-pill').addEventListener('click', () => switchTab('aiSetup'));
  document.querySelectorAll('.tab-btn').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  $('beta-feedback-jump-btn')?.addEventListener('click', () => $('open-feedback-btn')?.click());
  $('close-btn').addEventListener('click', () => closeModal());
  $('open-feedback-btn').addEventListener('click', async () => {
    const ver = await readAppVersion();
    openPublicFeedbackReviewModal({
      kind: 'suggestion',
      area: 'overlay',
      severity: 'low',
      title: 'Idea / Feedback',
      detail: `**App Version:** ${ver ? `v${ver}` : 'Unknown'}\n**Current Zone:** ${state.currentZone || 'Unknown'}\n\n### Idea or Bug Description\nDescribe your suggestion or issue here...`,
    });
  });
  function toggleZoneHudMinimize() {
    const currentlyMinimized = state.zoneHudManualMinimized || state.zoneHudAutoMinimized;
    const nextMinimized = !currentlyMinimized;
    state.zoneHudManualMinimized = nextMinimized;
    state.zoneHudAutoMinimized = false;
    state.zoneHudPanelOverride = false;
    const key = zoneContextKey(state.currentZone);
    if (state.clientConfig) {
      state.clientConfig.zoneGuideOptions = {
        ...(state.clientConfig.zoneGuideOptions || {}),
        [key]: nextMinimized,
      };
    }
    if (typeof saveClientConfig === 'function') {
      Promise.resolve(saveClientConfig({ zoneGuideOptions: { [key]: nextMinimized } })).catch(() => {});
    }
    applyHudLayout();
  }

  $('modal-shell').addEventListener('mousedown', (e) => {
    if (e.target !== $('modal-shell') || e.button !== 0) return;
    const vTabEl = $('zone-vertical-tab');
    if (vTabEl && !vTabEl.classList.contains('hidden')) {
      const vr = $('widget-zoneGuide')?.getBoundingClientRect();
      if (vr && vr.width > 0 && e.clientX >= vr.left && e.clientX <= vr.right && e.clientY >= vr.top && e.clientY <= vr.bottom) {
        e.stopPropagation();
        toggleZoneHudMinimize();
        return;
      }
    }
    const minEl = $('zone-minimize-btn');
    if (minEl) {
      const mr = minEl.getBoundingClientRect();
      if (mr.width > 0 && e.clientX >= mr.left && e.clientX <= mr.right && e.clientY >= mr.top && e.clientY <= mr.bottom) {
        e.stopPropagation();
        toggleZoneHudMinimize();
        return;
      }
    }
    for (const [btnId, delta] of [['zone-step-prev-btn', -1], ['zone-step-next-btn', 1]]) {
      const el = $(btnId);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
        e.stopPropagation();
        nudgeQuestStep(delta);
        return;
      }
    }
    // The document-level transparent-window failsafe must not send a second
    // dismissal and invalidate this click's pending focus return.
    e.stopPropagation();
    e.preventDefault();
    if (e.isTrusted && state.modalOpen) {
      const point = Number.isFinite(e.screenX) && Number.isFinite(e.screenY)
        ? { x: Math.round(e.screenX), y: Math.round(e.screenY) }
        : null;
      void api.dismissBackdrop?.(point).catch(() => {});
    }
  });
  $('tutorial-shell').addEventListener('mousedown', (e) => { if (e.target === $('tutorial-shell')) closeTutorial(true); });

  // Tutorial wiring
  const slides = window.POE2_TUTORIAL_SLIDES || [];
  const isLastSlide = () => state.tutorialSlideIdx === slides.length - 1;
  function renderTutorialSlide() {
    const slide = slides[state.tutorialSlideIdx];
    if (!slide) return;
    const subKey = (s) => nameHotkeys(String(s || '').replace('{{WASD_KEY_NOTE}}', ` <em>(${explainPriceKey()})</em>`), escapeHtml);
    $('tut-title').textContent = nameHotkeys(slide.title);
    $('tut-subtitle').textContent = nameHotkeys(slide.subtitle);
    const isP1 = state.tutorialSlideIdx === 0;
    $('tut-page1-prefs-wrap').classList.toggle('hidden', !isP1);
    if (isP1) fillTutorialChoices();
    const vis = $('tut-visual');
    vis.innerHTML = subKey(slide.svg || '');
    vis.classList.toggle('hidden', !slide.svg);
    $('tut-bullets').innerHTML = (slide.bullets || []).map((b) => `<li>${subKey(b)}</li>`).join('');
    const actWrap = $('tut-action-wrap');
    if (slide.actionButton) {
      $('tut-action-btn').textContent = slide.actionButton.label;
      $('tut-action-btn').dataset.action = slide.actionButton.id;
      actWrap.classList.remove('hidden');
    } else {
      actWrap.classList.add('hidden');
    }
    $('tut-prev-btn').classList.toggle('hidden', state.tutorialSlideIdx === 0);
    $('tut-skip-btn').classList.toggle('hidden', isLastSlide());
    $('tut-arrow-left').disabled = state.tutorialSlideIdx === 0;
    $('tut-arrow-right').disabled = isLastSlide();
    $('tut-page-label').textContent = `${state.tutorialSlideIdx + 1} / ${slides.length}`;
    $('tut-next-btn').textContent =
      state.tutorialSlideIdx === 0 ? 'Start Tutorial →'
        : isLastSlide() ? 'Finish & Start Playing!' : 'Next →';

    const dots = $('tut-dots');
    dots.innerHTML = '';
    slides.forEach((_s, idx) => {
      const d = document.createElement('span');
      d.className = `tut-dot ${idx === state.tutorialSlideIdx ? 'active' : ''}`;
      d.onclick = () => showTutorialSlide(idx);
      dots.appendChild(d);
    });
  }

  function showTutorialSlide(idx) {
    if (!slides[idx]) return;
    state.tutorialSlideIdx = idx;
    renderTutorialSlide();
  }

  function openTutorial(startIdx = 0) {
    closeModal(true);
    if (state.hudEditMode) setHudEditMode(false);
    state.tutorialOpen = true;
    state.isGuideUnfinished = false;
    state.tutorialSlideIdx = startIdx;
    $('tutorial-shell').classList.remove('hidden');
    api.setInteractive(true);
    renderTutorialSlide();
  }

  function fillTutorialChoices() {
    $('tut-autostart-poe2').disabled = state.clientConfig.autoStartSupported === false;
    $('tut-autostart-poe2').checked = Boolean(state.clientConfig?.autoStartWithPoe2) !== Boolean(state.clientConfig?.autoStartPending);
    fillSlimMode('tut');
    syncTutorialAiMode();
  }

  // Every choice on page 1 is saved at once, so turning the page cannot lose it.
  async function saveTutorialChoice(patch) {
    try {
      const saved = await saveClientConfig(patch);
      if (saved.autoStartFailed) showToast('Auto-Start Pending', 'Windows could not apply Auto-Start. Check Startup Apps and permissions. The app will retry.');
    } catch (err) {
      showToast('Setting Not Saved', err.message);
    }
    applySlimModeConfig();
    fillTutorialChoices();
  }

  function syncTutorialAiMode() {
    const isApi = state.hubSettings?.aiMode === 'api';
    if ($('tut-ai-mode-agent')) $('tut-ai-mode-agent').checked = !isApi;
    if ($('tut-ai-mode-api')) $('tut-ai-mode-api').checked = isApi;
    $('tut-ai-agent-info')?.classList.toggle('hidden', isApi);
    $('tut-ai-api-info')?.classList.toggle('hidden', !isApi);
  }

  async function saveTutorialAiMode(aiMode) {
    try {
      await saveHubSettings({ aiMode });
    } catch (err) {
      showToast('AI Mode Not Changed', err.message);
    }
    syncTutorialAiMode();
  }

  async function closeTutorial(markSeen = true) {
    state.tutorialOpen = false;
    $('tutorial-shell').classList.add('hidden');
    // Another window that opens instead keeps the mouse.
    if (!state.modalOpen && !state.hudEditMode) api.setInteractive(false);
    if (!markSeen || state.clientConfig?.hasSeenTutorial) return;
    try {
      await saveClientConfig({ hasSeenTutorial: true });
    } catch { /* the guide opens once more at the next start */ }
  }

  // The guide gives way when the player goes elsewhere. Only its last page counts as having read it.
  function interruptTutorial() {
    state.isGuideUnfinished = !isLastSlide();
    closeTutorial(isLastSlide());
  }
  closeStarterGuide = () => {
    if (state.tutorialOpen) interruptTutorial();
    if (state.isGuideUnfinished) showToast('Starter Guide Closed', 'Open it again with the ? Guide button in the main window.');
    state.isGuideUnfinished = false;
  };

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (closePriceItemPreviewIfPinned()) { e.preventDefault(); e.stopPropagation(); return; }
      if ($('feedback-review-modal') && !$('feedback-review-modal').classList.contains('hidden')) {
        closeFeedbackReviewModal();
      } else if (state.tutorialOpen) closeTutorial(true);
      else if (state.hudEditMode) setHudEditMode(false);
      else if (state.modalOpen) closeModal();
    } else if (state.tutorialOpen && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      // In a list or a group of options these keys change the option.
      if (e.target?.matches?.('select, input[type="radio"]')) return;
      showTutorialSlide(state.tutorialSlideIdx + (e.key === 'ArrowRight' ? 1 : -1));
    }
  });

  $('open-tutorial-btn').addEventListener('click', () => openTutorial(0));
  $('tut-close-btn').addEventListener('click', () => closeTutorial(true));
  $('tut-skip-btn').addEventListener('click', () => closeTutorial(true));
  $('tut-prev-btn').addEventListener('click', () => showTutorialSlide(state.tutorialSlideIdx - 1));
  $('tut-arrow-left').addEventListener('click', () => showTutorialSlide(state.tutorialSlideIdx - 1));
  $('tut-arrow-right').addEventListener('click', () => showTutorialSlide(state.tutorialSlideIdx + 1));
  $('tut-next-btn').addEventListener('click', async () => {
    if (!isLastSlide()) {
      showTutorialSlide(state.tutorialSlideIdx + 1);
      return;
    }
    await closeTutorial(true);
    showToast('Ready to Play!', `Press ${getHotkeyDisplay('priceCheck')} anytime to open, or set up your AI key in AI Setup.`);
  });
  $('tut-action-btn').addEventListener('click', () => {
    const act = $('tut-action-btn').dataset.action;
    if (act === 'try-hud-edit') setHudEditMode(true);
    else if (act === 'open-ai-setup') openModal('aiSetup');
  });
  for (const prefix of ['set', 'tut']) {
    $(`${prefix}-slim-mode`).addEventListener('change', () => showLabMode(prefix));
    $(`${prefix}-pob-lab-mode`).addEventListener('change', (e) => { e.target.dataset.own = e.target.value; });
  }
  $('set-auto-pause')?.addEventListener('change', (e) => {
    if (!$('set-slim-mode')?.checked) e.target.dataset.own = e.target.checked ? '1' : '0';
  });
  for (const id of ['tut-slim-mode', 'tut-pob-lab-mode']) $(id).addEventListener('change', () => saveTutorialChoice(readSlimMode('tut')));
  $('tut-autostart-poe2').addEventListener('change', (e) => saveTutorialChoice({ autoStartWithPoe2: e.target.checked }));
  $('tut-ai-mode-agent')?.addEventListener('change', () => saveTutorialAiMode('agent-inbox'));
  $('tut-ai-mode-api')?.addEventListener('change', () => saveTutorialAiMode('api'));
  $('tut-copy-agent-prompt-btn')?.addEventListener('click', async () => {
    // The guide does not ask which agent the player has, so the prompt has no tip for a certain one.
    if (!(await copyMainAgentPrompt(null))) return;
    flashButtonFeedback($('tut-copy-agent-prompt-btn'), '✓ Setup Prompt Copied!');
    showToast('Agent Setup Prompt Copied!', 'Paste it into your AI agent (Antigravity, Claude Code, Codex CLI, Gemini CLI, Cursor) to wire up automatically.');
  });
  $('tut-open-aisetup-agent-btn')?.addEventListener('click', () => openModal('aiSetup'));
  $('tut-open-aisetup-api-btn')?.addEventListener('click', () => openModal('aiSetup'));
  document.querySelectorAll('.free-ai-key-link').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.url) openExternalLink(btn.dataset.url);
    });
  });
  api.onOpenTutorial(() => openTutorial(0));

  // HUD Edit Mode, Zone Step Nudges & PoE2 Guide Tab (fire on mousedown so 1st click works immediately without stealing focus!)
  $('zone-step-prev-btn').addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    nudgeQuestStep(-1);
  });
  $('zone-step-next-btn').addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    nudgeQuestStep(1);
  });
  $('zone-minimize-btn').addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleZoneHudMinimize();
  });
  $('zone-vertical-tab')?.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleZoneHudMinimize();
  });
  const handleBossHudTrigger = (target) => {
    const btn = target?.closest?.('[data-boss-action]');
    if (!btn) return false;
    const action = btn.dataset.bossAction;
    if (action === 'toggle-drawer') {
      state.bossHudDrawer.open = !state.bossHudDrawer.open;
      if (!state.bossHudDrawer.open) state.bossHudDrawer.openAttackId = '';
      renderZoneGuideWidget();
      return true;
    }
    if (action === 'toggle-attack') {
      const id = btn.dataset.attackId || '';
      state.bossHudDrawer.openAttackId = state.bossHudDrawer.openAttackId === id ? '' : id;
      renderZoneGuideWidget();
      return true;
    }
    return false;
  };
  $('zone-widget-body')?.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const btn = e.target?.closest?.('[data-boss-action]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    handleBossHudTrigger(btn);
  });
  $('zone-widget-body')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const btn = e.target?.closest?.('[data-boss-action]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    handleBossHudTrigger(btn);
  });
  $('zone-dialogue-warn-toggle')?.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    $('zone-dialogue-warn-detail')?.classList.toggle('hidden');
    if (typeof reconcileHudHoverPassthrough === 'function') reconcileHudHoverPassthrough();
  });
  $('zone-dialogue-recheck-btn')?.addEventListener('mousedown', async (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const btn = e.currentTarget;
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = '⏳ Checking...';
    try {
      const st = await refreshVerisiumDialogueStatus({ rerender: true });
      if (st?.enabled === true) {
        showToast('✅ Dialogue Logging is ON!', 'Quest completions & Verisium Runestones will now track automatically.');
      } else if (st?.enabled === false) {
        showToast('Still OFF in PoE 2', 'Go to PoE 2 Options → UI → Chat → Output Dialogue to Chat (ON), click Save, then Re-check.');
      } else {
        showToast('Could Not Read PoE 2 Config', 'Verify Options → UI → Chat → Output Dialogue to Chat (ON) directly in PoE 2.');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });
  $('zone-dialogue-dismiss-btn')?.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    state.zoneDialogueWarningHidden = true;
    renderZoneDialogueWarning();
  });
  document.addEventListener('click', (e) => {
    const extBtn = e.target?.closest?.('[data-open-external]');
    if (!extBtn) return;
    const url = String(extBtn.dataset.openExternal || '').trim();
    if (/^https?:\/\//i.test(url)) {
      e.preventDefault();
      openExternalLink(url);
    }
  });
  document.querySelectorAll('.guide-subtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.guideSubTab = btn.dataset.guideSub;
      document.querySelectorAll('.guide-subtab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderPoE2GuideView();
      if (state.guideSubTab === 'verisium') refreshVerisiumDialogueStatus({ rerender: true });
    });
  });
  $('guide-search-input').addEventListener('input', () => renderPoE2GuideView());
  $('guide-sync-btn').addEventListener('click', async () => {
    $('guide-sync-btn').disabled = true;
    try {
      await localFetch('/api/campaign/sync', { method: 'POST' });
      await populatePreviewZonesDropdown();
      renderPoE2GuideView();
      showToast('PoE2 Guide Updated!', 'Downloaded latest Acts 1–6 quest & boss data (no reinstall needed).');
    } catch (err) {
      showToast('PoE2 Guide Not Updated', `The latest guide could not be downloaded from GitHub (${err.message}). The one you have stays in use.`);
    } finally {
      $('guide-sync-btn').disabled = false;
    }
  });
  $('hud-done-btn').addEventListener('click', () => {
    setHudEditMode(false);
    showToast('HUD Layout Saved!', 'Your overlay positions are saved.');
  });
  $('hud-preview-zone-select').addEventListener('change', (e) => { if (e.target.value) loadZoneGuide(e.target.value, { recordVisit: false }); });
  $('hud-reset-btn').addEventListener('click', async () => {
    await saveClientConfig({
      hudLayout: {
        zoneGuide: { x: 18, y: 86, width: 375, height: 270, heightSet: false, visible: true },
        whisperBar: { x: 18, y: -155, width: 460, height: 125, visible: true },
        toastStack: { x: -380, y: -180, width: 360, height: 150, visible: true },
      },
    });
    applyHudLayout();
    showToast('HUD Reset to Default!', 'All overlay widgets restored to default positions.');
  });

  $('whisper-close-btn').addEventListener('click', showNextWhisper);
  $('widget-whisperBar').addEventListener('mouseenter', () => { whisperBarHovering = true; });
  $('widget-whisperBar').addEventListener('mouseleave', () => { whisperBarHovering = false; });

  // Ask AI events
  renderAskPobToggle();
  $('ask-use-pob')?.addEventListener('change', async event => {
    const toggle = event.currentTarget;
    toggle.disabled = true;
    try { await saveClientConfig({ askAiUsePob: toggle.checked === true }); }
    catch { setAskStatus('Could not save the Path of Building setting. Try again.'); }
    finally { renderAskPobToggle(); }
  });
  wireAiReadyPopup();
  $('mic-btn').addEventListener('click', toggleRecording);
  $('ask-live-stop-btn')?.addEventListener('click', toggleRecording);
  $('ask-live-cancel-btn')?.addEventListener('click', () => {
    cancelLiveDictation();
    setAskStatus(DICTATION_STATUS.cancelled);
  });
  $('ask-snip-btn')?.addEventListener('click', async () => {
    if (!api.captureScreenSnip) {
      showToast('Paste Screenshot', 'Press Win+Shift+S to snip, then press Ctrl+V right inside Ask AI!');
      return;
    }
    const btn = $('ask-snip-btn');
    const draftId = state.askDraftId;
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Snipping...'; }
    try {
      const res = await api.captureScreenSnip();
      if (res?.ok && res.dataUrl) {
        if (addAskScreenshotDataUrl(res.dataUrl, draftId)) {
          showToast('Screenshot Attached!', `${getAskScreenshotsList().length}/4 screenshots ready for Ask AI.`);
        }
      } else if (res?.error) {
        showToast('Screen Snip', res.error);
      }
    } catch (err) {
      showToast('Screen Snip', err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '✂️ Snip'; }
    }
  });
  // A transparent window has no application Edit menu. Snapshot the selection
  // before focus can move and use the same asynchronous clipboard path as Copy.
  document.addEventListener('keydown', (e) => {
    if (!state.modalOpen || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key?.toLowerCase() !== 'c') return;
    if (e.target?.isContentEditable || /^(INPUT|TEXTAREA)$/.test(e.target?.tagName)) return;
    const selection = window.getSelection?.();
    if (!selection || selection.isCollapsed || !selection.anchorNode?.parentElement?.closest('.coach-msg')) return;
    const text = selection.toString();
    if (!text) return;
    e.preventDefault();
    if (!e.repeat) void copyText(text);
  }, true);
  $('ask-paste-img-btn')?.addEventListener('click', () => attachImageFromNativeClipboard({ silentIfEmpty: false }));
  document.addEventListener('keydown', (e) => {
    if (!state.modalOpen || state.activeTab !== 'ask') return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey || String(e.key || '').toLowerCase() !== 'v') return;
    const tag = String(document.activeElement?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
    e.preventDefault();
    attachImageFromNativeClipboard({ silentIfEmpty: false });
  });
  document.addEventListener('paste', async (e) => {
    if (!state.modalOpen || state.activeTab !== 'ask') return;
    const files = [];
    const items = Array.from(e.clipboardData?.items || []);
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (!files.length && e.clipboardData?.files?.length) {
      for (const f of Array.from(e.clipboardData.files)) {
        if (f.type && f.type.startsWith('image/')) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      const draftId = state.askDraftId;
      for (const blob of files) {
        const dataUrl = await readBlobAsDataUrl(blob);
        if (!dataUrl) continue;
        const compactUrl = await downscaleImageDataUrl(dataUrl, 1400);
        if (addAskScreenshotDataUrl(compactUrl, draftId)) {
          showToast('Screenshot Pasted!', `${getAskScreenshotsList().length}/4 screenshots attached to Ask AI.`);
        }
      }
      return;
    }
    // Windows Win+Shift+S CF_DIB fallback when Chromium clipboardData has no image items and no text!
    const hasPlainText = Boolean((e.clipboardData?.getData?.('text/plain') || '').trim());
    if (!hasPlainText && api.readClipboardImage) {
      const attached = await attachImageFromNativeClipboard({ silentIfEmpty: true });
      if (attached) e.preventDefault();
    }
  });
  $('ask-send-btn').addEventListener('click', submitAsk);
  $('ask-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitAsk(); } });
  $('ask-save-kb-btn').addEventListener('click', async () => {
    const saved = state.lastAskQA;
    if (!saved) return;
    $('ask-save-kb-btn').disabled = true;
    try {
      await localFetch('/api/kb/publish', { method: 'POST', body: JSON.stringify(saved) });
      // Meanwhile the button can belong to a newer answer.
      if (state.lastAskQA === saved) $('ask-save-kb-btn').textContent = '✓ Saved to Knowledge Base!';
      loadKbList();
      showToast('Saved to Knowledge Base', saved.title);
    } catch (err) {
      if (state.lastAskQA === saved) $('ask-save-kb-btn').disabled = false;
      showToast('Save Failed', err.message);
    }
  });

  // AI Mode Switch & Local Agent Inbox events
  const onModeChange = async (mode) => {
    try {
      await saveHubSettings({ aiMode: mode });
    } catch (err) {
      showToast('AI Mode Not Changed', err.message);
    }
    syncAiModePanels(state.hubSettings?.aiMode || 'agent-inbox');
  };
  $('ai-mode-agent').addEventListener('change', () => onModeChange('agent-inbox'));
  $('ai-mode-api').addEventListener('change', () => onModeChange('api'));
  $('ai-check-kb-first').addEventListener('change', async () => {
    try {
      await saveHubSettings({ checkLocalKbFirst: $('ai-check-kb-first').checked });
    } catch (err) {
      showToast('Setting Not Saved', err.message);
    }
    $('ai-check-kb-first').checked = state.hubSettings?.checkLocalKbFirst !== false;
  });
  $('agent-type-select').addEventListener('change', updateAgentTypeTip);
  $('agent-single-inbox-chk')?.addEventListener('change', () => {
    const isSingle = $('agent-single-inbox-chk').checked;
    $('agent-feature-inboxes-wrap')?.classList.toggle('hidden', isSingle);
  });
  document.querySelectorAll('.agent-feat-pick-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const fk = btn.dataset.feat;
      const res = await api.pickFolder?.(`Select Local Agent Inbox Folder for ${fk}`);
      if (res?.ok && res.dir && $(`agent-feat-${fk}`)) {
        $(`agent-feat-${fk}`).value = res.dir;
        markEdited($(`agent-feat-${fk}`));
      }
    });
  });
  // `inst` describes one agent: the one for `focusFeature`, or the main agent for everything without an agent of its own.
  const buildAgentCopyPrompt = (inst, agentKey = null, focusFeature = null) => {
    const guide = inst.agentGuides?.[agentKey];
    const isForAll = inst.features.length === Object.keys(inst.featureRoutes).length;
    const targetLabel = isForAll ? 'all PoE2 Companion' : inst.features.map((key) => `${inst.featureRoutes[key].label} (${key})`).join(', ');
    const { questionsDir: qDir, answersDir: aDir, inboxDir: iDir } = inst;
    const openUrl = inst.endpoints.openQuestions;
    const instUrl = focusFeature ? `${inst.endpoints.instructions}?feature=${focusFeature}` : inst.endpoints.instructions;
    return [
      `Please connect yourself to my local PoE2 Companion overlay and set up a watcher for ${targetLabel} Path of Exile 2 questions.`,
      `1. Read the full setup instructions & schema from: ${instUrl} (or read ${iDir}\\AGENT_INSTRUCTIONS.md).`,
      `2. Incoming questions (with optional screenshot.png, item.txt, and voice.webm) appear in: ${qDir} (or poll GET ${openUrl}).`,
      `3. Deliver concise, Path of Exile 2 ONLY answers either by writing JSON to ${aDir}\\<question_id>.json OR POSTing to ${inst.apiBaseUrl}/api/agent/questions/<question_id>/answer.`,
      guide?.howToWatch ? `Agent-specific tip (${guide.name}): ${guide.howToWatch}` : '',
      guide?.searchTip ? `PoE2 Search tip: ${guide.searchTip}` : '',
      `4. Follow the PoE2 Web Search Playbook in /api/agent/instructions (target poe2db.tw, poe2wiki.net, maxroll.gg/poe2, r/PathOfExile2 — NEVER PoE1!). If your built-in web search is limited, ask me if I want to install Tavily MCP or Exa MCP.`,
      `5. For Build Coach / gear / skill / passive questions, DO NOT guess DPS or EHP — call the live local Path of Building 2 & Trade APIs documented in /api/agent/instructions (GET ${inst.apiBaseUrl}/api/agent/character, POST ${inst.apiBaseUrl}/api/agent/pob/whatif, /pob/simulate-item, /pob/simulate-bundle, /pob/query, /pob/lab, and /trade/search) to verify exact numbers before answering.`,
    ].filter(Boolean).join('\n');
  };
  // The folders are asked for each time, because they can have changed since the page last heard of them.
  const copyMainAgentPrompt = async (agentKey) => {
    try {
      const inst = await localFetch('/api/agent/instructions');
      if (inst.features.length) return await copyText(buildAgentCopyPrompt(inst, agentKey));
      showToast('Nothing Copied', 'Every feature has its own agent. Use the copy button next to each feature in AI Setup.');
    } catch (err) {
      showToast('Nothing Copied', err.message);
    }
    return false;
  };
  document.querySelectorAll('.agent-feat-copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const fk = btn.dataset.feat;
      const agentKey = $('agent-type-select').value;
      try {
        const inst = await localFetch(`/api/agent/instructions?feature=${encodeURIComponent(fk)}`);
        const prompt = buildAgentCopyPrompt(inst, agentKey, fk);
        if (await copyText(prompt)) showToast('Feature Setup Prompt Copied!', `Tailored watcher prompt for ${inst.featureRoutes?.[fk]?.label || fk} copied.`);
      } catch (err) {
        showToast('Nothing Copied', err.message);
      }
    });
  });
  $('agent-save-paths-btn').addEventListener('click', async () => {
    const readFolder = (field, id) => (isEdited(id) ? { [field]: $(id).value.trim() } : {});
    try {
      // Whenever it is asked for the settings, the hub tries a folder again that it could not use.
      await refreshHubSettings();
      fillAiSetup({ reloadModels: false });
      const isSingle = $('agent-single-inbox-chk').checked;
      const endSentEdits = noteSentEdits('ai-agent-panel');
      const res = await saveHubSettings({
        aiMode: 'agent-inbox',
        ...readFolder('agentInboxDir', 'agent-inbox-dir'),
        ...readFolder('agentAnswersDir', 'agent-answers-dir'),
        ...(isEdited('agent-single-inbox-chk') ? { agentSingleInbox: isSingle } : {}),
        // A single inbox hides the feature folders, so a mistake in one could not be seen or corrected.
        ...(isSingle ? {} : { agentFeatureInboxes: Object.assign({}, ...AI_FEATURES.map((fk) => readFolder(fk, `agent-feat-${fk}`))) }),
      }, '/api/agent/config');
      state.agentInstructions = res.instructions;
      endSentEdits();
      fillAiSetup({ reloadModels: false });
      $('agent-status-line').textContent = isSingle
        ? `✓ Saved! Watching ${res.instructions.answersDir}`
        : '✓ Saved! Watching default + per-feature Agent Inbox folders.';
      $('agent-status-line').classList.remove('hidden');
      showToast('Agent Inbox Updated', isSingle ? res.instructions.inboxDir : 'Per-feature routing active');
    } catch (err) {
      $('agent-status-line').textContent = `Not saved.\n${err.message}`;
      $('agent-status-line').classList.remove('hidden');
    }
  });
  $('agent-open-folder-btn').addEventListener('click', async () => {
    const dir = $('agent-inbox-dir').value.trim() || state.agentInstructions?.inboxDir;
    try {
      const result = dir ? await api.openFolder(dir) : false;
      if (result === false || (typeof result === 'string' && result)) throw new Error();
    } catch {
      showToast('Could Not Open Agent Inbox', 'Check the folder path and make sure you can open it in File Explorer.');
    }
  });
  $('agent-copy-api-btn').addEventListener('click', async () => {
    const url = `${state.apiBase}/api/agent/instructions`;
    if (await copyText(url)) showToast('Copied Agent API URL', url);
  });
  $('agent-copy-prompt-btn').addEventListener('click', async () => {
    if (await copyMainAgentPrompt($('agent-type-select').value)) showToast('Setup Prompt Copied!', 'Paste it straight into your AI agent chat!');
  });

  // Contextual capture and microphone notices
  $('cancel-voice-dictation-notice').addEventListener('click', () => $('voice-dictation-notice').classList.add('hidden'));
  $('accept-voice-dictation-notice').addEventListener('click', async () => {
    const button = $('accept-voice-dictation-notice');
    button.disabled = true;
    try {
      const result = await api.acknowledgeLegalNotice('voiceDictation');
      if (!result?.ok) throw new Error('Could not save this preference.');
      updateLegalState(result);
      $('voice-dictation-notice').classList.add('hidden');
      if (state.modalOpen && state.activeTab === 'ask') await toggleRecording();
    } catch (error) { showToast('Voice dictation', error.message); }
    finally { button.disabled = false; }
  });
  // Direct BYOK AI Setup events
  $('ai-provider-select').addEventListener('change', () => {
    clearEdits($('ai-direct-panel'), AI_PLATFORM_FIELDS.map($));
    syncProviderUiFields();
  });
  $('ai-model-filter').addEventListener('input', renderModelDropdown);
  $('ai-fetch-models-btn').addEventListener('click', () => fetchModelsForSelectedProvider({ silent: false }));
  $('ai-api-key-input').addEventListener('paste', () => {
    setTimeout(() => fetchModelsForSelectedProvider({ silent: false }), 120);
  });
  $('ai-get-key-btn').addEventListener('click', () => {
    const meta = state.providers.find((p) => p.id === $('ai-provider-select').value);
    if (meta?.keyUrl) openExternalLink(meta.keyUrl);
  });
  $('ai-clear-key-btn').addEventListener('click', async () => {
    const provider = $('ai-provider-select').value;
    const draft = $('ai-api-key-input').value;
    // Clear ONLY the selected provider's credential without switching the active AI provider!
    try {
      await saveHubSettings({ apiKeys: { [provider]: '' } });
      savedKeyRevision++;
      $('ai-setup-status').textContent = '';
    } catch (err) {
      showToast('API Key Not Cleared', err.message);
      return;
    }
    if ($('ai-provider-select').value === provider && $('ai-api-key-input').value === draft) {
      clearEdits($('ai-direct-panel'), [$('ai-api-key-input')]);
      syncProviderUiFields();
    }
    showToast('API Key Cleared', `Removed saved key for ${provider}.`);
  });
  $('ai-save-btn').addEventListener('click', async () => {
    try { await saveAiSettings(); } catch (err) {
      $('ai-setup-status').textContent = `Save failed: ${err.message}`;
      $('ai-setup-status').classList.remove('hidden');
    }
  });
  $('ai-ollama-url').addEventListener('input', () => {
    if ($('ai-provider-select').value !== 'ollama' || state.modelServer === localServerKey(ollamaUrl())) return;
    state._modelFetchSeq = (state._modelFetchSeq || 0) + 1;
    $('ai-fetch-models-btn').disabled = false;
    $('ai-models-status').textContent = '';
    $('ai-setup-status').textContent = '';
    delete state.providerModelsCache.ollama;
    const restored = localServerKey(ollamaUrl()) === localServerKey(state.hubSettings?.ollamaBaseUrl);
    editedLocalSeats.clear();
    for (const fk of AI_FEATURES) {
      const field = $('ai-ov-' + fk + '-model');
      const saved = state.hubSettings?.aiFeatureOverrides?.[fk];
      field.value = restored && (saved?.provider || state.hubSettings?.aiProvider) === 'ollama' ? saved?.model || '' : '';
      clearEdits($('ai-direct-panel'), [field]);
    }
    for (const [i, slot] of (state._draftCouncilSlots || []).entries()) {
      if (slot.provider !== 'ollama') continue;
      const saved = state.hubSettings?.modelCouncil?.slots?.[i];
      slot.model = restored && saved?.provider === 'ollama' ? saved.model : '';
      for (const suffix of ['model', 'model-custom']) {
        const field = $('ai-council-slot-' + i + '-' + suffix);
        if (field) field.value = slot.model;
      }
    }
    clearEdits($('ai-direct-panel'), [$('ai-model-select')]);
    renderModelDropdown();
  });
  $('ai-api-key-input').addEventListener('input', () => { $('ai-setup-status').textContent = ''; });
  $('ai-model-select').addEventListener('change', () => {
    $('ai-setup-status').textContent = '';
    syncAiEffortLimits();
  });
  for (const key of AI_FEATURES) {
    $('ai-ov-' + key + '-model')?.addEventListener('input', syncAiEffortLimits);
    $('ai-ov-' + key + '-model')?.addEventListener('blur', syncAiEffortLimits);
  }
  $('ai-test-btn').addEventListener('click', async () => {
    $('ai-test-btn').disabled = true;
    $('ai-setup-status').textContent = 'Testing connection...';
    $('ai-setup-status').classList.remove('hidden');
    const provider = $('ai-provider-select').value;
    const baseUrl = ollamaUrl();
    const rawKey = $('ai-api-key-input').value.trim();
    const model = selectedAiModel();
    if (provider === 'ollama' && !model) {
      $('ai-setup-status').textContent = noLocalChat;
      $('ai-test-btn').disabled = false;
      return;
    }
    const revision = savedKeyRevision;
    const current = () => revision === savedKeyRevision
      && (provider === 'ollama' ? ollamaModelKey(model) === ollamaModelKey(selectedAiModel()) : model === selectedAiModel())
      && provider === $('ai-provider-select').value && rawKey === $('ai-api-key-input').value.trim()
      && (provider !== 'ollama' || baseUrl === ollamaUrl());
    try {
      const res = await localFetch('/api/providers/test', {
        method: 'POST',
        body: JSON.stringify({
          provider,
          apiKey: rawKey || '__KEEP__',
          model,
          baseUrl,
        }),
      });
      if (current()) $('ai-setup-status').textContent = `✓ Connected (${res.provider} / ${res.model}): ${res.reply}`;
    } catch (err) {
      if (current()) $('ai-setup-status').textContent = `Connection failed: ${err.message}`;
    } finally {
      if (!current() && $('ai-setup-status').textContent === 'Testing connection...') $('ai-setup-status').textContent = '';
      $('ai-test-btn').disabled = false;
    }
  });

  // Price Check events
  $('price-parse-paste-btn').addEventListener('click', () => loadPriceCheckItem($('price-manual-paste').value));
  $('price-search-btn').addEventListener('click', runTradeSearch);
  $('price-manual-summary')?.addEventListener('click', e=>{ e.preventDefault(); setPriceManualOpen(); });
  $('price-manual-details')?.addEventListener('toggle',setPriceManualOpen);
  updatePriceBrowserModeControls();
  $('price-auto-wider-btn')?.addEventListener('click',()=>runPriceProbe('wider'));
  $('price-auto-anoint-btn')?.addEventListener('click',()=>runPriceProbe('anoint'));
  const previewCard = $('price-item-preview');
  const keepPreview = () => clearTimeout(pricePreview.hide);
  const leavePreview = () => schedulePricePreviewHide(pricePreview.row);
  previewCard?.addEventListener('mouseenter',keepPreview);
  previewCard?.addEventListener('mouseleave',leavePreview);
  previewCard?.addEventListener('focusin',keepPreview);
  previewCard?.addEventListener('focusout',e=>{ if (!e.relatedTarget?.nodeType || !previewCard.contains(e.relatedTarget)) leavePreview(); });
  $('tab-price')?.addEventListener('scroll',positionPriceItemPreview);
  window.addEventListener('resize',positionPriceItemPreview);
  $('price-manual-details')?.addEventListener('input', () => { state.priceManualTouched = true; });
  $('price-manual-details')?.addEventListener('change', () => { state.priceManualTouched = true; });
  $('price-league-select')?.addEventListener('change', onPriceLeagueChanged);
  $('price-auto-open-btn')?.addEventListener('click', () => openOfficialPriceTradeUrl(state.priceAutoTradeUrl));
  $('price-open-web-btn').addEventListener('click', () => {
    openOfficialPriceTradeUrl(state.lastTradeUrl);
  });
  $('build-goal-mode-select')?.addEventListener('change', async (e) => {
    const mode = e.target.value === 'api' ? 'api' : 'math';
    try {
      await saveHubSettings({ goalTriageMode: mode });
      if ($('ai-goal-triage-mode')) $('ai-goal-triage-mode').value = mode;
    } catch (err) {
      e.target.value = state.hubSettings?.goalTriageMode || 'math';
      showToast('Quick Goal Help Mode Not Changed', err.message);
    }
  });
  $('price-ask-ai-btn').addEventListener('click', () => {
    if (!state.parsedItem) return;
    startNewAskDraft();
    state.askAttachments.itemText = state.parsedItem.raw;
    renderAskChips();
    switchTab('ask');
  });
  $('waystone-edit-filter-btn').addEventListener('click', () => switchTab('regex'));
  $('waystone-copy-regex-btn').addEventListener('click', async () => {
    const f = getActiveDangerFilter();
    const rx = f.rules?.length ? `"!${f.rules.map(waystoneRegexToken).join('|')}"` : '';
    if (!rx) return showToast('Filter Empty', 'Add danger mods in Regex Creator first.');
    if (canCopyStashRegex(rx) && await copyText(rx)) showToast('Safe Waystone Regex Copied!', `Using "${f.name}" — paste into PoE2 stash (Ctrl+V).`);
  });

  // Regex Creator events
  $('regex-search-input').addEventListener('input', () => renderRegexCreator());
  $('active-danger-filter-select').addEventListener('change', async (e) => {
    if (await saveDangerFilters({ activeDangerFilterId: e.target.value })) showToast('Active Danger Filter Changed', getActiveDangerFilter().name);
  });
  $('load-active-danger-btn').addEventListener('click', () => {
    const f = getActiveDangerFilter();
    state.regexInc = [];
    state.regexExc = (f.rules || []).map(waystoneRegexToken).map(t => ({ label: t, token: t }));
    $('regex-limit-error').classList.add('hidden');
    $('regex-custom-name').value = f.name;
    renderRegexOutputAndChips();
  });
  $('delete-danger-filter-btn').addEventListener('click', async () => {
    const filters = state.clientConfig?.dangerFilters || [];
    if (filters.length <= 1) return showToast('Keep At Least One', 'You must keep at least 1 danger filter.');
    const activeId = $('active-danger-filter-select').value;
    const next = filters.filter((f) => f.id !== activeId);
    if (await saveDangerFilters({ dangerFilters: next, activeDangerFilterId: next[0].id })) showToast('Danger Filter Deleted');
  });
  $('regex-save-danger-btn').addEventListener('click', async () => {
    const rules = (state.regexExc.length ? state.regexExc : state.regexInc).map((x) => x.token);
    if (!rules.length) return showToast('Add Mods First', 'Click + Danger (!) on mods from the dropdowns below first.');
    const existing = state.clientConfig?.dangerFilters || [];
    let n = existing.length + 1;
    const used = new Set(existing.map((f) => f.name.toLowerCase()));
    while (used.has('waystone filter ' + n)) n++;
    const name = $('regex-custom-name').value.trim() || 'Waystone Filter ' + n;
    let id = 'df_' + Date.now().toString(36);
    while (existing.some((f) => f.id === id)) id += '_';
    const next = [...existing.filter((f) => f.name.toLowerCase() !== name.toLowerCase()), { id, name, rules }];
    if (await saveDangerFilters({ dangerFilters: next, activeDangerFilterId: id })) showToast('Saved & Activated Waystone Danger Filter!', name);
  });
  $('regex-copy-btn').addEventListener('click', async () => {
    const val = translateSavedRegex($('regex-output').value);
    if (!val) {
      showToast('Nothing to Copy Yet', 'Pick at least one mod below to build a regex first.');
      flashButtonFeedback($('regex-copy-btn'), 'Pick a mod first', { isError: true });
      return;
    }
    if (!canCopyStashRegex(val) || !(await copyText(val))) return;
    flashButtonFeedback($('regex-copy-btn'), '✓ Copied!');
    showToast('Regex Copied', 'Paste into any PoE2 vendor or stash search box (Ctrl+V)!');
  });
  $('regex-clear-btn').addEventListener('click', () => {
    state.regexInc = [];
    state.regexExc = [];
    $('regex-limit-error').classList.add('hidden');
    renderRegexOutputAndChips();
    showToast('Regex Cleared');
  });
  $('regex-save-btn').addEventListener('click', async () => {
    const regex = $('regex-output').value.trim();
    if (!regex) {
      showToast('Nothing to Save Yet', 'Pick at least one mod below to create a regex before saving.');
      flashButtonFeedback($('regex-save-btn'), 'Pick a mod first', { isError: true });
      return;
    }
    const saved = state.clientConfig?.savedRegexes || [];
    if (saved.length >= MAX_SAVED_REGEXES) {
      showToast('Favorites Are Full', `You can keep ${MAX_SAVED_REGEXES} stash favorites. Remove one with its × first.`);
      return;
    }
    const name = $('regex-custom-name').value.trim() || `Saved Filter ${saved.length + 1}`;
    if (!await saveRegexFavorites([...saved, { name, regex }])) return;
    $('regex-custom-name').value = '';
    flashButtonFeedback($('regex-save-btn'), '✓ Saved!');
    showToast('Saved Stash Favorite', name);
  });

  // KB & PoE Ninja
  $('ninja-refresh-btn').addEventListener('click', () => loadNinjaHub(true));
  $('ninja-league-select').addEventListener('change', onNinjaLeagueChanged);
  $('ninja-search-input').addEventListener('input', () => {
    clearTimeout(state.ninjaSearchTimer);
    const q = getNinjaSearchText();
    state.ninjaReqSeq += 1; // whatever is still loading was asked for before this text
    if (q.length >= 2) {
      state.ninjaSearchTimer = setTimeout(() => runNinjaGlobalSearch(q), 180);
      return;
    }
    state.ninjaSearchResults = null;
    if (!state.ninjaData) {
      loadNinjaHub(false);
      return;
    }
    renderNinjaOverviewMeta();
    renderNinjaList();
  });
  $('ninja-open-site-btn').addEventListener('click', () => {
    const league = getSelectedNinjaLeague().trim().toLowerCase();
    const slug = league.replace(/^hc\s+(.+)$/, '$1hc').replace(/[^a-z0-9]+/g, '');
    const data = state.ninjaData;
    openExternalLink((data?.league?.toLowerCase() === league && data.browseUrl) || `https://poe.ninja/poe2/economy/${slug}/currency`);
  });
  $('ninja-patreon-btn').addEventListener('click', () => {
    openExternalLink('https://www.patreon.com/join/rasmuskl');
  });
  $('kb-search-input').addEventListener('input', () => loadKbList());
  $('kb-new-toggle-btn').addEventListener('click', () => $('kb-new-form').classList.toggle('hidden'));
  $('kb-cancel-btn').addEventListener('click', () => $('kb-new-form').classList.add('hidden'));
  $('kb-publish-btn').addEventListener('click', async () => {
    try {
      await localFetch('/api/kb/publish', {
        method: 'POST',
        body: JSON.stringify({
          title: $('kb-new-title').value,
          zone: $('kb-new-zone').value,
          tags: $('kb-new-tags').value,
          body: $('kb-new-body').value,
        }),
      });
      $('kb-new-title').value = '';
      $('kb-new-zone').value = '';
      $('kb-new-tags').value = '';
      $('kb-new-body').value = '';
      $('kb-new-form').classList.add('hidden');
      loadKbList();
      void refreshShownZoneGuides();
      showToast('Saved to Knowledge Base!');
    } catch (err) {
      showToast('Save Error', err.message);
    }
  });

  // Settings events
  $('open-hud-edit-btn').addEventListener('click', () => setHudEditMode(true));
  $('test-whisper-btn').addEventListener('click', () => {
    if (state.clientConfig?.whisperOptions?.enabled === false) {
      showToast('Whisper Bar Disabled', 'Enable "Show Trade Whisper Quick-Reply Bar" below and click Save Personal Settings first.');
      return;
    }
    const replies = readReplyEditor();
    closeModal();
    // A buyer who is on screen right now comes back after the preview.
    if (state.activeWhisper) state.waitingWhispers.unshift(state.activeWhisper);
    state.activeWhisper = null;
    showWhisperExample({ sender: 'ExileBuyer (Preview)', isTrade: true, item: 'Polcirkeln Sapphire Ring', price: '25 exalted', stashTab: 'Sell 1' }, replies);
    armWhisperHideTimer();
  });
  $('save-client-settings-btn').addEventListener('click', async () => {
    // Fields the player did not change follow the saved settings, which can be newer than the form: the tray menu changes
    // some without telling the page.
    try { adoptClientConfig(await api.getClientConfig()); } catch { /* what is known stays */ }
    fillSettingsForm();
    // Main takes a key it gets for one the player chose, so it gets only those that changed.
    const hotkeys = Object.fromEntries(Object.entries(HOTKEY_FIELDS)
      .map(([action, id]) => [action, $(id).value])
      .filter(([action, key]) => key !== getHotkeyFieldValue(action)));
    const league = isEdited('set-poe2-league') ? $('set-poe2-league').value.trim() || 'Conquerors of Wraeclast' : '';
    const tradeEdit = isEdited('set-trade-browser-only');
    const tradeBrowserOnlyMode = $('set-trade-browser-only')?.checked === true;
    const wasAutoMinimizing = Boolean(state.clientConfig?.zoneGuideOptions?.autoMinimizeInTown);

    const existingZoneOpts = state.clientConfig?.zoneGuideOptions || {};
    const nextAutoMinTown = $('set-zone-automin').checked;
    const settings = {
      buildCard: $('set-build-card').value.trim(),
      clientLogPath: $('set-client-log').value.trim(),
      voiceTldrEnabled: $('set-voice-tldr').checked,
      onlyShowInPoe2: $('set-only-in-poe2').checked,
      autoStartWithPoe2: $('set-autostart-poe2').checked,
      tradeBrowser: $('set-trade-browser').value,
      autoCloseTradePopup: $('set-trade-autoclose').checked,
      ...readSlimMode('set'),
      autoClosePobAfterImport: $('set-autoclose-pob').checked,
      autoCheckUpdatesAndGuides: $('set-auto-check-updates-and-guides').checked,
      autoPauseOnOpen: $('set-slim-mode').checked ? ($('set-auto-pause').dataset.own !== '0') : $('set-auto-pause').checked,
      skipPauseInTown: $('set-skip-pause-town').checked,
      pauseKey: $('set-pause-key').value === 'p' ? 'p' : 'esc',
      ...(Object.keys(hotkeys).length ? { hotkeys } : {}),
      ...(hotkeys.priceCheck ? { priceCheckHotkeyCustomized: true } : {}),
      quickChatHotkeys: readEditorRows('quick-hotkeys-editor').map(([key, command]) => ({ key, command })),
      zoneGuideOptions: {
        enabled: $('set-zone-enabled').checked,
        autoMinimizeInTown: nextAutoMinTown,
        townMinimized: wasAutoMinimizing !== nextAutoMinTown
          ? nextAutoMinTown
          : (existingZoneOpts.townMinimized !== undefined ? Boolean(existingZoneOpts.townMinimized) : nextAutoMinTown),
        zoneMinimized: Boolean(existingZoneOpts.zoneMinimized),
        leftWallMigrated: true,
        showCampaignGuide: $('set-zone-campaign').checked,
        showRewardsAdvisor: $('set-zone-rewards').checked,
        showExitTips: $('set-zone-exits').checked,
        showBossTips: $('set-zone-boss').checked,
      },
      whisperOptions: {
        enabled: $('set-whisper-enabled').checked,
        tradeOnly: $('set-whisper-trade-only').checked,
        replies: readReplyEditor(),
      },
    };
    const endSentEdits = noteSentEdits('settings-form');
    let saved;
    try {
      saved = await saveClientConfig(settings);
    } catch (err) {
      flashButtonFeedback($('save-client-settings-btn'), 'Not Saved', { isError: true });
      showToast('Settings Not Saved', err.message);
      return;
    }

    let leagueErr = '';
    if (league || tradeEdit) {
      try {
        await saveHubSettings({ ...(league ? {poe2League:league} : {}), ...(tradeEdit ? {tradeBrowserOnlyMode} : {}) });
      } catch (err) {
        leagueErr = err?.message || 'Could not sync Trade settings';
      }
    }

    endSentEdits();
    if (leagueErr) {
      if (league) markEdited($('set-poe2-league'));
      if (tradeEdit) markEdited($('set-trade-browser-only'));
    }
    fillSettingsForm();
    syncHotkeyUi();
    applySlimModeConfig();
    if (wasAutoMinimizing !== settings.zoneGuideOptions.autoMinimizeInTown && inTownOrHideout(state.currentZone)) {
      state.zoneHudManualMinimized = settings.zoneGuideOptions.townMinimized;
      state.zoneHudAutoMinimized = false;
    }
    applyHudLayout();
    renderZoneGuideWidget();
    if (saved.autoStartFailed) {
      flashButtonFeedback($('save-client-settings-btn'), 'Auto-Start Pending', { isError: true });
      showToast('Auto-Start Pending', 'Settings saved. Windows could not apply Auto-Start. Check Startup Apps and permissions. The app will retry.'
        + (leagueErr ? ' Trade settings update failed. ' + leagueErr : ''));
    } else if (leagueErr) {
      flashButtonFeedback($('save-client-settings-btn'), 'Saved (League Warn)', { isError: true });
      const warnTitle = league ? 'Settings Saved (League Warning)' : 'Settings Saved (Trade Warning)';
      showToast(warnTitle, `Local settings saved, but ${league ? 'league' : 'Trade settings'} update returned: ${leagueErr}`);
    } else {
      flashButtonFeedback($('save-client-settings-btn'), '✓ Settings Saved!');
      showToast('Settings Saved!', state.clientConfig.hotkeyErrors?.length
        ? 'There is a problem with a hotkey. Settings shows it below the hotkeys.'
        : 'All preferences & hotkeys updated.');
    }
  });

  // Diagnostic Log Export in Settings (GitHub Bug Reports)
  $('settings-diag-copy-btn')?.addEventListener('click', async () => {
    try {
      const diag = await api.getDiagnosticLog?.(getRendererDiagState());
      if (diag?.text) {
        if (!(await copyText(diag.text))) return;
        flashButtonFeedback($('settings-diag-copy-btn'), '✓ Copied!');
        showToast('Diagnostic Summary Copied!', `${diag.eventCount || 0} recent actions & sanitized summary copied — click Preview Log to review before pasting publicly.`);
      } else {
        showToast('No Log Available', 'No diagnostic data was returned.');
      }
    } catch (err) {
      flashButtonFeedback($('settings-diag-copy-btn'), 'Copy Failed', { isError: true });
      showToast('Copy Error', err.message);
    }
  });
  $('feedback-review-cancel-btn')?.addEventListener('click', () => {
    feedbackDraft = null;
    closeFeedbackReviewModal();
  });
  $('feedback-review-close-btn')?.addEventListener('click', closeFeedbackReviewModal);
  $('feedback-review-confirm-btn')?.addEventListener('click', async () => {
    $('feedback-review-confirm-btn').disabled = true;
    await submitFeedbackReview();
    $('feedback-review-confirm-btn').disabled = false;
  });
  $('settings-diag-preview-btn')?.addEventListener('click', async () => {
    const pre = $('settings-diag-preview');
    if (!pre) return;
    if (!pre.classList.contains('hidden')) {
      pre.classList.add('hidden');
      return;
    }
    pre.textContent = 'Building sanitized diagnostic log...';
    pre.classList.remove('hidden');
    try {
      const diag = await api.getDiagnosticLog?.(getRendererDiagState());
      pre.textContent = diag?.text || 'No diagnostic data available.';
    } catch (err) {
      pre.textContent = `Could not build log: ${err.message}`;
    }
  });
  $('settings-report-bug-btn')?.addEventListener('click', async () => {
    const ver = await readAppVersion();
    openPublicFeedbackReviewModal({
      kind: 'bug',
      area: 'settings',
      severity: 'medium',
      title: 'Bug Report',
      detail: `**App Version:** ${ver ? `v${ver}` : 'Unknown'}\n\n### What happened?\nDescribe the issue and steps to reproduce...`,
    });
  });

  $('not-paused-dismiss-btn').addEventListener('click', () => showPauseAnswer(null));
  $('allow-screen-capture-btn').addEventListener('click', async () => {
    const res = await api.allowScreenCapture().catch((err) => ({ ok: false, error: err.message }));
    if (res.error) showToast('Auto-Pause Is Not Allowed Yet', res.error);
    if (res.ok && pauseAnswer?.pauseReason === 'needs-screenshot-consent') showPauseAnswer({ ...pauseAnswer, pauseReason: 'allowed-just-now' });
  });

  function describeItemCopyFailure(copyStatus) {
    const s = String(copyStatus || '').trim().toLowerCase();
    if (!s || s === 'ok' || s === 'empty' || s === 'no-item' || s === 'skipped') return '';
    if (s === 'non-english-client') {
      return 'PoE2 Companion can only read the English game. Switch the language in the options of Path of Exile 2 to English to check items.';
    }
    if (s === 'not-poe2-foreground' || s === 'not_focused' || s === 'not-focused' || s === 'focus-lost-before-copy' || s === 'focus-lost-after-copy') {
      return 'Path of Exile 2 was not focused while copying the hovered item. Keep the game focused and hover directly over the item.';
    }
    if (s === 'keys_held') {
      return 'Modifier or trigger keys were still held down when copying the item. Tap and release the hotkey cleanly while hovering over the item.';
    }
    if (s === 'stale') {
      return 'Item copy request expired while queued — hover over the item and press the hotkey again.';
    }
    if (s === 'clipboard_recovery_pending' || s === 'clipboard-recovery-pending') {
      return 'Waiting for previous Windows clipboard restoration to finish before copying. Try again in a moment.';
    }
    if (s === 'dispatch_failed') {
      return 'Windows blocked sending the item copy shortcut to Path of Exile 2. Check that the game is focused and not running with higher administrator privileges.';
    }
    if (s === 'clipboard-locked' || s === 'clipboard-failed' || s === 'copy-failed' || s === 'helper-error') {
      return 'Windows clipboard or helper bridge was busy while copying the hovered item. Try again in a moment.';
    }
    if (s === 'timeout') {
      return 'Timed out waiting for Path of Exile 2 to copy the hovered item. Make sure your cursor is directly over an item tooltip.';
    }
    return `Could not read the hovered item (${copyStatus}). Try hovering directly over the item in Path of Exile 2 and pressing the hotkey again.`;
  }

  // Main-process IPC listeners
  api.onOpenAsk(({ itemText, copyStatus, screenshotBase64, captureError, zone, openGen, gamePaused, inSafeZone, pauseReason }) => {
    if (zone) loadZoneGuide(zone);
    const safeItemText = typeof itemText === 'string' ? itemText : '';
    if (safeItemText || screenshotBase64) startNewAskDraft();
    if (safeItemText) state.askAttachments.itemText = safeItemText;
    if (screenshotBase64) addAskScreenshotDataUrl(screenshotBase64);
    renderAskChips();
    openModal('ask');
    if (!safeItemText && copyStatus) {
      const copyErrMsg = describeItemCopyFailure(copyStatus);
      if (copyErrMsg) showToast('Item not captured', copyErrMsg);
    }
    if (captureError) {
      const detail = captureError === 'CAPTURE_NOTICE_CANCELLED'
        ? 'You declined the screenshot notice. No screenshot was captured.'
        : captureError === 'NOT_POE2_FOREGROUND'
        ? 'Focus Path of Exile 2 and try the screenshot hotkey again.'
        : 'The game window image was unavailable. Focus the game and try again, or use the manual Snip button and review the preview.';
      showToast('Screenshot not captured', detail);
    }
    applyInitialPauseBanner(openGen, { gamePaused, inSafeZone, pauseReason });
  });
  api.onOpenPriceCheck(({ itemText, copyStatus, fromHotkey, ocrRitualText, zone, openGen, gamePaused, inSafeZone, pauseReason }) => {
    if (zone) loadZoneGuide(zone);
    const safeItemText = typeof itemText === 'string' ? itemText : '';
    const fbWrap = $('price-ritual-fallback-wrap');
    if (safeItemText) {
      if (fbWrap) fbWrap.open = false;
      $('price-paste-wrap').open = false;
      $('price-ritual-result')?.classList.add('hidden');
      loadPriceCheckItem(safeItemText);
    } else if (ocrRitualText) {
      if (fbWrap) fbWrap.open = true;
      openModal('price');
      lookupRitualItemByName(ocrRitualText, { isFreshScan: true });
    } else {
      // No hovered item under cursor -> reopen overlay right back to whichever tab you were last on!
      openModal(state.activeTab || 'ask');
      if (fromHotkey !== false) {
        const copyErrMsg = describeItemCopyFailure(copyStatus);
        if (copyErrMsg) showToast('Item Copy Failed', copyErrMsg);
      }
    }
    applyInitialPauseBanner(openGen, { gamePaused, inSafeZone, pauseReason });
  });
  api.onPauseConfirmed?.((data) => {
    if (!data) return;
    if (!state.modalOpen) {
      if (Number.isInteger(data.openGen) && data.openGen > 0 && (!pendingPauseConfirm || data.openGen >= pendingPauseConfirm.openGen)) {
        pendingPauseConfirm = data;
      }
      return;
    }
    if (data.openGen && activePauseConfirmGen && data.openGen !== activePauseConfirmGen) return;
    showPauseAnswer(data);
  });
  $('ask-exit-coach-btn')?.addEventListener('click', () => {
    exitAskCoachMode({ silent: true });
    showToast('General Ask AI', 'Switched back to General Ask AI mode.');
  });
  $('ask-coach-attach-clip-btn')?.addEventListener('click', async () => {
    const draftId = state.askDraftId;
    let chip = await window.POE2_BUILD_COACH_BRIDGE?.attachCopiedItem?.();
    if (!chip) {
      const clip = (await api.readClipboard?.()) || '';
      if (!clip || !/Rarity:/i.test(clip)) {
        showToast('Copy a PoE 2 Item First', 'Hover any item in PoE 2 and press Ctrl+C, then click Attach Copied Item.');
        flashButtonFeedback($('ask-coach-attach-clip-btn'), 'No PoE2 Item', { isError: true, restoreLabel: '📎 Attach Copied Item' });
        return;
      }
      const label = clip.split(/\r?\n/).find((l) => l.trim() && !/^Item Class:|^Rarity:/i.test(l.trim())) || 'Copied Item';
      chip = { type: 'Item', label: label.trim().slice(0, 40), detail: '', itemText: clip };
    }
    if (state.askDraftId !== draftId) {
      showToast('Item Not Attached', 'Another question was started while the item was being checked. Attach it again if you still need it.');
      return;
    }
    state.askCoachChips.push({ ...chip, forChar: getLoadedBuildCharacterName() });
    renderAskCoachChips();
    flashButtonFeedback($('ask-coach-attach-clip-btn'), '✓ Item Attached!', { restoreLabel: '📎 Attach Copied Item' });
    showToast('Item Attached to Build Coach!', chip.label || 'Copied Item');
    touchAskCoachIdleTimer();
  });
  $('ask-coach-update-pob-btn')?.addEventListener('click', (event) => { window.POE2_BUILD_COACH_BRIDGE?.triggerUpdatePob?.(event?.currentTarget || $('ask-coach-update-pob-btn')); touchAskCoachIdleTimer(); });
  $('ask-coach-open-lab-btn')?.addEventListener('click', () => switchTab('build'));
  $('ask-coach-dream-btn')?.addEventListener('click', () => { window.POE2_BUILD_COACH_BRIDGE?.runDream?.(); touchAskCoachIdleTimer(); });
  $('ask-coach-clear-btn')?.addEventListener('click', async () => {
    const coachCleared = await window.POE2_BUILD_COACH_BRIDGE?.clearActiveChat?.({ silent: true });
    if (coachCleared === false) {
      showToast('Could Not Clear Chat', 'Build Coach is busy or saving failed — your chat history was preserved.');
      return;
    }
    const store = loadAskChatStore();
    store.archived = [...store.active.reverse(), ...store.archived].slice(0, ASK_ARCHIVE_MAX_ARCHIVED);
    store.active = [];
    const isSaved = saveAskChatStore(store);
    renderAskChatThread();
    showToast('Chat Cleared', isSaved
      ? 'Earlier messages were saved in your archive.'
      : 'The app could not save this, so the messages can be back after a restart.');
  });
  document.querySelectorAll('.ask-coach-starter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      startNewAskDraft();
      if ($('ask-input')) { $('ask-input').value = btn.dataset.prompt || ''; $('ask-input').focus(); }
      touchAskCoachIdleTimer();
    });
  });
  $('price-ritual-lookup-btn')?.addEventListener('click', () => lookupRitualItemByName($('price-ritual-name-input')?.value || ''));
  $('price-ritual-name-input')?.addEventListener('input', () => {
    state.ritualEditVersion++;
    state.ritualLastFullInput = '';
    state.ritualLastBaseQuery = '';
  });
  $('price-ritual-name-input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lookupRitualItemByName(e.target.value || ''); } });
  $('price-ritual-ocr-btn')?.addEventListener('click', async () => {
    if (!api.scanRitualOcr) { showToast('Type Item Name', 'Enter the Ritual Reward name to check live prices!'); return; }
    const btn = $('price-ritual-ocr-btn');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Snipping...'; }
    try {
      const scan = state.priceParseSeq;
      const editVersion = state.ritualEditVersion;
      const input = $('price-ritual-name-input').value;
      const res = await api.scanRitualOcr();
      if (editVersion !== state.ritualEditVersion || scan !== state.priceParseSeq || input !== $('price-ritual-name-input').value) return;
      if (res?.ok) {
        lookupRitualItemByName(res.text, { isFreshScan: true });
      } else if (res?.needsManualPaste) {
        showToast('Item Not Scanned', 'The app could not confirm that the new picture on your clipboard is this snip, so it was not read. Snip again, or type the item name.');
        $('price-ritual-name-input')?.focus();
      } else if (res?.error) {
        showToast('Ritual OCR Scan', res.error);
      }
    } catch (err) {
      showToast('Ritual OCR Scan', err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🔮 Snip Item (OCR)'; }
    }
  });
  renderAskChatThread({ force: true });
  api.onOpenDrawer(({ tab, openGen, gamePaused, inSafeZone, pauseReason }) => {
    openModal(tab || 'kb');
    if (typeof gamePaused === 'boolean' || pauseReason) {
      applyInitialPauseBanner(openGen, { gamePaused, inSafeZone, pauseReason });
    } else {
      activePauseConfirmGen = Number.isInteger(openGen) && openGen > 0 ? openGen : 0;
      if (pendingPauseConfirm && activePauseConfirmGen && pendingPauseConfirm.openGen === activePauseConfirmGen) {
        const buffered = pendingPauseConfirm;
        pendingPauseConfirm = null;
        showPauseAnswer(buffered);
      }
    }
  });
  api.onForceCloseModal?.((why) => {
    closeFeedbackReviewModal();
    if (state.modalOpen) closeModal(why?.mainHandled === true, false);
    if (state.hudEditMode) setHudEditMode(false);
    if (state.tutorialOpen) interruptTutorial();
  });
  api.onToast?.((payload) => {
    if (payload?.title || payload?.detail) {
      showToast(payload.title || 'PoE2 Companion', payload.detail || '');
    }
  });
  api.onToggleConnectedZones(() => { state.showConnectedZones = !state.showConnectedZones; renderZoneGuideWidget(); });
  if (api.onToggleZoneMinimize) {
    api.onToggleZoneMinimize(() => toggleZoneHudMinimize());
  }
  api.onToggleHudEdit(() => setHudEditMode(!state.hudEditMode));
  api.onZoneChanged(({ zone, inSafeZone, hasAreaCode, visitOffset, visits, batch, player, endedAt }) => {
    const owner = player ? player.trim().toLowerCase() : getActiveCharKey();
    if (batch?.length && owner) {
      // Include the visit spanning two reads unless Back cancelled that exact visit.
      const travel = batch.filter(v => !state.visitDwell?.cancelled || v.offset !== state.visitDwell.offset);
      if (player && travel.length) travel.at(-1).endedAt = endedAt;
      recordZonesSinceLogin(travel.map(v => v.zone), true, travel, owner);
    }
    if (player) return;
    state.pendingVisits = visits || [];
    state.guideVisitOffset = visitOffset;
    if (state.lastZoneSafety?.zone === zone && state.lastZoneSafety.inSafeZone !== inSafeZone) state.isAutoMinimizeDue = true;
    state.lastZoneSafety = { zone, inSafeZone, hasAreaCode: Boolean(hasAreaCode) };
    // A window that was opened in town did not pause the game. By now the player can be outside.
    if (pauseAnswer && typeof inSafeZone === 'boolean' && inSafeZone !== pauseAnswer.inSafeZone) showPauseAnswer({ ...pauseAnswer, inSafeZone });
    // A visit owns its clock. Losing or learning the character changes who
    // can receive credit, without starting another thirty seconds.
    if (state.visitDwell?.zone !== zone || (visitOffset != null && state.visitDwell.offset !== visitOffset)) {
      const dwell = state.visitDwell = { zone, offset: visitOffset, cancelled: cancelledVisit(visitOffset, owner) };
      setTimeout(async () => {
        if (state.visitDwell !== dwell) return;
        dwell.settled = true;
        if (visitOffset != null && !dwell.cancelled) settledVisits.add(visitOffset);
        if (dwell.advance && !dwell.cancelled) await dwell.advance();
        renderZoneGuideWidget();
      }, QUEST_DWELL_MS);
    }
    loadZoneGuide(zone);
  });
  if (api.onPanelState) {
    api.onPanelState(({ open }) => {
      if (state.clientConfig?.zoneGuideOptions?.autoMinimizeOnPanel === false) {
        if (state.zoneHudAutoMinimized) {
          state.zoneHudAutoMinimized = false;
          applyHudLayout();
        }
        return;
      }
      if (open) {
        if (!state.zoneHudPanelOverride && !state.zoneHudAutoMinimized) {
          state.zoneHudAutoMinimized = true;
          applyHudLayout();
        }
      } else {
        const changed = state.zoneHudAutoMinimized || state.zoneHudPanelOverride;
        state.zoneHudAutoMinimized = false;
        state.zoneHudPanelOverride = false;
        if (changed) applyHudLayout();
      }
    });
  }
  api.onCharacterUpdated(applyCharacterUpdate);
  api.onClientConfigUpdated?.((nextCfg) => {
    if (!nextCfg) return;
    adoptClientConfig(nextCfg);
    if (state.tutorialOpen) fillTutorialChoices();
    syncHotkeyUi();
    if (state.modalOpen && state.activeTab === 'settings') fillSettingsForm();
    renderZoneGuideWidget();
    renderGuideTabIfOpen();
  });
  api.onWhisper((whisper) => showWhisperBar(whisper));
  refreshVerisiumDialogueStatus({ rerender: true });
  api.onVerisiumEvent?.(async (ev) => {
    if (!ev || !ev.id) return;
    const incoming = {
      [ev.id]: {
        status: ev.status || 'auto',
        source: 'clientlog',
        evidence: ev.evidence || 'Detected live from Farrow dialogue',
        updatedAt: new Date().toISOString(),
      },
    };
    if (ev.regionComplete && typeof ev.act === 'number') {
      const actIds = {
        1: ['v_a1_grim_tangle', 'v_a1_hunting_grounds', 'v_a1_ogham_farmlands'],
        2: ['v_a2_bone_pits', 'v_a2_keth', 'v_a2_deshar'],
        3: ['v_a3_jungle_ruins', 'v_a3_venom_crypts', 'v_a3_azak_bog'],
      }[ev.act] || [];
      for (const rid of actIds) {
        incoming[rid] = { status: 'auto', source: 'clientlog', evidence: `Act ${ev.act} complete (${ev.evidence})`, updatedAt: new Date().toISOString() };
      }
    }
    if (ev.unverifiedCharacter === true) return;
    const hasEvChar = isRealCharacterName(ev.characterName);
    if (!hasEvChar && state.autoCharacterUnverified) return;
    const evScopeKey = getActiveVerisiumScopeKey(hasEvChar ? ev.characterName : '');
    await mergeVerisiumProgressAtomic(incoming, evScopeKey, true);
    if (state.activeTab === 'guide' && state.guideSubTab === 'verisium') renderPoE2GuideView();
    renderZoneGuideWidget();
    if (ev.status === 'auto') {
      showToast('🔮 Verisium Unlocked!', `${ev.zone || 'Runestone / Vault'} auto-checked from Farrow's dialogue!`);
    }
  });
  api.onQuestProgress?.(async (ev) => {
    if (!ev || !ev.kind) return;
    if (ev.unverifiedCharacter === true) return;
    const hasEvChar = isRealCharacterName(ev.characterName);
    if (!hasEvChar && state.autoCharacterUnverified) return;
    const evCharKey = hasEvChar
      ? String(ev.characterName).trim().toLowerCase()
      : getActiveCharKey();
    if (!evCharKey) return;
    const curMap = state.clientConfig?.characterProgress || {};
    const cur = curMap[evCharKey] || { visitedZones: [], manualStepOrder: null, checkedRewards: [], uncheckedRewards: [], rewardSources: {} };

    if (ev.kind === 'reward-prompt') {
      showToast('★ +2 Weapon Set Passive Skill Points Used', `Check off which quest book you used in PoE2 Guide → Permanent Buffs${ev.zone ? ` (used in ${ev.zone})` : ''}.`);
      return;
    }
    if (ev.kind === 'reward' && ev.rewardId) {
      if ((cur.uncheckedRewards || []).includes(ev.rewardId)) return;
      if ((cur.checkedRewards || []).includes(ev.rewardId)) return;
      await patchCharProgressAtomic(evCharKey, {
        autoAddRewards: [ev.rewardId],
        autoAddSource: 'clientlog',
      });
      if (state.activeTab === 'guide' && (state.guideSubTab === 'buffs' || state.guideSubTab === 'zones')) {
        renderPoE2GuideView();
      }
      renderZoneGuideWidget();
      if (!ev.initial) showToast('★ Permanent Buff Auto-Checked!', `${ev.label || 'Permanent Buff'} recorded from PoE 2 log (${ev.zone || 'Campaign'}).`);
      return;
    }
    if (ev.kind === 'quest-complete' && ev.completedZone) {
      const recorded = ev.initial && cur.completedDialogueZones?.includes(ev.completedZone);
      const allZ = state.allCampaignZones || [];
      const doneZ = findCampaignZoneByName(ev.completedZone, allZ);
      if (!doneZ || typeof doneZ.stepOrder !== 'number') return;
      const pickups = (doneZ.questDrops || []).filter(drop => drop.completedByZone === doneZ.name && drop.checkId).map(drop => drop.checkId);
      if (recorded && !pickups.some(id => cur.pickupCorrections?.[id] && cur.uncheckedRewards?.includes(id))) return;
      const isOptional = ev.optional === true || OPTIONAL_BRANCH_ZONE_KEYS.has(doneZ.name.toLowerCase());
      const questPatch = window.POE2_GUIDE?.applyPrerequisiteQuestCompletions?.(
        allZ, cur, doneZ.name, isOptional ? [] : (ev.completedPrerequisites || []),
      );
      if (!questPatch) return;
      if (!ev.initial || ev.logOffset != null) {
        questPatch.logOffset = ev.logOffset;
        questPatch.logTime = ev.logTime;
        questPatch.arrivedLater = ev.arrivedLater;
        questPatch.logSession = ev.session;
        questPatch.streamId = ev.streamId;
        questPatch.confirmedPickups = pickups;
      }

      let targetZ = isOptional ? null : findCampaignZoneByName(ev.nextZone, allZ);
      if (targetZ && (typeof targetZ.stepOrder !== 'number' || OPTIONAL_BRANCH_ZONE_KEYS.has(targetZ.name.toLowerCase()))) targetZ = null;
      if (!isOptional && !targetZ) {
        targetZ = allZ
          .filter((z) => typeof z.stepOrder === 'number' && z.stepOrder > doneZ.stepOrder && !z.isTown && !OPTIONAL_BRANCH_ZONE_KEYS.has(z.name.toLowerCase()))
          .sort((a, b) => a.stepOrder - b.stepOrder)[0] || null;
      }

      const view = window.POE2_GUIDE?.resolveSmartZoneView?.({ guide: state.currentZoneGuide, allZones: allZ, charProgress: cur });
      const currentOrder = Math.max(Number(view?.effectiveOrder || 0), Number(cur.questProgressOrder || 0));
      if (targetZ && currentOrder <= doneZ.stepOrder) {
        questPatch.questProgressOrder = Math.max(questPatch.questProgressOrder || 0, targetZ.stepOrder);
        const pin = window.POE2_GUIDE.campaignPin(cur.manualStepOrder, allZ);
        if (pin && pin >= doneZ.stepOrder && pin <= targetZ.stepOrder) {
          questPatch.manualStepOrder = null;
        }
      }
      // Even when the player has already advanced, retain the newly verified completion evidence.
      await patchCharProgressAtomic(evCharKey, questPatch);
      if (evCharKey === getActiveCharKey()) {
        renderZoneGuideWidget();
        if (state.activeTab === 'guide' && state.guideSubTab === 'zones') renderPoE2GuideView();
        if (ev.initial) return;
        if (targetZ && currentOrder <= doneZ.stepOrder) showToast('✓ Quest Auto-Completed', `${ev.reason || ev.completedZone} → Next: ${targetZ.name}`);
        else if (!(cur.completedDialogueZones || []).includes(doneZ.name)) showToast('✓ Quest Auto-Completed', ev.reason || ev.completedZone);
      }
    }
  });
function compareSemverPublic(a = '0.0.0', b = '0.0.0') {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function parseCriticalReleaseMeta(title = '', body = '') {
  const t = String(title || '');
  const b = String(body || '');
  const commentMatch = b.match(/<!--\s*CRITICAL_UPDATE\s*:\s*([^\n>]+?)\s*-->/i);
  if (commentMatch) return { critical: true, criticalReason: commentMatch[1].trim() };
  const reasonLine = b.match(/^\s*(?:\*\*)?Critical\s+Reason(?:\*\*)?\s*:\s*(.+)$/im);
  if (reasonLine) return { critical: true, criticalReason: reasonLine[1].replace(/\*\*/g, '').trim() };
  const titleMatch = t.match(/\[CRITICAL(?:\s*UPDATE)?\s*[:\-—]\s*([^\]]+)\]/i);
  if (titleMatch) return { critical: true, criticalReason: titleMatch[1].trim() };
  if (/\[CRITICAL(?:\s*UPDATE)?\]/i.test(t) || /^\s*#*\s*(?:🚨\s*)?CRITICAL\s+UPDATE/imu.test(b)) {
    return { critical: true, criticalReason: 'Important security, stability, or compliance fix — please update ASAP' };
  }
  return { critical: false, criticalReason: '' };
}

function isTrustedPublicReleaseUrl(url = '') {
  return /^https:\/\/github\.com\/mistapitts\/poe2-companion-public\//i.test(String(url || '').trim());
}

function clearPublicUpdateAdvertisement() {
  state.latestRelease = null;
  for (const id of ['zone-update-pill', 'update-banner', 'update-critical-reason']) {
    $(id)?.classList.add('hidden');
    $(id)?.classList.remove('critical');
  }
}
async function checkForPublicUpdates(manual = false) {
  if (!manual && state.clientConfig?.autoCheckUpdatesAndGuides === false) return;
  const sequence = state.publicUpdateSequence = (state.publicUpdateSequence || 0) + 1;
  const current = () => state.publicUpdateSequence === sequence;
  const reportFailure = (title, detail) => {
    if (!current()) return;
    if (manual) showToast(title, detail);
    else retryLater(checkForPublicUpdates);
  };
  const appVersion = await readAppVersion();
  if (!current()) return;
  if (!appVersion) {
    reportFailure('Update Check Unavailable', 'The app could not read its own version, so it cannot tell whether an update is newer. The latest version is listed on the GitHub Releases page.');
    return;
  }
  try {
    const res = await fetch('https://api.github.com/repos/mistapitts/poe2-companion-public/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!current()) return;
    if (!res.ok) {
      if (res.status === 404 || res.status === 410) clearPublicUpdateAdvertisement();
      reportFailure('Update Check Unavailable', `GitHub returned HTTP ${res.status}. Try again in a minute.`);
      return;
    }
    const rel = await res.json();
    if (!current()) return;
    const latestVersion = String(rel?.tag_name || '').replace(/^v/i, '').trim();
    if (!/^\d+\.\d+\.\d+$/.test(latestVersion) || rel?.draft || rel?.prerelease || rel?.broken || rel?.yanked || rel?.withdrawn
      || /^\s*\[(?:broken|yanked|withdrawn)\]/i.test(String(rel?.name || ''))
      || /<!--\s*poe2-companion:\s*(?:broken|yanked|withdrawn)\s*-->/i.test(String(rel?.body || ''))) {
      clearPublicUpdateAdvertisement();
      reportFailure('Update Check Unavailable', 'GitHub did not say which version is the latest. Try again later.');
      return;
    }
    if (compareSemverPublic(latestVersion, state.appVersion) <= 0) {
      clearPublicUpdateAdvertisement();
      if (manual) showToast('Up to Date', `You are running the latest version (v${state.appVersion}).`);
      return;
    }
    const crit = parseCriticalReleaseMeta(rel?.name || '', rel?.body || '');
    const fallbackUrl = 'https://github.com/mistapitts/poe2-companion-public/releases/latest';
    const setupAsset = (rel?.assets || []).find((a) => /Setup\.exe$/i.test(a?.name || ''));
    const candidateUrl = setupAsset?.browser_download_url || rel?.html_url || fallbackUrl;
    const releaseUrl = isTrustedPublicReleaseUrl(candidateUrl) ? candidateUrl : fallbackUrl;
    state.latestRelease = {
      latestVersion,
      releaseUrl,
      htmlUrl: rel?.html_url || releaseUrl,
      critical: crit.critical,
      criticalReason: crit.criticalReason,
      body: String(rel?.body || ''),
    };

    const pill = $('zone-update-pill');
    if (pill) {
      pill.textContent = crit.critical ? `🚨 CRITICAL v${latestVersion}` : `⬆ v${latestVersion}`;
      pill.classList.toggle('critical', crit.critical);
      pill.classList.remove('hidden');
    }
    const bannerEl = $('update-banner');
    const headlineEl = $('update-banner-headline');
    const reasonEl = $('update-critical-reason');
    const installBtn = $('update-install-btn');
    if (bannerEl) bannerEl.classList.toggle('critical', crit.critical);
    if (headlineEl) {
      headlineEl.innerHTML = crit.critical
        ? `<strong>🚨 CRITICAL UPDATE (<span id="update-version-label">v${escapeHtml(latestVersion)}</span>) — Update ASAP</strong>`
        : `<strong>⬆ New Update Available (<span id="update-version-label">v${escapeHtml(latestVersion)}</span>)</strong> — Updating keeps all your settings &amp; HUD layout intact.`;
    }
    if (reasonEl) {
      reasonEl.textContent = crit.critical ? `Reason: ${crit.criticalReason} · Settings & HUD layout are preserved.` : '';
      reasonEl.classList.toggle('hidden', !crit.critical);
    }
    if (installBtn) {
      installBtn.classList.toggle('btn-critical-update', crit.critical);
      installBtn.classList.toggle('btn-primary', !crit.critical);
      installBtn.textContent = crit.critical ? '🚨 CRITICAL UPDATE — Update ASAP' : 'Download Update ↗';
    }
    const notesLines = String(rel?.body || '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^[-*•]\s+/.test(l))
      .slice(0, 6)
      .map((l) => `<li>${escapeHtml(l.replace(/^[-*•]\s+/, '').replace(/\*\*/g, ''))}</li>`)
      .join('');
    if ($('update-changelog-box')) {
      $('update-changelog-box').innerHTML = `<div class="update-changelog-title">What's new in v${escapeHtml(latestVersion)}:</div><ul>${notesLines || '<li>New improvements and bug fixes on GitHub Releases.</li>'}</ul>`;
    }
    if (bannerEl) bannerEl.classList.remove('hidden');
    if (manual) {
      showToast(
        crit.critical ? `🚨 CRITICAL UPDATE v${latestVersion}` : `Update v${latestVersion} Ready!`,
        crit.critical ? `Reason: ${crit.criticalReason}` : 'Click Download Update in the banner above.'
      );
    }
  } catch {
    reportFailure('Update Check Offline', 'Could not reach GitHub Releases right now.');
  }
}

  $('update-whats-new-btn')?.addEventListener('click', () => {
    $('update-changelog-box')?.classList.toggle('hidden');
  });
  $('update-dismiss-btn')?.addEventListener('click', () => {
    $('update-banner')?.classList.add('hidden');
  });
  async function runReleaseAction(button, action) {
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      const result = await action();
      if (result && !result.ok && !result.cancelled) {
        showToast(result.code === 'PORTABLE_COPY' ? 'Portable Copy' : 'Version Not Changed', result.error);
      }
    } catch { showToast('Version Not Changed', 'The release could not be opened. Try again later.'); }
    finally { button.disabled = false; }
  }
  $('update-install-btn')?.addEventListener('click', event => {
    const version = state.latestRelease?.latestVersion;
    if (version) return runReleaseAction(event.currentTarget, () => api.installPublicUpdate(version));
  });
  $('revert-public-release-btn')?.addEventListener('click', event =>
    runReleaseAction(event.currentTarget, () => api.revertPublicRelease()));
  $('check-updates-now-btn').addEventListener('click', () => checkForPublicUpdates(true));
  checkForPublicUpdates(false);
  // Defensive failsafe: never allow an invisible transparent overlay to trap desktop clicks
  document.addEventListener('mousedown', (e) => {
    const modalHidden = $('modal-shell')?.classList.contains('hidden');
    const tutorialHidden = $('tutorial-shell')?.classList.contains('hidden');
    if (modalHidden && tutorialHidden && !state.hudEditMode && !legalModalVisible('legal-welcome-modal') && !legalModalVisible('legal-document-modal') && !e.target?.closest?.('.hud-widget, .hud-interactive')) {
      state.modalOpen = false;
      state.tutorialOpen = false;
      api.setInteractive(false);
    }
  });

  api.onHotkeyErrors?.((list) => {
    if (Array.isArray(list)) {
      adoptClientConfig({ ...state.clientConfig, hotkeyErrors: list });
      fillHotkeyFields();
      state.hotkeyConflictToast?.remove();
      state.hotkeyConflictToast = list.length ? showToast('⚠ Hotkey Problem', list.join(' ')) : null;
    }
  });
  // Signal main process ONLY after all IPC listeners & DOM handlers are wired so first-run UI opens cleanly
  api.notifyRendererReady?.();
}

init().catch((err) => {
  console.error('[PoE2 Companion] Startup init failed:', err);
  try { api.setInteractive(false); } catch { /* ignore */ }
  try { showToast('Startup Error', err?.message || 'Overlay failed to initialize cleanly.'); } catch { /* ignore */ }
});
