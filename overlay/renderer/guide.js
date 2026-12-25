/**
 * Shared Smart Quest-State Zone Resolver & PoE2 Guide Tab (Zones/Quests + Boss Directory + Permanent Buffs Checklist).
 * Local guide and quest-state helpers for the Public Edition.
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

  const DEFAULT_SOURCE_DIRECTORY = {
    poe2db: { name: 'PoE2DB', url: 'https://poe2db.tw/', note: 'Zones, bosses, skills, runes and quest rewards' },
    poe2wiki: { name: 'PoE2 Wiki', url: 'https://www.poe2wiki.net/', note: 'Community-maintained PoE 2 mechanics & quest wiki' },
    pathofexilegg: { name: 'PathOfExile.gg', url: 'https://pathofexile.gg/', note: 'PoE 2 1.0 campaign & permanent buff database' },
    maxroll: { name: 'Maxroll PoE2', url: 'https://maxroll.gg/poe2', note: 'Campaign walkthroughs, boss mechanics & endgame guides' },
    mobalytics: { name: 'Mobalytics PoE2', url: 'https://mobalytics.gg/poe-2', note: 'Campaign routes, boss tips & build mechanics guides' },
    poevault: { name: 'PoE-Vault', url: 'https://www.poe-vault.com/poe2', note: 'Campaign permanent bonuses & boss reference guides' },
    reddit: { name: 'r/PathOfExile2 Community', url: 'https://www.reddit.com/r/PathOfExile2/', note: 'Player tips and bug reports' },
    ggg: { name: 'Official GGG PoE 2 Notes', url: 'https://www.pathofexile.com/forum', note: 'Official Path of Exile 2 1.0 Conquerors of Wraeclast patch notes' },
  };

  function resolveSourceEntries(sourceList = [], sourceDirectory = null) {
    const dir = (sourceDirectory && typeof sourceDirectory === 'object')
      ? { ...DEFAULT_SOURCE_DIRECTORY, ...sourceDirectory }
      : DEFAULT_SOURCE_DIRECTORY;
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(sourceList) ? sourceList : []) {
      let entry = null;
      if (typeof item === 'string') {
        entry = dir[item] || { name: item, url: '', note: '' };
      } else if (item && typeof item === 'object' && item.name) {
        entry = item;
      }
      if (!entry || !entry.name) continue;
      const key = norm(entry.name);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
    }
    return out;
  }

  const ALLOWED_SOURCE_HOSTS = new Set([
    'poe2db.tw',
    'www.poe2db.tw',
    'poe2wiki.net',
    'www.poe2wiki.net',
    'pathofexile.gg',
    'www.pathofexile.gg',
    'maxroll.gg',
    'www.maxroll.gg',
    'mobalytics.gg',
    'www.mobalytics.gg',
    'poe-vault.com',
    'www.poe-vault.com',
    'reddit.com',
    'www.reddit.com',
    'pathofexile.com',
    'www.pathofexile.com',
    'pathofexile2.com',
    'www.pathofexile2.com',
  ]);

  function isTrustedSourceUrl(rawUrl) {
    try {
      const u = new URL(String(rawUrl || '').trim());
      return u.protocol === 'https:' && ALLOWED_SOURCE_HOSTS.has(u.hostname.toLowerCase());
    } catch {
      return false;
    }
  }

  function renderSourcesDropdownHtml(sourceList = [], sourceDirectory = null) {
    const entries = resolveSourceEntries(sourceList, sourceDirectory);
    if (!entries.length) return '';
    const itemsHtml = entries
      .map((s) => {
        const linkEl = isTrustedSourceUrl(s.url)
          ? `<button type="button" class="guide-source-link" data-open-external="${esc(s.url)}">${esc(s.name)} ↗</button>`
          : `<strong>${esc(s.name)}</strong>`;
        return `<div class="guide-source-item">${linkEl}${s.note ? ` <span class="muted small">— ${esc(s.note)}</span>` : ''}</div>`;
      })
      .join('');
    return `<details class="guide-sources-dropdown"><summary>📚 Sources (${entries.length}) ▸</summary><div class="guide-sources-list">${itemsHtml}</div></details>`;
  }

  const FULL_RUNES_SOUL_CORES_CATALOG = [
    {
      id: 'expedition-runes',
      icon: '🧭',
      title: 'Expedition Exclusive Runes (Logbooks & Expedition · Lvl 50+)',
      sources: ['poe2db', 'poe2wiki', 'maxroll', 'ggg'],
      items: [
        { name: "Countess Seske's Rune of Archery", slot: 'Bow', effect: 'Bow Attacks fire 1 additional Arrow (Bonded: +20% Projectile Speed)', source: 'Expedition / Logbooks (Lvl 50+)', bestFor: 'Bow & Projectile Attack builds' },
        { name: "Thane Grannell's Rune of Mastery", slot: 'Gloves', effect: '+30% Magnitude of Non-Damaging Ailments like Shock & Freeze (Bonded: +15% Ele Ailment Duration)', source: 'Expedition / Logbooks (Lvl 50+)', bestFor: 'Lightning / Cold / Shock & Freeze builds' },
        { name: "Courtesan Mannan's Rune of Cruelty", slot: 'Gloves', effect: '+20% Magnitude of Damaging Ailments like Ignite, Bleed & Poison (Bonded: +15% Duration)', source: 'Expedition / Logbooks (Lvl 50+)', bestFor: 'Ignite / Bleed / Poison DoT builds' },
        { name: "Thane Girt's Rune of Wildness", slot: 'Wand / Staff', effect: '25% chance for Spells to fire 2 additional Projectiles (Bonded: Rage grants Spell Damage)', source: 'Expedition / Logbooks (Lvl 50+)', bestFor: 'Projectile Spellcasters (Spark, Ember Fusillade, Frostbolt)' },
        { name: "Thane Myrk's Rune of Summer", slot: 'Martial Weapon', effect: 'Adds 23–34 Fire Damage to Attacks vs Ignited Enemies (Bonded: +2% Max Fire Res)', source: 'Expedition / Logbooks (Lvl 50+)', bestFor: 'Fire Attack / Ignite Melee, Spear & Crossbow builds' },
        { name: "Lady Hestra's Rune of Winter", slot: 'Martial Weapon', effect: 'Adds 19 to 28 Cold Damage against Chilled Enemies (Bonded: +2% Max Cold Res)', source: 'Expedition / Logbooks (Lvl 50+)', bestFor: 'Cold Attack / Freeze Spear, Quarterstaff & Bow builds' },
        { name: "Thane Leld's Rune of Spring", slot: 'Martial Weapon', effect: 'Adds 1 to 60 Lightning Damage against Shocked Enemies (Bonded: +2% Max Lightning Res)', source: 'Expedition / Logbooks (Lvl 50+)', bestFor: 'Lightning Spear, Quarterstaff, Bow & Shock Attack builds' },
        { name: "Hedgewitch Assandra's Rune of Wisdom", slot: 'Wand / Staff', effect: '+1 to Level of all Spell Skills (high-tier endgame socketable)', source: 'Expedition / Endgame Pinnacle Socketables', bestFor: 'Spellcasters scaling Gem Levels' },
        { name: "Fenumus' Rune of Agony", slot: 'Weapon', effect: 'Gain 13% of Damage as Extra Chaos Damage', source: 'Expedition / Endgame Socketables (Lvl 50+)', bestFor: 'High-hit Physical, Elemental & Chaos endgame builds' },
        { name: "Fenumus' Rune of Spinning", slot: 'Gloves', effect: '8% increased Cast Speed', source: 'Expedition / Endgame Socketables (Lvl 50+)', bestFor: 'Spellcasters needing faster cast smoothness' },
        { name: "Fenumus' Rune of Draining", slot: 'Gloves', effect: '20% increased Withered Magnitude', source: 'Expedition / Endgame Socketables (Lvl 50+)', bestFor: 'Chaos & Wither DoT builds' },
        { name: "Saqawal's Rune of the Sky", slot: 'Martial Weapon', effect: 'Gain 5% of Damage as Extra Damage of all Elements', source: 'Endgame Socketables', bestFor: 'Trinity / Multi-Elemental Attack & Spear builds' },
      ],
    },
    {
      id: 'soul-cores',
      icon: '🩸',
      title: 'Trials of Chaos Soul Cores (Ultimatum · PoE 2 1.0)',
      sources: ['poe2db', 'poe2wiki', 'maxroll', 'mobalytics'],
      items: [
        { name: 'Soul Core of Azcapa', slot: 'Martial Weapon / Gloves', effect: 'Weapon: +15 to Spirit · Gloves: 10% increased Quantity of Gold Dropped by Slain Enemies', source: 'Trial of Chaos (Ultimatum)', bestFor: 'Spirit-starved Aura/Meta setups & Gold farming' },
        { name: 'Soul Core of Citaqualotl', slot: 'Martial Weapon / Armour', effect: 'Weapon: 40% increased Elemental Damage with Attacks · Armour: +6% to all Elemental Resistances', source: 'Trial of Chaos (Ultimatum)', bestFor: 'Elemental Attack builds (Spear, Bow, Quarterstaff, Crossbow) & all-res fixing' },
        { name: 'Soul Core of Tacati', slot: 'Armour / Martial Weapon', effect: 'Armour: +13% to Chaos Resistance · Weapon: 25% increased Magnitude of Poison you inflict', source: 'Trial of Chaos (Ultimatum)', bestFor: 'Chaos Resistance capping in Endgame Maps & Poison builds' },
        { name: 'Soul Core of Jiquani', slot: 'Body Armour / Martial Weapon', effect: 'Body Armour: 5% increased maximum Life · Weapon: Recover 5% of maximum Life on Kill', source: 'Trial of Chaos (Ultimatum)', bestFor: 'Life-stacking & mapping sustain' },
        { name: 'Soul Core of Zalatl', slot: 'Helmet / Martial Weapon', effect: 'Helmet: 5% increased maximum Mana · Weapon: Recover 4% of maximum Mana on Kill', source: 'Trial of Chaos (Ultimatum)', bestFor: 'Archmage / Mind over Matter & heavy Mana spenders' },
        { name: 'Soul Core of Ticaba', slot: 'Martial Weapon / Body Armour / Shield', effect: 'Weapon: +5% to Critical Damage Bonus · Body Armour/Shield/Buckler: Hits against you have 50% reduced Critical Damage Bonus', source: 'Trial of Chaos (Ultimatum)', bestFor: 'Crit Attack builds & Endgame Crit survivability' },
        { name: 'Soul Core of Puhuarte / Tzamoto / Xopec', slot: 'Gloves / Helmet / Boots / Weapon', effect: 'Gloves/Helmet/Boots: +2% to Maximum Fire / Cold / Lightning Resistance · Weapon: 40% Ignite / 60% Freeze / 25% Shock', source: 'Trial of Chaos (Ultimatum)', bestFor: 'Endgame Pinnacle boss mitigation once base 75% resists are capped' },
        { name: "Soul Core of Atmohua & Atmohua's Soul Core of Retreat", slot: 'Weapon / Armour / Focus', effect: 'Base: Convert 40% of Requirements to Strength · Retreat (Lvl 50+): Body Armour 40% ES from Focus / Focus 30% ES from Body Armour', source: 'Trial of Chaos (Ultimatum)', bestFor: 'High-Str requirements & Energy Shield Focus builds' },
      ],
    },
    {
      id: 'basic-runes-idols',
      icon: '🪨',
      title: 'Core Socketable Runes & Azmerian Idols',
      sources: ['poe2db', 'poe2wiki', 'maxroll'],
      items: [
        { name: 'Iron Rune', slot: 'Martial Weapon / Armour', effect: 'Weapon: 16% increased Physical Damage · Armour: 16% increased Armour, Evasion & Energy Shield (Lesser 14% · Greater 18% · Perfect 20%)', source: 'Core Drop (Act 1+)', bestFor: 'Physical weapons & high-defense Body Armours/Shields' },
        { name: 'Desert / Glacial / Storm Rune', slot: 'Martial Weapon / Armour', effect: 'Weapon: Adds Flat Fire / Cold / Lightning Attack Damage · Armour: +14% Fire / Cold / Lightning Resistance (Lesser 10% · Greater 18% · Perfect 22%)', source: 'Core Drop (Act 1+)', bestFor: 'Fast resistance capping in Armour or early flat elemental weapon damage' },
        { name: 'Body / Mind Rune', slot: 'Armour', effect: 'Lesser / Normal / Greater / Perfect · Body: +30/60/75/90 Maximum Life · Mind: +20/30/40/50 Maximum Mana (Weapon: Leeches 6% of Physical Damage as Life / Mana)', source: 'Core Drop (Act 1+)', bestFor: 'Early campaign Life / Mana pool upgrades once resists are comfortable' },
        { name: 'Vision / Inspiration Rune', slot: 'Weapon / Armour', effect: 'Vision (check availability in game), Lesser / Normal / Greater / Perfect: +60/90/120/150 Accuracy (Weapon) or 8/12/16/20% increased Life & Mana Recovery from Flasks (Armour) · Inspiration: 15% increased Mana Regeneration (Armour)', source: 'Core Drop (Act 1+)', bestFor: 'Fixing Accuracy on Attack builds or Mana sustain on Casters' },
        { name: 'Azmerian Spirit Idols (Bear, Owl, Fox, Stag, Rabbit, Boar)', slot: 'Armour / Weapons', effect: 'Specialized endgame socketables from Azmerian Wisps granting niche offensive, Spirit, Charm, or defensive bonuses.', source: 'Azmerian Wisps (Campaign & Atlas Maps)', bestFor: 'Endgame min-maxing once core resists & damage sockets are solved' },
      ],
    },
  ];

  function formatActLabel(act) {
    return typeof act === 'number' ? `Act ${act}` : String(act || 'PoE2');
  }

  function actBucketKey(act) {
    const label = String(act ?? '').trim();
    const numeric = label.match(/^(?:act\s+)?([1-6])$/i);
    if (numeric) return numeric[1];
    return /^endgame(?: map)?$/i.test(label) ? 'Endgame Map' : label;
  }

  function findCampaignZone(zoneName, allZones = []) {
    const key = norm(zoneName);
    if (!key) return null;
    return allZones.find(z => norm(z.name) === key)
      || allZones.find(z => (z.aliases || []).some(alias => norm(alias) === key))
      || null;
  }

  const NO_WAYPOINT_ZONES = new Set([
    'mud burrow',
    'the riverbank',
    'the well of souls',
    'lost catacombs',
    'skull of the titan',
    'mystic refuge',
  ]);

  const OPTIONAL_BRANCH_ZONES = new Set([
    'mud burrow',
    'freythorn',
    'trial of the sekhemas',
    'lightless passage',
    'the well of souls',
    'the temple of chaos',
    'the venom crypts',
    'the azak bog',
    'the molten vault',
    'whakapanu island', 'singing caverns', 'kedge bay', "journey's end",
    'eye of hinekora', 'halls of the dead', 'trial of the ancestors',
    'the grand arena',
    'blighted crypt',
    'den of pleasure',
    "plunder's point",
    'lost catacombs',
    'skull of the titan',
    'mystic refuge',
  ]);

  // Dialogue rules list only proven storyline prerequisites. Never infer a side
  // branch or any reward checkbox, even if a malformed event supplies it.
  function applyPrerequisiteQuestCompletions(allZones, charProgress, completedZone, completedPrerequisites = []) {
    const visited = new Map();
    const completed = new Map();
    const addNames = (map, names) => {
      for (const name of Array.isArray(names) ? names : []) {
        if (typeof name !== 'string' || !name.trim()) continue;
        const canonical = findCampaignZone(name, allZones)?.name || name;
        map.set(norm(canonical), canonical);
      }
    };
    addNames(visited, charProgress?.visitedZones);
    addNames(completed, charProgress?.completedDialogueZones);
    let questProgressOrder = Number(charProgress?.questProgressOrder || 0);
    if (!Number.isFinite(questProgressOrder)) questProgressOrder = 0;

    const direct = findCampaignZone(completedZone, allZones);
    // Cross-act prerequisites and optional branches are never implied by a local
    // dialogue event. The explicit direct completion may still be a side quest.
    const candidates = [];
    if (direct && typeof direct.stepOrder === 'number') {
      for (const name of Array.isArray(completedPrerequisites) ? completedPrerequisites : []) {
        const zone = findCampaignZone(name, allZones);
        if (zone && typeof zone.stepOrder === 'number' && actBucketKey(zone.act) === actBucketKey(direct.act)
          && !OPTIONAL_BRANCH_ZONES.has(norm(zone.name))) candidates.push(zone);
      }
      candidates.push(direct);
    }
    for (const zone of candidates) {
      visited.set(norm(zone.name), zone.name);
      completed.set(norm(zone.name), zone.name);
      if (!OPTIONAL_BRANCH_ZONES.has(norm(zone.name))) {
        questProgressOrder = Math.max(questProgressOrder, zone.stepOrder);
      }
    }

    return {
      visitedZones: Array.from(visited.values()),
      completedDialogueZones: Array.from(completed.values()),
      questProgressOrder,
    };
  }

  // Parts of the campaign whose branches can be played in any order. The step numbers follow only one of those orders.
  // `endsOnVisit`: unless the log tells more, a branch counts as played once its last zone was entered.
  const PARALLEL_BRANCHES = [
    {
      opensAt: 'Mastodon Badlands',
      branches: [
        ['Mastodon Badlands', 'The Bone Pits'],
        ['Keth', 'The Lost City', 'Buried Shrines'],
        ['Valley of the Titans', 'The Titan Grotto'],
      ],
    },
    {
      opensAt: 'Kingsmarch',
      weaponPieces: true,
      branches: [
        ['Isle of Kin', 'Volcanic Warrens'],
        ['Shrike Island'],
        ['Abandoned Prison', 'Solitary Confinement'],
      ],
    },
    {
      opensAt: 'Corrupted Expanse',
      branches: [["Asala's Dream"], ["Doryani's Dream"], ["Tavakai's Dream"]],
      endsOnVisit: true,
    },
  ];
  // The log watcher knows the dialogue that ends these. When it reported one branch but not another, that one is unfinished.
  const REPORTED_ENDS = new Set([
    'volcanic warrens', 'solitary confinement', 'the excavation', 'heart of the tribe', "asala's dream", "doryani's dream", "tavakai's dream",
  ]);

  /** The step to play now where branches can be played in any order (`isOpen`: it is in one of them), or null anywhere else. */
  const weaponEnds = PARALLEL_BRANCHES.find(group => group.weaponPieces).branches.map(branch => branch.at(-1));
  function passedWeaponGate(visited, completed, arrivedAfterIslands) {
    if (completed.has('arastas') || ['the excavation', 'ngakanu', 'heart of the tribe', 'oriath harbour']
      .some(name => visited.has(name) || completed.has(name))) return true;
    // A peaceful visit before the bosses cannot prove the Kingsmarch hand-in.
    const route = [...visited];
    const arrival = route.indexOf('arastas');
    return arrival >= 0 && weaponEnds.every(name => {
      const visit = route.indexOf(norm(name));
      return completed.has(norm(name)) && (arrivedAfterIslands ?? (visit >= 0 && visit < arrival));
    });
  }

  function findParallelStep({ guide, steps, visited, completed, reported, effectiveOrder, arrivedAfterIslands }) {
    const stepOf = (name) => steps.find((z) => norm(z.name) === norm(name));
    const isReached = (z) => effectiveOrder >= z.stepOrder || visited.has(norm(z.name)) || completed.has(norm(z.name));
    for (const { opensAt, branches: names, endsOnVisit, weaponPieces } of PARALLEL_BRANCHES) {
      const branches = names.map((branch) => branch.map(stepOf).filter(Boolean)).filter((branch) => branch.length);
      const members = branches.flat();
      const firstOrder = stepOf(opensAt)?.stepOrder;
      if (!members.length || !(effectiveOrder >= firstOrder || (weaponPieces && visited.has('kingsmarch') && effectiveOrder >= stepOf('The Black Chambers')?.stepOrder))) continue;
      const lastOrder = Math.max(...members.map((z) => z.stepOrder));
      const later = steps.filter((z) => z.stepOrder >= lastOrder && !members.includes(z));
      if (weaponPieces) {
        // Once all pieces are collected, the next required step is Arastas.
        if (later.some(z => z.name !== 'Arastas' && isReached(z))) continue;
        if (passedWeaponGate(visited, completed, arrivedAfterIslands)) {
          return { step: stepOf(completed.has('arastas') ? 'The Excavation' : 'Arastas'), isOpen: false };
        }
      } else if (later.some(isReached)) continue;

      const branchOf = (key) => branches.find((branch) => branch.some((z) => norm(z.name) === key));
      const standing = branchOf(norm(guide?.name));
      const latest = standing || branchOf([...visited].reverse().find(branchOf));
      const isReporting = members.some((z) => reported.has(norm(z.name)));
      const isPlayed = (branch) => {
        const end = norm(branch[branch.length - 1].name);
        if (completed.has(end)) return true;
        if (weaponPieces) return false;
        if (branch === standing || !visited.has(end) || (isReporting && REPORTED_ENDS.has(end))) return false;
        return Boolean(endsOnVisit) || branch !== latest;
      };
      const open = branches.filter((branch) => !isPlayed(branch));
      const branch = [latest, branchOf(norm(steps.find((z) => z.stepOrder === effectiveOrder)?.name)), open[0]].find((b) => open.includes(b));
      if (!branch) return later[0] ? { step: later[0], isOpen: false } : null;
      const here = branch.findIndex((z) => norm(z.name) === norm(guide?.name));
      const reached = branch.reduce((at, z, i) => (completed.has(norm(z.name)) ? i + 1 : visited.has(norm(z.name)) ? i : at), 0);
      return { step: branch[Math.max(here, reached)], isOpen: true };
    }
    return null;
  }

  function hasWaypoint(zone) {
    if (!zone) return false;
    if (zone.noWaypoint) return false;
    if (NO_WAYPOINT_ZONES.has(norm(zone.name))) return false;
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
      adj.get(ka).add(kb);
    };

    // One way only: many boss arenas have a portal to town that does not lead back in.
    for (const z of allZones || []) {
      for (const c of z.connectedZones || []) addEdge(z.name, c);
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
  function campaignPin(order, zones) {
    // RC16 pinned Blighted Crypt at 45. No current step occupies that position.
    return order === 45 ? zones.find((z) => z.name === 'Blighted Crypt')?.stepOrder ?? order : order;
  }

  const returnToFarrow = 'Expedition complete. Return to Farrow in Kingsmarch for the Verisium Anvil, then check off the hand-in.';
  function handedInMap(visited, checked, verisium) {
    return checked.has('pickup_dannig_hand_in') || visited.has("plunder's point") || visited.has('deserted post')
      || ['visited', 'expedition', 'manual', 'auto', 'verified'].includes(verisium?.v_a4_vault?.status);
  }

  // Route a manual pin to its prerequisite until the destination is unlocked.
  function routePrerequisite(target, visited, completed, progress, verisium) {
    if (!target || visited.has(norm(target.name)) || completed.has(norm(target.name))) return null;
    const checked = id => progress?.checkedRewards?.includes(id);
    const done = name => completed.has(norm(name)) || visited.has(norm(name));
    if (['The Matlan Waterways', 'The Azak Bog'].includes(target.name) && !done('The Matlan Waterways')
        && !checked('pickup_large_soul_core') && !checked('pickup_large_soul_core_altar') && !completed.has("jiquani's sanctum")) {
      return { nextZone: "Jiquani's Sanctum", objective: 'Get the Large Soul Core from Zicoatl. Use it at the Jungle Ruins altar to enter The Matlan Waterways.' };
    }
    if (target.name === 'Temple of Kopec' && !checked('pickup_temple_door_idol') && !completed.has('apex of filth') && !done('Utzaal')) {
      return { nextZone: 'Apex of Filth', objective: 'Take the Temple Door Idol from the Queen of Filth to open Temple of Kopec.' };
    }
    if (target.name === 'Ngakanu' && !completed.has('the excavation') && !done('Heart of the Tribe')) {
      return { nextZone: 'The Excavation', objective: 'Defeat Benedictus in The Excavation before sailing to Ngakanu.' };
    }
    if (target.name === 'Eye of Hinekora' && !checked('pickup_matiki_rescue') && !done('Halls of the Dead')) {
      return { nextZone: 'Kingsmarch', objective: 'Free Matiki from his cage after the island boss. Speak to Matiki and Makoru in Kingsmarch to unlock the voyage.' };
    }
    if (target.name === "Plunder's Point" && !handedInMap(visited, new Set(progress?.checkedRewards || []), verisium)) {
      const missing = MAP_PIECES.find(([id]) => !['auto', 'verified', 'manual'].includes(verisium?.[id]?.status));
      if (missing) return { nextZone: missing[1], objective: 'Collect the four Map Pieces and tick them in Verisium Runes. Visiting an island alone does not count.' };
      if (!checked('pickup_dannig_hand_in')) return { nextZone: 'Kingsmarch', objective: 'Give all four Map Pieces to Dannig in Kingsmarch, then sail with Makoru.' };
    }
    return null;
  }

  const MAP_PIECES = [['v_a4_isle_of_kin', 'Isle of Kin'], ['v_a4_whakapanu', 'Whakapanu Island'],
    ['v_a4_kedge_bay', 'Kedge Bay'], ['v_a4_shrike_island', 'Shrike Island']];

  function resolveSmartZoneView({ guide, allZones = [], charProgress = null, verisiumProgress = null }) {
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
        if (typeof z.stepOrder === 'number' && !OPTIONAL_BRANCH_ZONES.has(norm(z.name)) && visited.has(norm(z.name))) {
          if (z.stepOrder > autoFurthestOrder) autoFurthestOrder = z.stepOrder;
        }
      }
    }
    const reported = new Set((charProgress?.completedDialogueZones || []).map(norm)); // by the log
    const completed = new Set([...reported, ...(charProgress?.stepsMarkedDone || []).map(norm)]); // or by the player

    for (const zone of campaignSteps) {
      for (const drop of zone.questDrops || []) {
        if (!drop.completedByZone) continue;
        const key = norm(drop.completedByZone);
        if (charProgress?.uncheckedRewards?.includes(drop.checkId) && !charProgress.confirmedPickups?.includes(drop.checkId)) completed.delete(key);
        else if (charProgress?.checkedRewards?.includes(drop.checkId)) completed.add(key);
      }
    }

    const allOrderedSteps = (allZones || [])
      .filter((z) => typeof z.stepOrder === 'number')
      .sort((a, b) => a.stepOrder - b.stepOrder);
    const requiredSteps = allOrderedSteps.filter((z) => !OPTIONAL_BRANCH_ZONES.has(norm(z.name)));

    // Once the player has moved past the last step, a choice of that step means it is done.
    const lastOrder = campaignSteps[campaignSteps.length - 1]?.stepOrder;
    const afterCampaign = allOrderedSteps.find((z) => z.stepOrder > lastOrder && (visited.has(norm(z.name)) || norm(z.name) === norm(guide?.name)));
    const manualStepOrder = campaignPin(Number(charProgress?.manualStepOrder) || 0, allOrderedSteps);
    const hasManualOverride = manualStepOrder > 0 && !(afterCampaign && manualStepOrder >= lastOrder);
    const effectiveOrder = hasManualOverride ? manualStepOrder : Math.max(autoFurthestOrder, afterCampaign?.stepOrder || 0);

    let activeCampaignStep =
      campaignSteps.find((z) => z.stepOrder === effectiveOrder) ||
      allOrderedSteps.find((z) => z.stepOrder === effectiveOrder) ||
      campaignSteps.filter((z) => z.stepOrder <= effectiveOrder).pop() ||
      null;
    const parallel = hasManualOverride ? null : findParallelStep({ guide, steps: requiredSteps, visited, completed, reported, effectiveOrder, arrivedAfterIslands: charProgress?.arrivedAfterIslands });
    const parallelStep = parallel?.step;
    const weaponCount = weaponEnds.filter(name => completed.has(norm(name))).length;
    const weaponProgress = guide?.act === 4 && effectiveOrder >= 29 && ['Kingsmarch', 'Arastas'].includes(guide.name)
      ? passedWeaponGate(visited, completed, charProgress?.arrivedAfterIslands) || effectiveOrder >= allOrderedSteps.find(z => z.name === 'The Excavation')?.stepOrder
        ? 'The Search · Completed'
        : 'The Search · ' + weaponCount + '/3 Weapon Pieces · ' + (weaponCount === 3
          ? 'Speak to The Hooded One in Kingsmarch, then sail to Arastas.'
          : 'Shrike Island, Abandoned Prison and Isle of Kin. Speak to The Hooded One after each boss. Whakapanu is optional.'
            + (weaponEnds.some(name => visited.has(norm(name)) && !completed.has(norm(name))) ? ' Visited — tick each Weapon Piece when done.' : ''))
      : '';
    if (parallelStep) {
      activeCampaignStep = parallelStep;
    } else if (!hasManualOverride && completed.has(norm(activeCampaignStep?.name))) {
      activeCampaignStep = requiredSteps.find((z) => z.stepOrder >= effectiveOrder && !completed.has(norm(z.name))) || activeCampaignStep;
    }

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
    const zoneOrderByName = new Map();
    for (const z of allZones || []) {
      if (typeof z.stepOrder === 'number') zoneOrderByName.set(norm(z.name), z.stepOrder);
    }

    let stageOverride = null;
    if (!hasManualOverride && Array.isArray(guide.questStages)) {
      for (const st of guide.questStages) {
        const reqList = st.ifVisited || [];
        const blockerList = st.unlessVisited || [];
        const reqMet = reqList.length > 0 && reqList.every((zName) => visited.has(norm(zName)))
          && (st.ifCompleted || []).every((zName) => completed.has(norm(zName)));
        // Completion dialogue can point to the next zone before the player opens its entrance.
        const openingNextZone = st.ifCompleted?.length && effectiveOrder === zoneOrderByName.get(norm(st.nextZone));
        const blockersClear = blockerList.every((zName) => {
          const k = norm(zName);
          if (visited.has(k) || completed.has(k)) return false;
          if (openingNextZone && k === norm(st.nextZone)) return true;
          const bOrder = zoneOrderByName.get(k);
          if (typeof bOrder === 'number' && effectiveOrder >= bOrder) return false;
          return true;
        });
        // Also ensure the character hasn't already progressed beyond the stage's own trigger/target
        const maxReqOrder = reqList.reduce((mx, zName) => Math.max(mx, zoneOrderByName.get(norm(zName)) || 0), 0);
        const notPastStage = openingNextZone || maxReqOrder === 0 || effectiveOrder <= maxReqOrder;
        if (reqMet && blockersClear && notPastStage) {
          stageOverride = st;
          break;
        }
      }
    }

    if (guide.name === "Plunder's Point" && verisiumProgress?.v_a4_vault?.status === 'expedition') {
      stageOverride = { label: 'The Runeseeker', objective: returnToFarrow, nextZone: 'Kingsmarch' };
    }
    if (hasManualOverride && !stageOverride) {
      const gate = routePrerequisite(activeCampaignStep, visited, completed, charProgress, verisiumProgress);
      if (gate) stageOverride = { ...gate, label: activeCampaignStep.questName || activeCampaignStep.name };
    }

    // 2. Keep Current Quest sticky whenever visiting Town or ANY earlier zone (or while manual step differs),
    // EXCEPT:
    // - Endgame characters (effectiveOrder >= 59) backtracking to an earlier campaign zone for a missed buff/Runestone
    //   should see the LOCAL zone tips, boss, buff & Runestone FIRST instead of a 22-node route to Nexus!
    // - Optional side branches (Grand Arena, Blighted Crypt, Venom Crypts, etc.) should show local tips while inside!
    const zoneOrder = typeof guide.stepOrder === 'number' ? guide.stepOrder : 0;
    const isEndgameBacktrack = !hasManualOverride && effectiveOrder >= 59 && zoneOrder > 0 && zoneOrder < 59
      && Boolean(afterCampaign || guide.act !== activeCampaignStep?.act);
    const optional = OPTIONAL_BRANCH_ZONES.has(norm(guide.name));
    const isInsideOptionalBranch = optional && !charProgress?.stepsMarkedDone?.includes(guide.name);
    const finishedDetour = optional && !isInsideOptionalBranch && norm(activeCampaignStep?.name) !== norm(guide.name);
    const isRevisitingEarlier =
      !stageOverride &&
      !guide.isEndgameBossMap &&
      !isEndgameBacktrack &&
      !isInsideOptionalBranch &&
      !(guide.name === 'Arastas' && weaponProgress) &&
      effectiveOrder > 0 &&
      zoneOrder > 0 &&
      (finishedDetour || (parallelStep
        ? (effectiveOrder >= zoneOrder || guide.isTown || completed.has(norm(guide.name))) && norm(parallelStep.name) !== norm(guide.name)
        : hasManualOverride ? effectiveOrder !== zoneOrder : effectiveOrder > zoneOrder));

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
      ? 'Check your quest log for the next objective and any outstanding rewards.'
      : null;

    return {
      stageOverride,
      activeCampaignStep,
      // Where the step buttons start. After the campaign that is the last step, because a choice of it does not hold then.
      effectiveOrder: afterCampaign ? Math.min(effectiveOrder, lastOrder) : parallel && !parallel.isOpen ? parallelStep.stepOrder : effectiveOrder,
      // Set where branches can be played in any order. There the next number may skip a branch, so the check mark must
      // add this name to `stepsMarkedDone` instead of choosing a number.
      openBranchStep: parallel?.isOpen ? parallelStep.name : null,
      weaponProgress,
      isRevisitingEarlier,
      routeToQuest,
      infoPendingBanner,
    };
  }

  function sortBossAttacks(attacks = []) {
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

  function getBossRiskBadge(risk = '') {
    if (risk === 'scripted_kill') return { cls: 'scripted-kill', label: 'INSTANT DEATH' };
    if (risk === 'lethal_risk') return { cls: 'lethal-risk', label: 'LETHAL RISK' };
    if (risk === 'danger') return { cls: 'danger', label: 'DANGER' };
    return { cls: 'normal', label: 'TIP' };
  }

  function renderBossAttacksGuideHtml(attacks = [], searchQuery = '') {
    const sorted = sortBossAttacks(attacks);
    if (!sorted.length) return '';
    const q = norm(searchQuery);
    const lethalCount = sorted.filter((a) => a?.risk === 'scripted_kill' || a?.risk === 'lethal_risk').length;
    const rows = sorted.map((atk) => {
      const rm = getBossRiskBadge(atk?.risk);
      const metaParts = [atk?.phase, atk?.actor].filter(Boolean);
      const metaTag = metaParts.length ? ` <span class="muted small">(${esc(metaParts.join(' · '))})</span>` : '';
      const hay = [atk?.name, atk?.cue, atk?.response, atk?.effect, atk?.phase, atk?.actor].filter(Boolean).join(' ').toLowerCase();
      const shouldOpen = Boolean(q && hay.includes(q));
      return `<details class="boss-attack-details"${shouldOpen ? ' open' : ''}>
        <summary><span class="boss-risk-badge ${rm.cls}">${rm.label}</span> <strong>${esc(atk?.name || 'Attack')}</strong>${metaTag} <span class="boss-atk-caret">▾</span></summary>
        <div class="boss-attack-detail-body">
          ${atk?.cue ? `<div><strong>Cue:</strong> ${esc(atk.cue)}</div>` : ''}
          ${atk?.response ? `<div><strong>Dodge:</strong> ${esc(atk.response)}</div>` : ''}
          ${atk?.effect ? `<div class="muted small"><strong>Effect:</strong> ${esc(atk.effect)}</div>` : ''}
        </div>
      </details>`;
    }).join('');
    return `<div class="boss-guide-attacks-wrap">
      <div class="boss-guide-attacks-head">Key Attacks &amp; Mechanics (${sorted.length}${lethalCount ? ` · ${lethalCount} Lethal` : ''}) — click any move for dodge timing</div>
      ${rows}
    </div>`;
  }

  function mergeAttackLists(existing = [], incoming = []) {
    const out = [];
    const seen = new Set();
    for (const list of [existing, incoming]) {
      for (const atk of Array.isArray(list) ? list : []) {
        if (!atk || !atk.name) continue;
        const k = norm(atk.id || atk.name);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(atk);
      }
    }
    return out;
  }

  function buildBossDirectory(allZones = [], extraBosses = []) {
    const groups = [
      { id: 'campaign-1-4', icon: '⚔️', title: 'Campaign Bosses (Acts 1–4)', items: [] },
      { id: 'campaign-5-6', icon: '🆕', title: 'Campaign Bosses (Acts 5–6)', items: [] },
      { id: 'expedition', icon: '🧭', title: 'Expedition Logbook / Saga Bosses (Vorana, Medved, Uhtred, Olroth)', items: [] },
      { id: 'conqueror', icon: '⚔️', title: 'Conquerors of Wraeclast 1.0 Castle & Sanctuary Bosses', items: [] },
      { id: 'anomaly', icon: '🔥', title: 'Endgame Chase-Drop Anomaly Bosses', items: [] },
      { id: 'citadel', icon: '🏰', title: 'Endgame Citadel Bosses (Crisis Fragments)', items: [] },
      { id: 'pinnacle', icon: '👑', title: 'Ascendancy Trial & Pinnacle Bosses', items: [] },
      { id: 'atlas-maps', icon: '🗺️', title: 'Endgame Atlas Waystone Map Bosses', items: [] },
    ];
    const byId = Object.fromEntries(groups.map((g) => [g.id, g]));
    const bossByKey = new Map();

    const mergeIntoExisting = (existing, incoming) => {
      if (incoming.damageType && (!existing.damageType || incoming.damageType.length > existing.damageType.length)) {
        existing.damageType = incoming.damageType;
      }
      if (incoming.watchOut && (!existing.watchOut || incoming.watchOut.length > existing.watchOut.length)) {
        existing.watchOut = incoming.watchOut;
      }
      if (incoming.special && (!existing.special || incoming.special.length > existing.special.length)) {
        existing.special = incoming.special;
      }
      if (incoming.knownBug && (!existing.knownBug || incoming.knownBug.length > existing.knownBug.length)) {
        existing.knownBug = incoming.knownBug;
      }
      if (incoming.location && !existing.location.includes(incoming.zoneName || incoming.location)) {
        existing.location = `${existing.location} / ${incoming.location}`;
      }
      existing.attacks = mergeAttackLists(existing.attacks, incoming.attacks);
      const dropSet = new Set([...(existing.drops || []), ...(incoming.drops || [])]);
      existing.drops = Array.from(dropSet);
      const aliasSet = new Set([...(existing.aliases || []), ...(incoming.aliases || [])]);
      existing.aliases = Array.from(aliasSet);
      const srcSet = new Set([...(existing.sources || []), ...(incoming.sources || [])]);
      existing.sources = Array.from(srcSet);
      existing.infoPending = Boolean(existing.infoPending && incoming.infoPending);
    };

    for (const z of allZones || []) {
      if (!z.bossTips && !z.isEndgameBossMap) continue;
      const bossRewards = new Set(z.bossTips?.dropRewardIds || []);
      const entry = {
        id: z.bossTips?.id || '',
        familyId: z.bossTips?.familyId || '',
        boss: z.bossTips?.boss || z.bossName || z.name,
        location: `${formatActLabel(z.act)} · ${z.name}${z.areaLevel ? ` (Lv ${z.areaLevel})` : ''}`,
        zoneName: z.name,
        aliases: Array.isArray(z.aliases) ? z.aliases.slice() : [],
        damageType: z.bossTips?.damageType || '',
        watchOut: z.bossTips?.watchOut || '',
        special: z.bossTips?.special || '',
        knownBug: z.bossTips?.knownBug || '',
        attacks: Array.isArray(z.bossTips?.attacks) ? z.bossTips.attacks.slice() : [],
        drops: [
          ...(z.chaseDrops || []),
          ...(z.rewards || []).filter(r => !r.notFromBoss && (r.permanent || bossRewards.has(r.id))).map(r => r.permanent ? `★ ${r.reward}` : r.reward),
        ],
        sources: Array.isArray(z.sources) ? z.sources.slice() : [],
        infoPending: Boolean(z.infoPending),
      };
      const key = entry.id ? `id:${norm(entry.id)}` : `zone:${norm(z.act)}:${norm(z.name)}:${norm(entry.boss)}`;
      if (bossByKey.has(key)) {
        mergeIntoExisting(bossByKey.get(key), entry);
        continue;
      }
      bossByKey.set(key, entry);

      if (z.act === 'Endgame Anomaly') byId.anomaly.items.push(entry);
      else if (z.act === 'Endgame Citadel') byId.citadel.items.push(entry);
      else if (z.act === 'Endgame Expedition') byId.expedition.items.push(entry);
      else if (z.act === 'Endgame Conqueror') byId.conqueror.items.push(entry);
      else if (z.act === 'Endgame Pinnacle') byId.pinnacle.items.push(entry);
      else if (z.act === 'Endgame Map' || z.act === 'Endgame') byId['atlas-maps'].items.push(entry);
      else if (typeof z.act === 'number' && z.act >= 5) byId['campaign-5-6'].items.push(entry);
      else byId['campaign-1-4'].items.push(entry);
    }

    for (const b of extraBosses || []) {
      const extraEntry = {
        id: b.id || '',
        familyId: b.familyId || '',
        boss: b.boss,
        location: b.location || b.category || 'Endgame',
        zoneName: b.location || '',
        aliases: Array.isArray(b.aliases) ? b.aliases.slice() : [],
        damageType: b.damageType || '',
        watchOut: b.watchOut || '',
        special: b.special || '',
        knownBug: b.knownBug || '',
        attacks: Array.isArray(b.attacks) ? b.attacks.slice() : [],
        drops: b.drops || [],
        sources: Array.isArray(b.sources) ? b.sources.slice() : ['poe2db', 'poe2wiki', 'maxroll'],
        infoPending: false,
      };
      const key = extraEntry.id ? `id:${norm(extraEntry.id)}` : `extra:${norm(extraEntry.location)}:${norm(extraEntry.boss)}`;
      const existingByName = !bossByKey.has(key)
        ? Array.from(bossByKey.values()).find((e) => norm(e.boss) === norm(extraEntry.boss))
        : null;
      if (bossByKey.has(key)) {
        mergeIntoExisting(bossByKey.get(key), extraEntry);
        continue;
      }
      if (existingByName) {
        mergeIntoExisting(existingByName, extraEntry);
        continue;
      }
      bossByKey.set(key, extraEntry);
      byId.pinnacle.items.push(extraEntry);
    }

    return groups.filter((g) => g.items.length > 0);
  }

  // Cross-zone pickups reference the destination reward. Never add a second
  // permanent bonus to the checklist for the same turn-in.
  function isCampaignBuff(reward) {
    return Boolean(reward.permanent && !reward.pickup && reward.id);
  }

  function renderQuestDrops(zone, progress, verisium, interactive = false) {
    if (!Array.isArray(zone?.questDrops) || !zone.questDrops.length) return '';
    const checked = new Set(progress?.checkedRewards || []);
    const unlocked = (id) => ['auto', 'manual', 'verified'].includes(verisium?.[id]?.status);
    const completed = new Set([...(progress?.completedDialogueZones || []), ...(progress?.stepsMarkedDone || [])].map(norm));
    const visited = new Set((progress?.visitedZones || []).map(norm));
    const weaponGate = passedWeaponGate(visited, completed, progress?.arrivedAfterIslands);
    const hasMap = handedInMap(visited, checked, verisium);
    const rows = zone.questDrops.map(({ item, instructions, rewardId, pickupId, verisiumId, checkId, completedByVisit, completedByZone }) => {
      if (verisiumId === 'v_a4_vault' && verisium?.v_a4_vault?.status === 'expedition') {
        return '<div class="quest-drop"><strong>✓ Expedition complete · ' + esc(item) + '</strong> Return to Farrow in Kingsmarch.</div>';
      }
      const inferred = (weaponGate && weaponEnds.includes(completedByZone)) || completed.has(norm(completedByZone)) || completedByVisit?.some(name => visited.has(norm(name)) || completed.has(norm(name)));
      const collected = checkId && (checked.has(checkId) || (inferred && !progress?.uncheckedRewards?.includes(checkId)));
      const done = collected || checked.has(rewardId) || (verisiumId && (unlocked(verisiumId)
        || (hasMap && MAP_PIECES.some(([id]) => id === verisiumId) && verisium?.[verisiumId]?.status !== 'manual_off')));
      const marker = verisiumId
        ? done ? unlocked('v_a4_vault') ? '✓ Verisium Unlocked Here · ' : '✓ Map Piece Collected · '
          : verisium?.[verisiumId]?.status === 'nearby'
          ? 'Farrow Sensed Runestone Nearby — Click It! · ' : 'NOT FOUND YET · '
        : done ? '✓ Done · ' : checked.has(pickupId) ? 'Collected · ' : rewardId ? '★ ' : '• ';
      const check = interactive && checkId ? '<input type="checkbox" data-pickup="' + esc(checkId) + '" aria-label="' + esc(item) + '"' + (done ? ' checked' : '') + '> ' : '';
      return '<div class="quest-drop' + (done ? ' done' : rewardId ? ' permanent' : '') + '"><strong>'
        + check + marker + esc(item) + '</strong> ' + esc(instructions) + '</div>';
    });
    return '<div class="zone-section quest-drops"><div class="zone-section-label">In this area</div>' + rows.join('') + '</div>';
  }

  function renderPoE2GuideTab({
    containerEl,
    allZones = [],
    extraBosses = [],
    sourceDirectory = null,
    subTab = 'zones',
    searchQuery = '',
    charProgress = null,
    verisiumProgress = null,
    dialogueStatus = null,
    onToggleReward = null,
    onToggleVerisium = null,
    onResetVerisiumEntry = null,
    onScanVerisiumLog = null,
    onScanVerisiumTome = null,
    onRefreshDialogueStatus = null,
    onDismissDialogueNotice = null,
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
        { key: '1', icon: '🌲', label: 'Act 1 — Ogham & Clearfell · Elemental resistances 0%' },
        { key: '2', icon: '🏜️', label: 'Act 2 — Vastiri Desert · Elemental resistances −10%' },
        { key: '3', icon: '🌿', label: 'Act 3 — Vaal Jungle & Utzaal · Elemental resistances −20%' },
        { key: '4', icon: '⛵', label: 'Act 4 — Karui Archipelago · Elemental resistances −30%' },
        { key: '5', icon: '🏛️', label: 'Act 5 — Oriath · Elemental resistances −40%' },
        { key: '6', icon: '👁️', label: 'Act 6 — The Beast & Nexus · Elemental resistances −50%' },
        { key: 'Endgame Hub', icon: '⚓', label: 'Endgame Hubs & Towns · Elemental resistances −60%' },
        { key: 'Endgame Expedition', icon: '🧭', label: 'Endgame Expedition Bosses (Vorana, Medved, Uhtred, Olroth)' },
        { key: 'Endgame Pinnacle', icon: '👑', label: 'Endgame Pinnacle Boss Arenas' },
        { key: 'Endgame Conqueror', icon: '⚔️', label: 'Conquerors of Wraeclast 1.0 Castles & Sanctuary' },
        { key: 'Endgame Anomaly', icon: '🔥', label: 'Endgame Chase-Drop Anomaly Maps' },
        { key: 'Endgame Citadel', icon: '🏰', label: 'Endgame Citadels (Pinnacle Keys)' },
        { key: 'Endgame Map', icon: '🗺️', label: 'Endgame Atlas Maps (Boss Tips)' },
      ];
      const bucketFor = z => z.name === 'The Ziggurat Refuge' ? 'Endgame Hub' : z.act === 'Endgame' ? 'Endgame Map' : String(z.act ?? '');
      // Include any extra act categories dynamically so no zone is ever hidden
      const knownBucketKeys = new Set(actBuckets.map((b) => b.key));
      for (const z of allZones || []) {
        const ak = bucketFor(z);
        if (ak && !knownBucketKeys.has(ak)) {
          knownBucketKeys.add(ak);
          actBuckets.push({ key: ak, icon: '🗺️', label: ak });
        }
      }

      let anyShown = false;
      for (const bucket of actBuckets) {
        const zonesInAct = (allZones || []).filter((z) => bucketFor(z) === bucket.key);
        const matching = zonesInAct.filter((z) => {
          if (!q) return true;
          const hay = [
            z.name,
            ...(z.aliases || []),
            z.questName,
            z.requiredObjective,
            z.nextZone,
            z.bossName,
            z.bossTips?.boss,
            z.bossTips?.watchOut,
            z.bossTips?.special,
            z.bossTips?.knownBug,
            ...(z.bossTips?.attacks || []).map((a) => `${a.name || ''} ${a.cue || ''} ${a.response || ''} ${a.effect || ''} ${a.phase || ''} ${a.actor || ''}`),
            ...(z.chaseDrops || []),
            ...(z.questDrops || []).flatMap((drop) => [drop.item, drop.instructions]),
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
          const permanent = (z.rewards || []).filter(isCampaignBuff);
          const permCount = permanent.length;
          const rewardText = [...new Set(permanent.map(r => r.reward || r.label).filter(Boolean))].join(' · ');
          const rewardBadges = [...new Set(permanent.map(r => {
            if (/tattoo/i.test([r.id, r.type, r.target].join(' '))) return 'Tattoos';
            if (typeof r.pillLabel === 'string' && r.pillLabel.trim().length <= 30) return r.pillLabel.trim();
            const passive = String(r.reward || '').match(/\+\d+(?= Weapon Set Passive Skill Points?)/i)?.[0];
            return passive ? passive + ' Passive Points' : '';
          }).filter(Boolean))].join(' · ');
          const badges = [
            z.areaLevel ? `Lv ${z.areaLevel}` : '',
            z.questName ? z.questName : '',
            rewardBadges || (permCount ? `★ ${permCount} Perm Buff${permCount > 1 ? 's' : ''}` : ''),
            isVisited ? '✓ Visited' : '',
          ]
            .filter(Boolean)
            .join(' · ');

          zDet.innerHTML = `<summary><strong>${esc(z.name)}</strong> <span class="muted small" title="${esc(rewardText)}">· ${esc(badges)}</span> ▾</summary>`;

          const body = document.createElement('div');
          body.className = 'guide-card-body';

          const parts = [];
          if (z.infoPending) {
            parts.push(
              '<div class="guide-pending-banner">Check your quest log for the next objective and any outstanding rewards.</div>'
            );
          }
          parts.push(renderQuestDrops(z, charProgress, verisiumProgress, Boolean(onToggleReward)));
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
              `<div class="boss-tip-box" style="margin-top:4px;"><div class="zone-section-label" style="color:#ffb4b4;">☠ Boss · ${esc(z.bossTips.boss)}${z.bossTips.damageType ? ` (${esc(z.bossTips.damageType)})` : ''}</div><div><strong>Watch &amp; Dodge:</strong> ${esc(z.bossTips.watchOut)}</div>${renderBossAttacksGuideHtml(z.bossTips.attacks, searchQuery)}${z.bossTips.special ? `<div class="muted small" style="margin-top:4px;"><strong>Special:</strong> ${esc(z.bossTips.special)}</div>` : ''}${z.bossTips.knownBug ? `<div class="boss-bug-warn">${esc(z.bossTips.knownBug)}</div>` : ''}</div>`
            );
          }
          body.innerHTML = parts.join('');

          for (const box of body.querySelectorAll('[data-pickup]')) {
            box.onchange = () => onToggleReward(box.dataset.pickup, box.checked);
          }
          // Track pickups separately from permanent campaign bonuses.
          if ((z.rewards || []).length) {
            const rewWrap = document.createElement('div');
            rewWrap.className = 'guide-rewards-wrap';
            for (const r of z.rewards) {
              const row = document.createElement('label');
              row.className = `guide-reward-row ${r.permanent ? 'permanent' : ''}`;
              if ((isCampaignBuff(r) || r.pickup) && r.id && onToggleReward) {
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

          const zoneSrcHtml = renderSourcesDropdownHtml(
            Array.isArray(z.sources) && z.sources.length ? z.sources : ['poe2db', 'poe2wiki', 'maxroll'],
            sourceDirectory
          );
          if (zoneSrcHtml) {
            const srcWrap = document.createElement('div');
            srcWrap.innerHTML = zoneSrcHtml;
            body.appendChild(srcWrap.firstElementChild);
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
          const hay = [
            b.boss,
            b.location,
            b.zoneName,
            ...(b.aliases || []),
            b.damageType,
            b.watchOut,
            b.special,
            b.knownBug,
            ...(b.attacks || []).map((a) => `${a.name || ''} ${a.cue || ''} ${a.response || ''} ${a.effect || ''} ${a.phase || ''} ${a.actor || ''}`),
            ...(b.drops || []),
          ]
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
              '<div class="guide-pending-banner">Leave room to dodge while you learn the boss’s attacks.</div>'
            );
          }
          if (b.damageType) {
            parts.push(`<div class="small"><span class="muted">Damage / Res Tip:</span> <strong>${esc(b.damageType)}</strong></div>`);
          }
          if (b.watchOut) {
            parts.push(`<div><strong>Watch Out &amp; Dodge:</strong> ${esc(b.watchOut)}</div>`);
          }
          if (Array.isArray(b.attacks) && b.attacks.length) {
            parts.push(renderBossAttacksGuideHtml(b.attacks, searchQuery));
          }
          if (b.special) {
            parts.push(`<div class="muted small"><strong>Special Mechanics:</strong> ${esc(b.special)}</div>`);
          }
          if (b.knownBug) {
            parts.push(`<div class="boss-bug-warn">${esc(b.knownBug)}</div>`);
          }
          if (b.drops && b.drops.length) {
            parts.push(
              `<div style="margin-top:4px;"><strong style="color:#f5d48e;">Notable Drops / Rewards:</strong> ${b.drops.map((d) => `<div class="reward-item permanent">• ${esc(d)}</div>`).join('')}</div>`
            );
          }
          const bossSrcHtml = renderSourcesDropdownHtml(
            Array.isArray(b.sources) && b.sources.length ? b.sources : ['poe2db', 'poe2wiki', 'maxroll'],
            sourceDirectory
          );
          if (bossSrcHtml) parts.push(bossSrcHtml);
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

    // SUB-TAB 3: PERMANENT BUFFS CHECKLIST (Per-Character! Auto-Synced from PoB2 XML + Client.txt!)
    if (subTab === 'buffs') {
      const perms = [];
      for (const z of allZones || []) {
        for (const r of z.rewards || []) {
          if (!isCampaignBuff(r)) continue;
          const hay = `${z.act} ${z.name} ${z.questName || ''} ${r.target} ${r.reward}`.toLowerCase();
          perms.push({ z, r, hay });
        }
      }
      const rewardSources = (charProgress?.rewardSources && typeof charProgress.rewardSources === 'object') ? charProgress.rewardSources : {};
      const countDone = (list) => `${list.filter(({ r }) => r.id && checked.has(r.id)).length} / ${list.length}`;
      const campaignPerms = perms.filter(({ z }) => typeof z.act === 'number');
      const endgamePerms = perms.filter(({ z }) => typeof z.act !== 'number');
      const summary = document.createElement('div');
      summary.className = 'inbox-header-note';
      summary.style.flexDirection = 'column';
      summary.style.alignItems = 'stretch';
      summary.style.gap = '4px';
      summary.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span><strong>Permanent Campaign Buffs Collected:</strong> ${countDone(campaignPerms)}${endgamePerms.length ? ` · <strong>Endgame:</strong> ${countDone(endgamePerms)}` : ''} (saved per character)</span>
          <span class="muted small">Stat buffs auto-sync from Path of Building 2 · +2 Weapon Set Passive Skill Point books auto-check live from Client.txt</span>
        </div>
        ${renderSourcesDropdownHtml(['poe2db', 'poe2wiki', 'pathofexilegg', 'poevault', 'maxroll'], sourceDirectory)}
      `;
      containerEl.appendChild(summary);

      const list = document.createElement('div');
      list.className = 'rx-option-list';
      for (const { z, r, hay } of perms) {
        if (q && !hay.includes(q)) continue;
        const row = document.createElement('label');
        row.className = 'rx-option-row';
        row.style.cursor = 'pointer';
        const isDone = Boolean(r.id && checked.has(r.id));
        const srcTag = r.id ? rewardSources[r.id] : '';
        const srcBadge = isDone
          ? (srcTag === 'pob2'
            ? '<span class="buff-src-badge auto-pob">✓ Auto (PoB2)</span>'
            : srcTag === 'clientlog'
              ? '<span class="buff-src-badge auto-log">✓ Auto (Log)</span>'
              : '<span class="buff-src-badge manual">✓ Checked</span>')
          : '';
        row.innerHTML = `
          <div style="display:flex;align-items:flex-start;gap:8px;width:100%;">
            <input type="checkbox" ${isDone ? 'checked' : ''} style="margin-top:3px;" />
            <div style="flex:1;min-width:0;${isDone ? 'opacity:0.72;' : ''}">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong style="${isDone ? 'text-decoration:line-through;' : ''}">${esc(formatActLabel(z.act))} · ${esc(z.name)}</strong>
                <span style="color:#f5d48e;${isDone ? 'text-decoration:line-through;' : ''}">— ${esc(r.reward)}</span>
                ${srcBadge}
              </div>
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

    // SUB-TAB 3B: FULL RUNES, SOUL CORES & IDOLS REFERENCE CATALOG (Moved out of Build Advisor!)
    if (subTab === 'runes') {
      const intro = document.createElement('div');
      intro.className = 'inbox-header-note';
      intro.style.flexDirection = 'column';
      intro.style.alignItems = 'stretch';
      intro.style.gap = '4px';
      intro.innerHTML = `
        <div><strong>🔥 Complete Socketable Catalog (Expedition Runes, Soul Cores &amp; Idols)</strong></div>
        <div class="small muted">Browse every high-impact Expedition Exclusive Rune, Trials of Chaos Soul Core, Core Rune &amp; Azmerian Idol here. For socketables filtered specifically to <em>your equipped weapon &amp; build</em>, check <strong>Build Advisor → Buffs, Runes &amp; Checks</strong>!</div>
      `;
      containerEl.appendChild(intro);

      let anyShown = false;
      for (const grp of FULL_RUNES_SOUL_CORES_CATALOG) {
        const matching = grp.items.filter((it) => {
          if (!q) return true;
          return `${grp.title} ${it.name} ${it.slot} ${it.effect} ${it.source} ${it.bestFor}`.toLowerCase().includes(q);
        });
        if (!matching.length) continue;
        anyShown = true;

        const det = document.createElement('details');
        det.className = 'rx-cat';
        det.open = true;
        det.innerHTML = `<summary>${grp.icon} ${esc(grp.title)} (${matching.length}) ▾</summary>`;

        const body = document.createElement('div');
        body.className = 'guide-card-body';
        body.innerHTML = matching
          .map(
            (it) => `
            <div class="build-expedition-rune">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong class="small gold-text">${esc(it.name)}</strong>
                <span class="pill">${esc(it.slot)}</span>
              </div>
              <div class="small" style="margin-top:2px;">${esc(it.effect)}</div>
              <div class="muted" style="font-size:10.5px;margin-top:2px;">${esc(it.source)} · Best for: ${esc(it.bestFor)}</div>
            </div>`
          )
          .join('') + renderSourcesDropdownHtml(grp.sources, sourceDirectory);
        det.appendChild(body);
        containerEl.appendChild(det);
      }
      if (!anyShown) {
        containerEl.innerHTML = `<div class="muted small">No runes, soul cores, or idols matched "${esc(searchQuery)}".</div>`;
      }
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
                '<strong>3rd Set (6 pts):</strong> Drop &amp; clear a <strong>3-Floor Djinn Barya (Area Lv 60+)</strong> <em>OR</em> a <strong>10-Room Inscribed Ultimatum (Area Lv 65+ or 75+)</strong>. A 7-room run only awards points 3–4.',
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
                'After 10 trials you can continue twice. Each further success gives a different Fate fragment.',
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
          .join('') + renderSourcesDropdownHtml(['poe2db', 'poe2wiki', 'maxroll', 'mobalytics'], sourceDirectory);
        det.appendChild(body);
        containerEl.appendChild(det);
      }
      if (!anyShown) {
        containerEl.innerHTML = `<div class="muted small">No Ascendancy Trial tips matched "${esc(searchQuery)}".</div>`;
      }
      return;
    }

    // SUB-TAB 5: VERISIUM RUNES & ANVIL (POE 2 1.0 ACT 4 THE RUNESEEKER + TOME OCR + INTERACTIVE CHECKLIST!)
    if (subTab === 'verisium') {
      const stages = [
        {
          icon: '⛵',
          title: "Act 4 — The Runeseeker (4 Map Pieces, Plunder's Point & Verisium Anvil)",
          reward: 'Unlocks the Verisium Anvil (+300 Verisium), Armor & Weapon Runeforging, and the 16 Ancient Runes in your Runeshape Tome.',
          items: [
            { id: 'v_a4_isle_of_kin', kind: 'map_piece', zone: 'Isle of Kin', label: 'Isle of Kin (Torn Map Piece 1/4)', detail: 'Search the Flayed Sailor by the wreck on Isle of Kin. Give all four pieces to Dannig in Kingsmarch before sailing with Makoru.' },
            { id: 'v_a4_whakapanu', kind: 'map_piece', zone: 'Whakapanu Island', label: 'Whakapanu Island (Frayed Map Piece 2/4)', detail: 'Search the Petrified Pirate on Whakapanu Island. Give all four pieces to Dannig in Kingsmarch before sailing with Makoru.' },
            { id: 'v_a4_kedge_bay', kind: 'map_piece', zone: 'Kedge Bay', label: 'Kedge Bay (Ripped Map Piece 3/4)', detail: "Open Dead Man's Chest at Smuggler's Stash in Kedge Bay. Give all four pieces to Dannig in Kingsmarch before sailing with Makoru." },
            { id: 'v_a4_shrike_island', kind: 'map_piece', zone: 'Shrike Island', label: 'Shrike Island (Ragged Map Piece 4/4)', detail: 'Click the Impaled Karui at the Corpse Nest on Shrike Island. Give all four pieces to Dannig in Kingsmarch before sailing with Makoru.' },
            { id: 'v_a4_vault', kind: 'vault', zone: "Plunder's Point", label: "🏛️ Plunder's Point / Deserted Post → Kingsmarch Verisium Anvil", detail: "Turn in all 4 Map Pieces to Dannig in Kingsmarch, sail with Makoru to Plunder's Point, clear the Expedition, enter Deserted Post & summon Farrow, then return to Farrow in Kingsmarch for 300 Verisium & the Verisium Anvil!" },
          ],
        },
        {
          icon: '🔮',
          title: 'Endgame — The 16 Ancient Runes (Check in Runeshape Tome · Press B)',
          reward: 'Open underground caves in Endgame Expedition maps using explosives to uncover any recipes still marked "Undiscovered" in your Tome.',
          collapsedByDefault: true,
          items: [
            { id: 'v_ar_splinters', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Splinters', detail: 'Weapon Runeforging recipe — click Scan Runeshape Tome (B) or check off manually.' },
            { id: 'v_ar_horde', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of the Horde', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_animosity', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Animosity', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_blades', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Blades', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_extraction', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Extraction', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_mechanism', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Mechanism', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_detonation', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Detonation', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_retaliation', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Retaliation', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_dueling', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Dueling', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_titan', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of the Titan', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_shattering', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Shattering', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_prowess', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Prowess', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_control', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Control', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_discovery', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Discovery', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_decay', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Decay', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
            { id: 'v_ar_witchcraft', kind: 'ancient_rune', zone: 'Runeshape Tome (B)', label: 'Ancient Rune of Witchcraft', detail: 'Weapon Runeforging recipe in your Runeshape Tome (B).' },
          ],
        },
      ];

      const vMap = (verisiumProgress && typeof verisiumProgress === 'object') ? verisiumProgress : {};
      const isDoneStatus = (st) => st === 'manual' || st === 'verified' || st === 'auto';
      const hasMap = handedInMap(visited, checked, vMap);
      const getItemState = (it) => {
        const rec = vMap[it.id];
        const vault = vMap.v_a4_vault?.status;
        if (it.kind === 'map_piece' && hasMap && !isDoneStatus(rec?.status) && rec?.status !== 'manual_off') {
          return { status: vault === 'manual' ? 'manual' : 'auto', evidence: "The voyage to Plunder's Point requires all four Map Pieces." };
        }
        if (rec && rec.status) return rec;
        if (it.kind !== 'ancient_rune' && visited.has(norm(it.zone))) {
          return { status: 'visited', evidence: 'You visited this zone — double-check if you picked up the Map Piece / completed Plunder\'s Point!' };
        }
        return { status: 'missing', evidence: '' };
      };

      const campaignItems = stages[0].items;
      const campaignDone = campaignItems.filter((it) => isDoneStatus(getItemState(it).status)).length;
      const ancientItems = stages[1].items;
      const ancientDone = ancientItems.filter((it) => isDoneStatus(getItemState(it).status)).length;
      const vault = campaignItems.find(it => it.kind === 'vault');
      const atVault = ['visited', 'nearby'].includes(getItemState(vault).status);
      const fieldComplete = getItemState(vault).status === 'expedition';
      const nextMissing = fieldComplete ? { ...vault, zone: 'Kingsmarch', detail: returnToFarrow } : atVault
        ? { ...vault, detail: 'Complete the Expedition, summon Farrow in Deserted Post and return to Kingsmarch.' }
        : campaignItems.find(it => !isDoneStatus(getItemState(it).status)) || null;
      const pct = Math.round((campaignDone / Math.max(1, campaignItems.length)) * 100);

      // Determine player's live read-only Runeshape Tome keybind from poe2_production_Config.ini
      const rk = dialogueStatus?.runeshapeKeybind || null;
      const tomeKeyTag = rk?.found
        ? (rk.bound && rk.keyLabel ? `(${rk.keyLabel})` : '(Unbound)')
        : '(Default: B)';
      const tomeHowToHtml = rk?.found && rk.bound && rk.keyLabel
        ? `<strong>How to open Runeshape Tome:</strong> Press <strong>${esc(rk.keyLabel)}</strong> in PoE 2 to open your Runeshape Tome first, then click <strong>Scan Runeshape Tome</strong> and snip the recipe list.`
        : rk?.found && rk.bound === false
          ? `<strong>⚠ Runeshape Tome keybind is Unbound in PoE 2</strong> (${esc((rk.inputMode || 'current').toUpperCase())} bindings): Go to <strong>PoE 2 Options → Input → Open Expedition / Runeshape Panel</strong> to bind a key (or open it from the bottom-right in-game menu), pull up the Tome first, then click <strong>Scan Runeshape Tome</strong>.`
          : `<strong>How to open Runeshape Tome:</strong> Default key is <strong>B</strong> (or check <strong>PoE 2 Options → Input → Open Expedition / Runeshape Panel</strong> if you rebound B). Open the Tome in-game first, then click Scan!`;

      // Plain-English explanation banner (PoE 2 1.0 Conquerors of Wraeclast — Runes of Aldur went core in Act 4!)
      const warn = document.createElement('div');
      warn.className = 'verisium-banner';
      warn.innerHTML = `<strong>🔮 How Verisium Runes &amp; Crafting Work in PoE 2 1.0:</strong> In <strong>1.0 (Conquerors of Wraeclast)</strong>, Farrow and the Verisium Anvil moved to <strong>Act 4 (Kingsmarch)</strong> — <strong>the old 0.5 Act 1–3 Runestones &amp; Vaults no longer spawn</strong>, so you don't need to hunt Runestones in Acts 1–3! Talk to <strong>Farrow in Kingsmarch (Act 4)</strong>, collect the <strong>4 Treasure Map Pieces</strong> across the islands, give all four to <strong>Dannig in Kingsmarch</strong>, then sail with <strong>Makoru</strong> and clear <strong>Plunder's Point / Deserted Post</strong> to unlock the <strong>Verisium Anvil (+300 Verisium)</strong> and your <strong>Runeshape Tome ${esc(tomeKeyTag)}</strong>. After the unlock you can place Farrow in your hideout. In Endgame maps, use <strong>Expedition explosives</strong> on underground caves to uncover any remaining hidden recipes.${renderSourcesDropdownHtml(['poe2db', 'poe2wiki', 'ggg', 'reddit'], sourceDirectory)}`;
      containerEl.appendChild(warn);

      // PoE 2 "Output Dialogue to Chat" strictly read-only status banner (never modifies PoE 2 files!)
      if (dialogueStatus && dialogueStatus.found && dialogueStatus.enabled === false) {
        const dBanner = document.createElement('div');
        dBanner.className = 'verisium-dialogue-alert warn';
        dBanner.innerHTML = `
          <div style="flex:1;min-width:220px;">
            <strong>⚠ PoE 2's "Output Dialogue to Chat" is currently OFF</strong>
            <div class="small" style="margin-top:2px;">
              PoE 2 only writes Farrow's Runestone &amp; Vault callouts to <code>Client.txt</code> when this setting is ON. PoE2 Companion never modifies your PoE 2 settings file — turn it on in-game in 3 seconds: <strong>Options → UI → Chat → Output Dialogue to Chat (ON)</strong>, click <strong>Save</strong>, then click <strong>Re-check Setting</strong>.
            </div>
            <div class="small muted" style="margin-top:3px;"><strong>Heads up:</strong> Any Runestones or Vaults you already found <em>before</em> turning this on won't populate from your log — check past ones off manually below or use <strong>Scan Runeshape Tome ${esc(tomeKeyTag)}</strong>.</div>
          </div>
          <div class="form-actions" style="flex-shrink:0;">
            <button id="verisium-recheck-dialogue-btn" type="button" class="btn btn-primary btn-sm">🔄 Re-check Setting</button>
          </div>
        `;
        if (onRefreshDialogueStatus) {
          dBanner.querySelector('#verisium-recheck-dialogue-btn')?.addEventListener('click', (e) => onRefreshDialogueStatus(e.currentTarget));
        }
        containerEl.appendChild(dBanner);
      } else if (dialogueStatus && dialogueStatus.found && dialogueStatus.enabled === true && dialogueStatus.wasPreviouslyOff && !dialogueStatus.noticeDismissed) {
        const okBanner = document.createElement('div');
        okBanner.className = 'verisium-dialogue-alert ok';
        okBanner.innerHTML = `
          <div style="flex:1;min-width:220px;">
            <strong>✅ PoE 2's "Output Dialogue to Chat" is now ON!</strong>
            <div class="small" style="margin-top:2px;">Farrow’s dialogue can reveal progress. Check the Map Pieces and the final Kingsmarch hand-in manually. <strong>Any runes you already found before turning this on won't populate automatically</strong> — check past ones off manually below or use <strong>Scan Runeshape Tome ${esc(tomeKeyTag)}</strong>.</div>
          </div>
          <button id="verisium-dismiss-dialogue-btn" type="button" class="btn btn-secondary btn-sm" style="flex-shrink:0;">Got it ✓</button>
        `;
        if (onDismissDialogueNotice) {
          okBanner.querySelector('#verisium-dismiss-dialogue-btn')?.addEventListener('click', () => onDismissDialogueNotice());
        }
        containerEl.appendChild(okBanner);
      }

      // Progress + Auto-Detect + Runeshape Tome OCR Scanner Toolbar
      const toolbar = document.createElement('div');
      toolbar.className = 'verisium-toolbar';
      toolbar.innerHTML = `
        <div style="flex:1;min-width:220px;">
          <div><strong>Campaign Unlocks:</strong> ${campaignDone} / ${campaignItems.length} (${pct}%) <span class="muted small">· Ancient Runes: ${ancientDone}/${ancientItems.length}</span></div>
          <div class="verisium-progress-track"><div class="verisium-progress-fill" style="width:${pct}%;"></div></div>
          <div class="small muted" style="margin-top:4px;">${tomeHowToHtml}</div>
        </div>
        <div class="form-actions">
          <button id="verisium-scan-log-btn" type="button" class="btn btn-primary btn-sm" title="Reads your PoE 2 Client.txt for Farrow's Runestone &amp; Vault dialogue lines (reads the log only)">🔍 Auto-Detect from PoE2 Log</button>
          <button id="verisium-scan-tome-btn" type="button" class="btn btn-secondary btn-sm" title="${rk?.found && rk.bound && rk.keyLabel ? `Open your Runeshape Tome in PoE 2 (${esc(rk.keyLabel)}) first, then click here to snip & scan it!` : 'Open your Runeshape Tome in PoE 2 first (bind under Options → Input if unbound), then click here to snip & scan it!'}">📷 Scan Runeshape Tome ${esc(tomeKeyTag)}</button>
        </div>
      `;
      if (onScanVerisiumLog) {
        toolbar.querySelector('#verisium-scan-log-btn')?.addEventListener('click', (e) => onScanVerisiumLog(e.currentTarget));
      }
      if (onScanVerisiumTome) {
        toolbar.querySelector('#verisium-scan-tome-btn')?.addEventListener('click', (e) => onScanVerisiumTome(e.currentTarget));
      }
      containerEl.appendChild(toolbar);

      // Next Recommended Stop Card
      if (nextMissing) {
        const nextCard = document.createElement('div');
        nextCard.className = 'verisium-next-card';
        nextCard.innerHTML = `
          <div><strong>📍 Next Step to Unlock:</strong> <span style="color:#f5d48e;">${esc(nextMissing.label)}</span> — <span class="muted small">${esc(nextMissing.detail)}</span></div>
          ${onPreviewZone ? `<button type="button" class="btn btn-secondary btn-sm" id="verisium-next-hud-btn">Show on Zone HUD</button>` : ''}
        `;
        if (onPreviewZone) {
          nextCard.querySelector('#verisium-next-hud-btn')?.addEventListener('click', () => onPreviewZone(nextMissing.zone));
        }
        containerEl.appendChild(nextCard);
      }

      const statusBadgeHtml = (rec) => {
        const tip = rec.evidence ? ` title="${esc(rec.evidence)}"` : '';
        if (rec.status === 'verified') return `<span class="verisium-status-chip st-verified"${tip}>★ Verified (Tome)</span>`;
        if (rec.status === 'auto') return `<span class="verisium-status-chip st-auto"${tip}>✓ Auto-Detected</span>`;
        if (rec.status === 'manual') return `<span class="verisium-status-chip st-manual"${tip}>✓ Checked</span>`;
        if (rec.status === 'manual_off') return `<span class="verisium-status-chip st-missing"${tip}>○ Unchecked</span>`;
        if (rec.status === 'nearby') return `<span class="verisium-status-chip st-nearby"${tip}>📡 Heard Nearby</span>`;
        if (rec.status === 'expedition') return '<span class="verisium-status-chip st-visited">✓ Expedition complete</span>';
        if (rec.status === 'visited') return `<span class="verisium-status-chip st-visited"${tip}>◐ Zone Visited</span>`;
        return `<span class="verisium-status-chip st-missing">○ Missing</span>`;
      };

      for (const st of stages) {
        const matchingItems = st.items.filter((it) => {
          if (!q) return true;
          return `${st.title} ${st.reward} ${it.label} ${it.zone} ${it.detail}`.toLowerCase().includes(q);
        });
        if (!matchingItems.length) continue;

        const stDone = st.items.filter((it) => isDoneStatus(getItemState(it).status)).length;
        const det = document.createElement('details');
        det.className = 'rx-cat';
        det.open = Boolean(q) || !st.collapsedByDefault;
        det.innerHTML = `<summary>${st.icon} ${esc(st.title)} <span class="muted small">(${stDone}/${st.items.length})</span> ▾</summary>`;

        const body = document.createElement('div');
        body.className = 'guide-card-body';

        for (const it of matchingItems) {
          const rec = getItemState(it);
          const done = isDoneStatus(rec.status);
          const row = document.createElement('div');
          row.className = `verisium-check-row${done ? ' done' : ''}`;
          row.innerHTML = `
            <label class="verisium-check-left">
              <input type="checkbox" ${done ? 'checked' : ''} style="margin-top:3px;" />
              <div style="${done ? 'opacity:0.78;' : ''}">
                <strong>${esc(it.label)}</strong>
                <div class="muted small">${esc(rec.status === 'expedition' ? returnToFarrow : it.detail)}</div>
                ${rec.evidence ? `<div class="small" style="color:#9ec5ff;margin-top:1px;">${esc(rec.evidence)}</div>` : ''}
              </div>
            </label>
            <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
              ${statusBadgeHtml(rec)}
              ${rec.status === 'manual_off' && onResetVerisiumEntry ? `<button type="button" class="btn btn-secondary btn-sm verisium-reset-btn" title="Clear manual uncheck so Auto-Detect / Zone Visited can track this again">Reset</button>` : ''}
              ${it.kind !== 'ancient_rune' && onPreviewZone ? `<button type="button" class="btn btn-secondary btn-sm verisium-hud-btn" title="Preview this zone on your Zone Guide HUD">HUD</button>` : ''}
            </div>
          `;
          row.querySelector('input').onchange = (e) => {
            if (onToggleVerisium) onToggleVerisium(it.id, e.target.checked);
          };
          row.querySelector('.verisium-reset-btn')?.addEventListener('click', () => onResetVerisiumEntry(it.id));
          row.querySelector('.verisium-hud-btn')?.addEventListener('click', () => onPreviewZone(it.zone));
          body.appendChild(row);
        }

        const rewardNote = document.createElement('div');
        rewardNote.className = 'trial-box good';
        rewardNote.style.marginTop = '4px';
        rewardNote.innerHTML = `<div><strong>★ Unlocks:</strong> ${esc(st.reward)}</div>`;
        body.appendChild(rewardNote);

        det.appendChild(body);
        containerEl.appendChild(det);
      }
    }
  }

  globalObj.POE2_GUIDE = {
    renderQuestDrops,
    OPTIONAL_BRANCH_ZONES, handedInMap, returnToFarrow,
    findZoneRoute,
    findCampaignZone,
    applyPrerequisiteQuestCompletions,
    campaignPin,
    resolveSmartZoneView,
    buildBossDirectory,
    renderPoE2GuideTab,
    renderSourcesDropdownHtml,
    FULL_RUNES_SOUL_CORES_CATALOG,
  };
})(window);
