'use strict';
require('./helpers/isolated-env');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  activeSourcesForBuild, buildConditionSatisfactionSummary, formatCoachContext, normalizeBuildEvidence,
} = require('../hub/coach-context');
const {pack} = require('../hub/coach-packs/poe2-1.0');
const read = name => fs.readFileSync(path.join(__dirname,'..',name),'utf8');

const activeName='Fixture Ritualist';
const ringName='Fixture attribute ring';
const cull={name:'Cull The Weak',level:16,enabled:true, tags:['Melee','Attack','Travel','Strike'],
  description:'A fictional fixture uses a melee hit after moving toward the target.'};
const rage={name:'Rage III',enabled:true,isSupport:true};
const curse={name:'Elemental Weakness',level:9,enabled:true,tags:['Curse','Spell'],reqLevel:27,reqInt:52,
  requirementsByLevel:[{level:9,reqLevel:27,reqStr:0,reqDex:0,reqInt:52},{level:18,reqLevel:68,reqStr:0,reqDex:0,reqInt:109}]};
const notableRows=[
  {name:'Stalk and Leap',stats:['Gain 10% damage if you have dealt a Melee Hit in the past 8 seconds']},
  {name:'Crystal Elixir',stats:['20% damage if you have used a Flask in the past 8 seconds']},
  {name:'Strong Brew',stats:['5% damage if you have used a Life Flask in the past 8 seconds']},
  {name:'Focused Thrust',stats:['10% damage if there are no enemies within 3m']},
];
const nodes=(count, long=false) => Array.from({length:count},(_,i)=>({
  id:12000+i, type:i<notableRows.length?'Notable':'Normal',allocated:true,
  ...(notableRows[i] || {name:'Fixture small passive',stats:[long?'A long repeated fixture stat line. '.repeat(15):'10% increased Fire Damage']}),
}));
const groups=(count=12) => Array.from({length:count},(_,i)=>({index:i+1,enabled:true,
  activeSkill:i===10?cull:i===8?curse:{name:'Fixture cast '+(i+1),enabled:true,tags:['Spell']},
  supports:i===10?[rage]:[]}));
function fixture(active = true) {
  const allocatedPassives=nodes(129);
  return {characterName:activeName,level:82,ascendClassName:'Ritualist',
    rawXml:'<PathOfBuilding2><Build /></PathOfBuilding2>',
    passiveNodeCount:129,passiveNodes:allocatedPassives, allocatedPassives, skills:groups(),
    equipmentComplete:true,activeWeaponSet:1,
    stats:{int:75,spirit:90,spiritReserved:50,spiritUnreserved:40},
    equipped:{
      'Weapon 1':{name:'Fixture weapon',baseType:'Spear',mods:['108% increased Physical Damage']},
      Amulet:{name:'Strugglescream',baseType:'Amulet',explicitMods:['Allocates Fixture One','Allocates Fixture Two','Allocates Fixture Three']},
      'Ring 1':{name:ringName,mods:['+10 to all Attributes']},
      'Flask 2':{name:"Lavianga's Spirits",baseType:'Mana Flask',type:'mana',active},
    },
  };
}

test('a level 82 fixture keeps three explicit anoints, named conditions, and useful unused capacity', () => {
  const build=fixture();
  const sources=activeSourcesForBuild(build);
  for (const name of ['Fixture One','Fixture Two','Fixture Three','Stalk and Leap','Cull The Weak','Rage III']) assert.ok(sources.includes(name),name);
  const rows=buildConditionSatisfactionSummary(build,pack);
  const melee=rows.find(row=>row.passive==='Stalk and Leap');
  assert.equal(melee.status,'met_by_build_source');
  assert.match(melee.detail,/Cull The Weak \+ Rage III.*not measured/i);
  assert.equal(rows.find(row=>row.passive==='Focused Thrust').status,'disputed_check_needed');
  const flask=rows.find(row=>row.passive==='Crystal Elixir');
  assert.equal(flask.status,'disputed_check_needed');
  assert.match(flask.detail,/counts.*PoB2.*live behavior still needs verification/i);
  assert.equal(rows.find(row=>row.passive==='Strong Brew').status,'no_source_found');
  const text=formatCoachContext({question:'Why does this build feel worse on bosses?',build});
  assert.match(text,/Weapon Set II has no equipped weapons/);
  assert.match(text,/40 unreserved Spirit/);
  assert.match(text,/Q07[\s\S]*“a Mana Flask”[\s\S]*not “a Life Flask”/);
  assert.doesNotMatch(text,/probably (?:does not|doesn’t) count/i);
});

test('active, unticked, unknown, absent and Life-only flask cases never collapse into one value', () => {
  for (const active of [true,false,'unknown']) {
    const build=fixture(active);
    const facts=pack.wordingRules.flaskEvidence(build.equipped['Flask 2'],'mana_flask');
    assert.equal(facts.appliesInCalculator,active===true);
    assert.equal(facts.untickedActive,active===false);
    assert.equal(facts.activeUnknown,active==='unknown');
    assert.equal(pack.wordingRules.flaskEvidence(build.equipped['Flask 2'],'life_flask').relevant,false);
    assert.equal(buildConditionSatisfactionSummary(build,pack).find(row=>row.passive==='Crystal Elixir').status,'disputed_check_needed');
  }
  const noFlask=fixture();
  delete noFlask.equipped['Flask 2'];
  assert.equal(buildConditionSatisfactionSummary(noFlask,pack).find(row=>row.passive==='Crystal Elixir').status,'no_source_found');
  noFlask.equipped['Flask 1']={name:'Fixture Life Flask',type:'life',active:true,used:true};
  assert.equal(buildConditionSatisfactionSummary(noFlask,pack).find(row=>row.passive==='Strong Brew').status,'met_by_build_source');
});

test('compacted tree rows keep repeated IDs, recover names, and never give a name to an unmatched ID', () => {
  const all=nodes(141);
  const rows=all.slice(0,4).map(row=>[[row.id],row.name,row.type,row.stats]);
  rows.push([all.slice(4,140).map(row=>row.id),all[4].name,all[4].type,all[4].stats]);
  const build=normalizeBuildEvidence({characterName:'Second fixture',
    passives:{nodeRows:rows,nodeRowsAllocated:true,unmatchedNodeIds:[all[140].id]},
    skills:{skills:[...groups()].reverse(),headlessSkills:[{socketGroupIndex:11,activeSkill:cull.name,gems:[cull,rage]}]},
  });
  assert.equal(build.passiveNodes.length,141);
  assert.equal(build.allocatedPassives.length,140);
  assert.equal(build.skills.length,12);
  assert.equal(build.allocatedPassives.find(row=>row.id===all[140].id),undefined);
  assert.equal(build.skills.find(row=>row.socketGroupIndex===11).activeSkill.tags.includes('Melee'),true);
  const engineRow=normalizeBuildEvidence({skills:[{socketGroupIndex:9,activeSkill:curse.name,gems:[curse]}]});
  assert.equal(engineRow.skills[0].activeSkill.requirementsByLevel[1].reqInt,109); // fictional, not a real gem requirement
});

test('wrong weapon set, triggered gems and a long question do not manufacture live trigger proof', () => {
  const build=fixture();
  build.skills[10]={...build.skills[10],weaponSets:[2],triggeredSkills:[cull.name]};
  const check=()=>buildConditionSatisfactionSummary(build,pack).find(row=>row.passive==='Stalk and Leap');
  assert.equal(check().status,'no_source_found');
  build.skills[10].weaponSets=[1];
  assert.equal(check().status,'no_source_found');
  const family=Object.values(pack.sources.families).find(row=>typeof row.label==='string'&&/frenzy/i.test(row.label));
  assert.ok(family);
  const question='I am reviewing my character before bossing. '.repeat(11)+'What sources can help with '+family.label+'?';
  assert.ok(question.length>400);
  const result=formatCoachContext({question,build});
  assert.match(result,/Possible source to check:/);
  assert.match(result,/not.*(?:measured|verification)|live behavior/i);
});

test('the spell-level rule requires post-change attributes; native code keeps bounded read-only projections', () => {
  const {COACH_1_0_1_RULES}=require('../hub/coach-context');
  assert.match(COACH_1_0_1_RULES,/only recommend leveling a Curse to 18\+ if.*Intelligence requirement after all suggested gear changes/i);
  const lua=read('overlay/pob-headless/coach_synergy.lua');
  const worker=read('overlay/pob-headless/pob_worker.lua');
  assert.match(worker,/allocatedOnly == true\) and 1024/);
  assert.match(worker,/\.module\.groupGemRows\(/);
  assert.match(worker,/\.module\.gemMetadata\(/);
  assert.match(worker,/\.module\.flaskRows\(build\)/);
  assert.match(lua,/level ~= 18.*remember\(18\)/);
  assert.match(lua,/reqStr=[\s\S]*?reqDex=[\s\S]*?reqInt=/);
  assert.match(lua,/local equipped = equippedAppliers\(build, measuredWeaponSet, function\(\) return expired\(0\.78\) end\)/);
  assert.match(lua,/opts\.slimMode and 3000 or 6000/);
  assert.match(lua,/pcall\(restore\)/);
  assert.match(lua,/result\.stateRestored, result\.truncated, result\.budgetMsUsed = true, truncated, used/);
});

test('RC2-10 patch matches fill the room that is left, and those that do not fit are counted', () => {
  const names=[...new Set(pack.patchDiffs.entries.map(row=>row.name))];
  const patchLines=count=>formatCoachContext({question:'What changed?',build:{characterName:activeName,allocatedPassives:names.slice(0,count).map((name,i)=>({id:i+1,name,allocated:true}))}});
  const listed=text=>(text.match(/^Patch change: /gm) || []).length;
  const unlisted=text=>Number(/^\(\+(\d+) more patch-changed passives? not listed\)$/m.exec(text)?.[1] || 0);
  assert.deepEqual([listed(patchLines(8)),unlisted(patchLines(8))],[8,0]);
  const many=patchLines(120);
  assert.ok(listed(many)>8);
  assert.ok(unlisted(many)>0);
  assert.equal(listed(many)+unlisted(many),pack.patchDiffs.entries.filter(row=>names.slice(0,120).includes(row.name)).length);
});

test('RC2-06 verified lookups join the build without changing it, and unusable results add nothing', () => {
  const {formatVerifiedCoachSimContext}=require('../hub/coach-context');
  const build={characterName:activeName,flasks:[{slot:'Flask 2',name:"Lavianga's Spirits",type:'mana',active:true}],skills:[{index:1,activeSkill:{name:'Fixture cast'}}]};
  const before=structuredClone(build);
  const verifiedRequests=[{kind:'query',label:'Tree',queryType:'nodes'},{kind:'query',label:'Skills',queryType:'skills'}];
  const results=[{ok:true,kind:'query',label:'Tree',queryType:'nodes',results:nodes(129).map(row=>({...row,id:String(row.id)}))},
    {ok:true,kind:'query',label:'Skills',queryType:'skills',skills:[{socketGroupIndex:11,activeSkill:cull.name,gems:[cull,rage]}]}];
  const skip={label:'Too many',error:'Not calculated: one pass runs at most 6 checks.'};
  const text=formatVerifiedCoachSimContext({build,verifiedRequests,verifiedSkips:[skip],simulationResults:[{ok:false,...skip},...results,{ok:false,label:'x',notRun:true}]});
  assert.match(text,/Crystal Elixir — disputed_check_needed/);
  assert.match(text,/Stalk and Leap — met_by_build_source: Cull The Weak \+ Rage III/);
  assert.deepEqual(build,before);
  for (const bad of [[results[1],results[0]],[results[0]],results.map(row=>({...row,ok:false}))]) {
    assert.doesNotMatch(formatVerifiedCoachSimContext({build,verifiedRequests,simulationResults:bad}),/Crystal Elixir — /);
  }
});

test('RC3-01 RC3-04 RC3-06 the native worker sends the whole-plan proof, every allocated passive, and gems without a description',()=>{
  const worker=read('overlay/pob-headless/pob_worker.lua').replace(/\r\n/g,'\n');
  const body=(from,to)=>{ const start=worker.indexOf(from); assert.ok(start>=0,from); return worker.slice(start,worker.indexOf(to,start)); };
  const report=body('function planProof.report(','\nend');
  assert.match(report,/if not before or not after or res\.partiallyApplied or res\.failedItemCount > 0 or #res\.unrecognizedMods > 0 then return end[\s\S]*res\.source = "pob2"/,'Incomplete results get no proof');
  assert.match(report,/#test\.worn == 0 and "passives" or #passives == 0 and "whole_item" or "combined"/);
  for (const field of ['measurementType','characterName','changes','anointments','skills']) assert.ok(report.includes('res.'+field+' = '),field);
  const begin=body('function planProof.begin(','\nend');
  for (const field of ['gemChanges','configOverrides','addSupportName','removeSupportName','anointNotable']) assert.ok(begin.includes('req.'+field),field);
  const whatIf=body('local function simulateWhatIf(req)','\nend');
  assert.ok(whatIf.indexOf('planProof.begin(')<whatIf.indexOf('applyPassiveChanges('),'Measured before anything changes');
  assert.ok(whatIf.indexOf('planProof.capture(proofBefore)')<whatIf.indexOf('warnMissingExtras('),'and before the test with added runes and anointments');

  const best=body('local function takeBestMatches(','\nend');
  assert.match(best,/tostring\(row\.description or row\.base or ""\)/);
  assert.match(best,/keepEach and " #" \.\. tostring\(row\.id or ""\)/);
  assert.match(worker,/takeBestMatches\(results, limit, req\.allocatedOnly == true\)/);
  assert.match(read('overlay/pob-headless/coach_synergy.lua'),/type\(effect\.description\) == "string" and effect\.description ~= "" and effect\.description or gd\.description/);
});

test('RC4-09 only a restored, matching, attainable worker skill is credited as a melee source',()=>{
  const {compactCoachScan}=require('../hub/coach-scan-receipt');
  const {formatVerifiedCoachSimContext}=require('../hub/coach-context');
  const owner={...fixture(),skills:[]};
  const row={switchId:'conditionHitMeleeRecently',status:'build_attainable',sourceName:'Cull The Weak',sourceKind:'skill',
    sources:[{name:'Fixture Skill',kind:'skill'},{name:'https://example.invalid/private',kind:'skill'}]};
  const raw={kind:'synergy',label:'Local check',ok:true,stateRestored:true,character:owner.characterName,measuredWeaponSet:1,states:[row]};
  const scan=compactCoachScan(compactCoachScan(raw));
  assert.equal(scan.states[0].sourceName,'Cull The Weak');
  assert.equal(scan.states[0].sourceKind,'skill');
  assert.deepEqual(scan.states[0].sources,[{sourceName:'Fixture Skill',sourceKind:'skill'}]);
  const render=result=>formatVerifiedCoachSimContext({question:'What enables Stalk and Leap?',build:owner,
    verifiedRequests:[{kind:'synergy',label:raw.label}],simulationResults:[result]});
  assert.match(render(raw),/Stalk and Leap — met_by_build_source: Cull The Weak[\s\S]*Live hits and uptime are not measured/);
  for(const unproven of [{...raw,stateRestored:false},{...raw,character:'Another Character'},
    {...raw,states:[{...row,status:'scenario_only'}]},{...raw,states:[{...row,sourceKind:'gear',sources:[]}]}]) {
    assert.doesNotMatch(render(unproven),/Stalk and Leap — met_by_build_source/);
  }
});

test('RC4-10 an untyped imported Life Flask is a potential source for Strong Brew, not proven recent use',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const xml='<PathOfBuilding2><Build level="82"/><Items activeItemSet="1"><Item id="1">Rarity: MAGIC\nFixture Life Flask\nUltimate Life Flask\n--------\n+10 to maximum Life</Item>'+
    '<ItemSet id="1"><Slot name="Flask 1" itemId="1"/></ItemSet></Items></PathOfBuilding2>';
  const parsed=parsePobXml(xml);
  assert.deepEqual([parsed.flasks[0].type,parsed.flasks[0].flaskType],['life','life']);
  const bare={slot:'Flask 1',name:'Fixture Flask',baseType:'Ultimate Life Flask'};
  const {passives,...owner}=fixture();
  const state=buildConditionSatisfactionSummary(normalizeBuildEvidence({...owner,equipped:{},flasks:[bare]}))
    .find(row=>row.passive==='Strong Brew');
  assert.equal(state.status,'disputed_check_needed');
  assert.equal(pack.wordingRules.flaskEvidence(bare,'life_flask').relevant,true);
  assert.equal(pack.wordingRules.flaskEvidence(bare,'mana_flask').relevant,false);
});

test('RC5-07 explicit XML flask activity survives import and saved comparison, but absent and malformed values stay unknown',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const parse=active=>parsePobXml('<PathOfBuilding2><Build level="82"/><Items activeItemSet="1">'+
    '<Item id="1">Rarity: UNIQUE\nLavianga\'s Spirits\nUltimate Mana Flask\n--------\n50% increased Amount Recovered</Item>'+
    '<ItemSet id="1"><Slot name="Flask 2" itemId="1"'+(active===null?'':' active="'+active+'"')+
    '/></ItemSet></Items></PathOfBuilding2>',{overrideCharacterName:activeName});
  const off=parse('false'), on=parse('true');
  assert.deepEqual([off.flasks[0].active,off.flasks[0].flaskActive],[false,false]);
  assert.deepEqual([on.flasks[0].active,on.flasks[0].flaskActive],[true,true]);
  for(const unknown of [null,'yes']) {
    const row=parse(unknown).flasks[0];
    assert.ok(!Object.hasOwn(row,'active') && !Object.hasOwn(row,'flaskActive'));
  }
  const diff=diffBuildsForCoach(on,off,'Fixture old flask');
  assert.match(diff.flasks.changed[0],/Lavianga's Spirits.*inactive → active/);
  assert.doesNotMatch(diff.flasks.changed[0],/state unknown/);
});

test('RC6-08 the active XML spec retains weapon-set allocation changes with the same allocated IDs',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const {diffBuildsForCoach,normalizeCoachWeaponSetNodes}=require('../hub/coach-saved-diff');
  const parse=set=>parsePobXml('<PathOfBuilding2><Build level="82"/><Tree activeSpec="2"><Spec nodes="99999"><WeaponSet1 nodes="99999"/></Spec>'+
    '<Spec nodes="9928,1234"><WeaponSet'+set+' nodes="9928"/></Spec></Tree></PathOfBuilding2>',{overrideCharacterName:activeName});
  const before=parse(1),after=parse(2);
  assert.deepEqual(before.weaponSetNodes,{1:['9928'],2:[],3:[]});
  assert.deepEqual(after.weaponSetNodes,{1:[],2:['9928'],3:[]});
  assert.deepEqual(before.passiveNodes,after.passiveNodes);
  const label={id:'9928',name:'Embracing Frost',type:'Notable'};
  const diff=diffBuildsForCoach({...after,allocatedPassives:[label]},{...before,allocatedPassives:[label]},'Fixture saved tree');
  assert.deepEqual([diff.passives.addedCount,diff.passives.removedCount,diff.passives.weaponSetChanges.length],[0,0,1]);
  assert.match(diff.text,/Embracing Frost \(9928\): Weapon Set I → Weapon Set II/);
  const legacy=diffBuildsForCoach(after,{...before,weaponSetNodes:undefined},'Fixture older tree');
  assert.equal(legacy.passives.weaponSetsKnown,false);
  assert.equal(legacy.passives.weaponSetChanges.length,0);
  assert.equal(normalizeCoachWeaponSetNodes({1:['not an ID'],2:[],3:[]},new Set(['9928'])),null);
  const partial=parsePobXml('<PathOfBuilding2><Build level="82"/><Tree><Spec nodes="9928"><WeaponSet1 nodes="1234"/></Spec></Tree></PathOfBuilding2>',{overrideCharacterName:activeName});
  assert.ok(!Object.hasOwn(partial,'weaponSetNodes'));
  assert.match(read('overlay/pob-bridge.js'),/passives:\{allocatedCount:[\s\S]{0,320}\{weaponSetNodes\}/);
});

test('RC7-08 inactive weapon-set passives are not active sources or actionable conditions',()=>{
  const base={...fixture(),measuredWeaponSet:1,activeWeaponSet:1,passiveNodes:[12822,20000,30000],
    notableNames:['Adaptable Assault','Stalk and Leap','Fixture Shared Passive'],
    allocatedPassives:[
      {id:12822,name:'Adaptable Assault'},
      {id:20000,name:'Stalk and Leap',stats:['Gain 10% damage if you have dealt a Melee Hit in the past 8 seconds']},
      {id:30000,name:'Fixture Shared Passive'},
    ],weaponSetNodes:{1:[30000],2:[12822,20000,30000],3:[]}};
  const active=activeSourcesForBuild(base);
  assert.ok(active.includes('Fixture Shared Passive'));
  for(const name of ['Adaptable Assault','Stalk and Leap']) assert.ok(!active.includes(name),name);
  assert.ok(!buildConditionSatisfactionSummary(base).some(row=>row.passive==='Stalk and Leap'));
  const alternate={...base,measuredWeaponSet:2};
  assert.ok(activeSourcesForBuild(alternate).includes('Adaptable Assault'));
  assert.equal(buildConditionSatisfactionSummary(alternate).find(row=>row.passive==='Stalk and Leap').status,'met_by_build_source');
  assert.ok(activeSourcesForBuild({...base,weaponSetNodes:undefined,measuredWeaponSet:undefined,activeWeaponSet:undefined}).includes('Adaptable Assault'));
});

test('RC8-07 a passive allocated in two weapon sets contributes once in either set',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const parse=(selected,sets)=>parsePobXml('<PathOfBuilding2><Build level="82"><PlayerStat stat="ColdResist" value="75"/></Build>'+
    '<Items activeItemSet="1"><ItemSet id="1" weaponSet="'+selected+'"/></Items><Tree><Spec nodes="9928">'+
    sets.map(set=>'<WeaponSet'+set+' nodes="9928"/>').join('')+'</Spec></Tree></PathOfBuilding2>',
    {overrideCharacterName:activeName});
  for (const set of [1,2]) {
    const both=parse(set,[1,2]);
    assert.deepEqual(both.weaponSetNodes,{1:['9928'],2:['9928'],3:[]});
    assert.equal(both.measuredWeaponSet,set);
    assert.equal(both.stats.coldResMax,76);
  }
  assert.equal(parse(1,[2]).stats.coldResMax,null);
});

test('RC8-08 the equipped and catalog gem projections use the same installed PoB2 formula contract',()=>{
  const helper=read('overlay/pob-headless/coach_synergy.lua');
  const worker=read('overlay/pob-headless/pob_worker.lua');
  assert.match(helper,/reqLevel=\{"reqLevel","levelRequirement"\}/);
  assert.match(helper,/req\[field\] == nil and type\(multiplier\) == "number"/);
  assert.match(helper,/pcall\(calcLib\.getGemStatRequirement, req\.reqLevel, multiplier, effect\.support == true\)/);
  assert.match(helper,/M\.gemMetadata\(gd, gem\.level\)/);
  assert.match(worker,/\.gemMetadata\(gd, 1\)/);
  assert.match(worker,/\.groupGemRows\(sgList\[row\.socketGroupIndex\]\)/);
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  // Synthetic receipt shaped like the expected 0.27.0 result. No native run here.
  const build=fixture();
  build.skills[8].activeSkill={...curse,requirementsByLevel:[{level:18,reqLevel:78,reqStr:0,reqDex:0,reqInt:137}]};
  const check=()=>verifyCoachRecommendations({build,answer:'Raise Elemental Weakness to level 18.'});
  assert.deepEqual(check().warnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',75,137]]);
  build.stats.int=150;
  assert.equal(check().ok,true);
});

test('RC8-09 Short Temper cannot borrow proof from a melee attack or a spender on the other set',()=>{
  const build={...fixture(),allocatedPassives:[{name:'Short Temper',stats:['Increased Rage gain if you have spent a Frenzy Charge Recently.']}],
    skills:[{activeSkill:{name:'Mace Strike',tags:['Melee','Attack'],description:'Hits with your mace.'}},
      {activeSkill:{name:'Fixture Generator',description:'Gain a Frenzy Charge on Hit.'}},
      {weaponSets:[2],activeSkill:{name:'Fixture Spender',description:'Consumes a Frenzy Charge to fire an extra bolt.'}}]};
  const verdict=()=>buildConditionSatisfactionSummary(build).find(row=>row.passive==='Short Temper');
  assert.equal(verdict().status,'no_source_found');
  build.activeWeaponSet=2;
  assert.equal(verdict().status,'met_by_build_source');
  assert.match(verdict().detail,/Fixture Spender.*not measured/);
});

test('RC9-08 a skill pinned to a weapon slot only counts on that slot’s weapon set',()=>{
  const passive={name:'Stalk and Leap',stats:['Gain 10% damage if you have dealt a Melee Hit in the past 8 seconds']};
  const activeSkill={name:'Mace Strike',tags:['Attack','Melee'],enabled:true};
  for(const [slot,owner] of [['Weapon 1',1],['Weapon 2',1],['Weapon 1 Swap',2],['Weapon 2 Set 3',3]]) {
    for(const measuredWeaponSet of [1,2,3]) {
      const build={...fixture(),measuredWeaponSet,allocatedPassives:[passive],skills:[{slot,weaponSets:[1,2,3],activeSkill}]};
      assert.equal(buildConditionSatisfactionSummary(build).find(row=>row.passive===passive.name).status,
        owner===measuredWeaponSet?'met_by_build_source':'no_source_found',slot+' on '+measuredWeaponSet);
      assert.equal(activeSourcesForBuild(build).includes('Mace Strike'),owner===measuredWeaponSet);
    }
  }
});

test('R6 parity 07 long gem descriptions and linked Ferocity keep explicit Frenzy spend evidence',()=>{
  const passive={name:'Short Temper',stats:['Gain Rage after you spend a Frenzy Charge Recently.']};
  const filler='Long synthetic wording about ordinary attack damage. '.repeat(8);
  const extraMelee={activeSkill:{name:'Mace Strike',tags:['Melee','Attack']}};
  const check=(group,extra=[])=>buildConditionSatisfactionSummary({...fixture(),allocatedPassives:[passive],skills:[group,...extra]})[0];
  for(const name of ['Lightning Spear','Explosive Spear','Storm Lance']) {
    const description=filler+'Consumes a Frenzy Charge to enhance the attack.';
    assert.ok(description.indexOf('Consumes')>180);
    assert.equal(check({activeSkill:{name,description,tags:['Attack']}},[extraMelee]).status,'met_by_build_source',name);
    assert.equal(check({activeSkill:{name,description:description.slice(0,180),frenzyChargeSpender:true}},[extraMelee]).status,'met_by_build_source',name);
  }
  const activeSkill={name:'Mace Strike',tags:['Attack','Melee']};
  const support={name:'Ferocity',enabled:true,description:'Supported Skills will consume a Frenzy Charge.'};
  assert.match(check({activeSkill,supports:[support]}).detail,/Mace Strike \+ Ferocity/);
  assert.equal(check({activeSkill,supports:[{...support,enabled:false}]}).status,'no_source_found');
  assert.equal(check({activeSkill:{...activeSkill,description:filler+'If a Frenzy Charge was spent, deal more damage.'}}).status,'no_source_found');
  const source=read('overlay/pob-headless/coach_synergy.lua');
  assert.match(source,/frenzyChargeSpender\(description\)[\s\S]{0,140}description:sub\(1, 180\)/);
});

test('R6 parity 02 the existing PoB2 query rejects a set it did not actually calculate',()=>{
  const worker=read('overlay/pob-headless/pob_worker.lua');
  assert.match(worker,/weaponSetApplied == true and tonumber\(stats\.weaponSet\) ~= reqWeaponSet/);
  assert.match(worker,/measuredWeaponSet = tonumber\(stats\.weaponSet\)/);
  // The renderer now forwards a normalized set for every set-aware action.
  const ui=read('overlay/renderer/build-advisor.js');
  const loop=ui.slice(ui.indexOf('for (const sr of validSims)'));
  const options=loop.slice(loop.indexOf('const setAware'),loop.indexOf('let simRes'));
  const select=new Function('sr','kind','simSchema','const explicitSets=[sr.weaponSet];'+options+'return scenarioSet;');
  const schema=require('../hub/coach-sim-schema');
  for (const weaponSet of [1,'2',3]) {
    assert.deepEqual(select({queryType:'stats',weaponSet},'query',schema),{weaponSet:Number(weaponSet)});
    assert.deepEqual(select({queryType:'skills',weaponSet},'query',schema),{weaponSet:Number(weaponSet)});
    assert.deepEqual(select({queryType:'nodes',weaponSet},'query',schema),{});
  }
});


test('RC10-05 whole-item output labels both snapshots with the sets actually measured',()=>{
  const worker=read('overlay/pob-headless/pob_worker.lua');
  assert.match(worker,/m\.weaponSet = m\.weaponSet or build\.calcsTab\.mainEnv\.weaponSet/);
  assert.match(worker,/b\.weaponSet = tonumber\(before\.weaponSet\)\s+a\.weaponSet = tonumber\(after\.weaponSet\)[\s\S]{0,6000}before = b,\s+after = a,/);
});

test('RC10-08 an ordinary two-set import never requests attributes for a third weapon set',()=>{
  const {parsePobXml,hasThirdWeaponSet}=require('../hub/pob-parser');
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const xml=nodes=>'<PathOfBuilding2><Build level="82" className="Witch"/><Tree><Spec nodes="'+nodes+'"/></Tree>'+
    '<Skills><Skill enabled="true"><Gem nameSpec="Spark" skillId="Spark" level="9" enabled="true"/></Skill></Skills></PathOfBuilding2>';
  const parse=nodes=>parsePobXml(xml(nodes),{overrideCharacterName:'Fixture Witch'});
  const build=parse('9928'), unlocked=parse('9928,50042');
  assert.equal(hasThirdWeaponSet(build),false);
  assert.equal(hasThirdWeaponSet(unlocked),true);
  assert.deepEqual(build.skills[0].weaponSets,[1,2]);
  assert.deepEqual(unlocked.skills[0].weaponSets,[1,2,3]);
  const lookups=[{ok:true,tool:'run_pob_query',data:{queryType:'skills',characterName:build.characterName,skills:[{
    socketGroupIndex:1,weaponSets:[1,2,3],activeSkill:{name:'Spark',level:9,
      requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:90}]}}]}}];
  for (const [own,third] of [[build,false],[unlocked,true]]) {
    const result=verifyCoachRecommendations({build:own,lookups,answer:'Raise Spark to level 18.'});
    assert.equal(result.warnings.some(w=>/Weapon Set 3/.test(w.message)),third);
  }
});


test('R7 parity 06 a Frenzy spender cannot activate Short Temper assigned only to a different set',()=>{
  const passive={id:10201,name:'Short Temper',stats:['Gain attack speed if you spent a Frenzy Charge Recently.']};
  const skill={socketGroupIndex:1,activeSkill:{name:'Lightning Spear',description:'Consumes a Frenzy Charge.'},weaponSets:[1,2]};
  const base={...fixture(),passiveNodes:[10201],allocatedPassives:[passive],skills:[skill,
    {socketGroupIndex:2,weaponSets:[2],activeSkill:{name:'Mace Strike',tags:['Attack','Melee']}}]};
  for (const shape of [{passiveWeaponSets:{10201:[2]}},{passives:{passiveWeaponSets:{10201:[2]}}},
      {weaponSetNodes:{1:[],2:['10201'],3:[]}}]) {
    for (const measuredWeaponSet of [1,2]) {
      const build=normalizeBuildEvidence({...base,...shape,activeWeaponSet:1,measuredWeaponSet});
      const result=buildConditionSatisfactionSummary(build).find(row=>row.passive==='Short Temper');
      const sources=activeSourcesForBuild(build);
      if (measuredWeaponSet===1) {
        assert.equal(result,undefined);
        assert.ok(!sources.includes('Short Temper'));
      } else {
        assert.equal(result.status,'met_by_build_source');
        assert.match(result.detail,/Lightning Spear/);
        assert.ok(sources.includes('Short Temper'));
      }
    }
  }
  const conflicting={...base,activeWeaponSet:1,weaponSetNodes:{1:[10201]},passiveWeaponSets:{10201:[2]}};
  assert.ok(!buildConditionSatisfactionSummary(conflicting).some(row=>row.passive==='Short Temper'));
});


test('RC11-06 a restored melee scan proves only the weapon set it actually evaluated',()=>{
  const {formatVerifiedCoachSimContext}=require('../hub/coach-context');
  const {compactCoachScan}=require('../hub/coach-scan-receipt');
  const passive={id:9088,name:'Stalk and Leap',stats:['Increased damage if you have dealt a melee hit in the past 8 seconds.']};
  const owner={...fixture(),passiveNodes:[9088],allocatedPassives:[passive],measuredWeaponSet:1,
    passiveWeaponSets:{9088:[1]},skills:[{socketGroupIndex:2,weaponSets:[2],activeSkill:{name:'Mace Strike',tags:['Melee','Attack']}}]};
  const row={switchId:'conditionHitMeleeRecently',status:'build_attainable',sourceKind:'skill',sourceName:'Mace Strike'};
  const request={kind:'synergy',label:'Melee evidence',socketGroupIndex:2};
  const scan={...request,ok:true,stateRestored:true,character:owner.characterName,measuredWeaponSet:2,states:[row]};
  const render=(build,receipt)=>formatVerifiedCoachSimContext({question:'Can Stalk and Leap trigger?',build,
    verifiedRequests:[request],simulationResults:[receipt]});
  assert.equal(compactCoachScan(compactCoachScan(scan)).measuredWeaponSet,2);
  for (const receipt of [scan,{...scan,measuredWeaponSet:undefined},{...scan,weaponSet:1},{...scan,measuredWeaponSet:1}]) {
    assert.match(render(owner,receipt),/Stalk and Leap — no_source_found/);
    assert.doesNotMatch(render(owner,receipt),/Stalk and Leap — met_by_build_source/);
  }
  const active={...owner,skills:[{socketGroupIndex:2,weaponSets:[1],activeSkill:{name:'Mace Strike'}}]};
  assert.match(render(active,{...scan,measuredWeaponSet:1}),/Stalk and Leap — met_by_build_source: Mace Strike/);
});

test('RC11-09 projected immunity has no numeric chaos threshold, while non-immune measurements stay numeric',()=>{
  const {formatSimulationResultsForCoach}=require('../hub/pob-parser');
  const row={kind:'query',queryType:'stats',ok:true,stats:{chaosMaxHit:0,chaosInoculation:true}};
  for (const requirementsOnly of [true,false]) {
    const show=stats=>formatSimulationResultsForCoach([{...row,stats}],{requirementsOnly});
    assert.match(show(row.stats),/Immune to chaos damage/);
    assert.doesNotMatch(show(row.stats),/Chaos max hit=0/i);
    assert.match(show({chaosMaxHit:2420}),/Chaos max hit=2420/);
  }
  const worker=read('overlay/pob-headless/pob_worker.lua');
  assert.match(worker,/local chaosMax = not chaosImmune and math\.floor\([^\n]+\) or nil/);
  assert.match(worker,/chaosMaxHit = not chaosImmune and math\.floor\([^\n]+\) or nil/);
});


test('R8 parity 06 a targeted node result keeps the imported assignment for the same passive ID',()=>{
  const {formatVerifiedCoachSimContext}=require('../hub/coach-context');
  const passive={id:'10201',name:'Short Temper',allocated:true,stats:['Increased attack speed if you spent a Frenzy Charge Recently.']};
  const owner={...fixture(),activeWeaponSet:1,measuredWeaponSet:1,passiveNodes:['10201'],allocatedPassives:[],
    weaponSetNodes:{1:[],2:['10201'],3:[]},skills:[]};
  const skill={index:1,socketGroupIndex:1,weaponSets:[1,2],activeSkill:{name:'Lightning Spear',description:'Consumes a Frenzy Charge.'}};
  const requests=[{kind:'query',queryType:'skills',label:'Loadout'},{kind:'query',queryType:'nodes',label:'Short Temper',query:'Short Temper'}];
  const melee={index:2,socketGroupIndex:2,weaponSets:[2],activeSkill:{name:'Mace Strike',tags:['Melee','Attack']}};
  const results=[{...requests[0],ok:true,skills:[skill,melee]},{...requests[1],ok:true,results:[passive]}];
  const render=set=>formatVerifiedCoachSimContext({question:'What triggers Short Temper?',build:{...owner,measuredWeaponSet:set},
    verifiedRequests:requests,simulationResults:results});
  assert.doesNotMatch(render(1),/Short Temper — met_by_build_source/);
  assert.match(render(2),/Short Temper — met_by_build_source: Lightning Spear/);
});


test('RC12-04 and RC12-06 a restored melee source belongs to the measured set whether its condition is ticked or not',()=>{
  const lua=read('overlay/pob-headless/coach_synergy.lua');
  assert.match(lua,/local function equippedAppliers\(build, activeSet, expired\)[\s\S]{0,350}activeSet ~= 1 and activeSet ~= 2 and activeSet ~= 3/);
  assert.match(lua,/local measuredWeaponSet = tonumber\(build\.calcsTab[\s\S]{0,2000}equippedAppliers\(build, measuredWeaponSet,/);
  const {formatVerifiedCoachSimContext}=require('../hub/coach-context');
  const owner={...fixture(),activeWeaponSet:1,measuredWeaponSet:2,
    allocatedPassives:[{id:9088,name:'Stalk and Leap',stats:['Increased damage if you dealt a melee hit in the past 8 seconds.']}],
    skills:[{index:1,weaponSets:[1],activeSkill:{name:'Fixture Strike'}},{index:2,weaponSets:[2],activeSkill:{name:'Spark'}}]};
  const request={kind:'synergy',label:'Source scan',socketGroupIndex:2};
  const state={switchId:'conditionHitMeleeRecently',sourceName:'Fixture Strike',sourceKind:'skill'};
  const scan={...request,ok:true,stateRestored:true,character:owner.characterName,measuredWeaponSet:2};
  const render=(build,s)=>formatVerifiedCoachSimContext({question:'What enables Stalk and Leap?',build,
    verifiedRequests:[request],simulationResults:[{...scan,states:[s]}]});
  for(const status of ['already_on','build_attainable']) {
    const row={...state,status};
    assert.match(render(owner,row),/Stalk and Leap — no_source_found/);
    const matching={...owner,skills:[owner.skills[0],{...owner.skills[1],activeSkill:{name:'Fixture Strike'}}]};
    assert.match(render(matching,row),/Stalk and Leap — met_by_build_source: Fixture Strike/);
    assert.match(render(matching,{...row,sourceName:undefined}),/Stalk and Leap — no_source_found/);
  }
});


test('R9 parity 06 Short Temper needs a charge spender and an enabled melee hit on the evaluated set',()=>{
  const passive={id:10201,name:'Short Temper',stats:['Gain Rage when you hit with Melee after spending a Frenzy Charge Recently.']};
  const spear={socketGroupIndex:1,weaponSets:[1,2],activeSkill:{name:'Lightning Spear',tags:['Attack','Projectile'],
    description:'Consumes a Frenzy Charge for improved damage.'}};
  const strike={socketGroupIndex:2,weaponSets:[2],activeSkill:{name:'Mace Strike',tags:['Attack','Melee']}};
  const verdict=(skills,set)=>buildConditionSatisfactionSummary({...fixture(),allocatedPassives:[passive],skills,measuredWeaponSet:set})[0];
  assert.equal(verdict([spear],1).status,'no_source_found');
  assert.match(verdict([spear,strike],1).detail,/no enabled melee hit source/);
  assert.equal(verdict([spear,{...strike,enabled:false}],2).status,'no_source_found');
  assert.equal(verdict([strike],2).status,'no_source_found');
  assert.equal(verdict([spear,strike],2).status,'met_by_build_source');
  assert.match(verdict([spear,strike],2).detail,/Lightning Spear.*Mace Strike/);
});


test('RC13-07 a PoB XML skill disabled on all sets never supplies an active melee hit',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const {formatVerifiedCoachSimContext}=require('../hub/coach-context');
  const xml='<PathOfBuilding2><Build level="82" className="Huntress"/><Tree><Spec nodes="1001"/></Tree>'+
    '<Skills><Skill enabled="true" set1="false" set2="false"><Gem nameSpec="Cull The Weak" skillId="CullTheWeak" level="9" enabled="true"/></Skill></Skills></PathOfBuilding2>';
  const imported=parsePobXml(xml,{overrideCharacterName:'Fixture Huntress'});
  assert.deepEqual(imported.skills[0].weaponSets,[]);
  const {weaponSets,...unrestricted}=imported.skills[0];
  const disabled={...unrestricted,weaponSets,activeSkill:{...unrestricted.activeSkill,tags:['Melee','Attack']}};
  const passive={...notableRows[0],id:1001,allocated:true};
  for(const measuredWeaponSet of [1,2]) {
    const build={...imported,measuredWeaponSet,allocatedPassives:[passive],skills:[disabled]};
    assert.equal(buildConditionSatisfactionSummary(build)[0].status,'no_source_found');
    assert.ok(!activeSourcesForBuild(build).includes('Cull The Weak'));
    const requests=[{kind:'query',queryType:'skills',label:'Loadout'},{kind:'query',queryType:'nodes',label:'Trigger passives'}];
    const results=[{...requests[0],ok:true,skills:[disabled]},{...requests[1],ok:true,results:[passive]}];
    const ctx=formatVerifiedCoachSimContext({build,question:'Can Stalk and Leap trigger?',verifiedRequests:requests,simulationResults:results});
    assert.match(ctx,/Stalk and Leap — no_source_found/);
    assert.doesNotMatch(ctx,/Stalk and Leap — met_by_build_source/);
  }
  const allowed={...unrestricted,activeSkill:disabled.activeSkill};
  assert.equal(buildConditionSatisfactionSummary({...imported,measuredWeaponSet:1,allocatedPassives:[passive],skills:[allowed]})[0].status,
    'met_by_build_source');
});

test('Imported Mace Strike establishes a melee hit source before any skills lookup',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const build=parsePobXml('<PathOfBuilding2><Build level="82"/><Skills activeSkillSet="1"><SkillSet id="1">'+
    '<Skill enabled="true"><Gem nameSpec="Mace Strike" enabled="true" level="16"/></Skill>'+
    '</SkillSet></Skills></PathOfBuilding2>');
  const group=build.skills[0];
  assert.deepEqual(group.activeSkill.tags,['Attack','Melee']);
  build.allocatedPassives=['Honourless','Adaptable Assault'].map((name,i)=>({name,id:i+1,
    stats:['Gain damage if you have dealt a Melee Hit in the past 8 seconds']}));
  build.passiveNodes=[1,2];
  const check=status=>{
    const rows=buildConditionSatisfactionSummary(build);
    for (const {name} of build.allocatedPassives)
      assert.equal(rows.find(row=>row.passive===name)?.status,status,name);
  };
  check('met_by_build_source');
  group.activeSkill.tags=[];
  check('met_by_build_source');
  group.activeSkill.tags=['Attack','Melee','Totem'];
  check('no_source_found');
  group.enabled=false;
  check('no_source_found');
});
