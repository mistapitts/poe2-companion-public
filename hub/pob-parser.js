const zlib = require('zlib');

const FOCUS_LABELS = {
  1: 'Max Damage (Glass Cannon)',
  2: 'Heavy Damage',
  3: 'Damage-Leaning',
  4: 'Balanced (Damage + Defense)',
  5: 'Defense-Leaning',
  6: 'Heavy Defense',
  7: 'Max Tankiness (Hardcore / Bossing)',
};

const BUDGET_TIERS = [
  { id: '<20 ex', label: 'Starter (< 20 Exalted)' },
  { id: '20-100 ex', label: 'Budget (20–100 Exalted)' },
  { id: '1-5 div', label: 'Mid-Tier (1–5 Divines)' },
  { id: '5-20 div', label: 'Endgame (5–20 Divines)' },
  { id: '20+ div', label: 'High Investment (20+ Divines)' },
];

const PERMANENT_SWAPPABLE_BUFFS = [
  {
    id: 'act2-medallion',
    name: 'Act 2 — Ancient Vows (Valley of the Titans)',
    swappable: true,
    location: 'Requires Kabala + Sun Clan Relics · Respec anytime from your Passive Skill screen in 1.0!',
    options: [
      { label: '+1 Charm Slot + 30% Increased Charm Charges Gained', bestFor: 'defense', note: 'Best for fast Freeze/Stun/Resist Charm uptime during mapping & bosses.' },
      { label: '+1 Charm Slot + 30% Increased Charm Effect Duration', bestFor: 'duration', note: 'Pick for longer immunity windows against tough boss ailments.' },
    ],
  },
  {
    id: 'act3-venom-draught',
    name: "Act 3 — Servi's Venom Draught (The Venom Crypts)",
    swappable: true,
    location: 'Respec anytime from your Passive Skill screen in 1.0!',
    options: [
      { label: '+25% Increased Stun Threshold', bestFor: 'stun', note: 'Great for melee / low-Life ES builds that get interrupted.' },
      { label: '+30% Increased Elemental Ailment Threshold', bestFor: 'defense', note: 'Strongest all-around defensive pick against Freeze, Shock & Ignite.' },
      { label: '+25% Increased Mana Regeneration Rate', bestFor: 'mana', note: 'Best for casters & heavy Mana spenders.' },
    ],
  },
  {
    id: 'act4-halls-tattoos',
    name: 'Act 4 — Halls of the Dead (3 Ancestral Tattoos)',
    swappable: true,
    location: 'Halls of the Dead · All 3 tattoos are respeccable on your Passive Skill screen in 1.0!',
    options: [
      { label: 'Ngamahu: +5 Strength OR +5% Fire Resistance', bestFor: 'fire', note: 'Take +5% Fire Res unless you need Strength for gear/gems.' },
      { label: 'Tasalio: +5 Intelligence OR +5% Cold Resistance', bestFor: 'cold', note: 'Take +5% Cold Res unless you need Intelligence for ES/gems.' },
      { label: 'Tawhoa: +5 Dexterity OR +5% Lightning Resistance', bestFor: 'lightning', note: 'Take +5% Lightning Res unless you need Dexterity for gear/gems.' },
    ],
  },
  {
    id: 'act4-karui-lesson',
    name: 'Act 4 — Tribal Medicine / Shark Fin (Kaimana)',
    swappable: true,
    location: 'Whakapanu Shark Fin → Kaimana (Ngakanu / Kingsmarch) · Swappable on Passive Skill screen!',
    options: [
      { label: "Kaom's Lesson: +30% Increased Armour, Evasion & Energy Shield", bestFor: 'defense', note: 'Huge flat defense multiplier for almost every build.' },
      { label: "Rakiata's Lesson: 15% Armour to Ele, 12% Eva Deflection, 12% Faster ES Recharge", bestFor: 'hybrid', note: 'Strong mitigation pick for Armour/Evasion/ES endgame setups.' },
    ],
  },
  {
    id: 'act4-goddess',
    name: 'Act 4 — Goddess of Justice (Abandoned Prison)',
    swappable: true,
    location: 'Abandoned Prison (Chapel Key + Forael) · Swappable on Passive Skill screen!',
    options: [
      { label: '+30% Increased Life Recovery from Flasks', bestFor: 'life', note: 'Best default for Life & Hybrid builds.' },
      { label: '+30% Increased Mana Recovery from Flasks', bestFor: 'mana', note: 'Best for Mind over Matter / Archmage / heavy Mana spenders.' },
    ],
  },
];

function decodeXmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseAttrs(attrText = '') {
  const out = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(attrText))) {
    out[m[1]] = decodeXmlEntities(m[2]);
  }
  return out;
}

function looksLikePobCode(text = '') {
  const s = String(text || '').trim();
  if (!s || s.length < 40) return false;
  if (s.startsWith('<PathOfBuilding') || s.startsWith('<?xml')) return true;
  if (/^https?:\/\/(?:www\.)?pobb\.in\/[A-Za-z0-9_-]+/i.test(s)) return true;
  // Base64url PoB code starts with eJ (zlib header 0x78) almost always
  if (/^[A-Za-z0-9+/_-]{60,}={0,2}$/.test(s) && (s.startsWith('eJ') || s.startsWith('eN') || s.startsWith('eF'))) {
    return true;
  }
  return false;
}

async function resolvePobInputToXml(rawInput = '') {
  let trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;

  // Handle pobb.in links cleanly
  const pobbMatch = trimmed.match(/^https?:\/\/(?:www\.)?pobb\.in\/([A-Za-z0-9_-]+)/i);
  if (pobbMatch) {
    const rawUrl = `https://pobb.in/${pobbMatch[1]}/raw`;
    const res = await fetch(rawUrl, { headers: { 'User-Agent': 'poe2-companion' } });
    if (!res.ok) throw new Error(`Could not fetch pobb.in build (HTTP ${res.status})`);
    trimmed = (await res.text()).trim();
  }

  if (trimmed.includes('<PathOfBuilding')) {
    return trimmed;
  }

  // Decode Base64url + zlib inflate with a strict 4 MB expanded-size cap (zip-bomb protection!)
  if (trimmed.length > 1024 * 1024) return null;
  const cleanB64 = trimmed.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const buf = Buffer.from(cleanB64, 'base64');
  let xml = '';
  try {
    xml = zlib.inflateSync(buf, { maxOutputLength: 4 * 1024 * 1024 }).toString('utf8');
  } catch {
    try {
      xml = zlib.inflateRawSync(buf, { maxOutputLength: 4 * 1024 * 1024 }).toString('utf8');
    } catch {
      return null;
    }
  }
  return xml.includes('<PathOfBuilding') ? xml : null;
}

function parsePobItemBlock(rawBody = '') {
  const lines = String(rawBody || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let rarity = 'Rare';
  let name = '';
  let baseType = '';
  let itemLevel = null;
  let quality = 0;
  let sockets = '';
  let runes = [];
  let corrupted = false;
  let prefixes = 0;
  let suffixes = 0;
  let hasAdvancedTags = false;
  const mods = [];

  for (const line of lines) {
    if (/^Rarity:\s*/i.test(line)) {
      rarity = line.replace(/^Rarity:\s*/i, '').trim();
      continue;
    }
    if (/^Item Level:\s*(\d+)/i.test(line)) {
      itemLevel = Number(RegExp.$1);
      continue;
    }
    if (/^Quality:\s*\+?(\d+)/i.test(line)) {
      quality = Number(RegExp.$1);
      continue;
    }
    if (/^Sockets:\s*/i.test(line)) {
      sockets = line.replace(/^Sockets:\s*/i, '').trim();
      continue;
    }
    if (/^Rune:\s*/i.test(line) || /^Soul Core:\s*/i.test(line)) {
      runes.push(line.replace(/^(?:Rune|Soul Core):\s*/i, '').trim());
      continue;
    }
    if (/^Corrupted$/i.test(line)) {
      corrupted = true;
      continue;
    }
    if (/^(?:Unique ID|LevelReq|Implicits|Variant|Selected Variant|Has Alt Variant|Crafted|Armour|Evasion|Energy Shield|Physical Damage|Elemental Damage|Attacks per Second|Critical Hit Chance|Reload Time|Radius|Limited to|League|ArmourBasePercentile|EvasionBasePercentile|EnergyShieldBasePercentile|QualityBasePercentile):/i.test(line)) {
      continue;
    }
    if (!name) {
      name = line;
      continue;
    }
    if (!baseType && !/[+\d%]/.test(line) && !line.startsWith('{') && rarity !== 'Normal' && rarity !== 'Magic') {
      baseType = line;
      continue;
    }
    // Check PoB mod tags like {crafted}, {rune}, {tags:...}, {range:...}
    const isRuneMod = /\{rune\}/i.test(line);
    const cleaned = line.replace(/\{[^}]+\}/g, '').trim();
    if (!cleaned) continue;
    if (isRuneMod) {
      runes.push(cleaned);
    } else {
      mods.push(cleaned);
    }
  }

  if (!baseType) baseType = name;
  // Rough prefix/suffix estimate for Rares when not tagged
  const estimatedModCount = mods.length;
  const openSlots = rarity.toUpperCase() === 'RARE' && !corrupted ? Math.max(0, 6 - estimatedModCount) : 0;

  return {
    rarity,
    name: name || baseType || 'Equipped Item',
    baseType: baseType || name || '',
    itemLevel,
    quality,
    sockets,
    runes,
    corrupted,
    mods,
    openSlots,
    hasAdvancedTags,
    prefixes,
    suffixes,
  };
}

function parsePobXml(xmlText = '', { characterNameHint = '' } = {}) {
  if (!xmlText || !xmlText.includes('<PathOfBuilding')) return null;

  // 1. <Build ...> attributes
  const buildMatch = xmlText.match(/<Build\b([^>]*)>/i);
  const buildAttrs = buildMatch ? parseAttrs(buildMatch[1]) : {};

  // 2. <PlayerStat stat="..." value="..."/>
  const stats = {};
  const statRe = /<PlayerStat\b([^>]*)\/>/gi;
  let sm;
  while ((sm = statRe.exec(xmlText))) {
    const a = parseAttrs(sm[1]);
    if (a.stat) {
      const num = Number(a.value);
      stats[a.stat] = Number.isFinite(num) ? num : a.value;
    }
  }

  // Also capture FullDPSSkill entries
  const skillDpsBreakdown = [];
  const fullDpsRe = /<FullDPSSkill\b([^>]*)\/>/gi;
  let fm;
  while ((fm = fullDpsRe.exec(xmlText))) {
    const a = parseAttrs(fm[1]);
    if (a.stat) {
      skillDpsBreakdown.push({
        name: a.stat,
        dps: Number(a.value || 0),
        source: a.source || '',
      });
    }
  }

  // 3. <Tree> passive nodes
  let passiveNodes = [];
  let treeVersion = '';
  const specMatch = xmlText.match(/<Spec\b([^>]*)>/i);
  if (specMatch) {
    const sa = parseAttrs(specMatch[1]);
    treeVersion = sa.treeVersion || '';
    if (sa.nodes) {
      passiveNodes = sa.nodes.split(',').map((n) => n.trim()).filter(Boolean);
    }
  }

  // 4. <Skills> -> ALL active skills, support gems, spirit gems!
  const skills = [];
  const skillRe = /<Skill\b([^>]*)>([\s\S]*?)<\/Skill>/gi;
  let skm;
  let groupIdx = 0;
  while ((skm = skillRe.exec(xmlText))) {
    groupIdx += 1;
    const sa = parseAttrs(skm[1]);
    const inner = skm[2];
    const enabled = sa.enabled !== 'false';
    const gems = [];
    const gemRe = /<Gem\b([^>]*)\/>/gi;
    let gm;
    while ((gm = gemRe.exec(inner))) {
      const ga = parseAttrs(gm[1]);
      const gName = ga.nameSpec || ga.skillId || '';
      if (!gName) continue;
      gems.push({
        name: gName,
        skillId: ga.skillId || '',
        level: Number(ga.level || 1),
        quality: Number(ga.quality || 0),
        enabled: ga.enabled !== 'false',
        isSupport: /support/i.test(ga.skillId || '') || /support/i.test(gName) || gems.length > 0,
      });
    }
    if (gems.length) {
      // First gem in PoB2 group is typically the active skill (unless explicitly marked)
      gems[0].isSupport = false;
      skills.push({
        index: groupIdx,
        label: sa.label || gems[0].name,
        slot: sa.slot || '',
        enabled,
        activeSkill: gems[0],
        supports: gems.slice(1),
        gems,
      });
    }
  }

  // 5. <Items> -> <Item id="..."> + <ItemSet> slots
  const itemsById = new Map();
  const itemRe = /<Item\b([^>]*)>([\s\S]*?)<\/Item>/gi;
  let im;
  while ((im = itemRe.exec(xmlText))) {
    const ia = parseAttrs(im[1]);
    if (ia.id) {
      itemsById.set(ia.id, parsePobItemBlock(decodeXmlEntities(im[2])));
    }
  }

  const activeSetMatch = xmlText.match(/<Items\b[^>]*activeItemSet="(\d+)"/i);
  const activeSetId = activeSetMatch ? activeSetMatch[1] : '1';
  let itemSetInner = '';
  const itemSetRe = /<ItemSet\b([^>]*)>([\s\S]*?)<\/ItemSet>/gi;
  let ism;
  while ((ism = itemSetRe.exec(xmlText))) {
    const isa = parseAttrs(ism[1]);
    if (!itemSetInner || isa.id === activeSetId) {
      itemSetInner = ism[2];
      if (isa.id === activeSetId) break;
    }
  }

  const equipped = {};
  const jewels = [];
  const slotSource = itemSetInner || xmlText;
  const slotRe = /<Slot\b([^>]*)\/>/gi;
  let slm;
  while ((slm = slotRe.exec(slotSource))) {
    const sla = parseAttrs(slm[1]);
    if (!sla.name || !sla.itemId || sla.itemId === '0') continue;
    const item = itemsById.get(sla.itemId);
    if (!item) continue;
    if (/jewel/i.test(sla.name)) {
      jewels.push({ slot: sla.name, ...item });
    } else {
      equipped[sla.name] = { slot: sla.name, ...item };
    }
  }

  const mainGroupIdx = Number(buildAttrs.mainSocketGroup || 1);
  const mainSkillGroup = skills[mainGroupIdx - 1] || skills.find((s) => s.enabled) || skills[0] || null;
  const mainSkillName = mainSkillGroup?.activeSkill?.name || skillDpsBreakdown[0]?.name || 'Unknown Skill';

  // Build normalized summary metrics directly from PoB2 calculations
  const combinedDps = Number(stats.CombinedDPS || stats.FullDPS || stats.TotalDPS || stats.AverageDamage || 0);
  const totalEhp = Number(stats.TotalEHP || 0);
  const life = Number(stats.Life || 0);
  const es = Number(stats.EnergyShield || 0);
  const mana = Number(stats.Mana || 0);
  const spirit = Number(stats.Spirit || 0);
  const armour = Number(stats.Armour || 0);
  const evasion = Number(stats.Evasion || 0);
  const blockChance = Number(stats.BlockChance || 0);
  const fireRes = Number(stats.FireResist ?? -60);
  const coldRes = Number(stats.ColdResist ?? -60);
  const lightningRes = Number(stats.LightningResist ?? -60);
  const chaosRes = Number(stats.ChaosResist ?? 0);
  const physMaxHit = Number(stats.PhysicalMaximumHitTaken || 0);
  const fireMaxHit = Number(stats.FireMaximumHitTaken || 0);
  const coldMaxHit = Number(stats.ColdMaximumHitTaken || 0);
  const lightningMaxHit = Number(stats.LightningMaximumHitTaken || 0);
  const chaosMaxHit = Number(stats.ChaosMaximumHitTaken || 0);
  const moveSpeedMod = Number(stats.EffectiveMovementSpeedMod || 1);
  const moveSpeedPct = Math.round((moveSpeedMod - 1) * 100);

  // Reject completely empty <PathOfBuilding2/> roots that carry no Build/Skills/Tree/Items data
  if (!buildMatch && !skills.length && !passiveNodes.length && !Object.keys(equipped).length) {
    return null;
  }

  return {
    importedAt: new Date().toISOString(),
    source: 'pob2',
    characterName: characterNameHint || buildAttrs.characterName || `${buildAttrs.ascendClassName || buildAttrs.className || 'Exile'} (Lvl ${buildAttrs.level || '?'})`,
    level: Number(buildAttrs.level || 1),
    className: buildAttrs.className || 'Exile',
    ascendClassName: buildAttrs.ascendClassName && buildAttrs.ascendClassName !== 'None' ? buildAttrs.ascendClassName : '',
    mainSkillName,
    mainSocketGroup: mainGroupIdx,
    treeVersion,
    passiveNodeCount: passiveNodes.length,
    passiveNodes: passiveNodes.slice(0, 260),
    stats: {
      combinedDps: Math.round(combinedDps),
      totalDps: Math.round(Number(stats.TotalDPS || combinedDps)),
      averageDamage: Math.round(Number(stats.AverageDamage || 0)),
      speed: Number(Number(stats.Speed || 0).toFixed(2)),
      critChance: Number(Number(stats.CritChance || 0).toFixed(1)),
      critMulti: Number(Number(stats.CritMultiplier || 0).toFixed(2)),
      hitChance: Number(Number(stats.HitChance || 100).toFixed(1)),
      totalEhp: Math.round(totalEhp),
      life: Math.round(life),
      energyShield: Math.round(es),
      mana: Math.round(mana),
      spirit: Math.round(spirit),
      armour: Math.round(armour),
      evasion: Math.round(evasion),
      blockChance: Math.round(blockChance),
      fireRes: Math.round(fireRes),
      coldRes: Math.round(coldRes),
      lightningRes: Math.round(lightningRes),
      chaosRes: Math.round(chaosRes),
      physMaxHit: Math.round(physMaxHit),
      fireMaxHit: Math.round(fireMaxHit),
      coldMaxHit: Math.round(coldMaxHit),
      lightningMaxHit: Math.round(lightningMaxHit),
      chaosMaxHit: Math.round(chaosMaxHit),
      moveSpeedPct,
      str: Math.round(Number(stats.Str || 0)),
      dex: Math.round(Number(stats.Dex || 0)),
      int: Math.round(Number(stats.Int || 0)),
    },
    skillDpsBreakdown,
    skills,
    equipped,
    jewels,
    rawXml: xmlText,
  };
}

function buildTradeSearchUrl({ league = 'Conquerors of Wraeclast', category = null, itemName = null, minLife = null, minRes = null, minMoveSpeed = null } = {}) {
  const query = {
    query: {
      status: { option: 'online' },
      stats: [{ type: 'and', filters: [] }],
    },
    sort: { price: 'asc' },
  };
  if (itemName) {
    query.query.name = itemName;
  }
  if (category) {
    query.query.filters = {
      type_filters: { filters: { category: { option: category } } },
    };
  }
  const encoded = encodeURIComponent(JSON.stringify(query));
  const leagueSlug = encodeURIComponent(league || 'Conquerors of Wraeclast');
  return `https://www.pathofexile.com/trade2/search/poe2/${leagueSlug}?q=${encoded}`;
}

function analyzeBuild(build, { focusTick = 4, budget = '1-5 div', league = 'Conquerors of Wraeclast' } = {}) {
  if (!build) return null;
  const s = build.stats || {};
  const level = Number(build.level || 1);
  const bottlenecks = [];
  const easyCrafts = [];
  const gemChecks = [];
  const quickGearUpgrades = [];

  // 1. Resistance gaps (cap = 75% in PoE 2)
  const resChecks = [
    { name: 'Fire', val: s.fireRes, cap: 75, rune: 'Desert Rune (+12% Fire Res)' },
    { name: 'Cold', val: s.coldRes, cap: 75, rune: 'Glacial Rune (+12% Cold Res)' },
    { name: 'Lightning', val: s.lightningRes, cap: 75, rune: 'Storm Rune (+12% Lightning Res)' },
  ];
  const uncappedEle = resChecks.filter((r) => Number.isFinite(r.val) && r.val < r.cap);
  for (const r of uncappedEle) {
    const gap = r.cap - r.val;
    bottlenecks.push({
      severity: gap >= 25 ? 'high' : 'medium',
      category: 'defense',
      title: `${r.name} Resistance Uncapped (${r.val}% / 75%)`,
      detail: `You are taking ${Math.round(((100 - r.val) / 25 - 1) * 100)}% more ${r.name} damage than capped! Fix quickly with a ${r.rune} or Ring/Belt upgrade.`,
    });
  }
  if (level >= 60 && Number.isFinite(s.chaosRes) && s.chaosRes < 35) {
    bottlenecks.push({
      severity: s.chaosRes < 0 ? 'high' : 'medium',
      category: 'defense',
      title: `Low Chaos Resistance (${s.chaosRes}%)`,
      detail: 'Endgame maps & Ritual/Abyss hit hard with Chaos. Aim for 40%+ Chaos Res on Rings, Amulet, or Amethyst Charm.',
    });
  }

  // 2. Weakest Max-Hit element
  const maxHits = [
    { name: 'Physical', val: s.physMaxHit },
    { name: 'Fire', val: s.fireMaxHit },
    { name: 'Cold', val: s.coldMaxHit },
    { name: 'Lightning', val: s.lightningMaxHit },
    { name: 'Chaos', val: s.chaosMaxHit },
  ].filter((x) => x.val > 0);
  let weakestHit = null;
  if (maxHits.length) {
    weakestHit = maxHits.sort((a, b) => a.val - b.val)[0];
    if (level >= 40) {
      bottlenecks.push({
        severity: 'info',
        category: 'defense',
        title: `Lowest Single-Hit Defense: ${weakestHit.name} (${weakestHit.val.toLocaleString()} max hit)`,
        detail: `One-shots are most likely to come from ${weakestHit.name} hits right now.`,
      });
    }
  }

  // 3. Life + ES pool check
  const pool = (s.life || 0) + (s.energyShield || 0);
  const expectedPool = level >= 70 ? 2800 : level >= 45 ? 1400 : level * 25;
  if (pool > 0 && pool < expectedPool) {
    bottlenecks.push({
      severity: 'high',
      category: 'defense',
      title: `Low Life + ES Pool (${pool.toLocaleString()} total at Level ${level})`,
      detail: `Aim for at least ~${expectedPool.toLocaleString()} combined Life + ES by prioritizing +Maximum Life / ES on Body Armour, Helmet, Belt & Rings.`,
    });
  }

  // 4. Boots Movement Speed check
  const boots = build.equipped?.Boots;
  const bootsMsLine = (boots?.mods || []).find((m) => /movement speed/i.test(m));
  const bootsMsVal = bootsMsLine ? Number((bootsMsLine.match(/(\d+)%/) || [])[1] || 0) : 0;
  if (boots && level >= 35 && bootsMsVal < 25) {
    bottlenecks.push({
      severity: 'medium',
      category: 'utility',
      title: `Slow Boots (${bootsMsVal}% Movement Speed)`,
      detail: 'Movement speed is both your best boss dodge tool and fastest clear speed boost — target 25–35% Movement Speed Boots.',
    });
    quickGearUpgrades.push({
      slot: 'Boots',
      kind: 'Rare Blueprint',
      title: `30%+ Movement Speed Boots + Life/ES + ${uncappedEle[0]?.name || 'Elemental'} Res`,
      reason: `Current boots only have ${bootsMsVal}% Movement Speed.`,
      tradeUrl: buildTradeSearchUrl({ league, category: 'armour.boots' }),
    });
  }

  // 5. Easy Crafts on Equipped Gear (Open Affix Slots, Missing Quality, Empty Rune Sockets!)
  const gearSlots = Object.values(build.equipped || {});
  for (const item of gearSlots) {
    if (!item) continue;
    const issues = [];
    if (item.rarity?.toUpperCase() === 'RARE' && !item.corrupted && item.openSlots > 0) {
      issues.push(`${item.openSlots} open mod slot(s) — Exalt / Omen craftable`);
    }
    if (item.quality < 15 && !item.corrupted && /Weapon|Body Armour|Helmet|Gloves|Boots/i.test(item.slot)) {
      issues.push(`Quality is ${item.quality}% — boost to 20% with Whetstone/Scrap`);
    }
    if (item.sockets && (!item.runes || item.runes.length === 0) && !/Ring|Amulet|Belt|Flask/i.test(item.slot)) {
      const suggestedRune = /Weapon/i.test(item.slot)
        ? 'Iron Rune (+20% Phys) or Elemental Damage Rune'
        : (uncappedEle[0]?.rune || 'Body Rune (+25 Life) or Resistance Rune');
      issues.push(`Empty rune socket — drop in ${suggestedRune}`);
    }
    if (issues.length) {
      easyCrafts.push({
        slot: item.slot,
        itemName: item.name,
        suggestions: issues,
      });
    }
  }

  // 6. Skill & Support Gem Checks (Recent Skills + Quality + Jeweller Sockets!)
  for (const sk of build.skills || []) {
    if (!sk.enabled || !sk.activeSkill) continue;
    const suppCount = (sk.supports || []).filter((g) => g.enabled).length;
    const isMain = sk.activeSkill.name === build.mainSkillName;
    if (isMain && level >= 45 && suppCount < 4) {
      gemChecks.push({
        skill: sk.activeSkill.name,
        severity: 'high',
        tip: `Only ${suppCount} support gems linked on your main skill — use a Greater or Perfect Jeweller's Orb to open more support sockets!`,
      });
    }
    if (isMain && level >= 55 && (sk.activeSkill.quality || 0) < 15) {
      gemChecks.push({
        skill: sk.activeSkill.name,
        severity: 'medium',
        tip: `Main skill quality is ${sk.activeSkill.quality || 0}% — adding Gemcutter's Prisms up to 20% is an easy guaranteed boost.`,
      });
    }
  }

  // 7. Tailored Swappable Buffs, Tattoos & Runes side panel
  const runeRecs = [];
  for (const r of uncappedEle) {
    runeRecs.push({
      label: r.rune,
      reason: `Fixes ${r.name} Res (${r.val}% → capped 75%)`,
    });
  }
  if (!runeRecs.length) {
    runeRecs.push(
      focusTick <= 3
        ? { label: 'Iron Rune / Elemental Soul Core in Weapon', reason: 'All elemental resists capped — stack raw weapon damage or Soul Cores!' }
        : { label: 'Soul Core of Azcapa / Body Rune / Max-Res Soul Core', reason: 'All elemental resists capped — push max Life, Spirit, or defenses.' }
    );
  }

  const tattooAdvice = {
    fire: s.fireRes < 75 ? 'Ngamahu: +5% Fire Res (uncapped!)' : 'Ngamahu: +5 Strength (or +5% Fire Res)',
    cold: s.coldRes < 75 ? 'Tasalio: +5% Cold Res (uncapped!)' : 'Tasalio: +5 Intelligence (or +5% Cold Res)',
    lightning: s.lightningRes < 75 ? 'Tawhoa: +5% Lightning Res (uncapped!)' : 'Tawhoa: +5 Dexterity (or +5% Lightning Res)',
  };

  return {
    focusTick,
    focusLabel: FOCUS_LABELS[focusTick] || FOCUS_LABELS[4],
    budget,
    bottlenecks,
    weakestHit,
    easyCrafts: easyCrafts.slice(0, 6),
    gemChecks: gemChecks.slice(0, 6),
    quickGearUpgrades,
    permanentBuffs: PERMANENT_SWAPPABLE_BUFFS,
    tattooAdvice,
    runeRecs,
  };
}

function summarizeBuildForAi(build, analysis) {
  const s = build.stats || {};
  const lines = [
    `Character: ${build.characterName} | Level ${build.level} ${build.ascendClassName || build.className}`,
    `Main Skill: ${build.mainSkillName}`,
    `PoB2 Calculated Stats: DPS=${s.combinedDps?.toLocaleString()} | EHP=${s.totalEhp?.toLocaleString()} | Life=${s.life} | ES=${s.energyShield} | Mana=${s.mana} | Spirit=${s.spirit}`,
    `Defenses: Armour=${s.armour} | Evasion=${s.evasion} | Block=${s.blockChance}% | MoveSpeed=${s.moveSpeedPct >= 0 ? '+' : ''}${s.moveSpeedPct}%`,
    `Resistances: Fire ${s.fireRes}% / Cold ${s.coldRes}% / Lightning ${s.lightningRes}% / Chaos ${s.chaosRes}%`,
    `Max Hit Taken: Phys ${s.physMaxHit} | Fire ${s.fireMaxHit} | Cold ${s.coldMaxHit} | Lightning ${s.lightningMaxHit} | Chaos ${s.chaosMaxHit}`,
    `Attributes: Str ${s.str} / Dex ${s.dex} / Int ${s.int} | Passive Nodes Allocated: ${build.passiveNodeCount}`,
  ];

  if (build.skills?.length) {
    lines.push('\nEquipped Skills & Support Gems:');
    for (const sk of build.skills.slice(0, 10)) {
      if (!sk.enabled) continue;
      const supps = (sk.supports || []).filter((g) => g.enabled).map((g) => `${g.name} (L${g.level}/${g.quality}q)`).join(', ');
      lines.push(`- ${sk.activeSkill.name} (L${sk.activeSkill.level}/${sk.activeSkill.quality}q)${supps ? ` -> Supports: ${supps}` : ''}`);
    }
  }

  const slots = Object.values(build.equipped || {});
  if (slots.length) {
    lines.push('\nEquipped Gear:');
    for (const item of slots) {
      const modSummary = (item.mods || []).slice(0, 6).join(' ; ');
      lines.push(`- [${item.slot}] ${item.rarity} ${item.name} (${item.baseType}, ilvl ${item.itemLevel || '?'}, ${item.openSlots} open craft slots): ${modSummary}`);
    }
  }

  if (analysis?.bottlenecks?.length) {
    lines.push('\nDetected Bottlenecks:');
    for (const b of analysis.bottlenecks) {
      lines.push(`- ${b.title}`);
    }
  }

  return lines.join('\n');
}

function parseBudgetToTradeCap(budgetStr = '1-5 div', divineExaltedRate = 120) {
  const rate = Math.max(20, Number(divineExaltedRate || 120));
  const s = String(budgetStr || '1-5 div').trim().toLowerCase();

  // Preset tiers
  if (s === '<20 ex') {
    return { label: '< 20 ex', currency: 'exalted', maxAmount: 20, maxExalted: 20, saveUpCurrency: 'exalted', saveUpMin: 21, saveUpMax: 60 };
  }
  if (s === '20-100 ex') {
    return { label: '20–100 ex', currency: 'exalted', maxAmount: 100, maxExalted: 100, saveUpCurrency: 'divine', saveUpMin: 1, saveUpMax: 2 };
  }
  if (s === '1-5 div') {
    return { label: '1–5 div', currency: 'divine', maxAmount: 5, maxExalted: 5 * rate, saveUpCurrency: 'divine', saveUpMin: 6, saveUpMax: 12 };
  }
  if (s === '5-20 div') {
    return { label: '5–20 div', currency: 'divine', maxAmount: 20, maxExalted: 20 * rate, saveUpCurrency: 'divine', saveUpMin: 21, saveUpMax: 45 };
  }
  if (s === '20+ div') {
    return { label: '20+ div', currency: 'divine', maxAmount: 50, maxExalted: 50 * rate, saveUpCurrency: 'divine', saveUpMin: 51, saveUpMax: 120 };
  }

  // Custom user budgets like "150 ex", "3 div", "1.5 divines"
  const numMatch = s.match(/(\d+(?:\.\d+)?)\s*(div|divine|divines|d|ex|exalt|exalted|e)?/i);
  if (numMatch) {
    const val = Math.max(1, Number(numMatch[1]));
    const isDiv = /^d/i.test(numMatch[2] || '');
    if (isDiv) {
      return {
        label: `${val} div`,
        currency: 'divine',
        maxAmount: val,
        maxExalted: Math.round(val * rate),
        saveUpCurrency: 'divine',
        saveUpMin: Number((val * 1.15).toFixed(1)),
        saveUpMax: Number((val * 2.25).toFixed(1)),
      };
    }
    return {
      label: `${val} ex`,
      currency: 'exalted',
      maxAmount: val,
      maxExalted: Math.round(val),
      saveUpCurrency: val * 2 >= rate ? 'divine' : 'exalted',
      saveUpMin: val * 2 >= rate ? 1 : Math.round(val * 1.25),
      saveUpMax: val * 2 >= rate ? Math.max(2, Math.ceil((val * 2.5) / rate)) : Math.round(val * 2.4),
    };
  }

  return { label: budgetStr, currency: 'divine', maxAmount: 3, maxExalted: 3 * rate, saveUpCurrency: 'divine', saveUpMin: 4, saveUpMax: 8 };
}

/**
 * Accepts EITHER a Target Path of Building 2 code / pobb.in link OR a web Build Guide URL
 * (Maxroll, Mobalytics, poe.ninja, YouTube, PoE forums, etc.).
 */
async function parseTargetBuildInput(rawInput = '') {
  const input = String(rawInput || '').trim();
  if (!input) return null;

  // 1. Target PoB2 Code or pobb.in link -> full decoded build object for exact slot-by-slot diff!
  if (looksLikePobCode(input)) {
    try {
      const xml = await resolvePobInputToXml(input);
      if (xml) {
        const targetBuild = parsePobXml(xml, { characterNameHint: 'Target Guide Build' });
        if (targetBuild) {
          return {
            kind: 'pob2',
            sourceInput: input.slice(0, 120),
            label: `Target PoB2: Lvl ${targetBuild.level} ${targetBuild.ascendClassName || targetBuild.className} (${targetBuild.mainSkillName})`,
            targetBuild,
            guideUrl: /^https?:\/\//i.test(input) ? input : null,
            guideExcerpt: '',
          };
        }
      }
    } catch {
      // Fall through if pobb.in failed; treat as URL below
    }
  }

  // 2. Build Guide Web URL -> try fetching lightweight readable text + keep URL for Google Search Grounding
  if (/^https?:\/\//i.test(input)) {
    let title = '';
    let excerpt = '';
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      const res = await fetch(input, {
        signal: ctrl.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PoE2Companion/0.5)' },
      });
      clearTimeout(timer);
      if (res.ok) {
        const html = await res.text();
        const tMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        title = tMatch ? decodeXmlEntities(tMatch[1]).replace(/\s+/g, ' ').trim().slice(0, 120) : '';
        excerpt = html
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 3500);
      }
    } catch {
      // JS-rendered or blocked sites are totally fine — Gemini Google Search Grounding can still look up the URL!
    }
    return {
      kind: 'url',
      sourceInput: input,
      label: title || input.replace(/^https?:\/\/(?:www\.)?/i, '').slice(0, 72),
      targetBuild: null,
      guideUrl: input,
      guideExcerpt: excerpt,
    };
  }

  // 3. Plain-text guide name or notes (e.g. "Fubgun Lightning Spear Amazon")
  return {
    kind: 'note',
    sourceInput: input,
    label: input.slice(0, 80),
    targetBuild: null,
    guideUrl: null,
    guideExcerpt: input.slice(0, 2000),
  };
}

function diffCurrentVsTargetBuild(currentBuild, targetBuild) {
  if (!currentBuild || !targetBuild) return '';
  const lines = [
    `=== EXACT DIFF: CURRENT CHARACTER vs TARGET PoB2 BUILD ===`,
    `Target Build: Lvl ${targetBuild.level} ${targetBuild.ascendClassName || targetBuild.className} | Main Skill: ${targetBuild.mainSkillName}`,
    `Stats Comparison: DPS ${currentBuild.stats?.combinedDps || 0} -> Target ${targetBuild.stats?.combinedDps || 0} | EHP ${currentBuild.stats?.totalEhp || 0} -> Target ${targetBuild.stats?.totalEhp || 0} | Life+ES ${(currentBuild.stats?.life || 0) + (currentBuild.stats?.energyShield || 0)} -> Target ${(targetBuild.stats?.life || 0) + (targetBuild.stats?.energyShield || 0)} | Spirit ${currentBuild.stats?.spirit || 0} -> Target ${targetBuild.stats?.spirit || 0}`,
  ];

  // Missing Uniques & Slot-by-Slot Comparison
  const missingUniques = [];
  const slotDiffs = [];
  for (const [slot, tItem] of Object.entries(targetBuild.equipped || {})) {
    const cItem = currentBuild.equipped?.[slot];
    const isTargetUnique = String(tItem.rarity || '').toUpperCase() === 'UNIQUE';
    const hasSameUnique = cItem && String(cItem.name || '').toLowerCase() === String(tItem.name || '').toLowerCase();
    if (isTargetUnique && !hasSameUnique) {
      missingUniques.push(`[${slot}] ${tItem.name} (${tItem.baseType})`);
    }
    const targetMods = (tItem.mods || []).slice(0, 4).join(' ; ');
    slotDiffs.push(
      `- [${slot}] Current: ${cItem ? `${cItem.rarity} ${cItem.name}` : 'EMPTY'}  ==>  Target: ${tItem.rarity} ${tItem.name}${targetMods ? ` (${targetMods})` : ''}`
    );
  }
  if (missingUniques.length) {
    lines.push('\nMissing Target Uniques:\n- ' + missingUniques.join('\n- '));
  }
  if (slotDiffs.length) {
    lines.push('\nSlot-by-Slot Target Gear:\n' + slotDiffs.slice(0, 12).join('\n'));
  }

  // Missing Active & Support Gems
  const curGemSet = new Set();
  for (const sk of currentBuild.skills || []) {
    if (sk.activeSkill?.name) curGemSet.add(sk.activeSkill.name.toLowerCase());
    for (const sup of sk.supports || []) curGemSet.add(String(sup.name || '').toLowerCase());
  }
  const missingGems = [];
  for (const sk of targetBuild.skills || []) {
    if (!sk.enabled) continue;
    const missingSupps = (sk.supports || []).filter((g) => g.enabled && !curGemSet.has(String(g.name || '').toLowerCase())).map((g) => g.name);
    const activeMissing = sk.activeSkill?.name && !curGemSet.has(sk.activeSkill.name.toLowerCase());
    if (activeMissing || missingSupps.length) {
      missingGems.push(`${sk.activeSkill?.name || sk.label}${activeMissing ? ' (MISSING ACTIVE)' : ''}${missingSupps.length ? ` — missing supports: ${missingSupps.join(', ')}` : ''}`);
    }
  }
  if (missingGems.length) {
    lines.push('\nMissing Target Skills / Supports:\n- ' + missingGems.slice(0, 8).join('\n- '));
  }

  return lines.join('\n');
}

module.exports = {
  FOCUS_LABELS,
  BUDGET_TIERS,
  PERMANENT_SWAPPABLE_BUFFS,
  looksLikePobCode,
  resolvePobInputToXml,
  parsePobXml,
  analyzeBuild,
  summarizeBuildForAi,
  buildTradeSearchUrl,
  parseBudgetToTradeCap,
  parseTargetBuildInput,
  diffCurrentVsTargetBuild,
};
