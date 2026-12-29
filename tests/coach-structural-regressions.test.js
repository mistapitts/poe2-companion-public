'use strict';
require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const advisor=fs.readFileSync(path.join(__dirname,'../overlay/renderer/build-advisor.js'),'utf8');
const matcher=require('../hub/coach-saved-diff');
const ui=new Function(advisor.slice(advisor.indexOf('    function savedBuildReferences('),
  advisor.indexOf('    function savedCoachNameHints('))+'\nreturn {findMentionedSavedBuilds,refusesAllSavedBuilds,hasSavedBuildReferenceIntent};')();
const names=['Storm','Flame','WeGoYetHereAgain','Ice','Life','Mana','Gear','Bossing','Mapping','Maps','Endgame','Please','Thanks','Campaign'];
const start='Compare my current build with my saved build Storm. ';

test('Broad sharing decisions veto catalog access and explicit names on both sides of the desktop boundary',()=>{
  const denials=[
    'Do not send any of my builds.',"Don't share any of my builds.","I don't want to share my builds.",
    "I don't consent to sharing build data.",'I have withdrawn my consent to share saved builds.',
    'I am withdrawing my consent to share saved builds.',"I've revoked my consent to share saved builds.",
    "Please don't upload any of my character data.",'I prefer not to share my builds.',
    'I do not want to disclose all of our saved profiles.',"I'd rather not transmit my local character details.",
    "I won't authorize sending any of these saves.",'I will not give permission to read my stored snapshots.',
    'No consent to accessing my character info.','Sharing my builds without my consent is forbidden.',
    'Never look up our chars.','I cannot give approval for use of my character data.',
    'Block all attempts to upload my character details.', 'Do not upload any of my builds whatsoever.',
    'Do not read and upload my builds.', 'Stop including saved build gear.', 'I forbid uploading any local save files.',
    ...['dont','cant',"can't","shouldn't",'must not','avoid','skip','omit','exclude','block','refuse to']
      .map(cue=>cue+' share any of our saved builds.'),
    ...['use','upload','include','attach','access','read','lookup','look up','pull','disclose','transmit']
      .map(action=>'Please do not '+action+' any of my characters.'),
    ...'withdraw withdrawing withdrawn revoke revoking revoked retract retracting retracted rescind rescinding rescinded cancel canceling cancelling canceled cancelled'
      .split(' ').map(verb=>'I '+verb+' my authorization to send build data.'),
  ];
  for (const clause of denials) {
    const q=start+clause;
    for (const rules of [matcher,ui]) {
      assert.equal(rules.refusesAllSavedBuilds(q),true,q);
      assert.equal(rules.hasSavedBuildReferenceIntent(q),false,q);
      assert.deepEqual(rules.findMentionedSavedBuilds(q,names),[],q);
    }
  }
  for (const tail of ["Don't share my other builds.","Don't share my other saved builds.",
    'I revoke permission to share Flame.', 'Do not share my Flame build.',"Don't send my saved build Flame.",
    "Don't upload my character named Flame.",'I revoke permission to share my saved build Flame.']) {
    for (const rules of [matcher,ui]) assert.deepEqual(rules.findMentionedSavedBuilds(start+tail,names),['Storm'],tail);
  }
});

test('Comparison operands end before performance questions, scenarios and polite fillers',()=>{
  const one=['Storm'], two=['Storm','Flame'];
  for (const rules of [matcher,ui]) {
    for (const [q,expected] of [
      ["Compare my gear with Storm and explain why my Life isn't higher.",one],
      ["Compare my gear with Storm and explain why I can't survive.",one],
      ['Compare my current build with Storm and explain why my Life dropped.',one],
      ['Compare my gear with Storm and explain why my Life and Mana dropped.',one],
      ["Compare my gear with Storm and explain why I don't have Life.",one],
      ['Compare my gear with Storm and then tell me why Life is low.',one],
      ['Compare my gear with Storm and diagnose why I cannot use my skills.',one],
      ['Compare my gear with Storm and explain why Life dropped and do not share my builds.',[]],
      ['Compare my gear with Storm and explain why my Life dropped. Do not send any of my builds.',[]],
      ...'tell show check help describe say fix solve diagnose'.split(' ').map(verb=>["Compare my gear with Storm and "+verb+" why my Mana isn't higher.",one]),
      ['Compare my current build with Storm for bossing.',one],
      ...['',' please',' for bossing',' for maps vs. atlas, thank you',' for trials or sanctum pls']
        .map(tail=>['Compare my gear with WeGoYetHereAgain'+tail+'.',['WeGoYetHereAgain']]),
      ['Compare my gear with Storm and Flame.',two],
      ['Compare my gear with my saved builds Storm and Flame.',two],
      ['Compare my gear with Storm, Flame, and Ice please.',['Storm','Flame','Ice']],
      ...['with','versus','to','against','vs.'].map(prep=>['Compare my gear '+prep+' Storm & Flame for maps and bossing. Thanks!',two]),
      ['Compare the life and mana costs of my skills.',[]],
    ]) assert.deepEqual(rules.findMentionedSavedBuilds(q,names),expected,q);
    for (const pair of ['mapping vs bossing','campaign vs endgame','ritual vs. breach','delirium versus maps','clear or single-target']) {
      const q='Compare my build for '+pair+'.';
      assert.equal(rules.hasSavedBuildReferenceIntent(q),false,q);
      assert.deepEqual(rules.findMentionedSavedBuilds(q,names),[],q);
    }
    for (const suffix of ['· Witch','• Witch','| Maps','— Witch','– Witch','- Bossing','/ Alt',': Witch']) {
      const name='Storm '+suffix, q='Compare my current build with my saved build '+name+'.';
      assert.deepEqual(rules.findMentionedSavedBuilds(q,names),[],q);
      assert.deepEqual(rules.findMentionedSavedBuilds(q,[...names,name]),[name],q);
    }
    assert.deepEqual(rules.findMentionedSavedBuilds('Compare my gear with Storm and Flame.',[...names,'Storm and Flame']),['Storm and Flame']);
  }
});

test('A retraction overrides an earlier web request across auxiliary verbs and inflections',()=>{
  const ai=require('../hub/ai');
  for (const clause of ['I have withdrawn my consent to web search.',"I've revoked my consent.",
    'I am withdrawing my permission.',"I don't consent to web search.",'I do not want web search.',
    'I take that back.','We are rescinding our authorization.',"We’ve canceled our permission.",
    'I retracted my consent.', 'I am revoking approval for web browsing.', 'No consent to web search.',
    'My permission has been withdrawn.', 'We are cancelling our approval.']) {
    const q='Please search the web for Spark. '+clause;
    for (const requested of [false,true]) assert.equal(ai.coachWebConsent(q,requested),false,q);
  }
});

test('Equal-level copies retain assignments and active names regardless of measurement order',()=>{
  const {normalizeBuildEvidence,activeSourcesForBuild}=require('../hub/coach-context');
  for (const enabled of [true,false]) for (const set of [1,2]) for (const reverse of [true,false]) {
    const copies=(name,isSupport)=>[1,2].map(id=>({name,level:12,quality:10,isSupport,enabled:id===1||enabled,weaponSets:[id]}));
    const gems=[...copies('Comet',false),...copies('Ferocity',true)];
    const group={socketGroupIndex:1,enabled:true,activeSkill:{name:'Cast on Critical'},gems,
      otherActiveGems:gems.slice(0,2),supports:gems.slice(2)};
    const measured={...group};
    for (const key of ['gems','otherActiveGems','supports']) measured[key]=reverse?[...group[key]].reverse():group[key];
    const build={skills:[group],headlessSkills:[measured],activeWeaponSet:set,measuredWeaponSet:set};
    const merged=normalizeBuildEvidence(build);
    for (const key of ['gems','otherActiveGems','supports']) assert.deepEqual(merged.skills[0][key],group[key]);
    for (const row of [build,merged]) for (const name of ['Comet','Ferocity']) {
      assert.equal(activeSourcesForBuild(row).includes(name),set===1||enabled,name+' on '+set);
    }
  }
});

test('Skill selection respects numeric-string sets when a sibling copy is off',()=>{
  const parser=require('../hub/pob-parser');
  const primary={name:'Cast on Critical',isSupport:false,enabled:true};
  for (const order of [[1,2],[2,1]]) {
    const copies=order.map(set=>({name:'Comet',isSupport:false,enabled:true,weaponSet:String(set)}));
    const group={socketGroupIndex:1,activeSkill:primary,gems:[primary,...copies],otherActiveGems:copies,
      mainActiveSkill:2,triggeredSkills:['Comet'],mainActiveSkillName:'Comet',weaponSets:['2']};
    const build={activeWeaponSet:'2',mainSocketGroup:1,mainActiveSkillName:'Comet',skills:[group]};
    assert.equal(parser.coachActiveWeaponSet(build),2);
    const labels=new Function(advisor.slice(advisor.indexOf('  function eligibleBuildSkillLabels('),
      advisor.indexOf('  function buildPayloadForAi('))+'return eligibleBuildSkillLabels;')();
    assert.ok(labels(group,build).includes('Comet'));
    assert.equal(parser.savedMainActiveSkillName(group,2,'Comet','2'),'Comet');
    assert.deepEqual(parser.coachDefaultSkill(build,'2').evidence.aliases,['Comet']);
    const lab={stats:{int:140,weaponSet:'2'}};
    assert.deepEqual(parser.coachLabAttributes({characterName:'Hero'},lab,{weaponSet:'2'}),{int:140});
    copies.find(gem=>gem.weaponSet==='2').enabled=false;
    assert.ok(!labels(group,build).includes('Comet'));
    assert.deepEqual(parser.coachDefaultSkill(build).evidence.aliases,[]);
  }
});

test('Q05 uses the enabled melee and Frenzy spender copies on the measured set',()=>{
  const {buildConditionSatisfactionSummary}=require('../hub/coach-context');
  for (const set of [1,2]) for (const order of [[1,2],[2,1]]) {
    const skills=order.map(id=>({name:'Mace Strike',tags:['Attack','Melee'],enabled:true,isSupport:false,weaponSets:[id]}));
    const supports=order.map(id=>({name:'Ferocity',description:'Consumes a Frenzy Charge.',enabled:true,isSupport:true,weaponSets:[id]}));
    const build={activeWeaponSet:set,equipped:{Amulet:{enchantMods:['Allocates Short Temper']}},
      skills:[{enabled:true,activeSkill:skills[0],gems:[...skills,...supports],supports}]};
    const evidence=()=>buildConditionSatisfactionSummary(build)[0];
    assert.equal(evidence().status,'met_by_build_source');
    assert.match(evidence().detail,/Ferocity/);
    supports.find(row=>row.weaponSets.includes(set)).enabled=false;
    assert.equal(evidence().status,'no_source_found');
  }
});

test('A set exclusion belongs to its object or an unambiguous pronoun',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const stats={str:110,dex:175,int:150,life:2500};
  const build={characterName:'Hero',level:82,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,stats,equipped:{},
    skills:[{socketGroupIndex:1,weaponSets:[1,2],enabled:true,activeSkill:{name:'Elemental Weakness',enabled:true,
      level:9,requirementsByLevel:[{level:18,reqLevel:78,reqStr:0,reqDex:0,reqInt:137}]}},
      {socketGroupIndex:2,activeSkill:{name:'Spark'}}]};
  const lookups=[1,2].map(set=>({tool:'get_character_stats',ok:true,data:{characterName:'Hero',measuredWeaponSet:set,
    weaponSetApplied:true,weaponSetCount:2,stats:{...stats,int:set===2?120:150}}}));
  const check=clause=>verifyCoachRecommendations({build,lookups,answer:'Raise Elemental Weakness to level 18'+clause+'.'});
  for (const target of ['your aura','auras','your herald','Spirit reservation','Spark','it and your aura']) {
    for (const form of ['. Disable '+target+' on Weapon Set 2',' and disable '+target+' on Set 2',
      ', but turn off '+target+' on Set 2','. Uncheck '+target+' on Set 2']) {
      const result=check(form);
      assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall' && w.available===120 && /Weapon Set 2/.test(w.message)),form);
      assert.equal(result.blockRecommendations,true,form);
    }
  }
  for (const form of [' and disable Elemental Weakness on Weapon Set 2',', but disable it on Weapon Set 2',
    '. Uncheck that skill on Set 2',' and turn this gem off on Weapon Set 2','. Turn off that gem on Set 2',
    '. Disable this skill on Set 2']) assert.deepEqual(check(form).warnings,[],form);
});

test('Desktop memory preserves existing structured habit tags across a save and a reload',async t=>{
  const electron=require.resolve('electron');
  const prior=require.cache[electron];
  require.cache[electron]={exports:{}};
  const {Pob2Bridge}=require('../overlay/pob-bridge');
  if (prior) require.cache[electron]=prior; else delete require.cache[electron];
  const userDataDir=fs.mkdtempSync(path.join(os.tmpdir(),'coach-habits-'));
  const bridge=new Pob2Bridge({userDataDir});
  t.after(()=>{bridge.dispose();fs.rmSync(userDataDir,{recursive:true,force:true});});
  const save=playerText=>bridge.saveCharacterMemory('Hero',{habitNoteOps:{playerText}});
  assert.ok(save('Remember: I keep skill Cull the Weak because it finishes bosses').habitNotes.length===1);
  const file=path.join(bridge.buildsDir,fs.readdirSync(bridge.buildsDir).find(name=>name.endsWith('.memory.json')));
  const memory=JSON.parse(fs.readFileSync(file,'utf8'));
  const tags={skill:['Cull the Weak'],notable:['Stalk and Leap'],condition:['After a melee hit']};
  memory.habitNotes[0].tags=tags;
  fs.writeFileSync(file,JSON.stringify(memory));
  const load=()=>bridge.loadCharacterMemory('Hero').habitNotes;
  const [before]=load();
  assert.deepEqual(before.tags,tags);
  assert.ok(save('Remember: I keep skill Spark because I like chaining').habitNotes.length===2);
  assert.equal(load().length,2);
  assert.deepEqual(load().find(row=>row.entityName==='Cull the Weak'),before);
  const result=await bridge.saveCharacterMemoryAsync('Hero',{habitNoteOps:{playerText:'Retire my kept skill: Spark'}});
  assert.equal(result.habitNotes.find(row=>row.entityName==='Spark').status,'retired');
  assert.deepEqual(load().find(row=>row.entityName==='Cull the Weak'),before);
});

const item={slot:'Ring 1',itemText:'Rarity: RARE\nBetter Band\nGold Ring\nItem Level: 80\n+60 to maximum Life'};
const actions=[
  ['queryPobData','QUERY_POB',{kind:'query',queryType:'stats',label:'Stats on Set 3',weaponSet:'3'}],
  ['simulateItem','SIMULATE_ITEM',{kind:'item',...item,label:'Item on set 2',weaponSet:'2'}],
  ['simulateBundle','SIMULATE_BUNDLE',{kind:'bundle',items:[item],label:'Bundle on set 2',weaponSet:2}],
  ['simulateWhatIf','SIMULATE_WHATIF',{kind:'whatif',...item,label:'Ring on set 2',weaponSet:'2'}],
];

test('All four local actions forward only integer sets 1 through 3 and reject mismatched evidence',async()=>{
  const {Pob2HeadlessEngine}=require('../overlay/pob-engine');
  const {formatSimulationResultsForCoach:format}=require('../hub/pob-parser');
  const engine=new Pob2HeadlessEngine();
  for (const [method,cmd,request] of actions) {
    for (const value of [1,'2','3',0,'4',1.5,true,[],null]) {
      const expected=[1,'2','3'].includes(value)?Number(value):undefined;
      let sent;
      engine.sendCommand=async command=>{sent=command;return {ok:true};};
      await engine[method]('<PathOfBuilding2/>',{...request,weaponSet:value});
      assert.equal(sent.cmd,cmd);
      assert.equal(sent.weaponSet,expected);
    }
    const {kind,label,queryType,weaponSet}=request;
    const row={ok:true,kind,label,queryType,requestedWeaponSet:weaponSet,stats:{life:98765},dpsDeltaPct:987};
    for (const mismatch of [{},{measuredWeaponSet:1},{weaponSet:'1'},{after:{weaponSet:1}},
      {measuredWeaponSet:weaponSet,weaponSetApplied:false},{measuredWeaponSet:weaponSet,before:{weaponSet:1}},
      {stats:{weaponSet:1,life:98765}},{before:{weaponSet}}]) {
      const prompt=format([{...row,...mismatch}]);
      assert.match(prompt,/weapon set mismatch/i,label);
      assert.doesNotMatch(prompt,/987|Stats on Set 3|Item on set 2:|Bundle on set 2:/);
      assert.doesNotMatch(format([{...row,...mismatch}],{requirementsOnly:true}),/987/);
    }
    assert.match(format([{...row,measuredWeaponSet:weaponSet}]),new RegExp('measured on Weapon Set '+weaponSet));
  }
});

test('The renderer discards fallback numbers and share codes before receipts and follow-up',async()=>{
  const start=advisor.indexOf('          for (const sr of validSims) {');
  const end=advisor.indexOf('\n          }',start);
  assert.ok(start>0 && end>start);
  const loop=advisor.slice(start,end)+'\n          }';
  const context={
    validSims:actions.map(([, ,request])=>request),turnBuild:{rawXml:'<PathOfBuilding2/>'},turnChar:'Hero',turnScenario:{},
    passStartedAt:Date.now(),SIM_PASS_LIMIT_MS:60000,turnPlaystyle:{},campCtx:{},liveLevel:80,measuredLiveLevel:80,
    pobAvailable:true,turnShopperPlan:{},turnSelectedSkillGroups:[],isTurnStale:()=>false,
    resolveSimItems:sr=>({items:sr.items,single:sr}),resolveSimGroupIndex:()=>1,resolveSimSkillTargets:()=>[],
    simSchema:{normalizeQueryType:value=>value,normalizeKind:value=>value},readSimProblems:()=>({}),
    hasSimProblems:()=>false,summarizeSimForReceipt:(_,row)=>row.error,
  };
  const execute=new Function(...Object.keys(context),'api','return (async()=>{ const allSimResults=[], verifiedSims=[], shareCodes=[]; let latestShareCode; '+
    loop+'; return {allSimResults,verifiedSims,shareCodes,latestShareCode}; })()');
  for (const mode of ['mismatch','unavailable','missing','correct']) {
    const calls=[];
    const measure=async options=>{
      calls.push(options.weaponSet);
      const weaponSet=mode==='missing'?undefined:mode==='mismatch'?1:String(options.weaponSet);
      return {ok:true,queryType:options.queryType,stats:{life:98765,...(options.queryType?{weaponSet}:{})},
        after:options.queryType?{}:{weaponSet},weaponSetApplied:mode!=='unavailable',pobShareCode:'fixture-code',dpsDeltaPct:987};
    };
    const result=await execute(...Object.values(context),{pobEngineQuery:measure,pobEngineSimulateItem:measure,
      pobEngineSimulateBundle:measure,pobEngineSimulateWhatIf:measure});
    assert.deepEqual(calls,[3,2,2,2]);
    assert.equal(result.verifiedSims.length,4);
    assert.ok(result.verifiedSims.every(row=>row.ok===(mode==='correct')),mode);
    if (mode==='correct') assert.deepEqual(result.allSimResults.map(row=>row.measuredWeaponSet),calls);
    else {
      assert.doesNotMatch(JSON.stringify(result),/987|fixture-code/);
      assert.ok(result.allSimResults.every(row=>row.weaponSetApplied===false && /mismatch/.test(row.error)));
    }
  }
});

test('The local worker measures all four actions on the requested set and restores the saved set',async t=>{
  const {Pob2HeadlessEngine,findPobInstallDir}=require('../overlay/pob-engine');
  if (!findPobInstallDir()) return t.skip('Path of Building 2 is not installed');
  const engine=new Pob2HeadlessEngine();
  t.after(()=>engine.stop());
  const xml='<PathOfBuilding2><Build level="70" className="Witch" ascendClassName="None" mainSocketGroup="1" characterLevelAutoMode="false"/>'+
    '<Tree activeSpec="1"><Spec title="Default" treeVersion="1_0" classId="1" ascendClassId="0" nodes="54447"/></Tree>'+
    '<Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1" set1="true" set2="true">'+
    '<Gem nameSpec="Spark" level="12" quality="0" count="1" enabled="true" gemId="Metadata/Items/Gems/SkillGemSpark" skillId="SparkPlayer" variantId="Spark"/>'+
    '</Skill></SkillSet></Skills><Items activeItemSet="1"><ItemSet id="1" weaponSet="1"/></Items><Config/></PathOfBuilding2>';
  for (const [method,,request] of actions) {
    const calculate=weaponSet=>engine[method](xml,{...request,selectedSkillGroups:[1],weaponSet});
    const applied=await calculate('2');
    assert.equal(applied.ok,true,applied.error || method);
    assert.equal(applied.requestedWeaponSet,2,method);
    assert.equal(applied.measuredWeaponSet,2,method);
    assert.equal(applied.weaponSetApplied,true,method);
    const fallback=await calculate('3');
    assert.equal(fallback.ok,true,fallback.error || method);
    assert.equal(fallback.requestedWeaponSet,3,method);
    assert.equal(fallback.measuredWeaponSet,1,method);
    assert.equal(fallback.weaponSetApplied,false,method);
    assert.match(fallback.scenarioNote,/Set 3/i,method);
    const original=await engine.queryPobData(xml,{queryType:'stats'});
    assert.equal(original.measuredWeaponSet,1,method);
  }
});
