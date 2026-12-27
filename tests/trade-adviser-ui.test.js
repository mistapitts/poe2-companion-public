'use strict';

require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {createTradeAdviserService}=require('../overlay/exchange/trade-adviser-service');
const {finishedHour}=require('../hub/ggg-exchange-history');
const app=fs.readFileSync(path.join(__dirname,'../overlay/renderer/trade-adviser.js'),'utf8');
const now=Date.UTC(2026,11,27,18,6);
const hour=finishedHour(now),lg='Conquerors of Wraeclast',omen='omen-of-whittling';
const iso=x=>new Date(x).toISOString();
const item={id:omen,name:'Omen of Whittling',busiestCurrency:'divine',
  totalHourlyDivVol12h:65000,totalHourlyDivVol24h:65000,p90HourlyMovePct:3,
  pairs:{divine:{price:3.79,units:9000,hourlyDivVol:63000},chaos:{price:94,units:5000,hourlyDivVol:23000},
    exalted:{price:1165,units:200,hourlyDivVol:600}}};
const show=()=>{
  return {schemaVersion:1,source:'ggg-exchange-history',league:lg,hour,hourIso:iso((hour+3600)*1000),
    nextUpdateUtc:iso((hour+7200)*1000),dataAgeHours:.1,marketStats:{liquidItemCount:44,paperGapCount:9},
    leagueContext:{leagueDays:17},patchGuard:{active:false},divineRates:{exPerDiv:373,chaosPerDiv:25,exDrift7dPct:-17},
    items:[item]};
};
function profile(t){
  const userData=fs.mkdtempSync(path.join(os.tmpdir(),'trade-adviser-fixture-'));
  t.after(()=>fs.rmSync(userData,{recursive:true,force:true}));
  let price=show(),closes=0;
  const service=createTradeAdviserService({userData,now:()=>now,createClient:()=>({
    getDigest:async()=>({ok:true,digest:price}),close(){closes++;},
  })});
  t.after(()=>service.close());
  return {service,userData,set:d=>{price=d;},closes:()=>closes};
}
const buy=(service,side='sell')=>service.adviseTrade({league:lg,side,item:omen,qty:5,manualAction:true});
const sale={side:'sell',item:omen,qty:5,payCurrency:omen,payAmount:5,receiveCurrency:'divine',receiveAmount:19};
test('service gives checked Sell/Buy/Loot results and records each strong card locally',async t=>{
  const {service,userData}=profile(t);
  assert.equal((await service.getDigest({league:lg})).catalog[0].id,omen);
  const sell=await buy(service),purchase=await buy(service,'buy');
  assert.equal(sell.best.ratio,'5 for 19 Divine');assert.equal(purchase.best.currency,'exalted');
  assert.equal(purchase.best.gold.known,false);
  const loot=await service.adviseLootBatch({league:lg,manualAction:true,rawText:'5x Omen of Whittling'});
  assert.equal(loot.listable.length,1);
  const audit=fs.readFileSync(path.join(userData,'exchange-call-audit.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(audit.length,3);assert.equal(audit[0].call.id,sell.callId);
  assert.match(service.explainDeterministic({callId:sell.callId}).text,/5 for 19 Divine/);
  assert.equal((await service.parseQuery({league:lg,rawText:'sell 5 Omen of Whittling'})).query.itemId,omen);
  assert.deepEqual((await service.getOpportunities({league:lg,enableFlips:true})).opportunities,[]);
});
test('service saves Gold and holdings only explicitly, reloads local files and shows exits',async t=>{
  const {service,userData,set,closes}=profile(t);
  assert.throws(()=>service.setGoldFee({item:omen,feePerUnit:215}));
  assert.equal(service.setGoldFee({item:omen,feePerUnit:215,manualAction:true}).fee.feePerUnit,215);
  assert.equal((await buy(service,'buy')).best.gold.gold,1075);
  await service.getDigest({league:lg});
  const saved=service.saveHolding({league:lg,item:omen,holdUntil:iso(now-1000),manualAction:true});
  assert.equal(saved.rows.length,1);
  set({...show(),patchGuard:{active:true,pausedUntilIso:iso(now+3600000)}});
  const alert=(await service.evaluateHoldings({league:lg})).alerts[0];
  assert.ok(alert.reasons.some(w=>w.code==='EXPIRED'));assert.ok(alert.reasons.some(w=>w.code==='PATCH'));
  const fresh=createTradeAdviserService({userData,now:()=>now,createClient:()=>assert.fail('reading local records must not fetch')});
  t.after(()=>fresh.close());
  assert.equal(fresh.listGoldFees().fees.find(f=>f.id===omen).feePerUnit,215);
  assert.equal(fresh.listHoldings().rows[0].id,saved.rows[0].id);
  assert.equal(service.removeHolding({id:saved.rows[0].id,manualAction:true}).rows.length,0);
  service.close();assert.equal(closes(),1);assert.equal((await service.getDigest({league:lg})).ok,false);
});
test('manual log/export never submits a trade and reaches 100 synthetic fill records',async t=>{
  const {service}=profile(t);
  const card=await buy(service);
  const first=service.logOrder({...sale,callId:card.callId,notes:'=fixture note',manualAction:true});
  assert.equal(first.order.advisedRatio,card.best.ratio);
  for(let i=0;i<100;i++){
    const row=i===0?first:service.logOrder({...sale,manualAction:true});
    service.updateOrderStatus({id:row.order.id,status:'filled',filledQty:5,goldCharged:15200,manualAction:true});
  }
  const stats=service.getStats().stats;
  assert.deepEqual(stats.calibrationProgress,{completedFills:100,target:100,pct:100});
  assert.equal(stats.totalGoldSpent,1520000);
  assert.equal(JSON.parse(service.exportFillLog({format:'json',manualAction:true}).text).length,100);
  assert.match(service.exportFillLog({format:'csv',manualAction:true}).text,/"'=fixture note"/);
});
test('optional Public mode remains credential-free and price-check-only; browser-only never dispatches',async t=>{
  const {userData}=profile(t);
  const calls=[];
  let allowed=false;
  const service=createTradeAdviserService({userData,now:()=>now,networkAllowed:()=>allowed,
    createClient:options=>({getDigest:async()=>{
      calls.push(options.mode);
      assert.deepEqual(Object.keys(options).sort(),options.mode==='custom'?
        ['canDispatch','customUrl','mode','now','userData']:['canDispatch','mode','now','userData']);
      return {ok:true,digest:show()};
    },close(){}})});
  t.after(()=>service.close());
  assert.equal((await service.getDigest({league:lg})).ok,false);
  assert.deepEqual(calls,[]);
  allowed=true;
  assert.equal((await service.getDigest({league:lg})).ok,true);
  assert.deepEqual(calls,['standalone']);
  service.savePrefs({manualAction:true,sourceMode:'custom',customDigestUrl:'https://prices.example.org/digest'});
  const row=await buy(service);
  assert.equal(row.strong,false);
  assert.ok(row.warnings.some(w=>w.code==='EXTERNAL_DIGEST'));
  assert.deepEqual(calls,['standalone','custom']);
});
class Node {
  constructor(tag){this.tagName=tag;this.children=[];this.attrs={};this.events={};this.value='';this.content='';
    this.classList={toggle:(name,value)=>{this.attrs[name]=value;}};}
  setAttribute(key,value){this.attrs[key]=value;}
  append(child){assert.ok(child instanceof Node);this.children.push(child);}
  replaceChildren(...kids){this.children=kids;}
  set textContent(x){this.content=String(x);this.children=[];}
  get textContent(){return [this.content,...this.children.map(x=>x.textContent)].filter(Boolean).join(' ');}
  addEventListener(name,fn){(this.events[name]??=[]).push(fn);}
  async fire(name){for(const fn of this.events[name]||[])await fn({target:this,preventDefault(){}});}
  querySelector(s){return all(this).find(n=>n.attrs[s.slice(1,-1)]!==undefined);}
  focus(){}
  set innerHTML(_){assert.fail('untrusted string entered markup');}
}
const all=node=>[node,...node.children.flatMap(all)];
function fixtureUi(api,{clock=()=>now,getLeague=()=>lg,timers={}}={}){
  const section=new Node('section'),screen=new Node('div'),msg=new Node('p');
  const nodes={'tab-trade-adviser':section,'trade-adviser-screen':screen,'trade-adviser-status':msg};
  const document={getElementById:id=>nodes[id],createElement:t=>new Node(t)};
  const window={};
  vm.runInNewContext(app,{window,...timers});
  const controller=window.createTradeAdviser({document,api,getLeague,now:clock});
  const click=(label)=>all(screen).find(n=>n.tagName==='button'&&n.textContent===label).fire('click');
  const field=async(label,value)=>{
    const labelNode=all(screen).find(n=>n.tagName==='label'&&n.content===label);
    labelNode.children[0].value=value;await labelNode.children[0].fire('input');
  };
  const submit=(label)=>{
    const form=all(screen).find(n=>n.tagName==='form'&&n.children.at(-1).textContent===label);
    return form.fire('submit');
  };
  controller.init();
  return {section,screen,msg,controller,click,field,submit,copy:window.POE2_TRADE_ADVISER_COPY};
}
test('DOM card is plain text, handles unknown Gold, and native forms disclose manual action',async()=>{
  const hostile='<img src=x onerror=alert(1)>';
  let requests=0;
  const ui=fixtureUi({getPrefs:async()=>({ok:true,prefs:{sourceMode:'standalone',risk:'careful',holdTime:'can_wait'}}),
    adviseTrade:async arg=>{requests++;assert.equal(arg.qty,5);
      return {ok:true,strong:true,side:'sell',requestedQty:5,item:{id:omen,name:hostile},best:{currency:'divine',
        itemQty:5,currencyAmount:19,ratio:'5 for 19 Divine',gold:{known:false}},
        options:[],warnings:[],callId:'fixture-call'};}});
  await ui.controller.onTabOpened();
  assert.equal(requests,0,'opening the tab must not issue trade advice');
  assert.match(ui.screen.textContent,/What do you want to do: Sell, Buy, or Check Market/);
  await ui.field('Exchange item','Omen of Whittling');await ui.field('Quantity','5');await ui.submit('Check sale');
  assert.match(ui.screen.textContent,/Ask for DIVINE.*5 for 19 Divine.*Gold fee: enter from game/);
  assert.ok(ui.screen.textContent.includes(hostile));assert.equal(all(ui.screen).some(x=>x.tagName==='img'),false);
  assert.match(ui.screen.textContent,/Log this order/);assert.ok(ui.screen.textContent.includes(ui.copy.check));
  ui.controller.onSlimModeChanged(true);assert.equal(ui.section.attrs['ta-slim'],true);
  ui.controller.onHidden();assert.equal(ui.screen.textContent,'');
});
test('market view preserves the flip-off warning and the log renders hostile notes as literal text',async()=>{
  const ui=fixtureUi({getPrefs:async()=>({ok:true,prefs:{}}),getDigest:async()=>({ok:true,catalog:[item],hourIso:show().hourIso}),
    getOpportunities:async()=>({ok:true,unavailable:false,checked:44,paperGapCount:9,hourIso:show().hourIso,nextUpdateUtc:show().nextUpdateUtc}),
    listHoldings:async()=>({ok:true,rows:[]}),evaluateHoldings:async()=>({ok:true,alerts:[]}),
    listOrders:async()=>({ok:true,orders:[{...sale,notes:'<script>fake</script>',status:'filled'}]}),
    getStats:async()=>({ok:true,stats:{calibrationProgress:{completedFills:2,target:100}}})});
  await ui.controller.onTabOpened();
  await ui.click('Check Market');assert.match(ui.screen.textContent,/No strong plays right now.*Flip calls stay off/);
  await ui.click('My Trade Log');assert.match(ui.screen.textContent,/2 \/ 100 logged fills/);
  assert.ok(ui.screen.textContent.includes('<script>fake</script>'));
  assert.equal(all(ui.screen).some(x=>x.tagName==='script'),false);
  assert.ok(ui.copy.footer.includes("isn't affiliated"));
});

const snapshotCard=(side='sell',id='fixture-card',name='Omen of Whittling',league=lg)=>({
  ok:true,side,requestedQty:5,item:{id:omen,name},league,callId:id,expiresAt:iso(now+300000),hourIso:show().hourIso,
  strong:true,best:{currency:'divine',itemQty:5,currencyAmount:19,ratio:'5 for 19 Divine',gold:{known:true,gold:15200}},
  options:[{currency:'divine',historicalUnitsPerItem:.002857,hourlyDivVol:9000}],warnings:[],
});
const typed=ui=>Promise.all([ui.field('Exchange item','Omen of Whittling'),ui.field('Quantity','5')]);
test('actual app league resolver prioritizes confirmed character and stale advice is erased on change',async()=>{
  const appSource=fs.readFileSync(path.join(__dirname,'../overlay/renderer/app.js'),'utf8');
  const start=appSource.indexOf('function getTradeAdviserLeague()');
  const end=appSource.indexOf('function renderAutoCharacterStrip()',start);
  const game={autoCharacter:{name:'MadeUp',league:lg,identityConfirmed:true,characterConfidence:'confirmed'},hubSettings:{poe2League:'Settings League'}};
  const gameLeague=vm.runInNewContext(appSource.slice(start,end)+'\ngetTradeAdviserLeague',{state:game});
  assert.equal(gameLeague(),lg);
  game.autoCharacter.league='HC '+lg;
  assert.equal(gameLeague(),'HC '+lg);
  const requests=[];
  const ui=fixtureUi({
    getPrefs:async()=>({ok:true,prefs:{}}),
    getDigest:async({league})=>{requests.push(league);return {ok:false};},
    adviseTrade:async({league,priceCheckOnly})=>league===lg?snapshotCard():
      {ok:true,league,side:'sell',requestedQty:5,item:{id:omen,name:'Omen of Whittling'},strong:false,
        summary:priceCheckOnly?'Historical prices only.':'Hardcore check only.',options:[],warnings:[]},
  },{getLeague:gameLeague});
  game.autoCharacter.league=lg;
  await ui.controller.onTabOpened();
  await typed(ui);await ui.submit('Check sale');
  assert.match(ui.screen.textContent,/Log this order/);
  game.autoCharacter.league='HC '+lg;
  await ui.controller.onLeagueChanged();
  assert.match(ui.screen.textContent,/League: HC Conquerors/);
  assert.doesNotMatch(ui.screen.textContent,/Log this order|5 for 19 Divine/);
  assert.deepEqual(requests,['HC '+lg]);
  game.autoCharacter.league='Standard';
  game.hubSettings=null;
  ui.controller.onHidden();await ui.controller.onTabOpened();
  assert.match(ui.screen.textContent,/League: Standard/);
  assert.deepEqual(requests,['HC '+lg,'Standard']);
  game.autoCharacter.identityConfirmed=false;game.autoCharacter.characterConfidence='candidate';game.autoCharacterUnverified=true;
  game.hubSettings={poe2League:'Settings League'};
  assert.equal(gameLeague(),'Settings League');
});
test('reopen keeps valid card and edited order draft, and a clock tick removes expired advice',async()=>{
  let at=now,callback=null;
  const ui=fixtureUi({
    getPrefs:async()=>({ok:true,prefs:{}}),adviseTrade:async()=>snapshotCard(),listOrders:async()=>({ok:true,orders:[]}),
  },{clock:()=>at,timers:{setTimeout(fn){callback=fn;return 1;},clearTimeout(){callback=null;}}});
  await ui.controller.onTabOpened();await typed(ui);await ui.submit('Check sale');
  ui.controller.onHidden();await ui.controller.onTabOpened();
  assert.match(ui.screen.textContent,/5 for 19 Divine/);
  await ui.click('Log this order');
  await ui.field('Local note (optional)','A draft I have not saved');
  ui.controller.onHidden();await ui.controller.onTabOpened();
  assert.equal(all(ui.screen).find(n=>n.tagName==='label'&&n.content==='Local note (optional)').children[0].value,'A draft I have not saved');
  at+=301000;assert.equal(typeof callback,'function');callback();
  assert.match(ui.msg.textContent,/expired/i);
  assert.equal(all(ui.screen).find(n=>n.tagName==='label'&&n.content==='Local note (optional)').children[0].value,'');
  await ui.click('Sell');assert.doesNotMatch(ui.screen.textContent,/Log this order|5 for 19 Divine/);
});
test('oldest open order stays editable ahead of completed history; cancelling preserves entered fill and Gold',async()=>{
  const oldest={...sale,id:'oldest',item:'Oldest open order',status:'open',filledQty:0};
  const recent=Array.from({length:205},(_,i)=>({...sale,id:'done-'+i,item:'Completed '+i,status:'filled'}));
  let outcome=null;
  const ui=fixtureUi({getPrefs:async()=>({ok:true,prefs:{}}),listOrders:async()=>({ok:true,orders:[oldest,...recent]}),
    updateOrderStatus:async value=>{outcome=value;return {ok:true};}});
  await ui.controller.onTabOpened();await ui.click('My Trade Log');
  assert.match(ui.screen.textContent,/Oldest open order/);
  assert.doesNotMatch(ui.screen.textContent,/Completed 0\b/);
  await ui.field('Number filled so far','2');await ui.field('Gold actually charged','210');
  await ui.click('Mark Cancelled');
  assert.equal(outcome.id,'oldest');assert.equal(outcome.status,'cancelled');
  assert.equal(outcome.filledQty,2);assert.equal(outcome.goldCharged,210);
  await ui.click('Show older completed');assert.match(ui.screen.textContent,/Completed 0\b/);
});
test('unknown Gold fee can be entered even when the Gold budget blocks every buy option',async t=>{
  const {service}=profile(t);
  service.savePrefs({goldBudget:50000,manualAction:true});
  const ui=fixtureUi({getPrefs:service.getPrefs,
    adviseTrade:input=>service.adviseTrade({...input,manualAction:true}),
    setGoldFee:(item,feePerUnit)=>service.setGoldFee({item,feePerUnit,manualAction:true})});
  await ui.controller.onTabOpened();await ui.click('Buy');await typed(ui);await ui.submit('Check purchase');
  assert.match(ui.screen.textContent,/Gold fee: enter from game/);
  assert.doesNotMatch(ui.screen.textContent,/Log this order/);
  await ui.field('Gold per unit received','215');await ui.submit('Save fee on this PC');await ui.submit('Check purchase');
  assert.match(ui.screen.textContent,/1,075 Gold/);
});
test('batch explanations are per call; tiny price comparisons stay non-zero',async()=>{
  const [a,b]=[snapshotCard('sell','first','First item'),snapshotCard('sell','second','Second item')];
  const ui=fixtureUi({getPrefs:async()=>({ok:true,prefs:{}}),
    adviseLootBatch:async()=>({ok:true,listable:[a,b],notWorthListing:[{item:{name:'Held rune'},reason:'Not available',
      warnings:[{text:'Some markets may be missing.'}]}]}),explainDeterministic:async id=>({ok:true,text:'Explanation for '+id})});
  await ui.controller.onTabOpened();await ui.click('Paste Loot Stack');
  await ui.field('Paste copied items or lines such as 5x Omen of Whittling','First item');
  await ui.submit('Check these items');
  assert.match(ui.screen.textContent,/0\.002857 per item/);
  assert.match(ui.screen.textContent,/Some markets may be missing/);
  await all(ui.screen).find(x=>x.tagName==='button'&&x.content==='Explain in plain words').fire('click');
  const cards=all(ui.screen).filter(x=>x.tagName==='section'&&x.children.some(y=>y.tagName==='h3'&&/SELL/.test(y.content)));
  assert.equal(cards.length,2);
  assert.match(cards[0].textContent,/Explanation for first/);
  assert.doesNotMatch(cards[1].textContent,/Explanation for first/);
});
test('a natural item price question is a comparison only and reopening preserves local holdings',async t=>{
  const {service,userData}=profile(t);
  await service.getDigest({league:lg});
  service.saveHolding({league:lg,item:omen,holdUntil:iso(now-1000),manualAction:true});
  const ui=fixtureUi({...service,adviseTrade:input=>service.adviseTrade({...input,manualAction:true})});
  await ui.controller.onTabOpened();
  await ui.field('Ask a quick question','Check the price of 5 Omen of Whittling');
  await ui.submit('Ask');
  assert.match(ui.screen.textContent,/Checked prices: 5 × Omen of Whittling/);
  assert.match(ui.screen.textContent,/Exit alert: Omen of Whittling/);
  assert.doesNotMatch(ui.screen.textContent,/Log this order/);
  assert.equal(fs.existsSync(path.join(userData,'exchange-call-audit.jsonl')),false,'comparison is not a recommendation');
  ui.controller.onHidden();await ui.controller.onTabOpened();
  assert.match(ui.screen.textContent,/My Holdings.*Omen of Whittling.*Exit alert/s);
});
test('a batch past the old 36-call limit stays loggable, but a call expires dynamically',async t=>{
  const {userData}=profile(t);
  let at=now;
  const rows=Array.from({length:120},(_,i)=>({...item,id:'fixture-'+i,name:'Fixture material '+i}));
  const service=createTradeAdviserService({userData,now:()=>at,createClient:()=>({
    getDigest:async()=>({ok:true,digest:{...show(),items:rows}}),close(){},
  })});
  t.after(()=>service.close());
  const result=await service.adviseLootBatch({league:lg,manualAction:true,rawText:rows.map(r=>'5x '+r.name).join('\n')});
  assert.equal(result.listable.length,120);
  const first=result.listable[0],last=result.listable.at(-1);
  assert.equal(service.logOrder({...sale,item:rows[0].id,payCurrency:rows[0].id,manualAction:true,callId:first.callId,league:lg}).ok,true);
  assert.equal((await service.getDigest({league:lg})).ok,true);
  const hold=service.saveHolding({league:lg,item:rows[0].id,holdUntil:iso(now+1),manualAction:true});
  assert.ok(hold.rows[0].initialGapPct>=10);
  at+=3*3600000;
  const stale=service.logOrder({...sale,item:rows[119].id,payCurrency:rows[119].id,manualAction:true,callId:last.callId,league:lg});
  assert.equal(stale.ok,false);assert.match(stale.error,/expired/i);
});

test('a mismatched league digest cannot become advice and local deadlines still show without data',async t=>{
  const {service,set}=profile(t);
  await service.getDigest({league:lg});
  assert.equal(service.saveHolding({league:lg,item:omen,holdUntil:iso(now-1),manualAction:true}).ok,true);
  assert.equal((await service.adviseTrade({side:'sell',item:omen,qty:5,league:'HC '+lg,manualAction:true})).ok,false);
  set(null);
  const result=await service.evaluateHoldings({league:lg});
  assert.equal(result.unavailable,true);
  assert.deepEqual(result.alerts[0].reasons.map(w=>w.code),['EXPIRED']);
});

const valueOf=(ui,label)=>all(ui.screen).find(n=>n.tagName==='label'&&n.content===label)?.children[0].value;
test('saved settings load after restart without overwriting unsaved edits or patch protection',async t=>{
  const {service,userData}=profile(t);
  const originals={currencyBudgetDiv:12,goldBudget:50000,holdTime:'today',risk:'balanced',
    sourceMode:'custom',customDigestUrl:'https://prices.example.org/digest',patchPausedUntilIso:iso(now+3600000)};
  service.savePrefs({...originals,manualAction:true});
  service.close();
  const restarted=createTradeAdviserService({userData,now:()=>now,createClient:()=>assert.fail('Settings never need a provider')});
  t.after(()=>restarted.close());
  const ui=fixtureUi({getPrefs:restarted.getPrefs,savePrefs:input=>restarted.savePrefs({...input,manualAction:true})});
  await ui.controller.onTabOpened();
  assert.equal(String(valueOf(ui,'Currency budget (Divine)')),'12');
  assert.equal(String(valueOf(ui,'Gold budget')),'50000');
  assert.equal(valueOf(ui,'Holding time'),'today');assert.equal(valueOf(ui,'Risk'),'balanced');
  assert.equal(valueOf(ui,'Price source'),'custom');assert.equal(valueOf(ui,'Public HTTPS feed address'),originals.customDigestUrl);
  assert.match(ui.screen.textContent,/Advice paused until/);
  await ui.field('Gold budget','60000');
  ui.controller.onHidden();await ui.controller.onTabOpened();
  assert.equal(String(valueOf(ui,'Gold budget')),'60000');
  await ui.click('Save settings');
  assert.deepEqual(restarted.getPrefs().prefs,{...originals,goldBudget:60000});
});
test('an edit made before saved prefs arrive merges only its own field',async()=>{
  let resolve,stored;
  const saved={currencyBudgetDiv:9,goldBudget:1000,holdTime:'today',risk:'balanced',patchPausedUntilIso:iso(now+600000)};
  const ui=fixtureUi({getPrefs:()=>new Promise(r=>{resolve=r;}),savePrefs:async patch=>{
    stored={...patch};return {ok:true,prefs:{...saved,...patch}};
  }});
  const opening=ui.controller.onTabOpened();
  await ui.field('Gold budget','1500');
  resolve({ok:true,prefs:saved});await opening;
  assert.equal(String(valueOf(ui,'Currency budget (Divine)')),'9');
  assert.equal(String(valueOf(ui,'Gold budget')),'1500');
  await ui.click('Save settings');
  assert.deepEqual(stored,{goldBudget:1500});
});
test('a new held price hour and an unavailable refresh clear old UI advice and service call references',async t=>{
  let at=Date.UTC(2026,11,27,18,59);
  const {userData}=profile(t);
  const digest=(override={})=>({...show(),hour:finishedHour(at),hourIso:iso((finishedHour(at)+3600)*1000),...override});
  let reply={ok:true,digest:digest()};
  const service=createTradeAdviserService({userData,now:()=>at,createClient:()=>({getDigest:async()=>reply,close(){}})});
  t.after(()=>service.close());
  const forUi=fixtureUi({getPrefs:service.getPrefs,getDigest:service.getDigest,
    adviseTrade:input=>service.adviseTrade({...input,manualAction:true})},{clock:()=>at});
  const initial=await buy(service);
  assert.ok(initial.callId);
  await forUi.controller.onTabOpened();await typed(forUi);await forUi.submit('Check sale');
  assert.match(forUi.screen.textContent,/Log this order/);
  at+=120000;
  reply={ok:true,digest:digest({possiblyTruncated:true,items:[{...item,spikeCooldownActive:true}]})};
  await forUi.click('Load exchange prices');
  assert.doesNotMatch(forUi.screen.textContent,/Log this order/);
  assert.match(forUi.msg.textContent,/click Check to refresh your recommendation/);
  assert.equal(String(valueOf(forUi,'Quantity')),'5','refresh retains inputs');
  assert.equal(service.logOrder({...sale,callId:initial.callId,manualAction:true,league:lg}).ok,false);
  await forUi.submit('Check sale');
  assert.match(forUi.screen.textContent,/feed limit/);
  assert.doesNotMatch(forUi.screen.textContent,/Log this order/);
  reply={ok:true,digest:digest()};
  await forUi.submit('Check sale');
  const before=await buy(service);
  assert.ok(before.callId);
  reply={ok:false,authDenied:true};
  await forUi.click('Load exchange prices');
  assert.doesNotMatch(forUi.screen.textContent,/Log this order/);
  assert.equal(service.logOrder({...sale,callId:before.callId,manualAction:true,league:lg}).ok,false);
});
test('a typed correction to item or direction detaches unrelated advice from the local order',async t=>{
  const {service}=profile(t);
  const card=await buy(service);
  const changed=service.logOrder({...sale,item:'Chaos Orb',payCurrency:'Chaos Orb',
    callId:card.callId,manualAction:true});
  assert.equal(changed.ok,true);assert.equal(changed.order.advisedCurrency,null);
  assert.equal(changed.order.advisedRatio,'');
  const reversed=service.logOrder({side:'buy',item:omen,qty:5,payCurrency:'divine',payAmount:19,
    receiveCurrency:omen,receiveAmount:5,callId:card.callId,manualAction:true});
  assert.equal(reversed.order.advisedRatio,'');
  const same=service.logOrder({...sale,callId:card.callId,manualAction:true});
  assert.equal(same.order.advisedRatio,card.best.ratio);
});
test('a saved Gold fee remains editable while it blocks a purchase',async t=>{
  const {service}=profile(t);
  service.savePrefs({goldBudget:1100,manualAction:true});
  service.setGoldFee({item:omen,feePerUnit:2150,manualAction:true});
  const ui=fixtureUi({getPrefs:service.getPrefs,
    adviseTrade:input=>service.adviseTrade({...input,manualAction:true}),
    setGoldFee:(item,feePerUnit)=>service.setGoldFee({item,feePerUnit,manualAction:true})});
  await ui.controller.onTabOpened();await ui.click('Buy');await typed(ui);await ui.submit('Check purchase');
  assert.match(ui.screen.textContent,/Edit fee/);assert.equal(valueOf(ui,'Gold per unit received'),'2150');
  assert.doesNotMatch(ui.screen.textContent,/Log this order/);
  await ui.field('Gold per unit received','215');await ui.submit('Save fee on this PC');await ui.submit('Check purchase');
  assert.match(ui.screen.textContent,/1,075 Gold/);
  assert.match(ui.screen.textContent,/Log this order/);
});
test('natural holdings questions keep the checked item, quantity and low-Gold advice',async t=>{
  const {service,userData}=profile(t);
  const ui=fixtureUi({...service,adviseTrade:input=>service.adviseTrade({...input,manualAction:true})});
  await ui.controller.onTabOpened();
  await ui.field('Ask a quick question','I have 5 Omen of Whittling and low Gold');
  await ui.submit('Ask');
  assert.match(ui.screen.textContent,/Checked prices: 5 × Omen of Whittling/);
  assert.match(ui.msg.textContent,/Low Gold/);
  assert.doesNotMatch(ui.screen.textContent,/Log this order/);
  assert.equal(fs.existsSync(path.join(userData,'exchange-call-audit.jsonl')),false);
});
test('same-hour digest update with new SPIKE hold clears stale advice and invalidates prior callId',async t=>{
  const {service,set}=profile(t);
  const ui=fixtureUi({...service,adviseTrade:input=>service.adviseTrade({...input,manualAction:true}),
    logOrder:input=>service.logOrder({...input,manualAction:true})});
  await ui.controller.onTabOpened();
  await typed(ui);await ui.submit('Check sale');
  assert.match(ui.screen.textContent,/Log this order/);
  const prior=await service.adviseTrade({league:lg,side:'sell',item:omen,qty:5,manualAction:true});
  assert.ok(prior.callId);
  set({...show(),items:[{...item,spikeCooldownActive:true,spikeCooldownUntilIso:iso(now+3600000)}]});
  await ui.click('Load exchange prices');
  assert.doesNotMatch(ui.screen.textContent,/Log this order/);
  assert.match(ui.msg.textContent,/Prices updated/);
  const blocked=service.logOrder({...sale,league:lg,callId:prior.callId,manualAction:true});
  assert.equal(blocked.ok,false);
});
test('failed natural question after digest change clears stale advice and detaches obsolete draft callId',async t=>{
  const {service,set}=profile(t);
  const ui=fixtureUi({...service,adviseTrade:input=>service.adviseTrade({...input,manualAction:true}),
    logOrder:input=>service.logOrder({...input,manualAction:true})});
  await ui.controller.onTabOpened();
  await typed(ui);await ui.submit('Check sale');
  assert.match(ui.screen.textContent,/Log this order/);
  set({...show(),items:[{...item,spikeCooldownActive:true,spikeCooldownUntilIso:iso(now+3600000)}]});
  await ui.field('Ask a quick question','what should I sell?');
  await ui.submit('Ask');
  assert.doesNotMatch(ui.screen.textContent,/Log this order/);
});
test('fallback digest preserves active prior SPIKE hold, marketStats changes digestKey, and corrupt gold-fee file never blocks order close',async t=>{
  const {service,userData,set}=profile(t);
  set({...show(),items:[{...item,spikeCooldownActive:true,spikeCooldownUntilIso:iso(now+3600000)}]});
  const first=await service.adviseTrade({league:lg,side:'sell',item:omen,qty:5,manualAction:true});
  assert.equal(first.strong,false);
  set({...show(),items:[{...item,spikeCooldownActive:false,spikeCooldownUntilIso:null}]});
  const second=await service.adviseTrade({league:lg,side:'sell',item:omen,qty:5,manualAction:true});
  assert.equal(second.strong,false);
  assert.ok(second.warnings.some(w=>w.code==='SPIKE'));
  const g1=await service.getDigest({league:lg});
  set({...show(),marketStats:{liquidItemCount:44,paperGapCount:9,lateLeagueShrinkActive:true}});
  const g2=await service.getDigest({league:lg});
  assert.notEqual(g1.digestKey,g2.digestKey);
  const logged=service.logOrder({...sale,league:lg,manualAction:true});
  assert.equal(logged.ok,true);
  fs.writeFileSync(path.join(userData,'exchange-gold-fees.json'),'{bad json');
  const closed=service.updateOrderStatus({id:logged.order.id,status:'cancelled',filledQty:0,manualAction:true});
  assert.equal(closed.ok,true);
  assert.equal(closed.order.status,'cancelled');
  // Active SPIKE hold persists across source switch, restart, and an intermediate hour missing the item
  const restarted=createTradeAdviserService({userData,now:()=>now,createClient:()=>({
    getDigest:async()=>({ok:true,digest:{...show(),items:[{...item,spikeCooldownActive:false,spikeCooldownUntilIso:null}]}}),
    close(){},
  })});
  t.after(()=>restarted.close());
  const afterRestart=await restarted.adviseTrade({league:lg,side:'sell',item:omen,qty:5,manualAction:true});
  assert.equal(afterRestart.strong,false);
  assert.ok(afterRestart.warnings.some(w=>w.code==='SPIKE'));
});
test('view switches during refresh, Gold fee save, and order save still clear stale state; patch pause runs during busy refresh; custom feeds never poison official holds',async t=>{
  const {userData}=profile(t);
  let releaseDigest,releaseFee,releaseLog;
  const customDigest={...show(),operatorUnverified:true,
    patchGuard:{active:true,pausedUntilIso:'2099-01-01T00:00:00.000Z',reason:'Custom pause'},
    items:[{...item,spikeCooldownActive:true,spikeCooldownUntilIso:'2099-01-01T00:00:00.000Z'}]};
  const service=createTradeAdviserService({userData,now:()=>now,createClient:({mode})=>({
    getDigest:async()=>({ok:true,digest:mode==='custom'?customDigest:show()}),close(){},
  })});
  t.after(()=>service.close());
  // Custom feed with 2099 pause/spike must never poison official feed after switch + restart
  service.savePrefs({sourceMode:'custom',customDigestUrl:'https://feed.example.org/digest',manualAction:true});
  assert.equal((await service.getDigest({league:lg})).ok,true);
  service.savePrefs({sourceMode:'standalone',customDigestUrl:null,manualAction:true});
  service.close();
  const cleanSvc=createTradeAdviserService({userData,now:()=>now,createClient:()=>({
    getDigest:async()=>({ok:true,digest:show()}),close(){},
  })});
  t.after(()=>cleanSvc.close());
  const officialAfterCustom=await cleanSvc.adviseTrade({league:lg,side:'sell',item:omen,qty:5,manualAction:true});
  assert.equal(officialAfterCustom.strong,true);

  // View switch during refresh still invalidates obsolete sell advice
  let digestWait=false;
  const ui=fixtureUi({
    getPrefs:cleanSvc.getPrefs,
    savePrefs:input=>cleanSvc.savePrefs({...input,manualAction:true}),
    getDigest:async input=>digestWait?new Promise(r=>{releaseDigest=()=>r({ok:true,hour:finishedHour(now)+3600,digestKey:'spike-key',catalog:[]});}):cleanSvc.getDigest(input),
    adviseTrade:input=>cleanSvc.adviseTrade({...input,manualAction:true}),
    setGoldFee:async(target,fee)=>new Promise(r=>{releaseFee=()=>r(cleanSvc.setGoldFee({item:target,feePerUnit:fee,manualAction:true}));}),
    logOrder:async input=>new Promise(r=>{releaseLog=()=>r(cleanSvc.logOrder({...input,manualAction:true}));}),
    listOrders:cleanSvc.listOrders,getStats:cleanSvc.getStats,getOpportunities:cleanSvc.getOpportunities,
    listHoldings:cleanSvc.listHoldings,evaluateHoldings:cleanSvc.evaluateHoldings,
  },{clock:()=>now});
  await ui.controller.onTabOpened();
  await typed(ui);await ui.submit('Check sale');
  assert.match(ui.screen.textContent,/Log this order/);
  digestWait=true;
  const marketSwitch=ui.click('Check Market');
  await ui.click('Sell');
  releaseDigest();await marketSwitch;
  assert.doesNotMatch(ui.screen.textContent,/Log this order/);

  // Patch pause button works even while Load exchange prices is in flight
  const busyRefresh=ui.click('Load exchange prices');
  await ui.click('Game patched today: pause advice 24h');
  assert.ok(cleanSvc.getPrefs().prefs.patchPausedUntilIso);
  releaseDigest();await busyRefresh;
  cleanSvc.savePrefs({patchPausedUntilIso:null,goldBudget:100000,manualAction:true});
  cleanSvc.setGoldFee({item:'divine',feePerUnit:50000,manualAction:true});
  digestWait=false;
  await ui.controller.onTabOpened();
  await typed(ui);await ui.submit('Check sale');
  // Blocked Divine fee remains editable even when Chaos is still affordable
  assert.match(ui.screen.textContent,/Edit Divine fee/);
  // Switching views during Gold fee save still clears obsolete advice
  const feeSave=ui.submit('Save fee on this PC');
  await ui.click('Buy');
  releaseFee();await feeSave;
  await ui.click('Sell');
  assert.doesNotMatch(ui.screen.textContent,/Log this order/);
  // Switching views during order save still clears orderDraft (no duplicate submit)
  cleanSvc.setGoldFee({item:'divine',feePerUnit:800,manualAction:true});
  await typed(ui);await ui.submit('Check sale');
  await ui.click('Log this order');
  const orderSave=ui.submit('Save placed order');
  await ui.click('Sell');
  releaseLog();await orderSave;
  await ui.click('My Trade Log');
  assert.equal(valueOf(ui,'Item'),'');
});
