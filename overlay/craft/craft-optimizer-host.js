'use strict';

const fs=require('node:fs');
const path=require('node:path');
const { randomUUID }=require('node:crypto');
const { Worker }=require('node:worker_threads');
const { hash,normalizePlan,pastedItem,sortObject }=require('./craft-input');
const { LEDGER,own,fail }=require('./craft-rules');
const CANCEL=0,BLOCKED=1,STEP_REQ=2;
const CACHE_LIMIT=256*1024, WEIGHT_LIMIT=1024*1024;
const canceled=()=>({ok:false,code:'CANCELLED',error:'A newer craft request replaced this plan.'});

function allowedPath(profile) {
  return typeof profile==='string'&&path.isAbsolute(profile)&&!profile.startsWith('\\\\')&&!profile.startsWith('//');
}
function readDoc(filename,limit,fsImpl) {
  try {
    const st=fsImpl.lstatSync(filename);
    if(!st.isFile()||st.size>limit)return null;
    const bytes=fsImpl.readFileSync(filename);
    return bytes.length<=limit?JSON.parse(bytes.toString('utf8')):null;
  }catch {return null;}
}
function replaceDoc(filename,document,limit,fsImpl) {
  const data=JSON.stringify(document);
  if(Buffer.byteLength(data)>limit)fail('OVER_BUDGET','This local craft file is too large.');
  const tmp=filename+'.'+process.pid+'.'+randomUUID()+'.tmp';
  let created=false;
  try{
    fsImpl.writeFileSync(tmp,data,{encoding:'utf8',flag:'wx',mode:0o600});
    created=true;
    fsImpl.renameSync(tmp,filename);
    created=false;
  } finally {
    if(created)try{fsImpl.unlinkSync(tmp);}catch{}
  }
}

class CraftOptimizerHost {
  constructor({ userData='', fsImpl=fs, WorkerImpl=Worker, onProgress=()=>{}, getSlim=()=>false }={}){
    this.profile=allowedPath(userData)?userData:'';
    this.workerImpl=WorkerImpl;this.fs=fsImpl;this.onProgress=onProgress;
    this.getSlim=getSlim;
    this.worker=null;this.ready=null;this.lastStep=null;this.job=null;this.generation=0;this.seq=0;this.active=false;this.completed=false;
    this.safe=false;this.waiters=new Map();this.terminating=Promise.resolve();
  }
  pack(){return this.data||=(require('../../hub/craft-data/craft-pack.json'));}
  weightFile(){return this.profile?path.join(this.profile,'craft-user-weights.json'):null;}
  cacheFile(){return this.profile?path.join(this.profile,'craft-plan-v2-cache.json'):null;}
  readWeightDoc(){
    if(!this.weightFile())return null;
    const d=readDoc(this.weightFile(),WEIGHT_LIMIT,this.fs);
    return d?.schema===1&&d.weights&&typeof d.weights==='object'&&!Array.isArray(d.weights)?d:null;
  }
  weightsGet(){
    return {ok:true,weights:sortObject(this.readWeightDoc()?.weights||{})};
  }
  async weightsSet(input){
    if(input?.manualAction!==true||!this.weightFile()||!own(this.pack().mods,input.id)||
        !Number.isFinite(input.weight)||input.weight<=0||input.weight>1e9)fail('INPUT','Choose a valid local modifier weight.');
    await this.cancel();
    const doc=this.readWeightDoc()||{schema:1,weights:{}};
    doc.weights=sortObject({...doc.weights,[input.id]:input.weight});
    replaceDoc(this.weightFile(),doc,WEIGHT_LIMIT,this.fs);
    return {ok:true};
  }
  setSafeZone(value){
    this.safe=value===true;
    if(this.signal){
      Atomics.store(this.signal,BLOCKED,this.safe?0:1);
      Atomics.notify(this.signal,BLOCKED);
    }
  }
  async cancel(){
    this.generation++;
    this.active=false;this.completed=false;this.job=null;this.ready=null;this.lastStep=null;
    for(const {resolve} of this.waiters.values())resolve(canceled());
    this.waiters.clear();
    const worker=this.worker,signal=this.signal;
    this.worker=null;this.signal=null;
    if(signal){
      Atomics.store(signal,CANCEL,1);Atomics.store(signal,BLOCKED,0);Atomics.notify(signal,BLOCKED);
    }
    if(worker){
      try{worker.postMessage({type:'cancel',id:'cancel'});}catch{}
      this.terminating=this.terminating.then(()=>worker.terminate());
    }
    await this.terminating;
    return {ok:true};
  }
  call(type,body={}){
    if(!this.worker)return Promise.resolve({ok:false,code:'REPLAN_REQUIRED',error:'Make a new plan for this item.'});
    if(this.waiters.size>=4)return Promise.resolve({ok:false,code:'BUSY',error:'Wait for the current craft check.'});
    const id=String(++this.seq);
    return new Promise(resolve=>{
      this.waiters.set(id,{resolve,type,item:body.item||null});
      try{this.worker.postMessage({type,id,...body});}
      catch{this.waiters.delete(id);resolve(canceled());}
    });
  }
  async plan(input){
    let request;
    try{request=normalizePlan(input,this.pack());}
    catch(error){await this.cancel();throw error;}
    const cacheKey=hash({request,revision:LEDGER.ruleVersion+'/planner-2-r8',pack:this.pack().client,
      weights:this.readWeightDoc()});
    if(this.worker&&this.completed&&this.waiters.size===0&&this.job?.request.planShape===request.planShape&&
        request.priceHour!==null&&request.priceHour>this.job.request.priceHour){
      this.job={request,cacheKey};
      this.ready=null;this.lastStep=null;this.lastItem=request.item||null;this.readyUpgradeHint=null;this.completed=false;this.active=false;
      return this.call('plan',{request});
    }
    const stop=this.cancel(), token=this.generation;
    await stop;
    if(token!==this.generation)return canceled();
    const cached=this.cacheFile()&&readDoc(this.cacheFile(),CACHE_LIMIT,this.fs);
    if(request.priceHour!==null&&cached?.schema===1&&cached.cacheKey===cacheKey&&cached.summary?.ok===true) {
      this.onProgress({...cached.summary,stage:'cached'});
    }
    const mem=new SharedArrayBuffer(12);
    this.signal=new Int32Array(mem);
    this.setSafeZone(this.safe);
    const worker=new this.workerImpl(path.join(__dirname,'craft-worker.js'),{workerData:{
      signal:mem,userData:this.profile,slim:this.getSlim()===true,
    },resourceLimits:{ maxOldGenerationSizeMb:64,maxYoungGenerationSizeMb:8,stackSizeMb:3 }});
    this.worker=worker;this.job={request,cacheKey};this.lastItem=request.item||null;this.readyUpgradeHint=null;
    const breakWorker=()=>{
      if(this.worker!==worker)return;
      this.worker=null;this.signal=null;this.active=false;this.completed=false;
      for(const {resolve} of this.waiters.values())resolve({ok:false,code:'WORKER_STOPPED',error:'The craft worker ended. Try fewer goals.'});
      this.waiters.clear();
    };
    worker.on('error',breakWorker); worker.on('exit',breakWorker);
    worker.on('message',msg=>{
      if(this.worker!==worker||token!==this.generation||!msg||typeof msg.id!=='string')return;
      const {id,event,...result}=msg;
      if(event==='first'||event==='refined'||event==='result'){
        if(result.step){
          this.ready=result.step;this.lastStep=result.step;this.lastItem=this.job?.request?.item||null;
          this.readyUpgradeHint=result.upgradeHint||null;
        } else if(event==='result'&&result.ok===false){
          this.ready=null;this.lastStep=null;this.readyUpgradeHint=null;
        }
        if(result.step&&result.ok)this.active=true;
        this.onProgress({...result,stage:event});
        if(event==='result')this.completed=true;
        if(event==='result'&&result.ok&&this.job?.request.priceHour!==null&&this.cacheFile()) {
          try{replaceDoc(this.cacheFile(),{schema:1,cacheKey:this.job.cacheKey,summary:result},CACHE_LIMIT,this.fs);}catch{}
        }
      }
      if(event==='progress'){this.onProgress({...result,stage:event});}
      const waiter=this.waiters.get(id);
      if(waiter&&(event==='first'||event==='progress'||event==='result'||event==='reply')){
        if(event==='reply'&&waiter.type==='step'&&result.ok&&result.step){
          this.lastStep=result.step;
          if(waiter.item)this.lastItem=waiter.item;
        }
        this.waiters.delete(id);waiter.resolve(result);
      }
    });
    return this.call('plan',{request});
  }
  async step(input){
    if(!this.job) return {ok:false,code:'REPLAN_REQUIRED',error:'Make a new plan for this item.'};
    if(!input?.rawText && this.ready)return {ok:true,step:this.ready,...(this.readyUpgradeHint?{upgradeHint:this.readyUpgradeHint}:{})};
    let item;
    try{
      item=pastedItem(input?.rawText,this.job.request.baseId,this.job.request.pool,this.pack());
    }catch(error){
      await this.cancel();
      throw error;
    }
    if(hash(item)===hash(this.job.request.item)&&this.ready){
      this.lastStep=this.ready;
      this.lastItem=this.job.request.item;
      try{this.worker?.postMessage({type:'resetStep',id:'0'});}catch{}
      return {ok:true,step:this.ready,...(this.readyUpgradeHint?{upgradeHint:this.readyUpgradeHint}:{})};
    }
    const prior=this.lastItem||this.job.request.item;
    const locksOf=x=>(x?.mods||[]).filter(m=>m.fractured).map(m=>m.id);
    const priorLocks=locksOf(prior), nextLocks=new Set(locksOf(item));
    const lostExistingLock=prior&&priorLocks.some(id=>!nextLocks.has(id));
    const lastClick=this.lastStep?.click?.use||this.ready?.click?.use||'';
    const addedUnexpectedLock=prior&&nextLocks.size>priorLocks.length&&
      !prior.mods?.some(m=>m.mark)&&!/Fracturing|Finish the marked|Varric|bench|Bloodvial|Essence/i.test(lastClick);
    if(item.itemLevel!==this.job.request.itemLevel || lostExistingLock || addedUnexpectedLock) {
      await this.cancel();
      return {ok:false,code:'REPLAN_REQUIRED',error:'This item has a different level or locked modifiers. Make a new plan.'};
    }
    if(!this.safe&&!this.completed) return {ok:false,code:'PAUSED',error:'The full craft plan waits until you are in town or your hideout.'};
    if(this.signal&&(!this.completed||this.waiters.size>0)) {
      Atomics.store(this.signal,STEP_REQ,1);
      Atomics.notify(this.signal,BLOCKED);
    }
    return this.call('step',{item});
  }
  variant(input){
    if(!this.safe)return {ok:false,code:'PAUSED',error:'Compare larger craft plans in town or your hideout.'};
    if(input?.manualAction!==true)return {ok:false,code:'INPUT',error:'Choose a plan comparison in Craft Helper.'};
    return this.call('variant',{
      kind:input.kind==='ban'||input.kind==='shorter'?input.kind:'ranked',
      material:typeof input.material==='string'?input.material.slice(0,110):null,
      counts:undefined,
    });
  }
}

module.exports={ CraftOptimizerHost };
