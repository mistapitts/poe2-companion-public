'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {finishedHour,extractExchangeHourSummary}=require('./ggg-exchange-history');

const HOUR=3600;
const HOURS=336;
const CURRENCIES=Object.freeze(['divine','chaos','exalted']);
const SOURCE='ggg-exchange-history';
const NO_DATA='No recent exchange data right now.';
const KNOWN_LEAGUE_STARTS=Object.freeze({
  'conquerors of wraeclast':'2026-12-11T19:00:00Z',
  'hc conquerors of wraeclast':'2026-12-11T19:00:00Z',
});
const finite=Number.isFinite;
const good=n=>finite(n)&&n>0&&n<=1e15;
const leagueKey=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9 '-]{0,79}$/i.test(s.trim())?s.trim().toLowerCase():'';
const safeId=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9-]{0,119}$/.test(s);
const change=(a,b)=>good(a)&&good(b)?(a/b-1)*100:null;
const iso=sec=>new Date(sec*1000).toISOString();
function median(values){
  if(!values.length)return null;
  const a=[...values].sort((x,y)=>x-y),i=a.length>>1;
  return a.length%2?a[i]:(a[i-1]+a[i])/2;
}
function atTime(value){
  if(typeof value==='number')return finite(value)&&value>=0&&value<=8.64e15?value:null;
  if(typeof value!=='string'||value.length>56)return null;
  const stamp=Date.parse(value);return finite(stamp)?stamp:null;
}
function anchorOf(pairs) {
  const price=(a,b)=>pairs.get(a)?.[b]?.price ?? null;
  const e=price('divine','exalted'), c=price('divine','chaos'), ec=price('chaos','exalted');
  return {exPerDiv:e??(c&&ec?c*ec:null),chaosPerDiv:c??(e&&ec?e/ec:null)};
}
function divisor(currency,anchor){
  return currency==='divine'?1:currency==='chaos'?anchor.chaosPerDiv:anchor.exPerDiv;
}
function filteredSeries(hours,league) {
  const priors=new Map(), items=new Map(), snapshots=[];
  for(const {hour,possiblyTruncated,leagues} of hours){
    const group=leagues.find(row=>leagueKey(row.league)===league);
    // A globally published but absent league is not a reported zero.
    if(!group)continue;
    const accepted=new Map();
    for(const [id,name,category,legs] of group.rows){
      const pairs={};
      for(const [index,units,quoteUnits] of legs){
        const against=CURRENCIES[index];
        if(!against||!good(units)||!good(quoteUnits))continue;
        const price=quoteUnits/units;
        const idKey=id+'|'+against;
        const earlier=(priors.get(idKey)||[]).filter(row=>hour-row.hour<=24*HOUR);
        const reference=earlier.length>=3?median(earlier.map(row=>row.price)):null;
        if(reference!==null&&(price>reference*5+1e-12||price*5<reference-1e-12))continue;
        earlier.push({hour,price});priors.set(idKey,earlier);
        pairs[against]={price,units,quoteUnits};
      }
      if(Object.keys(pairs).length){
        accepted.set(id,pairs);
        if(!items.has(id))items.set(id,{id,name,category,rows:new Map()});
      }
    }
    const anchor=anchorOf(accepted);
    const perItem=new Map();
    for(const [id,pairs] of accepted){
      const priced={};
      let total=0,volume=0,pricedUnits=0, unconverted=0;
      for(const [currency,row] of Object.entries(pairs)){
        const convert=divisor(currency,anchor);
        const divVol=good(convert)?row.quoteUnits/convert:null;
        priced[currency]={...row,divVol};
        if(divVol!==null){total+=divVol;pricedUnits+=row.units;volume+=divVol;}else unconverted++;
      }
      const quote={hour,pairs:priced,divVol:volume>0?volume:null,divPrice:pricedUnits>0?total/pricedUnits:null,unconverted};
      items.get(id).rows.set(hour,quote);perItem.set(id,quote);
    }
    snapshots.push({hour,possiblyTruncated,anchor,perItem,totalItemsChecked:group.totalItemsChecked??group.rows.length});
  }
  return {snapshots,items};
}
function aggregateVolume(series,history,hour,span){
  const snapshots=history.filter(row=>row.hour<=hour&&row.hour>hour-span*HOUR);
  const covered=snapshots.filter(row=>!row.possiblyTruncated||series.has(row.hour));
  // Missing data on an incomplete feed is not a zero-trade hour and
  // must not let one observed market qualify as an entire history.
  if(snapshots.length>=6&&covered.length<snapshots.length&&covered.length<Math.ceil(snapshots.length*.5))return null;
  let total=0,seen=0;
  for(const snap of covered){
    const quote=series.get(snap.hour);
    if(quote&&!quote.unconverted&&finite(quote.divVol)){
      total+=quote.divVol;seen++;
    }
  }
  return seen?total/covered.length:null;
}
function seriesItem(item,history,latest,now){
  const rows=item.rows, quote=rows.get(latest);
  if(!quote)return null;
  const past=(h)=>rows.get(h)?.divPrice;
  const by=hours=>change(quote.divPrice,past(latest-hours*HOUR));
  const moves=[];
  let spike=null,lastSeen=null;
  const isSpike=pct=>pct!==null&&Math.abs(pct)>=25-1e-9;
  const EPS_STEP=1e-6;
  for(const at of history){
    const r=rows.get(at.hour);
    if(!r)continue;
    const prev1=past(at.hour-HOUR);
    const move=change(r.divPrice,prev1);
    if(move!==null)moves.push(Math.abs(move));
    const stepBase=prev1??(lastSeen&&at.hour-lastSeen.hour<=24*HOUR?lastSeen.divPrice:null);
    const stepMove=change(r.divPrice,stepBase);
    const movedDir=stepMove!==null&&Math.abs(stepMove)>EPS_STEP?Math.sign(stepMove):0;
    const swing24=change(r.divPrice,past(at.hour-24*HOUR));
    const previous=change(prev1,past(at.hour-25*HOUR));
    const swing6=change(r.divPrice,past(at.hour-6*HOUR));
    const prev6=change(prev1,past(at.hour-7*HOUR));
    const freshStep=isSpike(stepMove);
    const cross24=isSpike(swing24)&&(previous===null||!isSpike(previous)||Math.sign(previous)!==Math.sign(swing24));
    const fresh24=cross24&&((movedDir!==0&&Math.sign(swing24)===movedDir)||!spike||spike.hour<at.hour-24*HOUR);
    const cross6=swing24===null&&isSpike(swing6)&&(prev6===null||!isSpike(prev6)||Math.sign(prev6)!==Math.sign(swing6));
    const fresh6=cross6&&((movedDir!==0&&Math.sign(swing6)===movedDir)||!spike||spike.hour<at.hour-6*HOUR);
    if(freshStep||fresh6||fresh24){
      const ref=freshStep?stepMove:(fresh6?swing6:swing24);
      spike={hour:at.hour,direction:ref>0?'up':'down'};
    }
    if(good(r.divPrice))lastSeen={hour:at.hour,divPrice:r.divPrice};
  }
  const move24=by(24);
  if(!spike&&isSpike(move24))spike={hour:latest,direction:move24>0?'up':'down'};
  const until=spike?spike.hour+13*HOUR:null; // 12 hours from publication boundary
  const {id,name,category}=item;
  const vol24=aggregateVolume(rows,history,latest,24);
  const vol12=aggregateVolume(rows,history,latest,12);
  const pairs=Object.fromEntries(Object.entries(quote.pairs).map(([currency,r])=>[currency,{
    price:r.price,units:r.units,quoteUnits:r.quoteUnits,hourlyDivVol:r.divVol,
  }]));
  const busiestCurrency=Object.keys(pairs).filter(c=>finite(pairs[c].hourlyDivVol))
    .sort((a,b)=>pairs[b].hourlyDivVol-pairs[a].hourlyDivVol||a.localeCompare(b))[0]??null;
  return {id,name,category,busiestCurrency,totalHourlyDivVol12h:vol12,totalHourlyDivVol24h:vol24,
    move1hPct:by(1),move6hPct:by(6),move24hPct:move24,move7dPct:by(168),
    p90HourlyMovePct:moves.length>=12?moves.sort((a,b)=>a-b)[Math.ceil(moves.length*.9)-1]:null,
    spikeCooldownActive:until!==null&&now/1000<until,spikeCooldownUntilIso:until===null?null:iso(until),
    spikeDirection:spike?.direction??null,hoursObserved:rows.size,pairs};
}
function compactHour(raw){
  if(!Array.isArray(raw?.markets)||!raw.markets.length||raw.markets.length>10000)return null;
  const grouped=new Map();
  for(const row of raw.markets){
    const k=leagueKey(row?.league);
    if(!k)continue;
    if(!grouped.has(k)){
      if(grouped.size>=24)return null;
      grouped.set(k,{league:row.league.trim(),markets:[]});
    }
    grouped.get(k).markets.push(row);
  }
  const leagues=[];
  for(const {league,markets} of grouped.values()){
    const summary=extractExchangeHourSummary(markets,league,raw.hour);
    const rows=summary.items.map(item=>[item.id,item.name,item.category,Object.entries(item.pairs)
      .map(([against,p])=>[CURRENCIES.indexOf(against),p.units,p.quoteUnits])]);
    if(rows.length)leagues.push({league,rows,totalItemsChecked:summary.totalItemsChecked});
  }
  return leagues.length?{schema:1,hour:raw.hour,possiblyTruncated:raw.markets.length>=5000||raw.possiblyTruncated===true,leagues}:null;
}
function validHour(snapshot,hour){
  return snapshot?.schema===1&&snapshot.hour===hour&&Array.isArray(snapshot.leagues)&&snapshot.leagues.length<=24&&
    snapshot.leagues.every(l=>leagueKey(l?.league)&&Array.isArray(l.rows)&&l.rows.length<=10000&&l.rows.every(row=>
      Array.isArray(row)&&safeId(row[0])&&typeof row[1]==='string'&&row[1].length<=160&&
      (row[2]===null||typeof row[2]==='string'&&row[2].length<=60)&&
      Array.isArray(row[3])&&row[3].length<=3&&row[3].every(p=>Array.isArray(p)&&CURRENCIES[p[0]]&&good(p[1])&&good(p[2]))));
}
// These tiny receipts contain only poll timing, never unpublished prices,
// item data or credentials. An exclusive marker preserves the cap on restart.
function createHourGate(dir,lane,{cooldownLane=lane,releaseOnDenial=false}={}){
  if(dir!==null&&(!path.isAbsolute(dir)||/^(?:\\\\|\/\/)/.test(dir)))throw new TypeError('Use a local exchange folder.');
  const validLane=/^[a-z][a-z0-9-]{0,40}$/;
  if(!validLane.test(lane)||!validLane.test(cooldownLane))throw new TypeError('Unknown polling lane.');
  let last=null,until=0,lease=null;
  const pace=dir&&path.join(dir,'poll-'+cooldownLane+'-cooldown.json');
  const mark=hour=>path.join(dir,'poll-'+lane+'-'+hour+'.lock');
  function available(now){
    if(now<until)return false;
    if(!pace)return true;
    try{
      const st=fs.lstatSync(pace);
      if(!st.isFile()||st.size>96)return false;
      const stored=JSON.parse(fs.readFileSync(pace,'utf8'));
      return finite(stored.until)&&stored.until<=now;
    }catch(e){return e.code==='ENOENT';}
  }
  return {
    claim(hour,now){
      if(!finite(now)||!Number.isSafeInteger(hour)||hour<0||hour!==finishedHour(now)||
        last!==null&&hour<=last||!available(now))return false;
      const owner=releaseOnDenial?randomUUID():null;
      if(dir){
        fs.mkdirSync(dir,{recursive:true});
        let fd;
        try{fd=fs.openSync(mark(hour),'wx',0o600);}
        catch(e){if(e.code==='EEXIST')return false;throw e;}
        try{fs.writeFileSync(fd,JSON.stringify({at:now,...(owner?{owner}:{})}));fs.fsyncSync(fd);}
        finally{fs.closeSync(fd);}
        const receiptPattern=new RegExp('^poll-'+lane+'-(\\d{1,12})\\.lock$');
        try {
          for(const name of fs.readdirSync(dir)){
            const m=receiptPattern.exec(name);
            if(m&&Number(m[1])<hour-48*HOUR){
              const filename=path.join(dir,name);
              try{if(fs.lstatSync(filename).isFile())fs.unlinkSync(filename);}catch{}
            }
          }
        } catch {}
      }
      lease=owner?{hour,owner,previous:last}:null;
      last=hour;return true;
    },
    releaseDenied(hour){
      if(!lease||lease.hour!==hour||last!==hour)return false;
      if(dir){
        try{
          const file=mark(hour),st=fs.lstatSync(file);
          if(!st.isFile()||st.size>150||JSON.parse(fs.readFileSync(file,'utf8')).owner!==lease.owner)return false;
          fs.unlinkSync(file);
        }catch{return false;}
      }
      last=lease.previous;lease=null;return true;
    },
    defer(end){
      if(!finite(end))return;
      until=Math.max(until,end);
      if(!pace)return;
      const tmp=pace+'.'+randomUUID()+'.tmp';
      let own=false;
      try{
        fs.mkdirSync(dir,{recursive:true});
        try{
          const st=fs.lstatSync(pace);
          if(st.isFile()&&st.size<=96){
            const old=JSON.parse(fs.readFileSync(pace,'utf8')).until;
            if(finite(old))until=Math.max(until,old);
          }
        }catch{}
        const fd=fs.openSync(tmp,'wx',0o600);own=true;
        try{fs.writeFileSync(fd,JSON.stringify({until}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        fs.renameSync(tmp,pace);
      }catch{}finally{if(own)try{fs.unlinkSync(tmp);}catch{}}
    },
  };
}

class ExchangeArchive {
  constructor({archiveDir=null,now=Date.now}={}){
    if(archiveDir!==null&&(!path.isAbsolute(archiveDir)||/^(?:\\\\|\/\/)/.test(archiveDir)))throw new TypeError('Use a local archive folder.');
    this.archiveDir=archiveDir;this.now=now;this.rows=new Map();this.loaded=false;this.series=new Map();
  }
  pathFor(hour){return path.join(this.archiveDir,'exchange-'+hour+'.json');}
  load(){
    if(this.loaded)return;
    this.loaded=true;
    if(!this.archiveDir)return;
    let names;
    try{ names=fs.readdirSync(this.archiveDir); }catch(error){if(error.code==='ENOENT')return;this.loaded=false;throw error;}
    const last=finishedHour(this.now());
    for(const name of names){
      const matched=/^exchange-(\d{1,12})\.json$/.exec(name);
      if(!matched)continue;
      const h=Number(matched[1]);
      if(h>last||h<last-(HOURS-1)*HOUR||h%HOUR)continue;
      const filename=this.pathFor(h);
      try{
        const info=fs.lstatSync(filename);
        if(!info.isFile()||info.size>8*1024*1024)continue;
        const parsed=JSON.parse(fs.readFileSync(filename,'utf8'));
        if(validHour(parsed,h))this.rows.set(h,parsed);
      }catch(error){if(!['ENOENT','EACCES','EPERM','EBUSY'].includes(error.code)&&!(error instanceof SyntaxError))throw error;}
    }
  }
  hasHour(hour){this.load();return this.rows.has(hour);}
  prune(last){
    const floor=last-(HOURS-1)*HOUR;
    for(const hour of this.rows.keys())if(hour<floor)this.rows.delete(hour);
    if(!this.archiveDir)return;
    for(const name of fs.readdirSync(this.archiveDir)){
      const m=/^exchange-(\d{1,12})\.json$/.exec(name);
      if(!m||Number(m[1])>=floor||Number(m[1])%HOUR)continue;
      const filename=path.join(this.archiveDir,name);
      try{if(fs.lstatSync(filename).isFile())fs.unlinkSync(filename);}
      catch(error){if(!['ENOENT','EACCES','EPERM','EBUSY'].includes(error.code))throw error;}
    }
  }
  ingest(raw){
    const hour=raw?.hour,last=finishedHour(this.now());
    if(!Number.isSafeInteger(hour)||hour<0||hour%HOUR||hour>last||hour<last-(HOURS-1)*HOUR)return false;
    this.load();
    if(this.rows.has(hour))return false;
    const compact=compactHour(raw);
    if(!compact||!validHour(compact,hour))return false;
    if(this.archiveDir){
      fs.mkdirSync(this.archiveDir,{recursive:true});
      const dest=this.pathFor(hour);
      const temp=dest+'.'+randomUUID()+'.tmp';
      let created=false;
      try{
        const data=JSON.stringify(compact);
        if(Buffer.byteLength(data)>8*1024*1024)return false;
        const fd=fs.openSync(temp,'wx',0o600);created=true;
        try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        // This link publishes one complete file without replacing an existing
        // hour written by a second process. Temp and final share a directory.
        try{fs.linkSync(temp,dest);}
        catch(error){if(error.code==='EEXIST')return false;throw error;}
      } finally {if(created)try{fs.unlinkSync(temp);}catch{}}
    }
    this.rows.set(hour,compact);this.series.clear();this.prune(last);return true;
  }
  buildDigest(league,{now=this.now(),patchPausedUntil,leagueStartedAt}={}){
    const k=leagueKey(league);
    if(!k||!finite(now)||/\bstandard\b/i.test(k))return null;
    this.load();
    const last=finishedHour(now);
    const revision=last;
    let data=this.series.get(k);
    if(!data||data.revision!==revision){
      const hours=[...this.rows.values()].filter(r=>r.hour<=last&&r.hour>=last-(HOURS-1)*HOUR).sort((a,b)=>a.hour-b.hour);
      data={...filteredSeries(hours,k),revision};
      this.series.delete(k);this.series.set(k,data);
      if(this.series.size>4)this.series.delete(this.series.keys().next().value);
    }
    const {snapshots,items}=data;
    const latest=snapshots.at(-1);
    if(!latest)return null;
    const h=latest.hour, close=h+HOUR;
    const selected=[...items.values()].map(i=>seriesItem(i,snapshots,h,now)).filter(Boolean);
    const ls=atTime(leagueStartedAt===undefined&&Object.hasOwn(KNOWN_LEAGUE_STARTS,k)?KNOWN_LEAGUE_STARTS[k]:leagueStartedAt);
    const pause=atTime(patchPausedUntil);
    const current=snapshots.find(r=>r.hour===h-168*HOUR);
    const leaguesDays=ls!==null&&now>=ls?Math.floor((now-ls)/86400000)+1:
      h-snapshots[0].hour>=72*HOUR?Math.floor((h-snapshots[0].hour)/(24*HOUR))+1:null;
    const liquid=selected.filter(row=>Math.min(row.totalHourlyDivVol12h??0,row.totalHourlyDivVol24h??0)>=100);
    const pastLiquid=hour=>{
      if(!snapshots.some(r=>r.hour===hour))return null;
      let count=0;
      for(const {rows} of items.values()) {
        if(!rows.has(hour))continue;
        if(Math.min(aggregateVolume(rows,snapshots,hour,12)??0,aggregateVolume(rows,snapshots,hour,24)??0)>=100)count++;
      }
      return count;
    };
    // Use a complete trailing day near the oldest edge of the 14-day
    // window rather than a one-hour sample at the retention boundary.
    const prev=pastLiquid(h-168*HOUR), earlier=pastLiquid(h-312*HOUR);
    const paperGapCount=liquid.filter(item=>{
      const x=Object.entries(item.pairs).filter(([c,p])=>good(divisor(c,latest.anchor))&&(p.hourlyDivVol??0)>=100)
        .map(([c,p])=>p.price/divisor(c,latest.anchor));
      return x.length>=2&&Math.max(...x)/Math.min(...x)>=1.1;
    }).length;
    return {schemaVersion:1,source:SOURCE,league:league.trim(),hour:h,hourIso:iso(close),
      nextUpdateUtc:iso(last+2*HOUR+120),generatedAt:new Date(now).toISOString(),dataAgeHours:Math.max(0,(now/1000-close)/HOUR),
      possiblyTruncated:latest.possiblyTruncated,hoursStored:snapshots.length,
      leagueContext:{isHardcore:/\b(?:hardcore|hc)\b/i.test(k),isStandard:false,isEarlyLeague:leaguesDays!==null&&leaguesDays<=3,leagueDays:leaguesDays},
      patchGuard:{active:pause!==null&&pause>now,pausedUntilIso:pause!==null?new Date(pause).toISOString():null,
        reason:pause!==null&&pause>now?'Prices are still settling after a patch.':null},
      divineRates:{...latest.anchor,exPerDiv7dAgo:current?.anchor?.exPerDiv??null,
        exDrift7dPct:change(current?.anchor?.exPerDiv,latest.anchor.exPerDiv),
        chaosDrift7dPct:change(current?.anchor?.chaosPerDiv,latest.anchor.chaosPerDiv)},
      marketStats:{totalItemsChecked:latest.totalItemsChecked,liquidItemCount:liquid.length,paperGapCount,
        prevWeekLiquidCount:prev,twoWeeksAgoLiquidCount:earlier,lateLeagueShrinkActive:prev!==null&&earlier!==null&&liquid.length<prev&&prev<earlier},
      items:selected};
  }
}
// One attempted completed hour per process, even if 404, empty, or failed.
function createHourPoller({archive,history,now=Date.now}){
  const gate=createHourGate(archive.archiveDir??null,'official');
  let pending=null, control=null, stopped=false;
  function poll(){
    if(pending)return pending;
    const at=now(),hour=finishedHour(at);
    if(stopped||history.officialCooldownUntil?.()>at)return Promise.resolve(false);
    try {if(archive.hasHour(hour)||!gate.claim(hour,at))return Promise.resolve(false);}
    catch{return Promise.resolve(false);}
    control=new AbortController();
    pending=(async()=>{
      try{
        const raw=await history.fetchFinishedHourRaw(hour,{signal:control.signal});
        return !stopped&&archive.ingest(raw);
      }catch(error){
        if(error?.status===429&&finite(error.retryAfterMs)&&error.retryAfterMs>=0)gate.defer(now()+error.retryAfterMs);
        return false;
      }finally{pending=null;control=null;}
    })();
    return pending;
  }
  return {poll,stop(){stopped=true;control?.abort();}};
}
function startExchangeScheduler({poller,now=Date.now,jitterMs=Math.floor(Math.random()*20000),setTimer=setTimeout,clearTimer=clearTimeout}){
  let timer=null,stopped=false;
  function arm(){
    if(stopped)return;
    const at=now(),boundary=Math.floor(at/3600000)*3600000;
    const delay=120000+Math.max(0,Math.min(20000,jitterMs));
    const next=at<boundary+delay?boundary+delay:boundary+3600000+delay;
    timer=setTimer(async()=>{try{await poller.poll();}finally{arm();}},Math.max(1,next-at));
    timer.unref?.();
  }
  arm();
  return ()=>{stopped=true;clearTimer(timer);poller.stop();};
}
module.exports={ExchangeArchive,HOUR,HOURS,CURRENCIES,SOURCE,NO_DATA,leagueKey,safeId,createHourGate,createHourPoller,startExchangeScheduler};
