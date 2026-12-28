'use strict';
require('./helpers/isolated-env');

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createLocalHubServer}=require('../hub/server');
const {councilNeedsNuance}=require('../hub/ai');
const {openHero,savedBuild,pobXml}=require('./helpers/renderer-page');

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

async function makeHub(t,{response=sampleAnswer,catalog=[savedName],extraSettings={}}={}) {
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'poe2-coach-wire-fixture-'));
  const token='fixture-loopback-only';
  const lookedUp=[];
  const calls=[];
  const {server}=createLocalHubServer({
    dataDir,localAuthToken:token,watchAnswers:false,isLegalAccepted:()=>true,
    pobService:{
      listCoachSavedBuilds:()=>catalog,
      readCoachSavedBuild:name=>{
        lookedUp.push(name);
        return {...build,characterName:name,rawXml:privateFixture,privateUrl:'https://example.test/'+privateFixture,
          equipped:{...build.equipped,'Weapon 1':{name:'Fixture Spear',explicitMods:['212% increased Physical Damage']}}};
      },
      getCharacterSnapshot:()=>assert.fail('An automatic comparison must not call the ordinary loader'),
    },
    fetchImpl:async(url,init={})=>{
      assert.match(String(url),/^https:\/\/generativelanguage\.googleapis\.com\//,'No provider except the synthetic model fixture');
      const body=JSON.parse(init.body || '{}');
      calls.push(body);
      return new Response(JSON.stringify({candidates:[{content:{parts:[{text:JSON.stringify(response)}]},finishReason:'STOP'}]}),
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
  return {calls,lookedUp,post,ask};
}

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
  await hub.ask({question:'Check official patch notes for the current curse rules.'});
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
