'use strict';

require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {CORE_FEES}=require('../overlay/exchange/gold-fees');
const {adviseTrade,getOpportunities,FLIP_LIST_ENABLED,CHECK,GGG_NOTICE}=require('../hub/hideout-guru-engine');
const {parseNaturalQuery,verifyAiExplanation}=require('../hub/hideout-guru-ai-guard');
const {ExchangeArchive}=require('../hub/exchange-archive');
const {finishedHour,extractExchangeHourSummary}=require('../hub/ggg-exchange-history');
const {IPC_NAMES,registerTradeAdviserIpc}=require('../overlay/exchange/trade-adviser-service');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8').replace(/\r\n/g,'\n');
const files=['hub/exchange-archive.js','hub/ggg-exchange-history.js','hub/hideout-guru-engine.js','hub/hideout-guru-ai-guard.js',
  ...fs.readdirSync(path.join(__dirname,'../overlay/exchange')).filter(x=>x.endsWith('.js')).map(x=>'overlay/exchange/'+x),
  'overlay/renderer/trade-adviser.js','overlay/renderer/trade-adviser.css'];
const html=read('overlay/renderer/index.html');
const ui=read('overlay/renderer/trade-adviser.js');
const now=Date.UTC(2026,11,27,18,6);
const iso=t=>new Date(t).toISOString();
const league='Conquerors of Wraeclast';

test('Chapter 8 production code has no retired exchange sources, embedded addresses or fee tables',()=>{
  for(const file of files){
    const source=read(file);
    assert.doesNotMatch(source,/\b(?:poe\.ninja|poe2db\.tw)\b|\/api\/trade2/i,file);
    assert.doesNotMatch(source,/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i,file);
  }
  assert.deepEqual(CORE_FEES,{exalted:120,chaos:160,divine:800,annul:1000});
});

test('the four Review fixes keep real item counts, known league age, HC, and curly names',()=>{
  const hour=finishedHour(now);
  const markets=[
    {league,volume_traded:{divine:5,exalted:1800}},
    {league,volume_traded:{'atziris-impatience':2000,divine:4000}},
    {league,volume_traded:{'some-token':30,'other-token':15}},
    {league:'HC '+league,volume_traded:{divine:2,exalted:720}},
  ];
  const extracted=extractExchangeHourSummary(markets,league,hour);
  assert.equal(extracted.totalItemsChecked,extracted.items.length);
  const archive=new ExchangeArchive({now:()=>now});assert.ok(archive.ingest({hour,markets}));
  const digest=archive.buildDigest(league);
  assert.equal(digest.marketStats.totalItemsChecked,extracted.items.length);
  assert.equal(digest.leagueContext.leagueDays,16);
  assert.equal(archive.buildDigest(league,{leagueStartedAt:iso(now-1000)}).leagueContext.isEarlyLeague,true);
  assert.equal(archive.buildDigest(league,{leagueStartedAt:null}).leagueContext.leagueDays,null);
  assert.equal(archive.buildDigest('HC '+league).leagueContext.isHardcore,true);
  const checked=adviseTrade({digest,side:'sell',item:'Atziri\u2019s Impatience',qty:5,now});
  assert.equal(checked.item.id,'atziris-impatience');
});

test('eight held/caution cases and ninth manual-game reminder cannot turn a blocked call on',()=>{
  const item={id:'omen-of-whittling',name:'Omen of Whittling',pairs:{divine:{price:4,units:1000,hourlyDivVol:4000},
    exalted:{price:1200,units:1000,hourlyDivVol:3000}},totalHourlyDivVol12h:10000,totalHourlyDivVol24h:10000};
  const digest={schemaVersion:1,source:'ggg-exchange-history',league,hourIso:iso(now-3600000),
    leagueContext:{leagueDays:10},divineRates:{exPerDiv:350,exDrift7dPct:-18},patchGuard:{},items:[item]};
  const ask=(d,quantity=5)=>adviseTrade({digest:d,qty:quantity,side:'sell',item:item.id,settings:{risk:'balanced',enableFlips:true},now});
  const holds=[
    [{...digest,hourIso:iso(now-7200001)},'STALE'],
    [{...digest,items:[{...item,totalHourlyDivVol12h:99}]},'THIN'],
    [{...digest,items:[{...item,spikeCooldownUntilIso:iso(now+1000)}]},'SPIKE'],
    [{...digest,patchGuard:{active:true,pausedUntilIso:iso(now+1000)}},'PATCH'],
    [{...digest,league:'HC '+league},'HARDCORE'],
    [{...digest,leagueContext:{leagueDays:2}},'EARLY_LEAGUE'],
    [{...digest,possiblyTruncated:true},'TRUNCATED'],
  ];
  for(const [fixture,code] of holds){
    const row=ask(fixture);
    assert.equal(row.strong,false,code);assert.ok(row.warnings.some(w=>w.code===code),code);
    assert.equal(row.check,CHECK);assert.equal(row.gggNotice,GGG_NOTICE);
  }
  assert.equal(ask({...digest,league:'Standard'}).strong,false);
  assert.ok(ask(digest,10000).warnings.some(w=>w.code==='ORDER_CAP'));
  assert.ok(ask(digest).warnings.some(w=>w.code==='FALLING_CURRENCY'));
  assert.equal(FLIP_LIST_ENABLED,false);
  assert.deepEqual(getOpportunities({digest,settings:{flipsEnabled:true},completedFills:1000}).opportunities,[]);
});
test('AI-off parse, checked explanation fallback, and visible copy are local and plain',()=>{
  const item={id:'omen-of-whittling',name:'Omen of Whittling'};
  assert.deepEqual(parseNaturalQuery('sell 5 Omen of Whittling',[item]),{intent:'sell',itemId:item.id,qty:5});
  const facts={strong:true,side:'sell',item,best:{currency:'divine',itemQty:5,currencyAmount:19,gold:{known:false}}};
  const out=verifyAiExplanation('',facts,[item],{enabled:false});
  assert.match(out.text,/5 for 19 Divine/);
  assert.doesNotMatch(ui,/\b(?:arbitrage|sharpe|vwap|orderbook|alpha|guaranteed profit|divine per hour)\b/i);
  assert.ok(ui.includes(CHECK));assert.ok(html.includes(GGG_NOTICE));
  assert.doesNotMatch(ui,/\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/);
});

test('Trade Adviser has one isolated tab, view, and script hook',()=>{
  assert.equal((html.match(/\bdata-tab="trade-adviser"/g)||[]).length,1);
  assert.match(html,/<button class="tab-btn" data-tab="trade-adviser">[^<]*Trade Adviser<\/button>/);
  assert.equal((html.match(/\bid="tab-trade-adviser"/g)||[]).length,1);
  assert.equal((html.match(/<script src="trade-adviser\.js"><\/script>/g)||[]).length,1);
  const tab=html.match(/<section id="tab-trade-adviser" class="tab-view hidden" aria-label="Trade Adviser">[\s\S]*?<\/section>/)?.[0];
  assert.ok(tab);
  assert.match(tab,/<div id="trade-adviser-screen"><\/div>/);
  assert.match(tab,/<p id="trade-adviser-status" role="status" aria-live="polite"><\/p>/);
  assert.match(tab,/<link rel="stylesheet" href="trade-adviser\.css" \/>/);
  assert.ok(tab.includes(GGG_NOTICE));
  const outside=html.replace(tab,'');
  assert.doesNotMatch(outside,/\bid="trade-adviser-(?:screen|status)"|href="trade-adviser\.css"/);
  assert.ok(outside.indexOf('<script src="trade-adviser.js"></script>') > outside.lastIndexOf('</section>'));
});

test('IPC admits only enumerated methods from a trusted frame and explicit manual writes',async()=>{
  const handlers=new Map(),calls=[];
  registerTradeAdviserIpc({ipcMain:{handle(name,fn){handlers.set(name,fn);}},
    isTrusted:event=>event?.symbol==='fixture',getService:()=>({savePrefs(input){calls.push(input);return {ok:true};}})});
  assert.deepEqual([...handlers.keys()],IPC_NAMES.map(n=>'trade-adviser:'+n));
  const save=handlers.get('trade-adviser:savePrefs');
  assert.equal((await save({}, {manualAction:true})).ok,false);
  assert.equal((await save({symbol:'fixture'}, {sourceMode:'private'})).ok,false);
  assert.equal((await save({symbol:'fixture'}, {manualAction:true,prefs:{x:1}})).ok,false);
  assert.equal((await save({symbol:'fixture'}, {manualAction:true,risk:'careful'})).ok,true);
  assert.equal(calls.length,1);
  const preload=read('overlay/preload.js').split("exposeInMainWorld('poe2TradeAdviser'")[1];
  assert.equal((preload.match(/\binvoke\('trade-adviser:/g)||[]).length,IPC_NAMES.length);
  assert.doesNotMatch(preload,/\bpassphrase\b|authorization/i);
});

test('Public additions contain no private deployment or credential references, and build runs both hygiene gates',()=>{
  const foreign=new RegExp(['\\bsqua[d]\\b','onrende[r]\\.com','x-'+['squa','d','-passphrase'].join(''),
    ['squa','d','-empirical-weights'].join(''),'poe2-companion-release[s]',
    '[A-Z]:[\\\\/]+Users[\\\\/]'].join('|'),'i');
  for(const p of files)assert.doesNotMatch(read(p),foreign,p);
  const changedPieces=[
    read('overlay/preload.js').split("exposeInMainWorld('poe2TradeAdviser'")[1],
    read('overlay/main.js').match(/  const \{ createTradeAdviserService,[\s\S]*?(?=  craftOptimizer = new)/)?.[0],
    read('overlay/renderer/app.js').match(/  if \(typeof window\.createTradeAdviser[\s\S]*?(?=  if \(typeof window\.createGuidedCraftHelper)/)?.[0],
    html.match(/<section id="tab-trade-adviser"[\s\S]*?<\/section>/)?.[0],
  ];
  for(const part of changedPieces){assert.ok(part);assert.doesNotMatch(part,foreign);}
  assert.match(html,/<meta http-equiv="Content-Security-Policy" content="[^"]*script-src 'self';/);
  const dist=JSON.parse(read('package.json')).scripts['dist:win'];
  assert.match(dist,/^node --test tests\/craft-public-mit-hygiene\.test\.js tests\/hideout-guru-compliance\.test\.js &&/);
});
