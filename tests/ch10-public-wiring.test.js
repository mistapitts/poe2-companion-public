'use strict';
require('./helpers/isolated-env');

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createLocalHubServer}=require('../hub/server');
const {councilNeedsNuance}=require('../hub/ai');
const {openHero,openPage,savedBuild,pobXml,logText,login,enter,levelUp}=require('./helpers/renderer-page');

const privateFixture='DO_NOT_SEND_TEST_TEXT';
const savedName='Fixture_Lightning_Spear';
const build={
  characterName:'Fixture Ritualist',level:82,className:'Huntress',ascendClassName:'Ritualist',
  mainSkillName:'Lightning Spear', stats:{life:2480,fireRes:75,coldRes:75,lightningRes:75,chaosRes:40,int:75,str:112,dex:165},
  equipped:{
    'Weapon 1':{name:'Fixture Spear',explicitMods:['108% increased Physical Damage']},
    'Ring 1':{name:'Fixture Ring',explicitMods:['+10 to all Attributes']},
    Amulet:{name:'Strugglescream',explicitMods:['Allocates Fixture A','Allocates Fixture B','Allocates Fixture C']},
  },
  skills:[{socketGroupIndex:1,activeSkill:{name:'Elemental Weakness',level:9,isSupport:false,
    requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:90}]}}],
  passives:{allocatedCount:2,nodeIds:[1001,1002]},
};
const sampleAnswer={answer:'Keep testing your current setup.',simRequests:[]};
const apiSettings={aiMode:'api',aiProvider:'gemini',apiKeys:{gemini:'synthetic-api-key'},aiModels:{gemini:'gemini-4-neon'}};
const reply=(answer)=>({ok:true,edition:'public',answer,simRequests:[],modelLabel:'Fixture model'});
const recordedBundle={schemaVersion:1,kind:'build_coach_bug_report',character:{level:82,int:75,name:privateFixture},checks:[],lookups:[],changes:[]};

async function makeHub(t,{response=sampleAnswer,catalog=[savedName],extraSettings={},savedSnapshot}={}) {
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'poe2-coach-wire-fixture-'));
  const token='fixture-loopback-only';
  const lookedUp=[];
  const catalogReads=[];
  const calls=[];
  const {server}=createLocalHubServer({
    dataDir,localAuthToken:token,watchAnswers:false,isLegalAccepted:()=>true,
    pobService:{
      listCoachSavedBuilds:()=>{catalogReads.push(true); return catalog;},
      readCoachSavedBuild:name=>{
        lookedUp.push(name);
        if (savedSnapshot) return savedSnapshot(name);
        return {...build,characterName:name,rawXml:privateFixture,privateUrl:'https://example.test/'+privateFixture,
          equipped:{...build.equipped,'Weapon 1':{name:'Fixture Spear',explicitMods:['212% increased Physical Damage']}}};
      },
      getCharacterSnapshot:()=>assert.fail('An automatic comparison must not call the ordinary loader'),
    },
    fetchImpl:async(url,init={})=>{
      assert.match(String(url),/^https:\/\/generativelanguage\.googleapis\.com\//,'No provider except the synthetic model fixture');
      const body=JSON.parse(init.body || '{}');
      calls.push(body);
      return new Response(JSON.stringify({candidates:[{content:{parts:[{text:JSON.stringify(typeof response==='function'?response(calls.length):response)}]},finishReason:'STOP'}]}),
        {headers:{'content-type':'application/json'}});
    },
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{ await new Promise(resolve=>server.close(resolve)); fs.rmSync(dataDir,{recursive:true,force:true}); });
  const base='http://127.0.0.1:'+server.address().port;
  const post=(sub,body,{authorized=true}={})=>fetch(base+sub,{method:'POST',
    headers:{'content-type':'application/json',...(authorized?{'x-poe2-local-token':token}:{})},body:JSON.stringify(body)});
  const configured=await post('/api/settings',{...apiSettings,...extraSettings});
  assert.equal(configured.status,200);
  const ask=async question=>{const result=await post('/api/build/chat',{build,...question}); assert.equal(result.status,200); return result.json();};
  return {calls,lookedUp,catalogReads,post,ask,base};
}

test('A local data veto prevents even catalog reads and metric names cannot expand a comparison',async t=>{
  const hub=await makeHub(t,{catalog:['Storm','Storm for Maps','Life','Mana']});
  const question='Compare my current build with my saved build Storm';
  await hub.ask({question:question+". Don't send any of my data off my PC.",savedBuildNames:['Storm']});
  assert.deepEqual(hub.catalogReads,[]);
  assert.deepEqual(hub.lookedUp,[]);
  assert.deepEqual(hub.calls,[]);
  const direct=await hub.post('/api/ask',{question});
  assert.equal(direct.status,200);
  assert.equal(hub.calls.at(-1).tools,undefined);
  await hub.ask({question:question+' for Maps',savedBuildNames:['Storm']});
  await hub.ask({question:"Compare my gear with Storm, especially life and mana. Don't share my other builds."});
  assert.deepEqual(hub.lookedUp,['Storm for Maps','Storm']);
  for (const question of ['Search the web for Spark was an example, not a request. How much Life do I have?',
    'Search the web for Spark in a future turn.']) {
    await hub.ask({question,webSearch:false});
    assert.equal(hub.calls.at(-1).tools,undefined);
  }
});

test('an authenticated mention loads only the matching read-only saved snapshot and sends only the compact diff',async t=>{
  const hub=await makeHub(t);
  const idle=await hub.ask({question:'Can I improve my current character?'});
  assert.equal(idle.ok,true);
  assert.deepEqual(hub.lookedUp,[]);
  const question='Compare my current character with fixture lightning spear.';
  const result=await hub.ask({question,savedBuildNames:[savedName,'../../private']});
  assert.deepEqual(hub.lookedUp,[savedName]);
  const prompt=JSON.stringify(hub.calls.at(-1));
  assert.match(prompt,/\[Saved Build Comparison\]/);
  assert.match(prompt,/212% increased Physical Damage.*108% increased Physical Damage/);
  assert.match(prompt,/Unchanged from Fixture_Lightning_Spear/);
  assert.doesNotMatch(prompt,/DO_NOT_SEND_TEST_TEXT|privateUrl|rawXml|example\.test/);
  assert.equal(result.actualExecutionMode,'solo_auto_council_off');
  assert.equal(result.nuanceDetected,true);
  const denied=await hub.post('/api/build/chat',{build,question},{authorized:false});
  assert.equal(denied.status,403);
  assert.deepEqual(hub.lookedUp,[savedName]);
});

const rc23CurrentSkillQuestions=['How do I scale Spark?','How do I scale Spark on my build?',
  'Should I keep Spark on Weapon Set 2?','Should I use Spark instead of Arc?','Should I change from Spark to Arc?','How does Spark do against bosses?'];
const rc23SavedSkillQuestions=['Compare my build with my saved build Spark.','Compare with my saved Spark build.',
  'Can you review my previous Spark build?'];

test('RC23 a current skill question never opens the saved catalog or attaches an unrelated Spark save',async t=>{
  const {findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  const hub=await makeHub(t,{catalog:['Spark']});
  for (const question of rc23CurrentSkillQuestions) {
    assert.deepEqual(findMentionedSavedBuilds(question,['Spark']),[],question);
    // A stale or forged client hint cannot authorize the desktop to read a save.
    await hub.ask({question,savedBuildNames:['Spark']});
    assert.doesNotMatch(JSON.stringify(hub.calls.at(-1)),/\[Saved Build Comparison\]|212% increased Physical Damage/,question);
    assert.equal((await hub.post('/api/build/ask',{build,question,savedBuildNames:['Spark']})).status,200,question);
    assert.doesNotMatch(JSON.stringify(hub.calls.at(-1)),/\[Saved Build Comparison\]|212% increased Physical Damage/,question);
  }
  assert.deepEqual(hub.catalogReads,[]);
  assert.deepEqual(hub.lookedUp,[]);
  for (const question of rc23SavedSkillQuestions) {
    assert.deepEqual(findMentionedSavedBuilds(question,['Spark']),['Spark'],question);
    await hub.ask({question});
    assert.match(JSON.stringify(hub.calls.at(-1)),/\[Saved Build Comparison\].*212% increased Physical Damage/,question);
  }
  assert.deepEqual(hub.lookedUp,rc23SavedSkillQuestions.map(()=> 'Spark'));
});

test('saved-name ambiguity and path-shaped mentions never trigger a snapshot read',async t=>{
  const hub=await makeHub(t,{catalog:[savedName,'Fixture-Lightning-Spear']});
  await hub.ask({question:'Compare fixture lightning spear and ../Fixture_Lightning_Spear.',savedBuildNames:[savedName]});
  assert.deepEqual(hub.lookedUp,[]);
  assert.doesNotMatch(JSON.stringify(hub.calls.at(-1)),/\[Saved Build Comparison\]/);
});

test('high-level curse and unmeasured anoint swap have immediate plain-English warnings; the debug report is redacted',async t=>{
  const hub=await makeHub(t,{response:{
    answer:"Raise Elemental Weakness to level 18. Replace Strugglescream with Hinekora's Sight.",
    changes:[{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18},{kind:'gear_swap',slot:'Amulet',itemName:"Hinekora's Sight"}],
  }});
  const result=await hub.ask({question:'How can I improve my character?',
    characterMemory:{mechanicNotes:[{topic:'Fixture only',observation:privateFixture,verifiedScope:'local_player_note'}]}});
  assert.ok(result.verificationWarnings.some(row=>row.code==='gem_attribute_shortfall'&&row.available===75&&row.required===90));
  assert.ok(result.verificationWarnings.some(row=>row.code==='gear_unverified'));
  assert.match(result.answer,/Check before making these changes/);
  assert.match(result.answer,/Fixture A/);
  assert.doesNotMatch(JSON.stringify(result.coachBugBundle),/Ritualist|Elemental|Hinekora|FIXTURE|DO_NOT_SEND_TEST_TEXT/i);
  assert.doesNotMatch(JSON.stringify(hub.calls.at(-1)),/DO_NOT_SEND_TEST_TEXT/);
});

test('Coach grounding stays off unless this turn opts in and the configured provider allows it',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  await hub.ask({question:'Compare my old build and Frenzy setup.'});
  assert.equal(hub.calls.at(-1).tools,undefined);
  await hub.ask({question:'Check online for the official patch notes on the current curse rules.'});
  assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
  await hub.ask({question:"Please don't check the patch notes; answer from my local build."});
  assert.equal(hub.calls.at(-1).tools,undefined);
  await hub.ask({question:'Is anything different?',webSearch:true});
  assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
});

test('nuance is only a classification, never permission for another model or proof the Council ran',async t=>{
  for (const word of ['weapon swap','weapon set','frenzy','boss','feels worse','lost damage','compare','old build','saved build',
    'multi-slot','spirit','crowd control','playfeel','archetype']) assert.equal(councilNeedsNuance('Please check '+word),true);
  assert.equal(councilNeedsNuance('What is my current level?'),false);
  const hub=await makeHub(t);
  const result=await hub.ask({question:'Is this boss setup good?',useCouncil:false,characterMemory:{coreProfile:{targetContent:'leveling'}}});
  assert.equal(hub.calls.length,1);
  assert.equal(result.actualExecutionMode,'solo_auto_council_off');
  assert.equal(result.councilUsed,false);
  assert.equal(result.staleCharacterGoal.code,'STALE_CHARACTER_GOAL');
  const normal=await hub.ask({question:'What is my current level?',characterMemory:{coreProfile:{targetContent:'mapping'}}});
  assert.equal(normal.actualExecutionMode,'solo');
  assert.equal(normal.staleCharacterGoal,undefined);
});

const byText=(page,label)=>page.all('button').find(button=>button.textContent.trim()===label);
const trusted=async(page,node)=>{assert.ok(node); node.dispatch('click',{isTrusted:true}); await page.idle();};
async function ask(page,text) {
  await page.type('build-ask-input',text);
  await page.click('build-ask-send-btn');
}
const settings={aiMode:'api',aiProvider:'gemini',apiKeys:{gemini:'synthetic-ui-key'}};

test('The first Ask drawer comparison goes directly to Build Coach with the exact catalog hint',async t=>{
  const page=await openHero(t,{subTab:'coach',settings,builds:['Hero','Storm','Storm for Maps'].map(name=>savedBuild(name)),
    answers:{'POST /api/build/chat':reply('Review the comparison.')}});
  await page.receive('overlay:open-drawer',{tab:'ask'});
  const question='Compare my current build with my saved build Storm';
  await page.type('ask-input',question);
  await page.click('ask-send-btn');
  assert.deepEqual(page.sent('POST /api/ask'),[]);
  const body=page.sent('POST /api/build/chat').at(-1);
  assert.equal(body.question,question);
  assert.deepEqual(body.savedBuildNames,['Storm']);
  assert.notEqual(body.webSearch,true);
});

test('RC23 the Build Coach and Ask AI renderer send saved-build hints only for an explicit reference',async t=>{
  const page=await openHero(t,{subTab:'coach',settings,builds:[savedBuild('Hero'),savedBuild('Spark')],
    answers:{'POST /api/build/chat':reply('Keep testing your current setup.')}});
  const sent=()=>page.sent('POST /api/build/chat');
  async function checkQuestion(send,question,names) {
    const count=sent().length;
    await send(question);
    assert.equal(sent().length,count+1,question);
    const body=sent().at(-1);
    assert.equal(body.question,question);
    assert.deepEqual(body.savedBuildNames ?? [],names,question);
  }
  for (const question of rc23CurrentSkillQuestions) await checkQuestion(text=>ask(page,text),question,[]);
  await checkQuestion(text=>ask(page,text),rc23SavedSkillQuestions[0],['Spark']);
  await page.receive('overlay:open-drawer',{tab:'ask'});
  const askInDrawer=async text=>{
    await page.type('ask-input',text);
    await page.click('ask-send-btn');
  };
  // A clear current-build question enters Ask AI's Coach mode before shorter skill-only turns.
  for (const index of [1,0,2]) await checkQuestion(askInDrawer,rc23CurrentSkillQuestions[index],[]);
  await checkQuestion(askInDrawer,rc23SavedSkillQuestions[1],['Spark']);
});

test('the renderer offers an explicit same-question Council rerun without replaying attachments or changing the toggle',async t=>{
  let count=0;
  const page=await openHero(t,{subTab:'coach',settings,answers:{
    'POST /api/build/chat':()=>++count===1?{...reply('Current answer.'),actualExecutionMode:'solo_auto_council_off',nuanceDetected:true}:reply('Council reply.'),
  }});
  assert.equal(page.el('build-council-enabled-chk').checked,false);
  await ask(page,'Compare my old build against this boss.');
  assert.match(page.text('build-coach-thread'),/Tricky build question.*Answered by Fixture model alone/);
  const button=byText(page,'Run Model Council Now');
  button.dispatch('click',{isTrusted:false});
  await page.idle();
  assert.equal(page.sent('POST /api/build/chat').length,1);
  await trusted(page,button);
  const [,again]=page.sent('POST /api/build/chat');
  assert.equal(again.useCouncil,true);
  assert.equal(again.question,'Compare my old build against this boss.');
  assert.deepEqual(again.attachments,[]);
  assert.deepEqual(again.screenshots,[]);
  assert.equal(page.el('build-council-enabled-chk').checked,false);
});

test('the three correction actions persist one habit, keep mechanics on this PC, and copy only the approved report fields',async t=>{
  const page=await openHero(t,{subTab:'coach',settings,answers:{
    'POST /api/build/chat':{...reply('Try checking your setup.'),coachBugBundle:recordedBundle},
  }});
  await ask(page,'How could I improve?');
  await trusted(page,byText(page,'Correct this'));
  await trusted(page,byText(page,'Remember my playstyle (this character)'));
  page.all('.coach-correction-fields textarea')[0].value='I use Spark while repositioning.';
  page.all('.coach-correction-fields input')[0].value='Spark';
  await trusted(page,byText(page,'Save for this character'));
  const memory=page.app.pobBridge.loadCharacterMemory('Hero');
  assert.ok(memory.habitNotes.some(row=>row.entityKind==='skill'&&row.entityName==='Spark'));
  if (!page.all('.coach-correction-fields')[0]) await trusted(page,byText(page,'Correct this'));
  await trusted(page,byText(page,'Note a game mechanic I verified (this PC only)'));
  page.all('.coach-correction-fields input')[0].value='Fixture observation';
  page.all('.coach-correction-fields textarea')[0].value=privateFixture;
  await trusted(page,byText(page,'Save on this PC'));
  const notes=JSON.parse(page.storage.get('poe2_coach_local_mechanic_notes_v1'));
  assert.equal(notes[0].verifiedScope,'local_player_note');
  assert.equal(notes[0].observation,privateFixture);
  assert.match(page.el('build-coach-thread').textContent,/Player-observed mechanic notes.*this PC only/i);
  assert.ok(page.all('.coach-pc-mechanics li').some(row=>row.textContent.includes(privateFixture)));
  assert.doesNotMatch(JSON.stringify(page.sent('POST /api/build/chat')),/DO_NOT_SEND_TEST_TEXT/);
  await trusted(page,byText(page,'Flag wrong advice (save redacted report)'));
  await trusted(page,byText(page,'Copy redacted report'));
  assert.match(page.text('build-coach-thread'),/Redacted report copied/);
  const copied=page.sent('overlay:copy-clipboard');
  assert.equal(copied.length,1);
  assert.match(JSON.stringify(copied),/build_coach_bug_report/);
  assert.doesNotMatch(JSON.stringify(copied),/DO_NOT_SEND_TEST_TEXT/);
  await ask(page,'Review my build again.');
  const next=page.sent('POST /api/build/chat').at(-1);
  assert.ok(next.characterMemory.habitNotes.some(row=>row.entityName==='Spark'));
  assert.doesNotMatch(JSON.stringify(next),/DO_NOT_SEND_TEST_TEXT|mechanicNotes|Player-observed mechanic notes/);
});

test('a stale goal offers a local choice and waits for an explicit click before the guarded save',async t=>{
  const page=await openHero(t,{subTab:'coach',settings,
    beforeOpen:app=>app.pobBridge.saveCharacterMemory('Hero',{coreProfile:{targetContent:'leveling',intakeCompleted:true}}),
    answers:{'POST /api/build/chat':{...reply('Ready when you are.'),
      staleCharacterGoal:{code:'STALE_CHARACTER_GOAL',level:82,currentGoal:'leveling'}}},
  });
  assert.match(page.text('build-coach-stale-goal'),/still has a leveling goal/);
  await ask(page,'What should I work on?');
  assert.match(page.text('build-coach-stale-goal'),/still has a leveling goal/);
  assert.equal(page.app.pobBridge.loadCharacterMemory('Hero').coreProfile.targetContent,'leveling');
  await trusted(page,byText(page,'Bossing'));
  assert.equal(page.app.pobBridge.loadCharacterMemory('Hero').coreProfile.targetContent,'bossing');
  assert.equal(page.visible('build-coach-stale-goal'),false);
});


test('the real desktop catalog resolves a natural reference to its canonical save without any saved-build writes',async t=>{
  const oldName='Fixture_Lightning_Spear';
  const page=await openHero(t,{subTab:'coach',
    builds:[savedBuild('Hero'),savedBuild(oldName,{build:{parserVersion:1,rawXml:'<private-test-xml/>',
      stats:{combinedDps:21000,totalEhp:5100,life:1500,energyShield:330,coldRes:0,int:80,token:321},
      equipped:{'Weapon 1':{name:'Fixture Spear',explicitMods:['212% increased Physical Damage']}},
      passiveNodes:['1001','1002'],passiveNodeCount:2}})]});
  const bridge=page.app.pobBridge;
  const diskSnapshot=()=>fs.readdirSync(bridge.buildsDir).sort().map(name=>{
    const file=path.join(bridge.buildsDir,name);
    const stat=fs.lstatSync(file);
    return [name,stat.mtimeMs,stat.isFile()?fs.readFileSync(file,'utf8'):null];
  });
  const before=diskSnapshot();
  const {findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  const [name]=findMentionedSavedBuilds('Compare this with fixture lightning spear.',bridge.listCoachSavedBuilds());
  assert.equal(name,oldName);
  const older=bridge.readCoachSavedBuild(name);
  assert.equal(older.characterName,oldName);
  assert.deepEqual(older.stats,{combinedDps:21000,totalEhp:5100,life:1500,energyShield:330,coldRes:0,int:80});
  assert.deepEqual(older.equipped['Weapon 1'].explicitMods,['212% increased Physical Damage']);
  assert.deepEqual(older.passives.nodeIds,['1001','1002']);
  assert.ok(!Object.hasOwn(older,'rawXml'));
  assert.doesNotMatch(JSON.stringify(older),/private-test-xml|metadata|token/);
  assert.equal(bridge.readCoachSavedBuild('fixture lightning spear'),null,'The reader only accepts a canonical label; the matcher owns alias resolution.');
  for (const value of ['../'+oldName,'C:\\'+oldName,'file:///'+oldName,oldName+'.json','/tmp/'+oldName]) {
    assert.equal(bridge.readCoachSavedBuild(value),null,value);
  }
  assert.deepEqual(diskSnapshot(),before,'Reading an old-format save must not claim, migrate or rewrite it.');

  // Two actual files whose labels normalize alike make either alias unsafe.
  const variant='Fixture-Lightning-Spear';
  fs.writeFileSync(path.join(bridge.buildsDir,variant+'.json'),JSON.stringify({characterName:variant,equipped:{},skills:[]}));
  const ambiguousBefore=diskSnapshot();
  assert.deepEqual(findMentionedSavedBuilds('Compare fixture lightning spear.',bridge.listCoachSavedBuilds()),[]);
  assert.equal(bridge.readCoachSavedBuild(oldName),null);
  assert.equal(bridge.readCoachSavedBuild(variant),null);
  assert.deepEqual(diskSnapshot(),ambiguousBefore);
});

test('the desktop Hub can compare a real saved snapshot using the existing Coach route, with no raw XML in the provider fixture',async t=>{
  const page=await openHero(t,{subTab:'coach',
    settings:{aiMode:'api',aiProvider:'openrouter',apiKeys:{openrouter:'fixture-provider-key'}},
    ai:[sampleAnswer],
    builds:[savedBuild('Hero',{build:{equipped:{'Weapon 1':{name:'Fixture Spear',explicitMods:['108% increased Physical Damage']}}}}),
      savedBuild(savedName,{build:{rawXml:pobXml({name:savedName}).replace('</PathOfBuilding2>','<!-- DO_NOT_SEND_TEST_TEXT --></PathOfBuilding2>'),equipped:{
        'Weapon 1':{name:'Fixture Spear',explicitMods:['212% increased Physical Damage']}}}})],
  });
  await ask(page,'Compare my current setup with fixture lightning spear.');
  const prompt=page.prompts.at(-1);
  assert.ok(prompt,'The actual desktop route must send a mocked answer request.');
  assert.match(prompt,/\[Saved Build Comparison\]/);
  assert.match(prompt,/212% increased Physical Damage . 108% increased Physical Damage/);
  assert.doesNotMatch(prompt,/DO_NOT_SEND_TEST_TEXT|<PathOfBuilding2/);
});

test('the desktop reader never follows a linked file or accepts a mismatched owner',async t=>{
  const page=await openHero(t,{subTab:'coach'});
  const bridge=page.app.pobBridge, folder=bridge.buildsDir;
  const falseLabel='Fixture_Not_Owner';
  fs.writeFileSync(path.join(folder,falseLabel+'.json'),JSON.stringify({characterName:'Fixture_Owner',equipped:{},skills:[]}));
  assert.ok(!bridge.listCoachSavedBuilds().includes(falseLabel));
  assert.equal(bridge.readCoachSavedBuild(falseLabel),null);
  await t.test('hard-link guard where supported',sub=>{
    const linked='Fixture_Linked_Save';
    const other=path.join(folder,'..','fixture-external-save.json');
    const candidate=path.join(folder,linked+'.json');
    fs.writeFileSync(other,JSON.stringify({characterName:linked,equipped:{},skills:[]}));
    try { fs.linkSync(other,candidate); } catch(error) {
      if (!['EPERM','ENOSYS','EACCES','EXDEV','ENOTSUP'].includes(error.code)) throw error;
      sub.skip('This fixture volume does not support links'); return;
    }
    const before=fs.readFileSync(other,'utf8');
    assert.ok(!bridge.listCoachSavedBuilds().includes(linked));
    assert.equal(bridge.readCoachSavedBuild(linked),null);
    assert.equal(fs.readFileSync(other,'utf8'),before);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// RC1 audit findings, through the real Hub and the real overlay page
// ---------------------------------------------------------------------------------------------------------------
const {parsePobXml}=require('../hub/pob-parser');
const promptOf=call=>call.contents.flatMap(row=>row.parts).map(part=>part.text || '').join('\n');
const codesOf=result=>result.verificationWarnings.map(row=>row.code);
/** One question whose first reply asks for calculations, and the follow-up with the results of the desktop. */
async function askWithSims(t,{simRequests,simulationResults,answer,changes=[],own=build,change={},pobLab}) {
  const hub=await makeHub(t,{response:call=>call===1?{answer:'',simRequests}:{answer,changes,simRequests:[]}});
  const question='What should I change on this character?';
  const first=await hub.ask({build:own,question,...(pobLab?{pobLab}:{})});
  assert.ok(first.simFollowupToken);
  const result=await hub.ask({build:own,question,simRound:1,isSimFollowup:true,simFollowupToken:first.simFollowupToken,simulationResults,...(pobLab?{pobLab}:{}),...change});
  return {result,prompt:promptOf(hub.calls.at(-1))};
}

test('Set 2 requests and measured swap slots prove the same whole item through the Hub',async t=>{
  const aliases=[['Main Hand',1],['Wand',1],['Weapon 1',1],['Off Hand',2],['Shield',2],['Weapon 2',2]];
  for (const [slot,hand] of aliases) for (const activeWeaponSet of [1,2]) {
    const target='Weapon '+hand+' Swap';
    const own={...proofBuild,activeWeaponSet,equipped:{...proofBuild.equipped,[target]:{name:'Old Item'}}};
    const change={kind:'gear_swap',slot:target,itemName:'Test Item',fromItemName:'Old Item'};
    const request={kind:'whatif',label:'Test replacement',slot,weaponSet:'2',itemText:'Rarity: RARE\nTest Item\n'+(hand===1?'Wand':'Shield')};
    const proof=planProof({label:request.label,measurementType:'whole_item',measuredWeaponSet:2,weaponSetApplied:true,
      changes:[change],before:{...own.stats,weaponSet:2},after:{...own.stats,weaponSet:2,fireRes:20}});
    const {result}=await askWithSims(t,{own,answer:'Use Test Item.',changes:[{...change,slot,weaponSet:2}],
      simRequests:[request],simulationResults:[proof]});
    assert.ok(result.verificationWarnings.some(w=>w.code==='net_swap_worse' && /Fire Resistance/.test(w.message)),
      slot+JSON.stringify(result.verificationWarnings));
  }
});

test('RC2-01 an explicit refusal sends no search tool, whatever else the question says',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const question of ['Do not verify this online','Please check my build without searching the web','Check the patch notes, but offline only.']) {
    await hub.ask({question,webSearch:false});
    assert.equal(hub.calls.at(-1).tools,undefined,question);
  }
  await hub.ask({question:'Please check my build without searching the web',webSearch:true});
  assert.equal(hub.calls.at(-1).tools,undefined,'The written refusal also wins over the box');
  await hub.ask({question:"Don't check my old build, only this one.",webSearch:true});
  assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],'This is no refusal of the web');
});

const gearXml=(name,roll)=>pobXml({name}).replace(/<Items[\s\S]*<\/Items>/,()=>{
  const items=[['Weapon 1',`Rarity: RARE\nFixture Pike\nHardwood Spear\n--------\nItem Level: 70\n${roll}% increased Physical Damage`],
    ...['Amulet','Belt','Helmet','Ring 1','Ring 2'].map(slot=>[slot,`Rarity: RARE\nFixture ${slot}\nIron Crown\n--------\nItem Level: 70\n+20 to maximum Life`]),
    ['Flask 2',"Rarity: UNIQUE\nLavianga's Spirits\nUltimate Mana Flask\n--------\nItem Level: 60\n50% increased Amount Recovered"]];
  return '<Items activeItemSet="1">'+items.map(([,text],i)=>`<Item id="${i+1}">${text}</Item>`).join('')+
    '<ItemSet id="1">'+items.map(([slot],i)=>`<Slot name="${slot}" itemId="${i+1}"/>`).join('')+'</ItemSet></Items>';
});
const imported=(name,roll)=>({...parsePobXml(gearXml(name,roll),{overrideCharacterName:name}),importSource:'pob2'});

test('RC2-02 RC2-03 two imports with the same gear and flask differ only in the weapon that got worse',async t=>{
  const page=await openHero(t,{subTab:'coach',settings:{aiMode:'api',aiProvider:'openrouter',apiKeys:{openrouter:'fixture-provider-key'}},ai:[sampleAnswer],
    builds:[imported('Hero',108),imported(savedName,212)]});
  const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.deepEqual(saved.flasks.map(row=>[row.slot,row.name]),[['Flask 2',"Lavianga's Spirits"]]);
  assert.equal(saved.equipmentComplete,true);
  await ask(page,'Compare my current setup with fixture lightning spear.');
  const comparison=page.prompts.at(-1).split('[Saved Build Comparison]')[1];
  assert.match(comparison,/Gear: Weapon 1: Fixture Pike → Fixture Pike \(Physical Damage roll: 212% increased Physical Damage → 108% increased Physical Damage\)\./);
  assert.match(comparison,/flasks: Flask 2: Lavianga's Spirits/);
  assert.doesNotMatch(comparison,/Flask 2: empty|\nFlasks:|(?:Amulet|Belt|Helmet|Ring \d): Fixture [^;]*→/);
});

test('RC2-03 a malformed flask row makes the saved gear incomplete instead of disappearing',async t=>{
  const broken={...imported(savedName,212)};
  broken.flasks=[...broken.flasks,{slot:'Flask 1',name:'<b>x</b>'},{slot:'Pocket',name:'Fixture'}];
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),broken]});
  const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.deepEqual([saved.flasks.length,saved.equipmentComplete],[1,false]);
});

const proofBuild={...build,stats:{...build.stats,energyShield:500}};
const proofRequest={kind:'whatif',label:'Swap the shield node',removeNodeNames:['Fixture Shield Node']};
const passiveChange={kind:'passive_remove',nodeName:'Fixture Shield Node'};
const planProof=(more={})=>{
  const skills=[{name:'Elemental Weakness',socketGroupIndex:1,enabled:true,metric:'dps',value:10}];
  return {ok:true,kind:'whatif',label:'Swap the shield node',characterName:build.characterName,source:'pob2',measurementType:'passives',changes:[passiveChange],
    before:proofBuild.stats,after:{...proofBuild.stats,energyShield:250},anointments:{before:[],after:[]},skills:{before:skills,after:skills},...more};
};
const planAnswer={answer:'Unallocate Fixture Shield Node.',changes:[passiveChange],own:proofBuild,simRequests:[proofRequest]};

test('RC2-05 a complete measurement the Hub asked for shows what the plan costs, in the answer and in the report',async t=>{
  const {result}=await askWithSims(t,{...planAnswer,simulationResults:[planProof()]});
  assert.deepEqual(codesOf(result),['net_swap_worse']);
  assert.match(result.answer,/gives up Energy Shield/);
  assert.ok(result.coachBugBundle.checks.some(row=>row.code==='net_swap_worse'));
  assert.deepEqual(result.coachBugBundle.lookups,[{tool:'run_pob_whatif',status:'returned'}]);
});

test('RC2-05 forged, mismatched, incomplete and unrequested measurements stay unverified',async t=>{
  const cases={
    'another label':[planProof({label:'Another check'})],
    'another character':[planProof({characterName:'Somebody Else'})],
    'no character':[planProof({characterName:undefined})],
    'another change than requested':[planProof({changes:[{kind:'passive_remove',nodeName:'Another Node'}]})],
    'not from PoB2':[planProof({source:'model'})],
    'no measurement type':[planProof({measurementType:undefined})],
    'no skills':[planProof({skills:undefined})],
    'no anoints':[planProof({anointments:{before:[]}})],
    'not everything applied':[planProof({partiallyApplied:true})],
    'not run':[{...planProof(),ok:false,notRun:true}],
    'one result too many':[planProof(),planProof()],
  };
  for (const [name,simulationResults] of Object.entries(cases)) {
    const {result}=await askWithSims(t,{...planAnswer,simulationResults});
    assert.deepEqual(codesOf(result),['passives_unverified','unstructured_advice'],name);
  }
  const mixed=await askWithSims(t,{...planAnswer,simRequests:[{...proofRequest,configOverrides:{conditionHitMeleeRecently:true}}],simulationResults:[planProof()]});
  assert.deepEqual(codesOf(mixed.result),['passives_unverified','unstructured_advice'],'A measurement under other combat settings');
  const hub=await makeHub(t,{response:planAnswer});
  assert.deepEqual(codesOf(await hub.ask({build:proofBuild,question:'What now?',simulationResults:[planProof()]})),['passives_unverified','unstructured_advice'],'Nothing was requested');
});

test('RC2-05 a measured item swap has to be the requested slot and item',async t=>{
  const swap={kind:'gear_swap',slot:'Ring 1',itemName:'Better Band',fromItemName:'Fixture Ring'};
  const request={kind:'whatif',label:'Ring',slot:'Ring 1',itemText:'Rarity: RARE\nBetter Band\nIron Ring'};
  const run=async(itemText,slot='Ring 1')=>codesOf((await askWithSims(t,{own:proofBuild,answer:'Use Better Band.',changes:[swap],simRequests:[{...request,itemText,slot}],
    simulationResults:[planProof({label:'Ring',measurementType:'whole_item',changes:[swap]})]})).result);
  assert.deepEqual(await run(request.itemText),['net_swap_worse']);
  assert.deepEqual(await run('Rarity: RARE\nAnother Band\nIron Ring'),['gear_unverified','unstructured_advice']);
  assert.deepEqual(await run(request.itemText,'Ring 2'),['gear_unverified','unstructured_advice']);
});

const allocatedNodes=Array.from({length:129},(_,i)=>({id:String(20000+i),name:i?'Fixture passive '+i:'Crystal Elixir',type:i?'Normal':'Notable',allocated:true,
  stats:[i?'10% increased Fire Damage':'20% increased Damage if you have used a Flask in the past 8 seconds']}));
const flaskBuild={...build,passives:undefined,flasks:[{slot:'Flask 2',name:"Lavianga's Spirits",type:'mana',active:true}]};

test('RC2-06 all 129 allocated passives and the flask they depend on reach the provider',async t=>{
  const simRequests=[{kind:'query',label:'My tree',queryType:'passives',allocatedOnly:true},{kind:'query',label:'My stats',queryType:'stats'}];
  const simulationResults=[{ok:true,kind:'query',label:'My tree',queryType:'nodes',query:'',matchCount:129,results:allocatedNodes},
    {ok:true,kind:'query',label:'My stats',queryType:'stats',stats:{spiritUnreserved:45},flasks:flaskBuild.flasks}];
  for (const own of [flaskBuild,{...flaskBuild,flasks:[]}]) {
    const {prompt}=await askWithSims(t,{own,simRequests,simulationResults,answer:'Keep it.'});
    assert.doesNotMatch(prompt,/15 of 129/);
    assert.match(prompt,/129 allocated: Crystal Elixir/);
    assert.match(prompt,/Fixture passive 128/);
    assert.match(prompt.split('[Verified Build Coach Lessons]')[1],/Crystal Elixir — disputed_check_needed: Lavianga's Spirits counts for this wording/);
  }
  const lessons=async(change)=>(await askWithSims(t,{own:flaskBuild,simRequests:[simRequests[0]],simulationResults:[{...simulationResults[0],...change}],answer:'Keep it.'}))
    .prompt.split('[Verified Build Coach Lessons]')[1] || '';
  for (const change of [{label:'Another lookup'},{characterName:'Somebody Else'},{queryType:'gems'},{ok:false},{results:allocatedNodes.map(row=>({...row,allocated:false}))}]) {
    assert.doesNotMatch(await lessons(change),/Crystal Elixir — /,JSON.stringify(change).slice(0,60));
  }
});

test('RC2-06 the desktop reads the whole tree when the AI asks for the allocated passives',async t=>{
  const page=await openHero(t,{subTab:'coach',settings:{aiMode:'api',aiProvider:'openrouter',apiKeys:{openrouter:'fixture-provider-key'}},
    ai:[{answer:'',simRequests:[{kind:'query',label:'My tree',queryType:'nodes',allocatedOnly:true,limit:15}]},sampleAnswer],
    answers:{'pob:engine-query':({limit})=>({ok:true,queryType:'nodes',query:'',matchCount:129,results:allocatedNodes.slice(0,limit)})}});
  await ask(page,'Which of my passives do nothing?');
  assert.match(page.prompts.at(-1),/129 allocated: Crystal Elixir/);
});

// ---- Replies of the player's own agent ----
const agentFolder=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'poe2-coach-agent-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); return dir;};
const agentPage=t=>openHero(t,{subTab:'coach',settings:{aiMode:'agent-inbox',checkLocalKbFirst:false,agentInboxDir:agentFolder(t)}});
const helmetAdvice='Replace your helmet with a Fixture Crown. '+privateFixture;
async function agentReplies(page,deliver) {
  const seen=page.events.length;
  await deliver();
  await page.app.waitFor(()=>page.events.slice(seen).includes('agent:answer'),'the reply to arrive');
  await page.idle();
}
const coachReply=page=>page.app.pobBridge.loadCharacterMemory('Hero').chatMessages.find(row=>row.role==='assistant'&&!row.pendingLocalAgent);

test('RC2-07 RC2-11 an agent reply is verified, and its three corrections work',async t=>{
  const page=await agentPage(t);
  const inbox=page.app.agentInbox;
  await ask(page,'How could I improve?');
  const [question]=inbox.listQuestions({feature:'buildCoach'});
  const hero=page.app.pobBridge.loadBuild?.('Hero');
  assert.doesNotMatch(JSON.stringify(question),/coachVerification|requirementsByLevel/,'question.json stays as it was');
  const kept=fs.readFileSync(path.join(question.questionDir,'coach-verification.json'),'utf8');
  assert.match(kept,/Old Crown/);
  assert.doesNotMatch(kept,/rawXml|PathOfBuilding2|token|apiKey/i);
  await agentReplies(page,()=>inbox.recordAnswer(question.id,{answer:helmetAdvice,agentName:'Codex'}));
  assert.match(page.text('build-coach-thread'),/Replace your helmet.*Check before making these changes.*not identified in a measured item comparison/);
  const stored=coachReply(page);
  assert.equal(stored.forChar,'Hero');
  assert.ok(stored.forImportedAt);
  if (hero?.importedAt) assert.equal(stored.forImportedAt,hero.importedAt);
  assert.deepEqual(stored.coachBugBundle.checks,[{code:'unstructured_advice'}]);

  await trusted(page,byText(page,'Correct this'));
  await trusted(page,byText(page,'Remember my playstyle (this character)'));
  page.all('.coach-correction-fields textarea')[0].value='I avoid bosses because my gear is weak.';
  await trusted(page,byText(page,'Save for this character'));
  const [habit]=page.app.pobBridge.loadCharacterMemory('Hero').habitNotes;
  assert.deepEqual([habit.entityKind,habit.status,habit.rationale],['playstyle','active','I avoid bosses because my gear is weak.']);

  if (!page.all('.coach-correction-fields')[0]) await trusted(page,byText(page,'Correct this'));
  await trusted(page,byText(page,'Flag wrong advice (save redacted report)'));
  await trusted(page,byText(page,'Copy redacted report'));
  const [copied]=page.sent('overlay:copy-clipboard');
  assert.match(JSON.stringify(copied),/build_coach_bug_report.*unstructured_advice/);
  assert.doesNotMatch(JSON.stringify(copied),/DO_NOT_SEND_TEST_TEXT|Hero|Crown/);
});

test('RC2-07 answer files are verified like posted answers, once, and also after a restart of the inbox',async t=>{
  const {AgentInboxManager}=require('../hub/agent-inbox');
  const {captureCoachVerification}=require('../hub/coach-agent-verification');
  const inboxDir=agentFolder(t), options={inboxDir,dataDir:agentFolder(t)};
  const secretBuild={...build,importedAt:'2026-12-27T10:00:00.000Z',rawXml:privateFixture,sessionToken:privateFixture};
  const make=()=>new AgentInboxManager(options).createQuestion({feature:'buildCoach',question:'Question: What now?',characterName:build.characterName,
    coachVerification:captureCoachVerification({build:secretBuild})});
  const advice='Drop Ring 1 and raise Elemental Weakness to level 18.';
  for (const [extension,body] of [['json',JSON.stringify({answer:advice})],['md',advice]]) {
    const question=make();
    assert.doesNotMatch(fs.readFileSync(path.join(question.questionDir,'coach-verification.json'),'utf8'),/DO_NOT_SEND_TEST_TEXT/);
    fs.writeFileSync(path.join(inboxDir,'answers',question.id+'.'+extension),body);
    const inbox=new AgentInboxManager(options);
    const [record]=inbox.scanAnswersFolder();
    assert.deepEqual(record.coachBugBundle.checks.map(row=>row.code),['gear_unverified','gem_attribute_shortfall','gem_plan_unverified']);
    assert.equal(record.coachBugBundle.checks[1].available,65);
    assert.deepEqual([record.characterName,record.importedAt],[build.characterName,secretBuild.importedAt]);
    assert.deepEqual(inbox.scanAnswersFolder(),[]);
    // Sent again, plain or as delivered: still the same answer.
    for (const answer of [advice,record.answer]) assert.equal(inbox.recordAnswer(question.id,{answer}).answerRevision,1);
    assert.equal(record.answer.split('Check before making these changes').length,2);
  }
  // Without the kept build nothing counts as verified.
  const lost=make();
  fs.rmSync(path.join(lost.questionDir,'coach-verification.json'));
  assert.match(new AgentInboxManager(options).recordAnswer(lost.id,{answer:'Replace your helmet.'}).answer,/Check before making these changes/);
});

test('RC2-07 the HTTP answer route returns the verified record, and listed changes are checked',async t=>{
  const hub=await makeHub(t,{extraSettings:{aiMode:'agent-inbox',agentInboxDir:agentFolder(t)}});
  const queued=await hub.ask({question:'What should I change?'});
  const response=await hub.post(`/api/agent/questions/${queued.pendingQuestionId}/answer`,{answer:'Here is my plan.',changes:[{kind:'passive_add',nodeName:'Chaos Inoculation'}]});
  const {answer}=await response.json();
  assert.deepEqual(answer.coachBugBundle.checks,[{code:'passives_unverified'}]);
  assert.match(answer.answer,/^Here is my plan\.\n\n\*\*Check before making these changes\*\*/);
});

test('RC2-11 the correction form saves "because" notes for provider answers as well',async t=>{
  const page=await openHero(t,{subTab:'coach',settings,answers:{'POST /api/build/chat':reply('Try a boss.')}});
  await ask(page,'What next?');
  await trusted(page,byText(page,'Correct this'));
  await trusted(page,byText(page,'Remember my playstyle (this character)'));
  const words='I keep my distance because of slow dodges, because my gear is weak and because bosses hit hard.';
  page.all('.coach-correction-fields textarea')[0].value=words;
  await trusted(page,byText(page,'Save for this character'));
  assert.equal(page.app.pobBridge.loadCharacterMemory('Hero').habitNotes.find(row=>row.entityKind==='playstyle').rationale,words);
});

// ---------------------------------------------------------------------------------------------------------------
// RC2 audit findings
// ---------------------------------------------------------------------------------------------------------------
// Recorded from pob_worker.lua with a real Path of Building 2: a ring swap that costs 250 of 500 Energy Shield. Only the nested
// "defense" tables are left out.
const workerResponse={"after":{"accuracy":662,"ailmentThreshold":665,"armour":0,"armourToEle":0,"averageDamage":413.4,"blockChance":0,"chaosImmune":false,"chaosInoculation":false,"chaosMaxHit":2075,"chaosRes":0,"chaosResMax":75,"coldMaxHit":1667,"coldRes":-32,"coldResMax":75,"combinedDps":921.3,"critChance":9,"critMulti":220,"deflectChance":0,"deflectEffect":40,"dex":7,"energyShield":250,"esLeech":0,"esRecharge":31.3,"esRechargeDelay":4,"esRegen":0,"evadeChance":0,"evasion":7,"fireMaxHit":2157,"fireRes":-2,"fireResMax":75,"fullDps":0,"hitChance":100,"int":55,"life":1330,"lifeLeech":0,"lifeRegen":0,"lightningMaxHit":1401,"lightningRes":-57,"lightningResMax":75,"mana":620,"manaCost":62,"manaCostPerSec":138.2,"manaLeech":0,"manaRegen":18.5,"moveSpeedPct":-3,"netManaRegen":-119.7,"physMaxHit":2200,"primaryMetricLabel":"DPS","projectileEvadeChance":0,"speed":2.2,"spirit":61,"spiritUnreserved":-39,"str":62,"stunThreshold":1330,"totalDotDps":0,"totalDps":921.3,"totalEhp":1694,"ward":0,"wardRegen":0},"anointments":{"after":["Honed Blade"],"before":["Honed Blade"]},"appliedItemCount":1,"before":{"accuracy":662,"ailmentThreshold":635,"armour":0,"armourToEle":0,"averageDamage":413.4,"blockChance":0,"chaosImmune":false,"chaosInoculation":false,"chaosMaxHit":2140,"chaosRes":0,"chaosResMax":75,"coldMaxHit":1811,"coldRes":-32,"coldResMax":75,"combinedDps":921.3,"critChance":9,"critMulti":220,"deflectChance":0,"deflectEffect":40,"dex":7,"energyShield":500,"esLeech":0,"esRecharge":62.5,"esRechargeDelay":4,"esRegen":0,"evadeChance":0,"evasion":7,"fireMaxHit":2343,"fireRes":-2,"fireResMax":75,"fullDps":0,"hitChance":100,"int":55,"life":1270,"lifeLeech":0,"lifeRegen":0,"lightningMaxHit":1522,"lightningRes":-57,"lightningResMax":75,"mana":620,"manaCost":62,"manaCostPerSec":138.2,"manaLeech":0,"manaRegen":18.5,"moveSpeedPct":-3,"netManaRegen":-119.7,"physMaxHit":2390,"primaryMetricLabel":"DPS","projectileEvadeChance":0,"speed":2.2,"spirit":61,"spiritUnreserved":-39,"str":62,"stunThreshold":1270,"totalDotDps":0,"totalDps":921.3,"totalEhp":1777,"ward":0,"wardRegen":0},"changes":[{"fromName":"Res Ring","itemName":"Better Band","kind":"gear_swap","remove":false,"slot":"Ring 1"}],"characterName":"Fixture Ritualist","dpsDeltaPct":0,"dpsMetricLabel":"DPS","ehpDeltaPct":-4.7,"esDelta":-250,"failedItemCount":0,"fromZero":false,"lifeDelta":60,"lostSkills":[],"lostTriggers":[],"manaDelta":0,"manaSustainDelta":{"costAfter":62,"costBefore":62,"costDiff":0,"netAfter":-119.7,"netBefore":-119.7,"regenAfter":18.5,"regenBefore":18.5},"measurementType":"whole_item","notApplied":false,"notes":["Equip Ring 1: Better Band, Gold Ring"],"offhandCleared":false,"ok":true,"partiallyApplied":false,"perSkill":[{"absDelta":0,"after":921.3,"before":921.3,"dpsDeltaPct":0,"fromZero":false,"metricLabel":"DPS","shortName":"Spark","skillName":"Spark","socketGroupIndex":1}],"remainingSkills":["Cast on Critical","Comet","Elemental Storm","Orb of Storms","Spark"],"removedSkillGroups":[],"resDeltas":{"chaos":0,"cold":0,"fire":0,"lightning":0},"skills":{"after":[{"enabled":true,"metric":"DPS","name":"Spark","socketGroupIndex":1,"value":921.3},{"enabled":true,"metric":"DPS","name":"Orb of Storms","socketGroupIndex":2,"value":601.1},{"enabled":true,"metric":"DPS","name":"Cast on Critical","socketGroupIndex":3,"value":0},{"enabled":true,"metric":"Avg Hit","name":"Comet","socketGroupIndex":3,"value":2013.3},{"enabled":true,"metric":"DPS","name":"Elemental Storm","socketGroupIndex":4,"value":0}],"before":[{"enabled":true,"metric":"DPS","name":"Spark","socketGroupIndex":1,"value":921.3},{"enabled":true,"metric":"DPS","name":"Orb of Storms","socketGroupIndex":2,"value":601.1},{"enabled":true,"metric":"DPS","name":"Cast on Critical","socketGroupIndex":3,"value":0},{"enabled":true,"metric":"Avg Hit","name":"Comet","socketGroupIndex":3,"value":2013.3},{"enabled":true,"metric":"DPS","name":"Elemental Storm","socketGroupIndex":4,"value":0}]},"slots":["Ring 1"],"source":"pob2","unapplied":[],"unrecognizedMods":[],"warnings":[]};
const workerBuild={characterName:'Fixture Ritualist',level:90,stats:{str:62,dex:7,int:55,energyShield:500,life:1270},
  equipped:{'Ring 1':{name:'Res Ring',baseType:'Gold Ring'},Amulet:{name:'Test Amulet',mods:['Allocates Honed Blade']}},
  skills:[['Spark'],['Orb of Storms'],['Cast on Critical',['Comet']],['Elemental Storm']].map(([name,triggeredSkills=[]],i)=>({socketGroupIndex:i+1,enabled:true,activeSkill:{name,isSupport:false},triggeredSkills}))};
const ringRequest={kind:'whatif',label:'Better ring',slot:'Ring 1',itemText:'Rarity: RARE\nBetter Band\nGold Ring\nItem Level: 80\n+60 to maximum Life'};
const ringPlan={own:workerBuild,answer:'Equip Better Band in Ring 1.',changes:[{kind:'gear_swap',slot:'Ring 1',itemName:'Better Band'}],simRequests:[ringRequest]};

test('RC3-01 what the desktop worker really returns proves that a swap halves the Energy Shield',async t=>{
  // Through the engine wrapper, as the desktop does it.
  const {Pob2HeadlessEngine}=require('../overlay/pob-engine');
  const engine=new Pob2HeadlessEngine();
  engine.sendCommand=async command=>{ assert.equal(command.cmd,'SIMULATE_WHATIF'); return structuredClone(workerResponse); };
  const measured=await engine.simulateWhatIf('<PathOfBuilding2/>',{...ringRequest,characterName:'Fixture Ritualist'});
  assert.deepEqual(measured,workerResponse,'Nothing of the proof is lost or added on the way');
  const row=more=>({...measured,...more,kind:'whatif',label:'Better ring'});
  const {result}=await askWithSims(t,{...ringPlan,simulationResults:[row()]});
  assert.deepEqual(codesOf(result),['net_swap_worse']);
  assert.match(result.answer,/Check before making these changes[\s\S]*gives up Energy Shield/);
  assert.deepEqual(result.coachBugBundle.checks,[{code:'net_swap_worse'}]);
  for (const [name,more] of Object.entries({
    'left something out':{partiallyApplied:true},'not applied':{notApplied:true},'an item failed':{failedItemCount:1},'an unread modifier':{unrecognizedMods:['x']},
    'another item':{changes:[{...workerResponse.changes[0],itemName:'Other Band'}]},'something else came off too':{changes:[...workerResponse.changes,{kind:'gear_swap',slot:'Weapon 2',fromName:'Shield',remove:true}]},
    'another character':{characterName:'Somebody Else'},'no proof':{source:undefined,changes:undefined,skills:undefined,anointments:undefined,measurementType:undefined},
  })) assert.deepEqual(codesOf((await askWithSims(t,{...ringPlan,simulationResults:[row(more)]})).result),['gear_unverified'],name);
});

test('RC3-02 freshly measured attributes beat the imported ones',async t=>{
  const own={...build,stats:{...build.stats,int:100}};
  const simRequests=[{kind:'query',label:'My stats',queryType:'stats'}];
  const row={ok:true,kind:'query',label:'My stats',queryType:'stats',stats:{str:112,dex:165,int:65}};
  const plan={own,simRequests,answer:'Raise Elemental Weakness to level 18.',changes:[{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18}]};
  const {result}=await askWithSims(t,{...plan,simulationResults:[row]});
  assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',65,90]]);
  assert.deepEqual(result.coachBugBundle.lookups,[{tool:'get_character_stats',status:'returned'}]);
  for (const more of [{label:'Other'},{characterName:'Somebody Else'},{ok:false},{queryType:'skills'},{stats:null}]) {
    assert.deepEqual(codesOf((await askWithSims(t,{...plan,simulationResults:[{...row,...more}]})).result),[],JSON.stringify(more));
  }
});

test('RC3-03 naming the web is no consent, and a written refusal beats the ticked box',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const toolsFor=async(question,webSearch)=>{ await hub.ask({question,webSearch}); return hub.calls.at(-1).tools; };
  assert.equal(await toolsFor('Can I use this build online?',false),undefined);
  assert.equal(await toolsFor('I use the web version of Path of Building. Why did my damage fall?',false),undefined);
  assert.equal(await toolsFor('Do not look anything up. Just use my build.',true),undefined);
  assert.deepEqual(await toolsFor('Can I use this build online?',true),[{google_search:{}}],'The box is consent');
  assert.deepEqual(await toolsFor('Look up online how this boss works.',false),[{google_search:{}}]);
});

test('RC3-05 a changed tree jewel and charm show up in the comparison with a saved build',async t=>{
  const own=(name,strength,charm)=>({...imported(name,108),jewels:[{slot:'Tree Jewel 12345',nodeId:'12345',name:'Fixture Jewel',baseType:'Ruby',mods:['+'+strength+' to Strength']}],
    charms:[{slot:'Charm 1',name:charm,baseType:charm}]});
  const page=await openHero(t,{subTab:'coach',settings:{aiMode:'api',aiProvider:'openrouter',apiKeys:{openrouter:'fixture-provider-key'}},ai:[sampleAnswer],
    builds:[own('Hero',5,'Dousing Charm'),own(savedName,20,'Thawing Charm')]});
  const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.deepEqual([saved.jewels[0].slot,saved.charms[0].name,saved.equipmentComplete],['Tree Jewel 12345','Thawing Charm',true]);
  await ask(page,'Compare my current setup with fixture lightning spear.');
  const comparison=page.prompts.at(-1).split('[Saved Build Comparison]')[1];
  assert.match(comparison,/Charms: Charm 1: Thawing Charm → Dousing Charm/);
  assert.match(comparison,/Jewels: Tree Jewel 12345: Fixture Jewel → Fixture Jewel \(now \+5 to Strength; previously \+20 to Strength\)/);
});

test('RC3-05 malformed or too many jewels and charms make the saved gear incomplete',async t=>{
  const base=imported(savedName,212), jewel=i=>({slot:'Tree Jewel '+i,name:'Fixture Jewel'});
  for (const [name,more] of Object.entries({'not a jewel slot':{jewels:[jewel(1),{slot:'Pocket',name:'x'}]},'no list':{charms:'x'},'markup':{charms:[{slot:'Charm 1',name:'<b>x</b>'}]},
    'too many':{jewels:Array.from({length:31},(_,i)=>jewel(i+1))}})) {
    const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),{...base,...more}]});
    const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
    assert.equal(saved.equipmentComplete,false,name);
    assert.ok((saved.jewels || []).length<=30);
  }
});

test('RC3-07 eight unmeasured items cannot hide a gem the character cannot use',async t=>{
  const slots=['Weapon 1','Weapon 2','Helmet','Body Armour','Gloves','Boots','Belt','Amulet'];
  const own={...build,stats:{...build.stats,int:65},equipped:Object.fromEntries(slots.map(slot=>[slot,{name:'Fixture '+slot}]))};
  const hub=await makeHub(t,{response:{answer:'Here is the full plan.',changes:[...slots.map(slot=>({kind:'gear_swap',slot,itemName:'New '+slot})),
    {kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18}]}});
  const result=await hub.ask({build:own,question:'What should I replace?'});
  assert.match(result.answer,/Check before making these changes\*\*\n- Elemental Weakness at level 18 needs 90 Intelligence; 65 /);
  assert.match(result.answer,/\n- \(\+\d+ more checks\)$/);
  assert.ok(result.coachBugBundle.checks.some(row=>row.code==='gem_attribute_shortfall'&&row.available===65));
});

test('RC3-08 sending a delivered answer again never drops what was found out about it',async t=>{
  const {AgentInboxManager}=require('../hub/agent-inbox');
  const {captureCoachVerification}=require('../hub/coach-agent-verification');
  const options={inboxDir:agentFolder(t),dataDir:agentFolder(t)};
  const inbox=new AgentInboxManager(options);
  const make=(more={})=>inbox.createQuestion({feature:'buildCoach',question:'Question: What now?',characterName:build.characterName,coachVerification:captureCoachVerification({build:proofBuild,...more})});
  const plain='Here is my plan.\n\nIt makes you immune to **Chaos** damage.', changes=[{kind:'passive_add',nodeName:'Chaos Inoculation'}];
  const warned=record=>{ assert.match(record.answer,/Check before making these changes[\s\S]*combined passive changes/); assert.ok(record.coachBugBundle.checks.some(row=>row.code==='passives_unverified')); return record; };
  const {id}=make();
  const first=warned(inbox.recordAnswer(id,{answer:plain,changes}));
  for (const again of [{answer:first.answer},{answer:plain},{answer:plain.replace(/\n/g,'\r\n')+'  '},{answer:plain,changes:[]},{answer:first.answer,agentName:'Another name'},{answer:first.answer,title:'New title'}]) {
    warned(inbox.recordAnswer(id,again));
  }
  warned(new AgentInboxManager(options).recordAnswer(id,{answer:first.answer}));
  // Another list of changes adds its own checks and does not clear the first ones.
  const other=warned(inbox.recordAnswer(id,{answer:plain,changes:[{kind:'gear_swap',slot:'Ring 1',itemName:'Better Band'}]}));
  assert.ok(other.coachBugBundle.checks.some(row=>row.code==='gear_unverified'));
  assert.equal(other.answer.split('Check before making these changes').length,2);
  // A different answer is judged on its own.
  assert.doesNotMatch(inbox.recordAnswer(id,{answer:'Keep your current build.'}).answer,/Check before/);
  // A proven but different passive cannot clear a warning about the originally named node.
  const better=planProof({after:{...proofBuild.stats,energyShield:600}});
  const proven=make({wholePlanProofs:[{tool:'run_pob_whatif',ok:true,data:better}]}).id;
  inbox.recordAnswer(proven,{answer:'My plan.',changes:[{kind:'passive_remove',nodeName:'Another Node'}]});
  const done=inbox.recordAnswer(proven,{answer:'My plan.',changes:[passiveChange]});
  assert.match(done.answer,/combined passive changes/);
  assert.ok(done.coachBugBundle.checks.some(row=>row.code==='passives_unverified'));
});

test('RC4-01 past reading does not turn on search, and explicit refusals outrank a ticked box',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const question of ['I read the patch notes. Why did my Spark DPS fall?',
    'I checked the patch notes yesterday. Why is my build slower?',
    'I saw in the patch notes that something changed. What level is my Spark?']) {
    await hub.ask({question,webSearch:false});
    assert.equal(hub.calls.at(-1).tools,undefined,question);
  }
  for (const rule of ['Keep web search off','Leave web search off','Web search off','Turn web search off',
    'No web search','No search',"Don't use web search"]) {
    for(const webSearch of [false,true]) {
      await hub.ask({question:rule+'. What changed in the latest patch?',webSearch});
      assert.equal(hub.calls.at(-1).tools,undefined,rule);
    }
  }
  await hub.ask({question:'I read the patch notes. Please check online for the official patch notes and the exact number.'});
  assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
});

const positiveRingProof=()=>{
  const before={...workerResponse.before,spiritUnreserved:10};
  return {...workerResponse,kind:'whatif',label:ringRequest.label,before,
    after:{...before,life:before.life+60},warnings:[],lostSkills:[],lostTriggers:[]};
};
test('Desktop What-If requests preserve the selected weapon set through the worker command',async t=>{
  const {Pob2HeadlessEngine}=require('../overlay/pob-engine');
  const engine=new Pob2HeadlessEngine(), commands=[];
  engine.sendCommand=async command=>{commands.push(command);return {ok:true,dpsDeltaPct:12,ehpDeltaPct:0};};
  const simRequests=[1,2].map(weaponSet=>({...ringRequest,weaponSet,label:'Ring on set '+weaponSet}));
  const responses=[{...reply('Checking the ring.'),simRequests},reply('Check both sets.')];
  const page=await openHero(t,{subTab:'coach',settings,answers:{
    'POST /api/build/chat':()=>responses.shift(),
    'pob:engine-simulate-whatif':payload=>engine.simulateWhatIf(payload.rawXml,payload),
  }});
  await ask(page,'Check the ring on each weapon set.');
  assert.deepEqual(commands.map(row=>[row.cmd,row.slot,row.weaponSet]),[
    ['SIMULATE_WHATIF','Ring 1',1],['SIMULATE_WHATIF','Ring 1',2],
  ]);
  for (const weaponSet of [3,undefined]) await engine.simulateWhatIf('<PathOfBuilding2/>',{...ringRequest,weaponSet});
  const invalid=await engine.simulateWhatIf('<PathOfBuilding2/>',{...ringRequest,weaponSet:4});
  assert.equal(invalid.ok,false);
  assert.match(invalid.error,/invalid weapon set/i);
  assert.deepEqual(commands.slice(2).map(row=>row.weaponSet),[3,undefined]);
});

test('Legacy saved triggers preserve every copy without a mirrored socket list',async t=>{
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const group={activeSkill:{name:'Cast on Critical',level:16},socketGroupIndex:1,
    triggeredSkills:[{name:'Comet',level:18},{name:'Comet',level:14}]};
  const old={...build,characterName:savedName,skills:[group]};
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{build:old})]});
  const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.deepEqual(saved.skills.skills[0].triggeredSkills.map(g=>g.level),[18,14]);
  const current={...old,skills:[{...group,triggeredSkills:group.triggeredSkills.slice(1)}]};
  const diff=diffBuildsForCoach(current,saved,savedName);
  assert.match(diff.skills.changed.join(' '),/Comet.*14.*Comet.*18.*→.*Comet.*14/);
});

test('A shared ring upgrade must hold on every measured weapon set in either order',async t=>{
  const run=async(order,answer,combined=false)=>{
    const passive={kind:'passive_add',nodeName:'Ingenuity'};
    const simRequests=order.map(weaponSet=>({...ringRequest,...(combined?{addNodeNames:['Ingenuity']}:{}),weaponSet,label:'Band on set '+weaponSet}));
    const simulationResults=simRequests.map(({weaponSet,label})=>{
      const base=positiveRingProof();
      const before={...base.before,weaponSet,fireRes:75,fireMaxHit:5000};
      if (combined) { base.measurementType='combined'; base.changes=[...base.changes,passive]; }
      const after={...before,life:before.life+60,...(weaponSet===2?{fireRes:40,fireMaxHit:3000}:{})};
      return {...base,label,measuredWeaponSet:weaponSet,before,after};
    });
    const {result}=await askWithSims(t,{...ringPlan,own:{...workerBuild,activeWeaponSet:1},answer,simRequests,simulationResults,
      changes:order[0]===1?[]:combined?[...ringPlan.changes,passive]:ringPlan.changes});
    return result;
  };
  for (const order of [[1,2],[2,1]]) for (const combined of [false,true]) {
    const result=await run(order,'Equip Better Band in Ring 1. '+(combined?'Allocate Ingenuity. ':'')+'This is a straight upgrade.',combined);
    assert.deepEqual(codesOf(result),['net_swap_worse'],JSON.stringify(result.verificationWarnings));
    assert.match(result.verificationWarnings[0].message,/Fire Resistance.*Weapon Set 2/);
    assert.equal(result.recommendationBlocked,true);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/);
  }
  const scoped=await run([2,1],'Equip Better Band in Ring 1 on Weapon Set 1 only.');
  assert.deepEqual(codesOf(scoped),['net_swap_worse']);
});

test('RC4-02 life gained cannot hide broken Spirit or disabled dependencies, in the answer or its receipt',async t=>{
  const positive=positiveRingProof();
  for(const receipt of [
    {...positive,after:{...positive.after,spiritUnreserved:-20}},
    {...positive,spiritDelta:{freeBefore:10,freeAfter:-20,freeChange:-30}},
    {...positive,warnings:['Not enough Spirit to activate skills.']},
    {...positive,lostSkills:['Spark'],lostTriggers:['Comet']},
  ]) {
    const {result}=await askWithSims(t,{...ringPlan,answer:'Equip Better Band in Ring 1. This is a straight upgrade.',
      simulationResults:[receipt]});
    assert.deepEqual(codesOf(result),['net_swap_worse']);
    assert.match(result.answer,/Spirit reservation|dependent skills stopped working/i);
    assert.doesNotMatch(result.answer,/\bThis is a straight upgrade\b/i);
  }
  const ui=fs.readFileSync(path.join(__dirname,'../overlay/renderer/build-advisor.js'),'utf8');
  assert.match(ui,/cautionCount \? '⚠ Local PoB2 found issues'/);
  assert.match(ui,/simSpiritShortfall\(sim\)!==undefined/);
});

test('RC4-03 and RC4-06 stat alias and verified gem requirements are used in the answering model and verifier',async t=>{
  const own={...build,stats:{...build.stats,int:100}};
  const gem={name:'Elemental Weakness',level:9,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:90}]};
  const simRequests=[{kind:'query',queryType:'stat'},{kind:'query',queryType:'gems',label:'Curse catalog'},
    {kind:'query',queryType:'skills',label:'Equipped skills'}];
  const simulationResults=[
    {kind:'query',ok:true,queryType:'stats',label:'stats',stats:{str:112,dex:165,int:65}},
    {kind:'query',ok:true,queryType:'gems',label:'Curse catalog',results:[gem]},
    {kind:'query',ok:true,queryType:'skills',label:'Equipped skills',skills:[{socketGroupIndex:1,activeSkill:'Elemental Weakness',gems:[gem]}]},
  ];
  const {result,prompt}=await askWithSims(t,{own,simRequests,simulationResults,
    answer:'Raise Elemental Weakness to level 18.'});
  assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',65,90]]);
  assert.match(prompt,/Latest matched local checks[\s\S]*Str 112 \/ Dex 165 \/ Int 65[\s\S]*Lv18 req 90 Int/);
});

test('RC4-04 a favorable same-name ring receipt never masks a worse variant',async t=>{
  const favorable=positiveRingProof();
  const weakRequest={...ringRequest,label:'Cheaper ring',itemText:ringRequest.itemText.replace('+60 to maximum Life','+6 to maximum Life')};
  const weaker={...favorable,label:weakRequest.label,after:{...favorable.after,energyShield:250}};
  for(const pairs of [[[ringRequest,favorable],[weakRequest,weaker]],[[weakRequest,weaker],[ringRequest,favorable]]]) {
    const {result}=await askWithSims(t,{...ringPlan,simRequests:pairs.map(([request])=>request),
      simulationResults:pairs.map(([,row])=>row)});
    assert.deepEqual(codesOf(result),['gear_unverified']);
    assert.match(result.answer,/matching measurements disagree/);
  }
  for (const itemText of [weakRequest.itemText,ringRequest.itemText]) {
    const item={...weakRequest,kind:'item',itemText};
    const itemResult={kind:'item',ok:true,label:item.label,characterName:workerBuild.characterName,
      slot:'Ring 1',itemName:'Better Band',before:favorable.before,after:weaker.after};
    const {result}=await askWithSims(t,{...ringPlan,answer:ringPlan.answer+' This is a straight upgrade.',
      simRequests:[ringRequest,item],simulationResults:[favorable,itemResult]});
    assert.ok(codesOf(result).includes('gear_unverified'));
    assert.equal(result.recommendationBlocked,true);
    assert.doesNotMatch(result.answer,/\bThis is a straight upgrade\b/i);
  }
});

test('Rejected and incomplete same-name what-ifs cannot lend a favorable ring proof to another item',async t=>{
  const good=positiveRingProof(), answer=ringPlan.answer+' This is a straight upgrade.';
  const cheaper={...ringRequest,label:'Cheaper ring',itemText:ringRequest.itemText.replace('+60','+6')};
  const unread={...good,label:cheaper.label,after:{...good.after,life:good.before.life+6,energyShield:250},
    unrecognizedMods:['Unread ring modifier']};
  assert.equal(good.after.energyShield,500);
  for (const [request,other] of [[cheaper,unread],[cheaper,{...unread,unrecognizedMods:[],after:good.after}],
    [{...cheaper,itemText:ringRequest.itemText},{...unread,after:good.after}],
    [cheaper,{kind:'whatif',label:cheaper.label,ok:false,error:'Calculation failed'}],
    [cheaper,{...unread,unrecognizedMods:[],skills:null}]]) {
    for (const reverse of [false,true]) {
      const pairs=[[ringRequest,good],[request,other]];
      if (reverse) pairs.reverse();
      const {result}=await askWithSims(t,{...ringPlan,answer,simRequests:pairs.map(p=>p[0]),simulationResults:pairs.map(p=>p[1])});
      assert.equal(result.recommendationBlocked,true,JSON.stringify(result.verificationWarnings));
      assert.ok(codesOf(result).includes('gear_unverified'));
      assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
    }
  }
  const same={...good,label:cheaper.label};
  const {result}=await askWithSims(t,{...ringPlan,answer,simRequests:[ringRequest,{...ringRequest,label:cheaper.label}],
    simulationResults:[good,same]});
  assert.equal(result.recommendationBlocked,false);
});

test('RC4-05 contextual Build Ask respects a refusal and warns on unaffordable gem advice',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true},response:{answer:'Raise Elemental Weakness to level 18.'}});
  const endpoint='/api/build/ask';
  for (const webSearch of [false,true]) {
    const res=await hub.post(endpoint,{build,question:'Do not search the web. Should I level my curse?',webSearch});
    assert.equal(res.status,200);
    const answer=await res.json();
    assert.equal(hub.calls.at(-1).tools,undefined);
    assert.ok(codesOf(answer).includes('gem_attribute_shortfall'));
    assert.match(answer.answer,/90 Intelligence/);
  }
  const asked=await hub.post(endpoint,{build,question:'Please check online for the official patch notes.'});
  assert.equal(asked.status,200);
  assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
});

test('RC4-08 saved snapshots retain corruption and real open crafting slots without reading raw XML',async t=>{
  const oldName='Fixture_Lightning_Spear';
  const armor={name:'Fixture Crown',baseType:'Iron Crown',mods:['+20 to maximum Life'],corrupted:false,openSlots:2};
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(oldName,{
    build:{parserVersion:1,rawXml:'<private-test-xml/>',equipped:{Helmet:armor},passiveNodes:['1001','1002'],passiveNodeCount:2},
  })]});
  const older=page.app.pobBridge.readCoachSavedBuild(oldName);
  assert.deepEqual([older.equipped.Helmet.corrupted,older.equipped.Helmet.openSlots],[false,2]);
  assert.ok(!Object.hasOwn(older,'rawXml'));
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const current={...older,equipped:{Helmet:{...armor,corrupted:true,openSlots:0}}};
  const text=diffBuildsForCoach(current,older,oldName).text;
  assert.match(text,/not corrupted → corrupted/);
  assert.match(text,/open crafting slots: 2 → 0/);
  assert.match(diffBuildsForCoach(older,current,oldName).text,/corrupted → not corrupted/);
});

test('RC4-11 the Local Agent HTTP route does not strip an authored warning heading',async t=>{
  const hub=await makeHub(t,{extraSettings:{aiMode:'agent-inbox',agentInboxDir:agentFolder(t)}});
  const queued=await hub.ask({question:'What should I check?'});
  const authored='**Check before making these changes**\n- Check the slot in game.';
  const response=await hub.post('/api/agent/questions/'+queued.pendingQuestionId+'/answer',{answer:authored});
  assert.equal(response.status,200);
  const {answer}=await response.json();
  assert.equal(answer.answer,authored);
  assert.ok(!Object.hasOwn(answer,'coachCheck'));
});

test('RC4-12 a same-text agent replay adds the ring warning without losing the amulet and anoint warning',t=>{
  const {AgentInboxManager}=require('../hub/agent-inbox');
  const {captureCoachVerification}=require('../hub/coach-agent-verification');
  const options={inboxDir:agentFolder(t),dataDir:agentFolder(t)};
  const inbox=new AgentInboxManager(options);
  const {id}=inbox.createQuestion({feature:'buildCoach',question:'Question: What now?',characterName:build.characterName,
    coachVerification:captureCoachVerification({build:proofBuild})});
  const authored='Here is my plan.';
  const first=inbox.recordAnswer(id,{answer:authored,changes:[{kind:'gear_swap',slot:'Amulet',itemName:"Hinekora's Sight"}]});
  assert.match(first.answer,/Amulet.*Fixture A, Fixture B, Fixture C/);
  const later=new AgentInboxManager(options).recordAnswer(id,{answer:first.answer,changes:[{kind:'gear_swap',slot:'Ring 1',itemName:'Better Band'}]});
  assert.match(later.answer,/Amulet.*Fixture A, Fixture B, Fixture C/);
  assert.match(later.answer,/Ring 1 is not a proven upgrade/);
  assert.equal(later.answer.split('Check before making these changes').length,2);
  assert.doesNotMatch(JSON.stringify(later.coachBugBundle),/Fixture A|Better Band|Strugglescream/);
});

test('A one-turn web search choice is cleared when the character changes',async t=>{
  const page=await openHero(t,{subTab:'coach',settings,builds:[savedBuild('Mage'),savedBuild('Hero')]});
  const box=page.el('build-coach-web-once');
  box.checked=true;
  await page.receive('overlay:character-updated',{name:'Mage',level:80,className:'Sorceress',identityConfirmed:true});
  assert.match(page.text('build-char-summary'),/Mage/);
  assert.equal(box.checked,false);
});

test('RC4-17 a local habit command consumes the checkbox without sending anything to a provider',async t=>{
  const page=await openHero(t,{subTab:'coach',settings,answers:{'POST /api/build/chat':reply('Local build review.')}});
  const box=page.el('build-coach-web-once');
  box.checked=true;
  await ask(page,'Remember I keep skill Spark because I use it when moving.');
  assert.equal(page.sent('POST /api/build/chat').length,0);
  assert.equal(box.checked,false);
  await ask(page,'What should I improve on this character?');
  assert.notEqual(page.sent('POST /api/build/chat').at(-1).webSearch,true);
});

test('RC5-01 both Build Ask and Build Chat reject casual web use and honor explicit disabled/off wording',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const examples=[
    'I use the web for builds. Why did my DPS drop?',
    'What changed in the latest patch? Please keep web search disabled.',
    'What changed in the latest patch? Web search: off.',
  ];
  for(const endpoint of ['/api/build/chat','/api/build/ask']) {
    const check=async(question,webSearch,expected)=>{
      const res=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(res.status,200);
      await res.json();
      assert.deepEqual(hub.calls.at(-1).tools,expected,endpoint+': '+question);
    };
    for(const question of examples) await check(question,false,undefined);
    for(const refusal of ['Web search off','Web search disabled','Search: off','Search off','Disable web search',
      'No web search','Without web search','Offline only',...examples.slice(1)]) {
      await check(refusal+'. Please check the official patch notes.',true,undefined);
    }
    await check('Please use the web to check the official patch notes.',false,[{google_search:{}}]);
  }
});

test('RC5-02 a Ring 1 proof never validates Ring 2 prose even when the item name matches',async t=>{
  const receipt=positiveRingProof();
  const {result}=await askWithSims(t,{...ringPlan,answer:'Equip Better Band in Ring 2. This is a straight upgrade.',
    simulationResults:[receipt]});
  assert.ok(result.verificationWarnings.some(row=>row.code==='gear_unverified' && /Ring 2/.test(row.message)));
  assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  const same=await askWithSims(t,{...ringPlan,simulationResults:[receipt]});
  assert.deepEqual(same.result.verificationWarnings,[],'The same item in the measured slot still passes.');
});

test('RC5-03 severe measured defensive declines outweigh a Life gain in a shield comparison',async t=>{
  const before={...workerResponse.before,life:1270,spiritUnreserved:10,armour:6500,evasion:1200,
    blockChance:48,physMaxHit:4200,totalEhp:5400};
  const after={...before,life:1330,armour:500,evasion:1000,blockChance:20,physMaxHit:2200,ehp:2800};
  delete after.totalEhp;
  const changes=[{kind:'gear_swap',slot:'Weapon 2',itemName:'Better Shield'}];
  const own={...workerBuild,stats:before,equipped:{...workerBuild.equipped,'Weapon 2':{name:'Old Shield'}}};
  const simulationResults=[{...positiveRingProof(),label:'Shield check',before,after,ehpDeltaPct:-48.1,
    changes:[{...changes[0],fromName:'Old Shield'}]}];
  const simRequests=[{kind:'whatif',slot:'Weapon 2',label:'Shield check',itemText:'Rarity: RARE\nBetter Shield\nRound Shield\n+60 to maximum Life'}];
  const answer='Equip Better Shield in Weapon 2. This is a straight upgrade.';
  const {result}=await askWithSims(t,{own,simRequests,simulationResults,answer,changes});
  assert.deepEqual(codesOf(result),['net_swap_worse']);
  for(const label of ['Effective Health Pool','Armour','Evasion','Block Chance','Physical Max Hit']) assert.ok(result.answer.includes(label),label);
  assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  const ui=fs.readFileSync(path.join(__dirname,'../overlay/renderer/build-advisor.js'),'utf8');
  assert.match(ui,/sim\.ehpDeltaPct<0/);
  assert.match(ui,/v\.ok && \(v\.hasProblems \|\| planNeedsReview\)/);
});

test('RC5-04 matched fresh stats outrank Labs, and a current Lab outranks imported gem attributes',async t=>{
  const own={...build,importedAt:'2026-12-27T20:00:00Z',stats:{...build.stats,int:100},
    skills:[{socketGroupIndex:1,activeSkill:{name:'Elemental Weakness',level:9,isSupport:false}}]};
  const gem={name:'Elemental Weakness',level:9,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:90}]};
  const gemRequest={kind:'query',label:'Gem requirements',queryType:'gems',query:'Elemental Weakness'};
  const gemResult={kind:'query',ok:true,label:gemRequest.label,queryType:'gems',results:[gem]};
  const input={own,simRequests:[gemRequest],simulationResults:[gemResult],answer:'Raise Elemental Weakness to level 18.'};
  const baseline={ok:true,characterName:own.characterName,importedAt:own.importedAt,baseline:{stats:{str:112,dex:165,int:65}}};
  for(const pobLab of [baseline,{ok:true,stats:{str:112,dex:165,int:65}}]) {
    const {result,prompt}=await askWithSims(t,{...input,pobLab});
    assert.match(prompt,/Int 65/);
    assert.match(prompt,/Lv18 req 90 Int/);
    assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',65,90]]);
  }
  const ignored=await askWithSims(t,{...input,pobLab:{...baseline,importedAt:'2026-12-26T20:00:00Z'}});
  assert.deepEqual(ignored.result.verificationWarnings,[]);
  const stillBound=await askWithSims(t,{...input,pobLab:baseline,change:{pobLab:{stats:{str:112,dex:165,int:110}}}});
  assert.equal(stillBound.result.verificationWarnings[0].available,65,'A second request cannot replace the pinned Lab attributes.');
  assert.match(stillBound.prompt,/PoB2 Lab baseline for this turn[^\n]*\n[^\n]*Int 65/);
  const fresh=await askWithSims(t,{...input,pobLab:baseline,
    simRequests:[gemRequest,{kind:'query',queryType:'stats',label:'Fresh stats'}],
    simulationResults:[gemResult,{kind:'query',ok:true,queryType:'stats',label:'Fresh stats',stats:{str:112,dex:165,int:95}}]});
  assert.deepEqual(fresh.result.verificationWarnings,[],'A matched explicit measurement outweighs the cached Lab baseline.');
});

test('RC5-05 Build Ask includes the gem warning and never repeats the unsafe advice unqualified in its summary',async t=>{
  const hub=await makeHub(t,{response:{answer:'Get Elemental Weakness to 18.',tldr:'Level it right now.'}});
  const res=await hub.post('/api/build/ask',{build,question:'Should I level the curse?',webSearch:false});
  assert.equal(res.status,200);
  const body=await res.json();
  assert.deepEqual(codesOf(body),['gem_attribute_shortfall']);
  assert.match(body.answer,/90 Intelligence/);
  assert.match(body.tldr,/warnings before making changes/);
  assert.doesNotMatch(body.tldr,/Level it right now/i);
});

test('RC6-01 written refusals and self-search override opt-in; a previous search is not new permission',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const cases=['Why did you search the web last time?',
    'I can search the web myself. Compare my two builds.',
    'Web search is not allowed. What changed in the latest patch?',
    "I'll search myself. What changed in the latest patch?",
    'Did you check the patch notes yesterday?',
    'Why does my build come online after that weapon swap?'];
  for(const endpoint of ['/api/build/chat','/api/build/ask']) {
    const check=async(question,webSearch,expected)=>{
      const response=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(response.status,200);
      await response.json();
      assert.deepEqual(hub.calls.at(-1).tools,expected,endpoint+': '+question);
    };
    for(const question of cases) await check(question,false,undefined);
    for(const refusal of [cases[1],cases[2],cases[3],'Web searching is forbidden','Online search is prohibited','Search is disallowed',
      'Leave web search disabled','Skip it.','Skip search','No web','Offline only','Never look up the answer online']) {
      await check(refusal+' Please check the current patch notes.',true,undefined);
    }
    await check('Why did you search the web last time? Please check online for the official patch notes now.',false,[{google_search:{}}]);
  }
});

test('RC6-02 Use and compact Ring2 cannot borrow Ring 1 proof',async t=>{
  const receipt=positiveRingProof();
  for (const answer of ['Use Better Band in Ring 2. This is a straight upgrade.','Equip Better Band in Ring2']) {
    const {result}=await askWithSims(t,{...ringPlan,answer,simulationResults:[receipt]});
    assert.ok(result.verificationWarnings.some(w=>w.code==='gear_unverified'&&/Ring 2/.test(w.message)));
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
  const good=await askWithSims(t,{...ringPlan,answer:'Use Better Band in Ring1.',simulationResults:[receipt]});
  assert.deepEqual(good.result.verificationWarnings,[]);
});

test('RC6-03 a measured removal cannot verify an allocation or an additional node',async t=>{
  const receipt=planProof({after:{...proofBuild.stats,life:proofBuild.stats.life+50}});
  for(const answer of ['Allocate Fixture Shield Node. This is a straight upgrade.',
    'Unallocate Fixture Shield Node and Chaos Inoculation. This is a straight upgrade.']) {
    const {result}=await askWithSims(t,{...planAnswer,answer,simulationResults:[receipt]});
    assert.deepEqual(codesOf(result),['passives_unverified']);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
  const same=await askWithSims(t,{...planAnswer,simulationResults:[receipt]});
  assert.deepEqual(same.result.verificationWarnings,[]);
});

test('RC6-04 item-level and attribute warnings from a matched worker receipt defeat a favorable swap',async t=>{
  const proof=positiveRingProof();
  for(const warning of ['Requires Level 80 (you are Lvl 70)','Short 35 Intelligence','Cannot equip the tested item',
    'Missing an equipment requirement','Needs 10 more Strength','Requires Level 80 for https://example.test/'+privateFixture]) {
    const answer='Equip Better Band in Ring 1. This is a straight upgrade.';
    const {result}=await askWithSims(t,{...ringPlan,answer,simulationResults:[{...proof,warnings:[warning]}]});
    assert.deepEqual(codesOf(result),['net_swap_worse']);
    assert.match(result.answer,/requirements are not met/);
    assert.doesNotMatch(JSON.stringify(result.coachBugBundle),/DO_NOT_SEND_TEST_TEXT|example\.test/);
  }
  const harmless=await askWithSims(t,{...ringPlan,simulationResults:[{...proof,warnings:['The simulation includes quality.']}]});
  assert.deepEqual(harmless.result.verificationWarnings,[]);
});

test('RC6-05 Build Ask warns in the short summary on both punctuated arrows',async t=>{
  for(const answer of ['Elemental Weakness: 9 → 18','Upgrade Elemental Weakness (9 → 18).']) {
    const hub=await makeHub(t,{response:{answer}});
    const response=await hub.post('/api/build/ask',{build,question:'Should I level this curse?'});
    assert.equal(response.status,200);
    const result=await response.json();
    assert.deepEqual(codesOf(result),['gem_attribute_shortfall']);
    assert.match(result.tldr,/warnings before making changes/);
  }
});

test('RC6-06 any verification warning makes the calculation badge a caution, not verified',()=>{
  const ui=fs.readFileSync(path.join(__dirname,'../overlay/renderer/build-advisor.js'),'utf8');
  const start=ui.indexOf('    function renderCoachVerifiedSimsHtml(');
  const stop=ui.indexOf('\n    }',start);
  assert.ok(start>=0&&stop>start);
  const render=require('node:vm').runInNewContext(ui.slice(start,stop+6)+'\nrenderCoachVerifiedSimsHtml',{esc:value=>String(value)});
  const checks=[{kind:'query',ok:true,label:'Fixture calculation'}];
  assert.match(render(checks,[]),/✓ Verified in local PoB2/);
  for (const code of ['gem_attribute_shortfall','gem_requirements_unknown','gem_attributes_unknown','gem_plan_unverified',
    'net_swap_worse','gear_unverified','passives_unverified','unstructured_advice']) {
    const html=render(checks,[{code}]);
    assert.match(html,/⚠ Local PoB2 found issues/);
    assert.doesNotMatch(html,/✓ Verified in local PoB2/);
  }
});

test('RC6-07 direct and Local Agent replies use safe verification copy in the notification preview',async t=>{
  const advice='Raise Elemental Weakness to level 18. '+privateFixture;
  const own={...build,stats:{...build.stats,int:65}};
  const hub=await makeHub(t,{response:{answer:advice,recommendationSummary:'Upgrade now. '+privateFixture}});
  const direct=await hub.ask({build:own,question:'Is this an upgrade?'});
  assert.match(direct.verificationPreview,/90 Intelligence needed; 65 available/);
  assert.equal(direct.recommendationSummary,direct.verificationPreview);
  const {AgentInboxManager}=require('../hub/agent-inbox');
  const {captureCoachVerification}=require('../hub/coach-agent-verification');
  const inbox=new AgentInboxManager({inboxDir:agentFolder(t),dataDir:agentFolder(t)});
  const {id}=inbox.createQuestion({feature:'buildCoach',question:'Question: Should I raise the curse?',characterName:own.characterName,
    coachVerification:captureCoachVerification({build:own})});
  const agent=inbox.recordAnswer(id,{answer:advice,tldr:'Upgrade now. '+privateFixture});
  assert.match(agent.tldr,/90 Intelligence needed; 65 available/);
  assert.equal(agent.tldr,agent.verificationPreview);
  assert.doesNotMatch(direct.verificationPreview+agent.tldr,/Elemental Weakness|DO_NOT_SEND_TEST_TEXT|Upgrade now/);
  const ui=fs.readFileSync(path.join(__dirname,'../overlay/renderer/build-advisor.js'),'utf8');
  assert.match(ui,/preview: result\.verificationPreview \|\| result\.recommendationSummary/);
  assert.match(ui,/preview: coachWarningPreview\(rec\.verificationPreview, coachBugBundle\?\.checks\)/);
  const start=ui.indexOf('    function coachWarningPreview(');
  const stop=ui.indexOf('\n    }',start);
  assert.ok(start>=0&&stop>start);
  const preview=require('node:vm').runInNewContext(ui.slice(start,stop+6)+'\ncoachWarningPreview');
  assert.equal(preview(privateFixture,[{code:'gem_attribute_shortfall'}]),'Check Build Coach before making these changes.');
  assert.equal(preview(agent.verificationPreview,[{code:'gem_attribute_shortfall'}]),agent.verificationPreview);
});

test('RC6-09 the desktop snapshot preserves mirrored changes in both directions',async t=>{
  const armor={name:'Fixture Crown',baseType:'Iron Crown',mods:['+20 to maximum Life'],mirrored:false};
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{
    build:{parserVersion:1,rawXml:'<private-test-xml/>',equipped:{Helmet:armor}},
  })]});
  const older=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.equal(older.equipped.Helmet.mirrored,false);
  const current={...older,equipped:{Helmet:{...armor,mirrored:true}}};
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  assert.match(diffBuildsForCoach(current,older,savedName).text,/not mirrored → mirrored/);
  assert.match(diffBuildsForCoach(older,current,savedName).text,/mirrored → not mirrored/);
});

test('RC6-10 ward, deflection and net Mana losses survive the matched Hub receipt and block the upgrade',async t=>{
  const proof=positiveRingProof();
  const stable={...proof.before,ward:500,deflectChance:35,netManaRegen:10};
  const after={...proof.after,ward:0,deflection:0,manaNetRegen:-50};
  delete after.deflectChance;
  delete after.netManaRegen;
  const {result}=await askWithSims(t,{...ringPlan,simulationResults:[{...proof,before:stable,after,manaDelta:500}]});
  assert.deepEqual(codesOf(result),['net_swap_worse']);
  for(const label of ['Ward','Deflection','Net Mana regeneration']) assert.ok(result.answer.includes(label),label);
});

test('RC7-01 both routes decline search for meta-questions and obey contractions regardless of the checkbox',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for(const endpoint of ['/api/build/chat','/api/build/ask']) {
    const check=async(question,webSearch,expected)=>{
      const response=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(response.status,200);
      await response.json();
      assert.deepEqual(hub.calls.at(-1).tools,expected,endpoint+': '+question);
    };
    for(const q of ['Do you search the web by default?','Are you searching the web?','Does it search the web automatically?',
      'Can you search the web automatically?']) await check(q,false,undefined);
    for(const refusal of ["Web search isn't allowed.","Web searches aren’t allowed.","Web search won’t be enabled.",
      "Web search can't be used.","Web search shouldn't be allowed.","Web search wouldn’t be used.",
      "Don't search the web.","Never browse online.","Web search: off.","Search the web? I said no.",
      "Search the web? I'd rather you didn't.","Search the web? Rather not."]) {
      for(const enabled of [true,false]) await check(refusal+' What changed in the latest patch?',enabled,undefined);
    }
    await check('Can you search the web for the official patch notes?',false,[{google_search:{}}]);
    await check('Do you search the web by default? Please check online for the official patch notes for me now.',false,undefined);
  }
});

test('RC7-02 the same ring proof never verifies a rejected item or an extra ring slot',async t=>{
  const receipt=positiveRingProof();
  for (const answer of ['Use Iron Band in Ring 1 instead of Better Band.',
    'Equip Better Band in the second ring slot.','Swap both rings for Better Band.',
    'Use Iron Band in the first ring over Better Band.','Equip Iron Band in Ring 1, not Better Band.',
    'Use Iron Band instead of Better Band.',
    'Replace Better Band in Ring 1 with Iron Band.']) {
    const {result}=await askWithSims(t,{...ringPlan,answer,simulationResults:[receipt]});
    assert.ok(result.verificationWarnings.some(w=>['gear_unverified','unstructured_advice'].includes(w.code)),answer);
  }
  const valid=await askWithSims(t,{...ringPlan,answer:'Use Better Band in the first ring slot instead of Iron Band.',simulationResults:[receipt]});
  assert.deepEqual(valid.result.verificationWarnings,[]);
});

test('RC7-03 a measured passive removal cannot vouch for a separate refund, deallocation or unspec',async t=>{
  const receipt=planProof({after:{...proofBuild.stats,life:proofBuild.stats.life+50}});
  for(const verb of ['Refund','Deallocate','Unspec']) {
    const answer='Unallocate Fixture Shield Node. '+verb+' Chaos Inoculation. This is a straight upgrade.';
    const {result}=await askWithSims(t,{...planAnswer,answer,simulationResults:[receipt]});
    assert.deepEqual(codesOf(result),['passives_unverified'],verb);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
});

test('RC7-04 Ask reads the same verified facts and uses only safe warning copy in its notification',()=>{
  const ui=fs.readFileSync(path.join(__dirname,'../overlay/renderer/build-advisor.js'),'utf8');
  const app=fs.readFileSync(path.join(__dirname,'../overlay/renderer/app.js'),'utf8');
  const get=name=>{
    const start=ui.indexOf('    function '+name+'(');
    const stop=ui.indexOf('\n    }',start);
    assert.ok(start>=0&&stop>start);
    return ui.slice(start,stop+6);
  };
  const shared=require('node:vm').runInNewContext(get('coachWarningPreview')+'\n'+get('renderCoachVerifiedSimsHtml')+
    '\n({preview:coachWarningPreview,render:renderCoachVerifiedSimsHtml})',{esc:String});
  const warnings=[{code:'gem_attribute_shortfall',attribute:'int',available:18,required:90}];
  const sims=[{kind:'query',ok:true,label:'Fixture attributes'},{kind:'query',ok:true,label:'Fixture gems'}];
  assert.match(shared.render(sims,warnings),/⚠ Local PoB2 found issues \(2\/2 calculations\)/);
  assert.doesNotMatch(shared.render(sims,warnings),/✓ Verified in local PoB2/);
  assert.equal(shared.preview('Raise Spark to level 18 right now. '+privateFixture,warnings),'Check Build Coach before making these changes.');
  assert.match(app,/renderSimReceiptHtml\?\.\(m\.verifiedSims,\s*m\.verificationWarnings/);
  assert.match(app,/preview: verificationWarnings\.length\s*\?\s*bridge\?\.verificationPreview/);
});

test('RC7-05 filenames and paths do not trigger an automatic saved snapshot read',async t=>{
  const hub=await makeHub(t);
  for(const name of [savedName+'.xml',savedName+'.json',savedName+'.build',savedName+'.txt',savedName+'.pob',
    '../'+savedName+'.xml','"C:\\Fixture\\'+savedName+'.XML"']) {
    const result=await hub.ask({question:'Why can’t I import '+name+'?',savedBuildNames:[savedName]});
    assert.equal(result.ok,true);
    assert.deepEqual(hub.lookedUp,[],name);
    assert.doesNotMatch(promptOf(hub.calls.at(-1)),/\[Saved Build Comparison\]/);
  }
  await hub.ask({question:'Compare with fixture lightning spear.'});
  assert.deepEqual(hub.lookedUp,[savedName]);
});

test('RC7-06 direct and level-quality arrows reach the Ask safety warning',async t=>{
  for(const answer of ['Upgrade Elemental Weakness → 18.','Upgrade Elemental Weakness -> 18.',
    'Upgrade Elemental Weakness: 9/20 → 18/20.']) {
    const hub=await makeHub(t,{response:{answer}});
    const response=await hub.post('/api/build/ask',{build,question:'Should I raise this curse?'});
    assert.equal(response.status,200);
    const result=await response.json();
    assert.deepEqual(codesOf(result),['gem_attribute_shortfall'],answer);
    assert.match(result.tldr,/warnings before making changes/);
    assert.match(result.verificationPreview,/90 Intelligence needed; 75 available/);
  }
});

test('RC7-07 a follow-up with no writing and then a failed calculation retains the prior warning and redacted report',async t=>{
  const warning={code:'gem_attribute_shortfall',attribute:'int',available:18,required:90,targetLevel:18,message:privateFixture};
  const first={...reply('Do not upgrade Spark without the required Intelligence.'),verificationWarnings:[warning],
    verificationPreview:'Check before changing this gem: 90 Intelligence needed; 18 available.',
    coachBugBundle:{...recordedBundle,checks:[{...warning}],character:{int:18,name:privateFixture}},
    simFollowupToken:'fixture-round-one',simRequests:[{kind:'query',queryType:'stats',query:'First sample',label:'First sample'}]};
  const middle={...reply(''),simFollowupToken:'fixture-round-two',
    simRequests:[{kind:'query',queryType:'stats',query:'Second sample',label:'Second sample'}]};
  let hubCalls=0, calculations=0;
  const page=await openHero(t,{subTab:'coach',settings:{aiMode:'api',aiProvider:'openrouter',apiKeys:{openrouter:'fixture-provider-key'}},
    answers:{'POST /api/build/chat':()=>++hubCalls===1?first:middle,
      'pob:engine-query':()=>++calculations===1?{ok:true,queryType:'stats',stats:{int:18}}:{ok:false,error:'Fixture second calculation failed'}}});
  await ask(page,'Check Spark for this fixture.');
  assert.equal(hubCalls,2,'A failed local round does not induce another model request.');
  const stored=coachReply(page);
  assert.deepEqual(stored.coachBugBundle.checks,[{code:'gem_attribute_shortfall',attribute:'int',targetLevel:18,required:90,available:18}]);
  assert.doesNotMatch(JSON.stringify(stored.coachBugBundle),/DO_NOT_SEND_TEST_TEXT/);
  assert.match(page.text('build-coach-thread'),/⚠ Local PoB2 found issues/);
  assert.doesNotMatch(page.text('build-coach-thread'),/✓ Verified in local PoB2/);
});

test('RC7-09 saved snapshots preserve confirmed sanctification changes and leave unknown legacy state unknown',async t=>{
  const armor={name:'Fixture Crown',baseType:'Iron Crown',mods:['+20 to maximum Life'],sanctified:false};
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{
    build:{parserVersion:1,rawXml:'<private-test-xml/>',equipped:{Helmet:armor}},
  })]});
  const old=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.equal(old.equipped.Helmet.sanctified,false);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const current={...old,equipped:{Helmet:{...armor,sanctified:true}}};
  assert.match(diffBuildsForCoach(current,old,savedName).text,/not sanctified → sanctified/);
  assert.match(diffBuildsForCoach(old,current,savedName).text,/sanctified → not sanctified/);
  const legacy={...old,equipped:{Helmet:{...armor,sanctified:undefined}}};
  assert.deepEqual(diffBuildsForCoach(old,legacy,savedName).gear.changed,[]);
});

test('RC8-01 the same policy protects Ask and Chat from first-person plans and explicit switch-off instructions',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const {coachWebConsent}=require('../hub/ai');
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    const claims=[["I'll search the web later. Just check my gear.",false],
      ['I will look online myself',false],['I am going to check the patch notes after dinner.',false],
      ['Web search must be off. Check my gear.',true],['Search must be disabled. Check the latest patch.',true],
      ['No web search. What changed in the latest patch?',true],["Don't search. Check the latest patch.",true],
      ['Search the web? Absolutely not.',true]];
    for (const [question,webSearch] of claims) {
      assert.equal(coachWebConsent(question,webSearch),false,question);
      const response=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(response.status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    await hub.post(endpoint,{build,question:"I'll search tomorrow. Please check online for the official patch notes for me now."});
    assert.equal(hub.calls.at(-1).tools,undefined); // The same message leaves the search with the player.
    await hub.post(endpoint,{build,question:'Please search online for the official patch notes now.'});
    assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
  }
});

test('RC8-02 a ring mentioned only in a stash action cannot lend proof to a different equipped ring',async t=>{
  const receipt=positiveRingProof();
  for (const answer of ['Use Iron Band in Ring 1, and keep Better Band in your stash. This is a straight upgrade.',
    'Equip Iron Band in Ring 1 while storing Better Band.', 'Swap Ring 1 for Iron Band; leave Better Band in the stash.']) {
    const {result}=await askWithSims(t,{...ringPlan,answer,simulationResults:[receipt]});
    assert.ok(codesOf(result).includes('gear_unverified'),answer);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
  const {result}=await askWithSims(t,{...ringPlan,answer:'Use Better Band in Ring 1 and keep Iron Band in your stash.',simulationResults:[receipt]});
  assert.deepEqual(result.verificationWarnings,[]);
});

test('RC8-03 Ask and Chat keep the unaffordable ordinary gem change in a mixed arrow instruction',async t=>{
  const spark={name:'Spark',level:9,requirementsByLevel:[{level:10,reqStr:0,reqDex:0,reqInt:40}]};
  const own={...build,skills:[...build.skills,{socketGroupIndex:2,activeSkill:spark}]};
  const hub=await makeHub(t,{response:{answer:'Spark 9 → 10, Elemental Weakness to level 18.',recommendationSummary:'Upgrade both now.'}});
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    const response=await hub.post(endpoint,{build:own,question:'Which gem levels should I change?'});
    assert.equal(response.status,200);
    const result=await response.json();
    assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.targetLevel,w.available,w.required]),[['gem_attribute_shortfall',18,75,90]]);
    assert.doesNotMatch(result.tldr||result.recommendationSummary,/Upgrade both now|Spark 9/);
    assert.match(result.tldr||result.recommendationSummary,/Check before changing this gem|warnings before making changes/);
  }
});

test('RC8-04 known character-level requirements reach the model and block otherwise affordable gem or item changes',async t=>{
  const gem={name:'Elemental Weakness',level:9,requirementsByLevel:[{level:18,reqLevel:70,reqStr:0,reqDex:0,reqInt:90}]};
  const own={...build,level:40,stats:{...build.stats,int:120},skills:[{socketGroupIndex:1,activeSkill:gem}]};
  const request={kind:'query',label:'Gem requirements',queryType:'gems',query:'Elemental Weakness'};
  const answer='Raise Elemental Weakness to level 18.';
  const {result,prompt}=await askWithSims(t,{own,answer,simRequests:[request],
    simulationResults:[{kind:'query',queryType:'gems',label:request.label,ok:true,results:[gem]}]});
  assert.match(prompt,/Lv18 req Lv70, 90 Int/);
  assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]),[['gem_level_shortfall',40,70]]);
  assert.match(result.verificationPreview,/character level 70 needed; 40 available/);
  const hub=await makeHub(t,{response:{answer}});
  const asked=await hub.post('/api/build/ask',{build:own,question:'Can I level the curse?'});
  assert.match((await asked.json()).tldr,/warnings before making changes/);
  const proof=positiveRingProof();
  const item=await askWithSims(t,{...ringPlan,own:{...ringPlan.own,level:40},
    simulationResults:[{...proof,changes:proof.changes.map(row=>({...row,reqLevel:70}))}]});
  assert.deepEqual(codesOf(item.result),['net_swap_worse']);
  assert.match(item.result.answer,/requires character level 70; currently 40/);
});

test('RC8-05 saved snapshots preserve a new Unmodifiable marker with unchanged mods and no open slots',async t=>{
  const armor={name:'Fixture Crown',baseType:'Iron Crown',openSlots:0,mods:['+20 to maximum Life'],unmodifiable:true};
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{
    build:{parserVersion:1,rawXml:'<private-test-xml/>',equipped:{Helmet:armor}},
  })]});
  const current=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.equal(current.equipped.Helmet.unmodifiable,true);
  const older={...current,equipped:{Helmet:{...armor,unmodifiable:false}}};
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  assert.match(diffBuildsForCoach(current,older,savedName).text,/not Unmodifiable → Unmodifiable/);
  assert.match(diffBuildsForCoach(older,current,savedName).text,/Unmodifiable → not Unmodifiable/);
});

test('RC8-06 failed calculation-only follow-up keeps the earlier solo notice and exact question for a deliberate rerun',async t=>{
  const question='How could this setup feel worse on the boss?';
  const first={...reply('Try the older setup.'),actualExecutionMode:'solo_auto_council_off',nuanceDetected:true,councilRan:false,
    actualModelLabel:'Actual fixture model',simFollowupToken:'fixture-round-one',
    simRequests:[{kind:'query',queryType:'stats',query:'First sample',label:'First sample'}]};
  const middle={...reply(''),actualExecutionMode:'pending_checks',nuanceDetected:false,councilRan:true,
    actualModelLabel:'Not the written model',coachQuestion:'Not the written question',simFollowupToken:'fixture-round-two',
    simRequests:[{kind:'query',queryType:'stats',query:'Second sample',label:'Second sample'}]};
  let hubCalls=0, calculations=0;
  const page=await openHero(t,{subTab:'coach',settings:{aiMode:'api',aiProvider:'openrouter',apiKeys:{openrouter:'fixture-provider-key'}},
    answers:{'POST /api/build/chat':()=>++hubCalls===1?first:hubCalls===2?middle:reply('Explicit rerun.'),
      'pob:engine-query':()=>++calculations===1?{ok:true,queryType:'stats',stats:{int:75}}:{ok:false,error:'Fixture second calculation failed'}}});
  await ask(page,question);
  const stored=coachReply(page);
  assert.deepEqual([stored.actualExecutionMode,stored.nuanceDetected,stored.councilRan,stored.modelLabel,stored.coachQuestion],
    ['solo_auto_council_off',true,false,'Actual fixture model',question]);
  assert.match(page.text('build-coach-thread'),/Answered by Actual fixture model alone/);
  assert.equal(hubCalls,2,'The failure does not trigger another provider request');
  await trusted(page,byText(page,'Run Model Council Now'));
  assert.equal(hubCalls,3,'Only the deliberate click requests a rerun');
});

test('RC9-01 both Coach routes reject punctuated refusals and do not treat the player as the search actor',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const {coachWebConsent}=require('../hub/ai');
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    const cases=[["I'll probably search the web later. Just check my gear.",false],
      ["Tomorrow, after a break, I'll probably search the web myself.",true],
      ["After dinner, I might look online for a guide.",false],
      ["Check whether I can look online for a guide.",false],
      ['I may eventually look up the web version on my own.',false],['I might check online myself.',true],
      ['Search the web? No, thanks. Just check my gear.',true],['Search the web? No—thanks.',false],
      ['Search the web? No. What changed in the latest patch?',true],["No, don't search.",true],
      ['Is my ring bad? No. Then search the web for a better one.',false,true]];
    for (const [question,webSearch,allowed=false] of cases) {
      assert.equal(coachWebConsent(question,webSearch),allowed,question);
      const response=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(response.status,200);
      assert.deepEqual(hub.calls.at(-1).tools,allowed?[{google_search:{}}]:undefined,endpoint+': '+question);
    }
  }
});

test('RC9-02 a positively measured first item cannot verify another equipment recommendation',async t=>{
  const receipt=positiveRingProof();
  for (const join of [', then ', ', and ', '; ', '. ']) {
    const answer='Equip Better Band in Ring 1'+join+'equip a new spear. This is a straight upgrade.';
    const {result}=await askWithSims(t,{...ringPlan,answer,simulationResults:[receipt]});
    assert.ok(codesOf(result).includes('unstructured_advice'),answer);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
});

test('RC9-03 both Coach routes verify every gem in semicolon and Markdown upgrade lists',async t=>{
  const spark={name:'Spark',level:9,requirementsByLevel:[{level:10,reqStr:0,reqDex:0,reqInt:40}]};
  const own={...build,skills:[...build.skills,{socketGroupIndex:2,activeSkill:spark}]};
  for (const answer of ['Raise Spark to 10; Elemental Weakness to 18.',
    'Raise these gems:\n- **Spark:** level 10\n- **Elemental Weakness:** level 18',
    'Gem level upgrades:\n1. Spark: 10\n2. Elemental Weakness: 18']) {
    const hub=await makeHub(t,{response:{answer,recommendationSummary:'Upgrade both now.'}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const response=await hub.post(endpoint,{build:own,question:'Which gem levels should I change?'});
      assert.equal(response.status,200);
      const result=await response.json();
      assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.targetLevel,w.available,w.required]),[['gem_attribute_shortfall',18,75,90]],answer);
      assert.doesNotMatch(result.tldr||result.recommendationSummary,/Upgrade both now/);
    }
  }
});

const jewelSlot='Tree Jewel 12345';
const jewelRequest={kind:'whatif',label:'Fixture jewel',slot:jewelSlot,itemText:'Rarity: UNIQUE\nThe Adorned\nDiamond\nItem Level: 80\n+60 to maximum Life'};
const jewelChange={kind:'gear_swap',slot:jewelSlot,itemName:'The Adorned'};
const jewelPlan={own:{...workerBuild,equipped:{...workerBuild.equipped,[jewelSlot]:{name:'Old Jewel'}}},
  answer:'Equip The Adorned in Tree Jewel 12345. This is a straight upgrade.',
  changes:[jewelChange],simRequests:[jewelRequest]};
const jewelProof=()=>({...positiveRingProof(),kind:'whatif',label:jewelRequest.label,slots:[jewelSlot],
  changes:[{...jewelChange,fromName:'Old Jewel'}]});

test('RC9-04 a wrapped duplicate limited-jewel result cannot prove a straight upgrade or enter the preview',async t=>{
  const {Pob2HeadlessEngine}=require('../overlay/pob-engine');
  const engine=new Pob2HeadlessEngine();
  engine.sendCommand=async command=>{
    assert.equal(command.cmd,'SIMULATE_WHATIF');
    const proof=jewelProof();
    return {...proof,after:{...proof.after,jewelLimitWarning:['The Adorned '+privateFixture]},
      warnings:Array(35).fill('Fixture harmless note.')};
  };
  const wrapped=await engine.simulateWhatIf('<PathOfBuilding2/>',{...jewelRequest,characterName:build.characterName});
  assert.equal(wrapped.warnings[0],'Jewel or equipment limit exceeded.');
  const {result}=await askWithSims(t,{...jewelPlan,simulationResults:[wrapped]});
  assert.deepEqual(codesOf(result),['net_swap_worse']);
  assert.doesNotMatch(result.answer,/This is a straight upgrade/);
  assert.match(result.answer,/equipment limit/);
  assert.equal(result.recommendationSummary,result.verificationPreview);
  assert.doesNotMatch(result.verificationPreview,/The Adorned|DO_NOT_SEND_TEST_TEXT/);
  assert.deepEqual(result.coachBugBundle.checks,[{code:'net_swap_worse'}]);
});

test('RC9-05 the Local Agent level warning keeps only its bounded code and values in notifications and reports',t=>{
  const {AgentInboxManager}=require('../hub/agent-inbox');
  const {captureCoachVerification}=require('../hub/coach-agent-verification');
  const own={...build,level:40,stats:{...build.stats,int:120},skills:[{activeSkill:{name:'Elemental Weakness',level:9,
    requirementsByLevel:[{level:18,reqLevel:70,reqStr:0,reqDex:0,reqInt:90}]}}]};
  const inbox=new AgentInboxManager({inboxDir:agentFolder(t),dataDir:agentFolder(t)});
  const {id}=inbox.createQuestion({feature:'buildCoach',question:'Question: Can I level my curse?',characterName:own.characterName,
    coachVerification:captureCoachVerification({build:own})});
  const record=inbox.recordAnswer(id,{answer:'You have enough Intelligence.',tldr:'Upgrade Elemental Weakness to level 18. '+privateFixture});
  assert.match(record.answer,/needs character level 70; the character is level 40/);
  assert.deepEqual(record.coachBugBundle.checks,[{code:'gem_level_shortfall',targetLevel:18,required:70,available:40}]);
  assert.equal(record.tldr,'Check before changing this gem: character level 70 needed; 40 available.');
  assert.equal(record.verificationPreview,record.tldr);
  assert.doesNotMatch(record.tldr+JSON.stringify(record.coachBugBundle),/Elemental Weakness|DO_NOT_SEND_TEST_TEXT/);
});

test('RC9-06 short-copy-only unaffordable advice is verified before leaving either Coach route',async t=>{
  const hub=await makeHub(t,{response:{answer:'You have 75 Intelligence.',recommendationSummary:'Upgrade Elemental Weakness to level 18 now.',
    tldr:'Upgrade Elemental Weakness to level 18 now. '+privateFixture}});
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    const response=await hub.post(endpoint,{build,question:'Is my build ready?'});
    assert.equal(response.status,200);
    const result=await response.json();
    assert.deepEqual(codesOf(result),['gem_attribute_shortfall']);
    assert.doesNotMatch(result.tldr||result.recommendationSummary,/Upgrade Elemental Weakness|DO_NOT_SEND_TEST_TEXT/);
    assert.match(result.verificationPreview,/90 Intelligence needed; 75 available/);
  }
});

test('RC9-09 local movement-speed loss blocks the straight-upgrade claim despite a Life gain',async t=>{
  const proof=positiveRingProof();
  const {result}=await askWithSims(t,{...ringPlan,answer:ringPlan.answer+' This is a straight upgrade.',simulationResults:[{
    ...proof,before:{...proof.before,moveSpeedPct:27},after:{...proof.after,moveSpeedPct:-3},
  }]});
  assert.deepEqual(codesOf(result),['net_swap_worse']);
  assert.match(result.answer,/Movement Speed/);
  assert.doesNotMatch(result.answer,/This is a straight upgrade/);
  assert.equal(result.recommendationSummary,result.verificationPreview);
});

test('RC9-10 both quoted and unquoted names with a leading The match the same measured jewel and slot',async t=>{
  for (const name of ['The Adorned','"The Adorned"']) {
    const {result}=await askWithSims(t,{...jewelPlan,answer:'Equip '+name+' in Tree Jewel 12345.',simulationResults:[jewelProof()]});
    assert.deepEqual(codesOf(result),[],name);
  }
});

test('RC9-11 descriptive character levels keep the reply and summary free of false gem warnings',async t=>{
  for (const answer of ['At level 82, your resistances are capped.','No changes needed. You are level 82.']) {
    const hub=await makeHub(t,{response:{answer,recommendationSummary:'Your current level is 82.'}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const response=await hub.post(endpoint,{build,question:'How do my defenses look?'});
      const result=await response.json();
      assert.deepEqual(codesOf(result),[]);
      assert.equal(result.verificationPreview,undefined);
      assert.doesNotMatch(result.tldr||result.recommendationSummary,/check before|review the build coach warnings/i);
    }
  }
});

test('R6 parity 01 explicit refusal to grant search beats the same opt-in on both public endpoints',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    for (const question of ["You aren't allowed to search the web.","Search the web? I'd prefer you didn't.",
      "I'd rather you didn't search.",'You are not permitted to look it up online.']) {
      for (const webSearch of [false,true]) {
        const response=await hub.post(endpoint,{build,question,webSearch});
        assert.equal(response.status,200);
        assert.equal(hub.calls.at(-1).tools,undefined,question);
      }
    }
    await hub.post(endpoint,{build,question:'Please check online for the official patch notes.'});
    assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
  }
});

test('R6 parity 02 same-turn lookups check both assigned sets without promoting mismatched or missing stats',async t=>{
  const gem={name:'Elemental Weakness',level:9,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:137}]};
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,stats:{...build.stats,int:150},
    skills:[{socketGroupIndex:1,activeSkill:gem,weaponSets:[1,2]}]};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Set '+weaponSet,weaponSet}));
  const simulationResults=simRequests.map(request=>({kind:'query',queryType:'stats',label:request.label,ok:true,
    characterName:own.characterName,weaponSetApplied:true,measuredWeaponSet:request.weaponSet,weaponSetCount:2,
    stats:{str:110,dex:165,int:request.weaponSet===1?150:70}}));
  const plan={own,simRequests,simulationResults,answer:'Upgrade Elemental Weakness to level 18.',
    changes:[{kind:'gem_level',gemName:gem.name,targetLevel:18,socketGroupIndex:1}]};
  const {result,prompt}=await askWithSims(t,plan);
  assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',70,137]]);
  assert.match(result.verificationWarnings[0].message,/Weapon Set 2/);
  assert.match(prompt,/Weapon Set 1: Str 110 \/ Dex 165 \/ Int 150/);
  assert.match(prompt,/Weapon Set 2: Str 110 \/ Dex 165 \/ Int 70/);
  for (const mismatch of [{measuredWeaponSet:1},{weaponSetApplied:false},{characterName:'Unrelated Fixture'},{characterName:undefined},{measuredWeaponSet:undefined},
    {stats:{...simulationResults[1].stats,weaponSet:1}}]) {
    const {result:held}=await askWithSims(t,{...plan,simulationResults:[simulationResults[0],{...simulationResults[1],...mismatch}]});
    assert.ok(held.verificationWarnings.some(w=>w.code==='gem_attributes_unknown'&&/Weapon Set 2/.test(w.message)));
    assert.ok(!held.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'));
  }
});

test('R6 parity 06 saved desktop weapon-set moves remain visible without contradictory unchanged labels',async t=>{
  const notable={id:'9928',name:'Embracing Frost',type:'Notable'};
  const tree={passiveNodes:['9928'],allocatedPassives:[notable],passiveNodeCount:1};
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{
    build:{parserVersion:1,rawXml:'',equipped:{},...tree,weaponSetNodes:{1:['9928'],2:[],3:[]}},
  })]});
  const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.deepEqual(saved.passives.weaponSetNodes,{1:['9928'],2:[],3:[]});
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const current={...tree,weaponSetNodes:{1:[],2:['9928'],3:[]},equipped:{}};
  const text=diffBuildsForCoach(current,saved,savedName).text;
  assert.match(text,/Embracing Frost \(9928\): Weapon Set I → Weapon Set II/);
  assert.doesNotMatch(text,/Unchanged from[^\n]*Embracing Frost/);
});


test('RC10-01 only a positive addressed request or explicit checkbox choice permits search, and refusals always win',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const samples=[
    ["Search the web? Please don't.",false,false],["Search the web? Please don't.",true,false],
    ['Search the web? I would prefer you not to.',false,false],['Search the web? I would prefer you not to.',true,false],
    ['Search the web?',false,false],['The guide says to check the web.',false,false],
    ['Search online only after I approve.',true,false],
    ["I'll probably check online after dinner.",false,false],['What changed in the latest patch?',false,false],
    ['Search the web for the official notes.',false,true],['Check online for the official notes.',false,true],
    ['Could you search the web for the official notes?',false,true],
    // An earlier offer followed only by "yes" no longer auto-enables search.
    ['Search the web? Yes.',false,false],['Search the web? Yes, search the web for the official notes.',false,true],
    ['Compare my builds.',true,true],
  ];
  for (const endpoint of ['/api/build/ask','/api/build/chat']) for (const [question,webSearch,allowed] of samples) {
    const response=await hub.post(endpoint,{build,question,webSearch});
    assert.equal(response.status,200,endpoint+': '+question);
    assert.deepEqual(hub.calls.at(-1).tools,allowed?[{google_search:{}}]:undefined,endpoint+': '+question);
  }
});

test('RC10-02 matching actual-set stats reach the answer as combat and attribute evidence together',async t=>{
  const stats={str:112,dex:165,int:65,weaponSet:1,combinedDps:765432,totalEhp:98765,life:3456,energyShield:850,
    mana:400,fireRes:75,fireResMax:80,coldRes:60,lightningRes:76,chaosRes:-12,ward:0,physMaxHit:3904};
  const request={kind:'query',queryType:'stats',label:'Stats for the current weapon set',weaponSet:1};
  const receipt={...request,ok:true,characterName:build.characterName,measuredWeaponSet:1,weaponSetApplied:true,weaponSetCount:2,stats};
  const run=row=>askWithSims(t,{own:{...build,activeWeaponSet:1},simRequests:[request],simulationResults:[row],answer:'Keep this build.'});
  const {prompt}=await run(receipt);
  assert.match(prompt,/Weapon Set 1: Str 112 \/ Dex 165 \/ Int 65/);
  for (const value of ['DPS=765432','EHP=98765','Life=3456','ES=850','Mana=400','Fire resistance=75',
    'Fire resistance cap=80','Cold resistance=60','Lightning resistance=76','Chaos resistance=-12','Ward=0','Physical max hit=3904']) {
    assert.ok(prompt.includes(value),value);
  }
  const mismatch=await run({...receipt,measuredWeaponSet:2});
  assert.doesNotMatch(mismatch.prompt,/765432|98765/);
});

test('RC10-03 an unmeasured second equipment object cannot borrow a measured ring claim',async t=>{
  const proof=positiveRingProof();
  for (const [join,second] of [[' and ','a new spear'],[' plus ','a new spear'],[', another ','spear'],[' and ','Black Sun Crest']]) {
    const answer='Equip Better Band in Ring 1'+join+second+'. This is a straight upgrade.';
    const {result}=await askWithSims(t,{...ringPlan,answer,simulationResults:[proof]});
    assert.ok(codesOf(result).some(code=>['unstructured_advice','gear_unverified'].includes(code)),answer);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
  const {result}=await askWithSims(t,{...ringPlan,simulationResults:[proof]});
  assert.deepEqual(result.verificationWarnings,[]);
});

test('RC10-04 both Coach routes check bought, socketed and listed gems against their actual requirements',async t=>{
  const own={...build,level:75,skills:[{socketGroupIndex:1,activeSkill:{...build.skills[0].activeSkill,
    requirementsByLevel:[{level:18,reqLevel:78,reqStr:0,reqDex:0,reqInt:90}]}}]};
  for (const answer of ['Socket a level 18 Elemental Weakness.','Buy a level 18 Elemental Weakness.',
    'Slot a level 18 Elemental Weakness.','- Elemental Weakness (Lv18)',
    'Gem upgrades:\n- **Elemental Weakness (level 18)**']) {
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const response=await hub.post(endpoint,{build:own,question:'What should I change?'});
      assert.equal(response.status,200);
      const result=await response.json();
      assert.ok(codesOf(result).includes('gem_level_shortfall'),answer);
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===75&&w.required===90),answer);
      assert.notEqual(result.tldr||result.recommendationSummary,answer);
    }
  }
});

test('RC10-05 a whole-ring result proves the combined gem plan only for its actual measurement set',async t=>{
  const original=positiveRingProof();
  const receipt={...original,before:{...original.before,weaponSet:1},after:{...original.after,int:95,weaponSet:1}};
  const own={...workerBuild,activeWeaponSet:1,
    skills:workerBuild.skills.map(group=>group.socketGroupIndex===1?{...group,weaponSets:[1],
      activeSkill:{...group.activeSkill,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:90}]}}:group)};
  const gem={kind:'gem_level',gemName:'Spark',targetLevel:18,socketGroupIndex:1};
  const setup={...ringPlan,own,changes:[...ringPlan.changes,gem],answer:'Equip Better Band in Ring 1. Raise Spark to level 18.'};
  const {result}=await askWithSims(t,{...setup,simulationResults:[receipt]});
  assert.deepEqual(result.verificationWarnings,[]);
  for (const after of [{...receipt.after,weaponSet:2},{...receipt.after,weaponSet:undefined}]) {
    const held=await askWithSims(t,{...setup,simulationResults:[{...receipt,after}]});
    assert.ok(codesOf(held.result).includes('gem_plan_unverified'));
    assert.ok(codesOf(held.result).includes('gear_unverified'));
  }
});

test('RC10-07 a Local Agent summary checks the second set after the captured build is saved and read',t=>{
  const {AgentInboxManager}=require('../hub/agent-inbox');
  const {captureCoachVerification}=require('../hub/coach-agent-verification');
  const own={...build,passiveNodes:[],activeWeaponSet:1,stats:{...build.stats,int:150},skills:[{
    ...build.skills[0],weaponSets:[1,2],activeSkill:{...build.skills[0].activeSkill,weaponSets:[1,2]}}]};
  const gemLookups=[1,2].map(measuredWeaponSet=>({tool:'get_character_stats',ok:true,data:{
    characterName:own.characterName,measuredWeaponSet,weaponSetCount:2,weaponSetMatched:true,
    stats:{...own.stats,int:measuredWeaponSet===1?150:70}}}));
  const captured=captureCoachVerification({build:own,gemLookups});
  assert.deepEqual(captured.skills[0].weaponSets,[1,2]);
  assert.deepEqual(captured.skills[0].activeSkill.weaponSets,[1,2]);
  const inbox=new AgentInboxManager({inboxDir:agentFolder(t),dataDir:agentFolder(t)});
  const {id}=inbox.createQuestion({feature:'buildCoach',question:'Question: Can I level my curse?',characterName:own.characterName,
    coachVerification:captured});
  const record=inbox.recordAnswer(id,{answer:'Use your current gear.',tldr:'Raise Elemental Weakness to level 18.'});
  assert.match(record.answer,/70 is available after the checked plan\.\s*on Weapon Set 2/);
  assert.equal(record.tldr,'Check before changing this gem: 90 Intelligence needed; 70 available.');
  assert.equal(record.verificationPreview,record.tldr);
});


test('R7 parity 01 neither route treats a waiting condition or the player’s later search as consent',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    for (const question of ["Search the web for Spark but don't do it yet.",'Search the web for Spark only if I say yes.',
      'Check my gear before I search the web.','Search online for the patch, but wait.',
      'Check online for the patch only after I approve.']) {
      for (const webSearch of [false,true]) {
        const response=await hub.post(endpoint,{build,question,webSearch});
        assert.equal(response.status,200,endpoint+': '+question);
        assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
      }
    }
    await hub.post(endpoint,{build,question:'Please check online for the latest Spark patch notes.'});
    assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
  }
});

test('R7 parity 02 gem swap prose blocks an unaffordable replacement on both Coach routes',async t=>{
  const own={...build,skills:[{...build.skills[0],activeSkill:{...build.skills[0].activeSkill,
    requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:137}]}}]};
  for (const verb of ['Swap to','Switch to','Change over to']) {
    const answer=verb+' a level 18 Elemental Weakness.';
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const response=await hub.post(endpoint,{build:own,question:'Can I use a higher curse gem?'});
      assert.equal(response.status,200);
      const result=await response.json();
      assert.deepEqual(result.verificationWarnings.map(row=>[row.code,row.available,row.required]),[['gem_attribute_shortfall',75,137]]);
      assert.notEqual(result.recommendationSummary||result.tldr,answer);
    }
  }
});

test('R7 parity 03 a saved Set I stat fallback never replaces a matched Set II measurement',async t=>{
  const gem={name:'Elemental Weakness',level:9,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:137}]};
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,stats:{...build.stats,int:150},
    skills:[{socketGroupIndex:1,activeSkill:gem,weaponSets:[2]}]};
  const requests=[{kind:'query',queryType:'stats',label:'General stats'},
    {kind:'query',queryType:'stats',label:'Measured second set',weaponSet:2}];
  const snapshot={kind:'query',queryType:'stats',label:requests[0].label,ok:true,fallback:true,
    characterName:own.characterName,measuredWeaponSet:1,stats:{...own.stats,weaponSet:1,dps:123456}};
  const real={kind:'query',queryType:'stats',label:requests[1].label,ok:true,weaponSetApplied:true,
    characterName:own.characterName,measuredWeaponSet:2,weaponSetCount:2,
    stats:{...own.stats,weaponSet:2,int:70,dps:789123}};
  const answer='Upgrade Elemental Weakness to level 18.';
  for (const [simRequests,simulationResults] of [
    [requests,[snapshot,real]],
    [requests,[{...snapshot,measuredWeaponSet:undefined},real]],
    [requests,[{...snapshot,ok:false,error:'Local live stat check did not finish'},real]],
    [[...requests].reverse(),[real,snapshot]],
    [[requests[1]],[real]],
  ]) {
    const {result,prompt}=await askWithSims(t,{own,simRequests,simulationResults,answer});
    assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',70,137]]);
    assert.match(result.verificationWarnings[0].message,/Weapon Set 2/);
    assert.match(prompt,/Weapon Set 2: Str 112 \/ Dex 165 \/ Int 70/);
    assert.doesNotMatch(prompt,/DPS=123456/);
  }
});

test('R7 parity 05 the real desktop saved-build adapter preserves Leg and Prospero’s Coin slots',async t=>{
  const slots=['Leg 1','Leg 2',"Prospero’s Coin 1","Prospero's Coin 2"];
  const names=['Stride','Pace','Fortune','Fate'];
  const wear=prefix=>Object.fromEntries(slots.map((slot,i)=>[slot,{name:prefix+' '+names[i]}]));
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{
    build:{parserVersion:1,rawXml:'',equipped:wear('Old')},
  })]});
  const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  assert.equal(saved.equipmentComplete,true);
  assert.equal(saved.equipped["Prospero's Coin 1"].name,'Old Fortune');
  const result=diffBuildsForCoach({equipped:wear('New')},saved,savedName);
  assert.deepEqual(result.gear.changed.sort(),slots.map((slot,i)=>slot.replace(/’/g,"'")+': Old '+names[i]+' → New '+names[i]+' (equipped details changed)').sort());
  assert.ok(!result.gear.unknown.length);
});

test('R7 parity 08 the next real Coach prompt gives fresh playstyle prose priority without local labels',async t=>{
  const {operationFromHabitPatch}=require('../hub/coach-habit-command');
  const {applyCoachHabitCorrection}=require('../hub/coach-memory');
  const latest='I use Lightning Spear only for bosses.';
  const olderA='I tend to keep my distance. '.repeat(10), olderB='I play very slowly on packs. '.repeat(10);
  const memory=[olderA,olderB,latest].reduce((saved,rationale,i)=>applyCoachHabitCorrection(saved,
    operationFromHabitPatch({playerNote:{entityKind:'playstyle',untagged:true,rationale}}),
    {playerConfirmed:true,characterId:build.characterName,now:'2026-12-27T0'+(i+1)+':00:00Z'}),{characterName:build.characterName});
  assert.equal(memory.habitNotes.length,3);
  const hub=await makeHub(t);
  await hub.ask({build,question:'How should I spend my next point?',characterMemory:memory});
  const prompt=promptOf(hub.calls.at(-1));
  assert.match(prompt,/PLAYER HABITS[^\n]*\n- I use Lightning Spear only for bosses\./);
  assert.equal(prompt.split(latest).length-1,1);
  assert.doesNotMatch(prompt,/#(?:[a-f0-9]{16})\b|hab_playstyle_/);
});


test('RC11-01 only an addressed web lookup or the explicit checkbox can grant search, and waiting or supplied material always blocks it',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const blocked=[
    'Search the web for Spark, but ask me first.',
    'Search the web for Spark. Wait for my approval.',
    'Could you check online for Spark? Get my confirmation before starting.',
    'Search online for Spark. Defer until I approve.',
    'Check my build against the patch notes I pasted below.',
    'Please compare my build with the attached excerpt.',
    'Use the patch notes below, even if the web option is checked.',
    "I'll check online myself. Please search the web for Spark.",
    'I might check the patch notes tonight. Can you check my gear?',
  ];
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    for (const question of blocked) for (const webSearch of [false,true]) {
      const result=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(result.status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    for (const [question,webSearch,useSearch] of [
      ['Check latest patch notes for Spark.',false,false],['Search the web for the official Spark patch notes.',false,true],
      ['Check online for Spark patch notes.',false,true],['Check my build.',true,true],
    ]) {
      const result=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(result.status,200);
      assert.deepEqual(hub.calls.at(-1).tools,useSearch?[{google_search:{}}]:undefined,question);
    }
  }
});

test('RC11-02 ordinary parenthetical gem levels verify both requirements before emitting short advice',async t=>{
  const own={...build,level:75,skills:[{...build.skills[0],activeSkill:{...build.skills[0].activeSkill,
    requirementsByLevel:[{level:18,reqLevel:78,reqStr:0,reqDex:0,reqInt:90}]}}]};
  for (const answer of ['Socket Elemental Weakness (level 18).','Buy Elemental Weakness (Lv18).',
    'Swap to Elemental Weakness (Lv18).','Switch to Elemental Weakness (Lvl18) for bosses.']) {
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const res=await hub.post(endpoint,{build:own,question:'Would a different curse gem fit?'});
      assert.equal(res.status,200);
      const result=await res.json();
      assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]).sort(),
        [['gem_attribute_shortfall',75,90],['gem_level_shortfall',75,78]]);
      assert.notEqual(result.tldr||result.recommendationSummary,answer);
      assert.match(result.answer,/Check before making these changes/);
    }
  }
});

test('RC11-03 the Hub verifies equipment on the selected coaching set instead of the older import set',async t=>{
  const own={...workerBuild,activeWeaponSet:1,measuredWeaponSet:1,selectedSkillGroups:[1],
    skills:workerBuild.skills.map((group,i)=>({...group,index:i+1,...(i===0?{weaponSets:[2]}:{})}))};
  const answer='Equip Better Band in Ring 1. This is a straight upgrade.';
  const output=positiveRingProof();
  const run=(set,int)=>askWithSims(t,{...ringPlan,own,answer,simulationResults:[{...output,
    before:{...output.before,weaponSet:set,int},after:{...output.after,weaponSet:set,int}}]});
  const wrong=await run(1,55);
  assert.ok(codesOf(wrong.result).includes('gear_unverified'));
  assert.doesNotMatch(wrong.result.answer,/This is a straight upgrade/i);
  const onlySelected=await run(2,87);
  assert.ok(codesOf(onlySelected.result).includes('gear_unverified'));
  const correct=await askWithSims(t,{...ringPlan,own,answer,...ringMeasurements()});
  assert.deepEqual(codesOf(correct.result),[]);
  assert.match(correct.result.answer,/This is a straight upgrade/);
});

test('RC11-04 equipment purchase and upgrade prose require an actual whole-item measurement',async t=>{
  for (const advice of ['Upgrade your amulet to a rare with +2 to all skill levels.','Buy a new ring with more life.',
    'Buy a better amulet with defensive modifiers.']) {
    const answer=advice+' This is a straight upgrade.';
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const res=await hub.post(endpoint,{build,question:'What should I change?'});
      assert.equal(res.status,200);
      const result=await res.json();
      assert.ok(codesOf(result).some(code=>['unstructured_advice','gear_unverified'].includes(code)),advice);
      assert.doesNotMatch(result.answer+' '+(result.tldr||result.recommendationSummary),/This is a straight upgrade/i);
    }
  }
});

test('RC11-05 the real desktop saved-build snapshot does not invent skill changes for pre-update weapon set lists',async t=>{
  const xml='<PathOfBuilding2><Build level="82" className="Witch"/><Tree><Spec nodes="9928"/></Tree>'+
    '<Skills><Skill enabled="true"><Gem nameSpec="Spark" skillId="Spark" level="9" enabled="true"/></Skill></Skills></PathOfBuilding2>';
  const current=parsePobXml(xml,{overrideCharacterName:'Fixture Current'});
  const {weaponSetCount,...older}=current;
  const previous={...older,characterName:savedName,skills:older.skills.map(group=>({...group,weaponSets:[1,2,3]}))};
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{build:previous})]});
  const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  assert.deepEqual(saved.skills.skills[0].weaponSets,[1,2,3]);
  assert.deepEqual(diffBuildsForCoach(current,saved,savedName).skills.changed,[]);
  const unlocked={...saved,weaponSetCount:3,passives:{...saved.passives,nodeIds:[...saved.passives.nodeIds,'50042']}};
  assert.ok(diffBuildsForCoach(current,unlocked,savedName).skills.changed.some(line=>line.includes('weapon set 1/2/3')));
});

test('RC11-07 whole-item Life gain does not hide measured Mana or Life regeneration losses',async t=>{
  const positive=positiveRingProof();
  for (const [key,before,after,label] of [['mana',620,450,'Mana'],['lifeRegen',80,0,'Life regeneration']]) {
    const receipt={...positive,before:{...positive.before,[key]:before},after:{...positive.after,[key]:after}};
    const {result}=await askWithSims(t,{...ringPlan,answer:'Equip Better Band in Ring 1. This is a straight upgrade.',simulationResults:[receipt]});
    assert.deepEqual(codesOf(result),['net_swap_worse']);
    assert.match(result.verificationWarnings[0].message,new RegExp(label));
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
});

test('RC11-08 saving and loading a Local Agent question preserves exactly the attributes on an equipped jewel',t=>{
  const {AgentInboxManager}=require('../hub/agent-inbox');
  const {captureCoachVerification}=require('../hub/coach-agent-verification');
  const own={...build,stats:{...build.stats,int:95},jewels:[{slot:'Jewel 12345',name:'Fixture Attribute Jewel',
    explicitMods:['+10 to Intelligence'],rawXml:privateFixture}]};
  const options={inboxDir:agentFolder(t),dataDir:agentFolder(t)};
  const captured=captureCoachVerification({build:own});
  assert.deepEqual(captured.jewels,[{slot:'tree jewel 12345',name:'Fixture Attribute Jewel',baseType:'',explicitMods:['+10 to Intelligence']}]);
  assert.doesNotMatch(JSON.stringify(captured.jewels),/DO_NOT_SEND_TEST_TEXT/);
  const {id}=new AgentInboxManager(options).createQuestion({feature:'buildCoach',question:'Question: Can I level this curse?',
    characterName:own.characterName,coachVerification:captured});
  const record=new AgentInboxManager(options).recordAnswer(id,{answer:'Remove Tree Jewel 12345. Raise Elemental Weakness to level 18.',
    changes:[{kind:'gear_swap',slot:'Jewel 12345',remove:true},{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18}]});
  assert.ok(record.coachBugBundle.checks.some(w=>w.code==='gem_attribute_shortfall'&&w.available===85&&w.required===90));
  assert.equal(record.tldr,'Check before changing this gem: 90 Intelligence needed; 85 available.');
});

test('RC11-09 verified Chaos Inoculation stats never put a contradictory zero chaos max hit in the answering prompt',async t=>{
  const request={kind:'query',queryType:'stats',label:'Fixture defenses'};
  const receipt={...request,ok:true,measuredWeaponSet:1,stats:{weaponSet:1,life:1,energyShield:5904,
    fireMaxHit:4200,chaosMaxHit:0,chaosImmune:true,chaosInoculation:true}};
  const {prompt}=await askWithSims(t,{simRequests:[request],simulationResults:[receipt],answer:'Check other damage types.'});
  assert.match(prompt,/Fire max hit=4200/);
  assert.match(prompt,/Immune to chaos damage/);
  assert.doesNotMatch(prompt,/Chaos max hit=0/i);
});


test('R8 parity 01 withdrawn, indirect and third-person lookup requests never send search tools',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const blocked=['Search the web for Spark. Wait!','Search the web for Spark. Forget it.',
    'Check my gear and tell me if I need to search the web.',
    'Check my gear before my friend checks the patch notes.',
    'Please verify online. Never mind!','Look up online for the build, but scratch that.'];
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    for (const question of blocked) for (const webSearch of [false,true]) {
      const result=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(result.status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    await hub.post(endpoint,{build,question:'Please search online for Spark.'});
    assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
  }
});

test('R8 parity 02 and 03 gem purchases verify level separately from quality and ignore disabled alternate-set copies',async t=>{
  const gem={name:'Elemental Weakness',level:9,enabled:true,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:137}]};
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,skills:[
    {index:1,weaponSets:[1],activeSkill:gem},{index:2,weaponSets:[2],enabled:false,activeSkill:{...gem,level:18}},
    {index:3,weaponSets:[2],activeSkill:{...gem,level:18,enabled:false}},
  ]};
  for (const answer of ['Buy a level 18, 20% quality Elemental Weakness.',
    'Buy a level 18,20% quality Elemental Weakness.','Buy Elemental Weakness at gem level 18.',
    'Buy a level 18 Elemental Weakness for Weapon Set 1.','Buy Elemental Weakness at gem level 18 on Weapon Set I.']) {
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const response=await hub.post(endpoint,{build:own,question:'Can I use a higher curse gem?'});
      assert.equal(response.status,200);
      const result=await response.json();
      assert.deepEqual(result.verificationWarnings.map(row=>[row.code,row.targetLevel,row.available,row.required]),
        [['gem_attribute_shortfall',18,75,137]],answer);
      assert.match(result.verificationWarnings[0].message,/Weapon Set 1/);
      assert.notEqual(result.recommendationSummary||result.tldr,answer);
    }
  }
});

test('R8 audit control an explicit helmet upgrade is still unproven without whole-item evidence',async t=>{
  const own={...build,equipped:{...build.equipped,Helmet:{name:'Old Crown',explicitMods:['+40 to Intelligence']}}};
  const answer='Upgrade your helmet to Goldrim. This is a straight upgrade.';
  const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    const response=await hub.post(endpoint,{build:own,question:'Should I get a different helmet?'});
    const result=await response.json();
    assert.ok(codesOf(result).some(code=>['gear_unverified','unstructured_advice'].includes(code)));
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
});

test('R8 parity 04 a separator belongs to the longest exact saved name through the Hub and desktop reader',async t=>{
  const names=['Storm Witch','Storm Witch · Bossing','Storm Witch; Bossing'];
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),...names.map((name,i)=>savedBuild(name,{
    build:{parserVersion:1,rawXml:'',equipped:{'Ring 1':{name:'Ring from fixture '+i}}},
  }))]});
  for (const [i,label] of names.entries()) {
    const saved=page.app.pobBridge.readCoachSavedBuild(label);
    assert.equal(saved.characterName,label);
    assert.equal(saved.equipped['Ring 1'].name,'Ring from fixture '+i);
  }
  const hub=await makeHub(t,{catalog:names});
  for (const label of names.slice(1)) {
    const response=await hub.ask({question:'Compare my build to '+label,savedBuildNames:[names[0]]});
    assert.ok(response.answer);
    assert.equal(hub.lookedUp.at(-1),label);
    assert.ok(promptOf(hub.calls.at(-1)).includes('Compared with '+label));
  }
  assert.equal(hub.lookedUp.includes(names[0]),false);
});

test('R8 parity 05 a deliberately clicked archived Council action uses the assistant’s stored question after 13 turns',async t=>{
  let count=0;
  const page=await openHero(t,{subTab:'coach',settings,answers:{
    'POST /api/build/chat':()=>++count===1?{...reply('First answer.'),actualExecutionMode:'solo_auto_council_off',
      nuanceDetected:true,councilRan:false}:reply('Ordinary answer '+count+'.'),
  }});
  const question='Compare my oldest boss setup with my current build.';
  await ask(page,question);
  for (let i=2;i<=13;i++) await ask(page,'New question '+i+'.');
  const memory=page.app.pobBridge.loadCharacterMemory('Hero');
  const archived=memory.chatArchive.find(row=>row.role==='assistant'&&row.text==='First answer.');
  assert.equal(archived.coachQuestion,question);
  assert.equal(memory.chatMessages.some(row=>row.role==='user'&&row.text===question),false);
  assert.equal(page.sent('POST /api/build/chat').length,13);
  const menu=page.el('build-coach-archived-council');
  assert.ok(menu);
  const rerun=menu.querySelector('button');
  rerun.dispatch('click',{isTrusted:false});
  await page.idle();
  assert.equal(page.sent('POST /api/build/chat').length,13);
  await trusted(page,rerun);
  const calls=page.sent('POST /api/build/chat');
  assert.equal(calls.length,14);
  assert.deepEqual([calls.at(-1).question,calls.at(-1).useCouncil,calls.at(-1).attachments,calls.at(-1).screenshots],
    [question,true,[],[]]);
  assert.equal(page.el('build-council-enabled-chk').checked,false);
});

test('R8 parity 06 mixed-set worker stats never replace the targeted set even when selection order changes',async t=>{
  const gem={name:'Elemental Weakness',level:9,requirementsByLevel:[{level:18,reqStr:0,reqDex:0,reqInt:137}]};
  const skills=[{index:1,socketGroupIndex:1,weaponSets:[2],activeSkill:{name:'Spark'}},
    {index:2,socketGroupIndex:2,weaponSets:[1],activeSkill:gem}];
  const requests=[{kind:'query',queryType:'stats',label:'Mixed skill stats'},
    {kind:'query',queryType:'stats',label:'Set I curse stats',weaponSet:1}];
  const receipts=requests.map((rq,i)=>({...rq,ok:true,characterName:build.characterName,weaponSetCount:2,
    ...(i===1?{weaponSetApplied:true}:{}),measuredWeaponSet:i===0?2:1,stats:{str:112,dex:165,int:i===0?150:70,weaponSet:i===0?2:1}}));
  for (const selectedSkillGroups of [[1,2],[2,1]]) {
    const own={...build,selectedSkillGroups,activeWeaponSet:1,measuredWeaponSet:1,skills,stats:{...build.stats,int:150}};
    const {result,prompt}=await askWithSims(t,{own,simRequests:requests,simulationResults:receipts,
      answer:'Upgrade Elemental Weakness to level 18.'});
    assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',70,137]]);
    assert.match(prompt,/Weapon Set 2: Str 112 \/ Dex 165 \/ Int 150/);
    assert.match(prompt,/Weapon Set 1: Str 112 \/ Dex 165 \/ Int 70/);
  }
});


test('RC12-01 consent is shared by Ask and Chat and capability questions or pending permission cannot start a search',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    for(const question of [
      'Can you search the web or do I need to enable it?','Can you search the web?',
      'Should I enable web search?','Do you search the web normally?','Search the web for Spark. Hold on.',
      'Search the web for Spark only after I give you the go-ahead.','Search the web for Spark. Stand by!',
      'Check online for the new patch. Pause until I authorize it.','Search the web for Spark tomorrow.',
      'Search the web for Spark. Ask me first.','Search the web for Spark. Wait!','Search the web for Spark. Forget it.',
      'Search the web for Spark. Wait for my approval.','Search online for Spark. Should I turn it on?',
    ]) for(const webSearch of [false,true]) {
      const response=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(response.status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    for(const [question,webSearch] of [['Please search the web for Spark now.',false],
      ['Can you check online for the official Spark patch notes?',false],['Compare my builds.',true]]) {
      const response=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(response.status,200);
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],question);
    }
  }
});

test('RC12-02 gem levels and quality are independent in both Coach routes',async t=>{
  const gem={...build.skills[0].activeSkill,requirementsByLevel:[{level:18,reqLevel:78,reqStr:0,reqDex:0,reqInt:90}]};
  const own={...build,level:75,skills:[{...build.skills[0],activeSkill:gem}]};
  for(const answer of ['Buy Elemental Weakness (level 18, 20% quality).','Socket Elemental Weakness (Lv18, 20% quality).',
    'Buy a 20% quality level 18 Elemental Weakness.','Buy a level 18, 20% quality Elemental Weakness.',
    'Buy a q20 level 18 Elemental Weakness.','Socket Elemental Weakness (Lv18, 20%q).',
    '- Elemental Weakness (level 18, q20)']) {
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const response=await hub.post(endpoint,{build:own,question:'Can I fit this curse?'});
      assert.equal(response.status,200);
      const result=await response.json();
      assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.targetLevel,w.available,w.required]).sort(),
        [['gem_attribute_shortfall',18,75,90],['gem_level_shortfall',18,75,78]],answer);
      assert.notEqual(result.tldr||result.recommendationSummary,answer);
    }
  }
});

test('RC12-03 an unmeasured replacement cannot spend the outgoing helmet’s Intelligence on a co-recommended gem',async t=>{
  const own={...build,stats:{...build.stats,int:100},equipped:{...build.equipped,Helmet:{name:'Old Crown',explicitMods:['+40 to Intelligence']}}};
  for(const gear of ['Change your helmet to Goldrim.','Get a new helmet with more Life.','Get a better helmet.']) {
    const answer=gear+' Raise Elemental Weakness to level 18. This is a straight upgrade.';
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const response=await hub.post(endpoint,{build:own,question:'What should I replace first?'});
      const result=await response.json();
      assert.ok(result.verificationWarnings.some(w=>w.code==='unstructured_advice'||w.code==='gear_unverified'));
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===60&&w.required===90),answer);
      assert.doesNotMatch(result.answer+' '+(result.tldr||result.recommendationSummary),/This is a straight upgrade/i);
    }
  }
  const hub=await makeHub(t,{response:{answer:'Keep your current helmet. Raise Elemental Weakness to level 18.'}});
  const harmless=await hub.ask({build:own,question:'Could I keep my gear?'});
  assert.deepEqual(harmless.verificationWarnings,[]);
});

test('RC12-05 verified gains never hide Energy Shield recovery, delayed recharge or other measured losses',async t=>{
  const positive=positiveRingProof();
  for(const [key,prior,next,label] of [
    ['esRegen',80,0,'Energy Shield regeneration'],['esRecharge',62.5,0,'Energy Shield recharge'],
    ['esRechargeDelay',2,4,'Energy Shield recharge delay'],['esLeech',80,0,'Energy Shield leech'],
    ['wardRegen',80,0,'Ward regeneration'],['netManaRegen',10,-50,'Net Mana regeneration'],
    ['manaNetRegen',10,-50,'Net Mana regeneration'],['life',1270,1220,'Life'],['energyShield',500,290,'Energy Shield'],
    ['mana',620,450,'Mana'],['totalEhp',5400,2800,'Effective Health Pool'],['combinedDps',920,410,'measured damage'],
    ['moveSpeedPct',27,-3,'Movement Speed'],['lifeRegen',80,0,'Life regeneration'],
  ]) {
    const receipt={...positive,before:{...positive.before,[key]:prior},after:{...positive.after,[key]:next}};
    const {result}=await askWithSims(t,{...ringPlan,answer:'Equip Better Band in Ring 1. This is a straight upgrade.',simulationResults:[receipt]});
    assert.ok(result.verificationWarnings.some(w=>w.code==='net_swap_worse'&&w.message.includes(label)),key);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
});

test('RC12-07 a Coach reply in Ask AI uses the same deliberate, attachment-free Council and correction controls',async t=>{
  let calls=0;
  const page=await openHero(t,{settings,answers:{'POST /api/build/chat':()=>++calls===1 ?
    {...reply('Keep your current setup.'),actualExecutionMode:'solo_auto_council_off',nuanceDetected:true,
      actualModelLabel:'Fixture Solo Model',councilRan:false} :
    {...reply('Council checked your build.'),actualExecutionMode:'council',councilRan:true}}});
  await page.receive('overlay:open-drawer',{tab:'ask'});
  const question='What should I upgrade next for bossing?';
  await page.type('ask-input',question);
  await page.click('ask-send-btn');
  const thread=()=>page.el('ask-chat-thread');
  assert.match(thread().textContent,/Model Council was off · Answered by Fixture Solo Model alone/);
  const correct=thread().querySelector('.coach-correct-btn');
  assert.ok(correct);
  await trusted(page,correct);
  assert.match(thread().textContent,/What should Build Coach remember or fix\?/);
  assert.equal(page.sent('POST /api/build/chat').length,1);
  await page.type('ask-input','My unsent next question.');
  const rerun=thread().querySelector('.coach-run-council-btn');
  rerun.dispatch('click',{isTrusted:false});
  await page.idle();
  assert.equal(page.sent('POST /api/build/chat').length,1);
  await trusted(page,rerun);
  const requests=page.sent('POST /api/build/chat');
  assert.equal(requests.length,2);
  assert.deepEqual([requests[1].question,requests[1].useCouncil,requests[1].attachments,requests[1].screenshots],[question,true,[],[]]);
  assert.equal(page.el('ask-input').value,'My unsent next question.');
  assert.match(thread().textContent,/Council checked your build/);
});

test('RC12-08 real saved snapshots state the before and after quality, sockets, item level and rarity',async t=>{
  const equipment={name:'Old Crown',baseType:'Iron Crown',quality:0,sockets:0,itemLevel:70,rarity:'Rare'};
  const active={equipped:{Helmet:{...equipment,quality:20,sockets:2,itemLevel:80,rarity:'Unique'}}};
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{
    build:{parserVersion:1,rawXml:'',equipped:{Helmet:equipment}},
  })]});
  const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const report=diffBuildsForCoach(active,saved,savedName);
  for(const change of ['quality: 0% → 20%','sockets: 0 → 2','item level: 70 → 80','rarity: rare → unique']) {
    assert.ok(report.gear.changed[0].includes(change),change);
    assert.ok(report.text.includes(change),change);
  }
  assert.doesNotMatch(report.text,/equipped details changed/);
});


test('R9 parity 01 neither asking about search nor quoting it grants consent on either Coach endpoint',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    for(const question of [
      'Why would you search the web?', 'How could the assistant search online?',
      'Would searching the web help?', 'Should you search the web for this?',
      "My guide says: 'Search the web for Spark'. Is that good advice?",
      'My guide says: "Search the web for Spark". Is that good advice?',
      '“Search the web for Spark” is quoted from a guide.',
      'The guide suggests ‘Search the web for Spark’. What do you think?',
      'Search the web for Spark. Ask before searching.',
      'Search the web for Spark. Actually, answer locally instead.',
      'Check online for Spark. Please respond entirely offline.',
    ]) for(const webSearch of [false,true]) {
      const response=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(response.status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    for(const question of ['Search the web for "Spark".','Can you check online for sources about "Spark"?']) {
      const response=await hub.post(endpoint,{build,question,webSearch:false});
      assert.equal(response.status,200);
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
    }
  }
});

test('R9 parity 02 a matched whole-item receipt keeps mana regeneration, net sustain and per-second cost',async t=>{
  const base=positiveRingProof();
  const {manaRegen:oldRegen,netManaRegen:oldNet,manaNetRegen:oldAlias,...before}=base.before;
  const {manaRegen:newRegen,netManaRegen:newNet,manaNetRegen:newAlias,...after}=base.after;
  const check=async(receipt,expected)=>{
    const {result}=await askWithSims(t,{...ringPlan,answer:'Equip Better Band in Ring 1. This is a straight upgrade.',
      simulationResults:[receipt]});
    assert.ok(result.verificationWarnings.some(row=>row.code==='net_swap_worse'&&expected.every(text=>row.message.includes(text))));
    assert.doesNotMatch(result.answer,/This is a straight upgrade/);
  };
  await check({...base,before:{...before,manaRegen:80,manaNetRegen:10,manaCostPerSec:70},
    after:{...after,manaRegen:50,netManaRegen:-20,manaCostPerSec:100}},['Mana regeneration','Net Mana regeneration','Mana cost per second']);
  await check({...base,before,after,manaSustainDelta:{regenBefore:80,regenAfter:50,netBefore:10,netAfter:-20}},
    ['Mana regeneration','Net Mana regeneration']);
});

test('R9 parity 03 weapon-set ordinals constrain the same structured gem upgrade to the intended measurement',async t=>{
  const name='Elemental Weakness';
  const own={...build,level:82,activeWeaponSet:1,weaponSetCount:2,stats:{...build.stats,int:150},
    skills:[{...build.skills[0],weaponSets:[1],activeSkill:{name,level:9,
      requirementsByLevel:[{level:18,reqLevel:78,reqStr:0,reqDex:0,reqInt:137}]}}]};
  const queries=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Measured set '+weaponSet,weaponSet}));
  const measured=queries.map(query=>({...query,ok:true,characterName:own.characterName,weaponSetApplied:true,
    measuredWeaponSet:query.weaponSet,weaponSetCount:2,stats:{str:112,dex:165,int:query.weaponSet===1?150:75,weaponSet:query.weaponSet}}));
  for(const label of ['first','1st','primary','second','2nd','secondary','alternate','third','3rd']) {
    const {result}=await askWithSims(t,{own,simRequests:queries,simulationResults:measured,
      changes:[{kind:'gem_level',gemName:name,targetLevel:18,socketGroupIndex:1}],
      answer:'Buy a level 18 Elemental Weakness for your '+label+' weapon set.'});
    if (['first','1st','primary'].includes(label)) assert.deepEqual(result.verificationWarnings,[],label);
    else if (['third','3rd'].includes(label)) assert.deepEqual(codesOf(result),['gem_plan_unverified'],label);
    else assert.deepEqual(result.verificationWarnings.map(row=>[row.code,row.available,row.required]),
      [['gem_attribute_shortfall',75,137]],label);
  }
});

test('R9 parity 04 both routes check gem purchase level shorthand without taking quality for level',async t=>{
  const base={...build.skills[0].activeSkill,requirementsByLevel:[{level:18,reqLevel:78,reqStr:0,reqDex:0,reqInt:90}]};
  for(const answer of ['Buy an 18/20 Elemental Weakness gem.','Buy Elemental Weakness L18 Q20.','Socket a 18 / 17 Elemental Weakness.','Equip Elemental Weakness L18, Q15.']) {
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const response=await hub.post(endpoint,{build:{...build,level:77,skills:[{...build.skills[0],activeSkill:base}]},question:'Will this curse work?'});
      const result=await response.json();
      assert.deepEqual(result.verificationWarnings.map(row=>[row.code,row.targetLevel,row.available,row.required]).sort(),
        [['gem_attribute_shortfall',18,75,90],['gem_level_shortfall',18,77,78]],answer);
      assert.notEqual(result.tldr||result.recommendationSummary,answer);
    }
  }
});

test('R9 parity 05 named but unmeasured replacements cannot be described as proven upgrades',async t=>{
  const own={...build,equipped:{...build.equipped,Helmet:{name:'Old Crown',explicitMods:['+40 to Intelligence']}}};
  for (const answer of ['Switch to Goldrim. This is a straight upgrade.','I recommend Goldrim as your new helmet.',
    'Change over to Goldrim. This is a straight upgrade.']) {
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const response=await hub.post(endpoint,{build:own,question:'What is the next upgrade?'});
      const result=await response.json();
      assert.ok(codesOf(result).some(code=>['gear_unverified','unstructured_advice'].includes(code)),answer);
      assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
      assert.notEqual(result.tldr||result.recommendationSummary,answer);
    }
  }
  const control=await makeHub(t,{response:{answer:'Switch to your second weapon set. Keep the helmet.'}});
  assert.deepEqual((await control.ask({build:own,question:'How do I use this setup?'})).verificationWarnings,[]);
});

test('R9 parity 07 matched current level beats stale import but another character or set cannot donate it',async t=>{
  const own={...build,level:77,activeWeaponSet:1,stats:{...build.stats,int:110},skills:[{...build.skills[0],
    activeSkill:{...build.skills[0].activeSkill,requirementsByLevel:[{level:18,reqLevel:78,reqStr:0,reqDex:0,reqInt:90}]}}]};
  const req={kind:'query',queryType:'stats',label:'Measure current character',weaponSet:1};
  const receipt={...req,ok:true,characterName:own.characterName,measuredWeaponSet:1,weaponSetApplied:true,
    stats:{str:110,dex:111,int:110,weaponSet:1},calculatedFor:{level:78}};
  const answer='Raise Elemental Weakness to level 18.';
  for(const [row,passes] of [[receipt,true],[{...receipt,characterName:'Wrong Character'},false],
    [{...receipt,measuredWeaponSet:2},false],[{...receipt,calculatedFor:{level:78,characterName:'Wrong Character'}},false]]) {
    const {result}=await askWithSims(t,{own,answer,simRequests:[req],simulationResults:[row]});
    if (passes) assert.deepEqual(result.verificationWarnings,[]);
    else assert.ok(result.verificationWarnings.some(w=>w.code==='gem_level_shortfall'&&w.available===77&&w.required===78));
  }
  const hub=await makeHub(t,{response:{answer}});
  const response=await hub.post('/api/build/ask',{build:{...own,importedAt:17},question:'Can I level it?',
    pobLab:{characterName:own.characterName,importedAt:17,calculatedFor:{level:78},stats:{int:110}}});
  assert.deepEqual((await response.json()).verificationWarnings,[]);
});

test('R9 parity 08 both separator-specific saved names coexist and produce both comparisons in one turn',async t=>{
  const names=['Storm Witch · Bossing','Storm Witch; Bossing'];
  const question='Compare my build with '+names.join(' and ');
  const {findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  assert.deepEqual(findMentionedSavedBuilds(question,['Storm Witch',...names].reverse()),names);
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),...names.map((name,i)=>savedBuild(name,{
    build:{parserVersion:1,rawXml:'',equipped:{'Ring 1':{name:'Archive Ring '+i}}},
  }))]});
  for (const [i,name] of names.entries()) {
    const snapshot=page.app.pobBridge.readCoachSavedBuild(name);
    assert.equal(snapshot.characterName,name);
    assert.equal(snapshot.equipped['Ring 1'].name,'Archive Ring '+i);
  }
  const hub=await makeHub(t,{catalog:['Storm Witch',...names].reverse()});
  await hub.ask({question});
  assert.deepEqual(hub.lookedUp,names);
  const prompt=promptOf(hub.calls.at(-1));
  assert.ok(names.every(name=>prompt.includes('Compared with '+name)));
});


test('RC13-01 polite web requests need a concrete topic and later words can withdraw consent',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    for(const question of [
      'Can you search the web without my consent?','Can you search the web if I ask you to?',
      'Search the web for Spark when I say go.', "Search the web for Spark. On second thought, don't.",
      'Could you search the web for Spark if I give permission?','Would you check online once I tell you?',
      'Can you search online for me?', 'Search online for Spark.\nDo not.',
      'Look up online how this boss works. Hold on!',
    ]) for(const webSearch of [false,true]) {
      const response=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(response.status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    for(const question of ['Can you search the web for the official patch notes?',
      'Could you look up online how this boss works?','Look up online how this boss works.']) {
      const response=await hub.post(endpoint,{build,question,webSearch:false});
      assert.equal(response.status,200);
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],question);
    }
  }
});

const rc13Curse=(reqLevel=78,reqInt=90)=>({...build.skills[0],activeSkill:{...build.skills[0].activeSkill,
  requirementsByLevel:[{level:18,reqLevel,reqStr:0,reqDex:0,reqInt}]}});

test('RC13-02 purchase suffix shorthand and general recommendation verbs check level and attributes on both endpoints',async t=>{
  const own={...build,level:75,skills:[rc13Curse()]};
  for(const answer of ['Buy Elemental Weakness (18/20).','Buy Elemental Weakness 18/20.',
    'Buy an 18/20 Elemental Weakness.','I recommend a level 18 Elemental Weakness.',
    'Try a level 18 Elemental Weakness.','Consider a level 18 Elemental Weakness.','Go with a level 18 Elemental Weakness.',
    'I suggest Elemental Weakness (18 / 16).']) {
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Can I equip a stronger gem?'})).json();
      assert.deepEqual(result.verificationWarnings.map(row=>[row.code,row.targetLevel,row.available,row.required]).sort(),
        [['gem_attribute_shortfall',18,75,90],['gem_level_shortfall',18,75,78]],answer);
      assert.notEqual(result.tldr||result.recommendationSummary,answer);
    }
  }
  const control=await makeHub(t,{response:{answer:'At level 75, your current Elemental Weakness is fine.'}});
  assert.deepEqual((await control.ask({build:own,question:'How am I doing?'})).verificationWarnings,[]);
});

test('RC13-03 inflected replacement and removal recommendations stop relying on the outgoing helmet',async t=>{
  const own={...build,level:82,stats:{...build.stats,int:100},skills:[rc13Curse()],
    equipped:{...build.equipped,Helmet:{name:'Old Crown',explicitMods:['+40 to Intelligence']}}};
  for(const wording of ['I recommend replacing your helmet with Goldrim.',
    'Try upgrading your helmet to Goldrim.','Consider swapping your helmet for Goldrim.',
    'I suggest changing your helmet to Goldrim.','I recommend buying a new helmet.',
    'Consider equipping Goldrim as your helmet.','Try removing your helmet.','I recommend dropping your helmet.',
    'I recommend taking off your helmet.']) {
    const answer=wording+' Raise Elemental Weakness to level 18. This is a straight upgrade.';
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'What exact gear should I change?'})).json();
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===60&&w.required===90),wording);
      assert.ok(codesOf(result).includes('gem_plan_unverified'),wording);
      assert.ok(codesOf(result).some(code=>['unstructured_advice','gear_unverified'].includes(code)),wording);
      assert.doesNotMatch(result.answer,/This is a straight upgrade/);
    }
  }
});

test('RC13-04 headings, parentheticals and short set names all route through the explicit weapon-set measurement',async t=>{
  const own={...build,level:82,activeWeaponSet:1,weaponSetCount:2,stats:{...build.stats,int:150},
    skills:[{...rc13Curse(78,137),weaponSets:[1]}]};
  const queries=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Measured set '+weaponSet,weaponSet}));
  const measurements=queries.map(query=>({...query,ok:true,characterName:own.characterName,weaponSetApplied:true,
    measuredWeaponSet:query.weaponSet,weaponSetCount:2,stats:{str:112,dex:165,int:query.weaponSet===1?150:75,weaponSet:query.weaponSet}}));
  for (const answer of ['Buy a level 18 Elemental Weakness for your second weapon set.',
    'Weapon Set II: Buy a level 18 Elemental Weakness.','Buy a level 18 Elemental Weakness (Weapon Set II only).',
    'Buy a level 18 Elemental Weakness for Set II.','Set 2: Buy a level 18 Elemental Weakness.']) {
    const {result}=await askWithSims(t,{own,simRequests:queries,simulationResults:measurements,answer,
      changes:[{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18,socketGroupIndex:1}]});
    assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',75,137]],answer);
  }
});

test('RC13-05 both Coach routes and the delayed local answer use the same matched Lab level in either direction',async t=>{
  const answer='Raise Elemental Weakness to level 18.';
  const direct=await makeHub(t,{response:{answer}});
  const local=await makeHub(t,{extraSettings:{aiMode:'agent-inbox',agentInboxDir:agentFolder(t)}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    for(const [imported,measured] of [[77,78],[78,77]]) {
      const own={...build,level:imported,importedAt:'2026-12-01T10:00:00.000Z',stats:{...build.stats,int:110},skills:[rc13Curse()]};
      const pobLab={characterName:own.characterName,importedAt:own.importedAt,calculatedFor:{level:measured},stats:{int:110}};
      const payload={build:own,pobLab,question:'Is this gem level usable?'};
      const straight=await (await direct.post(endpoint,payload)).json();
      const queued=await (await local.post(endpoint,payload)).json();
      const id=queued.pendingQuestionId || /\(([^)]+)\)/.exec(queued.answer)?.[1];
      assert.ok(id);
      const response=await local.post('/api/agent/questions/'+encodeURIComponent(id)+'/answer',{answer});
      assert.equal(response.status,200);
      const stored=(await response.json()).answer;
      assert.equal(straight.verificationWarnings.some(row=>row.code==='gem_level_shortfall'),measured===77);
      assert.equal(stored.coachBugBundle.checks.some(row=>row.code==='gem_level_shortfall'),measured===77);
      if(measured===77) assert.match(stored.answer,/needs character level 78; the character is level 77/);
      else assert.doesNotMatch(stored.answer,/needs character level/);
    }
  }
});

test('RC13-06 canonical alternate weapon slots stay intact and hand aliases follow the evaluated set',async t=>{
  const weapon=(name,roll)=>({name,explicitMods:['+'+roll+' to Intelligence']});
  const own={...build,level:82,activeWeaponSet:2,stats:{...build.stats,int:100},skills:[rc13Curse()],
    equipped:{...build.equipped,'Weapon 1':weapon('Set One Wand',10),'Weapon 2':weapon('Set One Shield',10),
      'Weapon 1 Swap':weapon('Set Two Wand',40),'Weapon 2 Swap':weapon('Set Two Shield',40)}};
  for(const [noun,slot] of [['Weapon 1 Swap','Weapon 1 Swap'],['Weapon 2 Swap','Weapon 2 Swap'],
    ['your main hand','Weapon 1 Swap'],['your off-hand','Weapon 2 Swap']]) {
    const answer='Replace '+noun+' with a wand. Raise Elemental Weakness to level 18.';
    const hub=await makeHub(t,{response:{answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'What is the effect of the replacement?'})).json();
      assert.ok(result.verificationWarnings.some(w=>w.code==='unstructured_advice'&&
        w.message.toLowerCase().includes(slot.toLowerCase()+ ' before swapping')),noun);
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===60&&w.required===90),noun);
    }
  }
});

test('RC13-08 the real saved reader and Hub compare selected main skill even with the same equipped gems',async t=>{
  const xml=index=>'<PathOfBuilding2><Build level="82" className="Witch" mainSocketGroup="'+index+'"/><Tree><Spec nodes="9928"/></Tree><Skills>'+
    ['Spark','Orb of Storms'].map(name=>'<Skill enabled="true"><Gem nameSpec="'+name+'" skillId="'+name+'" level="9" enabled="true"/></Skill>').join('')+
    '</Skills></PathOfBuilding2>';
  const current=parsePobXml(xml(1),{overrideCharacterName:'Fixture Current'});
  const previous=parsePobXml(xml(2),{overrideCharacterName:savedName});
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{build:previous})]});
  const snapshot=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.equal(snapshot.mainSocketGroup,2);
  assert.equal(snapshot.mainSkillName,'Orb of Storms');
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const compared=diffBuildsForCoach(current,snapshot,savedName);
  assert.deepEqual(compared.skills.changed,[]);
  assert.match(compared.text,/Main skill: Orb of Storms → Spark/);
  const hub=await makeHub(t,{savedSnapshot:name=>name===savedName?snapshot:null});
  const result=await hub.ask({build:current,question:'Did the main skill change from Fixture Lightning Spear?'});
  assert.ok(result.ok);
  assert.match(promptOf(hub.calls.at(-1)),/Main skill: Orb of Storms → Spark/);
});


test('RC14-01 an explicit search survives follow-up details unless consent is withdrawn',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    for (const question of ['Check if web search is enabled.','Check if my build works online.',
      'Search the web for Spark. I changed my mind.','Search the web for Spark. Disregard that.',
      'Search the web for Spark. Just kidding.','Search the web for Spark. Never mind.',
      'Search the web for Spark. Forget it.','Search the web for Spark. Wait!']) for(const webSearch of [false,true]) {
      const response=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(response.status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    for (const question of ['Search the web for Spark. Keep my armor as-is.',
      'Please check the web for Spark.\nOne small detail.','Please search the web for Spark. "I have enough Spirit."']) {
      await hub.post(endpoint,{build,question,webSearch:false});
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],question);
    }
    for (const [question,webSearch] of [
      ['Why did you search the web last time? Please check online for the latest patch notes.',false],
      ['Check the web for official Spark notes.',false],['Can you check online for Spark notes?',false],
      ['Tell me if the build needs more Spirit. Check online how this boss works.',false],
      ['Search the web for Spark. Here is one more detail.',true],['Please check my build.',true],
    ]) {
      await hub.post(endpoint,{build,question,webSearch});
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],question);
    }
  }
});

test('RC14-02 set headings and clauses scope later gems until a new section or explicit set',async t=>{
  const own={...build,level:82,activeWeaponSet:1,weaponSetCount:2,stats:{...build.stats,int:150},
    skills:[{...rc13Curse(78,137),weaponSets:[1]}]};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Measured weapon set '+weaponSet,weaponSet}));
  const simulationResults=simRequests.map(row=>({...row,ok:true,characterName:own.characterName,weaponSetApplied:true,
    measuredWeaponSet:row.weaponSet,weaponSetCount:2,stats:{str:112,dex:165,int:row.weaponSet===1?150:75,weaponSet:row.weaponSet}}));
  const changes=[{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18,socketGroupIndex:1}];
  for(const answer of ['Weapon Set II:\n\n- Buy a level 18 Elemental Weakness.',
    'Weapon Set 2:\n  - Buy a level 18 Elemental Weakness.','Set II:\n  Buy a level 18 Elemental Weakness.',
    '### Weapon Set II\n1. Buy a level 18 Elemental Weakness.',
    '### Weapon Set II\n#### Gem upgrades\n- Buy a level 18 Elemental Weakness.',
    'Swap to Weapon Set II and raise Elemental Weakness to level 18.',
    'Switch to Weapon Set 2, then buy a level 18 Elemental Weakness.']) {
    const {result}=await askWithSims(t,{own,simRequests,simulationResults,answer,changes});
    assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===75&&w.required===137),answer);
    assert.notEqual(result.recommendationSummary,answer);
  }
  for(const answer of ['Weapon Set II:\n### Other notes\n- Buy a level 18 Elemental Weakness.',
    'Weapon Set II:\nWeapon Set I:\n- Buy a level 18 Elemental Weakness.',
    'Weapon Set II:\n---\n- Buy a level 18 Elemental Weakness.',
    'Switch to Weapon Set II. Buy a level 18 Elemental Weakness.']) {
    const {result}=await askWithSims(t,{own,simRequests,simulationResults,answer,changes});
    assert.deepEqual(result.verificationWarnings,[],answer);
  }
});

test('RC14-03 named gear advice requires proof and removes outgoing attribute bonuses on both routes',async t=>{
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Old Crown',explicitMods:['+30 to Intelligence']}}};
  for(const gear of ['I recommend a Goldrim helmet.','Consider a Goldrim helmet.','Try a Goldrim helmet.',
    'I suggest a Goldrim helmet.','Consider a Watcher Crown helmet with more Life.']) {
    const answer=gear+' This is a straight upgrade. Raise Elemental Weakness to level 18.';
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Which upgrade should I make?'})).json();
      assert.ok(result.verificationWarnings.some(w=>w.code==='unstructured_advice' || w.code==='gear_unverified'),gear);
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137),gear);
      assert.ok(codesOf(result).includes('gem_plan_unverified'),gear);
      assert.doesNotMatch(result.answer,/This is a straight upgrade/);
    }
  }
});

test('RC14-04 ordinary passive recommendations cannot inherit the proof of a measured ring',async t=>{
  for(const passive of ['I recommend allocating Focused Thrust.','You should path to Focused Thrust.',
    'I suggest refunding Crystal Elixir.','Consider speccing into Focused Thrust.',
    'Try unspeccing from Crystal Elixir.','You could deallocate Crystal Elixir.']) {
    const answer='Equip Better Band in Ring 1. '+passive+' This is a straight upgrade.';
    const {result}=await askWithSims(t,{...ringPlan,answer,simulationResults:[positiveRingProof()]});
    assert.ok(result.verificationWarnings.some(row=>row.code==='passives_unverified' ||
      row.code==='unstructured_advice' && /passive/.test(row.message)),passive);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/);
    assert.notEqual(result.recommendationSummary,answer);
  }
  const {result}=await askWithSims(t,{...ringPlan,answer:'Equip Better Band in Ring 1. The route to Focused Thrust stays the same.',
    simulationResults:[positiveRingProof()]});
  assert.deepEqual(result.verificationWarnings,[]);
});

test('RC14-05 hyphens and gem descriptors do not hide the target level on either route',async t=>{
  const own={...build,level:65,skills:[rc13Curse(78,137)]};
  for(const answer of ['Buy a level-18 Elemental Weakness.','Buy a lvl-18 Elemental Weakness.',
    'Buy a lv-18 Elemental Weakness.','Buy an Elemental Weakness gem at level 18.',
    'Raise the Elemental Weakness curse to level-18.','Socket an Elemental Weakness skill at level 18.']) {
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Can I use this higher-level curse?'})).json();
      assert.deepEqual(result.verificationWarnings.map(row=>[row.code,row.available,row.required]).sort(),
        [['gem_attribute_shortfall',75,137],['gem_level_shortfall',65,78]],answer);
      assert.notEqual(result.tldr||result.recommendationSummary,answer);
    }
  }
});

test('RC14-06 the saved reader and Hub preserve the selected sub-skill without reporting gem changes',async t=>{
  const xml=i=>'<PathOfBuilding2><Build level="82" className="Witch" mainSocketGroup="1"/><Tree><Spec nodes="9928"/></Tree>'+
    '<Skills><Skill enabled="true" mainActiveSkill="'+i+'">'+
    ['Cast on Critical','Comet','Arc'].map(name=>'<Gem nameSpec="'+name+'" skillId="'+name.replace(/\W/g,'')+'Player" level="9" enabled="true"/>').join('')+
    '</Skill></Skills></PathOfBuilding2>';
  const active=parsePobXml(xml(3),{overrideCharacterName:'Fixture Current'});
  const old=parsePobXml(xml(2),{overrideCharacterName:savedName});
  assert.deepEqual([active.mainSocketGroup,active.mainActiveSkill,active.mainActiveSkillName],[1,3,'Arc']);
  assert.deepEqual([old.mainSocketGroup,old.mainActiveSkill,old.mainActiveSkillName],[1,2,'Comet']);
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{build:old})]});
  const snapshot=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.deepEqual([snapshot.mainSocketGroup,snapshot.mainActiveSkill,snapshot.mainActiveSkillName],[1,2,'Comet']);
  assert.deepEqual([snapshot.skills.skills[0].mainActiveSkill,snapshot.skills.skills[0].mainActiveSkillName],[2,'Comet']);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const diff=diffBuildsForCoach(active,snapshot,savedName);
  assert.deepEqual(diff.skills.changed,[]);
  assert.match(diff.text,/Main skill: Comet → Arc/);
  const hub=await makeHub(t,{savedSnapshot:name=>name===savedName?snapshot:null});
  const reply=await hub.ask({build:active,question:'Compare my selected skill with Fixture Lightning Spear.'});
  assert.equal(reply.ok,true);
  assert.match(promptOf(hub.calls.at(-1)),/Main skill: Comet → Arc/);
});

test('RC15-01 only an adjacent explicit lookup grants automatic search on either endpoint',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    for(const question of ['Verify if web search is enabled.','Can you verify whether my build works online?',
      'Check whether Path of Building can run online.','Please confirm if my filter works on the internet.',
      'Read my item stats online in my build.','Browse my saved league builds online.',
      'Verify my build works online.','Verify that my online build is fine.']) {
      await hub.post(endpoint,{build,question,webSearch:false});
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    for(const question of ['Search the internet for official Spark changes.','Browse the web for the official notes.',
      'Look up online how the boss works.','Verify the item in my build. Then check the web for patch notes.',
      'Use the web to find the official patch notes.','Verify this online.',
      'Verify online for the official patch notes.','Please verify the Spark patch notes online.']) {
      await hub.post(endpoint,{build,question,webSearch:false});
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],endpoint+': '+question);
    }
  }
});

test('RC15-02 complete cancellation commands block search even without an object',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    for(const suffix of ['. Please cancel.',', actually cancel.',';\nAbort!','. Disregard.','. Scratch that.',
      ' — please abort.',', but cancel.']) for(const webSearch of [false,true]) {
      const question='Search the web for Spark'+suffix;
      await hub.post(endpoint,{build,question,webSearch});
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    await hub.post(endpoint,{build,question:'Search the web for how animation cancel works.',webSearch:false});
    assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
  }
});

test('RC15-03 both objects of one gear-and-gem recommendation are checked together',async t=>{
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Old Crown',explicitMods:['+30 to Intelligence']}}};
  for(const plan of ['I recommend a Goldrim helmet and a level 18 Elemental Weakness.',
    'Consider a Goldrim helmet, plus a level 18 Elemental Weakness.',
    'I recommend a level 18 Elemental Weakness and a Goldrim helmet.',
    'Buy a Goldrim helmet and a level 18 Elemental Weakness.']) {
    const answer=plan+' This is a straight upgrade.';
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Which upgrades should I use?'})).json();
      assert.ok(codesOf(result).includes('unstructured_advice'),plan);
      assert.ok(codesOf(result).includes('gem_plan_unverified'),plan);
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137),plan);
      assert.doesNotMatch(result.answer,/This is a straight upgrade/);
      assert.notEqual(result.tldr||result.recommendationSummary,answer);
    }
  }
});

test('RC15-04 known gem bullet levels work on either side of the gem name',async t=>{
  const own={...build,level:65,skills:[rc13Curse(78,137)]};
  for(const answer of ['Gem upgrades:\n- Level 18 Elemental Weakness',
    '## Gems\n- Lv18 Elemental Weakness','Recommended gem upgrades:\n1. 18/20 Elemental Weakness',
    'Gem upgrades:\n- Elemental Weakness: level 18','Skill options:\n* 18/20 Elemental Weakness']) {
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Which gem could I upgrade?'})).json();
      assert.deepEqual(result.verificationWarnings.map(row=>[row.code,row.available,row.required]).sort(),
        [['gem_attribute_shortfall',75,137],['gem_level_shortfall',65,78]],answer);
      assert.notEqual(result.tldr||result.recommendationSummary,answer);
    }
  }
});

test('RC15-05 parenthetical and labelled set sections survive subordinate equipment and gem headings',async t=>{
  const own={...build,level:82,activeWeaponSet:1,weaponSetCount:2,stats:{...build.stats,int:150},
    skills:[{...rc13Curse(78,137),weaponSets:[1]}]};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Set '+weaponSet,weaponSet}));
  const simulationResults=simRequests.map(row=>({...row,ok:true,characterName:own.characterName,weaponSetApplied:true,
    measuredWeaponSet:row.weaponSet,weaponSetCount:2,stats:{str:112,dex:165,int:row.weaponSet===1?150:75,weaponSet:row.weaponSet}}));
  const changes=[{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18,socketGroupIndex:1}];
  for(const [heading,expected] of [['### Weapon Set II\n#### Gems:',75],
    ['Weapon Set II (bossing):\nGear:\nGems:',75],['### Weapon Set II — Mapping\n#### Setup:\n##### Skills:',75],
    ['### Weapon Set II\n### General recommendations:',null],['Weapon Set II (bossing):\nWeapon Set I (mapping):\nPassives:\nGems:',null]]) {
    const answer=heading+'\n- Buy a level 18 Elemental Weakness.';
    const {result}=await askWithSims(t,{own,simRequests,simulationResults,answer,changes});
    if (expected==null) assert.deepEqual(result.verificationWarnings,[],heading);
    else assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===expected&&w.required===137),heading);
  }
});

test('RC15-06 passive replacement always needs the correct removal and addition, not an unrelated ring proof',async t=>{
  for(const passive of ['Replace the Crystal Elixir notable with Focused Thrust.',
    'Swap Crystal Elixir for Focused Thrust.','Switch from Crystal Elixir to Focused Thrust.',
    'I recommend changing the Crystal Elixir notable to Focused Thrust.']) {
    const answer='Equip Better Band in Ring 1. '+passive+' This is a straight upgrade.';
    const {result}=await askWithSims(t,{...ringPlan,answer,simulationResults:[positiveRingProof()]});
    assert.ok(codesOf(result).includes('passives_unverified'),passive);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/);
    assert.notEqual(result.recommendationSummary,answer);
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const swap='Replace Crystal Elixir with Focused Thrust.';
  const changes=[{kind:'passive_remove',nodeName:'Crystal Elixir'},{kind:'passive_add',nodeName:'Focused Thrust'}];
  const {before,after,anointments,skills}=positiveRingProof();
  const whatIfResults=[{ok:true,source:'pob2',characterName:workerBuild.characterName,
    measurementType:'passives',changes,before,after,anointments,skills}];
  const warning=answer=>verifyCoachRecommendations({answer,build:workerBuild,changes,whatIfResults}).warnings;
  assert.deepEqual(warning(swap),[]);
  assert.ok(warning('Replace Focused Thrust with Crystal Elixir.').some(row=>row.code==='passives_unverified'));
  assert.ok(warning('Replace Crystal Elixir with Focused Thrust and Short Temper.').some(row=>row.code==='passives_unverified'));
});

test('RC15-07 a reordered trigger group does not hide the changed main sub-skill',async t=>{
  const xml=(group,index)=>{
    const trigger='<Skill enabled="true" mainActiveSkill="'+index+'">'+
      ['Cast on Critical','Comet','Arc'].map(name=>'<Gem nameSpec="'+name+'" skillId="'+name.replace(/\W/g,'')+
        'Player" level="9" enabled="true"/>').join('')+'</Skill>';
    const spare='<Skill enabled="true"><Gem nameSpec="Spark" skillId="SparkPlayer" level="9" enabled="true"/></Skill>';
    return '<PathOfBuilding2><Build level="82" className="Witch" mainSocketGroup="'+group+'"/><Tree><Spec nodes="9928"/></Tree><Skills>'+
      (group===1?trigger+spare:spare+trigger)+'</Skills></PathOfBuilding2>';
  };
  const old=parsePobXml(xml(1,2),{overrideCharacterName:savedName});
  const active=parsePobXml(xml(2,3),{overrideCharacterName:'Fixture Current'});
  const same=parsePobXml(xml(2,2),{overrideCharacterName:'Fixture Current'});
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{build:old})]});
  const snapshot=page.app.pobBridge.readCoachSavedBuild(savedName);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  assert.equal(diffBuildsForCoach(active,snapshot,savedName).skills.mainSkillChange,'Comet → Arc');
  assert.doesNotMatch(diffBuildsForCoach(same,snapshot,savedName).text,/Main skill: Comet → Arc/);
  const hub=await makeHub(t,{savedSnapshot:name=>name===savedName?snapshot:null});
  await hub.ask({build:active,question:'Compare my selected skill with Fixture Lightning Spear.'});
  assert.match(promptOf(hub.calls.at(-1)),/Main skill: Comet → Arc/);
});

test('RC15-08 separate Lab rows fill confirmed allocated passive wording, not stale or inactive evidence',async t=>{
  const hub=await makeHub(t);
  const importedAt='2026-12-18T00:00:00Z';
  const own={...build,importedAt,passiveNodes:[38895,9227],activeWeaponSet:1};
  const pobLab={ok:true,characterName:own.characterName,importedAt,allocatedPassives:[
    {id:'38895',name:'Crystal Elixir',stats:['25% increased Attack Speed if you used a Flask in the past 8 seconds']},
    {id:'9227',name:'Focused Thrust',stats:['30% increased Damage while there are no Enemies within 3m']},
    {id:'10201',name:'Short Temper',stats:['Increased Damage if you spent a Frenzy Charge Recently']},
  ]};
  const query=async(candidate,lab)=>{
    await hub.ask({build:candidate,pobLab:lab,question:'How are Crystal Elixir and Focused Thrust conditions handled?'});
    return promptOf(hub.calls.at(-1));
  };
  const current=await query(own,pobLab);
  assert.match(current,/Crystal Elixir — no_source_found/);
  assert.match(current,/Focused Thrust — disputed_check_needed/);
  assert.doesNotMatch(current,/Short Temper — /);
  // A stale Lab cannot override an allocated node's offline wording.
  const stale={...pobLab,allocatedPassives:[{...pobLab.allocatedPassives[0],stats:['No conditional effect']}]};
  for (const lab of [{...stale,characterName:'Other Fixture'},{...stale,importedAt:'2025-01-01T00:00:00Z'},{...stale,importedAt:null}]) {
    const offline=await query(own,lab);
    assert.match(offline,/Crystal Elixir — no_source_found/);
    assert.doesNotMatch(await query({...own,passiveNodes:[]},lab),/Crystal Elixir — /);
  }
  const otherSet=await query({...own,weaponSetNodes:{2:[38895]}},pobLab);
  assert.doesNotMatch(otherSet,/Crystal Elixir — /);
  assert.match(otherSet,/Focused Thrust — disputed_check_needed/);
});

test('RC15-09 weapon and off-hand aliases replace the right equipped item on the evaluated set',async t=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const worn={...build.equipped,'Weapon 1':{name:'Fixture Main',mods:['+30 to Intelligence']},
    'Weapon 2':{name:'Fixture Guard',mods:['+30 to Intelligence']},
    'Weapon 1 Swap':{name:'Fixture Swap Main',mods:['+40 to Intelligence']},
    'Weapon 2 Swap':{name:'Fixture Swap Guard',mods:['+40 to Intelligence']}};
  for(const [set,alias,slot,available] of [[1,'shield','Weapon 2',120],[1,'quiver','Weapon 2',120],
    [1,'spear','Weapon 1',120],[1,'wand','Weapon 1',120],[2,'focus','Weapon 2 swap',110],
    [2,'buckler','Weapon 2 swap',110],[2,'sceptre','Weapon 1 swap',110]]) {
    const own={...build,activeWeaponSet:set,stats:{...build.stats,int:150},equipped:worn,skills:[rc13Curse(78,137)]};
    const answer="Replace your "+alias+" with Saffell's Frame. Raise Elemental Weakness to level 18.";
    const {warnings}=verifyCoachRecommendations({build:own,answer});
    assert.ok(warnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===available&&w.required===137),alias);
    assert.ok(warnings.some(w=>w.code==='unstructured_advice'&&w.message.includes(slot)),alias);
  }
  const own={...build,stats:{...build.stats,int:150},equipped:worn,skills:[rc13Curse(78,137)]};
  const crossHand=verifyCoachRecommendations({build:own,answer:'Replace Weapon 2 with a wand. Raise Elemental Weakness to level 18.'});
  assert.ok(crossHand.warnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137));
  const answer="Replace your shield with Saffell's Frame. Raise Elemental Weakness to level 18.";
  const hub=await makeHub(t,{response:{answer,recommendationSummary:answer}});
  const result=await hub.ask({build:{...build,stats:{...build.stats,int:150},equipped:worn,skills:[rc13Curse(78,137)]},
    question:'Can I make these upgrades together?'});
  assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137));
});

test('R10-PARITY-01 only the final clause can authorize lookup and all explicit deferrals win',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    for(const question of ['Search the web for Spark, but clear it with me first.',
      'Search the web for Spark, actually just use PoB.','Search the web for Spark, but do it next week.',
      'Before you search the web for Spark, tell me the cost.','Search online for Spark — please confirm it with me.',
      'Look up online how the boss works; only use my saved build.','Search the web for Spark -- do it tomorrow.',
      'Search the web for Spark, just use PoB.','Search the web for Spark but confirm it with me.']) {
      for(const webSearch of [false,true]) {
        await hub.post(endpoint,{build,question,webSearch});
        assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
      }
    }
    for(const question of ['Search the web for Spark, though the skill feels stronger here.',
      'Search the web for Spark; my current build has extra Spirit.','Check online for Spark -- I have 110 Dexterity.']) {
      await hub.post(endpoint,{build,question,webSearch:false});
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    for(const question of ['My build has extra Spirit, but check online for the Spark changes.',
      'I already tried changes; please search the web for the official patch notes.']) {
      await hub.post(endpoint,{build,question,webSearch:false});
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],endpoint+': '+question);
    }
  }
});

test('R10-PARITY-02 a negative opening does not suppress independent positive advice after a pivot',async t=>{
  const own={...build,skills:[rc13Curse(78,137)]};
  for(const [answer,expected] of [
    ["Don't buy a new helmet, just raise Elemental Weakness to level 18.",'gem_attribute_shortfall'],
    ["Don't change your gems, just switch to Goldrim.",'unstructured_advice'],
    ["Don't replace your ring, just allocate Focused Thrust.",'passive'],
    ["Don't change your helmet, only raise Elemental Weakness to level 18.",'gem_attribute_shortfall'],
    ['Do not modify your rings; instead, upgrade Elemental Weakness to level 18.','gem_attribute_shortfall'],
  ]) {
    const hub=await makeHub(t,{response:{answer,recommendationSummary:answer,tldr:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'What should I change?'})).json();
      assert.ok(result.verificationWarnings.some(w=>w.code===expected ||
        expected==='passive'&& (w.code==='passives_unverified'||w.code==='unstructured_advice'&&/passive/i.test(w.message))),answer);
      assert.notEqual(result.recommendationSummary||result.tldr,answer);
    }
  }
  const hub=await makeHub(t,{response:{answer:"Don't replace your ring and raise Elemental Weakness to level 18."}});
  assert.deepEqual((await hub.ask({build:own,question:'What should I leave alone?'})).verificationWarnings,[]);
});

test('R10-PARITY-03 gem upgrade tables use the target level, not unrelated numeric columns',async t=>{
  const own={...build,level:65,skills:[rc13Curse(78,137)]};
  for(const answer of ['Upgrade these gems now:\n| Gem | Current | Target |\n|---|---|---|\n| Elemental Weakness | 9 | 18 |',
    '| Target level | Quality | Skill name | Current level |\n|---|---|---|---|\n| Lv18 | 20% | **Elemental Weakness** | 9 |',
    '| Elemental Weakness | 9 | 18 |']) {
    const hub=await makeHub(t,{response:{answer,recommendationSummary:answer,tldr:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'What gems can I upgrade?'})).json();
      assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]).sort(),
        [['gem_attribute_shortfall',75,137],['gem_level_shortfall',65,78]],answer);
      assert.notEqual(result.recommendationSummary||result.tldr,answer);
    }
  }
  const hub=await makeHub(t,{response:{answer:'| Gem | Mana cost | Duration |\n|---|---|---|\n| Elemental Weakness | 9 | 18 |'}});
  assert.deepEqual((await hub.ask({build:own,question:'What are the costs?'})).verificationWarnings,[]);
});

// The ring is shared. Give the alternate set its own complete evidence so
// the checks below isolate whether Set 1 also has to measure Arc.
function ringMeasurements(arcGroupIndex) {
  const simRequests=[1,2].map(weaponSet=>({...ringRequest,weaponSet,label:'Ring on set '+weaponSet}));
  const simulationResults=simRequests.map(({weaponSet,label})=>{
    const proof=positiveRingProof();
    const skills=[...proof.skills.before];
    if (weaponSet===2 && arcGroupIndex) skills.push({name:'Arc',enabled:true,socketGroupIndex:arcGroupIndex,metric:'DPS',value:100});
    return {...proof,label,measuredWeaponSet:weaponSet,before:{...proof.before,weaponSet},after:{...proof.after,weaponSet},
      skills:{before:skills,after:skills}};
  });
  return {simRequests,simulationResults};
}

test('R10-PARITY-04 inactive Arc does not invalidate a complete Set 1 ring measurement, but active Arc does',async t=>{
  const arcGroup=(attrs='',gemAttrs='')=>{
    const xml='<PathOfBuilding2><Build level="90" className="Witch" mainSocketGroup="1"/><Tree><Spec nodes="9928"/></Tree>'+
      '<Skills><Skill enabled="true" '+attrs+'><Gem nameSpec="Arc" skillId="ArcPlayer" level="14" enabled="true" '+gemAttrs+'/></Skill></Skills></PathOfBuilding2>';
    return {...parsePobXml(xml,{overrideCharacterName:workerBuild.characterName}).skills[0],socketGroupIndex:5};
  };
  const allOff='set1="false" set2="false" set3="false"';
  const disabledGroup=arcGroup(allOff);
  const disabledGem=arcGroup('',allOff);
  assert.deepEqual(disabledGroup.weaponSets,[]);
  assert.deepEqual(disabledGem.activeSkill.weaponSets,[]);
  assert.deepEqual(disabledGem.weaponSets,[]);
  const duplicate=arcGroup();
  const legacyReceipt={...duplicate,weaponSets:[1,2],activeSkill:{...duplicate.activeSkill,weaponSets:[]}};
  assert.equal(legacyReceipt.gems[0].weaponSets,undefined,'An untagged duplicate must not revive the disabled primary');
  for (const [arc,expected] of [[null,false],[disabledGroup,false],[disabledGem,false],[legacyReceipt,false],
    [arcGroup('set1="false" set2="true" set3="false"'),false],
    [arcGroup('set1="true" set2="false" set3="false"'),true]]) {
    const enabledOnSecond=arc?.weaponSets?.includes(2) && arc.activeSkill.weaponSets?.length!==0;
    const {simRequests,simulationResults}=ringMeasurements(enabledOnSecond ? 5 : null);
    const own={...workerBuild,activeWeaponSet:1,skills:[...workerBuild.skills,...(arc?[arc]:[])]};
    const {result}=await askWithSims(t,{...ringPlan,own,simRequests,simulationResults});
    assert.equal(codesOf(result).includes('gear_unverified'),expected,JSON.stringify(arc));
    if (!expected) assert.deepEqual(result.verificationWarnings,[]);
  }
});

test('R10-PARITY-05 fresh Ask AI Coach replies retain warnings and the redacted report without adding unchecked recommendations to history',async t=>{
  const answer='Equip Better Band in Ring 1. Switch to Goldrim. Allocate Focused Thrust. This is a straight upgrade.';
  const hub=await makeHub(t,{response:{answer,recommendationSummary:'Buy these upgrades now.',changes:[
    {kind:'gear_swap',slot:'Ring 1',itemName:'Better Band'},{kind:'passive_add',nodeName:'Focused Thrust'},
  ]}});
  const result=await hub.ask({question:'What should I upgrade on this build?'});
  const contextual=await (await hub.post('/api/build/ask',{build,question:'What should I improve?'})).json();
  for (const row of [result,contextual]) {
    for(const code of ['unstructured_advice','gear_unverified','passives_unverified']) {
      assert.ok(codesOf(row).includes(code),code);
      assert.ok(row.coachBugBundle.checks.some(check=>check.code===code),code);
    }
    assert.doesNotMatch(row.answer,/This is a straight upgrade/);
    assert.doesNotMatch(JSON.stringify(row.coachBugBundle),/Better Band|Goldrim|Focused Thrust|Fixture Ritualist/);
  }
  const page=await openHero(t,{settings,answers:{'POST /api/build/chat':result}});
  await page.receive('overlay:open-drawer',{tab:'ask'});
  await page.type('ask-input','What should I upgrade on this build?');
  await page.click('ask-send-btn');
  const thread=page.el('ask-chat-thread');
  assert.match(thread.textContent,/Check before making these changes/i);
  assert.doesNotMatch(thread.textContent,/This is a straight upgrade/);
  assert.equal((page.app.pobBridge.loadCharacterMemory('Hero').recommendationHistory || []).length,0);
  await trusted(page,thread.querySelector('.coach-correct-btn'));
  await trusted(page,byText(page,'Flag wrong advice (save redacted report)'));
  assert.equal(page.sent('overlay:copy-clipboard').length,0,'A separate explicit click copies the mock report');
  await trusted(page,byText(page,'Copy redacted report'));
  const copied=page.sent('overlay:copy-clipboard');
  assert.equal(copied.length,1);
  assert.match(JSON.stringify(copied),/gear_unverified/);
  assert.match(JSON.stringify(copied),/passives_unverified/);
  assert.doesNotMatch(JSON.stringify(copied),/Goldrim|Focused Thrust|Fixture Ritualist|Better Band/);
});

test('R10-PARITY-06 stale goals use a matched current character level rather than the import in both directions',async t=>{
  const importedAt='2026-12-18T00:00:00Z';
  const coreProfile={targetContent:'leveling',intakeCompleted:true};
  const hub=await makeHub(t);
  const probe=async (imported,measured,owner=build.characterName)=>{
    const own={...build,level:imported,importedAt};
    return hub.ask({build:own,question:'What should I work on?',characterMemory:{coreProfile},
      pobLab:{ok:true,characterName:owner,importedAt,calculatedFor:{level:measured},stats:own.stats}});
  };
  const upward=await probe(65,75), downward=await probe(75,65), foreign=await probe(65,75,'Some other fixture');
  assert.equal(upward.staleCharacterGoal?.level,75);
  assert.equal(upward.measuredCoachCharacterLevel,75);
  assert.equal(downward.staleCharacterGoal,undefined);
  assert.equal(downward.measuredCoachCharacterLevel,65);
  assert.equal(foreign.staleCharacterGoal,undefined);
  assert.equal(foreign.measuredCoachCharacterLevel,undefined);
  const request={kind:'query',queryType:'stats',label:'Live character level',weaponSet:1};
  const own={...build,level:65,importedAt};
  const row={...request,ok:true,characterName:own.characterName,weaponSetApplied:true,measuredWeaponSet:1,
    calculatedFor:{level:76,characterName:own.characterName,importedAt},stats:{...own.stats,weaponSet:1}};
  const {result:checked}=await askWithSims(t,{own,simRequests:[request],simulationResults:[row],
    answer:'Your build looks ready to plan.',change:{characterMemory:{coreProfile}}});
  assert.equal(checked.staleCharacterGoal?.level,76);
  for (const [imported,response,before,after] of [[65,upward,false,true],[75,downward,true,false]]) {
    const page=await openHero(t,{subTab:'coach',settings,builds:[savedBuild('Hero',{level:imported})],
      beforeOpen:app=>app.pobBridge.saveCharacterMemory('Hero',{coreProfile}),
      answers:{'POST /api/build/chat':response}});
    assert.equal(page.visible('build-coach-stale-goal'),before);
    await ask(page,'What should I work on?');
    assert.equal(page.visible('build-coach-stale-goal'),after);
    if (after) assert.match(page.text('build-coach-stale-goal'),/level 75/);
    assert.equal(page.app.pobBridge.loadCharacterMemory('Hero').coreProfile.targetContent,'leveling');
  }
});

test('RC16-01 cost questions, future appointments and incomplete opt-in never grant web search',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const blocked=['Can you search the web for free or does it cost extra?',
    'Search the web for Spark only after I explicitly opt in.','Search the web for Spark next week.',
    'Check online for Spark, but only after I opt-in.','Search the web for this. Would it use credits?',
    'Can you browse the internet without charge?','Would browsing the web cost credits?',
    ...['tomorrow','next month','next time','next session','later','tonight','eventually','someday'].map(time=>'Search the web for Spark '+time+'.')];
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    for (const question of blocked) for(const webSearch of [false,true]) {
      const response=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(response.status,200,endpoint+': '+question);
      assert.equal(hub.calls.at(-1).tools,undefined,question);
    }
    for (const question of ['Verify this online.','Search the web for the official patch notes.',
      'Look up online how this boss works.','Search the web for the current price of a Dream Fragment.',
      "Search the web for next week's patch notes."]) {
      await hub.post(endpoint,{build,question,webSearch:false});
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],question);
    }
  }
});

test('RC16-02 prose in a Markdown table is verified alongside gem-level columns',async t=>{
  const own={...build,level:65,skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Old Crown',explicitMods:['+30 to Intelligence']}}};
  const answer='| Priority | Change | Reason |\n|---|---|---|\n'+
    '| 1 | Replace your helmet with Goldrim. Raise Elemental Weakness to level 18. | Damage |\n\nThis is a straight upgrade.';
  const hub=await makeHub(t,{response:{answer,tldr:'This is a straight upgrade.',recommendationSummary:'Buy both now.'}});
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    const result=await (await hub.post(endpoint,{build:own,question:'Can I use both upgrades?'})).json();
    assert.deepEqual(codesOf(result).sort(),['gem_attribute_shortfall','gem_level_shortfall','gem_plan_unverified','unstructured_advice']);
    assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===45&&w.required===137));
    assert.ok(result.verificationWarnings.some(w=>w.code==='gem_level_shortfall'&&w.available===65&&w.required===78));
    assert.equal(result.recommendationBlocked,true);
  }
  const two=await makeHub(t,{response:{answer:'| Gem | Target level |\n|---|---|\n| Elemental Weakness | 18 |'}});
  assert.deepEqual(codesOf(await two.ask({build:own,question:'Can I use the higher gem?'})).sort(),
    ['gem_attribute_shortfall','gem_level_shortfall']);
  const mixed=await makeHub(t,{response:{answer:'| Gem | Target level | Other changes |\n|---|---|---|\n| Elemental Weakness | 18 | Allocate Focused Thrust. |'}});
  const checked=await mixed.ask({build:own,question:'Can I use the higher gem?'});
  assert.ok(codesOf(checked).includes('gem_attribute_shortfall'));
  assert.ok(checked.verificationWarnings.some(w=>/passive/i.test(w.message)));
});

test('RC16-03 Markdown blank lines do not reset gem-list or weapon-set heading scope',async t=>{
  const own={...build,level:65,skills:[rc13Curse(78,137)]};
  const hub=await makeHub(t,{response:{answer:'## Gem upgrades\n\n- Elemental Weakness: level 18'}});
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    const result=await (await hub.post(endpoint,{build:own,question:'Which gems can I use?'})).json();
    assert.deepEqual(codesOf(result).sort(),['gem_attribute_shortfall','gem_level_shortfall']);
  }
  const setsOwn={...own,activeWeaponSet:1,stats:{...own.stats,int:150}};
  const reqs=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',weaponSet,label:'Set '+weaponSet}));
  const simulationResults=reqs.map(row=>({...row,ok:true,characterName:own.characterName,weaponSetApplied:true,
    measuredWeaponSet:row.weaponSet,stats:{...own.stats,int:row.weaponSet===1?150:75,weaponSet:row.weaponSet}}));
  const answer='### Weapon Set II (bossing):\n\n#### Gem upgrades\n\n- Elemental Weakness: level 18';
  const {result}=await askWithSims(t,{own:setsOwn,simRequests:reqs,simulationResults,answer});
  assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===75&&w.required===137));
  const ended=await makeHub(t,{response:{answer:'## Gem upgrades\n\nThis is only background information.\n\n- Elemental Weakness: level 18'}});
  assert.deepEqual((await ended.ask({build:own,question:'Describe my current gems.'})).verificationWarnings,[]);
});

test('RC16-04 retaining the existing shield does not subtract its attributes',async t=>{
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,'Weapon 2':{name:'Fixture Shield',mods:['+30 to Intelligence']}}};
  const changes=[{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18}];
  for(const retention of ['You can use the same shield.','Keep the same shield.','Stick with your current shield.',
    'Keep using the shield.','Stay on your shield.','Stay with the same shield.']) {
    const answer=retention+' Raise Elemental Weakness to level 18.';
    const hub=await makeHub(t,{response:{answer,changes}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Can I level the curse?'})).json();
      assert.deepEqual(result.verificationWarnings,[],retention);
      assert.equal(result.recommendationBlocked,false,retention);
    }
  }
  const changed=await makeHub(t,{response:{answer:"Replace your shield with Saffell's Frame. Raise Elemental Weakness to level 18.",changes}});
  assert.ok((await changed.ask({build:own,question:'Can I switch shield and level the curse?'})).verificationWarnings.some(
    w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137));
});

const rc16TriggerXml=(arcAttrs='')=>'<PathOfBuilding2><Build level="90" className="Witch" mainSocketGroup="1"/>'+
  '<Tree><Spec nodes="9928"/></Tree><Skills><Skill enabled="true">'+
  '<Gem nameSpec="Cast on Critical" skillId="MetaCastOnCriticalPlayer" level="16" enabled="true"/>'+
  '<Gem nameSpec="Comet" skillId="CometPlayer" level="14" enabled="true"/>'+
  '<Gem nameSpec="Arc" skillId="ArcPlayer" level="14" '+arcAttrs+'/>'+
  '</Skill></Skills></PathOfBuilding2>';

test('RC16-05 saved snapshots and comparisons retain individual trigger-gem weapon sets',async t=>{
  const old=parsePobXml(rc16TriggerXml('set1="true" set2="false"'),{overrideCharacterName:savedName});
  const active=parsePobXml(rc16TriggerXml('set1="false" set2="true"'),{overrideCharacterName:'Fixture current'});
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{build:old})]});
  const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.deepEqual(saved.skills.skills[0].gems.find(gem=>gem.name==='Arc').weaponSets,[1]);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const diff=diffBuildsForCoach(active,saved,savedName);
  assert.ok(diff.skills.changed.some(line=>/Arc.{0,30}\[weapon set 1\].*Arc.{0,30}\[weapon set 2\]/.test(line)));
  assert.ok(!diff.skills.unchanged.some(line=>line.includes('Arc')));
  const hub=await makeHub(t,{savedSnapshot:name=>name===savedName?saved:null});
  await hub.ask({build:active,question:'Compare my current build with Fixture Lightning Spear.'});
  assert.match(promptOf(hub.calls.at(-1)),/Arc.{0,30}\[weapon set 1\].*Arc.{0,30}\[weapon set 2\]/);
});

test('RC16-06 duplicate trigger labels cannot revive an inactive gem or waive an active one',async t=>{
  for(const [attrs,requiresArc] of [
    ['enabled="true" set1="false" set2="true"',false],['enabled="true" set1="false" set2="false"',false],
    ['enabled="false" set1="true" set2="false"',false],['enabled="true" set1="true" set2="false"',true],
    ['enabled="true"',true],
  ]) {
    const {simRequests,simulationResults}=ringMeasurements(attrs.includes('set2="true"') ? 3 : null);
    const src=parsePobXml(rc16TriggerXml(attrs),{overrideCharacterName:workerBuild.characterName}).skills[0];
    const group={...src,socketGroupIndex:3,triggeredSkills:[...new Set([...src.triggeredSkills,'Arc'])]};
    const own={...workerBuild,activeWeaponSet:1,skills:workerBuild.skills.map(g=>g.socketGroupIndex===3?group:g)};
    const {result}=await askWithSims(t,{...ringPlan,own,simRequests,simulationResults});
    if (requiresArc) assert.ok(codesOf(result).includes('gear_unverified'),attrs);
    else assert.deepEqual(result.verificationWarnings,[],attrs);
  }
});

test('RC16-07 a redacted bundle reports the same matched baseline used for warnings',async t=>{
  const importedAt='2026-12-19T00:00:00Z';
  const own={...build,level:82,importedAt,skills:[rc13Curse(78,137)]};
  const pobLab={ok:true,characterName:own.characterName,importedAt,calculatedFor:{characterName:own.characterName,importedAt,level:65},
    stats:{str:109,dex:161,int:85,private:privateFixture},private:privateFixture};
  const hub=await makeHub(t,{response:{answer:'Raise Elemental Weakness to level 18.'}});
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    const result=await (await hub.post(endpoint,{build:own,pobLab,question:'Can I level my curse?'})).json();
    const available=Object.fromEntries(result.verificationWarnings.map(w=>[w.code,w.available]));
    assert.deepEqual(available,{gem_level_shortfall:65,gem_attribute_shortfall:85});
    assert.deepEqual(result.coachBugBundle.character,{level:65,str:109,dex:161,int:85});
    assert.doesNotMatch(JSON.stringify(result.coachBugBundle),/Fixture Ritualist|importedAt|DO_NOT_SEND_TEST_TEXT/);
    const unmatched=await (await hub.post(endpoint,{build:own,pobLab:{...pobLab,characterName:'Wrong Fixture'},question:'Can I level my curse?'})).json();
    assert.deepEqual(unmatched.coachBugBundle.character,{level:82,str:112,dex:165,int:75});
  }
});

test('R11-PARITY-01 abbreviated gem levels and passive table headers retain their meaning',async t=>{
  const own={...build,level:65,skills:[rc13Curse(78,137)]};
  for(const target of ['Lv18','Lvl18','L18','Lv 18']) {
    const answer='| Gem | Current | Target |\n|---|---|---|\n| Elemental Weakness | 9 | '+target+' |';
    const hub=await makeHub(t,{response:{answer,recommendationSummary:answer,tldr:answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Can I level the curse?'})).json();
      assert.deepEqual(codesOf(result).sort(),['gem_attribute_shortfall','gem_level_shortfall'],target);
      assert.equal(result.recommendationBlocked,true);
    }
  }
  const answer='Equip Better Band in Ring 1.\n\n| Refund | Allocate |\n|---|---|\n| Crystal Elixir | Focused Thrust |\n\nThis is a straight upgrade.';
  const {result}=await askWithSims(t,{...ringPlan,answer,simulationResults:[positiveRingProof()]});
  assert.ok(codesOf(result).includes('passives_unverified'));
  assert.equal(result.recommendationBlocked,true);
  assert.doesNotMatch(result.answer,/This is a straight upgrade/);
});

test('R11-PARITY-02 claims of gem-level feasibility are checked, not just explicit commands',async t=>{
  const own={...build,level:65,skills:[rc13Curse(78,137)]};
  for(const answer of ['Elemental Weakness can safely go to level 18.',
    'Elemental Weakness should go to level 18.','Elemental Weakness is safe at level 18.',
    'Elemental Weakness works at level 18.','Elemental Weakness can reliably move up to Lv18.']) {
    const hub=await makeHub(t,{response:{answer,tldr:answer,recommendationSummary:answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Can I level the curse?'})).json();
      assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]).sort(),
        [['gem_attribute_shortfall',75,137],['gem_level_shortfall',65,78]],answer);
      assert.equal(result.recommendationBlocked,true,answer);
    }
  }
  const hub=await makeHub(t,{response:{answer:'Elemental Weakness is currently level 9. You are level 65.'}});
  assert.deepEqual((await hub.ask({build:own,question:'What levels do I have?'})).verificationWarnings,[]);
});

test('R11-PARITY-03 descriptive gear goals deduct attributes only when they propose a replacement',async t=>{
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Old Crown',explicitMods:['+30 to Intelligence']}}};
  for(const gear of ['Your best upgrade is a Goldrim helmet.','Your next upgrade would be a Goldrim helmet.',
    'The ideal upgrade is Goldrim as your new helmet.','Look for a Goldrim helmet.','Aim for a Goldrim helmet.',
    'Target a Goldrim helmet.','Prioritize a Goldrim helmet.']) {
    const answer=gear+' Raise Elemental Weakness to level 18.';
    const hub=await makeHub(t,{response:{answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Which upgrades should I use?'})).json();
      assert.ok(codesOf(result).includes('unstructured_advice'),gear);
      assert.ok(codesOf(result).includes('gem_plan_unverified'),gear);
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137),gear);
    }
  }
  const hub=await makeHub(t,{response:{answer:'Look for how much Intelligence is on your helmet. Raise Elemental Weakness to level 18.'}});
  assert.deepEqual((await hub.ask({build:own,question:'Can the current gear support it?'})).verificationWarnings,[]);
});

test('R11-PARITY-04 lookup timing and free-only conditions veto before or after a directive',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    for(const question of ['Tomorrow, search the web for Spark.','Next time, search the web for Spark.',
      "Search the web for Spark if it's free.",'Search the web for Spark if it costs nothing.',
      'Tonight check online for Spark.','Search the web for Spark. Next session.',
      'If free, look up online how this boss works.','No cost only: search the web for the patch notes.',
      'Search the web for Spark for free.']) for (const webSearch of [false,true]) {
      await hub.post(endpoint,{build,question,webSearch});
      assert.equal(hub.calls.at(-1).tools,undefined,question);
    }
    for(const question of ['Verify this online.','Search the web for the current price of a Dream Fragment.',
      "Search the web for next week's patch notes."]) {
      await hub.post(endpoint,{build,question,webSearch:false});
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],question);
    }
  }
});

test('R11-PARITY-05 unavailable Set III is not presented as an active saved assignment',()=>{
  const xml=(attrs,nodes='9928')=>'<PathOfBuilding2><Build level="82" className="Witch" mainSocketGroup="1"/>'+
    '<Tree><Spec nodes="'+nodes+'"/></Tree><Skills><Skill '+attrs+'><Gem nameSpec="Arc" skillId="ArcPlayer" level="9" enabled="true"/></Skill></Skills></PathOfBuilding2>';
  const {hasThirdWeaponSet}=require('../hub/pob-parser');
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const flags='set1="false" set2="false" set3="true"';
  const saved=parsePobXml(xml('set1="true" set2="true"'),{overrideCharacterName:savedName});
  const current=parsePobXml(xml(flags),{overrideCharacterName:'Current'});
  assert.equal(hasThirdWeaponSet(current),false);
  assert.deepEqual(current.skills[0].weaponSets,[]);
  const legacy={...current,skills:[{...current.skills[0],weaponSets:[3],
    activeSkill:{...current.skills[0].activeSkill,weaponSets:[3]}}]};
  const report=diffBuildsForCoach(legacy,saved,savedName);
  assert.ok(report.skills.changed.some(row=>/Arc.*disabled on every weapon set/.test(row)));
  assert.doesNotMatch(report.text,/\[weapon set 3\]/i);
  const unlocked=parsePobXml(xml(flags,'9928,50042'),{overrideCharacterName:'Current'});
  assert.equal(hasThirdWeaponSet(unlocked),true);
  assert.match(diffBuildsForCoach(unlocked,saved,savedName).text,/\[weapon set 3\]/i);
});

test('R11-PARITY-06 flask charge costs are not trigger conditions',()=>{
  const {buildConditionSatisfactionSummary}=require('../hub/coach-context');
  const {pack}=require('../hub/coach-packs/poe2-1.0');
  const own={...build,activeWeaponSet:1,flasks:[{slot:'Flask 2',name:"Lavianga's Spirits",type:'mana',active:true}],
    allocatedPassives:[{id:47418,name:'Warding Potions',stats:['10% reduced Flask Charges used from Mana Flasks',
      'Remove a Curse on you when you use a Mana Flask','Flask Charges consumed are reduced by 10%']}]};
  const rows=buildConditionSatisfactionSummary(own,pack).filter(row=>row.passive==='Warding Potions');
  assert.deepEqual(rows.map(row=>row.text),['Remove a Curse on you when you use a Mana Flask']);
  assert.equal(rows[0].status,'disputed_check_needed');
});

test('R11-PARITY-07 a passives-only receipt still uses the selected Spark weapon set',async t=>{
  const xml='<PathOfBuilding2><Build level="82" className="Witch" mainSocketGroup="1"/>'+
    '<Tree><Spec nodes="9227,38895"><WeaponSet1 nodes="9227"/><WeaponSet2 nodes="38895"/></Spec></Tree>'+
    '<Skills><Skill enabled="true" set1="false" set2="true"><Gem nameSpec="Spark" skillId="SparkPlayer" level="9" enabled="true"/></Skill></Skills></PathOfBuilding2>';
  const parsed=parsePobXml(xml,{overrideCharacterName:build.characterName});
  assert.deepEqual(parsed.skills[0].weaponSets,[2]);
  assert.deepEqual(parsed.weaponSetNodes[1],['9227']);
  assert.deepEqual(parsed.weaponSetNodes[2],['38895']);
  const own={...build,...parsed,activeWeaponSet:1,measuredWeaponSet:1,selectedMainSkills:['Spark']};
  const request={kind:'query',queryType:'nodes',label:'Allocated passives',allocatedOnly:true};
  const row={...request,ok:true,characterName:own.characterName,results:[
    {id:9227,name:'Focused Thrust',allocated:true,stats:['Increased damage while there are no Enemies within 3m']},
    {id:38895,name:'Crystal Elixir',allocated:true,stats:['Increased damage if you have used a Flask in the past 8 seconds']},
  ]};
  const {prompt}=await askWithSims(t,{own,simRequests:[request],simulationResults:[row],answer:'Review the local effects.'});
  assert.match(prompt,/Crystal Elixir — no_source_found/);
  assert.doesNotMatch(prompt,/Focused Thrust — disputed_check_needed/);
});

test('RC17-01 current-turn permission is unconditional; conversational correction is still possible',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const blocked=['Search the web for Arc but not this turn.',
    'Search the web for Arc only after getting my permission.',
    "Search the web for Arc only if it doesn't cost anything.",
    'Search the web for Arc tomorrow morning.',
    'Look up online how Arc works next turn.','Search the web for Arc; save it for later.',
    'Search the web for Arc unless the search costs credits.',
    'Check online for official Arc notes provided that I approve.',
    'Search the web for Arc with my permission.',
    'Wait, actually search the web for Arc now, only once I confirm.'];
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    for (const question of blocked) for (const webSearch of [false,true]) {
      const response=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(response.status,200,question);
      assert.equal(hub.calls.at(-1).tools,undefined,question);
    }
    for (const question of ['Search the web for Arc.','Check online for Arc patch notes.','Verify this online.',
      'Wait, actually search the web for Arc now.','Search the web for the official notes provided by GGG.']) {
      await hub.post(endpoint,{build,question,webSearch:false});
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],question);
    }
  }
});

test('RC17-02 gear tables, wear directives and comparative upgrades deduct displaced bonuses',async t=>{
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Old Crown',explicitMods:['+30 to Intelligence']}}};
  for(const gear of ['Wear a Goldrim helmet.','I recommend wearing a Goldrim helmet.',
    'Goldrim is a straight upgrade over your current helmet.','Goldrim would be an upgrade from your old helmet.',
    'Craft a new rare helmet.','Pick up a Goldrim helmet.',
    '| Slot | Current | Upgrade |\n|---|---|---|\n| Helmet | Old Crown | Goldrim |',
    '| Gear slot | Recommended |\n|---|---|\n| Helmet | Goldrim |']) {
    const answer=gear+'\nRaise Elemental Weakness to level 18.';
    const hub=await makeHub(t,{response:{answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Can I use both upgrades?'})).json();
      assert.ok(codesOf(result).includes('gear_unverified'),gear);
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137),gear);
      assert.equal(result.recommendationBlocked,true);
      assert.doesNotMatch(result.answer,/is a straight upgrade/);
    }
  }
  for(const kept of ['keep','same','none','-','unchanged','Old Crown']) {
    const answer='| Slot | Current | Enhancement | Replacement |\n|---|---|---|---|\n| Helmet | Old Crown | Armor | '+kept+
      ' |\nRaise Elemental Weakness to level 18.';
    const hub=await makeHub(t,{response:{answer}});
    assert.deepEqual((await hub.ask({build:own,question:'What should I keep?'})).verificationWarnings,[],kept);
  }
});

test('RC17-03 modal and target gem advice is verified without treating current descriptions as recommendations',async t=>{
  const own={...build,level:65,skills:[rc13Curse(78,137)]};
  for(const answer of ['Elemental Weakness should be level 18.','Elemental Weakness ought to be at Lv18.',
    'Elemental Weakness needs to be level 18.','Aim for a level 18 Elemental Weakness.',
    'Shoot for a level 18 Elemental Weakness.','Target a level 18 Elemental Weakness.',
    'Run Elemental Weakness at level 18.','Bring Elemental Weakness up to level 18.']) {
    const hub=await makeHub(t,{response:{answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Can I level the curse?'})).json();
      assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]).sort(),
        [['gem_attribute_shortfall',75,137],['gem_level_shortfall',65,78]],answer);
    }
  }
  const hub=await makeHub(t,{response:{answer:"Don't aim for a level 18 Elemental Weakness. Your current level 9 Elemental Weakness is fine."}});
  assert.deepEqual((await hub.ask({build:own,question:'What should stay the same?'})).verificationWarnings,[]);
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  assert.deepEqual(verifyCoachRecommendations({build:own,answer:'You currently have a level 9 Elemental Weakness.'}).warnings,[]);
  // Lead-only synthetic size/elapsed guard; it uses no provider or PoB2.
  const long='This is a description of the local build. '.repeat(4500)+'Elemental Weakness should be level 18.';
  const start=process.hrtime.bigint();
  const verified=verifyCoachRecommendations({build:own,answer:long});
  assert.ok(verified.warnings.some(row=>row.code==='gem_attribute_shortfall'));
  assert.ok(process.hrtime.bigint()-start<5000000000n);
});

test('RC17-04 table cells share the row weapon set and do not change later rows',async t=>{
  const own={...build,activeWeaponSet:1,weaponSetCount:2,stats:{...build.stats,int:150},skills:[{...rc13Curse(78,137),weaponSets:[1]}]};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Measured Set '+weaponSet,weaponSet}));
  const simulationResults=simRequests.map(row=>({...row,ok:true,characterName:own.characterName,measuredWeaponSet:row.weaponSet,
    weaponSetApplied:true,stats:{...own.stats,int:row.weaponSet===1?150:75,weaponSet:row.weaponSet}}));
  for(const variant of ['Weapon Set II','Set 2','II']) {
    const answer='### Weapon Set I\n\n| Weapon Set | Gem | Target level |\n|---|---|---|\n| '+variant+
      ' | Elemental Weakness | 18 |\n| | Elemental Weakness | 18 |';
    const {result}=await askWithSims(t,{own,simRequests,simulationResults,answer});
    assert.deepEqual(result.verificationWarnings.filter(w=>w.code==='gem_attribute_shortfall').map(w=>w.available),[75],variant);
    assert.equal(result.coachBugBundle.character.int,150,'For several evaluated sets the report identifies the active baseline');
  }
  const base=positiveRingProof();
  const setOneProof={...base,measuredWeaponSet:1,before:{...base.before,weaponSet:1},after:{...base.after,weaponSet:1}};
  const otherSet='| Weapon Set | Slot | New item |\n|---|---|---|\n| Set II | Ring 1 | Better Band |';
  const {result}=await askWithSims(t,{...ringPlan,simRequests:[{...ringRequest,weaponSet:1}],simulationResults:[setOneProof],answer:otherSet});
  assert.ok(codesOf(result).includes('gear_unverified'),'A Set I proof cannot verify an explicitly Set II table row');
});

test('RC17-05 only the target set Lab attributes can satisfy gem requirements and populate the redacted baseline',async t=>{
  const importedAt='2026-12-20T00:00:00Z';
  const own={...build,importedAt,activeWeaponSet:1,weaponSetCount:2,stats:{...build.stats,weaponSet:1},skills:[rc13Curse(78,137)]};
  for(const [answer,measured,expectedInt,short] of [
    ['Use a level 18 Elemental Weakness.',2,75,true],['Use a level 18 Elemental Weakness.',1,150,false],
    ['Buy a level 18 Elemental Weakness for Set II.',2,150,false],
    ['Buy a level 18 Elemental Weakness for Set II.',1,undefined,false],
  ]) {
    const hub=await makeHub(t,{response:{answer}});
    const pobLab={ok:true,characterName:own.characterName,importedAt,stats:{...own.stats,int:150,weaponSet:measured}};
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,pobLab,question:'Can I equip the curse?'})).json();
      assert.equal(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===75&&w.required===137),short);
      assert.equal(result.coachBugBundle.character.int,expectedInt,endpoint+': '+answer);
      assert.equal(result.recommendationBlocked,short||expectedInt===undefined);
    }
  }
});

test('RC17-06 a worker-style partial skills lookup cannot widen imported trigger restrictions',async t=>{
  const skillRequest={kind:'query',queryType:'skills',label:'Trigger details',query:'Arc'};
  for(const [attrs,requiresArc] of [['set1="false" set2="true"',false],['set1="false" set2="false"',false],['set1="true" set2="false"',true]]) {
    const {simRequests,simulationResults}=ringMeasurements(attrs.includes('set2="true"') ? 3 : null);
    const src=parsePobXml(rc16TriggerXml(attrs),{overrideCharacterName:workerBuild.characterName}).skills[0];
    const group={...src,socketGroupIndex:3};
    const own={...workerBuild,activeWeaponSet:1,skills:workerBuild.skills.map(x=>x.socketGroupIndex===3?group:x)};
    for (const projection of [undefined,null,[1,2]]) {
      const partial={...group,activeSkill:'Cast on Critical',gems:group.gems.map(gem=>gem.name==='Arc'?{...gem,weaponSets:projection}:gem)};
      const lookup={...skillRequest,ok:true,characterName:own.characterName,skills:[partial]};
      const {result}=await askWithSims(t,{...ringPlan,own,simRequests:[...simRequests,skillRequest],
        simulationResults:[...simulationResults,lookup]});
      assert.equal(codesOf(result).includes('gear_unverified'),requiresArc,attrs+JSON.stringify(projection));
    }
  }
  const synergy=fs.readFileSync(path.join(__dirname,'../overlay/pob-headless/coach_synergy.lua'),'utf8');
  const worker=fs.readFileSync(path.join(__dirname,'../overlay/pob-headless/pob_worker.lua'),'utf8');
  assert.match(synergy,/row\.weaponSets\s*=\s*M\.projectWeaponSets\(gem\)/);
  assert.match(synergy,/__jsontype\s*=\s*"array"/);
  assert.match(worker,/row\.gems\s*=\s*_G\.__coachSynergyState\.module\.groupGemRows\(sgList\[row\.socketGroupIndex\]\)/);
  assert.match(worker,/row\.weaponSets\s*=\s*_G\.__coachSynergyState\.module\.projectWeaponSets\(sgList\[row\.socketGroupIndex\]\)/);
});

test('RC17-07 unknown gems in declared upgrade tables cannot pass unverified',async t=>{
  const own={...build,skills:[{index:1,activeSkill:{name:'Spark',level:9,isSupport:false}}]};
  const answer='| Gem | Target level |\n|---|---|\n| Elemental Weakness | 18 |';
  const hub=await makeHub(t,{response:{answer}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    const result=await (await hub.post(endpoint,{build:own,question:'What new gem could I use?'})).json();
    assert.ok(codesOf(result).includes('gem_requirements_unknown'));
    assert.equal(result.recommendationBlocked,true);
  }
  const note=await makeHub(t,{response:{answer:'| Stat | Current | Target |\n|---|---|---|\n| Energy Shield | 9 | 18 |'}});
  assert.deepEqual((await note.ask({build:own,question:'Describe the numbers.'})).verificationWarnings,[]);
});

test('RC17-08 only gems and supports eligible for the reviewed set select local mechanic evidence',async t=>{
  const {activeSourcesForBuild}=require('../hub/coach-context');
  for(const [attributes,reviewed,expected] of [
    ['set1="false" set2="true"',1,false],['set1="false" set2="true"',2,true],
    ['set1="false" set2="false"',1,false],['set1="true" set2="false"',1,true],
  ]) {
    const xml='<PathOfBuilding2><Build level="82" className="Warrior" mainSocketGroup="1"/>'+
      '<Tree><Spec nodes="9928"/></Tree><Skills><Skill enabled="true"><Gem nameSpec="Mace Strike" skillId="MaceStrikePlayer" enabled="true"/>'+
      '<Gem nameSpec="Ferocity" gemId="FerocitySupportGem" enabled="true" '+attributes+'/></Skill></Skills></PathOfBuilding2>';
    const parsed=parsePobXml(xml,{overrideCharacterName:'Fixture Support'});
    const own={...parsed,activeWeaponSet:reviewed,measuredWeaponSet:reviewed};
    assert.equal(activeSourcesForBuild(own).includes('Ferocity'),expected,attributes);
    const hub=await makeHub(t);
    await hub.ask({build:own,question:'Explain my current melee skill setup.'});
    assert.equal(/Q05\s+\u00b7/.test(promptOf(hub.calls.at(-1))),expected,attributes);
  }
});

test('RC17 polish R12-01 named gear arrows and slot assignments verify the actual displaced helmet',async t=>{
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Doom Crown',explicitMods:['+30 to Intelligence']}}};
  for(const swap of ['Doom Crown → Goldrim.','Doom Crown -> Goldrim.','Set your helmet to Goldrim.','Set the helm to Goldrim.']) {
    const answer=swap+' Raise Elemental Weakness to level 18.';
    const hub=await makeHub(t,{response:{answer,recommendationSummary:'Buy Goldrim first.'}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'What can I change?'})).json();
      assert.ok(result.verificationWarnings.some(w=>w.code==='gear_unverified'&&w.message.includes('Helmet')),answer);
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137),answer);
      assert.equal(result.recommendationBlocked,true);
    }
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  assert.deepEqual(verifyCoachRecommendations({build:own,answer:'Doom Crown → Doom Crown. Your current helmet stays equipped.'}).warnings,[]);
});

test('RC17 polish R12-02 bare target levels and combined current/target cells do not mistake stats for levels',async t=>{
  const own={...build,level:65,skills:[rc13Curse(78,137)]};
  for(const answer of ['Run Elemental Weakness at 18.','Elemental Weakness should be 18.','Use Elemental Weakness at 18.',
    '| Gem | Current / Target |\n|---|---|\n| Elemental Weakness | 9 / 18 |',
    '| Gem | Current Level → Target Level |\n|---|---|\n| Elemental Weakness | 9 → 18 |']) {
    const hub=await makeHub(t,{response:{answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'What level should my curse be?'})).json();
      assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]).sort(),
        [['gem_attribute_shortfall',75,137],['gem_level_shortfall',65,78]],answer);
      assert.equal(result.recommendationBlocked,true,answer);
    }
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for(const answer of ['Run Elemental Weakness at 18 mana per second.','Elemental Weakness should be 18% more effective.',
    'Use Elemental Weakness at 18.5 seconds.','Elemental Weakness needs to be 18 spirit.',
    'Your current level 9 Elemental Weakness is fine.',"Don't run Elemental Weakness at 18.",'Elemental Weakness needs to be 45.',
    'You should be level 30 before entering the area.']) {
    assert.deepEqual(verifyCoachRecommendations({build:own,answer}).warnings,[],answer);
  }
});

test('RC17 polish R12-04 and -09 a failed active skills check blocks unsupported advice and keeps a redacted status',async t=>{
  const own={...build,level:65,skills:[{socketGroupIndex:1,activeSkill:{name:'Spark',level:9,isSupport:false}}]};
  const stats={kind:'query',queryType:'stats',label:'Active stats'};
  const skills={kind:'query',queryType:'skills',label:'Current skills'};
  for(const maybeCharacter of [undefined,own.characterName,'Different fixture']) {
    const {result}=await askWithSims(t,{own,simRequests:[stats,skills],simulationResults:[
      {...stats,ok:true,characterName:own.characterName,stats:own.stats},
      {...skills,ok:false,error:privateFixture,...(maybeCharacter?{characterName:maybeCharacter}:{})},
    ],answer:'Elemental Weakness can safely go to level 18.'});
    assert.ok(codesOf(result).includes('gem_requirements_unknown'));
    assert.equal(result.recommendationBlocked,true);
    assert.doesNotMatch(result.recommendationSummary,/safely go to/);
    assert.equal(result.coachBugBundle.lookups.some(row=>row.tool==='get_skills_and_spirit'&&row.status==='unavailable'),
      maybeCharacter!=='Different fixture');
    assert.doesNotMatch(JSON.stringify(result.coachBugBundle),/DO_NOT_SEND_TEST_TEXT|Current skills|Fixture Ritualist/);
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for(const answer of ['Run Elemental Weakness at 18.','Elemental Weakness should be 18.'])
    assert.ok(verifyCoachRecommendations({build:own,answer}).warnings.some(w=>w.code==='gem_requirements_unknown'),answer);
  const renderer=fs.readFileSync(path.join(__dirname,'../overlay/renderer/build-advisor.js'),'utf8');
  assert.match(renderer,/if \(coachBugBundle && failedRound\)[\s\S]{0,850}skills:'get_skills_and_spirit'/);
  assert.match(renderer,/if \(!roundResults\.some\(\(r\) => r && r\.ok\)\) \{\s*failedRound = roundResults;\s*break;/);
});

test('RC17 polish R12-05 and -06 delay, billing gates and local-only directions never authorize provider search',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for(const endpoint of ['/api/build/chat','/api/build/ask']) {
    for(const question of ['Search the web for Spark in two hours.','In a couple of days, search the web for Spark.',
      'Look up online how this boss works in half an hour.','Search the web for Spark in 2 hours.',
      'Search the web for Spark if I won’t be charged.',"Search the web for Spark if I don't get charged.",
      "Search the web for Spark if there's no fee.",'What should I upgrade next? Answer locally.',
      "What should I upgrade next? Don't look anything up."]) for(const webSearch of [false,true]) {
      const res=await hub.post(endpoint,{build,question,webSearch});
      assert.equal(res.status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    for(const question of ['Verify this online.','Search the web for the price of an Orb of Storms item today.']) {
      const res=await hub.post(endpoint,{build,question,webSearch:false});
      assert.equal(res.status,200);
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],question);
    }
  }
});

test('RC17 polish R12-07 selected PoB2 modifier statuses reach saved projections and comparisons',async t=>{
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const old=imported(savedName,108);
  for(const tag of ['fractured','desecrated','crafted','sanctified','bloodmarked']) {
    const xml=gearXml('Hero',108).replace('Fixture Ring 1\nIron Crown\n--------\nItem Level: 70\n+20 to maximum Life',
      'Fixture Ring 1\nIron Crown\n--------\nItem Level: 70\n{'+tag+'}+20 to maximum Life');
    const current=parsePobXml(xml,{overrideCharacterName:'Hero'});
    const field=tag+'Mods';
    assert.deepEqual(current.equipped['Ring 1'][field],['+20 to maximum Life'],tag);
    assert.deepEqual(current.equipped['Ring 1'].mods,old.equipped['Ring 1'].mods,tag);
    const direct=diffBuildsForCoach(current,old,savedName);
    assert.ok(direct.gear.changed.some(line=>line.includes(tag+' modifiers: none → +20 to maximum Life')),tag);
    assert.ok(!direct.gear.unchanged.some(line=>line.includes('Ring 1')),tag);
  }
  const tagged=parsePobXml(gearXml(savedName,108).replace('Fixture Ring 1\nIron Crown\n--------\nItem Level: 70\n+20 to maximum Life',
    'Fixture Ring 1\nIron Crown\n--------\nItem Level: 70\n{crafted}+20 to maximum Life'),{overrideCharacterName:savedName});
  const page=await openHero(t,{subTab:'coach',settings:{aiMode:'api',aiProvider:'openrouter',apiKeys:{openrouter:'fixture-provider-key'}},
    ai:[sampleAnswer],builds:[imported('Hero',108),{...tagged,importSource:'pob2'}]});
  assert.deepEqual(page.app.pobBridge.readCoachSavedBuild(savedName).equipped['Ring 1'].craftedMods,['+20 to maximum Life']);
  await ask(page,'Compare this build with fixture lightning spear.');
  assert.match(page.prompts.at(-1),/crafted modifiers: \+20 to maximum Life → none/);
});

test('RC17 polish R12-10 never save an echoed Markdown table heading as a recommendation',async t=>{
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)]};
  const header='| Gem | Current / Target |';
  const substantive='| Elemental Weakness | 9 / 18 |';
  const answer=header+'\n|---|---|\n'+substantive;
  for(const recommendationSummary of [undefined,header]) {
    const hub=await makeHub(t,{response:{answer,recommendationSummary}});
    const result=await hub.ask({build:own,question:'Which gem should I level?'});
    assert.deepEqual(result.verificationWarnings,[]);
    assert.equal(result.recommendationBlocked,false);
    assert.equal(result.recommendationSummary,substantive);
    const askResult=await (await hub.post('/api/build/ask',{build:own,question:'Which gem should I level?'})).json();
    assert.equal(askResult.tldr,substantive);
  }
});

test('RC18-01 search scheduling and conditional billing are vetoes on both routes',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    for (const question of ['Search the web for Spark next Friday, not today.','Search the web for Spark when the league starts.',
      'Search the web for Spark, provided there is no extra charge.','On Monday, search the web for Spark.',
      'Check online for Spark this weekend.','Search the web for Arc once the new patch comes out.',
      'Search the web for Arc until the next league launches.','Search the web for Spark assuming there are no additional fees.',
      'Search the web for Spark, so long as it does not cost extra.','Search the web for Spark, contingent on my approval.',
      'Search the web for Spark if I will not spend credits.','Search the web for Spark after getting my permission.',
      'Search the web for Spark. Please postpone it.','Search the web for Spark in two hours.']) {
      for (const webSearch of [false,true]) {
        const response=await hub.post(endpoint,{build,question,webSearch});
        assert.equal(response.status,200);
        assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
      }
    }
    for (const question of ['Search the web for next patch notes.','Search the web for Spark.',
      "Search the web for next Friday's patch notes.",'Verify this online.','Search the web for when the league starts.']) {
      const response=await hub.post(endpoint,{build,question,webSearch:false});
      assert.equal(response.status,200);
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],endpoint+': '+question);
    }
  }
});

test('RC18-02 affirmative gem targets and unnamed replacements test the suggested level only',async t=>{
  const own={...build,level:65,skills:[rc13Curse(78,137)]};
  for (const answer of ['Elemental Weakness at level 18 is safe with your current stats.',
    'Your first priority is a level 18 Elemental Weakness.','Replace your level 9 Elemental Weakness with a level 18 one.',
    'A level 18 Elemental Weakness is ideal.','Elemental Weakness at Lv18 fits this build.',
    'Swap your current level 9 Elemental Weakness for a level 18 copy.',
    'Elemental Weakness at level 18.','Try a level 18 Elemental Weakness.']) {
    const hub=await makeHub(t,{response:{answer,recommendationSummary:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'What should my gem level be?'})).json();
      assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]).sort(),
        [['gem_attribute_shortfall',75,137],['gem_level_shortfall',65,78]],answer);
      assert.equal(result.recommendationBlocked,true,answer);
    }
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for (const answer of ['Keep your level 9 Elemental Weakness.','Elemental Weakness is currently level 9.',
    'Your current level 9 Spark deals damage.',"Don't raise Elemental Weakness to level 18.",
    "Elemental Weakness at level 18 isn't safe.",'A level 18 Elemental Weakness will not fit.',
    'Elemental Weakness is at level 9 right now.']) {
    assert.deepEqual(verifyCoachRecommendations({build:own,answer}).warnings,[],answer);
  }
  for (const gem of ['Elemental Weakness','elemental weakness','Orb of Storms']) {
    const missing=verifyCoachRecommendations({build:{...own,skills:[]},answer:'A level 18 '+gem+' is worth trying.'});
    assert.ok(missing.warnings.some(row=>row.code==='gem_requirements_unknown'&&row.targetLevel===18),gem);
    assert.equal(missing.blockRecommendations,true);
  }
});

test('RC18-03 named comparisons replace and subtract only the identified current item',async t=>{
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Doom Crown',explicitMods:['+30 to Intelligence']}}};
  for (const text of ['Goldrim is a straight upgrade over Doom Crown.','Goldrim is an improvement on Doom Crown.',
    'Goldrim is a step up from DOOM CROWN.','Goldrim beats Doom Crown.','Goldrim outperforms Doom Crown.',
    'Goldrim is strictly better than Doom Crown.','Goldrim replaces Doom Crown.','Upgrade from Doom Crown to Goldrim.']) {
    const answer=text+' Raise Elemental Weakness to level 18.';
    const hub=await makeHub(t,{response:{answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Do these upgrades work together?'})).json();
      assert.ok(result.verificationWarnings.some(w=>w.code==='gear_unverified'&&/Helmet/.test(w.message)),text);
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137),text);
      assert.ok(codesOf(result).includes('gem_plan_unverified'),text);
      assert.equal(result.recommendationBlocked,true);
    }
  }
});

test('RC18-04 passive verbs, arrows and declared tables demand exact directional proof',async t=>{
  const own={...build,allocatedPassives:[{name:'Chaos Inoculation',allocated:true},{name:'Focused Thrust',allocated:true}]};
  for (const answer of ['Spec out of Chaos Inoculation.','Pull points out of Chaos Inoculation.',
    'Take points out of Chaos Inoculation.','Ditch Chaos Inoculation.','Anoint Focused Thrust.',
    'Passives: Chaos Inoculation → Mind Over Matter.','### Keystones\n\n- Chaos Inoculation -> Mind Over Matter',
    '| Current passive | New passive |\n|---|---|\n| Chaos Inoculation | Mind Over Matter |',
    '| Weapon Set | Old keystone | Target keystone |\n|---|---|---|\n| II | Chaos Inoculation | Mind Over Matter |',
    '| Passive | Action |\n|---|---|\n| Focused Thrust | Allocate |',
    '### Passive changes\n\n| Passive |\n|---|\n| Focused Thrust |']) {
    const hub=await makeHub(t,{response:{answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'What should change on my passive tree?'})).json();
      assert.ok(codesOf(result).includes('passives_unverified'),answer);
      assert.equal(result.recommendationBlocked,true,answer);
    }
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for (const answer of ['Keep Chaos Inoculation.','Do not spec out of Chaos Inoculation.',
    '| Current passive | New passive |\n|---|---|\n| Chaos Inoculation | Keep |',
    '| Current passive | New passive |\n|---|---|\n| Chaos Inoculation | Chaos Inoculation |'])
    assert.deepEqual(verifyCoachRecommendations({build:own,answer}).warnings,[],answer);
});

test('RC18-05 old XML is projected without a rewrite, while absent XML yields honest mixed-version comparisons',async t=>{
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const {POB_PARSER_VERSION}=require('../hub/pob-parser');
  const xml=(tagged,restricted)=>'<PathOfBuilding2><Build level="82" className="Warrior" mainSocketGroup="1"/>'+
    '<Tree><Spec nodes="9928"/></Tree><Items><Item id="1">Rarity: RARE\nDoom Crown\nIron Crown\n--------\nItem Level: 70\n'+
    (tagged?'{fractured}':'')+'+30 to Intelligence</Item><ItemSet id="1"><Slot name="Helmet" itemId="1"/></ItemSet></Items>'+
    '<Skills><Skill enabled="true"><Gem nameSpec="Mace Strike" skillId="MaceStrikePlayer" enabled="true"/>'+
    '<Gem nameSpec="Ferocity" gemId="FerocitySupportGem" enabled="true" '+(restricted?'set1="false" set2="true"':'')+'/></Skill></Skills></PathOfBuilding2>';
  const withDetails=parsePobXml(xml(true,true),{overrideCharacterName:'Hero'});
  const cleared=parsePobXml(xml(false,false),{overrideCharacterName:'Hero'});
  const parentView=parsePobXml(xml(true,true),{overrideCharacterName:savedName});
  // Recreate the fields the shipped parent omitted, without running its parser.
  delete parentView.equipped.Helmet.fracturedMods;
  for (const group of parentView.skills) for (const gem of [
    group.activeSkill,...group.gems,...group.supports,...(group.otherActiveGems || [])]) {
    delete gem.weaponSets;delete gem.weaponSet;
  }
  parentView.parserVersion=15;
  parentView.rawXml=xml(true,true).replace('</PathOfBuilding2>','<!-- DO_NOT_SEND_TEST_TEXT --></PathOfBuilding2>');
  const page=await openHero(t,{subTab:'coach',
    settings:{aiMode:'api',aiProvider:'openrouter',apiKeys:{openrouter:'fixture-provider-key'}},
    ai:[sampleAnswer],builds:[{...withDetails,source:'pob2',importSource:'pob2'},{...parentView,source:'pob2',importSource:'pob2'}]});
  const bridge=page.app.pobBridge;
  const file=path.join(bridge.buildsDir,savedName+'.json');
  const before=fs.readFileSync(file,'utf8'), mtime=fs.statSync(file).mtimeMs;
  const old=bridge.readCoachSavedBuild(savedName);
  assert.equal(old.parserVersion,POB_PARSER_VERSION);
  assert.deepEqual(old.equipped.Helmet.fracturedMods,['+30 to Intelligence']);
  assert.ok(old.skills.skills[0].gems.some(gem=>gem.name==='Ferocity'&&gem.weaponSets?.join()==='2'));
  assert.doesNotMatch(JSON.stringify(old),/DO_NOT_SEND_TEST_TEXT|rawXml/);
  assert.deepEqual(diffBuildsForCoach(withDetails,old,savedName).gear.changed,[]);
  assert.deepEqual(diffBuildsForCoach(withDetails,old,savedName).skills.changed,[]);
  const removal=diffBuildsForCoach(cleared,old,savedName);
  assert.match(removal.text,/fractured modifiers: \+30 to Intelligence → none/);
  assert.ok(removal.skills.changed.some(row=>/Ferocity.*weapon set 2/.test(row)));
  await ask(page,'Compare this build with Fixture Lightning Spear.');
  const prompt=page.prompts.at(-1);
  assert.match(prompt,/\[Saved Build Comparison\]/);
  assert.doesNotMatch(prompt,/DO_NOT_SEND_TEST_TEXT|fractured modifiers: none →/);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  assert.equal(fs.statSync(file).mtimeMs,mtime);
  const noXml={...parentView};delete noXml.rawXml;delete noXml.xml;
  for (const current of [withDetails,cleared]) {
    const mixed=diffBuildsForCoach(current,noXml,savedName);
    assert.match(mixed.text,/Re-import the older build to compare modifier status and individual gem weapon-set assignments/);
    assert.ok(!mixed.gear.unchanged.some(row=>row.includes('Doom Crown')));
    assert.ok(!mixed.skills.unchanged.some(row=>row.includes('Ferocity')));
    assert.deepEqual(mixed.gear.changed,[]);
    assert.deepEqual(mixed.skills.changed,[]);
  }
  const unversioned={...noXml};delete unversioned.parserVersion;
  assert.match(diffBuildsForCoach(cleared,unversioned,savedName).text,/Re-import the older build to compare modifier status and individual gem weapon-set assignments/);
  const genuine={...cleared,equipped:{...cleared.equipped,Helmet:{...cleared.equipped.Helmet,mods:['+45 to Intelligence']}}};
  assert.match(diffBuildsForCoach(genuine,noXml,savedName).text,/now \+45 to Intelligence/);
});

test('RC18-06 Lua appliers use the measured set for both active and support sockets',()=>{
  const lua=fs.readFileSync(path.join(__dirname,'../overlay/pob-headless/coach_synergy.lua'),'utf8');
  assert.match(lua,/local equipped = equippedAppliers\(build, measuredWeaponSet,/);
  assert.match(lua,/if gemActiveOnWeaponSet\(gem\) and effect and not effect.support/);
  assert.match(lua,/if gemActiveOnWeaponSet\(gem\) and effect and effect.support/);
  assert.match(lua,/local sets = M.projectWeaponSets\(gem\)[\s\S]{0,160}if set == activeSet then return true/);
});

test('RC18-07 linked support stays inactive when a matched lookup widens the parent group but not its skill',async t=>{
  const {activeSourcesForBuild}=require('../hub/coach-context');
  for (const [sets,enabled,expected] of [[[2],true,false],[[],true,false],[[1],false,false],[[1],true,true]]) {
    const spark={socketGroupIndex:1,enabled:true,weaponSets:[1],activeSkill:{name:'Spark',isSupport:false,enabled:true}};
    const melee={name:'Mace Strike',isSupport:false,weaponSets:sets,enabled};
    const support={name:'Ferocity',isSupport:true,weaponSets:[1,2],enabled:true};
    const socket={socketGroupIndex:2,enabled:true,weaponSets:[1,2],activeSkill:melee,gems:[melee,support],supports:[support]};
    const own={...build,activeWeaponSet:1,measuredWeaponSet:1,skills:[spark,socket],mainSkillName:'Spark',mainSocketGroup:1};
    assert.equal(activeSourcesForBuild(own).includes('Ferocity'),expected,JSON.stringify(sets)+enabled);
    const request={kind:'query',queryType:'skills',label:'Skills and supports'};
    const result={...request,ok:true,characterName:own.characterName,skills:[
      {...socket,activeSkill:'Mace Strike',weaponSets:[1,2],gems:[{...melee,weaponSets:undefined,enabled:true},support]},
    ]};
    const {prompt}=await askWithSims(t,{own,simRequests:[request],simulationResults:[result],answer:'Use the measured build details.'});
    assert.equal(/Q05\s+\u00b7/.test(prompt),expected,JSON.stringify(sets)+enabled);
  }
});

test('RC18 polish R13-01 explicit Set I stats never prove a Set II gem without gear',async t=>{
  const curse=rc13Curse(78,137);
  const own={...build,activeWeaponSet:1,weaponSetCount:2,stats:{...build.stats,int:150,weaponSet:1},equipped:undefined,
    skills:[{...curse,weaponSets:[2],activeSkill:{...curse.activeSkill,weaponSets:[2]}}]};
  const stats={kind:'query',queryType:'stats',label:'Measured attributes'};
  const answer='Raise Elemental Weakness to level 18.';
  for (const [requested,reported,int,code] of [[undefined,1,150,'gem_attributes_unknown'],[2,2,120,'gem_attribute_shortfall'],[2,2,150,undefined]]) {
    const request={...stats,...(requested?{weaponSet:requested}:{})};
    const resultRow={...stats,ok:true,characterName:own.characterName,stats:{...own.stats,weaponSet:reported,int},
      ...(requested?{weaponSetApplied:true}:{})};
    const {result}=await askWithSims(t,{own,simRequests:[request],simulationResults:[resultRow],answer});
    if (code) {
      assert.ok(result.verificationWarnings.some(w=>w.code===code&&w.attribute==='int'&&/Weapon Set 2/.test(w.message)),code);
      assert.equal(result.recommendationBlocked,true);
      assert.notEqual(result.coachBugBundle.character.int,150);
    } else assert.deepEqual(result.verificationWarnings,[]);
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for (const [measuredWeaponSet,weaponSet] of [[undefined,1],[2,1]]) {
    const result=verifyCoachRecommendations({build:own,answer,lookups:[{tool:'get_character_stats',ok:true,
      data:{characterName:own.characterName,measuredWeaponSet,weaponSetMatched:true,stats:{int:150,weaponSet}}}]});
    assert.ok(result.warnings.some(w=>w.code==='gem_attributes_unknown'&&w.attribute==='int'));
  }
});

test('RC18 polish R13-02 qualified gem targets keep their measured threshold',async t=>{
  const own={...build,level:65,stats:{...build.stats,int:120},skills:[rc13Curse(78,137)]};
  for (const answer of ['Raise Elemental Weakness to at least 18.','Elemental Weakness should be 18+.','Elemental Weakness should be level 18+.']) {
    const hub=await makeHub(t,{response:{answer,recommendationSummary:answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Should I level my curse?'})).json();
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.targetLevel===18&&w.available===120),answer);
      assert.equal(result.recommendationBlocked,true,answer);
    }
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for (const q of ['at least','at most','a minimum of','min','around','about','roughly','nearly']) {
    const result=verifyCoachRecommendations({build:own,answer:'Raise Elemental Weakness to '+q+' level 18.'});
    assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall'&&w.targetLevel===18),q);
  }
  for (const q of ['over','above']) {
    const result=verifyCoachRecommendations({build:own,answer:'Raise Elemental Weakness to '+q+' level 18.'});
    assert.ok(result.warnings.some(w=>w.targetLevel===19),q);
  }
  for (const answer of ["Don't raise Elemental Weakness to at least 18.",'Elemental Weakness should be 18+ seconds of coverage.','Use Spark at around 18 mana.']) {
    assert.deepEqual(verifyCoachRecommendations({build:own,answer}).warnings,[],answer);
  }
});

test('RC18 polish R13-03 upgrade recommendations for a named slot or item deduct the displaced bonus',async t=>{
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Doom Crown',explicitMods:['+30 to Intelligence']}}};
  for (const gear of ['The best upgrade for your helmet is Goldrim.','Your top replacement for Doom Crown is Goldrim.',
    'The recommended pick for your helmet is Goldrim.','The safest option for Doom Crown would be Goldrim.']) {
    const answer=gear+' You can then raise Elemental Weakness to level 18.';
    const hub=await makeHub(t,{response:{answer}});
    for (const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'What gear and gems fit together?'})).json();
      assert.ok(codesOf(result).includes('gear_unverified'),gear);
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137),gear);
      assert.ok(codesOf(result).includes('gem_plan_unverified'),gear);
    }
  }
});

test('RC18 polish R13-05 bare weekday deferrals and real conditions differ from a provided source',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const endpoint of ['/api/build/ask','/api/build/chat']) {
    for (const q of ['Search the web next Friday.','Could you search the web for Spark next Monday?',
      'Search the web for Spark, provided there is no extra charge.',"Search the web for Spark provided that it's free.",
      'Search the web for Spark, provided there is permission.']) {
      for (const webSearch of [false,true]) {
        assert.equal((await hub.post(endpoint,{build,question:q,webSearch})).status,200);
        assert.equal(hub.calls.at(-1).tools,undefined,q);
      }
    }
    for (const q of ['Search the web for the official notes provided by GGG.','Search the web for notes provided for players.',
      'Search the web for the information provided on the official site.','Search the web for next patch notes.']) {
      assert.equal((await hub.post(endpoint,{build,question:q,webSearch:false})).status,200);
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],q);
    }
  }
});

test('RC18 polish R13-06 a flat Rage alias cannot revive a restricted or disabled support',async t=>{
  const {buildConditionSatisfactionSummary}=require('../hub/coach-context');
  const passive={id:11001,nodeName:'Stalk and Leap',name:'Stalk and Leap',allocated:true,
    stats:['Damage if you have dealt a melee hit in the past 8 seconds']};
  for(const [sets,enabled,credit] of [[[2],true,false],[[],true,false],[[1],false,false],[[1],true,true]]) {
    const mace={name:'Mace Strike',isSupport:false,tags:['Melee','Attack'],enabled:true,selfUsed:true};
    const rage={name:'Rage I',isSupport:true,weaponSets:sets,enabled};
    const group={socketGroupIndex:1,activeSkill:mace,gems:[mace,rage],supports:['Rage I']};
    const own={...build,activeWeaponSet:1,measuredWeaponSet:1,mainSkillName:'Mace Strike',mainSocketGroup:1,
      skills:[group],allocatedPassives:[passive]};
    const verdict=buildConditionSatisfactionSummary(own).find(row=>row.passive==='Stalk and Leap');
    assert.equal(verdict.status,'met_by_build_source');
    assert.equal(verdict.detail.includes('Mace Strike + Rage I'),credit);
    const req={kind:'query',queryType:'skills',label:'Melee links'};
    const row={...req,ok:true,characterName:own.characterName,skills:[{...group,gems:[mace,{...rage,weaponSets:undefined,enabled:true}]}]};
    const {prompt}=await askWithSims(t,{own,simRequests:[req],simulationResults:[row],answer:'Review the actual skill links.'});
    assert.equal(/Stalk and Leap[^\n]*Mace Strike \+ Rage I/.test(prompt),credit,JSON.stringify(sets)+enabled);
  }
});

test('RC18 polish R13-07 mutation survives XML, the desktop saved view and the Hub comparison',async t=>{
  const xml=(label,tag)=>gearXml(label,108).replace('Fixture Ring 1\nIron Crown\n--------\nItem Level: 70\n+20 to maximum Life',
    'Fixture Ring 1\nIron Crown\n--------\nItem Level: 70\n'+tag+'+20 to maximum Life');
  const saved=parsePobXml(xml(savedName,'{mutated}'),{overrideCharacterName:savedName});
  const current=parsePobXml(xml('Hero',''),{overrideCharacterName:'Hero'});
  assert.deepEqual(saved.equipped['Ring 1'].mutatedMods,['+20 to maximum Life']);
  const cultivated=parsePobXml(xml(savedName,'{cultivated}'),{overrideCharacterName:savedName});
  assert.deepEqual(cultivated.equipped['Ring 1'].mutatedMods,['+20 to maximum Life']);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  assert.match(diffBuildsForCoach(current,saved,savedName).text,/mutated modifiers: \+20 to maximum Life → none/);
  const legacy={...saved,equipped:{...saved.equipped,'Ring 1':{...saved.equipped['Ring 1']}}};
  delete legacy.coachMutationEvidence;
  delete legacy.equipped['Ring 1'].mutatedMods;
  const noXml={...legacy};delete noXml.rawXml;
  assert.match(diffBuildsForCoach(current,noXml,savedName).text,/Re-import the older build to compare mutation status/);
  const page=await openHero(t,{subTab:'coach',
    settings:{aiMode:'api',aiProvider:'openrouter',apiKeys:{openrouter:'fixture-provider-key'}},ai:[sampleAnswer],
    builds:[{...current,importSource:'pob2'},{...legacy,importSource:'pob2'}]});
  const bridge=page.app.pobBridge;
  const file=path.join(bridge.buildsDir,savedName+'.json');
  const bytes=fs.readFileSync(file,'utf8');
  assert.deepEqual(bridge.readCoachSavedBuild(savedName).equipped['Ring 1'].mutatedMods,['+20 to maximum Life']);
  await ask(page,'Compare this with fixture lightning spear.');
  assert.match(page.prompts.at(-1),/mutated modifiers: \+20 to maximum Life → none/);
  assert.equal(fs.readFileSync(file,'utf8'),bytes);
});

test('RC19-01 approval, billing and calendar restrictions veto current-turn search',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    for(const question of ['Search the web for Spark, subject to my approval.',
      'Search the web for Spark, pending my approval.','Search the web for Spark, if there is no surcharge.',
      'Search the web for Spark builds on January 15.','Search online for Arc awaiting further confirmation.',
      'Search the web for Arc conditional upon our sign-off.','Search the web for Spark unless it has a tariff.',
      'Search the web for Spark on Jan. 15th.','Search the web for Spark by 1/15/2027.',
      'Search the web for Spark after 2027-01-15.','Search the web for Spark this Friday.']) for(const webSearch of [false,true]) {
      assert.equal((await hub.post(endpoint,{build,question,webSearch})).status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,endpoint+': '+question);
    }
    for(const question of ['Search the web for the official notes provided by GGG.',
      'Search the web for Spark.','Search the web for PoE2 0.2.0 patch notes.','Verify this online.']) {
      assert.equal((await hub.post(endpoint,{build,question,webSearch:false})).status,200);
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],question);
    }
  }
});

test('RC19-02 contrasting and placement gear advice subtracts the actual outgoing item',async t=>{
  const own={...build,stats:{...build.stats,int:100},skills:[rc13Curse(78,90)],
    equipped:{...build.equipped,Helmet:{name:'Doom Crown',explicitMods:['+30 to Intelligence']}}};
  for(const swap of ['Use Goldrim instead of Doom Crown.','Put Goldrim in the helmet slot.',
    'Equip Goldrim in place of your helmet.','Wear Goldrim rather than Doom Crown.',
    'Place Goldrim into your helmet slot.','Use Goldrim, replacing Doom Crown.']) {
    const answer=swap+' Level Elemental Weakness to 18.';
    const hub=await makeHub(t,{response:{answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Does this plan fit?'})).json();
      assert.ok(result.verificationWarnings.some(row=>row.code==='gear_unverified'&&row.message.includes('Helmet')),swap);
      assert.ok(result.verificationWarnings.some(row=>row.code==='gem_attribute_shortfall'&&row.available===70&&row.required===90),swap);
      assert.ok(result.recommendationBlocked,swap);
    }
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  assert.deepEqual(verifyCoachRecommendations({build:own,answer:'Keep Doom Crown in your helmet slot. Level Elemental Weakness to 18.'}).warnings,[]);
});

test('RC19-03 gem levels attach to gem names and table targets rather than phrasing or quality',async t=>{
  const curse=rc13Curse(78,90);
  const own={...build,skills:[{...curse,activeSkill:{...curse.activeSkill,level:17}}]};
  const table=cell=>'| Gem | Current | Target |\n|---|---|---|\n| Elemental Weakness | 17 | '+cell+' |';
  for(const answer of ['Level Elemental Weakness to 18/20.','Level Elemental Weakness to 18/20q.',
    'Your build can support a level 18 Elemental Weakness.','Elemental Weakness level 18 is affordable.',
    'Replace Elemental Weakness with its level 18 version.','18/20% Elemental Weakness would fit.',
    'Elemental Weakness 18/20q would fit.',...['18+','at least 18','min 18','18/20q','18 (90 Int)','Lv 18'].map(table),
    '| Gem | Current / Target |\n|---|---|\n| Elemental Weakness | 9 -> 18/20q |']) {
    const hub=await makeHub(t,{response:{answer,recommendationSummary:answer}});
    for(const endpoint of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(endpoint,{build:own,question:'Does my curse fit?'})).json();
      assert.ok(result.verificationWarnings.some(row=>row.code==='gem_attribute_shortfall'&&row.targetLevel===18&&row.required===90),answer);
      assert.ok(result.recommendationBlocked,answer);
    }
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for(const answer of ["Don't raise Elemental Weakness to 18/20q.",'Elemental Weakness requires 137 Int.',
    'Level 18 Elemental Weakness requires 90 Int.','Keep your level 17 Elemental Weakness.',
    'Elemental Weakness is currently at level 17.','Level 18 Elemental Weakness cannot fit.']) {
    assert.deepEqual(verifyCoachRecommendations({build:own,answer}).warnings,[],answer);
  }
});

test('RC19-04 an exact ring proof cannot carry an unrelated passive transfer',async t=>{
  const own={...workerBuild,allocatedPassives:[{id:124,allocated:true,name:'Chaos Inoculation'}]};
  const receipt=positiveRingProof();
  const control=await askWithSims(t,{...ringPlan,own,simulationResults:[receipt]});
  assert.deepEqual(control.result.verificationWarnings,[],'The same receipt really proves the ring in isolation');
  for(const message of ['Move your passive points from Chaos Inoculation to Mind Over Matter.',
    'Shift points out of Chaos Inoculation into Mind Over Matter.',
    'Transfer your nodes from Chaos Inoculation over to Mind Over Matter.',
    'Reassign Chaos Inoculation to Mind Over Matter.','From Chaos Inoculation to Mind Over Matter.']) {
    const answer='Equip Better Band in Ring 1. '+message+' This is a straight upgrade.';
    const {result}=await askWithSims(t,{...ringPlan,own,answer,simulationResults:[receipt]});
    assert.ok(codesOf(result).includes('passives_unverified'),message);
    assert.equal(result.recommendationBlocked,true);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
});

test('RC19-05 matching Lab passive identities reach both Hub routes and delayed Agent verification',async t=>{
  const importedAt='2026-12-20T00:00:00Z';
  const own={...build,importedAt,passiveNodes:['1010101'],allocatedPassives:[]};
  const passive={id:1010101,name:'Fixture Glass Thread',allocated:true,stats:['Fixture passive wording '+privateFixture]};
  const lab={ok:true,characterName:own.characterName,importedAt,allocatedPassives:[passive]};
  const answer='Drop Fixture Glass Thread. This is a straight upgrade.';
  const hub=await makeHub(t,{response:{answer}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    const go=async pobLab=>(await (await hub.post(endpoint,{build:own,pobLab,question:'Which allocation changes?'})).json());
    const matched=await go(lab);
    assert.ok(codesOf(matched).includes('passives_unverified'),endpoint);
    assert.equal(matched.recommendationBlocked,true,endpoint);
    assert.deepEqual((await go({...lab,characterName:'Different test owner'})).verificationWarnings,[]);
    assert.deepEqual((await go({...lab,importedAt:'2026-12-19T00:00:00Z'})).verificationWarnings,[]);
  }
  const {coachVerificationBuild}=require('../hub/coach-context');
  const {AgentInboxManager}=require('../hub/agent-inbox');
  const {captureCoachVerification}=require('../hub/coach-agent-verification');
  const captured=captureCoachVerification({build:coachVerificationBuild(own,lab)});
  assert.deepEqual(captured.allocatedPassives,[{name:passive.name,allocated:true,id:String(passive.id)}]);
  assert.doesNotMatch(JSON.stringify(captured),/Fixture passive wording|DO_NOT_SEND_TEST_TEXT/);
  const options={inboxDir:agentFolder(t),dataDir:agentFolder(t)};
  const {id}=new AgentInboxManager(options).createQuestion({feature:'buildCoach',question:'Question: What changes?',
    characterName:own.characterName,coachVerification:captured});
  const saved=new AgentInboxManager(options).recordAnswer(id,{answer});
  assert.ok(saved.coachBugBundle.checks.some(w=>w.code==='passives_unverified'));
  assert.doesNotMatch(JSON.stringify(saved.coachBugBundle),/Fixture Glass Thread|DO_NOT_SEND_TEST_TEXT/);
});

test('RC19-06 disabled skills and supports never appear in active Coach evidence or a matched skills result',async t=>{
  const xml='<PathOfBuilding2><Build level="82" className="Warrior" mainSocketGroup="1"/><Skills>'+
    '<Skill enabled="true"><Gem nameSpec="Mace Strike" skillId="MaceStrikePlayer" level="9" quality="0" enabled="true"/>'+
    '<Gem nameSpec="Rage I" gemId="RageSupportGem" level="1" quality="0" enabled="true" set1="false" set2="false"/></Skill>'+
    '<Skill enabled="true"><Gem nameSpec="Spark" skillId="SparkPlayer" level="9" quality="0" enabled="true" set1="false" set2="false"/></Skill>'+
    '</Skills></PathOfBuilding2>';
  const own={...parsePobXml(xml,{overrideCharacterName:build.characterName}),activeWeaponSet:1,measuredWeaponSet:1};
  const hub=await makeHub(t);
  await hub.ask({build:own,question:'Describe my active skills.'});
  const initial=promptOf(hub.calls.at(-1));
  assert.match(initial,/^-\s+Mace Strike \(L9\/0q\)/m);
  assert.doesNotMatch(initial,/Supports:\s*Rage I|^-\s+Spark \(L9/m);
  const req={kind:'query',queryType:'skills',label:'Current skills'};
  const active={socketGroupIndex:1,enabled:true,level:9,activeSkill:'Mace Strike',measuredWeaponSet:1,
    dps:100,averageDamage:50,speed:2,manaCost:1,supports:['Rage I','Rapid Attacks I'],gems:[
      {name:'Mace Strike',enabled:true,isSupport:false},{name:'Rage I',enabled:true,isSupport:true,weaponSets:[]},
      {name:'Rapid Attacks I',enabled:true,isSupport:true,weaponSets:[1]},
    ]};
  const other={...active,socketGroupIndex:2,activeSkill:'Spark',gems:[{name:'Spark',enabled:true,weaponSets:[]}]};
  const {prompt}=await askWithSims(t,{own,simRequests:[req],simulationResults:[{...req,ok:true,characterName:own.characterName,skills:[active,other]}],
    answer:'Use the eligible skill breakdown.'});
  assert.match(prompt,/#1 Mace Strike[^\n]*Supports=\[Rapid Attacks I\]/);
  assert.doesNotMatch(prompt,/#2 Spark|Supports=\[[^\]]*Rage I/);
  const worker=fs.readFileSync(path.join(__dirname,'../overlay/pob-headless/pob_worker.lua'),'utf8');
  assert.match(worker,/if isSupp and gn ~= "" and _G\.__coachSynergyState\.module\.gemAvailableOnWeaponSet/);
  assert.match(worker,/gem\.isSupport and available\(gem, row\.measuredWeaponSet\)/);
});

test('RC19-07 an omitted attribute stays unknown while an explicit XML zero stays zero',async t=>{
  const xml=stats=>'<PathOfBuilding2><Build level="82" className="Witch" mainSocketGroup="1">'+stats+'</Build>'+
    '<Skills><Skill><Gem nameSpec="Elemental Weakness" skillId="ElementalWeaknessPlayer" level="17" enabled="true"/></Skill></Skills></PathOfBuilding2>';
  for(const explicit of [false,true]) {
    const values=explicit?'<PlayerStat stat="Str" value="31"/><PlayerStat stat="Dex" value="22"/><PlayerStat stat="Int" value="0"/>':'';
    const own=parsePobXml(xml(values),{overrideCharacterName:build.characterName});
    assert.equal(own.stats.int,explicit?0:null);
    const answer='Raise Elemental Weakness to level 18.';
    const req={kind:'query',queryType:'skills',label:'Curse requirements'};
    const status={...req,ok:true,characterName:own.characterName,
      skills:[{socketGroupIndex:1,activeSkill:'Elemental Weakness',gems:[rc13Curse(78,90).activeSkill]}]};
    const {result}=await askWithSims(t,{own,simRequests:[req],simulationResults:[status],answer});
    assert.equal(result.coachBugBundle.character.int,explicit?0:undefined);
    assert.ok(result.verificationWarnings.some(w=>w.attribute==='int' && (explicit
      ? w.code==='gem_attribute_shortfall' && w.available===0 : w.code==='gem_attributes_unknown' && w.available===undefined)));
  }
});

test('RC19-08 reordering trigger siblings keeps the resolved main gem unchanged',async t=>{
  const comet='<Gem nameSpec="Comet" skillId="CometPlayer" level="14" enabled="true"/>';
  const arc='<Gem nameSpec="Arc" skillId="ArcPlayer" level="14" enabled="true"/>';
  const base=rc16TriggerXml('enabled="true"').replace('<Skill enabled="true">','<Skill enabled="true" mainActiveSkill="2">');
  const reordered=base.replace('mainActiveSkill="2"','mainActiveSkill="3"').replace(comet+arc,arc+comet);
  const before=parsePobXml(base,{overrideCharacterName:savedName});
  const after=parsePobXml(reordered,{overrideCharacterName:'Hero'});
  assert.equal(before.mainActiveSkillName,'Comet');
  assert.equal(after.mainActiveSkillName,'Comet');
  assert.notEqual(before.mainSkillName,after.mainSkillName);
  const page=await openHero(t,{subTab:'coach',builds:[{...after,importSource:'pob2'},{...before,importSource:'pob2'}]});
  const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  assert.equal(diffBuildsForCoach(after,saved,savedName).skills.mainSkillChange,null);
  const another=parsePobXml(reordered.replace('mainActiveSkill="3"','mainActiveSkill="2"'),{overrideCharacterName:'Hero'});
  assert.equal(diffBuildsForCoach(another,saved,savedName).skills.mainSkillChange,'Comet → Arc');
});

test('RC19 polish R14-01 a pipe is part of an active or saved character name',async t=>{
  const active='Storm Witch | Maps', short='Storm Witch', other='Storm Witch Maps';
  const answer='Raise Elemental Weakness to level 18.';
  const own={...build,characterName:active,skills:[rc13Curse(78,137)]};
  const hub=await makeHub(t,{response:{answer,recommendationSummary:answer},catalog:[short,other]});
  const current=await hub.ask({build:own,question:'Check Storm Witch | Maps for a gem upgrade.'});
  assert.deepEqual(hub.lookedUp,[],'A full active mention must not trigger the shorter local save');
  assert.ok(current.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===75&&w.required===137));
  const comparison=await hub.ask({build:own,question:'Compare Storm Witch | Maps with Storm Witch.'});
  assert.deepEqual(hub.lookedUp,[short]);
  assert.match(promptOf(hub.calls.at(-1)),/212% increased Physical Damage.*108% increased Physical Damage/);
  assert.equal(comparison.recommendationBlocked,true);
  const {normalizeCoachSavedIdentity,findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  assert.notEqual(normalizeCoachSavedIdentity(active),normalizeCoachSavedIdentity(other));
  assert.deepEqual(findMentionedSavedBuilds('Compare Storm Witch | Maps and Storm Witch Maps.',[active,other]),[active,other]);
});

test('RC19 polish R14-02/03 one named passive lookup cannot cover unset shared-gem attributes',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const own={...build,activeWeaponSet:1,weaponSetCount:2,stats:{...build.stats,int:150},
    skills:[{...rc13Curse(78,137),weaponSets:[1,2]}]};
  const receipt=(set,int)=>({ok:true,tool:'get_character_stats',verifiedMeasure:true,character:own.characterName,
    data:{characterName:own.characterName,weaponSetApplied:true,measuredWeaponSet:set,weaponSetCount:2,stats:{str:112,dex:165,int}}});
  const wanted={ok:true,tool:'get_passive_nodes',verifiedMeasure:true,character:own.characterName,
    data:{characterName:own.characterName,results:[{id:9928,name:'Embracing Frost',allocated:true}],passiveWeaponSets:{}}};
  for(const text of ['Raise Elemental Weakness to level 18.','Raise Elemental Weakness to level 18 on both weapon sets.']) {
    for (const lookups of [[receipt(1,150)],[receipt(1,150),wanted]]) {
      const result=verifyCoachRecommendations({build:own,lookups,answer:text});
      assert.ok(result.warnings.some(row=>row.code==='gem_attributes_unknown'&&/Weapon Set 2/.test(row.message)));
      assert.equal(result.blockRecommendations,true);
    }
    const full=verifyCoachRecommendations({build:own,lookups:[receipt(1,150),receipt(2,150)],answer:text});
    assert.deepEqual(full.warnings,[]);
  }
});

test('RC19 polish R14-05 allocated requirement passives preserve valid Gemling upgrades',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const {captureCoachVerification,verifyAgentCoachAnswer}=require('../hub/coach-agent-verification');
  const own={...build,ascendClassName:'Gemling Legionnaire',skills:[rc13Curse(78,137)]};
  const answer='Raise Elemental Weakness to level 18.';
  const make=(int,passives)=>({...own,stats:{...own.stats,dex:175,int},allocatedPassives:passives});
  const rules=[
    [120,{id:53108,name:'Adaptive Capability',allocated:true}],
    [120,{name:'Adaptive Capability',allocated:true}],
    [132,{id:3084,name:'Reduced Attribute Requirements',allocated:true,
      stats:['4% reduced Attribute Requirements','Private fixture wording must not be retained']}],
  ];
  for (const [int,passive] of rules) {
    const candidate=make(int,[passive]);
    assert.deepEqual(verifyCoachRecommendations({build:candidate,answer}).warnings,[]);
    const captured=captureCoachVerification({build:candidate});
    assert.equal(verifyAgentCoachAnswer({context:captured,answer}).warningText,'');
    assert.doesNotMatch(JSON.stringify(captured),/Private fixture wording/);
    for (const variant of [{...passive,allocated:false},{...passive,weaponSets:[2]}]) {
      assert.ok(verifyCoachRecommendations({build:make(int,[variant]),answer}).warnings.some(row=>row.code==='gem_attribute_shortfall'));
    }
  }
  const below=verifyCoachRecommendations({build:make(130,[rules[2][1]]),answer});
  assert.ok(below.warnings.some(row=>row.code==='gem_attribute_shortfall'&&row.required===131&&row.available===130));
});

test('RC19 polish R14-06 strict level floors use the next integer; inclusive floors do not',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const row=rc13Curse(78,137);
  const own={...build,stats:{...build.stats,int:140},skills:[
    {...row,activeSkill:{...row.activeSkill,requirementsByLevel:[...row.activeSkill.requirementsByLevel,
      {level:19,reqLevel:79,reqStr:0,reqDex:0,reqInt:150}]}}]};
  const table=cell=>'| Gem | Current | Target |\n|---|---|---|\n| Elemental Weakness | 17 | '+cell+' |';
  for(const bound of ['over 18','above 18','more than 18','greater than 18','past 18','beyond 18','> 18']) {
    for (const answer of ['Raise Elemental Weakness to '+bound+'.',table(bound)]) {
      const result=verifyCoachRecommendations({build:own,answer});
      assert.ok(result.warnings.some(row=>row.code==='gem_attribute_shortfall'&&row.targetLevel===19&&row.required===150),answer);
    }
  }
  for (const answer of ['Raise Elemental Weakness to at least 18.','Elemental Weakness should be 18+.',table('18+')]) {
    const result=verifyCoachRecommendations({build:own,answer});
    assert.equal(result.checkedCount,1,answer);
    assert.deepEqual(result.warnings,[],answer);
  }
});

test('RC19 polish R14-07 gear preferences displace the named item; passive point investments need proof',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Doom Crown',mods:['+30 to Intelligence']}}};
  for(const head of ['My pick is Goldrim over Doom Crown.','Goldrim over Doom Crown.','Our preferred choice is Goldrim rather than Doom Crown.']) {
    const result=verifyCoachRecommendations({build:own,answer:head+' Raise Elemental Weakness to level 18.'});
    assert.ok(result.warnings.some(row=>row.code==='gear_unverified'),head);
    assert.ok(result.warnings.some(row=>row.code==='gem_attribute_shortfall'&&row.available===120&&row.required===137),head);
  }
  for(const answer of ['Spend your next passive point on Mental Perseverance.','Invest your passive points into Mental Perseverance.']) {
    assert.ok(verifyCoachRecommendations({build:own,answer}).warnings.some(row=>row.code==='passives_unverified'),answer);
  }
  assert.deepEqual(verifyCoachRecommendations({build:own,answer:'Unallocate Focused Thrust.'}).warnings.map(w=>w.code),['unstructured_advice']);
  assert.ok(verifyCoachRecommendations({build:{...own,allocatedPassives:[{name:'Focused Thrust',allocated:true}]},
    answer:'Unallocate Focused Thrust.'}).warnings.some(row=>row.code==='passives_unverified'));
});

test('RC19 polish R14-08 date and bare weekday scheduling never turns on search',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for(const endpoint of ['/api/build/ask','/api/build/chat']) {
    for(const question of ['Search the web on 2027-01-05 for Spark.','Search the web on Dec 31 for Spark.',
      'Search the web next Friday.','Could you search the web for Spark next Monday?']) {
      for(const webSearch of [false,true]) {
        assert.equal((await hub.post(endpoint,{build,question,webSearch})).status,200);
        assert.equal(hub.calls.at(-1).tools,undefined,question);
      }
    }
  }
});

test('RC19 polish R14-09 catalyst identity reaches read-only saved comparisons even at identical quality',async t=>{
  const xml=(name,type)=>gearXml(name,108).replace(/(Fixture Ring 1[^<]*?Item Level: 70)/,'$1\nCatalyst: '+type+'\nCatalystQuality: 20');
  const beforeXml=xml(savedName,'Neural');
  const before=parsePobXml(beforeXml,{overrideCharacterName:savedName});
  const after=parsePobXml(xml('Hero','Adaptive'),{overrideCharacterName:'Hero'});
  assert.equal(before.equipped['Ring 1'].catalyst,'Neural');
  assert.equal(after.equipped['Ring 1'].catalystQuality,20);
  // An older receipt with source XML has a read-only view rebuilt for comparison.
  const old={...before,rawXml:beforeXml,coachCatalystEvidence:undefined,
    equipped:{...before.equipped,'Ring 1':{...before.equipped['Ring 1'],catalyst:undefined,catalystQuality:undefined}}};
  const page=await openHero(t,{subTab:'coach',builds:[{...old,importSource:'pob2'},{...after,importSource:'pob2'}]});
  const saved=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.equal(saved.equipped['Ring 1'].catalyst,'Neural');
  assert.equal(saved.equipped['Ring 1'].catalystQuality,20);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  assert.match(diffBuildsForCoach(after,saved,savedName).text,/catalyst type: Neural → Adaptive/);
});

test('RC20-01 and RC20-02 scheduled searches and explicit opt-outs beat a checked box on both routes',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const denied=[
    'Search the web at 5 PM for Spark.','Search the web at 05:15 for Spark.',
    'Search the web at 5 p.m. for Spark.','Search after noon on the web for Spark.',
    'Search the web on the 15th of January for Spark.','Search the web by the 2nd of Feb for Spark.',
    'Search the web in January 2027 for Spark.','Search the web during Q2 2028 for Spark.',
    'Search the web next summer for Spark.','Search the web this afternoon for Spark.',
    'Web search is not authorized. Explain my build.','I decline web search. Explain my build.',
    "Online browsing isn't authorised. Explain my build.",'External lookup should be off-limits. Explain my build.',
    'I opt out of using live search. Explain my build.','Without any external lookups, explain this build.',
    'Do not search the web. Explain my build.',
  ];
  for (const route of ['/api/build/ask','/api/build/chat']) {
    for (const question of denied) for (const webSearch of [false,true]) {
      assert.equal((await hub.post(route,{build,question,webSearch})).status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,route+': '+question);
    }
    for (const question of ['Search the web for the official notes provided by GGG.','Verify this online.',
      'Search the web for PoE2 0.2.0 patch notes.','Search the web for Spark.']) {
      assert.equal((await hub.post(route,{build,question,webSearch:false})).status,200);
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],question);
    }
  }
});

test('RC20-03 naming one set cannot exempt the other set of a shared gem',async t=>{
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,
    skills:[{...rc13Curse(78,137),weaponSets:[1,2]}],stats:{...build.stats,int:150}};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Set '+weaponSet,weaponSet}));
  const simulationResults=simRequests.map(request=>({...request,ok:true,characterName:own.characterName,
    weaponSetApplied:true,measuredWeaponSet:request.weaponSet,weaponSetCount:2,
    stats:{...own.stats,int:request.weaponSet===1?150:95}}));
  const gemChange={kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18,socketGroupIndex:1};
  const answer='Raise Elemental Weakness to level 18 on Weapon Set 1.';
  const changes=[{...gemChange,restrictToWeaponSets:[1]}];
  for (const text of [answer,'Upgrade Elemental Weakness to level 18. Keep Elemental Weakness on both weapon sets.']) {
    const {result}=await askWithSims(t,{own,simRequests,simulationResults,answer:text,changes});
    assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall' && w.available===95 && w.required===137),text);
    assert.equal(result.recommendationBlocked,true);
  }
  for (const changes of [[],[gemChange]]) {
    const {result}=await askWithSims(t,{own,simRequests,simulationResults,answer,changes});
    assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===95&&w.required===137&&
      /Weapon Set 2/.test(w.message)));
    assert.equal(result.recommendationBlocked,true);
  }
  for (const text of ['Restrict Elemental Weakness to Weapon Set 1. '+answer,
    'Disable Elemental Weakness on Weapon Set 2. '+answer]) {
    // The same explicit assignment applies to the accompanying structured level change.
    for (const plan of [[],changes,[gemChange]]) {
      const {result}=await askWithSims(t,{own,simRequests,simulationResults,answer:text,changes:plan});
      assert.deepEqual(result.verificationWarnings,[],text);
    }
  }
});

test('RC20-04 punctuation, passive voice and a parenthesis do not hide gem levels',async t=>{
  const own={...build,level:65,skills:[rc13Curse(78,137)],stats:{...build.stats,int:120}};
  const turns=['**Elemental Weakness:** level 18 is affordable.',
    'Elemental Weakness — Lv18 is safe.','Elemental Weakness can be upgraded to level 18.',
    'Elemental Weakness could be raised up to 18.','Your build can support Elemental Weakness (level 18).',
    'Your build can support Elemental Weakness (18/20q).','Your build can support '+String.fromCharCode(96)+'Elemental Weakness'+String.fromCharCode(96)+' (level 18).'];
  let answer='';
  const hub=await makeHub(t,{response:()=>({answer,recommendationSummary:answer})});
  for (answer of turns) for (const route of ['/api/build/ask','/api/build/chat']) {
    const result=await (await hub.post(route,{build:own,question:'Can I upgrade my curse?'})).json();
    assert.ok(result.verificationWarnings.some(w=>w.code==='gem_level_shortfall'&&w.available===65&&w.required===78),answer);
    assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137),answer);
    assert.equal(result.recommendationBlocked,true);
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for (const answer of ['Elemental Weakness: level 18 requires 137 Int.',
    'Elemental Weakness is currently level 9.','Avoid Elemental Weakness (level 18).']) {
    assert.deepEqual(verifyCoachRecommendations({build:own,answer}).warnings,[],answer);
  }
});

test('RC20-05 labelled equipment arrows displace the actual equipped slot',async t=>{
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Doom Crown',mods:['+30 to Intelligence']}}};
  let answer='';
  const hub=await makeHub(t,{response:()=>({answer,recommendationSummary:'This is a straight upgrade.'})});
  for (const line of ['- **Helmet:** Doom Crown → Goldrim','* __Helmet__: Doom Crown -> Goldrim',
    '• Helmet: Doom Crown → Goldrim','1. Helmet: Doom Crown → Goldrim']) {
    answer=line+'\nRaise Elemental Weakness to level 18. This is a straight upgrade.';
    for (const route of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(route,{build:own,question:'What should I upgrade?'})).json();
      for (const code of ['gear_unverified','gem_attribute_shortfall','gem_plan_unverified']) assert.ok(codesOf(result).includes(code),line+': '+code);
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137));
      assert.equal(result.recommendationBlocked,true);
    }
  }
});

test('RC20-06 a ring calculation proves neither a wrapped passive choice nor a reverse priority phrase',async t=>{
  const receipt=positiveRingProof();
  const control=await askWithSims(t,{...ringPlan,simulationResults:[receipt]});
  assert.deepEqual(control.result.verificationWarnings,[]);
  for (const text of ['Your next passive should be\nMental Perseverance.',
    'Your first notable would be Mental Perseverance.','Mental Perseverance is your next passive point.']) {
    const answer='Equip Better Band in Ring 1. '+text+' This is a straight upgrade.';
    const {result}=await askWithSims(t,{...ringPlan,answer,simulationResults:[receipt]});
    assert.ok(codesOf(result).includes('passives_unverified'),text);
    assert.equal(result.recommendationBlocked,true);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/);
  }
});

test('RC20-07 a saved preference cannot name an all-sets-disabled primary skill',async t=>{
  const xml='<PathOfBuilding2><Build level="82" className="Warrior" mainSocketGroup="1"/><Skills>'+
    '<Skill enabled="true"><Gem nameSpec="Mace Strike" skillId="MaceStrikePlayer" level="9" enabled="true"/></Skill>'+
    '<Skill enabled="true"><Gem nameSpec="Spark" skillId="SparkPlayer" level="9" enabled="true" set1="false" set2="false"/></Skill>'+
    '</Skills></PathOfBuilding2>';
  const own={...parsePobXml(xml,{overrideCharacterName:'Hero'}),importSource:'pob2',selectedMainSkills:['Spark'],selectedSkillGroups:[2]};
  const playstyle={primarySkills:['Spark'],selectedSkillGroups:[2]};
  const hub=await makeHub(t);
  await hub.ask({build:own,playstyle,selectedMainSkills:['Spark'],question:'Which of my skills should do damage?'});
  assert.match(promptOf(hub.calls.at(-1)),/Main Skill: Mace Strike/);
  assert.doesNotMatch(promptOf(hub.calls.at(-1)),/Player-Selected Main Damage Skill\(s\): Spark/);
  let sent;
  const page=await openHero(t,{subTab:'coach',settings,builds:[own],answers:{
    'POST /api/build/chat':body=>{sent=body;return reply('Review Mace Strike.');},
  }});
  await ask(page,'Which of my skills should do damage?');
  assert.ok(sent);
  assert.deepEqual(sent.selectedMainSkills,[]);
  assert.deepEqual(sent.playstyle.primarySkills,[]);
  assert.equal(sent.build.selectedMainSkills,undefined);
});

test('RC20-08 equivalent alternate weapon slots use one saved-build key',async t=>{
  const {diffBuildsForCoach,normalizeCoachSavedSlot}=require('../hub/coach-saved-diff');
  const xml=(name,slot)=>gearXml(name,212).replace('name="Weapon 1"','name="'+slot+'"');
  for (const hand of [1,2]) {
    const canonical='Weapon '+hand+' Swap', alias='Weapon Swap '+hand;
    const saved=parsePobXml(xml(savedName,alias),{overrideCharacterName:savedName});
    const active=parsePobXml(xml('Hero',canonical),{overrideCharacterName:'Hero'});
    const page=await openHero(t,{subTab:'coach',builds:[{...active,importSource:'pob2'},{...saved,importSource:'pob2'}]});
    assert.equal(normalizeCoachSavedSlot(alias),canonical);
    const snapshot=page.app.pobBridge.readCoachSavedBuild(savedName);
    const diff=diffBuildsForCoach(active,snapshot,savedName);
    assert.ok(diff.gear.unchanged.some(row=>row.startsWith(canonical+': ')));
    assert.deepEqual(diff.gear.changed,[]);
  }
});

test('RC20-09 the outbound prompt labels each Imbibed Power condition next to its own verdict',async t=>{
  const {pack}=require('../hub/coach-packs/poe2-1.0');
  const wording=pack.patchDiffs.entries.find(row=>row.name==='Imbibed Power').afterLines;
  assert.equal(wording.length,2);
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,flasks:[{slot:'Flask 2',name:"Lavianga's Spirits",type:'mana',active:true}],
    allocatedPassives:[{id:50912,name:'Imbibed Power',allocated:true,stats:wording}]};
  const hub=await makeHub(t);
  await hub.ask({build:own,question:"Does Imbibed Power work with Lavianga's Spirits and my flask use?"});
  const prompt=promptOf(hub.calls.at(-1));
  const lineFor=status=>prompt.split('\n').find(line=>line.startsWith('Imbibed Power — '+status+': '));
  assert.ok(lineFor('disputed_check_needed')?.endsWith(' (Condition: '+wording[0]+')'),prompt);
  assert.ok(lineFor('no_source_found')?.endsWith(' (Condition: '+wording[1]+')'),prompt);
});

test('RC20 polish R15-01 square brackets are identity, not decoration',async t=>{
  const {findMentionedSavedBuilds,normalizeCoachSavedIdentity}=require('../hub/coach-saved-diff');
  assert.notEqual(normalizeCoachSavedIdentity('Storm'),normalizeCoachSavedIdentity('[Storm]'));
  assert.deepEqual(findMentionedSavedBuilds('Compare Storm and [Storm].',['Storm','[Storm]']),['Storm','[Storm]']);
  assert.deepEqual(findMentionedSavedBuilds('Check [Storm].',['Storm']),[]);
  assert.deepEqual(findMentionedSavedBuilds('Check Storm.',['[Storm]']),[]);
  const own={...build,characterName:'Storm',importedAt:'2026-12-20T21:00:00Z',passiveNodes:[3084],
    stats:{...build.stats,int:132},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,'Ring 1':{name:'New Band',mods:['+2 to Intelligence']}}};
  const old={...own,characterName:'[Storm]',equipped:{...own.equipped,'Ring 1':{name:'Old Band',mods:['+40 to Intelligence']}}};
  const reduction={id:3084,name:'Reduced Attribute Requirements',allocated:true,stats:['4% reduced Attribute Requirements']};
  const lab={characterName:'[Storm]',importedAt:own.importedAt,stats:{...own.stats,int:180},allocatedPassives:[reduction]};
  const answer='Raise Elemental Weakness to level 18.';
  const hub=await makeHub(t,{response:{answer,recommendationSummary:answer},catalog:['Storm','[Storm]'],savedSnapshot:()=>old});
  const result=await hub.ask({build:own,pobLab:lab,question:'Compare Storm with [Storm] and tell me if I can level my curse.'});
  assert.deepEqual(hub.lookedUp,['[Storm]']);
  assert.match(promptOf(hub.calls.at(-1)),/Ring 1: Old Band → New Band/);
  assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===132&&w.required===137));
  const {coachVerificationBuild}=require('../hub/coach-context');
  assert.deepEqual(coachVerificationBuild(own,lab).allocatedPassives,[]);
  assert.equal(coachVerificationBuild(own,{...lab,characterName:'Storm'}).allocatedPassives[0].name,reduction.name);
});

test('RC20 polish R15-02 a level directly before a gem binds only to that gem',async t=>{
  const sunder={index:2,activeSkill:{name:'Sunder',level:9,requirementsByLevel:[
    {level:18,reqLevel:78,reqStr:137,reqDex:0,reqInt:0},
  ]}};
  let answer='Pair Sunder with level 18 Elemental Weakness.';
  const hub=await makeHub(t,{response:()=>({answer,recommendationSummary:answer})});
  for (const str of [175,125]) {
    const own={...build,stats:{...build.stats,str,int:75},skills:[sunder,rc13Curse(78,137)]};
    for (answer of ['Pair Sunder with level 18 Elemental Weakness.',
      'Use Sunder with a level 18 Elemental Weakness.','Replace Sunder with level 18 Elemental Weakness.']) {
      for (const route of ['/api/build/ask','/api/build/chat']) {
        const result=await (await hub.post(route,{build:own,question:'Which gem should I level?'})).json();
        assert.ok(result.recommendationBlocked,answer);
        assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.attribute,w.available]),
          [['gem_attribute_shortfall','int',75]],answer);
      }
    }
  }
});

test('RC20 polish R15-03 a bare affirmative gem level is checked, not a stat or a fact',async t=>{
  const own={...build,skills:[rc13Curse(78,137)]};
  let answer='';
  const hub=await makeHub(t,{response:()=>({answer,recommendationSummary:answer})});
  for (answer of ['Use Elemental Weakness 18. You have enough Intelligence.',
    'Elemental Weakness 18 is affordable.','Run Elemental Weakness 18 on Weapon Set 1.']) {
    for (const route of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(route,{build:own,question:'Is the curse upgrade affordable?'})).json();
      assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===75&&w.required===137),answer);
      assert.equal(result.recommendationBlocked,true);
    }
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for (const text of ['Use Elemental Weakness 18 seconds after your curse expires.',
    'Use Elemental Weakness 18 mana below your usual cap.','Avoid Elemental Weakness 18.',
    'Elemental Weakness is currently 9.','Elemental Weakness 18 requires 137 Intelligence.']) {
    assert.deepEqual(verifyCoachRecommendations({build:own,answer:text}).warnings,[],text);
  }
});

test('RC20 polish R15-05 empty Set III slots do not remove an allocated third-set unlock',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,passiveNodes:[50042],
    skills:[{...rc13Curse(78,137),weaponSets:[1,2,3]}],stats:{...build.stats,int:150}};
  const set=(n,int)=>({ok:true,tool:'get_character_stats',data:{characterName:own.characterName,
    weaponSetApplied:true,weaponSetCount:n===3?3:2,measuredWeaponSet:n,stats:{...own.stats,int}}});
  const answer='Raise Elemental Weakness to level 18.';
  for (const character of [own,{...own,passiveNodes:[],allocatedPassives:[{id:50042,name:'Manifold Master',allocated:true}]}]) {
    const lookups=[set(1,150),set(2,150)];
    const run=list=>verifyCoachRecommendations({build:character,lookups:list,answer});
    assert.ok(run(lookups).warnings.some(w=>w.code==='gem_attributes_unknown'&&/Weapon Set 3/.test(w.message)));
    assert.ok(run([...lookups,set(3,125)]).warnings.some(w=>w.code==='gem_attribute_shortfall'&&
      w.available===125&&w.required===137&&/Weapon Set 3/.test(w.message)));
    assert.deepEqual(run([...lookups,set(3,150)]).warnings,[]);
  }
});

test('RC20 polish R15-06 decimal version and approval clauses never grant a current-turn search',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const route of ['/api/build/ask','/api/build/chat']) {
    for (const question of ['When patch 1.1 releases, search the web for Spark.',
      'Once version 0.2.0 launches, check online for Arc.','Following my approval, search the web for Spark.',
      'Upon user consent, search the web for Spark.','Search the web for Spark after my confirmation.']) {
      for (const webSearch of [false,true]) {
        assert.equal((await hub.post(route,{build,question,webSearch})).status,200);
        assert.equal(hub.calls.at(-1).tools,undefined,route+': '+question);
      }
    }
    await hub.post(route,{build,question:'Search the web for the official PoE2 0.2.0 patch notes provided by GGG.'});
    assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
  }
});

test('RC20 polish R15-07 disabled defaults and triggered gems stay out of skill labels',async t=>{
  const xml='<PathOfBuilding2><Build level="82" className="Witch" mainSocketGroup="1"/><Skills>'+
    '<Skill enabled="true"><Gem nameSpec="Spark" skillId="SparkPlayer" level="9" enabled="true" set1="false" set2="false"/></Skill>'+
    '<Skill enabled="true"><Gem nameSpec="Arc" skillId="ArcPlayer" level="9" enabled="true"/></Skill>'+
    '</Skills></PathOfBuilding2>';
  const parsed=parsePobXml(xml,{overrideCharacterName:'Hero'});
  assert.equal(parsed.mainSkillName,'Arc');
  assert.equal(parsed.mainSocketGroup,2);
  const legacy={...parsed,mainSkillName:'Spark',mainSocketGroup:1,importSource:'pob2'};
  const page=await openHero(t,{subTab:'coach',builds:[legacy]});
  assert.equal(page.app.pobBridge.listSavedBuilds().find(row=>row.characterName==='Hero').mainSkillName,'Arc');
  const hub=await makeHub(t);
  await hub.ask({build:legacy,question:'Describe my main skill.'});
  assert.match(promptOf(hub.calls.at(-1)),/Main Skill: Arc/);
  assert.doesNotMatch(promptOf(hub.calls.at(-1)),/Main Skill: Spark/);
  for (const flags of ['enabled="false"','set1="false" set2="false"']) {
    const group=parsePobXml(rc16TriggerXml(flags),{overrideCharacterName:build.characterName});
    assert.equal(group.skills[0].displayLabel,'Cast on Critical → Comet');
    assert.equal(group.mainSkillName,'Cast on Critical → Comet');
    await hub.ask({build:group,question:'Describe my trigger setup.'});
    assert.match(promptOf(hub.calls.at(-1)),/Main Skill: Cast on Critical → Comet/);
    assert.doesNotMatch(promptOf(hub.calls.at(-1)),/Cast on Critical → Comet, Arc/);
  }
});

test('RC20 Opus a support swap on an equipment-named skill is not an item swap',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const skills=['Lightning Spear','Explosive Spear','Spear of Solaris','Shield Charge','Shield Throw',
    'Shield Wall','Resonating Shield','Charged Staff','Fixture Storm Spear'];
  const own={...build,skills:[...build.skills,{socketGroupIndex:2,enabled:true,
    activeSkill:{name:'Fixture Storm Spear'},gems:[{name:'Rapid Attacks I',isSupport:true}]}]};
  for (const name of skills) {
    const answer='Swap Rapid Attacks I for Shock on '+name+'.';
    const result=verifyCoachRecommendations({build:own,answer});
    assert.deepEqual(result.warnings,[],answer);
    assert.equal(result.blockRecommendations,false,answer);
  }
  for (const answer of [
    'Swap to a stronger shield for Shield Charge.',
    'Buy a better wand with Spell Damage.',
    'Swap Rapid Attacks I for Shock on Lightning Spear, then equip a new spear.',
  ]) {
    const result=verifyCoachRecommendations({build:own,answer});
    assert.ok(result.warnings.some(row=>['gear_unverified','unstructured_advice'].includes(row.code)),answer);
    assert.equal(result.blockRecommendations,true,answer);
  }
});

test('RC20 Opus stat priorities do not displace equipped gear or subtract its attributes',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const own={...build,stats:{...build.stats,int:100},equipped:{...build.equipped,
    'Weapon 1':{name:'Fixture Spear',mods:['+30 to Intelligence']},
    'Weapon 2':{name:'Fixture Aegis',mods:['+30 to Intelligence']}}};
  for (const advice of [
    'Your weapon wants Spell Damage.',
    'Prioritize Life over Energy Shield.',
    'Look for Spell Damage on your weapon.',
    'Look for Weapon Elemental Damage on your spear.',
  ]) {
    const answer=advice+' Raise Elemental Weakness to level 18.';
    const result=verifyCoachRecommendations({build:own,answer});
    assert.equal(result.checkedCount,1,answer);
    assert.deepEqual(result.warnings,[],answer);
    assert.equal(result.blockRecommendations,false,answer);
  }
});


test('RC21-01 refusals and milestones beat both checkbox states, without conflating game and provider costs',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const no=[
    'Do not go online for this. Explain my build.','I refuse to allow web searches. Explain my build.',
    'Web access denied.','No external sources.','Web search: denied','Web lookup not permitted.',
    'Leave the web out of this.','Online lookups are not authorised.','Please decline external sources.',
    'I refuse to allow you to search online.','You are not authorised to go online.',
    'Search the web for Spark when I hit level 90.','Search the web for upgrades once I reach endgame.',
    'Search the web for Spark after I finish the campaign.','Search the web once 1.1 is out.',
    'Search the web on the 15th for prices.','Search the web for prices if I spend 5 div and there is no API charge.',
    'Search the web for Spark only if I spend 5 div.','Search the web for prices in '+(new Date().getUTCFullYear()+1)+'.',
  ];
  const yes=['Search the web for ring prices in 2026.','Search the web for prices if I spend 5 div.',
    'Search the web for prices if I pay up to 8 chaos orbs.','Verify this online.',
    'Search the web for the official notes provided by GGG.'];
  for (const route of ['/api/build/ask','/api/build/chat']) for (const webSearch of [false,true]) {
    for (const question of no) {
      assert.equal((await hub.post(route,{build,question,webSearch})).status,200,question);
      assert.equal(hub.calls.at(-1).tools,undefined,route+': '+question);
    }
    for (const question of yes) {
      assert.equal((await hub.post(route,{build,question,webSearch})).status,200,question);
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],route+': '+question);
    }
  }
});

test('RC21-02/03 coordinated targets check each gem and only the negative clause is skipped',async t=>{
  const gem=(name,index,reqInt)=>({socketGroupIndex:index,activeSkill:{name,enabled:true,level:9,
    requirementsByLevel:[{level:18,reqLevel:50,reqStr:0,reqDex:0,reqInt}]}});
  const own={...build,level:65,stats:{...build.stats,int:120},skills:[rc13Curse(78,137),gem('Spark',2,80),gem('Arc',3,90)]};
  const cases=[
    'Raise Elemental Weakness and Spark to level 18.',
    'Level Elemental Weakness, Spark, and Arc up to 18.',
    'You can safely level Elemental Weakness up to 18.',
    'You can afford level 18 on Elemental Weakness.',
    'You can afford 18 for Elemental Weakness.',
    'Raise Elemental Weakness to level 18 but do not level Spark.',
    "Spark should not be level 18, whereas Elemental Weakness can safely go to level 18.",
  ];
  let answer='';
  const hub=await makeHub(t,{response:()=>({answer,tldr:answer,recommendationSummary:answer})});
  for (answer of cases) for (const route of ['/api/build/ask','/api/build/chat']) {
    const result=await (await hub.post(route,{build:own,question:'Which gems may I raise?'})).json();
    assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]).sort(),
      [['gem_attribute_shortfall',120,137],['gem_level_shortfall',65,78]],answer);
    assert.equal(result.recommendationBlocked,true,answer);
    assert.notEqual(result.recommendationSummary||result.tldr,answer);
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for (const [answer,count] of [[cases[0],2],[cases[1],3],[cases.at(-2),1],[cases.at(-1),1]]) {
    assert.equal(verifyCoachRecommendations({build:own,answer}).checkedCount,count,answer);
  }
});

test('RC21-04 a wrong socket group cannot narrow a shared gem to one weapon set',async t=>{
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,
    skills:[{...rc13Curse(78,137),weaponSets:[1,2]},
      {socketGroupIndex:2,weaponSets:[1],activeSkill:{name:'Spark',enabled:true,level:9}}],
    stats:{...build.stats,int:150}};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Set '+weaponSet,weaponSet}));
  const simulationResults=simRequests.map(request=>({...request,ok:true,characterName:own.characterName,
    weaponSetApplied:true,measuredWeaponSet:request.weaponSet,weaponSetCount:2,
    stats:{...own.stats,int:request.weaponSet===1?150:95}}));
  for (const socketGroupIndex of [1,2,undefined]) {
    const {result}=await askWithSims(t,{own,simRequests,simulationResults,answer:'Raise Elemental Weakness to level 18.',
      changes:[{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18,socketGroupIndex}]});
    assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===95&&
      w.required===137&&/Weapon Set 2/.test(w.message)),String(socketGroupIndex));
    assert.equal(result.recommendationBlocked,true);
  }
});

test('RC21-05 priority equipment and passive choices must have their own evidence',async t=>{
  const receipt=positiveRingProof();
  const {result}=await askWithSims(t,{...ringPlan,simulationResults:[receipt],
    answer:'Equip Better Band in Ring 1. Your next amulet should be Astramentis. Spend your next point on Mental Perseverance. This is a straight upgrade.'});
  assert.ok(result.verificationWarnings.some(w=>w.code==='gear_unverified'&&/amulet/i.test(w.message)));
  assert.ok(codesOf(result).includes('passives_unverified'));
  assert.equal(result.recommendationBlocked,true);
  assert.doesNotMatch(result.answer,/This is a straight upgrade/);
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Doom Crown',mods:['+30 to Intelligence']}}};
  const hub=await makeHub(t,{response:{answer:'Your next helmet should be Goldrim. Raise Elemental Weakness to level 18.'}});
  for (const route of ['/api/build/ask','/api/build/chat']) {
    const result=await (await hub.post(route,{build:own,question:'Which gear and gems should I change?'})).json();
    assert.ok(result.verificationWarnings.some(w=>w.code==='gear_unverified'&&/helmet/i.test(w.message)));
    assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137));
    assert.equal(result.recommendationBlocked,true);
  }
});

test('RC21-06 a disabled trigger gem is not restored as the selected skill in a saved comparison',async t=>{
  const xml=(index,flags)=>rc16TriggerXml(flags).replace('<Skill enabled="true">','<Skill enabled="true" mainActiveSkill="'+index+'">');
  const current=parsePobXml(xml(2,'set1="false" set2="false"'),{overrideCharacterName:'Hero'});
  const archived=parsePobXml(xml(3,'set1="false" set2="false"'),{overrideCharacterName:savedName});
  assert.equal(archived.skills[0].mainActiveSkillName,'Comet');
  assert.equal(archived.mainActiveSkillName,'Comet');
  assert.equal(parsePobXml(xml(3,'enabled="false"')).mainActiveSkillName,'Comet');
  const legacy={...archived,mainActiveSkillName:'Arc',
    skills:[{...archived.skills[0],mainActiveSkillName:'Arc'}],importSource:'pob2'};
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),legacy]});
  const snapshot=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.equal(snapshot.mainActiveSkillName,'Comet');
  assert.equal(snapshot.skills.skills[0].mainActiveSkillName,'Comet');
  assert.deepEqual(snapshot.skills.skills[0].gems.find(gem=>gem.name==='Arc').weaponSets,[]);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  for (const old of [snapshot,legacy]) assert.equal(diffBuildsForCoach(current,old,savedName).skills.mainSkillChange,null);
});

test('RC21-07 both alternate hand slot spellings contribute caps only to Set II',()=>{
  const readBuild=(slot,set)=>parsePobXml(
    '<PathOfBuilding2><Build level="82" mainSocketGroup="1"><PlayerStat stat="FireResist" value="75"/></Build>'+
    '<Skills><Skill enabled="true"><Gem nameSpec="Spark" skillId="SparkPlayer" level="9" enabled="true"/></Skill></Skills>'+
    '<Items activeItemSet="1"><Item id="1">Rarity: RARE\nFixture Aegis\nCrest Shield\n--------\nItem Level: 70\n+2% to Maximum Fire Resistance</Item>'+
    '<ItemSet id="1" weaponSet="'+set+'"><Slot name="'+slot+'" itemId="1"/></ItemSet></Items></PathOfBuilding2>');
  for (const slot of ['Weapon Swap 2','Weapon 2 Swap','Weapon Swap 1','Weapon 1 Swap']) {
    assert.equal(readBuild(slot,1).stats.fireResMax??75,75,slot);
    assert.equal(readBuild(slot,2).stats.fireResMax,77,slot);
  }
});

test('RC21 Opus P3-3 the failed follow-up keeps useful error context without copying the payload',async t=>{
  let calls=0;
  const page=await openHero(t,{subTab:'coach',settings,answers:{
    'POST /api/build/chat':()=>++calls===1?{...reply('Keep the first answer.'),simRequests:[{kind:'whatif',addSupportName:'Arc',label:'Arc'}]}:
      {httpStatus:500,body:{error:'Provider overloaded while processing '+privateFixture+' token=fixture-secret'}},
    'pob:engine-simulate-whatif':{ok:true,dpsDeltaPct:12,ehpDeltaPct:0},
  }});
  await ask(page,'Can my character use Arc?');
  assert.equal(calls,2);
  const thread=page.text('build-coach-thread');
  assert.match(thread,/Written before the calculations.*overloaded.*Keep the first answer\./);
  assert.doesNotMatch(thread,/DO_NOT_SEND_TEST_TEXT|fixture-secret/);
  assert.match(page.el('.coach-sim-receipt').textContent,/DPS \+12%/);
});

test('RC21 Opus P3-4 owned gear usage and map levels are not replacements or gem upgrades',async t=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for (const answer of ['Use your flask when low on life.','Use your charms.','Swap to your bow for clearing.',
    'Run maps at level 80 for more XP.','Run maps at level 18 for more XP.']) {
    const result=verifyCoachRecommendations({build,answer});
    assert.deepEqual(result.warnings,[],answer);
    assert.equal(result.blockRecommendations,false,answer);
  }
  const hub=await makeHub(t,{response:{answer:'Use a focus.'}});
  const answer=await hub.ask({question:'What equipment should I switch to?'});
  assert.ok(answer.verificationWarnings.some(w=>['gear_unverified','unstructured_advice'].includes(w.code)));
  assert.equal(answer.recommendationBlocked,true);
});

test('RC22-01/02 deferred, reported and explicitly refused lookup never sends a search tool',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const deferred=[
    "Search the web for Spark when I'm level 90.","Search the web for Spark once I've finished the campaign.",
    'Search the web for Spark when I am level 90.','Search the web for Spark once I have completed the campaign.',
    "Search the web when we're in endgame.","Search online once you've cleared the campaign.",
    "Search online when I'll be level 90.",
    "Search online after I'll reach level 80.","Search the web for Spark at the end of the week.",
    'After the next patch, search the web for Spark.','Search the web by the end of this session.',
    'Last time I asked you to search the web for Spark.','Previously, I asked you to search the web for Spark.',
    'Earlier I asked you to search the web for Spark.','Before I asked you to search the web for Spark.',
    'Yesterday I asked you to search the web for Spark.','I told you earlier to look up Spark online.',
    "I don't want you to go online. Explain my build.",
    'We do not want the assistant going online. Explain this build.',
    'You are not allowed to go online. Explain my build.','Do not go online for this.',
  ];
  const allowed=['Search the web for ring prices in 2026.','Search the web for prices if I spend 5 div.',
    'Search the web for Spark.','Verify this online.','Search the web for the official notes provided by GGG.',
    'My build finally goes online after these changes. Search the web for bossing builds.',
    'Last time I asked you to search the web for Spark. Please check online for the latest patch notes.'];
  for (const route of ['/api/build/ask','/api/build/chat']) for (const webSearch of [false,true]) {
    for (const question of deferred) {
      assert.equal((await hub.post(route,{build,question,webSearch})).status,200,question);
      assert.equal(hub.calls.at(-1).tools,undefined,route+': '+question);
    }
    for (const question of allowed) {
      assert.equal((await hub.post(route,{build,question,webSearch})).status,200,question);
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],route+': '+question);
    }
  }
});

test('RC23 cannot go online defeats checked grounding on both Hub endpoints',async t=>{
  const {coachWebConsent}=require('../hub/ai');
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const samples=[
    ["You can't go online. Explain my build.",false],
    ['You cannot go online. Explain my build.',false],
    ['You can not go online. Explain my build.',false],
    ["Search the web? You can't.",false],
    ['Explain my build.',true],
    ['Search the web for Spark.',true],
  ];
  for (const route of ['/api/build/chat','/api/build/ask']) for (const [question,allowed] of samples) {
    assert.equal(coachWebConsent(question,true),allowed,question);
    assert.equal((await hub.post(route,{build,question,webSearch:true})).status,200,question);
    assert.deepEqual(hub.calls.at(-1).tools,allowed?[{google_search:{}}]:undefined,route+': '+question);
  }
});

test('RC22-03/04 negative siblings do not veto prior advice and gem-first subjects share one level target',async t=>{
  const gem=(name,index)=>({socketGroupIndex:index,activeSkill:{name,enabled:true,level:9,
    requirementsByLevel:[{level:18,reqLevel:50,reqStr:0,reqDex:0,reqInt:80}]}});
  const own={...build,level:65,stats:{...build.stats,int:120},skills:[rc13Curse(78,137),gem('Spark',2),gem('Arc',3)]};
  const cases=[
    ['Raise Elemental Weakness to level 18 and do not level Spark.',1],
    ["Raise Elemental Weakness to level 18 and don't level Spark.",1],
    ['Raise Elemental Weakness to level 18, and never level Spark.',1],
    ['Raise Elemental Weakness to level 18 and skip upgrading Spark.',1],
    ['Elemental Weakness and Spark should both be level 18.',2],
    ['Elemental Weakness and Spark need to both reach 18.',2],
    ['Elemental Weakness, Spark, and Arc must all get to level 18.',3],
  ];
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  let answer='';
  const hub=await makeHub(t,{response:()=>({answer,tldr:answer,recommendationSummary:answer})});
  for (const [wording,count] of cases) {
    answer=wording;
    assert.equal(verifyCoachRecommendations({build:own,answer}).checkedCount,count,answer);
    for (const route of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(route,{build:own,question:'Which gems can I raise?'})).json();
      assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]).sort(),
        [['gem_attribute_shortfall',120,137],['gem_level_shortfall',65,78]],answer);
      assert.equal(result.recommendationBlocked,true,answer);
      assert.notEqual(result.recommendationSummary||result.tldr,answer);
    }
  }
  assert.deepEqual(verifyCoachRecommendations({build:own,answer:"Don't raise Elemental Weakness and level Spark."}).warnings,[]);
});

test('RC22-05 introductory gear or passive advice cannot borrow a favorable Ring 1 calculation',async t=>{
  for (const [line,warning] of [
    ['For your amulet, I recommend Astramentis.','gear_unverified'],
    ['My recommendation for your amulet is Astramentis.','gear_unverified'],
    ['For your amulet I would use Astramentis.','gear_unverified'],
    ['My suggestion for the amulet: Astramentis.','gear_unverified'],
    ['For your next passive, take Mental Perseverance.','passives_unverified'],
    ['For your first notable, I suggest Mental Perseverance.','passives_unverified'],
    ['Go with Astramentis as your new amulet.','gear_unverified'],
    ['Opt for Astramentis as your next amulet.','gear_unverified'],
    ['Go with Mental Perseverance for your next passive.','passives_unverified'],
    ['Take Mental Perseverance as your next passive.','passives_unverified'],
    ['Choose Mental Perseverance as your next notable.','passives_unverified'],
  ]) {
    const {result}=await askWithSims(t,{...ringPlan,simulationResults:[positiveRingProof()],
      answer:'Equip Better Band in Ring 1. '+line+' This is a straight upgrade.'});
    assert.ok(result.verificationWarnings.some(w=>w.code===warning &&
      (warning!=='gear_unverified' || /Amulet/.test(w.message))),line);
    assert.equal(result.recommendationBlocked,true,line);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/,line);
  }
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Amulet:{name:'Fixture Pendant',mods:['+30 to Intelligence']}}};
  const result=verifyCoachRecommendations({build:own,
    answer:'For your amulet, I recommend Astramentis. Raise Elemental Weakness to level 18.'});
  assert.ok(result.warnings.some(w=>w.code==='gear_unverified'&&/Amulet/.test(w.message)));
  assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137));
});

test('RC22-06 the same effective trigger skill agrees across live and saved comparisons',async t=>{
  const parse=(set,name)=>parsePobXml(rc16TriggerXml('set1="false" set2="true"')
    .replace('<Skill enabled="true">','<Skill enabled="true" mainActiveSkill="3">')
    .replace('</PathOfBuilding2>','<Items weaponSet="'+set+'"/></PathOfBuilding2>'),{overrideCharacterName:name});
  const current=parse(1,'Hero');
  const saved1=parse(1,savedName), saved2=parse(2,savedName);
  assert.equal(current.mainActiveSkillName,'Comet');
  assert.equal(saved2.mainActiveSkillName,'Arc');
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const legacyGroup={...saved1,skills:[{...saved1.skills[0],mainActiveSkillName:'Arc'}]};
  assert.equal(diffBuildsForCoach(current,legacyGroup,savedName).skills.mainSkillChange,null);
  for (const [old,expected,change] of [[legacyGroup,'Comet',null],[saved2,'Arc','Arc → Comet']]) {
    const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{build:old})]});
    const snapshot=page.app.pobBridge.readCoachSavedBuild(savedName);
    assert.equal(snapshot.mainActiveSkillName,expected);
    assert.equal(diffBuildsForCoach(current,snapshot,savedName).skills.mainSkillChange,change);
    const hub=await makeHub(t,{savedSnapshot:name=>name===savedName?snapshot:null});
    await hub.ask({build:current,question:'Compare my current build with Fixture Lightning Spear.'});
    const prompt=promptOf(hub.calls.at(-1));
    assert.match(prompt,/Main Skill: Cast on Critical → Comet/);
    if (change) assert.match(prompt,/Main skill: Arc → Comet/);
    else assert.doesNotMatch(prompt,/Main skill: Comet → Arc/);
  }
});

test('RC22 parity: clear removals and labelled gear displace only the real worn slot',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Doom Crown',mods:['+30 to Intelligence']}}};
  const upgrade='Raise Elemental Weakness to level 18.';
  for (const line of ['Remove your helmet.','Unequip your helmet.','Take off your helmet.','Strip your helmet.',
    'Pull off your helmet.','Ditch your helmet.','Drop your helmet.',
    '### Recommended gear\n\n**Helmet:** Goldrim\n','### Recommended gear\n\n- **Helmet:** Goldrim\n',
    'Suggested equipment:\nHelmet: Goldrim\n']) {
    const answer=line+'\n'+upgrade;
    const result=verifyCoachRecommendations({build:own,answer});
    assert.ok(result.warnings.some(w=>w.code==='gear_unverified'&&/Helmet/.test(w.message)),line);
    assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137),line);
    assert.equal(result.blockRecommendations,true,line);
  }
  for (const line of ['### Current gear\n- **Helmet:** Doom Crown\n','Inventory:\nHelmet: Doom Crown\n',
    '### Recommended gear\n\nHelmet: Unchanged\n']) {
    const result=verifyCoachRecommendations({build:own,answer:line+'\n'+upgrade});
    assert.deepEqual(result.warnings,[],line);
  }
});

test('RC22 parity: negated and descriptive clauses cannot narrow a shared gem',async t=>{
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,
    skills:[{...rc13Curse(78,137),weaponSets:[1,2]}],stats:{...build.stats,int:150}};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Set '+weaponSet,weaponSet}));
  const simulationResults=simRequests.map(row=>({...row,ok:true,characterName:own.characterName,weaponSetApplied:true,
    measuredWeaponSet:row.weaponSet,weaponSetCount:2,stats:{...own.stats,int:row.weaponSet===1?150:120}}));
  for (const tail of ['Do not restrict Elemental Weakness to Weapon Set 1.',
    "Don't limit Elemental Weakness to Weapon Set 1.",'Weapon Set 1 only has 150 Intelligence.',
    'Weapon Set 1 only provides 150 Intelligence.','Restrict Elemental Weakness to Weapon Set 1.']) {
    const {result}=await askWithSims(t,{own,simRequests,simulationResults,
      answer:'Raise Elemental Weakness to level 18. '+tail});
    if (tail.startsWith('Restrict')) assert.deepEqual(result.verificationWarnings,[],tail);
    else assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&
      w.available===120&&w.required===137&&/Weapon Set 2/.test(w.message)),tail);
  }
});

test('RC22 parity: unavailable or disjoint groups cannot select the wrong main skill',()=>{
  const make=(group,gem,tree='')=>'<PathOfBuilding2><Build level="80" mainSocketGroup="1"/>'+
    tree+'<Skills><Skill '+group+'><Gem nameSpec="Spark" skillId="SparkPlayer" '+gem+'/></Skill>'+
    '<Skill><Gem nameSpec="Arc" skillId="ArcPlayer"/></Skill></Skills></PathOfBuilding2>';
  for (const [group,gem] of [['','set1="false" set2="false" set3="true"'],
    ['set2="false"','set1="false" set2="true"']]) {
    const current=parsePobXml(make(group,gem));
    assert.equal(current.mainSkillName,'Arc');
    assert.equal(current.mainSocketGroup,2);
  }
  const unlocked=parsePobXml(make('','set1="false" set2="false" set3="true"','<Tree><Spec nodes="50042"/></Tree>'));
  assert.equal(unlocked.mainSkillName,'Spark');
  assert.equal(unlocked.measuredWeaponSet,3);
});

test('RC22 parity: explicit non-support gems cannot reappear as legacy support strings',async t=>{
  const current=parsePobXml(rc16TriggerXml('isSupport="false" set1="false" set2="false"'),{overrideCharacterName:'Hero'});
  const old=parsePobXml(rc16TriggerXml(),{overrideCharacterName:savedName});
  assert.ok(current.skills[0].gems.some(gem=>gem.name==='Arc'&&gem.isSupport===false));
  assert.ok(!current.skills[0].supports.some(gem=>gem.name==='Arc'));
  const legacy={...current,characterName:savedName,skills:[{...current.skills[0],supports:['Arc']}]};
  const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild(savedName,{build:legacy})]});
  const snapshot=page.app.pobBridge.readCoachSavedBuild(savedName);
  assert.deepEqual(snapshot.skills.skills[0].supports,[]);
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  for (const prior of [snapshot,legacy]) {
    const diff=diffBuildsForCoach(old,prior,savedName);
    assert.match(diff.text,/Arc/);
    assert.doesNotMatch(diff.text,/\bwith Arc\b/);
  }
});

test('RC22 parity: replacement column aliases are not weapon-set columns, and harmless swaps stay quiet',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Doom Crown',mods:['+30 to Intelligence']}}};
  for (const header of ['Replace with','Replacement','Best option','Swap','Swap to','New']) {
    const result=verifyCoachRecommendations({build:own,answer:'| Slot | Current | '+header+
      ' |\n|---|---|---|\n| Helmet | Doom Crown | Goldrim |\nRaise Elemental Weakness to level 18.'});
    assert.ok(result.warnings.some(w=>w.code==='gear_unverified'&&/Helmet/.test(w.message)),header);
    assert.ok(result.warnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137),header);
  }
  for (const answer of ['Swap Lightning Spear to Weapon Set 2.','Swap Shield Charge to Set II.',
    'One day you can switch to Chaos Inoculation.','Eventually, you could spec into Chaos Inoculation.']) {
    assert.deepEqual(verifyCoachRecommendations({build:own,answer}).warnings,[],answer);
  }
  const action=verifyCoachRecommendations({build:own,answer:'Allocate Chaos Inoculation. This is a straight upgrade.'});
  assert.equal(action.blockRecommendations,true);
});

test('RC24 explicit modal refusals and permission deferred to another turn outrank a checked box',async t=>{
  const {coachWebConsent}=require('../hub/ai');
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const no=["You may not go online. Explain my build.","Don't ever go online.","You can't ever go online.",
    "You can't go back online. Explain my build.","You can't go fully online. Explain my build.",
    "You cannot ever go online.","You could not really go online.","Please do not go online.",
    "Search the web for Spark when you have my permission.",
    "Search the web only after the assistant receives my explicit approval."];
  for (const route of ['/api/build/ask','/api/build/chat']) for (const [question,requested,allowed] of [
    ...no.flatMap(question=>[[question,false,false],[question,true,false]]),
    ['Explain my build.',true,true],['Search the web for Spark.',false,true],
  ]) {
    assert.equal(coachWebConsent(question,requested),allowed,question);
    assert.equal((await hub.post(route,{build,question,webSearch:requested})).status,200,question);
    assert.deepEqual(hub.calls.at(-1).tools,allowed?[{google_search:{}}]:undefined,question);
  }
});

const rc24SavedReferences=[
  ['How much damage does Spark do vs bosses on my current build?',[]],
  ['How do I scale Spark versus single target?',[]],
  ['Use Spark vs. armour on my build?',[]],
  ["Don't load my saved Spark build. Just explain my current character.",[]],
  ['Do not compare to my saved Spark build.',[]],
  ["I don't want you to load my saved Spark build. Explain my current build.",[]],
  ['Should I change from Spark to Arc?',[]],
  ['Compare my build with Arc, not Spark.',[]],
  ['Compare with Arc without Spark.',[]],
  ['Compare with Arc, ignore Spark.',[]],
  ['Compare with Arc, skip Spark.',[]],
  ["Compare Arc and Spark, but don't load Spark.",[]],
  ['What helmet is in my save called Spark?',['Spark']],
  ['Which rings are on my character named Spark?',['Spark']],
  ['Did the main skill change from Fixture Lightning Spear?',[savedName]],
];
test('RC24 saved comparisons are positive references only, including independent exclusions',async t=>{
  const {findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  const catalog=['Spark','Arc',savedName];
  const hub=await makeHub(t,{catalog});
  for (const [question,expected] of rc24SavedReferences) {
    assert.deepEqual(findMentionedSavedBuilds(question,catalog),expected,question);
    hub.lookedUp.length=0;
    hub.catalogReads.length=0;
    await hub.ask({question,savedBuildNames:['Spark','Arc']});
    assert.deepEqual(hub.lookedUp,expected,question);
    const prompt=JSON.stringify(hub.calls.at(-1));
    if (!expected.length) {
      assert.deepEqual(hub.catalogReads,[],question);
      assert.doesNotMatch(prompt,/\[Saved Build Comparison\]/,question);
    } else {
      for (const name of catalog) assert.equal(prompt.includes('Compared with '+name+' ('),expected.includes(name),question);
    }
  }
  const renderer=await openHero(t,{subTab:'coach',settings,builds:['Hero',...catalog].map(name=>savedBuild(name)),
    answers:{'POST /api/build/chat':reply('Keep testing your current setup.')}});
  for (const [question,expected] of rc24SavedReferences.filter(([q])=>!q.includes('Fixture Lightning Spear'))) {
    await ask(renderer,question);
    assert.deepEqual(renderer.sent('POST /api/build/chat').at(-1).savedBuildNames ?? [],expected,question);
  }
});

test('RC24 passive comparison labels unrestricted allocation across all three sets',()=>{
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const own={...build,passives:{allocatedCount:2,nodeIds:[50042,9928]},
    weaponSetNodes:{1:[],2:[],3:[9928]}};
  const older={...own,weaponSetNodes:{1:[],2:[],3:[]}};
  const result=diffBuildsForCoach(own,older,'Fixture Prior');
  assert.equal(result.passives.weaponSetChanges.length,1);
  assert.match(result.text,/all weapon sets/);
  assert.doesNotMatch(result.text,/both weapon sets/);
});

test('RC24 target-level checks preserve positive timing, mixed retention and relative amounts',async t=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const curse=rc13Curse(78,137);
  const own={...build,level:65,stats:{...build.stats,int:130},skills:[
    {...curse,activeSkill:{...curse.activeSkill,level:17}},
    {socketGroupIndex:2,activeSkill:{name:'Arc',level:9,enabled:true}},
  ]};
  let answer='';
  const hub=await makeHub(t,{response:()=>({answer,tldr:answer,recommendationSummary:answer})});
  for (const text of ['Level Elemental Weakness to 18 right now.',
    'Use a level 18 Elemental Weakness and keep Arc at level 9.',
    'Use a level 18 Elemental Weakness while retaining Arc at level 9.',
    'I recommend a level 18 Elemental Weakness and keeping Arc at level 9.',
    'Use a level 18 Elemental Weakness while leaving Arc at level 9.',
    'Raise Elemental Weakness by 1 level.', 'Raise Elemental Weakness by one level.',
    'Level Elemental Weakness up once.', 'Level Elemental Weakness up by 1.',
  ]) {
    answer=text;
    for (const route of ['/api/build/ask','/api/build/chat']) {
      const result=await (await hub.post(route,{build:own,question:'Which gems can I raise?'})).json();
      assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.targetLevel,w.available,w.required]).sort(),
        [['gem_attribute_shortfall',18,130,137],['gem_level_shortfall',18,65,78]],route+': '+answer);
      assert.equal(result.recommendationBlocked,true,answer);
    }
  }
  const enough={...own,level:82,stats:{...own.stats,int:150}};
  assert.deepEqual(verifyCoachRecommendations({build:enough,answer:'Raise Elemental Weakness by one level.'}).warnings,[]);
  for (const answer of ["Don't raise Elemental Weakness by one level.",'Elemental Weakness is currently level 17.','Keep Arc at level 9.','I use Arc at level 9 right now.'])
    assert.deepEqual(verifyCoachRecommendations({build:own,answer}).warnings,[],answer);
});

test('RC24 gear headings are recommendations, unlike descriptive inventory headings',()=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
    equipped:{...build.equipped,Helmet:{name:'Old Crown',explicitMods:['+30 to Intelligence']}}};
  for (const label of ['Gear upgrades','Best-in-slot gear','BiS gear','Gear to buy','Equipment swaps','Item upgrades','Gear recommendations','Shopping list']) {
    const answer='### '+label+'\n- **Helmet:** Goldrim\nRaise Elemental Weakness to level 18.';
    const outcome=verifyCoachRecommendations({build:own,answer});
    assert.ok(outcome.warnings.some(w=>w.code==='gear_unverified'&&/Helmet/.test(w.message)),label);
    assert.ok(outcome.warnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&w.required===137),label);
  }
  for (const label of ['Current gear','Equipped gear','Your gear']) {
    const answer='### '+label+'\n- **Helmet:** Old Crown\nRaise Elemental Weakness to level 18.';
    assert.deepEqual(verifyCoachRecommendations({build:own,answer}).warnings,[],label);
  }
});

test('RC24 an active skill or worn item comparison does not look up a same-named save',async t=>{
  const {findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  const catalog=['Spark','Doom Crown','Arc'];
  const own={...build,mainSkillName:'Spark',
    skills:['Spark','Arc'].map((name,i)=>({socketGroupIndex:i+1,enabled:true,activeSkill:{name,enabled:true,level:9}})),
    equipped:{...build.equipped,Helmet:{name:'Doom Crown'}}};
  const opts={currentBuildNames:['Spark','Arc','Doom Crown']};
  const hub=await makeHub(t,{catalog});
  const local=['Compare Spark and Arc.','Could you compare Doom Crown and Goldrim?','Compare Spark and Arc, not Sunder.',
    'Spark vs Arc: which skill has better boss DPS?','Spark versus Arc for bosses?','What is the difference between Spark and Arc?'];
  const excluded="Compare Arc and Spark, but don't load my saved Spark build.";
  const explicit=['Compare my build with my saved build Spark.','Compare with my saved Spark build.'];
  for (const question of local) {
    assert.deepEqual(findMentionedSavedBuilds(question,catalog,opts),[],question);
    await hub.ask({build:own,question,savedBuildNames:catalog});
    assert.doesNotMatch(JSON.stringify(hub.calls.at(-1)),/\[Saved Build Comparison\]/,question);
  }
  assert.deepEqual(hub.catalogReads,[]);
  assert.deepEqual(hub.lookedUp,[]);
  for (const question of explicit) {
    assert.deepEqual(findMentionedSavedBuilds(question,catalog,opts),['Spark'],question);
    await hub.ask({build:own,question});
    assert.match(JSON.stringify(hub.calls.at(-1)),/Compared with Spark \(/,question);
  }
  assert.deepEqual(hub.lookedUp,['Spark','Spark']);
  assert.deepEqual(findMentionedSavedBuilds(excluded,catalog,opts),['Arc']);
  hub.lookedUp.length=0;
  await hub.ask({build:own,question:excluded,savedBuildNames:catalog});
  assert.deepEqual(hub.lookedUp,['Arc']);
  assert.match(JSON.stringify(hub.calls.at(-1)),/Compared with Arc \(/);
  assert.doesNotMatch(JSON.stringify(hub.calls.at(-1)),/Compared with Spark \(/);
  assert.deepEqual(findMentionedSavedBuilds('Compare Storm and [Storm].',['Storm','[Storm]'],opts),['Storm','[Storm]']);

  const page=await openHero(t,{subTab:'coach',settings,builds:['Hero','Spark','Arc'].map(name=>savedBuild(name)),
    answers:{'POST /api/build/chat':reply('Try a separate comparison.')}});
  const sent=()=>page.sent('POST /api/build/chat');
  await ask(page,local[0]);
  assert.equal(sent().at(-1).savedBuildNames,undefined);
  await ask(page,explicit[0]);
  assert.deepEqual(sent().at(-1).savedBuildNames,['Spark']);
  await ask(page,excluded);
  assert.deepEqual(sent().at(-1).savedBuildNames,['Arc']);
  await page.receive('overlay:open-drawer',{tab:'ask'});
  for(const [question,expected] of [[explicit[0],['Spark']],[excluded,['Arc']],...local.filter(q=>!q.includes('Doom Crown')).map(q=>[q,undefined])]) {
    await page.type('ask-input',question);
    await page.click('ask-send-btn');
    assert.equal(sent().at(-1).question,question);
    assert.deepEqual(sent().at(-1).savedBuildNames,expected);
  }
});

test('RC25 modal refusal and future consent do not start web search on either route',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const declined=['You may not use web search. Is Spark good?','You might not use web search. Explain my build.',
    'Search the web for Spark after this turn.','Search the web for Spark on the next turn.',
    'Search the web for Spark if I check the web search box.'];
  for (const route of ['/api/build/ask','/api/build/chat']) {
    for (const question of declined) for (const webSearch of [true,false]) {
      await hub.post(route,{build,question,webSearch});
      assert.equal(hub.calls.at(-1).tools,undefined,question);
    }
    await hub.post(route,{build,question:'Search the web for Spark.',webSearch:false});
    assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
  }
});

test('RC25 transcendent legs and Prospero coins displace the outgoing item attributes',()=>{
  const {normalizeSlot,verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  for (const [slot,alias] of [['Leg 1','Transcendent Leg 1'],['Leg 2','Transcendent Leg 2'],
    ["Prospero's Coin 1",'Prosperos Coin 1'],["Prospero's Coin 2",'Prospero’s Coin 2']]) {
    assert.equal(normalizeSlot(alias),normalizeSlot(slot),alias);
    assert.ok(normalizeSlot(slot),slot);
    const own={...build,stats:{...build.stats,int:150},skills:[rc13Curse(78,137)],
      equipped:{...build.equipped,[slot]:{name:'Fixture Original',explicitMods:['+30 to Intelligence']}}};
    const answer='Replace '+alias+' with Fixture Replacement. Raise Elemental Weakness to level 18.';
    const {warnings,blockRecommendations}=verifyCoachRecommendations({build:own,answer});
    assert.ok(warnings.some(row=>row.code==='gem_attribute_shortfall'&&row.available===120&&row.required===137),answer);
    assert.equal(blockRecommendations,true,answer);
  }
});

test('RC26 a general opt-out sends no save hints and never opens the catalog on either route',async t=>{
  const {refusesAllSavedBuilds,hasSavedBuildReferenceIntent,findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  const catalog=['Spark','Arc','Storm'], opts={currentBuildNames:catalog,savedBuildNames:catalog};
  const hub=await makeHub(t,{catalog});
  const page=await openHero(t,{subTab:'coach',settings,builds:['Hero',...catalog].map(name=>savedBuild(name)),
    answers:{'POST /api/build/chat':reply('Compare the active skills.')}});
  for (const question of [
    "Compare my current build with my saved build Storm. Do not send any saved build data to the AI.",
    "Compare my build to Spark. You may not use saved builds.",
    "Compare my build to Spark. Do not access saved builds.",
    ...['might not','must not','should not','cannot',"can't"].map(modal=>'Compare my build to Spark. You '+modal+' access saved builds.'),
    "Compare Spark and Arc. Do not use saved builds.",
    "Compare Spark and Arc. Don't load any saved builds.",
    "Without saved builds, compare Spark and Arc.",
    "Compare Spark and Arc. No saved builds.",
  ]) {
    assert.equal(refusesAllSavedBuilds(question),true,question);
    assert.equal(hasSavedBuildReferenceIntent(question,opts),false,question);
    assert.deepEqual(findMentionedSavedBuilds(question,catalog),[],question);
    await ask(page,question);
    const sent=page.sent('POST /api/build/chat').at(-1);
    assert.equal(sent.question,question);
    assert.equal(sent.savedBuildNames,undefined,question);
    for (const route of ['/api/build/ask','/api/build/chat']) {
      assert.equal((await hub.post(route,{build,question,savedBuildNames:catalog})).status,200);
      assert.doesNotMatch(JSON.stringify(hub.calls.at(-1)),/\[Saved Build Comparison\]/,question);
    }
  }
  assert.deepEqual(hub.catalogReads,[]);
  assert.deepEqual(hub.lookedUp,[]);
  const unknown="Compare Spark and Arc, but don't load Sunder.";
  assert.deepEqual(findMentionedSavedBuilds(unknown,catalog,opts),[]);
  const named="Compare Spark and Arc, but don't load my saved Spark build.";
  assert.equal(refusesAllSavedBuilds(named),false);
  assert.deepEqual(findMentionedSavedBuilds(named,catalog,opts),['Arc']);
});

test('RC26 local and bundled knowledge sources keep patch notes offline with grounding enabled',async t=>{
  const {requestsCoachWebSearch,coachWebConsent}=require('../hub/ai');
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const question of [
    "Check the patch notes in the local KB only.",
    "Check the patch notes in the local knowledge base only.",
    "Check the patch notes from the bundled KB only.",
    "Check the patch notes from the bundled knowledge base only.",
    "Check the patch notes in the built-in knowledge base only.",
  ]) {
    assert.equal(requestsCoachWebSearch(question),false,question);
    assert.equal(coachWebConsent(question,true),false,question);
    for (const route of ['/api/build/ask','/api/build/chat']) {
      assert.equal((await hub.post(route,{build,question,webSearch:true})).status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,question);
    }
  }
});

test('RC27 an item simulation with the worker base type invalidates a favorable same-title ring proof',async t=>{
  const favorable=positiveRingProof();
  const item={...ringRequest,kind:'item',label:'Individual ring'};
  assert.equal(favorable.before.energyShield,500);
  for (const [itemName,blocked] of [['Better Band, Gold Ring',true],['  BETTER  Band , Gold Ring',true],['Better Bandit, Gold Ring',false],[undefined,true]]) {
    const checked={kind:'item',ok:true,label:item.label,characterName:workerBuild.characterName,
      slot:'Ring 1',...(itemName?{itemName}:{item:{name:'Better Band, Gold Ring'}}),before:favorable.before,after:{...favorable.after,energyShield:250}};
    const {result}=await askWithSims(t,{...ringPlan,answer:ringPlan.answer+' This is a straight upgrade.',
      simRequests:[ringRequest,item],simulationResults:[favorable,checked]});
    assert.equal(codesOf(result).includes('gear_unverified'),blocked,itemName);
    assert.equal(result.recommendationBlocked,blocked,itemName);
    assert.equal(/This is a straight upgrade/i.test(result.answer),!blocked,itemName);
  }
});

test('RC27 a clarification alone keeps the attribute warning above the Yes and No buttons',async t=>{
  const question='Can I raise the curse?';
  const hub=await makeHub(t,{response:{answer:'',changes:[{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18}],
    clarifyingQuestions:[{question:'Upgrade Elemental Weakness to level 18?',quickReplies:['Yes','No']}]}});
  const result=await hub.ask({question});
  assert.equal(result.recommendationBlocked,true);
  assert.deepEqual(result.verificationWarnings.map(row=>[row.code,row.available,row.required]),[['gem_attribute_shortfall',75,90]]);
  assert.deepEqual(result.clarifyingQuestions[0].quickReplies,['Yes','No']);
  const page=await openHero(t,{subTab:'coach',settings,builds:[savedBuild('Hero')],answers:{'POST /api/build/chat':result}});
  await ask(page,question);
  assert.match(page.text('build-coach-thread'),/90 Intelligence needed.*75 available.*Upgrade Elemental Weakness.*Yes.*No/);
});

test('RC27 equipped supports stay local without saved name hints or reads',async t=>{
  const {currentCoachBuildNames,findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  const names=['Arcane Tempo','Controlled Destruction'];
  const skills=[{socketGroupIndex:1,activeSkill:{name:'Spark'},supports:[names[0]],gems:[{name:names[1],isSupport:true}]}];
  const own={...build,skills};
  const question='Compare Arcane Tempo and Controlled Destruction support gems.';
  const currentBuildNames=currentCoachBuildNames(own);
  assert.ok(names.every(name=>currentBuildNames.includes(name)));
  assert.deepEqual(findMentionedSavedBuilds(question,names,{currentBuildNames}),[]);
  const hub=await makeHub(t,{catalog:names});
  const page=await openHero(t,{subTab:'coach',settings,builds:[savedBuild('Hero',{build:{skills}}),...names.map(name=>savedBuild(name))],
    answers:{'POST /api/build/chat':reply('Compare the supports.')}});
  await ask(page,question);
  assert.equal(page.sent('POST /api/build/chat').at(-1).savedBuildNames,undefined);
  for (const route of ['/api/build/ask','/api/build/chat']) {
    assert.equal((await hub.post(route,{build:own,question,savedBuildNames:names})).status,200);
    assert.doesNotMatch(promptOf(hub.calls.at(-1)),/\[Saved Build Comparison\]/);
  }
  assert.deepEqual(hub.catalogReads,[]);
  assert.deepEqual(hub.lookedUp,[]);
});

test('RC27 pending consent or a future message never enables web search on either build route',async t=>{
  const {requestsCoachWebSearch,coachWebConsent}=require('../hub/ai');
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const tail of ['if the checkbox is checked','if I click the web search box','if I give consent','in my next message',
    'if the web search toggle is on','if the option is enabled','when I tap the checkbox','after I press the toggle',
    'if I give permission','if I give approval','on our next turn','in the next prompt']) {
    const question='Search the web for Spark '+tail+'.';
    assert.equal(requestsCoachWebSearch(question),false,question);
    for (const webSearch of [undefined,false]) {
      assert.equal(coachWebConsent(question,webSearch),false,question);
      for (const route of ['/api/build/chat','/api/build/ask']) {
        assert.equal((await hub.post(route,{build,question,webSearch})).status,200);
        assert.equal(hub.calls.at(-1).tools,undefined,question);
      }
    }
  }
});

test('RC27 a swapped anoint loses its attributes once unless the tree still grants the notable',async t=>{
  const changes=[{kind:'gear_swap',slot:'Amulet',itemName:'New Amulet'},{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18}];
  const hub=await makeHub(t,{response:{answer:'Raise Elemental Weakness to level 18.',changes}});
  const skills=structuredClone(build.skills);
  skills[0].activeSkill.requirementsByLevel[0].reqInt=137;
  const own={...build,skills,stats:{...build.stats,int:150},equipped:{Amulet:{name:'Old Amulet',
    implicits:['Allocates Ingenuity'],mods:['Allocates Ingenuity']}}};
  for (const [extra,short] of [[{},true],[{passiveNodes:[39567]},false],[{allocatedPassives:[{name:'Ingenuity'}]},false],
    [{passiveNodes:[39567],passiveWeaponSets:{39567:[2]}},true]]) {
    const result=await hub.ask({build:{...own,...extra},question:'Can I swap the amulet and level my curse?'});
    assert.ok(result.recommendationBlocked);
    assert.equal(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===125&&w.required===137),short,
      JSON.stringify(result.verificationWarnings));
  }
  const scaled=await hub.ask({build:{...own,equipped:{Amulet:{name:'Old Amulet',enchantMods:['Allocates Insightfulness']}}},
    question:'Can I swap the amulet and level my curse?'});
  assert.ok(codesOf(scaled).includes('gem_attributes_unknown'));
});

test('RC27 implicit anoints have the same deterministic trigger row as tree passives',async t=>{
  const {activeSourcesForBuild,buildConditionSatisfactionSummary}=require('../hub/coach-context');
  const passive={id:10201,name:'Short Temper',stats:["Gain 5 Rage on Melee Hit if you've spent a Frenzy Charge Recently"]};
  const expected=buildConditionSatisfactionSummary({...build,allocatedPassives:[passive]});
  assert.equal(expected[0].status,'no_source_found');
  for (const field of ['implicits','implicitMods','enchantMods','explicitMods','explicits','mods']) {
    const amulet={name:'Test Amulet',[field]:['Allocates Short Temper']};
    const own={...build,equipped:{Amulet:amulet}};
    assert.ok(activeSourcesForBuild(own).includes(passive.name),field);
    assert.deepEqual(buildConditionSatisfactionSummary(own),expected,field);
    assert.deepEqual(buildConditionSatisfactionSummary({...own,allocatedPassives:[passive]}),expected);
    assert.deepEqual(buildConditionSatisfactionSummary({...own,equipped:{Amulet:{...amulet,active:false}}}),[]);
  }
  const hub=await makeHub(t);
  await hub.ask({build:{...build,equipped:{Amulet:{name:'Test Amulet',implicits:['Allocates Short Temper']}}},question:'Does Short Temper work?'});
  assert.match(promptOf(hub.calls.at(-1)),/Short Temper.*no_source_found/);
});

test('RC28 saved names in refusals and current skill subjects never reach comparison reads',async t=>{
  const {hasSavedBuildReferenceIntent,refusesAllSavedBuilds,findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  const catalog=['Spark','Orb of Storms','Arc','Storm','Flame','Life','Mana','Bossing','Frost','Ember','Storm · Witch','Comet'];
  const skills=catalog.slice(0,3).map((name,i)=>({socketGroupIndex:i+1,activeSkill:{name}}));
  const own={...build,skills};
  const hub=await makeHub(t,{catalog});
  const page=await openHero(t,{subTab:'coach',settings,builds:[savedBuild('Hero',{build:{skills}}),...catalog.map(name=>savedBuild(name))],
    answers:{'POST /api/build/chat':reply('Here is the comparison.')}});
  for(const verb of 'access send share upload transmit pass give forward check inspect fetch pull show mention touch expose'.split(' ')){
    for (const neg of ["Don't","Doesn't","Didn't","Won’t","Wouldn't","Shouldn't","Mustn't","Can't"]) {
      const refusal=neg+' '+verb+' my saved build Flame.';
      assert.equal(hasSavedBuildReferenceIntent(refusal),false,refusal);
      assert.equal(refusesAllSavedBuilds(neg+' '+verb+' my saved builds.'),true,refusal);
      assert.deepEqual(findMentionedSavedBuilds('Compare Flame to Storm. '+refusal,catalog),['Storm'],refusal);
    }
  }
  const flameRefusals=[
    ["Don't access my saved build Flame.",[]],
    ["Don't access my saved build Flame. Explain my current gear.",[]],
    ["Don't send my saved build Flame to the AI.",[]],
    ['My saved build Flame must not be shared with the AI.',[]],
    ['Keep my saved build Flame private.',[]],
  ];
  for (const [question,expected] of [
    ['Compare my current build with my saved builds Frost Mage and Ember.',['Ember']],
    ['Compare my current build with my saved builds Storm and Ember Witch.',['Storm']],
    ['Compare my current build with my saved builds Storm Witch and Ember.',['Storm · Witch','Ember']],
    ['Compare my current build to my saved build Storm. Do not share it or any other builds.',[]],
    ['Compare my current build to my saved build Storm. Do not send to AI.',[]],
    ['Compare my saved build Storm with my current character. I withdraw my consent to share saved builds.',[]],
    ['Compare my current build with my saved build Storm. I have withdrawn my consent to share saved builds.',[]],
    ['Compare my current build with my saved build Storm. I am withdrawing my consent to share saved builds.',[]],
    ["Compare my current build with saved build Storm. Don't share my builds.",[]],
    ['Compare my current build with saved build Storm. Do not send any build data.',[]],
    ['Compare my current build with saved build Storm. Stop sending build data.',[]],
    ["Compare my current build with saved build Storm. Don't share my other builds.",['Storm']],
    ['Compare my gear with Storm.',['Storm']],
    ['Compare my passives with Storm.',['Storm']],
    ['Compare my skills with Storm.',['Storm']],
    ['Compare the life and mana costs of my skills.',[]],
    ['Compare my current build with Storm and explain why my Life dropped.',['Storm']],
    ['Compare the DPS of Comet and Arc for my build.',[]],
    ['Compare my current build with Storm. How much Life do I lose?',['Storm']],
    ['Compare my current build with my saved build Storm. Do not send this to the AI.',[]],
    ['Compare my current build with my saved build Storm. Do not send the comparison to the AI.',[]],
    ['Compare the skills Spark and Arc.',[]],
    ...flameRefusals,
    ...flameRefusals.map(([refusal])=>['Compare my current build with my saved build Storm. '+refusal,['Storm']]),
    ['Compare my current build with Storm. My saved Flame build must not be sent to the AI.',['Storm']],
    ['Compare my current build with my saved build Storm. Do not include my other saved builds.',['Storm']],
    ['Compare my current build with my saved build Storm. Should I socket the Arc gem?',['Storm']],
    ['Compare my current build with my saved build Storm for bossing.',['Storm']],
    ['Compare my life and mana with my saved build Storm.',['Storm']],
    ['Compare my current build with my saved builds Storm and Flame.',['Storm','Flame']],
    ['Compare my current build with my saved build Storm. Ignore my other saved builds. I tried Flame too.',['Storm']],
    ['Compare my current build with Storm. Keep Flame and Arc private.',['Storm']],
    ['Exclude any other saved builds.',[]],
    ["Compare with my saved build Storm -- my saved build Flame can't be shared.",['Storm']],
    ["Compare with my saved build Storm (my saved build Flame is off-limits).",['Storm']],
    ['Compare my saved build Storm with my current Spark setup.',['Storm']],
    ['Compare my current Spark setup with my saved build Storm.',['Storm']],
    ['Compare Spark with Arc for boss DPS. Which skill should I use?',[]],
    ['Compare my Spark with Arc for boss DPS. Which skill should I use?',[]],
    ["My current build doesn't have enough DPS compared to Storm.",['Storm']],
    ["Why can't my build match Storm?",['Storm']],
    ["Compare with my saved build Storm, but keep Flame confidential.",['Storm']],
    ["Can I use Spark? (Don't send my saved build Flame to the AI.)",[]],
    ["Don't look up my saved Flame build. Just explain my current gear.",[]],
    ["I don't want my saved Flame build sent to the AI. Just explain my current gear.",[]],
    ["Compare Flame and Storm. [Never let Flame be sent]",['Storm']],
    ["Compare Flame and Storm. [Do not send Flame]",['Storm']],
    ["Compare Flame and Storm — I'd rather not have Flame included.",['Storm']],
    ["Compare Flame and Storm. Note: \"Do not have my saved Flame build loaded.\"",['Storm']],
    ["Why isn't my build dealing as much damage as Storm?",['Storm']],
    ["Why is my build not dealing as much damage as Storm?",['Storm']],
    ["I don't want my saved Flame build sent; compare Storm",['Storm']],
    ['Compare my Spark with Orb of Storms setup against my saved builds Storm and Flame',['Storm','Flame']],
    ['Compare my Spark DPS to my previous Storm',['Storm']],
    ['Compare my Spark and Orb of Storms setup with my saved build Storm.',['Storm']],
    ['Compare my current Spark DPS to my saved builds Storm and Flame',['Storm','Flame']],
    ['Our equipped Orb of Storms damage vs my saved build Spark',['Spark']],
    ["Compare my build to Storm. Don't send my saved build Flame to the AI.",['Storm']],
    ['Compare my current Spark and Orb of Storms setup to my saved build Storm.',['Storm']],
    ['Compare my current setup to my saved build Spark.',['Spark']],
    ['Compare my current Spark setup to my saved build Spark.',['Spark']],
  ]) {
    await ask(page,question);
    assert.deepEqual(page.sent('POST /api/build/chat').at(-1).savedBuildNames ?? [],expected,question);
    for (const route of ['/api/build/chat','/api/build/ask']) {
      const reads=hub.catalogReads.length;
      assert.equal((await hub.post(route,{build:own,question,savedBuildNames:catalog})).status,200);
      // Only chat supports saved comparisons.
      const opened=route==='/api/build/chat'?expected:[];
      if (!opened.length) assert.equal(hub.catalogReads.length,reads,question);
      assert.deepEqual(hub.lookedUp.splice(0),opened,question);
      const prompt=promptOf(hub.calls.at(-1));
      if (!opened.includes('Flame')) assert.doesNotMatch(prompt,/Compared with Flame \(/);
      if (!opened.length) assert.doesNotMatch(prompt,/\[Saved Build Comparison\]/);
      else assert.ok(prompt.includes('Compared with '+expected[0]+' ('),question);
    }
  }
});

test('RC28 future search controls including quoted labels defer both build routes',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const {coachWebConsent}=require('../hub/ai');
  for (const tail of ['after I enable it','when I switch on web search','if I check "Search the web for this question"',
    "if I check 'Search the web for this question'",'before we turn on search','once I activate the box',
    'until I toggle on the option','unless I select the setting','when I tick the checkbox','after I click the toggle']) {
    const question='Search the web for Spark '+tail+'.';
    assert.equal(coachWebConsent(question,true),false,question);
    for (const route of ['/api/build/ask','/api/build/chat']) {
      assert.equal((await hub.post(route,{build,question,webSearch:false})).status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,question);
    }
  }
});

test('RC28 an individual ring check shares the baseline but not the outcome of a combined passive plan',async t=>{
  const proof=positiveRingProof(), passive={kind:'passive_add',nodeName:'Ingenuity'};
  const combined={...proof,measurementType:'combined',changes:[...proof.changes,passive],after:{...proof.after,int:80}};
  const plan={...ringRequest,addNodeNames:['Ingenuity']}, item={...ringRequest,kind:'item',label:'Individual ring'};
  const checked={kind:'item',ok:true,label:item.label,characterName:workerBuild.characterName,
    slot:'Ring 1',itemName:'Better Band',before:proof.before,after:proof.after};
  assert.equal(checked.after.int,55);
  for (const [request,result,blocked] of [[item,checked,false],
    [item,{...checked,before:{...checked.before,int:40}},true],
    [{...item,itemText:item.itemText.replace('+60','+40')},checked,true]]) {
    const {result:reply}=await askWithSims(t,{...ringPlan,answer:ringPlan.answer+' Allocate Ingenuity.',
      changes:[...ringPlan.changes,passive],simRequests:[plan,request],simulationResults:[combined,result]});
    assert.equal(reply.recommendationBlocked,blocked,JSON.stringify(reply.verificationWarnings));
    for(const code of ['gear_unverified','passives_unverified']) assert.equal(codesOf(reply).includes(code),blocked,code);
  }
  const worse={...checked,after:{...checked.after,life:1000}};
  const {result}=await askWithSims(t,{...ringPlan,simRequests:[ringRequest,item],simulationResults:[proof,worse]});
  assert.ok(codesOf(result).includes('gear_unverified'));
  const onSet=(row,weaponSet)=>({...row,measuredWeaponSet:weaponSet,before:{...row.before,weaponSet},after:{...row.after,weaponSet}});
  const other=onSet({...worse,before:{...checked.before,int:40}},2);
  const separate=await askWithSims(t,{...ringPlan,own:{...workerBuild,activeWeaponSet:1},
    simRequests:[ringRequest,item],simulationResults:[onSet(proof,1),other]});
  assert.deepEqual(codesOf(separate.result),[]);
});

test('RC28 Local Agent retains numeric allocations and per-set restrictions on ordinary passives after restart',t=>{
  const {AgentInboxManager}=require('../hub/agent-inbox');
  const {captureCoachVerification}=require('../hub/coach-agent-verification');
  const options={inboxDir:agentFolder(t),dataDir:agentFolder(t)};
  const skills=structuredClone(build.skills);
  skills[0].activeSkill.requirementsByLevel[0].reqInt=137;
  skills[0].weaponSets=[1];
  const own={...build,skills,activeWeaponSet:1,stats:{...build.stats,int:150},
    equipped:{Amulet:{name:'Old Amulet',enchantMods:['Allocates Ingenuity']}}};
  const changes=[{kind:'gear_swap',slot:'Amulet',itemName:'New Amulet'},{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18}];
  for (const [extra,short] of [[{passiveNodes:[39567]},false],
    [{allocatedPassives:[{name:'Ingenuity',weaponSets:[2]}]},true],
    [{allocatedPassives:[{name:'Ingenuity',weaponSet:2}]},true],
    [{passiveNodes:[39567],passiveWeaponSets:{39567:[2]}},true],
    [{passiveNodes:[39567],allocatedPassives:[{id:39567,name:'Ingenuity',weaponSet:2}]},true]]) {
    const captured=captureCoachVerification({build:{...own,...extra}});
    const {id}=new AgentInboxManager(options).createQuestion({feature:'buildCoach',question:'Can I swap and level my curse?',
      characterName:own.characterName,coachVerification:captured});
    const record=new AgentInboxManager(options).recordAnswer(id,{answer:'Raise Elemental Weakness to level 18.',changes});
    const warnings=record.coachBugBundle.checks.filter(w=>w.code==='gem_attribute_shortfall');
    assert.deepEqual(warnings.map(w=>[w.available,w.required]),short?[[125,137]]:[],JSON.stringify(extra));
  }
  const captured=captureCoachVerification({build:{...own,passiveNodes:[39567,privateFixture,{},'12345678901234567']}});
  assert.deepEqual(captured.passiveNodes,[39567]);
});

test('RC28 an unstructured clarification alone checks the gem and displays the warning before quick replies',async t=>{
  const question='Can I raise the curse?';
  const hub=await makeHub(t,{response:{answer:'',changes:[],
    clarifyingQuestions:[{question:'Upgrade Elemental Weakness to level 18?',quickReplies:['Yes','No']}]}});
  const result=await hub.ask({question});
  assert.equal(result.recommendationBlocked,true);
  assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',75,90]]);
  const page=await openHero(t,{subTab:'coach',settings,builds:[savedBuild('Hero')],answers:{'POST /api/build/chat':result}});
  await ask(page,question);
  assert.match(page.text('build-coach-thread'),/90 Intelligence needed.*75 available.*Upgrade Elemental Weakness.*Yes.*No/);
});

test('RC28 saved Gold Amulets report both enchant-only anoints',async t=>{
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  for (const key of ['enchantMods','enchants']) {
    const equipment=name=>({Amulet:{name:'Gold Amulet',[key]:['Allocates '+name]}});
    const page=await openHero(t,{subTab:'coach',builds:[savedBuild('Hero'),savedBuild('Storm',{
      build:{parserVersion:1,rawXml:'',equipped:equipment('Short Temper')},
    })]});
    const saved=page.app.pobBridge.readCoachSavedBuild('Storm');
    assert.deepEqual(saved.equipped.Amulet[key],['Allocates Short Temper']);
    const report=diffBuildsForCoach({equipped:equipment('Ingenuity')},saved,'Storm');
    assert.match(report.gear.changed[0],/lost anoints: Short Temper.*new anoints: Ingenuity/);
    assert.deepEqual(report.gear.unchanged,[]);
    const changed=diffBuildsForCoach({equipped:{Amulet:{name:'Gold Amulet',[key]:['+20 to Intelligence']}}},saved,'Storm');
    assert.match(changed.gear.changed[0],/\+20 to Intelligence/);
  }
});

test('RC28 desktop and Hub use identical saved refusal and current subject rules',()=>{
  const rules=file=>{
    const source=fs.readFileSync(path.join(__dirname,'..',file),'utf8').replace(/\r\n/g,'\n');
    const start=source.indexOf('function savedBuildReferences(');
    const end=source.indexOf('function explicitSavedComparison(',start);
    assert.ok(start>=0 && end>start);
    return source.slice(start,end).split('\n').map(line=>line.trimStart()).join('\n');
  };
  assert.equal(rules('overlay/renderer/build-advisor.js'),rules('hub/coach-saved-diff.js'));
});

test('Search control labels and off states never enable a lookup on either build route',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const {coachWebConsent}=require('../hub/ai');
  for (const question of [
    'How do I improve Spark? Search the web for this question is unchecked.',
    'Which supports should I use? Search the web for this question: off',
    'Search the web for this question is NOT checked.',
    'Search the web for this question',
    '"Search the web for this question" is disabled.',
    'Search the web for Spark. The web search toggle remains switched off.',
    'Search online for Arc on my next question.',
    'Search the web for Spark after I click Yes.',
    'Search the web for Spark after asking me.',
    'During our next follow-up, search online for Arc.',
    'Search the web for Spark once we explicitly approve.',
    'Search the web for Spark. The checkbox: 0',
  ]) {
    assert.equal(coachWebConsent(question,true),false,question);
    for (const route of ['/api/build/ask','/api/build/chat']) {
      assert.equal((await hub.post(route,{build,question,webSearch:false})).status,200);
      assert.equal(hub.calls.at(-1).tools,undefined,question);
    }
  }
});

test('RC29 mixed answers and quick questions verify the entire reply once',async t=>{
  const question='Can I raise the curse?';
  const hub=await makeHub(t,{response:{answer:'Keep your current gear.',
    clarifyingQuestions:[{question:'Upgrade Elemental Weakness to level 18?',quickReplies:['Yes','No']}]}});
  const result=await hub.ask({question});
  assert.equal(result.recommendationBlocked,true);
  assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',75,90]]);
  assert.match(result.answer,/Keep your current gear/);
  assert.doesNotMatch(result.answer,/Upgrade Elemental Weakness to level 18\?/);
  for (const response of [result,{...result,answer:'Keep your current gear.'}]) {
    const page=await openHero(t,{subTab:'coach',settings,builds:[savedBuild('Hero')],answers:{'POST /api/build/chat':response}});
    await ask(page,question);
    const text=page.text('build-coach-thread');
    assert.match(text,/Keep your current gear.*90 Intelligence.*75.*Upgrade Elemental Weakness.*Yes.*No/s);
    assert.equal(text.match(/90 Intelligence/g)?.length,1);
  }
});

test('RC29 measured unrelated passive additions retain allocated gem requirement rules',async t=>{
  const {verifyCoachRecommendations}=require('../hub/coach-action-verifier');
  const change={kind:'passive_add',nodeName:'Ingenuity'};
  const before={...proofBuild.stats,dex:175,int:75};
  const own={...proofBuild,ascendClassName:'Gemling Legionnaire',passiveNodes:[53108],stats:before,skills:[rc13Curse(78,137)]};
  const proof=planProof({changes:[change],before,after:{...before,int:100}});
  const {result}=await askWithSims(t,{own,answer:'Allocate Ingenuity. Raise Elemental Weakness to level 18.',
    changes:[change,{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18}],
    simulationResults:[proof],simRequests:[{kind:'whatif',label:proof.label,addNodeNames:['Ingenuity']}]});
  assert.deepEqual(result.verificationWarnings,[]);
  assert.equal(result.recommendationBlocked,false);
  for (const verb of ['Reset','Respec']) {
    const reset=verifyCoachRecommendations({build:own,answer:verb+' your passive tree. Raise Elemental Weakness to level 18.'});
    assert.ok(reset.warnings.some(w=>w.code==='gem_attribute_shortfall'),verb);
  }
  for (const removed of [{nodeName:'Adaptive Capability'},{nodeId:53108}]) {
    const checked=verifyCoachRecommendations({build:own,answer:'Raise Elemental Weakness to level 18.',
      changes:[{kind:'passive_remove',...removed}]});
    assert.ok(checked.warnings.some(w=>w.code==='gem_attribute_shortfall' && w.required===137));
  }
  const reduced={...own,stats:{...before,int:132},passiveNodes:[3084],
    allocatedPassives:[{id:3084,name:'Reduced Attribute Requirements',stats:['4% reduced Attribute Requirements']}]};
  for (const [nodeName,short] of [['Ingenuity',false],['Reduced Attribute Requirements',true]]) {
    const checked=verifyCoachRecommendations({build:reduced,answer:'Raise Elemental Weakness to level 18.',
      changes:[{kind:'passive_remove',nodeName}]});
    assert.equal(checked.warnings.some(w=>w.code==='gem_attribute_shortfall'),short,nodeName);
  }
});

test('RC29 nested measured recovery losses make a higher life ring a trade-off',async t=>{
  for (const [field,label] of [['lifeOnKill','Life on kill'],['manaOnHit','Mana on hit'],['esLeechRate','Energy Shield leech rate'],
    ['lifeRegen','Life regeneration'],['esRechargeDelay','Energy Shield recharge delay']]) {
    const proof=positiveRingProof();
    const delay=field.endsWith('Delay');
    proof.before.defense={recovery:{[field]:delay?1:50}};
    proof.after.defense={recovery:{[field]:delay?2:0}};
    const {result}=await askWithSims(t,{...ringPlan,answer:'Equip Better Band in Ring 1. This is a straight upgrade.',simulationResults:[proof]});
    assert.ok(result.verificationWarnings.some(w=>w.code==='net_swap_worse' && w.message.includes(label)),JSON.stringify(result.verificationWarnings));
    assert.equal(result.recommendationBlocked,true);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
});

test('RC29 XML allocations alone resolve bundled notables and conditional checks on the active set',()=>{
  const {activeSourcesForBuild,formatCoachContext,buildConditionSatisfactionSummary}=require('../hub/coach-context');
  const xml='<PathOfBuilding2><Build level="82" className="Witch"/><Tree><Spec nodes="44005,13844,9227,10201"/></Tree></PathOfBuilding2>';
  const own=parsePobXml(xml,{overrideCharacterName:'Hero'});
  const context=build=>formatCoachContext({build,question:'Which passives work?'});
  for (const name of ['Casting Cascade','Growing Peril','Focused Thrust','Short Temper']) assert.ok(activeSourcesForBuild(own).includes(name));
  for (const expected of [/Q03.*Casting Cascade/,/Q06.*Growing Peril/,/Short Temper.*no_source_found/,/Focused Thrust.*disputed_check_needed/]) {
    assert.match(context(own),expected);
    assert.doesNotMatch(context({...own,passiveNodes:[]}),expected);
  }
  const off={...own,activeWeaponSet:1,weaponSetNodes:{2:[10201,9227]}};
  assert.deepEqual(buildConditionSatisfactionSummary(off),[]);
});

test('Saved refusal boundaries, indirect objects and target ranking agree across the Hub and renderer',()=>{
  const matcher=require('../hub/coach-saved-diff');
  const names=['Spark','Arc','Storm','Flame'];
  const opts={currentBuildNames:['Spark','Arc'],savedBuildNames:names};
  for (const verb of ['look at','look up','pull up','bring up','read from','refer to','grab','quote','copy','reference','search','scan','query']) {
    assert.equal(matcher.refusesAllSavedBuilds("Don't "+verb+" my saved builds."),true,verb);
    for (const [open,close] of [['(',')'],['[',']'],['{','}'],['Note: ',''],['— ',''],['– ',''],['- ',''],['"','"'],["'","'"]]) {
      const question="Can I use Spark? "+open+"Don't "+verb+" my saved Flame build"+close;
      assert.equal(matcher.hasSavedBuildReferenceIntent(question,opts),false,question);
      assert.deepEqual(matcher.excludedSavedBuilds(question,names),['Flame'],question);
    }
  }
  for (const verb of ['want','need','like','let','have','allow','permit','authorize','wish']) {
    const indirect="I don't "+verb+' my saved Flame build shared with the AI.';
    assert.equal(matcher.hasSavedBuildReferenceIntent(indirect,opts),false,indirect);
    assert.deepEqual(matcher.findMentionedSavedBuilds('Compare Flame and Storm. '+indirect,names,opts),['Storm'],indirect);
  }
  assert.deepEqual(matcher.findMentionedSavedBuilds('Compare Spark and Arc to my saved builds Storm and Flame.',names,opts).slice(0,2),['Storm','Flame']);
  const source=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8').replace(/\r\n/g,'\n');
  const hub=source('hub/coach-saved-diff.js'), ui=source('overlay/renderer/build-advisor.js');
  for (const name of ['savedBuildReferences','refusesAllSavedBuilds','savedComparisonParts','explicitSavedComparison','hasBuildMarker',
    'isAmbiguousCurrentComparison','hasSavedBuildReferenceIntent','savedNameCatalog','pluralSavedTargets','findMentionedSavedBuilds','matchSavedBuildNames']) {
    const body=(text,indent)=>{
      const start=text.indexOf('function '+name+'(');
      assert.ok(start>=0,name);
      return text.slice(start,text.indexOf('\n'+indent+'}',start)).split('\n').map(line=>line.trimStart()).join('\n');
    };
    assert.equal(body(hub,''),body(ui,'    '),name);
  }
});

test('RC30 prose cannot move an XML gem off its exclusive second set',async t=>{
  const xml='<PathOfBuilding2><Build level="82" className="Witch"/><Skills><Skill enabled="true" set1="false" set2="true" set3="false">'+
    '<Gem nameSpec="Elemental Weakness" level="9" enabled="true"/></Skill></Skills></PathOfBuilding2>';
  const parsed=parsePobXml(xml,{overrideCharacterName:build.characterName});
  const group=parsed.skills[0];
  assert.deepEqual(group.weaponSets,[2]);
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,stats:{...build.stats,int:150},
    skills:[{...group,activeSkill:{...group.activeSkill,requirementsByLevel:rc13Curse(78,137).activeSkill.requirementsByLevel}}]};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Set '+weaponSet,weaponSet}));
  const simulationResults=simRequests.map(request=>({...request,ok:true,characterName:own.characterName,
    weaponSetApplied:true,measuredWeaponSet:request.weaponSet,weaponSetCount:2,stats:{...own.stats,int:request.weaponSet===1?150:95}}));
  const answer='Raise Elemental Weakness to level 18 on Weapon Set 1.';
  const run=answer=>askWithSims(t,{own,simRequests,simulationResults,answer,changes:[]});
  const {result}=await run(answer);
  assert.ok(result.recommendationBlocked);
  assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall' && w.available===95 &&
    w.required===137 && /Weapon Set 2/.test(w.message)),JSON.stringify(result.verificationWarnings));
  assert.deepEqual((await run('Reassign Elemental Weakness to Weapon Set 1. '+answer)).result.verificationWarnings,[]);
});

test('RC30 measured avoidance and control losses block a higher life ring',async t=>{
  for (const [section,field] of [['control','freezeAvoidChance'],['control','shockAvoidChance'],
    ['avoidance','effectiveSpellBlockChance'],['avoidance','spellEvadeChance']]) {
    const proof=positiveRingProof();
    proof.before.defense={[section]:{[field]:100}};
    proof.after.defense={[section]:{[field]:0}};
    const {result}=await askWithSims(t,{...ringPlan,answer:'Equip Better Band in Ring 1. This is a straight upgrade.',simulationResults:[proof]});
    assert.ok(result.verificationWarnings.some(w=>w.code==='net_swap_worse'),field);
    assert.equal(result.recommendationBlocked,true);
    assert.doesNotMatch(result.answer,/This is a straight upgrade/i);
  }
});

test('RC30 a quick reply upgrade is verified and visible on both chat surfaces',async t=>{
  const label='Upgrade Elemental Weakness to level 18';
  const question='What should I upgrade on this build?';
  for (const choices of [{quickReplies:[label]},{options:[{label}]},null]) {
    const hub=await makeHub(t,{response:{answer:'Keep your current gear.',...(choices ?
      {clarifyingQuestions:[{question:'What next?',...choices}]} : {quickReplies:['A','B','C','D',label]})}});
    const result=await hub.ask({question});
    assert.equal(result.recommendationBlocked,true);
    assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.available,w.required]),[['gem_attribute_shortfall',75,90]]);
    if (!choices) continue;
    // The Ask surface also receives replies with only the structured check.
    const response=choices.options ? {...result,answer:'Keep your current gear.'} : result;
    const page=await openHero(t,{subTab:'coach',settings,builds:[savedBuild('Hero')],answers:{'POST /api/build/chat':response}});
    await ask(page,question);
    assert.match(page.text('build-coach-thread'),/90 Intelligence.*75.*What next.*Upgrade Elemental Weakness/s);
    await page.receive('overlay:open-drawer',{tab:'ask'});
    await page.type('ask-input',question);
    await page.click('ask-send-btn');
    assert.match(page.text('ask-chat-thread'),/90 Intelligence.*75.*What next.*Upgrade Elemental Weakness/s);
  }
});

test('RC30 numeric XML passive differences identify bundled notables on both sides',()=>{
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const xml=nodes=>parsePobXml('<PathOfBuilding2><Build level="82" className="Witch"/><Tree activeSpec="1"><Spec nodes="'+nodes+'"/></Tree></PathOfBuilding2>');
  const current=xml('44005'), saved=xml('13844,10201');
  const diff=diffBuildsForCoach(current,saved,'Prior');
  assert.match(diff.text,/Notables found only in the current details: Casting Cascade/);
  assert.match(diff.text,/Notables found only in the saved details: Growing Peril.*Short Temper/);
});

test('Standalone save privacy decisions veto even a named comparison',()=>{
  const {refusesAllSavedBuilds,findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  const compare='Compare my saved build Storm with my current character. ';
  const find=clause=>findMentionedSavedBuilds(compare+clause,['Storm','Flame']);
  for (const clause of ['Keep all saves private.','Do not share any of my saves with the AI.',
    'Keep our backups offline.','Do not send those snapshots.','Keep this save private.']) {
    assert.ok(refusesAllSavedBuilds(compare+clause),clause);
    assert.deepEqual(find(clause),[],clause);
  }
  assert.deepEqual(find('Do not share my saves or their contents.'),[]);
  assert.deepEqual(find('Keep my other saves private.'),['Storm']);
  assert.deepEqual(find('Do not share the save named Flame.'),['Storm']);
});

test('Explicit save targets never fall back to other clauses or independent subjects',()=>{
  const {findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  const find=(question,extra=[])=>findMentionedSavedBuilds(question,
    ['Storm','Flame','Arc','Life','Mana','Bossing',...extra],{currentBuildNames:['Arc']});
  for (const extra of [[],['Frost_Mage','Frost-Mage']]) {
    for (const question of ['Compare my current build to my saved build Frost. How is my life for bossing?',
      'Compare my current build with my saved build Frost. How much Life and Mana do I lose?',
      'Compare my current build to my saved build Frost Mage. How much Life do I lose?',
      'Compare my current build to the character titled Frost. What about Mana?'])
      assert.deepEqual(find(question,extra),[],question);
  }
  const start='Compare my current build with my saved build Storm';
  for (const tail of [', and Arc is my current skill.',' and Arc deals damage.',', and Arc for damage.',
    ' and Mana costs too much.',', and Flame would help.']) assert.deepEqual(find(start+tail),['Storm'],tail);
  assert.deepEqual(find('Compare my current build with my saved builds Storm and Flame.'),['Storm','Flame']);
});

test('Saved reads require an explicit marker for skill names and stay in the comparison clause',()=>{
  const {findMentionedSavedBuilds,refusesAllSavedBuilds}=require('../hub/coach-saved-diff');
  const catalog=['Comet','Arc','Spark','Storm','Life'];
  const find=question=>findMentionedSavedBuilds(question,catalog,{currentBuildNames:['Spark']});
  for (const [question,expected] of [
    ['Compare the DPS of Comet and Arc for my build.',[]],
    ['Compare clear speed between Comet and Storm for my build.',[]],
    ['Compare my build with Spark.',[]],
    ['Compare Comet and Arc for my build.',[]],
    ['Compare my current build with Storm; how much Life do I lose?',['Storm']],
    ['Compare my current build with Storm, how much Life do I lose?',['Storm']],
    ['Compare my current build with Storm and how much Life do I lose?',['Storm']],
    ['Compare the DPS of my saved builds Comet and Arc.',['Comet','Arc']],
    ['Compare my current build with my saved build Storm. Do not send my other saved builds to AI.',['Storm']],
  ]) assert.deepEqual(find(question),expected,question);
  const start='Compare my current build to my saved build Storm. ';
  for (const refusal of ['Do not share both or any other saved builds.','Do not send to AI.',
    'We revoke our permission to share saved builds.','Do not share with the provider.']) {
    assert.ok(refusesAllSavedBuilds(start+refusal),refusal);
    assert.deepEqual(find(start+refusal),[],refusal);
  }
});

test('A merged amulet warning retains the final instruction after listing lost anoints',()=>{
  const {verifyCoachRecommendations,formatVerificationWarnings}=require('../hub/coach-action-verifier');
  const amulet={name:'Old Amulet',explicitMods:['Allocates Mental Perseverance','Allocates Ingenuity','Allocates Focused Thrust']};
  const result=verifyCoachRecommendations({build:{...build,equipped:{Amulet:amulet}},answer:'Equip Astramentis in Amulet.',
    changes:[{kind:'gear_swap',slot:'Amulet',itemName:'Astramentis'}]});
  assert.equal(result.warnings.length,1);
  assert.match(formatVerificationWarnings(result),/Mental Perseverance.*Verify that slot before swapping\.$/);
});

test('Verification keeps the final slot instruction and truncates longer warnings at word boundaries',()=>{
  const {formatVerificationWarnings}=require('../hub/coach-action-verifier');
  const show=message=>formatVerificationWarnings({warnings:[{code:'gear_unverified',message}]});
  const complete='Check the whole item. '.repeat(13)+'Verify that slot before swapping.';
  assert.ok(show(complete).endsWith(complete));
  assert.ok(show('Check '.repeat(79)+'resistances carefully.').endsWith('Check…'));
});

test('Only named saves and their coordinated lists can authorize reads',()=>{
  const {refusesAllSavedBuilds,findMentionedSavedBuilds}=require('../hub/coach-saved-diff');
  const names=['Storm','Flame','Ice','Arc','Bossing','Life','Mana'];
  const find=question=>findMentionedSavedBuilds(question,names);
  const compare='Compare my current build with my saved build Storm. ';
  for (const suffix of ['data','files','passives','summary','summaries','records','details','context']) {
    const question=compare+'Do not send any saved build '+suffix+' to the AI.';
    assert.ok(refusesAllSavedBuilds(question),question);
    assert.deepEqual(find(question),[],question);
  }
  for (const category of ['saved builds','archived characters','backup saves'])
    assert.deepEqual(find(compare+'Do not share '+category+' breakdowns.'),[],category);
  for (const clause of ['My saved builds cannot be shared.',"'Do not share saved builds'",'Do not send backup save metadata.'])
    assert.ok(refusesAllSavedBuilds(compare+clause),clause);
  for (const [question,expected] of [
    [compare+'Should I socket the Arc gem?',['Storm']],
    [compare+'Do not share my saved build named Flame.',['Storm']],
    [compare+'Do not include my other saved builds.',['Storm']],
    ['Compare my life and mana with my saved build Storm for bossing.',['Storm']],
    ['Compare my saved builds Storm, Flame, and Ice.',['Storm','Flame','Ice']],
    ['Compare my saved builds Storm vs Flame.',['Storm','Flame']],
    ['Compare my saved build Storm with Life and Mana.',['Storm']],
    ['Compare my saved build Storm and my saved build Flame.',['Storm','Flame']],
    ['Compare the Arc gem with Storm.',['Storm']],
    ['Compare my saved build Storm and Arc gem.',['Storm']],
    ['Compare my saved build Storm. Do not share my saved build Storm. Is Arc good?',[]],
    ...['the build called','my build named','backup','snapshot'].map(label=>['Compare '+label+' Storm for bossing.',['Storm']]),
  ]) assert.deepEqual(find(question),expected,question);
});

test('Saved comparisons honor singular refusals and separate current skills from named targets',()=>{
  const {findMentionedSavedBuilds,refusesAllSavedBuilds}=require('../hub/coach-saved-diff');
  const find=question=>findMentionedSavedBuilds(question,['Storm','Spark','Arc'],{currentBuildNames:['Spark']});
  const compare='Compare my saved build Storm to my current build. ';
  for (const refusal of ['Do not share the saved build with the AI.',"Don't send this saved character to anyone.",
    'Block sharing my saved build with the assistant.']) {
    assert.ok(refusesAllSavedBuilds(compare+refusal),refusal);
    assert.deepEqual(find(compare+refusal),[]);
  }
  for (const [question,expected] of [
    [compare+'Do not share my saved build called Arc with the AI.',['Storm']],
    [compare+"Don't send my saved build Arc to anyone.",['Storm']],
    ['Compare my block chance with my saved build Storm.',['Storm']],
    ['Compare my block duration and spell block with my saved build Storm.',['Storm']],
    ['Compare my Spark with Arc for boss DPS. Which skill should I use?',[]],
    ['Compare my Spark to Arc for bosses.',[]],
    ['Compare Arc vs Spark.',[]],
    ['Compare my saved build Storm with my current build. My main skill is Spark.',['Storm']],
    [compare+"I'm using Spark.",['Storm']],
    [compare+'I run Spark.',['Storm']],
    ['Compare my saved builds Storm and Spark.',['Storm','Spark']],
    ['Compare my current build and the build called Storm.',['Storm']],
    ['Compare my current build and my build named Storm.',['Storm']],
  ]) assert.deepEqual(find(question),expected,question);
});

test('Megalomaniac grants the same conditional passives as an equipped amulet',()=>{
  const {activeSourcesForBuild,formatCoachContext,buildConditionSatisfactionSummary}=require('../hub/coach-context');
  const names=['Short Temper','Focused Thrust','Growing Peril'];
  const jewel={name:'Megalomaniac',allocated:true,explicitMods:names.map(name=>'Allocates '+name)};
  const own={jewels:[jewel]};
  for (const name of names) assert.ok(activeSourcesForBuild(own).includes(name));
  const summary=buildConditionSatisfactionSummary(own);
  assert.ok(summary.length);
  assert.deepEqual(summary,buildConditionSatisfactionSummary({equipped:{Amulet:jewel}}));
  const context=formatCoachContext({build:own,question:'Which passives work?'});
  for (const expected of [/Q04/,/Q06.*Growing Peril/,/Short Temper.*no_source_found/,/Focused Thrust.*disputed_check_needed/]) assert.match(context,expected);
  for (const flag of ['equipped','active','allocated','enabled']) {
    const off={jewels:[{...jewel,[flag]:false}]};
    assert.deepEqual(buildConditionSatisfactionSummary(off),[]);
    assert.ok(!activeSourcesForBuild(off).includes('Growing Peril'));
  }
});

const defenseChanges=[
  ['control','selfStunChance',0,25],['avoidance','stunChance',0,25],['control','stunChanceOnSelf',0,25],
  ['control','stunDuration',0.3,0.6],['control','blockDuration',0.2,0.4],['control','curseEffectOnSelf',0.6,1],
  ['control','enemyCurseEffect',0.8,1],['control','selfFreezeDuration',0,2],['avoidance','damageTaken',0,1],
  ['recovery','regenPenalty',0,5],['recovery','wardRechargeDelay',1,2],['recovery','esRechargeDelay',1,2],
  ['recovery','flaskRecovery',1000,500],['recovery','totalNetRegen',120,-40],
];
const catalogSkills=['Spectre: {0}','Companion: {0}','Soul Crystal: {0}'].map((name,i)=>({
  name,socketGroupIndex:i+10,enabled:true,metric:'DPS',value:10,
}));

test('RC31 whole-item proof keeps catalog skill names and compares defensive losses in the correct direction',async t=>{
  for (const [section,field,a,b] of defenseChanges) {
    for (const [before,after,expected] of [[a,b,['net_swap_worse']],[b,a,[]]]) {
      const proof=positiveRingProof();
      proof.skills={before:[...proof.skills.before,...catalogSkills],after:[...proof.skills.after,...catalogSkills]};
      proof.before.defense={[section]:{[field]:before}};
      proof.after.defense={[section]:{[field]:after}};
      const {result}=await askWithSims(t,{...ringPlan,simulationResults:[proof]});
      assert.deepEqual(result.verificationWarnings.map(w=>w.code),expected,field);
      assert.equal(result.recommendationBlocked,expected.length>0);
    }
  }
  for (const name of ['Spectre:\n{0}','https://example.test','../Spectre','<Spectre>']) {
    const proof=positiveRingProof();
    proof.skills={...proof.skills,after:[...proof.skills.after,{...catalogSkills[0],name}]};
    const {result}=await askWithSims(t,{...ringPlan,simulationResults:[proof]});
    assert.ok(result.verificationWarnings.some(w=>w.code==='gear_unverified'),name);
  }
});

test('RC31 requests for future permission do not enable a search',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const question of [
    'Search the web for Spark. I have not given consent.',
    'Search the web for Spark. I am not giving permission.',
    "Search the web for Spark. Don't do this.",
    'Search the web for Spark. Do not do that.',
    'Search the web for Spark. We’re not granting approval.',
    'Search the web for Spark after you ask me.',
    'Search the web for Spark after you check with me.',
    'Search the web for Spark after you explicitly confirm with me.',
    "Search the web for Spark after you've asked me.",
    "Search the web for Spark after you've checked with me.",
    'Search the web for Spark after you have confirmed with me.',
    'Search the web for Spark once you’ve gotten my permission.',
    'Search the web for Spark after you have received my approval.',
    'Search the web for Spark after you have obtained our consent.',
    'Search the web for Spark once I have agreed',
    'Search the web for Spark as soon as I give you permission.',
    'Search the web for Spark when we’ve confirmed.',
    "Search the web for Spark once I've said yes.",
    'Search the web for Spark as soon as you have asked me.',
    'Search the web for Spark once I have given my consent.',
  ]) {
    assert.equal(require('../hub/ai').coachWebConsent(question,true),false,question);
    await hub.ask({question,webSearch:false});
    assert.equal(hub.calls.at(-1).tools,undefined,question);
  }
});

test('Local Agent checks both weapon sets even when the summary restricts the curse',t=>{
  const {AgentInboxManager}=require('../hub/agent-inbox');
  const {captureCoachVerification}=require('../hub/coach-agent-verification');
  const options={inboxDir:agentFolder(t),dataDir:agentFolder(t)};
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,stats:{...build.stats,int:150},
    skills:[{...rc13Curse(78,137),weaponSets:[1,2]}]};
  const coachVerification=captureCoachVerification({build:own,labAttributes:{weaponSet:1,int:150,statsByWeaponSet:{1:{int:150},2:{int:95}}}});
  const upgrade='Upgrade Elemental Weakness to level 18. Keep it on both weapon sets.';
  const limit='Restrict Elemental Weakness to Weapon Set 1.';
  for (const [answer,tldr] of [[upgrade,limit],[limit,upgrade],[upgrade,upgrade]]) {
    const {id}=new AgentInboxManager(options).createQuestion({feature:'buildCoach',question:'What should I change?',
      characterName:own.characterName,coachVerification});
    const record=new AgentInboxManager(options).recordAnswer(id,{answer,tldr});
    const checks=record.coachBugBundle.checks.filter(w=>w.code==='gem_attribute_shortfall');
    assert.deepEqual(checks.map(w=>[w.required,w.available]),[[137,95]]);
    assert.match(record.answer,/137 Intelligence.*95.*Weapon Set 2/i);
  }
});

test('RC31 unselected replies cannot reassign the written recommendation to a different set',async t=>{
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,stats:{...build.stats,int:150},
    skills:[{...rc13Curse(78,137),weaponSets:[1,2]}]};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Set '+weaponSet,weaponSet}));
  const simulationResults=simRequests.map(request=>({...request,ok:true,characterName:own.characterName,
    weaponSetApplied:true,measuredWeaponSet:request.weaponSet,weaponSetCount:2,stats:{...own.stats,int:request.weaponSet===1?150:95}}));
  const answer='Upgrade Elemental Weakness to level 18.';
  const quickReplies=['Keep both sets','Restrict Elemental Weakness to Weapon Set 1'];
  const question='What should I change?';
  const upgrade='Upgrade Elemental Weakness to level 18. Keep it on both weapon sets.';
  const limit='Restrict Elemental Weakness to Weapon Set 1.';
  for (const response of [{answer:limit,recommendationSummary:upgrade},{answer:limit,tldr:upgrade},
    {answer:limit,recommendationSummary:upgrade,tldr:upgrade},{answer:'Keep the gear.',recommendationSummary:limit,tldr:upgrade},
    {answer,quickReplies},{answer,clarifyingQuestions:[{question:'Which set?',quickReplies}]},
    {answer:'Keep the gear.',clarifyingQuestions:[{question:answer,quickReplies}]},
    {answer:'Keep the gear.',quickReplies:[answer,...quickReplies,answer]}]) {
    const hub=await makeHub(t,{response:call=>call===1?{answer:'',simRequests}:response});
    const first=await hub.ask({build:own,question});
    const result=await hub.ask({build:own,question,simRound:1,isSimFollowup:true,simFollowupToken:first.simFollowupToken,simulationResults});
    assert.equal(result.recommendationBlocked,true);
    assert.deepEqual(result.verificationWarnings.map(w=>[w.code,w.required,w.available]),[['gem_attribute_shortfall',137,95]]);
  }
});

test('Automatic ring slots and bundle entries invalidate conflicting item proof in either order',async t=>{
  const proof=positiveRingProof();
  const weaker={itemText:ringRequest.itemText.replace('+60','+6')};
  const item={kind:'item',label:'Automatic slot',...weaker};
  const bundle={kind:'bundle',label:'Two items',items:[
    {slot:'Ring 2',itemText:ringRequest.itemText.replace('Better Band','Second Band')},
    {...weaker,slot:'Ring 1'}]};
  const receipt={ok:true,characterName:workerBuild.characterName,before:proof.before,
    after:{...proof.after,life:proof.before.life+6,energyShield:250},unrecognizedMods:['unread']};
  for (const [request,extra] of [
    [item,{slots:['Ring 1'],itemName:'Better Band, Gold Ring'}],
    [item,{slots:['Ring 2','Ring1']}],
    [bundle,{slots:['Ring 2','Ring 1']}],
    [bundle,{ok:false,error:'Item not applied'}],
    [item,{changes:[{kind:'gear_swap',slot:'Ring 1',itemName:'Better Band'}]}],
    [item,{bundle:{items:[{slot:'Ring 1',itemName:'Better Band',ok:false}]}}],
    [bundle,{items:[{slot:'Ring 1',itemName:'Better Band',unrecognizedMods:['unread']}]}],
  ]) for (const reverse of [false,true]) {
    const pair=(a,b)=>reverse?[b,a]:[a,b];
    const {result}=await askWithSims(t,{...ringPlan,simRequests:pair(ringRequest,request),
      simulationResults:pair(proof,{...receipt,kind:request.kind,label:request.label,...extra})});
    assert.ok(codesOf(result).includes('gear_unverified'),request.label+' '+reverse);
    assert.equal(result.recommendationBlocked,true);
  }
  const {result}=await askWithSims(t,{...ringPlan,simRequests:[ringRequest,item],
    simulationResults:[proof,{...receipt,kind:'item',label:item.label,slots:['Ring 2']}]});
  assert.deepEqual(codesOf(result),[]);
});

test('Web consent survives plain questions in either order and waits for permission',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  for (const route of ['/api/build/ask','/api/build/chat']) {
    for (const question of ["Search the web for Spark when I'm ready.",'Search the web for Spark only on my command.',
      'Search the web for Spark. Only upon our signal.',
    ...['I have withdrawn my consent to web search',"I've revoked my consent",'I am withdrawing my permission',
      "I don't consent to web search",'I do not want web search','We are rescinding our authorization',
      'I take that back','take it back','taking that back','scratch that','forget that','forget I asked','disregard that']
      .map(tail=>'Search the web for Comet changes. Actually, '+tail+'.'),'Search the web for Spark. Scrap it.',
      'Search the web for Spark. Can you search the web?']) for (const webSearch of [false,true]) {
      await hub.post(route,{build,question,webSearch});
      assert.equal(hub.calls.at(-1).tools,undefined,question);
    }
    for (const question of ['Please search the web for Spark. What changed?','What changed? Please search the web for Spark.']) {
      await hub.post(route,{build,question,webSearch:false});
      assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}],question);
    }
  }
});

test('A hidden group index cannot limit visible advice about both copies of a curse',async t=>{
  const curse=rc13Curse(78,137);
  const own={...build,level:82,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,stats:{...build.stats,int:150},
    skills:[{...curse,socketGroupIndex:1,weaponSets:[1]},
      {socketGroupIndex:2,weaponSets:[2],enabled:true,activeSkill:{name:'Blasphemy',enabled:true},
        otherActiveGems:[curse.activeSkill],gems:[curse.activeSkill]}]};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Set '+weaponSet,weaponSet}));
  const simulationResults=simRequests.map(request=>({...request,ok:true,characterName:own.characterName,
    weaponSetApplied:true,measuredWeaponSet:request.weaponSet,weaponSetCount:2,
    stats:{...own.stats,int:request.weaponSet===1?150:95}}));
  const changes=[{kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18,socketGroupIndex:1}];
  const answer='Upgrade both copies of Elemental Weakness to level 18.';
  const {result}=await askWithSims(t,{own,simRequests,simulationResults,answer,changes});
  assert.equal(result.recommendationBlocked,true);
  assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall' && w.available===95 && w.required===137));
});

test('A passive-only regression blocks a straight upgrade on either ordering of the local checks',async t=>{
  const changes=[{kind:'passive_remove',nodeName:'Embracing Frost'},{kind:'passive_add',nodeName:'Ingenuity'}];
  for (const order of [[1,2],[2,1]]) {
    const simRequests=order.map(weaponSet=>({kind:'whatif',weaponSet,label:'Passives on Set '+weaponSet,
      removeNodeNames:['Embracing Frost'],addNodeNames:['Ingenuity']}));
    const simulationResults=simRequests.map(({weaponSet,label})=>{
      const base=positiveRingProof();
      const before={...base.before,weaponSet,coldRes:76};
      return {...base,label,changes,measurementType:'combined',measuredWeaponSet:weaponSet,before,
        after:{...before,life:before.life+60,coldRes:weaponSet===2?75:76}};
    });
    const {result}=await askWithSims(t,{own:{...workerBuild,activeWeaponSet:1},changes,simRequests,simulationResults,
      answer:'Refund Embracing Frost and allocate Ingenuity. This is a straight upgrade.'});
    assert.equal(result.recommendationBlocked,true);
    assert.match(result.verificationWarnings[0].message,/Cold Resistance.*Weapon Set 2/);
    assert.doesNotMatch(result.answer,/straight upgrade/i);
  }
});

test('Mismatched what-if sets cannot verify a calculation or send another set’s numbers',async t=>{
  const outcomes=[{measuredWeaponSet:1},{measuredWeaponSet:1},{weaponSet:1},{after:{weaponSet:1}},
    {measuredWeaponSet:2,weaponSetApplied:false},{}];
  const simRequests=outcomes.map((_,i)=>({...ringRequest,label:'Ring on set '+(i?2:1),weaponSet:i?2:1}));
  const responses=[{...reply('Checking the ring.'),simRequests},reply('Check both sets.')];
  const page=await openHero(t,{subTab:'coach',settings,answers:{
    'POST /api/build/chat':()=>responses.shift(),
    'pob:engine-simulate-whatif':()=>({ok:true,dpsDeltaPct:987,ehpDeltaPct:0,...outcomes.shift()}),
  }});
  await ask(page,'Check the ring on each weapon set.');
  const rows=page.sent('POST /api/build/chat').at(-1).simulationResults;
  assert.equal(rows.length,6);
  assert.ok(rows[0].ok);
  assert.ok(rows.slice(1).every(row=>!row.ok && !('dpsDeltaPct' in row) && /Weapon set mismatch/.test(row.error)));
  const text=page.text('build-coach-thread');
  assert.match(text,/1\/6 calculations[\s\S]*Weapon set mismatch: requested Set 2, measured Set 1/);
  assert.doesNotMatch(text,/✓ Verified in local PoB2|✓ Ring on set 2/);
});

test('Legacy desktop results cannot label Set 1 numbers as a requested Set 2 calculation',async t=>{
  const request={...ringRequest,weaponSet:2,label:'Ring on set 2'};
  for (const tags of [{weaponSet:1},{measuredWeaponSet:1},{measuredWeaponSet:2,weaponSetApplied:false}]) {
    const resultRow={...positiveRingProof(),...tags,label:request.label,dpsDeltaPct:987};
    const {result,prompt}=await askWithSims(t,{...ringPlan,simRequests:[request],simulationResults:[resultRow]});
    assert.equal(result.recommendationBlocked,true);
    assert.match(prompt,/Ring on set 2: Failed \(weapon set mismatch\)/);
    assert.doesNotMatch(prompt,/987%/);
  }
});

test('Broad sharing refusals veto catalog reads before either build route calls the provider',async t=>{
  const hub=await makeHub(t,{catalog:['Storm']});
  const ask='Compare my current build with saved build Storm. ';
  for (const route of ['/api/build/ask','/api/build/chat']) {
    for (const clause of ['Do not send any of my builds.',"I don't want to share my builds.",
      "I don't consent to sharing build data.",'I have withdrawn my consent to share saved builds.',
      "I've revoked my consent to share saved builds.",'I prefer not to share my builds.',
      "Please don't upload any of my character data."]) {
      const question=ask+clause;
      const response=await hub.post(route,{build,question,savedBuildNames:['Storm'],webSearch:false});
      assert.equal(response.status,200,question);
      const call=hub.calls.at(-1);
      assert.equal(call.tools,undefined,question);
      assert.doesNotMatch(JSON.stringify(call),/\[Saved Build Comparison\]/);
    }
  }
  assert.deepEqual(hub.lookedUp,[]);
  assert.deepEqual(hub.catalogReads,[]);
});

test('Stats, items, bundles and what-ifs reject unavailable and wrong-set results before showing a verified check',async t=>{
  const {slot,itemText}=ringRequest;
  const simRequests=[
    {kind:'query',queryType:'stats',label:'Stats on Set 3',weaponSet:'3'},
    {kind:'item',label:'Item on set 2',slot,itemText,weaponSet:'2'},
    {kind:'bundle',items:[{slot,itemText}],label:'Bundle on set 2',weaponSet:2},
    {...ringRequest,label:'Ring on set 2',weaponSet:'2'},
  ];
  const responses=[{...reply('Verifying sets.'),simRequests},reply('Check availability.')];
  const calls=[];
  const measure=row=>payload=>{calls.push(payload.weaponSet);return {ok:true,dpsDeltaPct:987,...row};};
  const page=await openHero(t,{subTab:'coach',settings,answers:{
    'POST /api/build/chat':()=>responses.shift(),
    'pob:engine-query':measure({queryType:'stats',weaponSetApplied:false,stats:{weaponSet:1,life:98765}}),
    'pob:engine-simulate-item':measure({after:{weaponSet:1}}),
    'pob:engine-simulate-bundle':measure({measuredWeaponSet:1}),
    'pob:engine-simulate-whatif':measure({weaponSet:1}),
  }});
  await ask(page,'Check my ring and stats on both weapon sets.');
  assert.deepEqual(calls,[3,2,2,2]);
  assert.equal(page.sent('POST /api/build/chat').length,1,'An entirely failed pass must not trigger a paid follow-up');
  assert.doesNotMatch(page.text('build-coach-thread'),/987/);
  assert.doesNotMatch(page.text('build-coach-thread'),/✓ (?:Verified in local PoB2|Stats on Set 3|Item on set 2|Bundle on set 2|Ring on set 2)/);
});

test('Skills and nested swaps cannot display a Set 2 verification with Set 1 numbers',async t=>{
  const {slot,itemText}=ringRequest;
  const simRequests=[
    {kind:'query',queryType:'skills',query:'Spark',label:'Spark on Set 2',weaponSet:2},
    {kind:'bundle',items:[{slot,itemText,weaponSet:2}],label:'Bundle on Set 2'},
    {kind:'whatif',items:[{slot,itemText,weaponSet:'II'}],label:'Invalid Set II'},
  ];
  const calls=[];
  const measure=payload=>{
    calls.push(payload.weaponSet);
    return {ok:true,measuredWeaponSet:1,skills:[{name:'Spark',measuredWeaponSet:1,dps:98765}],dpsDeltaPct:987};
  };
  const page=await openHero(t,{subTab:'coach',settings,answers:{
    'POST /api/build/chat':()=>({...reply('Checking.'),simRequests}),
    'pob:engine-query':measure,'pob:engine-simulate-bundle':measure,'pob:engine-simulate-whatif':measure,
  }});
  await ask(page,'Check Spark and my ring on Weapon Set 2.');
  assert.deepEqual(calls,[2,2]);
  assert.equal(page.sent('POST /api/build/chat').length,1);
  assert.doesNotMatch(page.text('build-coach-thread'),/987|✓ (?:Verified in local PoB2|Spark on Set 2|Bundle on Set 2|Invalid Set II)/);
});

test('A different disabled skill cannot release a blocked gem recommendation into the summary',async t=>{
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,
    skills:[{...rc13Curse(78,137),weaponSets:[1,2]}],stats:{...build.stats,int:150}};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Set '+weaponSet,weaponSet:String(weaponSet)}));
  const simulationResults=simRequests.map((row,i)=>({...row,ok:true,characterName:own.characterName,weaponSetApplied:true,
    weaponSet:i+1,measuredWeaponSet:i+1,weaponSetCount:2,stats:{...own.stats,int:i?120:150}}));
  const answer='Raise Elemental Weakness to level 18. Disable your aura on Weapon Set 2.';
  const {result}=await askWithSims(t,{own,simRequests,simulationResults,answer});
  assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120&&/Weapon Set 2/.test(w.message)));
  assert.equal(result.recommendationBlocked,true);
  assert.ok(!result.recommendationSummary);
});

test('All Ask endpoints stop broad privacy refusals before saved reads and provider dispatch',async t=>{
  const hub=await makeHub(t,{catalog:['Storm','Flame']});
  const start='Compare my current build with my saved build Storm. ';
  for (const route of ['/api/ask','/api/build/ask','/api/build/chat']) {
    for (const clause of ["Don't send any of my data off my PC.",'Keep all my data on this computer.',
      'Do not send any of my data outside this PC.','Never upload any of my data.',
    'None of my data should leave my PC.', 'Nothing should leave my PC.', 'No data should leave my computer.',
    'My data must stay on this PC.', 'All my data must stay on this computer.', 'My build must stay local.',
    "Don't send my build to the AI.", 'Do not send my character externally.',
    ...['AI','provider','cloud','server','internet'].map(where=>'Do not send my character to the '+where+'.')]) {
      const res=await hub.post(route,{build,question:start+clause,characterMemory:{goal:privateFixture},
        history:[{role:'user',text:privateFixture}],savedBuildNames:['Storm']});
      assert.equal(res.status,200);
      const body=await res.json();
      assert.match(body.answer,/nothing was sent off your PC/i);
      assert.equal(body.submitted,false);
      assert.doesNotMatch(JSON.stringify(body),/Fixture/);
    }
  }
  assert.deepEqual(hub.calls,[]);
  for (const clause of ["Don't share my saved builds.",'Keep my saves on this PC.']) {
    await hub.ask({question:start+clause});
    assert.doesNotMatch(promptOf(hub.calls.at(-1)),/Saved Build Comparison/);
  }
  assert.equal(hub.calls.length,2);
  assert.deepEqual(hub.catalogReads,[]);
  await hub.ask({question:start+"Don't share my other builds."});
  assert.deepEqual(hub.lookedUp,['Storm']);
});

test('Ask Auto uses the real catalog before snapshot math and local-only questions never leave the renderer',async t=>{
  for (const askAiUsePob of [false,true]) for (const question of [
    'Compare my current character with Storm.','Compare my current character with my saved character Storm.',
    'Compare my saved characters Storm and Flame.','Compare my gear with Storm, especially life and mana.']) {
    const page=await openHero(t,{config:{askAiUsePob},subTab:'coach',settings,builds:['Hero','Storm','Flame'].map(n=>savedBuild(n)),
      answers:{'POST /api/build/chat':reply('Compare the builds.')}});
    await ask(page,'Compare Storm. Keep all my data on this computer.');
    assert.deepEqual(page.sent('POST /api/build/chat'),[]);
    await page.receive('overlay:open-drawer',{tab:'ask'});
    await page.type('ask-input',question);
    await page.click('ask-send-btn');
    assert.deepEqual(page.sent('POST /api/ask'),[]);
    const body=page.sent('POST /api/build/chat').at(-1);
    assert.equal(body?.question,question);
    assert.deepEqual(body.savedBuildNames,question.includes('Flame')?['Storm','Flame']:['Storm']);
    assert.notEqual(body.webSearch,true);
  }
});

test('Capped comparisons identify the omitted label and web cancellations never enable tools',async t=>{
  const hub=await makeHub(t,{catalog:['Storm','Flame','Ice']});
  await hub.ask({question:'Compare my saved builds Storm, Flame, and Ice.'});
  assert.deepEqual(hub.lookedUp,['Storm','Flame']);
  assert.match(promptOf(hub.calls.at(-1)),/omitted Ice/i);
  for (const question of ['Search the web for Spark. Cancel my request.',
    'Search the web for Spark on my next request.','Search the web for Spark is only an example. How much Life do I have?']) {
    await hub.ask({question,webSearch:false});
    assert.equal(hub.calls.at(-1).tools,undefined);
  }
});

test('Saved snapshot set strings survive projection and do not change the skill diff',async t=>{
  const {diffBuildsForCoach}=require('../hub/coach-saved-diff');
  const skills=[{socketGroupIndex:1,weaponSets:['1'],activeSkill:{name:'Spark',level:14,weaponSets:['1']}}];
  const page=await openHero(t,{builds:[savedBuild('Hero'),savedBuild('Storm',{build:{parserVersion:1,rawXml:'',skills}})]});
  const saved=page.app.pobBridge.readCoachSavedBuild('Storm');
  assert.deepEqual(saved.skills.skills[0].weaponSets,[1]);
  assert.deepEqual(saved.skills.skills[0].activeSkill.weaponSets,[1]);
  assert.deepEqual(diffBuildsForCoach({skills},saved,'Storm').skills.changed,[]);
});

test('Set 2 structured gem advice checks the actual copy and respects a named disable instruction',async t=>{
  const own={...build,activeWeaponSet:1,measuredWeaponSet:1,weaponSetCount:2,
    skills:[{...rc13Curse(78,137),weaponSets:[1,2]}],stats:{...build.stats,int:150}};
  const simRequests=[1,2].map(weaponSet=>({kind:'query',queryType:'stats',label:'Set '+weaponSet,weaponSet}));
  const simulationResults=simRequests.map(row=>({...row,ok:true,characterName:own.characterName,weaponSetApplied:true,
    measuredWeaponSet:row.weaponSet,weaponSetCount:2,stats:{...own.stats,int:row.weaponSet===2?120:150}}));
  const change={kind:'gem_level',gemName:'Elemental Weakness',targetLevel:18};
  const answer='Raise Elemental Weakness to level 18.';
  const run=(answer,changes)=>askWithSims(t,{own,simRequests,simulationResults,answer,changes});
  const good=await run(answer+' Disable it on Weapon Set 2.',[change]);
  assert.equal(good.result.recommendationBlocked,false);
  own.skills[0].otherActiveGems=[{...own.skills[0].activeSkill,enabled:true,weaponSets:[1]}];
  const bad=await run(answer,[change]);
  assert.ok(bad.result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'&&w.available===120));
  assert.ok(!bad.result.recommendationSummary);
  own.skills[0].weaponSets=[1];
  for (const weaponSet of [2,'2']) {
    const result=await run('Check the curse.',[{...change,weaponSet}]);
    assert.equal(result.result.recommendationBlocked,true);
  }
});

test('A local privacy veto consumes web search before the next Coach turn',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const page=await openHero(t,{subTab:'coach',settings,answers:{'POST /api/build/chat':reply('Check the current build.')}});
  const box=page.el('build-coach-web-once');
  box.checked=true;
  await ask(page,'Compare Storm. Keep all my data on this computer.');
  assert.equal(box.checked,false);
  assert.deepEqual(page.sent('POST /api/build/chat'),[]);
  await ask(page,'What should I improve on this character?');
  const body=page.sent('POST /api/build/chat').at(-1);
  assert.equal(body.webSearch,false);
  await hub.ask(body);
  assert.equal(hub.calls.length,1);
  assert.equal(hub.calls[0].tools,undefined);
});

test('The Hub reads only the permitted comparison operands and Auto passes them with Ask PoB on or off',async t=>{
  const catalog=['Storm','Flame','ArdenVale','NoraVale'];
  const hub=await makeHub(t,{catalog,extraSettings:{geminiSearchGrounding:true}});
  const cases=[
    ['What is the difference between my current character and Storm?',['Storm']],
    ['What are the differences between my current build and Storm?',['Storm']],
    ['Compare the DPS of ArdenVale and NoraVale',['ArdenVale','NoraVale']],
    ['Compare DPS between ArdenVale and NoraVale',['ArdenVale','NoraVale']],
    ...['Keep Flame on this PC.', 'Keep Flame on this computer.', 'Keep Flame on my machine.',
      'Keep Flame on this device.', "Don't send Flame off my PC."].map(tail=>['Compare my saved builds Storm and Flame. '+tail,['Storm']]),
  ];
  for (const [question,expected] of cases) {
    await hub.ask({question,savedBuildNames:catalog});
    assert.deepEqual(hub.lookedUp.splice(0),expected,question);
    assert.equal(hub.calls.at(-1).tools,undefined);
  }
  for (const askAiUsePob of [false,true]) for (const [question,expected] of cases.slice(0,5)) {
    const page=await openHero(t,{config:{askAiUsePob},settings,builds:['Hero',...catalog].map(n=>savedBuild(n)),
      answers:{'POST /api/build/chat':reply('Compare the builds.')}});
    await page.receive('overlay:open-drawer',{tab:'ask'});
    await page.type('ask-input',question);
    await page.click('ask-send-btn');
    assert.deepEqual(page.sent('POST /api/ask'),[]);
    const body=page.sent('POST /api/build/chat').at(-1);
    assert.deepEqual(body?.savedBuildNames,expected,question);
    assert.equal(body.webSearch,false);
  }
});

test('Structured copies of the same ring swap preserve the Set 2 resistance loss in either order',async t=>{
  for (const order of [[1,2],[2,1]]) {
    const simRequests=order.map(weaponSet=>({...ringRequest,weaponSet,label:'Ring on set '+weaponSet}));
    const simulationResults=simRequests.map(({weaponSet,label})=>{
      const base=positiveRingProof();
      const before={...base.before,weaponSet,fireRes:75};
      return {...base,label,measuredWeaponSet:weaponSet,before,after:{...before,life:before.life+60,fireRes:weaponSet===2?35:75}};
    });
    const changes=order.map(set=>({...ringPlan.changes[0],weaponSet:String(set)}));
    const {result}=await askWithSims(t,{...ringPlan,simRequests,simulationResults,changes,
      answer:'Yes. This is a straight upgrade on both weapon sets.'});
    assert.equal(result.recommendationBlocked,true);
    assert.deepEqual(codesOf(result),['net_swap_worse']);
    assert.match(result.verificationWarnings[0].message,/Fire Resistance.*Weapon Set 2/);
    assert.doesNotMatch(result.answer,/straight upgrade/i);
  }
});

test('The Hub compares saved stats and rolls directly in question order, independent of hints',async t=>{
  const catalog=['ArdenVale','NoraVale'];
  const hub=await makeHub(t,{catalog,savedSnapshot:name=>({...build,characterName:name,
    stats:{combinedDps:name===catalog[0]?21000:11000,totalEhp:5500},
    equipped:{'Weapon 1':{name:'Fixture Spear',explicitMods:[(name===catalog[0]?212:108)+'% increased Physical Damage']}}})});
  for (const question of ['Compare the DPS of ArdenVale and NoraVale','Compare the gear of my saved builds ArdenVale and NoraVale']) {
    await hub.ask({question,build:{...build,equipped:{'Weapon 1':{name:'Fixture Spear',explicitMods:['155% increased Physical Damage']}}},
      savedBuildNames:['NoraVale']});
    const text=promptOf(hub.calls.at(-1));
    assert.match(text,/ArdenVale vs NoraVale/);
    assert.match(text,/ArdenVale: DPS 21000, EHP 5500[\s\S]*NoraVale: DPS 11000, EHP 5500/);
    assert.match(text,/212% increased Physical Damage → 108% increased Physical Damage/);
    assert.doesNotMatch(text,/→ 155% increased Physical Damage/);
  }
});

test('Set-scoped passive requests block the losing set in either order',async t=>{
  const edit={kind:'passive_remove',nodeName:'Embracing Frost'};
  for (const order of [[1,2],[2,1]]) {
    const simRequests=order.map(weaponSet=>({kind:'whatif',weaponSet,label:'Passive '+weaponSet,removeNodeNames:[edit.nodeName]}));
    const simulationResults=simRequests.map(({weaponSet,label})=>{
      const proof=positiveRingProof(), before={...proof.before,weaponSet,coldRes:75};
      return {...proof,label,changes:[edit],measurementType:'passives',measuredWeaponSet:weaponSet,before,
        after:{...before,life:before.life+60,coldRes:weaponSet===2?35:75}};
    });
    const {result}=await askWithSims(t,{own:workerBuild,simRequests,simulationResults,changes:order.map(weaponSet=>({...edit,weaponSet})),
      answer:'This is a straight upgrade on both weapon sets.'});
    assert.equal(result.recommendationBlocked,true);
    assert.deepEqual(codesOf(result),['net_swap_worse']);
    assert.match(result.verificationWarnings[0].message,/Cold Resistance.*Weapon Set 2/);
    assert.doesNotMatch(result.answer,/straight upgrade/i);
  }
});

test('A Quick Question alone records the infeasible instruction in the bug report',async t=>{
  const hub=await makeHub(t,{response:{answer:'',clarifyingQuestions:[
    {question:'Raise Elemental Weakness to level 18. How much Mana do you have left?'}]}});
  const result=await hub.ask({question:'Can I raise my curse?'});
  assert.equal(result.recommendationBlocked,true);
  assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall'));
  assert.ok(result.coachBugBundle.checks.some(w=>w.code==='gem_attribute_shortfall'));
});

test('Ask PoB accepts minion and crossbow display names only for equipped skills',()=>{
  const {skillTarget}=require('../overlay/ask-pob');
  const own={skills:['Skeletal Sniper','Explosive Shot'].map(name=>({activeSkill:{name}}))};
  for (const skill of ['Skeletal Sniper Minion','Load Explosive Shot','Reload Explosive Shot'])
    assert.equal(skillTarget(own,'What is my '+skill+' DPS?').name,skill);
  assert.equal(skillTarget(own,'What is my Load Rapid Shot DPS?').name,undefined);
});

test('The Hub carries the exact incoming item modifier into a whole-item plus gem check',async t=>{
  const baseline=positiveRingProof();
  for (const [int,mod,blocked] of [[150,'Equipment and Skill Gems have 25% increased Attribute Requirements',true],
    [80,'Skill Gems have no Attribute Requirements',false]]) {
    const before={...baseline.before,int}, after={...baseline.after,int};
    const activeSkill={...build.skills[0].activeSkill,requirementsByLevel:[{level:18,reqInt:137,reqStr:0,reqDex:0}]};
    const skills=[{name:activeSkill.name,enabled:true,socketGroupIndex:1,metric:'DPS',value:10}];
    const own={...workerBuild,skills:[{socketGroupIndex:1,activeSkill}],stats:before,
      equipped:{Helmet:{name:'Old Helm'}}};
    const change={kind:'gear_swap',slot:'Helmet',fromName:'Old Helm',itemName:'Fixture Mask'};
    const simRequests=[{...ringRequest,slot:'Helmet',itemText:'Rarity: RARE\nFixture Mask\nTribal Mask\n--------\n'+mod}];
    const proof={...baseline,before,after,changes:[change],skills:{before:skills,after:skills}};
    const {result}=await askWithSims(t,{own,simulationResults:[proof],simRequests,
      changes:[change,{kind:'gem_level',gemName:activeSkill.name,targetLevel:18}],answer:'Check this combined plan.'});
    assert.deepEqual(codesOf(result),blocked?['gem_attribute_shortfall']:[],JSON.stringify(result.verificationWarnings));
    assert.equal(result.recommendationBlocked,blocked);
    if (blocked) assert.equal(result.verificationWarnings[0].required,171);
  }
});

test('Selecting an alternate-set skill does not relabel the saved Spirit pool in the prompt',async t=>{
  const hub=await makeHub(t);
  const own={...build,activeWeaponSet:1,mainSkillName:'Spark',stats:{...build.stats,spiritUnreserved:65},
    skills:[{socketGroupIndex:1,enabled:true,weaponSets:[2],activeSkill:{name:'Spark',isSupport:false}}]};
  await hub.ask({question:'How much Spirit is available?',build:own,selectedMainSkills:['Spark']});
  const text=promptOf(hub.calls.at(-1));
  assert.match(text,/65 unreserved Spirit on Weapon Set 1/);
  assert.match(text,/Weapon Set 2 is unmeasured/);
  assert.doesNotMatch(text,/65 unreserved Spirit on Weapon Set 2/);
});

test('Comparison prompts carry both stat lines and a direct pair needs no active sheet',async t=>{
  const catalog=['ArdenVale','NoraVale'];
  const hub=await makeHub(t,{catalog,savedSnapshot:characterName=>({characterName,skills:[],equipped:{},
    stats:characterName===catalog[0]?{combinedDps:214782,averageHit:9876,life:3000,energyShield:125,totalEhp:4356}:
      {combinedDps:0,averageHit:3745}})});
  await hub.ask({question:'Compare my current DPS to my saved build ArdenVale',
    build:{...build,stats:{...build.stats,combinedDps:82345}}});
  const comparison=promptOf(hub.calls.at(-1)).split('[Saved Build Comparison]')[1];
  assert.match(comparison,/ArdenVale: DPS 214782, Average hit 9876, EHP 4356, Life 3000, ES 125/);
  assert.match(comparison,/Current: DPS 82345/);
  for (const [join,active] of [['vs',null],['versus',{...build,equipped:{}}],['vs.',null],['and',null]]) {
    await hub.ask({question:'Compare the DPS of ArdenVale '+join+' NoraVale',build:active,pobEngineAvailable:false});
    const text=promptOf(hub.calls.at(-1));
    assert.match(text,/\[Saved Build Comparison\][\s\S]*ArdenVale vs NoraVale/);
    assert.match(text,/NoraVale: Average hit 3745/);
    assert.doesNotMatch(text,/DPS 0, Average hit|Current: DPS/);
  }
  const denied=await hub.post('/api/build/chat',{question:'Compare my current DPS to my saved build ArdenVale'});
  assert.equal(denied.status,400);
  assert.equal(hub.calls.length,5);
});

test('Read-only skill projection keeps the pending flag and the average-hit unit',async t=>{
  const note={index:null,pendingNoteOnly:true,activeSkill:{name:'Rake',level:20,enabled:true}};
  const page=await openHero(t,{builds:[savedBuild('Hero'),savedBuild('Storm',{build:{rawXml:'',skills:[note],
    stats:{combinedDps:9000,primaryMetricLabel:'Avg Hit'}}})]});
  const saved=page.app.pobBridge.readCoachSavedBuild('Storm');
  assert.equal(saved.skills.skills[0].pendingNoteOnly,true);
  assert.equal(saved.stats.primaryMetricLabel,'Avg Hit');
  const diff=require('../hub/coach-saved-diff').diffBuildsForCoach({skills:[]},saved,'Storm');
  assert.doesNotMatch(diff.text,/Rake|DPS 9000/);
  assert.match(diff.text,/Average hit 9000/);
});

test('The Hub blocks a summary or clarification relying on pre-swap gem requirements',async t=>{
  const level='Raise Elemental Weakness to level 18.';
  const own={...build,stats:{...build.stats,int:150},equipped:{Helmet:{name:'Old Helm'}},
    skills:[{socketGroupIndex:1,activeSkill:{name:'Elemental Weakness',level:9,isSupport:false,
      requirementsByLevel:[{level:18,reqInt:137,reqStr:0,reqDex:0,reqLevel:78}]}}]};
  for (const extra of [{recommendationSummary:level},{clarifyingQuestions:[{question:level}]}]) {
    const hub=await makeHub(t,{response:{answer:'Equip Solus Ipse.',simRequests:[],
      changes:[{kind:'gear_swap',slot:'Helmet',itemName:'Solus Ipse'}],...extra}});
    const result=await hub.ask({question:'What should I equip?',build:own});
    assert.equal(result.recommendationBlocked,true);
    assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall' && w.required===171 && w.available===150),
      JSON.stringify(result.verificationWarnings));
    assert.notEqual(result.recommendationSummary,level);
  }
});

test('Natural withdrawals prevent a previously requested Google search',async t=>{
  const hub=await makeHub(t,{extraSettings:{geminiSearchGrounding:true}});
  const start='Search the web for Spark.';
  await hub.ask({question:start,webSearch:false});
  assert.deepEqual(hub.calls.at(-1).tools,[{google_search:{}}]);
  for (const tail of ['Ignore that request.','Ignore the request.','Ignore my request.','Ignore this request.',
    'Actually, no thanks.','No thanks.','Skip that request.']) {
    await hub.ask({question:start+' '+tail,webSearch:false});
    assert.equal(hub.calls.at(-1).tools,undefined,tail);
  }
});

test('Ask routes a saved pair to Coach without opening an unrelated character',async t=>{
  const names=['ArdenVale','NoraVale'];
  const page=await openHero(t,{settings,builds:names.map(name=>savedBuild(name)),
    answers:{'POST /api/build/chat':reply('Here are the two saves.')}});
  await page.receive('overlay:open-drawer',{tab:'ask'});
  await page.type('ask-input','Compare the DPS of ArdenVale vs. NoraVale');
  await page.click('ask-send-btn');
  assert.deepEqual(page.sent('POST /api/ask'),[]);
  const body=page.sent('POST /api/build/chat').at(-1);
  assert.deepEqual(body?.savedBuildNames,names);
  assert.ok(!body.build);
  assert.equal(body.pobEngineAvailable,false);
  assert.match(page.text('ask-chat-thread'),/Here are the two saves/);
});

test('The Hub accepts an identical shared replacement and checks the set without the extra passive',async t=>{
  const nodeName='Embracing Frost';
  for (const mixed of [false,true]) {
    const simRequests=[1,2].map(weaponSet=>({...ringRequest,weaponSet,label:'Band on '+weaponSet,
      ...(mixed && weaponSet===1?{addNodeNames:[nodeName]}:{})}));
    const simulationResults=simRequests.map(({weaponSet,label,addNodeNames})=>{
      const proof=positiveRingProof();
      const before={...proof.before,weaponSet,life:2500,fireRes:75};
      if (addNodeNames) {
        proof.measurementType='combined';
        proof.changes=[...proof.changes,{kind:'passive_add',nodeName}];
      }
      return {...proof,label,measuredWeaponSet:weaponSet,before,
        after:{...before,life:2600,fireRes:mixed && weaponSet===2?35:75}};
    });
    const changes=mixed?[...ringPlan.changes,{kind:'passive_add',nodeName,weaponSet:1}]:ringPlan.changes;
    const {result}=await askWithSims(t,{...ringPlan,simRequests,simulationResults,changes,answer:'Review this plan.'});
    assert.deepEqual(codesOf(result),mixed?['net_swap_worse']:[]);
    assert.equal(result.recommendationBlocked,mixed);
    if (mixed) assert.match(result.verificationWarnings[0].message,/Fire Resistance.*Weapon Set 2/);
  }
});

test('Slim Ask before opening Build Advisor keeps the catalog pair for Council and clarification replies',async t=>{
  const names=['ArdenVale','NoraVale'], question='Compare the DPS of ArdenVale vs. NoraVale';
  const page=await openPage(t,{config:{slimMode:true},settings,builds:names.map(name=>savedBuild(name)),
    clientLog:logText(login(),enter('Clearfell Encampment'),levelUp('Hero',80)),answers:{
    'POST /api/build/chat':{...reply('Here are the two saves.'),actualExecutionMode:'solo_auto_council_off',
      nuanceDetected:true,councilRan:false,clarifyingQuestions:[{question:'What content?',quickReplies:['Bossing']}]},
  }});
  await page.receive('overlay:open-drawer',{tab:'ask'});
  await page.type('ask-input',question);
  await page.click('ask-send-btn');
  const sent=()=>page.sent('POST /api/build/chat');
  assert.deepEqual(page.sent('POST /api/ask'),[]);
  assert.deepEqual(sent()[0]?.savedBuildNames,names);
  const thread=()=>page.el('ask-chat-thread');
  await page.type('ask-input','Keep my draft.');
  await trusted(page,thread().querySelector('.coach-run-council-btn'));
  assert.equal(sent()[1]?.question,question);
  assert.equal(sent()[1].useCouncil,true);
  await trusted(page,thread().querySelector('.ask-coach-qr-btn'));
  assert.match(sent()[2]?.question,/ArdenVale vs\. NoraVale[\s\S]*Bossing/);
  assert.equal(page.el('ask-input').value,'Keep my draft.');
  assert.deepEqual(page.sent('POST /api/ask'),[]);
  for (const request of sent()) {
    assert.deepEqual(request.savedBuildNames,names);
    assert.ok(!request.build);
    assert.equal(request.webSearch,false);
  }
});

test('An explicit pair loads the saved version of the same-named active character without web search',async t=>{
  const catalog=['ArdenVale','NoraVale'];
  const hub=await makeHub(t,{catalog,extraSettings:{geminiSearchGrounding:true},savedSnapshot:characterName=>({
    ...build,characterName,stats:{combinedDps:characterName===catalog[0]?21000:9000}})});
  await hub.ask({question:'Compare the DPS of my saved builds ArdenVale vs NoraVale',
    build:{...build,characterName:catalog[0],stats:{},equipped:{}}});
  assert.deepEqual(hub.lookedUp,catalog);
  assert.match(promptOf(hub.calls.at(-1)),/ArdenVale: DPS 21000[\s\S]*NoraVale: DPS 9000/);
  assert.equal(hub.calls.at(-1).tools,undefined);
});

test('A measured ring raising Intelligence keeps the Spark summary, even with a pending Quick Skill',async t=>{
  const level='Raise Spark to level 18.';
  const own=structuredClone(workerBuild);
  own.skills[0].activeSkill.requirementsByLevel=[{level:18,reqInt:90,reqDex:0,reqStr:0,reqLevel:78}];
  own.skills.push({enabled:true,pendingNoteOnly:true,activeSkill:{name:'Rake',level:20}});
  const hub=await makeHub(t,{response:n=>n===1?{answer:'',simRequests:[ringRequest]}:{
    answer:ringPlan.answer+' '+level,recommendationSummary:level,changes:ringPlan.changes,simRequests:[]}});
  const question='What should I upgrade?';
  const first=await hub.ask({build:own,question});
  const proof=positiveRingProof();
  proof.after.int=95;
  const result=await hub.ask({build:own,question,simRound:1,isSimFollowup:true,simFollowupToken:first.simFollowupToken,
    simulationResults:[proof]});
  assert.equal(result.recommendationBlocked,false,JSON.stringify(result.verificationWarnings));
  assert.equal(result.recommendationSummary,level);
});

test('A named stats query overrides selected Spark and rejects mislabeled damage',async t=>{
  for (const [skill,measuredSkill,enabled,accepted] of [
    ['Arc','Arc',true,true],['Arc','Spark',true,false],['Arc','Spark',false,false],
    ['Skeletal Sniper','Skeletal Sniper Minion',true,true],['Explosive Shot','Load Explosive Shot',true,true],
  ]) {
    const query={kind:'query',queryType:'stats',label:skill+' DPS',query:skill};
    const responses=[{...reply('Calculating.'),simRequests:[query]},reply('Measured Arc.')];
    const calls=[];
    const page=await openHero(t,{subTab:'coach',settings,builds:[savedBuild('Hero',{build:{
      skills:[{index:1,enabled:true,activeSkill:{name:'Spark'}},{index:2,enabled,activeSkill:{name:skill}}]}})],
      answers:{'POST /api/build/chat':()=>responses.shift(),'pob:engine-query':payload=>{
        calls.push(payload);
        return {ok:true,queryType:'stats',measuredSkill,stats:{combinedDps:accepted?25000:11000}};
      }}});
    await ask(page,'How much damage does '+skill+' deal?');
    assert.deepEqual(calls.map(call=>call.exactSkill),enabled?[skill]:[]);
    assert.equal(page.sent('POST /api/build/chat').length,accepted?2:1);
    assert.doesNotMatch(page.text('build-coach-thread'),/11,?000/);
  }
});

test('Repeated saved labels read both snapshots and leave the active sheet out of the prompt',async t=>{
  const catalog=['ArdenVale','NoraVale'];
  const hub=await makeHub(t,{catalog,savedSnapshot:characterName=>({...build,characterName,
    stats:{combinedDps:characterName===catalog[0]?21000:9000}})});
  for (const join of ['to','with','vs','versus']) for (const active of [
    {skills:[],stats:{},equipped:{}},{stats:{combinedDps:99999}},
  ]) {
    const question='Compare my saved build ArdenVale '+join+' my saved build NoraVale';
    const result=await hub.ask({question,build:{...build,characterName:catalog[0],...active}});
    assert.notEqual(result.reason,'IMPORT_INCOMPLETE');
    assert.deepEqual(hub.lookedUp.splice(0),catalog);
    const prompt=promptOf(hub.calls.at(-1));
    assert.match(prompt,/ArdenVale: DPS 21000[\s\S]*NoraVale: DPS 9000/);
    assert.doesNotMatch(prompt,/99,?999/);
  }
});

test('A pending Quick Skill by itself fails import preflight before dispatch',async t=>{
  const hub=await makeHub(t);
  for (const endpoint of ['/api/build/chat','/api/build/ask','/api/build/advise']) {
    const response=await hub.post(endpoint,{question:'What should I improve?',build:{...build,level:82,
      skills:[{pendingNoteOnly:true,activeSkill:{name:'Spark'}}]}});
    assert.equal((await response.json()).reason,'IMPORT_INCOMPLETE');
  }
  assert.equal(hub.calls.length,0);
});

test('A saved-pair clarification drops the previous search request before provider dispatch',async t=>{
  const catalog=['ArdenVale','NoraVale'];
  const page=await openHero(t,{settings,builds:catalog.map(name=>savedBuild(name)),answers:{
    'POST /api/build/chat':{...reply('Which content?'),clarifyingQuestions:[{question:'Focus?',quickReplies:['Bossing']}]},
  }});
  await page.receive('overlay:open-drawer',{tab:'ask'});
  await page.type('ask-input','Compare my saved builds ArdenVale and NoraVale. Search the web for Spark.');
  await page.click('ask-send-btn');
  await trusted(page,page.el('ask-chat-thread').querySelector('.ask-coach-qr-btn'));
  const requests=page.sent('POST /api/build/chat');
  assert.equal(requests.length,2);
  assert.doesNotMatch(requests[1].question,/search the web/i);
  assert.match(requests[1].question,/Bossing/);
  const hub=await makeHub(t,{catalog,extraSettings:{geminiSearchGrounding:true}});
  for (const body of requests) assert.equal((await hub.post('/api/build/chat',body)).status,200);
  assert.ok(hub.calls[0].tools?.some(tool=>tool.google_search));
  assert.equal(hub.calls[1].tools,undefined);
});

test('A characterless Local Agent reply replaces the pending comparison with Coach controls',async t=>{
  const page=await openHero(t,{settings:{aiMode:'agent-inbox',checkLocalKbFirst:false,agentInboxDir:agentFolder(t)},
    builds:['ArdenVale','NoraVale'].map(name=>savedBuild(name))});
  await page.receive('overlay:open-drawer',{tab:'ask'});
  await page.type('ask-input','Compare my saved builds ArdenVale and NoraVale');
  await page.click('ask-send-btn');
  const inbox=page.app.agentInbox;
  const [question]=inbox.listQuestions({feature:'buildCoach'});
  assert.equal(question?.buildCard,'Saved Build Comparison');
  assert.match(page.text('ask-chat-thread'),/Waiting for your local agent/i);
  await agentReplies(page,()=>inbox.recordAnswer(question.id,{answer:'Check the two saves.',agentName:'Local'}));
  const thread=page.el('ask-chat-thread');
  assert.doesNotMatch(page.text('ask-chat-thread'),/Waiting for your local agent/i);
  assert.equal(page.text('ask-chat-thread').split('Check the two saves.').length,2);
  await trusted(page,thread.querySelector('.coach-correct-btn'));
  await trusted(page,byText(page,'Flag wrong advice (save redacted report)'));
  assert.match(page.text('ask-chat-thread'),/Copy redacted report/);
});

test('A swap in the summary or a question invalidates the gem waiver in the main response',async t=>{
  const swap='Replace The Vertex with a rare helmet.', gem='Raise Elemental Weakness to level 18.';
  const responses=[{answer:gem,recommendationSummary:swap},{answer:gem,clarifyingQuestions:[{question:swap.slice(0,-1)+'?'}]},
    {answer:swap,recommendationSummary:gem},{answer:swap,clarifyingQuestions:[{question:gem}]}];
  const hub=await makeHub(t,{response:n=>responses[n-1]});
  const own={...build,level:82,stats:{int:110,dex:100,str:80},skills:[rc13Curse(78,137)],
    equipped:{Helmet:{name:'The Vertex',mods:['Skill Gems have no Attribute Requirements']}}};
  for (const response of responses) {
    const result=await hub.ask({question:'What should I change?',build:own});
    assert.ok(result.verificationWarnings.some(w=>w.code==='gem_attribute_shortfall' && w.required===137 && w.available===110),
      JSON.stringify({response,warnings:result.verificationWarnings}));
  }
});

test('Direct saved comparisons ignore active simulations, and a missing save never selects the active character',async t=>{
  const catalog=['ArdenVale','NoraVale'];
  const question='Which of my saved builds has more DPS, ArdenVale or NoraVale?';
  const simRequests=[{kind:'query',queryType:'stats',label:'Check damage'}];
  const hub=await makeHub(t,{catalog,response:{answer:'Compare the saved damage.',simRequests},
    savedSnapshot:characterName=>({...build,characterName,stats:{combinedDps:characterName===catalog[0]?21111:9111}})});
  for (const q of [question,'Compare my saved builds ArdenVale and NoraVale','Is ArdenVale or NoraVale stronger?']) {
    const res=await hub.ask({question:q,build:{...build,characterName:'Hero',stats:{combinedDps:99999}},pobEngineAvailable:true,
      history:[{role:'user',text:'private Hero data'}],simulationResults:[{kind:'query',queryType:'stats',ok:true,stats:{combinedDps:99999}}]});
    assert.deepEqual(res.simRequests,[]);
    assert.ok(!res.simFollowupToken);
    const prompt=promptOf(hub.calls.at(-1));
    assert.match(prompt,/\[Saved Build Comparison\][\s\S]*ArdenVale vs NoraVale/);
    assert.doesNotMatch(prompt,/99999|private Hero data|Local PoB2 Engine AVAILABLE/);
  }
  const missing=await hub.ask({question:'Compare my saved builds ArdenVale and NoraVal'});
  assert.match(missing.answer,/NoraVal was not found in saved builds/);
  assert.equal(hub.calls.length,3);
  assert.equal(hub.lookedUp.length,6);
});

test('A simulation-only answer with no engine or no active character has a visible fallback',async t=>{
  for (const key of ['simRequests','simulationRequests']) {
    const hub=await makeHub(t,{catalog:['ArdenVale','NoraVale'],response:{[key]:[{kind:'query',queryType:'stats',label:'Check stats'}]}});
    for (const body of [{question:'Compare my saved builds ArdenVale and NoraVale',build:null},
      {question:'How much life?',pobEngineAvailable:false}]) {
      const response=await hub.ask(body);
      assert.deepEqual(response.simRequests,[]);
      assert.ok(!response.simFollowupToken);
      assert.match(response.answer,/Local PoB2/);
    }
  }
});

test('The Bossing quick reply on a saved comparison keeps both saves and leaves Hero balanced',async t=>{
  const names=['ArdenVale','NoraVale'];
  const page=await openHero(t,{subTab:'coach',settings,builds:['Hero',...names].map(n=>savedBuild(n)),
    answers:{'POST /api/build/chat':{...reply('Which content?'),
      simRequests:[{kind:'query',queryType:'stats',label:'Damage'}],playstylePatch:{farmingGoal:'bossing'},
      clarifyingQuestions:[{question:'Focus?',profileKey:'farmingGoal',quickReplies:['Bossing']}]}}});
  await ask(page,'Compare my saved builds ArdenVale and NoraVale');
  await trusted(page,page.el('build-coach-thread').querySelector('.coach-qr-btn'));
  const requests=page.sent('POST /api/build/chat');
  assert.equal(requests.length,2);
  assert.match(requests[1].question,/ArdenVale vs\. NoraVale[\s\S]*Bossing/);
  for (const request of requests) {
    assert.deepEqual(request.savedBuildNames,names);
    assert.equal(request.pobEngineAvailable,false);
    assert.ok(!request.build && !request.characterMemory);
  }
  assert.equal(page.app.pobBridge.loadCharacterMemory('Hero').playstyle.farmingGoal,'balanced');
  assert.deepEqual(page.sent('pob:engine-query'),[]);
  assert.doesNotMatch(page.text('build-coach-thread'),/Verified in local PoB2/);
});

test('A missing query cannot return Spark, and an enabled duplicate Comet is measured in either order',async t=>{
  for (const copies of [[],[true,false],[false,true]]) {
    const skills=[{index:1,activeSkill:{name:'Spark'}}];
    if (copies.length) skills.push({index:2,activeSkill:{name:'Cast on Critical'},triggeredSkills:['Comet'],
      gems:copies.map(enabled=>({name:'Comet',enabled}))});
    const query=copies.length?'Cast on Critical → Comet':'Arc';
    const replies=[{...reply('Checking.'),simRequests:[{kind:'query',queryType:'stats',label:'Damage',query}]},reply('Measured.')];
    const calls=[];
    const page=await openHero(t,{subTab:'coach',settings,builds:[savedBuild('Hero',{build:{skills}})],answers:{
      'POST /api/build/chat':()=>replies.shift(),'pob:engine-query':request=>{
        calls.push(request.exactSkill);
        return {ok:true,queryType:'stats',measuredSkill:'Comet (CoC)',stats:{combinedDps:22222}};
      }}});
    await ask(page,'Check damage.');
    assert.deepEqual(calls,copies.length?[query]:[]);
    assert.equal(page.sent('POST /api/build/chat').length,copies.length?2:1);
  }
});

test('Partial import shows missing character card stats as dashes and real zero resistance',async t=>{
  const stats={life:2500,fireRes:0,coldRes:null,lightningRes:null,chaosRes:null,totalEhp:null,spirit:null,combinedDps:null};
  const page=await openHero(t,{builds:[savedBuild('Hero',{build:{stats,liveResAdjusted:true}})]});
  const card=page.el('build-char-summary').textContent;
  for (const field of ['Cold','Light','Chaos','Effective HP','Spirit:','Unbuffed DPS'])
    assert.match(card,new RegExp(field+'\\s*—'),card);
  assert.match(card,/Fire\s*0%/);
});

test('Missing singular saves and destination-free active refusals never reach the provider',async t=>{
  const hub=await makeHub(t,{catalog:['ArdenVale','NoraVale']});
  for (const question of ['Compare my saved build ArdenVale with my saved build NoraVal',
    'Compare saved build ArdenVal against saved build NoraVale','Compare the saved build ArdenVal and the saved build NoraVal']) {
    const result=await hub.ask({question});
    assert.equal(result.reason,'SAVED_BUILD_NOT_FOUND');
    assert.match(result.answer,/was not found in saved builds/);
  }
  const q='Compare my saved builds ArdenVale and NoraVale. Do not send my active build.';
  assert.equal((await hub.ask({question:q})).localOnly,true);
  assert.deepEqual(hub.lookedUp,[]);
  assert.deepEqual(hub.calls,[]);
  await hub.ask({question:'Which saved build has more DPS, ArdenVale or NoraVale?'});
  assert.match(promptOf(hub.calls[0]),/ArdenVale vs NoraVale/);
  assert.doesNotMatch(promptOf(hub.calls[0]),/Character: Hero/);
});

test('Slim Ask routes unresolved saved pairs to Coach without an active build',async t=>{
  const page=await openPage(t,{config:{slimMode:true},settings,builds:['ArdenVale','NoraVale'].map(n=>savedBuild(n)),
    answers:{'POST /api/build/chat':reply('NoraVal was not found in saved builds.')}});
  await page.receive('overlay:open-drawer',{tab:'ask'});
  for (const [question,names] of [['Compare my saved builds ArdenVale and NoraVal',['ArdenVale']],
    ['Compare saved build ArdenVal with saved build NoraVale',['NoraVale']],
    ['Compare my saved build ArdenVal to my saved build NoraVal',[]]]) {
    await page.type('ask-input',question);
    await page.click('ask-send-btn');
    const latest=page.sent('POST /api/build/chat').at(-1);
    assert.equal(latest?.question,question);
    assert.deepEqual(latest.savedBuildNames,names);
    assert.ok(!latest.build && !latest.characterMemory);
    assert.match(page.text('ask-chat-thread'),/not found in saved builds/);
  }
  assert.deepEqual(page.sent('POST /api/ask'),[]);
});

test('Ask uses the same live Council selection as Coach and blocks active-build refusals',async t=>{
  const page=await openHero(t,{subTab:'coach',settings,builds:['Hero','ArdenVale','NoraVale'].map(n=>savedBuild(n)),
    answers:{'POST /api/build/chat':reply('Here is the comparison.')}});
  const q='Which saved build has more DPS, ArdenVale or NoraVale?';
  const sent=()=>page.sent('POST /api/build/chat');
  await ask(page,q+' Do not send my active build.');
  assert.deepEqual(sent(),[]);
  page.el('build-council-enabled-chk').checked=true;
  page.el('build-council-count-select').value='2';
  page.el('build-council-arbiter-select').value='1';
  await ask(page,'Check my gear.');
  await page.receive('overlay:open-drawer',{tab:'ask'});
  await page.type('ask-input',q);
  await page.click('ask-send-btn');
  const [ordinary,pair]=sent();
  assert.equal(pair?.useCouncil,true);
  assert.equal(pair.councilSlotCount,2);
  assert.ok(pair.councilSlots.length>=2);
  for (const field of ['useCouncil','councilSlotCount','councilArbiterSlotIndex','councilSlots'])
    assert.deepEqual(pair[field],ordinary[field],field);
  assert.deepEqual(pair.savedBuildNames,['ArdenVale','NoraVale']);
  assert.ok(!pair.build && !pair.characterMemory);
  assert.deepEqual(page.sent('POST /api/ask'),[]);
});

test('Saved comparison corrections require exactly one named save and never change Hero habits',async t=>{
  const page=await openHero(t,{subTab:'coach',settings,builds:['Hero','ArdenVale','NoraVale'].map(n=>savedBuild(n)),
    answers:{'POST /api/build/chat':reply('Compare the two builds.')}});
  await ask(page,'Compare my saved build ArdenVale with my saved build NoraVale');
  await trusted(page,byText(page,'Correct this'));
  await trusted(page,byText(page,'Remember my playstyle (this character)'));
  const save=async text=>{
    page.all('.coach-correction-fields textarea')[0].value=text;
    await trusted(page,byText(page,'Save for this character'));
  };
  const habits=name=>page.app.pobBridge.loadCharacterMemory(name).habitNotes || [];
  for (const text of ['I only play for bossing','I play ArdenVale and NoraVale']) {
    await save(text);
    assert.match(page.text('build-coach-thread'),/Name exactly one/);
    for (const name of ['Hero','ArdenVale','NoraVale']) assert.deepEqual(habits(name),[]);
  }
  const reason='I play ArdenVale only for bossing';
  await save(reason);
  assert.equal(habits('ArdenVale').find(row=>row.status==='active')?.rationale,reason);
  assert.deepEqual(habits('Hero'),[]);
  assert.deepEqual(habits('NoraVale'),[]);
});
