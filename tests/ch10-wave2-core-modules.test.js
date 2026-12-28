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
