'use strict';

require('./helpers/isolated-env');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const test=require('node:test');
const assert=require('node:assert/strict');
const {createExchangeHistory,finishedHour,extractExchangeHourSummary,USER_AGENT}=require('../hub/ggg-exchange-history');
const {ExchangeArchive,createHourPoller}=require('../hub/exchange-archive');
const {createExchangeClient,publicAddress,customDigestUrl,loadCredentialFreeDigest}=require('../overlay/exchange/exchange-client');

const {adviseTrade}=require('../hub/hideout-guru-engine');
const league='Test League', other='Other League', H=3600;
const instant=Date.UTC(2026,11,27,18,6);
const item='omen-of-whittling';
function pair(a,b,av,bv,lg=league){
  return {league:lg,volume_traded:{[a]:av,[b]:bv},lowest_ratio:.001,highest_ratio:999999,lowest_stock:1,highest_stock:9e9};
}
const markets=(price=4,anchor=350)=>[
  pair('divine','exalted',100,100*anchor),pair('divine','chaos',100,2500),
  pair(item,'divine',1000,price*1000),pair(item,'chaos',1000,100000),
];
const raw=(hour,rows=markets())=>({hour,markets:rows});
function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chapter8-fixture-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  return dir;
}
const json=payload=>new Response(JSON.stringify(payload),{status:200});
test('each pair uses summed traded units, not price or stock extremes, and never merges leagues',()=>{
  const h=finishedHour(instant);
  const rows=[pair('Metadata/Items/Currency/OmenOnChaosLowestLevelMod','divine',2,6),
    pair('divine',item,14,3),pair(item,'divine',999,1,other),
    pair('simulacrum-splinter','divine',300,2),pair('divine','chaos',10,250)];
  const s=extractExchangeHourSummary(rows,league,h);
  assert.deepEqual(s.items.find(r=>r.id===item).pairs.divine,{units:5,quoteUnits:20});
  assert.ok(s.pairs.some(row=>row.id==='divine'&&row.against===item&&row.price===.25));
  assert.equal(s.items.find(r=>r.id==='simulacrum-splinter').name,'Simulacrum Splinter');
});
test('finished-hour reader refuses an unfinished hour and marks >=5,000 rows without forwarding auth',async()=>{
  const h=finishedHour(instant);
  let calls=0;
  const client=createExchangeHistory({now:()=>instant,fetchImpl:async(url,options)=>{
    calls++;
    assert.equal(url,'https://web.poecdn.com/api/currency-exchange/poe2/'+h);
    assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');assert.equal(options.credentials,'omit');
    assert.equal(options.headers['User-Agent'],USER_AGENT);assert.ok(!USER_AGENT.includes('@'));
    return json({markets:Array.from({length:5000},()=>pair(item,'divine',1,4))});
  }});
  await assert.rejects(client.fetchFinishedHourRaw(h+H),RangeError);
  const result=await client.fetchFinishedHourRaw(h);
  assert.equal(result.possiblyTruncated,true);
  await client.fetchFinishedHourRaw(h);
  assert.equal(calls,1);
});
test('404 and empty end-of-stream never save an hour; cooldown and Retry-After hold',async()=>{
  let now=instant,calls=0;
  const h=finishedHour(now);
  const fetchImpl=async()=>{
    calls++;
    if(calls===1)return new Response(null,{status:404});
    if(calls===2)return json({markets:[],next_change_id:h});
    if(calls===3)return new Response(null,{status:429,headers:{'Retry-After':'120'}});
    return json({markets:markets()});
  };
  const client=createExchangeHistory({now:()=>now,fetchImpl});
  await assert.rejects(client.fetchFinishedHourRaw(h),{status:404});
  await assert.rejects(client.fetchFinishedHourRaw(h),{status:404});assert.equal(calls,1);
  now+=60001;await assert.rejects(client.fetchFinishedHourRaw(h),{status:404});
  now+=60001;await assert.rejects(client.fetchFinishedHourRaw(h),{status:429,retryAfterMs:120000});
  now+=119999;await assert.rejects(client.fetchFinishedHourRaw(h),{status:429,retryAfterMs:1});
  assert.equal(calls,3);
  now+=2;assert.equal((await client.fetchFinishedHourRaw(h)).hour,h);
});
test('persistent archive dedupes an hour, keeps other leagues isolated, and rejects outliers in both directions',t=>{
  const h=finishedHour(instant), dir=temp(t);
  const archive=new ExchangeArchive({archiveDir:dir,now:()=>instant});
  for(const off of [4,3,2])assert.equal(archive.ingest(raw(h-off*H)),true);
  assert.equal(archive.ingest(raw(h-H,markets(21))),true);
  assert.equal(archive.ingest(raw(h,[...markets(.75),pair(item,'divine',30,100,other)])),true);
  assert.equal(archive.ingest(raw(h,markets(100))),false);
  const reloaded=new ExchangeArchive({archiveDir:dir,now:()=>instant});
  const d=reloaded.buildDigest(league);
  assert.equal(d.hoursStored,5);assert.equal(d.hour,h);
  const row=d.items.find(i=>i.id===item);
  assert.equal(row.pairs.divine,undefined);assert.equal(row.pairs.chaos.hourlyDivVol,4000);
  assert.equal(reloaded.buildDigest(other).items.find(i=>i.id===item).pairs.divine.price,100/30);
  assert.equal(reloaded.ingest(raw(h+H)),false);
  assert.equal(reloaded.buildDigest('Standard'),null);
});
test('digest anchors are historical, carry 7-day drift and patch context without bundling raw markets',()=>{
  const h=finishedHour(instant), a=new ExchangeArchive({now:()=>instant});
  a.ingest(raw(h-168*H,markets(3,280)));
  a.ingest(raw(h,markets(4,350)));
  const d=a.buildDigest(league,{patchPausedUntil:instant+120000,leagueStartedAt:instant-10*86400000});
  assert.equal(d.hourIso,new Date((h+H)*1000).toISOString());
  assert.equal(d.divineRates.exPerDiv7dAgo,280);
  assert.ok(Math.abs(d.divineRates.exDrift7dPct+20)<1e-8);
  assert.equal(d.patchGuard.active,true);
  assert.equal(d.items.find(i=>i.id===item).move7dPct!==null,true);
  assert.equal(d.markets,undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(d))<20*1024,'small fixture must not send raw rows');
});
test('server poll and standalone client both coalesce concurrent calls and do not retry an unavailable hour',async t=>{
  const dir=temp(t);
  let requested=0;
  const fetchImpl=async()=>{requested++;return new Response(null,{status:404});};
  const client=createExchangeClient({userData:dir,now:()=>instant,fetchImpl});
  await Promise.all([client.getDigest(league),client.getDigest(other)]);
  await client.getDigest(league);
  assert.equal(requested,1);
  const restarted=createExchangeClient({userData:dir,now:()=>instant,fetchImpl});
  await restarted.getDigest(league);assert.equal(requested,1);
  const archive=new ExchangeArchive({now:()=>instant});
  let hits=0;
  const poller=createHourPoller({archive,now:()=>instant,history:{fetchFinishedHourRaw:async(hour)=>{
    hits++;return raw(hour);
  }}});
  await Promise.all([poller.poll(),poller.poll()]);
  assert.equal(hits,1);assert.equal(archive.hasHour(finishedHour(instant)),true);
  client.close();restarted.close();poller.stop();
});
test('optional feed validates public addresses and does not enter the official fetch path',async t=>{
  assert.equal(customDigestUrl('https://market.example.test/digest'),null);
  assert.equal(customDigestUrl('https://market.example.org/digest?token=unused'),null);
  for(const address of ['10.1.1.1','127.0.0.1','100.64.1.1','192.168.1.1','169.254.1.1'])
    assert.equal(publicAddress(address,4),false);
  assert.equal(publicAddress('::ffff:192.168.1.1',6),false);
  assert.equal(publicAddress('::1',6),false);
  let connected=false;
  await assert.rejects(loadCredentialFreeDigest('https://fixtures.example.org/digest',league,{
    lookup:async()=>[{address:'10.1.2.3',family:4}],request:()=>{connected=true;},
  }));
  assert.equal(connected,false);
  const a=new ExchangeArchive({now:()=>instant});a.ingest(raw(finishedHour(instant)));
  const optional=createExchangeClient({mode:'custom',customUrl:'https://fixtures.example.org/digest',userData:temp(t),now:()=>instant,
    fetchImpl:()=>{throw Error('unexpected upstream fallback');},
    optionalRequest:async()=>({ok:true,digest:a.buildDigest(league)})});
  const got=await optional.getDigest(league);assert.equal(got.ok,true);assert.equal(got.digest.operatorUnverified,true);
  optional.close();
});

test('a blocked browser-only check does not reserve or send a Public exchange request',async t=>{
  let dispatch=false,opened=0;
  const client=createExchangeClient({userData:temp(t),now:()=>instant,canDispatch:()=>dispatch,fetchImpl:async()=>{
    opened++;return json({markets:markets()});
  }});
  assert.equal((await client.getDigest(league)).ok,false);
  assert.equal(opened,0);
  dispatch=true;
  assert.equal((await client.getDigest(league)).ok,true);
  assert.equal(opened,1);
  client.close();
  assert.equal((await client.getDigest(league)).ok,false);
  assert.equal(opened,1);
});

test('optional client refuses unsupported source modes without a remote request',t=>{
  assert.throws(()=>createExchangeClient({userData:temp(t),mode:'unsupported'}),/Unknown exchange source/);
});


test('48 distinct finished hours are admitted even with alternating query timing',async()=>{
  let at=instant;
  const seen=[];
  const archive=new ExchangeArchive({now:()=>at});
  const poller=createHourPoller({archive,now:()=>at,history:{fetchFinishedHourRaw:async(hour)=>{
    seen.push(hour);return raw(hour);
  }}});
  try{
    for(let i=0;i<48;i++){
      at=instant+i*H*1000+(i%2===0?10:5);
      assert.equal(await poller.poll(),true);
      assert.equal(await poller.poll(),false,'same-hour request cannot dispatch again');
    }
    assert.equal(seen.length,48);
    assert.equal(new Set(seen).size,48);
    assert.deepEqual(seen.slice(1).map((h,i)=>h-seen[i]),Array(47).fill(H));
    assert.equal(archive.buildDigest(league).hoursStored,48);
  }finally{poller.stop();}
});

test('official finished-hour claims survive restarts and never jump an active Retry-After',async t=>{
  let at=instant+53*60*1000+59000;
  const dir=temp(t),hits=[];
  const hour=finishedHour(at);
  const history={async fetchFinishedHourRaw(h){
    hits.push(h);
    if(h===hour)throw Object.assign(new Error('fixture rate limit'),{status:429,retryAfterMs:120000});
    return raw(h);
  }};
  const create=()=>createHourPoller({archive:new ExchangeArchive({archiveDir:dir,now:()=>at}),now:()=>at,history});
  const a=create();
  try{
    assert.equal(await a.poll(),false);assert.deepEqual(hits,[hour]);
    at+=1000;
    const b=create();
    try{
      assert.equal(await b.poll(),false);assert.deepEqual(hits,[hour]);
      at+=120000;
      assert.equal(await b.poll(),true);assert.deepEqual(hits,[hour,hour+H]);
      assert.equal(await a.poll(),false);assert.equal(hits.length,2);
    }finally{b.stop();}
  }finally{a.stop();}
});
test('custom results, cache and hourly claims stay isolated by league',async t=>{
  const seen=[];
  const a=new ExchangeArchive({now:()=>instant});
  a.ingest(raw(finishedHour(instant),[...markets(),pair(item,'divine',1000,7500,other)]));
  const client=createExchangeClient({mode:'custom',customUrl:'https://fixtures.example.org/digest',userData:temp(t),now:()=>instant,
    fetchImpl:()=>assert.fail('must not fall back to another source'),optionalRequest:async(_url,wanted)=>{
      seen.push(wanted);return {ok:true,digest:a.buildDigest(wanted)};
    }});
  try{
    const results=await Promise.all([client.getDigest(league),client.getDigest(other)]);
    assert.deepEqual(results.map(r=>r.digest.league),[league,other]);
    assert.ok(results.every(r=>r.digest.operatorUnverified===true));
    assert.equal((await client.getDigest(league)).cached,true);
    assert.equal((await client.getDigest(other)).cached,true);
    assert.deepEqual(seen,[league,other]);
  }finally{client.close();}
});

test('fresh finished-hour volume is usable; a sparse or severely truncated history still holds',()=>{
  const h=finishedHour(instant),lg='Conquerors of Wraeclast';
  const q=(rows)=>({hour:rows[0],markets:[pair('divine','exalted',100,35000,lg),
    ...(rows[1]>0?[pair(item,'divine',1000,rows[1],lg)]:[])],possiblyTruncated:rows[2]===true});
  const ask=archive=>adviseTrade({digest:archive.buildDigest(lg),item,qty:2,side:'sell',now:instant});
  for(const hours of [1,2,24]){
    const archive=new ExchangeArchive({now:()=>instant});
    for(let i=hours-1;i>=0;i--)assert.equal(archive.ingest(q([h-i*H,4000])),true);
    const checked=archive.buildDigest(lg).items.find(x=>x.id===item);
    assert.equal(checked.totalHourlyDivVol24h,4000);
    const result=ask(archive);
    assert.equal(result.strong,true);
    assert.equal(result.warnings.some(w=>w.code==='COLLECTING_HISTORY'&&w.hold===false),hours<24);
  }
  for(const truncated of [false,true]){
    const archive=new ExchangeArchive({now:()=>instant});
    for(let i=23;i>=1;i--)assert.equal(archive.ingest(q([h-i*H,0,truncated])),true);
    assert.equal(archive.ingest(q([h,400])),true);
    const checked=archive.buildDigest(lg).items.find(x=>x.id===item);
    assert.equal(checked.totalHourlyDivVol24h,truncated?null:400/24);
    const result=ask(archive);
    assert.equal(result.strong,false);
    assert.ok(result.warnings.some(w=>w.code==='THIN'&&w.hold===true));
  }
});
test('both exact 0.2x boundaries are observed without admitting an adjacent below-boundary price',()=>{
  const h=finishedHour(instant);
  for(const [prior,quote,low] of [[.1,.02,.019],[3,.6,.599]]){
    const archive=new ExchangeArchive({now:()=>instant});
    for(let i=3;i>=1;i--)assert.ok(archive.ingest(raw(h-i*H,markets(prior))));
    archive.ingest(raw(h,markets(quote)));
    assert.equal(archive.buildDigest(league).items.find(x=>x.id===item).pairs.divine.price,quote);
    const otherArchive=new ExchangeArchive({now:()=>instant});
    for(let i=3;i>=1;i--)otherArchive.ingest(raw(h-i*H,markets(prior)));
    otherArchive.ingest(raw(h,markets(low)));
    assert.equal(otherArchive.buildDigest(league).items.find(x=>x.id===item).pairs.divine,undefined);
  }
});
test('standalone scheduler obeys network permission, coalesces a foreground check and stops at close',async t=>{
  let at=instant,enabled=false,runs=0,loop,finished;
  const client=createExchangeClient({userData:temp(t),now:()=>at,canDispatch:()=>enabled,schedule:({poller})=>{
    loop=poller.poll;return ()=>{finished=true;poller.stop();};
  },fetchImpl:async()=>{
    runs++;return json({markets:markets()});
  }});
  try{
    assert.equal(await loop(),false);assert.equal(runs,0);
    enabled=true;
    const [stored,view]=await Promise.all([loop(),client.getDigest(league)]);
    assert.equal(stored,true);assert.equal(view.ok,true);assert.equal(runs,1);
    assert.equal(await loop(),false);assert.equal(runs,1);
  }finally{client.close();}
  assert.equal(finished,true);
  at+=H*1000;
  assert.equal(await loop(),false);assert.equal(runs,1);
});
test('short-history SPIKE keeps its 12h cooldown across subsequent flat hours and catches exact -25% drops',()=>{
  const base=finishedHour(instant);
  const a=new ExchangeArchive({now:()=>instant+10*H*1000});
  const prices=[4,4,6,6,6,6,6,6,6,6];
  for(let i=0;i<prices.length;i++){
    assert.equal(a.ingest({hour:base+i*H,markets:[pair('divine','exalted',100,35000,league),pair(item,'divine',1000,1000*prices[i],league)]}),true);
  }
  const d4=a.buildDigest(league,{now:(base+3*H+3600+60)*1000});
  assert.equal(d4.items.find(x=>x.id===item).spikeCooldownActive,true);
  const d9=a.buildDigest(league,{now:(base+9*H+3600+60)*1000});
  assert.equal(d9.items.find(x=>x.id===item).spikeCooldownActive,true);
  const b=new ExchangeArchive({now:()=>instant+2*H*1000});
  assert.equal(b.ingest({hour:base,markets:[pair('divine','exalted',100,35000,league),pair(item,'divine',1000,692,league)]}),true);
  assert.equal(b.ingest({hour:base+H,markets:[pair('divine','exalted',100,35000,league),pair(item,'divine',1000,519,league)]}),true);
  assert.equal(b.buildDigest(league,{now:(base+H+3600+60)*1000}).items.find(x=>x.id===item).spikeCooldownActive,true);
  const c=new ExchangeArchive({now:()=>instant+8*H*1000});
  const drift=[5,4.8,4.6,4.4,4.2,4,5];
  for(let i=0;i<drift.length;i++)
    assert.equal(c.ingest({hour:base+i*H,markets:[pair('divine','exalted',100,35000,league),pair(item,'divine',1000,1000*drift[i],league)]}),true);
  assert.equal(c.buildDigest(league,{now:(base+6*H+3600+60)*1000}).items.find(x=>x.id===item).spikeCooldownActive,true);
  const d=new ExchangeArchive({now:()=>instant+16*H*1000});
  const doubleJump=[4,4,6,6,6,6,6,6,6,6,6,6,6,6,9];
  for(let i=0;i<doubleJump.length;i++)
    assert.equal(d.ingest({hour:base+i*H,markets:[pair('divine','exalted',100,35000,league),pair(item,'divine',1000,1000*doubleJump[i],league)]}),true);
  assert.equal(d.buildDigest(league,{now:(base+14*H+3600+60)*1000}).items.find(x=>x.id===item).spikeCooldownActive,true);
  const flat38=new ExchangeArchive({now:()=>instant+40*H*1000});
  for(let i=0;i<38;i++)
    assert.equal(flat38.ingest({hour:base+i*H,markets:[pair('divine','exalted',100,35000,league),pair(item,'divine',1000,1000*(i<2?4:6),league)]}),true);
  assert.equal(flat38.buildDigest(league,{now:(base+24*H+3600+60)*1000}).items.find(x=>x.id===item).spikeCooldownActive,false);
  const gap=new ExchangeArchive({now:()=>instant+6*H*1000});
  for(const [i,p] of [[0,4],[1,4],[2,4],[4,6]])
    assert.equal(gap.ingest({hour:base+i*H,markets:[pair('divine','exalted',100,35000,league),pair(item,'divine',1000,1000*p,league)]}),true);
  assert.equal(gap.buildDigest(league,{now:(base+4*H+3600+60)*1000}).items.find(x=>x.id===item).spikeCooldownActive,true);
  // Unconvertible intermediate hour (divPrice: null) preserves prior lastSeen price for SPIKE detection
  const unconv=new ExchangeArchive({now:()=>instant+6*H*1000});
  for(let i=0;i<3;i++)
    assert.equal(unconv.ingest({hour:base+i*H,markets:[pair('divine','exalted',100,35000,league),pair(item,'divine',1000,4000,league)]}),true);
  assert.equal(unconv.ingest({hour:base+3*H,markets:[pair('divine','exalted',100,35000,league),pair(item,'chaos',1000,100000,league)]}),true);
  assert.equal(unconv.ingest({hour:base+4*H,markets:[pair('divine','exalted',100,35000,league),pair(item,'divine',1000,6000,league)]}),true);
  assert.equal(unconv.buildDigest(league,{now:(base+4*H+3600+60)*1000}).items.find(x=>x.id===item).spikeCooldownActive,true);
  // Dip recovery crossing +25% vs 24h ago after an old spike still flags SPIKE without restarting on flat hours
  const rec=new ExchangeArchive({now:()=>instant+70*H*1000});
  const series=[2,5,...Array(27).fill(5),...Array(17).fill(4),4.2,4.4,4.6,4.8,5.0,5.2,5.19,5.19];
  for(let i=0;i<series.length;i++)
    assert.equal(rec.ingest({hour:base+i*H,markets:[pair('divine','exalted',100,35000,league),pair(item,'divine',1000,Math.round(1000*series[i]),league)]}),true);
  assert.equal(rec.buildDigest(league,{now:(base+(series.length-1)*H+3600+60)*1000}).items.find(x=>x.id===item).spikeCooldownActive,true);
  // Floating-point noise on constant-ratio flat hours does not restart an expired SPIKE cooldown
  const fp=new ExchangeArchive({now:()=>instant+30*H*1000});
  for(let i=0;i<25;i++){
    const units=i===24?101:100;
    const exPerItem=i<2?1400:2135;
    assert.equal(fp.ingest({hour:base+i*H,markets:[pair('divine','exalted',100,35000,league),pair(item,'exalted',units,units*exPerItem,league)]}),true);
  }
  assert.equal(fp.buildDigest(league,{now:(base+24*H+3600+60)*1000}).items.find(x=>x.id===item).spikeCooldownActive,false);
});
