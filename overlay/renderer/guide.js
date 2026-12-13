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

  function hasWaypoint(zone) {
    if (!zone) return false;
    if (zone.noWaypoint) return false;
    if (/no waypoint/i.test(zone.exitTip || '')) return false;
    return true;
  }

  /**
   * Computes the shortest zone-by-zone route (BFS across connectedZones + nextZone)
   * from the player's current zone to their active quest zone, including Waypoint shortcuts
   * and directional travel/exit tips for the immediate next hop!
   */
  function findZoneRoute({ fromZone, toZone, allZones = [], visitedZones = null }) {
    const fromName = typeof fromZone === 'string' ? fromZone : fromZone?.name;
    const toName = typeof toZone === 'string' ? toZone : toZone?.name;
    const fromKey = norm(fromName);
    const toKey = norm(toName);
    if (!fromKey || !toKey || fromKey === toKey) return null;

    const byKey = new Map();
    for (const z of allZones || []) {
      byKey.set(norm(z.name), z);
    }
    if (!byKey.has(fromKey) || !byKey.has(toKey)) return null;

    const visited =
      visitedZones instanceof Set
        ? visitedZones
        : new Set((visitedZones || []).map(norm));

    const adj = new Map();
    const addEdge = (a, b) => {
      const ka = norm(a);
      const kb = norm(b);
      if (!byKey.has(ka) || !byKey.has(kb) || ka === kb) return;
      if (!adj.has(ka)) adj.set(ka, new Set());
      if (!adj.has(kb)) adj.set(kb, new Set());
      adj.get(ka).add(kb);
      adj.get(kb).add(ka);
    };

    for (const z of allZones || []) {
      for (const c of z.connectedZones || []) addEdge(z.name, c);
      if (z.nextZone) {
        for (const part of String(z.nextZone).split(/[→,/]|(?:\bor\b)|(?:\bthen\b)/i)) {
          const cleaned = part.replace(/\(.*?\)/g, '').trim();
          if (byKey.has(norm(cleaned))) addEdge(z.name, cleaned);
        }
      }
    }

    // BFS shortest path
    const parent = new Map([[fromKey, null]]);
    const queue = [fromKey];
    let found = false;
    while (queue.length) {
      const cur = queue.shift();
      if (cur === toKey) {
        found = true;
        break;
      }
      for (const nxt of adj.get(cur) || []) {
        if (!parent.has(nxt)) {
          parent.set(nxt, cur);
          queue.push(nxt);
        }
      }
    }
    if (!found) return null;

    const pathZones = [];
    for (let cur = toKey; cur !== null; cur = parent.get(cur)) {
      pathZones.push(byKey.get(cur));
    }
    pathZones.reverse();
    if (pathZones.length < 2) return null;

    const path = pathZones.map((z) => z.name);
    const curZ = pathZones[0];
    const nextZ = pathZones[1];
    const afterZ = pathZones[2] || null;
    const destZ = pathZones[pathZones.length - 1];

    // Check if an already-visited zone further along the route lets them Waypoint-skip walking zones!
    let shortcutIdx = -1;
    for (let i = pathZones.length - 1; i >= 1; i--) {
      if (visited.has(norm(pathZones[i].name)) && hasWaypoint(pathZones[i])) {
        shortcutIdx = i;
        break;
      }
    }
    const useWaypointShortcut =
      shortcutIdx >= 2 || (Boolean(curZ.isTown) && shortcutIdx >= 1);
    const waypointShortcut = useWaypointShortcut ? pathZones[shortcutIdx].name : null;
    const shortcutRemainingPath = useWaypointShortcut
      ? pathZones.slice(shortcutIdx).map((z) => z.name)
      : null;

    const nextHopVisitedWp = visited.has(norm(nextZ.name)) && hasWaypoint(nextZ);

    let goNextZone = nextZ.name;
    let fromHereTip = '';
    let nextHopTip = null;
    let nextHopTipZone = null;

    if (waypointShortcut && shortcutIdx === pathZones.length - 1) {
      goNextZone = waypointShortcut;
      fromHereTip = `Visited earlier — warp via Waypoint to ${waypointShortcut} (if you clicked its Waypoint)!`;
    } else if (waypointShortcut && shortcutIdx < pathZones.length - 1) {
      const warpZ = pathZones[shortcutIdx];
      const afterWarpZ = pathZones[shortcutIdx + 1];
      goNextZone = `${warpZ.name} (Waypoint) → ${afterWarpZ.name}`;
      fromHereTip = `Warp via Waypoint to ${warpZ.name}, then head into ${afterWarpZ.name}.`;
      const warpMentionsAfter =
        norm(warpZ.nextZone).includes(norm(afterWarpZ.name)) ||
        norm(warpZ.exitTip).includes(norm(afterWarpZ.name));
      if (warpZ.exitTip && warpMentionsAfter) {
        nextHopTip = warpZ.exitTip;
        nextHopTipZone = warpZ.name;
      }
    } else {
      // Normal walking hop: curZ -> nextZ
      const curMentionsNext =
        norm(curZ.nextZone).includes(norm(nextZ.name)) ||
        norm(curZ.exitTip).includes(norm(nextZ.name));
      const curIsDeadEnd = (curZ.connectedZones || []).length <= 1;

      if (curIsDeadEnd && afterZ) {
        fromHereTip = `Leave ${curZ.name} back to ${nextZ.name}${nextHopVisitedWp ? ' (or Waypoint)' : ''}, then head to ${afterZ.name}.`;
        if (nextZ.exitTip) {
          nextHopTip = nextZ.exitTip;
          nextHopTipZone = nextZ.name;
        }
      } else if (curMentionsNext && curZ.exitTip) {
        fromHereTip = curZ.exitTip;
      } else {
        fromHereTip = `Head out of ${curZ.name} to ${nextZ.name}${nextHopVisitedWp ? ' (or Waypoint)' : ''}${afterZ ? `, then push to ${afterZ.name}` : ''}.`;
        const nextMentionsAfter =
          afterZ &&
          (norm(nextZ.nextZone).includes(norm(afterZ.name)) ||
            norm(nextZ.exitTip).includes(norm(afterZ.name)));
        if (nextMentionsAfter && nextZ.exitTip) {
          nextHopTip = nextZ.exitTip;
          nextHopTipZone = nextZ.name;
        }
      }
    }

    return {
      fromZone: curZ.name,
      toZone: destZ.name,
      path,
      hops: path.length - 1,
      nextHop: nextZ.name,
      goNextZone,
      waypointShortcut,
      shortcutRemainingPath,
      fromHereTip,
      nextHopTip,
      nextHopTipZone,
    };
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

    // Find furthest campaign step this character has genuinely progressed to.
    // If questProgressOrder is tracked (30s dwell protection against quick Waypoint dips),
    // prefer it so stepping into a future zone for 10s to grab its Waypoint won't prematurely advance the quest!
    let autoFurthestOrder = 0;
    if (typeof charProgress?.questProgressOrder === 'number' && charProgress.questProgressOrder > 0) {
      autoFurthestOrder = charProgress.questProgressOrder;
    } else {
      for (const z of allZones || []) {
        if (typeof z.stepOrder === 'number' && visited.has(norm(z.name))) {
          if (z.stepOrder > autoFurthestOrder) autoFurthestOrder = z.stepOrder;
        }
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
        routeToQuest: null,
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

    const routeTargetName = stageOverride?.nextZone
      ? stageOverride.nextZone
      : isRevisitingEarlier && activeCampaignStep && norm(activeCampaignStep.name) !== norm(guide.name)
        ? activeCampaignStep.name
        : null;
    const routeToQuest = routeTargetName
      ? findZoneRoute({
          fromZone: guide.name,
          toZone: routeTargetName,
          allZones,
          visitedZones: visited,
        })
      : null;

    const infoPendingBanner = guide.infoPending
      ? '🆕 1.0 Launch Zone — Detailed quest steps, permanent buffs & boss tips are being updated ASAP and will appear here automatically with NO reinstall required!'
      : null;

    return {
      stageOverride,
      activeCampaignStep,
      effectiveOrder,
      isRevisitingEarlier,
      routeToQuest,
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
        { key: 'Endgame Map', icon: '🗺️', label: 'Endgame Atlas Maps (Boss Tips)' },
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
      return;
    }

    // SUB-TAB 4: ASCENDANCY TRIALS (Trial of the Sekhemas, Trial of Chaos & All 4 Point Sets!)
    if (subTab === 'trials') {
      const sections = [
        {
          icon: '🏆',
          title: 'Ascendancy Unlock Roadmap (All 8 Points · PoE 2 1.0)',
          openDefault: true,
          blocks: [
            {
              tone: 'good',
              heading: 'Where to Get All 4 Ascendancy Point Sets',
              lines: [
                '<strong>1st Set (2 pts):</strong> Act 2 <em>Traitor\'s Passage</em> → kill Balbala for green Djinn Barya → clear <strong>1-Floor Trial of the Sekhemas</strong> (Lv 22).',
                '<strong>2nd Set (4 pts):</strong> Act 3 <em>Chimeral Wetlands</em> → kill Xyclucian for green Inscribed Ultimatum → clear <strong>4-Room Trial of Chaos</strong> (Lv 38) <em>OR</em> a 2-Floor Sekhemas.',
                '<strong>3rd Set (6 pts):</strong> Drop &amp; clear a <strong>3-Floor Djinn Barya (Area Lv 60+)</strong> <em>OR</em> a <strong>7-Room Inscribed Ultimatum (Area Lv 65+)</strong>.',
                '<strong>4th Set (8 pts):</strong> Clear a <strong>4-Floor Djinn Barya (Lv 75+, defeat Zarokh)</strong> <em>OR</em> a <strong>10-Room Ultimatum (Lv 75+) + defeat Trialmaster</strong> using 3 Fate fragments.',
              ],
            },
          ],
        },
        {
          icon: '🏜️',
          title: 'Trial of the Sekhemas (Honour, Relics, Boons & Afflictions)',
          openDefault: true,
          blocks: [
            {
              tone: 'good',
              heading: '✓ Always Grab (Best Relics & Boons)',
              lines: [
                '<strong>Cap Honour Resistance (75%) on Relics FIRST!</strong> Also stack <em>Maximum Honour</em> &amp; <em>Bosses take increased Damage</em> on your Relic Altar.',
                '<strong>Hare Foot</strong> (+40% Move Speed — best survival boon for traps &amp; Zarokh hourglasses!).',
                '<strong>Silver Tongue</strong> (50% Merchant discount) &amp; <strong>All-Seeing Eye</strong> (reveals entire floor map).',
                '<strong>Righteous Fury</strong> (+50% Damage) &amp; prioritize <strong>Sacred Water</strong> / <strong>Merchant</strong> rooms early on Floor 1–2.',
              ],
            },
            {
              tone: 'bad',
              heading: '✕ NEVER Pick (Run-Ending Afflictions)',
              lines: [
                '<strong>No Armour / No Evasion / No Energy Shield</strong> (whichever defence your build uses — instant run killer!).',
                '<strong>-25% Movement Speed (Lethargy)</strong> or <strong>Random Room Destination (Deceptive Mirror)</strong>.',
                '<strong>Take 5% Life/Mana/ES on Hit</strong>, <strong>Cannot restore Honour</strong>, or <strong>Monsters deal +50% Damage</strong> before Zarokh.',
              ],
            },
            {
              tone: 'neutral',
              heading: '☠ Floor Bosses Quick Tips',
              lines: [
                '<strong>Floor 1 (Rattlecage):</strong> Watch falling volcanic rocks &amp; ground fissures — stay mobile at medium range.',
                '<strong>Floor 2 (Terracotta Sentinels):</strong> Split Fire/Ice twins — keep both on screen so off-screen slams don\'t chunk Honour.',
                '<strong>Floor 3 (Ashar, Sand Mother):</strong> Stay off outer poison rings and dodge her emerging burrow lunge.',
                '<strong>Floor 4 (Zarokh, the Temporal):</strong> Bring high Move Speed! Collect EVERY spinning hourglass during his Time-Freeze intermission or you get instant-killed.',
              ],
            },
          ],
        },
        {
          icon: '🩸',
          title: 'Trial of Chaos (Ultimatum Mods & Trialmaster)',
          openDefault: true,
          blocks: [
            {
              tone: 'bad',
              heading: '✕ Deadliest Ultimatum Mods to Avoid',
              lines: [
                '<strong>Stalking Shade / Impending Doom (Ruin):</strong> Reaching 7 Ruin stacks = <strong>INSTANT FAIL</strong> regardless of HP!',
                '<strong>Petrification Statues:</strong> Looking at them freezes you solid into boss slams.',
                '<strong>Blood Globules &amp; Volatile Fiends:</strong> Huge burst explosions in tight rooms.',
                '<strong>Less Defences / Reduced Recovery / Monster Crit</strong> if your build relies on leech, regen, or ES recharge.',
              ],
            },
            {
              tone: 'good',
              heading: '✓ Generally Safer Ultimatum Picks',
              lines: [
                '<strong>Stormcaller Runes:</strong> Bright lightning circles — easy to walk out of if you keep moving.',
                '<strong>Pyramid Beams:</strong> Slow rotating lasers that are easy to dodge around.',
                '<strong>Monster Resistances / Monster Speed / Enfeeble</strong> if you have strong DPS &amp; curse mitigation.',
              ],
            },
            {
              tone: 'neutral',
              heading: '👑 Trialmaster (4th Ascendancy Unlock)',
              lines: [
                'Complete Room 10 of a Lv 75+ Ultimatum to drop 1 of the 3 Fate pieces (<em>Cowardly, Deadly, Victorious Fate</em> — tradeable on Currency Exchange / PoE Ninja!).',
                'Slot all 3 Fates into the locked door behind Room 10 to challenge the <strong>Trialmaster</strong> for your 7th &amp; 8th Ascendancy points.',
              ],
            },
          ],
        },
      ];

      let anyShown = false;
      for (const sec of sections) {
        const hay = `${sec.title} ${sec.blocks.map((b) => `${b.heading} ${b.lines.join(' ')}`).join(' ')}`.toLowerCase();
        if (q && !hay.includes(q)) continue;
        anyShown = true;
        const det = document.createElement('details');
        det.className = 'rx-cat';
        det.open = sec.openDefault || Boolean(q);
        det.innerHTML = `<summary>${sec.icon} ${esc(sec.title)} ▾</summary>`;
        const body = document.createElement('div');
        body.className = 'guide-card-body';
        body.innerHTML = sec.blocks
          .map(
            (b) =>
              `<div class="trial-box ${b.tone === 'good' ? 'good' : b.tone === 'bad' ? 'bad' : ''}"><strong>${esc(b.heading)}</strong>${b.lines.map((l) => `<div>• ${l}</div>`).join('')}</div>`
          )
          .join('');
        det.appendChild(body);
        containerEl.appendChild(det);
      }
      if (!anyShown) {
        containerEl.innerHTML = `<div class="muted small">No Ascendancy Trial tips matched "${esc(searchQuery)}".</div>`;
      }
      return;
    }

    // SUB-TAB 5: VERISIUM RUNES, RUNESTONES & RUNIC VAULTS (THE RUNESEEKER)
    if (subTab === 'verisium') {
      const stages = [
        {
          icon: '🌲',
          title: 'Act 1 — Runestones & Lost Catacombs Runic Vault',
          runestones: [
            { zone: 'The Grim Tangle', detail: 'Runestone 1/3 — Inspect & clear for Farrow (The Runeseeker).' },
            { zone: 'Hunting Grounds', detail: 'Runestone 2/3 — Progresses Act 1 Runic Vault unlock.' },
            { zone: 'Ogham Farmlands', detail: 'Runestone 3/3 — Final Act 1 Runestone before entering the Vault.' },
          ],
          vault: 'Lost Catacombs (Runic Vault)',
          reward: 'Unlocks the Verisium Anvil & basic Runeforging recipes.',
        },
        {
          icon: '🏜️',
          title: 'Act 2 — Runestones & Cave Mouth Runic Vault',
          runestones: [
            { zone: 'The Bone Pits', detail: 'Runestone 1/3 (Preserved Witness) — Complete Act 1 Lost Catacombs Vault first!' },
            { zone: 'Keth', detail: 'Runestone 2/3 (Emerging Arm) — Clear Runestone in Keth.' },
            { zone: 'Deshar', detail: 'Runestone 3/3 (Warding Hand) — Final Act 2 Runestone before Cave Mouth.' },
          ],
          vault: 'Cave Mouth (Runic Vault)',
          reward: 'Unlocks Runic Inscriptions & advanced Verisium recipes.',
        },
        {
          icon: '🌿',
          title: 'Act 3 — Runestones & Mystic Refuge Runic Vault',
          runestones: [
            { zone: 'Jungle Ruins', detail: 'Runestone 1/3 — Clear Runestone in Jungle Ruins.' },
            { zone: 'The Venom Crypts', detail: 'Runestone 2/3 — Clear Runestone inside The Venom Crypts.' },
            { zone: 'The Azak Bog', detail: 'Runestone 3/3 — Final Act 3 Runestone before Mystic Refuge.' },
          ],
          vault: 'Mystic Refuge (Runic Vault)',
          reward: 'Unlocks Runic Ward application on Unique gear & higher Verisium Anvil upgrades.',
        },
        {
          icon: '⛵',
          title: 'Acts 4–6 & Endgame — Dynamic Verisium Remnants & Kingsmarch',
          runestones: [
            { zone: 'Acts 4, 5 & 6 Zones', detail: 'Verisium Remnants & rune-scribing encounters spawn dynamically across late-campaign zones.' },
            { zone: 'Ruins of Kingsmarch (Endgame)', detail: 'Grand Expeditions & Logbooks drop high-tier Verisium currency, combination recipes, and Expedition Noble Runes (Countess Seske, Thane Grannell, Courtesan Mannan, Fenumus).' },
          ],
          vault: 'Expedition Logbooks & Runic Remnants',
          reward: 'High-tier Verisium crafting, Bonded Noble Runes, and endgame Expedition rewards.',
        },
      ];

      const warn = document.createElement('div');
      warn.className = 'verisium-banner';
      warn.innerHTML = '<strong>🔮 PoE 2 1.0 Verisium Anvil Unlock:</strong> In core PoE 2 1.0, the <strong>Verisium Anvil</strong> unlocks via <strong>Farrow (The Runeseeker)</strong> in <strong>Act 4</strong>, with dynamic Verisium Remnants &amp; Expeditions continuing into Endgame. If your league/character also runs the Acts 1–3 Runestones &amp; Runic Vaults (<strong>Lost Catacombs → Cave Mouth → Mystic Refuge</strong>), complete them in Act order so earlier recipes never get gated. Your Zone Guide HUD highlights Runestone zones automatically!';
      containerEl.appendChild(warn);

      for (const st of stages) {
        const hay = `${st.title} ${st.vault} ${st.reward} ${st.runestones.map((r) => `${r.zone} ${r.detail}`).join(' ')}`.toLowerCase();
        if (q && !hay.includes(q)) continue;
        const det = document.createElement('details');
        det.className = 'rx-cat';
        det.open = true;
        det.innerHTML = `<summary>${st.icon} ${esc(st.title)} ▾</summary>`;
        const body = document.createElement('div');
        body.className = 'guide-card-body';
        body.innerHTML = `
          ${st.runestones.map((r) => {
            const isVis = visited.has(norm(r.zone));
            return `<div class="reward-item permanent"><strong>🔮 ${esc(r.zone)}</strong>${isVis ? ' <span class="pill" style="font-size:9.5px;">Visited</span>' : ''}: ${esc(r.detail)}</div>`;
          }).join('')}
          <div class="trial-box good" style="margin-top:6px;">
            <strong>🏛️ Runic Vault: ${esc(st.vault)}</strong>
            <div>★ ${esc(st.reward)}</div>
          </div>
        `;
        det.appendChild(body);
        containerEl.appendChild(det);
      }
    }
  }

  globalObj.POE2_GUIDE = {
    findZoneRoute,
    resolveSmartZoneView,
    buildBossDirectory,
    renderPoE2GuideTab,
  };
})(window);
