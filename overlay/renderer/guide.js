/**
 * Shared Smart Quest-State Zone Resolver & PoE2 Guide Tab (Zones/Quests + Boss Directory + Permanent Buffs Checklist).
 * Works cleanly in both the Squad Edition and the Public Open-Source Edition!
 */
(function initPoE2GuideModule(globalObj) {
  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function norm(s) {
    return String(s || '').trim().toLowerCase();
  }

  function formatActLabel(act) {
    return typeof act === 'number' ? `Act ${act}` : String(act || 'PoE2');
  }

  /**
   * Resolves what the floating Zone Guide HUD should show for the current zone,
   * taking into account the character's visited zones so revisiting Town or Grelwood
   * shows the CURRENT quest objective instead of reverting to Step 1!
   */
  function resolveSmartZoneView({ guide, allZones = [], charProgress = null }) {
    const visited = new Set((charProgress?.visitedZones || []).map(norm));
    const campaignSteps = (allZones || [])
      .filter((z) => typeof z.stepOrder === 'number' && !z.isTown)
      .sort((a, b) => a.stepOrder - b.stepOrder);

    // Find furthest campaign step this character has visited (or manual override)
    let autoFurthestOrder = 0;
    for (const z of allZones || []) {
      if (typeof z.stepOrder === 'number' && visited.has(norm(z.name))) {
        if (z.stepOrder > autoFurthestOrder) autoFurthestOrder = z.stepOrder;
      }
    }
    const effectiveOrder =
      typeof charProgress?.manualStepOrder === 'number' && charProgress.manualStepOrder > 0
        ? charProgress.manualStepOrder
        : autoFurthestOrder;

    const activeCampaignStep =
      campaignSteps.find((z) => z.stepOrder === effectiveOrder) ||
      campaignSteps.filter((z) => z.stepOrder <= effectiveOrder).pop() ||
      null;

    if (!guide) {
      return {
        stageOverride: null,
        activeCampaignStep,
        effectiveOrder,
        isRevisitingEarlier: false,
        infoPendingBanner: null,
      };
    }

    // 1. Check explicit multi-stage revisit rules on this zone (e.g. Town or Grelwood right after Red Vale)
    // NEVER let an older questStage overwrite a manual step override or a character who has already progressed past it!
    const hasManualOverride =
      typeof charProgress?.manualStepOrder === 'number' && charProgress.manualStepOrder > 0;
    const zoneOrderByName = new Map();
    for (const z of allZones || []) {
      if (typeof z.stepOrder === 'number') zoneOrderByName.set(norm(z.name), z.stepOrder);
    }

    let stageOverride = null;
    if (!hasManualOverride && Array.isArray(guide.questStages)) {
      for (const st of guide.questStages) {
        const reqList = st.ifVisited || (st.whenCompleted ? [st.whenCompleted] : []);
        const blockerList = st.unlessVisited || [];
        const reqMet = reqList.length > 0 && reqList.every((zName) => visited.has(norm(zName)));
        const blockersClear = blockerList.every((zName) => {
          const k = norm(zName);
          if (visited.has(k)) return false;
          const bOrder = zoneOrderByName.get(k);
          if (typeof bOrder === 'number' && effectiveOrder >= bOrder) return false;
          return true;
        });
        // Also ensure the character hasn't already progressed beyond the stage's own trigger/target
        const maxReqOrder = reqList.reduce((mx, zName) => Math.max(mx, zoneOrderByName.get(norm(zName)) || 0), 0);
        const notPastStage = maxReqOrder === 0 || effectiveOrder <= maxReqOrder;
        if (reqMet && blockersClear && notPastStage) {
          stageOverride = st;
          break;
        }
      }
    }

    // 2. Keep Current Quest sticky whenever visiting Town or ANY earlier zone (or while manual step differs)
    // Only advances when the user enters a newer/further zone (zoneOrder > effectiveOrder) or clicks ◀ / ✓!
    const zoneOrder = typeof guide.stepOrder === 'number' ? guide.stepOrder : 0;
    const isRevisitingEarlier =
      !stageOverride &&
      !guide.isEndgameBossMap &&
      effectiveOrder > 0 &&
      zoneOrder > 0 &&
      (hasManualOverride ? effectiveOrder !== zoneOrder : effectiveOrder > zoneOrder);

    const infoPendingBanner = guide.infoPending
      ? '🆕 1.0 Launch Zone — Detailed quest steps, permanent buffs & boss tips are being updated ASAP and will appear here automatically with NO reinstall required!'
      : null;

    return {
      stageOverride,
      activeCampaignStep,
      effectiveOrder,
      isRevisitingEarlier,
      infoPendingBanner,
    };
  }

  function buildBossDirectory(allZones = [], extraBosses = []) {
    const groups = [
      { id: 'campaign-1-4', icon: '⚔️', title: 'Campaign Bosses (Acts 1–4)', items: [] },
      { id: 'campaign-5-6', icon: '🆕', title: 'Campaign Bosses (Acts 5–6 · 1.0 Launch)', items: [] },
      { id: 'anomaly', icon: '🔥', title: 'Endgame Chase-Drop Anomaly Bosses', items: [] },
      { id: 'citadel', icon: '🏰', title: 'Endgame Citadel Bosses (Crisis Fragments)', items: [] },
      { id: 'pinnacle', icon: '👑', title: 'Ascendancy Trial & Pinnacle Bosses', items: [] },
    ];
    const byId = Object.fromEntries(groups.map((g) => [g.id, g]));

    for (const z of allZones || []) {
      if (!z.bossTips && !z.isEndgameBossMap) continue;
      const entry = {
        boss: z.bossTips?.boss || z.bossName || z.name,
        location: `${formatActLabel(z.act)} · ${z.name}${z.areaLevel ? ` (Lv ${z.areaLevel})` : ''}`,
        zoneName: z.name,
        damageType: z.bossTips?.damageType || '',
        watchOut: z.bossTips?.watchOut || '',
        special: z.bossTips?.special || '',
        drops: [
          ...(z.chaseDrops || []),
          ...(z.rewards || []).filter((r) => r.permanent).map((r) => `★ ${r.reward}`),
        ],
        infoPending: Boolean(z.infoPending),
      };

      if (z.act === 'Endgame Anomaly') byId.anomaly.items.push(entry);
      else if (z.act === 'Endgame Citadel') byId.citadel.items.push(entry);
      else if (typeof z.act === 'number' && z.act >= 5) byId['campaign-5-6'].items.push(entry);
      else byId['campaign-1-4'].items.push(entry);
    }

    // Add Act 5 & 6 launch placeholder entry if no bosses confirmed yet so users know why
    if (byId['campaign-5-6'].items.length === 0) {
      byId['campaign-5-6'].items.push({
        boss: 'Act 5 (Oriath) & Act 6 (Nexus of Nightmare) Bosses',
        location: 'Acts 5–6 · 1.0 Conquerors of Wraeclast Launch',
        zoneName: 'Square of the Saviour / Nexus of Nightmare',
        damageType: 'Cap Elemental & Chaos Resistances',
        watchOut: '1.0 Launch Boss Tips are being verified and added right now — they will appear here automatically with NO reinstall required!',
        special: 'Check Square of the Saviour (Act 5 finale) and Nexus of Nightmare (Act 6 finale).',
        drops: [],
        infoPending: true,
      });
    }

    for (const b of extraBosses || []) {
      byId.pinnacle.items.push({
        boss: b.boss,
        location: b.location || b.category || 'Endgame',
        zoneName: b.location || '',
        damageType: b.damageType || '',
        watchOut: b.watchOut || '',
        special: b.special || '',
        drops: b.drops || [],
        infoPending: false,
      });
    }

    return groups.filter((g) => g.items.length > 0);
  }

  function renderPoE2GuideTab({
    containerEl,
    allZones = [],
    extraBosses = [],
    subTab = 'zones',
    searchQuery = '',
    charProgress = null,
    onToggleReward = null,
    onPreviewZone = null,
  }) {
    if (!containerEl) return;
    const q = norm(searchQuery);
    const checked = new Set(charProgress?.checkedRewards || []);
    const visited = new Set((charProgress?.visitedZones || []).map(norm));
    containerEl.innerHTML = '';

    // SUB-TAB 1: ZONES & QUESTS (Organized by Act, closed by default, auto-open on search!)
    if (subTab === 'zones') {
      const actBuckets = [
        { key: '1', icon: '🌲', label: 'Act 1 — Ogham & Clearfell' },
        { key: '2', icon: '🏜️', label: 'Act 2 — Vastiri Desert' },
        { key: '3', icon: '🌿', label: 'Act 3 — Vaal Jungle & Utzaal' },
        { key: '4', icon: '⛵', label: 'Act 4 — Karui Archipelago' },
        { key: '5', icon: '🏛️', label: 'Act 5 — Oriath (1.0 Launch · Live Updating)' },
        { key: '6', icon: '👁️', label: 'Act 6 — The Beast & Nexus (1.0 Launch · Live Updating)' },
        { key: 'Endgame Anomaly', icon: '🔥', label: 'Endgame Chase-Drop Anomaly Maps' },
        { key: 'Endgame Citadel', icon: '🏰', label: 'Endgame Citadels (Pinnacle Keys)' },
      ];

      let anyShown = false;
      for (const bucket of actBuckets) {
        const zonesInAct = (allZones || []).filter((z) => String(z.act) === bucket.key);
        const matching = zonesInAct.filter((z) => {
          if (!q) return true;
          const hay = [
            z.name,
            z.questName,
            z.requiredObjective,
            z.nextZone,
            z.bossName,
            z.bossTips?.boss,
            ...(z.chaseDrops || []),
            ...(z.rewards || []).map((r) => `${r.target} ${r.reward}`),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return hay.includes(q);
        });
        if (!matching.length) continue;
        anyShown = true;

        const actDet = document.createElement('details');
        actDet.className = 'rx-cat';
        actDet.open = Boolean(q);
        actDet.innerHTML = `<summary>${bucket.icon} ${esc(bucket.label)} (${matching.length}) ▾</summary>`;

        for (const z of matching) {
          const zDet = document.createElement('details');
          zDet.className = 'rx-subcat';
          zDet.open = Boolean(q);
          const isVisited = visited.has(norm(z.name));
          const permCount = (z.rewards || []).filter((r) => r.permanent).length;
          const badges = [
            z.areaLevel ? `Lv ${z.areaLevel}` : '',
            z.questName ? z.questName : '',
            permCount ? `★ ${permCount} Perm Buff${permCount > 1 ? 's' : ''}` : '',
            z.infoPending ? '🆕 Updating Live' : '',
            isVisited ? '✓ Visited' : '',
          ]
            .filter(Boolean)
            .join(' · ');

          zDet.innerHTML = `<summary><strong>${esc(z.name)}</strong> <span class="muted small">· ${esc(badges)}</span> ▾</summary>`;

          const body = document.createElement('div');
          body.className = 'guide-card-body';

          const parts = [];
          if (z.infoPending) {
            parts.push(
              `<div class="guide-pending-banner">🆕 <strong>1.0 Launch Zone:</strong> Exact side-quests, permanent buffs &amp; boss tips are still being verified and will update here automatically with <strong>no reinstall needed</strong>!</div>`
            );
          }
          if (z.questName) {
            parts.push(`<div class="small"><span class="muted">Quest:</span> <strong>${esc(z.questName)}</strong></div>`);
          }
          parts.push(`<div><strong>Objective:</strong> ${esc(z.requiredObjective || '')}</div>`);
          if (z.nextZone) {
            parts.push(`<div class="zone-next-line">→ Next: ${esc(z.nextZone)}</div>`);
          }
          if (z.exitTip) {
            parts.push(`<div class="muted small"><strong>Layout / Exit:</strong> ${esc(z.exitTip)}</div>`);
          }
          if (z.bossTips) {
            parts.push(
              `<div class="boss-tip-box" style="margin-top:4px;"><div class="zone-section-label" style="color:#ffb4b4;">☠ Boss · ${esc(z.bossTips.boss)}${z.bossTips.damageType ? ` (${esc(z.bossTips.damageType)})` : ''}</div><div><strong>Watch &amp; Dodge:</strong> ${esc(z.bossTips.watchOut)}</div>${z.bossTips.special ? `<div class="muted small"><strong>Special:</strong> ${esc(z.bossTips.special)}</div>` : ''}</div>`
            );
          }
          body.innerHTML = parts.join('');

          // Rewards with checkboxes for permanent buffs!
          if ((z.rewards || []).length) {
            const rewWrap = document.createElement('div');
            rewWrap.className = 'guide-rewards-wrap';
            for (const r of z.rewards) {
              const row = document.createElement('label');
              row.className = `guide-reward-row ${r.permanent ? 'permanent' : ''}`;
              if (r.permanent && r.id && onToggleReward) {
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.checked = checked.has(r.id);
                cb.onchange = () => onToggleReward(r.id, cb.checked);
                row.appendChild(cb);
              }
              const span = document.createElement('span');
              span.innerHTML = `<strong>${r.permanent ? '★ ' : '• '}${esc(r.target)}:</strong> ${esc(r.reward)}`;
              row.appendChild(span);
              rewWrap.appendChild(row);
            }
            body.appendChild(rewWrap);
          }

          if (onPreviewZone) {
            const btnRow = document.createElement('div');
            btnRow.className = 'form-actions';
            btnRow.style.marginTop = '5px';
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-secondary btn-sm';
            btn.textContent = 'Show on Zone HUD';
            btn.onclick = () => onPreviewZone(z.name);
            btnRow.appendChild(btn);
            body.appendChild(btnRow);
          }

          zDet.appendChild(body);
          actDet.appendChild(zDet);
        }
        containerEl.appendChild(actDet);
      }

      if (!anyShown) {
        containerEl.innerHTML = `<div class="muted small">No zones or quests matched "${esc(searchQuery)}".</div>`;
      }
      return;
    }

    // SUB-TAB 2: BOSS DIRECTORY (Search by Boss Name, Area/Map, or Chase Drop!)
    if (subTab === 'bosses') {
      const groups = buildBossDirectory(allZones, extraBosses);
      let anyShown = false;

      for (const grp of groups) {
        const matching = grp.items.filter((b) => {
          if (!q) return true;
          const hay = [b.boss, b.location, b.zoneName, b.damageType, b.watchOut, b.special, ...(b.drops || [])]
            .join(' ')
            .toLowerCase();
          return hay.includes(q);
        });
        if (!matching.length) continue;
        anyShown = true;

        const grpDet = document.createElement('details');
        grpDet.className = 'rx-cat';
        grpDet.open = Boolean(q);
        grpDet.innerHTML = `<summary>${grp.icon} ${esc(grp.title)} (${matching.length}) ▾</summary>`;

        for (const b of matching) {
          const bDet = document.createElement('details');
          bDet.className = 'rx-subcat';
          bDet.open = Boolean(q);
          bDet.innerHTML = `<summary><strong>☠ ${esc(b.boss)}</strong> <span class="muted small">· ${esc(b.location)}</span> ▾</summary>`;

          const body = document.createElement('div');
          body.className = 'guide-card-body';
          const parts = [];
          if (b.infoPending) {
            parts.push(
              `<div class="guide-pending-banner">🆕 1.0 Launch Boss info is being verified and will update automatically with <strong>no reinstall needed</strong>!</div>`
            );
          }
          if (b.damageType) {
            parts.push(`<div class="small"><span class="muted">Damage / Res Tip:</span> <strong>${esc(b.damageType)}</strong></div>`);
          }
          if (b.watchOut) {
            parts.push(`<div><strong>Watch Out &amp; Dodge:</strong> ${esc(b.watchOut)}</div>`);
          }
          if (b.special) {
            parts.push(`<div class="muted small"><strong>Special Mechanics:</strong> ${esc(b.special)}</div>`);
          }
          if (b.drops && b.drops.length) {
            parts.push(
              `<div style="margin-top:4px;"><strong style="color:#f5d48e;">Notable Drops / Rewards:</strong> ${b.drops.map((d) => `<div class="reward-item permanent">• ${esc(d)}</div>`).join('')}</div>`
            );
          }
          body.innerHTML = parts.join('');
          bDet.appendChild(body);
          grpDet.appendChild(bDet);
        }
        containerEl.appendChild(grpDet);
      }

      if (!anyShown) {
        containerEl.innerHTML = `<div class="muted small">No bosses matched "${esc(searchQuery)}". Try a boss name (e.g. Manoki, Geonor, Rust King), area name, or drop (e.g. Rakiata).</div>`;
      }
      return;
    }

    // SUB-TAB 3: PERMANENT BUFFS CHECKLIST (Per-Character!)
    if (subTab === 'buffs') {
      const perms = [];
      for (const z of allZones || []) {
        for (const r of z.rewards || []) {
          if (!r.permanent) continue;
          const hay = `${z.act} ${z.name} ${z.questName || ''} ${r.target} ${r.reward}`.toLowerCase();
          if (q && !hay.includes(q)) continue;
          perms.push({ z, r });
        }
      }
      const doneCount = perms.filter(({ r }) => r.id && checked.has(r.id)).length;
      const summary = document.createElement('div');
      summary.className = 'inbox-header-note';
      summary.innerHTML = `<span><strong>Permanent Campaign Buffs Collected:</strong> ${doneCount} / ${perms.length} (saved automatically for your current character)</span>`;
      containerEl.appendChild(summary);

      const list = document.createElement('div');
      list.className = 'rx-option-list';
      for (const { z, r } of perms) {
        const row = document.createElement('label');
        row.className = 'rx-option-row';
        row.style.cursor = 'pointer';
        const isDone = Boolean(r.id && checked.has(r.id));
        row.innerHTML = `
          <div style="display:flex;align-items:flex-start;gap:8px;">
            <input type="checkbox" ${isDone ? 'checked' : ''} style="margin-top:3px;" />
            <div style="${isDone ? 'opacity:0.55;text-decoration:line-through;' : ''}">
              <strong>${esc(formatActLabel(z.act))} · ${esc(z.name)}</strong> — <span style="color:#f5d48e;">${esc(r.reward)}</span>
              <div class="muted small">Source: ${esc(r.target)}${z.questName ? ` · Quest: ${esc(z.questName)}` : ''}</div>
            </div>
          </div>
        `;
        row.querySelector('input').onchange = (e) => {
          if (r.id && onToggleReward) onToggleReward(r.id, e.target.checked);
        };
        list.appendChild(row);
      }
      containerEl.appendChild(list);
    }
  }

  globalObj.POE2_GUIDE = {
    resolveSmartZoneView,
    buildBossDirectory,
    renderPoE2GuideTab,
  };
})(window);
