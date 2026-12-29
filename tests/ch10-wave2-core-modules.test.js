'use strict';
require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeSavedBuildKey,findMentionedSavedBuilds,diffBuildsForCoach}=require('../hub/coach-saved-diff');
const {verifyCoachRecommendations,formatVerificationWarnings}=require('../hub/coach-action-verifier');
const {normalizeCharacterMemory,formatMandatoryMemoryBlock,applyCoachHabitCorrection,applyLocalMechanicCorrection,
  formatLocalMechanicNotes,buildRedactedCoachBugBundle,detectStaleCharacterGoal}=require('../hub/coach-memory');

const fixtureName='Synthetic Ritualist';
const fixtureSaved='Fixture_Lightning_Spear';
const curse={name:'Elemental Weakness',level:9,enabled:true,isSupport:false,requirementsByLevel:[
  {level:9,reqLevel:30,reqStr:0,reqDex:0,reqInt:45},{level:18,reqLevel:70,reqStr:0,reqDex:0,reqInt:70},
]};
const profileStats={str:110,dex:175,int:75,life:2500,energyShield:400,fireRes:75,coldRes:75,lightningRes:75,chaosRes:40};
const buildFixture=()=>({characterName:fixtureName,level:82,stats:{...profileStats},
  equipped:{
    'Weapon 1':{name:'Fixture War Spear',explicitMods:['108% increased Physical Damage']},
    'Weapon 2':{name:'Fixture Guard Shield',mods:['+20 to maximum Life']},
    'Ring 1':{name:'Fixture Attribute Ring',explicitMods:['+10 to all Attributes']},
    Amulet:{name:'Strugglescream',explicitMods:['Allocates Fixture Power','Allocates Fixture Flow','Allocates Fixture Guard']},
    'Flask 1':{name:"Lavianga's Spirits",active:true,type:'mana'},
    'Flask 2':{name:'Fixture Life Flask',type:'life'},
  },
  skills:[
    {socketGroupIndex:1,activeSkill:curse},
    {socketGroupIndex:2,activeSkill:'Projected Mirage'},
    {socketGroupIndex:3,activeSkill:'Ritual Sacrifice'},
    {socketGroupIndex:11,activeSkill:{name:'Cull the Weak',level:15},supports:[{name:'Rage III',level:1}]},
  ],
  passives:{allocatedCount:129,nodeRows:[[Array.from({length:125},(_,i)=>1000+i),'Small Node','Normal',[]],
    [[5001],'Fixture Power','Notable',[]],[[5002],'Fixture Flow','Notable',[]],[[5003],'Fixture Guard','Notable',[]],
    [[5004],'Focused Thrust','Notable',[]]]},
});
const gearSwap={kind:'gear_swap',slot:'Amulet',itemName:"Hinekora's Sight"};
const shieldSwap={kind:'gear_swap',slot:'Weapon 2',itemName:'Fixture Improved Shield'};
const gemUpgrade={kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18};

function measurement(changes, override={}) {
  const skill=(name,socketGroupIndex,value)=>({name,socketGroupIndex,enabled:true,metric:'dps',value});
  const before=[skill('Elemental Weakness',1,0),skill('Projected Mirage',2,100),skill('Ritual Sacrifice',3,20),skill('Cull the Weak',11,300)];
  return {ok:true,characterName:fixtureName,source:'pob2',measurementType:changes.length>1?'combined':'whole_item',changes,
    before:{...profileStats,combinedDps:300},after:{...profileStats,combinedDps:330,life:2600},
    skills:{before,after:before.map(row=>row.name==='Cull the Weak'?{...row,value:330}:row)},
    anointments:{before:[],after:[]},...override};
}

test('saved-build aliases use token boundaries, preserve order, and reject collisions and paths',()=>{
  assert.equal(normalizeSavedBuildKey(' Fixture_Lightning-Spear! '),'fixture lightning spear');
  assert.equal(normalizeSavedBuildKey('../Fixture_Lightning_Spear'),'');
  assert.equal(normalizeSavedBuildKey('C:\\Fixture_Lightning_Spear'),'');
  assert.equal(normalizeSavedBuildKey('file:Fixture_Lightning_Spear'),'');
  assert.deepEqual(findMentionedSavedBuilds('Compare fixture lightning spear, then the second build.',
    [fixtureSaved,'Second Build','Lightning Spear']),[fixtureSaved,'Second Build']);
  assert.deepEqual(findMentionedSavedBuilds('Compare fixture lightning spear with longbows.',
    [fixtureSaved,'Fixture-Lightning-Spear','Lightning Spear','Longbow']),[]);
  assert.deepEqual(findMentionedSavedBuilds('Not this path: ../Fixture_Lightning_Spear or file:///Fixture_Lightning_Spear.',[fixtureSaved]),[]);
  assert.deepEqual(findMentionedSavedBuilds("Could you compare the 'Fixture / Lightning Spear' build?",['Fixture / Lightning Spear']),['Fixture / Lightning Spear']);
});

test('whole-build diff shows the 212% vs 108% roll, stable sets, and three unchanged anoints',()=>{
  const active=buildFixture(), saved=buildFixture();
  saved.characterName=fixtureSaved;
  saved.equipped['Weapon 1'].explicitMods=['212% increased Physical Damage'];
  saved.skills.reverse();
  saved.passives.nodeRows.at(-1)[0]=[7000];
  saved.passives.nodeRows.at(-1)[1]='Fixture Veteran';
  const result=diffBuildsForCoach(active,saved,fixtureSaved);
  assert.match(result.text,/212% increased Physical Damage . 108% increased Physical Damage/);
  assert.match(result.text,/Unchanged from Fixture_Lightning_Spear/);
  assert.match(result.text,/Lavianga's Spirits \(active\)/);
  assert.match(result.text,/Fixture Life Flask \(active state unknown\)/);
  assert.equal(result.skills.changed.length,0);
  assert.equal(result.skills.unchanged.length,4);
  assert.equal(result.passives.sharedCount,128);
  assert.equal(result.passives.addedCount,1);
  assert.deepEqual(result.passives.anoints.shared,['Fixture Flow','Fixture Guard','Fixture Power']);
  active.equipped['Flask 1'].active=false;
  assert.match(diffBuildsForCoach(active,saved,fixtureSaved).flasks.changed[0],/active . inactive/);
});

test('an incomplete snapshot does not invent unequipped gear, missing gem groups or removed passives',()=>{
  const active=buildFixture();
  const saved={equipmentComplete:false,gear:{},skills:{skills:[],headlessSkillsTruncated:true},passives:{allocatedCount:130,nodeIds:[1000]}};
  const result=diffBuildsForCoach(active,saved,'Another Fixture');
  assert.equal(result.gear.changed.length,0);
  assert.equal(result.skills.changed.length,0);
  assert.ok(result.gear.unknown.includes('Amulet'));
  assert.ok(result.skills.unknown.includes('Elemental Weakness'));
  assert.equal(result.passives.removedCount,null);
  assert.match(result.text,/missing rows are not treated as removed/);
});

test('the cross-step curse calculation catches the 75 to 65 Intelligence loss and refuses an unmeasured anoint swap',()=>{
  const build=buildFixture();
  const changes=[gemUpgrade,{kind:'gear_swap',slot:'Ring 1',remove:true},gearSwap];
  const got=verifyCoachRecommendations({build,changes,answer:"Raise Elemental Weakness to level 18. Replace Strugglescream with Hinekora's Sight."});
  assert.equal(got.blockRecommendations,true);
  assert.equal(got.postChangeAttributes.int,65);
  assert.equal(got.attributesMeasured,false);
  assert.ok(got.warnings.some(w=>w.code==='gem_attribute_shortfall'&&w.required===70&&w.available===65));
  for (const label of ['Fixture Power','Fixture Flow','Fixture Guard']) assert.ok(formatVerificationWarnings(got).includes(label));
  assert.match(formatVerificationWarnings(got),/65 remains after known equipped bonuses are removed/);

  const higherRequirement=buildFixture();
  higherRequirement.skills[0]={activeSkill:{...curse,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:90}]}};
  const higherResult=verifyCoachRecommendations({build:higherRequirement,changes:[gemUpgrade]});
  assert.ok(higherResult.warnings.some(w=>w.code==='gem_attribute_shortfall'&&w.required===90&&w.available===75));
});

test('a known affordable upgrade passes, but unknown or mismatched gem evidence does not invent a requirement',()=>{
  const build=buildFixture();
  assert.equal(verifyCoachRecommendations({build,changes:[gemUpgrade]}).ok,true);
  assert.equal(verifyCoachRecommendations({build,answer:'Level Elemental Weakness to 18.'}).checkedCount,1);
  const unrated={...build,skills:[]};
  const lookup=characterName=>({ok:true,tool:'get_skills_and_spirit',data:{characterName,skills:build.skills}});
  assert.equal(verifyCoachRecommendations({build:unrated,changes:[gemUpgrade],lookups:[lookup(fixtureName)]}).ok,true);
  assert.equal(verifyCoachRecommendations({build:unrated,changes:[gemUpgrade],lookups:[lookup('Different Character')]}).warnings[0].code,'gem_requirements_unknown');
  const higher={...build,stats:{...build.stats,dex:49},skills:[{activeSkill:{name:'Fixture Other Curse',requirementsByLevel:[
    {level:18,reqStr:40,reqDex:50,reqInt:30},
  ]}}]};
  const result=verifyCoachRecommendations({build:higher,changes:[{kind:'gem_level',gemName:'Fixture Other Curse',level:18}]});
  assert.equal(result.warnings.find(w=>w.code==='gem_attribute_shortfall').attribute,'dex');
});

test('prose replacement advice cannot declare an item upgrade without a verified comparison',()=>{
  const build=buildFixture();
  const result=verifyCoachRecommendations({build,answer:"Replace Strugglescream with Hinekora's Sight for better damage."});
  assert.equal(result.blockRecommendations,true);
  assert.match(formatVerificationWarnings(result),/not identified in a measured item comparison/);
  assert.equal(verifyCoachRecommendations({build,answer:"Do not replace Strugglescream."}).ok,true);
});

test('a matching whole-shield measurement passes, but wrong-owner, missing-defense and failed-item receipts fail closed',()=>{
  const build=buildFixture();
  const checked={...shieldSwap,fromItemName:'Fixture Guard Shield'};
  const proof=measurement([checked]);
  assert.equal(verifyCoachRecommendations({build,changes:[shieldSwap],whatIfResults:[proof]}).ok,true);
  const cases=[
    {...proof,characterName:'Different Character'},
    {...proof,after:{...proof.after,chaosRes:undefined}},
    {...proof,partiallyApplied:true},
    {...proof,skills:{...proof.skills,before:proof.skills.before.filter(row=>row.name!=='Ritual Sacrifice')}},
    {...proof,changes:[{...checked,itemName:'A Different Shield'}]},
  ];
  for (const bad of cases) assert.equal(verifyCoachRecommendations({build,changes:[shieldSwap],whatIfResults:[bad]}).warnings[0].code,'gear_unverified');
});

test('a measured anoint, skill or defense loss is never an upgrade even when damage rises',()=>{
  const build=buildFixture();
  const base=measurement([{...gearSwap,fromItemName:'Strugglescream'}]);
  const proof={...base,
    anointments:{before:['Fixture Power','Fixture Flow','Fixture Guard'],after:[]},
    skills:{...base.skills,after:base.skills.after.filter(row=>row.name!=='Projected Mirage')},
    after:{...base.after,fireRes:50},
  };
  const result=verifyCoachRecommendations({build,changes:[gearSwap],whatIfResults:[proof]});
  assert.equal(result.warnings[0].code,'net_swap_worse');
  const banner=formatVerificationWarnings(result);
  assert.match(banner,/Fire Resistance/);
  assert.match(banner,/lost anoint Fixture Power/);
  assert.match(banner,/lost Projected Mirage/);
});

test('multiple gear or passive changes need one combined result rather than summed independent simulations',()=>{
  const build=buildFixture();
  const beforeShield={...shieldSwap,fromItemName:'Fixture Guard Shield'};
  const passive={kind:'passive_add',nodeName:'Synthetic Dexterity Node'};
  const onlyShield=measurement([beforeShield]);
  const onlyNode=measurement([passive],{measurementType:'passives'});
  const partial=verifyCoachRecommendations({build,changes:[shieldSwap,passive],whatIfResults:[onlyShield,onlyNode]});
  assert.deepEqual(partial.warnings.map(w=>w.code),['gear_unverified','passives_unverified']);
  const combined=measurement([passive,beforeShield],{after:{...onlyShield.after,dex:185}});
  assert.equal(verifyCoachRecommendations({build,changes:[shieldSwap,passive,gemUpgrade],whatIfResults:[combined]}).ok,true);
});

test('confirmed character habits are tagged, deduplicated, editable, and retired without crossing characters',()=>{
  const memory={characterName:fixtureName,memoryId:'fixture_memory',habitNotes:[]};
  const action={op:'add',entityKind:'skill',entityName:'Cull the Weak',rationale:'I use this before my next attack.',
    tags:{skill:['Cull the Weak','cull the weak'],notable:['Stalk and Leap'],condition:['After a melee hit'],extra:['skipped']}};
  const own={playerConfirmed:true,characterId:'fixture_memory',now:'2026-12-26T01:00:00Z'};
  assert.equal(applyCoachHabitCorrection(memory,action,{...own,characterId:'different'}),memory);
  assert.equal(applyCoachHabitCorrection(memory,action,{...own,playerConfirmed:false}),memory);
  const added=applyCoachHabitCorrection(memory,action,own);
  const edited=applyCoachHabitCorrection(added,{op:'update',id:added.habitNotes[0].id,rationale:'I use it to keep Rage up.'},
    {...own,now:'2026-12-26T02:00:00Z'});
  const block=formatMandatoryMemoryBlock(edited);
  assert.match(block,/THIS CHARACTER ONLY/);
  assert.match(block,/I use it to keep Rage up/);
  assert.match(block,/Stalk and Leap/);
  assert.doesNotMatch(block,/skipped/);
  assert.equal(normalizeCharacterMemory(edited).habitNotes.length,1);
  assert.deepEqual(edited.habitNotes[0].tags.skill,['Cull the Weak']);
  const retired=applyCoachHabitCorrection(edited,{op:'remove',id:edited.habitNotes[0].id},{...own,now:'2026-12-26T03:00:00Z'});
  assert.equal(retired.habitNotes[0].status,'retired');
  assert.doesNotMatch(formatMandatoryMemoryBlock(retired),/keep Rage up/);
});

test('mechanic notes are kept only under explicit local custody and never enter default or connected memory',()=>{
  const rows=[];
  const action={op:'add',topic:'Synthetic Flask observation',observation:'In the test run this worked.'};
  const local={playerConfirmed:true,localOnly:true,now:'2026-12-26T01:00:00Z'};
  assert.equal(applyLocalMechanicCorrection(rows,action,{...local,localOnly:false}),rows);
  const notes=applyLocalMechanicCorrection(rows,action,local);
  assert.equal(notes[0].verifiedScope,'local_player_note');
  const memory={characterName:fixtureName,mechanicNotes:notes};
  assert.ok(!Object.hasOwn(normalizeCharacterMemory(memory),'mechanicNotes'));
  assert.deepEqual(normalizeCharacterMemory(memory,undefined,{includeLocalMechanicNotes:true}).mechanicNotes,notes);
  assert.equal(formatLocalMechanicNotes(notes),'');
  assert.match(formatLocalMechanicNotes(notes,local),/THIS PC ONLY/);
  assert.doesNotMatch(formatMandatoryMemoryBlock(memory),/Synthetic Flask observation/);
});

test('bug report uses fixed fact types: names, raw advice, credentials, links, metadata and arbitrary rows are omitted',()=>{
  const hidden='FIXTURE_PRIVATE_VALUE';
  const full=buildRedactedCoachBugBundle({build:{...buildFixture(),characterName:hidden,rawXml:hidden,url:'https://example.test/'+hidden},
    answer:hidden,settings:{token:hidden},actualExecutionMode:'solo',
    verification:{warnings:[{code:'gem_attribute_shortfall',attribute:'int',targetLevel:18,required:70,available:65,message:hidden},{code:hidden}]},
    lookups:[{tool:'get_equipped_gear',ok:true,data:{raw:hidden}},{tool:hidden,ok:false}],
    changes:[{kind:'gear_swap',itemName:hidden},{kind:hidden}]});
  assert.deepEqual(full,{schemaVersion:1,kind:'build_coach_bug_report',character:{level:82,str:110,dex:175,int:75},
    checks:[{code:'gem_attribute_shortfall',attribute:'int',targetLevel:18,required:70,available:65}],
    lookups:[{tool:'get_equipped_gear',status:'returned'}],changes:[{kind:'gear_swap'}],actualExecutionMode:'solo'});
  assert.doesNotMatch(JSON.stringify(full),/FIXTURE_PRIVATE_VALUE|example\.test|rawXml|token/);
});

test('the goal nudge is deterministic and never overwrites valid saved goals or a lower-level character',()=>{
  const build=buildFixture(), profile={targetContent:'leveling'};
  const stale=detectStaleCharacterGoal(profile,build);
  assert.equal(stale.code,'STALE_CHARACTER_GOAL');
  assert.match(stale.message,/level 82/);
  assert.equal(profile.targetContent,'leveling');
  assert.equal(detectStaleCharacterGoal({targetContent:'campaign'},{level:70}).code,'STALE_CHARACTER_GOAL');
  for (const targetContent of ['mapping','bossing','balanced','']) assert.equal(detectStaleCharacterGoal({targetContent},build),null);
  assert.equal(detectStaleCharacterGoal(profile,{level:69}),null);
  assert.equal(detectStaleCharacterGoal(profile,{}),null);
});

// ---------------------------------------------------------------------------------------------------------------
// RC1 audit findings
// ---------------------------------------------------------------------------------------------------------------
const fs=require('node:fs');
const path=require('node:path');
const {operationFromExplicitText,operationFromHabitPatch}=require('../hub/coach-habit-command');
const {UNCOUNTED_PASSIVE_NODES,formatSimulationResultsForCoach}=require('../hub/pob-parser');
const {matchPatchDiffs}=require('../hub/coach-core/state-unused-engine');
const {requestsCoachWebSearch,refusesCoachWebSearch}=require('../hub/ai');
const codes=result=>result.warnings.map(row=>row.code);

test('RC2-01 any refusal to go online outranks trigger words elsewhere in the question',()=>{
  for (const question of ['Do not verify this online','Please check my build without searching the web','Never look this up online.',
    'Offline only: verify the latest patch notes','No web please, check the current patch notes.','I don’t want online results. Verify the patch notes.',
    'Check the patch notes online? No, don\'t search.','Use my local build instead of searching the web for patch notes.']) {
    assert.equal(requestsCoachWebSearch(question),false,question);
    assert.equal(refusesCoachWebSearch(question),true,question);
  }
  for (const question of ['Check online for the official patch notes on the current curse rules.','Search the web for this boss.',"I don't know if this is right, search the web."]) {
    assert.equal(requestsCoachWebSearch(question),true,question);
  }
  assert.equal(refusesCoachWebSearch("Don't check my old build.",{webOnly:true}),false,'It says nothing about the web');
});

test('RC2-02 an empty trait equals a missing one, so identical gear cannot hide the weapon downgrade',()=>{
  const slots=['Amulet','Belt','Helmet','Ring 1','Ring 2'];
  const gear=(sockets,roll)=>({...Object.fromEntries(slots.map(slot=>[slot,{name:'Fixture '+slot,rarity:'RARE',sockets,mods:['+20 to maximum Life']}])),
    'Weapon 1':{name:'Fixture Spear',sockets,mods:[roll+'% increased Physical Damage']}});
  for (const empty of ['','  ',null]) {
    const result=diffBuildsForCoach({equipped:gear(empty,108)},{equipped:gear(undefined,212)},fixtureSaved);
    assert.equal(result.gear.changed.length,1);
    assert.deepEqual(result.gear.unchanged.map(row=>row.split(':')[0]),slots);
    assert.match(result.text,/Physical Damage roll: 212% increased Physical Damage → 108% increased Physical Damage/);
  }
  // Six real changes: the weapon is still among the five that are written out.
  const other=Object.fromEntries(slots.map(slot=>[slot,{name:'Other '+slot}]));
  assert.match(diffBuildsForCoach({equipped:gear('',108)},{equipped:{...other,'Weapon 1':gear('',212)['Weapon 1']}},fixtureSaved).text,/212% increased Physical Damage/);
});

test('RC2-03 a save without a flask list does not claim that its flask slots were empty',()=>{
  const flask={slot:'Flask 2',name:"Lavianga's Spirits",type:'mana'};
  const unknown=diffBuildsForCoach({equipped:{},flasks:[flask]},{equipped:{}},fixtureSaved);
  assert.deepEqual([unknown.flasks.changed,unknown.flasks.unknown],[[],['Flask 2']]);
  const added=diffBuildsForCoach({equipped:{},flasks:[flask]},{equipped:{},flasks:[]},fixtureSaved);
  assert.match(added.flasks.changed[0],/Flask 2: empty → Lavianga's Spirits/);
});

test('RC2-04 gear and gem advice in one sentence is checked as one plan',()=>{
  const build=buildFixture();
  for (const answer of ['Drop Ring 1 and raise Elemental Weakness to level 18','Raise Elemental Weakness to level 18 and drop Ring 1.',
    'Drop Ring 1, then raise Elemental Weakness to 18 for better damage.']) {
    const result=verifyCoachRecommendations({build,answer});
    assert.equal(result.checkedCount,2,answer);
    assert.deepEqual(codes(result),['gear_unverified','gem_attribute_shortfall','gem_plan_unverified'],answer);
    const shortfall=result.warnings.find(row=>row.code==='gem_attribute_shortfall');
    assert.deepEqual([shortfall.available,shortfall.required],[65,70]);
  }
  assert.deepEqual(codes(verifyCoachRecommendations({build,answer:'Replace Ring 1 with a better one and raise Elemental Weakness to level 18'})),
    ['unstructured_advice','gem_attribute_shortfall','gem_plan_unverified']);
  assert.equal(verifyCoachRecommendations({build,answer:"Don't drop Ring 1 and raise Elemental Weakness to level 18"}).ok,true);
  assert.equal(verifyCoachRecommendations({build,answer:"Don't drop Ring 1, but raise Elemental Weakness to level 18"}).checkedCount,1);
});

test('RC2-12 everyday wording for gem levels and passives is recognised, ordinary sentences are not',()=>{
  const build=buildFixture();
  build.skills[0]={socketGroupIndex:1,activeSkill:{...curse,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:90}]}};
  for (const wording of ['Upgrade Elemental Weakness to Lv 18','Upgrade Elemental Weakness to Lv. 18.','Level up Elemental Weakness to lvl 18','Bump Elemental Weakness to level 18',
    'Raise Elemental Weakness to 18']) {
    const [warning,...more]=verifyCoachRecommendations({build,answer:wording}).warnings;
    assert.deepEqual([warning?.code,warning?.available,warning?.required,more.length],['gem_attribute_shortfall',75,90,0],wording);
  }
  for (const wording of ['Allocate Chaos Inoculation','Take the Chaos Inoculation keystone','Take Chaos Inoculation.','Spec into Crystal Elixir','Path to Crystal Elixir',
    'Unallocate Focused Thrust','Respec Focused Thrust']) assert.deepEqual(codes(verifyCoachRecommendations({build,answer:wording})),['unstructured_advice'],wording);
  assert.deepEqual(codes(verifyCoachRecommendations({build,answer:'Allocate Chaos Inoculation.',changes:[{kind:'passive_add',nodeName:'Chaos Inoculation'}]})),['passives_unverified','unstructured_advice']);
  for (const wording of ['Raise Fire Resistance to 75%.','Take a look at your passive tree.','Allocate more Spirit to auras.','You take 20% less damage.','Use Path of Building to check it.',
    'Do not allocate Chaos Inoculation.']) assert.equal(verifyCoachRecommendations({build,answer:wording}).ok,true,wording);
});

test('RC2-08 class starts are left out of the IDs as they are left out of the count, and incomplete trees still fail closed',()=>{
  assert.ok(UNCOUNTED_PASSIVE_NODES.has(54447));
  const tree=(...ids)=>({passiveNodeCount:2,passiveNodes:ids});
  const swap=diffBuildsForCoach(tree('54447','1001','1003'),tree('54447','1001','1002'),fixtureSaved);
  assert.deepEqual([swap.passives.complete,swap.passives.sharedCount,swap.passives.addedCount,swap.passives.removedCount],[true,1,1,1]);
  assert.match(swap.text,/2 → 2; 1 shared \(1 added, 1 removed\)/);
  const partial=diffBuildsForCoach(tree('54447','1001'),tree('54447','1001','1002'),fixtureSaved);
  assert.deepEqual([partial.passives.complete,partial.passives.addedCount,partial.passives.removedCount],[false,null,null]);
});

test('RC2-13 a changed quality of the main gem is written out',()=>{
  const spark=quality=>({skills:[{socketGroupIndex:1,activeSkill:{name:'Spark',level:16,quality}}]});
  assert.match(diffBuildsForCoach(spark(20),spark(0),fixtureSaved).text,/Spark lv 16, 0% quality → Spark lv 16, 20% quality/);
  assert.equal(diffBuildsForCoach(spark(undefined),spark(undefined),fixtureSaved).skills.unchanged[0],'Spark lv 16');
});

test('RC2-09 every combat switch in the synergy scanner exists in the shipped registries',()=>{
  const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
  const runtime=JSON.parse(read('overlay/pob-headless/coach_pack_runtime.json'));
  const registry=new Set(JSON.parse(read('kb/packs/poe2-1.0/pob2_switches.json')).switches.map(row=>row.var));
  const lua=read('overlay/pob-headless/coach_synergy.lua');
  const used=new Set([...lua.matchAll(/\badd\("(\w+)"/g),...lua.matchAll(/\b((?:condition|multiplier)[A-Z]\w+)/g)].map(match=>match[1]));
  assert.ok(used.has('conditionHitMeleeRecently')&&used.has('multiplierRage'));
  for (const name of used) assert.ok(registry.has(name)&&runtime.switches[name]&&runtime.stateGraph[name],name);
  assert.deepEqual([runtime.switches.conditionHitMeleeRecently[0],runtime.switches.multiplierRage[0]],['bool','number']);
});

test('RC2-10 the shared matcher returns every patch match',()=>{
  const entries=Array.from({length:8},(_,i)=>({name:'Fixture passive '+i,changeType:'numbers'}));
  assert.equal(matchPatchDiffs({patchDiffs:{entries}},entries.map(row=>row.name)).length,8);
});

test('RC2-11 a note from the correction form may contain "because"; text commands stay as they were',()=>{
  const rationale='I avoid bosses because my gear is weak.';
  const playerNote={entityKind:'playstyle',entityName:rationale,rationale};
  assert.deepEqual(operationFromHabitPatch({playerNote}),{op:'add',...playerNote});
  for (const bad of [null,[],{...playerNote,entityKind:'item'},{...playerNote,rationale:'<b>x</b>'},{...playerNote,entityName:' '},{...playerNote,rationale:'x'.repeat(321)}]) {
    assert.equal(operationFromHabitPatch({playerNote:bad}),null);
  }
  const playerText='Remember: I keep skill Spark because it is fun';
  assert.deepEqual(operationFromHabitPatch({playerText}),operationFromExplicitText(playerText));
  assert.equal(operationFromHabitPatch({playerText:'Retire my kept skill: Spark'}).op,'retire');
});

test('RC2-06 lookups list everything the character has, within a size limit that is never silent',()=>{
  const query=(queryType,rows)=>formatSimulationResultsForCoach([{ok:true,kind:'query',queryType,query:'',...rows}]);
  const node=(i,more)=>({id:String(i),name:'Small '+(i%9),type:'Normal',allocated:true,stats:['10% increased Fire Damage'],...more});
  const nodes=[...Array.from({length:128},(_,i)=>node(i)),node(200,{name:'Crystal Elixir',type:'Notable'})];
  const text=query('nodes',{results:nodes,matchCount:129});
  assert.match(text,/129 allocated: Crystal Elixir \(Notable, ALLOCATED\)/);
  assert.match(text,/15x Small 0/);
  assert.doesNotMatch(text,/15 of 129/);
  const search=query('nodes',{results:nodes.map(row=>({...row,allocated:false,pathDist:2})),matchCount:129});
  assert.match(search,/15 of 129 matches/,'Passives the character could take are still a search page');
  const skills=count=>query('skills',{skills:Array.from({length:count},(_,i)=>({socketGroupIndex:i+1,activeSkill:'Skill '+(i+1),level:1,supports:['Support '.repeat(20)]}))});
  assert.match(skills(20),/#20 Skill 20/);
  assert.match(skills(100),/\(\+\d+ more skill groups not listed\)/);
  const long=query('nodes',{results:Array.from({length:900},(_,i)=>node(i,{name:'Long fixture notable name '+i,type:'Notable'})),matchCount:900});
  assert.ok(long.length<10_000);
  assert.match(long,/900 allocated: .*\(\+\d+ more allocated passive entries not listed\)/);
});

// ---------------------------------------------------------------------------------------------------------------
// RC2 audit findings
// ---------------------------------------------------------------------------------------------------------------
test('RC3-01 two items measured together are one plan, two separate measurements are not',()=>{
  const build=buildFixture(), ring={kind:'gear_swap',slot:'Ring 1',itemName:'Better Band'};
  const full=[{...shieldSwap,fromName:'Fixture Guard Shield'},{...ring,fromName:'Fixture Attribute Ring'}];
  const verify=proofs=>codes(verifyCoachRecommendations({build,changes:[shieldSwap,ring],whatIfResults:proofs}));
  assert.deepEqual(verify([measurement(full,{measurementType:'whole_item'})]),[]);
  assert.deepEqual(verify(full.map(change=>measurement([change]))),['gear_unverified','gear_unverified']);
  assert.deepEqual(verify([measurement(full,{measurementType:'passives'})]),['gear_unverified','gear_unverified']);
});

test('RC3-02 a stats lookup of this character outranks the import, one of another character does not',()=>{
  const build=buildFixture();
  build.stats.int=100;
  build.skills[0]={socketGroupIndex:1,activeSkill:{...curse,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:90}]}};
  const verify=characterName=>verifyCoachRecommendations({build,changes:[gemUpgrade],lookups:[{tool:'get_character_stats',ok:true,data:{characterName,stats:{int:65}}}]}).warnings;
  const [warning]=verify(fixtureName);
  assert.deepEqual([warning.code,warning.available,warning.required],['gem_attribute_shortfall',65,90]);
  assert.deepEqual(verify('Different Character'),[]);
});

test('RC3-03 only a request to look something up starts a web search',()=>{
  for (const question of ['Can I use this build online?','I use the web version of Path of Building. Why did my damage fall?','Can I play online with this?',
    'Check if I can play this build online.','Verify that my online build is fine.','Why did my damage fall after the latest patch?','What changed in the latest patch?','Check patch notes','Should I trade online for a ring?']) {
    assert.equal(requestsCoachWebSearch(question),false,question);
    assert.equal(refusesCoachWebSearch(question,{webOnly:true}),false,question);
  }
  for (const question of ['Search the web for this boss.','Look up online how curses work','Check online for patch notes','Verify this online.',
    'I play online a lot. Search the web for this boss.','I use the web version of PoB. Look it up online please.','Do a web search for this unique.']) {
    assert.equal(requestsCoachWebSearch(question),true,question);
  }
  for (const question of ['Do not look anything up. Just use my build.',"Don't search",'No web','Offline only','No. Just use my build.','Don’t look it up.','No need to look anything up',
    'Please don’t check the patch notes.','Do not verify anything externally.','Stay off the internet.','I would rather you not search.']) {
    assert.equal(requestsCoachWebSearch(question),false,question);
    assert.equal(refusesCoachWebSearch(question,{webOnly:true}),true,question);
  }
});

test('RC3-05 jewels, charms and the number of identical runes are compared',()=>{
  const build=(strength,charm,runes)=>({equipped:{Helmet:{name:'Fixture Helmet',runes}},jewels:[{slot:'Tree Jewel 12345',name:'Fixture Jewel',mods:['+'+strength+' to Strength','Allocates Fixture Power']}],charms:[{slot:'Charm 1',name:charm}]});
  const now=build(5,'Dousing Charm',['Iron Rune']), old=build(20,'Thawing Charm',['Iron Rune','Iron Rune']);
  const {gear,text,passives}=diffBuildsForCoach(now,old,fixtureSaved);
  assert.equal(gear.changed.length,3);
  assert.match(text,/Charm 1: Thawing Charm → Dousing Charm/);
  assert.match(text,/Tree Jewel 12345: Fixture Jewel → Fixture Jewel \(now \+5 to Strength; previously \+20 to Strength\)/);
  assert.match(text,/Helmet: .*runes: Iron Rune, Iron Rune → Iron Rune/);
  assert.deepEqual(passives.anoints.shared,[],'What a jewel allocates is no anoint');
  assert.equal(diffBuildsForCoach(now,now,fixtureSaved).gear.changed.length,0);
  // More changed gear than is written out in one line does not hide them.
  const many=side=>({...side,equipped:Object.fromEntries(['Weapon 1','Helmet','Gloves','Boots','Belt','Ring 1','Ring 2'].map(slot=>[slot,{name:slot+(side===now?' new':' old')}]))});
  assert.match(diffBuildsForCoach(many(now),many(old),fixtureSaved).text,/Charms: Charm 1[\s\S]*Jewels: Tree Jewel 12345/);
  // An older save without these lists says nothing about them.
  const {gear:unknown}=diffBuildsForCoach(now,{equipped:old.equipped},fixtureSaved);
  assert.deepEqual(unknown.unknown,['Charm 1','Tree Jewel 12345']);
});

test('RC3-07 proven problems are written out before unmeasured ones, and what is left out is counted',()=>{
  const open=Array.from({length:12},(_,i)=>({code:'gear_unverified',message:'Slot '+i+' is not proven.'}));
  const text=formatVerificationWarnings({warnings:[...open,{code:'gem_requirements_unknown',message:'Requirement unknown.'},{code:'net_swap_worse',message:'Gives up Life.'},{code:'gem_attribute_shortfall',message:'Needs 90; 65 available.'}]});
  const lines=text.split('\n').slice(1);
  assert.deepEqual(lines.slice(0,3),['- Needs 90; 65 available.','- Gives up Life.','- Requirement unknown.']);
  assert.deepEqual([lines.length,lines.at(-1)],[9,'- (+7 more checks)']);
  const shortfalls=Array.from({length:10},(_,i)=>({code:'gem_attribute_shortfall',attribute:'int',message:'Gem '+i}));
  assert.equal(formatVerificationWarnings({warnings:[...open,...shortfalls]}).match(/Gem \d/g).length,10,'No proven problem is only counted');
  assert.doesNotMatch(formatVerificationWarnings({warnings:open.slice(0,8)}),/more checks/);
  const report=buildRedactedCoachBugBundle({verification:{warnings:[...open,...open,shortfalls[0]]}});
  assert.equal(report.checks[0].code,'gem_attribute_shortfall');
});

test('RC4-07 even a bulky changed and unchanged build puts all important changes before the unchanged lists',()=>{
  const current=buildFixture(), old=buildFixture();
  const noisy='Fictional support description '+ 'Long '.repeat(18);
  const groups=level=>Array.from({length:8},(_,i)=>({socketGroupIndex:i+1,
    activeSkill:{name:i===7?'Spark':'Fixture skill '+i,level},
    supports:Array.from({length:5},(_,j)=>({name:noisy+i+'-'+j,level:1,isSupport:true}))}));
  current.skills=groups(20);
  old.skills=groups(16);
  for(const [slot,item] of Object.entries(current.equipped)) {
    item.explicitMods=['Current roll '+slot+' '+ 'Fixture '.repeat(15)];
    old.equipped[slot].explicitMods=['Old roll '+slot+' '+ 'Fixture '.repeat(15)];
  }
  current.jewels=[{slot:'Tree Jewel 12345',name:'Fixture Jewel',mods:['20% increased Fire Damage']}];
  old.jewels=[{slot:'Tree Jewel 12345',name:'Fixture Jewel',mods:['10% increased Fire Damage']}];
  current.passives={allocatedCount:2,nodeIds:[1001,1002]};
  old.passives={allocatedCount:2,nodeIds:[1001,1003]};
  const {text}=diffBuildsForCoach(current,old,fixtureSaved);
  assert.ok(text.length<=4200);
  assert.match(text,/Gear:[\s\S]*Jewels:[\s\S]*Flasks:[\s\S]*Skills:[\s\S]*Spark lv 16 → Spark lv 20[\s\S]*Allocated passives: 2 → 2; 1 shared \(1 added, 1 removed\)/);
  assert.ok(text.indexOf('Unchanged from')<0 || text.indexOf('Allocated passives:')<text.indexOf('Unchanged from'));
});

test('RC4-13 two untagged playstyle notes with the same first 70 characters keep distinct saved identities',()=>{
  const starting='I keep this deliberate pattern while moving between crowded packs with allies nearby. ';
  const make=tail=>operationFromHabitPatch({playerNote:{entityKind:'playstyle',untagged:true,rationale:starting+tail}});
  const a=make('Then use Frost Wall.'),b=make('Then use Flame Wall.');
  assert.equal(a.rationale.slice(0,70),b.rationale.slice(0,70));
  assert.notEqual(a.entityName,b.entityName);
  assert.equal(make('Then use Frost Wall.').entityName,a.entityName);
  const context={playerConfirmed:true,characterId:fixtureName,now:'2026-12-26T01:02:03Z'};
  const one=applyCoachHabitCorrection({characterName:fixtureName},a,context);
  const two=applyCoachHabitCorrection(one,b,context);
  const {habitNotes}=normalizeCharacterMemory(two);
  assert.deepEqual(new Set(habitNotes.map(row=>row.rationale)),new Set([a.rationale,b.rationale]));
  assert.equal(new Set(habitNotes.map(row=>row.id)).size,2);
});

test('RC4-14 a new preference is written before older long notes and stays in the bounded prompt',()=>{
  const notes=Array.from({length:5},(_,i)=>({scope:'character_only',entityKind:'skill',entityName:'Old note '+i,
    rationale:'I like this old note. '.repeat(14).slice(0,299),createdAt:'2026-01-01T00:00:00Z'}));
  notes.push({scope:'character_only',entityKind:'skill',entityName:'Frost Wall',rationale:'I keep this for a safe exit.',
    createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-26T00:00:00Z'});
  const prompt=formatMandatoryMemoryBlock({habitNotes:notes},{maxChars:2400});
  assert.match(prompt,/PLAYER HABITS[^\n]*\n- Frost Wall: I keep this for a safe exit/);
  assert.ok(prompt.includes('Old note'));
  assert.ok(prompt.length<=2400);
});

test('RC4-15 Take a named gem to a target level is checked with its exact requirements',()=>{
  const build=buildFixture();
  build.stats.int=65;
  for(const phrase of ['Take Elemental Weakness to 18.','Take Elemental Weakness to Lv 18.']) {
    const result=verifyCoachRecommendations({build,answer:phrase});
    assert.deepEqual(result.warnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',65,70]]);
  }
});

test('RC4-16 switching weapon sets is not a gear replacement but real gear advice is still checked',()=>{
  const build=buildFixture();
  for(const answer of ['Swap to weapon set 2.','Switch to weapon set 3.','Use the weapon set swap.']) {
    assert.deepEqual(verifyCoachRecommendations({build,answer}).warnings,[],answer);
  }
  assert.ok(verifyCoachRecommendations({build,answer:'Swap to weapon set 2 and replace your amulet.'}).blockRecommendations);
});

test('RC5-05 push, get, and both gem level arrows use the exact gem requirement without treating a DPS arrow as a gem',()=>{
  const build=buildFixture();
  build.stats.int=65;
  for(const phrase of [
    'Push Elemental Weakness to 18.', 'Get Elemental Weakness to 18.',
    'Elemental Weakness 9 → 18.', 'Elemental Weakness 9 -> 18.', 'Elemental Weakness lv 9 -> 18.',
  ]) {
    const result=verifyCoachRecommendations({build,answer:phrase});
    assert.deepEqual(result.warnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',65,70]],phrase);
  }
  assert.deepEqual(verifyCoachRecommendations({build,answer:'Elemental Weakness DPS 9 → 18.'}).warnings,[]);
  assert.deepEqual(verifyCoachRecommendations({build,answer:'Do not push Elemental Weakness to 18.'}).warnings,[]);
});

test('RC5-06 short untagged notes differing only in punctuation survive side by side and exact repeats stay idempotent',()=>{
  const context={playerConfirmed:true,characterId:fixtureName,now:'2026-12-27T22:00:00Z'};
  const textA='I spend 1.5 div per upgrade.';
  const textB='I spend 1-5 div per upgrade.';
  const cmd=rationale=>operationFromHabitPatch({playerNote:{entityKind:'playstyle',untagged:true,rationale}});
  assert.notEqual(cmd(textA).entityName,cmd(textB).entityName);
  const initial={characterName:fixtureName};
  const first=applyCoachHabitCorrection(initial,cmd(textA),context);
  const both=applyCoachHabitCorrection(first,cmd(textB),context);
  const repeat=applyCoachHabitCorrection(both,cmd(textA),context);
  const read=memory=>normalizeCharacterMemory(memory).habitNotes;
  assert.deepEqual(new Set(read(repeat).map(row=>row.rationale)),new Set([textA,textB]));
  assert.equal(read(repeat).length,2);
  assert.equal(new Set(read(repeat).map(row=>row.id)).size,2);
  assert.equal(read(first)[0].id,read(repeat).find(row=>row.rationale===textA).id);
  const linked=rationale=>operationFromHabitPatch({playerNote:{entityKind:'skill',entityName:'Spark',rationale}});
  const tagged=[textA,textB].reduce((memory,rationale)=>applyCoachHabitCorrection(memory,linked(rationale),context),initial);
  assert.deepEqual(read(tagged).map(row=>[row.entityName,row.rationale]),[['Spark',textB]]);
});

test('RC5-08 identical old untyped and newly typed flasks compare as unchanged, without guessing activity',()=>{
  const current=buildFixture(),previous=buildFixture();
  const flask={name:"Lavianga's Spirits",baseType:'Ultimate Mana Flask'};
  current.equipped={'Flask 2':{...flask,flaskType:'mana',type:'mana'}};
  previous.equipped={'Flask 2':flask};
  const result=diffBuildsForCoach(current,previous,fixtureSaved);
  assert.deepEqual(result.flasks.changed,[]);
  assert.equal(result.flasks.unchanged.length,1);
  assert.match(result.flasks.unchanged[0],/Lavianga's Spirits \(active state unknown\)/);
  assert.match(result.text,/Unchanged from[\s\S]*Lavianga's Spirits/);
});

test('RC6-02 compact recognized slots normalize without accepting arbitrary labels',()=>{
  const {normalizeSlot}=require('../hub/coach-action-verifier');
  for (const [compact,shown] of Object.entries({Ring1:'ring 1',Ring2:'ring 2',Ring3:'ring 3',Weapon1:'weapon 1',
    Weapon2:'weapon 2',Flask1:'flask 1',Charm1:'charm 1'})) assert.equal(normalizeSlot(compact),shown);
  assert.equal(normalizeSlot('Ring2ish'),'');
});

test('RC6-05 both punctuated arrow spellings use the exact gem requirement',()=>{
  const build=buildFixture();
  build.stats.int=65;
  for (const answer of ['Elemental Weakness: 9 → 18','Upgrade Elemental Weakness (9 → 18).',
    'Elemental Weakness (Lv. 9 -> Lv. 18)','Elemental Weakness:9→18']) {
    const result=verifyCoachRecommendations({build,answer});
    assert.deepEqual(codes(result),['gem_attribute_shortfall'],answer);
    assert.deepEqual([result.warnings[0].available,result.warnings[0].required],[65,70]);
  }
});

test('RC7-05 a masked filename is a boundary, not a way to join the tokens of a saved name',()=>{
  for (const extension of ['XML','json','build','txt','pob']) {
    assert.deepEqual(findMentionedSavedBuilds('Could I import "'+fixtureSaved+'.'+extension+'"?',[fixtureSaved]),[]);
  }
  assert.deepEqual(findMentionedSavedBuilds('Compare fixture other.pob lightning spear.',[fixtureSaved]),[]);
  assert.deepEqual(findMentionedSavedBuilds('Compare with fixture lightning spear, not an unrelated.xml.',[fixtureSaved]),[fixtureSaved]);
});

test('RC7-06 both arrow shorthands check level rather than quality',()=>{
  const build=buildFixture(); build.stats.int=65;
  for (const answer of ['Upgrade Elemental Weakness → 18.','Upgrade Elemental Weakness -> 18.',
    'Upgrade Elemental Weakness: 9/20 → 18/20.','Elemental Weakness (lv 9/20 -> lv 18/20).']) {
    const warnings=verifyCoachRecommendations({build,answer}).warnings;
    assert.deepEqual(warnings.map(row=>[row.code,row.targetLevel,row.available,row.required]),[['gem_attribute_shortfall',18,65,70]],answer);
  }
});

test('RC8-09 gear classes, limb aliases, compound mods and socket bonuses are considered in complete plans',()=>{
  const theBuild=buildFixture();
  theBuild.stats.int=142;
  theBuild.skills[0].activeSkill={...curse,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:137}]};
  theBuild.equipped['Ring 1']={name:"Berek's Grip",explicitMods:['+10 to Dexterity and Intelligence']};
  theBuild.equipped.Boots={name:'Socketed Boots',runes:[{description:'+12 to Intelligence'}],runeMods:['+12 to Intelligence (rune)']};
  for (const [slot,int] of [['Ring 1',132],['Boots',130]]) {
    const result=verifyCoachRecommendations({build:theBuild,changes:[gemUpgrade,{kind:'gear_swap',slot,remove:true}]});
    assert.equal(result.warnings.find(w=>w.code==='gem_attribute_shortfall').available,int,slot);
  }
  for (const noun of ['spear','crossbow','quarterstaff','wand','staff','bow','mace','axe','sword','dagger','claw','flail','sceptre','scepter',
    'focus','quiver','buckler','arm','limb','talisman','boots','gloves','helm','chest','body armor','body armour','jewel','flask','charm'])
    assert.ok(verifyCoachRecommendations({build:theBuild,answer:'Replace your '+noun+' with an unmeasured alternative.'}).blockRecommendations,noun);
  theBuild.stats.int=75;
  const answer="Don't replace your ring, raise Elemental Weakness to level 18 instead.";
  assert.deepEqual(codes(verifyCoachRecommendations({build:theBuild,answer})),['gem_attribute_shortfall']);
  const now={equipped:{'Transcendent Limb 1':{name:'Caster Arm'}}}, old={equipped:{'Arm 1':{name:'Combat Arm'}}};
  assert.match(diffBuildsForCoach(now,old,fixtureSaved).text,/Arm 1: Combat Arm → Caster Arm/);
  assert.deepEqual(codes(verifyCoachRecommendations({build:old,changes:[{kind:'gear_swap',slot:'Limb 1',itemName:'Caster Arm'}]})),['gear_unverified']);
});

test('RC8 parity R5-09 late advice in a 192-KiB answer cannot escape inspection',()=>{
  const build=buildFixture();
  build.stats.int=65;
  const advice='Raise Elemental Weakness to level 18.';
  const manySentences='The older build remains useful for comparison. '.repeat(4000)+advice;
  const longParagraph='the earlier setup is unchanged '.repeat(6100)+advice;
  for (const answer of [manySentences,longParagraph]) {
    assert.ok(Buffer.byteLength(answer)>185000 && Buffer.byteLength(answer)<192*1024);
    assert.deepEqual(verifyCoachRecommendations({build,answer}).warnings.map(w=>[w.code,w.available,w.required]),
      [['gem_attribute_shortfall',65,70]]);
  }
  const oversized='x'.repeat(200001);
  assert.deepEqual(codes(verifyCoachRecommendations({build,answer:oversized})),['unstructured_advice']);
});

test('RC9-07 an identical implicit and explicit are two rolls, not two copies of a summary',()=>{
  const line='+10 to Intelligence';
  const item={name:'Azure Beads',corrupted:true,implicitMods:[line],implicits:[line],explicitMods:[line],explicits:[line],
    mods:[line,line]};
  const before=buildFixture(), after=buildFixture();
  before.stats.int=105;
  before.equipped.Amulet=item;
  after.equipped.Amulet={...item,explicitMods:[],explicits:[],mods:[line]};
  before.skills[0].activeSkill={...curse,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:90}]};
  const result=verifyCoachRecommendations({build:before,answer:'Remove your amulet. Raise Elemental Weakness to level 18.'});
  assert.equal(result.postChangeAttributes.int,85);
  assert.equal(result.warnings.find(row=>row.code==='gem_attribute_shortfall').available,85);
  assert.match(diffBuildsForCoach(after,before,fixtureSaved).text,/Azure Beads.*previously \+10 to Intelligence/);
  assert.deepEqual(diffBuildsForCoach({...before,equipped:{...before.equipped,Amulet:{...item,mods:[line]}}},before,fixtureSaved).gear.changed,[]);
});

test('RC9-05 every issued verification code survives the report allowlist without private detail',()=>{
  const {COACH_VERIFICATION_CODES}=require('../hub/coach-action-verifier');
  const checks=COACH_VERIFICATION_CODES.map(code=>({code,message:'Fixture private raw text'}));
  const report=buildRedactedCoachBugBundle({verification:{warnings:checks}});
  assert.deepEqual(report.checks,COACH_VERIFICATION_CODES.map(code=>({code})));
  assert.doesNotMatch(JSON.stringify(report),/Fixture private/);
});

test('R6 parity 03 the same equipment aliases check the same attribute loss',()=>{
  for (const [stored,aliases] of [['Ring 1',['Ring1','Left Ring','Left Hand Ring']],['Helmet',['Helm','Helmet']],
    ['Body Armour',['Body Armor','Body Armour']],['Arm 1',['Arm 1','Transcendent Limb 1']]]) {
    const build=buildFixture();
    build.equipped[stored]={name:'Fixture '+stored,mods:['+10 to Intelligence']};
    build.stats.int=140;
    build.skills[0].activeSkill={...curse,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:137}]};
    for (const slot of aliases) {
      const result=verifyCoachRecommendations({build,changes:[gemUpgrade,{kind:'gear_swap',slot,remove:true}]});
      assert.equal(result.warnings.find(row=>row.code==='gem_attribute_shortfall').available,130,slot);
    }
  }
});

test('R6 parity 04 a removed percentage bonus requires a measured result, not invented base attributes',()=>{
  const build=buildFixture();
  build.stats.int=138;
  build.equipped.Helmet={name:'Black Sun Crest',explicitMods:['15% increased Intelligence']};
  build.skills[0].activeSkill={...curse,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:137}]};
  const unknown=verifyCoachRecommendations({build,changes:[gemUpgrade,{kind:'gear_swap',slot:'Helm',remove:true}]});
  assert.equal(unknown.postChangeAttributes.int,null);
  assert.ok(unknown.warnings.some(w=>w.code==='gem_attributes_unknown'&&/percentage bonus/.test(w.message)));
  const swap={kind:'gear_swap',slot:'Helm',itemName:'Fixture Helmet',fromName:'Black Sun Crest'};
  const proof=measurement([swap],{before:{...build.stats,combinedDps:300},after:{...build.stats,int:120,combinedDps:350}});
  const known=verifyCoachRecommendations({build,changes:[swap,gemUpgrade],whatIfResults:[proof]});
  assert.ok(known.warnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137));
  assert.ok(known.warnings.some(w=>w.code==='net_swap_worse'));
});

test('R6 parity 05 a measured allocation cannot vouch for a different passive or opposite direction',()=>{
  const build=buildFixture();
  const measured={kind:'passive_add',nodeName:'Embracing Frost'};
  const proof=measurement([measured],{measurementType:'passives'});
  const verify=answer=>verifyCoachRecommendations({build,answer,changes:[measured],whatIfResults:[proof]});
  assert.equal(verify('Allocate Embracing Frost.').ok,true);
  for (const answer of ['Allocate Embracing Frost and the Short Temper notable.',
    'Refund the Short Temper passive and allocate Embracing Frost.','Refund Embracing Frost.']) {
    assert.ok(verify(answer).warnings.some(w=>w.code==='passives_unverified'),answer);
  }
});

test('R6 parity 08 compact level notation still checks exact gem requirements',()=>{
  const build=buildFixture();
  build.skills[0].activeSkill={...curse,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:137}]};
  for(const level of ['Lv18','lv18','Lvl18','LV.18','level18']) {
    const result=verifyCoachRecommendations({build,answer:'Upgrade Elemental Weakness to '+level+'.'});
    assert.deepEqual(result.warnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',75,137]],level);
  }
});


test('RC10-06 full shipped and measured passive names win over grammar, but do not validate other nodes',()=>{
  const own=buildFixture();
  for (const nodeName of ['Pin and Run','Stand and Deliver','Eye for Trouble','Hard to Kill','Fixture Flow and Focus']) {
    const change={kind:'passive_add',nodeName};
    const proof=measurement([change],{measurementType:'passives'});
    const verify=answer=>verifyCoachRecommendations({build:own,answer,changes:[change],whatIfResults:[proof]});
    assert.deepEqual(verify('Allocate '+nodeName+'.').warnings,[],nodeName);
    assert.ok(verify('Allocate '+nodeName+' and the Short Temper notable.').warnings.some(w=>w.code==='passives_unverified'),nodeName);
    assert.ok(verify('Refund '+nodeName+'.').warnings.some(w=>w.code==='passives_unverified'),nodeName);
  }
});


test('R7 parity 05 saved comparison recognizes all equipped slot families without accepting arbitrary tokens',()=>{
  const {normalizeCoachSavedSlot}=require('../hub/coach-saved-diff');
  const catalog=['Weapon 1','Weapon 2','Weapon 1 Swap','Weapon 2 Swap','Weapon 1 Set 3','Weapon 2 Set 3',
    'Main Hand','Off Hand','Shield','Focus','Quiver','Helmet','Body Armour','Gloves','Boots','Amulet','Ring 1','Ring 2','Ring 3','Belt',
    'Flask 1','Flask 2','Charm 1','Charm 2','Charm 3','Tree Jewel 12345','Arm 1','Arm 2','Leg 1','Leg 2',"Prospero's Coin 1","Prospero's Coin 2"];
  assert.deepEqual(catalog.map(normalizeCoachSavedSlot),catalog);
  assert.equal(normalizeCoachSavedSlot('Prospero’s Coin 2'),"Prospero's Coin 2");
  assert.equal(normalizeCoachSavedSlot('Transcendent Limb 1'),'Arm 1');
  assert.equal(normalizeCoachSavedSlot('Tree Jewel 000012'),'Tree Jewel 12');
  assert.equal(normalizeCoachSavedSlot('Ring 1 ../private.json'),'');
  assert.equal(normalizeCoachSavedSlot('Coin 3'),'');
});


test('RC11-05 legacy all-set labels do not erase a genuine third-set restriction',()=>{
  const spark={activeSkill:{name:'Spark'},weaponSets:[1,2]};
  const own={weaponSetCount:2,skills:[spark],passiveNodes:['9928']};
  const old={skills:[{...spark,weaponSets:[1,2,3]}],passives:{nodeIds:['9928']}};
  assert.deepEqual(diffBuildsForCoach(own,old,fixtureSaved).skills.changed,[]);
  const restricted={...old,skills:[{...spark,weaponSets:[3]}]};
  assert.equal(diffBuildsForCoach(own,restricted,fixtureSaved).skills.changed.length,1);
  const unlocked={...old,passives:{nodeIds:['9928','50042']}};
  assert.equal(diffBuildsForCoach(own,unlocked,fixtureSaved).skills.changed.length,1);
});

test('Explicit saved targets consume complete names and use the written span for lists',()=>{
  const find=q=>findMentionedSavedBuilds(q,['Frost','Witch']);
  for (const q of [
    'Compare my current build to my saved build "Frost_Witch". Ignore any other saved builds.',
    'Compare my current build with my saved build "Frost Mage"',
    'Compare my saved build Frost_Mage to my current build',
    'Compare my saved build Frost Mage to my current build',
    "Compare my saved build 'Frost Mage' to my current build",
    'Compare “Frost Witch” and ‘Frost Mage’ to my current build.',
    'Compare Frost-Witch to my current build.',
    'Compare my saved build Frost.Witch to my current build.',
  ]) assert.deepEqual(find(q),[],q);
  assert.deepEqual(find('Compare my saved build “Frost” to my current build.'),['Frost']);
  assert.deepEqual(findMentionedSavedBuilds('Compare my saved builds Storm Witch and Ember.',
    ['Storm · Witch','Ember']),['Storm · Witch','Ember']);
  assert.deepEqual(findMentionedSavedBuilds('Compare my saved build Frost_Mage to my current build.',
    ['Frost','Frost_Mage']),['Frost_Mage']);
});

test('Sharing refusals cover saved pronouns and other providers before catalog access',()=>{
  const {refusesAllSavedBuilds}=require('../hub/coach-saved-diff');
  const comparison='Compare my current build with my saved build Storm. ';
  const names=['Storm','Flame'];
  for (const question of [comparison+'Do not send this to the AI or any other provider.',
    "Compare my current build to my saved build Storm. Don't send the saved one.",
    comparison+'Do not share this with any other service.',comparison+'Never send it to another AI or other model.',
    comparison+"Don't send that one.",comparison+'Do not share our saved ones.']) {
    assert.equal(refusesAllSavedBuilds(question),true,question);
    assert.deepEqual(findMentionedSavedBuilds(question,names),[],question);
  }
  assert.deepEqual(findMentionedSavedBuilds(comparison+'Do not include my other saved builds.',names),['Storm']);
});

test('Skill comparisons in a build stay local unless the player names a save',()=>{
  const names=['Comet','Spark','Arc','Storm'];
  for (const question of ['Compare the skills Comet and Arc for my build.',
    'Compare the skills Spark and Arc in my current build']) {
    assert.deepEqual(findMentionedSavedBuilds(question,names),[],question);
    assert.deepEqual(findMentionedSavedBuilds(question,names,{currentBuildNames:['Spark']}),[],question);
  }
  assert.deepEqual(findMentionedSavedBuilds('Compare the skills Spark and Arc to my saved build Storm.',names),['Storm']);
});

test('Save list punctuation and courtesy words preserve whole labels',()=>{
  const names=['Frost','Ember'];
  for (const separator of [':','—','–','-']) {
    assert.deepEqual(findMentionedSavedBuilds('Compare my saved builds'+separator+' Frost Mage and Ember',names),['Ember']);
    assert.deepEqual(findMentionedSavedBuilds('Compare my saved build'+separator+' Frost Mage',names),[]);
    assert.deepEqual(findMentionedSavedBuilds('Compare my saved build'+separator+' Frost. Skip other saved builds.',names),['Frost']);
  }
  for (const suffix of ['please','thanks','thank you','now','first','too','as well','for me'])
    assert.deepEqual(findMentionedSavedBuilds('Compare my saved builds Frost and Ember '+suffix+'.',names),names,suffix);
});

test('Socketed copies count once each across overlapping trigger and socket lists',()=>{
  const trigger={name:'Cast on Critical',isSupport:false};
  const make=(count,mirrors=true)=>{
    const spells=Array.from({length:count},()=>({name:'Comet',isSupport:false}));
    return {skills:[{activeSkill:trigger,gems:[trigger,...spells],
      ...(mirrors?{otherActiveGems:spells,triggeredSkills:spells.map(g=>g.name)}:{})}]};
  };
  for (const [now,previous] of [[1,2],[2,1]]) {
    const diff=diffBuildsForCoach(make(now),make(previous),fixtureSaved).skills;
    assert.equal(diff.unchanged.length,0);
    assert.equal(diff.changed.length,1);
    assert.match(diff.changed[0],/Comet \(x2\)/);
  }
  assert.deepEqual(diffBuildsForCoach(make(2),make(2,false),fixtureSaved).skills.changed,[]);
  for (const field of ['triggeredSkills','otherActiveGems','supports']) {
    const only=n=>({skills:[{activeSkill:trigger,[field]:Array(n).fill('Comet')}]});
    assert.match(diffBuildsForCoach(only(1),only(2),fixtureSaved).skills.changed[0],/Comet \(x2\)/,field);
  }
});

test('Withdrawal and pending input override a direct request to search',()=>{
  const ai=require('../hub/ai');
  for (const tail of ['. I do not consent.',". I don't consent to that.",'. I do not give you permission.',
    '. We withdraw our approval.', ' after I upload my build',' after I paste the item',
    ' once we have imported the build'," when I've attached the file",' until we share the item']) {
    const question='Search the web for Spark'+tail;
    for (const checked of [true,false]) assert.equal(ai.coachWebConsent(question,checked),false,question);
  }
});

test('A standalone privacy decision can refer to a previously named save',()=>{
  const {refusesAllSavedBuilds}=require('../hub/coach-saved-diff');
  const compare='Compare my saved build Storm with my current character. ';
  const find=q=>findMentionedSavedBuilds(q,['Storm','Flame']);
  for (const clause of ['No saves should be sent to the AI.','Do not share it with the AI.',
    'Keep both builds private.','Zero characters should be transmitted.','(None of our snapshots may be sent.)',
    'None of my saved builds may be sent.','Keep both saved builds strictly confidential.',
    'Do not upload either.','Leave them offline.']) {
    assert.ok(refusesAllSavedBuilds(compare+clause),clause);
    assert.deepEqual(find(compare+clause),[],clause);
  }
  for (const clause of ['Keep my saved build Flame private.','Do not include my other saved builds.'])
    assert.deepEqual(find(compare+clause),['Storm'],clause);
});

test('Conditional permission never enables a search on this turn',()=>{
  const ai=require('../hub/ai');
  const search=question=>ai.coachWebConsent(question,false);
  for (const condition of ['once you have permission from me','when permission is granted','if I decide to opt in',
    'as soon as the coach receives our approval','upon consent being confirmed','if we later choose to switch on search'])
    assert.equal(search('Search the web for Spark '+condition+'.'),false,condition);
  assert.equal(search('Search the web for Spark now.'),true);
});

test('Plural save lists resolve whole labels even beside a missing name',()=>{
  const compare='Compare my current build with my saved builds ';
  for (const [question,names,expected] of [
    [compare+'Frost Mage and Ember',['Frost','Ember'],['Ember']],
    [compare+'Storm and Ember Witch.',['Storm','Ember'],['Storm']],
    [compare+'Storm Witch and Ember',['Storm · Witch','Ember'],['Storm · Witch','Ember']],
    [compare+'Storm, Frost Mage, and Ember for bossing.',['Frost','Storm','Ember'],['Storm','Ember']],
    [compare+'Storm & Ember, and Arc is my current skill.',['Arc','Ember','Storm'],['Storm','Ember']],
    ['Compare builds called Frost Mage and Ember with my current build.',['Frost','Ember'],['Ember']],
    ['Compare builds named Storm and Ember Witch to my current build.',['Storm','Ember'],['Storm']],
    [compare+'"Ice and Fire" and Ember; check Arc.',['Ice','Ice and Fire','Ember','Arc'],['Ice and Fire','Ember']],
  ]) assert.deepEqual(findMentionedSavedBuilds(question,names),expected,question);
});

test('Generic privacy instructions cover the comparison while specific exclusions stay scoped',()=>{
  const compare='Compare my current build with my saved build Storm. ';
  const find=part=>findMentionedSavedBuilds(compare+part,['Storm','Flame']);
  for (const part of ['Do not send this to the AI.','Do not send the comparison to the AI.',
    'Do not share the diff.','Do not send anything to the model.','Do not forward results to Gemini.',
    'Keep the results offline.','Keep any of that confidential.','Keep my saved build Unknown private.'])
    assert.deepEqual(find(part),[],part);
  for (const part of ['Keep my saved build Flame private.','Do not include my other saved builds.'])
    assert.deepEqual(find(part),['Storm'],part);
});

test('Unequipped skills need an explicit build reference and the renderer uses the same catalog',()=>{
  const opts={currentBuildNames:['Lightning Spear']}, names=['Spark','Arc','Orb of Storms','Storm','Ember'];
  for (const question of ['Compare the skills Spark and Arc.','Compare Spark and Arc.','Compare with Spark.',
    'Compare Arc and Spark, but don’t load Spark.','Orb of Storms vs Spark?','Compare these rings Storm and Ember.'])
    assert.deepEqual(findMentionedSavedBuilds(question,names,opts),[],question);
  assert.deepEqual(findMentionedSavedBuilds('Compare my saved builds Spark and Arc.',names,opts),['Spark','Arc']);
  const source=require('node:fs').readFileSync(require.resolve('../overlay/renderer/build-advisor.js'),'utf8');
  const namesInUi=source.match(/const coachSkillNames=new Set\(\[([\s\S]+?)\]\.join/)[1];
  const known=Object.keys(require('../hub/skill-level-types.json')).map(normalizeSavedBuildKey);
  assert.deepEqual(JSON.parse('['+namesInUi.trim().slice(0,-1)+']').join('|').split('|'),[...new Set(known)]);
});

test('Consent withdrawal and broad refusals override a named comparison before catalog access',()=>{
  const {refusesAllSavedBuilds,hasSavedBuildReferenceIntent}=require('../hub/coach-saved-diff');
  const comparison='Compare my current build with my saved build Storm. ';
  const verbs='withdraw withdrawing withdrawn revoke revoking revoked retract retracting retracted rescind rescinding rescinded cancel canceling cancelling canceled cancelled pull pulling pulled'.split(' ');
  const names=['Storm','Flame'];
  for (const clause of [
    ...verbs.map(verb=>'I '+(verb.endsWith('ing')?'am ':verb.endsWith('ed')||verb==='withdrawn'?'have ':'')+verb+' my consent to share saved builds.'),
    'We have revoked our permission.', 'I am pulling all authorization.', 'I retract any approval.',
    "Don't share my builds.",'Do not send any build data.','Never share my characters.','Stop sending build data.',
    'I refuse to upload our saves.','Avoid including these build profiles.','Block access to saved builds.',
    'Skip comparing those characters.','Do not look up the builds.','Never attach my build files.',
  ]) {
    const question=comparison+clause;
    assert.equal(refusesAllSavedBuilds(question),true,clause);
    assert.equal(hasSavedBuildReferenceIntent(question),false,clause);
    assert.deepEqual(findMentionedSavedBuilds(question,names),[],clause);
  }
  for (const clause of ["Don't share my other builds.","Don't upload my build Flame."]) {
    assert.deepEqual(findMentionedSavedBuilds(comparison+clause,names),['Storm'],clause);
  }
});

test('Game comparisons resolve a whole saved target and stop at the next request',()=>{
  const names=['Life','Mana','Damage','Storm','WeGoYetHereAgain','Comet','Gear'];
  for (const prep of ['with','against','vs','versus','to']) for (const subject of ['gear','passives','skills','gear and skills']) {
    const question='Compare my '+subject+' '+prep+' WeGoYetHereAgain.';
    assert.deepEqual(findMentionedSavedBuilds(question,names),['WeGoYetHereAgain'],question);
  }
  for (const word of 'explain tell show check help describe say why how what fix solve diagnose'.split(' ')) {
    const question='Compare my current build with Storm and '+word+' why my Life dropped.';
    assert.deepEqual(findMentionedSavedBuilds(question,names),['Storm'],question);
  }
  for (const question of ['Compare the life and mana costs of my skills.','Compare my damage with mana.',
    'Compare my gear with Comet.','Compare my passives with Storm Witch.']) {
    assert.deepEqual(findMentionedSavedBuilds(question,names),[],question);
  }
  assert.deepEqual(findMentionedSavedBuilds('Compare my gear with saved build Life.',names),['Life']);
  assert.deepEqual(findMentionedSavedBuilds('Compare gear with WeGoYetHereAgain.',names),['WeGoYetHereAgain']);
  assert.deepEqual(findMentionedSavedBuilds('Compare my gear with Storm Damage.',[...names,'Storm Damage']),['Storm Damage']);
  for (const tail of [', my Life dropped.',': why did my Life drop?',". Don't share my other builds."]) {
    assert.deepEqual(findMentionedSavedBuilds('Compare my current build with Storm'+tail,names),['Storm'],tail);
  }
});

test('A passive-only plan checks resistance losses on each measured set in either order',()=>{
  const changes=[{kind:'passive_remove',nodeName:'Embracing Frost',nodeId:11},{kind:'passive_add',nodeName:'Ingenuity',nodeId:12}];
  const build={...buildFixture(),activeWeaponSet:1,weaponSetCount:2};
  const proofs=[1,2].map(set=>measurement(changes,{measuredWeaponSet:set,
    before:{...profileStats,weaponSet:set,coldRes:76},after:{...profileStats,weaponSet:set,life:2600,coldRes:set===2?75:76}}));
  for (const whatIfResults of [proofs,[...proofs].reverse()]) {
    const result=verifyCoachRecommendations({build,whatIfResults,answer:'Refund Embracing Frost and allocate Ingenuity. This is a straight upgrade.'});
    assert.ok(result.blockRecommendations && result.warnings.some(w=>w.code==='net_swap_worse' &&
      /Cold Resistance.*Weapon Set 2/i.test(w.message)),JSON.stringify(result.warnings));
    const scoped=verifyCoachRecommendations({build:{...build,passiveWeaponSets:{11:[1],12:[1]}},whatIfResults,changes});
    assert.ok(scoped.ok,JSON.stringify(scoped.warnings));
  }
});

test('Gem requirements use the shared ring measurement for each individual weapon set',()=>{
  const ring={kind:'gear_swap',slot:'Ring 1',fromName:'Fixture Attribute Ring',itemName:'Better Band'};
  const build={...buildFixture(),activeWeaponSet:1,weaponSetCount:2,statsByWeaponSet:{1:profileStats,2:profileStats}};
  build.skills[0].weaponSets=[1,2];
  const lookups=[1,2].map(set=>({tool:'get_character_stats',ok:true,data:{characterName:fixtureName,
    measuredWeaponSet:set,weaponSetApplied:true,stats:profileStats}}));
  const proof=(set,int=75)=>measurement([ring],{...(set===1?{measuredWeaponSet:set}:{weaponSet:set}),
    before:{...profileStats,weaponSet:set},after:{...profileStats,int,weaponSet:set,life:2600}});
  const verify=whatIfResults=>verifyCoachRecommendations({build,lookups,changes:[ring,gemUpgrade],whatIfResults});
  for (const weaponSet of [2,'2']) {
    const verifyRing=set=>verifyCoachRecommendations({build,lookups,changes:[{...ring,weaponSet}],whatIfResults:[proof(set)]});
    assert.ok(verifyRing(1).warnings.some(row=>row.code==='gear_unverified'));
    assert.ok(verifyRing(2).warnings.some(row=>row.code==='gear_unverified'));
  }
  for (const order of [[1,2],[2,1]]) {
    const valid=verify(order.map(set=>proof(set)));
    assert.ok(valid.ok,JSON.stringify(valid.warnings));
    const short=verify(order.map(set=>proof(set,set===2?68:75)));
    assert.ok(short.warnings.some(w=>w.code==='gem_attribute_shortfall' && w.available===68 && w.required===70),JSON.stringify(short.warnings));
  }
  const missing=verify([proof(1)]);
  assert.ok(missing.blockRecommendations && missing.warnings.some(w=>w.code==='gem_plan_unverified' && /Set 2/.test(w.message)));
});

test('Enabled Comet sockets contribute all of their weapon sets in either XML order',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const lookups=[1,2].map(set=>({tool:'get_character_stats',ok:true,data:{characterName:fixtureName,
    measuredWeaponSet:set,weaponSetApplied:true,stats:{...profileStats,int:set===1?150:95}}}));
  for (const order of [[1,2],[2,1]]) for (const disabled of [false,true]) {
    const xml='<PathOfBuilding2><Build level="82" className="Witch"/><Skills><Skill enabled="true" set1="true" set2="true" set3="false">'+
      '<Gem nameSpec="Cast on Critical" level="14" enabled="true"/>'+order.map(set=>
        '<Gem nameSpec="Comet" level="14" skillId="CometPlayer" enabled="'+(!disabled || set===1)+'" set1="'+(set===1)+'" set2="'+(set===2)+'" set3="false"/>'
      ).join('')+'</Skill></Skills></PathOfBuilding2>';
    const build={...parsePobXml(xml),characterName:fixtureName,level:82,activeWeaponSet:1,weaponSetCount:2};
    const copies=build.skills[0].gems.filter(g=>g.name==='Comet');
    assert.equal(copies.length,2);
    for (const copy of copies) copy.requirementsByLevel=[{level:18,reqLevel:78,reqStr:0,reqDex:0,reqInt:137}];
    const result=verifyCoachRecommendations({build,lookups,answer:'Upgrade both copies of Comet to level 18.'});
    assert.equal(result.warnings.some(w=>w.code==='gem_attribute_shortfall' && w.available===95 && w.required===137),
      !disabled,JSON.stringify(result.warnings));
  }
});
