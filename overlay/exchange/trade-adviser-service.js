'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {createExchangeClient,customDigestUrl}=require('./exchange-client');
const {createGoldFeeStore,goldItemId}=require('./gold-fees');
const {createFillLog}=require('./fill-log');
const {NO_DATA,leagueKey}=require('../../hub/exchange-archive');
const {adviseTrade,adviseLootBatch,getOpportunities,evaluateHoldings,resolveItem,holdingsGapPct,CHECK,GGG_NOTICE}=require('../../hub/hideout-guru-engine');
const {parseNaturalQuery,buildDeterministicTemplate}=require('../../hub/hideout-guru-ai-guard');

const LC='Conquerors of Wraeclast';
const MODES=new Set(['standalone','custom']);
const DEFAULT=Object.freeze({currencyBudgetDiv:null,goldBudget:null,holdTime:'can_wait',risk:'careful',
  patchPausedUntilIso:null,customDigestUrl:null,sourceMode:'standalone'});
const MUTATIONS=new Set(['savePrefs','setGoldFee','saveHolding','removeHolding','logOrder','updateOrderStatus','exportFillLog']);
const IPC_NAMES=Object.freeze(['getDigest','adviseTrade','adviseLootBatch','getOpportunities','parseQuery','explainDeterministic',
  'listGoldFees','setGoldFee','listHoldings','saveHolding','removeHolding','evaluateHoldings','logOrder','updateOrderStatus',
  'listOrders','getStats','exportFillLog','getPrefs','savePrefs']);
const FINISHING_MS=3600000;
const IO_LIMIT=384*1024;
const count=(v,max=1e9)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
const finite=(v,max=1e9)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=max;
const fields=(source,names)=>Object.fromEntries(names.filter(key=>Object.hasOwn(source,key)).map(key=>[key,source[key]]));
const words=(s,max)=>typeof s==='string'&&s.length<=max?s.trim():'';
const failed=(error=NO_DATA)=>({ok:false,error});
function manual(input){if(input?.manualAction!==true)throw new TypeError('Use the button in Trade Adviser for that change.');}
function parseIso(value){
  if(typeof value!=='string'||value.length>35)return null;
  const parsed=Date.parse(value);
  return Number.isFinite(parsed)?new Date(parsed).toISOString():null;
}
function normalizedPrefs(p){
  const stored=p&&typeof p==='object'&&!Array.isArray(p)?p:{};
  const url=customDigestUrl(stored.customDigestUrl);
  const mode=MODES.has(stored.sourceMode)?stored.sourceMode:DEFAULT.sourceMode;
  return {...DEFAULT,currencyBudgetDiv:finite(stored.currencyBudgetDiv)?stored.currencyBudgetDiv:null,
    goldBudget:count(stored.goldBudget,Number.MAX_SAFE_INTEGER)?stored.goldBudget:null,
    holdTime:stored.holdTime==='today'?'today':'can_wait',risk:stored.risk==='balanced'?'balanced':'careful',
    patchPausedUntilIso:parseIso(stored.patchPausedUntilIso),customDigestUrl:url?.href??null,
    sourceMode:mode};
}
function loadLocal(file,empty){
  try{
    const st=fs.lstatSync(file);
    if(!st.isFile()||st.size>IO_LIMIT)throw new Error('The local Trade Adviser file is unavailable.');
    const parsed=JSON.parse(fs.readFileSync(file,'utf8'));
    if(parsed.schema!==1)throw new Error('The local Trade Adviser file is unavailable.');
    return parsed;
  }catch(error){if(error.code==='ENOENT')return empty;throw error;}
}
function saveLocal(file,record){
  const data=JSON.stringify({schema:1,...record});
  if(Buffer.byteLength(data)>IO_LIMIT)throw new Error('The local Trade Adviser file is full.');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=file+'.'+randomUUID()+'.tmp';
  let made=false;
  try{
    const fd=fs.openSync(temp,'wx',0o600);made=true;
    try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    fs.renameSync(temp,file);
  }finally{if(made)try{fs.unlinkSync(temp);}catch{}}
}
function createTradeAdviserService({userData,networkAllowed=()=>true,createClient=createExchangeClient,now=Date.now}={}){
  if(!path.isAbsolute(userData||'')||/^(?:\\\\|\/\/)/.test(userData))throw new TypeError('Choose a local Trade Adviser folder.');
  const prefsFile=path.join(userData,'trade-adviser-prefs.json');
  const holdingsFile=path.join(userData,'exchange-holdings.json');
  const holdsFile=path.join(userData,'exchange-active-holds.json');
  const goldFees=createGoldFeeStore(path.join(userData,'exchange-gold-fees.json'),{now});
  const fillLog=createFillLog({userData,goldFees,now});
  const clients=new Map(),digests=new Map(),digestKeys=new Map(),explanations=new Map();
  function safeFeeList(){try{return goldFees.listKnownFees();}catch{return [];}}
  function digestFingerprint(mode,d){
    return createHash('sha256').update(JSON.stringify({
      mode,hour:d.hour,possiblyTruncated:d.possiblyTruncated===true,
      marketStats:d.marketStats??null,patchGuard:d.patchGuard??null,
      leagueContext:d.leagueContext??null,items:d.items,fees:safeFeeList(),
    })).digest('hex').slice(0,16);
  }
  function loadHolds(){
    try{
      const raw=loadLocal(holdsFile,{});
      return raw&&typeof raw.leagues==='object'&&!Array.isArray(raw.leagues)?raw.leagues:{};
    }catch{return {};}
  }
  function saveHolds(leagues){
    try{saveLocal(holdsFile,{leagues});}catch{}
  }
  function preserveActiveHolds(k,d,prior,fromMode){
    const t=now();
    const MAX_PATCH_MS=24*FINISHING_MS+10000;
    const MAX_SPIKE_MS=13*FINISHING_MS;
    const capIso=(iso,maxMs)=>{
      const ms=Date.parse(iso??'');
      if(!Number.isFinite(ms)||ms<=t)return null;
      return new Date(Math.min(ms,t+maxMs)).toISOString();
    };
    const trusted=fromMode!=='custom'&&d?.operatorUnverified!==true;
    const all=loadHolds();
    const bucket=all[k]&&typeof all[k]==='object'?{...all[k]}:{patchGuard:null,spikes:{}};
    const bPatchCapped=capIso(bucket.patchGuard?.pausedUntilIso,MAX_PATCH_MS);
    bucket.patchGuard=bPatchCapped?{...bucket.patchGuard,pausedUntilIso:bPatchCapped}:null;
    const spikes=bucket.spikes&&typeof bucket.spikes==='object'?{...bucket.spikes}:{};
    for(const [id,rec] of Object.entries(spikes)){
      const capped=capIso(rec?.until,MAX_SPIKE_MS);
      if(!capped)delete spikes[id];
      else spikes[id]={until:capped,direction:rec?.direction??null};
    }
    const absorb=(src)=>{
      if(!src||src.operatorUnverified===true)return;
      const pCapped=capIso(src.patchGuard?.pausedUntilIso,MAX_PATCH_MS);
      const bUntil=Date.parse(bucket.patchGuard?.pausedUntilIso??'');
      if(pCapped&&(!Number.isFinite(bUntil)||Date.parse(pCapped)>bUntil))
        bucket.patchGuard={...src.patchGuard,pausedUntilIso:pCapped};
      for(const it of (src.items||[])){
        const uCapped=capIso(it?.spikeCooldownUntilIso,MAX_SPIKE_MS);
        const cur=Date.parse(spikes[it?.id]?.until??'');
        if(it?.id&&uCapped&&(!Number.isFinite(cur)||Date.parse(uCapped)>cur))
          spikes[it.id]={until:uCapped,direction:it.spikeDirection??null};
      }
    };
    absorb(prior);
    if(trusted)absorb(d);
    const bPatch=Date.parse(bucket.patchGuard?.pausedUntilIso??'');
    const patchGuard=Number.isFinite(bPatch)&&bPatch>t?bucket.patchGuard:d.patchGuard;
    const items=(d.items||[]).map(item=>{
      const saved=spikes[item?.id];
      const savedUntil=Date.parse(saved?.until??'');
      const nextUntil=Date.parse(item?.spikeCooldownUntilIso??'');
      if(Number.isFinite(savedUntil)&&savedUntil>t&&(!Number.isFinite(nextUntil)||savedUntil>nextUntil)){
        return {...item,spikeCooldownActive:true,spikeCooldownUntilIso:saved.until,
          spikeDirection:saved.direction??item.spikeDirection??null};
      }
      return item;
    });
    if(trusted){
      bucket.spikes=spikes;
      all[k]=bucket;
      saveHolds(all);
    }
    return {...d,patchGuard,items};
  }
  let closed=false,sourceRevision=0;
  const prefs=()=>normalizedPrefs(loadLocal(prefsFile,{}).prefs);
  function getPrefs(){return {ok:true,prefs:prefs()};}
  function closeClients(){
    sourceRevision++;
    for(const v of clients.values())v.client.close?.();
    clients.clear();digests.clear();digestKeys.clear();explanations.clear();
  }
  function savePrefs(input={}){
    manual(input);
    const current=prefs();
    const own=fields(input,Object.keys(DEFAULT));
    if(Object.hasOwn(own,'currencyBudgetDiv')&&own.currencyBudgetDiv!==null&&!finite(own.currencyBudgetDiv))
      return failed('Enter a valid currency budget or leave it blank.');
    if(Object.hasOwn(own,'goldBudget')&&own.goldBudget!==null&&!count(own.goldBudget,Number.MAX_SAFE_INTEGER))
      return failed('Enter a whole Gold budget or leave it blank.');
    if(Object.hasOwn(own,'holdTime')&&!['today','can_wait'].includes(own.holdTime)||
       Object.hasOwn(own,'risk')&&!['careful','balanced'].includes(own.risk)||
       Object.hasOwn(own,'sourceMode')&&!MODES.has(own.sourceMode))return failed('Choose one of the shown settings.');
    if(Object.hasOwn(own,'customDigestUrl')&&own.customDigestUrl!==null&&!customDigestUrl(own.customDigestUrl))
      return failed('Use a public HTTPS address without credentials or extra query fields.');
    if(Object.hasOwn(own,'patchPausedUntilIso')&&own.patchPausedUntilIso!==null&&
      (!parseIso(own.patchPausedUntilIso)||Date.parse(own.patchPausedUntilIso)>now()+24*FINISHING_MS+10000))
      return failed('The pause can last up to 24 hours.');
    const next=normalizedPrefs({...current,...own});
    if(next.sourceMode==='custom'&&!next.customDigestUrl)return failed('Enter a public HTTPS price feed first.');
    saveLocal(prefsFile,{prefs:next});
    if(next.sourceMode!==current.sourceMode||next.customDigestUrl!==current.customDigestUrl)closeClients();
    else if(Object.keys(DEFAULT).some(k=>next[k]!==current[k])){
      sourceRevision++;explanations.clear();
    }
    return {ok:true,prefs:next};
  }
  function create(mode,p){
    const key=mode==='custom'?p.customDigestUrl:'official';
    const old=clients.get(mode);
    if(old?.key===key)return old.client;
    if(old){
      old.client.close?.();
      sourceRevision++;digests.clear();explanations.clear();
    }
    const options={userData,now,mode,canDispatch:()=>!closed&&networkAllowed()===true};
    if(mode==='custom')options.customUrl=p.customDigestUrl;
    const client=createClient(options);
    clients.set(mode,{key,client});
    return client;
  }
  function withPause(d,p){
    const local=parseIso(p.patchPausedUntilIso);
    if(!local||Date.parse(local)<=now()||Date.parse(local)<=Date.parse(d.patchGuard?.pausedUntilIso??''))return d;
    return {...d,patchGuard:{active:true,pausedUntilIso:local,reason:'Prices are still settling after a patch.'}};
  }
  function invalidateLeague(key){
    if(!key)return;
    digests.delete(key);digestKeys.delete(key);
    for(const [id,row] of explanations)if(leagueKey(row.league)===key)explanations.delete(id);
  }
  async function getChecked(input={}){
    if(closed||networkAllowed()!==true)return null;
    const league=input.league===undefined?LC:words(input.league,80);
    if(!leagueKey(league))return null;
    const p=prefs(),mode=p.sourceMode;
    const from=create(mode,p),revision=sourceRevision;
    // Refresh only checks again; it cannot bypass the hourly reservation.
    const receipt=await from.getDigest(league);
    if(closed||networkAllowed()!==true||sourceRevision!==revision||!receipt?.ok||!receipt.digest)return null;
    if(leagueKey(receipt.digest.league)!==leagueKey(league))return null;
    const k=leagueKey(league);
    const prior=digests.get(k);
    const d=withPause(preserveActiveHolds(k,{...receipt.digest,...(mode==='custom'?{operatorUnverified:true}:{})},prior,mode),p);
    const staleReply=(now()/1000-(d.hour+3600))>7200;
    if(prior&&d.hour<prior.hour&&staleReply)return null;
    const nextKey=digestFingerprint(mode,d);
    if(prior&&(d.hour!==prior.hour||digestKeys.get(k)!==nextKey))invalidateLeague(k);
    digests.delete(k);digests.set(k,d);digestKeys.set(k,nextKey);
    if(digests.size>5)invalidateLeague(digests.keys().next().value);
    return {digest:d,digestKey:nextKey,mode,cached:receipt.cached===true};
  }
  async function getDigest(input){
    const key=leagueKey(input?.league??LC),revision=sourceRevision;
    let out=null;
    try{out=await getChecked(input);}catch{}
    if(!out){
      if(sourceRevision===revision)invalidateLeague(key);
      return failed();
    }
    const d=out.digest;
    return {ok:true,mode:out.mode,cached:out.cached,hour:d.hour,digestKey:out.digestKey,hourIso:d.hourIso,dataAgeHours:d.dataAgeHours,
      league:d.league,marketStats:d.marketStats,leagueContext:d.leagueContext,
      possiblyTruncated:d.possiblyTruncated,catalog:d.items.map(({id,name})=>({id,name}))};
  }
  function siteSettings(){
    const {currencyBudgetDiv,goldBudget,holdTime,risk}=prefs();
    return {currencyBudgetDiv,goldBudget,holdTime,risk};
  }
  function rememberCall(row,d){
    if(!row.strong||!row.best)return row;
    const time=now(),until=Math.min(time+FINISHING_MS,(d.hour+10800)*1000);
    try{
      if(until<=time)throw new Error('Expired');
      const first=row.best;
      const record=fillLog.recordCall({checkedHour:d.hour,item:row.item.id,side:row.side,qty:first.itemQty,
        currency:first.currency,currencyAmount:first.currencyAmount,expiresAt:new Date(until).toISOString()});
      for(const [id,previous] of explanations)if(previous.expiresAt<=time)explanations.delete(id);
      explanations.set(record.id,{league:d.league,receipt:row,catalog:d.items,expiresAt:until,revision:sourceRevision});
      if(explanations.size>256)explanations.delete(explanations.keys().next().value);
      const stats=d.items.find(x=>x.id===row.item.id);
      return {...row,callId:record.id,checkedHour:d.hour,expiresAt:record.expiresAt,
        data:{possiblyTruncated:d.possiblyTruncated,move1hPct:stats?.move1hPct??null,move6hPct:stats?.move6hPct??null,
          move24hPct:stats?.move24hPct??null,move7dPct:stats?.move7dPct??null}};
    }catch{
      return {...row,summary:'Trade advice is unavailable because its local record could not be saved.',best:null,strong:false,
        warnings:[...row.warnings,{code:'LOCAL_RECORD',text:'The local advice record could not be saved.',hold:true}]};
    }
  }
  async function advise(input={},batch=false){
    manual(input);
    if(batch?!words(input.rawText,24000):!['sell','buy'].includes(input.side)||!words(input.item,140)||!count(input.qty)||!input.qty)
      return failed('Enter an item and a whole-number amount.');
    const reply=await getChecked(input);
    if(!reply)return failed();
    const digest=reply.digest;
    const defaults={digest,goldFees,settings:siteSettings(),now:now()};
    if(!batch){
      const row=adviseTrade({...defaults,side:input.side,item:input.item,qty:input.qty});
      const result=input.priceCheckOnly===true?{...row,strong:false,best:null,
        summary:row.item?'Checked past prices, not an order.':row.summary}:rememberCall(row,digest);
      return {...result,checkedHour:digest.hour,digestKey:reply.digestKey,hourIso:digest.hourIso,league:digest.league,sourceMode:reply.mode};
    }
    const rows=adviseLootBatch({...defaults,rawText:input.rawText});
    const issued=rows.listable.map(row=>({...rememberCall(row,digest),hourIso:digest.hourIso,league:digest.league}));
    return {ok:true,...rows,checkedHour:digest.hour,digestKey:reply.digestKey,hourIso:digest.hourIso,league:digest.league,
      listable:issued.filter(row=>row.strong),notWorthListing:[
      ...rows.notWorthListing,...issued.filter(row=>!row.strong).map(row=>({item:row.item,qty:row.requestedQty,reason:row.summary,warnings:row.warnings})),
    ]};
  }
  function learnEntry(input={}){
    manual(input);
    const id=words(input.item,140);
    if(!id||!count(input.feePerUnit,100000000))return failed('Enter the whole Gold fee shown in game.');
    return {ok:true,fee:goldFees.setFee(id,input.feePerUnit,'user')};
  }
  function holdingRows(){
    const rows=loadLocal(holdingsFile,{rows:[]}).rows;
    if(!Array.isArray(rows)||rows.length>300)throw new Error('The local holdings file is unavailable.');
    return rows;
  }
  function saveHolding(input={}){
    manual(input);
    const league=words(input.league,80)||LC;
    const digest=digests.get(leagueKey(league));
    const item=resolveItem(digest,words(input.item,140));
    if(!item)return failed('Load the market and choose an exchange item first.');
    const holdUntil=input.holdUntil==null?null:parseIso(input.holdUntil);
    if(input.holdUntil!=null&&!holdUntil)return failed('Enter a valid time or leave it blank.');
    const rows=holdingRows();
    const initialGapPct=holdingsGapPct(digest,item,now());
    const replacement={id:randomUUID(),item:item.id,name:item.name,league:digest.league,holdUntil,initialGapPct,createdAt:new Date(now()).toISOString()};
    const index=rows.findIndex(x=>x.item===item.id&&leagueKey(x.league)===leagueKey(league));
    if(index>=0)rows[index]={...rows[index],holdUntil,initialGapPct:rows[index].initialGapPct??initialGapPct};
    else if(rows.length<300)rows.push(replacement);
    else return failed('Remove an older holding first.');
    saveLocal(holdingsFile,{rows});return {ok:true,rows};
  }
  function removeHolding(input={}){
    manual(input);
    const id=words(input.id,80);
    const rows=holdingRows();
    if(!id||!rows.some(r=>r.id===id))return failed('That holding is no longer on the list.');
    const left=rows.filter(r=>r.id!==id);
    saveLocal(holdingsFile,{rows:left});return {ok:true,rows:left};
  }
  function logOrder(input={}){
    manual(input);
    const callId=words(input.callId,80);
    const record=explanations.get(callId);
    if(callId&&(!record||record.revision!==sourceRevision||
      input.league!==undefined&&leagueKey(input.league)!==leagueKey(record.league)))
      return failed('Check prices again or enter the order you actually placed.');
    if(record&&record.expiresAt<=now())return failed('That advice has expired. Check prices again before using it.');
    // The form may edit actual order values. These checked references are
    // never accepted from an untrusted renderer payload.
    const entry=fields(input,['side','item','qty','payCurrency','payAmount','receiveCurrency','receiveAmount','goldCharged','notes','holdDivineBaseline']);
    const prior=record?.receipt;
    const advised=prior&&prior.side===entry.side&&goldItemId(prior.item)===goldItemId(entry.item)?prior.best:null;
    return {ok:true,order:fillLog.logOrder({...entry,advisedCurrency:advised?.currency,advisedRatio:advised?.ratio})};
  }
  return {
    getDigest,
    adviseTrade:input=>advise(input),
    adviseLootBatch:input=>advise(input,true),
    async getOpportunities(input){
      const reply=await getChecked(input),digest=reply?.digest;
      return {ok:true,...getOpportunities({digest}),unavailable:!digest,
        hourIso:digest?.hourIso??null,exDrift7dPct:digest?.divineRates?.exDrift7dPct??null};
    },
    async parseQuery(input={}){
      const raw=words(input.rawText,300);
      if(!raw)return failed('Enter a short question about an exchange item.');
      const reply=await getChecked(input);
      const parsed=parseNaturalQuery(raw,reply?.digest?.items??[]);
      const meta={hour:reply?.digest?.hour??null,digestKey:reply?.digestKey??null,unavailable:!reply};
      return parsed?{ok:true,...meta,query:parsed}:{...failed('Try "sell 5 Omen of Whittling" or "check market".'),...meta};
    },
    explainDeterministic(input={}){
      const hit=explanations.get(words(input.callId,80));
      return {ok:true,text:hit&&hit.expiresAt>now()?buildDeterministicTemplate(hit.receipt,hit.catalog):
        'Check the current exchange prices before using this advice. '+CHECK+' '+GGG_NOTICE};
    },
    listGoldFees:()=>({ok:true,fees:goldFees.listKnownFees()}),setGoldFee:learnEntry,
    listHoldings:()=>({ok:true,rows:holdingRows()}),saveHolding,removeHolding,
    async evaluateHoldings(input={}){
      const reply=await getChecked(input);
      const league=leagueKey(input?.league??LC);
      const holdings=league?holdingRows().filter(r=>leagueKey(r.league)===league):[];
      return {ok:true,unavailable:!reply,alerts:evaluateHoldings({digest:reply?.digest,holdings,now:now()})};
    },
    logOrder,
    updateOrderStatus(input={}){
      manual(input);
      const before=JSON.stringify(safeFeeList());
      const order=fillLog.updateOrderStatus(words(input.id,80),
        fields(input,['status','filledQty','goldCharged','completedAt','notes','actualNetDivine','holdDivineBaseline']));
      const goldFeeUpdated=JSON.stringify(safeFeeList())!==before;
      if(goldFeeUpdated){sourceRevision++;explanations.clear();}
      return {ok:true,order,goldFeeUpdated};
    },
    listOrders:()=>({ok:true,orders:fillLog.listOrders()}),
    getStats:()=>({ok:true,stats:fillLog.getStats()}),
    exportFillLog(input={}){
      manual(input);
      if(!['json','csv'].includes(input.format))return failed('Choose JSON or CSV.');
      return {ok:true,text:fillLog.exportData(input.format),filename:'exchange-fill-log.'+input.format};
    },
    getPrefs,savePrefs,close(){closed=true;closeClients();},
  };
}
function registerTradeAdviserIpc({ipcMain,isTrusted,getService}){
  for(const action of IPC_NAMES){
    ipcMain.handle('trade-adviser:'+action,async(event,input={})=>{
      if(!isTrusted(event))return failed('This Trade Adviser request did not come from the overlay.');
      if(input===null||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length>24||
        Object.values(input).some(v=>v!==null&&!['string','number','boolean','undefined'].includes(typeof v))||
        Object.values(input).some(v=>typeof v==='string'&&v.length>24000))
        return failed('This Trade Adviser request was not valid.');
      if((MUTATIONS.has(action)||['adviseTrade','adviseLootBatch'].includes(action))&&input.manualAction!==true)
        return failed('Use the button in Trade Adviser for that action.');
      try{return await getService()[action](input);}
      catch{return failed('Trade Adviser could not finish that request. Check the values and try again.');}
    });
  }
}
module.exports={createTradeAdviserService,registerTradeAdviserIpc,IPC_NAMES};
