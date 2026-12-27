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
function fixtureUi(api){
  const section=new Node('section'),screen=new Node('div'),msg=new Node('p');
  const nodes={'tab-trade-adviser':section,'trade-adviser-screen':screen,'trade-adviser-status':msg};
  const document={getElementById:id=>nodes[id],createElement:t=>new Node(t)};
  const window={};
  vm.runInNewContext(app,{window});
  const controller=window.createTradeAdviser({document,api,getLeague:()=>lg,now:()=>now});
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
