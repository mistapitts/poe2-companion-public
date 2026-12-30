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
  advisor.indexOf('    function savedCoachNameHints('))+'\nreturn {findMentionedSavedBuilds,refusesAllSavedBuilds,refusesOffPcData,hasSavedBuildReferenceIntent,missingSavedTarget,comparesTwoSaves};')();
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

test('Off-device and general data refusals veto even an explicitly requested snapshot',()=>{
  for (const rules of [matcher,ui]) for (const refusal of [
    "Don't send any of my data off my PC.",'Do not share our information outside this computer.',
    "Don't send my personal build off my PC.",'Do not share my personal character.',
    'Never upload personal files.', 'I prefer not to attach local details.', 'Stop exporting my data.',
    'I refuse to disclose all of our info.',"I won't transmit my files.","I don't want to include my data.",
    'I forbid sharing data.',"I don't consent to sending my personal data.",'I revoke consent to export data.',
    'I withdraw my consent to sharing all of my local files.',"Don't let my data leave this device.",
  ]) {
    assert.equal(rules.refusesAllSavedBuilds(start+refusal),true,refusal);
    assert.equal(rules.hasSavedBuildReferenceIntent(start+refusal),false,refusal);
    assert.deepEqual(rules.findMentionedSavedBuilds(start+refusal,names),[],refusal);
  }
});

test('Exact catalog labels win before scenarios and metric qualifiers are removed',()=>{
  for (const rules of [matcher,ui]) for (const focus of ['Maps','bossing','DPS','damage','survivability','resistances',
    'single-target','clear','defense','defenses','ehp','tankiness','res','life','mana','es','energy shield','speed',
    'mobility','stats','utility','value','budget','cost','upgrading','upgrades']) {
    const label='Storm for '+focus;
    for (const prefix of ['Compare my gear with ','Compare my current build with the saved build named ']) {
      const q=prefix+label+'.';
      assert.equal(rules.hasSavedBuildReferenceIntent(q),true,q);
      assert.deepEqual(rules.findMentionedSavedBuilds(q,names),['Storm'],q);
      assert.deepEqual(rules.findMentionedSavedBuilds(q,[...names,label]),[label],q);
    }
    assert.deepEqual(rules.findMentionedSavedBuilds('Compare saved builds '+label+' and Flame.',[...names,label]),[label,'Flame']);
  }
});

test('A list of metrics after a target is one focus qualifier',()=>{
  for (const rules of [matcher,ui]) assert.deepEqual(rules.findMentionedSavedBuilds(
    'Compare my gear with Storm for DPS / survivability / damage / resistances.',names),['Storm']);
});

test('A focus clause never adds metric names to the requested saves',()=>{
  for (const rules of [matcher,ui]) for (const modifier of ['especially','particularly','specifically','mainly','mostly',
    'focusing on','focused on','looking at','checking','regarding','about','in terms of']) {
    for (const join of [', ',' ']) {
      const q='Compare my gear with Storm'+join+modifier+" life and mana. Don't share my other builds.";
      assert.deepEqual(rules.findMentionedSavedBuilds(q,names),['Storm'],q);
    }
  }
});

test('Ask routes current and saved build comparisons to Coach even with snapshot math enabled',()=>{
  const routing=require('../overlay/renderer/ask-routing');
  const app=fs.readFileSync(path.join(__dirname,'../overlay/renderer/app.js'),'utf8');
  const start=app.indexOf('function isCharacterBuildQuestion(');
  const decide=new Function('globalThis',app.slice(start,app.indexOf('\n}',start)+2)+'\nreturn isCharacterBuildQuestion;');
  for (const adjective of ['','current','active','loaded','imported','equipped']) {
    const question='Compare my '+(adjective?adjective+' ':'')+'build with my saved build Storm';
    assert.equal(routing.needsCoachAdvice(question),true);
    assert.equal(routing.needsCharacterMath(question),false);
    for (const rules of [routing,undefined]) assert.equal(decide({POE2_ASK_ROUTING:rules})(question,true),true,question);
  }
});

test('Example searches and postponed lookups do not grant current-turn search consent',()=>{
  const ai=require('../hub/ai');
  for (const question of [
    ...['was an example, not a request','is an example','was just an example','as an example','not a request',
      'in a future turn','next turn','in a later turn','later turn',", don't search now",", don't search yet",', not yet',
      '— save the lookup for later'].map(tail=>'Search the web for Spark '+tail+'. How much Life do I have?'),
    'Search the web for Spark. Cancel my request.',
    'Search the web for Spark on my next request.',
    'Search the web for Spark is only an example. How much Life do I have?',
    'For example, search the web for Spark.', 'e.g. Search the web for Spark.',
  ]) {
    assert.equal(ai.coachWebConsent(question,false),false,question);
  }
  assert.equal(ai.coachWebConsent('Search the web for Spark.',false),true);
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

test('Regular melee sockets stay self-used on both sets while a real trigger keeps its linked skill',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const {buildConditionSatisfactionSummary}=require('../hub/coach-context');
  const gem=(name,attrs='')=>'<Gem nameSpec="'+name+'" gemId="SkillGem'+name.replace(/ /g,'')+'" enabled="true" '+attrs+'/>';
  const parse=gems=>parsePobXml('<PathOfBuilding2><Build level="82" className="Warrior"/><Skills><Skill enabled="true">'+
    gems+'</Skill></Skills></PathOfBuilding2>').skills[0];
  for (const reverse of [false,true]) {
    const sockets=[gem('Mace Strike','set1="true" set2="false"'),gem('Mace Strike','set1="false" set2="true"')];
    const group=parse((reverse?sockets.reverse():sockets).join(''));
    assert.deepEqual(group.triggeredSkills,[]);
    const support={name:'Ferocity',enabled:true,isSupport:true,description:'Consumes a Frenzy Charge.'};
    group.supports=[support];
    for (const activeWeaponSet of [1,2]) {
      const build={activeWeaponSet,equipped:{Amulet:{enchantMods:['Allocates Short Temper']}},skills:[group]};
      assert.equal(buildConditionSatisfactionSummary(build)[0].status,'met_by_build_source',JSON.stringify(group));
    }
  }
  for (const trigger of ['Cast on Critical','Cast on Freeze','Cast on Shock','Cast on Ignite','Cast on Dodge',
    'Cast on Minion Death','Cast when Stunned']) {
    assert.deepEqual(parse(gem(trigger)+gem('Comet')).triggeredSkills,['Comet'],trigger);
  }
});

test('Disabled duplicates never borrow a live socket measurement or hide an enabled unrestricted copy',()=>{
  const {activeSourcesForBuild,normalizeBuildEvidence}=require('../hub/coach-context');
  const {mergeGemCopies}=require('../hub/coach-gem-copies');
  for (const reverse of [false,true]) {
    const enabled={name:'Comet',level:18,enabled:true,isSupport:false};
    const disabled={...enabled,enabled:false};
    const sockets=reverse?[disabled,enabled]:[enabled,disabled];
    const live=[{...enabled,reqInt:137}];
    const merged=mergeGemCopies(sockets,live,name=>name,(a,b)=>({...a,...b}));
    assert.equal(merged.find(g=>g.enabled).reqInt,137);
    assert.equal(merged.find(g=>!g.enabled).reqInt,undefined);
    const implicit=mergeGemCopies(sockets,[{name:'Comet',level:18,reqInt:137}],name=>name,(a,b)=>({...a,...b}));
    assert.equal(implicit.find(g=>g.enabled).reqInt,137);
    assert.equal(implicit.find(g=>!g.enabled).reqInt,undefined);
    const group={socketGroupIndex:1,activeSkill:{name:'Cast on Critical'},otherActiveGems:sockets};
    const build=normalizeBuildEvidence({skills:[group],headlessSkills:[{...group,otherActiveGems:live}]});
    assert.ok(activeSourcesForBuild(build).includes('Comet'));
    assert.ok(!activeSourcesForBuild({skills:[{...group,otherActiveGems:[disabled]}]}).includes('Comet'));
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
  for (const weaponSets of [['1','2'],[1,'2'],[1,2]]) {
    build.skills[0].weaponSets=weaponSets;
    const {captureCoachVerification}=require('../hub/coach-agent-verification');
    assert.deepEqual(captureCoachVerification({build}).skills[0].weaponSets,[1,2]);
    for (const wording of ['',...["Don't disable",'Do not disable','Never disable','Avoid disabling','Skip disabling',
      'Refrain from turning off','Stop unchecking','Without removing','Instead of dropping','Rather than disabling',
      'You must not turn off','You should not uncheck',"You shouldn't remove",'You cannot disable',"You can't disable",
      'Keep it enabled instead of disabling'].map(prefix=>'. '+prefix+' it on Weapon Set 2')]) {
      const result=check(wording);
      assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall' && w.available===120 &&
        w.required===137 && /Weapon Set 2/.test(w.message)),JSON.stringify({weaponSets,wording,warnings:result.warnings}));
      assert.equal(result.blockRecommendations,true);
    }
  }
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

test('Invalid simulation sets are rejected with a neutral failure label before scheduling',()=>{
  const schema=require('../hub/coach-sim-schema');
  for (const [,,request] of actions) {
    for (const weaponSet of ['II',4,0,-1,1.5,'02','2.0',' 1',true,[2]]) {
      const entry={...request,weaponSet,label:'Set '+weaponSet};
      assert.equal(schema.isValidCoachSimRequest(entry),false);
      const {run,dropped}=schema.planSimPass([entry]);
      assert.deepEqual(run,[]);
      assert.equal(dropped[0].label,'PoB2 Check');
      assert.match(dropped[0].reason,/invalid weapon set/i);
    }
    for (const weaponSet of [1,2,3,'1','2','3',undefined,null,'']) {
      const {run}=schema.planSimPass([{...request,weaponSet}]);
      assert.equal(run[0].weaponSet,weaponSet?Number(weaponSet):undefined);
    }
  }
});

test('All four local actions forward only integer sets 1 through 3 and reject mismatched evidence',async()=>{
  const {Pob2HeadlessEngine}=require('../overlay/pob-engine');
  const {formatSimulationResultsForCoach:format}=require('../hub/pob-parser');
  const engine=new Pob2HeadlessEngine();
  for (const [method,cmd,request] of actions) {
    for (const value of ['II',4,0,-1,'4',1.5,true,[],[2],'02','2.0',' 2']) {
      let sent=false;
      engine.sendCommand=async()=>{sent=true;};
      const result=await engine[method]('<PathOfBuilding2/>',{...request,weaponSet:value});
      assert.equal(sent,false,method);
      assert.equal(result.ok,false);
      assert.match(result.error,/invalid weapon set/i);
    }
    for (const value of [1,'2','3',null,undefined,'']) {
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

test('All local item paths send the named hand to the selected swap slot',async()=>{
  const {Pob2HeadlessEngine}=require('../overlay/pob-engine');
  const engine=new Pob2HeadlessEngine();
  for (const [method,,request] of actions.slice(1)) {
    for (const [slot,hand] of [['Wand',1],['Main Hand',1],['Staff',1],['Bow',1],['Crossbow',1],['Weapon 1',1],
      ['Off Hand',2],['Shield',2],['Quiver',2],['Focus',2],['Weapon 2',2]]) {
      let sent;
      engine.sendCommand=async cmd=>{sent=cmd;return {ok:true};};
      await engine[method]('<PathOfBuilding2/>',{...request,weaponSet:'2',...(request.items?{items:[{...item,slot}]}:{slot})});
      assert.equal(sent.weaponSet,2);
      assert.equal(request.items?sent.items[0].slot:sent.slot,'Weapon '+hand+' Swap',method+' '+slot);
    }
  }
});

test('The renderer discards fallback numbers and share codes before receipts and follow-up',async()=>{
  const start=advisor.indexOf('          for (const sr of validSims) {');
  const end=advisor.indexOf('\n          }',start);
  assert.ok(start>0 && end>start);
  const loop=advisor.slice(start,end)+'\n          }';
  const context={
    validSims:[...actions.map(([, ,request])=>request),
      {kind:'query',queryType:'skills',label:'Spark on Set 2',weaponSet:2},
      {kind:'bundle',items:[{...item,weaponSet:'2'}]},
      {kind:'whatif',items:[{...item,weaponSet:2}]}],turnBuild:{rawXml:'<PathOfBuilding2/>'},turnChar:'Hero',turnScenario:{},
    passStartedAt:Date.now(),SIM_PASS_LIMIT_MS:60000,turnPlaystyle:{},campCtx:{},liveLevel:80,measuredLiveLevel:80,
    pobAvailable:true,turnShopperPlan:{},turnSelectedSkillGroups:[],isTurnStale:()=>false,
    resolveSimItems:sr=>({items:sr.items,single:sr}),resolveSimGroupIndex:()=>1,resolveSimSkillTargets:()=>[],
    simSchema:{normalizeQueryType:value=>value,normalizeKind:value=>value},readSimProblems:()=>({}),
    hasSimProblems:()=>false,summarizeSimForReceipt:(_,row)=>row.error,
  };
  const execute=new Function(...Object.keys(context),'api','return (async()=>{ const allSimResults=[], verifiedSims=[], shareCodes=[]; let latestShareCode; '+
    loop+'; return {allSimResults,verifiedSims,shareCodes,latestShareCode}; })()');
  const bad=['II',4,0,-1,1.5,'02',true,[2]].map(weaponSet=>({...actions[0][2],weaponSet,label:'Set '+weaponSet}));
  bad.push({kind:'whatif',items:[{...item,weaponSet:'II'}]},
    {kind:'bundle',weaponSet:1,items:[{...item,weaponSet:2}]});
  const rejected=await execute(bad,...Object.values(context).slice(1),{pobEngineQuery:()=>assert.fail('invalid set sent to PoB2')});
  assert.equal(rejected.verifiedSims.length,bad.length);
  assert.ok(rejected.verifiedSims.every(row=>!row.ok && /invalid weapon set/i.test(row.summary)));
  assert.doesNotMatch(JSON.stringify(rejected),/Set II|Set 4/);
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
    assert.deepEqual(calls,[3,2,2,2,2,2,2]);
    assert.equal(result.verifiedSims.length,7);
    assert.ok(result.verifiedSims.every(row=>row.ok===(mode==='correct')),mode);
    if (mode==='correct') assert.deepEqual(result.allSimResults.map(row=>row.measuredWeaponSet),calls);
    else {
      assert.doesNotMatch(JSON.stringify(result),/987|fixture-code/);
      assert.ok(result.allSimResults.every(row=>row.weaponSetApplied===false && /mismatch/.test(row.error)));
    }
  }
});

test('The local worker measures skills, stats and swaps on the requested set and restores the saved set',async t=>{
  const {Pob2HeadlessEngine,findPobInstallDir}=require('../overlay/pob-engine');
  if (!findPobInstallDir()) return t.skip('Path of Building 2 is not installed');
  const engine=new Pob2HeadlessEngine();
  t.after(()=>engine.stop());
  const xml='<PathOfBuilding2><Build level="70" className="Witch" ascendClassName="None" mainSocketGroup="1" characterLevelAutoMode="false"/>'+
    '<Tree activeSpec="1"><Spec title="Default" treeVersion="1_0" classId="1" ascendClassId="0" nodes="54447"/></Tree>'+
    '<Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1" set1="true" set2="true">'+
    '<Gem nameSpec="Spark" level="12" quality="0" count="1" enabled="true" gemId="Metadata/Items/Gems/SkillGemSpark" skillId="SparkPlayer" variantId="Spark"/>'+
    '</Skill></SkillSet></Skills><Items activeItemSet="1"><ItemSet id="1" weaponSet="1"/></Items><Config/></PathOfBuilding2>';
  const skillResult=await engine.queryPobData(xml,{queryType:'skills',query:'Spark',weaponSet:2});
  assert.equal(skillResult.ok,true,skillResult.error);
  assert.equal(skillResult.measuredWeaponSet,2);
  assert.equal(skillResult.weaponSetApplied,true);
  assert.ok(skillResult.skills.length && skillResult.skills.every(row=>(row.measuredWeaponSet ?? row.weaponSet)===2));
  assert.equal((await engine.queryPobData(xml,{queryType:'stats'})).measuredWeaponSet,1);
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

test('Keeping saves local suppresses saved reads while all-data refusals stop the turn',()=>{
  for (const rules of [matcher,ui]) {
    for (const clause of ['Keep my saves on this PC.','Keep my builds on my PC.',"Don't share my saved builds."]) {
      assert.equal(rules.refusesOffPcData(start+clause),false,clause);
      assert.ok(rules.refusesAllSavedBuilds(start+clause),clause);
      assert.deepEqual(rules.findMentionedSavedBuilds(start+clause,names),[]);
    }
    for (const clause of ['Keep all my data on this computer.','Keep my character data local.',
      'Keep everything on this machine.',"Don't send any of my data off my PC.",
      'Do not send any of my data outside this PC.','Never upload any of my data.',
      'None of my data should leave my PC.', 'Nothing should leave my PC.', 'No data should leave my computer.',
      'My data must stay on this PC.', 'All my data must stay on this computer.', 'My build must stay local.', 'Keep my build local.',
      "Don't send my build to the AI.", 'Do not send my character externally.',
      ...['AI','provider','cloud','server','internet'].map(where=>'Do not send my character to the '+where+'.')]) {
      assert.ok(rules.refusesOffPcData(start+clause),clause);
      assert.ok(rules.refusesAllSavedBuilds(start+clause),clause);
      assert.equal(rules.hasSavedBuildReferenceIntent(start+clause),false);
    }
    assert.deepEqual(rules.findMentionedSavedBuilds(start+"Don't share my other builds.",names),['Storm']);
  }
});

test('Ask routes catalog comparisons before personal stat math and retains coordinated labels',()=>{
  const routing=require('../overlay/renderer/ask-routing');
  const app=fs.readFileSync(path.join(__dirname,'../overlay/renderer/app.js'),'utf8');
  const begin=app.indexOf('function isCharacterBuildQuestion(');
  let reads=0;
  const catalog=[...names,'Storm for Maps'];
  const decide=new Function('globalThis',app.slice(begin,app.indexOf('\n}',begin)+2)+'\nreturn isCharacterBuildQuestion;')({
    POE2_ASK_ROUTING:routing,POE2_BUILD_COACH_BRIDGE:{mentionsSavedBuild:q=>{
      reads++;
      return ui.findMentionedSavedBuilds(q,catalog).length>0;
    }}});
  for (const q of ['Compare my current character with Storm.','Compare my current character with my saved character Storm.',
    'Compare my saved characters Storm and Flame.','Compare my gear with Storm, especially life and mana.']) {
    assert.ok(routing.isBuildComparison(q),q);
    for (const enabled of [false,true]) assert.equal(decide(q,enabled),true,q);
  }
  assert.ok(reads>0);
  for (const metric of ['DPS','gear']) for (const connector of ['of','between']) {
    const q='Compare the '+metric+' '+connector+' my current build and Storm for Maps.';
    for (const rules of [matcher,ui]) assert.deepEqual(rules.findMentionedSavedBuilds(q,catalog),['Storm for Maps'],q);
  }
});

test('An enabled duplicate cannot narrow a shared curse and explicit set changes use the written assignment',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const activeSkill={name:'Elemental Weakness',enabled:true,level:9,isSupport:false,
    requirementsByLevel:[{level:18,reqLevel:78,reqStr:0,reqDex:0,reqInt:137}]};
  const build={characterName:'Hero',level:82,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,
    stats:{str:110,dex:175,int:150,life:2500},equipped:{}};
  const lookups=[1,2].map(set=>({tool:'get_character_stats',ok:true,data:{characterName:'Hero',measuredWeaponSet:set,
    weaponSetApplied:true,weaponSetCount:2,stats:{...build.stats,int:set===2?120:150}}}));
  const change={kind:'gem_level',gemName:activeSkill.name,targetLevel:18};
  const answer='Raise Elemental Weakness to level 18.';
  const short=result=>assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall' && w.available===120 &&
    w.required===137 && /Weapon Set 2/.test(w.message)),JSON.stringify(result));
  const group={socketGroupIndex:1,weaponSets:[1,2],activeSkill};
  const sibling={...activeSkill,weaponSets:[1]};
  for (const primary of [activeSkill,{...activeSkill,weaponSets:[]}]) {
    for (const extra of [{otherActiveGems:[sibling]},{gems:[sibling]},{gems:[primary,sibling]},{gems:[sibling,primary]}]) {
      build.skills=[{...group,activeSkill:primary,...extra}];
      const result=verifyCoachRecommendations({build,lookups,answer,changes:[change]});
      if (primary.weaponSets==null) short(result);
      else assert.deepEqual(result.warnings,[],JSON.stringify(extra));
    }
  }
  build.skills=[group];
  const allowed=verifyCoachRecommendations({build,lookups,answer:answer+' Disable it on Weapon Set 2.',changes:[change]});
  assert.deepEqual(allowed.warnings,[]);
  build.skills=[{...group,weaponSets:[1]}];
  for (const weaponSet of [2,'2']) {
    const changes=[{...change,weaponSet}];
    short(verifyCoachRecommendations({build,lookups,changes}));
    assert.equal(verifyCoachRecommendations({build,lookups:lookups.slice(0,1),changes}).blockRecommendations,true);
  }
});

test('A compact implicit enabled socket survives a disabled sibling and keeps Short Temper active',()=>{
  const {buildConditionSatisfactionSummary}=require('../hub/coach-context');
  const main={name:'Mace Strike',tags:['Attack','Melee'],isSupport:false};
  const support={name:'Ferocity',description:'Consumes a Frenzy Charge.',isSupport:true};
  const group={activeSkill:main,otherActiveGems:[{...main,enabled:false}],supports:[support,{...support,enabled:false}]};
  const build={activeWeaponSet:1,equipped:{Amulet:{enchantMods:['Allocates Short Temper']}},skills:[group]};
  assert.equal(buildConditionSatisfactionSummary(build)[0].status,'met_by_build_source');
});

test('Saved diffs retain the disabled duplicate of an identical enabled primary gem',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const make=first=>parsePobXml('<PathOfBuilding2><Build level="82" className="Witch"/><Skills><Skill enabled="true">'+
    [first,true].map(enabled=>'<Gem nameSpec="Spark" level="14" enabled="'+enabled+'"/>').join('')+
    '</Skill></Skills></PathOfBuilding2>');
  const diff=matcher.diffBuildsForCoach(make(true),make(false),'Storm');
  assert.ok(diff.skills.changed.some(line=>/Spark/.test(line)),diff.text);
  const row=weaponSets=>({skills:[{weaponSets,activeSkill:{name:'Spark',level:14,weaponSets}}]});
  assert.deepEqual(matcher.diffBuildsForCoach(row([1]),row(['1']),'Storm').skills.changed,[]);
});

test('Skills and nested item sets reach the worker and mixed or invalid requests never run',async()=>{
  const {Pob2HeadlessEngine}=require('../overlay/pob-engine');
  const {formatSimulationResultsForCoach}=require('../hub/pob-parser');
  const engine=new Pob2HeadlessEngine();
  const commands=[];
  engine.sendCommand=async command=>{commands.push(command);return {ok:true};};
  await engine.queryPobData('<PathOfBuilding2/>',{queryType:'skills',weaponSet:'2'});
  assert.equal(commands.pop().weaponSet,2);
  for (const method of ['simulateBundle','simulateWhatIf']) {
    for (const weaponSet of [1,'2',3]) {
      await engine[method]('<PathOfBuilding2/>',{items:[{...item,weaponSet}]});
      assert.equal(commands.pop().weaponSet,Number(weaponSet));
    }
    for (const request of [{weaponSet:1,items:[{...item,weaponSet:2}]},{items:[{...item,weaponSet:1},{...item,weaponSet:'2'}]},
      ...['II',0,4,true,[2]].map(weaponSet=>({items:[{...item,weaponSet}]}))]) {
      assert.equal((await engine[method]('<PathOfBuilding2/>',request)).ok,false);
      assert.deepEqual(commands,[]);
    }
  }
  const text=formatSimulationResultsForCoach([{ok:true,kind:'query',queryType:'skills',label:'Spark on Set 2',
    requestedWeaponSet:2,measuredWeaponSet:2,skills:[{name:'Spark',measuredWeaponSet:1,dps:98765}]}]);
  assert.match(text,/weapon set mismatch/i);
  assert.doesNotMatch(text,/98765|Spark on Set 2/);
});

test('The simulation schema normalizes one consistent set and rejects invalid or conflicting nested sets',()=>{
  const {isValidCoachSimRequest,planSimPass}=require('../hub/coach-sim-schema');
  for (const request of [{kind:'query',queryType:'skills'},{kind:'query',queryType:'stats'},{kind:'item',...item},
    {kind:'bundle',items:[item]},{kind:'whatif',items:[item]}]) {
    for (const weaponSet of ['II',0,4,true,[2]]) {
      const invalid={...request,weaponSet};
      assert.equal(isValidCoachSimRequest(invalid),false);
      assert.equal(planSimPass(invalid).run.length,0);
      if (request.items) assert.equal(isValidCoachSimRequest({...request,items:[{...item,weaponSet}]}),false);
    }
    const valid=request.items ? {...request,items:[{...item,weaponSet:'2'}]} : {...request,weaponSet:'2'};
    assert.equal(planSimPass(valid).run[0].weaponSet,2);
    if (request.items) assert.equal(planSimPass({...valid,weaponSet:1}).run.length,0);
  }
});

test('A local device clause excludes only its named save before and after catalog access',()=>{
  for (const rules of [matcher,ui]) for (const tail of [
    'Keep Flame local.', 'Keep Flame on this PC.', 'Keep Flame on this computer.',
    'Keep Flame on my machine.', 'Keep Flame on this device.', "Don't send Flame off my PC.",
  ]) {
    const q='Compare my saved builds Storm and Flame. '+tail;
    assert.equal(rules.refusesOffPcData(q),false,q);
    assert.equal(rules.refusesAllSavedBuilds(q),false,q);
    assert.deepEqual(rules.findMentionedSavedBuilds(q,names),['Storm'],q);
  }
});

test('Natural differences and DPS comparisons route only their complete saved operands to Coach',()=>{
  const routing=require('../overlay/renderer/ask-routing');
  const app=fs.readFileSync(path.join(__dirname,'../overlay/renderer/app.js'),'utf8');
  const begin=app.indexOf('function isCharacterBuildQuestion(');
  const catalog=['Storm','DPS','ArdenVale','NoraVale','Comet','Arc','Character','Build'];
  const find=q=>ui.findMentionedSavedBuilds(q,catalog);
  const decide=new Function('globalThis',app.slice(begin,app.indexOf('\n}',begin)+2)+'\nreturn isCharacterBuildQuestion;')({
    POE2_ASK_ROUTING:routing,POE2_BUILD_COACH_BRIDGE:{mentionsSavedBuild:q=>find(q).length>0}});
  for (const [q,expected] of [
    ['What is the difference between my current character and Storm?',['Storm']],
    ['What are the differences between my current build and Storm?',['Storm']],
    ['Compare the DPS of ArdenVale and NoraVale',['ArdenVale','NoraVale']],
    ['Compare DPS between ArdenVale and NoraVale',['ArdenVale','NoraVale']],
  ]) {
    assert.deepEqual(matcher.findMentionedSavedBuilds(q,catalog),expected,q);
    assert.deepEqual(find(q),expected,q);
    for (const math of [false,true]) assert.equal(decide(q,math),true,q);
  }
  assert.deepEqual(find('Compare the DPS of Comet and Arc'),[]);
  assert.deepEqual(find('Compare DPS between ArdenVale Extra and NoraVale'),[]);
});

test('Equipped gem modifiers apply once on the matching set and ignore item-local requirements',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const activeSkill={name:'Elemental Weakness',level:9,enabled:true,isSupport:false,
    requirementsByLevel:[{level:18,reqLevel:78,reqInt:137,reqDex:0,reqStr:0}]};
  const check=(equipped,int,set=1)=>verifyCoachRecommendations({
    build:{characterName:'Hero',level:82,activeWeaponSet:set,stats:{str:90,dex:50,int},equipped,skills:[{activeSkill}]},
    answer:'Raise Elemental Weakness to level 18.'});
  const increased='Equipment and Skill Gems have 25% increased Attribute Requirements';
  const waiver='Skill Gems have no Attribute Requirements';
  for (const item of [{explicitMods:[increased]},{implicitMods:[{text:increased}]},{raw:'Solus Ipse\n'+increased},
    {mods:[increased],explicits:[increased],raw:increased}]) {
    const result=check({Helmet:{name:'Solus Ipse',...item}},150);
    assert.equal(result.blockRecommendations,true);
    assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall' && w.available===150 && w.required===171));
  }
  assert.deepEqual(check({Helmet:{name:'The Vertex',mods:[waiver]}},0).warnings,[]);
  for (const mods of [['Has no Attribute Requirements'],[{text:waiver,enabled:false}]])
    assert.ok(check({Helmet:{mods}},80).warnings.some(w=>w.code==='gem_attribute_shortfall'));
  const weapons={'Weapon 1':{mods:[increased]},'Weapon 1 Swap':{mods:[waiver]}};
  assert.ok(check(weapons,150).warnings.some(w=>w.required===171));
  assert.deepEqual(check(weapons,80,2).warnings,[]);
});

test('Numeric socket grants are never anointments in gear evidence or saved diffs',()=>{
  const {anoints}=require('../hub/coach-anoints');
  const item={name:'Voices',mods:['Allocates 4 Sinister Jewel sockets','{enchant} Allocates 1 Jewel Socket']};
  assert.deepEqual(anoints({anointments:item.mods.slice(0,1)}),[]);
  assert.deepEqual(anoints({...item,enchants:['Allocates Short Temper']}),['Short Temper']);
  const diff=matcher.diffBuildsForCoach({equipped:{'Tree Jewel 1':item}},{equipped:{}},'Storm');
  assert.deepEqual(diff.passives.anoints.added,[]);
});

test('A Comet disabled on every set cannot add a Set 2 requirement to Cast on Critical',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const comet={name:'Comet',enabled:true,level:14,isSupport:false,
    requirementsByLevel:[{level:18,reqLevel:78,reqInt:137,reqDex:0,reqStr:0}]};
  const lookups=[1,2].map(set=>({tool:'get_character_stats',ok:true,data:{characterName:'Hero',measuredWeaponSet:set,
    weaponSetApplied:true,weaponSetCount:2,stats:{str:110,dex:80,int:set===1?150:120}}}));
  for (const sets of [[],undefined]) for (const reversed of [false,true]) {
    const gems=[{...comet,weaponSets:[1]},{...comet,weaponSets:sets}];
    const group={socketGroupIndex:1,weaponSets:[1,2],activeSkill:{name:'Cast on Critical'},
      triggeredSkills:['Comet','Comet'],gems:reversed?gems.reverse():gems};
    const result=verifyCoachRecommendations({build:{characterName:'Hero',level:82,activeWeaponSet:1,skills:[group]},
      lookups,changes:[{kind:'gem_level',gemName:'Comet',targetLevel:18}]});
    if (sets) assert.deepEqual(result.warnings,[]);
    else assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall' && /Weapon Set 2/.test(w.message)));
  }
});

test('Duplicate enabled Spark sockets retain an all-sets-off to enabled change in either order',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const make=sets=>parsePobXml('<PathOfBuilding2><Build level="82" className="Witch"/><Skills><Skill enabled="true">'+
    sets.map(on=>'<Gem nameSpec="Spark" level="14" enabled="true" set1="'+on+'" set2="'+on+'" set3="false"/>').join('')+
    '</Skill></Skills></PathOfBuilding2>');
  for (const order of [[false,true],[true,false]]) {
    const saved=make(order), current=make([true,true]);
    const diff=matcher.diffBuildsForCoach(current,saved,'Storm');
    assert.match(diff.skills.changed.join(' '),/Spark.*disabled on every weapon set.*→.*weapon set 1\/2/i);
    assert.deepEqual(matcher.diffBuildsForCoach(make([...order].reverse()),saved,'Storm').skills.changed,[]);
  }
});

test('Offline Lightning Spear supplies Frenzy spending and Cull The Weak supplies melee hits',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const {buildConditionSatisfactionSummary}=require('../hub/coach-context');
  const build=parsePobXml('<PathOfBuilding2><Build level="82" className="Huntress"/><Skills>'+
    ['Lightning Spear','Cull The Weak'].map(name=>'<Skill><Gem nameSpec="'+name+'"/></Skill>').join('')+
    '</Skills><Tree><Spec nodes="10201,11472"/></Tree></PathOfBuilding2>');
  assert.match(build.skills[0].activeSkill.description,/Consumes a Frenzy Charge/);
  const check=skills=>buildConditionSatisfactionSummary({...build,skills}).map(row=>[row.passive,row.status]).sort();
  const expected=[['Damage if Consumed Frenzy Charge','met_by_build_source'],['Short Temper','met_by_build_source']];
  assert.deepEqual(check(build.skills),expected);
  const compact=build.skills.map(({activeSkill:{name}})=>({activeSkill:{name}}));
  assert.deepEqual(check(compact),expected);
  compact[0].activeSkill.description='Gain a Frenzy Charge.';
  assert.deepEqual(check(compact),expected.map(([name])=>[name,'no_source_found']));
});

test('Measured zero Spirit takes priority over a different weapon set’s skill inventory',()=>{
  const {formatCoachContext}=require('../hub/coach-context');
  const build={activeWeaponSet:1,measuredWeaponSet:2,stats:{weaponSet:2,spiritUnreserved:0},
    spirit:{weaponSet:1,spiritUnreserved:60}};
  const text=formatCoachContext({build,question:'What Spirit is available on weapon set 2?'});
  assert.match(text,/0 unreserved Spirit on Weapon Set 2/);
  assert.doesNotMatch(text,/60 unreserved Spirit/);
});

test('An explicit stats query reports only the verified set’s Spirit while the saved sheet stays on Set 1',()=>{
  const {formatVerifiedCoachSimContext}=require('../hub/coach-context');
  const build={characterName:'Hero',activeWeaponSet:1,stats:{weaponSet:1,spiritUnreserved:60}};
  const query={kind:'query',queryType:'stats',label:'Set 2 stats',weaponSet:2};
  const show=patch=>formatVerifiedCoachSimContext({build,question:'How much Spirit is available on weapon set 2?',
    verifiedRequests:[query],simulationResults:[{...query,ok:true,characterName:'Hero',measuredWeaponSet:2,
      weaponSetApplied:true,stats:{weaponSet:2,spiritUnreserved:0},...patch}]});
  assert.match(show({}),/0 unreserved Spirit on Weapon Set 2/);
  assert.doesNotMatch(show({}),/60 unreserved Spirit/);
  for (const patch of [{measuredWeaponSet:1},{characterName:'Other'},{weaponSetApplied:false},{fallback:true}])
    assert.doesNotMatch(show(patch),/unreserved Spirit on Weapon Set 2/);
});

test('Every supported aspect compares the two complete saved operands in question order',()=>{
  const pair=['ArdenVale','NoraVale'];
  for (const aspect of ['DPS','damage','gear','equipment','items','passives','tree','skills','gems','defenses','survivability','stats']) {
    const catalog=[aspect,...pair.slice().reverse()];
    for (const q of ['Compare the '+aspect+' of ArdenVale and NoraVale','Compare '+aspect+' between ArdenVale and NoraVale',
      'Compare the '+aspect+' of my saved builds ArdenVale and NoraVale']) {
      for (const rules of [ui,matcher]) assert.deepEqual(rules.findMentionedSavedBuilds(q,catalog),pair,q);
      assert.equal(matcher.comparesTwoSaves(q,pair,'Hero'),true,q);
    }
  }
  for (const q of ['Compare my current build with ArdenVale and NoraVale','Compare Hero with ArdenVale and NoraVale'])
    assert.equal(matcher.comparesTwoSaves(q,pair,'Hero'),false);
});

test('Offline Spirit keeps its saved measurement when the selected skill uses another set',()=>{
  const {formatCoachContext}=require('../hub/coach-context');
  const build={activeWeaponSet:2,statsWeaponSet:1,stats:{spiritUnreserved:65},spirit:{spiritUnreserved:65},
    skills:[{activeSkill:{name:'Spark'},weaponSets:[2]}]};
  for (const spiritWeaponSet of [1,undefined]) {
    const text=formatCoachContext({build:{...build,spiritWeaponSet},question:'How much Spirit can I use?'});
    assert.match(text,/65 unreserved Spirit on Weapon Set 1/);
    assert.match(text,/Weapon Set 2 is unmeasured/);
    assert.doesNotMatch(text,/65 unreserved Spirit on Weapon Set 2/);
  }
});

test('Catalog types and tags hydrate the offline attack, melee and charge conditions',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const {buildConditionSatisfactionSummary:check}=require('../hub/coach-context');
  for (const name of ['Rapid Assault','Rake',"Wind Serpent's Fury",'Eviscerate','Sand Scour','Bloodied Blade']) {
    const solo=!['Rapid Assault','Rake'].includes(name);
    const build=parsePobXml('<PathOfBuilding2><Build level="82" className="Huntress"/><Skills>'+
      [name,...(solo?[]:['Lightning Spear'])].map(gem=>'<Skill><Gem nameSpec="'+gem+'"/></Skill>').join('')+
      '</Skills><Tree><Spec nodes="10201,12822"/></Tree></PathOfBuilding2>');
    const gem=build.skills[0].activeSkill;
    assert.ok(gem.tags.includes('Attack') && gem.tags.includes('Melee'),name);
    if (!solo) {
      const {tags}=build.skills[1].activeSkill;
      assert.ok(tags.includes('Attack') && tags.includes('Projectile'));
    }
    for (const skills of [build.skills,build.skills.map(({activeSkill})=>({activeSkill:{name:activeSkill.name,tags:['Physical']}}))]) {
      const met=check({...build,skills}).filter(row=>row.status==='met_by_build_source').map(row=>row.passive);
      for (const node of ['Short Temper','Adaptable Assault']) assert.ok(met.includes(node),name+' / '+node);
    }
  }
});

test('Expend variants identify Frenzy spenders without turning conditions into spending',()=>{
  const {buildConditionSatisfactionSummary:check}=require('../hub/coach-context');
  const status=description=>check({passiveNodes:[10201],skills:[{activeSkill:{name:'Rake',description}}]})[0]?.status;
  for (const verb of ['Consume','Consumes','Consuming','Consumed','Spend','Spends','Spending','Spent','Expend','Expends','Expending','Expended'])
    assert.equal(status(verb+' a Frenzy Charge to strike.'),'met_by_build_source',verb);
  for (const line of ['If you expended a Frenzy Charge Recently, gain Rage.','Cannot expend a Frenzy Charge.','Gain a Frenzy Charge.'])
    assert.equal(status(line),'no_source_found',line);
});

function measuredPlan(int,changes,after={},measuredWeaponSet=1) {
  const before={str:80,dex:100,int,life:2500,energyShield:500,fireRes:75,coldRes:75,lightningRes:75,chaosRes:40};
  const skills=[{name:'Elemental Weakness',socketGroupIndex:1,enabled:true,metric:'DPS',value:300}];
  return {ok:true,source:'pob2',characterName:'Hero',measurementType:changes[0].kind==='gear_swap'?'whole_item':'passives',
    changes,measuredWeaponSet,before,after:{...before,life:2600,...after},skills:{before:skills,after:skills},anointments:{before:[],after:[]}};
}

test('Separate structured passive edits keep the losing set in both orders',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const edit={kind:'passive_remove',nodeName:'Embracing Frost'};
  const build={characterName:'Hero',level:82,activeWeaponSet:1,stats:{int:100,str:80,dex:100}};
  for (const order of [[1,2],[2,1]]) {
    const result=verifyCoachRecommendations({build,answer:'This is a straight upgrade on both weapon sets.',
      changes:order.map(n=>({...edit,weaponSet:String(n)})),
      whatIfResults:[1,2].map(n=>measuredPlan(100,[edit],{coldRes:n===2?35:75},n))});
    assert.equal(result.blockRecommendations,true);
    assert.deepEqual(result.warnings.map(w=>w.code),['net_swap_worse']);
    assert.match(result.warnings[0].message,/Cold Resistance.*Weapon Set 2/);
  }
});

test('Combined replacements use one incoming gem modifier only from the proof or unique name',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const gemName='Elemental Weakness', level={kind:'gem_level',gemName,targetLevel:18};
  const activeSkill={name:gemName,enabled:true,isSupport:false,level:9,
    requirementsByLevel:[{level:18,reqLevel:78,reqInt:137,reqStr:0,reqDex:0}]};
  const increase='Equipment and Skill Gems have 25% increased Attribute Requirements';
  const waiver='Skill Gems have no Attribute Requirements';
  for (const [itemName,int,mod] of [['Solus Ipse',150,increase],['The Vertex',80,waiver]]) {
    for (const source of ['catalog','item','proof']) {
      const change={kind:'gear_swap',slot:'Helmet',itemName:source==='catalog'?itemName:'Fixture Mask',fromName:'Old Helm'};
      const build={characterName:'Hero',level:82,activeWeaponSet:1,stats:{str:80,dex:100,int},
        equipped:{Helmet:{name:change.fromName,mods:[mod===increase?waiver:increase]}},skills:[{socketGroupIndex:1,activeSkill}]};
      const result=verifyCoachRecommendations({build,answer:'Review both changes.',
        changes:[source==='item'?{...change,itemText:'Fixture Mask\n'+mod}:change,level],
        whatIfResults:[measuredPlan(int,[source==='proof'?{...change,explicitMods:[mod]}:change])]});
      const required=source==='item'?137:mod===increase?171:0;
      assert.deepEqual(result.warnings.map(w=>[w.code,w.required,w.available]),
        int<required?[['gem_attribute_shortfall',required,int]]:[],itemName+' / '+source+' '+JSON.stringify(result.warnings));
      assert.equal(result.blockRecommendations,int<required);
    }
  }
});

test('Different helmets cannot occupy the same shared slot on separate sets in either order',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const gemName='Elemental Weakness';
  const build={characterName:'Hero',level:82,activeWeaponSet:1,stats:{str:80,dex:100,int:150},
    equipped:{Helmet:{name:'Old Helm'}},skills:[{socketGroupIndex:1,activeSkill:{name:gemName,level:9,isSupport:false,
      requirementsByLevel:[{level:18,reqLevel:78,reqInt:137,reqStr:0,reqDex:0}]}}]};
  const swap=n=>({kind:'gear_swap',slot:'Helmet',itemName:n===1?'The Vertex':'Solus Ipse',fromName:'Old Helm'});
  for (const order of [[1,2],[2,1]]) {
    const result=verifyCoachRecommendations({build,answer:'Review both sets.',
      changes:order.flatMap(weaponSet=>[{...swap(weaponSet),weaponSet},{kind:'gem_level',gemName,targetLevel:18,weaponSet}]),
      whatIfResults:order.map(n=>measuredPlan(150,[swap(n)],{},n))});
    assert.equal(result.checkedCount,4);
    assert.equal(result.blockRecommendations,true);
    assert.ok(result.warnings.some(w=>w.code==='unstructured_advice' && /same slot/.test(w.message)));
  }
});

test('Both matchers keep the two saved operands of a metric comparison',()=>{
  const pair=['ArdenVale','NoraVale'];
  for (const metric of ['DPS','gear','skills','passives']) for (const join of ['and','vs','vs.','versus']) {
    const q='Compare the '+metric+' of '+pair.join(' '+join+' ');
    for (const reader of [matcher,ui]) assert.deepEqual(reader.findMentionedSavedBuilds(q,[metric,...pair]),pair,q);
    assert.ok(matcher.comparesTwoSaves(q,pair,'Other'),q);
  }
  for (const reader of [matcher,ui]) assert.deepEqual(reader.findMentionedSavedBuilds(
    'Compare the DPS of Spark vs. Arc',['Spark','Arc']),[]);
});

test('Average-only imports show one hit, with no synthetic DPS on either side',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const xml='<PathOfBuilding2><Build level="82" className="Witch"><PlayerStat stat="CombinedAvg" value="3745"/></Build></PathOfBuilding2>';
  const first=parsePobXml(xml);
  const second={stats:{combinedDps:9000,primaryMetricLabel:'Avg Hit',averageDamage:9000}};
  for (const label of [undefined,'NoraVale']) {
    const {text}=matcher.diffBuildsForCoach(second,first,'ArdenVale',label);
    assert.match(text,/Average hit 3745/);
    assert.match(text,/Average hit 9000 \(DPS unknown\)/);
    assert.doesNotMatch(text,/DPS (?:0|3745|9000)\b/);
  }
});

test('The shared ring retains Set 2 evidence when a passive changes only on Set 1',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const ring={kind:'gear_swap',slot:'Ring 1',itemName:'Better Band',fromName:'Old Band'};
  const passive={kind:'passive_add',nodeName:'Embracing Frost',weaponSet:1};
  const build={characterName:'Hero',level:82,activeWeaponSet:1,stats:{int:100,str:80,dex:100},
    equipped:{'Ring 1':{name:'Old Band'}}};
  const check=(changes,whatIfResults)=>verify({build,changes,whatIfResults,answer:'Review this plan.'});
  const first=measuredPlan(100,[ring]), second=measuredPlan(100,[ring],{},2);
  assert.deepEqual(check([ring],[first,second]).warnings,[]);
  const combined={...measuredPlan(100,[ring,passive]),measurementType:'combined'};
  const loss=measuredPlan(100,[ring],{fireRes:35},2);
  for (const receipts of [[combined,loss],[loss,combined]]) {
    const result=check([ring,passive],receipts);
    assert.equal(result.blockRecommendations,true);
    assert.deepEqual(result.warnings.map(row=>row.code),['net_swap_worse']);
    assert.match(result.warnings[0].message,/Fire Resistance.*Weapon Set 2/);
  }
});

test('Measured Adaptive Capability applies to the new gem level in the same plan',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const add={kind:'passive_add',nodeName:'Adaptive Capability'};
  const gem={kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18};
  const proof=measuredPlan(80,[add],{dex:175});
  proof.before.dex=175;
  const build={characterName:'Hero',level:82,activeWeaponSet:1,stats:proof.before,skills:[{socketGroupIndex:1,
    activeSkill:{name:gem.gemName,level:9,requirementsByLevel:[{level:18,reqLevel:78,reqInt:137,reqDex:0,reqStr:0}]}}]};
  for (const answer of ['Review this plan.','Raise Elemental Weakness to level 18.',
    'Allocate Adaptive Capability and raise Elemental Weakness to level 18.']) {
    const result=verify({build,changes:[add,gem],answer,whatIfResults:[proof]});
    assert.deepEqual(result.warnings,[],answer);
    assert.equal(result.blockRecommendations,false);
  }
  assert.ok(verify({build,changes:[gem],whatIfResults:[proof]}).warnings.some(w=>w.code==='gem_attribute_shortfall'));
});

test('A gem in a summary or a clarification must fit the proposed helmet',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const swap={kind:'gear_swap',slot:'Helmet',itemName:'Solus Ipse',fromName:'Old Helm'};
  const proof=measuredPlan(150,[swap]), level='Raise Elemental Weakness to level 18.';
  const build={characterName:'Hero',level:82,activeWeaponSet:1,stats:proof.before,equipped:{Helmet:{name:'Old Helm'}},
    skills:[{socketGroupIndex:1,activeSkill:{name:'Elemental Weakness',level:9,
      requirementsByLevel:[{level:18,reqLevel:78,reqInt:137,reqDex:0,reqStr:0}]}}]};
  for (const extra of [{recommendationSummary:level},{clarifyingQuestions:[{question:level}]}]) {
    const result=verify({build,answer:{answer:'Equip Solus Ipse.',changes:[swap],...extra},whatIfResults:[proof]});
    assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall' && w.required===171 && w.available===150),JSON.stringify(result.warnings));
    assert.equal(result.blockRecommendations,true);
  }
});

test('Trigger tags allow self-use, while linked triggers and pending notes provide no passive evidence',()=>{
  const {buildConditionSatisfactionSummary:check}=require('../hub/coach-context');
  const skill=(name,tags=[])=>({activeSkill:{name,tags,level:20}});
  const spear=skill('Lightning Spear'), rake=skill('Rake');
  const arrows=skill('Ice-Tipped Arrows',['Trigger']), palm=skill('Shattering Palm',['Attack','Melee','Trigger']);
  const status=(skills,id)=>check({activeWeaponSet:1,skills,passiveNodes:[id]})[0].status;
  for (const id of [10201,11472]) {
    assert.equal(status([arrows,rake],id),'met_by_build_source');
    assert.equal(status([{...arrows,triggeredBy:'Cast on Critical Hit'},rake],id),'no_source_found');
  }
  assert.equal(status([spear,palm],12822),'met_by_build_source');
  for (const group of [{...palm,activeSkill:{...palm.activeSkill,triggeredBy:'Cast on Critical Hit'}},
    {...palm,gems:[palm.activeSkill,{name:'Cast on Critical Hit'}]}, {...palm,isMetaGroup:true}])
    assert.equal(status([spear,group],12822),'no_source_found');
  const note={...rake,pendingNoteOnly:true};
  assert.equal(status([spear,note],12822),'no_source_found');
  const before={skills:[spear]}, after={skills:[spear,note]};
  for (const [a,b] of [[before,after],[after,before]]) {
    const diff=matcher.diffBuildsForCoach(a,b,'ArdenVale');
    assert.deepEqual(diff.skills.changed,[]);
    assert.doesNotMatch(diff.text,/Rake/);
  }
});

test('Reading revision 18 keeps saved measurements and clears only missing attribute placeholders',async t=>{
  const electron=require.resolve('electron'), prior=require.cache[electron];
  require.cache[electron]={exports:{}};
  const {Pob2Bridge}=require('../overlay/pob-bridge');
  if (prior) require.cache[electron]=prior; else delete require.cache[electron];
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'coach-legacy-'));
  const bridge=new Pob2Bridge({userDataDir:dir});
  t.after(()=>{bridge.dispose();fs.rmSync(dir,{recursive:true,force:true});});
  const rawXml='<PathOfBuilding2><Build level="82" className="Witch"><PlayerStat stat="Str" value="80"/>'+
    '<PlayerStat stat="Dex" value="100"/><PlayerStat stat="Life" value="2500"/></Build></PathOfBuilding2>';
  const file=bridge.saveBuild({characterName:'ArdenVale',level:82,parserVersion:18,parserRevision:18,rawXml,
    stats:{str:80,dex:175,int:0,life:2600},skills:[],equipped:{}});
  const before=fs.readFileSync(file,'utf8');
  const saved=bridge.readCoachSavedBuild('ArdenVale');
  assert.equal(saved.stats.int,null);
  assert.equal(saved.stats.dex,175);
  assert.equal(saved.stats.life,2600);
  assert.equal(fs.readFileSync(file,'utf8'),before);
});

test('A single set tag cannot hide a regression or a missing measurement for shared equipment',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  for (const slot of ['Ring 1','Ring 2','Amulet','Helmet','Body Armour','Gloves','Boots','Belt',
    'Arm 1','Arm 2','Leg 1','Leg 2','Tree Jewel 9928','Jewel 31','Charm 1','Flask 1',"Prospero's Coin 1"]) {
    const swap={kind:'gear_swap',slot,itemName:'New Piece',fromName:'Old Piece'};
    const first=measuredPlan(150,[swap]), loss=measuredPlan(150,[swap],{fireRes:35},2);
    const build={characterName:'Hero',level:82,activeWeaponSet:1,stats:first.before,equipped:{[slot]:{name:swap.fromName}}};
    const check=(whatIfResults,answer='This is a straight upgrade on both weapon sets.')=>
      verify({build,answer,changes:[{...swap,weaponSet:1}],whatIfResults});
    for (const receipts of [[first,loss],[loss,first]]) {
      const result=check(receipts,'Review this plan.');
      assert.equal(result.blockRecommendations,true,slot);
      assert.ok(result.warnings.some(w=>w.code==='net_swap_worse' && /Fire Resistance.*Weapon Set 2/.test(w.message)),slot);
    }
    assert.ok(check([first]).warnings.some(w=>w.code==='gear_unverified'),slot);
    const known={...build,statsByWeaponSet:{1:first.before,2:loss.before}};
    assert.ok(verify({build:known,answer:'Equip New Piece.',changes:[{...swap,weaponSet:1}],whatIfResults:[first]})
      .warnings.some(w=>w.code==='gear_unverified'),slot);
    assert.deepEqual(check([first,measuredPlan(150,[swap],{},2)]).warnings,[],slot);
  }
});

test('Written replacements supply the requirement rules for every displayed gem recommendation',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const level='Then raise Elemental Weakness to level 18?';
  for (const [itemName,int,required] of [['Solus Ipse',150,171],['The Vertex',80,0],['Rare Helmet',110,137]]) {
    const old=itemName==='Rare Helmet'?{name:'The Vertex',mods:['Skill Gems have no Attribute Requirements']}:{name:'Old Helm'};
    const swap={kind:'gear_swap',slot:'Helmet',itemName,fromName:old.name};
    const proof=measuredPlan(int,[swap]);
    const build={characterName:'Hero',level:82,activeWeaponSet:1,stats:proof.before,equipped:{Helmet:old},
      skills:[{socketGroupIndex:1,activeSkill:{name:'Elemental Weakness',level:9,
        requirementsByLevel:[{level:18,reqLevel:78,reqInt:137,reqDex:0,reqStr:0}]}}]};
    const answer=itemName==='Rare Helmet'?'Replace The Vertex with a rare helmet.':'Equip '+itemName+'.';
    const unmeasured=verify({build,answer:{answer,clarifyingQuestions:[{question:level}]}});
    assert.deepEqual(unmeasured.warnings.filter(w=>w.code==='gem_attribute_shortfall').map(w=>w.required),
      required?[required]:[],answer);
    for (const extra of [{recommendationSummary:level},{clarifyingQuestions:[{question:level}]},
      {clarifyingQuestions:[{question:'Next?',quickReplies:[level]}]}]) {
      const result=verify({build,answer:{answer,...extra},whatIfResults:[proof]});
      assert.equal(result.blockRecommendations,Boolean(required),JSON.stringify(result.warnings));
      assert.deepEqual(result.warnings.map(w=>[w.code,w.required,w.available]),
        required?[['gem_attribute_shortfall',required,int]]:[],answer);
    }
  }
});

test('A repeated level target uses measured post-swap Intelligence, ignoring pending Quick Skill notes',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const {summarizeBuildForAi}=require('../hub/pob-parser');
  const swap={kind:'gear_swap',slot:'Ring 1',itemName:'Better Band',fromName:'Old Band'};
  const proof=measuredPlan(55,[swap],{int:95});
  proof.skills.before[0].name='Spark';
  const build={characterName:'Hero',level:82,mainSkillName:'Spark',activeWeaponSet:1,stats:proof.before,
    equipped:{'Ring 1':{name:'Old Band'}},skills:[{enabled:true,socketGroupIndex:1,activeSkill:{name:'Spark',level:9,
      requirementsByLevel:[{level:18,reqLevel:78,reqInt:90,reqDex:0,reqStr:0}]}},
      {enabled:true,pendingNoteOnly:true,activeSkill:{name:'Rake',level:20,enabled:true}}]};
  const text=summarizeBuildForAi(build,{});
  assert.match(text,/Equipped Skills & Support Gems:[\s\S]*Spark/);
  assert.doesNotMatch(text,/Rake/);
  const level='Raise Spark to level 18.';
  for (const changes of [[],[swap]]) {
    const result=verify({build,changes,answer:'Equip Better Band in Ring 1. '+level,summaries:[level],
      alternatives:[level],whatIfResults:[proof]});
    assert.deepEqual(result.warnings,[]);
    assert.equal(result.postChangeAttributes.int,95);
    assert.equal(result.blockRecommendations,false);
  }
});

test('Catalog comparisons terminate operands and accept a singular saved build followed by a second save',()=>{
  const pair=['ArdenVale','NoraVale'];
  for (const marker of ['my saved builds','my saved build']) for (const join of ['vs','vs.','versus','and'])
    for (const tail of [': which is stronger?','; which is stronger?',' side by side',' head to head',' directly',' overall',' together']) {
      const q='Compare '+marker+' '+pair.join(' '+join+' ')+tail;
      for (const reader of [matcher,ui]) assert.deepEqual(reader.findMentionedSavedBuilds(q,[...pair,'stronger']),pair,q);
      assert.equal(matcher.comparesTwoSaves(q,pair,'ArdenVale'),true,q);
    }
});

test('An XML build without PlayerStat has no measured defenses and preserves real zeros on another save',()=>{
  const {parsePobXml}=require('../hub/pob-parser');
  const build=stats=>parsePobXml('<PathOfBuilding2><Build level="82" className="Monk">'+stats+'</Build></PathOfBuilding2>');
  const empty=build('');
  const prompt=require('../hub/pob-parser').summarizeBuildForAi(empty,{});
  assert.match(prompt,/no saved stats reported/);
  assert.doesNotMatch(prompt,/=(?:null|undefined)|-60%/);
  for (const key of ['life','totalEhp','fireRes','coldRes','lightningRes','chaosRes','combinedDps']) assert.equal(empty.stats[key],null,key);
  const other=build('<PlayerStat stat="FireResist" value="0"/><PlayerStat stat="Life" value="2510"/>');
  const {text}=matcher.diffBuildsForCoach(other,empty,'ArdenVale','NoraVale');
  assert.match(text,/ArdenVale: no saved stats reported/);
  assert.match(text,/NoraVale: .*Life 2510.*Fire res 0%/);
});

test('Warcries and triggered spells give no melee hit, but a self-used Meta strike does',()=>{
  const {buildConditionSatisfactionSummary:check}=require('../hub/coach-context');
  const status=(name,tags,extras={})=>check({activeWeaponSet:1,passiveNodes:[12822],
    skills:[{activeSkill:{name,tags,...extras}}]})[0].status;
  for (const name of ['Intimidate','Ancestral Cry']) {
    assert.equal(status(name,['Attack','Melee','Warcry','Trigger']),'no_source_found');
    assert.equal(status(name,[]),'no_source_found');
  }
  assert.equal(status('Cast on Critical',['Meta','Trigger']),'no_source_found');
  const tags=['Meta','Attack','Melee','Strike'];
  assert.equal(status('Hand of Chayula',tags),'met_by_build_source');
  assert.equal(status('Hand of Chayula',[]),'met_by_build_source');
  assert.equal(status('Hand of Chayula',tags,{triggeredBy:'Cast on Critical'}),'no_source_found');
});

test('Skills and passive assignments require measurements even with empty alternate hands',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const swap={kind:'gear_swap',slot:'Ring 1',itemName:'New Piece',fromName:'Old Piece',weaponSet:1};
  const proof=measuredPlan(150,[swap]);
  for (const evidence of [
    {skills:[{activeSkill:{name:'Spark',weaponSets:[1,2]}}]},
    {skills:[{activeSkill:{name:'Spark'},weaponSets:[1,2]}]},
    {skillGroups:[{gems:[{name:'Spark',weaponSets:[2]}]}]},
    {passiveWeaponSets:{9928:[2]}},{passives:{weaponSetNodes:{2:[9928]}}},
    {allocatedPassives:[{id:9928,weaponSets:[2]}]},
  ]) {
    const build={characterName:'Hero',level:82,activeWeaponSet:1,stats:proof.before,equipped:{'Ring 1':{name:swap.fromName}},...evidence};
    const result=verify({build,changes:[swap],whatIfResults:[proof]});
    assert.ok(result.warnings.some(w=>w.code==='gear_unverified'),JSON.stringify(evidence));
  }
});

test('A lost attribute waiver applies to every field regardless of display order',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const build={characterName:'Hero',level:82,activeWeaponSet:1,stats:{int:110,str:80,dex:100},
    equipped:{Helmet:{name:'The Vertex',mods:['Skill Gems have no Attribute Requirements']}},
    skills:[{socketGroupIndex:1,activeSkill:{name:'Elemental Weakness',level:9,
      requirementsByLevel:[{level:18,reqLevel:78,reqInt:137,reqDex:0,reqStr:0}]}}]};
  const swap='Replace The Vertex with a rare helmet.', gem='Raise Elemental Weakness to level 18.';
  for (const fields of [
    {answer:swap,recommendationSummary:gem},{answer:gem,recommendationSummary:swap},
    {answer:gem,clarifyingQuestions:[{question:swap.slice(0,-1)+'?'}]},
    {answer:swap,clarifyingQuestions:[{question:gem}]},
    {answer:'Review.',recommendationSummary:gem,clarifyingQuestions:[{question:swap}]},
    {answer:'Review.',recommendationSummary:swap,changes:[{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18}]},
  ]) for (const options of [{answer:fields},fields]) {
    const result=verify({build,...options});
    assert.equal(result.blockRecommendations,true);
    assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall' && w.required===137 && w.available===110),
      JSON.stringify({fields,warnings:result.warnings}));
  }
});

test('Repeated singular catalog labels select both saves even when the first character is active',()=>{
  const names=['ArdenVale','NoraVale'];
  for (const join of ['to','with','vs','vs.','versus','against','and']) {
    const q='Compare my saved build ArdenVale '+join+' my saved build NoraVale';
    for (const reader of [matcher,ui]) assert.deepEqual(reader.findMentionedSavedBuilds(q,names),names,q);
    assert.equal(matcher.comparesTwoSaves(q,names,names[0]),true,q);
  }
});

test('Totems operate their socketed attacks, while an independent melee strike still counts',()=>{
  const {buildConditionSatisfactionSummary:check}=require('../hub/coach-context');
  const quake={name:'Earthquake',tags:['Attack','Melee']};
  const totem={name:'Ancestral Warrior Totem',tags:['Totem','Attack','Melee','Meta']};
  const status=skills=>check({activeWeaponSet:1,passiveNodes:[12822],skills})[0].status;
  for (const activeSkill of [totem,quake]) {
    const group={activeSkill,gems:[totem,quake],otherActiveGems:[quake]};
    assert.equal(status([group]),'no_source_found');
    assert.equal(status([group,{activeSkill:{name:'Hand of Chayula',tags:['Attack','Melee','Meta']}}]),'met_by_build_source');
  }
});

test('Named stat queries recognize enabled PoB effects and reject disabled groups and unrelated measurements',()=>{
  const {skillQueryTarget:target}=require('../overlay/renderer/ask-routing');
  const skills=[{activeSkill:{name:'Spark'}},{enabled:false,activeSkill:{name:'Arc'}},{activeSkill:{name:'Arc',enabled:false}}];
  assert.equal(target(skills,'Arc').disabled,true);
  assert.equal(target([{activeSkill:'Arc',gems:[{name:'Arc',enabled:false}]}],'Arc').disabled,true);
  assert.equal(target([{activeSkill:{name:'Arc',weaponSets:[]},gems:[{name:'Arc'}]}],'Arc').disabled,true);
  assert.equal(target([...skills,{activeSkill:{name:'Arc'}}],'Arc').count,1);
  for (const [name,measuredSkill] of [['Skeletal Sniper','Skeletal Sniper Minion'],['Explosive Shot','Load Explosive Shot'],
    ['Explosive Shot','Reload Explosive Shot'],['Shockwave','Shockwave Totem']]) {
    const selection=target([...skills,{activeSkill:{name}}],name);
    assert.equal(selection.count,1);
    assert.ok(selection.matches({measuredSkill}));
    assert.ok(target([{activeSkill:{name:measuredSkill}}],name).matches({measuredSkill:name}));
    assert.ok(!selection.matches({measuredSkill:'Spark'}));
  }
});

test('Partial player stats retain measured zeroes and omit missing defenses from analysis and comparisons',()=>{
  const {parsePobXml,analyzeBuild,summarizeBuildForAi,getEffectiveActResistances}=require('../hub/pob-parser');
  const parse=rows=>parsePobXml('<PathOfBuilding2><Build level="82" className="Monk">'+rows+'</Build></PathOfBuilding2>');
  const partial=parse('<PlayerStat stat="Life" value="2510"/><PlayerStat stat="FireResist" value="73"/>'+
    '<PlayerStat stat="Spirit" value=""/><PlayerStat stat="ChaosResist"/>');
  for (const key of ['totalEhp','energyShield','chaosRes','coldRes','lightningRes','spirit','combinedDps'])
    assert.equal(partial.stats[key],null,key);
  assert.equal(getEffectiveActResistances(partial).coldRes,null);
  const empty=parse(''), analysis=analyzeBuild(partial);
  for (const sheet of [partial,empty]) assert.doesNotMatch(JSON.stringify(analyzeBuild(sheet).bottlenecks),
    /Low Life \+ ES Pool|Low Chaos Resistance|Missing Free Campaign Permanent Spirit|(?:Cold|Lightning) Resistance Uncapped/);
  assert.doesNotMatch(summarizeBuildForAi(partial,analysis),/=(?:null|undefined)|-60%|EHP=0/);
  const {text}=matcher.diffBuildsForCoach(partial,empty,'ArdenVale','NoraVale');
  assert.match(text,/Life 2510, Fire res 73%/);
  assert.doesNotMatch(text,/EHP 0|ES 0|Spirit 0|-60%|Chaos res 0%/);
  const zero=parse('<PlayerStat stat="ChaosResist" value="0"/><PlayerStat stat="Spirit" value="0"/>');
  assert.equal(zero.stats.life,null);
  assert.match(JSON.stringify(analyzeBuild(zero).bottlenecks),/Low Chaos Resistance/);
  assert.match(summarizeBuildForAi(zero,{}),/Chaos 0%/);
});

test('Read-only legacy XML upgrades never restore placeholder defenses',async t=>{
  const electron=require.resolve('electron'), prior=require.cache[electron];
  require.cache[electron]={exports:{}};
  const {Pob2Bridge}=require('../overlay/pob-bridge');
  if (prior) require.cache[electron]=prior; else delete require.cache[electron];
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'coach-legacy-'));
  const bridge=new Pob2Bridge({userDataDir:dir});
  t.after(()=>{bridge.dispose();fs.rmSync(dir,{recursive:true,force:true});});
  for (const partial of [false,true]) {
    const rawXml='<PathOfBuilding2><Build level="82" className="Witch">'+
      (partial?'<PlayerStat stat="Life" value="2510"/><PlayerStat stat="FireResist" value="0"/>':'')+'</Build></PathOfBuilding2>';
    const file=bridge.saveBuild({characterName:'ArdenVale',level:82,parserVersion:18,parserRevision:18,rawXml,
      stats:{totalEhp:0,energyShield:0,spirit:0,fireRes:0,coldRes:-60,lightningRes:-60,chaosRes:0},skills:[],equipped:{}});
    const before=fs.readFileSync(file,'utf8');
    const saved=bridge.readCoachSavedBuild('ArdenVale');
    assert.equal(saved.stats.fireRes,partial?0:null);
    for (const field of ['totalEhp','energyShield','spirit','coldRes','lightningRes','chaosRes']) assert.equal(saved.stats[field],null,field);
    const {text}=matcher.diffBuildsForCoach(saved,{},'Other','ArdenVale');
    assert.doesNotMatch(text,/EHP 0|ES 0|Spirit 0|-60%|Chaos res 0%/);
    assert.equal(fs.readFileSync(file,'utf8'),before);
  }
});

test('Unverified item text and mods cannot waive the measured Better Band shortfall',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const swap={kind:'gear_swap',slot:'Ring 1',itemName:'Better Band',fromName:'Old Band'};
  const gemName='Elemental Weakness', level={kind:'gem_level',gemName,targetLevel:18};
  const activeSkill={name:gemName,level:9,requirementsByLevel:[{level:18,reqLevel:78,reqInt:137,reqStr:0,reqDex:0}]};
  const build={characterName:'Hero',level:82,activeWeaponSet:1,stats:{int:90,str:80,dex:100},
    equipped:{'Ring 1':{name:'Old Band'}},skills:[{socketGroupIndex:1,activeSkill}]};
  const waiver='Skill Gems have no Attribute Requirements';
  for (const extra of [{itemText:waiver},{mods:[waiver]},{item:{mods:[waiver]}},{incomingItem:{itemText:waiver}}]) {
    const check=itemText=>verify({build,changes:[{...swap,...extra},level],answer:'Review the plan.',
      whatIfResults:[measuredPlan(90,[{...swap,itemText}])]});
    const result=check('Better Band\n+100 to maximum Life');
    assert.equal(result.blockRecommendations,true);
    assert.deepEqual(result.warnings.map(w=>[w.code,w.required,w.available]),[['gem_attribute_shortfall',137,90]]);
    assert.deepEqual(check('Better Band\n'+waiver).warnings,[]);
  }
});

test('Shared passive upgrades need a measurement on each active set',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const edit={kind:'passive_add',nodeName:'Avatar of Fire'};
  const build={characterName:'Hero',level:82,activeWeaponSet:1,weaponSetCount:2,stats:{int:100,str:80,dex:100}};
  const check=(sets,changes,answer)=>verify({build,changes,answer,whatIfResults:sets.map(n=>measuredPlan(100,[edit],{},n))});
  for (const answer of ['Allocate Avatar of Fire. This is a straight upgrade on both weapon sets.','Allocate Avatar of Fire.']) {
    for (const changes of [[],[edit]]) {
      const result=check([1],changes,answer);
      assert.equal(result.blockRecommendations,true);
      assert.ok(result.warnings.some(w=>w.code==='passives_unverified'));
      assert.deepEqual(check([1,2],changes,answer).warnings,[]);
    }
  }
  for (const prop of ['weaponSets','weapon_sets']) {
    assert.deepEqual(check([2],[{...edit,[prop]:[2]}],'Review the plan.').warnings,[]);
    assert.equal(check([1],[{...edit,[prop]:[2]}],'Review the plan.').blockRecommendations,true);
  }
});

test('Structured gem levels verify every requested weapon set regardless of spelling',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const gemName='Elemental Weakness';
  const statsByWeaponSet={1:{int:170,str:80,dex:100},2:{int:90,str:80,dex:100}};
  const build={characterName:'Hero',level:82,activeWeaponSet:1,weaponSetCount:2,stats:statsByWeaponSet[1],statsByWeaponSet,
    skills:[{socketGroupIndex:1,activeSkill:{name:gemName,level:9,requirementsByLevel:[{level:18,reqLevel:78,reqInt:137,reqStr:0,reqDex:0}]}}]};
  for (const scope of [{weaponSet:2},{weaponSets:[1,2]},{weapon_sets:[2]},{weaponSet:1,weapon_sets:['2']}]) {
    for (const labAttributes of [undefined,{statsByWeaponSet}]) {
      const result=verify({build,labAttributes,answer:'Review the proposed gem level.',
        changes:[{kind:'gem_level',gemName,targetLevel:18,...scope}]});
      assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall' && w.available===90),JSON.stringify(result));
    }
  }
});

test('An imported Set 3 gem does not unlock a third set for shared gear',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const swap={kind:'gear_swap',slot:'Ring 1',itemName:'Better Band',fromName:'Old Band'};
  const build={characterName:'Hero',level:82,activeWeaponSet:1,weaponSetCount:2,stats:{int:100,str:80,dex:100},
    equipped:{'Ring 1':{name:'Old Band'}},skills:[{socketGroupIndex:2,weaponSets:[3],activeSkill:{name:'Arc'}}]};
  const check=(build,scope={})=>verify({build,answer:'Review this ring.',changes:[{...swap,...scope}],
    whatIfResults:[1,2].map(n=>measuredPlan(100,[swap],{},n))});
  assert.deepEqual(check(build).warnings,[]);
  assert.equal(check({...build,passiveNodes:[50042]}).blockRecommendations,true);
  for (const scope of [{weaponSets:[1,2]},{weapon_sets:[2]}]) {
    const partial={...build,weaponSetCount:undefined,skills:[]};
    assert.equal(verify({build:partial,changes:[{...swap,...scope}],whatIfResults:[measuredPlan(100,[swap])]}).blockRecommendations,true);
  }
});

test('Trigger aliases match the same enabled payload in either duplicate order',()=>{
  const {skillQueryTarget:target}=require('../overlay/renderer/ask-routing');
  for (const [name,short] of [['Cast on Critical','CoC'],['Cast on Freeze','CoF'],['Cast on Shock','CoS'],
    ['Cast on Ignite','CoI'],['Cast on Dodge','CoD'],['Cast when Stunned','CwS'],['Cast on Minion Death','CoMD'],
    ['Cast on Elemental Ailment','CoEA']]) {
    const labels=[name+' → Comet',name+' -> Comet','Comet ('+short+')','Comet ('+name+')'];
    for (const copies of [[false,true],[true,false],[false,false]]) {
      const skills=[{activeSkill:{name},displayLabel:labels[0],triggeredSkills:['Comet'],gems:copies.map(enabled=>({name:'Comet',enabled}))}];
      for (const query of [...labels,'Comet']) {
        const choice=target(skills,query);
        assert.equal(choice.disabled,!copies.includes(true),query);
        assert.equal(choice.count,Number(copies.includes(true)),query);
        if (choice.count) for (const measuredSkill of labels) assert.ok(choice.matches({measuredSkill}),query+' / '+measuredSkill);
        assert.ok(!choice.matches({measuredSkill:'Spark'}));
      }
    }
  }
  assert.equal(target([{activeSkill:{name:'Spark'}}],'Arc').missing,true);
});

test('Explicit playstyle memory sends the preference and the full reason',()=>{
  const {operationFromExplicitText}=require('../hub/coach-habit-command');
  const {formatMandatoryMemoryBlock,applyCoachHabitCorrection}=require('../hub/coach-memory');
  const action=operationFromExplicitText('Remember I keep playstyle no dodge rolling because of wrist pain');
  const memory=applyCoachHabitCorrection({characterName:'Hero'},action,{characterId:'Hero',playerConfirmed:true});
  assert.match(formatMandatoryMemoryBlock(memory),/no dodge rolling because of wrist pain/);
});

test('Question-style comparisons keep the two exact saves and never match two skill names',()=>{
  const pair=['ArdenVale','NoraVale'];
  for (const q of ['Which of my saved builds has more DPS, ArdenVale or NoraVale?',
    'Is ArdenVale or NoraVale stronger?', 'Is ArdenVale or NoraVale better for bosses?']) {
    for (const reader of [matcher,ui]) assert.deepEqual(reader.findMentionedSavedBuilds(q,['Hero','DPS',...pair]),pair);
    assert.ok(matcher.comparesTwoSaves(q,pair,'Hero'));
  }
  assert.deepEqual(matcher.findMentionedSavedBuilds('Is Spark or Arc stronger?',['Spark','Arc']),[]);
  assert.equal(matcher.missingSavedTarget('Compare my saved builds ArdenVale and NoraVal',pair),'NoraVal');
});

test('Target comparison preserves reported zeroes and does not invent missing XML stats',()=>{
  const {diffCurrentVsTargetBuild,parsePobXml}=require('../hub/pob-parser');
  const partial=parsePobXml('<PathOfBuilding2><Build level="82" className="Monk"><PlayerStat stat="Life" value="2500"/></Build></PathOfBuilding2>');
  const known={...partial,stats:{life:2450,energyShield:0,totalEhp:3000,spirit:0,combinedDps:999}};
  const line=diffCurrentVsTargetBuild(partial,known);
  assert.match(line,/DPS (?:—|unknown) -> Target DPS 999.*EHP — -> Target 3000.*Life\+ES — -> Target 2450.*Spirit — -> Target 0/);
  assert.doesNotMatch(diffCurrentVsTargetBuild(known,partial),/Target (?:DPS )?0\b|null%/);
});

test('Only the tree can limit a refund to one set, and all-set claims need both measurements',()=>{
  const {verifyCoachRecommendations:verify}=require('../hub/coach-action-verifier');
  const build={characterName:'Hero',activeWeaponSet:1,weaponSetCount:2,stats:{int:100,str:80,dex:100}};
  for (const nodeName of ['Melding','Embracing Frost']) {
    const refund={kind:'passive_remove',nodeName,nodeId:'11'};
    const add={kind:'passive_add',nodeName:'Ingenuity'};
    const check=(changes,edits,tree={},answer='This is a straight upgrade on both weapon sets.')=>{
      const second=measuredPlan(100,edits,nodeName==='Melding'?{energyShield:500}:{coldRes:35},2);
      if (nodeName==='Melding') second.before.energyShield=700;
      const first=measuredPlan(100,edits);
      if (edits.length>1) first.measurementType=second.measurementType='combined';
      return verify({build:{...build,...tree},changes,answer,whatIfResults:[first,second]}).warnings;
    };
    for (const tag of [{},{weaponSet:1},{weaponSets:[1]},{weapon_sets:[1]}]) {
      for (const kind of ['passive_remove','passive_refund','passive_unallocate']) {
        for (const answer of ['Review this plan.','This is a straight upgrade on both weapon sets.']) {
          const result=check([{...refund,...tag,kind}],[refund],{},answer);
          assert.deepEqual(result.map(w=>w.code),['net_swap_worse']);
          assert.match(result[0].message,/Weapon Set 2/);
          assert.match(result[0].message,nodeName==='Melding'?/Energy Shield/:/Cold Resistance/);
        }
      }
      const swap={kind:'passive_swap',fromNodeName:nodeName,toNodeName:'Ingenuity',...tag};
      assert.deepEqual(check([swap],[refund,add]).map(w=>w.code),['net_swap_worse']);
      assert.deepEqual(check([{...add,...tag}],[add]).map(w=>w.code),['net_swap_worse']);
    }
    const incomplete=verify({build,answer:'Review this plan.',changes:[{...refund,weaponSet:1}],
      whatIfResults:[measuredPlan(100,[refund])]});
    assert.ok(incomplete.warnings.some(w=>w.code==='passives_unverified'));
    // A scoped addition does not hide a shared refund in a partial export.
    const scopedAdd={...add,weaponSet:1};
    const mixed=verify({build:{...build,weaponSetCount:undefined},answer:'Review this plan.',
      changes:[{...refund,weaponSet:1},scopedAdd],whatIfResults:[
        {...measuredPlan(100,[refund,scopedAdd]),measurementType:'combined'},
        measuredPlan(100,[refund],{coldRes:35},2)]});
    assert.deepEqual(mixed.warnings.map(w=>w.code),['net_swap_worse']);
    for (const tree of [{passiveWeaponSets:{11:[1]}},{weaponSetNodes:{1:[11]}},
        {allocatedPassives:[{id:11,name:nodeName,weaponSet:1}]},{passives:{passiveNodes:[{id:11,name:nodeName,weaponSets:[1]}]}}]) {
      assert.deepEqual(check([{...refund,weaponSet:2}],[refund],tree,'Review this plan.'),[]);
      assert.deepEqual(check([{...refund,weaponSet:1}],[refund],tree).map(w=>w.code),['net_swap_worse']);
    }
  }
});

test('Repeated saved labels retain missing operands and which-build questions stay on the two saves',()=>{
  const pair=['ArdenVale','NoraVale'];
  const questions=['to','with','and','vs','vs.','versus','against'].map(join=>
    'Compare my saved build ArdenVale '+join+' the saved build NoraVale');
  questions.push('My saved build ArdenVale against my saved build NoraVale');
  for (const prefix of ['saved build','saved builds','my saved build','the saved builds','of my saved builds'])
    questions.push('Which '+prefix+' has more DPS, ArdenVale or NoraVale?');
  for (const rules of [matcher,ui]) {
    for (const question of questions) {
      assert.equal(rules.missingSavedTarget(question,pair),'',question);
      assert.equal(rules.missingSavedTarget(question,[pair[0]]),pair[1],question);
      assert.equal(rules.missingSavedTarget(question,[pair[1]]),pair[0],question);
      assert.equal(rules.missingSavedTarget(question,[]),pair[0],question);
      assert.deepEqual(rules.findMentionedSavedBuilds(question,pair),pair);
      assert.ok(rules.comparesTwoSaves(question,pair,'Hero'),question);
    }
    const q='Compare my saved builds ArdenVale and NoraVale. ';
    for (const refusal of ['Do not send my active build.',"Don’t share my active character",'Never upload my current build','Do not send my build.'])
      assert.ok(rules.refusesOffPcData(q+refusal),refusal);
    const only=q+'Do not send my saved build SecretSave.';
    assert.equal(rules.refusesOffPcData(only),false);
    assert.deepEqual(rules.findMentionedSavedBuilds(only,[...pair,'SecretSave']),pair);
  }
});
