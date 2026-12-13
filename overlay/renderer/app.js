const api = window.poe2Overlay;

const state = {
  apiBase: 'http://127.0.0.1:4829',
  clientConfig: null,
  hubSettings: null,
  providers: [],
  fetchedModels: [],
  agentInstructions: null,
  allCampaignZones: [],
  extraBosses: [],
  guideSubTab: 'zones',
  eventSource: null,
  currentZone: null,
  currentZoneGuide: null,
  currentZoneKbEntries: [],
  showConnectedZones: false,
  autoCharacter: null,
  modalOpen: false,
  tutorialOpen: false,
  tutorialSlideIdx: 0,
  hudEditMode: false,
  activeTab: 'ask',
  askAttachments: {
    itemText: '',
    screenshotBase64: null,
    audioBase64: null,
    audioMimeType: 'audio/webm',
    audioDurationSec: 0,
  },
  lastAskQA: null,
  parsedItem: null,
  waystoneDanger: null,
  lastTradeUrl: null,
  mediaRecorder: null,
  audioChunks: [],
  recordStartedAt: 0,
  answerHideTimer: null,
  whisperHideTimer: null,
  activeWhisper: null,
  regexInc: [],
  regexExc: [],
  zoneHudManualMinimized: false,
  zoneHudAutoMinimized: false,
  zoneHudPanelOverride: false,
  ninjaCategories: [],
  ninjaActiveCategory: 'Currency',
  ninjaData: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderCleanMarkdown(md) {
  return escapeHtml(md || '')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

async function localFetch(endpoint, opts = {}) {
  const res = await fetch(`${state.apiBase}${endpoint}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function showToast(title, detail = '') {
  const stack = $('toast-stack');
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<div class="toast-title">${escapeHtml(title)}</div>${detail ? `<div class="muted">${escapeHtml(detail)}</div>` : ''}`;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 5500);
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
    if (segs.length) parts.push(segs.join(' · '));
  }
  if (state.clientConfig?.buildCard) parts.push(state.clientConfig.buildCard);
  return parts.join(' | ');
}

function renderAutoCharacterStrip() {
  const text = getEffectiveBuildContext();
  const askEl = $('ask-char-banner');
  const setEl = $('settings-auto-char');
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
        if (vLabel) vLabel.textContent = `${actText} · GUIDE`;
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

  document.querySelectorAll('.hud-interactive').forEach((el) => {
    el.addEventListener('mouseenter', () => { if (!state.modalOpen && !state.hudEditMode) api.setHoverPassthrough(true); });
    el.addEventListener('mouseleave', () => { if (!state.modalOpen && !state.hudEditMode) api.setHoverPassthrough(false); });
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
    if (!state.currentZoneGuide) loadZoneGuide('Clearfell');
    $('widget-answerCard').classList.remove('hidden');
    if (!$('answer-body').textContent.trim()) {
      $('answer-badge').textContent = 'AI Answer Preview';
      $('answer-body').textContent = 'AI answers appear here in a click-through corner card while you play.';
    }
    $('widget-whisperBar').classList.remove('hidden');
    if (!state.activeWhisper) {
      renderWhisperBar({ sender: 'ExileBuyer', isTrade: true, item: 'Expert Dualstring Bow', price: '15 exalted', stashTab: 'Sell 1' });
    }
  } else {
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
  const ch = state.autoCharacter || state.clientConfig?.autoCharacter;
  return (ch?.name || 'default').trim().toLowerCase() || 'default';
}

function getActiveCharProgress() {
  const key = getActiveCharKey();
  const map = state.clientConfig?.characterProgress || {};
  return map[key] || { visitedZones: [], manualStepOrder: null, checkedRewards: [] };
}

async function saveActiveCharProgress(patch) {
  const key = getActiveCharKey();
  const cur = getActiveCharProgress();
  const nextEntry = { ...cur, ...patch };
  state.clientConfig = await api.saveClientConfig({
    characterProgress: { [key]: nextEntry },
  });
  return nextEntry;
}

const QUEST_DWELL_MS = 30_000;

async function recordVisitedZone(zoneName) {
  if (!zoneName) return;
  if (state.questAdvanceTimer) {
    clearTimeout(state.questAdvanceTimer);
    state.questAdvanceTimer = null;
  }
  const cur = getActiveCharProgress();
  const exists = (cur.visitedZones || []).some((z) => z.toLowerCase() === zoneName.toLowerCase());
  const nextVisited = exists ? cur.visitedZones : [...(cur.visitedZones || []), zoneName];
  const zoneObj = (state.allCampaignZones || []).find((z) => z.name.toLowerCase() === zoneName.toLowerCase());

  let currentQuestOrder = typeof cur.questProgressOrder === 'number' ? cur.questProgressOrder : 0;
  if (currentQuestOrder === 0 && (cur.visitedZones || []).length > 0) {
    for (const vName of cur.visitedZones) {
      const z = (state.allCampaignZones || []).find((c) => c.name.toLowerCase() === vName.toLowerCase());
      if (z && typeof z.stepOrder === 'number' && !z.isTown && z.stepOrder > currentQuestOrder) {
        currentQuestOrder = z.stepOrder;
      }
    }
  }

  const patch = { visitedZones: nextVisited };
  const isNewForwardZone =
    zoneObj && typeof zoneObj.stepOrder === 'number' && !zoneObj.isTown && zoneObj.stepOrder > currentQuestOrder;

  if (isNewForwardZone && currentQuestOrder === 0) {
    patch.questProgressOrder = zoneObj.stepOrder;
  } else if (currentQuestOrder > 0 && typeof cur.questProgressOrder !== 'number') {
    patch.questProgressOrder = currentQuestOrder;
  }

  if (!exists || patch.questProgressOrder !== undefined) {
    await saveActiveCharProgress(patch);
  }

  if (isNewForwardZone && currentQuestOrder > 0) {
    const targetZoneName = zoneObj.name;
    const targetOrder = zoneObj.stepOrder;
    state.questAdvanceTimer = setTimeout(async () => {
      state.questAdvanceTimer = null;
      if (String(state.currentZone || '').toLowerCase() !== targetZoneName.toLowerCase()) return;
      const latest = getActiveCharProgress();
      const nextPatch = { questProgressOrder: Math.max(Number(latest.questProgressOrder || 0), targetOrder) };
      if (latest.manualStepOrder && targetOrder >= latest.manualStepOrder) {
        nextPatch.manualStepOrder = null;
      }
      await saveActiveCharProgress(nextPatch);
      renderZoneGuideWidget();
    }, QUEST_DWELL_MS);
  }
}

async function nudgeQuestStep(delta) {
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
  await saveActiveCharProgress({ manualStepOrder: steps[nextIdx] });
  renderZoneGuideWidget();
  const targetZ = state.allCampaignZones.find((z) => z.stepOrder === steps[nextIdx] && !z.isTown);
  if (targetZ) showToast('Quest Step Updated', `Active Quest: Act ${targetZ.act} · ${targetZ.name}`);
}

function renderPoE2GuideView() {
  if (!window.POE2_GUIDE) return;
  window.POE2_GUIDE.renderPoE2GuideTab({
    containerEl: $('guide-accordion'),
    allZones: state.allCampaignZones,
    extraBosses: state.extraBosses,
    subTab: state.guideSubTab,
    searchQuery: $('guide-search-input')?.value || '',
    charProgress: getActiveCharProgress(),
    onToggleReward: async (rewardId, checked) => {
      const cur = getActiveCharProgress();
      const set = new Set(cur.checkedRewards || []);
      if (checked) set.add(rewardId);
      else set.delete(rewardId);
      await saveActiveCharProgress({ checkedRewards: Array.from(set) });
      renderPoE2GuideView();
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
  const g = state.currentZoneGuide;

  if (opts.enabled === false || (!g && !state.currentZoneKbEntries.length && !state.currentZone)) {
    if (!state.hudEditMode) widget.classList.add('hidden');
    return;
  }

  widget.classList.remove('hidden');
  widget.classList.toggle('chase-boss', Boolean(g?.isEndgameBossMap));
  const isHideoutZone = !g && /\bhideout\b/i.test(state.currentZone || '');
  const charLvl = Number(state.autoCharacter?.level || 0);
  const isLikelyEndgameFallback = !g && !isHideoutZone && charLvl >= 65;
  const actLabel = g ? (typeof g.act === 'number' ? `Act ${g.act}` : String(g.act)) : (isHideoutZone ? 'Hideout' : isLikelyEndgameFallback ? 'Endgame Map' : 'Zone');
  $('zone-widget-act').textContent = g?.isEndgameBossMap ? '🔥 CHASE BOSS' : actLabel;
  $('zone-widget-name').textContent = g?.name || state.currentZone || 'Unknown Zone';

  const smart = window.POE2_GUIDE
    ? window.POE2_GUIDE.resolveSmartZoneView({
        guide: g,
        allZones: state.allCampaignZones,
        charProgress: getActiveCharProgress(),
      })
    : { stageOverride: null, activeCampaignStep: null, isRevisitingEarlier: false, routeToQuest: null, infoPendingBanner: null };

  const parts = [];
  if (!g && state.currentZone) {
    if (isHideoutZone) {
      parts.push(`<div class="zone-section"><div class="zone-section-label">Hideout · Prep &amp; Waystones</div><div class="muted">Hover any Waystone and press <strong>Ctrl+D</strong> to check danger mods against your saved Regex before running it.</div></div>`);
    } else if (isLikelyEndgameFallback) {
      parts.push(`<div class="zone-section"><div class="zone-section-label">Atlas Waystone Map</div><div>Complete the Map objective (defeat the Map Boss or marked encounters) to finish this Atlas node.</div><div class="muted" style="margin-top:3px;">Special Chase Boss / Citadel maps highlight automatically in gold · Press <strong>Ctrl+D</strong> for Price Check or AI help anytime.</div></div>`);
    } else {
      parts.push(`<div class="zone-section"><div class="zone-section-label">Zone Info</div><div class="muted">No specific campaign checklist for this zone · Press <strong>Ctrl+D</strong> for Price Check or AI help anytime.</div></div>`);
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
    parts.push(`<div class="verisium-banner">${escapeHtml(g.verisiumNote)}</div>`);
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
    const bt = g.bossTips;
    parts.push(`<div class="boss-tip-box"><div class="zone-section-label" style="color:#ffb4b4;">☠ Boss Tips · ${escapeHtml(bt.boss || 'Area Boss')}</div><div><strong>Watch &amp; Dodge:</strong> ${escapeHtml(bt.watchOut || '')}</div>${bt.special ? `<div class="muted" style="margin-top:2px;"><strong>Special:</strong> ${escapeHtml(bt.special)}</div>` : ''}</div>`);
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

  if (state.currentZoneKbEntries.length) {
    const notes = state.currentZoneKbEntries.slice(0, 2).map((e) => `<div class="reward-item"><strong>KB · ${escapeHtml(e.heading)}</strong></div>`).join('');
    parts.push(`<div class="zone-section"><div class="zone-section-label">Personal Notes</div>${notes}</div>`);
  }

  $('zone-widget-body').innerHTML = parts.join('');
}

async function loadZoneGuide(zoneName, { recordVisit = true } = {}) {
  if (!zoneName) return;
  state.currentZone = zoneName;
  if (recordVisit) await recordVisitedZone(zoneName);
  try {
    const data = await localFetch(`/api/kb/zone?name=${encodeURIComponent(zoneName)}`);
    state.currentZoneGuide = data.campaignGuide || null;
    state.currentZoneKbEntries = data.entries || [];
    const inTownOrHideout = Boolean(state.currentZoneGuide?.isTown) || /\bhideout\b/i.test(zoneName);
    if (state.clientConfig?.zoneGuideOptions?.autoMinimizeInTown) {
      state.zoneHudAutoMinimized = inTownOrHideout;
      state.zoneHudPanelOverride = false;
    } else if (state.zoneHudAutoMinimized) {
      state.zoneHudAutoMinimized = false;
    }
    applyHudLayout();
    if (data.campaignGuide?.act !== undefined) {
      const actStr = typeof data.campaignGuide.act === 'number' ? `Act ${data.campaignGuide.act}` : String(data.campaignGuide.act);
      const rank = (a) => {
        if (/Endgame/i.test(a)) return 99;
        const m = String(a).match(/Act\s*(\d+)/i);
        return m ? Number(m[1]) : 0;
      };
      const cur = state.autoCharacter || {};
      if (rank(actStr) >= rank(cur.furthestAct || '')) {
        state.autoCharacter = { ...cur, furthestAct: actStr };
        api.saveClientConfig({ autoCharacter: state.autoCharacter });
        renderAutoCharacterStrip();
      }
    }
    renderZoneGuideWidget();
  } catch { /* ignore */ }
}

async function populatePreviewZonesDropdown() {
  const sel = $('hud-preview-zone-select');
  try {
    const data = await localFetch('/api/campaign/zones');
    state.allCampaignZones = data.zones || [];
    state.extraBosses = data.extraBosses || [];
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
      const res = await api.sendChatCommand(cmd);
      showToast(res.ok ? `Sent: ${rep.label}` : 'Copied to Clipboard', res.ok ? cmd : 'Paste in PoE2 chat (Ctrl+V)');
    };
    actionsEl.appendChild(btn);
  });
}

function showWhisperBar(whisper) {
  const opts = state.clientConfig?.whisperOptions || {};
  if (opts.enabled === false) return;
  if (opts.tradeOnly && !whisper.isTrade) return;
  state.activeWhisper = whisper;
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
function showAnswerCard({ badge, meta, body, sources = [], tldr = '' }) {
  const card = $('widget-answerCard');
  $('answer-badge').textContent = badge || 'AI Answer';
  $('answer-meta').textContent = meta || '';
  $('answer-body').innerHTML = renderCleanMarkdown(body);

  const srcWrap = $('answer-sources');
  srcWrap.innerHTML = '';
  if (sources && sources.length) {
    srcWrap.classList.remove('hidden');
    for (const s of sources) {
      const a = document.createElement('a');
      a.textContent = s.title || s.uri;
      a.href = '#';
      a.onclick = (e) => { e.preventDefault(); api.openExternal(s.uri); };
      srcWrap.appendChild(a);
    }
  } else {
    srcWrap.classList.add('hidden');
  }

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
  switchTab(tab);
}

function closeModal(keepInteractive = false) {
  buildAdvisor?.onHidden?.();
  state.modalOpen = false;
  $('modal-shell').classList.add('hidden');
  stopRecordingIfActive();
  if (!keepInteractive && !state.hudEditMode && !state.tutorialOpen) api.setInteractive(false);
}

let buildAdvisor = null;

function switchTab(tab) {
  if (tab !== 'build') buildAdvisor?.onHidden?.();
  state.activeTab = tab;
  if (state.modalOpen && aiReadyPopupTarget?.tab === tab && !aiReadyPopupTarget?.subTab) {
    hideAiResponsePopup();
  }
  document.querySelectorAll('.tab-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tab));
  document.querySelectorAll('.tab-view').forEach((sec) => sec.classList.toggle('hidden', sec.id !== `tab-${tab}`));
  if (tab === 'ask') setTimeout(() => $('ask-input')?.focus(), 30);
  if (tab === 'build') buildAdvisor?.onTabOpened();
  if (tab === 'kb') loadKbList();
  if (tab === 'regex') renderRegexCreator();
  if (tab === 'guide') renderPoE2GuideView();
  if (tab === 'ninja') loadNinjaHub();
  if (tab === 'aiSetup') populateAiSetupTab();
  if (tab === 'settings') populateSettingsForm();
}

// ==========================================
// CURRENCY RATES
// ==========================================
function formatCurrencyRateDisplay(r, divineRate) {
  const ex = Number(r?.exaltedValue || 0);
  if (!ex || ex <= 0) return `${r?.exaltedValue ?? '?'} ex`;
  const exStr = `${ex >= 10 ? Number(ex.toFixed(1)) : Number(ex.toFixed(2))} ex`;
  const effectiveDivRate = Number(divineRate || 0);
  let divVal = Number(r?.divineValue || 0);
  if (!divVal && effectiveDivRate > 0 && ex >= effectiveDivRate) {
    const rawDiv = ex / effectiveDivRate;
    divVal = rawDiv >= 10 ? Number(rawDiv.toFixed(1)) : Number(rawDiv.toFixed(2));
  }
  if (divVal >= 1) {
    return `<span style="color:#f5d08a;font-weight:700;">${divVal} div</span> <span class="muted">(${exStr})</span>`;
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

async function loadNinjaHub(forceRefresh = false) {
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
    for (const cat of state.ninjaCategories) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ninja-cat-btn ${cat.id === state.ninjaActiveCategory ? 'active' : ''}`;
      btn.textContent = `${cat.icon || ''} ${cat.label}`.trim();
      btn.onclick = () => {
        state.ninjaActiveCategory = cat.id;
        loadNinjaHub(false);
      };
      pillsEl.appendChild(btn);
    }
  }

  const listEl = $('ninja-list');
  const metaEl = $('ninja-meta');
  if (!listEl || !metaEl) return;
  listEl.innerHTML = '<div class="muted small">Loading live poe.ninja PoE 2 prices...</div>';

  try {
    const league = $('ninja-league-select')?.value || state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
    const data = await localFetch(
      `/api/ninja/overview?league=${encodeURIComponent(league)}&type=${encodeURIComponent(state.ninjaActiveCategory)}${forceRefresh ? '&refresh=1' : ''}`
    );
    state.ninjaData = data;
    const divNote = data.divineExaltedRate ? ` · 1 Divine = ${data.divineExaltedRate} ex` : '';
    metaEl.textContent = `${data.league} · ${data.categoryLabel || data.category} (${data.totalItems || (data.rates || []).length} items)${divNote}${data.cached ? ' · updated recently' : ' · live'}`;
    renderNinjaList();
  } catch (err) {
    listEl.innerHTML = `<div class="muted small">Could not load poe.ninja prices: ${escapeHtml(err.message)}</div>`;
  }
}

function renderNinjaList() {
  const listEl = $('ninja-list');
  if (!listEl) return;
  const data = state.ninjaData;
  if (!data || !Array.isArray(data.rates) || !data.rates.length) {
    listEl.innerHTML = `<div class="muted small">${escapeHtml(data?.error || 'No items returned for this category yet.')}</div>`;
    return;
  }
  const q = ($('ninja-search-input')?.value || '').trim().toLowerCase();
  const filtered = q ? data.rates.filter((r) => String(r.name || '').toLowerCase().includes(q)) : data.rates;
  if (!filtered.length) {
    listEl.innerHTML = `<div class="muted small">No items in ${escapeHtml(data.categoryLabel || data.category)} matched "${escapeHtml(q)}".</div>`;
    return;
  }
  const divRate = data.divineExaltedRate || 0;
  listEl.innerHTML = '';
  for (const r of filtered.slice(0, 120)) {
    const row = document.createElement('div');
    row.className = 'ninja-row';
    const iconHtml = r.icon ? `<img class="ninja-icon" src="${escapeHtml(r.icon)}" alt="" loading="lazy" />` : '';
    row.innerHTML = `
      <div class="ninja-row-left">
        ${iconHtml}
        <span class="ninja-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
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
// ASK AI + VOICE RECORDING + SAVE TO KB
// ==========================================
function renderAskChips() {
  const chips = $('ask-chips');
  chips.innerHTML = '';
  if (state.askAttachments.itemText) {
    const firstLine = state.askAttachments.itemText.split(/\r?\n/).find((l) => l && !l.startsWith('Item Class:') && !l.startsWith('Rarity:')) || 'Hovered Item';
    const c = document.createElement('span');
    c.className = 'chip';
    c.innerHTML = `⚔ Item: ${escapeHtml(firstLine.slice(0, 32))} <button type="button">×</button>`;
    c.querySelector('button').onclick = () => { state.askAttachments.itemText = ''; renderAskChips(); };
    chips.appendChild(c);
  }
  if (state.askAttachments.screenshotBase64) {
    const c = document.createElement('span');
    c.className = 'chip';
    c.innerHTML = '📷 Screenshot attached <button type="button">×</button>';
    c.querySelector('button').onclick = () => { state.askAttachments.screenshotBase64 = null; renderAskChips(); };
    chips.appendChild(c);
    $('screenshot-preview-img').src = state.askAttachments.screenshotBase64;
    $('screenshot-preview-wrap').classList.remove('hidden');
  } else {
    $('screenshot-preview-wrap').classList.add('hidden');
  }
  if (state.askAttachments.audioBase64) {
    const c = document.createElement('span');
    c.className = 'chip';
    c.innerHTML = `🎤 Voice clip (${state.askAttachments.audioDurationSec}s) <button type="button">×</button>`;
    c.querySelector('button').onclick = () => { state.askAttachments.audioBase64 = null; state.askAttachments.audioDurationSec = 0; renderAskChips(); };
    chips.appendChild(c);
  }
}

async function toggleRecording() {
  const btn = $('mic-btn');
  if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
    state.mediaRecorder.stop();
    btn.classList.remove('recording');
    btn.textContent = '🎤 Record';
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.audioChunks = [];
    state.recordStartedAt = Date.now();
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    const recorder = new MediaRecorder(stream, { mimeType });
    state.mediaRecorder = recorder;
    recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) state.audioChunks.push(ev.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(state.audioChunks, { type: mimeType });
      const reader = new FileReader();
      reader.onloadend = () => {
        state.askAttachments.audioBase64 = reader.result;
        state.askAttachments.audioMimeType = mimeType.split(';')[0];
        state.askAttachments.audioDurationSec = Math.max(1, Math.round((Date.now() - state.recordStartedAt) / 1000));
        renderAskChips();
        $('ask-status').textContent = 'Voice clip ready — press Enter or click Send.';
        $('ask-status').classList.remove('hidden');
      };
      reader.readAsDataURL(blob);
    };
    recorder.start();
    btn.classList.add('recording');
    btn.textContent = '⏹ Stop';
    $('ask-status').textContent = 'Recording voice... click Stop when finished.';
    $('ask-status').classList.remove('hidden');
  } catch (err) {
    $('ask-status').textContent = `Mic error: ${err.message}`;
    $('ask-status').classList.remove('hidden');
  }
}

function stopRecordingIfActive() {
  if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
    state.mediaRecorder.stop();
    $('mic-btn').classList.remove('recording');
    $('mic-btn').textContent = '🎤 Record';
  }
}

const ASK_CHAT_STORAGE_KEY = 'poe2_public_ask_chat_v1';
const ASK_ARCHIVE_MAX_ACTIVE = 20;
const ASK_ARCHIVE_AGE_MS = 24 * 60 * 60 * 1000;
const ASK_COACH_IDLE_MS = 5 * 60 * 1000;

state.askCoachMode = false;
state.askCoachIdleTimer = null;
state.askCoachChips = [];

function loadAskChatStore() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ASK_CHAT_STORAGE_KEY) || '{}');
    const active = Array.isArray(parsed.active) ? parsed.active : [];
    const archived = Array.isArray(parsed.archived) ? parsed.archived : [];
    const now = Date.now();
    const keep = [];
    for (const m of active) {
      const ts = m.ts ? new Date(m.ts).getTime() : now;
      if (now - ts > ASK_ARCHIVE_AGE_MS) archived.unshift(m);
      else keep.push(m);
    }
    while (keep.length > ASK_ARCHIVE_MAX_ACTIVE) {
      const old = keep.shift();
      if (old) archived.unshift(old);
    }
    const store = { active: keep, archived: archived.slice(0, 120) };
    localStorage.setItem(ASK_CHAT_STORAGE_KEY, JSON.stringify(store));
    return store;
  } catch {
    return { active: [], archived: [] };
  }
}

function appendAskChatMessage(msg) {
  const store = loadAskChatStore();
  store.active.push({ ...msg, ts: msg.ts || new Date().toISOString() });
  while (store.active.length > ASK_ARCHIVE_MAX_ACTIVE) {
    const old = store.active.shift();
    if (old) store.archived.unshift(old);
  }
  store.archived = store.archived.slice(0, 120);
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
      blocks.push(`<div class="coach-msg assistant"><div class="coach-msg-meta"><strong>${escapeHtml(m.badge || 'PoE 2 AI')}</strong><span class="muted">${escapeHtml(m.meta || '')}</span></div><div>${renderCleanMarkdown(m.text || '')}</div></div>`);
    }
  }
  el.innerHTML = blocks.join('');
  el.querySelector('#ask-archive-jump-btn')?.addEventListener('click', () => switchTab('kb'));
  el.scrollTop = el.scrollHeight;
}

function isCharacterBuildQuestion(q = '') {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return false;
  if (/^(where is|where do i find|how do i unlock|how to reroll|what does .* do\??|who drops|verisium|trial of sekhemas|trial of chaos|campaign quest)/i.test(s) && !/\b(my |i keep|should i|upgrade|for my)\b/i.test(s)) {
    return false;
  }
  const directBuildSignal = /\b(why do i keep dying|keep dying|dying so (much|fast|often)|am i dying|getting one[- ]?shot|1[- ]?shot|my build|my dps|my damage|my character|my gear|my weapon|my ring|my amulet|my boots|my chest|my gloves|my helmet|my resists|my resistance|my passive|my tree|my skill|my supports?|upgrade next|what should i upgrade|what should i buy|bosses take too long|survive bosses|fix my|improve my|for my build|cap my resists|more dps|more ehp|respec)\b/i.test(s);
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

async function lookupRitualItemByName(rawInput = '') {
  const box = $('price-ritual-result');
  if (!box) return;
  const cleaned = String(rawInput || '')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= 3 && !/^(tribute|favour|favor|defer|deferred|ritual|cost|click|right click|\d[\d,]*\s*tribute)/i.test(l));
  const bestQuery = cleaned[0] || String(rawInput || '').trim();
  if (!bestQuery) {
    box.innerHTML = '<span>No item name detected. Type a Ritual item name above or click <strong>🔮 Snip Ritual Item (OCR)</strong>!</span>';
    box.classList.remove('hidden');
    return;
  }
  if ($('price-ritual-name-input')) $('price-ritual-name-input').value = bestQuery;
  $('price-content')?.classList.add('hidden');
  box.innerHTML = `<span>🔮 Looking up live prices for <strong>${escapeHtml(bestQuery)}</strong>...</span>`;
  box.classList.remove('hidden');

  const league = $('price-league-select')?.value || state.localConfig?.poe2League || 'Conquerors of Wraeclast';
  const cats = ['Ritual', 'Currency', 'Fragments', 'Runes', 'SoulCores', 'Delirium', 'Essences', 'LineageSupportGems', 'Idols'];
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
  try {
    const candidateLines = [bestQuery, ...cleaned.slice(1, 3)].map((s) => s.toLowerCase()).filter((c) => c.length >= 3);
    const results = await Promise.all(
      cats.map((cat) => localFetch(`/api/ninja/overview?league=${encodeURIComponent(league)}&type=${encodeURIComponent(cat)}`).catch(() => null))
    );
    for (const r of results) {
      if (!r) continue;
      if (Number(r.divineExaltedRate) > 0) divRate = Number(r.divineExaltedRate);
      const list = Array.isArray(r.rates) ? r.rates : Array.isArray(r.items) ? r.items : [];
      for (const it of list) {
        let bestScore = null;
        for (let idx = 0; idx < candidateLines.length; idx += 1) {
          const sc = scoreMatch(it.name, candidateLines[idx], idx);
          if (sc !== null && (bestScore === null || sc < bestScore)) bestScore = sc;
        }
        if (bestScore !== null) {
          matches.push({ ...it, categoryLabel: r.categoryLabel || r.category || '', _score: bestScore });
        }
      }
    }
  } catch { /* non-fatal */ }

  const seen = new Set();
  const uniqueMatches = matches
    .filter((m) => { const k = String(m.name || '').toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a._score - b._score || Math.abs(String(a.name).length - bestQuery.length) - Math.abs(String(b.name).length - bestQuery.length))
    .slice(0, 5);

  if (uniqueMatches.length) {
    const rows = uniqueMatches.map((m) => {
      const ex = Number(m.exaltedValue || 0);
      const divVal = Number(m.divineValue) > 0
        ? Number(m.divineValue)
        : (divRate > 0 && ex >= divRate ? ex / divRate : 0);
      const divStr = divVal >= 1 ? ` (${divVal.toFixed(2)} div)` : '';
      return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,0.06);"><div><strong>${escapeHtml(m.name)}</strong> <span class="pill">${escapeHtml(m.categoryLabel || m.category || 'poe.ninja')}</span></div><strong class="gold-text">${ex >= 1 ? `${Math.round(ex * 10) / 10} ex` : `${ex.toFixed(2)} ex`}${escapeHtml(divStr)}</strong></div>`;
    }).join('');
    box.innerHTML = `<div style="width:100%;"><div class="small gold-text" style="margin-bottom:4px;"><strong>🔮 Ritual / Quick Price Check — ${escapeHtml(league)}</strong></div>${rows}</div>`;
  } else {
    box.innerHTML = `<div style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><span>No exact poe.ninja match for <strong>${escapeHtml(bestQuery)}</strong>:</span><button id="price-ritual-open-trade-btn" class="btn btn-secondary btn-sm">Open PoE 2 Trade ↗</button></div>`;
    box.querySelector('#price-ritual-open-trade-btn')?.addEventListener('click', () => {
      const url = `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}`;
      api.openTradeUrl ? api.openTradeUrl(url) : api.openExternal?.(url);
    });
  }
}

async function submitAsk() {
  const question = $('ask-input').value.trim();
  if (!question && !state.askAttachments.audioBase64 && !state.askAttachments.itemText && !state.askAttachments.screenshotBase64) {
    $('ask-status').textContent = 'Type a question, record voice, or attach an item/screenshot first.';
    $('ask-status').classList.remove('hidden');
    return;
  }

  const shouldUseCoach = !state.askAttachments.audioBase64 && !state.askAttachments.screenshotBase64 && (state.askCoachMode || isCharacterBuildQuestion(question));
  if (shouldUseCoach && window.POE2_BUILD_COACH_BRIDGE) {
    const enteringNow = !state.askCoachMode;
    enterAskCoachMode();
    if (enteringNow) {
      appendAskChatMessage({ role: 'transfer', text: 'This looks like a character-specific build question — tapping in your Build Coach! Confirm your character sheet freshness above for the sharpest answer.' });
    }
    appendAskChatMessage({ role: 'user', text: question || 'Analyze my build' });
    $('ask-input').value = '';
    $('ask-send-btn').disabled = true;
    $('ask-status').textContent = '⚔️ Build Coach is checking your PoB2 stats & build...';
    $('ask-status').classList.remove('hidden');
    touchAskCoachIdleTimer();
    try {
      const res = await window.POE2_BUILD_COACH_BRIDGE.askDirect({ message: question, extraChips: state.askCoachChips });
      appendAskChatMessage({ role: 'assistant', badge: '⚔️ Build Coach', meta: res.modelLabel || 'Build Coach', text: res.reply || '' });
      notifyAiResponseReady({
        badge: '⚔️ Build Coach Replied',
        meta: res.modelLabel || 'Build Coach',
        preview: res.reply || '',
        targetTab: 'ask',
      });
      state.askCoachChips = [];
      $('ask-status').classList.add('hidden');
      touchAskCoachIdleTimer();
    } catch (err) {
      $('ask-status').textContent = `Build Coach error: ${err.message}`;
    } finally {
      $('ask-send-btn').disabled = false;
    }
    return;
  }

  $('ask-send-btn').disabled = true;
  $('ask-status').textContent = 'Asking your configured AI model...';
  $('ask-status').classList.remove('hidden');

  try {
    const res = await localFetch('/api/ask', {
      method: 'POST',
      body: JSON.stringify({
        question,
        zone: state.currentZone,
        buildCard: getEffectiveBuildContext(),
        itemText: state.askAttachments.itemText,
        screenshotBase64: state.askAttachments.screenshotBase64,
        audioBase64: state.askAttachments.audioBase64,
        audioMimeType: state.askAttachments.audioMimeType,
      }),
    });

    if (res.needsSetup) {
      $('ask-status').textContent = 'No API key set up yet — opening AI Setup tab!';
      switchTab('aiSetup');
      return;
    }

    const badge = res.answeredFromKb
      ? 'Personal KB (Instant · $0)'
      : res.queuedToInbox
        ? `🤖 Local Agent Inbox (${res.questionId})`
        : `${res.provider.toUpperCase()} · ${res.model}`;
    state.lastAskQA = {
      title: (res.transcript || question || `${state.currentZone || 'PoE2'} Note`).slice(0, 72),
      body: res.answer,
      zone: state.currentZone || '',
    };

    $('ask-last-title').textContent = `${badge} — ${state.lastAskQA.title}`;
    $('ask-last-body').innerHTML = renderCleanMarkdown(res.answer);
    $('ask-last-answer-box').classList.remove('hidden');
    appendAskChatMessage({ role: 'user', text: res.transcript || question || 'PoE 2 Question' });
    appendAskChatMessage({ role: 'assistant', badge, meta: res.model || '', text: res.answer || '' });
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

    $('ask-input').value = '';
    state.askAttachments = { itemText: '', screenshotBase64: null, audioBase64: null, audioMimeType: 'audio/webm', audioDurationSec: 0 };
    renderAskChips();
    $('ask-status').classList.add('hidden');
  } catch (err) {
    $('ask-status').textContent = `Error: ${err.message}`;
  } finally {
    $('ask-send-btn').disabled = false;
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

async function fetchModelsForSelectedProvider({ silent = false } = {}) {
  const provider = $('ai-provider-select').value;
  const rawKey = $('ai-api-key-input').value.trim();
  const baseUrl = $('ai-ollama-url').value.trim();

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
    state.fetchedModels = res.models || [];
    renderModelDropdown();
    $('ai-models-status').textContent = `✓ Loaded ${state.fetchedModels.length} available models`;
  } catch (err) {
    state.fetchedModels = [];
    renderModelDropdown();
    if (!silent) $('ai-models-status').textContent = err.message;
  } finally {
    $('ai-fetch-models-btn').disabled = false;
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
  if ($('ai-default-effort')) $('ai-default-effort').value = state.hubSettings?.aiDefaultEffort || 'medium';
  if ($('ai-goal-triage-mode')) $('ai-goal-triage-mode').value = state.hubSettings?.goalTriageMode || 'math';
  if ($('build-goal-mode-select')) $('build-goal-mode-select').value = state.hubSettings?.goalTriageMode || 'math';
  const ov = state.hubSettings?.aiFeatureOverrides || {};
  for (const fk of ['askAi', 'goalTriage', 'upgradeShopper', 'buildCoach', 'memoryRollover']) {
    if ($(`ai-ov-${fk}-model`)) $(`ai-ov-${fk}-model`).value = ov[fk]?.model || '';
    if ($(`ai-ov-${fk}-effort`)) $(`ai-ov-${fk}-effort`).value = ov[fk]?.effort || '';
  }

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
    state.hubSettings = sRes.settings;
    state.agentInstructions = instRes;
    updateActiveProviderPill();

    syncAiModePanels(state.hubSettings.aiMode || 'agent-inbox');
    $('ai-check-kb-first').checked = state.hubSettings.checkLocalKbFirst !== false;

    $('agent-inbox-dir').value = state.hubSettings.agentInboxDir || instRes.inboxDir || '';
    $('agent-answers-dir').value = state.hubSettings.agentAnswersDir || '';
    const singleInbox = state.hubSettings.agentSingleInbox !== false;
    if ($('agent-single-inbox-chk')) $('agent-single-inbox-chk').checked = singleInbox;
    if ($('agent-feature-inboxes-wrap')) $('agent-feature-inboxes-wrap').classList.toggle('hidden', singleInbox);
    const featMap = state.hubSettings.agentFeatureInboxes || {};
    for (const fk of ['askAi', 'goalTriage', 'upgradeShopper', 'buildCoach']) {
      if ($(`agent-feat-${fk}`)) $(`agent-feat-${fk}`).value = featMap[fk] || '';
    }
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

async function saveAiSettings() {
  const provider = $('ai-provider-select').value;
  const rawKey = $('ai-api-key-input').value.trim();
  const model = $('ai-model-select').value;

  const aiFeatureOverrides = {};
  for (const fk of ['askAi', 'goalTriage', 'upgradeShopper', 'buildCoach', 'memoryRollover']) {
    aiFeatureOverrides[fk] = {
      model: $(`ai-ov-${fk}-model`) ? $(`ai-ov-${fk}-model`).value.trim() : '',
      effort: $(`ai-ov-${fk}-effort`) ? $(`ai-ov-${fk}-effort`).value : '',
    };
  }
  const goalTriageMode = $('ai-goal-triage-mode') ? $('ai-goal-triage-mode').value : 'math';
  if ($('build-goal-mode-select')) $('build-goal-mode-select').value = goalTriageMode;

  const res = await localFetch('/api/settings', {
    method: 'POST',
    body: JSON.stringify({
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
    }),
  });
  state.hubSettings = res.settings;
  syncAiModePanels('api');
  updateActiveProviderPill();
  const st = state.hubSettings.keyStatus?.[provider];
  $('ai-key-status').textContent = st?.hasKey ? `(Saved: ${st.masked})` : '(Not set)';
  $('ai-api-key-input').value = '';
  $('ai-setup-status').textContent = `✓ Saved! Active AI: ${provider} (${state.hubSettings.aiModel})`;
  $('ai-setup-status').classList.remove('hidden');
  showToast('AI Settings Saved', `${provider} · ${state.hubSettings.aiModel}`);
}

function connectLocalEventStream() {
  if (state.eventSource) {
    try { state.eventSource.close(); } catch { /* ignore */ }
  }
  const es = new EventSource(`${state.apiBase}/api/events`);
  state.eventSource = es;
  es.addEventListener('agent:answer', (ev) => {
    try {
      const rec = JSON.parse(ev.data);
      const badge = `🤖 ${rec.agentName || 'Local AI Agent'}`;
      state.lastAskQA = { title: rec.title, body: rec.answer, zone: rec.zone || '' };
      $('ask-last-title').textContent = `${badge} — ${rec.title}`;
      $('ask-last-body').innerHTML = renderCleanMarkdown(rec.answer);
      $('ask-last-answer-box').classList.remove('hidden');
      $('ask-save-kb-btn').disabled = Boolean(rec.saveToKb);
      $('ask-save-kb-btn').textContent = rec.saveToKb ? '✓ Auto-Saved to Knowledge Base' : '★ Save to Knowledge Base';

      appendAskChatMessage({ role: 'assistant', badge, meta: rec.zone || rec.questionId || '', text: rec.answer || '' });
      notifyAiResponseReady({
        badge: `${badge} Replied`,
        meta: rec.zone ? `Zone: ${rec.zone}` : `Answered ${rec.questionId}`,
        preview: rec.tldr || rec.answer || rec.title || '',
        targetTab: 'ask',
      });
      loadKbList();
    } catch { /* ignore */ }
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

async function loadPriceCheckItem(rawText) {
  openModal('price');
  $('price-results-wrap').classList.add('hidden');
  $('price-open-web-btn').classList.add('hidden');
  $('price-trade-browser-hint')?.classList.add('hidden');
  $('price-search-status').textContent = '';

  if (!rawText || !rawText.trim()) {
    $('price-empty').classList.remove('hidden');
    $('price-content').classList.add('hidden');
    return;
  }

  const activeFilter = getActiveDangerFilter();
  try {
    const league = $('price-league-select')?.value || state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
    const data = await localFetch('/api/item/parse', {
      method: 'POST',
      body: JSON.stringify({ itemText: rawText, avoidMods: activeFilter.rules || [], league }),
    });
    renderParsedItem(data.item, data.waystoneDanger, activeFilter.name, data.craftEval, data.ninjaMatch);
  } catch {
    $('price-empty').classList.remove('hidden');
    $('price-content').classList.add('hidden');
  }
}

async function ensureLeaguesDropdown() {
  const select = $('price-league-select');
  if (select.options.length > 0) return;
  try {
    const data = await localFetch('/api/trade/leagues');
    const defaultLeague = state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
    for (const l of data.leagues || []) {
      const opt = document.createElement('option');
      opt.value = l.id;
      opt.textContent = l.text;
      if (l.id === defaultLeague) opt.selected = true;
      select.appendChild(opt);
    }
  } catch {
    const opt = document.createElement('option');
    opt.value = 'Conquerors of Wraeclast';
    opt.textContent = 'Conquerors of Wraeclast';
    select.appendChild(opt);
  }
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
              { exaltedValue: ninjaMatch.stackTotalExalted, divineValue: ninjaMatch.stackTotalDivine },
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
    if (waystoneDanger.dangerous) {
      wsBanner.classList.add('danger');
      $('waystone-banner-title').textContent = `⚠ DANGER WAYSTONE (${filterName}) — ${waystoneDanger.matches.length} Brick Mod(s)`;
      $('waystone-banner-details').textContent = waystoneDanger.matches.map((m) => `• ${m.modText}`).join('   ');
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
  $('price-search-status').textContent = 'Searching PoE 2 Trade...';
  $('price-search-btn').disabled = true;

  const selectedMods = (state.parsedItem.mods || []).map((mod, idx) => {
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
      body: JSON.stringify({
        league: $('price-league-select').value || 'Conquerors of Wraeclast',
        item: state.parsedItem,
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

    state.lastTradeUrl = res.tradeUrl;
    $('price-open-web-btn').classList.remove('hidden');
    if ($('price-trade-browser-hint') && api.getTradeBrowsers) {
      api.getTradeBrowsers().then((info) => {
        const el = $('price-trade-browser-hint');
        if (el && info?.resolvedLabel) {
          el.textContent = `Browser: ${info.resolvedLabel} (Change in Settings)`;
          el.classList.remove('hidden');
        }
      }).catch(() => {});
    }
    $('price-results-wrap').classList.remove('hidden');
    $('price-search-status').textContent = `${res.total} total matches`;

    $('price-summary-bar').textContent = res.summary
      ? `Median: ${res.summary.median} ${res.summary.currency}  ·  Min: ${res.summary.min} ${res.summary.currency}  (Top ${res.summary.sampleSize} of ${res.total})`
      : `No priced listings found (${res.total} total). Try unchecking a mod or lowering min rolls.`;

    const listEl = $('price-listings');
    listEl.innerHTML = '';
    for (const l of res.listings || []) {
      const row = document.createElement('div');
      row.className = 'listing-row';
      row.innerHTML = `
        <span class="listing-price">${l.amount ?? '?'} ${escapeHtml(l.currency)}</span>
        <span class="muted">ilvl ${l.ilvl ?? '-'}</span>
        <span>${escapeHtml(l.seller)}</span>
        <span class="muted">${escapeHtml(l.age)}</span>
        <button class="btn btn-secondary btn-sm">Whisper</button>
      `;
      row.querySelector('button').onclick = async () => {
        if (l.whisper) {
          await api.copyClipboard(l.whisper);
          showToast('Whisper Copied', 'Paste into PoE2 chat (Ctrl+V)');
        }
      };
      listEl.appendChild(row);
    }
  } catch (err) {
    $('price-search-status').textContent = `Trade error: ${err.message}`;
  } finally {
    $('price-search-btn').disabled = false;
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
      await api.copyClipboard(fav.regex);
      showToast('Saved Regex Copied', fav.name);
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

async function populateSettingsForm() {
  const c = state.clientConfig || (await api.getClientConfig());
  renderAutoCharacterStrip();
  renderSettingsEditors(c);

  $('set-build-card').value = c.buildCard || '';
  $('set-client-log').value = c.clientLogPath || '';
  $('set-poe2-league').value = state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
  $('set-only-in-poe2').checked = c.onlyShowInPoe2 !== false;
  if ($('set-autostart-poe2')) $('set-autostart-poe2').checked = Boolean(c.autoStartWithPoe2);
  if ($('set-trade-autoclose')) $('set-trade-autoclose').checked = c.autoCloseTradePopup !== false;
  if ($('set-pob-lab-mode')) $('set-pob-lab-mode').value = c.pobLabAutoMode || 'town';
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
  $('set-auto-pause').checked = c.autoPauseOnOpen !== false;
  $('set-skip-pause-town').checked = c.skipPauseInTown !== false;
  $('set-pause-key').value = c.pauseKey === 'p' ? 'p' : 'esc';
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
async function init() {
  state.apiBase = await api.getLocalApiUrl();
  state.clientConfig = await api.getClientConfig();
  state.autoCharacter = state.clientConfig.autoCharacter || null;
  applyHudLayout();
  renderAutoCharacterStrip();
  initDragAndResize();
  if (typeof window.createBuildAdvisor === 'function') {
    buildAdvisor = window.createBuildAdvisor({
      api,
      state,
      hubFetch: localFetch,
      showCornerAnswer,
      showToast,
      renderCleanMarkdown,
    });
    buildAdvisor.init();
  }

  try {
    const [pRes, sRes] = await Promise.all([localFetch('/api/providers'), localFetch('/api/settings')]);
    state.providers = pRes.providers || [];
    state.hubSettings = sRes.settings;
    updateActiveProviderPill();
  } catch { /* ignore */ }

  loadKbList();
  populatePreviewZonesDropdown();
  connectLocalEventStream();
  // Quietly check GitHub once on startup for fresh Act 5 & Act 6 guide updates (no reinstall needed!)
  localFetch('/api/campaign/sync', { method: 'POST' })
    .then(() => populatePreviewZonesDropdown())
    .catch(() => {});

  $('active-provider-pill').addEventListener('click', () => switchTab('aiSetup'));
  document.querySelectorAll('.tab-btn').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  $('close-btn').addEventListener('click', () => closeModal());
  $('open-feedback-btn').addEventListener('click', async () => {
    const ver = await api.getAppVersion().catch(() => '1.1.2');
    const body = encodeURIComponent(`**App Version:** v${ver}\n**Current Zone:** ${state.currentZone || 'Unknown'}\n\n### Idea or Bug Description\nDescribe your suggestion or issue here...`);
    const url = `https://github.com/mistapitts/poe2-companion-public/issues/new?title=${encodeURIComponent('[Idea / Feedback] ')}&body=${body}`;
    api.openExternal(url);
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
    $('tut-title').textContent = slide.title;
    $('tut-subtitle').textContent = slide.subtitle;
    const p1Prefs = $('tut-page1-prefs-wrap');
    if (p1Prefs) {
      const isP1 = state.tutorialSlideIdx === 0;
      p1Prefs.classList.toggle('hidden', !isP1);
      if (isP1) {
        if ($('tut-autostart-poe2')) $('tut-autostart-poe2').checked = Boolean(state.clientConfig?.autoStartWithPoe2);
        if ($('tut-pob-lab-mode')) $('tut-pob-lab-mode').value = state.clientConfig?.pobLabAutoMode || 'town';
      }
    }
    const vis = $('tut-visual');
    vis.innerHTML = slide.svg || '';
    vis.classList.toggle('hidden', !slide.svg);
    $('tut-bullets').innerHTML = (slide.bullets || []).map((b) => `<li>${b}</li>`).join('');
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
      pobLabAutoMode: $('tut-pob-lab-mode')?.value || 'town',
    });
  }

  async function closeTutorial(markSeen = true) {
    await savePage1PrefsIfPresent();
    state.tutorialOpen = false;
    $('tutorial-shell').classList.add('hidden');
    api.setInteractive(false);
    if (markSeen && !state.clientConfig?.hasSeenTutorial) {
      state.clientConfig = await api.saveClientConfig({ hasSeenTutorial: true });
    }
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.tutorialOpen) closeTutorial(true);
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
      showToast('Ready to Play!', 'Press Ctrl+D anytime to open, or set up your AI key in AI Setup.');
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
  document.querySelectorAll('.guide-subtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.guideSubTab = btn.dataset.guideSub;
      document.querySelectorAll('.guide-subtab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderPoE2GuideView();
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
  $('hud-done-btn').addEventListener('click', () => setHudEditMode(false));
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
  });

  $('whisper-close-btn').addEventListener('click', () => {
    state.activeWhisper = null;
    $('widget-whisperBar').classList.add('hidden');
    api.setHoverPassthrough(false);
  });

  // Ask AI events
  wireAiReadyPopup();
  $('mic-btn').addEventListener('click', toggleRecording);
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
    syncAiModePanels(mode);
    try {
      const res = await localFetch('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ aiMode: mode, checkLocalKbFirst: $('ai-check-kb-first').checked }),
      });
      state.hubSettings = res.settings;
      updateActiveProviderPill();
    } catch { /* ignore */ }
  };
  $('ai-mode-agent').addEventListener('change', () => onModeChange('agent-inbox'));
  $('ai-mode-api').addEventListener('change', () => onModeChange('api'));
  $('ai-check-kb-first').addEventListener('change', async () => {
    try {
      const res = await localFetch('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ checkLocalKbFirst: $('ai-check-kb-first').checked }),
      });
      state.hubSettings = res.settings;
    } catch { /* ignore */ }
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
  const buildAgentCopyPrompt = (inst, agentKey, focusFeature = null) => {
    const guide = inst.agentGuides?.[agentKey];
    const route = focusFeature ? inst.featureRoutes?.[focusFeature] : null;
    const targetLabel = route ? `${route.label} (${route.key})` : 'all PoE2 Companion';
    const qDir = route ? route.questionsDir : inst.questionsDir;
    const aDir = route ? route.answersDir : inst.answersDir;
    const iDir = route ? route.inboxDir : inst.inboxDir;
    const openUrl = route ? route.openQuestionsUrl : `${inst.apiBaseUrl}/api/agent/questions?status=open`;
    const instUrl = route ? `${inst.apiBaseUrl}/api/agent/instructions?feature=${route.key}` : `${inst.apiBaseUrl}/api/agent/instructions`;
    return [
      `Please connect yourself to my local PoE2 Companion overlay and set up a watcher for ${targetLabel} Path of Exile 2 questions.`,
      `1. Read the full setup instructions & schema from: ${instUrl} (or read ${iDir}\\AGENT_INSTRUCTIONS.md).`,
      `2. Incoming questions (with optional screenshot.png, item.txt, and voice.webm) appear in: ${qDir} (or poll GET ${openUrl}).`,
      `3. Deliver concise, Path of Exile 2 ONLY answers either by writing JSON to ${aDir}\\<question_id>.json OR POSTing to ${inst.apiBaseUrl}/api/agent/questions/<question_id>/answer.`,
      guide?.howToWatch ? `Agent-specific tip (${guide.name}): ${guide.howToWatch}` : '',
      guide?.searchTip ? `PoE2 Search tip: ${guide.searchTip}` : '',
      `4. Follow the PoE2 Web Search Playbook in /api/agent/instructions (target poe2db.tw, poe2wiki.net, maxroll.gg/poe2, r/PathOfExile2 — NEVER PoE1!). If your built-in web search is limited, ask me if I want to install Tavily MCP or Exa MCP.`,
    ].filter(Boolean).join('\n');
  };
  document.querySelectorAll('.agent-feat-copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const fk = btn.dataset.feat;
      const agentKey = $('agent-type-select').value;
      const inst = await localFetch(`/api/agent/instructions?feature=${encodeURIComponent(fk)}`);
      const prompt = buildAgentCopyPrompt(inst, agentKey, fk);
      await api.copyClipboard(prompt);
      showToast('Feature Setup Prompt Copied!', `Tailored watcher prompt for ${inst.featureRoutes?.[fk]?.label || fk} copied.`);
    });
  });
  $('agent-save-paths-btn').addEventListener('click', async () => {
    try {
      const agentSingleInbox = $('agent-single-inbox-chk') ? $('agent-single-inbox-chk').checked : true;
      const agentFeatureInboxes = {
        askAi: $('agent-feat-askAi')?.value.trim() || '',
        goalTriage: $('agent-feat-goalTriage')?.value.trim() || '',
        upgradeShopper: $('agent-feat-upgradeShopper')?.value.trim() || '',
        buildCoach: $('agent-feat-buildCoach')?.value.trim() || '',
      };
      const res = await localFetch('/api/agent/config', {
        method: 'POST',
        body: JSON.stringify({
          aiMode: 'agent-inbox',
          agentInboxDir: $('agent-inbox-dir').value.trim(),
          agentAnswersDir: $('agent-answers-dir').value.trim(),
          agentSingleInbox,
          agentFeatureInboxes,
        }),
      });
      state.hubSettings = res.settings;
      state.agentInstructions = res.instructions;
      updateActiveProviderPill();
      $('agent-status-line').textContent = agentSingleInbox
        ? `✓ Saved! Watching ${res.instructions.answersDir}`
        : '✓ Saved! Watching default + per-feature Agent Inbox folders.';
      $('agent-status-line').classList.remove('hidden');
      showToast('Agent Inbox Updated', agentSingleInbox ? res.instructions.inboxDir : 'Per-feature routing active');
    } catch (err) {
      $('agent-status-line').textContent = `Error: ${err.message}`;
      $('agent-status-line').classList.remove('hidden');
    }
  });
  $('agent-open-folder-btn').addEventListener('click', () => {
    const dir = $('agent-inbox-dir').value.trim() || state.agentInstructions?.inboxDir;
    if (dir) api.openFolder(dir);
  });
  $('agent-copy-api-btn').addEventListener('click', async () => {
    const url = `${state.apiBase}/api/agent/instructions`;
    await api.copyClipboard(url);
    showToast('Copied Agent API URL', url);
  });
  $('agent-copy-prompt-btn').addEventListener('click', async () => {
    const agentKey = $('agent-type-select').value;
    const inst = state.agentInstructions || (await localFetch('/api/agent/instructions'));
    const prompt = buildAgentCopyPrompt(inst, agentKey, null);
    await api.copyClipboard(prompt);
    showToast('Setup Prompt Copied!', 'Paste it straight into your AI agent chat!');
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
    const res = await localFetch('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ aiProvider: provider, apiKey: '' }),
    });
    state.hubSettings = res.settings;
    updateActiveProviderPill();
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
  $('price-open-web-btn').addEventListener('click', () => {
    if (!state.lastTradeUrl) return;
    if (api.openTradeUrl) api.openTradeUrl(state.lastTradeUrl);
    else api.openExternal(state.lastTradeUrl);
  });
  $('build-goal-mode-select')?.addEventListener('change', async (e) => {
    const mode = e.target.value === 'api' ? 'api' : 'math';
    if ($('ai-goal-triage-mode')) $('ai-goal-triage-mode').value = mode;
    try {
      const res = await localFetch('/api/settings', { method: 'POST', body: JSON.stringify({ goalTriageMode: mode }) });
      if (res?.settings) state.hubSettings = res.settings;
    } catch { /* ignore */ }
  });
  $('price-ask-ai-btn').addEventListener('click', () => {
    if (!state.parsedItem) return;
    state.askAttachments.itemText = state.parsedItem.raw;
    renderAskChips();
    switchTab('ask');
  });
  $('waystone-edit-filter-btn').addEventListener('click', () => switchTab('regex'));
  $('waystone-copy-regex-btn').addEventListener('click', async () => {
    const f = getActiveDangerFilter();
    const rx = f.rules?.length ? `"!${f.rules.join('|')}"` : '';
    if (!rx) return showToast('Filter Empty', 'Add danger mods in Regex Creator first.');
    await api.copyClipboard(rx);
    showToast('Safe Waystone Regex Copied!', `Using "${f.name}" — paste into PoE2 stash (Ctrl+V).`);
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
    if (!val) return;
    await api.copyClipboard(val);
    showToast('Regex Copied', 'Paste into any PoE2 vendor or stash search box (Ctrl+V)!');
  });
  $('regex-clear-btn').addEventListener('click', () => {
    state.regexInc = [];
    state.regexExc = [];
    $('regex-limit-error').classList.add('hidden');
    renderRegexOutputAndChips();
  });
  $('regex-save-btn').addEventListener('click', async () => {
    const regex = $('regex-output').value.trim();
    if (!regex) return;
    const name = $('regex-custom-name').value.trim() || `Saved Filter ${(state.clientConfig?.savedRegexes?.length || 0) + 1}`;
    const nextList = [...(state.clientConfig?.savedRegexes || []), { name, regex }].slice(-10);
    state.clientConfig = await api.saveClientConfig({ savedRegexes: nextList });
    $('regex-custom-name').value = '';
    renderRegexCreator();
    showToast('Saved Stash Favorite', name);
  });

  // KB & PoE Ninja
  $('ninja-refresh-btn').addEventListener('click', () => loadNinjaHub(true));
  $('ninja-league-select').addEventListener('change', () => loadNinjaHub(false));
  $('ninja-search-input').addEventListener('input', () => renderNinjaList());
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
    closeModal();
    showWhisperBar({ sender: 'ExileBuyer', isTrade: true, item: 'Polcirkeln Sapphire Ring', price: '25 exalted', stashTab: 'Sell 1' });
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

    state.clientConfig = await api.saveClientConfig({
      buildCard: $('set-build-card').value.trim(),
      clientLogPath: $('set-client-log').value.trim(),
      voiceTldrEnabled: $('set-voice-tldr').checked,
      onlyShowInPoe2: $('set-only-in-poe2').checked,
      autoStartWithPoe2: $('set-autostart-poe2') ? $('set-autostart-poe2').checked : Boolean(state.clientConfig?.autoStartWithPoe2),
      tradeBrowser: $('set-trade-browser') ? $('set-trade-browser').value : (state.clientConfig?.tradeBrowser || 'auto-popup'),
      autoCloseTradePopup: $('set-trade-autoclose') ? $('set-trade-autoclose').checked : true,
      pobLabAutoMode: $('set-pob-lab-mode') ? $('set-pob-lab-mode').value : (state.clientConfig?.pobLabAutoMode || 'town'),
      autoClosePobAfterImport: $('set-autoclose-pob') ? $('set-autoclose-pob').checked : Boolean(state.clientConfig?.autoClosePobAfterImport),
      autoPauseOnOpen: $('set-auto-pause').checked,
      skipPauseInTown: $('set-skip-pause-town').checked,
      pauseKey: $('set-pause-key').value === 'p' ? 'p' : 'esc',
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
    });

    const league = $('set-poe2-league').value.trim() || 'Conquerors of Wraeclast';
    try {
      const sRes = await localFetch('/api/settings', { method: 'POST', body: JSON.stringify({ poe2League: league }) });
      state.hubSettings = sRes.settings;
    } catch { /* ignore */ }

    renderZoneGuideWidget();
    renderAutoCharacterStrip();
    showToast('Settings Saved!');
  });

  // Main-process IPC listeners
  api.onOpenAsk(({ itemText, screenshotBase64, zone }) => {
    if (zone) loadZoneGuide(zone);
    state.askAttachments.itemText = itemText || '';
    state.askAttachments.screenshotBase64 = screenshotBase64 || null;
    renderAskChips();
    openModal('ask');
  });
  api.onOpenPriceCheck(({ itemText, ocrRitualText, zone }) => {
    if (zone) loadZoneGuide(zone);
    const fbWrap = $('price-ritual-fallback-wrap');
    if (itemText) {
      if (fbWrap) fbWrap.open = false;
      $('price-ritual-result')?.classList.add('hidden');
      loadPriceCheckItem(itemText);
    } else if (ocrRitualText) {
      if (fbWrap) fbWrap.open = true;
      openModal('price');
      lookupRitualItemByName(ocrRitualText);
    } else {
      if (fbWrap) fbWrap.open = false;
      loadPriceCheckItem('');
    }
  });
  $('ask-exit-coach-btn')?.addEventListener('click', () => exitAskCoachMode({ silent: true }));
  $('ask-coach-update-pob-btn')?.addEventListener('click', () => { window.POE2_BUILD_COACH_BRIDGE?.triggerUpdatePob?.(); touchAskCoachIdleTimer(); });
  $('ask-coach-open-lab-btn')?.addEventListener('click', () => switchTab('build'));
  $('ask-coach-dream-btn')?.addEventListener('click', () => { window.POE2_BUILD_COACH_BRIDGE?.runDream?.(); touchAskCoachIdleTimer(); });
  $('ask-coach-clear-btn')?.addEventListener('click', () => {
    const store = loadAskChatStore();
    store.archived = [...store.active.reverse(), ...store.archived].slice(0, 120);
    store.active = [];
    try { localStorage.setItem(ASK_CHAT_STORAGE_KEY, JSON.stringify(store)); } catch { /* ignore */ }
    renderAskChatThread();
  });
  document.querySelectorAll('.ask-coach-starter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if ($('ask-input')) { $('ask-input').value = btn.dataset.prompt || ''; $('ask-input').focus(); }
      touchAskCoachIdleTimer();
    });
  });
  $('price-ritual-lookup-btn')?.addEventListener('click', () => lookupRitualItemByName($('price-ritual-name-input')?.value || ''));
  $('price-ritual-name-input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lookupRitualItemByName(e.target.value || ''); } });
  $('price-ritual-ocr-btn')?.addEventListener('click', async () => {
    if (!api.scanRitualOcr) { showToast('Type Item Name', 'Enter the Ritual Reward name to check live prices!'); return; }
    const res = await api.scanRitualOcr();
    if (res?.ok && res.text) lookupRitualItemByName(res.text);
    else if (res?.error) showToast('Ritual OCR Scan', res.error);
  });
  renderAskChatThread();
  api.onOpenDrawer(({ tab }) => openModal(tab || 'kb'));
  api.onForceCloseModal?.(() => {
    if (state.modalOpen) closeModal();
    if (state.hudEditMode) setHudEditMode(false);
  });
  api.onToggleConnectedZones(() => { state.showConnectedZones = !state.showConnectedZones; renderZoneGuideWidget(); });
  if (api.onToggleZoneMinimize) {
    api.onToggleZoneMinimize(() => toggleZoneHudMinimize());
  }
  api.onToggleHudEdit(() => setHudEditMode(!state.hudEditMode));
  api.onZoneChanged(({ zone }) => {
    loadZoneGuide(zone);
    buildAdvisor?.onZoneChanged?.(zone);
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
  api.onCharacterUpdated((ch) => { state.autoCharacter = ch; renderAutoCharacterStrip(); buildAdvisor?.onCharacterChanged?.(ch); });
  api.onWhisper((whisper) => showWhisperBar(whisper));
  api.onHotkeyErrors?.((list) => {
    if (Array.isArray(list) && list.length) {
      showToast('⚠ Hotkey Already In Use', list.join(' '));
    }
  });
}

init();
