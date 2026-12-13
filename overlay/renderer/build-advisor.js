(function initBuildAdvisorModule() {
  const FOCUS_LABELS = {
    1: '1/7 · Max Damage',
    2: '2/7 · Heavy Damage',
    3: '3/7 · Damage-Leaning',
    4: '4/7 · Balanced',
    5: '5/7 · Defense-Leaning',
    6: '6/7 · Heavy Defense',
    7: '7/7 · Max Tankiness',
  };

  const OPTION_META = {
    A: { icon: '🏆', label: 'Option A · Single Big Upgrade' },
    B: { icon: '📦', label: 'Option B · Multi-Item Bundle' },
    C: { icon: '⏳', label: 'Option C · Save Up a Little More' },
    D: { icon: '💡', label: 'Option D · Smart Off-Guide / Value Pick' },
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtNum(n) {
    const num = Number(n || 0);
    if (!Number.isFinite(num)) return '0';
    return Math.round(num).toLocaleString();
  }

  function fmtDelta(val, suffix = '%') {
    const n = Number(val || 0);
    if (!Number.isFinite(n)) return `0${suffix}`;
    return `${n >= 0 ? '+' : ''}${Math.round(n * 10) / 10}${suffix}`;
  }

  function stripRawXml(build) {
    if (!build || typeof build !== 'object') return build;
    const copy = { ...build };
    delete copy.rawXml;
    return copy;
  }

  function formatExCost(ex, divRate = 100) {
    const n = Number(ex || 0);
    if (!Number.isFinite(n) || n <= 0) return 'Price n/a';
    if (divRate > 10 && n >= divRate) {
      return `${(n / divRate).toFixed(2)} div (~${Math.round(n)} ex)`;
    }
    return n >= 10 ? `${Math.round(n)} ex` : `${n.toFixed(1)} ex`;
  }

  function createBuildAdvisor({ api, state, hubFetch, showToast, renderCleanMarkdown }) {
    const $ = (id) => document.getElementById(id);

    const bState = {
      status: null,
      engineStatus: null,
      build: null,
      analysis: null,
      memory: null,
      scenarios: null,
      pobLab: null,
      emotionPrices: null,
      activeSubTab: 'lab', // Default: 1. PoB2 Lab -> 2. Upgrade Shopper -> 3. Build Coach
      targetBuildInput: '',
      targetBuildLabel: '',
      aiPlan: null,
      aiModelLabel: '',
      aiSources: [],
      bundleSimB: null,
      playstyle: {
        waystoneTier: 'auto',
        farmingGoal: 'balanced',
        buttonComfort: 'medium',
        sliderMode: 'auto',
        focusTick: 4,
        manualBuffsUsed: {},
        deathPattern: '',
      },
      budget: '1-5 div',
      customBudget: '',
      attachments: [], // Removable chips for Build Coach
      loadingLab: false,
      loadingPlan: false,
      loadingChat: false,
      loadingGoal: false,
      goalResult: null,
      labLastRefreshedAt: null,
      labDeferredUntilTown: false,
      freshnessConfirmedAt: 0,
      tradeBrowserLabel: 'Browser Popup',
    };

    function isTownZoneName(zoneName) {
      const z = String(zoneName || '').trim().toLowerCase();
      if (!z) return false;
      return /encampment|caravan|hideout|refuge|ziggurat encampment|kingsmarch|clearfell encampment|ardura caravan|oriath|town/i.test(z);
    }

    function formatShortTimeAgo(iso) {
      if (!iso) return 'Not refreshed yet';
      const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
      if (diffSec < 60) return 'just now';
      const min = Math.floor(diffSec / 60);
      if (min < 60) return `${min}m ago`;
      const hr = Math.floor(min / 60);
      if (hr < 24) return `${hr}h ago`;
      return new Date(iso).toLocaleDateString();
    }

    function formatEtaSeconds() {
      const ms = Number(state.clientConfig?.pobLastRunMs || 7000);
      const sec = Math.max(2, Math.min(45, Math.round(ms / 1000)));
      return `~${sec}s`;
    }

    async function refreshTradeBrowserLabel() {
      if (!api.getTradeBrowsers) return;
      try {
        const info = await api.getTradeBrowsers();
        if (info?.resolvedLabel) bState.tradeBrowserLabel = info.resolvedLabel;
      } catch {
        // ignore
      }
    }

    function openTradeListing(url) {
      if (!url) return;
      if (api.openTradeUrl) {
        api.openTradeUrl(url);
      } else if (api.openExternal) {
        api.openExternal(url);
      }
    }

    function getActiveCharHint() {
      return state.autoCharacter?.name || state.clientConfig?.playerName || '';
    }

    function getCurrentLeague() {
      return state.hubSettings?.poe2League || 'Conquerors of Wraeclast';
    }

    function getEffectiveBudget() {
      const custom = String(bState.customBudget || '').trim();
      return custom || bState.budget || '1-5 div';
    }

    function switchSubTab(sub) {
      const next = ['lab', 'shopper', 'coach'].includes(sub) ? sub : 'lab';
      bState.activeSubTab = next;
      document.querySelectorAll('.build-subtab-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.bsub === next);
      });
      ['lab', 'shopper', 'coach'].forEach((id) => {
        $(`build-sub-${id}`)?.classList.toggle('hidden', id !== next);
      });
      if (next === 'coach') {
        renderCoachFreshnessBanner();
        renderCoachChips();
        renderCoachThread();
      }
    }

    function updateChipBadge() {
      const badge = $('build-coach-chip-count');
      if (!badge) return;
      const n = bState.attachments.length;
      badge.textContent = String(n);
      badge.classList.toggle('hidden', n === 0);
    }

    function attachChipToCoach(chip, { jumpToCoach = true } = {}) {
      if (!chip || !chip.label) return;
      const key = `${chip.type || 'item'}:${chip.label}`.toLowerCase();
      if (!bState.attachments.some((c) => `${c.type || 'item'}:${c.label}`.toLowerCase() === key)) {
        bState.attachments.push({
          id: `ch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          type: chip.type || 'Item',
          label: chip.label,
          detail: chip.detail || '',
          slot: chip.slot || '',
          itemText: chip.itemText || '',
        });
      }
      updateChipBadge();
      renderCoachChips();
      if (jumpToCoach) {
        switchSubTab('coach');
        const input = $('build-ask-input');
        if (input) {
          input.focus();
          input.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    }

    async function persistMemoryPatch(patch = {}) {
      if (!bState.build?.characterName || !api.pobSaveMemory) return;
      try {
        bState.memory = await api.pobSaveMemory(bState.build.characterName, patch);
        renderHistoryPanel();
      } catch {
        // ignore
      }
    }

    async function addRecommendationHistory(entry) {
      if (!entry || !entry.summary) return;
      const list = Array.isArray(bState.memory?.recommendationHistory) ? [...bState.memory.recommendationHistory] : [];
      list.unshift({
        id: `rec_${Date.now().toString(36)}`,
        at: new Date().toISOString(),
        kind: entry.kind || 'Coach',
        summary: String(entry.summary).slice(0, 240),
        detail: String(entry.detail || '').slice(0, 420),
      });
      await persistMemoryPatch({ recommendationHistory: list.slice(0, 40) });
    }

    async function refreshStatus() {
      if (api.pobGetStatus) {
        try {
          bState.status = await api.pobGetStatus(getActiveCharHint());
          const btn = $('build-smart-pob-btn');
          if (btn && bState.status) btn.textContent = bState.status.buttonLabel;
          const badge = $('build-pob-status-pill');
          if (badge && bState.status) {
            badge.textContent = !bState.status.installed
              ? 'PoB2 Not Installed'
              : !bState.status.authenticated
                ? 'PoB2 Installed · Sign-In Needed'
                : bState.status.hasCurrentChar
                  ? 'PoB2 Connected · Profile Saved'
                  : 'PoB2 Connected · Ready to Import';
          }
        } catch {
          // ignore
        }
      }
      if (api.pobEngineStatus) {
        try {
          bState.engineStatus = await api.pobEngineStatus();
          renderLabEnginePill();
        } catch {
          // ignore
        }
      }
    }

    function renderLabEnginePill() {
      const pill = $('build-lab-engine-pill');
      const meta = $('build-lab-meta');
      const cancelBtn = $('build-lab-cancel-btn');
      const refreshBtn = $('build-lab-refresh-btn');
      if (cancelBtn) cancelBtn.classList.toggle('hidden', !bState.loadingLab);
      if (refreshBtn) refreshBtn.disabled = bState.loadingLab;

      if (meta) {
        const lastIso = bState.labLastRefreshedAt || bState.memory?.lastLabAt || null;
        const lastTxt = lastIso ? `Last refreshed: ${formatShortTimeAgo(lastIso)}` : 'Not calculated yet';
        const etaTxt = `Est. refresh time: ${formatEtaSeconds()}`;
        const deferredTxt = bState.labDeferredUntilTown ? ' · Paused until Town/Hideout (or click Refresh)' : '';
        meta.textContent = `${lastTxt} · ${etaTxt}${deferredTxt}`;
      }

      if (!pill) return;
      if (bState.loadingLab) {
        pill.textContent = `⚙️ Calculating Path of Building 2 recommendations (${formatEtaSeconds()})...`;
        return;
      }
      if (!bState.engineStatus?.available) {
        pill.textContent = 'Install Path of Building 2 (or click Locate PoB2 Folder) to unlock instant $0 local simulations';
        return;
      }
      if (!bState.build?.rawXml) {
        pill.textContent = 'Click "Update Character Sheet" once to unlock live local PoB2 Lab math!';
        return;
      }
      const ver = bState.engineStatus.pobVersion ? ` v${bState.engineStatus.pobVersion}` : '';
      pill.textContent = `✓ Live Local PoB2 Engine${ver} Ready ($0 AI · Read-Only)`;
    }

    function syncPlaystyleControlsFromState() {
      const ps = bState.playstyle;
      if ($('build-waystone-select')) $('build-waystone-select').value = ps.waystoneTier || 'auto';
      if ($('build-goal-select')) $('build-goal-select').value = ps.farmingGoal || 'balanced';
      if ($('build-buttons-select')) $('build-buttons-select').value = ps.buttonComfort || 'medium';
      const isAuto = ps.sliderMode !== 'manual';
      if ($('build-slider-auto-chk')) $('build-slider-auto-chk').checked = isAuto;
      if ($('build-focus-slider')) {
        $('build-focus-slider').value = String(ps.focusTick || 4);
        $('build-focus-slider').disabled = isAuto;
      }
      if ($('build-focus-label')) {
        $('build-focus-label').textContent = isAuto ? 'Auto' : (FOCUS_LABELS[ps.focusTick] || FOCUS_LABELS[4]);
      }
    }

    function syncTargetUi() {
      const inp = $('build-target-input');
      const pill = $('build-target-linked-pill');
      if (inp && !inp.value && bState.targetBuildInput) {
        inp.value = bState.targetBuildInput;
      }
      if (pill) {
        if (bState.targetBuildLabel) {
          pill.textContent = `✓ Following: ${bState.targetBuildLabel}`;
          pill.classList.remove('hidden');
        } else {
          pill.classList.add('hidden');
        }
      }
    }

    async function fetchEmotionPricesIfNeeded() {
      const league = getCurrentLeague();
      if (bState.emotionPrices && bState.emotionPrices.league === league) return bState.emotionPrices;
      try {
        const res = await hubFetch(`/api/build/emotion-prices?league=${encodeURIComponent(league)}`);
        if (res?.ok) {
          bState.emotionPrices = { ...res, league };
          return bState.emotionPrices;
        }
      } catch {
        // fallback gracefully
      }
      return null;
    }

    function priceAnointments(list = []) {
      const ep = bState.emotionPrices?.emotions || {};
      const divRate = bState.emotionPrices?.divineExaltedRate || 100;
      return (list || []).map((a) => {
        const emotions = Array.isArray(a.emotions) ? a.emotions : [];
        let totalEx = 0;
        let pricedAll = emotions.length > 0;
        const emotionDetails = emotions.map((shortName) => {
          const hit = ep[String(shortName || '').toLowerCase()];
          if (hit && hit.exaltedValue > 0) {
            totalEx += hit.exaltedValue;
            return { shortName, fullName: hit.fullName, ex: hit.exaltedValue };
          }
          pricedAll = false;
          return { shortName, fullName: `Liquid ${shortName}`, ex: null };
        });
        return {
          ...a,
          emotionDetails,
          totalEx: pricedAll ? Math.round(totalEx * 10) / 10 : null,
          costLabel: pricedAll ? formatExCost(totalEx, divRate) : (emotions.length ? emotions.join(' + ') : 'See PoB2'),
        };
      });
    }

    async function runLocalPobLab({ forceRefreshAnoints = false, isAuto = false } = {}) {
      if (!bState.build || !api.pobEngineLabReport || !bState.engineStatus?.available) {
        renderLabEnginePill();
        renderLabView();
        return;
      }
      if (!bState.build.rawXml) {
        renderLabEnginePill();
        renderLabView();
        return;
      }

      if (isAuto) {
        const mode = state.clientConfig?.pobLabAutoMode || 'town';
        if (mode === 'manual') {
          bState.labDeferredUntilTown = false;
          renderLabEnginePill();
          return;
        }
        if (mode === 'town' && state.currentZone && !isTownZoneName(state.currentZone)) {
          bState.labDeferredUntilTown = true;
          renderLabEnginePill();
          return;
        }
      }

      if (bState.loadingLab) return;
      const runChar = bState.build.characterName;
      const runXml = bState.build.rawXml;
      const startedAt = Date.now();
      bState.labDeferredUntilTown = false;
      bState.loadingLab = true;
      renderLabEnginePill();
      renderLabView();

      try {
        const hasCachedAnoints = !forceRefreshAnoints && Array.isArray(bState.memory?.cachedAnointments) && bState.memory.cachedAnointments.length > 0;
        const [loadRes, labRes] = await Promise.all([
          api.pobEngineLoad({
            characterName: runChar,
            rawXml: runXml,
            waystoneTier: bState.playstyle.waystoneTier,
            farmingGoal: bState.playstyle.farmingGoal,
          }),
          api.pobEngineLabReport({
            characterName: runChar,
            rawXml: runXml,
            focusTick: bState.playstyle.sliderMode === 'auto' ? 4 : bState.playstyle.focusTick,
            waystoneTier: bState.playstyle.waystoneTier,
            farmingGoal: bState.playstyle.farmingGoal,
            includeAnoints: !hasCachedAnoints,
          }),
        ]);

        // Guard against character switches while calculation was running!
        if (bState.build?.characterName !== runChar) return;
        if (labRes?.cancelled || loadRes?.cancelled) {
          showToast('Build Lab Cancelled', 'Click Refresh Calculated Recommendations whenever you want to run it.');
          return;
        }

        if (loadRes?.ok) {
          bState.scenarios = loadRes;
        }
        if (labRes?.ok) {
          // Measure local PoB2 Lab calculation duration BEFORE external poe.ninja price fetch!
          const elapsedMs = Math.max(1500, Math.min(60000, Date.now() - startedAt));
          await fetchEmotionPricesIfNeeded();
          if (bState.build?.characterName !== runChar) return;
          const rawAnoints = hasCachedAnoints ? bState.memory.cachedAnointments : (labRes.anointments || []);
          const pricedAnoints = priceAnointments(rawAnoints);
          const finishedIso = new Date().toISOString();
          bState.labLastRefreshedAt = finishedIso;
          bState.pobLab = {
            ...labRes,
            scenarios: bState.scenarios,
            anointments: pricedAnoints,
          };
          if (api.saveClientConfig) {
            state.clientConfig = await api.saveClientConfig({ pobLastRunMs: elapsedMs }).catch(() => state.clientConfig);
          }
          const memPatch = { lastLabAt: finishedIso };
          if (labRes.passiveTreeOutline || loadRes?.passiveTreeOutline) {
            memPatch.passiveTreeOutline = labRes.passiveTreeOutline || loadRes.passiveTreeOutline;
          }
          if (!hasCachedAnoints && pricedAnoints.length) {
            memPatch.cachedAnointments = pricedAnoints;
            memPatch.cachedAnointmentsAt = finishedIso;
          }
          await persistMemoryPatch(memPatch);
        }
      } catch {
        // non-fatal
      } finally {
        bState.loadingLab = false;
        renderLabEnginePill();
        renderCharacterSummary();
        renderLabView();
        renderCoachFreshnessBanner();
      }
    }

    async function loadSavedBuildIfAny() {
      if (!api.pobLoadBuild) return;
      try {
        const res = await api.pobLoadBuild(getActiveCharHint());
        if (res?.build) {
          bState.build = res.build;
          bState.analysis = res.analysis;
          bState.targetBuildInput = res.build.targetBuildInput || '';
          bState.targetBuildLabel = res.build.targetBuildLabel || '';
          if (api.pobLoadMemory) {
            bState.memory = await api.pobLoadMemory(res.build.characterName);
            if (bState.memory?.playstyle) {
              bState.playstyle = { ...bState.playstyle, ...bState.memory.playstyle };
            }
          }
          syncPlaystyleControlsFromState();
          syncTargetUi();
          renderAll();
          await refreshStatus();
          if (bState.build.rawXml && bState.engineStatus?.available) {
            runLocalPobLab({ forceRefreshAnoints: false, isAuto: true });
          }
        }
      } catch {
        // ignore
      }
    }

    function renderCharacterSummary() {
      const emptyEl = $('build-empty-state');
      const mainEl = $('build-main-content');
      if (!bState.build) {
        emptyEl?.classList.remove('hidden');
        mainEl?.classList.add('hidden');
        return;
      }
      emptyEl?.classList.add('hidden');
      mainEl?.classList.remove('hidden');

      const b = bState.build;
      const s = bState.scenarios?.unbuffed || b.stats || {};
      const actLabel = bState.scenarios?.inferredAct && bState.scenarios.inferredAct <= 6
        ? `Act ${bState.scenarios.inferredAct} (${bState.scenarios.appliedResPenalty}%)`
        : 'Endgame (-60%)';
      const resChip = (label, val) => {
        const cls = val < 75 ? 'stat-chip warn' : 'stat-chip ok';
        return `<span class="${cls}">${label}: <strong>${val}%</strong></span>`;
      };

      const importedAgo = b.importedAt ? new Date(b.importedAt).toLocaleString() : 'Just now';
      $('build-char-summary').innerHTML = `
        <div class="build-char-head">
          <div>
            <strong class="gold-text" style="font-size:14px;">${esc(b.characterName)}</strong>
            <span class="pill">Lvl ${b.level} ${esc(b.ascendClassName || b.className)}</span>
            <span class="pill">Main: ${esc(b.mainSkillName || 'Unknown')}</span>
            <span class="pill">${b.passiveNodeCount || 0} Passives</span>
            <span class="pill" title="Raw PoB2 snapshot without temporary combat buffs; Act penalty adjusted to ${esc(actLabel)}">Unbuffed Stats · ${esc(actLabel)}</span>
          </div>
          <span class="muted small">Updated: ${esc(importedAgo)}</span>
        </div>
        <div class="build-stat-grid">
          <span class="stat-chip">Unbuffed DPS: <strong>${fmtNum(s.combinedDps)}</strong></span>
          <span class="stat-chip">Effective HP: <strong>${fmtNum(s.totalEhp)}</strong></span>
          <span class="stat-chip">Life / ES: <strong>${fmtNum(s.life)} / ${fmtNum(s.energyShield)}</strong></span>
          <span class="stat-chip">Spirit: <strong>${fmtNum(s.spirit)}</strong></span>
          <span class="stat-chip">Armour / Eva: <strong>${fmtNum(s.armour)} / ${fmtNum(s.evasion)}</strong></span>
          ${resChip('Fire', s.fireRes)}
          ${resChip('Cold', s.coldRes)}
          ${resChip('Light', s.lightningRes)}
          <span class="stat-chip ${s.chaosRes < 20 && b.level >= 60 ? 'warn' : ''}">Chaos: <strong>${s.chaosRes}%</strong></span>
          <span class="stat-chip">Max Hit (P/F/C/L/Ch): <strong>${fmtNum(s.physMaxHit)} / ${fmtNum(s.fireMaxHit)} / ${fmtNum(s.coldMaxHit)} / ${fmtNum(s.lightningMaxHit)} / ${fmtNum(s.chaosMaxHit)}</strong></span>
        </div>
      `;

      // Render 3-card Scenario Bar (Unbuffed vs Consistent Mapping vs Consistent Bossing) when local PoB2 loaded!
      const scEl = $('build-scenarios-strip');
      if (scEl) {
        if (bState.scenarios?.mapping && bState.scenarios?.bossing) {
          const u = bState.scenarios.unbuffed;
          const m = bState.scenarios.mapping;
          const bo = bState.scenarios.bossing;
          const goal = bState.playstyle.farmingGoal;
          scEl.innerHTML = `
            <div class="build-scenario-card">
              <div class="small muted"><strong>Unbuffed (Base)</strong></div>
              <div>DPS: <strong>${fmtNum(u.combinedDps)}</strong> · EHP: <strong>${fmtNum(u.totalEhp)}</strong></div>
            </div>
            <div class="build-scenario-card ${goal === 'mapping' ? 'active-scenario' : ''}">
              <div class="small gold-text"><strong>⚔️ Mapping (vs. Mobs · Consistent Buffs)</strong></div>
              <div>DPS: <strong>${fmtNum(m.combinedDps)}</strong> · EHP: <strong>${fmtNum(m.totalEhp)}</strong></div>
            </div>
            <div class="build-scenario-card ${goal !== 'mapping' ? 'active-scenario' : ''}">
              <div class="small gold-text"><strong>💀 Bossing (vs. Boss · No On-Kill Padding)</strong></div>
              <div>DPS: <strong>${fmtNum(bo.combinedDps)}</strong> · EHP: <strong>${fmtNum(bo.totalEhp)}</strong></div>
            </div>
          `;
          scEl.classList.remove('hidden');
        } else {
          scEl.classList.add('hidden');
        }
      }

      const skillsEl = $('build-skills-strip');
      if (skillsEl) {
        const activeGroups = (b.skills || []).filter((sk) => sk.enabled && sk.activeSkill);
        if (!activeGroups.length) {
          skillsEl.innerHTML = '<span class="muted small">No skills imported yet — click "Update Character Sheet" or add a skill manually.</span>';
        } else {
          skillsEl.innerHTML = activeGroups
            .slice(0, 8)
            .map((sk) => {
              const supps = (sk.supports || [])
                .filter((g) => g.enabled)
                .map((g) => esc(g.name))
                .join(' · ');
              return `
                <div class="build-skill-row">
                  <strong>${esc(sk.activeSkill.name)}</strong>
                  <span class="muted small">(L${sk.activeSkill.level}${sk.activeSkill.quality ? ` / ${sk.activeSkill.quality}%q` : ''})</span>
                  ${supps ? `<span class="small"> → ${supps}</span>` : '<span class="muted small"> (no supports)</span>'}
                </div>`;
            })
            .join('');
        }
      }
    }

    function wireAskTriggers(rootEl) {
      if (!rootEl) return;
      rootEl.querySelectorAll('.build-ask-trigger').forEach((btn) => {
        btn.addEventListener('click', () => {
          attachChipToCoach({
            type: btn.dataset.chipType || 'Rec',
            label: btn.dataset.tag || 'Upgrade',
            detail: btn.dataset.detail || '',
            slot: btn.dataset.slot || '',
            itemText: btn.dataset.itemText || '',
          });
        });
      });
    }

    function renderLabView() {
      const el = $('build-lab-content');
      if (!el) return;
      if (bState.loadingLab) {
        el.innerHTML = '<div class="build-card small muted" style="text-align:center;padding:18px;">⚙️ Running your local Path of Building 2 1.0 engine (testing compatible Support Gems, Passive Tree paths, Ascendancies, Top 20 Anointments & Stat Weights — $0 AI cost)...</div>';
        return;
      }

      const lab = bState.pobLab;
      const a = bState.analysis;
      if (!lab) {
        const fallbackBlocks = [];
        if (a?.bottlenecks?.length) {
          fallbackBlocks.push(`
            <div class="build-card">
              <div class="build-card-title">⚡ Quick Build Check</div>
              ${a.bottlenecks.map((bn) => `
                <div class="build-lab-row">
                  <div><strong>${esc(bn.title)}</strong><div class="small muted">${esc(bn.detail)}</div></div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Bottleneck" data-tag="${esc(bn.title)}" data-detail="${esc(bn.detail)}">💬 Ask</button>
                </div>
              `).join('')}
            </div>
          `);
        }
        fallbackBlocks.push(`
          <div class="build-card" style="padding:14px;text-align:center;">
            <strong class="gold-text">Unlock Instant Local Path of Building 2 Math ($0 AI Cost)</strong>
            <div class="small muted" style="margin-top:4px;">
              ${!bState.engineStatus?.available
                ? 'Install Path of Building 2 using the gold button above to run local support gem rankings, passive path efficiency, top 20 anointments, and live trade item simulations!'
                : 'Click <strong>Update Character Sheet (Opens PoB)</strong> once (or paste a fresh PoB2 code) so PoE2 Companion saves your full build tree for instant local calculations!'}
            </div>
          </div>
        `);
        el.innerHTML = fallbackBlocks.join('');
        wireAskTriggers(el);
        return;
      }

      const sg = lab.supportGems || {};
      const normalSupps = (sg.availableNow || []).slice(0, 8);
      const lineageSupps = (sg.lineageSupports || []).slice(0, 5);
      const utilitySupps = (sg.utilityOptions || []).slice(0, 5);
      const nextPassives = (lab.nextPassives || []).slice(0, 10);
      const respecWins = lab.respecWins || [];
      const ascOrder = lab.ascendancyOrder || [];
      const anoints = (lab.anointments || []).slice(0, 20);
      const statWeights = (lab.statWeights || []).slice(0, 8);
      const jewelPriority = (lab.jewelPriority || []).slice(0, 6);

      // Identify Best Budget Anoint (< 25 ex) vs Best Overall Anoint
      const budgetAnoint = anoints.find((x) => x.totalEx != null && x.totalEx <= 25);
      const topAnoint = anoints[0];
      const anointCachedNote = bState.memory?.cachedAnointmentsAt
        ? `Saved ${new Date(bState.memory.cachedAnointmentsAt).toLocaleDateString()} — only click "Refresh Anoints" after big changes to your main skill, weapon, or damage type.`
        : 'Saved with your build — only click "Refresh Anoints" after big changes to your main skill, weapon, or damage type.';

      const renderSuppRow = (g, isLineage = false) => `
        <div class="build-lab-row">
          <div style="flex:1;">
            <div>
              <strong>${esc(g.name)}</strong>
              <span class="pob-delta-pill">${fmtDelta(g.dpsDeltaPct)} DPS</span>
              ${isLineage ? '<span class="pill" style="margin-left:4px;">Chase Lineage</span>' : ''}
              ${g.manaCostDelta > 0 ? `<span class="muted small" style="margin-left:4px;">+${g.manaCostDelta} mana</span>` : ''}
            </div>
            ${g.warnings?.length ? `<div class="build-trap-warn">⚠ ${esc(g.warnings.join(' · '))}</div>` : ''}
          </div>
          <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Support Gem" data-tag="${esc(g.name)}" data-detail="${esc(`${fmtDelta(g.dpsDeltaPct)} DPS on ${sg.mainSkill || 'Main Skill'}${g.warnings?.length ? ` | Warning: ${g.warnings[0]}` : ''}`)}">💬 Ask</button>
        </div>
      `;

      const bestNextMoves = [];
      const topSafeSupp = normalSupps.find((g) => !g.warnings?.length) || normalSupps[0];
      if (topSafeSupp) bestNextMoves.push(`<strong>Support:</strong> ${esc(topSafeSupp.name)} (${fmtDelta(topSafeSupp.dpsDeltaPct)} DPS)`);
      if (nextPassives[0]) bestNextMoves.push(`<strong>Next Passive:</strong> ${esc(nextPassives[0].name)} (${nextPassives[0].points} pts · ${fmtDelta(nextPassives[0].dpsDeltaPct)} DPS)`);
      if (budgetAnoint || topAnoint) {
        const pick = budgetAnoint || topAnoint;
        bestNextMoves.push(`<strong>Anoint:</strong> ${esc(pick.name)} (${esc(pick.costLabel || '')})`);
      }

      el.innerHTML = `
        ${bestNextMoves.length ? `
          <div class="build-summary-banner">
            <strong class="gold-text">⭐ Best Next Moves (Calculated by Your Local PoB2)</strong>
            <div class="small" style="margin-top:3px;">${bestNextMoves.join(' &nbsp;·&nbsp; ')}</div>
          </div>
        ` : ''}
        <div class="build-lab-grid">
          <!-- CARD 1: SUPPORT GEMS -->
          <div class="build-card">
            <div class="build-card-title">💎 Best Support Gems — ${esc(sg.mainSkill || 'Main Skill')}</div>
            <div class="small muted">Equipped: ${esc((sg.currentSupports || []).join(', ') || 'None')}</div>
            <div class="small gold-text" style="margin-top:6px;"><strong>Available Now (Normal Supports)</strong></div>
            ${normalSupps.length ? normalSupps.map((g) => renderSuppRow(g, false)).join('') : '<div class="small muted">No compatible upgrades found for current weapon/skill setup.</div>'}
            ${utilitySupps.length ? `
              <details style="margin-top:6px;">
                <summary class="small gold-text" style="cursor:pointer;">⚡ Utility / Crowd Control / Clear Feel Options (${utilitySupps.length})</summary>
                ${utilitySupps.map((g) => renderSuppRow(g, false)).join('')}
              </details>
            ` : ''}
            ${lineageSupps.length ? `
              <details style="margin-top:6px;">
                <summary class="small gold-text" style="cursor:pointer;">👑 Endgame Chase Lineage Supports (${lineageSupps.length})</summary>
                ${lineageSupps.map((g) => renderSuppRow(g, true)).join('')}
              </details>
            ` : ''}
          </div>

          <!-- CARD 2: NEXT PASSIVES, RESPEC WINS & ASCENDANCY -->
          <div class="build-card">
            <div class="build-card-title">🌳 Best Next Passive Skills (Value Per Point)</div>
            ${nextPassives.length ? nextPassives.map((n) => `
              <div class="build-lab-row">
                <div style="flex:1;">
                  <div>
                    <strong>${esc(n.name)}</strong>
                    <span class="pill">${n.points} pt${n.points === 1 ? '' : 's'}</span>
                    ${n.dpsDeltaPct > 0.2 ? `<span class="pob-delta-pill">${fmtDelta(n.dpsDeltaPct)} DPS (${n.dpsPerPoint}%/pt)</span>` : ''}
                    ${n.ehpDeltaPct > 0.2 ? `<span class="pob-delta-pill neutral">${fmtDelta(n.ehpDeltaPct)} EHP</span>` : ''}
                  </div>
                  ${n.stats?.length ? `<div class="muted" style="font-size:10.5px;margin-top:2px;">${esc(n.stats.slice(0, 2).join(' · '))}</div>` : ''}
                </div>
                <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Passive" data-tag="${esc(n.name)}" data-detail="${esc(`${n.points} pts away: ${fmtDelta(n.dpsDeltaPct)} DPS, ${fmtDelta(n.ehpDeltaPct)} EHP`)}">💬 Ask</button>
              </div>
            `).join('') : '<div class="small muted">No nearby reachable notables found within 8 points.</div>'}
            ${respecWins.length ? `
              <div class="small gold-text" style="margin-top:8px;"><strong>♻️ Respec Candidates (Lowest Value Allocated)</strong></div>
              ${respecWins.map((r) => `
                <div class="build-lab-row">
                  <div class="small"><strong>${esc(r.name)}</strong> — dropping only loses ${r.dpsLossPct}% DPS / ${r.ehpLossPct}% EHP</div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Respec" data-tag="Respec ${esc(r.name)}" data-detail="${esc(`Loses only ${r.dpsLossPct}% DPS / ${r.ehpLossPct}% EHP`)}">💬 Ask</button>
                </div>
              `).join('')}
            ` : ''}
            ${ascOrder.length ? `
              <details style="margin-top:6px;">
                <summary class="small gold-text" style="cursor:pointer;">🏛️ Next Ascendancy Notables (${ascOrder.length})</summary>
                ${ascOrder.map((an) => `
                  <div class="build-lab-row">
                    <div class="small"><strong>${esc(an.name)}</strong> (${esc(an.ascendancy)}) · ${fmtDelta(an.dpsDeltaPct)} DPS / ${fmtDelta(an.ehpDeltaPct)} EHP</div>
                    <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Ascendancy" data-tag="${esc(an.name)}" data-detail="${esc(`${an.ascendancy}: ${fmtDelta(an.dpsDeltaPct)} DPS / ${fmtDelta(an.ehpDeltaPct)} EHP`)}">💬 Ask</button>
                  </div>
                `).join('')}
              </details>
            ` : ''}
          </div>
        </div>

        <!-- CARD 3: TOP 20 AMULET ANOINTMENTS TIER LIST (COMPACT DROPDOWNS + LIVE EMOTION COSTS!) -->
        <div class="build-card">
          <div class="build-upgrade-head">
            <div class="build-card-title">📿 Top ${anoints.length} Amulet Anointments Tier List (Click Any Row for Stats)</div>
            <span class="muted" style="font-size:10.5px;">${esc(anointCachedNote)}</span>
          </div>
          ${anoints.length ? anoints.map((an, idx) => {
            const isTop = topAnoint && an.name === topAnoint.name;
            const isBudget = budgetAnoint && an.name === budgetAnoint.name;
            return `
              <details class="anoint-dropdown">
                <summary>
                  <div>
                    <strong>#${idx + 1} ${esc(an.name)}</strong>
                    ${isTop ? '<span class="badge badge-gold" style="margin-left:4px;">👑 Best Overall</span>' : ''}
                    ${isBudget ? '<span class="pob-delta-pill" style="margin-left:4px;">💰 Best Budget Now</span>' : ''}
                    ${an.dpsDeltaPct > 0.2 ? `<span class="pob-delta-pill" style="margin-left:4px;">${fmtDelta(an.dpsDeltaPct)} DPS</span>` : ''}
                    ${an.ehpDeltaPct > 0.2 ? `<span class="pob-delta-pill neutral" style="margin-left:4px;">${fmtDelta(an.ehpDeltaPct)} EHP</span>` : ''}
                  </div>
                  <div style="display:flex;align-items:center;gap:6px;">
                    <span class="gold-text small">${esc(an.costLabel || '')}</span>
                    <span class="muted small">▾</span>
                  </div>
                </summary>
                <div class="anoint-dropdown-body">
                  <div><strong>Emotions:</strong> ${esc((an.emotionDetails || []).map((e) => `${e.fullName}${e.ex != null ? ` (${e.ex} ex)` : ''}`).join(' + ') || (an.emotions || []).join(' + '))}</div>
                  ${an.stats?.length ? `<div class="muted" style="margin-top:3px;">${an.stats.map(esc).join('<br/>')}</div>` : ''}
                  <div class="form-actions" style="margin-top:5px;">
                    <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Anoint" data-tag="Anoint: ${esc(an.name)}" data-detail="${esc(`${fmtDelta(an.dpsDeltaPct)} DPS / ${fmtDelta(an.ehpDeltaPct)} EHP | Cost: ${an.costLabel} | ${(an.stats || []).join('; ')}`)}">💬 Ask About This</button>
                  </div>
                </div>
              </details>
            `;
          }).join('') : '<div class="small muted">No anointments calculated yet.</div>'}
        </div>

        <!-- CARD 4: STAT WEIGHTS & JEWEL PRIORITY -->
        <div class="build-lab-grid">
          <div class="build-card">
            <div class="build-card-title">📊 Your Exact Stat Weights (PoB2 Math)</div>
            ${statWeights.map((w) => `
              <div class="build-lab-row">
                <span class="small"><strong>${esc(w.label)}</strong></span>
                <div>
                  ${w.dpsDeltaPct ? `<span class="pob-delta-pill">${fmtDelta(w.dpsDeltaPct)} DPS</span>` : ''}
                  ${w.ehpDeltaPct ? `<span class="pob-delta-pill neutral">${fmtDelta(w.ehpDeltaPct)} EHP</span>` : ''}
                </div>
              </div>
            `).join('') || '<div class="small muted">No stat weights calculated.</div>'}
          </div>
          <div class="build-card">
            <div class="build-card-title">💠 Best Jewel Stats For Your Build</div>
            ${jewelPriority.map((w, idx) => `
              <div class="build-lab-row">
                <span class="small"><strong>#${idx + 1} ${esc(w.label)}</strong></span>
                <div>
                  ${w.dpsDeltaPct ? `<span class="pob-delta-pill">${fmtDelta(w.dpsDeltaPct)} DPS</span>` : ''}
                  ${w.ehpDeltaPct ? `<span class="pob-delta-pill neutral">${fmtDelta(w.ehpDeltaPct)} EHP</span>` : ''}
                </div>
              </div>
            `).join('') || '<div class="small muted">Import build to rank Jewel modifiers.</div>'}
          </div>
        </div>
      `;

      wireAskTriggers(el);
    }

    function renderLiveListingRow(l, slot = '') {
      const typeBadge = l.isInstantBuyout
        ? `<span class="pill trade-instant">⚡ Merchant Buyout${l.goldFee ? ` · ${fmtNum(l.goldFee)}g` : ''}</span>`
        : `<span class="pill trade-stash">💬 Stash Tab</span>`;
      const actionBtn = l.isInstantBuyout
        ? `<button class="btn btn-primary btn-sm build-trade-btn" data-url="${esc(l.tradeUrl)}">Open Trade Listing ↗</button>`
        : l.whisper
          ? `<button class="btn btn-primary btn-sm build-whisper-btn" data-whisper="${esc(l.whisper)}">📋 Copy Whisper</button>`
          : `<button class="btn btn-secondary btn-sm build-trade-btn" data-url="${esc(l.tradeUrl)}">Open Trade Listing ↗</button>`;
      const copyNameBtn = String(l.rarity || '').toLowerCase() === 'unique' && l.itemName
        ? `<button class="btn btn-secondary btn-sm build-copy-name-btn" data-name="${esc(l.itemName)}" title="Copy Unique name to paste into PoE 2's in-game / Market">📋 Copy Name</button>`
        : '';
      const browserHint = (l.isInstantBuyout || !l.whisper)
        ? `<span class="trade-browser-hint">Browser: ${esc(bState.tradeBrowserLabel)}</span>`
        : '';
      const modsLine = (l.explicitMods || []).slice(0, 4).join(' · ');

      let simBadge = '';
      if (l.pobSim?.ok) {
        const s = l.pobSim;
        const dpsCls = s.dpsDeltaPct < 0 ? 'warn' : '';
        const ehpCls = s.ehpDeltaPct < 0 ? 'warn' : 'neutral';
        simBadge = `
          <div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:4px;align-items:center;">
            <span class="pob-delta-pill ${dpsCls}">PoB2: ${fmtDelta(s.dpsDeltaPct)} DPS</span>
            <span class="pob-delta-pill ${ehpCls}">${fmtDelta(s.ehpDeltaPct)} EHP</span>
            ${s.warnings?.length
              ? `<span class="pob-delta-pill warn">⚠ ${esc(s.warnings[0])}</span>`
              : '<span class="pob-delta-pill">✅ Res &amp; Reqs OK</span>'}
          </div>
        `;
      }

      return `
        <div class="build-live-listing">
          <div class="build-live-top">
            <div>
              <strong class="gold-text">${esc(l.priceText)}</strong>
              <span class="small">${esc(l.itemName)}</span>
              ${l.ilvl ? `<span class="muted small">ilvl ${esc(l.ilvl)}</span>` : ''}
              ${typeBadge}
              <span class="muted small">${esc(l.age || '')}</span>
            </div>
            <div class="form-actions">
              ${actionBtn}
              ${copyNameBtn}
              ${browserHint}
              <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Trade Listing" data-slot="${esc(slot)}" data-tag="${esc(`${l.itemName} (${l.priceText})`)}" data-detail="${esc(l.pobSim?.ok ? `PoB2 Sim: ${fmtDelta(l.pobSim.dpsDeltaPct)} DPS, ${fmtDelta(l.pobSim.ehpDeltaPct)} EHP${l.pobSim.warnings?.length ? ` | ${l.pobSim.warnings.join('; ')}` : ''}` : modsLine)}" data-item-text="${esc(l.rawItemText || '')}">💬 Ask</button>
            </div>
          </div>
          ${simBadge}
          ${modsLine ? `<div class="muted small build-live-mods">${esc(modsLine)}</div>` : ''}
        </div>
      `;
    }

    function renderShoppingItemCard(g) {
      const live = Array.isArray(g.liveListings) ? g.liveListings : [];
      return `
        <div class="build-upgrade-card">
          <div class="build-upgrade-head">
            <div>
              <span class="pill">${esc(g.slot || 'Gear')}</span>
              <span class="pill">${esc(g.kind || 'Upgrade')}</span>
              <strong>${esc(g.title)}</strong>
            </div>
            <span class="gold-text small">${esc(g.estimatedCost || '')}</span>
          </div>
          ${Array.isArray(g.targetStats) && g.targetStats.length ? `<div class="small" style="margin:4px 0;"><strong>Target Mods:</strong> ${g.targetStats.map(esc).join(' · ')}</div>` : ''}
          <div class="small muted">${esc(g.why || '')}</div>
          ${live.length ? `
            <div class="build-live-list">
              <div class="small gold-text" style="margin-top:5px;"><strong>Live For Sale Right Now (${g.liveTotalMatches ? `${fmtNum(g.liveTotalMatches)} matches` : `${live.length} shown`}):</strong></div>
              ${live.map((l) => renderLiveListingRow(l, g.slot || '')).join('')}
            </div>
          ` : ''}
          <div class="form-actions" style="margin-top:6px;align-items:center;">
            ${g.tradeUrl ? `<button class="btn btn-secondary btn-sm build-trade-btn" data-url="${esc(g.tradeUrl)}">Open Trade Listing ↗</button><span class="trade-browser-hint">Browser: ${esc(bState.tradeBrowserLabel)}</span>` : ''}
            ${g.uniqueName ? `<button class="btn btn-secondary btn-sm build-copy-name-btn" data-name="${esc(g.uniqueName)}">📋 Copy Name</button>` : ''}
            <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Upgrade" data-slot="${esc(g.slot || '')}" data-tag="${esc(`${g.slot}: ${g.title}`)}" data-detail="${esc(`${g.estimatedCost || ''} — ${g.why || ''}`)}">💬 Ask About This</button>
          </div>
        </div>
      `;
    }

    function renderInstantAnalysisAndPlan() {
      const mainCol = $('build-recs-main');
      const sideCol = $('build-buffs-side');
      if (!mainCol || !sideCol) return;

      const a = bState.analysis;
      const p = bState.aiPlan;
      const sections = [];

      if (a?.bottlenecks?.length) {
        sections.push(`
          <div class="build-card">
            <div class="build-card-title">⚡ Instant Build Check (Path of Building Math)</div>
            ${a.bottlenecks.map((bn) => `
              <div class="build-item-row ${bn.severity === 'high' ? 'sev-high' : ''}">
                <div>
                  <strong>${esc(bn.title)}</strong>
                  <div class="small muted">${esc(bn.detail)}</div>
                </div>
                <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Bottleneck" data-tag="${esc(bn.title)}" data-detail="${esc(bn.detail)}">💬 Ask</button>
              </div>
            `).join('')}
          </div>
        `);
      }

      if (p) {
        const recKey = String(p.recommendedOption || 'A').toUpperCase();
        const recMeta = OPTION_META[recKey] || OPTION_META.A;
        const focusLabel = bState.playstyle.sliderMode === 'auto' ? 'Auto' : (FOCUS_LABELS[bState.playstyle.focusTick] || 'Balanced');
        sections.push(`
          <div class="build-summary-banner">
            <div><strong>★ AI Recommended Pick: ${recMeta.icon} ${esc(recMeta.label)}</strong> <span class="pill">${esc(focusLabel)} · ${esc(getEffectiveBudget())}</span></div>
            ${p.recommendedReason ? `<div style="margin-top:3px;">${esc(p.recommendedReason)}</div>` : ''}
            ${p.summary ? `<div class="small muted" style="margin-top:3px;">${esc(p.summary)}</div>` : ''}
            ${bState.aiModelLabel ? `<div class="muted small" style="margin-top:3px;">Powered by ${esc(bState.aiModelLabel)}</div>` : ''}
          </div>
        `);

        const opts = p.shoppingOptions || {};
        const orderedKeys = [recKey, ...['A', 'B', 'C', 'D'].filter((k) => k !== recKey)];
        for (const k of orderedKeys) {
          const opt = opts[k];
          if (!opt) continue;
          const meta = OPTION_META[k] || { icon: '◆', label: `Option ${k}` };
          const isRec = k === recKey;
          const bundleBadge = k === 'B' && bState.bundleSimB?.ok
            ? `<div style="margin:4px 0;"><span class="pob-delta-pill">PoB2 Combined Bundle (${bState.bundleSimB.slots?.length || 0} slots verified): ${fmtDelta(bState.bundleSimB.dpsDeltaPct)} DPS · ${fmtDelta(bState.bundleSimB.ehpDeltaPct)} EHP</span></div>`
            : '';
          sections.push(`
            <div class="build-card ${isRec ? 'build-option-recommended' : ''}">
              <div class="build-upgrade-head">
                <div class="build-card-title">
                  ${meta.icon} ${esc(meta.label)} — ${esc(opt.title || '')}
                  ${isRec ? '<span class="badge badge-gold" style="margin-left:6px;">★ Recommended</span>' : ''}
                </div>
                <span class="gold-text small">${esc(opt.totalEstimatedCost || '')}</span>
              </div>
              ${bundleBadge}
              ${opt.extraNeeded ? `<div class="small" style="color:#fcd34d;"><strong>⏳ Save-Up Target:</strong> ${esc(opt.extraNeeded)}</div>` : ''}
              ${opt.why ? `<div class="small muted">${esc(opt.why)}</div>` : ''}
              ${(opt.items || []).map(renderShoppingItemCard).join('')}
            </div>
          `);
        }

        if (Array.isArray(p.easyCrafts) && p.easyCrafts.length) {
          sections.push(`
            <div class="build-card">
              <div class="build-card-title">⚒️ Easy Crafts on Your Current Gear</div>
              ${p.easyCrafts.map((c) => `
                <div class="build-item-row">
                  <div>
                    <strong>${esc(c.slot)}:</strong> ${esc(c.action)}
                    <div class="small muted">${esc(c.why || '')}</div>
                  </div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Craft" data-tag="${esc(`Craft on ${c.slot}: ${c.action}`)}" data-detail="${esc(c.why || '')}">💬 Ask</button>
                </div>
              `).join('')}
            </div>
          `);
        }

        if (Array.isArray(p.skillAndSupportUpgrades) && p.skillAndSupportUpgrades.length) {
          sections.push(`
            <div class="build-card">
              <div class="build-card-title">💎 Skill &amp; Support Gem Upgrades</div>
              ${p.skillAndSupportUpgrades.map((sk) => `
                <div class="build-item-row">
                  <div>
                    <strong>${esc(sk.skill)}:</strong> ${esc(sk.change)}
                    <div class="small muted">${esc(sk.why || '')}</div>
                  </div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Gem" data-tag="${esc(`${sk.skill}: ${sk.change}`)}" data-detail="${esc(sk.why || '')}">💬 Ask</button>
                </div>
              `).join('')}
            </div>
          `);
        }
      } else {
        if (a?.easyCrafts?.length) {
          sections.push(`
            <div class="build-card">
              <div class="build-card-title">⚒️ Instant Easy Craft &amp; Socket Checks</div>
              ${a.easyCrafts.map((c) => `
                <div class="build-item-row">
                  <div><strong>${esc(c.slot)}</strong> (${esc(c.itemName)}): ${esc(c.suggestions.join(' · '))}</div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-chip-type="Craft" data-tag="${esc(`Easy craft on ${c.slot}`)}">💬 Ask</button>
                </div>
              `).join('')}
            </div>
          `);
        }
        sections.push(`
          <div class="build-card" style="text-align:center;padding:14px;">
            <div class="small muted">Set your Budget above and click <strong>✨ Shop &amp; Generate Plan</strong> to search live PoE 2 Trade listings across <strong>Option A (1 Big Item)</strong>, <strong>Option B (Multi-Item Bundle)</strong>, <strong>Option C (Save Up)</strong>, and <strong>Option D (Off-Guide Value Pick)</strong> — every listing automatically simulated in your local Path of Building 2 engine!</div>
          </div>
        `);
      }

      mainCol.innerHTML = sections.join('');

      // SIDE MENU: Permanent Buffs, Tattoos & Swappable Runes/Soul Cores
      const sideParts = [];
      sideParts.push('<div class="build-card-title">★ Buffs, Tattoos &amp; Runes</div>');
      if (p?.buffsAndTattoos) {
        sideParts.push(`<div class="build-buff-ai-note small">${renderCleanMarkdown(p.buffsAndTattoos)}</div>`);
      }
      if (a?.runeRecs?.length) {
        sideParts.push(`
          <div class="build-side-group">
            <div class="small gold-text"><strong>Recommended Runes / Soul Cores</strong></div>
            ${a.runeRecs.map((r) => `<div class="small">• <strong>${esc(r.label)}</strong> — <span class="muted">${esc(r.reason)}</span></div>`).join('')}
          </div>
        `);
      }
      if (a?.tattooAdvice) {
        sideParts.push(`
          <div class="build-side-group">
            <div class="small gold-text"><strong>Act 4 Halls of the Dead Tattoos</strong></div>
            <div class="small">• Fire Shrine: ${esc(a.tattooAdvice.fire)}</div>
            <div class="small">• Cold Shrine: ${esc(a.tattooAdvice.cold)}</div>
            <div class="small">• Light Shrine: ${esc(a.tattooAdvice.lightning)}</div>
          </div>
        `);
      }
      for (const buff of a?.permanentBuffs || []) {
        sideParts.push(`
          <details class="build-buff-details">
            <summary>${esc(buff.name)} <span class="pill">${buff.swappable ? 'Swappable' : 'Permanent'}</span></summary>
            <div class="small muted" style="margin:3px 0;">${esc(buff.location)}</div>
            ${buff.options.map((o) => `<div class="small">• <strong>${esc(o.label)}</strong> — <span class="muted">${esc(o.note)}</span></div>`).join('')}
            <button class="btn btn-secondary btn-sm build-ask-trigger" style="margin-top:5px;" data-chip-type="Buff" data-tag="${esc(buff.name)}">💬 Attach to Coach</button>
          </details>
        `);
      }
      sideCol.innerHTML = sideParts.join('');

      mainCol.querySelectorAll('.build-trade-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (btn.dataset.url) openTradeListing(btn.dataset.url);
        });
      });
      mainCol.querySelectorAll('.build-copy-name-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const nm = btn.dataset.name || '';
          if (!nm) return;
          await api.copyClipboard(nm);
          showToast('Item Name Copied', `Press / in PoE 2 and Ctrl+V "${nm}" into the in-game Market.`);
        });
      });
      mainCol.querySelectorAll('.build-whisper-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const w = btn.dataset.whisper || '';
          if (!w) return;
          await api.copyClipboard(w);
          showToast('Trade Whisper Copied', 'Paste into PoE 2 chat (Enter → Ctrl+V) to whisper seller.');
        });
      });
      wireAskTriggers(mainCol);
      wireAskTriggers(sideCol);
    }

    function renderCoachChips() {
      const tray = $('build-coach-chips');
      if (!tray) return;
      updateChipBadge();
      if (!bState.attachments.length) {
        tray.classList.add('hidden');
        tray.innerHTML = '';
        return;
      }
      tray.classList.remove('hidden');
      tray.innerHTML = bState.attachments
        .map((c) => `
          <span class="coach-chip" title="${esc(c.detail || c.label)}">
            📎 <strong>${esc(c.type)}:</strong> ${esc(c.label)}
            <button data-remove-chip="${esc(c.id)}" title="Remove">✕</button>
          </span>
        `)
        .join('');
      tray.querySelectorAll('[data-remove-chip]').forEach((btn) => {
        btn.addEventListener('click', () => {
          bState.attachments = bState.attachments.filter((c) => c.id !== btn.dataset.removeChip);
          renderCoachChips();
        });
      });
    }

    function renderHistoryPanel() {
      const panel = $('build-history-panel');
      const countEl = $('build-history-count');
      const history = bState.memory?.recommendationHistory || [];
      const dreamNotes = bState.memory?.dreamNotes || [];
      if (countEl) countEl.textContent = String(history.length);
      if (!panel) return;
      panel.innerHTML = `
        <div class="small gold-text" style="margin-bottom:4px;"><strong>📜 Recommendation History (${history.length})</strong></div>
        ${history.length
          ? history.slice(0, 15).map((h) => `
              <div class="build-lab-row">
                <div class="small">
                  <span class="pill">${esc(h.kind)}</span>
                  <strong>${esc(h.summary)}</strong>
                  <span class="muted"> · ${new Date(h.at).toLocaleString()}</span>
                  ${h.detail ? `<div class="muted" style="font-size:10.5px;">${esc(h.detail)}</div>` : ''}
                </div>
              </div>
            `).join('')
          : '<div class="small muted">No saved recommendations yet — generate a Shopping Plan or chat with Build Coach!</div>'}
        ${dreamNotes.length ? `
          <div class="small gold-text" style="margin-top:8px;"><strong>🧠 Saved Player Memory Notes (${dreamNotes.length})</strong></div>
          <div class="small muted">${dreamNotes.map((n) => `• ${esc(n)}`).join('<br/>')}</div>
        ` : ''}
      `;
    }

    function renderCoachThread() {
      const thread = $('build-coach-thread');
      if (!thread) return;
      const msgs = bState.memory?.chatMessages || [];
      if (!msgs.length) {
        thread.innerHTML = `
          <div class="small muted" style="text-align:center;padding:18px;">
            Ask anything about your build — passive paths, support gem synergies, surviving bosses, crafting, or click <strong>💬 Ask</strong> on any card in <em>PoB2 Lab</em> or <em>Upgrade Shopper</em> to attach it here!<br/>
            <span style="opacity:0.85;">Backed by your real local Path of Building 2 calculator · Auto-escalates to deep reasoning for complex build questions.</span>
          </div>
        `;
        return;
      }

      thread.innerHTML = msgs
        .map((m, idx) => {
          if (m.role === 'user') {
            return `
              <div class="coach-msg user">
                <div class="coach-msg-meta"><strong>You</strong><span class="muted">${m.at ? new Date(m.at).toLocaleTimeString() : ''}</span></div>
                ${m.attachedLabels?.length ? `<div class="small gold-text" style="margin-bottom:3px;">📎 ${esc(m.attachedLabels.join(' · '))}</div>` : ''}
                <div>${esc(m.text)}</div>
              </div>
            `;
          }
          const clarifyHtml = Array.isArray(m.clarifyingQuestions) && m.clarifyingQuestions.length
            ? m.clarifyingQuestions.map((cq) => `
                <div class="coach-clarify-box">
                  <div class="small gold-text"><strong>Quick Question:</strong> ${esc(cq.question)}</div>
                  <div class="coach-quick-replies">
                    ${(cq.quickReplies || []).map((qr) => `
                      <button class="btn btn-secondary btn-sm coach-qr-btn" data-profile-key="${esc(cq.profileKey || '')}" data-reply="${esc(qr)}">${esc(qr)}</button>
                    `).join('')}
                  </div>
                </div>
              `).join('')
            : '';
          const codeHtml = m.pobShareCode
            ? `<div class="form-actions" style="margin-top:6px;"><button class="btn btn-primary btn-sm coach-copy-pob-btn" data-code="${esc(m.pobShareCode)}">📋 Copy Simulated PoB2 Tree Code</button></div>`
            : '';
          const rateHtml = m.answerId
            ? `
              <div class="form-actions" style="margin-top:6px;">
                <button class="btn btn-secondary btn-sm coach-rate-btn" data-ans-id="${esc(m.answerId)}" data-rating="up">👍 Helpful</button>
                <button class="btn btn-secondary btn-sm coach-rate-btn" data-ans-id="${esc(m.answerId)}" data-rating="down" data-msg-idx="${idx}">👎 Not Great</button>
                ${m.canRetrySmarter ? `<button class="btn btn-secondary btn-sm coach-retry-btn" data-msg-idx="${idx}">🧠 Retry with ${esc(m.smarterRetryLabel || 'Smarter AI')}</button>` : ''}
              </div>
            `
            : '';
          return `
            <div class="coach-msg assistant">
              <div class="coach-msg-meta">
                <strong class="gold-text">Build Coach · ${esc(m.modelLabel || 'AI')}</strong>
                <span class="muted">${m.at ? new Date(m.at).toLocaleTimeString() : ''}</span>
              </div>
              <div>${renderCleanMarkdown(m.text || '')}</div>
              ${codeHtml}
              ${clarifyHtml}
              ${rateHtml}
            </div>
          `;
        })
        .join('');

      thread.scrollTop = thread.scrollHeight;

      thread.querySelectorAll('.coach-qr-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const reply = btn.dataset.reply || '';
          const key = btn.dataset.profileKey || '';
          if (key === 'deathPattern') {
            bState.playstyle.deathPattern = reply;
            await persistMemoryPatch({ playstyle: bState.playstyle });
          } else if (key === 'farmingGoal') {
            bState.playstyle.farmingGoal = /boss/i.test(reply) ? 'bossing' : /mob|map/i.test(reply) ? 'mapping' : 'balanced';
            syncPlaystyleControlsFromState();
            await persistMemoryPatch({ playstyle: bState.playstyle });
          } else if (key === 'buttonComfort') {
            bState.playstyle.buttonComfort = /1|2|chill/i.test(reply) ? 'chill' : /combo|many/i.test(reply) ? 'combo' : 'medium';
            syncPlaystyleControlsFromState();
            await persistMemoryPatch({ playstyle: bState.playstyle });
          }
          if ($('build-ask-input')) $('build-ask-input').value = reply;
          handleBuildCoachSend();
        });
      });

      thread.querySelectorAll('.coach-copy-pob-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api.copyClipboard(btn.dataset.code || '');
          showToast('PoB2 Code Copied!', 'Paste into Path of Building 2 → Import/Export Build to preview.');
        });
      });

      thread.querySelectorAll('.coach-rate-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await hubFetch('/api/ask/rate', {
              method: 'POST',
              body: JSON.stringify({
                answerId: btn.dataset.ansId,
                rating: btn.dataset.rating,
                askedBy: state.clientConfig?.playerName || 'Exile',
                clientId: state.clientConfig?.clientId || null,
              }),
            });
            showToast('Rating Saved', btn.dataset.rating === 'up' ? 'Glad that helped!' : 'Thanks — click Retry for a deeper second opinion!');
          } catch {
            // ignore
          }
        });
      });

      thread.querySelectorAll('.coach-retry-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.msgIdx || -1);
          const msgsList = bState.memory?.chatMessages || [];
          let userMsg = '';
          for (let i = idx - 1; i >= 0; i--) {
            if (msgsList[i]?.role === 'user') { userMsg = msgsList[i].text; break; }
          }
          if (userMsg) {
            if ($('build-ask-input')) $('build-ask-input').value = userMsg;
            handleBuildCoachSend({ forceSmarter: true });
          }
        });
      });
    }

    function renderMiniPassiveTreeSvg() {
      const outline = bState.pobLab?.passiveTreeOutline || bState.scenarios?.passiveTreeOutline || bState.memory?.passiveTreeOutline || null;
      if (outline && Array.isArray(outline.points) && outline.points.length) {
        const pts = outline.points.slice(0, 350).map((pt) => ({
          x: Math.max(0, Math.min(100, Number(pt?.x) || 0)),
          y: Math.max(0, Math.min(100, Number(pt?.y) || 0)),
          k: ['k', 's', 'n', 'p'].includes(pt?.k) ? pt.k : 'p',
        }));
        const lines = (outline.edges || []).slice(0, 320).map((edge) => {
          const a = Number(edge?.[0]);
          const b = Number(edge?.[1]);
          const p1 = Number.isInteger(a) ? pts[a] : null;
          const p2 = Number.isInteger(b) ? pts[b] : null;
          if (!p1 || !p2) return '';
          return `<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="#d4a24c" stroke-opacity="0.48" stroke-width="0.9"/>`;
        }).join('');
        const dots = pts.map((pt) => {
          const r = pt.k === 'k' ? 2.8 : pt.k === 's' ? 2.6 : pt.k === 'n' ? 2.0 : 1.1;
          const fill = pt.k === 'k' ? '#ffcf5c' : pt.k === 's' ? '#66b3ff' : pt.k === 'n' ? '#f5d48e' : '#b89b63';
          return `<circle cx="${pt.x}" cy="${pt.y}" r="${r}" fill="${fill}"/>`;
        }).join('');
        return `<svg class="build-tree-svg" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet" aria-label="Allocated passive tree outline">${lines}${dots}</svg>`;
      }
      const nodeCount = Number(bState.build?.passiveNodeCount || (bState.build?.passiveNodes?.length || 0));
      return `<div class="build-tree-svg" style="display:flex;align-items:center;justify-content:center;padding:8px;text-align:center;font-size:10.5px;color:#b8afa0;">${nodeCount ? `${nodeCount} passive nodes allocated.<br/>Refresh PoB2 Lab once to draw tree shape.` : 'No passive tree outline yet.'}</div>`;
    }

    function renderCoachFreshnessBanner() {
      const box = $('build-coach-freshness-wrap');
      if (!box) return;
      if (!bState.build) {
        box.classList.add('hidden');
        return;
      }
      const importedAt = bState.build.importedAt ? new Date(bState.build.importedAt) : null;
      const liveLevel = Number(state.autoCharacter?.level || 0);
      const savedLevel = Number(bState.build.level || 0);
      const sameChar = !state.autoCharacter?.name || String(state.autoCharacter.name).toLowerCase() === String(bState.build.characterName || '').toLowerCase();
      const leveledUp = Boolean(sameChar && liveLevel > savedLevel && savedLevel > 0);
      const ageMs = importedAt ? Date.now() - importedAt.getTime() : 99999999;
      const recentlyConfirmed = bState.freshnessConfirmedAt && Date.now() - bState.freshnessConfirmedAt < 30 * 60 * 1000 && !leveledUp;
      if (recentlyConfirmed) {
        box.classList.add('hidden');
        return;
      }

      box.classList.remove('hidden');
      box.classList.toggle('stale-alert', leveledUp || ageMs > 4 * 60 * 60 * 1000);
      const timeLabel = importedAt ? importedAt.toLocaleString() : 'Unknown time';

      const gearItems = Object.entries(bState.build.equippedItems || {})
        .filter(([, it]) => it && (it.name || it.baseType))
        .slice(0, 12)
        .map(([slot, it]) => `<div><span class="muted">${esc(slot)}:</span> <strong>${esc(it.name || it.baseType)}</strong></div>`)
        .join('') || '<div class="muted">No gear imported.</div>';

      const skillsHtml = (bState.build.skills || [])
        .filter((sk) => sk.activeSkill?.name)
        .slice(0, 8)
        .map((sk) => {
          const sups = (sk.supports || []).map((s) => s.name).filter(Boolean).join(', ');
          return `<div><strong>${esc(sk.activeSkill.name)}</strong>${sups ? ` <span class="muted">(${esc(sups)})</span>` : ''}</div>`;
        })
        .join('') || '<div class="muted">No skills imported.</div>';

      box.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div class="small">
            ${leveledUp
              ? `<strong style="color:#fca5a5;">⚠ You're Level ${liveLevel} now, but your saved build is Level ${savedLevel}!</strong> `
              : `<strong class="gold-text">Quick Check Before Asking:</strong> `}
            Saved build is from <strong>${esc(timeLabel)}</strong>. Changed any gear, skills, or passives since then?
          </div>
          <div class="form-actions">
            <button id="build-fresh-update-btn" class="btn btn-primary btn-sm">Update Character Sheet (Opens PoB)</button>
            <button id="build-fresh-ok-btn" class="btn btn-secondary btn-sm">Looks Up to Date</button>
          </div>
        </div>
        <details style="margin-top:6px;">
          <summary class="small gold-text" style="cursor:pointer;">Not sure? Peek at your saved gear, skills &amp; passive tree outline ▾</summary>
          <div class="build-peek-grid small">
            <div><div class="gold-text" style="font-weight:700;margin-bottom:3px;">Equipped Gear</div>${gearItems}</div>
            <div><div class="gold-text" style="font-weight:700;margin-bottom:3px;">Skills &amp; Supports</div>${skillsHtml}</div>
            <div>
              <div class="gold-text" style="font-weight:700;margin-bottom:3px;">Passive Tree Outline (${bState.build.passiveNodeCount || 0} pts)</div>
              ${renderMiniPassiveTreeSvg()}
            </div>
          </div>
        </details>
      `;

      $('build-fresh-update-btn')?.addEventListener('click', () => {
        $('build-smart-pob-btn')?.click();
      });
      $('build-fresh-ok-btn')?.addEventListener('click', () => {
        bState.freshnessConfirmedAt = Date.now();
        box.classList.add('hidden');
      });
    }

    async function handleGoalQuickAction(goal) {
      if (!bState.build) {
        showToast('Import Character First', 'Import your character from Path of Building 2 to get tailored recommendations.');
        return;
      }
      if (bState.loadingGoal) return;
      const box = $('build-goal-result');
      const budgetText = $('build-goal-budget-input')?.value.trim() || getEffectiveBudget();
      const goalMode = $('build-goal-mode-select')?.value || '';
      bState.loadingGoal = true;
      if (box) {
        box.classList.remove('hidden');
        box.innerHTML = '<div class="small gold-text">⚙️ Reviewing your PoB2 Lab &amp; Upgrade Shopper options...</div>';
      }

      try {
        const res = await hubFetch('/api/build/goal-triage', {
          method: 'POST',
          body: JSON.stringify({
            askedBy: state.clientConfig?.playerName || 'Exile',
            clientId: state.clientConfig?.clientId || null,
            goal,
            mode: goalMode,
            budgetText,
            build: stripRawXml(bState.build),
            pobLab: bState.pobLab,
            shopperPlan: bState.aiPlan,
            playstyle: bState.playstyle,
            league: getCurrentLeague(),
          }),
        });
        bState.goalResult = res;
        renderGoalQuickResult(res, goal, budgetText);
      } catch (err) {
        if (box) {
          box.innerHTML = `<div class="small" style="color:#fca5a5;">Could not run quick triage: ${esc(err.message)}</div>`;
        }
      } finally {
        bState.loadingGoal = false;
      }
    }

    function renderGoalQuickResult(res, goal, budgetText) {
      const box = $('build-goal-result');
      if (!box || !res) return;
      const recs = Array.isArray(res.recommendations) ? res.recommendations : [];
      box.classList.remove('hidden');
      box.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
          <div class="small"><strong class="gold-text">⚡ ${esc(res.headline || 'Best immediate moves:')}</strong> <span class="muted">(${esc(res.modelLabel || 'Triage')})</span></div>
          <button id="build-goal-close-btn" class="icon-btn small-close" title="Close">✕</button>
        </div>
        ${recs.map((r) => `
          <div class="build-goal-item">
            <div class="small">
              <span class="pill">${esc(r.source || 'PoB2 Lab')}</span>
              <strong>${esc(r.title)}</strong>
              <div class="muted" style="font-size:10.5px;">${esc(r.detail || '')}</div>
            </div>
            <button class="btn btn-secondary btn-sm build-goal-jump-btn" data-tab="${esc(r.actionTab || 'lab')}">View in ${r.actionTab === 'shopper' ? 'Shopper' : 'PoB2 Lab'} →</button>
          </div>
        `).join('')}
        <div class="form-actions" style="margin-top:6px;justify-content:space-between;align-items:center;">
          <span class="muted small">If those don't sound right, tell Build Coach what's happening for a deeper look:</span>
          <button id="build-goal-escalate-btn" class="btn btn-primary btn-sm">💬 Ask Build Coach Instead</button>
        </div>
      `;

      $('build-goal-close-btn')?.addEventListener('click', () => box.classList.add('hidden'));
      box.querySelectorAll('.build-goal-jump-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tab = btn.dataset.tab === 'shopper' ? 'shopper' : 'lab';
          if (tab === 'shopper' && goal === 'budget' && budgetText) {
            bState.customBudget = budgetText;
            if ($('build-custom-budget-input')) $('build-custom-budget-input').value = budgetText;
          }
          switchSubTab(tab);
        });
      });
      $('build-goal-escalate-btn')?.addEventListener('click', () => {
        switchSubTab('coach');
        const inp = $('build-ask-input');
        if (inp) {
          inp.value = res.coachPromptSuggestion || '';
          inp.focus();
        }
      });
    }

    function renderAll() {
      renderCharacterSummary();
      renderLabView();
      renderInstantAnalysisAndPlan();
      renderCoachFreshnessBanner();
      renderCoachChips();
      renderHistoryPanel();
      renderCoachThread();
    }

    async function simulatePlanLiveListingsInLocalPob(plan) {
      if (!plan?.shoppingOptions || !bState.build?.rawXml || !bState.engineStatus?.available || !api.pobEngineSimulateItem) {
        return;
      }
      bState.bundleSimB = null;
      const opts = plan.shoppingOptions;
      const optionBItemsForBundle = [];

      for (const k of ['A', 'B', 'C', 'D']) {
        const opt = opts[k];
        if (!opt || !Array.isArray(opt.items)) continue;
        for (const item of opt.items) {
          const listings = Array.isArray(item.liveListings) ? item.liveListings : [];
          for (let i = 0; i < Math.min(listings.length, 2); i++) {
            const l = listings[i];
            if (!l.rawItemText) continue;
            try {
              const sim = await api.pobEngineSimulateItem({
                characterName: bState.build.characterName,
                rawXml: bState.build.rawXml,
                slot: item.slot || '',
                itemText: l.rawItemText,
                waystoneTier: bState.playstyle.waystoneTier,
                farmingGoal: bState.playstyle.farmingGoal,
              });
              if (sim?.ok) {
                l.pobSim = sim;
                if (k === 'B' && i === 0) {
                  optionBItemsForBundle.push({ slot: item.slot || '', itemText: l.rawItemText });
                }
              }
            } catch {
              // ignore individual sim errors
            }
          }
        }
      }

      if (optionBItemsForBundle.length >= 2 && api.pobEngineSimulateBundle) {
        try {
          bState.bundleSimB = await api.pobEngineSimulateBundle({
            characterName: bState.build.characterName,
            rawXml: bState.build.rawXml,
            items: optionBItemsForBundle,
            waystoneTier: bState.playstyle.waystoneTier,
            farmingGoal: bState.playstyle.farmingGoal,
          });
        } catch {
          // ignore
        }
      }
    }

    async function handleSaveTargetBuild() {
      const raw = $('build-target-input')?.value.trim() || '';
      const st = $('build-advisor-status');
      if (!raw) {
        bState.targetBuildInput = '';
        bState.targetBuildLabel = '';
        if (bState.build) {
          bState.build.targetBuildInput = '';
          bState.build.targetBuildLabel = '';
          await api.pobSaveBuild(bState.build);
        }
        syncTargetUi();
        return;
      }
      st.textContent = 'Reading your Build Guide link / Target PoB2 code...';
      st.classList.remove('hidden');
      try {
        const res = await hubFetch('/api/build/target', {
          method: 'POST',
          body: JSON.stringify({ input: raw }),
        });
        bState.targetBuildInput = raw;
        bState.targetBuildLabel = res?.target?.label || raw.slice(0, 60);
        if (bState.build) {
          bState.build.targetBuildInput = bState.targetBuildInput;
          bState.build.targetBuildLabel = bState.targetBuildLabel;
          await api.pobSaveBuild(bState.build);
        }
        syncTargetUi();
        st.textContent = `✓ Linked Target Build: ${bState.targetBuildLabel}`;
      } catch (err) {
        st.textContent = `Could not read target guide/PoB: ${err.message}`;
      }
    }

    async function handleGeneratePlan() {
      if (!bState.build || bState.loadingPlan) return;
      bState.loadingPlan = true;
      switchSubTab('shopper');
      const btn = $('build-generate-btn');
      const st = $('build-advisor-status');
      const effBudget = getEffectiveBudget();
      const targetInput = $('build-target-input')?.value.trim() || bState.targetBuildInput || '';

      btn.disabled = true;
      st.textContent = `Analyzing your PoB2 math & searching live PoE 2 Trade listings for ${effBudget} (Options A, B, C & D)...`;
      st.classList.remove('hidden');
      try {
        const res = await hubFetch('/api/build/advise', {
          method: 'POST',
          body: JSON.stringify({
            askedBy: state.clientConfig?.playerName || 'Exile',
            clientId: state.clientConfig?.clientId || null,
            build: stripRawXml(bState.build),
            pobLab: bState.pobLab,
            playstyle: bState.playstyle,
            focusTick: bState.playstyle.focusTick,
            budget: effBudget,
            league: getCurrentLeague(),
            targetBuildInput: targetInput,
          }),
        });
        bState.analysis = res.analysis || bState.analysis;
        bState.aiPlan = res.plan || null;
        bState.aiModelLabel = res.modelLabel || '';
        bState.aiSources = res.sources || [];
        if (res.targetBuildInfo?.label) {
          bState.targetBuildInput = targetInput;
          bState.targetBuildLabel = res.targetBuildInfo.label;
          bState.build.targetBuildInput = targetInput;
          bState.build.targetBuildLabel = res.targetBuildInfo.label;
          await api.pobSaveBuild(bState.build);
          syncTargetUi();
        }
        if (bState.aiPlan && bState.build.rawXml && bState.engineStatus?.available) {
          st.textContent = '⚙️ Running real local Path of Building 2 simulations on live Trade listings...';
          await simulatePlanLiveListingsInLocalPob(bState.aiPlan);
        }
        if (bState.aiPlan) {
          const recKey = String(bState.aiPlan.recommendedOption || 'A').toUpperCase();
          const recTitle = bState.aiPlan.shoppingOptions?.[recKey]?.title || bState.aiPlan.summary || 'Upgrade Plan';
          await addRecommendationHistory({
            kind: `Shop (${effBudget})`,
            summary: `Recommended Option ${recKey}: ${recTitle}`,
            detail: bState.aiPlan.recommendedReason || bState.aiPlan.summary || '',
          });
        }
        renderAll();
        st.classList.add('hidden');
      } catch (err) {
        st.textContent = `Could not generate plan: ${err.message}`;
      } finally {
        bState.loadingPlan = false;
        btn.disabled = false;
      }
    }

    async function runDreamConsolidation({ clearAfter = true } = {}) {
      if (!bState.build) return;
      const msgs = bState.memory?.chatMessages || [];
      if (!msgs.length) return;
      try {
        const res = await hubFetch('/api/build/dream', {
          method: 'POST',
          body: JSON.stringify({
            characterName: bState.build.characterName,
            existingNotes: bState.memory?.dreamNotes || [],
            chatMessages: msgs,
            playstyle: bState.playstyle,
          }),
        });
        if (res?.ok) {
          await persistMemoryPatch({
            dreamNotes: res.dreamNotes || bState.memory?.dreamNotes || [],
            chatMessages: clearAfter ? [] : msgs.slice(-4),
          });
          renderCoachThread();
          showToast('Player Memory Consolidated', 'Saved your preferences & build decisions for future chats!');
        }
      } catch {
        // non-fatal
      }
    }

    async function handleBuildCoachSend({ forceSmarter = false } = {}) {
      const input = $('build-ask-input');
      const q = input?.value.trim() || '';
      if (!bState.build || !q || bState.loadingChat) return;
      bState.loadingChat = true;
      const sendBtn = $('build-ask-send-btn');
      const traceEl = $('build-coach-live-trace');
      sendBtn.disabled = true;

      const attachedNow = [...bState.attachments];
      const attachedLabels = attachedNow.map((a) => `${a.type}: ${a.label}`);
      const msgs = [...(bState.memory?.chatMessages || [])];
      if (!forceSmarter) {
        msgs.push({ role: 'user', text: q, attachedLabels, at: new Date().toISOString() });
        bState.attachments = [];
        input.value = '';
        await persistMemoryPatch({ chatMessages: msgs });
        renderCoachChips();
        renderCoachThread();
      } else {
        input.value = '';
      }

      traceEl.textContent = forceSmarter
        ? '🧠 Escalating to deeper reasoning model with your live PoB2 math...'
        : '⚙️ Checking your local PoB2 Lab calculations & preparing thorough build advice...';
      traceEl.classList.remove('hidden');

      try {
        const basePayload = {
          askedBy: state.clientConfig?.playerName || 'Exile',
          clientId: state.clientConfig?.clientId || null,
          build: stripRawXml(bState.build),
          pobLab: bState.pobLab,
          playstyle: bState.playstyle,
          dreamNotes: bState.memory?.dreamNotes || [],
          attachments: attachedNow,
          history: msgs.slice(-10),
          question: q,
          focusTick: bState.playstyle.focusTick,
          budget: getEffectiveBudget(),
          league: getCurrentLeague(),
          forceSmarter,
        };

        let res = await hubFetch('/api/build/chat', {
          method: 'POST',
          body: JSON.stringify(basePayload),
        });

        let latestShareCode = '';
        // If AI requested on-demand local PoB2 simulations, run them locally in milliseconds & feed verified numbers right back!
        if (Array.isArray(res?.simRequests) && res.simRequests.length && bState.build.rawXml && bState.engineStatus?.available) {
          traceEl.textContent = `⚙️ Running ${res.simRequests.length} custom Path of Building 2 simulation${res.simRequests.length > 1 ? 's' : ''} locally...`;
          const simResults = [];
          for (const sr of res.simRequests.slice(0, 3)) {
            try {
              const sim = sr.kind === 'item' && sr.itemText
                ? await api.pobEngineSimulateItem({
                    characterName: bState.build.characterName,
                    rawXml: bState.build.rawXml,
                    slot: sr.slot || '',
                    itemText: sr.itemText,
                    waystoneTier: bState.playstyle.waystoneTier,
                    farmingGoal: bState.playstyle.farmingGoal,
                  })
                : await api.pobEngineSimulateWhatIf({
                    characterName: bState.build.characterName,
                    rawXml: bState.build.rawXml,
                    addNodeNames: sr.addNodeNames || [],
                    removeNodeNames: sr.removeNodeNames || [],
                    slot: sr.slot || '',
                    itemText: sr.itemText || '',
                    exportCode: Boolean(sr.exportCode),
                    waystoneTier: bState.playstyle.waystoneTier,
                    farmingGoal: bState.playstyle.farmingGoal,
                  });
              if (sim?.pobShareCode) latestShareCode = sim.pobShareCode;
              // Never upload reversible full-build share code back to the server — keep it 100% local!
              const safeSim = { ...sim };
              delete safeSim.pobShareCode;
              simResults.push({ label: sr.label || sr.kind, ...safeSim });
            } catch (simErr) {
              simResults.push({ label: sr.label || sr.kind, ok: false, error: simErr.message });
            }
          }
          traceEl.textContent = '🧠 Synthesizing final answer with verified local PoB2 simulation numbers...';
          res = await hubFetch('/api/build/chat', {
            method: 'POST',
            body: JSON.stringify({
              ...basePayload,
              simulationResults: simResults,
              isSimFollowup: true,
              simFollowupToken: res.simFollowupToken || '',
            }),
          });
        }

        if (res?.playstylePatch) {
          bState.playstyle = { ...bState.playstyle, ...res.playstylePatch };
          syncPlaystyleControlsFromState();
        }

        msgs.push({
          role: 'assistant',
          text: res.answer || '',
          modelLabel: res.modelLabel || 'Build Coach',
          answerId: res.answerId || null,
          canRetrySmarter: Boolean(res.canRetrySmarter),
          smarterRetryLabel: res.smarterRetryLabel || 'Smarter AI',
          clarifyingQuestions: res.clarifyingQuestions || [],
          pobShareCode: latestShareCode || '',
          at: new Date().toISOString(),
        });

        await persistMemoryPatch({
          playstyle: bState.playstyle,
          chatMessages: msgs,
        });

        if (res.recommendationSummary) {
          await addRecommendationHistory({
            kind: res.escalated ? 'Coach (Deep)' : 'Coach',
            summary: res.recommendationSummary,
            detail: q.slice(0, 140),
          });
        }

        renderCoachThread();
        traceEl.classList.add('hidden');

        // Auto Mini-Dreamer rollover when chat gets long (keeps token costs low & memory sharp!)
        if (msgs.length >= 16) {
          runDreamConsolidation({ clearAfter: false });
        }
      } catch (err) {
        traceEl.textContent = `Error: ${err.message}`;
      } finally {
        bState.loadingChat = false;
        sendBtn.disabled = false;
      }
    }

    function wireEvents() {
      document.querySelectorAll('.build-subtab-btn').forEach((btn) => {
        btn.addEventListener('click', () => switchSubTab(btn.dataset.bsub));
      });

      $('build-smart-pob-btn')?.addEventListener('click', async () => {
        const st = $('build-pob-progress');
        st.textContent = 'Opening Path of Building... Open and click on your PoB window if the overlay guide does not appear.';
        st.classList.remove('hidden');
        const res = await api.pobSmartAction(getActiveCharHint());
        if (!res?.ok && res?.error) {
          st.textContent = `PoB2 Helper: ${res.error}`;
        }
        await refreshStatus();
      });

      $('build-paste-toggle-btn')?.addEventListener('click', () => {
        $('build-paste-box')?.classList.toggle('hidden');
      });

      $('build-paste-import-btn')?.addEventListener('click', async () => {
        const raw = $('build-paste-input').value.trim();
        if (!raw) return;
        const st = $('build-pob-progress');
        st.textContent = 'Decoding Path of Building 2 code...';
        st.classList.remove('hidden');
        const res = await api.pobParseCode({
          code: raw,
          characterName: getActiveCharHint(),
          focusTick: bState.playstyle.focusTick,
          budget: getEffectiveBudget(),
          league: getCurrentLeague(),
        });
        if (!res?.ok) {
          st.textContent = res?.error || 'Could not decode that PoB2 code.';
          return;
        }
        if (bState.targetBuildInput) {
          res.build.targetBuildInput = bState.targetBuildInput;
          res.build.targetBuildLabel = bState.targetBuildLabel;
          await api.pobSaveBuild(res.build);
        }
        bState.build = res.build;
        bState.analysis = res.analysis;
        bState.aiPlan = null;
        bState.pobLab = null;
        if (api.pobLoadMemory) bState.memory = await api.pobLoadMemory(res.build.characterName);
        $('build-paste-input').value = '';
        $('build-paste-box').classList.add('hidden');
        st.textContent = `✅ Loaded ${res.build.characterName}! Running local PoB2 Lab...`;
        renderAll();
        await refreshStatus();
        runLocalPobLab({ forceRefreshAnoints: false });
      });

      $('build-target-save-btn')?.addEventListener('click', handleSaveTargetBuild);
      $('build-target-clear-btn')?.addEventListener('click', async () => {
        if ($('build-target-input')) $('build-target-input').value = '';
        await handleSaveTargetBuild();
      });

      $('build-quick-slot-toggle-btn')?.addEventListener('click', () => {
        $('build-quick-swap-box')?.classList.toggle('hidden');
      });

      $('build-quick-slot-apply-btn')?.addEventListener('click', async () => {
        if (!bState.build) {
          showToast('Build Advisor', 'Import your character first before quick-swapping a single slot.');
          return;
        }
        const slot = $('build-quick-slot-select').value;
        const text = $('build-quick-slot-text').value.trim() || (await api.readClipboard());
        if (!text) return;
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const name = lines.find((l) => !/^Item Class|^Rarity|^---/.test(l)) || 'Updated Item';
        const mods = lines.filter((l) => /[+\d%]/.test(l) && !/^Item Level|^Requires|^Quality|^Armour|^Evasion|^Energy Shield/.test(l));
        bState.build.equipped = bState.build.equipped || {};
        bState.build.equipped[slot] = {
          slot,
          rarity: /Unique/i.test(text) ? 'Unique' : 'Rare',
          name,
          baseType: name,
          itemLevel: Number((text.match(/Item Level:\s*(\d+)/i) || [])[1] || 0) || null,
          quality: Number((text.match(/Quality:\s*\+?(\d+)/i) || [])[1] || 0),
          mods,
          openSlots: Math.max(0, 6 - mods.length),
          runes: [],
          corrupted: /\bCorrupted\b/i.test(text),
        };
        bState.build.importedAt = new Date().toISOString();
        const saved = await api.pobSaveBuild(bState.build);
        if (saved?.analysis) bState.analysis = saved.analysis;
        bState.aiPlan = null;
        $('build-quick-slot-text').value = '';
        $('build-quick-swap-box').classList.add('hidden');
        showToast('Gear Slot Updated', `${slot} → ${name}`);
        renderAll();
      });

      $('build-quick-skill-apply-btn')?.addEventListener('click', async () => {
        if (!bState.build) {
          showToast('Build Advisor', 'Import your character first before adding a skill.');
          return;
        }
        const skillName = $('build-quick-skill-name').value.trim();
        const supportsRaw = $('build-quick-skill-supports').value.trim();
        if (!skillName) return;
        const supports = supportsRaw
          ? supportsRaw.split(',').map((s) => s.trim()).filter(Boolean).map((name) => ({
              name, level: 1, quality: 0, enabled: true, isSupport: true,
            }))
          : [];
        bState.build.skills = bState.build.skills || [];
        const existingIdx = bState.build.skills.findIndex(
          (sk) => sk.activeSkill?.name?.toLowerCase() === skillName.toLowerCase()
        );
        const group = {
          index: existingIdx >= 0 ? existingIdx + 1 : bState.build.skills.length + 1,
          label: skillName,
          slot: '',
          enabled: true,
          activeSkill: { name: skillName, level: bState.build.level ? Math.min(20, Math.max(1, Math.floor(bState.build.level / 4))) : 1, quality: 0, enabled: true, isSupport: false },
          supports,
          gems: [{ name: skillName, enabled: true }, ...supports],
        };
        if (existingIdx >= 0) bState.build.skills[existingIdx] = group;
        else bState.build.skills.unshift(group);
        bState.build.importedAt = new Date().toISOString();
        const saved = await api.pobSaveBuild(bState.build);
        if (saved?.analysis) bState.analysis = saved.analysis;
        bState.aiPlan = null;
        $('build-quick-skill-name').value = '';
        $('build-quick-skill-supports').value = '';
        $('build-quick-swap-box').classList.add('hidden');
        showToast('Recent Skill Updated', `${skillName}${supports.length ? ` (${supports.length} supports)` : ''}`);
        renderAll();
      });

      // Playstyle Controls + Optional Slider
      $('build-waystone-select')?.addEventListener('change', async (e) => {
        bState.playstyle.waystoneTier = e.target.value || 'auto';
        await persistMemoryPatch({ playstyle: bState.playstyle });
        runLocalPobLab({ forceRefreshAnoints: false });
      });
      $('build-goal-select')?.addEventListener('change', async (e) => {
        bState.playstyle.farmingGoal = e.target.value || 'balanced';
        await persistMemoryPatch({ playstyle: bState.playstyle });
        runLocalPobLab({ forceRefreshAnoints: false });
      });
      $('build-buttons-select')?.addEventListener('change', async (e) => {
        bState.playstyle.buttonComfort = e.target.value || 'medium';
        await persistMemoryPatch({ playstyle: bState.playstyle });
      });
      $('build-slider-auto-chk')?.addEventListener('change', async (e) => {
        bState.playstyle.sliderMode = e.target.checked ? 'auto' : 'manual';
        syncPlaystyleControlsFromState();
        await persistMemoryPatch({ playstyle: bState.playstyle });
      });
      $('build-focus-slider')?.addEventListener('input', (e) => {
        bState.playstyle.focusTick = Number(e.target.value || 4);
        bState.playstyle.sliderMode = 'manual';
        syncPlaystyleControlsFromState();
      });
      $('build-focus-slider')?.addEventListener('change', async () => {
        await persistMemoryPatch({ playstyle: bState.playstyle });
        runLocalPobLab({ forceRefreshAnoints: false });
      });
      $('build-budget-select')?.addEventListener('change', (e) => {
        bState.budget = e.target.value || '1-5 div';
      });
      $('build-custom-budget-input')?.addEventListener('input', (e) => {
        bState.customBudget = e.target.value || '';
      });

      $('build-generate-btn')?.addEventListener('click', handleGeneratePlan);
      $('build-lab-refresh-btn')?.addEventListener('click', () => runLocalPobLab({ forceRefreshAnoints: false, isAuto: false }));
      $('build-lab-cancel-btn')?.addEventListener('click', async () => {
        if (api.pobEngineCancel) await api.pobEngineCancel();
      });
      $('build-lab-anoint-refresh-btn')?.addEventListener('click', () => runLocalPobLab({ forceRefreshAnoints: true, isAuto: false }));
      $('build-pob-locate-btn')?.addEventListener('click', async () => {
        if (!api.pobPickCustomDir) return;
        const res = await api.pobPickCustomDir();
        if (res?.ok) {
          showToast('PoB2 Folder Linked!', res.dir);
          await refreshStatus();
          if (bState.build?.rawXml) runLocalPobLab({ forceRefreshAnoints: false, isAuto: false });
        } else if (res?.error) {
          showToast('Invalid Folder', res.error);
        }
      });
      document.querySelectorAll('.build-goal-quick-btn').forEach((btn) => {
        btn.addEventListener('click', () => handleGoalQuickAction(btn.dataset.goal || 'dying'));
      });

      // Build Coach Controls
      $('build-ask-send-btn')?.addEventListener('click', () => handleBuildCoachSend());
      $('build-ask-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          handleBuildCoachSend();
        }
      });

      document.querySelectorAll('.build-starter-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const inp = $('build-ask-input');
          if (inp) {
            inp.value = btn.dataset.prompt || '';
            inp.focus();
          }
        });
      });

      $('build-coach-attach-clip-btn')?.addEventListener('click', async () => {
        const text = (await api.readClipboard?.()) || '';
        if (!text || !/Rarity:/i.test(text)) {
          showToast('Copy an Item First', 'Hover any item in PoE 2 (or click Copy on Trade) and press Ctrl+C, then click Attach!');
          return;
        }
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const label = lines.find((l) => !/^Item Class|^Rarity|^---/.test(l)) || 'Copied Item';
        let detail = '';
        if (bState.build?.rawXml && bState.engineStatus?.available && api.pobEngineSimulateItem) {
          const sim = await api.pobEngineSimulateItem({
            characterName: bState.build.characterName,
            rawXml: bState.build.rawXml,
            itemText: text,
            waystoneTier: bState.playstyle.waystoneTier,
            farmingGoal: bState.playstyle.farmingGoal,
          });
          if (sim?.ok) {
            detail = `PoB2 Sim (${sim.slot}): ${fmtDelta(sim.dpsDeltaPct)} DPS, ${fmtDelta(sim.ehpDeltaPct)} EHP${sim.warnings?.length ? ` | ⚠ ${sim.warnings.join('; ')}` : ''}`;
            showToast('Item Attached with PoB2 Preview!', detail);
          }
        }
        attachChipToCoach({ type: 'Copied Item', label, detail, itemText: text }, { jumpToCoach: true });
      });

      $('build-coach-history-toggle-btn')?.addEventListener('click', () => {
        $('build-history-panel')?.classList.toggle('hidden');
        renderHistoryPanel();
      });

      $('build-coach-dream-btn')?.addEventListener('click', () => runDreamConsolidation({ clearAfter: true }));
      $('build-coach-clear-btn')?.addEventListener('click', async () => {
        await persistMemoryPatch({ chatMessages: [] });
        renderCoachThread();
      });

      api.onPobInstallProgress?.((data) => {
        const st = $('build-pob-progress');
        if (!st) return;
        st.textContent = data?.message || '';
        st.classList.remove('hidden');
      });

      api.onPobImported?.(async (data) => {
        if (data?.build) {
          if (bState.targetBuildInput) {
            data.build.targetBuildInput = bState.targetBuildInput;
            data.build.targetBuildLabel = bState.targetBuildLabel;
            await api.pobSaveBuild(data.build);
          }
          bState.build = data.build;
          bState.analysis = data.analysis || null;
          bState.aiPlan = null;
          bState.pobLab = null;
          bState.goalResult = null;
          bState.freshnessConfirmedAt = Date.now();
          $('build-goal-result')?.classList.add('hidden');
          if (api.pobLoadMemory) bState.memory = await api.pobLoadMemory(data.build.characterName);
          const st = $('build-pob-progress');
          if (st) {
            st.textContent = data.message || `✅ Imported ${data.build.characterName}!`;
            st.classList.remove('hidden');
          }
          renderAll();
          await refreshStatus();
          showToast('Character Imported from PoB2!', `${data.build.characterName} · Syncing local PoB2 Lab...`);
          runLocalPobLab({ forceRefreshAnoints: false, isAuto: true });
        }
      });
    }

    return {
      init() {
        wireEvents();
        refreshTradeBrowserLabel();
        refreshStatus();
        loadSavedBuildIfAny();
      },
      onTabOpened() {
        refreshTradeBrowserLabel();
        refreshStatus();
        renderCoachFreshnessBanner();
        if (!bState.build) loadSavedBuildIfAny();
      },
      onZoneChanged(zoneName) {
        if (bState.labDeferredUntilTown && isTownZoneName(zoneName) && bState.build?.rawXml && bState.engineStatus?.available) {
          runLocalPobLab({ forceRefreshAnoints: false, isAuto: true });
        }
      },
      onCharacterChanged(ch) {
        const nextName = String(ch?.name || '').trim();
        if (!nextName) return;
        if (bState.build && bState.build.characterName.toLowerCase() !== nextName.toLowerCase()) {
          bState.aiPlan = null;
          bState.pobLab = null;
          bState.scenarios = null;
          bState.attachments = [];
          bState.freshnessConfirmedAt = 0;
          loadSavedBuildIfAny();
        } else {
          renderCoachFreshnessBanner();
          if ((state.clientConfig?.pobLabAutoMode || 'town') === 'periodic' && bState.build?.rawXml && bState.engineStatus?.available) {
            runLocalPobLab({ forceRefreshAnoints: false, isAuto: true });
          }
        }
      },
    };
  }

  window.createBuildAdvisor = createBuildAdvisor;
})();
