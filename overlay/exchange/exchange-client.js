'use strict';
const fs=require('node:fs');
const path=require('node:path');
const https=require('node:https');
const dns=require('node:dns/promises');
const nodeNet=require('node:net');
const {randomUUID,createHash}=require('node:crypto');
const {USER_AGENT,finishedHour,createExchangeHistory}=require('../../hub/ggg-exchange-history');
const {ExchangeArchive,HOUR,SOURCE,NO_DATA,leagueKey,safeId,createHourGate,createHourPoller,startExchangeScheduler}=require('../../hub/exchange-archive');

const LIMIT=4*1024*1024;
const MAX_CACHE_AGE=24*HOUR;
const reserved=new nodeNet.BlockList();
for(const [address,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],
  ['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]]) reserved.addSubnet(address,bits,'ipv4');
for(const [address,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])reserved.addSubnet(address,bits,'ipv6');
const globalV6=new nodeNet.BlockList();
globalV6.addSubnet('2000::',3,'ipv6');
function publicAddress(address,family){
  if(family===4)return nodeNet.isIPv4(address)&&!reserved.check(address,'ipv4');
  return family===6&&nodeNet.isIPv6(address)&&!address.includes('%')&&globalV6.check(address,'ipv6')&&!reserved.check(address,'ipv6');
}
function customDigestUrl(value){
  if(typeof value!=='string'||value.length>420||/[\u0000-\u0020\\]/.test(value))return null;
  let u;
  try{u=new URL(value);}catch{return null;}
  if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.port)return null;
  const hostname=u.hostname.toLowerCase();
  if(nodeNet.isIP(hostname.replace(/^\[|\]$/g,''))||!hostname.includes('.')||hostname.endsWith('.')||
      /\.(?:test|example|invalid|localhost|local|internal|home\.arpa|onion)$/.test(hostname))return null;
  return u;
}
function retrySeconds(value,now){
  const header=String(value??'').trim();
  if(!header)return 60000;
  const elapsed=/^\d+(?:\.\d+)?$/.test(header)?Number(header)*1000:Date.parse(header)-now;
  return Number.isFinite(elapsed)?Math.max(15000,elapsed):60000;
}
function digestError(status,header,now){
  return Object.assign(new Error(NO_DATA),{status,retryAfterMs:status===429?retrySeconds(header,now):null});
}
function beforeDeadline(work,ms=10000,parentSignal){
  if(parentSignal?.aborted)return Promise.reject(new Error(NO_DATA));
  const control=new AbortController();
  let timer,cancel;
  const limit=new Promise((_,reject)=>{
    cancel=()=>{control.abort();reject(new Error(NO_DATA));};
    parentSignal?.addEventListener('abort',cancel,{once:true});
    timer=setTimeout(cancel,ms);timer.unref?.();
  });
  return Promise.race([Promise.resolve().then(()=>work(control.signal)),limit]).finally(()=>{
    clearTimeout(timer);parentSignal?.removeEventListener('abort',cancel);
  });
}
async function loadCredentialFreeDigest(url,league,{lookup=dns.lookup,request=https.request,now=Date.now,signal:parentSignal,canDispatch=()=>true}={}){
  const u=customDigestUrl(typeof url==='string'?url:url?.href);
  if(!u||!leagueKey(league))throw new Error(NO_DATA);
  // The only query field is a plain league chosen by the caller. No
  // auth, session cookie, local-file values, or credential-bearing redirects.
  u.searchParams.set('league',league.trim());
  return beforeDeadline(async signal=>{
    if(!canDispatch())throw new Error(NO_DATA);
    const answers=await lookup(u.hostname,{all:true,verbatim:true});
    if(signal.aborted||!canDispatch()||!Array.isArray(answers)||!answers.length||answers.length>32||
       answers.some(row=>!publicAddress(row?.address,row?.family)))throw new Error(NO_DATA);
    const chosen=answers[0];
    return new Promise((resolve,reject)=>{
      const req=request(u,{method:'GET',agent:false,signal,autoSelectFamily:false,family:chosen.family,
        headers:{'User-Agent':USER_AGENT,Accept:'application/json'},
        lookup(_host,options,done){
          if(typeof options==='function'){done=options;options={};}
          if(options?.all)done(null,[chosen]);else done(null,chosen.address,chosen.family);
        }},res=>{
        if(res.statusCode!==200||Number(res.headers['content-length'])>LIMIT){
          res.destroy();reject(digestError(res.statusCode,res.headers['retry-after'],now()));return;
        }
        let used=0;
        const data=[];
        res.on('error',reject);
        res.on('aborted',()=>reject(new Error(NO_DATA)));
        res.on('data',chunk=>{
          used+=chunk.length;
          if(used>LIMIT){res.destroy();req.destroy();reject(new Error(NO_DATA));return;}
          data.push(chunk);
        });
        res.on('end',()=>{
          try{resolve(JSON.parse(Buffer.concat(data,used).toString('utf8')));}catch(error){reject(error);}
        });
      });
      req.on('error',reject);req.end();
    });
  },10000,parentSignal);
}
const saneLabel=s=>typeof s==='string'&&s.length>0&&s.length<=160&&!/[\u0000-\u001f<>]/.test(s);
const numeric=n=>n===null||typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=1e15;
function validDigest(d,league,now){
  return d?.schemaVersion===1&&d.source===SOURCE&&leagueKey(d.league)===leagueKey(league)&&
    Number.isSafeInteger(d.hour)&&d.hour>=0&&d.hour%HOUR===0&&d.hour<=finishedHour(now)&&
    (now/1000-(d.hour+HOUR))<=MAX_CACHE_AGE&&Date.parse(d.hourIso)===(d.hour+HOUR)*1000&&
    Array.isArray(d.items)&&d.items.length>0&&d.items.length<=5000&&d.items.every(i=>
      safeId(i?.id)&&saneLabel(i.name)&&(i.category===null||saneLabel(i.category))&&
      numeric(i.totalHourlyDivVol12h)&&numeric(i.totalHourlyDivVol24h)&&i.pairs&&
      Object.keys(i.pairs).length<=3&&Object.entries(i.pairs).every(([c,x])=>
        ['divine','chaos','exalted'].includes(c)&&x&&x.price>0&&x.units>0&&numeric(x.price)&&numeric(x.units)&&numeric(x.hourlyDivVol)))&&
    new Set(d.items.map(i=>i.id)).size===d.items.length;
}
function cacheRef(userData){
  if(!path.isAbsolute(userData||'')||/^(?:\\\\|\/\/)/.test(userData))throw new TypeError('Choose an absolute local folder.');
  return path.join(userData,'exchange-archive');
}
function loadCache(file){
  try{
    const stat=fs.lstatSync(file);
    return stat.isFile()&&stat.size<=LIMIT?JSON.parse(fs.readFileSync(file,'utf8')):null;
  }catch{return null;}
}
function writeCache(file,record){
  const bytes=JSON.stringify(record);
  if(Buffer.byteLength(bytes)>LIMIT)return;
  const temp=file+'.'+randomUUID()+'.tmp';
  let opened=false;
  try {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const fd=fs.openSync(temp,'wx',0o600);opened=true;
    try{ fs.writeFileSync(fd,bytes);fs.fsyncSync(fd); }finally{fs.closeSync(fd);}
    fs.renameSync(temp,file);
  }finally{if(opened)try{fs.unlinkSync(temp);}catch{}}
}
const officialFetch=(...args)=>fetch(...args);
function createExchangeClient({userData,mode='standalone',customUrl,now=Date.now,
  canDispatch=()=>true,fetchImpl=officialFetch,optionalRequest=loadCredentialFreeDigest,schedule=startExchangeScheduler}={}){
  if(!['standalone','custom'].includes(mode))throw new TypeError('Unknown exchange source.');
  const dir=cacheRef(userData);
  const archive=new ExchangeArchive({archiveDir:dir,now});
  const unavailable={ok:false,unavailable:true,error:NO_DATA};
  const allowed=()=>!closed&&canDispatch()===true;
  const pending=new Map();
  let closed=false;
  const life=new AbortController();
  const poller=createHourPoller({archive,history:createExchangeHistory({fetchImpl:(...args)=>{
    if(!allowed())throw new Error(NO_DATA);
    return fetchImpl(...args);
  },now,useSharedCooldown:fetchImpl===officialFetch&&now===Date.now}),now});
  const custom=mode==='custom'?customDigestUrl(customUrl):null;
  if(mode==='custom'&&!custom)throw new TypeError('The configured exchange source is not verified.');
  const sourceId=String(custom?.href??'GGG');
  const stopScheduler=mode==='standalone'?schedule({now,poller:{
    poll:()=>allowed()?poller.poll():Promise.resolve(false),stop:()=>poller.stop(),
  }}):()=>poller.stop();
  function present(digest,cached=false){
    return {ok:true,cached,digest:{...digest,dataAgeHours:Math.max(0,(now()/1000-digest.hour-HOUR)/HOUR),
      ...(mode==='custom'?{operatorUnverified:true}:{})}};
  }
  async function getDigest(league,opts={}){
    const key=leagueKey(league);
    if(!allowed()||!key||/\bstandard\b/i.test(league))return unavailable;
    if(mode==='standalone'){
      try{
        await poller.poll();
        const d=archive.buildDigest(league,opts);
        return allowed()&&validDigest(d,league,now())?present(d):unavailable;
      }catch{return unavailable;}
    }
    const tag=createHash('sha256').update(sourceId+'\0'+key).digest('hex').slice(0,24);
    const cacheFile=path.join(dir,'custom-'+tag+'-digest.json');
    const gate=createHourGate(dir,'custom-'+tag,{cooldownLane:'custom'});
    const read=()=>{
      const record=loadCache(cacheFile);
      return record?.source===sourceId&&validDigest(record.digest,league,now())?record.digest:null;
    };
    if(pending.has(key)){
      const inFlight=await pending.get(key);
      if(!allowed())return unavailable;
      const saved=inFlight??read();return saved?present(saved,true):unavailable;
    }
    const hour=finishedHour(now()),prior=read();
    try{if(prior?.hour===hour||!gate.claim(hour,now()))return prior?present(prior,true):unavailable;}
    catch{return prior?present(prior,true):unavailable;}
    const run=(async()=>{
      try{
        const payload=await optionalRequest(custom.href,league,{now,signal:life.signal,canDispatch:allowed});
        const d=payload?.ok===true?payload.digest:payload;
        if(!allowed()||!validDigest(d,league,now()))return null;
        try{writeCache(cacheFile,{source:sourceId,digest:d});}catch{}
        return d;
      }catch(error){
        if(error?.status===429&&Number.isFinite(error.retryAfterMs))gate.defer(now()+error.retryAfterMs);
        return null;
      }
    })();
    pending.set(key,run);
    let received;
    try{received=await run;}finally{pending.delete(key);}
    if(!allowed())return unavailable;
    return received?present(received):prior?present(prior,true):unavailable;
  }
  return {getDigest,close(){if(closed)return;closed=true;life.abort();stopScheduler();}};
}
module.exports={createExchangeClient,customDigestUrl,publicAddress,validDigest,loadCredentialFreeDigest};
