'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {goldItemId}=require('./gold-fees');

const MAX_LOG=16*1024*1024,MAX_EVENT=8192;
const TARGET=100;
const idFormat=/^[a-z0-9][a-z0-9_-]{0,79}$/i;
const text=(x,n)=>typeof x==='string'?x.trim().slice(0,n):'';
const whole=(x,lo,hi)=>Number.isSafeInteger(x)&&x>=lo&&x<=hi;
const actual=x=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<=1e9?x:null;
const stamp=(x,fallback)=>{
  const n=x===undefined?fallback:typeof x==='string'&&x.length<=40?Date.parse(x):NaN;
  return Number.isFinite(n)?new Date(n).toISOString():null;
};
const knownStatus=new Set(['open','partial','filled','cancelled']);
function csvCell(value){
  let s=String(value??'');
  if(/^[\u0000-\u0020]*['=+\-@]|^[\t\r\n]/.test(s))s="'"+s;
  return '"'+s.replace(/"/g,'""')+'"';
}
function inspect(file){
  try{
    const info=fs.lstatSync(file);
    if(!info.isFile()||info.size>MAX_LOG)throw new Error('The local exchange log is unavailable.');
    return info;
  }catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function readEvents(bytes){
  if(bytes.length>MAX_LOG)throw new Error('The local exchange log is unavailable.');
  const events=[];
  let start=0;
  while(start<bytes.length){
    const end=bytes.indexOf(10,start);
    const last=end<0||end===bytes.length-1;
    const length=(end<0?bytes.length:end)-start;
    if(length>MAX_EVENT)throw new Error('The local exchange event was too large.');
    // A newline is the commit delimiter. Never replay an unfinished write.
    if(end<0)break;
    if(length){
      let obj;
      try{obj=JSON.parse(bytes.toString('utf8',start,end));}
      catch(error){if(last&&error instanceof SyntaxError)break;throw error;}
      if(!obj||obj.v!==1)throw new Error('The local exchange event could not be read.');
      events.push(obj);
    }
    start=end+1;
  }
  return {events,committedBytes:start};
}
const sameFile=(a,b)=>!!a&&!!b&&a.dev===b.dev&&a.ino===b.ino;
function sameVersion(a,b){
  return !a&&!b||sameFile(a,b)&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
}
function readSnapshot(file,version=inspect(file)){
  if(!version)return {version:null,events:[],committedBytes:0};
  const bytes=fs.readFileSync(file);
  if(bytes.length!==version.size||!sameVersion(version,inspect(file)))
    throw new Error('The local exchange log changed while it was read.');
  return {version,...readEvents(bytes)};
}
function replay(file){
  return readSnapshot(file).events;
}
function append(file,event,snapshot=readSnapshot(file)){
  const bytes=Buffer.from(JSON.stringify({v:1,...event})+'\n');
  const {committedBytes}=snapshot;
  let {version}=snapshot;
  if(bytes.length>MAX_EVENT)throw new Error('The local exchange event was too large.');
  if(committedBytes+bytes.length>MAX_LOG||!sameVersion(version,inspect(file)))
    throw new Error('The local exchange log could not be saved.');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const noFollow=fs.constants.O_NOFOLLOW||0;
  // Windows does not allow ftruncate through an append handle. The
  // existing committed prefix is untouched, and the repair is flushed
  // before reconnecting to the append path.
  if(version&&committedBytes<version.size){
    const tfd=fs.openSync(file,fs.constants.O_RDWR|noFollow);
    try{
      if(!sameVersion(version,fs.fstatSync(tfd)))throw new Error('The local exchange log changed before repair.');
      fs.ftruncateSync(tfd,committedBytes);
      fs.fsyncSync(tfd);
    }finally{fs.closeSync(tfd);}
    const repaired=inspect(file);
    if(!sameFile(version,repaired)||repaired.size!==committedBytes)
      throw new Error('The local exchange log changed after repair.');
    version=repaired;
  }
  const createFlags=version?0:fs.constants.O_CREAT|fs.constants.O_EXCL;
  const fd=fs.openSync(file,createFlags|fs.constants.O_WRONLY|fs.constants.O_APPEND|noFollow,0o600);
  let opened;
  try{
    opened=fs.fstatSync(fd);
    if(!opened.isFile()||opened.size!==committedBytes||version&&!sameVersion(version,opened))
      throw new Error('The local exchange log changed before the append.');
    if(fs.writeSync(fd,bytes,0,bytes.length)!==bytes.length)throw new Error('The local exchange event was not fully written.');
    fs.fsyncSync(fd);
  }finally{fs.closeSync(fd);}
  // Take the cache version after closing the final writer, including on Windows.
  const after=inspect(file);
  if(!sameFile(opened,after)||after.size!==committedBytes+bytes.length)
    throw new Error('The local exchange log changed during the append.');
  return {version:after,committedBytes:after.size};
}
function revise(before,payload,at){
  if(!before||!['open','partial'].includes(before.status))throw new Error('That order is not open.');
  const status=payload?.status, filledQty=payload?.filledQty??before.filledQty;
  if(!knownStatus.has(status)||status==='open'||!whole(filledQty,before.filledQty,before.qty)||
     status==='filled'&&filledQty!==before.qty||status==='partial'&&(!filledQty||filledQty>=before.qty)||
     status==='cancelled'&&filledQty>=before.qty)throw new TypeError('Check the recorded fill and order status.');
  const goldCharged=payload.goldCharged??before.goldCharged;
  if(goldCharged!==null&&!whole(goldCharged,0,Number.MAX_SAFE_INTEGER))throw new TypeError('Check the recorded Gold fee.');
  const completedAt=status==='partial'?null:stamp(payload.completedAt,Date.parse(at));
  if(status!=='partial'&&(!completedAt||Date.parse(completedAt)<Date.parse(before.placedAt)))throw new TypeError('Check when the order ended.');
  return {status,filledQty,goldCharged,completedAt,
    actualNetDivine:payload.actualNetDivine==null?before.actualNetDivine:actual(payload.actualNetDivine),
    holdDivineBaseline:payload.holdDivineBaseline==null?before.holdDivineBaseline:actual(payload.holdDivineBaseline),
    notes:payload.notes===undefined?before.notes:text(payload.notes,600)};
}
function createFillLog({userData,goldFees,now=Date.now}={}){
  if(typeof userData!=='string'||!path.isAbsolute(userData)||/^(?:\\\\|\/\/)/.test(userData))
    throw new TypeError('Choose a local profile folder.');
  const log=path.join(userData,'exchange-fill-log.jsonl'),audit=path.join(userData,'exchange-call-audit.jsonl');
  let knownCalls=null;
  function callSnapshot(){
    const version=inspect(audit);
    if(knownCalls&&sameVersion(version,knownCalls.version))return knownCalls;
    const {events,...snapshot}=readSnapshot(audit,version),ids=new Set();
    for(const event of events){
      const id=event.call?.id;
      if(event.kind!=='call'||typeof id!=='string'||!idFormat.test(id)||ids.has(id))
        throw new Error('The local exchange audit could not be replayed.');
      ids.add(id);
    }
    knownCalls={...snapshot,ids};return knownCalls;
  }
  function orders(){
    const result=new Map();
    for(const event of replay(log)){
      if(event.kind==='order'&&idFormat.test(event.order?.id||'')&&!result.has(event.order.id)){
        result.set(event.order.id,event.order);continue;
      }
      if(event.kind==='update'&&result.has(event.id)){
        const existing=result.get(event.id);
        result.set(event.id,{...existing,...revise(existing,event.patch,event.at)});
        continue;
      }
      throw new Error('The local exchange log could not be replayed.');
    }
    return result;
  }
  function logOrder(entry){
    const side=entry?.side,item=goldItemId(entry?.item),qty=entry?.qty;
    const payCurrency=goldItemId(entry?.payCurrency),receiveCurrency=goldItemId(entry?.receiveCurrency);
    const id=entry?.id??randomUUID();
    const placedAt=stamp(entry?.placedAt,now());
    const goldCharged=entry?.goldCharged??null;
    if(!['sell','buy'].includes(side)||!item||!whole(qty,1,1e9)||!payCurrency||!receiveCurrency||
      payCurrency===receiveCurrency||!whole(entry.payAmount,1,1e12)||!whole(entry.receiveAmount,1,1e12)||
      (side==='sell'&&(payCurrency!==item||entry.payAmount!==qty))||(side==='buy'&&(receiveCurrency!==item||entry.receiveAmount!==qty))||
      typeof id!=='string'||!idFormat.test(id)||!placedAt||(goldCharged!==null&&!whole(goldCharged,0,Number.MAX_SAFE_INTEGER)))
      throw new TypeError('Check the item, amounts and currencies for this manual order.');
    if(orders().has(id))throw new Error('That order has already been logged.');
    const order={id,placedAt,side,item,qty,payCurrency,payAmount:entry.payAmount,receiveCurrency,
      receiveAmount:entry.receiveAmount,advisedCurrency:goldItemId(entry.advisedCurrency),advisedRatio:text(entry.advisedRatio,100),
      goldCharged,status:'open',filledQty:0,completedAt:null,notes:text(entry.notes,600),
      actualNetDivine:null,holdDivineBaseline:actual(entry.holdDivineBaseline)};
    append(log,{kind:'order',order});return order;
  }
  function updateOrderStatus(id,details){
    const prior=orders().get(id),at=new Date(now()).toISOString();
    const patch=revise(prior,details,at);
    append(log,{kind:'update',id,at,patch});
    const order={...prior,...patch};
    // Only an explicitly supplied total from a fully filled order can
    // prove a per-unit fee. A partial fill or guessed fee never trains it.
    if(order.status==='filled'&&whole(details?.goldCharged,0,Number.MAX_SAFE_INTEGER)&&
      order.goldCharged%order.receiveAmount===0){
      try {goldFees?.setFee?.(order.receiveCurrency,order.goldCharged/order.receiveAmount,'fill');}
      catch{return {...order,goldFeeSaved:false};}
    }
    return order;
  }
  function listOrders(){return [...orders().values()];}
  function getStats(){
    const all=listOrders(),filled=all.filter(o=>o.status==='filled');
    const times=filled.map(o=>(Date.parse(o.completedAt)-Date.parse(o.placedAt))/3600000).filter(Number.isFinite).sort((a,b)=>a-b);
    const mid=times.length>>1;
    const comparable=filled.filter(o=>o.actualNetDivine!==null&&o.holdDivineBaseline!==null);
    const net=comparable.length?comparable.reduce((sum,o)=>sum+o.actualNetDivine-o.holdDivineBaseline,0):null;
    const goldRows=all.filter(o=>Number.isSafeInteger(o.goldCharged));
    const comparableGold=comparable.filter(o=>Number.isSafeInteger(o.goldCharged));
    const spentOnCompared=comparableGold.reduce((s,o)=>s+o.goldCharged,0);
    return {orders:all.length,filledOrders:filled.length,filledPct:all.length?100*filled.length/all.length:null,
      medianHoursToFill:times.length?(times.length%2?times[mid]:(times[mid-1]+times[mid])/2):null,
      actualNetDivineVsHolding:net,comparableFills:comparable.length,totalGoldSpent:goldRows.reduce((sum,o)=>sum+o.goldCharged,0),
      goldUnknownOrders:all.length-goldRows.length,
      divinePerMillionGold:spentOnCompared>0?1e6*comparableGold.reduce((sum,o)=>sum+o.actualNetDivine-o.holdDivineBaseline,0)/spentOnCompared:null,
      calibrationProgress:{completedFills:filled.length,target:TARGET,pct:Math.min(100,100*filled.length/TARGET)}};
  }
  function recordCall({id=randomUUID(),checkedHour,item,side,qty,currency,currencyAmount,expiresAt}={}){
    const at=new Date(now()).toISOString(),itemId=goldItemId(item),code=goldItemId(currency);
    const until=stamp(expiresAt);
    if(!idFormat.test(id)||!['buy','sell'].includes(side)||!itemId||!['divine','chaos','exalted'].includes(code)||
      !whole(qty,1,1e9)||!whole(currencyAmount,1,1e12)||!whole(checkedHour,0,1e12)||checkedHour%3600||
      (checkedHour+3600)*1000>now()||!until||Date.parse(until)<=Date.parse(at))throw new TypeError('Check the issued trade advice.');
    const snapshot=callSnapshot();
    if(snapshot.ids.has(id))throw new Error('That call is already recorded.');
    const call={id,at,checkedHour,item:itemId,side,qty,currency:code,currencyAmount,expiresAt:until};
    const receipt=append(audit,{kind:'call',call},snapshot);
    snapshot.ids.add(id);
    knownCalls={...receipt,ids:snapshot.ids};
    return call;
  }
  function listCalls(){return replay(audit).map(x=>x.call);}
  function exportData(type){
    const records=listOrders();
    if(type==='json')return JSON.stringify(records,null,2);
    if(type!=='csv')throw new TypeError('Choose a local JSON or CSV export.');
    const columns=['id','placedAt','side','item','qty','payCurrency','payAmount','receiveCurrency','receiveAmount','advisedCurrency',
      'advisedRatio','goldCharged','status','filledQty','completedAt','actualNetDivine','holdDivineBaseline','notes'];
    return [columns.map(csvCell).join(','),...records.map(o=>columns.map(k=>csvCell(o[k])).join(','))].join('\r\n')+'\r\n';
  }
  return {logOrder,updateOrderStatus,listOrders,getStats,recordCall,listCalls,exportData};
}
module.exports={createFillLog,csvCell};
