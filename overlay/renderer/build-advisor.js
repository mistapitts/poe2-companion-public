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

  function createBuildAdvisor({ api, state, hubFetch, showCornerAnswer, showToast, renderCleanMarkdown }) {
    const $ = (id) => document.getElementById(id);

    const bState = {
      status: null,
      build: null,
      analysis: null,
      targetBuildInput: '',
      targetBuildLabel: '',
      aiPlan: null,
      aiModelLabel: '',
      aiSources: [],
      focusTick: 4,
      budget: '1-5 div',
      customBudget: '',
      taggedRec: '',
      loadingPlan: false,
      loadingAsk: false,
    };

    function getActiveCharHint() {
      return state.autoCharacter?.name || state.clientConfig?.playerName || '';
    }

    function getEffectiveBudget() {
      const custom = String(bState.customBudget || '').trim();
      return custom || bState.budget || '1-5 div';
    }

    async function refreshStatus() {
      if (!api.pobGetStatus) return;
      try {
        bState.status = await api.pobGetStatus(getActiveCharHint());
        const btn = $('build-smart-pob-btn');
        if (btn && bState.status) {
          btn.textContent = bState.status.buttonLabel;
        }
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

    async function loadSavedBuildIfAny() {
      if (!api.pobLoadBuild) return;
      try {
        const res = await api.pobLoadBuild(getActiveCharHint());
        if (res?.build) {
          bState.build = res.build;
          bState.analysis = res.analysis;
          bState.targetBuildInput = res.build.targetBuildInput || '';
          bState.targetBuildLabel = res.build.targetBuildLabel || '';
          syncTargetUi();
          renderAll();
        }
      } catch {
        // ignore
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

    function openAskAboutBox(tagLabel) {
      bState.taggedRec = tagLabel || '';
      const box = $('build-ask-box');
      if (!box) return;
      box.classList.remove('hidden');
      $('build-ask-tag').textContent = tagLabel ? `Asking about: ${tagLabel}` : 'Ask anything about your build';
      const input = $('build-ask-input');
      input.placeholder = tagLabel
        ? `e.g., How will lightning damage do against me if I swap to ${tagLabel}?`
        : 'e.g., Should I buy Option A now or save up for Option C?';
      input.focus();
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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
      const s = b.stats || {};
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
            <span class="pill">${b.passiveNodeCount || 0} Passive Nodes</span>
          </div>
          <span class="muted small">Updated: ${esc(importedAgo)}</span>
        </div>
        <div class="build-stat-grid">
          <span class="stat-chip">DPS: <strong>${fmtNum(s.combinedDps)}</strong></span>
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

    function renderLiveListingRow(l) {
      const typeBadge = l.isInstantBuyout
        ? `<span class="pill trade-instant">⚡ Instant Buyout${l.goldFee ? ` · ${fmtNum(l.goldFee)}g` : ''}</span>`
        : `<span class="pill trade-stash">💬 Stash Tab</span>`;
      const actionBtn = l.isInstantBuyout
        ? `<button class="btn btn-primary btn-sm build-trade-btn" data-url="${esc(l.tradeUrl)}">🏠 Travel to Hideout ↗</button>`
        : l.whisper
          ? `<button class="btn btn-primary btn-sm build-whisper-btn" data-whisper="${esc(l.whisper)}">💬 Whisper Seller</button>`
          : `<button class="btn btn-secondary btn-sm build-trade-btn" data-url="${esc(l.tradeUrl)}">Open Listing ↗</button>`;
      const modsLine = (l.explicitMods || []).slice(0, 4).join(' · ');

      return `
        <div class="build-live-listing">
          <div class="build-live-top">
            <div>
              <strong class="gold-text">${esc(l.priceText)}</strong>
              <span class="small">${esc(l.itemName)}</span>
              ${l.ilvl ? `<span class="muted small">ilvl ${l.ilvl}</span>` : ''}
              ${typeBadge}
              <span class="muted small">${esc(l.age || '')}</span>
            </div>
            <div class="form-actions">${actionBtn}</div>
          </div>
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
              ${live.map(renderLiveListingRow).join('')}
            </div>
          ` : ''}
          <div class="form-actions" style="margin-top:6px;">
            ${g.tradeUrl ? `<button class="btn btn-secondary btn-sm build-trade-btn" data-url="${esc(g.tradeUrl)}">🔍 Browse All on PoE 2 Trade ↗</button>` : ''}
            <button class="btn btn-secondary btn-sm build-ask-trigger" data-tag="${esc(`${g.slot}: ${g.title}`)}">💬 Ask About This</button>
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

      // 1. Instant Bottlenecks (0ms local PoB2 math)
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
                <button class="btn btn-secondary btn-sm build-ask-trigger" data-tag="${esc(bn.title)}">💬 Ask</button>
              </div>
            `).join('')}
          </div>
        `);
      }

      // 2. Full 4-Option A/B/C/D Shopping Plan + Live Trade Listings!
      if (p) {
        const recKey = String(p.recommendedOption || 'A').toUpperCase();
        const recMeta = OPTION_META[recKey] || OPTION_META.A;
        sections.push(`
          <div class="build-summary-banner">
            <div><strong>★ AI Recommended Pick: ${recMeta.icon} ${esc(recMeta.label)}</strong> <span class="pill">${esc(FOCUS_LABELS[bState.focusTick])} · ${esc(getEffectiveBudget())}</span></div>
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
          sections.push(`
            <div class="build-card ${isRec ? 'build-option-recommended' : ''}">
              <div class="build-upgrade-head">
                <div class="build-card-title">
                  ${meta.icon} ${esc(meta.label)} — ${esc(opt.title || '')}
                  ${isRec ? `<span class="badge badge-gold" style="margin-left:6px;">★ Recommended</span>` : ''}
                </div>
                <span class="gold-text small">${esc(opt.totalEstimatedCost || '')}</span>
              </div>
              ${opt.extraNeeded ? `<div class="small" style="color:#fcd34d;"><strong>⏳ Save-Up Target:</strong> ${esc(opt.extraNeeded)}</div>` : ''}
              ${opt.why ? `<div class="small muted">${esc(opt.why)}</div>` : ''}
              ${(opt.items || []).map(renderShoppingItemCard).join('')}
            </div>
          `);
        }

        // Backward-compat fallback if an older plan had flat topGearUpgrades without shoppingOptions
        if (!Object.keys(opts).length && Array.isArray(p.topGearUpgrades) && p.topGearUpgrades.length) {
          sections.push(`
            <div class="build-card">
              <div class="build-card-title">🛡️ Top Gear Upgrades (${esc(getEffectiveBudget())})</div>
              ${p.topGearUpgrades.map(renderShoppingItemCard).join('')}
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
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-tag="${esc(`Craft on ${c.slot}: ${c.action}`)}">💬 Ask</button>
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
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-tag="${esc(`Gem upgrade: ${sk.skill} - ${sk.change}`)}">💬 Ask</button>
                </div>
              `).join('')}
            </div>
          `);
        }

        if (p.passiveAndAnoint) {
          const nodes = Array.isArray(p.passiveAndAnoint.nextNodes) ? p.passiveAndAnoint.nextNodes : [];
          sections.push(`
            <div class="build-card">
              <div class="build-card-title">🌳 Next Passive Tree Targets &amp; Amulet Anoint</div>
              ${nodes.length ? `<div class="small"><strong>Next Passives:</strong> ${nodes.map(esc).join(' · ')}</div>` : ''}
              ${p.passiveAndAnoint.bestAnoint ? `<div class="small" style="margin-top:4px;"><strong>Best Amulet Anoint:</strong> <span class="gold-text">${esc(p.passiveAndAnoint.bestAnoint)}</span></div>` : ''}
              ${p.passiveAndAnoint.why ? `<div class="small muted" style="margin-top:4px;">${esc(p.passiveAndAnoint.why)}</div>` : ''}
              <div class="form-actions" style="margin-top:6px;">
                <button class="btn btn-secondary btn-sm build-ask-trigger" data-tag="${esc(`Passive/Anoint: ${p.passiveAndAnoint.bestAnoint || nodes[0] || 'Passive Tree'}`)}">💬 Ask About This</button>
              </div>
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
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-tag="${esc(`Easy craft on ${c.slot}`)}">💬 Ask</button>
                </div>
              `).join('')}
            </div>
          `);
        }
        if (a?.gemChecks?.length) {
          sections.push(`
            <div class="build-card">
              <div class="build-card-title">💎 Quick Skill &amp; Support Checks</div>
              ${a.gemChecks.map((g) => `
                <div class="build-item-row">
                  <div><strong>${esc(g.skill)}:</strong> ${esc(g.tip)}</div>
                  <button class="btn btn-secondary btn-sm build-ask-trigger" data-tag="${esc(`Skill ${g.skill}`)}">💬 Ask</button>
                </div>
              `).join('')}
            </div>
          `);
        }
        sections.push(`
          <div class="build-card" style="text-align:center;padding:12px;">
            <div class="small muted">Optionally paste a Build Guide URL or Target PoB2 Code above, set your Damage ↔ Defense focus &amp; Budget, and click <strong>✨ Shop &amp; Generate 4-Option Plan</strong> for live PoE 2 Trade items across <strong>Option A (1 Big Item)</strong>, <strong>Option B (Multi-Item Bundle)</strong>, <strong>Option C (Save Up)</strong>, and <strong>Option D (Smart Off-Guide Pick)</strong>!</div>
          </div>
        `);
      }

      mainCol.innerHTML = sections.join('');

      // SIDE MENU: Permanent Buffs, Tattoos & Swappable Runes/Soul Cores
      const sideParts = [];
      sideParts.push(`<div class="build-card-title">★ Buffs, Tattoos &amp; Runes</div>`);
      if (p?.buffsAndTattoos) {
        sideParts.push(`<div class="build-buff-ai-note small">${renderCleanMarkdown(p.buffsAndTattoos)}</div>`);
      }
      if (a?.runeRecs?.length) {
        sideParts.push(`
          <div class="build-side-group">
            <div class="small gold-text"><strong>Recommended Runes / Soul Cores (Swappable)</strong></div>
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
            <button class="btn btn-secondary btn-sm build-ask-trigger" style="margin-top:5px;" data-tag="${esc(buff.name)}">💬 Which should I pick?</button>
          </details>
        `);
      }
      sideCol.innerHTML = sideParts.join('');

      document.querySelectorAll('.build-trade-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (btn.dataset.url) api.openExternal(btn.dataset.url);
        });
      });
      document.querySelectorAll('.build-whisper-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const w = btn.dataset.whisper || '';
          if (!w) return;
          const sendFn = api.runChatCommand || api.sendChatCommand;
          if (sendFn) {
            const res = await sendFn(w);
            showToast(res?.ok ? 'Trade Whisper Sent!' : 'Whisper Copied (Paste in PoE 2 Chat)', w.slice(0, 72));
          } else {
            await api.copyClipboard(w);
            showToast('Trade Whisper Copied', 'Paste into PoE 2 chat to whisper seller');
          }
        });
      });
      document.querySelectorAll('.build-ask-trigger').forEach((btn) => {
        btn.addEventListener('click', () => openAskAboutBox(btn.dataset.tag || ''));
      });
    }

    function renderAll() {
      renderCharacterSummary();
      renderInstantAnalysisAndPlan();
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
      const btn = $('build-generate-btn');
      const st = $('build-advisor-status');
      const effBudget = getEffectiveBudget();
      const targetInput = $('build-target-input')?.value.trim() || bState.targetBuildInput || '';

      btn.disabled = true;
      st.textContent = `Analyzing your build & searching live PoE 2 Trade listings for ${effBudget} (Options A, B, C & D)...`;
      st.classList.remove('hidden');
      try {
        const res = await hubFetch('/api/build/advise', {
          method: 'POST',
          body: JSON.stringify({
            askedBy: state.clientConfig?.playerName || 'Exile',
            clientId: state.clientConfig?.clientId || null,
            build: bState.build,
            focusTick: bState.focusTick,
            budget: effBudget,
            league: state.hubSettings?.poe2League || 'Conquerors of Wraeclast',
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
        renderAll();
        st.classList.add('hidden');
      } catch (err) {
        st.textContent = `Could not generate plan: ${err.message}`;
      } finally {
        bState.loadingPlan = false;
        btn.disabled = false;
      }
    }

    async function handleBuildAsk() {
      const q = $('build-ask-input').value.trim();
      if (!bState.build || !q || bState.loadingAsk) return;
      bState.loadingAsk = true;
      const btn = $('build-ask-send-btn');
      const out = $('build-ask-answer');
      btn.disabled = true;
      out.innerHTML = '<div class="muted small">Checking against your exact Path of Building stats...</div>';
      out.classList.remove('hidden');

      try {
        const res = await hubFetch('/api/build/ask', {
          method: 'POST',
          body: JSON.stringify({
            askedBy: state.clientConfig?.playerName || 'Exile',
            clientId: state.clientConfig?.clientId || null,
            build: bState.build,
            taggedRec: bState.taggedRec,
            question: q,
            focusTick: bState.focusTick,
            budget: getEffectiveBudget(),
            league: state.hubSettings?.poe2League || 'Conquerors of Wraeclast',
          }),
        });
        out.innerHTML = `
          <div class="build-ask-reply">
            <div class="small gold-text" style="margin-bottom:4px;"><strong>${esc(res.modelLabel || 'Build Advisor AI')}</strong></div>
            <div>${renderCleanMarkdown(res.answer || '')}</div>
          </div>
        `;
        $('build-ask-input').value = '';
      } catch (err) {
        out.innerHTML = `<div class="small" style="color:#fca5a5;">Error: ${esc(err.message)}</div>`;
      } finally {
        bState.loadingAsk = false;
        btn.disabled = false;
      }
    }

    function wireEvents() {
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
          focusTick: bState.focusTick,
          budget: getEffectiveBudget(),
          league: state.hubSettings?.poe2League || 'Conquerors of Wraeclast',
        });
        if (!res?.ok) {
          st.textContent = res?.error || 'Could not decode that PoB2 code.';
          return;
        }
        // Preserve saved target guide/PoB link across character refreshes!
        if (bState.targetBuildInput) {
          res.build.targetBuildInput = bState.targetBuildInput;
          res.build.targetBuildLabel = bState.targetBuildLabel;
          await api.pobSaveBuild(res.build);
        }
        bState.build = res.build;
        bState.analysis = res.analysis;
        bState.aiPlan = null;
        $('build-paste-input').value = '';
        $('build-paste-box').classList.add('hidden');
        st.textContent = `✅ Loaded ${res.build.characterName}!`;
        renderAll();
        refreshStatus();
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

      $('build-focus-slider')?.addEventListener('input', (e) => {
        bState.focusTick = Number(e.target.value || 4);
        $('build-focus-label').textContent = FOCUS_LABELS[bState.focusTick] || FOCUS_LABELS[4];
      });
      $('build-budget-select')?.addEventListener('change', (e) => {
        bState.budget = e.target.value || '1-5 div';
      });
      $('build-custom-budget-input')?.addEventListener('input', (e) => {
        bState.customBudget = e.target.value || '';
      });
      $('build-generate-btn')?.addEventListener('click', handleGeneratePlan);
      $('build-ask-send-btn')?.addEventListener('click', handleBuildAsk);
      $('build-ask-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') handleBuildAsk();
      });
      $('build-ask-close-btn')?.addEventListener('click', () => {
        $('build-ask-box')?.classList.add('hidden');
      });

      api.onPobInstallProgress?.((data) => {
        const st = $('build-pob-progress');
        if (!st) return;
        st.textContent = data?.message || '';
        st.classList.remove('hidden');
      });

      api.onPobImported?.(async (data) => {
        if (data?.build) {
          // Keep saved target guide/PoB across character refreshes!
          if (bState.targetBuildInput) {
            data.build.targetBuildInput = bState.targetBuildInput;
            data.build.targetBuildLabel = bState.targetBuildLabel;
            await api.pobSaveBuild(data.build);
          }
          bState.build = data.build;
          bState.analysis = data.analysis || null;
          bState.aiPlan = null;
          const st = $('build-pob-progress');
          if (st) {
            st.textContent = data.message || `✅ Imported ${data.build.characterName}!`;
            st.classList.remove('hidden');
          }
          renderAll();
          refreshStatus();
          showToast('Character Imported from PoB2!', `${data.build.characterName} · Lvl ${data.build.level} ${data.build.ascendClassName || data.build.className}`);
        }
      });
    }

    return {
      init() {
        wireEvents();
        refreshStatus();
        loadSavedBuildIfAny();
      },
      onTabOpened() {
        refreshStatus();
        if (!bState.build) loadSavedBuildIfAny();
      },
    };
  }

  window.createBuildAdvisor = createBuildAdvisor;
})();
