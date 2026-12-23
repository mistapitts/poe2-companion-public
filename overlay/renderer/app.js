const api = window.poe2Overlay;

const state = {
  apiBase: 'http://127.0.0.1:4829',
  localApiToken: '',
  clientConfig: null,
  hubSettings: null,
  providers: [],
  fetchedModels: [],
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
  priceSearchSeq: 0,
  priceAutoSeq: 0,
  priceRequests: null, // the AbortController of everything running for the item and league on screen
  priceAutoEligible: false,
  priceManualTouched: false,
  priceAutoTradeUrl: null,
  ninjaSearchResults: null,
  ninjaSearchTimer: null,
  lastAskQA: null,
  parsedItem: null,
  waystoneDanger: null,
  lastTradeUrl: null,
  answerHideTimer: null,
  whisperHideTimer: null,
  activeWhisper: null,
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

function logAction(source, action, detail = null) {
  try { api?.logAction?.(source, action, detail); } catch { /* ignore */ }
}

window.addEventListener('error', (e) => {
  logAction('error', 'window:error', `${e.message || 'Unknown error'} @ ${e.filename || ''}:${e.lineno || 0}`);
});
window.addEventListener('unhandledrejection', (e) => {
  const msg = e?.reason?.message || String(e?.reason || 'Unhandled rejection');
  logAction('error', 'window:unhandledrejection', msg.slice(0, 240));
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
  const chName = characterName || state.autoCharacter?.name || window.POE2_BUILD_COACH_BRIDGE?.getBuildInfo?.()?.characterName || 'all';
  return `${lg}|${toKey(chName) || 'all'}`;
}

function getVerisiumProgress(scopeKey = getActiveVerisiumScopeKey()) {
  const byScope = state.clientConfig?.verisiumProgressByScope || {};
  const scoped = byScope[scopeKey] || byScope[scopeKey.replace(/[^a-z0-9_|-]+/g, '_')];
  if (scoped && typeof scoped === 'object') return { ...scoped };
  const legacy = state.clientConfig?.verisiumProgress;
  return Object.keys(byScope).length === 0 && legacy && typeof legacy === 'object' ? { ...legacy } : {};
}

async function mergeVerisiumProgressAtomic(incoming, explicitScopeKey = '') {
  const scopeKey = explicitScopeKey || getActiveVerisiumScopeKey();
  if (api.mergeVerisiumProgress) {
    const res = await api.mergeVerisiumProgress({ scopeKey, incoming });
    if (res?.clientConfig) state.clientConfig = res.clientConfig;
    return res?.progress || getVerisiumProgress(scopeKey);
  }
  const merged = mergeVerisiumRecords(getVerisiumProgress(scopeKey), incoming);
  const byScope = { ...(state.clientConfig?.verisiumProgressByScope || {}), [scopeKey]: merged };
  state.clientConfig = await api.saveClientConfig({ verisiumProgressByScope: byScope });
  return merged;
}

async function toggleVerisiumEntryAtomic(entryId, checked, { reset = false } = {}) {
  const scopeKey = getActiveVerisiumScopeKey();
  if (api.toggleVerisiumEntry) {
    const res = await api.toggleVerisiumEntry({ scopeKey, entryId, checked: reset ? null : checked, reset });
    if (res?.clientConfig) state.clientConfig = res.clientConfig;
    return res?.progress || getVerisiumProgress();
  }
  const cur = getVerisiumProgress();
  if (reset || checked === null) {
    delete cur[entryId];
  } else {
    cur[entryId] = checked
      ? { status: 'manual', source: 'user', evidence: 'Marked unlocked by you', updatedAt: new Date().toISOString() }
      : { status: 'manual_off', source: 'user', evidence: "Unchecked by you (won't auto-recheck)", updatedAt: new Date().toISOString() };
  }
  const byScope = { ...(state.clientConfig?.verisiumProgressByScope || {}), [scopeKey]: cur };
  state.clientConfig = await api.saveClientConfig({ verisiumProgressByScope: byScope });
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
const VERISIUM_STATUS_RANK = { missing: 0, visited: 1, nearby: 2, auto: 3, verified: 4, manual: 5, manual_off: 6 };

function mergeVerisiumRecords(baseMap, incomingMap) {
  const next = { ...(baseMap || {}) };
  for (const [id, rec] of Object.entries(incomingMap || {})) {
    if (!rec || !rec.status) continue;
    const prev = next[id];
    const prevRank = VERISIUM_STATUS_RANK[prev?.status || 'missing'] ?? 0;
    const nextRank = VERISIUM_STATUS_RANK[rec.status] ?? 0;
    if (!prev || nextRank >= prevRank) {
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
  const formatInline = (text) => escapeHtml(text)
    .replace(/`([^`\n]+)`/g, '<code class="md-code">$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  const normalized = String(md || '')
    .replace(/\r\n?/g, '\n')
    .replace(/([.!?—])\s+(\d+\.\s+\*\*[^*\n]+\*\*)/g, '$1\n\n$2')
    .replace(/([.!?:—])\s+(-\s+\*\*[^*\n]+\*\*)/g, '$1\n$2');
  const lines = normalized.split('\n');
  const blocks = [];
  let para = [];
  let listType = null;
  let listItems = [];

  const flushPara = () => {
    if (!para.length) return;
    blocks.push(`<p class="md-p">${para.map(formatInline).join('<br/>')}</p>`);
    para = [];
  };
  const flushList = () => {
    if (!listItems.length) return;
    const tag = listType === 'ol' ? 'ol' : 'ul';
    const cls = listType === 'ol' ? 'md-list md-ol' : 'md-list';
    blocks.push(`<${tag} class="${cls}">${listItems.map((it) => `<li>${formatInline(it)}</li>`).join('')}</${tag}>`);
    listType = null;
    listItems = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }
    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      flushPara();
      flushList();
      blocks.push(`<div class="md-heading">${formatInline(headingMatch[1])}</div>`);
      continue;
    }
    const ulMatch = line.match(/^(?:[-*•])\s+(.+)$/);
    if (ulMatch) {
      flushPara();
      if (listType && listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(ulMatch[1]);
      continue;
    }
    const olMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      flushPara();
      if (listType && listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(olMatch[1]);
      continue;
    }
    flushList();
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
function applyHubSettings({ settings, agentInboxWarnings = [] }) {
  state.hubSettings = settings;
  followSettingsLeague();
  updateActiveProviderPill();
  if ($('build-goal-mode-select')) $('build-goal-mode-select').value = settings.goalTriageMode || 'math';
  const box = $('agent-inbox-warnings');
  if (!box) return;
  box.textContent = agentInboxWarnings.map((w) => w.message).join('\n');
  box.classList.toggle('hidden', !agentInboxWarnings.length);
}

async function saveHubSettings(patch) {
  applyHubSettings(await localFetch('/api/settings', { method: 'POST', body: JSON.stringify(patch) }));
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

function renderAutoCharacterStrip() {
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

  for (const key of ['zoneGuide', 'answerCard', 'whisperBar', 'toastStack']) {
    const el = $(`widget-${key}`);
    const box = layout[key];
    if (!el || !box) continue;
    const left = box.x < 0 ? Math.max(8, vw + box.x) : Math.min(vw - 120, box.x);
    const top = box.y < 0 ? Math.max(8, vh + box.y) : Math.min(vh - 80, box.y);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    if (key === 'zoneGuide') {
      const minimized = !state.hudEditMode && (state.zoneHudManualMinimized || state.zoneHudAutoMinimized);
      el.classList.toggle('zone-minimized', minimized);
      el.classList.toggle('hud-interactive', minimized);
      const minBtn = $('zone-minimize-btn');
      if (minBtn) {
        minBtn.textContent = minimized ? '+' : '—';
        minBtn.title = minimized ? 'Expand Zone Guide (Alt+Z)' : 'Minimize to Left Wall (Alt+Z)';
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
        el.style.maxHeight = '210px';
      } else {
        el.style.width = `${box.width}px`;
        el.style.minWidth = '';
        el.style.maxWidth = '';
        el.style.maxHeight = 'none';
      }
    } else {
      el.style.width = `${box.width}px`;
      el.style.maxHeight = `${box.height}px`;
    }
  }
}

async function persistWidgetRect(widgetKey, el) {
  const rect = el.getBoundingClientRect();
  const patch = {
    hudLayout: {
      [widgetKey]: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(Math.max(90, rect.height)),
        visible: true,
      },
    },
  };
  state.clientConfig = await api.saveClientConfig(patch);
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
        const onMove = (mv) => {
          const nw = Math.max(220, Math.min(760, rect.width + (mv.clientX - startX)));
          const nh = Math.max(95, Math.min(620, rect.height + (mv.clientY - startY)));
          widget.style.width = `${nw}px`;
          widget.style.maxHeight = `${nh}px`;
          widget.style.height = `${nh}px`;
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          widget.style.height = '';
          persistWidgetRect(key, widget);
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
    closeModal(true);
    api.setInteractive(true);
    $('widget-zoneGuide').classList.remove('hidden');
    if (!state.currentZoneGuide) loadZoneGuide('Clearfell', { recordVisit: false });
    $('widget-answerCard').classList.remove('hidden');
    if (!$('answer-body').textContent.trim()) {
      $('answer-badge').textContent = 'AI Answer Preview';
      $('answer-body').textContent = 'AI answers appear here in a click-through corner card while you play.';
    }
    $('widget-whisperBar').classList.remove('hidden');
    if (!state.activeWhisper) {
      state.whisperPreviewMode = true;
      renderWhisperBar({ sender: 'ExileBuyer', isTrade: true, item: 'Expert Dualstring Bow', price: '15 exalted', stashTab: 'Sell 1' });
    }
  } else {
    state.previewZone = null;
    ++state.previewZoneReqSeq;
    if (!state.activeWhisper) $('widget-whisperBar').classList.add('hidden');
    renderZoneGuideWidget();
    if ($('answer-badge').textContent === 'AI Answer Preview') $('widget-answerCard').classList.add('hidden');
    api.setInteractive(false);
  }
}

// ==========================================
// PER-CHARACTER QUEST PROGRESS & SMART ZONE GUIDE
// ==========================================
function getActiveCharKey() {
  if (state.autoCharacterUnverified) return '';
  const ch = state.autoCharacter || state.clientConfig?.autoCharacter;
  return (ch?.name || 'default').trim().toLowerCase() || 'default';
}

function getManualCharKey() {
  const ch = state.autoCharacter || state.clientConfig?.autoCharacter;
  return (ch?.name || 'default').trim().toLowerCase() || 'default';
}

function normalizeZoneKey(value) {
  return String(value || '').trim().toLowerCase().replace(/\s*\([^)]*\)\s*$/g, '').replace(/^the\s+/, '').replace(/\s+/g, ' ').trim();
}

function findCampaignZoneByName(value, zones = state.allCampaignZones || []) {
  const exact = String(value || '').trim().toLowerCase();
  if (!exact) return null;
  const key = normalizeZoneKey(value);
  const names = (zone) => [zone.name, ...(zone.aliases || [])];
  return zones.find((zone) => names(zone).some((name) => String(name || '').trim().toLowerCase() === exact))
    || zones.find((zone) => names(zone).some((name) => normalizeZoneKey(name) === key)) || null;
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
  state.currentZoneGuide = null;
  state.currentZoneKbEntries = [];
  state.currentZoneUnconfirmed = false;
}

function applyCharacterUpdate(ch) {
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
  if (!sameCharacter) {
    clearZoneState();
    state.autoCharacter = { ...ch, furthestAct: null };
    renderZoneGuideWidget();
  } else {
    state.autoCharacter = { ...ch, furthestAct: actRank(previous?.furthestAct) > actRank(ch.furthestAct) ? previous.furthestAct : ch.furthestAct };
  }
  renderAutoCharacterStrip();
  buildAdvisor?.onCharacterChanged?.(state.autoCharacter);
}

function getActiveCharProgress() {
  const key = getActiveCharKey() || getManualCharKey() || 'default';
  const map = state.clientConfig?.characterProgress || {};
  return map[key] || { visitedZones: [], manualStepOrder: null, checkedRewards: [] };
}

async function patchCharProgressAtomic(charKey, patch) {
  const safeKey = String(charKey || getActiveCharKey()).trim().toLowerCase() || 'default';
  if (api.patchCharProgress) {
    const res = await api.patchCharProgress(safeKey, patch);
    if (res?.clientConfig) state.clientConfig = res.clientConfig;
    return res?.entry || getActiveCharProgress();
  }
  const map = state.clientConfig?.characterProgress || {};
  const cur = map[safeKey] || { visitedZones: [], manualStepOrder: null, checkedRewards: [], uncheckedRewards: [], rewardSources: {} };
  const nextEntry = { ...cur, ...patch };
  state.clientConfig = await api.saveClientConfig({
    characterProgress: { [safeKey]: nextEntry },
  });
  return nextEntry;
}

async function saveActiveCharProgress(patch, { charKey = null } = {}) {
  return patchCharProgressAtomic(charKey || getActiveCharKey(), patch);
}

const QUEST_DWELL_MS = 30_000;
const OPTIONAL_BRANCH_ZONE_KEYS = new Set([
  'mud burrow',
  'freythorn',
  'trial of the sekhemas',
  'lightless passage',
  'the well of souls',
  'the temple of chaos',
  'the venom crypts',
  'the azak bog',
  'the molten vault',
  'the grand arena',
  'blighted crypt',
  'den of pleasure',
  "plunder's point",
  'lost catacombs',
  'skull of the titan',
  'mystic refuge',
]);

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
  const canonicalVisited = (cur.visitedZones || []).map((z) => findCampaignZoneByName(z)?.name || z);
  const nextVisited = [...new Set([...canonicalVisited, zoneName])];
  const changed = JSON.stringify(nextVisited) !== JSON.stringify(cur.visitedZones || []);
  const isOptionalBranch = Boolean(zoneObj && OPTIONAL_BRANCH_ZONE_KEYS.has(zoneObj.name.toLowerCase()));

  let currentQuestOrder = typeof cur.questProgressOrder === 'number' ? cur.questProgressOrder : 0;
  if (currentQuestOrder === 0 && (cur.visitedZones || []).length > 0) {
    for (const vName of cur.visitedZones) {
      const z = findCampaignZoneByName(vName);
      if (z && typeof z.stepOrder === 'number' && !z.isTown && !OPTIONAL_BRANCH_ZONE_KEYS.has(z.name.toLowerCase()) && z.stepOrder > currentQuestOrder) {
        currentQuestOrder = z.stepOrder;
      }
    }
  }

  const patch = { visitedZones: nextVisited };
  const isNewForwardZone =
    zoneObj && !isOptionalBranch && typeof zoneObj.stepOrder === 'number' && !zoneObj.isTown && zoneObj.stepOrder > currentQuestOrder;

  if (isNewForwardZone && currentQuestOrder === 0) {
    patch.questProgressOrder = zoneObj.stepOrder;
  } else if (currentQuestOrder > 0 && typeof cur.questProgressOrder !== 'number') {
    patch.questProgressOrder = currentQuestOrder;
  }

  if (changed || patch.questProgressOrder !== undefined) {
    await saveActiveCharProgress(patch, { charKey: ownerCharKey });
  }

  if (isNewForwardZone && currentQuestOrder > 0 && state.questDwellGen === dwellGen && getActiveCharKey() === ownerCharKey) {
    const targetZoneName = zoneObj.name;
    const targetOrder = zoneObj.stepOrder;
    state.questAdvanceTimer = setTimeout(async () => {
      state.questAdvanceTimer = null;
      if (state.questDwellGen !== dwellGen) return;
      if (getActiveCharKey() !== ownerCharKey) return;
      if (String(state.currentZone || '').toLowerCase() !== targetZoneName.toLowerCase()) return;
      const latest = getActiveCharProgress();
      const nextPatch = { questProgressOrder: Math.max(Number(latest.questProgressOrder || 0), targetOrder) };
      if (latest.manualStepOrder && targetOrder >= latest.manualStepOrder) {
        nextPatch.manualStepOrder = null;
      }
      await saveActiveCharProgress(nextPatch, { charKey: ownerCharKey });
      renderZoneGuideWidget();
    }, QUEST_DWELL_MS);
  }
}

async function nudgeQuestStep(delta) {
  cancelPendingQuestDwell();
  const steps = (state.allCampaignZones || [])
    .filter((z) => typeof z.stepOrder === 'number' && !z.isTown)
    .map((z) => z.stepOrder)
    .filter((v, i, a) => a.indexOf(v) === i)
    .sort((a, b) => a - b);
  if (!steps.length) return;
  const view = window.POE2_GUIDE.resolveSmartZoneView({
    guide: state.currentZoneGuide,
    allZones: state.allCampaignZones,
    charProgress: getActiveCharProgress(),
  });
  const curOrder = view.effectiveOrder || (state.currentZoneGuide?.stepOrder || steps[0]);
  let idx = steps.findIndex((s) => s >= curOrder);
  if (idx === -1) idx = steps.length - 1;
  const nextIdx = Math.max(0, Math.min(steps.length - 1, idx + delta));
  await saveActiveCharProgress(
    { manualStepOrder: steps[nextIdx], questProgressOrder: steps[nextIdx], allowQuestRewind: true },
    { charKey: getActiveCharKey() || getManualCharKey() },
  );
  renderZoneGuideWidget();
  const targetZ = state.allCampaignZones.find((z) => z.stepOrder === steps[nextIdx] && !z.isTown);
  if (targetZ) showToast('Quest Step Updated', `Active Quest: Act ${targetZ.act} · ${targetZ.name}`);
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
  if (state.activeTab === 'guide' && (state.guideSubTab === 'buffs' || state.guideSubTab === 'zones')) {
    renderPoE2GuideView();
  }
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

function renderPoE2GuideView() {
  if (!window.POE2_GUIDE) return;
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
      await patchCharProgressAtomic(getActiveCharKey() || getManualCharKey(), {
        manualToggle: { rewardId, checked: Boolean(checked) },
      });
      renderPoE2GuideView();
    },
    onToggleVerisium: async (entryId, checked) => {
      await toggleVerisiumEntryAtomic(entryId, checked);
      logAction('renderer', 'verisium:toggle', { entryId, checked });
      renderPoE2GuideView();
      renderZoneGuideWidget();
    },
    onResetVerisiumEntry: async (entryId) => {
      await toggleVerisiumEntryAtomic(entryId, null, { reset: true });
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
          showToast('✅ PoE 2 Dialogue Logging is ON!', 'Future Runestones & Vaults will auto-check live! Any runes found before turning this on must be checked manually.');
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
        const scopeKeyAtStart = getActiveVerisiumScopeKey();
        const charName = state.autoCharacter?.name || window.POE2_BUILD_COACH_BRIDGE?.getBuildInfo?.()?.characterName || '';
        const res = await api.scanVerisiumLog({ characterName: charName, onlyMatchingCharacter: Boolean(charName) });
        if (res?.dialogueLog) applyVerisiumDialogueStatus(res.dialogueLog);
        if (!res?.ok) {
          renderPoE2GuideView();
          showToast('Verisium Log Scan', res?.error || 'Could not read Client.txt');
          return;
        }
        await mergeVerisiumProgressAtomic(res.detected || {}, scopeKeyAtStart);
        renderPoE2GuideView();
        renderZoneGuideWidget();
        const scopeLabel = res.filteredByCharacter && charName ? ` for ${charName}` : '';
        const autoCount = res.summary?.autoCount || 0;
        const visitedCount = res.summary?.visitedCount || 0;
        const visitedNote = visitedCount > 0 ? ` (+${visitedCount} visited zone${visitedCount === 1 ? '' : 's'})` : '';
        if (res.dialogueLog?.found && res.dialogueLog?.enabled === false && autoCount === 0) {
          showToast(
            '⚠ PoE 2 Dialogue Logging is OFF',
            `Confirmed 0 Runestones/Vaults${visitedNote} because PoE 2's "Output Dialogue to Chat" is OFF. Turn it ON in PoE 2 (Options → UI → Chat), hit Save, and click Re-check — past runes won't populate retroactively.`
          );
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
      const pinnedScope = getActiveVerisiumScopeKey();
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
          await mergeVerisiumProgressAtomic(incoming, pinnedScope);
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
}

function renderZoneGuideWidget() {
  const opts = state.clientConfig?.zoneGuideOptions || {};
  const widget = $('widget-zoneGuide');
  const preview = state.previewZone;
  const g = preview ? preview.guide : state.currentZoneGuide;
  const zoneName = preview ? preview.name : state.currentZone;
  const zoneKbEntries = preview ? preview.entries : state.currentZoneKbEntries;

  if (opts.enabled === false || (!g && !zoneKbEntries.length && !zoneName)) {
    if (!state.hudEditMode) widget.classList.add('hidden');
    return;
  }

  widget.classList.remove('hidden');
  widget.classList.toggle('chase-boss', Boolean(g?.isEndgameBossMap));
  const isHideoutZone = !g && /\bhideout\b/i.test(zoneName || '');
  const charLvl = Number(state.autoCharacter?.level || 0);
  const isLikelyEndgameFallback = !g && !isHideoutZone && charLvl >= 65;
  const actLabel = g ? (typeof g.act === 'number' ? `Act ${g.act}` : String(g.act)) : (isHideoutZone ? 'Hideout' : isLikelyEndgameFallback ? 'Endgame Map' : 'Zone');
  $('zone-widget-act').textContent = preview ? `Preview · ${actLabel}` : g?.isEndgameBossMap ? '🔥 CHASE BOSS' : actLabel;
  $('zone-widget-name').textContent = g?.name || zoneName || 'Unknown Zone';

  const smart = window.POE2_GUIDE
    ? window.POE2_GUIDE.resolveSmartZoneView({
        guide: g,
        allZones: state.allCampaignZones,
        charProgress: preview ? null : getActiveCharProgress(),
      })
    : { stageOverride: null, activeCampaignStep: null, isRevisitingEarlier: false, routeToQuest: null, infoPendingBanner: null };

  const parts = [];
  if (!g && zoneName) {
    const pkLabel = escapeHtml(getPriceCheckHotkeyDisplay());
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
  if (g?.verisiumNote) {
    const vId = VERISIUM_ZONE_TO_ID[String(g.name || '').toLowerCase()];
    const vRec = vId ? getVerisiumProgress()[vId] : null;
    const vDone = vRec && (vRec.status === 'auto' || vRec.status === 'verified' || vRec.status === 'manual');
    const vPrefix = vDone
      ? '✅ Verisium Unlocked Here: '
      : vRec?.status === 'nearby'
        ? '📡 Farrow Sensed Runestone Nearby — Click It! · '
        : '🔮 NOT FOUND YET — ';
    parts.push(`<div class="verisium-banner">${escapeHtml(vPrefix)}${escapeHtml(g.verisiumNote)}</div>`);
  }

  if (g && opts.showCampaignGuide !== false) {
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
    if (smart.isRevisitingEarlier && !r.permanent) return false;
    return true;
  });
  if (g && opts.showRewardsAdvisor !== false && visibleRewards.length) {
    const items = visibleRewards
      .map((r) => {
        const cls = r.permanent ? 'permanent' : r.priority === 'skip' ? 'skip' : '';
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
        const perm = (c.rewards || []).filter((r) => r.permanent);
        const summary = perm.length
          ? perm.map((p) => `★ ${p.target}: ${p.reward}`).join(' | ')
          : c.nextZone ? `Leads → ${c.nextZone}` : 'No permanent buffs';
        return `<div class="reward-item ${perm.length ? 'permanent' : ''}"><strong>${escapeHtml(c.name)}:</strong> ${escapeHtml(summary)}</div>`;
      })
      .join('');
    parts.push(`<div class="connected-box"><div class="zone-section-label">Connected Zones (Alt+C to hide)</div>${connHtml}</div>`);
  }

  if (zoneKbEntries.length) {
    const notes = zoneKbEntries.slice(0, 2).map((e) => `<div class="reward-item"><strong>KB · ${escapeHtml(e.heading)}</strong></div>`).join('');
    parts.push(`<div class="zone-section"><div class="zone-section-label">Personal Notes</div>${notes}</div>`);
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

async function loadZoneGuide(zoneName, { recordVisit = true } = {}) {
  if (!zoneName) return;
  zoneName = findCampaignZoneByName(zoneName)?.name || zoneName;
  if (!recordVisit) {
    const previewSeq = ++state.previewZoneReqSeq;
    try {
      const data = await localFetch(`/api/kb/zone?name=${encodeURIComponent(zoneName)}`);
      if (previewSeq !== state.previewZoneReqSeq) return;
      state.previewZone = { name: data.campaignGuide?.name || zoneName, guide: data.campaignGuide || null, entries: data.entries || [] };
      renderZoneGuideWidget();
    } catch { /* leave the live guide intact */ }
    return;
  }
  ++state.previewZoneReqSeq;
  state.previewZone = null;
  const reqSeq = ++state.zoneReqSeq;
  const ownerCharKey = getActiveCharKey();
  if (normalizeZoneKey(state.currentZone) !== normalizeZoneKey(zoneName)) {
    cancelPendingQuestDwell();
    state.lastRecordedZoneKey = null;
  }
  state.currentZone = zoneName;
  state.currentZoneUnconfirmed = Boolean(state.autoCharacterUnverified);
  // The guide is shown to whoever is playing. Only the confirmed character that entered the zone is credited.
  const isOwnerPlaying = () => Boolean(ownerCharKey) && getActiveCharKey() === ownerCharKey;
  try {
    const data = await localFetch(`/api/kb/zone?name=${encodeURIComponent(zoneName)}`);
    if (reqSeq !== state.zoneReqSeq) return;
    zoneName = data.campaignGuide?.name || zoneName;
    state.currentZone = zoneName;
    state.currentZoneGuide = data.campaignGuide || null;
    state.currentZoneKbEntries = data.entries || [];
    const visitKey = `${ownerCharKey}|${normalizeZoneKey(zoneName)}`;
    if (isOwnerPlaying() && state.lastRecordedZoneKey !== visitKey) {
      state.lastRecordedZoneKey = visitKey;
      await recordVisitedZone(zoneName, state.currentZoneGuide);
      if (reqSeq !== state.zoneReqSeq) return;
    }
    const inTownOrHideout = Boolean(state.currentZoneGuide?.isTown) || /\bhideout\b/i.test(zoneName);
    if (state.clientConfig?.zoneGuideOptions?.autoMinimizeInTown) {
      state.zoneHudAutoMinimized = inTownOrHideout;
      state.zoneHudPanelOverride = false;
    } else if (state.zoneHudAutoMinimized) {
      state.zoneHudAutoMinimized = false;
    }
    applyHudLayout();
    if (data.campaignGuide?.act !== undefined) {
      const rank = actRank(data.campaignGuide.act);
      const actStr = rank === 99 ? 'Endgame' : `Act ${rank}`;
      const cur = state.autoCharacter;
      if (!state.autoCharacterUnverified && cur?.name && rank > 0 && isOwnerPlaying() && rank > actRank(cur.furthestAct)) {
        state.autoCharacter = { ...cur, furthestAct: actStr };
        api.saveClientConfig({ autoCharacter: state.autoCharacter });
        renderAutoCharacterStrip();
      }
    }
    renderZoneGuideWidget();
    buildAdvisor?.onZoneChanged?.(zoneName);
  } catch { /* ignore */ }
}

async function populatePreviewZonesDropdown() {
  const sel = $('hud-preview-zone-select');
  try {
    const data = await localFetch('/api/campaign/zones');
    state.allCampaignZones = data.zones || [];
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
    if (state.currentZone) renderZoneGuideWidget();
  } catch { /* ignore */ }
}

// ==========================================
// TRADE WHISPER BAR
// ==========================================
function renderWhisperBar(w) {
  $('whisper-badge').textContent = w.isTrade ? 'Trade Whisper' : 'Whisper';
  $('whisper-sender').textContent = w.sender || 'Exile';
  $('whisper-price').textContent = w.price ? `· ${w.price}` : '';
  const details = [];
  if (w.item) details.push(w.item);
  if (w.stashTab) details.push(`Tab: "${w.stashTab}"`);
  if (!details.length && w.message) details.push(w.message);
  $('whisper-item-line').textContent = details.join('  ·  ');

  const actionsEl = $('whisper-actions');
  actionsEl.innerHTML = '';
  const replies = state.clientConfig?.whisperOptions?.replies || [
    { label: 'Invite', template: '/invite {sender}' },
    { label: '1 min', template: '@{sender} 1 min, in a boss/map!' },
    { label: 'Sold', template: '@{sender} Sorry, already sold!' },
    { label: 'Ty', template: '@{sender} ty gl!' },
  ];
  replies.forEach((rep, idx) => {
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

function showWhisperBar(whisper, isPreview = false) {
  const opts = state.clientConfig?.whisperOptions || {};
  if (!isPreview) {
    if (opts.enabled === false) return;
    if (opts.tradeOnly && !whisper.isTrade) return;
  }
  state.whisperPreviewMode = Boolean(isPreview);
  state.activeWhisper = isPreview ? null : whisper;
  renderWhisperBar(whisper);
  $('widget-whisperBar').classList.remove('hidden');

  if (state.whisperHideTimer) clearTimeout(state.whisperHideTimer);
  const autoHideMs = Math.max(10, Number(opts.autoHideSec || 45)) * 1000;
  state.whisperHideTimer = setTimeout(() => {
    if (!state.hudEditMode) {
      state.activeWhisper = null;
      $('widget-whisperBar').classList.add('hidden');
      api.setHoverPassthrough(false);
    }
  }, autoHideMs);
}

// ==========================================
// TOP-RIGHT AI / BUILD COACH RESPONSE POPUP
// ==========================================
let aiReadyPopupTimer = null;
let aiReadyPopupHovering = false;
let aiReadyPopupTarget = { tab: 'ask', subTab: null };

function stripMarkdownPreview(raw = '', maxLen = 190) {
  const plain = String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/^\s*[-•*]\s+/gm, '• ')
    .replace(/\s+/g, ' ')
    .trim();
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

// ==========================================
// ANSWER CARD
// ==========================================
function showAnswerCard({ badge, meta, body, searchEntryPoint, sources = [], tldr = '' }) {
  const card = $('widget-answerCard');
  $('answer-badge').textContent = badge || 'AI Answer';
  $('answer-meta').textContent = meta || '';
  $('answer-body').innerHTML = renderCleanMarkdown(body);

  const srcWrap = $('answer-sources');
  const groundingHtml = renderGroundingHtml({ searchEntryPoint, sources });
  srcWrap.innerHTML = groundingHtml;
  srcWrap.classList.toggle('hidden', !groundingHtml);

  card.classList.remove('hidden');
  if (state.answerHideTimer) clearTimeout(state.answerHideTimer);
  state.answerHideTimer = setTimeout(() => {
    if (!state.hudEditMode) card.classList.add('hidden');
  }, 26000);

  if (state.clientConfig?.voiceTldrEnabled && tldr && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(tldr);
      u.rate = 1.08;
      window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  }
}

// ==========================================
// MODAL & TABS
// ==========================================
function openModal(tab = 'ask') {
  if (state.hudEditMode) setHudEditMode(false);
  state.modalOpen = true;
  $('modal-shell').classList.remove('hidden');
  api.setInteractive(true);
  syncPriceCheckHotkeyUi(state.clientConfig);
  switchTab(tab);
}

function closeFeedbackReviewModal() {
  $('feedback-review-modal')?.classList.add('hidden');
}

function closeModal(keepInteractive = false) {
  closeFeedbackReviewModal();
  if (legalModalVisible('legal-document-modal')) closeLegalDocument();
  $('voice-dictation-notice').classList.add('hidden');
  buildAdvisor?.onHidden?.();
  state.modalOpen = false;
  $('modal-shell').classList.add('hidden');
  stopDictationOnLeave();
  lastHudOverInteractive = false;
  if (!keepInteractive && !state.hudEditMode && !state.tutorialOpen) {
    api.setInteractive(false);
    reconcileHudHoverPassthrough();
  }
}

let buildAdvisor = null;

function switchTab(tab) {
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
  if (tab === 'ask') setTimeout(() => $('ask-input')?.focus(), 30);
  if (tab === 'build') buildAdvisor?.onTabOpened();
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

function getNinjaSearchText() {
  return ($('ninja-search-input')?.value || '').trim();
}

function renderNinjaOverviewMeta() {
  const d = state.ninjaData;
  const divNote = d.divineExaltedRate ? ` · 1 Divine = ${formatQuoteNumber(d.divineExaltedRate)} ex` : '';
  $('ninja-meta').textContent = `${d.league} · ${d.categoryLabel || d.category} (${d.totalItems || (d.rates || []).length} items)${divNote}${d.cached ? ' · updated recently' : ' · live'}`;
}

async function loadNinjaHub(forceRefresh = false) {
  clearTimeout(state.ninjaSearchTimer);
  const pillsEl = $('ninja-category-pills');
  if (!state.ninjaCategories.length) {
    try {
      const meta = await localFetch('/api/ninja/categories');
      state.ninjaCategories = meta.categories || [];
      const lgSel = $('ninja-league-select');
      const defaultLg = state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
      if (lgSel && Array.isArray(meta.leagues) && meta.leagues.length) {
        lgSel.innerHTML = '';
        for (const l of meta.leagues) {
          const opt = document.createElement('option');
          opt.value = l.name;
          opt.textContent = l.name;
          if (l.name.toLowerCase() === defaultLg.toLowerCase()) opt.selected = true;
          lgSel.appendChild(opt);
        }
      }
    } catch {
      state.ninjaCategories = [
        { id: 'Currency', label: 'Currency', icon: '🪙' },
        { id: 'Fragments', label: 'Fragments & Keys', icon: '🗝️' },
        { id: 'LineageSupportGems', label: 'Lineage Supports', icon: '💎' },
      ];
    }
  }

  if (pillsEl) {
    pillsEl.innerHTML = '';
    const groups = ['General', 'Equipment', 'Atlas'];
    const byGroup = new Map(groups.map((g) => [g, []]));
    for (const cat of state.ninjaCategories) {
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
  if (activeSearchQ.length >= 2 && !forceRefresh) {
    runNinjaGlobalSearch(activeSearchQ);
    return;
  }
  // Until the answer is here nothing on hand belongs to the selected league and category.
  state.ninjaSearchResults = null;
  state.ninjaData = null;

  const listEl = $('ninja-list');
  const metaEl = $('ninja-meta');
  if (!listEl || !metaEl) return;
  const reqSeq = ++state.ninjaReqSeq;
  listEl.innerHTML = '<div class="muted small">⏳ Loading live poe.ninja PoE 2 prices...</div>';

  try {
    const data = await localFetch(
      `/api/ninja/overview?league=${encodeURIComponent(getSelectedNinjaLeague())}&type=${encodeURIComponent(state.ninjaActiveCategory)}${forceRefresh ? '&refresh=1' : ''}`
    );
    if (reqSeq !== state.ninjaReqSeq) return;
    state.ninjaData = data;
    renderNinjaOverviewMeta();
    renderNinjaList();
  } catch (err) {
    if (reqSeq !== state.ninjaReqSeq) return;
    metaEl.textContent = 'Could not reach poe.ninja right now.';
    listEl.innerHTML = `<div class="muted small">Could not load poe.ninja prices: ${escapeHtml(err.message)}</div>`;
  }
}

async function runNinjaGlobalSearch(q) {
  const listEl = $('ninja-list');
  const metaEl = $('ninja-meta');
  if (!listEl || !metaEl) return;

  const reqSeq = ++state.ninjaReqSeq;
  metaEl.textContent = `Searching all 24 poe.ninja categories for "${q}"...`;
  listEl.innerHTML = '<div class="muted small">Searching across all poe.ninja PoE 2 categories...</div>';
  try {
    const data = await localFetch(`/api/ninja/search?league=${encodeURIComponent(getSelectedNinjaLeague())}&q=${encodeURIComponent(q)}`);
    if (reqSeq !== state.ninjaReqSeq) return;
    state.ninjaSearchResults = data;
    const divNote = data.divineExaltedRate ? ` · 1 Divine = ${formatQuoteNumber(data.divineExaltedRate)} ex` : '';
    metaEl.textContent = `Global Search "${data.query}" · ${data.totalMatches || 0} match${data.totalMatches === 1 ? '' : 'es'} across ${data.matchedCategories || 0} categories (${data.league})${divNote}`;
    renderNinjaList();
  } catch (err) {
    if (reqSeq !== state.ninjaReqSeq) return;
    state.ninjaSearchResults = null;
    metaEl.textContent = `Search failed (${err?.message || 'offline'}).${state.ninjaData ? ' Showing current tab instead.' : ''}`;
    renderNinjaList();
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
        ? `No items across any poe.ninja category matched "${q}".`
        : !data ? 'No prices loaded yet. Click Refresh to try again.' : (data.error || 'No items returned for this category yet.')
    )}</div>`;
    return;
  }
  const filtered = isGlobal
    ? data.rates
    : (q ? data.rates.filter((r) => `${r.name || ''} ${r.baseType || ''} ${r.variant || ''}`.toLowerCase().includes(q)) : data.rates);
  if (!filtered.length) {
    listEl.innerHTML = `<div class="muted small">No items matched "${escapeHtml(q)}". Type 2+ characters to search across ALL 24 poe.ninja categories!</div>`;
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
        <button type="button" class="ninja-link-btn" title="Open price graph on poe.ninja">↗</button>
      </div>
    `;
    row.querySelector('.ninja-link-btn').onclick = () => {
      if (r.ninjaUrl) api.openExternal(r.ninjaUrl);
    };
    listEl.appendChild(row);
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
function takeAskComposer({ withCoachChips }) {
  const taken = { text: $('ask-input').value, attachments: state.askAttachments, coachChips: withCoachChips ? state.askCoachChips : [] };
  $('ask-input').value = '';
  state.askAttachments = createAskAttachments();
  if (withCoachChips) state.askCoachChips = [];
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
    || $('ask-input').value.trim() || itemText || audioBase64 || getAskScreenshotsList().length
    || (taken.coachChips.length && state.askCoachChips.length);
  if (nextStarted) return false;
  $('ask-input').value = taken.text;
  state.askAttachments = taken.attachments;
  if (taken.coachChips.length) state.askCoachChips = taken.coachChips;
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

// Live words are added behind what the player has typed. Once the player changes the dictated part, everything on
// screen is theirs: `kept` is how much of each utterance that covers, and only what follows it is still added.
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
    const words = item.text.slice(item.kept).replace(/\s+/g, ' ').trimEnd();
    if (words.trim()) dictated += item.kept ? words : ` ${words.trim()}`;
    item.shown = item.text.length;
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
    ld.items.set(itemId, { text: '', shown: 0, kept: 0 });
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

function loadAskChatStore() {
  let store;
  try {
    const parsed = JSON.parse(localStorage.getItem(ASK_CHAT_STORAGE_KEY) || '{}');
    store = trimAskChatStore({
      active: Array.isArray(parsed.active) ? parsed.active : [],
      archived: Array.isArray(parsed.archived) ? parsed.archived : [],
    });
  } catch {
    return { active: [], archived: [] };
  }
  // A full storage must not make the chat look empty.
  try { localStorage.setItem(ASK_CHAT_STORAGE_KEY, JSON.stringify(store)); } catch { /* trimmed again next time */ }
  return store;
}

// Returns whether the message is now in the saved chat or its archive.
function appendAskChatMessage(msg) {
  const { active, archived } = loadAskChatStore();
  const message = { ...msg, ts: msg.ts || new Date().toISOString() };
  const store = trimAskChatStore({ active: [...active, message], archived });
  let isSaved = store.active.includes(message) || store.archived.includes(message);
  try { localStorage.setItem(ASK_CHAT_STORAGE_KEY, JSON.stringify(store)); } catch { isSaved = false; }
  renderAskChatThread();
  return isSaved;
}

function removeAskChatMessageByOptimisticId(optimisticId) {
  if (!optimisticId) return;
  const store = loadAskChatStore();
  const prevLen = store.active.length + store.archived.length;
  store.active = store.active.filter((m) => m?.optimisticId !== optimisticId);
  store.archived = store.archived.filter((m) => m?.optimisticId !== optimisticId);
  if (store.active.length + store.archived.length !== prevLen) {
    try { localStorage.setItem(ASK_CHAT_STORAGE_KEY, JSON.stringify(store)); } catch { /* ignore */ }
    renderAskChatThread();
  }
}

function setAskChatMessageText(optimisticId, text) {
  const store = loadAskChatStore();
  const message = store.active.find((m) => m?.optimisticId === optimisticId);
  if (!message) return;
  message.text = text;
  try { localStorage.setItem(ASK_CHAT_STORAGE_KEY, JSON.stringify(store)); } catch { /* ignore */ }
  renderAskChatThread();
}

function renderAskChatThread() {
  const el = $('ask-chat-thread');
  if (!el) return;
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
  for (const m of store.active) {
    if (m.role === 'transfer') {
      blocks.push(`<div class="ask-transfer-card"><strong>⚔️ Transferring you to your Build Coach</strong><div class="small" style="margin-top:3px;">${escapeHtml(m.text)}</div></div>`);
    } else if (m.role === 'user') {
      blocks.push(`<div class="coach-msg user"><div class="coach-msg-meta"><strong>You</strong></div><div>${escapeHtml(m.text)}</div></div>`);
    } else {
      const vSims = window.POE2_BUILD_COACH_BRIDGE?.renderSimReceiptHtml?.(m.verifiedSims) || '';
      const recSkills = Array.isArray(m.recommendedMainSkills?.skillNames) && m.recommendedMainSkills.skillNames.length
        ? `<div class="coach-skill-fix-box"><span class="small">💎 <strong>Shopper/Lab Main Skill Fix:</strong> Build Coach detected <strong>${escapeHtml(m.recommendedMainSkills.skillNames.join(', '))}</strong>.</span><button type="button" class="btn btn-primary btn-sm ask-coach-fix-skills-btn" data-skills="${escapeHtml(JSON.stringify(m.recommendedMainSkills.skillNames))}" data-char="${escapeHtml(m.forChar || '')}" data-imported-at="${escapeHtml(m.forImportedAt || '')}">✓ Update Selected Main Skills</button></div>`
        : '';
      const codeBtn = m.pobShareCode
        ? `<div class="form-actions" style="margin-top:6px;"><button type="button" class="btn btn-primary btn-sm ask-coach-copy-pob-btn" data-code="${escapeHtml(m.pobShareCode)}">📋 Copy Simulated PoB2 Tree Code</button></div>`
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
                ${choices.length ? `<div class="coach-quick-replies">${choices.map((qr) => `<button type="button" class="btn btn-secondary btn-sm ask-coach-qr-btn" data-reply="${escapeHtml(qr)}" data-char="${escapeHtml(m.forChar || '')}" data-imported-at="${escapeHtml(m.forImportedAt || '')}">${escapeHtml(qr)}</button>`).join('')}</div>` : ''}
              </div>
            `;
          }).join('')
        : '';
      blocks.push(`<div class="coach-msg assistant"><div class="coach-msg-meta"><strong>${escapeHtml(m.badge || 'PoE 2 AI')}</strong><span class="muted">${escapeHtml(m.meta || '')}</span></div><div>${renderCleanMarkdown(m.text || '')}</div>${renderGroundingHtml(m)}${vSims}${recSkills}${codeBtn}${fbHtml}${clarifyHtml}</div>`);
    }
  }
  el.innerHTML = blocks.join('');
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
          answeringFor: { forChar: btn.dataset.char || '', forImportedAt: btn.dataset.importedAt || '' },
        });
      }
    });
  });
  el.querySelectorAll('.ask-coach-fix-skills-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await window.POE2_BUILD_COACH_BRIDGE?.applyRecommendedMainSkills?.(JSON.parse(btn.dataset.skills || '[]'), {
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
  el.scrollTop = el.scrollHeight;
}

let savedCharacterNames = [];

// GitHub issues are public, so every character name this PC knows is removed as well.
function scrubFeedbackTextLocally(raw) {
  const cfg = state.clientConfig || {};
  const names = [
    state.autoCharacter?.name,
    cfg.autoCharacter?.name,
    cfg.characterBefore?.name,
    ...Object.keys(cfg.characterProgress || {}),
    ...Object.keys(cfg.verisiumProgressByScope || {}).map((scope) => scope.split('|').pop()).filter((name) => name !== 'all'),
    ...savedCharacterNames,
  ];
  return window.POE2_PRIVACY.redactText(String(raw || '').trim(), { names, style: 'feedback' });
}

async function openPublicFeedbackReviewModal(fb) {
  if (!fb || !fb.title) return;
  const status = await Promise.resolve(api.pobGetStatus?.()).catch(() => null);
  if (status?.savedBuilds) savedCharacterNames = status.savedBuilds.map((b) => b.characterName);
  const modal = $('feedback-review-modal');
  const titleInp = $('feedback-review-title-input');
  const bodyInp = $('feedback-review-body-input');
  const prefix = fb.kind === 'bug' ? '[Bug]' : '[Suggestion]';
  const defaultTitle = scrubFeedbackTextLocally(`${prefix} (${fb.area || 'shopper'}) ${fb.title}`).slice(0, 180);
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
  titleInp.value = defaultTitle;
  bodyInp.value = defaultBody;
  modal.classList.remove('hidden');
  titleInp.focus();
}
window.POE2_OPEN_FEEDBACK_REVIEW = openPublicFeedbackReviewModal;

function isCharacterBuildQuestion(q = '') {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return false;
  if (/^(where is|where do i find|how do i unlock|how to reroll|what does .* do\??|who drops|verisium|trial of sekhemas|trial of chaos|campaign quest)/i.test(s) && !/\b(my |i keep|should i|upgrade|for my)\b/i.test(s)) {
    return false;
  }
  const directBuildSignal = /\b(why do i keep dying|keep dying|dying so (much|fast|often)|am i dying|getting one[- ]?shot|1[- ]?shot|my build|my dps|my damage|my character|my gear|my weapon|my ring|my amulet|my boots|my chest|my gloves|my helmet|my resists|my resistance|my passive|my tree|my skill|my supports?|upgrade next|what should i upgrade|what should i buy|bosses take too long|survive bosses|fix my|improve my|for my build|cap my resists|more dps|more ehp|respec|shopper|upgrade plan|option [abcd])\b/i.test(s);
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
  const info = window.POE2_BUILD_COACH_BRIDGE?.getBuildInfo?.();
  if (!info) {
    wrap.classList.remove('hidden');
    wrap.innerHTML = '<div class="small"><strong>No character sheet imported yet.</strong> Click <strong>↻ Update Character (PoB2)</strong> above so Build Coach can analyze your exact gear, skills, and passive tree!</div>';
    return;
  }
  const when = info.updatedAt ? new Date(info.updatedAt).toLocaleString() : 'Unknown';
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
  wrap.querySelector('#ask-fresh-update-btn')?.addEventListener('click', () => {
    window.POE2_BUILD_COACH_BRIDGE?.triggerUpdatePob?.();
    touchAskCoachIdleTimer();
  });
}

function renderAskCoachChips() {
  const el = $('ask-coach-chips');
  if (!el) return;
  const list = state.askCoachChips || [];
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

function enterAskCoachMode() {
  state.askCoachMode = true;
  $('ask-coach-mode-bar')?.classList.remove('hidden');
  $('ask-coach-controls')?.classList.remove('hidden');
  renderAskCoachFreshness();
  renderAskChatThread();
  touchAskCoachIdleTimer();
}

function exitAskCoachMode({ silent = true } = {}) {
  state.askCoachMode = false;
  if (state.askCoachIdleTimer) { clearTimeout(state.askCoachIdleTimer); state.askCoachIdleTimer = null; }
  $('ask-coach-mode-bar')?.classList.add('hidden');
  $('ask-coach-controls')?.classList.add('hidden');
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
  const priceSeq = startPriceLookup();
  state.priceAutoEligible = false;
  state.parsedItem = null;
  state.lastTradeUrl = null;
  clearAutoPriceCard();
  if ($('price-ritual-name-input')) $('price-ritual-name-input').value = bestQuery;
  $('price-content')?.classList.add('hidden');
  box.innerHTML = `<span>🔮 Looking up live prices for <strong>${escapeHtml(bestQuery)}</strong>...</span>`;
  box.classList.remove('hidden');

  const currentPriceLeague = () => $('price-league-select')?.value || state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
  const league = currentPriceLeague();
  const cats = ['Ritual', 'Currency', 'Fragments', 'Runes', 'SoulCores', 'Delirium', 'Essences', 'LineageSupportGems', 'Idols', 'UniqueWeapons', 'UniqueArmours', 'UniqueAccessories', 'UniqueFlasks', 'UniqueJewels'];
  const matches = [];
  let divRate = 0;
  let succeededCount = 0;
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
  const specialVariantRe = /\b(?:runemastered|runeforged|foulborn|reliquary|foil|relic|replica)\b/i;
  const scoreItemMatch = (it, q, lineIdx) => {
    const baseScore = scoreMatch(it.name, q, lineIdx);
    if (baseScore !== null) return baseScore;
    const ql = String(q || '').toLowerCase();
    const strippedVariantQ = ql.replace(/\b(?:runemastered|runeforged|foulborn|reliquary|foil|relic|replica)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    if (strippedVariantQ && strippedVariantQ !== ql && strippedVariantQ.length >= 3) {
      const strippedScore = scoreMatch(it.name, strippedVariantQ, lineIdx);
      if (strippedScore !== null) {
        const hay = `${it.name || ''} ${it.baseType || ''} ${it.variant || ''} ${it.subLabel || ''} ${it.detailsId || ''}`.toLowerCase();
        const wantedTokens = [...ql.matchAll(/\b(runemastered|runeforged|foulborn|reliquary|foil|relic|replica)\b/gi)].map((m) => m[1].toLowerCase());
        return wantedTokens.some((tok) => hay.includes(tok)) ? strippedScore : strippedScore + 5;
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
  try {
    const results = await Promise.all(
      cats.map((cat) => localFetch(`/api/ninja/overview?league=${encodeURIComponent(league)}&type=${encodeURIComponent(cat)}`).catch(() => null))
    );
    if (priceSeq !== state.priceParseSeq || currentPriceLeague() !== league) return;
    for (const r of results) {
      if (!r) continue;
      succeededCount += 1;
      if (Number(r.divineExaltedRate) > 0) divRate = Number(r.divineExaltedRate);
      const list = Array.isArray(r.rates) ? r.rates : Array.isArray(r.items) ? r.items : [];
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
  } catch { /* non-fatal */ }

  if (priceSeq !== state.priceParseSeq || currentPriceLeague() !== league) return;

  const queryJoined = candidateLines.join(' ');
  const foilTokenRe = /\b(?:reliquary|foil|relic)\b/i;
  const extractSpecialLabels = (m) => {
    const hay = `${m.baseType || ''} ${m.variant || ''} ${m.subLabel || ''} ${m.detailsId || ''}`;
    const found = [...hay.matchAll(/\b(runemastered|runeforged|foulborn|reliquary|foil|relic|replica)\b/gi)]
      .map((hit) => hit[1].charAt(0).toUpperCase() + hit[1].slice(1).toLowerCase());
    return [...new Set(found)];
  };
  const isSpecialVariantRow = (m) => specialVariantRe.test(`${m.baseType || ''} ${m.variant || ''} ${m.subLabel || ''} ${m.detailsId || ''}`);
  const isFoilVariantRow = (m) => foilTokenRe.test(`${m.baseType || ''} ${m.variant || ''} ${m.subLabel || ''} ${m.detailsId || ''}`);
  const wantsSpecialQuery = specialVariantRe.test(queryJoined);
  const wantsFoilQuery = foilTokenRe.test(queryJoined);
  const requestedSpecialTokens = [...new Set([...queryJoined.matchAll(/\b(runemastered|runeforged|foulborn|reliquary|foil|relic|replica)\b/gi)].map((m) => m[1].toLowerCase()))];
  const normBaseForRitual = (s) => String(s || '').trim().replace(/^superior\s+/i, '').replace(/\b(?:reliquary|foil|relic)\b/gi, '').replace(/\s+/g, ' ').trim().toLowerCase();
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
      : (cleaned.length === 2 ? cleaned[1] : (cleaned.find((ln, idx) => idx > 0 && specialVariantRe.test(ln)) || cleaned[1]));
    return normBaseForRitual(candidateBase);
  };
  const matchesRequestedSpecial = (m) => {
    if (!requestedSpecialTokens.length) return false;
    const hay = `${m.baseType || ''} ${m.variant || ''} ${m.subLabel || ''} ${m.detailsId || ''}`.toLowerCase();
    if (!wantsFoilQuery && isFoilVariantRow(m)) return false;
    if (!requestedSpecialTokens.every((tok) => (foilTokenRe.test(tok) ? isFoilVariantRow(m) : hay.includes(tok)))) return false;
    // Reject extra unrequested non-foil special variants (e.g. Runemastered Foil must NEVER satisfy an ordinary Foil query!)
    const nonFoilSpecialRe = /\b(runemastered|runeforged|foulborn|replica)\b/gi;
    const rowExtraSpecials = [...new Set([...hay.matchAll(nonFoilSpecialRe)].map((hit) => hit[1].toLowerCase()))];
    if (rowExtraSpecials.some((sp) => !requestedSpecialTokens.includes(sp))) return false;
    // When OCR includes an explicit base type line (e.g. "Foil Runemastered Trimmed Greaves"),
    // require m.baseType to exist and match so missing or different bases cannot suppress mismatch warnings!
    const explicitBase = findExplicitBaseForRow(m);
    if (explicitBase) {
      const rowNormBase = normBaseForRitual(m.baseType);
      if (!rowNormBase || rowNormBase !== explicitBase) return false;
    }
    return true;
  };
  const seen = new Set();
  const uniqueMatches = matches
    .sort((a, b) =>
      a._score - b._score ||
      (wantsSpecialQuery
        ? (Number(!matchesRequestedSpecial(a)) - Number(!matchesRequestedSpecial(b)))
        : (Number(isSpecialVariantRow(a)) - Number(isSpecialVariantRow(b)))) ||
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
    const hasExactRequestedSpecial = !wantsSpecialQuery || uniqueMatches.some((m) => matchesRequestedSpecial(m));
    const ordinaryOnlySpecialReturned = !wantsSpecialQuery && uniqueMatches.every((m) => isSpecialVariantRow(m));
    const specialMismatchHtml = !hasExactRequestedSpecial
      ? `<div class="small" style="color:#fcd34d;margin-bottom:4px;">⚠ No exact <strong>${escapeHtml(requestedSpecialTokens.join(' / '))}</strong> variant found on poe.ninja — showing other listing(s) for reference only.</div>`
      : ordinaryOnlySpecialReturned
        ? `<div class="small" style="color:#fcd34d;margin-bottom:4px;">⚠ Only special/Foil variant listing(s) were returned on poe.ninja — verify the exact base type before pricing an ordinary item.</div>`
        : '';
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
      const specialFromDetails = extractSpecialLabels(m).filter((lbl) => !metaParts.some((p) => String(p).toLowerCase().includes(lbl.toLowerCase())));
      const variantMeta = [...metaParts, ...specialFromDetails].join(' · ');
      const variantHtml = variantMeta ? ` <span class="muted small">(${escapeHtml(variantMeta)})</span>` : '';
      return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,0.06);"><div><strong>${escapeHtml(m.name)}</strong>${variantHtml} <span class="pill">${escapeHtml(m.categoryLabel || m.category || 'poe.ninja')}</span></div><strong class="gold-text">${escapeHtml(priceLabel)}</strong></div>`;
    }).join('');
    box.innerHTML = `<div style="width:100%;"><div class="small gold-text" style="margin-bottom:4px;"><strong>🔮 Ritual / Quick Price Check — ${escapeHtml(league)}</strong></div>${specialMismatchHtml}${rows}</div>`;
  } else if (succeededCount === 0) {
    box.innerHTML = `<div style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><span>⚠ Could not reach poe.ninja right now to check <strong>${escapeHtml(bestQuery)}</strong>. Check your connection or open Trade directly:</span><button id="price-ritual-open-trade-btn" class="btn btn-secondary btn-sm">Open PoE 2 Trade ↗</button></div>`;
    box.querySelector('#price-ritual-open-trade-btn')?.addEventListener('click', () => {
      openTradePage(`https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}`);
    });
  } else {
    box.innerHTML = `<div style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><span>No exact poe.ninja match for <strong>${escapeHtml(bestQuery)}</strong>:</span><button id="price-ritual-open-trade-btn" class="btn btn-secondary btn-sm">Open PoE 2 Trade ↗</button></div>`;
    box.querySelector('#price-ritual-open-trade-btn')?.addEventListener('click', () => {
      openTradePage(`https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}`);
    });
  }
}

async function submitAsk({ overrideQuestion = null, forceCoachMode = false, answeringFor = null } = {}) {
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
    const question = usingOverride ? overrideQuestion.trim() : $('ask-input').value.trim();
    const attachments = usingOverride ? createAskAttachments() : state.askAttachments;
    const shots = usingOverride ? [] : getAskScreenshotsList();
    if (!question && !attachments.audioBase64 && !attachments.itemText && !shots.length) {
      setAskStatus('Type a question, dictate voice, or paste/attach a screenshot or item first.');
      return;
    }
    const reqZone = state.currentZone || '';
    logAction('renderer', 'ask:submit', { hasQuestion: Boolean(question), shots: shots.length, coachMode: Boolean(state.askCoachMode || forceCoachMode) });
    const shouldUseCoach = Boolean(window.POE2_BUILD_COACH_BRIDGE) && !attachments.audioBase64
      && (forceCoachMode || state.askCoachMode || isCharacterBuildQuestion(question));
    const taken = usingOverride ? null : takeAskComposer({ withCoachChips: shouldUseCoach });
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
    const reportUnanswered = (title, message) => {
      thinkingEl?.remove();
      if (!taken || giveBackAskComposer(taken)) {
        removeAskChatMessageByOptimisticId(optimisticAskId);
      } else {
        appendAskChatMessage({ role: 'assistant', badge: 'Not Answered', text: `${question ? `"${question}"` : 'Your last question'} was not answered: ${message}` });
      }
      setAskStatus(message);
      showToast(title, message);
    };

    if (shouldUseCoach) {
      const enteringNow = !state.askCoachMode;
      enterAskCoachMode();
      if (enteringNow) {
        appendAskChatMessage({ role: 'transfer', text: 'This looks like a character-specific build question — tapping in your Build Coach! Confirm your character sheet freshness above for the sharpest answer.' });
      }
      appendAskChatMessage({ optimisticId: optimisticAskId, role: 'user', text: `${question || 'Analyze my build'}${userShotNote}` });
      thinkingEl = addThinkingBubble('⚔️ Build Coach is checking your PoB2 stats & build...');
      $('ask-send-btn').textContent = '⏳ Thinking...';
      setAskStatus('⚔️ Build Coach is checking your PoB2 stats & build...');
      touchAskCoachIdleTimer();
      try {
        const extraChips = [...(taken?.coachChips || [])];
        if (attachments.itemText) {
          extraChips.push({ type: 'Item', label: 'Attached Item', detail: '', itemText: attachments.itemText });
        }
        const res = await window.POE2_BUILD_COACH_BRIDGE.askDirect({
          message: question,
          answeringFor,
          extraChips,
          screenshots: shots,
          onStatus: (txt) => {
            $('ask-status').textContent = txt;
            if (thinkingEl) thinkingEl.textContent = txt;
          },
        });
        thinkingEl?.remove();
        if (res && res.ok === false) {
          reportUnanswered('Build Coach Error', res.error || res.reply || 'Build Coach could not answer right now.');
          return;
        }
        const clarifyText = Array.isArray(res.clarifyingQuestions) && res.clarifyingQuestions.length
          ? res.clarifyingQuestions.map((cq) => {
              const choices = Array.isArray(cq.quickReplies) && cq.quickReplies.length ? cq.quickReplies : (Array.isArray(cq.options) ? cq.options : []);
              return `**Quick question:** ${cq.question}${choices.length ? `\n- ${choices.join('\n- ')}` : ''}`;
            }).join('\n\n')
          : '';
        const displayCoachReply = (res.reply && res.reply !== 'No response from Build Coach.' ? res.reply : '') || clarifyText || res.reply || '';
        appendAskChatMessage({
          role: 'assistant',
          badge: '⚔️ Build Coach',
          meta: res.modelLabel || 'Build Coach',
          text: displayCoachReply,
          clarifyingQuestions: res.clarifyingQuestions || [],
          verifiedSims: res.verifiedSims || [],
          recommendedMainSkills: res.recommendedMainSkills || null,
          forChar: res.forChar || '',
          forImportedAt: res.forImportedAt || '',
          pobShareCode: res.pobShareCode || '',
          appFeedback: res.appFeedback || null,
          searchEntryPoint: res.searchEntryPoint,
          sources: res.sources,
        });
        notifyAiResponseReady({
          badge: '⚔️ Build Coach Replied',
          meta: res.modelLabel || 'Build Coach',
          preview: res.reply || '',
          targetTab: 'ask',
        });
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
          buildCard: getEffectiveBuildContext(),
          itemText: attachments.itemText,
          screenshots: shots,
          audioBase64: attachments.audioBase64,
          audioMimeType: attachments.audioMimeType,
        }),
      });
      thinkingEl?.remove();

      if (res.needsSetup) {
        reportUnanswered('AI Not Set Up Yet', 'No API key is saved yet, so your question was not sent. Add one in AI Setup.');
        switchTab('aiSetup');
        return;
      }

      const badge = res.answeredFromKb
        ? 'Personal KB (Instant · $0)'
        : res.queuedToInbox
          ? `🤖 Local Agent Inbox (${res.questionId})`
          : `${res.provider.toUpperCase()} · ${res.model}`;
      state.lastAskQA = {
        title: (res.transcript || question || `${reqZone || 'PoE2'} Note`).slice(0, 72),
        body: res.answer,
        zone: reqZone,
        tsMs: Date.now(),
      };

      $('ask-last-title').textContent = `${badge} — ${state.lastAskQA.title}`;
      $('ask-last-body').innerHTML = renderCleanMarkdown(res.answer) + renderGroundingHtml(res);
      $('ask-last-answer-box').classList.remove('hidden');
      if (res.transcript) setAskChatMessageText(optimisticAskId, `${res.transcript}${userShotNote}`);
      appendAskChatMessage({ role: 'assistant', badge, meta: res.model || '', text: res.answer || '', searchEntryPoint: res.searchEntryPoint, sources: res.sources });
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

      if (state.clientConfig?.voiceTldrEnabled && res.tldr && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(res.tldr);
          u.rate = 1.08;
          u.volume = 0.65;
          window.speechSynthesis.speak(u);
        } catch { /* ignore */ }
      }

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
// AI SETUP TAB (MULTI-PROVIDER + LIVE MODELS!)
// ==========================================
function renderModelDropdown() {
  const select = $('ai-model-select');
  const filter = ($('ai-model-filter').value || '').trim().toLowerCase();
  const providerId = $('ai-provider-select').value;
  const savedModel = state.hubSettings?.keyStatus?.[providerId]?.model || state.providers.find((p) => p.id === providerId)?.defaultModel || '';

  const filtered = state.fetchedModels.filter((m) => {
    if (!filter) return true;
    return `${m.id} ${m.label} ${m.description || ''}`.toLowerCase().includes(filter);
  });

  select.innerHTML = '';
  const list = filtered.length ? filtered : (savedModel ? [{ id: savedModel, label: `${savedModel} (Saved)` }] : []);

  let foundSaved = false;
  for (const m of list) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.label || m.id;
    if (m.id === savedModel) {
      opt.selected = true;
      foundSaved = true;
    }
    select.appendChild(opt);
  }
  if (savedModel && !foundSaved && filtered.length && !filter) {
    const opt = document.createElement('option');
    opt.value = savedModel;
    opt.textContent = `${savedModel} (Current)`;
    opt.selected = true;
    select.prepend(opt);
  }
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
  const baseUrl = $('ai-ollama-url').value.trim();
  state._modelFetchSeq = (state._modelFetchSeq || 0) + 1;
  const reqSeq = state._modelFetchSeq;

  $('ai-fetch-models-btn').disabled = true;
  if (!silent) $('ai-models-status').textContent = 'Fetching live models...';

  try {
    const res = await localFetch('/api/providers/models', {
      method: 'POST',
      body: JSON.stringify({
        provider,
        apiKey: rawKey || '__KEEP__',
        baseUrl,
      }),
    });
    if (reqSeq !== state._modelFetchSeq || $('ai-provider-select')?.value !== provider) return;
    state.providerModelsCache = state.providerModelsCache || {};
    state.providerModelsCache[provider] = Array.isArray(res.models) ? res.models : [];
    state.fetchedModels = state.providerModelsCache[provider];
    renderModelDropdown();
    renderPublicCouncilSettingsEditor();
    syncInlineBuildCouncilControls();
    $('ai-models-status').textContent = `✓ Loaded ${state.fetchedModels.length} available models`;
  } catch (err) {
    if (reqSeq !== state._modelFetchSeq || $('ai-provider-select')?.value !== provider) return;
    state.fetchedModels = [];
    renderModelDropdown();
    if (!silent) $('ai-models-status').textContent = err.message;
  } finally {
    if (reqSeq === state._modelFetchSeq) {
      $('ai-fetch-models-btn').disabled = false;
    }
  }
}

function syncProviderUiFields() {
  const providerId = $('ai-provider-select').value;
  const meta = state.providers.find((p) => p.id === providerId);
  if (!meta) return;

  $('ai-provider-notes').textContent = meta.notes || '';
  $('ai-api-key-input').placeholder = meta.keyPlaceholder || 'Paste your API key...';
  $('ai-api-key-input').value = '';
  $('ai-ollama-wrap').classList.toggle('hidden', providerId !== 'ollama');
  $('ai-key-wrap').classList.toggle('hidden', providerId === 'ollama');
  $('ai-gemini-search-wrap').classList.toggle('hidden', !meta.supportsSearchGrounding);
  $('ai-gemini-age-notice').classList.toggle('hidden', providerId !== 'gemini');
  updateKeyStorageNotice();
  if ($('ai-default-effort')) $('ai-default-effort').value = state.hubSettings?.aiDefaultEffort || 'medium';
  if ($('ai-goal-triage-mode')) $('ai-goal-triage-mode').value = state.hubSettings?.goalTriageMode || 'math';
  const ov = state.hubSettings?.aiFeatureOverrides || {};
  const savedGlobalProvider = state.hubSettings?.aiProvider || 'gemini';
  for (const fk of ['askAi', 'goalTriage', 'upgradeShopper', 'buildCoach', 'memoryRollover']) {
    const entry = ov[fk] || {};
    const entryProvider = entry.provider || savedGlobalProvider;
    const sameProvider = !entry.model || entryProvider === providerId;
    const mEl = $(`ai-ov-${fk}-model`);
    const eEl = $(`ai-ov-${fk}-effort`);
    if (mEl) {
      mEl.value = sameProvider ? (entry.model || '') : '';
      mEl.dataset.overrideProvider = providerId;
      mEl.dataset.hiddenInactive = sameProvider ? '0' : '1';
      mEl.dataset.userEdited = '0';
      if (!mEl.dataset.editTracked) {
        mEl.dataset.editTracked = '1';
        mEl.addEventListener('input', () => { mEl.dataset.userEdited = '1'; });
      }
    }
    if (eEl) {
      eEl.value = entry.effort || '';
      eEl.dataset.userEdited = '0';
      if (!eEl.dataset.editTracked) {
        eEl.dataset.editTracked = '1';
        eEl.addEventListener('change', () => { eEl.dataset.userEdited = '1'; });
      }
    }
  }
  renderPublicCouncilSettingsEditor({ resetFromSettings: false });
  syncInlineBuildCouncilControls({ resetFromSettings: false });

  const st = state.hubSettings?.keyStatus?.[providerId];
  $('ai-key-status').textContent = st?.hasKey ? `(Saved: ${st.masked})` : '(Not set)';
  $('ai-models-status').textContent = '';
  state.fetchedModels = [];
  renderModelDropdown();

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

function fillFeatureInboxFields() {
  const saved = state.hubSettings.agentFeatureInboxes || {};
  for (const fk of ['askAi', 'goalTriage', 'upgradeShopper', 'buildCoach']) {
    if ($(`agent-feat-${fk}`)) $(`agent-feat-${fk}`).value = saved[fk] || '';
  }
}

async function populateAiSetupTab() {
  try {
    if (!state.providers.length) {
      const pRes = await localFetch('/api/providers');
      state.providers = pRes.providers || [];
    }
    const [sRes, instRes, qRes] = await Promise.all([
      localFetch('/api/settings'),
      localFetch('/api/agent/instructions'),
      localFetch('/api/agent/questions'),
    ]);
    applyHubSettings(sRes);
    state.agentInstructions = instRes;

    syncAiModePanels(state.hubSettings.aiMode || 'agent-inbox');
    $('ai-check-kb-first').checked = state.hubSettings.checkLocalKbFirst !== false;

    $('agent-inbox-dir').value = state.hubSettings.agentInboxDir || instRes.inboxDir || '';
    $('agent-answers-dir').value = state.hubSettings.agentAnswersDir || '';
    const singleInbox = state.hubSettings.agentSingleInbox !== false;
    if ($('agent-single-inbox-chk')) $('agent-single-inbox-chk').checked = singleInbox;
    if ($('agent-feature-inboxes-wrap')) $('agent-feature-inboxes-wrap').classList.toggle('hidden', singleInbox);
    fillFeatureInboxFields();
    updateAgentTypeTip();
    const qs = qRes.questions || [];
    const openCount = qs.filter((q) => q.status === 'open').length;
    $('agent-queue-summary').textContent = `Local API: ${instRes.apiBaseUrl}/api/agent/instructions · ${openCount} open / ${qs.length} total inbox questions`;

    const sel = $('ai-provider-select');
    if (sel.options.length === 0) {
      for (const p of state.providers) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        sel.appendChild(opt);
      }
    }
    sel.value = state.hubSettings.aiProvider || 'gemini';
    $('ai-ollama-url').value = state.hubSettings.ollamaBaseUrl || 'http://127.0.0.1:11434/v1';
    $('ai-gemini-search').checked = state.hubSettings.geminiSearchGrounding !== false;
    syncProviderUiFields();
  } catch (err) {
    $('ai-setup-status').textContent = `Could not load AI setup: ${err.message}`;
    $('ai-setup-status').classList.remove('hidden');
  }
}

const CURATED_COUNCIL_MODELS = {
  gemini: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.8-pro'],
  openai: ['gpt-5.4-mini', 'gpt-5.4', 'gpt-6.2-sol', 'gpt-6.3-astra'],
  anthropic: ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5'],
  xai: ['grok-3-mini', 'grok-4'],
  openrouter: ['google/gemini-3.5-flash-lite', 'anthropic/claude-sonnet-5-6', 'openai/gpt-5.4-mini'],
  ollama: ['llama3.2', 'qwen2.5:14b'],
};

function getSelectableModelsForProvider(providerId, currentModel = '') {
  const out = [];
  const seen = new Set();
  const add = (id) => {
    const clean = String(id || '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };
  if (currentModel) add(currentModel);
  const saved = state.hubSettings?.aiModels?.[providerId] || state.hubSettings?.keyStatus?.[providerId]?.model;
  if (saved) add(saved);
  const metaDef = state.providers.find((p) => p.id === providerId)?.defaultModel;
  if (metaDef) add(metaDef);
  for (const m of (state.providerModelsCache?.[providerId] || [])) {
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
        { id: 'xai', badge: 'Grok', defaultModel: 'grok-3-mini' },
        { id: 'openrouter', badge: 'OpenRouter', defaultModel: 'google/gemini-3.5-flash-lite' },
        { id: 'ollama', badge: 'Local', defaultModel: 'llama3.2' },
      ];
  const pushOpt = (provider, model) => {
    const cleanProv = String(provider || '').trim();
    const cleanModel = String(model || '').trim();
    if (!cleanProv || !cleanModel) return;
    const key = `${cleanProv}::${cleanModel}`;
    if (seen.has(key)) return;
    seen.add(key);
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
      for (const m of getSelectableModelsForProvider(p.id, st?.model || p.defaultModel).slice(0, 6)) {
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
      { provider: 'xai', model: 'grok-3-mini', effort: 'medium' },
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
        { id: 'xai', name: 'xAI Grok', defaultModel: 'grok-3-mini' },
        { id: 'openrouter', name: 'OpenRouter', defaultModel: 'google/gemini-3.5-flash-lite' },
        { id: 'ollama', name: 'Ollama Local', defaultModel: 'llama3.2' },
      ];
  const defaultModelForProvider = (pid) => {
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
    const modelOpts = [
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
    const syncSlotModel = (val) => {
      state._draftCouncilSlots[i] = { provider: pSel.value, model: val, effort: eSel ? eSel.value : '' };
      aOpt.textContent = `Slot ${i + 1} (${pSel.value} · ${val || 'default'})`;
    };
    if (pSel && mSel) {
      pSel.addEventListener('change', () => {
        const nextProv = pSel.value;
        const nextModel = defaultModelForProvider(nextProv);
        const nextModels = getSelectableModelsForProvider(nextProv, nextModel);
        mSel.innerHTML = [
          ...nextModels.map((m) => `<option value="${escapeHtml(m)}"${m === nextModel ? ' selected' : ''}>${escapeHtml(m)}</option>`),
          `<option value="__custom__">Custom model ID…</option>`,
        ].join('');
        mSel.value = nextModel;
        if (mCust) { mCust.value = nextModel; mCust.classList.add('hidden'); }
        syncSlotModel(nextModel);
      });
      mSel.addEventListener('change', () => {
        if (mSel.value === '__custom__') {
          if (mCust) { mCust.classList.remove('hidden'); mCust.focus(); }
          syncSlotModel(mCust?.value.trim() || '');
        } else {
          if (mCust) { mCust.classList.add('hidden'); mCust.value = mSel.value; }
          syncSlotModel(mSel.value.trim());
        }
      });
      mCust?.addEventListener('input', () => {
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
      const modelOptionsHtml = choices.map((c) => `<option value="${escapeHtml(c.value)}"${c.value === curVal ? ' selected' : ''}>${escapeHtml(c.label)}</option>`).join('');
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
      mEl?.addEventListener('change', () => {
        const [prov, ...rest] = String(mEl.value || '').split('::');
        const mod = rest.join('::');
        state._inlineCouncilSlots[i] = { provider: prov || s.provider, model: mod || s.model, effort: eEl?.value || '' };
        opt.textContent = `Slot ${i + 1}: ${state._inlineCouncilSlots[i].provider} · ${(state._inlineCouncilSlots[i].model || 'default').slice(0, 22)}`;
      });
      eEl?.addEventListener('change', () => {
        state._inlineCouncilSlots[i] = { ...(state._inlineCouncilSlots[i] || s), effort: eEl.value };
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
    slots.push({
      provider: $(`ai-council-slot-${i}-provider`)?.value || base.provider,
      model: modelVal,
      effort: $(`ai-council-slot-${i}-effort`) ? $(`ai-council-slot-${i}-effort`).value : base.effort,
    });
  }
  return { enabled: true, slotCount, arbiterSlotIndex, slots };
}

async function saveAiSettings() {
  const provider = $('ai-provider-select').value;
  const rawKey = $('ai-api-key-input').value.trim();
  const model = $('ai-model-select').value;

  const aiFeatureOverrides = {};
  for (const fk of ['askAi', 'goalTriage', 'upgradeShopper', 'buildCoach', 'memoryRollover']) {
    const modelInputEl = $(`ai-ov-${fk}-model`);
    const effortEl = $(`ai-ov-${fk}-effort`);
    // Never overwrite hidden overrides (like memoryRollover) that have no form controls in this panel!
    if (!modelInputEl && !effortEl) continue;
    const cleanModel = modelInputEl ? modelInputEl.value.trim() : '';
    const modelEdited = modelInputEl?.dataset?.userEdited === '1';
    const effortEdited = effortEl?.dataset?.userEdited === '1';
    const hiddenInactive = modelInputEl?.dataset?.hiddenInactive === '1';
    // If switching providers visually hid an inactive provider's saved override and the user did not edit it,
    // omit that feature from the patch so the inactive provider's saved model is preserved!
    if (hiddenInactive && !modelEdited && !cleanModel) {
      if (effortEdited && effortEl) {
        aiFeatureOverrides[fk] = { effort: effortEl.value };
      }
      continue;
    }
    const prevEffort = String(state.hubSettings?.aiFeatureOverrides?.[fk]?.effort || '').trim();
    const resolvedEffort = effortEl
      ? (effortEdited ? effortEl.value : (effortEl.value || prevEffort))
      : prevEffort;
    aiFeatureOverrides[fk] = {
      model: cleanModel,
      effort: resolvedEffort,
      ...(cleanModel ? { provider } : {}),
    };
  }
  const goalTriageMode = $('ai-goal-triage-mode') ? $('ai-goal-triage-mode').value : 'math';
  const modelCouncil = collectModelCouncilFromEditor();

  await saveHubSettings({
    aiMode: 'api',
    aiProvider: provider,
    aiModel: model,
    apiKey: rawKey || '__KEEP__',
    ollamaBaseUrl: $('ai-ollama-url').value.trim() || 'http://127.0.0.1:11434/v1',
    geminiSearchGrounding: $('ai-gemini-search').checked,
    checkLocalKbFirst: $('ai-check-kb-first').checked,
    aiDefaultEffort: $('ai-default-effort') ? $('ai-default-effort').value : 'medium',
    goalTriageMode,
    aiFeatureOverrides,
    modelCouncil,
  });
  if (Array.isArray(state.hubSettings.modelCouncil?.slots)) {
    state._draftCouncilSlots = state.hubSettings.modelCouncil.slots.slice(0, 5).map((s) => ({ ...s }));
  }
  if ($('ai-council-slot-count')) $('ai-council-slot-count').dataset.userEdited = '0';
  if ($('ai-council-arbiter-slot')) $('ai-council-arbiter-slot').dataset.userEdited = '0';
  if ($('build-council-count-select')) $('build-council-count-select').dataset.inlineEdited = '0';
  if ($('build-council-arbiter-select')) $('build-council-arbiter-select').dataset.inlineEdited = '0';
  renderPublicCouncilSettingsEditor({ resetFromSettings: true });
  syncInlineBuildCouncilControls({ resetFromSettings: true });
  updateKeyStorageNotice();
  syncAiModePanels('api');
  const st = state.hubSettings.keyStatus?.[provider];
  $('ai-key-status').textContent = st?.hasKey ? `(Saved: ${st.masked})` : '(Not set)';
  $('ai-api-key-input').value = '';
  $('ai-setup-status').textContent = `✓ Saved! Active AI: ${provider} (${state.hubSettings.aiModel})`;
  $('ai-setup-status').classList.remove('hidden');
  showToast('AI Settings Saved', `${provider} · ${state.hubSettings.aiModel}`);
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
  if (messages.some((m) => m?.role === 'assistant' && m.sourceQuestionId === questionId && m.answerVersionKey === versionKey)) return true;
  // Up to v1.3.26 agent replies were saved without their question ID. One that was shown then gets its ID now,
  // so that it stands for this question only.
  const shownBefore = isReplay && messages.find((m) => m?.role === 'assistant' && !m.sourceQuestionId
    && m.badge === badge && m.meta === (rec.zone || questionId) && m.text === rec.answer && Date.parse(m.ts) >= answeredMs);
  if (shownBefore) {
    Object.assign(shownBefore, { sourceQuestionId: questionId, answerVersionKey: versionKey });
    try { localStorage.setItem(ASK_CHAT_STORAGE_KEY, JSON.stringify(store)); } catch { return false; }
    return true;
  }

  // A full archive keeps only newer messages than this one. It counts as delivered, or every start would offer it.
  const oldestKeptMs = archived.length >= ASK_ARCHIVE_MAX_ARCHIVED ? Date.parse(archived.at(-1).ts || '') || 0 : 0;
  if (isReplay && answeredMs && answeredMs < oldestKeptMs) return true;
  if (!isReplay || !state.lastAskQA || answeredMs >= Number(state.lastAskQA.tsMs || 0)) {
    state.lastAskQA = {
      title: rec.title,
      body: rec.answer,
      zone: rec.zone || '',
      tsMs: answeredMs || Date.now(),
      sourceQuestionId: questionId || undefined,
      ...(Number.isInteger(Number(rec.answerRevision)) && Number(rec.answerRevision) > 0
        ? { answerRevision: Number(rec.answerRevision) }
        : {}),
    };
    $('ask-last-title').textContent = `${badge} — ${rec.title}`;
    $('ask-last-body').innerHTML = renderCleanMarkdown(rec.answer);
    $('ask-last-answer-box').classList.remove('hidden');
    $('ask-save-kb-btn').disabled = Boolean(rec.saveToKb);
    $('ask-save-kb-btn').textContent = rec.saveToKb ? '✓ Auto-Saved to Knowledge Base' : '★ Save to Knowledge Base';
  }
  const isSaved = appendAskChatMessage({
    role: 'assistant',
    badge,
    meta: rec.zone || questionId,
    text: rec.answer,
    ts: answeredMs ? rec.answeredAt : new Date().toISOString(),
    sourceQuestionId: questionId || undefined,
    answerVersionKey: versionKey,
  });
  if (!isReplay) {
    notifyAiResponseReady({
      badge: `${badge} Replied`,
      meta: rec.zone ? `Zone: ${rec.zone}` : `Answered ${questionId}`,
      preview: rec.tldr || rec.answer,
      targetTab: 'ask',
    });
  }
  return isSaved;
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
  if (isCoachReply) isStored = await bridge?.receiveLocalAgentAnswer(rec, { isReplay });
  else if (isFeatureReply && hasOwner) isStored = await bridge?.receiveFeatureAgentAnswer(rec, { isReplay });
  else isStored = showAgentAnswerInAsk(rec, { questionId, versionKey, isReplay });
  // A coach reply that belongs to no coach chat is still shown.
  if (isCoachReply && isStored === null) isStored = showAgentAnswerInAsk(rec, { questionId, versionKey, isReplay });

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
    return url.origin === 'https://www.pathofexile.com' && !url.username && !url.password &&
      !url.search && !url.hash && /^\/trade2\/search\/poe2\/[^/]+\/[A-Za-z0-9_-]+$/.test(url.pathname)
      ? url.href : null;
  } catch { return null; }
}

async function openTradePage(url) {
  const res = await (api.openTradeUrl ? api.openTradeUrl(url) : api.openExternal?.(url));
  if (res?.ok === false) showToast('Trade Did Not Open', res.error);
}

function openOfficialPriceTradeUrl(raw) {
  const url = safeOfficialPriceTradeUrl(raw);
  if (url) return openTradePage(url);
}

function setPriceManualOpen(open = true) {
  const details = $('price-manual-details');
  if (details) details.open = open;
}

function clearAutoPriceCard() {
  state.priceAutoTradeUrl = null;
  const card = $('price-auto-card');
  if (card) card.className = 'price-auto-card hidden';
  for (const id of ['price-auto-bands', 'price-auto-mode', 'price-auto-chassis', 'price-auto-unique-ceiling', 'price-auto-drivers', 'price-auto-open-btn', 'price-auto-comps-wrap']) {
    $(id)?.classList.add('hidden');
  }
  for (const id of ['price-auto-chassis', 'price-auto-unique-ceiling', 'price-auto-drivers', 'price-auto-comps', 'price-auto-status', 'price-auto-confidence', 'price-auto-mode']) {
    const node = $(id);
    if (node) node.textContent = '';
  }
}

function showAutoPriceStatus(level, text) {
  const card = $('price-auto-card');
  const confidence = $('price-auto-confidence');
  if (card) card.className = `price-auto-card ${level || ''}`.trim();
  if (confidence) {
    confidence.className = `price-auto-confidence ${level || ''}`.trim();
    confidence.textContent = ({ green: 'High Confidence', amber: 'Moderate Confidence', red: 'Low Confidence' })[level] || 'Checking';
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

function renderAutoPriceResult(autoPrice, rateLimit, league) {
  clearAutoPriceCard();
  const confidence = autoPrice?.confidence || {};
  const meta = autoPrice?.queryMeta || {};
  const band = autoPrice?.band || {};
  const reportedLevel = ['green', 'amber', 'red'].includes(confidence.level) ? confidence.level : 'red';
  const broadened = meta.usedRelaxedFallback === true || meta.usedCoreFallback === true || meta.usedOnlineFallback === true || Boolean(meta.rateLimitNote);
  const available = ['fastSellEx', 'fastSellDiv', 'fairMarketEx', 'fairMarketDiv', 'patientAskEx', 'patientAskDiv']
    .some(key => typeof band[key] === 'number' && Number.isFinite(band[key]) && band[key] >= 0);
  const level = !available ? 'red' : reportedLevel === 'green' && broadened ? 'amber' : reportedLevel;
  const sample = Number(confidence.sampleSize);
  const effective = Number(confidence.effectiveSampleSize);
  const parts = [league, meta.fromCache ? 'Cached estimate' : 'Live Trade estimate', confidence.reason];
  if (Number.isFinite(sample)) parts.push(`${sample} comparable listing${sample === 1 ? '' : 's'}`);
  if (Number.isFinite(effective) && effective !== sample) parts.push(`${effective} effective sample after weighting`);
  if (Number.isFinite(meta.totalFound)) parts.push(`${meta.totalFound} total matches`);
  if (!meta.fromCache && Number.isFinite(meta.probesUsed) && meta.probesUsed > 0) parts.push(`${meta.probesUsed} search${meta.probesUsed === 1 ? '' : 'es'}`);
  if (meta.usedCoreFallback === true) parts.push('Core-only comparable search');
  if (meta.usedRelaxedFallback === true) parts.push('Broader comparable search');
  if (!available) parts.push('Price estimate unavailable');
  if (meta.rateLimitNote) parts.push(meta.rateLimitNote);
  const cooldown = autoPriceCooldownText(rateLimit);
  if (cooldown) parts.push(cooldown);
  showAutoPriceStatus(level, parts.filter(Boolean).join(' · '));
  const confidenceEl = $('price-auto-confidence');
  if (confidenceEl && confidence.label && level === reportedLevel) confidenceEl.textContent = confidence.label;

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
  const comps = Array.isArray(autoPrice?.comparables) ? autoPrice.comparables.slice(0, 5) : [];
  if (listings && comps.length) {
    for (const comparable of comps) {
      if (!comparable || typeof comparable !== 'object') continue;
      const row = appendPriceAutoText(listings, 'div', '', 'price-auto-comp-row');
      appendPriceAutoText(row, 'strong', comparable.priceDisplay || 'Price unavailable', 'price-auto-comp-price');
      appendPriceAutoText(row, 'span', comparable.isInstantBuyout ? 'Instant Buyout' : 'Whisper', `price-auto-mode ${comparable.isInstantBuyout ? 'buyout' : 'whisper'}`);
      if (comparable.account) appendPriceAutoText(row, 'span', comparable.account);
      if (comparable.ageLabel) appendPriceAutoText(row, 'span', comparable.ageLabel, 'muted');
      if (comparable.fracturedMatch) appendPriceAutoText(row, 'span', 'Fracture matched', 'pill');
      const url = safeOfficialPriceTradeUrl(comparable.tradeUrl);
      if (url) {
        const button = appendPriceAutoText(row, 'button', 'Open Trade ↗', 'btn btn-secondary btn-sm');
        button.type = 'button';
        button.addEventListener('click', () => openOfficialPriceTradeUrl(url));
      }
      if (Array.isArray(comparable.deltas) && comparable.deltas.length) appendPriceAutoText(row, 'div', comparable.deltas.join(' · '), 'price-auto-comp-deltas');
    }
    $('price-auto-comps-wrap')?.classList.remove('hidden');
  }
  state.priceAutoTradeUrl = safeOfficialPriceTradeUrl(meta.tradeUrl);
  $('price-auto-open-btn')?.classList.toggle('hidden', !state.priceAutoTradeUrl);
  if (level !== 'green') setPriceManualOpen(true);
  else if (!state.priceManualTouched) setPriceManualOpen(false);
}

/** Starts looking up another item or league. What still runs for the one before is stopped, in the hub too. */
function startPriceLookup() {
  state.priceRequests?.abort();
  state.priceRequests = new AbortController();
  state.priceAutoSeq += 1;
  state.priceSearchSeq += 1;
  return ++state.priceParseSeq;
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
    showAutoPriceStatus('red', [err?.message || 'Automatic price estimate unavailable.', cooldown, 'Manual Trade filters remain available.'].filter(Boolean).join(' · '));
    setPriceManualOpen(true);
  }
}

async function loadPriceCheckItem(rawText) {
  openModal('price');
  const seq = startPriceLookup();
  state.priceAutoEligible = false;
  state.priceManualTouched = false;
  state.parsedItem = null;
  state.lastTradeUrl = null;
  clearAutoPriceCard();
  setPriceManualOpen(true);
  $('price-content').classList.add('hidden');
  $('price-ritual-result')?.classList.add('hidden');
  $('price-search-btn').disabled = false;
  $('price-results-wrap').classList.add('hidden');
  $('price-open-web-btn').classList.add('hidden');
  $('price-trade-browser-hint')?.classList.add('hidden');
  $('price-search-status').textContent = '';
  const topStatus = $('price-parse-status-bar');

  if (!rawText || !rawText.trim()) {
    state.parsedItem = null;
    state.lastTradeUrl = null;
    if (topStatus) { topStatus.textContent = ''; topStatus.classList.add('hidden'); }
    $('price-empty').classList.remove('hidden');
    $('price-content').classList.add('hidden');
    return;
  }

  $('price-search-status').textContent = '⏳ Reading item stats & poe.ninja price...';
  if (topStatus) {
    topStatus.textContent = '⏳ Reading item stats & live poe.ninja price...';
    topStatus.classList.remove('hidden');
  }
  const activeFilter = getActiveDangerFilter();
  const activePriceLeague = () => $('price-league-select')?.value || state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
  try {
    const league = activePriceLeague();
    const data = await localFetch('/api/item/parse', {
      method: 'POST',
      body: JSON.stringify({ itemText: rawText, avoidMods: activeFilter.rules || [], league }),
      signal: state.priceRequests.signal,
    });
    if (seq !== state.priceParseSeq || activePriceLeague() !== league) return;
    $('price-search-status').textContent = '';
    if (topStatus) { topStatus.textContent = ''; topStatus.classList.add('hidden'); }
    renderParsedItem(data.item, data.waystoneDanger, activeFilter.name, data.craftEval, data.ninjaMatch);
    state.priceAutoEligible = data.autoPriceEligible === true;
    if (state.priceAutoEligible) await runAutomaticRarePrice(rawText, data.item, league, seq);
  } catch (err) {
    if (seq !== state.priceParseSeq) return;
    state.parsedItem = null;
    $('price-empty').classList.remove('hidden');
    $('price-content').classList.add('hidden');
    $('price-search-status').textContent = `Could not read item: ${err?.message || 'Paste a valid PoE 2 item copy (Ctrl+C in game).'}`;
    if (topStatus) {
      topStatus.textContent = `⚠ Could not read item: ${err?.message || 'Paste a valid PoE 2 item copy (Ctrl+C in game).'}`;
      topStatus.classList.remove('hidden');
    }
    showToast('Could Not Read Item', err?.message || `Hover a PoE 2 item and press ${getPriceCheckHotkeyDisplay()} (or paste Ctrl+C item text).`);
  }
}

function addPriceLeague(id, text = id) {
  const select = $('price-league-select');
  if ([...select.options].some((opt) => opt.value === id)) return;
  const opt = document.createElement('option');
  opt.value = id;
  opt.textContent = text;
  select.appendChild(opt);
}

// The Price tab uses the league from Settings, until the player picks another one there.
function followSettingsLeague() {
  const select = $('price-league-select');
  const league = state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
  if (!select || league === state.priceSettingsLeague) return;
  state.priceSettingsLeague = league;
  const before = select.value;
  addPriceLeague(league);
  select.value = league;
  if (before && before !== league) select.dispatchEvent(new Event('change'));
}

async function ensureLeaguesDropdown() {
  if (state.priceLeaguesLoaded) return;
  try {
    const { leagues = [] } = await localFetch('/api/trade/leagues');
    for (const l of leagues) addPriceLeague(l.id, l.text);
    // Without Trade the hub only names the two permanent leagues. The next item asks again.
    state.priceLeaguesLoaded = leagues.some((l) => !['Standard', 'Hardcore'].includes(l.id));
  } catch { /* the league from Settings is there, and the next item asks again */ }
}

function renderParsedItem(item, waystoneDanger, filterName = 'Active Filter', craftEval = null, ninjaMatch = null) {
  state.parsedItem = item;
  state.waystoneDanger = waystoneDanger || null;
  $('price-empty').classList.add('hidden');
  $('price-content').classList.remove('hidden');
  ensureLeaguesDropdown();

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
  if (item.corrupted) addPill('Corrupted', 'corrupted');

  $('price-min-tier-wrap').classList.toggle('hidden', !item.isWaystone);
  $('price-min-tier').value = item.isWaystone ? (item.waystoneTier || '') : '';
  $('price-min-dps-wrap').classList.toggle('hidden', !(item.weapon && item.weapon.totalDps));
  $('price-min-dps').value = '';
  $('price-min-ilvl').value = '';

  const ninjaBanner = $('price-ninja-banner');
  if (ninjaBanner) {
    if (ninjaMatch) {
      const unitHtml = formatCurrencyRateDisplay(ninjaMatch, ninjaMatch.divineExaltedRate);
      const trendHtml = formatTrendBadge(ninjaMatch.changePct);
      const stackHtml =
        ninjaMatch.stackCount > 1
          ? `<div style="margin-top:3px;color:#f5d48e;"><strong>Stack Total (${ninjaMatch.stackCount}x):</strong> ${formatCurrencyRateDisplay(
              {
                exaltedValue: ninjaMatch.stackTotalExalted,
                divineValue: ninjaMatch.stackTotalDivine,
                originalValue: ninjaMatch.stackTotalOriginalValue,
                originalCurrency: ninjaMatch.originalCurrency,
                exaltedConversionVerified: ninjaMatch.exaltedConversionVerified,
              },
              ninjaMatch.divineExaltedRate
            )}</div>`
          : '';
      ninjaBanner.innerHTML = `
        <div>
          <div style="font-size:12.5px;"><strong>💰 Live poe.ninja (${escapeHtml(ninjaMatch.categoryLabel || ninjaMatch.category)}):</strong> ${unitHtml} ${trendHtml}</div>
          ${stackHtml}
        </div>
        <div class="form-actions">
          <button type="button" id="price-ninja-chart-btn" class="btn btn-secondary btn-sm">poe.ninja Chart ↗</button>
        </div>
      `;
      ninjaBanner.classList.remove('hidden');
      const chartBtn = $('price-ninja-chart-btn');
      if (chartBtn && ninjaMatch.ninjaUrl) chartBtn.onclick = () => api.openExternal(ninjaMatch.ninjaUrl);
    } else {
      ninjaBanner.classList.add('hidden');
      ninjaBanner.innerHTML = '';
    }
  }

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

  const dangerIndexSet = new Set((waystoneDanger?.matches || []).map((m) => m.modIndex));
  const highValueMap = new Map((craftEval?.highValueMods || []).map((h) => [h.modIndex, h.tag]));
  const hasAnyMatchedHighValue = (item.mods || []).some(
    (m, i) => Boolean(m.tradeStatId) && highValueMap.has(i) && m.type === 'explicit'
  );
  const modsEl = $('price-mods-list');
  modsEl.innerHTML = '';
  const isUnique = (item.rarity || '').toLowerCase() === 'unique';

  (item.mods || []).forEach((mod, idx) => {
    const row = document.createElement('div');
    const matched = Boolean(mod.tradeStatId);
    const isDanger = dangerIndexSet.has(idx);
    const hvTag = highValueMap.get(idx) || null;
    row.className = `mod-row ${matched ? '' : 'unmatched'} ${isDanger ? 'danger-mod' : ''} ${hvTag && !isDanger ? 'high-value-mod' : ''}`;
    const autoCheck =
      !isUnique &&
      !item.isWaystone &&
      matched &&
      mod.type === 'explicit' &&
      (hasAnyMatchedHighValue ? Boolean(hvTag) : idx < 3);
    const tagShort = isDanger ? 'RISK' : mod.type === 'implicit' ? 'IMP' : mod.type === 'rune' ? 'RUNE' : mod.type === 'enchant' ? 'ENC' : 'EXP';
    row.innerHTML = `
      <input type="checkbox" data-mod-idx="${idx}" ${autoCheck ? 'checked' : ''} ${matched ? '' : 'disabled'} />
      <span class="mod-tag ${mod.type}">${tagShort}</span>
      <span title="${escapeHtml(mod.tradeStatId || 'Stat cannot be filtered on Trade')}">${escapeHtml(mod.text)}${hvTag && !isDanger ? ` <span class="mod-hv-badge">★ ${escapeHtml(hvTag)}</span>` : ''}</span>
      <input type="number" class="mod-min" data-mod-idx="${idx}" placeholder="min" value="${mod.suggestedMin ?? ''}" ${matched ? '' : 'disabled'} />
      <input type="number" class="mod-max" data-mod-idx="${idx}" placeholder="max" ${matched ? '' : 'disabled'} />
    `;
    modsEl.appendChild(row);
  });

  const wsBanner = $('waystone-banner');
  if (waystoneDanger && waystoneDanger.isWaystone) {
    wsBanner.classList.remove('hidden', 'danger', 'safe');
    const invalidCount = Array.isArray(waystoneDanger.invalidRules) ? waystoneDanger.invalidRules.length : 0;
    if (waystoneDanger.dangerous) {
      wsBanner.classList.add('danger');
      $('waystone-banner-title').textContent = `⚠ DANGER WAYSTONE (${filterName}) — ${waystoneDanger.matches.length} Brick Mod(s)`;
      $('waystone-banner-details').textContent = waystoneDanger.matches.map((m) => `• ${m.modText}`).join('   ');
    } else if (invalidCount > 0) {
      wsBanner.classList.add('danger');
      $('waystone-banner-title').textContent = `⚠ DANGER FILTER INCOMPLETE (${filterName}) — ${invalidCount} invalid rule(s) skipped`;
      $('waystone-banner-details').textContent = `Fix invalid regex rule(s) in Regex Creator: ${waystoneDanger.invalidRules.slice(0, 3).join(', ')}`;
    } else {
      wsBanner.classList.add('safe');
      $('waystone-banner-title').textContent = `✓ SAFE WAYSTONE (${filterName}) — No brick mods matched`;
      $('waystone-banner-details').textContent = 'Manage or switch saved danger filters anytime in Regex Creator.';
    }
  } else {
    wsBanner.classList.add('hidden');
  }
}

async function runTradeSearch() {
  if (!state.parsedItem) return;
  state.priceManualTouched = true;
  setPriceManualOpen(true);
  const searchSeq = ++state.priceSearchSeq;
  const searchedItem = state.parsedItem;
  const searchedLeague = $('price-league-select').value || 'Conquerors of Wraeclast';
  $('price-search-status').textContent = '⏳ Searching PoE 2 Trade...';
  $('price-search-btn').disabled = true;

  const selectedMods = (searchedItem.mods || []).map((mod, idx) => {
    const cb = document.querySelector(`input[type="checkbox"][data-mod-idx="${idx}"]`);
    const minEl = document.querySelector(`.mod-min[data-mod-idx="${idx}"]`);
    const maxEl = document.querySelector(`.mod-max[data-mod-idx="${idx}"]`);
    return {
      tradeStatId: mod.tradeStatId,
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
          onlineOnly: $('price-online-only').checked,
          matchBaseType: $('price-match-base').checked,
          minIlvl: $('price-min-ilvl').value,
          minWaystoneTier: $('price-min-tier').value,
          minDps: $('price-min-dps').value,
        },
      }),
    });
    if (searchSeq !== state.priceSearchSeq || state.parsedItem !== searchedItem) return;

    state.lastTradeUrl = safeOfficialPriceTradeUrl(res.tradeUrl);
    $('price-open-web-btn').classList.toggle('hidden', !state.lastTradeUrl);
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
    if (res.baseTypeBroadened || res.hasMixedVariants || res.warning) {
      const warnPrefix = `⚠ ${res.warning || 'Search results include multiple variants of this Unique.'}`;
      if (res.exactVariantSummary) {
        const exactLabel = res.exactCohortLabel || (
          res.hasMixedVariants && !res.baseTypeBroadened
            ? 'Standard (non-foil) listings'
            : `Exact-base match (${searchedItem.baseType || 'variant'})`
        );
        summaryEl.textContent = `${warnPrefix}  |  ${exactLabel}: Median ${res.exactVariantSummary.median} ${res.exactVariantSummary.currency} · Min ${res.exactVariantSummary.min} ${res.exactVariantSummary.currency} (${res.exactVariantSummary.sampleSize} exact listings shown)`;
      } else if (res.summary) {
        summaryEl.textContent = `${warnPrefix}  |  Mixed-variant sample: Median ${res.summary.median} ${res.summary.currency} · Min ${res.summary.min} ${res.summary.currency} (Top ${res.summary.sampleSize} of ${res.total})`;
      } else {
        summaryEl.textContent = `${warnPrefix}  |  No priced listings found (${res.total} total).`;
      }
    } else if (res.summary) {
      summaryEl.textContent = `Median: ${res.summary.median} ${res.summary.currency}  ·  Min: ${res.summary.min} ${res.summary.currency}  (Top ${res.summary.sampleSize} of ${res.total})`;
    } else {
      summaryEl.textContent = `No priced listings found (${res.total} total). Try unchecking a mod or lowering min rolls.`;
    }

    const listEl = $('price-listings');
    listEl.innerHTML = '';
    for (const l of res.listings || []) {
      const row = document.createElement('div');
      row.className = 'listing-row';
      const hasWhisper = Boolean(!l.isInstantBuyout && l.whisper);
      const targetListingUrl = safeOfficialPriceTradeUrl(l.sellerTradeUrl) || state.lastTradeUrl || '';
      const purchasePill = l.isInstantBuyout
        ? `<span class="purchase-badge buyout" title="Instant Hideout Buyout — teleport directly to seller's merchant">${l.goldFee ? `⚡ Hideout · ${Number(l.goldFee).toLocaleString()}g` : '⚡ Hideout'}</span>`
        : hasWhisper
          ? ''
          : `<span class="purchase-badge muted" title="No in-game whisper available from GGG (seller may be offline or in menu) — click Open Trade to view this seller's listing">Trade Site</span>`;
      const pfr = !l.isInstantBuyout && l.priceFixRisk && Number.isFinite(l.priceFixRisk.score) ? l.priceFixRisk : null;
      const riskPill = pfr
        ? `<span class="pricefix-pill ${escapeHtml(pfr.level || 'low')}" title="${escapeHtml(`Estimated ${pfr.score}% chance this Whisper-Only listing is price fixing.\n${(pfr.reasons || []).map((r) => `• ${r}`).join('\n')}`)}">${pfr.score >= 45 ? '⚠' : '✓'} ${pfr.score}% ${pfr.score >= 70 ? 'Price-Fix Risk' : pfr.score >= 45 ? 'Fix Risk' : 'Risk'}</span>`
        : '';
      const variantLabels = [];
      if (l.isFoil) variantLabels.push('Foil');
      if (l.variant && !variantLabels.some((v) => v.toLowerCase() === String(l.variant).toLowerCase())) {
        variantLabels.push(String(l.variant));
      }
      if (l.baseType && (res.baseTypeBroadened || /\b(?:runemastered|runeforged|foulborn|replica)\b/i.test(String(l.baseType)))) {
        if (!variantLabels.some((v) => v.toLowerCase() === String(l.baseType).toLowerCase())) {
          variantLabels.push(String(l.baseType));
        }
      }
      const variantPill = variantLabels.length
        ? `<span class="purchase-badge muted" title="Listing variant identity">${escapeHtml(variantLabels.join(' · '))}</span>`
        : '';
      const actionLabel = hasWhisper ? 'Whisper' : targetListingUrl ? 'Open Trade ↗' : 'Unavailable';
      const ilvlHtml = l.ilvl ? `ilvl ${escapeHtml(String(l.ilvl))}` : '';
      const sellerHtml = targetListingUrl
        ? `<span class="listing-seller-link" style="cursor:pointer;text-decoration:underline dotted rgba(255,255,255,0.28);text-underline-offset:2px;" title="Open ${escapeHtml(l.seller)}'s listing on PoE 2 Trade">${escapeHtml(l.seller)}</span>`
        : `<span>${escapeHtml(l.seller)}</span>`;
      const safePriceAmount = (l.amount !== null && l.amount !== undefined && l.amount !== '' && Number.isFinite(Number(l.amount)))
        ? String(Number(l.amount))
        : '?';
      row.innerHTML = `
        <span class="listing-price">${escapeHtml(safePriceAmount)} ${escapeHtml(l.currency)}</span>
        <span class="muted">${ilvlHtml}</span>
        ${sellerHtml}
        <span class="price-listing-badges">${variantPill}${purchasePill}${riskPill}</span>
        <span class="muted">${escapeHtml(l.age)}</span>
        <button class="btn btn-secondary btn-sm" ${hasWhisper || targetListingUrl ? '' : 'disabled'}>${actionLabel}</button>
      `;
      const sellerLink = row.querySelector('.listing-seller-link');
      if (sellerLink && targetListingUrl) {
        sellerLink.onclick = async () => {
          await openOfficialPriceTradeUrl(targetListingUrl);
        };
      }
      row.querySelector('button').onclick = async () => {
        if (hasWhisper) {
          if (await copyText(l.whisper)) showToast('Whisper Copied', 'Paste into PoE2 chat (Ctrl+V)');
        } else if (targetListingUrl) {
          await openOfficialPriceTradeUrl(targetListingUrl);
        }
      };
      listEl.appendChild(row);
    }
  } catch (err) {
    if (searchSeq !== state.priceSearchSeq) return;
    $('price-search-status').textContent = `Trade error: ${err.message}`;
  } finally {
    if (searchSeq === state.priceSearchSeq) $('price-search-btn').disabled = false;
  }
}

// ==========================================
// CUSTOM REGEX FILTER CREATOR
// ==========================================
function buildRegexString(incList = state.regexInc, excList = state.regexExc) {
  const parts = [];
  if (incList.length) parts.push(`"${incList.map((i) => i.token).join('|')}"`);
  if (excList.length) parts.push(`"!${excList.map((e) => e.token).join('|')}"`);
  return parts.join(' ');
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

function renderRegexOutputAndChips() {
  const str = buildRegexString();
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

function renderRegexCreator() {
  renderDangerFilterDropdown();
  renderRegexOutputAndChips();

  const savedEl = $('regex-saved-list');
  savedEl.innerHTML = '';
  for (const fav of state.clientConfig?.savedRegexes || []) {
    const b = document.createElement('button');
    b.className = 'rx-chip';
    b.textContent = `★ ${fav.name}`;
    b.onclick = async () => {
      $('regex-output').value = fav.regex;
      $('regex-char-count').textContent = `${fav.regex.length} / 250`;
      if (await copyText(fav.regex)) showToast('Saved Regex Copied', fav.name);
    };
    savedEl.appendChild(b);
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
async function loadKbList(query = '') {
  try {
    const data = query ? await localFetch(`/api/kb/search?q=${encodeURIComponent(query)}`) : await localFetch('/api/kb');
    const entries = data.results || data.entries || [];
    const archivedChat = (loadAskChatStore().archived || []).filter((m) => m.role === 'assistant');
    const filteredArchived = query
      ? archivedChat.filter((m) => String(m.text || '').toLowerCase().includes(query.toLowerCase()))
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
        <div class="list-card-body">${renderCleanMarkdown(m.text || '')}</div>
      `;
      list.appendChild(card);
    }
  } catch (err) {
    $('kb-list').innerHTML = `<div class="muted">Error loading Knowledge Base: ${escapeHtml(err.message)}</div>`;
  }
}

// ==========================================
// SETTINGS TAB
// ==========================================
function renderSettingsEditors(c) {
  const hkWrap = $('quick-hotkeys-editor');
  hkWrap.innerHTML = '';
  (c.quickChatHotkeys || []).forEach((h, i) => {
    const row = document.createElement('div');
    row.className = 'mini-editor-row';
    row.innerHTML = `
      <input type="text" class="qhk-key" data-idx="${i}" value="${escapeHtml(h.key || '')}" placeholder="F5" />
      <input type="text" class="qhk-cmd" data-idx="${i}" value="${escapeHtml(h.command || '')}" placeholder="/hideout, /deaths, /remaining..." />
    `;
    hkWrap.appendChild(row);
  });

  const wrWrap = $('whisper-replies-editor');
  wrWrap.innerHTML = '';
  (c.whisperOptions?.replies || []).forEach((r, i) => {
    const row = document.createElement('div');
    row.className = 'mini-editor-row';
    row.innerHTML = `
      <input type="text" class="wr-label" data-idx="${i}" value="${escapeHtml(r.label || '')}" placeholder="Button" />
      <input type="text" class="wr-tpl" data-idx="${i}" value="${escapeHtml(r.template || '')}" placeholder="@{sender} 1 min!" />
    `;
    wrWrap.appendChild(row);
  });
}

function syncSlimModeControls(prefix, enabled) {
  const checkbox = $(`${prefix}-slim-mode`);
  if (checkbox) checkbox.checked = enabled;
  const labMode = $(`${prefix}-pob-lab-mode`);
  if (labMode) {
    labMode.disabled = enabled;
    if (enabled) labMode.value = 'manual';
  }
}

function applySlimModeConfig() {
  const enabled = Boolean(state.clientConfig?.slimMode);
  document.body.classList.toggle('slim-mode', enabled);
  for (const prefix of ['tut', 'set']) syncSlimModeControls(prefix, enabled);
  buildAdvisor?.onSlimModeChanged?.();
}

async function populateSettingsForm() {
  const c = api.getClientConfig
    ? await api.getClientConfig().then((fresh) => { if (fresh) state.clientConfig = fresh; return fresh || state.clientConfig || {}; }).catch(() => state.clientConfig || {})
    : (state.clientConfig || {});
  renderAutoCharacterStrip();
  renderSettingsEditors(c);

  $('set-build-card').value = c.buildCard || '';
  $('set-client-log').value = c.clientLogPath || '';
  $('set-poe2-league').value = state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
  $('set-only-in-poe2').checked = c.onlyShowInPoe2 !== false;
  if ($('set-autostart-poe2')) $('set-autostart-poe2').checked = Boolean(c.autoStartWithPoe2);
  if ($('set-trade-autoclose')) $('set-trade-autoclose').checked = c.autoCloseTradePopup !== false;
  if ($('set-pob-lab-mode')) $('set-pob-lab-mode').value = c.pobLabAutoMode || 'town';
  syncSlimModeControls('set', Boolean(c.slimMode));
  if ($('set-autoclose-pob')) $('set-autoclose-pob').checked = Boolean(c.autoClosePobAfterImport);
  if ($('set-trade-browser')) {
    const sel = $('set-trade-browser');
    const savedPref = c.tradeBrowser || 'system';
    sel.innerHTML = '';
    const opts = [
      { value: 'system', label: 'Normal Default Browser (Recommended)' },
      { value: 'in-overlay', label: 'Inside PoE2 Companion Window (Sign in once, stays on top)' },
      { value: 'auto-popup', label: 'Floating Browser Popup (Auto-Detect Chrome/Edge/Brave)' },
    ];
    if (api.getTradeBrowsers) {
      try {
        const info = await api.getTradeBrowsers();
        for (const b of info?.browsers || []) {
          opts.push({ value: b.id, label: b.supportsAppPopup ? `${b.name} (Floating Popup)` : `${b.name} (Window)` });
        }
      } catch { /* ignore */ }
    }
    for (const o of opts) {
      const optEl = document.createElement('option');
      optEl.value = o.value;
      optEl.textContent = o.label;
      sel.appendChild(optEl);
    }
    sel.value = opts.some((o) => o.value === savedPref) ? savedPref : 'system';
  }
  $('set-auto-check-updates-and-guides').checked = c.autoCheckUpdatesAndGuides !== false;
  $('set-auto-pause').checked = c.autoPauseOnOpen !== false;
  $('set-skip-pause-town').checked = c.skipPauseInTown !== false;
  $('set-pause-key').value = c.pauseKey === 'p' ? 'p' : 'esc';
  syncPriceCheckHotkeyUi(c);
  $('set-zone-enabled').checked = c.zoneGuideOptions?.enabled !== false;
  $('set-zone-automin').checked = Boolean(c.zoneGuideOptions?.autoMinimizeInTown);
  $('set-zone-campaign').checked = c.zoneGuideOptions?.showCampaignGuide !== false;
  $('set-zone-rewards').checked = c.zoneGuideOptions?.showRewardsAdvisor !== false;
  $('set-zone-exits').checked = c.zoneGuideOptions?.showExitTips !== false;
  $('set-zone-boss').checked = c.zoneGuideOptions?.showBossTips !== false;
  $('set-whisper-enabled').checked = c.whisperOptions?.enabled !== false;
  $('set-whisper-trade-only').checked = Boolean(c.whisperOptions?.tradeOnly);
  $('set-voice-tldr').checked = Boolean(c.voiceTldrEnabled);
}

// ==========================================
// INIT & EVENT WIRING
// ==========================================
function getPriceCheckHotkeyDisplay(cfg = state.clientConfig) {
  const effKey = cfg?.effectivePriceCheckHotkey || cfg?.hotkeys?.priceCheck || 'CommandOrControl+D';
  return cfg?.effectivePriceCheckHotkeyDisplay || String(effKey).replace(/CommandOrControl/gi, 'Ctrl');
}

function syncPriceCheckHotkeyUi(cfg = state.clientConfig) {
  const c = cfg || {};
  const effPriceKey = c.effectivePriceCheckHotkey || c.hotkeys?.priceCheck || 'CommandOrControl+D';
  const effPriceDisplay = getPriceCheckHotkeyDisplay(c);
  document.querySelectorAll('.price-hotkey-display').forEach((el) => { el.textContent = effPriceDisplay; });
  if ($('set-price-check-hotkey')) {
    const pkSel = $('set-price-check-hotkey');
    if (!Array.from(pkSel.options || []).some((o) => o.value === effPriceKey)) {
      const customOpt = document.createElement('option');
      customOpt.value = effPriceKey;
      customOpt.textContent = `${effPriceDisplay} (Custom)`;
      pkSel.appendChild(customOpt);
    }
    pkSel.value = effPriceKey;
    pkSel.dataset.loadedKey = effPriceKey;
  }
  if ($('set-price-check-wasd-hint')) {
    $('set-price-check-wasd-hint').textContent = c.poe2WasdDetected === true
      ? `WASD movement detected in PoE 2 — active Price Check hotkey is ${effPriceDisplay}. Change it here anytime.`
      : `Active Price Check hotkey is ${effPriceDisplay}. Automatically switches to F2 when WASD movement is detected; change it here anytime.`;
  }
  const isOverlayVisible = Boolean(state.modalOpen || state.tutorialOpen);
  if (isOverlayVisible && effPriceKey === 'F2' && c.wasdAutoSwitchedNoticePending === true && c.poe2WasdDetected === true && !state._wasdNoticeShown) {
    state._wasdNoticeShown = true;
    showToast(`WASD Detected — Price Check Set to ${effPriceDisplay}`, `Press ${effPriceDisplay} to Price Check items so Ctrl+D never interrupts WASD movement. You can change it anytime in Settings.`);
    api.saveClientConfig({ wasdAutoSwitchedNoticePending: false }).catch(() => {});
  }
}

function updateLegalState(response) {
  if (response?.config) {
    state.clientConfig = response.config;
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
  state.clientConfig = await api.getClientConfig();
  syncPriceCheckHotkeyUi(state.clientConfig);
  applySlimModeConfig();
  await readAppVersion();
  const footerVerEl = $('overlay-footer-version');
  if (footerVerEl && state.appVersion) footerVerEl.textContent = `PoE2 Companion v${state.appVersion}`;
  state.autoCharacter = state.clientConfig.autoCharacter || null;
  state.autoCharacterUnverified = !state.autoCharacter || state.autoCharacter.identityConfirmed === false;
  try { state.characterSeen = localStorage.getItem(CHARACTER_SEEN_STORAGE_KEY) === '1'; } catch { /* ignore */ }
  if (state.autoCharacter?.name) noteCharacterSeen();
  applyHudLayout();
  renderAutoCharacterStrip();
  initDragAndResize();
  if (typeof window.createBuildAdvisor === 'function') {
    buildAdvisor = window.createBuildAdvisor({
      api,
      state,
      hubFetch: localFetch,
      showToast,
      copyText,
      renderCleanMarkdown,
      renderGroundingHtml,
    });
    buildAdvisor.init();
  }

  try {
    const [pRes, sRes] = await Promise.all([localFetch('/api/providers'), localFetch('/api/settings')]);
    state.providers = pRes.providers || [];
    applyHubSettings(sRes);
    syncInlineBuildCouncilControls();
    // With a direct API key no question goes to a folder, so there is nothing to act on.
    const folderProblems = sRes.settings.aiMode === 'api' ? [] : (sRes.agentInboxWarnings || []);
    if (folderProblems.length) {
      showToast('Agent Inbox Folder Problem', `${folderProblems[0].message}${folderProblems.length > 1 ? ' Open AI Setup to see the other problems.' : ''}`);
    }
  } catch { /* ignore */ }

  if (!state.clientConfig?.slimMode) loadKbList();
  await populatePreviewZonesDropdown();
  connectLocalEventStream();
  // Quietly check GitHub once on startup for fresh Act 5 & Act 6 guide updates (no reinstall needed!)
  if (state.clientConfig?.autoCheckUpdatesAndGuides !== false) {
    localFetch('/api/campaign/sync', { method: 'POST' })
      .then(() => populatePreviewZonesDropdown())
      .catch(() => {});
  }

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
    if (currentlyMinimized) {
      state.zoneHudManualMinimized = false;
      if (state.zoneHudAutoMinimized) {
        state.zoneHudAutoMinimized = false;
        state.zoneHudPanelOverride = true;
      }
    } else {
      state.zoneHudManualMinimized = true;
    }
    applyHudLayout();
  }

  $('modal-shell').addEventListener('mousedown', (e) => {
    if (e.target !== $('modal-shell')) return;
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
    closeModal();
  });
  $('tutorial-shell').addEventListener('mousedown', (e) => { if (e.target === $('tutorial-shell')) closeTutorial(true); });

  // Tutorial wiring
  const slides = window.POE2_TUTORIAL_SLIDES || [];
  function renderTutorialSlide() {
    const slide = slides[state.tutorialSlideIdx];
    if (!slide) return;
    const activeKeyDisplay = state.clientConfig?.effectivePriceCheckHotkeyDisplay
      || String(state.clientConfig?.hotkeys?.priceCheck || 'CommandOrControl+D').replace(/CommandOrControl/gi, 'Ctrl');
    const wasdNote = state.clientConfig?.poe2WasdDetected === true
      ? ` <em>(WASD movement detected in PoE 2 — automatically switched to ${escapeHtml(activeKeyDisplay)} so D stays free; customize anytime in Settings!)</em>`
      : ' <em>(Automatically switches to F2 if WASD movement is enabled; customize anytime in Settings!)</em>';
    const subKey = (s) => String(s || '')
      .replace(/\{\{PRICE_CHECK_KEY\}\}/g, escapeHtml(activeKeyDisplay))
      .replace(/\{\{WASD_KEY_NOTE\}\}/g, wasdNote);
    $('tut-title').textContent = slide.title;
    $('tut-subtitle').textContent = String(slide.subtitle || '').replace(/\{\{PRICE_CHECK_KEY\}\}/g, activeKeyDisplay);
    const p1Prefs = $('tut-page1-prefs-wrap');
    if (p1Prefs) {
      const isP1 = state.tutorialSlideIdx === 0;
      p1Prefs.classList.toggle('hidden', !isP1);
      if (isP1) {
        if ($('tut-autostart-poe2')) $('tut-autostart-poe2').checked = Boolean(state.clientConfig?.autoStartWithPoe2);
        if ($('tut-pob-lab-mode')) $('tut-pob-lab-mode').value = state.clientConfig?.pobLabAutoMode || 'town';
        syncSlimModeControls('tut', Boolean(state.clientConfig?.slimMode));
        syncTutorialAiMode();
      }
    }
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
    $('tut-skip-btn').classList.toggle('hidden', state.tutorialSlideIdx === slides.length - 1);
    $('tut-arrow-left').disabled = state.tutorialSlideIdx === 0;
    $('tut-arrow-right').disabled = state.tutorialSlideIdx === slides.length - 1;
    $('tut-page-label').textContent = `${state.tutorialSlideIdx + 1} / ${slides.length}`;
    $('tut-next-btn').textContent =
      state.tutorialSlideIdx === 0 ? 'Start Tutorial →'
        : state.tutorialSlideIdx === slides.length - 1 ? 'Finish & Start Playing!' : 'Next →';

    const dots = $('tut-dots');
    dots.innerHTML = '';
    slides.forEach((_s, idx) => {
      const d = document.createElement('span');
      d.className = `tut-dot ${idx === state.tutorialSlideIdx ? 'active' : ''}`;
      d.onclick = () => { state.tutorialSlideIdx = idx; renderTutorialSlide(); };
      dots.appendChild(d);
    });
  }

  function openTutorial(startIdx = 0) {
    closeModal(true);
    if (state.hudEditMode) setHudEditMode(false);
    state.tutorialOpen = true;
    state.tutorialSlideIdx = startIdx;
    $('tutorial-shell').classList.remove('hidden');
    api.setInteractive(true);
    renderTutorialSlide();
  }

  async function savePage1PrefsIfPresent() {
    const p1Prefs = $('tut-page1-prefs-wrap');
    if (!p1Prefs || p1Prefs.classList.contains('hidden')) return;
    state.clientConfig = await api.saveClientConfig({
      autoStartWithPoe2: Boolean($('tut-autostart-poe2')?.checked),
      slimMode: Boolean($('tut-slim-mode')?.checked),
      pobLabAutoMode: $('tut-slim-mode')?.checked ? 'manual' : ($('tut-pob-lab-mode')?.value || 'town'),
    });
    syncPriceCheckHotkeyUi(state.clientConfig);
    applySlimModeConfig();
    const chosenAiMode = $('tut-ai-mode-api')?.checked ? 'api' : 'agent-inbox';
    if (state.hubSettings && state.hubSettings.aiMode !== chosenAiMode) await saveTutorialAiMode(chosenAiMode);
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
    api.setInteractive(false);
    try {
      await savePage1PrefsIfPresent();
    } catch { /* ignore */ }
    if (markSeen && !state.clientConfig?.hasSeenTutorial) {
      try {
        state.clientConfig = await api.saveClientConfig({ hasSeenTutorial: true });
      } catch { /* ignore */ }
    }
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('feedback-review-modal') && !$('feedback-review-modal').classList.contains('hidden')) {
        closeFeedbackReviewModal();
      } else if (state.tutorialOpen) closeTutorial(true);
      else if (state.hudEditMode) setHudEditMode(false);
      else if (state.modalOpen) closeModal();
    } else if (state.tutorialOpen && e.key === 'ArrowRight') {
      if (state.tutorialSlideIdx < slides.length - 1) { state.tutorialSlideIdx++; renderTutorialSlide(); }
    } else if (state.tutorialOpen && e.key === 'ArrowLeft') {
      if (state.tutorialSlideIdx > 0) { state.tutorialSlideIdx--; renderTutorialSlide(); }
    }
  });

  $('open-tutorial-btn').addEventListener('click', () => openTutorial(0));
  $('tut-close-btn').addEventListener('click', () => closeTutorial(true));
  $('tut-skip-btn').addEventListener('click', () => closeTutorial(true));
  $('tut-prev-btn').addEventListener('click', () => { if (state.tutorialSlideIdx > 0) { state.tutorialSlideIdx--; renderTutorialSlide(); } });
  $('tut-arrow-left').addEventListener('click', () => { if (state.tutorialSlideIdx > 0) { state.tutorialSlideIdx--; renderTutorialSlide(); } });
  $('tut-arrow-right').addEventListener('click', () => { if (state.tutorialSlideIdx < slides.length - 1) { state.tutorialSlideIdx++; renderTutorialSlide(); } });
  $('tut-next-btn').addEventListener('click', async () => {
    await savePage1PrefsIfPresent();
    if (state.tutorialSlideIdx < slides.length - 1) {
      state.tutorialSlideIdx++;
      renderTutorialSlide();
    } else {
      state.clientConfig = await api.saveClientConfig({ hasSeenTutorial: true });
      await closeTutorial(false);
      const finishKey = state.clientConfig?.effectivePriceCheckHotkeyDisplay
        || String(state.clientConfig?.hotkeys?.priceCheck || 'CommandOrControl+D').replace(/CommandOrControl/gi, 'Ctrl');
      showToast('Ready to Play!', `Press ${finishKey} anytime to open, or set up your AI key in AI Setup.`);
    }
  });
  $('tut-action-btn').addEventListener('click', async () => {
    const act = $('tut-action-btn').dataset.action;
    if (act === 'try-hud-edit') {
      await closeTutorial(false);
      setHudEditMode(true);
    } else if (act === 'open-ai-setup') {
      await closeTutorial(true);
      openModal('aiSetup');
    }
  });
  $('tut-slim-mode')?.addEventListener('change', async (event) => {
    const enabled = event.currentTarget.checked;
    syncSlimModeControls('tut', enabled);
    try {
      state.clientConfig = await api.saveClientConfig({ slimMode: enabled, ...(enabled ? { pobLabAutoMode: 'manual' } : {}) });
    } catch (error) {
      showToast('Slim Mode setting not saved', String(error?.message || error));
    }
    syncPriceCheckHotkeyUi(state.clientConfig);
    applySlimModeConfig();
  });
  $('set-slim-mode')?.addEventListener('change', (event) => syncSlimModeControls('set', event.currentTarget.checked));
  $('tut-ai-mode-agent')?.addEventListener('change', () => saveTutorialAiMode('agent-inbox'));
  $('tut-ai-mode-api')?.addEventListener('change', () => saveTutorialAiMode('api'));
  $('tut-copy-agent-prompt-btn')?.addEventListener('click', async () => {
    try {
      const inst = state.agentInstructions || (await localFetch('/api/agent/instructions'));
      const prompt = typeof buildAgentCopyPrompt === 'function'
        ? buildAgentCopyPrompt(inst, 'antigravity', null)
        : `Please read ${inst?.apiBaseUrl || 'http://127.0.0.1:4829'}/api/agent/instructions and set up a local watcher for PoE2 Companion.`;
      if (!(await copyText(prompt))) return;
      flashButtonFeedback($('tut-copy-agent-prompt-btn'), '✓ Setup Prompt Copied!');
      showToast('Agent Setup Prompt Copied!', 'Paste it into your AI agent (Antigravity, Claude Code, Codex CLI, Gemini CLI, Cursor) to wire up automatically.');
    } catch (err) {
      showToast('Copy Error', err?.message || 'Could not load setup prompt.');
    }
  });
  $('tut-open-aisetup-agent-btn')?.addEventListener('click', async () => {
    await closeTutorial(true);
    openModal('aiSetup');
  });
  $('tut-open-aisetup-api-btn')?.addEventListener('click', async () => {
    await closeTutorial(true);
    openModal('aiSetup');
  });
  document.querySelectorAll('.free-ai-key-link').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.url) api.openExternal(btn.dataset.url);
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
      api.openExternal?.(url);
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
      showToast('Using Built-In Guide', `Could not reach GitHub (${err.message}).`);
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
    state.clientConfig = await api.saveClientConfig({
      hudLayout: {
        zoneGuide: { x: 18, y: 86, width: 375, height: 270, visible: true },
        answerCard: { x: -410, y: 18, width: 390, height: 220, visible: true },
        whisperBar: { x: 18, y: -155, width: 460, height: 125, visible: true },
        toastStack: { x: -380, y: -180, width: 360, height: 150, visible: true },
      },
    });
    applyHudLayout();
    showToast('HUD Reset to Default!', 'All overlay widgets restored to default positions.');
  });

  $('whisper-close-btn').addEventListener('click', () => {
    state.activeWhisper = null;
    $('widget-whisperBar').classList.add('hidden');
    api.setHoverPassthrough(false);
  });

  // Ask AI events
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
    if (!state.lastAskQA) return;
    try {
      await localFetch('/api/kb/publish', { method: 'POST', body: JSON.stringify(state.lastAskQA) });
      $('ask-save-kb-btn').disabled = true;
      $('ask-save-kb-btn').textContent = '✓ Saved to Knowledge Base!';
      loadKbList();
      showToast('Saved to Knowledge Base', state.lastAskQA.title);
    } catch (err) {
      showToast('Save Failed', err.message);
    }
  });

  // AI Mode Switch & Local Agent Inbox events
  const onModeChange = async (mode) => {
    try {
      await saveHubSettings({ aiMode: mode, checkLocalKbFirst: $('ai-check-kb-first').checked });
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
      $('ai-check-kb-first').checked = state.hubSettings?.checkLocalKbFirst !== false;
      showToast('Setting Not Saved', err.message);
    }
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
      }
    });
  });
  // `inst` describes one agent: the one for `focusFeature`, or the main agent for everything without an agent of its own.
  const buildAgentCopyPrompt = (inst, agentKey, focusFeature = null) => {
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
    try {
      const agentSingleInbox = $('agent-single-inbox-chk') ? $('agent-single-inbox-chk').checked : true;
      const res = await localFetch('/api/agent/config', {
        method: 'POST',
        body: JSON.stringify({
          aiMode: 'agent-inbox',
          agentInboxDir: $('agent-inbox-dir').value.trim(),
          agentAnswersDir: $('agent-answers-dir').value.trim(),
          agentSingleInbox,
          // A single inbox hides the feature folders, so a mistake in one could not be seen or corrected.
          ...(agentSingleInbox ? {} : {
            agentFeatureInboxes: {
              askAi: $('agent-feat-askAi')?.value.trim() || '',
              goalTriage: $('agent-feat-goalTriage')?.value.trim() || '',
              upgradeShopper: $('agent-feat-upgradeShopper')?.value.trim() || '',
              buildCoach: $('agent-feat-buildCoach')?.value.trim() || '',
            },
          }),
        }),
      });
      applyHubSettings(res);
      state.agentInstructions = res.instructions;
      if (agentSingleInbox) fillFeatureInboxFields();
      $('agent-status-line').textContent = agentSingleInbox
        ? `✓ Saved! Watching ${res.instructions.answersDir}`
        : '✓ Saved! Watching default + per-feature Agent Inbox folders.';
      $('agent-status-line').classList.remove('hidden');
      showToast('Agent Inbox Updated', agentSingleInbox ? res.instructions.inboxDir : 'Per-feature routing active');
    } catch (err) {
      $('agent-status-line').textContent = `Not saved.\n${err.message}`;
      $('agent-status-line').classList.remove('hidden');
    }
  });
  $('agent-open-folder-btn').addEventListener('click', () => {
    const dir = $('agent-inbox-dir').value.trim() || state.agentInstructions?.inboxDir;
    if (dir) api.openFolder(dir);
  });
  $('agent-copy-api-btn').addEventListener('click', async () => {
    const url = `${state.apiBase}/api/agent/instructions`;
    if (await copyText(url)) showToast('Copied Agent API URL', url);
  });
  $('agent-copy-prompt-btn').addEventListener('click', async () => {
    const agentKey = $('agent-type-select').value;
    const inst = state.agentInstructions || (await localFetch('/api/agent/instructions'));
    if (!inst.features.length) return showToast('Nothing Copied', 'Every feature has its own agent. Use the copy button next to each feature.');
    const prompt = buildAgentCopyPrompt(inst, agentKey, null);
    if (await copyText(prompt)) showToast('Setup Prompt Copied!', 'Paste it straight into your AI agent chat!');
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
  $('ai-provider-select').addEventListener('change', syncProviderUiFields);
  $('ai-model-filter').addEventListener('input', renderModelDropdown);
  $('ai-fetch-models-btn').addEventListener('click', () => fetchModelsForSelectedProvider({ silent: false }));
  $('ai-api-key-input').addEventListener('paste', () => {
    setTimeout(() => fetchModelsForSelectedProvider({ silent: false }), 120);
  });
  $('ai-get-key-btn').addEventListener('click', () => {
    const meta = state.providers.find((p) => p.id === $('ai-provider-select').value);
    if (meta?.keyUrl) api.openExternal(meta.keyUrl);
  });
  $('ai-clear-key-btn').addEventListener('click', async () => {
    const provider = $('ai-provider-select').value;
    // Clear ONLY the selected provider's credential without switching the active AI provider!
    try {
      await saveHubSettings({ apiKeys: { [provider]: '' } });
    } catch (err) {
      showToast('API Key Not Cleared', err.message);
      return;
    }
    syncProviderUiFields();
    showToast('API Key Cleared', `Removed saved key for ${provider}.`);
  });
  $('ai-save-btn').addEventListener('click', async () => {
    try { await saveAiSettings(); } catch (err) {
      $('ai-setup-status').textContent = `Save failed: ${err.message}`;
      $('ai-setup-status').classList.remove('hidden');
    }
  });
  $('ai-test-btn').addEventListener('click', async () => {
    $('ai-test-btn').disabled = true;
    $('ai-setup-status').textContent = 'Testing connection...';
    $('ai-setup-status').classList.remove('hidden');
    try {
      const provider = $('ai-provider-select').value;
      const rawKey = $('ai-api-key-input').value.trim();
      const model = $('ai-model-select').value;
      const res = await localFetch('/api/providers/test', {
        method: 'POST',
        body: JSON.stringify({
          provider,
          apiKey: rawKey || '__KEEP__',
          model,
          baseUrl: $('ai-ollama-url').value.trim(),
        }),
      });
      $('ai-setup-status').textContent = `✓ Connected (${res.provider} / ${res.model}): ${res.reply}`;
    } catch (err) {
      $('ai-setup-status').textContent = `Connection failed: ${err.message}`;
    } finally {
      $('ai-test-btn').disabled = false;
    }
  });

  // Price Check events
  $('price-parse-paste-btn').addEventListener('click', () => loadPriceCheckItem($('price-manual-paste').value));
  $('price-search-btn').addEventListener('click', runTradeSearch);
  $('price-manual-summary')?.addEventListener('click', () => { state.priceManualTouched = true; });
  $('price-manual-details')?.addEventListener('input', () => { state.priceManualTouched = true; });
  $('price-manual-details')?.addEventListener('change', () => { state.priceManualTouched = true; });
  $('price-league-select')?.addEventListener('change', () => {
    startPriceLookup();
    state.priceManualTouched = true;
    clearAutoPriceCard();
    state.lastTradeUrl = null;
    const ninjaBanner = $('price-ninja-banner');
    if (ninjaBanner) {
      ninjaBanner.classList.add('hidden');
      ninjaBanner.innerHTML = '';
    }
    $('price-results-wrap')?.classList.add('hidden');
    $('price-open-web-btn')?.classList.add('hidden');
    $('price-trade-browser-hint')?.classList.add('hidden');
    $('price-search-status').textContent = '';
    $('price-search-btn').disabled = false;
    setPriceManualOpen(true);
    if (state.priceAutoEligible) showAutoPriceStatus('amber', `League changed. Press ${getPriceCheckHotkeyDisplay()} or check the pasted item again for a new automatic estimate.`);
    if (state.parsedItem?.raw) {
      const targetLeague = $('price-league-select')?.value || 'Conquerors of Wraeclast';
      const activeItem = state.parsedItem;
      const dangerFilter = getActiveDangerFilter();
      const ninjaRefreshSeq = (state.priceNinjaRefreshSeq = (state.priceNinjaRefreshSeq || 0) + 1);
      localFetch('/api/item/parse', {
        method: 'POST',
        body: JSON.stringify({ itemText: activeItem.raw, avoidMods: dangerFilter.rules, league: targetLeague }),
        signal: state.priceRequests.signal,
      }).then((refreshed) => {
        // Refresh ONLY the poe.ninja banner without replacing state.parsedItem or wiping manual filters / in-flight Trade searches!
        if (ninjaRefreshSeq !== state.priceNinjaRefreshSeq || state.parsedItem !== activeItem || ($('price-league-select')?.value || '') !== targetLeague) return;
        const nb = $('price-ninja-banner');
        if (!nb) return;
        const nm = refreshed?.ninjaMatch || null;
        if (nm) {
          const unitHtml = formatCurrencyRateDisplay(nm, nm.divineExaltedRate);
          const trendHtml = formatTrendBadge(nm.changePct);
          const stackHtml = nm.stackCount > 1
            ? `<div style="margin-top:3px;color:#f5d48e;"><strong>Stack Total (${nm.stackCount}x):</strong> ${formatCurrencyRateDisplay({
                exaltedValue: nm.stackTotalExalted,
                divineValue: nm.stackTotalDivine,
                originalValue: nm.stackTotalOriginalValue,
                originalCurrency: nm.originalCurrency,
                exaltedConversionVerified: nm.exaltedConversionVerified,
              }, nm.divineExaltedRate)}</div>`
            : '';
          nb.innerHTML = `<div><div style="font-size:12.5px;"><strong>💰 Live poe.ninja (${escapeHtml(nm.categoryLabel || nm.category)}):</strong> ${unitHtml} ${trendHtml}</div>${stackHtml}</div><div class="form-actions"><button type="button" id="price-ninja-chart-btn" class="btn btn-secondary btn-sm">poe.ninja Chart ↗</button></div>`;
          nb.classList.remove('hidden');
          const chartBtn = $('price-ninja-chart-btn');
          if (chartBtn && nm.ninjaUrl) chartBtn.onclick = () => api.openExternal(nm.ninjaUrl);
        } else {
          nb.classList.add('hidden');
          nb.innerHTML = '';
        }
      }).catch(() => {});
    }
  });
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
    const rx = f.rules?.length ? `"!${f.rules.join('|')}"` : '';
    if (!rx) return showToast('Filter Empty', 'Add danger mods in Regex Creator first.');
    if (await copyText(rx)) showToast('Safe Waystone Regex Copied!', `Using "${f.name}" — paste into PoE2 stash (Ctrl+V).`);
  });

  // Regex Creator events
  $('regex-search-input').addEventListener('input', () => renderRegexCreator());
  $('active-danger-filter-select').addEventListener('change', async (e) => {
    state.clientConfig = await api.saveClientConfig({ activeDangerFilterId: e.target.value });
    showToast('Active Danger Filter Changed', getActiveDangerFilter().name);
  });
  $('load-active-danger-btn').addEventListener('click', () => {
    const f = getActiveDangerFilter();
    state.regexInc = [];
    state.regexExc = (f.rules || []).map((t) => ({ label: t, token: t }));
    $('regex-custom-name').value = f.name;
    renderRegexOutputAndChips();
  });
  $('delete-danger-filter-btn').addEventListener('click', async () => {
    const filters = state.clientConfig?.dangerFilters || [];
    if (filters.length <= 1) return showToast('Keep At Least One', 'You must keep at least 1 danger filter.');
    const activeId = $('active-danger-filter-select').value;
    const next = filters.filter((f) => f.id !== activeId);
    state.clientConfig = await api.saveClientConfig({ dangerFilters: next, activeDangerFilterId: next[0].id });
    renderDangerFilterDropdown();
    showToast('Danger Filter Deleted');
  });
  $('regex-save-danger-btn').addEventListener('click', async () => {
    const rules = (state.regexExc.length ? state.regexExc : state.regexInc).map((x) => x.token);
    if (!rules.length) return showToast('Add Mods First', 'Click + Danger (!) on mods from the dropdowns below first.');
    const name = $('regex-custom-name').value.trim() || `Waystone Filter ${(state.clientConfig?.dangerFilters?.length || 0) + 1}`;
    const id = `df_${Date.now().toString(36)}`;
    const existing = state.clientConfig?.dangerFilters || [];
    const next = [...existing.filter((f) => f.name.toLowerCase() !== name.toLowerCase()), { id, name, rules }];
    state.clientConfig = await api.saveClientConfig({ dangerFilters: next, activeDangerFilterId: id });
    renderDangerFilterDropdown();
    showToast('Saved & Activated Waystone Danger Filter!', name);
  });
  $('regex-copy-btn').addEventListener('click', async () => {
    const val = $('regex-output').value.trim();
    if (!val) {
      showToast('Nothing to Copy Yet', 'Pick at least one mod below to build a regex first.');
      flashButtonFeedback($('regex-copy-btn'), 'Pick a mod first', { isError: true });
      return;
    }
    if (!(await copyText(val))) return;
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
    const name = $('regex-custom-name').value.trim() || `Saved Filter ${(state.clientConfig?.savedRegexes?.length || 0) + 1}`;
    const nextList = [...(state.clientConfig?.savedRegexes || []), { name, regex }].slice(-10);
    state.clientConfig = await api.saveClientConfig({ savedRegexes: nextList });
    $('regex-custom-name').value = '';
    renderRegexCreator();
    flashButtonFeedback($('regex-save-btn'), '✓ Saved!');
    showToast('Saved Stash Favorite', name);
  });

  // KB & PoE Ninja
  $('ninja-refresh-btn').addEventListener('click', () => loadNinjaHub(true));
  $('ninja-league-select').addEventListener('change', () => {
    state.ninjaSearchResults = null;
    state.ninjaData = null;
    loadNinjaHub(false);
  });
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
    const url = state.ninjaData?.browseUrl || 'https://poe.ninja/poe2/economy/conquerorsofwraeclast/currency';
    api.openExternal(url);
  });
  $('ninja-patreon-btn').addEventListener('click', () => {
    api.openExternal('https://www.patreon.com/join/rasmuskl');
  });
  $('answer-close-btn')?.addEventListener('click', () => {
    if (state.answerFadeTimer) clearTimeout(state.answerFadeTimer);
    $('widget-answerCard').classList.add('hidden');
  });
  $('kb-search-input').addEventListener('input', (e) => loadKbList(e.target.value));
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
      showToast('Saved to Knowledge Base!');
    } catch (err) {
      showToast('Save Error', err.message);
    }
  });

  // Settings events
  $('open-hud-edit-btn').addEventListener('click', () => setHudEditMode(true));
  $('test-whisper-btn').addEventListener('click', () => {
    if (state.clientConfig?.whisperOptions?.enabled === false) {
      showToast('Whisper Bar Disabled', 'Enable "Show Trade Whisper Quick-Reply Bar" below and click Save Settings first.');
      return;
    }
    closeModal();
    showWhisperBar({ sender: 'ExileBuyer (Preview)', isTrade: true, item: 'Polcirkeln Sapphire Ring', price: '25 exalted', stashTab: 'Sell 1' }, true);
  });
  $('save-client-settings-btn').addEventListener('click', async () => {
    const quickChatHotkeys = [];
    document.querySelectorAll('.qhk-key').forEach((keyEl) => {
      const i = keyEl.dataset.idx;
      const cmdEl = document.querySelector(`.qhk-cmd[data-idx="${i}"]`);
      quickChatHotkeys.push({ key: keyEl.value.trim(), command: cmdEl ? cmdEl.value.trim() : '' });
    });
    const replies = [];
    document.querySelectorAll('.wr-label').forEach((lblEl) => {
      const i = lblEl.dataset.idx;
      const tplEl = document.querySelector(`.wr-tpl[data-idx="${i}"]`);
      replies.push({ label: lblEl.value.trim(), template: tplEl ? tplEl.value.trim() : '' });
    });

    const settings = {
      buildCard: $('set-build-card').value.trim(),
      clientLogPath: $('set-client-log').value.trim(),
      voiceTldrEnabled: $('set-voice-tldr').checked,
      onlyShowInPoe2: $('set-only-in-poe2').checked,
      autoStartWithPoe2: $('set-autostart-poe2') ? $('set-autostart-poe2').checked : Boolean(state.clientConfig?.autoStartWithPoe2),
      tradeBrowser: $('set-trade-browser') ? $('set-trade-browser').value : (state.clientConfig?.tradeBrowser || 'auto-popup'),
      autoCloseTradePopup: $('set-trade-autoclose') ? $('set-trade-autoclose').checked : true,
      slimMode: Boolean($('set-slim-mode')?.checked),
      pobLabAutoMode: $('set-slim-mode')?.checked ? 'manual' : ($('set-pob-lab-mode')?.value || state.clientConfig?.pobLabAutoMode || 'town'),
      autoClosePobAfterImport: $('set-autoclose-pob') ? $('set-autoclose-pob').checked : Boolean(state.clientConfig?.autoClosePobAfterImport),
      autoCheckUpdatesAndGuides: $('set-auto-check-updates-and-guides').checked,
      autoPauseOnOpen: $('set-auto-pause').checked,
      skipPauseInTown: $('set-skip-pause-town').checked,
      pauseKey: $('set-pause-key').value === 'p' ? 'p' : 'esc',
      ...($('set-price-check-hotkey') && $('set-price-check-hotkey').value !== ($('set-price-check-hotkey').dataset.loadedKey || '') ? {
        hotkeys: { ...(state.clientConfig?.hotkeys || {}), priceCheck: $('set-price-check-hotkey').value },
        priceCheckHotkeyCustomized: true,
      } : {}),
      quickChatHotkeys,
      zoneGuideOptions: {
        enabled: $('set-zone-enabled').checked,
        autoMinimizeInTown: $('set-zone-automin').checked,
        leftWallMigrated: true,
        showCampaignGuide: $('set-zone-campaign').checked,
        showRewardsAdvisor: $('set-zone-rewards').checked,
        showExitTips: $('set-zone-exits').checked,
        showBossTips: $('set-zone-boss').checked,
      },
      whisperOptions: {
        enabled: $('set-whisper-enabled').checked,
        tradeOnly: $('set-whisper-trade-only').checked,
        replies,
      },
    };
    try {
      state.clientConfig = await api.saveClientConfig(settings);
    } catch (err) {
      flashButtonFeedback($('save-client-settings-btn'), 'Not Saved', { isError: true });
      showToast('Settings Not Saved', err.message);
      return;
    }

    syncPriceCheckHotkeyUi(state.clientConfig);
    applySlimModeConfig();
    const league = $('set-poe2-league').value.trim() || 'Conquerors of Wraeclast';
    let leagueErr = '';
    try {
      const prevLeague = state.hubSettings?.poe2League || '';
      await saveHubSettings({ poe2League: league });
      if (prevLeague && prevLeague !== league) {
        buildAdvisor?.onSettingsChanged?.({ leagueChanged: true, league });
      }
    } catch (err) {
      leagueErr = err?.message || 'Could not sync league';
    }

    renderZoneGuideWidget();
    renderAutoCharacterStrip();
    if (leagueErr) {
      flashButtonFeedback($('save-client-settings-btn'), 'Saved (League Warn)', { isError: true });
      showToast('Settings Saved (League Warning)', `Local settings saved, but league update returned: ${leagueErr}`);
    } else {
      flashButtonFeedback($('save-client-settings-btn'), '✓ Settings Saved!');
      showToast('Settings Saved!', 'All preferences & hotkeys updated.');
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
    $('feedback-review-modal')?.classList.add('hidden');
  });
  $('feedback-review-close-btn')?.addEventListener('click', () => {
    $('feedback-review-modal')?.classList.add('hidden');
  });
  $('feedback-review-confirm-btn')?.addEventListener('click', () => {
    const title = scrubFeedbackTextLocally($('feedback-review-title-input')?.value);
    const body = scrubFeedbackTextLocally($('feedback-review-body-input')?.value);
    if (!title) {
      showToast('Missing Title', 'Enter a short title before opening the GitHub Issue draft.');
      return;
    }
    const url = `https://github.com/mistapitts/poe2-companion-public/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
    $('feedback-review-modal')?.classList.add('hidden');
    api.openExternal?.(url);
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

  function updateNotPausedWarningBanner({ gamePaused, inSafeZone, pauseReason } = {}) {
    const banner = $('not-paused-warning-banner');
    const txtEl = $('not-paused-warning-text');
    if (!banner) return;
    const uncertain = pauseReason === 'ocr-uncertain' || pauseReason === 'pause-dispatched-unconfirmed';
    const shouldWarn = (gamePaused === false || uncertain) && !inSafeZone && pauseReason !== 'safe-town';
    if (!shouldWarn) {
      banner.classList.add('hidden');
      return;
    }
    if (txtEl) {
      const detail = uncertain
        ? 'Auto-pause could not confirm pause state. Check that PoE 2 is paused before continuing.'
        : 'Press Esc in PoE 2 if you are in a combat zone!';
      txtEl.innerHTML = `⚠️ <strong>${uncertain ? 'PAUSE NOT CONFIRMED' : 'WARNING: GAME NOT PAUSED!'}</strong> — ${escapeHtml(detail)}`;
    }
    banner.classList.remove('hidden');
  }
  $('not-paused-dismiss-btn')?.addEventListener('click', () => {
    $('not-paused-warning-banner')?.classList.add('hidden');
  });

  function describeItemCopyFailure(copyStatus) {
    const s = String(copyStatus || '').trim().toLowerCase();
    if (!s || s === 'ok' || s === 'empty' || s === 'no-item' || s === 'skipped') return '';
    if (s === 'not-poe2-foreground' || s === 'not_focused' || s === 'not-focused' || s === 'focus-lost-before-copy' || s === 'focus-lost-after-copy') {
      return 'Path of Exile 2 was not focused while copying the hovered item. Keep the game focused and hover directly over the item.';
    }
    if (s === 'keys_held') {
      return 'Modifier or trigger keys were still held down when copying the item. Tap and release the hotkey cleanly while hovering over the item.';
    }
    if (s === 'stale') {
      return 'Item copy request expired while queued — hover over the item and press the hotkey again.';
    }
    if (s === 'clipboard_recovery_pending') {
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
  api.onOpenAsk(({ itemText, copyStatus, screenshotBase64, captureError, zone, gamePaused, inSafeZone, pauseReason }) => {
    if (zone) loadZoneGuide(zone);
    const safeItemText = typeof itemText === 'string' ? itemText : '';
    startNewAskDraft();
    state.askAttachments.itemText = safeItemText;
    state.askAttachments.screenshots = screenshotBase64 ? [screenshotBase64] : [];
    state.askAttachments.screenshotBase64 = screenshotBase64 || null;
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
    updateNotPausedWarningBanner({ gamePaused, inSafeZone, pauseReason });
  });
  api.onOpenPriceCheck(({ itemText, copyStatus, fromHotkey, ocrRitualText, zone, gamePaused, inSafeZone, pauseReason }) => {
    if (zone) loadZoneGuide(zone);
    const safeItemText = typeof itemText === 'string' ? itemText : '';
    const fbWrap = $('price-ritual-fallback-wrap');
    if (safeItemText) {
      if (fbWrap) fbWrap.open = false;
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
    updateNotPausedWarningBanner({ gamePaused, inSafeZone, pauseReason });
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
    state.askCoachChips.push(chip);
    renderAskCoachChips();
    flashButtonFeedback($('ask-coach-attach-clip-btn'), '✓ Item Attached!', { restoreLabel: '📎 Attach Copied Item' });
    showToast('Item Attached to Build Coach!', chip.label || 'Copied Item');
    touchAskCoachIdleTimer();
  });
  $('ask-coach-update-pob-btn')?.addEventListener('click', () => { window.POE2_BUILD_COACH_BRIDGE?.triggerUpdatePob?.(); touchAskCoachIdleTimer(); });
  $('ask-coach-open-lab-btn')?.addEventListener('click', () => switchTab('build'));
  $('ask-coach-dream-btn')?.addEventListener('click', () => { window.POE2_BUILD_COACH_BRIDGE?.runDream?.(); touchAskCoachIdleTimer(); });
  $('ask-coach-clear-btn')?.addEventListener('click', async () => {
    const coachCleared = await window.POE2_BUILD_COACH_BRIDGE?.clearActiveChat?.({ silent: true });
    if (coachCleared === false) {
      showToast('Could Not Clear Chat', 'Build Coach is busy or saving failed — your chat history was preserved.');
      return;
    }
    const store = loadAskChatStore();
    store.archived = [...store.active.reverse(), ...store.archived].slice(0, 120);
    store.active = [];
    try { localStorage.setItem(ASK_CHAT_STORAGE_KEY, JSON.stringify(store)); } catch { /* ignore */ }
    renderAskChatThread();
    showToast('Chat Cleared', 'Earlier messages were saved in your archive.');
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
    state.ritualLastFullInput = '';
    state.ritualLastBaseQuery = '';
  });
  $('price-ritual-name-input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lookupRitualItemByName(e.target.value || ''); } });
  $('price-ritual-ocr-btn')?.addEventListener('click', async () => {
    if (!api.scanRitualOcr) { showToast('Type Item Name', 'Enter the Ritual Reward name to check live prices!'); return; }
    const btn = $('price-ritual-ocr-btn');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Snipping...'; }
    try {
      const res = await api.scanRitualOcr();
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
  renderAskChatThread();
  api.onOpenDrawer(({ tab, gamePaused, inSafeZone, pauseReason }) => {
    openModal(tab || 'kb');
    if (typeof gamePaused === 'boolean' || pauseReason) updateNotPausedWarningBanner({ gamePaused, inSafeZone, pauseReason });
  });
  api.onForceCloseModal?.(() => {
    closeFeedbackReviewModal();
    if (state.modalOpen) closeModal();
    if (state.hudEditMode) setHudEditMode(false);
    if (state.tutorialOpen && typeof closeTutorial === 'function') closeTutorial();
    $('not-paused-warning-banner')?.classList.add('hidden');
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
  api.onZoneChanged(({ zone }) => {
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
    state.clientConfig = nextCfg;
    syncPriceCheckHotkeyUi(nextCfg);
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
    await mergeVerisiumProgressAtomic(incoming, evScopeKey);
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
      showToast('★ +2 Passive Skill Points Used', `Check off which quest book you used in PoE2 Guide → Permanent Buffs${ev.zone ? ` (used in ${ev.zone})` : ''}.`);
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
      showToast('★ Permanent Buff Auto-Checked!', `${ev.label || 'Permanent Buff'} recorded from PoE 2 log (${ev.zone || 'Campaign'}).`);
      return;
    }
    if (ev.kind === 'quest-complete' && ev.completedZone) {
      const allZ = state.allCampaignZones || [];
      const doneZ = findCampaignZoneByName(ev.completedZone, allZ);
      if (!doneZ || typeof doneZ.stepOrder !== 'number') return;
      const isOptional = ev.optional === true || OPTIONAL_BRANCH_ZONE_KEYS.has(doneZ.name.toLowerCase());
      const questPatch = window.POE2_GUIDE?.applyPrerequisiteQuestCompletions?.(
        allZ, cur, doneZ.name, isOptional ? [] : (ev.completedPrerequisites || []),
      );
      if (!questPatch) return;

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
        if (cur.manualStepOrder && cur.manualStepOrder >= doneZ.stepOrder && cur.manualStepOrder <= targetZ.stepOrder) {
          questPatch.manualStepOrder = null;
        }
      }
      // Even when the player has already advanced, retain the newly verified completion evidence.
      await patchCharProgressAtomic(evCharKey, questPatch);
      if (evCharKey === getActiveCharKey()) {
        renderZoneGuideWidget();
        if (state.activeTab === 'guide' && state.guideSubTab === 'zones') renderPoE2GuideView();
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

let lastPublicUpdateCheckAt = 0;
async function checkForPublicUpdates(manual = false) {
  if (!manual && state.clientConfig?.autoCheckUpdatesAndGuides === false) return;
  const now = Date.now();
  if (!manual && now - lastPublicUpdateCheckAt < 60000) return;
  lastPublicUpdateCheckAt = now;
  if (!(await readAppVersion())) {
    if (manual) showToast('Update Check Unavailable', 'The app could not read its own version, so it cannot tell whether an update is newer. The latest version is listed on the GitHub Releases page.');
    return;
  }
  try {
    const res = await fetch('https://api.github.com/repos/mistapitts/poe2-companion-public/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) {
      if (manual) showToast('Update Check Unavailable', `GitHub returned HTTP ${res.status}. Try again in a minute.`);
      return;
    }
    const rel = await res.json();
    const latestVersion = String(rel?.tag_name || '').replace(/^v/i, '').trim();
    if (!latestVersion) {
      if (manual) showToast('Update Check Unavailable', 'GitHub did not say which version is the latest. Try again later.');
      return;
    }
    if (compareSemverPublic(latestVersion, state.appVersion) <= 0) {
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
    if (manual) showToast('Update Check Offline', 'Could not reach GitHub Releases right now.');
  }
}

  $('update-whats-new-btn')?.addEventListener('click', () => {
    $('update-changelog-box')?.classList.toggle('hidden');
  });
  $('update-dismiss-btn')?.addEventListener('click', () => {
    $('update-banner')?.classList.add('hidden');
  });
  $('update-install-btn')?.addEventListener('click', () => {
    const url = state.latestRelease?.releaseUrl || 'https://github.com/mistapitts/poe2-companion-public/releases/latest';
    api.openExternal?.(url);
  });
  $('check-updates-now-btn').addEventListener('click', () => checkForPublicUpdates(true));
  checkForPublicUpdates(false);
  // Defensive failsafe: never allow an invisible transparent overlay to trap desktop clicks
  document.addEventListener('mousedown', (e) => {
    const modalHidden = $('modal-shell')?.classList.contains('hidden');
    const tutorialHidden = $('tutorial-shell')?.classList.contains('hidden');
    if (modalHidden && tutorialHidden && !state.hudEditMode && !legalModalVisible('legal-welcome-modal') && !legalModalVisible('legal-document-modal') && !e.target?.closest?.('.hud-widget')) {
      state.modalOpen = false;
      state.tutorialOpen = false;
      api.setInteractive(false);
    }
  });

  api.onHotkeyErrors?.((list) => {
    if (Array.isArray(list)) {
      state.hotkeyConflictToast?.remove();
      state.hotkeyConflictToast = list.length ? showToast('⚠ Hotkey Already In Use', list.join(' ')) : null;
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
