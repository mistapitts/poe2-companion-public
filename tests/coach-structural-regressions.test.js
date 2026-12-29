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
    validSims:actions.map(([, ,request])=>request),turnBuild:{rawXml:'<PathOfBuilding2/>'},turnChar:'Hero',turnScenario:{},
    passStartedAt:Date.now(),SIM_PASS_LIMIT_MS:60000,turnPlaystyle:{},campCtx:{},liveLevel:80,measuredLiveLevel:80,
    pobAvailable:true,turnShopperPlan:{},turnSelectedSkillGroups:[],isTurnStale:()=>false,
    resolveSimItems:sr=>({items:sr.items,single:sr}),resolveSimGroupIndex:()=>1,resolveSimSkillTargets:()=>[],
    simSchema:{normalizeQueryType:value=>value,normalizeKind:value=>value},readSimProblems:()=>({}),
    hasSimProblems:()=>false,summarizeSimForReceipt:(_,row)=>row.error,
  };
  const execute=new Function(...Object.keys(context),'api','return (async()=>{ const allSimResults=[], verifiedSims=[], shareCodes=[]; let latestShareCode; '+
    loop+'; return {allSimResults,verifiedSims,shareCodes,latestShareCode}; })()');
  const bad=['II',4,0,-1,1.5,'02',true,[2]].map(weaponSet=>({...actions[0][2],weaponSet,label:'Set '+weaponSet}));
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
