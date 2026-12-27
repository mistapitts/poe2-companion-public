'use strict';

// Offline compiler. Code permission is not a licence for the underlying game data.
// The CLI refuses to write unless supplied with an independently reviewed data-clearance record.

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { parsePoe2Item, normalizeModTemplate } = require('../hub/item-parser');
const { craftingPriceKey } = require('../hub/ggg-exchange-history');
const materials = require('../hub/craft-data/essences-and-floors.json');
const ledger = require('../hub/craft-data/rules-ledger.json');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_SOURCES = process.env.POE2_REPOE_SOURCES || '';
const REVISION = 'a81cb43314612d1f577f0ad08f413cc8a6f92f64';
const PINS = Object.freeze({
  'base_items.json': '6edd67b10939742279ee70cd5fe3823b97c146a6a72cd73620f6ad732d996914',
  'mods.json': '0a8c8095f8d74c3689a9fa6422172c8dd511f92d8a534a5f9fb587d0b23dff0d',
  'mods_by_base.json': '9dfd628c7777f0ab838aea16f7b48bb54a04106bf74ebc4f0ce37a0e51282404',
  LICENSE: '9b2634c6bb0725ccad41a75378656a988a3a425b240007f97a91cbf964507b7d',
});
const RELEASED_CLASSES = new Set(['Body Armours','Helmets','Gloves','Boots','Tower Shields','Crest Shields','Targes','Bucklers',
  'Foci','Quivers','Rings','Amulets','Belts','Jewels','Bows','Crossbows','Quarterstaves','Spears','One Hand Maces',
  'Two Hand Maces','One Hand Swords','Two Hand Swords','Daggers','Talismans','Traps','Wands','Staves','Sceptres']);
const symbols = Object.freeze({ prefix: 'Prefix', suffix: 'Suffix' });
const baseBanned = /^(?:Stout Crossbow)$/i;
const lexical = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const entries = value => Object.entries(value || {}).sort(([a],[b]) => lexical(a,b));
const sha = value => createHash('sha256').update(value).digest('hex');
const clean = value => String(value || '').replace(/\[[^|\]]+\|([^\]]+)\]/g,'$1').trim();
const validLevel = value => Number.isSafeInteger(value) && value >= 0 && value <= 100;
const fail = message => { throw new Error(message); };

function modifier(raw, id, side, family, level, from = 'roll') {
  if (!raw || !validLevel(level) || (raw.required_level != null && raw.required_level !== level)) fail('Unverified level for ' + entryLabel(id));
  const name = clean(raw.name);
  const lines = clean(raw.text).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!name || !lines.length || !family || /["\r\n{}]/.test(name)) fail('Cannot resolve modifier ' + entryLabel(id));
  const rolls = (raw.stats || []).map(({ min, max }) => {
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) fail('Invalid roll bounds for ' + entryLabel(id));
    return [min,max];
  });
  if ((from === 'roll' && !rolls.length) || lines.some(line => line.length > 500)) fail('Cannot verify modifier wording for ' + entryLabel(id));
  const rawTags = Array.isArray(raw.implicit_tags) && raw.implicit_tags.length ? raw.implicit_tags : (raw.tags || []);
  return {name,side,level,family,lines,rolls,tags:[...new Set(rawTags.filter(tag=>typeof tag==='string'))].sort(lexical),
    from: from === 'roll' ? (raw.domain === 'desecrated' ? 'desecrated' : 'roll') : from};
}

function entryLabel(value) { return String(value).slice(0,120); }

const VIAL_BY_TAG = Object.freeze({
  conquerors_karui_mod: 'Bloodvial of Komaki',
  conquerors_ezomyte_mod: 'Bloodvial of Eldra',
  conquerors_maraketh_mod: 'Bloodvial of Rithva',
  conquerors_vampire_mod: 'Bloodvial of Sevira',
});
const SPECIAL_ESSENCE_IDS = Object.freeze([
  'EssenceBreach',
  'EssenceLocalRuneAndSoulCoreEffect1',
  'EssenceCorruptForTwoEnchantments1',
  'EssenceVampireCorruptedBloodWithEmpoweredSpells1',
  'EssenceVampireCorruptedBloodWithCriticalHits1',
]);

function spawnWeightFor(raw, tagSet) {
  for (const entry of (raw.spawn_weights || [])) {
    if (tagSet.has(entry.tag)) return Number(entry.weight) || 0;
  }
  return 0;
}

function compileCraftPack({ bases, mods, byBase }) {
  const pack = {
    schema:1,client:'1.0.1.2.2',
    pools:Object.create(null),bases:Object.create(null),mods:Object.create(null),
    revealResults:Object.create(null),bloodforgedResults:Object.create(null),
  };
  const seen = new Map();
  const poolBaseTags = new Map();
  for (const [cls, variants] of entries(byBase)) {
    if (!RELEASED_CLASSES.has(cls)) continue;
    for (const [,variant] of entries(variants)) {
      const members = [...new Set(variant.bases || [])].filter(id => bases[id]?.release_state === 'released' &&
        typeof bases[id].name === 'string' && !baseBanned.test(bases[id].name.trim())).sort(lexical);
      if (!members.length) continue;
      const modIds = new Set();
      for (const side of ['prefix','suffix']) for (const [family, tiers] of entries(variant.mods?.[side])) {
        for (const [id, level] of entries(tiers)) {
          const row = modifier(mods[id], id, side, family, level, 'roll');
          if (Object.hasOwn(pack.mods,id) && JSON.stringify(pack.mods[id])!==JSON.stringify(row)) fail('Conflicting modifier record: ' + entryLabel(id));
          pack.mods[id]=row; modIds.add(id);
        }
      }
      if (!modIds.size) continue;
      const ids=[...modIds].sort(lexical);
      const pool='p_'+sha(JSON.stringify(ids)).slice(0,16);
      if (pack.pools[pool] && JSON.stringify(pack.pools[pool])!==JSON.stringify(ids)) fail('Pool identity collision.');
      pack.pools[pool]=ids;
      for (const id of members) {
        const raw=bases[id], name=clean(raw.name);
        const level=raw.drop_level ?? raw.level;
        if (!name || !validLevel(level)) fail('Bad base record: '+entryLabel(id));
        const [pre,suf]=materials.baseOverrides[name] || [0,0];
        const cap=cls==='Jewels'?2:3;
        const implicits=(raw.implicits || []).flatMap(key=>{
          if (!Object.hasOwn(mods, key)) fail('Missing implicit: '+entryLabel(key));
          const text = typeof mods[key]?.text === 'string' ? clean(mods[key].text) : '';
          return text ? [text] : [];
        });
        const row={name,cls,pool,level,implicits,prefixes:cap+pre,suffixes:cap+suf};
        const prior=seen.get(id);
        if (prior && JSON.stringify(prior)!==JSON.stringify(row)) fail('Conflicting base assignment: '+entryLabel(id));
        seen.set(id,row);
        pack.bases[id]=row;
        if (!poolBaseTags.has(pool) && Array.isArray(raw.tags)) poolBaseTags.set(pool, new Set(raw.tags));
      }
    }
  }
  const desecSource = entries(mods).filter(([,raw]) => raw?.domain === 'desecrated' && ['prefix','suffix'].includes(raw.generation_type) && raw.name && raw.text);
  const conqSource = entries(mods).filter(([,raw]) => raw?.domain === 'conquerors' && raw.generation_type === 'suffix' && raw.name && raw.text);
  for (const [pool, tagSet] of [...poolBaseTags.entries()].sort(([a],[b]) => lexical(a,b))) {
    const reveals = [];
    for (const [id, raw] of desecSource) {
      if (spawnWeightFor(raw, tagSet) <= 0) continue;
      const tags = raw.implicit_tags || [];
      const kind = tags.includes('ulaman_mod') ? 'ulaman' : tags.includes('amanamu_mod') ? 'amanamu' : tags.includes('kurgal_mod') ? 'kurgal' : 'ordinary';
      const family = (Array.isArray(raw.groups) && raw.groups[0]) || raw.type || id;
      const level = Number.isSafeInteger(raw.required_level) && raw.required_level >= 1 ? raw.required_level : 1;
      const row = modifier(raw, id, raw.generation_type, family, level, 'desecrated');
      if (!Object.hasOwn(pack.mods, id)) pack.mods[id] = row;
      reveals.push({ id, kind });
    }
    if (reveals.length) pack.revealResults[pool] = reveals;
    const vials = Object.create(null);
    for (const [id, raw] of conqSource) {
      if (spawnWeightFor(raw, tagSet) <= 0) continue;
      const vialTag = (raw.implicit_tags || []).find(t => Object.hasOwn(VIAL_BY_TAG, t));
      if (!vialTag) continue;
      const vial = VIAL_BY_TAG[vialTag];
      const family = (Array.isArray(raw.groups) && raw.groups[0]) || raw.type || id;
      const level = Number.isSafeInteger(raw.required_level) && raw.required_level >= 1 ? raw.required_level : 65;
      const row = modifier(raw, id, 'suffix', family, level, 'bloodforged');
      if (!Object.hasOwn(pack.mods, id)) pack.mods[id] = row;
      (vials[vial] ||= []).push(id);
    }
    if (Object.keys(vials).length) pack.bloodforgedResults[pool] = vials;
  }
  for (const id of SPECIAL_ESSENCE_IDS) {
    const raw = mods[id];
    if (!raw || !['prefix','suffix'].includes(raw.generation_type) || !raw.name || !raw.text) continue;
    const family = (Array.isArray(raw.groups) && raw.groups[0]) || raw.type || id;
    const level = Number.isSafeInteger(raw.required_level) && raw.required_level >= 1 ? raw.required_level : 1;
    if (!Object.hasOwn(pack.mods, id)) pack.mods[id] = modifier(raw, id, raw.generation_type, family, level, 'essence');
  }
  return pack;
}

function tiersForPool(pack, pool) {
  const families = new Map(), tiers = Object.create(null);
  for (const id of pack.pools[pool] || []) {
    const mod=pack.mods[id];
    const key=mod.side+'|'+mod.family;
    if (!families.has(key)) families.set(key,[]);
    families.get(key).push(id);
  }
  for (const ids of families.values()) {
    const levels = [...new Set(ids.map(id=>pack.mods[id].level))].sort((a,b)=>b-a);
    for (const id of ids) tiers[id]=1+levels.indexOf(pack.mods[id].level);
  }
  return tiers;
}


function printedRolls(mod, max) {
  let remaining = [...mod.rolls];
  const print = ([lo, hi]) => String(max ? hi : lo) + (lo === hi ? '' : '(' + lo + '-' + hi + ')');
  return mod.lines.map(line => line.replace(/([+-]?)\(\s*([+-]?\d+(?:\.\d+)?)\s*-\s*([+-]?\d+(?:\.\d+)?)\s*\)|#/g,
    (token, sign, first, second) => {
      if (first !== undefined) {
        const range = [Number(first),Number(second)].sort((a,b)=>a-b);
        const index = remaining.findIndex(([lo,hi])=>lo===range[0] && hi===range[1]);
        if (index >= 0) remaining.splice(index,1);
        return (sign || '') + print(range);
      }
      const roll = remaining.shift();
      if (!roll) fail('Unverifiable roll placeholder.');
      return print(roll);
    }));
}

function verifyRoundTrip(pack) {
  for (const [pool, ids] of entries(pack.pools)) {
    const exemplar=Object.values(pack.bases).find(base=>base.pool===pool);
    const tiers=tiersForPool(pack,pool);
    if (!exemplar) fail('Pool has no base: '+pool);
    for (const endpoint of [false,true]) {
      const signatures=new Map();
      for (const id of ids) {
        const mod=pack.mods[id], lines=printedRolls(mod,endpoint);
        const header='{ '+symbols[mod.side]+' Modifier "'+mod.name+'" (Tier: '+tiers[id]+') }';
        const title='Item Class: '+exemplar.cls+'\nRarity: Rare\nFixture Item\n'+exemplar.name;
        const read=parsePoe2Item(title+'\n--------\nItem Level: 82\n--------\n'+header+'\n'+lines.join('\n'),{craftDetails:true});
        if (!read || read.unreadLines.length || read.mods.length!==lines.length ||
            read.mods.some((row,i)=>row.affix!==mod.side || row.modName!==mod.name || row.tier!==tiers[id] ||
              row.text!==normalizeModTemplate(lines[i]).text)) fail('Clipboard round-trip failed for '+entryLabel(id));
        const sig=JSON.stringify([mod.side,tiers[id],mod.name,read.mods.map(line=>[line.template,line.numbers]).sort()]);
        if (signatures.has(sig) && signatures.get(sig)!==id) fail('Ambiguous clipboard identity: '+entryLabel(id));
        signatures.set(sig,id);
      }
    }
  }
}

function verifyCraftPack(pack, { bases, byBase, baselineFamilies, removedFamilies={}, recommendable=[], approvedPastes=[], sentences=[] } = {}) {
  if (!Object.keys(pack.bases).length || !Object.keys(pack.mods).length) fail('Empty released pack.');
  for (const [id,base] of entries(pack.bases)) {
    if (!RELEASED_CLASSES.has(base.cls) || baseBanned.test(base.name) || bases?.[id]?.release_state!=='released') fail('Unreleased or retired base: '+entryLabel(id));
    for (const side of ['prefix','suffix']) if (!pack.pools[base.pool]?.some(id=>pack.mods[id].side===side)) fail('A base must have both sides: '+entryLabel(id));
  }
  if (!byBase || typeof byBase !== 'object') fail('A pinned class index is required before validating the released bases.');
  for (const [cls,variants] of entries(byBase)) {
    if (!RELEASED_CLASSES.has(cls)) continue;
    for (const [,variant] of entries(variants)) {
      const hasMods = Boolean(
        Object.keys(variant.mods?.prefix || {}).length || Object.keys(variant.mods?.suffix || {}).length
      );
      if (!hasMods) continue;
      for (const id of variant.bases || []) {
        const sourceBase=bases?.[id];
        if (sourceBase?.release_state==='released' && !baseBanned.test(clean(sourceBase.name)) &&
            pack.bases[id]?.cls !== cls) fail('A released craftable base was omitted: '+entryLabel(id));
      }
    }
  }
  verifyRoundTrip(pack);
  if (!Array.isArray(baselineFamilies)) fail('Provide the last reviewed family inventory (empty is allowed for the first pack).');
  const families=new Set(Object.values(pack.mods).map(mod=>mod.family));
  for (const family of baselineFamilies) if (!families.has(family) &&
    !(Object.hasOwn(removedFamilies,family) && typeof removedFamilies[family]==='string' && removedFamilies[family].trim())) fail('Unexplained missing family: '+entryLabel(family));
  if (!recommendable.length) fail('Provide the approved recommendable material list.');
  for (const name of recommendable) if (!craftingPriceKey(name)) fail('Missing price key: '+entryLabel(name));
  if (!approvedPastes.length) fail('Provide approved real-paste fixtures with permission for this project.');
  for (const sample of approvedPastes) {
    const parsed=parsePoe2Item(sample,{craftDetails:true});
    if (!parsed || parsed.isShortFormat || parsed.unreadLines.length) fail('A supported paste has unread or missing details.');
  }
  const stale=ledger.staleRuleBlocklist.map(source=>new RegExp(source,'i'));
  for (const sentence of [...sentences,...Object.values(pack.mods).flatMap(row=>row.lines)])
    if (stale.some(pattern=>pattern.test(sentence))) fail('Outdated crafting wording in the pack or display.');
  return true;
}

function loadClearance(file) {
  if (typeof file!=='string' || !file) fail('No independently verified permission for redistributing the underlying data.');
  const approval=JSON.parse(fs.readFileSync(file,'utf8'));
  if (approval?.sourceRevision!==REVISION || approval?.permitsDerivedCraftPackRedistribution!==true ||
      approval?.mitCompatibleRedistribution!==true ||
      !/^[a-zA-Z0-9._-]{1,120}$/.test(approval.approvalRef || '') ||
      typeof approval.attribution!=='string' || !approval.attribution.trim() ||
      !/^[A-Za-z0-9.+-]{1,50}$/.test(approval.dataLicense || '') ||
      typeof approval.copyrightNotice!=='string' || !approval.copyrightNotice.trim() ||
      /<[^>]+>/.test(approval.copyrightNotice)) fail('The exact source revision, data permission, and attribution are not established.');
  return approval;
}

function generatePack({ sources=DEFAULT_SOURCES, clearancePath, verificationPath } = {}) {
  const approval=loadClearance(clearancePath);
  if (typeof sources!=='string' || !sources.trim()) fail('An explicit --sources directory path is required.');
  if (!verificationPath) fail('An approved pack verification fixture manifest is required.');
  const verification=JSON.parse(fs.readFileSync(verificationPath,'utf8'));
  const input=Object.fromEntries(Object.keys(PINS).map(name=>{
    const buffer=fs.readFileSync(path.join(sources,name));
    if (sha(buffer)!==PINS[name]) fail('Input does not match the pinned source: '+name);
    return [name,buffer];
  }));
  const baseItems=JSON.parse(input['base_items.json']);
  const byBase=JSON.parse(input['mods_by_base.json']);
  const pack=compileCraftPack({bases:baseItems,mods:JSON.parse(input['mods.json']),byBase});
  verifyCraftPack(pack,{...verification,bases:baseItems,byBase});

  const out=path.join(ROOT,'hub','craft-data');
  const packName='craft-pack.json', noticeName='LICENSE_RePoE.txt', manifestName='craft-pack.provenance.json';
  const packText=JSON.stringify(pack)+'\n';
  const notice=input.LICENSE.toString('utf8').replace('Copyright <YEAR> <COPYRIGHT HOLDER>',approval.copyrightNotice);
  const text=notice.trimEnd()+'\n\nUnderlying data attribution: '+approval.attribution.trim()+'\n';
  const output={
    [packName]:packText,[noticeName]:text,
    [manifestName]:JSON.stringify({schema:1,sourceRevision:REVISION,dataLicense:approval.dataLicense,
      approvalRef:approval.approvalRef,inputHashes:PINS,outputHashes:{[packName]:sha(packText),[noticeName]:sha(text)}},null,2)+'\n',
  };
  for (const name of Object.keys(output)) if (fs.existsSync(path.join(out,name))) fail('Existing generated file was preserved: '+name);
  const temporary=fs.mkdtempSync(path.join(out,'.craft-pack-'));
  for (const [name, content] of entries(output)) fs.writeFileSync(path.join(temporary,name),content,{encoding:'utf8',flag:'wx'});
  // Link with fail-on-exists semantics. Publish the manifest last as the completion marker.
  for (const name of [packName, noticeName, manifestName]) fs.linkSync(path.join(temporary,name),path.join(out,name));
  for (const name of Object.keys(output)) fs.unlinkSync(path.join(temporary,name));
  fs.rmdirSync(temporary);
  return Object.fromEntries(Object.entries(output).map(([name,text])=>[name,{bytes:Buffer.byteLength(text),sha256:sha(text)}]));
}

if (require.main===module) {
  try {
    const args=process.argv.slice(2);
    const options={};
    const keys={'--sources':'sources','--data-clearance':'clearancePath','--verification-fixtures':'verificationPath'};
    for (let i=0;i<args.length;i+=2) {
      if (!Object.hasOwn(keys,args[i]) || !args[i+1] || args[i+1].startsWith('--') || Object.hasOwn(options,keys[args[i]])) fail('Use --sources, --data-clearance, and --verification-fixtures.');
      options[keys[args[i]]]=args[i+1];
    }
    console.log(JSON.stringify(generatePack(options),null,2));
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
module.exports = { compileCraftPack, tiersForPool, verifyCraftPack, generatePack };
