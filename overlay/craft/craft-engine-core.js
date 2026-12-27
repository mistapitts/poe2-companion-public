'use strict';

const { performance } = require('node:perf_hooks');
const { buildModel,rootState,hitMask,countBits,fail,number,LOCK,ID }=require('./craft-rules');
const { actionsFor,transition,whittleProof }=require('./craft-actions');

const MEMORY_LIMIT=150*1024*1024;
const DEFAULT_STATES=220000;
const MARGIN=12*1024*1024;
const RESET=-1, FINISHED=-2, BUY=-3, UNSET=-4;
const EPS=1e-10;

class StateTable {
  constructor(max, slots) {
    this.max=max; this.width=slots+1; this.size=0;
    const capacity=2**Math.ceil(Math.log2(Math.max(8,max*2)));
    if (max*(this.width*4+48)+capacity*4+MARGIN >= MEMORY_LIMIT) fail('OVER_BUDGET','Try dropping or loosening one goal.');
    this.data=new Int32Array(max*this.width);
    this.hash=new Int32Array(capacity);
  }
  idOf({ rarity,slots }, insert=false) {
    let digest=(rarity+23)|0;
    for (const slot of slots) digest=Math.imul(digest^slot, 0x01000193);
    let bucket=digest&(this.hash.length-1);
    for (;;bucket=(bucket+1)&(this.hash.length-1)) {
      const id=this.hash[bucket]-1;
      if(id===-1) {
        if(!insert) return -1;
        if(this.size>=this.max) fail('OVER_BUDGET','This plan has too many possible items. Drop or loosen one goal.');
        const i=this.size++, off=i*this.width;
        this.data[off]=rarity;
        this.data.set(slots,off+1);this.hash[bucket]=i+1;
        return i;
      }
      const off=id*this.width;
      if(this.data[off]===rarity && slots.every((n,i)=>this.data[off+i+1]===n) &&
          (slots.length===this.width-1||this.data[off+slots.length+1]===0)) return id;
    }
  }
  get(id) {
    const off=id*this.width, slots=[];
    for(let n=1;n<this.width && this.data[off+n];n++) slots.push(this.data[off+n]);
    return { rarity:this.data[off], slots };
  }
}

function makeBudget({ slim=false, check=()=>{}, maxWork=slim?7e6:28e6, maxMs=slim?20000:115000, rss }={}) {
  const measureMem = typeof rss === 'function'
    ? rss
    : () => {
        const u = process.memoryUsage();
        return u.heapUsed + u.external;
      };
  const start=performance.now();
  let work=0,peak=0, paused=0;
  const tick=()=>{
    if(++work % 512!==0) return;
    paused+=Number(check())||0;
    peak=Math.max(peak,measureMem());
    if(peak>=MEMORY_LIMIT-MARGIN || work>maxWork || performance.now()-start-paused>maxMs) {
      fail('OVER_BUDGET','Try dropping or loosening one goal to get a reliable plan.');
    }
  };
  tick.stats=()=>({ work,ms:performance.now()-start-paused,peakRss:Math.max(peak,measureMem()) });
  return tick;
}

function createProblem(request, options={}) {
  const model=buildModel(request,options);
  const root=rootState(model, request.item);
  const base=number(request.basePrice,0,1e9,'the cost of one base');
  const buy=request.finishedPrice==null ? Infinity : number(request.finishedPrice,0,1e9,'the finished price');
  const cap=request.budget==null ? Infinity : number(request.budget,0,1e12,'the crafting budget');
  const clicked=request.preferFewerClicks===true?Math.max(0.01,base*0.005):0;
  const sales=new Map();
  for(const sale of Array.isArray(request.saleValues)?request.saleValues.slice(0,64):[]) {
    if(!sale || sale.confidence==='red' || !Number.isInteger(sale.mask) || sale.mask<1 || sale.mask>63) continue;
    const net=sale.fastSell;
    if(Number.isFinite(net)&&net>0) sales.set(sale.mask,Math.min(net,Math.max(0,base-0.0001)));
  }
  const wanted=(1<<model.goals.length)-1;
  const done=s=>hitMask(model,s.slots)===wanted;
  const terminal=done(root);
  const states=new StateTable(terminal?2:Math.min(options.maxStates || DEFAULT_STATES,options.slim?65000:DEFAULT_STATES),model.limits[0]+model.limits[1]);
  const white=states.idOf({rarity:0,slots:[]},true), start=states.idOf({rarity:root.rarity,slots:model.canonical(root.slots)},true);
  const actions=terminal?[]:actionsFor(model,request,options);
  const tick=options.tick||makeBudget(options);
  const resetCost=s=>base+clicked-(sales.get(hitMask(model,s.slots))||0);
  const visit=(s,a,cb,value,exact=false)=>{
    let sum=0;
    const legal=transition(model,s,a,(next,p)=>{sum+=p;cb(next,p);},{value,tick,exact});
    return legal&&Math.abs(sum-1)<1e-8;
  };
  for(let idx=0;!terminal&&idx<states.size;idx++) {
    tick();
    const s=states.get(idx);
    if(done(s)) continue;
    for(const action of actions) {
      tick();
      visit(s,action,next=>states.idOf(next,true));
    }
  }
  return { request,model,root,base,buy,cap,clicked,states,white,start,actions,tick,done,resetCost,visit,wanted,terminal };
}

// Recompute neighbours for each pass; the graph stores no transition lists.
function solvePolicy(problem,{ maxRounds=55, evaluatePasses=6000, warmPolicy }={}) {
  const { states,white,buy,base,actions,tick,done,resetCost,visit,clicked }=problem;
  const n=states.size,order=new Int32Array(n),policy=new Int32Array(n),rank=new Int32Array(n);
  const a=new Float64Array(n),b=new Float64Array(n),values=new Float64Array(n);
  policy.fill(UNSET);
  let front=0,back=n-1;
  for(let i=0;i<n;i++) {
    const s=states.get(i);
    if(s.slots.some(code=>code&LOCK)) order[front++]=i; else order[back--]=i;
    if(done(s)){ rank[i]=1; policy[i]=FINISHED; }
    else if(Number.isFinite(buy)){ rank[i]=1;policy[i]=BUY; }
  }
  function sums(i,j, read) {
    const s=states.get(i), act=actions[j];
    let stay=0,A=0,B=0;
    const score = next => {
      const k=states.idOf(next);
      return k>=0?values[k]:Infinity;
    };
    if(!visit(s,act,(next,p)=>{
      const k=states.idOf(next);
      if(k<0){A=Infinity;return;}
      if(k===i)stay+=p;else{
        const [x,y]=read(k);
        A+=p*x; B+=p*y;
      }
    },score)||stay>=1-EPS||!Number.isFinite(A)) return null;
    return [(act.cost+clicked+A)/(1-stay),B/(1-stay)];
  }
  // Mark states with a positive-probability path to a finish. A policy that
  // always leaves such a path cannot have a closed non-finishing class.
  for(let pass=1;pass<=32;pass++) {
    let changed=false;
    for(const i of order) {
      tick();
      if(rank[i])continue;
      let found=false;
      for(let j=0;j<actions.length;j++) {
        let exits=false;
        const legal=visit(states.get(i),actions[j],next=>{
          const k=states.idOf(next);
          if(k>=0&&rank[k]&&rank[k]<=pass) exits=true;
        });
        if(legal&&exits){rank[i]=pass+1;policy[i]=j;changed=found=true;break;}
      }
      if(!found&&i!==white&&rank[white]&&rank[white]<=pass) {
        rank[i]=pass+1;policy[i]=RESET;changed=true;
      }
    }
    if(!changed)break;
  }
  if(!rank[white] || policy.some(j=>j===UNSET)) fail('UNREACHABLE','No verified way to finish all goals with the allowed materials.');
  let X=0;
  function evaluate() {
    // Retry probability is separate from item cost, including explicit resets.
    for(let pass=0;pass<evaluatePasses;pass++) {
      if((pass&15)===0)tick();
      let error=0;
      for(const i of order) {
        tick();
        const p=policy[i];
        const pair=p===FINISHED?[0,0]:p===BUY?[buy,0]:p===RESET?[resetCost(states.get(i)),1]:sums(i,p,k=>[a[k],b[k]]);
        if(!pair) return false;
        error=Math.max(error,Math.abs(a[i]-pair[0])/Math.max(1,Math.abs(pair[0])),Math.abs(b[i]-pair[1]));
        a[i]=pair[0];b[i]=pair[1];
      }
      if(error<1e-8) {
        if(b[white]>=1-EPS) return false;
        X=a[white]/(1-b[white]);
        if(!Number.isFinite(X)) return false;
        for(let i=0;i<n;i++) values[i]=a[i]+b[i]*X;
        return true;
      }
    }
    return false;
  }
  // Only reuse a deterministic known-valid action set; an improper warm
  // policy is discarded in full rather than publishing a stale answer.
  if(warmPolicy && warmPolicy.length===n) {
    const fresh=policy.slice();
    for(let i=0;i<n;i++) if(warmPolicy[i]>=0 && warmPolicy[i]<actions.length && policy[i]!==FINISHED) policy[i]=warmPolicy[i];
    if(!evaluate()){ policy.set(fresh); a.fill(0); b.fill(0); values.fill(0); }
  }
  let settled=false;
  for(let iteration=0;iteration<maxRounds;iteration++) {
    if(!evaluate()) fail('NO_CONVERGENCE','This craft could not be priced reliably. Try fewer goals.');
    let changes=0;
    const next=policy.slice();
    for(const i of order) {
      tick();
      if(policy[i]===FINISHED)continue;
      const s=states.get(i);
      let chosen=policy[i], best=values[i];
      if(i!==white&&resetCost(s)+X<best-EPS){chosen=RESET;best=resetCost(s)+X;}
      if(buy<best-EPS){chosen=BUY;best=buy;}
      for(let j=0;j<actions.length;j++){
        const x=sums(i,j,k=>[values[k],0])?.[0];
        if(x!=null&&x<best-Math.max(EPS,Math.abs(best)*1e-11)){chosen=j;best=x;}
      }
      if(chosen!==policy[i]){next[i]=chosen;changes++;}
    }
    if(!changes){settled=true;break;}
    policy.set(next);
  }
  if(!settled) fail('NO_CONVERGENCE','This craft could not be priced reliably. Try fewer goals.');
  const worth=i=>Math.max(0,base+X-values[i]);
  return { ...problem,policy,a,b,values,X,worth,sums,stats:tick.stats?.() };
}

function solveCraft(request, options={}) {
  const coarse=options.coarse===true;
  let prune=options.prune;
  if(prune==null && Number.isFinite(options.coarseX)) prune=options.coarseX+request.basePrice;
  const problem=createProblem(request,{...options,coarse,prune});
  if(problem.terminal) {
    const policy=new Int32Array(problem.states.size).fill(UNSET);
    const values=new Float64Array(problem.states.size).fill(Infinity);
    policy[problem.start]=FINISHED;values[problem.start]=0;
    return {...problem,policy,values,X:0,worth:()=>null,stats:problem.tick.stats?.()};
  }
  return solvePolicy(problem,options);
}

function policyEdges(solution,i) {
  const {states,policy,white,buy,resetCost,actions,visit}=solution;
  const p=policy[i],s=states.get(i);
  if(p===FINISHED) return [];
  if(p===BUY) return [{to:-1,p:1,cost:buy,materials:[],click:'Buy finished'}];
  if(p===RESET) return [{to:white,p:1,cost:resetCost(s)-solution.clicked,
    gross:solution.base,reset:true,materials:[],click:'Start over'}];
  const action=actions[p],edges=new Map();
  if(!action || !visit(s,action,(next,mass)=>{
    const to=states.idOf(next); edges.set(to,(edges.get(to)||0)+mass);
  }, next=>solution.values[states.idOf(next)]??Infinity) || edges.has(-1)) {
    fail('UNVERIFIED_TRANSITION','That next result was not verified in this plan.');
  }
  return [...edges].map(([to,p])=>({to,p,cost:action.cost,materials:action.materials,click:action.name||action.kind}));
}

function exactStep(solution, state, stateId) {
  const { states,model,actions,values,clicked,X,buy,done,resetCost }=solution;
  if(done(state))return {p:FINISHED,value:0,edges:[]};
  let work=0;
  const tick=()=>{if(++work>35000)fail('REPLAN_REQUIRED','There are too many exact next results. Make a new plan for this item.');};
  const scored=[];
  if(state.rarity!==0||state.slots.length)scored.push({p:RESET,value:resetCost(state)+X,edges:[],key:[0,0,0,0]});
  if(Number.isFinite(buy))scored.push({p:BUY,value:buy,edges:[],key:[0,0,0,0]});
  const mask=hitMask(model,state.slots);
  for(const [p,action] of actions.entries()) {
    const dest=new Map();
    let mass=0,unsupported=false,stay=0,cost=action.cost+clicked,risk=0;
    try{
      const legal=transition(model,state,action,(next,probability)=>{
        const to=states.idOf(next);
        mass+=probability;
        // In the compressed model a matching bucket is not an actual self-loop.
        // Price a repeated bucket at its solved value, not as a free retry.
        if(to<0){unsupported=true;return;}
        dest.set(to,(dest.get(to)||0)+probability);
        if(to===stateId&&!model.compact) stay+=probability;
        else cost+=probability*values[to];
        if((hitMask(model,next.slots)&mask)!==mask)risk+=probability;
      }, { exact:true,tick,value:next=>values[states.idOf(next)]??Infinity });
      if(!legal||unsupported||Math.abs(mass-1)>1e-8||stay>=1-EPS)continue;
    }catch(error) {
      if(error.code==='REPLAN_REQUIRED')break;
      throw error;
    }
    scored.push({p,value:cost/(1-stay),edges:[...dest].map(([to,p])=>({to,p})),
      key:[new Set(action.materials.map(x=>x.name)).size,Number(action.thin||action.check.length>0),risk,1+action.omens.length]});
  }
  if(!scored.length)fail('REPLAN_REQUIRED','This exact item was not covered by the plan. Refresh it before crafting.');
  const minimum=Math.min(...scored.map(x=>x.value));
  const shortlist=scored.filter(x=>x.value<=minimum+Math.max(EPS,minimum*.005));
  shortlist.sort((x,y)=> {
    for(let i=0;i<x.key.length;i++) if(x.key[i]!==y.key[i])return x.key[i]-y.key[i];
    return x.value-y.value||x.p-y.p;
  });
  return {...shortlist[0],limited:work>35000};
}
function rootDecision(solution,state=solution.root,i=solution.start) {
  const initial=state===solution.root&&i===solution.start;
  if(initial&&solution.initialDecision)return solution.initialDecision;
  const result=exactStep(solution,state,i);
  if(result.limited) fail('REPLAN_REQUIRED','There are too many exact next results. Make a new plan for this item.');
  if(initial)solution.initialDecision=result;
  return result;
}

// Match the recommended card for step zero, including Omens, then follow
// the solved continuation policy. Do not carry this into IPC or disk cache.
function firstTrialEdges(solution) {
  if (!solution.request.item||!solution.model.compact) return null;
  const root=rootDecision(solution), action=solution.actions[root.p];
  if(root.p===FINISHED)return [];
  if(root.p===BUY)return [{to:-1,p:1,cost:solution.buy,materials:[],click:'Buy finished'}];
  if(root.p===RESET)return [{to:solution.white,p:1,cost:solution.resetCost(solution.root)-solution.clicked,
    gross:solution.base,reset:true,materials:[],click:'Start over'}];
  return root.edges.map(edge=>({...edge,cost:action.cost,materials:action.materials,
    click:[action.name||action.kind,...action.omens].join(' + ')}));
}

function stepCard(solution,item) {
  const { model,states,policy,actions,values,start,base,X,cap }=solution;
  const actual=item ? rootState(model,item):solution.request.item ? solution.root : null;
  if(actual&&solution.done(actual)){
    return { click:{use:'Finished',omens:[],cost:0},chance:{kind:'target',hit:0,kept:0,basis:model.basis},
      if_miss:[],remaining:{average:0},worth:null,stop:false,sell_above:null,buy_below:null,buy_half_below:null,
      insideBudgetLimit:Number.isFinite(cap)?cap:null,why:'All your goals are already on this item.',
      flags:[],coverageNote:null,whittling:null,budgetWarning:null };
  }
  const i=actual?states.idOf({rarity:actual.rarity,slots:model.canonical(actual.slots)}):start;
  if(i<0) fail('REPLAN_REQUIRED','This item differs from the solved plan. Refresh the plan for its exact modifiers.');
  const state=actual||states.get(i);
  const exact=actual&&model.compact ? rootDecision(solution,state,i) : null;
  const p=exact?.p??policy[i], action=actions[p], current=hitMask(model,state.slots), total=exact?.value??values[i];
  const worth=Math.max(0,base+X-total);
  const odds={hit:0,kept:0};
  const losses=new Map();
  if(action) for(const edge of (exact?exact.edges:policyEdges(solution,i))){
    const nextState=states.get(edge.to),next=hitMask(model,nextState.slots);
    const nextChoice=policy[edge.to];
    if((next&~current)!==0){
      odds.hit+=edge.p;
      if(nextChoice!==RESET&&nextChoice!==BUY) odds.kept+=edge.p;
    } else {
      const branch={ share:edge.p,item:countBits(next)+' of '+model.goals.length+' goals',
        next:nextChoice===RESET?'Start over':nextChoice===BUY?'Buy finished':nextChoice===FINISHED?'Finished':
          actions[nextChoice]?.name||actions[nextChoice]?.where||'Review this item',worth:solution.worth(edge.to) };
      const key=branch.item+'|'+branch.next;
      const prior=losses.get(key);
      if(prior){prior.worth=(prior.worth*prior.share+branch.worth*edge.p)/(prior.share+edge.p);prior.share+=edge.p;}
      else losses.set(key,branch);
    }
  }
  const bans=new Set((Array.isArray(solution.request.bans)?solution.request.bans:[]).map(name=>String(name).toLowerCase()));
  const priced=Object.keys(solution.request.prices||{}).filter(name=>!bans.has(name.toLowerCase()));
  const missingRules=priced.some(name=>
    (/Essence|Alloy/i.test(name)&&!model.materialRules.some(x=>x.material===name))||
    (/\b(?:Jawbone|Rib|Collarbone|Cranium)\b/i.test(name)&&!model.revealRows.some(rows=>rows.length))||
    (/Omen of Catalysing Exaltation/i.test(name)&&!model.catalystRules.length)||
    (/^Bloodvial of /i.test(name)&&!model.bloodforgedRules?.some(x=>x.vial===name)));
  const coverageNote=missingRules?'Some priced materials have no verified result for this item and were not compared.':null;
  const flags=[...new Set(['estimate',...(coverageNote?[coverageNote]:[]),...(model.compact?['later unwanted modifiers are grouped']:[]),...(action?.check||[]),...(action?.thin?['thin market']:[])])];
  if(model.basis==='community'||model.basis==='mixed estimates') flags.push('Actual cost could be about half or three times as much.');
  const toIgnore=p===RESET||p===BUY;
  const materialThreshold=total-(p!==RESET&&p!==BUY&&p!==FINISHED?solution.clicked:0);
  const directionOnly=p!==FINISHED&&model.basis==='equal'&&model.goals.length>=5;
  return {
    click: action?{use:action.name||(action.kind==='reveal'?'Reveal the hidden modifier':'Finish the marked modifier'),
      omens:action.omens,cost:action.cost,where:action.where||'inventory'}:
      {use:p===RESET?'Start over':p===BUY?'Buy finished':'Finished',omens:[],cost:p===RESET?base:p===BUY?solution.buy:0},
    chance:{kind:'target',...odds,basis:model.basis},
    if_miss:[...losses.values()].sort((a,b)=>b.share-a.share).slice(0,3).map(row=>directionOnly?{...row,worth:null}:row),
    remaining:{average:directionOnly?null:Math.max(0,materialThreshold)}, worth:directionOnly?null:worth,
    stop:p===RESET||(!toIgnore&&p!==FINISHED&&state.rarity!==0&&worth<=1e-8), sell_above:directionOnly?null:worth, buy_below:directionOnly?null:total,buy_half_below:directionOnly?null:worth,
    insideBudgetLimit:Number.isFinite(cap)?cap:null,
    why:p===FINISHED?'All your goals are already on this item.':p===RESET?'Starting with a new base costs less than clearing this one.':
      p===BUY?'Buying the finished item costs less than continuing.':'This click had the lowest average remaining cost among the verified options.',
    flags, coverageNote, whittling: action?whittleProof(model,state,action):null,
    budgetWarning: directionOnly?'Direction only. No reliable price for this many goals.':null,
  };
}

module.exports={ MEMORY_LIMIT,StateTable,makeBudget,createProblem,solvePolicy,solveCraft,policyEdges,stepCard,
  exactStep,firstTrialEdges,RESET,FINISHED,BUY };
