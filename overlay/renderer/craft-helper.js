'use strict';

function readCraftClipboardOnce(readClipboard) {
  return typeof readClipboard === 'function' ? readClipboard() : undefined;
}

/* Guided Craft Helper. The only mounted controller in the Public build. */
(() => {
  'use strict';
  const STORE = 'craft-guided-project-v2';
  const SNAPSHOT = 'craft-guided-market-v2';
  const groups = [
    ['One hand', /one hand|dagger|wand|sceptre|spear/i],
    ['Two hands', /two hand|crossbow|^bows?$|quartersta|^staves$|talisman|trap/i],
    ['Off hand', /shield|targe|buckler|foci|quiver/i],
    ['Armour', /helmet|body armou?r|glove|boot/i],
    ['Jewellery', /ring|amulet|belt|jewel/i],
  ];
  const MATERIALS = ['Orb of Transmutation','Greater Orb of Transmutation','Perfect Orb of Transmutation',
    'Orb of Augmentation','Greater Orb of Augmentation','Perfect Orb of Augmentation','Regal Orb','Greater Regal Orb',
    'Perfect Regal Orb','Exalted Orb','Greater Exalted Orb','Perfect Exalted Orb','Orb of Alchemy','Chaos Orb',
    'Greater Chaos Orb','Perfect Chaos Orb','Orb of Annulment','Fracturing Orb','Crimson Iron','Sanguine Iron',
    'Sovereign Iron','Scarlet Hide','Incurable Hide','Undying Hide','Vermilion Gold','Auric Gold','Eternal Gold',
    'Sanguar Resin','Sanguar Thread','Sanguar Oil',
    'Preserved Jawbone','Preserved Rib','Preserved Collarbone','Preserved Cranium',
    'Greater Essence of the Body','Greater Essence of Insulation','Greater Essence of Thawing','Greater Essence of Grounding',
    'Greater Essence of Haste','Essence of the Breach','Essence of Horror','Essence of Insanity','Bloodbound Essence','Essence of the Sanguar',
    'Flesh Catalyst','Neural Catalyst','Carapace Catalyst',"Xoph's Catalyst","Tul's Catalyst","Esh's Catalyst",
    "Chayula's Catalyst","Uul-Netol's Catalyst",'Reaver Catalyst','Sibilant Catalyst','Skittering Catalyst','Adaptive Catalyst',
    'Bloodvial of Komaki','Bloodvial of Eldra','Bloodvial of Rithva','Bloodvial of Sevira',
    'Omen of Whittling','Omen of Greater Exaltation','Omen of Sinistral Exaltation','Omen of Dextral Exaltation',
    'Omen of Catalysing Exaltation','Omen of Sinistral Necromancy','Omen of Dextral Necromancy','Omen of Abyssal Echoes',
    'Omen of the Sovereign','Omen of the Liege','Omen of the Blackblooded','Omen of Light',
    'Omen of Sinistral Annulment','Omen of Dextral Annulment','Omen of Sinistral Erasure','Omen of Dextral Erasure',
    'Omen of Sinistral Crystallisation','Omen of Dextral Crystallisation',
    'Divine Orb','Vaal Orb',"Hinekora's Lock",'Mirror of Kalandra'];
  const special = new Set(["Hinekora's Lock",'Mirror of Kalandra']);
  const WORDS = Object.freeze({
    NO_ITEM:'No item found. Hover it in game, press Ctrl+Alt+C, then paste here.',
    SHORT_TEXT:'This text is missing details. Copy the item from the game with Ctrl+Alt+C.',
    UNIDENTIFIED:'Identify the item in game, then copy and paste it again.',
    LOCKED_ITEM:'This item cannot be crafted any further.',
    LOCKED_STAT:'One stat is locked for good, so you cannot use the bench on this item.',
    UNKNOWN_STAT:'One stat could not be read. It still takes up a slot. Check the copy before you continue.',
    UNREACHABLE:'Nothing can finish with these choices. Try a lower number or allow an Exalted Orb.',
    BASE_NOT_FOUND:'The game copy does not match a known base. Pick the base first or try a fresh copy.',
    BUDGET_SMALL:'This budget may not cover the job. Raise it or look for a safer plan.',
    OLD_PRICE:'These prices are from an earlier hour. Check the hour before spending.',
    NO_PRICE:'There is no recent price for this. Enter one, or leave it out.',
    OFFLINE:'Offline. Use your saved or entered prices.',
    BROWSER_ONLY:'“Use the trade website only on this PC” is on. No price request was sent. Enter a price to plan.',
    RATE_LIMITED:'The exchange asked us to wait. Use saved prices now or try again later.',
    BUSY:'That price check is already running.',
    PATCH:'New patch. These odds may be out of date.',
    WORKING:'Still working out the best price.',
    OVER_BUDGET:'That is a lot for one item. Drop one goal or loosen it.',
    NO_ODDS:'Random. No reliable odds yet.',
    PAUSED:'The longer check waits until you are in town or your hideout.',
    NO_CONVERGENCE:'There is no reliable answer for these choices yet. Try fewer goals.',
    REPLAN_REQUIRED:'This copy needs a fresh plan before you use another currency.',
    UNVERIFIED_ITEM:'Check the full in-game copy before you use another currency.',
    WORKER_STOPPED:'The longer check ended. Try fewer goals, or start again.',
    UNAVAILABLE:'This part of Craft Helper is not available right now.',
    UNVERIFIED_TRANSITION:'There is not enough information to show a safe next step.',
    INPUT:'Check this item and your choices, then try again.',
  });
  const DISCLOSURE = 'Pressing F3 while hovering an item in game reads that item once. You can also press Ctrl+Alt+C (or Ctrl+C with advanced mod descriptions) in game and paste it here.';
  const FOOT = "This product isn't affiliated with or endorsed by Grinding Gear Games in any way.";
  const number = x=>typeof x==='number'&&Number.isFinite(x);
  const fmt=x=>number(x)?new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(x):'';
  const cost=x=>number(x)?fmt(x)+' Ex':'No reliable price';
  const text=x=>String(x??'');
  const list=x=>Array.isArray(x)?x:[];
  function wordsFor(p){
    if(!number(p)||p<=0)return WORDS.NO_ODDS;
    if(p>=1)return 'Certain';
    if(p>=.99)return 'Almost certain';
    if(p<.009)return 'Very unlikely';
    const options=p>.5?[[1,2],[3,5],[2,3],[3,4],[4,5],[9,10],[19,20]]:
      p>=.1?[[1,2],[2,5],[1,3],[3,10],...Array.from({length:7},(_,i)=>[1,4+i])]:
      [12,15,20,30,50,100].map(n=>[1,n]);
    const pair=p>.5?options.filter(([a,b])=>a/b<=p).at(-1):
      [...options].sort((a,b)=>Math.abs(a[0]/a[1]-p)-Math.abs(b[0]/b[1]-p))[0];
    return 'Roughly '+pair[0]+' in '+pair[1];
  }
  const goalId=g=>g.side+'|'+(Array.isArray(g.modIds)&&g.modIds.length?'id:'+g.modIds.join('|'):g.families.join('|'));
  const identity=i=>[i.baseId,i.itemLevel,i.ownerKey||''].join('|');
  let gen=0;
  function createGuidedCraftHelper({document,craftApi,readClipboard,copyClipboard,storage,getLeague,getCraftPriceSnapshot}){
    const $=id=>document.getElementById(id);
    const state={screen:'start',active:false,group:'',itemClass:'',base:null,level:null,levels:[],goals:[],
      market:null,prices:{},budget:null,basePrice:null,finPrice:null,presets:{},bans:new Set(),priceOf:{},spent:0,
      item:null,raw:'',receipt:null,plans:[],ranking:null,risk:null,step:null,choice:null,pinned:false,pendingLord:null,pendingUpgrade:null,goalModIds:{},captureKey:'F3',
      pending:null,stepAwaiting:false,rolled:false,score:null,variantReplan:false,newId:0,revision:0,priceRevision:0,pasteRev:0,busy:false,confirming:null,bestAsked:false,progressOff:null};
    function setChildren(node, ...kids){
      if(!node)return;
      if(typeof node.replaceChildren==='function'){ node.replaceChildren(...kids); return; }
      node.textContent='';
      for(const k of kids)if(k!=null)node.append(k);
    }
    function getStored(key){try{return JSON.parse(storage?.getItem(key)||'null');}catch{return null;}}
    function put(key,value){try{storage?.setItem(key,JSON.stringify(value));}catch{}}
    function notify(message){const node=$('craft-v2-status');if(node)node.textContent=message||'';}
    function el(tag,value='',attrs={},children=[]){
      const n=document.createElement(tag);
      if(value!==null)n.textContent=text(value);
      for(const [k,v] of Object.entries(attrs))if(v!==null&&v!==false&&v!==undefined)n.setAttribute(k,v===true?'':text(v));
      for(const child of children)if(child)n.append(child);
      return n;
    }
    function button(label,action,{primary=false,id,pressed}={}){
      const b=el('button',label,{id,type:'button',class:'btn '+(primary?'btn-primary craft-v2-primary':'btn-secondary'),'aria-pressed':pressed===undefined?undefined:String(pressed)});
      b.addEventListener('click',async ()=>{
        try{await action();}catch{notify(WORDS.UNAVAILABLE);}
      });
      return b;
    }
    const note=(label)=>el('p',label,{class:'craft-v2-note'});
    function field(title, type, value, changed, options={}){
      const name='craft-v2-field-'+(++state.newId);
      const n=el('input','',{type,id:name,...options});
      n.value=value??'';
      n.addEventListener('input',()=>changed(n.value));
      return el('label',title,{for:name,class:'craft-v2-field'},[n]);
    }
    const commandRow=(...parts)=>el('div',null,{class:'craft-v2-actions'},parts);
    function show(screen,focus=true){state.screen=screen;render(focus);}
    function cancel(){
      state.revision++;
      state.pending=null;state.stepAwaiting=false;state.rolled=false;state.busy=false;state.receipt=null;state.step=null;state.risk=null;state.plans=[];state.ranking=null;state.shortList=null;state.variantReplan=false;state.score=null;
      return Promise.resolve(craftApi?.cancelV2?.()).catch(()=>{});
    }
    const expirePlan=()=>{ if(state.pending||state.step||state.plans.length||state.busy)void cancel(); };
    function saveProject(){
      if(!state.base||!state.level||!state.goals.length)return;
      put(STORE,{v:2,baseId:state.base.id,itemClass:state.itemClass,pool:state.base.pool,level:state.level,
        label:state.base.name.slice(0,80),basePrice:state.basePrice,finPrice:state.finPrice,budget:state.budget,spent:state.spent,
        goals:state.goals.map(g=>({side:g.side,families:g.families,...(g.modIds?{modIds:g.modIds}:{}),minLevel:g.minLevel,count:1,label:g.label})),
        goalModIds:state.goalModIds,
        prices:state.prices,presets:state.presets,
        bans:[...state.bans].slice(0,400)});
    }
    const title=(label)=>el('h3',label,{tabindex:'-1',class:'craft-v2-title'});
    function header(label,back){
      return el('div',null,{},[back?button('Back',back):null,title(label)]);
    }
    async function catalog(input){
      if(!craftApi?.catalogV2)return {rows:[],pages:1};
      const x=await craftApi.catalogV2(input);
      return x?.ok?x:{rows:[],pages:1};
    }
    function paging(rows,step){
      if(!(rows.pages>1))return null;
      return commandRow(rows.page>0?button('Previous',()=>step(rows.page-1)):null,
        note('Page '+(rows.page+1)+' of '+rows.pages),rows.page+1<rows.pages?button('Next choices',()=>step(rows.page+1)):null);
    }
    async function chooseGroup(group, page=0){
      const x=await catalog({mode:'classes'});
      state.group=group;
      state.classes=list(x.rows).filter(c=>groups.find(row=>row[0]===group)?.[1].test(c));
      state.classPage={page,pages:Math.ceil(state.classes.length/8)};
      show('class');
    }
    async function chooseClass(itemClass,page=0){
      state.itemClass=itemClass;
      state.modes=await catalog({mode:'kinds',itemClass,page});
      show('kind');
    }
    async function otherBases(page=0){
      state.more=await catalog({mode:'bases',itemClass:state.itemClass,pool:state.base.pool,page});
      show('base');
    }
    async function chooseBase(base,level=null){
      await cancel();
      state.manualLevels=[];
      const changed=state.base?.pool!==base.pool||state.base?.id!==base.id;
      if(changed){
        if(state.base){state.basePrice=null;state.finPrice=null;}
        state.item=null;state.raw='';state.goals=[];state.goalModIds={};state.spent=0;state.bestAsked=false;state.pendingLord=null;state.pendingUpgrade=null;state.shortList=null;
      }
      state.base=base;
      state.level=level||base.itemLevel;
      state.stats=await catalog({mode:'goals',baseId:base.id});
      state.levels=await verifiedLevels();
      show(level?'goals':'level');
    }
    async function verifiedLevels(){
      if(!state.base)return [];
      const floor=Math.max(state.base.itemLevel||1,...state.goals.map(g=>g.minLevel||1));
      const rows=[...list(state.market?.baseLevels?.[state.base.id]),...list(state.manualLevels)];
      const proved=list(rows).filter(r=>Number.isInteger(r.itemLevel)&&r.itemLevel>=floor&&r.itemLevel<=100&&number(r.craftCost)&&number(r.basePrice));
      const result=proved.length>1&&craftApi?.levelsV2?await craftApi.levelsV2(proved):null;
      const compared=list(result?.rows);
      const best=[...compared].sort((a,b)=>a.total-b.total)[0];
      const stepped=[{itemLevel:floor, title:'Lowest that can work'}, best&&{...best,title:'Best value'},
        floor<=82?{itemLevel:82,title:'Level 82'}:null].filter(Boolean);
      const keep=new Map();
      for(const row of stepped){const priced=compared.find(x=>x.itemLevel===row.itemLevel);
        keep.set(row.itemLevel,{...priced,...row,worthPayingUpToForBase:priced?.worthPayingUpToForBase??null});
      }
      return [...keep.values()].slice(0,3);
    }
    async function findStats(query,page=0){
      const seq=++state.revision;
      const x=await catalog({mode:'goals',baseId:state.base.id,query,page});
      if(seq!==state.revision)return;
      state.query=query;state.stats=x;
      render(false);
    }

    function checkedPrice(value){
      if(value==null||(typeof value==='string'&&!value.trim()))return null;
      const x=Number(value);
      return number(x)&&x>=0&&x<=1e9?x:null;
    }
    const sourceKey=()=>String(getLeague?.()||'').trim().slice(0,90);
    function acceptSnapshot(doc){
      const hour=doc?.hour, now=Math.floor(Date.now()/1000);
      if(!doc||doc.source!=='GGG Currency Exchange'||doc.league!==sourceKey()||!Number.isSafeInteger(hour)||hour%3600||
        hour>=Math.floor(now/3600)*3600||now-hour>48*3600||!doc.quotes||Array.isArray(doc.quotes))return null;
      const quotes=Object.fromEntries(Object.entries(doc.quotes).slice(0,300).filter(([k,v])=>k.length<=110&&number(v?.buy)&&v.buy>=0)
        .map(([name,v])=>[name,{buy:v.buy,units:number(v.units)?v.units:null,high:number(v.high)?v.high:null,
          ...(Number.isSafeInteger(v.hour)?{hour:v.hour}:{}),
          stale:v.stale===true,thin:v.thin===true}]));
      return {hour,league:doc.league,source:doc.source,quotes,patchChanged:doc.patchChanged===true,
        gold:number(doc.gold)?doc.gold:null,baseLevels:doc.baseLevels&&typeof doc.baseLevels==='object'?doc.baseLevels:null};
    }
    function priceStatus(){
      const node=$('craft-v2-price-status');
      if(node)node.textContent=state.market?'Prices from '+new Date(state.market.hour*1000).toISOString().slice(11,16)+' UTC · Refresh':'Refresh prices';
    }
    async function refreshPrices(){
      if(!state.active||typeof getCraftPriceSnapshot!=='function'){notify(WORDS.OFFLINE);return;}
      const tag=++state.priceRevision,league=sourceKey();
      const reply=await Promise.resolve(getCraftPriceSnapshot({league,manualAction:true})).catch(()=>null);
      if(tag!==state.priceRevision||league!==sourceKey()||!state.active)return;
      const result=acceptSnapshot(reply);
      if(!result){notify(WORDS[reply?.code]||WORDS.OFFLINE);return;}
      if(state.market&&state.market.hour>=result.hour){notify('Those are the latest saved prices.');return;}
      state.market=result;state.shortList=null;
      put(SNAPSHOT,{hour:result.hour,league:result.league,source:result.source,quotes:result.quotes,
        patchChanged:result.patchChanged,gold:result.gold});
      priceStatus();
      if(result.patchChanged)notify(WORDS.PATCH);
      else if(Date.now()/1000-result.hour>3*3600||reply?.usingLastKnown)notify(WORDS.OLD_PRICE);
      else if(reply?.partial)notify('This exchange hour is incomplete. Some prices may be missing.');
      if(state.active&&state.step&&!state.presets.noTrade)await submit({refresh:true});
    }
    function selectBand(f,row){
      if(row.level>state.level){
        state.suggestedLevel=row.level;
        notify(f.label+' needs item level '+row.level+'.');
        render(false);
        return;
      }
      const g={side:f.side,families:[f.id],...(Array.isArray(f.modIds)&&f.modIds.length?{modIds:f.modIds}:{}),minLevel:row.level,label:f.label,count:1,display:row.text};
      const existing=state.goals.findIndex(x=>goalId(x)===goalId(g));
      const side=state.goals.filter(x=>x.side===g.side).length;
      const lim=list(state.item?.limits||state.base?.limits)[g.side==='suffix'?1:0]??3;
      if(existing<0&&(side>=lim||state.goals.length>=6)){notify('There is no free '+g.side+' slot. Remove a goal to make room.');render(false);return;}
      expirePlan();
      if(existing<0)state.goals.push(g);else state.goals.splice(existing,1,g);
      if(row?.id)state.goalModIds={...state.goalModIds,[goalId(g)]:{id:row.id,label:row.text||f.label,group:f.id}};
      state.suggestedLevel=null;
      saveProject();render(false);
    }
    function removeGoal(g){
      expirePlan();
      state.goals=state.goals.filter(x=>goalId(x)!==goalId(g));saveProject();render(false);
    }
    const fingerprint = row=>[row.side,row.id||row.group||row.label,row.hidden||false,row.mark||''].join('|');
    function sameOrFractured(before,after,cut='',hadReset=false){
      if(!before||!after)return false;
      if(before.baseId!==after.baseId||before.itemLevel!==after.itemLevel)return false;
      if(before.ownerKey===after.ownerKey)return true;
      if(hadReset&&after.rarity==='Normal'&&!list(after.observed).length)return true;
      const benchOrFracture=/Fracturing|Finish the marked|Varric|bench|Bloodvial|Essence/i.test(cut)||list(before.observed).some(x=>x.mark);
      if(!benchOrFracture)return false;
      const prevLocks=String(before.ownerKey||'').split(';').filter(Boolean);
      const nextLocks=new Set(String(after.ownerKey||'').split(';').filter(Boolean));
      return nextLocks.size>=prevLocks.length&&prevLocks.every(k=>nextLocks.has(k));
    }
    const matchesGoal=(g,x)=>g.side===x.side&&(Array.isArray(g.modIds)&&g.modIds.length?g.modIds.includes(x.id):(!x.from||x.from==='roll')&&g.families.includes(x.group))&&x.level>=g.minLevel;
    function diffPastes(before,after,cut,hadReset=false){
      if(!before)return {kind:'first',message:''};
      if(!sameOrFractured(before,after,cut,hadReset))return {kind:'other',message:'This looks like a different item. Track it instead?'};
      const prior=new Map(list(before.observed).map(x=>[fingerprint(x),x]));
      const later=new Map(list(after.observed).map(x=>[fingerprint(x),x]));
      const added=[...later].filter(([k])=>!prior.has(k)).map(([,x])=>x);
      const removed=[...prior].filter(([k])=>!later.has(k)).map(([,x])=>x);
      const changed=[...later].filter(([k,x])=>prior.has(k)&&prior.get(k).label!==x.label).map(([,x])=>x);
      const newlyLocked=after.ownerKey!==before.ownerKey;
      const limitsChanged=list(before.limits).join(',')!==list(after.limits).join(',');
      if(!added.length&&!removed.length&&!changed.length&&!newlyLocked&&!limitsChanged&&before.rarity===after.rarity)return {kind:'same',message:'Nothing has changed yet. Did the currency go on this item?'};
      if(limitsChanged&&!added.length&&!removed.length&&!changed.length&&!newlyLocked)return {kind:'unexpected',message:'Slot limits changed. Updating the plan for this copy.'};
      const expected=/Chaos|Essence|Alloy/i.test(cut)?(added.length===1&&removed.length<=1)||(!added.length&&!removed.length&&changed.length>0):
        /Annulment/i.test(cut)?removed.length===1&&!added.length:
        /Fracturing/i.test(cut)?newlyLocked&&!added.length&&!removed.length:
        /Divine/i.test(cut)?!added.length&&!removed.length&&changed.length>0:
        /Regal|Transmutation|Augmentation|Exalt/i.test(cut)?added.length>=1&&added.length<=2&&!removed.length:null;
      const win=added.some(x=>state.goals.some(g=>matchesGoal(g,x)));
      if(expected===false)return {kind:'unexpected',message:'That is not what we expected. The new copy is what matters.'};
      if(win)return {kind:'win',message:'Hit: '+(added.find(x=>state.goals.some(g=>matchesGoal(g,x)))?.label||'a stat you wanted')+'.'};
      if(removed.some(x=>state.goals.some(g=>matchesGoal(g,x))))return {kind:'miss',message:'A stat you wanted is gone. Check the next step.'};
      return {kind:'miss',message:added.length?'Missed. Added: '+added[0].label+'.':newlyLocked?'A stat is now locked for good. Check the next step.':'The values changed. The new copy is what matters.'};
    }
    async function readOnce(){
      if(state.reading)return;
      state.reading=true;
      try{
        if(typeof readClipboard!=='function'){notify(WORDS.NO_ITEM);return;}
        await loadPaste(await readCraftClipboardOnce(readClipboard));
      }finally{state.reading=false;}
    }
    async function loadPaste(raw){
      if(typeof raw!=='string'||!raw.trim()){notify(WORDS.NO_ITEM);return;}
      if(state.stepChecking!=null&&raw===state.raw)return;
      const p=++state.pasteRev;
      if(!craftApi?.pasteV2){notify(WORDS.UNAVAILABLE);return;}
      if(raw.length>16000){await cancel();state.confirming=null;state.item=null;state.raw='';notify(WORDS.SHORT_TEXT);render(false);return;}
      const out=await craftApi.pasteV2(raw);
      if(p!==state.pasteRev||!state.active)return;
      if(!out?.ok){
        await cancel();
        state.confirming=null;state.item=null;state.raw='';
        notify(WORDS[out?.code]||WORDS.INPUT);
        if(out?.code==='UNKNOWN_STAT')state.editor=true;
        render(false);return;
      }
      const previous=state.item||(state.base&&state.step?{baseId:state.base.id,itemLevel:state.level,
        ownerKey:'',observed:[],rarity:'Normal'}:null);
      const hadReset=Boolean(state.step?.stop||/^Start over/i.test(state.step?.click?.use||''));
      const diff=diffPastes(previous,out.item,state.step?.click?.use||'',hadReset);
      if(diff.kind==='other'){
        state.confirming={item:out.item,raw};notify(diff.message);render(false);return;
      }
      if(diff.kind==='same'){
        if(state.stepAwaiting)return checkTrackedStep(state.raw,p);
        notify(diff.message);return;
      }
      return acceptPaste(out.item,raw,diff);
    }
    async function checkTrackedStep(raw,epoch){
      if(state.stepChecking!=null)return;
      state.stepChecking=epoch;
      const revision=state.revision;
      let reply;
      try{reply=await craftApi.stepV2({rawText:raw});}
      finally{if(state.stepChecking===epoch)state.stepChecking=null;}
      if(state.raw!==raw||epoch!==state.pasteRev||revision!==state.revision)return;
      if(reply?.ok&&reply.step){
        state.stepAwaiting=false;state.step=reply.step;state.risk=null;state.ranking=null;
        if(reply.step.click?.lord)state.pendingLord={side:reply.step.click.side,lord:reply.step.click.lord};
        else if(!state.item?.observed?.some(x=>x.hidden))state.pendingLord=null;
        if(reply.upgradeHint)state.pendingUpgrade=reply.upgradeHint;
        else if(!state.item?.observed?.some(x=>x.mark==='upgrading'))state.pendingUpgrade=null;
        const overall={kind:'overall',title:'Best overall value',step:state.step,risk:null};
        state.plans=[overall];state.choice=overall;
        saveProject();show('step');
        return;
      }
      notify(WORDS[reply?.code]||WORDS.REPLAN_REQUIRED);
      if(reply?.code==='PAUSED'){
        state.stepAwaiting=true;show('step');return;
      }
      state.stepAwaiting=false;
      return submit();
    }
    async function acceptPaste(item,raw,diff={kind:'first',message:''}){
      state.confirming=null;
      const epoch=state.pasteRev;
      const hadReset=Boolean(state.step?.stop||/^Start over/i.test(state.step?.click?.use||''));
      const same=state.item?sameOrFractured(state.item,item,state.step?.click?.use||'',hadReset):
        state.base?.id===item.baseId&&state.level===item.itemLevel;
      const hasPlan=Boolean(state.step||state.stepAwaiting);
      const consumed=state.step?.click?.cost;
      const prevItem=state.item;
      if(!same){
        const hadBase=Boolean(state.base);
        await cancel();
        if(!state.active||epoch!==state.pasteRev)return;
        state.base={id:item.baseId,pool:item.pool,name:item.name,itemClass:item.itemClass,
          itemLevel:item.itemLevel,limits:item.limits};
        state.itemClass=item.itemClass;state.level=item.itemLevel;state.spent=0;state.bestAsked=false;state.goals=[];state.goalModIds={};state.pendingLord=null;state.pendingUpgrade=null;state.shortList=null;
        if(hadBase){state.basePrice=null;state.finPrice=null;}
      } else if(hadReset&&item.rarity==='Normal'&&!item.observed.length&&number(state.basePrice)) {
        state.spent+=state.basePrice;state.pendingLord=null;state.pendingUpgrade=null;
      }
      if(same&&item.observed?.some(x=>x.mark==='upgrading')&&!state.pendingUpgrade&&prevItem?.observed?.length) {
        const curIds=new Set(item.observed.filter(x=>x.id).map(x=>x.id));
        const gone=prevItem.observed.filter(x=>x.id&&!x.locked&&!x.mark&&!curIds.has(x.id));
        if(gone.length===1)state.pendingUpgrade={side:gone[0].side,id:gone[0].id};
      }
      state.item=item;state.raw=raw;
      if(!item.observed.some(x=>x.hidden)&&!state.step?.click?.lord)state.pendingLord=null;
      if(!item.observed.some(x=>x.mark==='upgrading')&&!/^Sanguar (?:Resin|Thread|Oil)$/i.test(state.step?.click?.use||''))state.pendingUpgrade=null;
      if(item.observed.some(x=>x.locked)&&!diff.message)notify(WORDS.LOCKED_STAT);
      else if(diff.message)notify(diff.message);
      if(same&&hasPlan&&diff.kind!=='unexpected'){
        state.revision++;
        // Reject asynchronous progress belonging to the old item snapshot.
        state.pending=null;state.busy=false;state.rolled=true;state.stepAwaiting=true;
        if(['win','miss'].includes(diff.kind)&&number(consumed)&&!/^(?:Buy|Start over|Finished)/i.test(state.step?.click?.use||''))state.spent+=consumed;
        state.step=null;state.plans=[];state.risk=null;state.ranking=null;
        saveProject();show('step',false);
        return checkTrackedStep(raw,epoch);
      }
      if(same&&hasPlan)return submit();
      const stats=await catalog({mode:'goals',baseId:item.baseId});
      if(!state.active||epoch!==state.pasteRev)return;
      state.stats=stats;
      saveProject();show('goals');
    }
    function payload(){
      const manual={...state.prices};
      const nowSec=Date.now()/1000;
      const freshMarket=state.market?.league===sourceKey()&&nowSec-state.market.hour<=48*3600?state.market:null;
      if(state.market&&!freshMarket)state.market=null;
      const market=freshMarket;
      const freshQuotes=market?Object.fromEntries(Object.entries(market.quotes||{}).filter(([,q])=>
        !Number.isSafeInteger(q?.hour)||nowSec-q.hour<=48*3600)):{};
      const prices={...freshQuotes,...manual};
      const bans=new Set(state.bans);
      for(const name of new Set([...MATERIALS,...Object.keys(prices)])){
        if((state.presets.noOmens&&/^Omen /i.test(name))||
           (state.presets.cheap&&!/^(?:Orb of Transmutation|Orb of Augmentation|Regal Orb|Exalted Orb|Orb of Alchemy)$/i.test(name))||
           (!state.presets.special&&special.has(name)))bans.add(name);
      }
      const remainingBudget=number(state.budget)?Math.max(0,state.budget-(number(state.spent)?state.spent:0)):state.budget;
      return {pool:state.base?.pool,baseId:state.base?.id,itemLevel:state.level,goals:state.goals,
        rawText:state.raw||undefined,basePrice:state.basePrice,finishedPrice:state.finPrice,budget:remainingBudget,
        ...(state.pendingLord&&state.item?.observed?.some(x=>x.hidden)?{lordHint:state.pendingLord}:{}),
        ...(state.pendingUpgrade&&state.item?.observed?.some(x=>x.mark==='upgrading')?{upgradeHint:state.pendingUpgrade}:{}),
        bans:[...bans],prices,priceHour:market?.hour??null,manualAction:true};
    }
    function acceptProgress(result){
      if(!state.pending||result?.clientRequestId!==state.pending)return;
      state.busy=result.refining===true;
      state.receipt=result;
      if(result.ok===false&&result.refining!==true&&!result.step){
        state.step=null;state.risk=null;state.plans=[];state.ranking=null;
      } else {
        if(result.step){
          state.step=result.step;
          if(result.step.click?.lord)state.pendingLord={side:result.step.click.side,lord:result.step.click.lord};
          else if(!state.item?.observed?.some(x=>x.hidden))state.pendingLord=null;
          if(result.upgradeHint)state.pendingUpgrade=result.upgradeHint;
          else if(!state.item?.observed?.some(x=>x.mark==='upgrading'))state.pendingUpgrade=null;
        }
        if(result.risk)state.risk=result.risk;
        if(state.step){
          const old=state.plans.filter(r=>r.kind!=='overall');
          state.plans=[{kind:'overall',title:'Best overall value',step:state.step,risk:state.risk},...old];
        }
      }
      notify(result.refining?WORDS.WORKING:!result.ok?WORDS[result.code]||WORDS.UNAVAILABLE:
        state.risk&&number(state.risk.insideBudgetPct)&&state.risk.insideBudgetPct<25?WORDS.BUDGET_SMALL:'');
      if(state.active&&(state.screen==='plans'||state.screen==='step'))render(false);
    }
    async function submit({refresh=false}={}){
      if(!state.base?.id||!state.goals.length||!number(state.basePrice)){notify('Choose a base, a goal and a price for a fresh base.');show('limits');return;}
      if(state.presets.noTrade){await cancel();notify('This plan needs verified supplies for no trade. No market prices were used.');show('limits');return;}
      const draft=payload();
      if(!draft.rawText&&!Object.keys(draft.prices).length){notify(WORDS.NO_PRICE);show('limits');return;}
      if(state.market?.patchChanged&&state.presets.patchAccepted!==true){notify(WORDS.PATCH);show('limits');return;}
      if(!craftApi?.planV2){notify(WORDS.UNAVAILABLE);return;}
      const id='craft-'+(++gen);
      state.revision++;
      state.pending=id;state.busy=true;state.stepAwaiting=false;state.rolled=false;state.step=null;state.risk=null;state.plans=[];state.ranking=null;state.shortList=null;
      saveProject();notify(WORDS.WORKING);
      if(!refresh)show('plans');else render(false);
      const result=await craftApi.planV2({...draft,clientRequestId:id});
      if(id!==state.pending||!state.active)return;
      acceptProgress({...result,clientRequestId:id});
    }
    async function comparePlans(){
      if(state.busy){notify(WORDS.WORKING);return;}
      const id=state.pending;
      const result=await craftApi.variantV2?.({manualAction:true});
      if(id!==state.pending||!state.active)return;
      if(!result?.ok||!Array.isArray(result.result?.plans)){notify(WORDS[result?.code]||WORDS.UNAVAILABLE);return;}
      state.ranking=result.result;
      const distinct=new Set();
      state.plans=result.result.plans.filter(p=>{
        const fp=JSON.stringify([p.step?.click,p.risk?.middle_half,p.risk?.insideBudgetPct]);
        if(distinct.has(fp))return false;distinct.add(fp);return true;
      }).slice(0,3);
      render(false);
    }

    function startScreen(){
      const saved=getStored(STORE);
      const resume=saved?.v===2&&typeof saved.label==='string'&&typeof saved.baseId==='string'?
        button('Carry on with: '+saved.label,async()=>{
          const opts=await catalog({mode:'bases',itemClass:saved.itemClass,pool:saved.pool});
          let base=list(opts.rows).find(r=>r.id===saved.baseId);
          for(let page=1;!base&&page<Math.min(32,opts.pages||1);page++){
            const next=await catalog({mode:'bases',itemClass:saved.itemClass,pool:saved.pool,page});
            base=list(next.rows).find(r=>r.id===saved.baseId);
          }
          if(!base){notify(WORDS.BASE_NOT_FOUND);return;}
          await chooseBase(base,Number.isInteger(saved.level)?saved.level:base.itemLevel);
          state.itemClass=base.itemClass;
          state.goals=list(saved.goals).filter(g=>['prefix','suffix'].includes(g.side)&&Array.isArray(g.families)).slice(0,6);
          state.goalModIds=saved.goalModIds&&typeof saved.goalModIds==='object'&&!Array.isArray(saved.goalModIds)?{...saved.goalModIds}:{};
          state.bans=new Set(list(saved.bans).filter(s=>typeof s==='string').slice(0,400));
          state.prices=saved.prices&&typeof saved.prices==='object'&&!Array.isArray(saved.prices)?{...saved.prices}:{};
          state.presets=saved.presets&&typeof saved.presets==='object'&&!Array.isArray(saved.presets)?{...saved.presets}:{};
          state.budget=checkedPrice(saved.budget);state.basePrice=checkedPrice(saved.basePrice);state.finPrice=checkedPrice(saved.finPrice);
          state.spent=checkedPrice(saved.spent)??0;
          render();
        }):null;
      return [title('What are we making?'),button("Paste the item I'm holding",readOnce,{primary:true,id:'craft-v2-paste'}),
        note(DISCLOSURE.replace('Pressing F3','Pressing '+state.captureKey)),note('Or start from a fresh base:'),commandRow(...groups.map(g=>button(g[0],()=>chooseGroup(g[0])))),resume];
    }
    function bar(){
      const limits=list(state.item?.limits||state.base?.limits);
      return commandRow(...['prefix','suffix'].map((side,i)=>{
        const max=Number.isInteger(limits[i])?Math.min(5,limits[i]):3;
        const used=state.goals.filter(g=>g.side===side).length;
        return el('span',(i?'Suffix':'Prefix')+' slots '+Array.from({length:max},(_,j)=>j<used?'[x]':'[ ]').join(' '),
          {'aria-label':used+' of '+max+' '+side+' slots requested',class:'craft-v2-slots'});
      }));
    }
    function statCard(family){
      const tiers=list(family.rows);
      const bands=[[50,'Starter'],[72,'Solid'],[82,'Top']];
      const choices=new Set();
      const bars=bands.map(([level,name])=>{
        const row=tiers.filter(t=>t.level<=level).at(-1);
        if(!row||choices.has(row.id))return null;
        choices.add(row.id);
        return button(name+' '+(number(row.value)?fmt(row.value):''),()=>selectBand(family,row));
      });
      let custom='';
      const apply=()=>{
        const want=Number(custom);
        if(!custom.trim()||!number(want)){notify('Enter the number shown on the item.');return;}
        const eligible=tiers.filter(t=>number(t.value)&&t.level<=state.level);
        const row=[...eligible].sort((a,b)=>Math.abs(a.value-want)-Math.abs(b.value-want)||b.value-a.value)[0];
        if(!row){notify('This item level cannot reach that number. Choose a higher item level.');return;}
        notify('Your number uses '+fmt(row.value)+', where this range starts.');
        selectBand(family,row);
      };
      const wanted=state.goals.find(g=>g.side===family.side&&g.families.includes(family.id));
      return el('section',null,{class:'craft-v2-panel'},[
        el('h4',family.label),note(family.side==='suffix'?'Suffix stat':'Prefix stat'),commandRow(...bars),
        commandRow(field('My number','number','',v=>{custom=v;},{min:0,step:'any'}),button('Use this number',apply)),
        wanted?button("Don't need",()=>removeGoal(wanted)):null,
      ]);
    }
    async function rolePreset(kind){
      if(!state.base)return;
      const specs=kind==='damage'
        ?[['damage',/^(?:LocalPhysicalDamagePercent|IncreasedWeaponElementalDamagePercent|SpellDamage|PhysicalDamage|FireDamagePercentage)$/],
          ['attack speed',/AttackSpeed/],['critical',/CriticalStrike/]]
        :kind==='defence'
        ?[['energy shield',/EnergyShield/],['armour',/PhysicalDamageReductionRating|Armour/],['evasion',/Evasion/]]
        :[['maximum life',/^IncreasedLife$/],['movement speed',/^MovementVelocity$/],['fire resistance',/^(?:Fire|Cold|Lightning)Resistance$/]];
      const added=[], presetIds={};
      for(const [query,prefer] of specs){
        const result=await catalog({mode:'goals',baseId:state.base.id,query});
        const ordinary=list(result.rows).filter(x=>(!x.source||x.source==='roll')&&!/enemy|low life|on kill|per enemy|minion|companion|totem|offering|penetration/i.test(x.label||''));
        const f=ordinary.find(x=>prefer.test(x.id))||(kind==='life'?null:ordinary[0]);
        const r=list(f?.rows).filter(t=>t.level<=state.level).at(-1);
        if(!f||!r||added.some(g=>g.side===f.side&&g.families.includes(f.id)))continue;
        const max=list(state.item?.limits||state.base.limits)[f.side==='suffix'?1:0]??3;
        if(added.filter(g=>g.side===f.side).length>=max)continue;
        const g={side:f.side,families:[f.id],minLevel:r.level,label:f.label,count:1,display:r.text};
        added.push(g);
        if(r.id)presetIds[goalId(g)]={id:r.id,label:r.text||f.label,group:f.id};
      }
      if(!added.length){notify('No known stats for that role on this base. Add a stat below.');return;}
      expirePlan();state.goals=added;state.goalModIds={...state.goalModIds,...presetIds};saveProject();render(false);
    }
    function goalScreen(){
      const selected=state.goals.map(g=>el('li',g.label+' - '+(g.display||'Your chosen range'),{},[button("Don't need",()=>removeGoal(g))]));
      const obs=list(state.item?.observed);
      const observed=obs.map(x=>{
        const isSpecial=Boolean(x.from&&x.from!=='roll'&&x.id);
        const picked=state.goals.find(g=>g.side===x.side&&(isSpecial?g.modIds?.includes(x.id):!g.modIds&&g.families.includes(x.group)));
        return el('li',x.label+(x.locked?' - Locked for good':''),{},[
          x.group&&number(x.level)?picked?button("Don't need",()=>removeGoal(picked)):
            button('Keep',()=>selectBand({id:x.group,side:x.side,label:x.label,...(isSpecial?{modIds:[x.id]}:{})},{level:x.level,text:x.label})):null,
        ]);
      });
      const next=()=>{
        if(!state.goals.length){notify('Choose at least one stat before you go on.');return;}
        show('limits');
      };
      const explain=getStored('craft-slots-explained')!==true?el('div',null,{class:'craft-v2-panel'},[
        note('Most rare items have six slots: three prefix slots and three suffix slots. Each stat fits only one kind. When that kind is full, nothing new can land there.'),
        button('Got it',()=>{put('craft-slots-explained',true);render(false);}),
      ]):null;
      const hint=state.suggestedLevel?el('div',null,{class:'craft-v2-panel'},[
        note('That number needs item level '+state.suggestedLevel+'.'),
        button('Show bases',()=>{state.levels=[{itemLevel:state.suggestedLevel,title:'Can reach that number'},...list(state.levels)].slice(0,3);show('level');}),
        button('Ask for a lower number',()=>{state.suggestedLevel=null;state.query='';render(false);}),
      ]):null;
      let query=state.query||'';
      return [header('What should it have?',()=>show(state.item?'start':'level')),note(state.base.name+', item level '+state.level),bar(),explain,hint,
        commandRow(button('Damage and speed',()=>rolePreset('damage')),button('Survive bigger hits',()=>rolePreset('defence')),
          button('Life and resistance',()=>rolePreset('life'))),
        selected.length?el('ul',null,{id:'craft-v2-goals'},selected):note('No goals picked yet.'),
        observed.length?el('details',null,{open:true},[el('summary','On it now'),el('ul',null,{},observed)]):null,
        obs.length||state.editor?el('details',null,{open:state.editor===true},[el('summary',"Something's wrong?"),
          note('Check the copied lines against the item. Copy it again to replace a reading, or change the number you want above.'),
          ...obs.map(o=>note(o.label)),button('Paste a better copy',readOnce)]):null,
        commandRow(field('Find a stat','search',query,v=>{query=v;},{maxlength:80}),button('Find',()=>findStats(query))),
        ...list(state.stats?.rows).map(statCard),paging(state.stats||{},page=>findStats(query,page)),
        list(state.ranking?.nudges).length?note('A slightly higher goal may cost less than 5% more. Check the higher number above.'):null,
        button('Next',next,{primary:true,id:'craft-v2-go-next'})];
    }
    function limitsScreen(){
      const change=(key,value)=>{expirePlan();state[key]=checkedPrice(value);};
      const setting=(key,label)=>button(label,()=>{expirePlan();state.presets[key]=!state.presets[key];saveProject();render(false);},{pressed:state.presets[key]===true});
      const quotes=payload().prices;
      const sampleNames=[...new Set([...MATERIALS,...Object.keys(quotes)])].slice(0,400);
      let selected='Exalted Orb',price='';
      const options=el('select','',{'aria-label':'Currency to price'},sampleNames.map(name=>el('option',name,{value:name})));
      options.value=selected;
      options.addEventListener('change',()=>{selected=options.value;});
      const pricePanel=el('details',null,{open:!Object.keys(quotes).length},[el('summary','Enter a price'),
        note('A missing price is not zero. Enter what you would pay in Exalted Orbs.'),
        commandRow(options,field('Price in Exalted Orbs','number','',v=>{price=v;},{min:0,step:'any'}),
          button('Save price',()=>{const n=checkedPrice(price);if(n===null){notify(WORDS.NO_PRICE);return;}
            expirePlan();state.prices={...state.prices,[selected]:n};saveProject();notify('Price saved for this craft.');render(false);})),
      ]);
      const banPanel=el('details',null,{},[el('summary','Leave out a material'),
        ...sampleNames.map(name=>commandRow(
          button((state.bans.has(name)?'Allow ':'Leave out ')+name,()=>{expirePlan();
            if(state.bans.has(name))state.bans.delete(name);else state.bans.add(name);saveProject();render(false);}),
          Object.hasOwn(quotes,name)?button('What would that cost?',async()=>{
            if(!state.step||state.busy){notify('Find a plan first, then check what leaving this out would cost.');return;}
            const rev=state.revision;
            const r=await craftApi.variantV2?.({kind:'ban',material:name,manualAction:true});
            if(rev===state.revision)notify(r?.ok&&number(r.result?.extra)?'About '+cost(r.result.extra)+' more without it.':WORDS[r?.code]||WORDS.UNAVAILABLE);
          }):null,
        ))]);
      return [header('What can you spend?',()=>show('goals')),
        field('Budget in Exalted Orbs','number',state.budget,v=>change('budget',v),{min:0,step:'any'}),
        button('No limit',()=>{change('budget','');render(false);}),
        field('Price of one new base in Exalted Orbs','number',state.basePrice,v=>change('basePrice',v),{min:0,step:'any'}),
        field('Price of a finished item (optional)','number',state.finPrice,v=>change('finPrice',v),{min:0,step:'any'}),
        commandRow(setting('cheap','Cheap orbs only'),setting('noOmens','No Omens'),setting('noTrade','No trade (solo self-found)')),
        note(state.presets.noTrade?'This plan needs verified supplies for no trade. No market prices will be used.':''),
        el('details',null,{},[el('summary','Other limits'),setting('useUp','I want to use these up'),setting('special',"Show Hinekora's Lock and Mirror of Kalandra"),
          state.presets.useUp?note('Your owned stock is not known here. Set the price you are willing to count before you plan.'):null,
          state.presets.special?note('These are shown for checking only. This card does not assume a paid preview or a mirrored copy.'):null]),
        state.market?.patchChanged?setting('patchAccepted','Use these older estimates anyway'):null,
        pricePanel,banPanel,
        button('Find a plan',()=>submit(),{primary:true,id:'craft-v2-find'})];
    }

    const riskLines = (r, step=state.step) => {
      if(!r)return [];
      const noPct=step?.chance?.equalNoPercent===true||list(step?.flags).includes('U14')||r.usesUnverifiedOdds===true;
      return [
        number(r.middle_half?.[0])&&number(r.middle_half?.[1])?
          note('Usually '+fmt(r.middle_half[0])+' to '+fmt(r.middle_half[1])+' Ex.'):null,
        number(r.one_in_ten_above)?note('1 in 10 costs over '+cost(r.one_in_ten_above)+'.'):null,
        !noPct&&number(r.insideBudgetPct)&&number(state.budget)?note('Inside '+cost(state.budget)+': '+fmt(r.insideBudgetPct)+'%.'):null,
        r.truncatedTrials>0?note('Some simulated runs were too long to measure exact quantities. Estimated average: '+cost(step?.remaining?.average)+'.'):null,
      ];
    };
    function plansScreen(){
      const rows=state.plans;
      return [header('Choose a plan',()=>show('limits')),
        ...(rows.length?rows.map(p=>el('section',null,{class:'craft-v2-panel'},[
          el('h4',p.kind==='safe'&&number(state.budget)?p.title.replace('your budget',cost(state.budget)):p.title),
          ...riskLines(p.risk, p.step),p.step?.budgetWarning?note('Direction only. No reliable price for this many goals.'):null,
          p.kind==='overall'?button('Start',()=>{state.choice=p;state.step=p.step;state.risk=p.risk||state.risk;show('step');},
            {primary:true,id:'craft-v2-start-plan'}):
            button('Adjust goals for this plan',()=>{notify(p.title+'. Choose the change on the next screen.');show('goals');}),
        ])):[note(state.busy?WORDS.WORKING:WORDS.NO_ODDS)]),
        !state.busy&&!state.rolled&&state.step?button('Compare safer and stronger plans',comparePlans,{id:'craft-v2-compare'}):null,
        state.risk?.practiceRun?.average?button('Watch a practice run',()=>show('practice')):null,
        state.risk?button('See the shopping list',openShopping):null];
    }
    function outcome(kind){
      state.score=kind;
      notify(kind==='ok'?'You got it. Paste the updated item so the next step uses what actually rolled.':
        'It missed. Paste the updated item to see what to do next.');
      render(false);
    }
    function detailPanel(p){
      const candidates=list(state.item?.observed).filter(r=>r.id&&!r.hidden&&!r.mark);
      for(const g of state.goals){
        const saved=state.goalModIds?.[goalId(g)];
        if(saved?.id)candidates.push(saved);
      }
      for(const family of list(state.stats?.rows)){
        const g=state.goals.find(x=>x.side===family.side&&x.families.includes(family.id));
        if(!g)continue;
        const typed=list(family.rows).find(r=>r.level===g.minLevel);
        if(typed)candidates.push({id:typed.id,label:typed.text||family.label,group:family.id});
      }
      const weight=el('details',null,{class:'craft-v2-details'},[
        el('summary','Local number overrides'),
        note('Until you set a number, every eligible result starts with the same chance. Your changes stay on this PC.'),
        ...[...new Map(candidates.map(row=>[row.id,row])).values()].slice(0,8).map(row=>{
          let v='';
          return commandRow(field(row.label,'number',state.localWeights?.[row.id],x=>{v=x;},{min:.0001,step:'any'}),
            button('Save',async()=>{
              const weight=checkedPrice(v);
              if(!number(weight)||weight<=0){notify('Enter a number above zero.');return;}
              const res=await craftApi.weightsSet?.({id:row.id,weight,manualAction:true});
              if(!res?.ok){notify(WORDS.UNAVAILABLE);return;}
              state.localWeights={...(state.localWeights||{}),[row.id]:weight};
              await cancel();notify('Saved on this PC. Find a new plan to use it.');show('limits');
            }));
        }),
        button('Load saved numbers',async()=>{
          const r=await craftApi.weightsGet?.();
          if(r?.ok){state.localWeights=r.weights;state.detailsOpen=true;render(false);}else notify(WORDS.UNAVAILABLE);
        }),
      ]);
      const noPct=p.chance?.equalNoPercent===true||list(p.flags).includes('U14');
      return el('details',null,{class:'craft-v2-details',id:'craft-v2-details',open:state.detailsOpen===true},[
        el('summary','Details'),
        note(!noPct&&number(p.chance?.kept)?'Kept chance: '+fmt(p.chance.kept*100)+'%.':'No measured chance.'),
        note('Basis: '+text(p.chance?.basis||'unknown')),
        note('Start over: '+(p.stop?'now':number(p.worth)?'not yet':'not priced')),
        note('Sell it: '+(number(p.sell_above)?'if someone pays more than '+cost(p.sell_above):'no checked price')),
        note('Buy finished: '+(number(p.buy_below)?'if it costs less than '+cost(p.buy_below):'no checked price')),
        ...list(p.flags).slice(0,8).map(x=>note(String(x).startsWith('U')?'Unverified rule: '+x:x)),
        ...(state.market?[note('Price hour: '+new Date(state.market.hour*1000).toISOString())]:[]),
        ...[p.click?.use,...list(p.click?.omens)].filter(Boolean).map(name=>{
          const quote=payload().prices[name];
          const v=number(quote)?quote:quote?.buy;
          return note(name+': '+cost(v)+(number(quote?.units)?' - '+fmt(quote.units)+' units per hour':''));
        }),
        ...list(p.if_miss).slice(0,3).map(m=>note((!noPct&&number(m.share)?fmt(m.share*100)+'% - ':'')+text(m.next)+(number(m.worth)?' - '+cost(m.worth):''))),
        ...list(state.plans).filter(r=>r.kind!=='overall').map(r=>note(r.title+' - '+text(r.step?.click?.use))),
        weight,
        commandRow(state.raw&&craftApi?.openCraftOfExile?button('Open item in Craft of Exile',async()=>{
          const r=await craftApi.openCraftOfExile(state.raw);
          if(!r?.ok)notify(WORDS.UNAVAILABLE);
        }):null,state.itemClass&&craftApi?.modifiersLinkV2?button('Open base in poe2db',async()=>{
          const r=await craftApi.modifiersLinkV2(state.itemClass);
          if(!r?.ok)notify(WORDS.UNAVAILABLE);
        }):null),
        state.raw?note('Opening the item in Craft of Exile sends this pasted item text in your browser. Nothing is sent until you click.'):null,
      ]);
    }
    function stepScreen(){
      const p=state.step;
      if(!p&&state.stepAwaiting)return [header('Checking your updated item'),note('The previous step no longer applies.'),
        button('Check this copy again',()=>checkTrackedStep(state.raw,state.pasteRev),{primary:true})];
      if(!p)return [header('Your next step',()=>show('plans')),note(WORDS.REPLAN_REQUIRED),button('Find a new plan',()=>show('limits'),{primary:true})];
      const rawName=text(p.click?.use);
      const n=rawName==='Finish the marked modifier'?'Finish the marked stat':rawName==='Reveal the hidden modifier'?'Reveal the hidden stat':rawName;
      const where=text(p.click?.where), omens=list(p.click?.omens), prep=list(p.click?.prep);
      const chance=(p.chance?.basis==='unknown'||p.chance?.equalNoPercent===true||list(p.flags).includes('U14'))?WORDS.NO_ODDS:wordsFor(p.chance?.kept);
      const kind=p.stop||/^(?:Buy|Start over|Finished)/i.test(n)?'Ways out':
        /Clearfell/i.test(where)?'Bench visit':/Well of Souls/i.test(where)?'Pick one of three':
          p.chance?.kept>=1?'Guaranteed':/Chaos Orb|Orb of Annulment/i.test(n)?'Clear a stat':
            p.chance?.kind==='setup'?'Prepare the next click':'Next click';
      const miss=list(p.if_miss).slice(0,3);
      const prompt=number(state.budget)&&state.budget>0&&state.spent>=.8*state.budget&&!state.bestAsked;
      if(prompt)state.bestAsked=true;
      const focus=state.item?.observed?.some(m=>m.hidden)&&!(/reveal/i.test(n))?'Reveal the hidden stat before using an action that needs to know what it is.':null;
      const stepLine=el('p',[n,...omens,...prep].join(' + ')+(number(p.click?.cost)?' ('+cost(p.click.cost)+')':''),{class:'craft-v2-step-line'});
      const oddsLine=el('p',chance+(miss[0]?' - If it misses: '+text(miss[0].next):''),{class:'craft-v2-step-line'});
      const pasteButtons=commandRow(button('Paste result',readOnce,{primary:true,id:'craft-v2-paste-result'}),
        button('I got it',()=>outcome('ok')),button('It missed',()=>outcome('miss')),
        button('Details',()=>{state.detailsOpen=!state.detailsOpen;render(false);$('craft-v2-details')?.querySelector?.('summary')?.focus?.();}));
      pasteButtons.setAttribute('class','craft-v2-actions craft-v2-step-line');
      return [header(kind,()=>show('plans')), el('div',null,{class:'craft-v2-cardlines',id:'craft-v2-compact-card'},[stepLine,oddsLine,pasteButtons]),
        el('div',null,{class:'craft-v2-after-lines'},[
          where&&where!=='inventory'?note(where):null,
          prep.length?note('Apply these materials first: '+prep.join(', ')+'.'):null,
          omens.length?note('Switch off every other Omen. Right-click these in your inventory first:'):null,
          omens.length?el('ol',null,{},omens.map(name=>el('li',name))):null,
          focus?note(focus):null,
          p.stop?note('Starting over with a new base costs less than fixing this one.'):
            kind==='Pick one of three'?note('Compare the three options at the Well of Souls before picking.'):note('This step had the lowest estimated remaining cost among the choices checked.'),
          miss.length>1?el('ul',null,{},miss.slice(1).map(r=>el('li','If it misses: '+text(r.next)))):null,
          state.score==='miss'?commandRow(button('It added a prefix',()=>{state.score=null;notify('Prefix reported. Paste the copy to confirm the new stat.');render(false);}),
            button('It added a suffix',()=>{state.score=null;notify('Suffix reported. Paste the copy to confirm the new stat.');render(false);})):null,
          prompt?note('Only 20% of the budget is left. You could stop and keep the best item you made.'):null,
          number(state.spent)&&state.spent>0?note('Spent on confirmed changes: '+cost(state.spent)+'.'):null,
          ...riskLines(state.risk),p.coverageNote?note(p.coverageNote):null,
          el('ul',null,{class:'craft-v2-exits'},[
            el('li','Start over: '+(p.stop?'now':number(p.worth)?'not yet':'not priced')),
            el('li','Sell it: '+(number(p.sell_above)?'if someone pays more than '+cost(p.sell_above):'no checked price')),
            el('li','Buy finished: '+(number(p.buy_below)?'if it costs less than '+cost(p.buy_below):'no checked price')),
          ]),
          commandRow(button('Edit limits',()=>show('limits')),state.risk?button('Shopping list',openShopping):null),
        ]),
        detailPanel(p)];
    }
    function practice(){
      const run=state.risk?.practiceRun;
      return [header('Practice run',()=>show('plans')),
        ...[['Average',run?.average],['Unlucky',run?.unlucky]].map(([name,r])=>el('section',null,{class:'craft-v2-panel'},[
          el('h4',name),note(number(r?.cost)?'Cost in this sample: '+cost(r.cost):'No complete trace.'),
          el('ol',null,{},list(r?.steps).slice(0,120).map(s=>el('li',text(s.click)+' - '+cost(s.total)))),
          r?.truncated?note('This trace is shortened.'):null,
        ]))];
    }
    function safeCopy(s){
      if(typeof copyClipboard!=='function'){notify('Select and copy the text manually.');return;}
      return copyClipboard(s);
    }
    async function openShopping(){
      state.gold=null;
      const token=state.pending;
      const items=Object.entries(state.risk?.materialCounts||{}).filter(([,r])=>r.usePct>=50&&Number.isSafeInteger(r.median)&&r.median>0)
        .map(([name,r])=>({name,quantity:r.median}));
      if(items.length&&craftApi?.goldV2){const quote=await craftApi.goldV2(items);if(token===state.pending&&quote?.ok)state.gold=quote;}
      if(token===state.pending&&state.active)show('shopping');
    }
    function shopping(){
      const risk=state.risk;
      const rows=Object.entries(risk?.materialCounts||{}).filter(([name])=>name.length<=110).slice(0,100);
      const regex=list(state.ranking?.stashRegex).filter(x=>typeof x==='string'&&x.length>0&&x.length<=250);
      return [header('What to buy',()=>show(state.choice?'step':'plans')),
        risk?.truncatedTrials>0?note('Some simulated runs were too long to measure exact quantities. Estimated average: '+cost(state.step?.remaining?.average)+'.'):null,
        ...(rows.length?rows.map(([material,v])=>el('section',null,{class:'craft-v2-panel'},[
          el('h4',material),note('Buy first (enough half the time): '+(number(v.median)?(number(v.usePct)&&v.usePct>=50?fmt(v.median):'buy only when needed'):v.incomplete?'not measured (long craft)':'buy only when needed')),
          note('1 in 10 needs more than: '+(number(v.p90)?fmt(v.p90):'not measured')),
          button('Copy name',()=>safeCopy(material)),
        ])):[note('There is no checked shopping list yet.')]),
        number(state.gold?.knownGold)?note((state.gold.complete?'Needs about ':'Known fees are at least ')+fmt(state.gold.knownGold)+' Gold. This is separate from Exalted Orbs.'):
          note('Gold fees are separate. A total is not available for this list.'),
        button('Shorter list',async()=>{
          const r=await craftApi.variantV2?.({kind:'shorter',manualAction:true});
          if(!r?.ok){notify(WORDS[r?.code]||WORDS.UNAVAILABLE);return;}
          notify(number(r.result?.average)?'A shorter list averages '+cost(r.result.average)+'.':'No shorter list was verified.');
          state.shortList=r.result;render(false);
        }),
        state.shortList?note('Left out: '+list(state.shortList.bans).join(', ')):null,
        risk?.expectedBases>10?el('details',null,{},[el('summary','Do these in rounds'),
          note('Group the first step across items of the same base. Check each item before using another currency.'),
          ...regex.map(s=>commandRow(el('code',s),button('Copy search text',()=>safeCopy(s)))),
          regex.length?note('This finds base names only. It does not decide which rolls to keep.'):note('No checked search text is available yet.')]):null];
    }
    function levelScreen(){
      let level='',basePrice='',craftCost='';
      const comparison=el('details',null,{},[el('summary','Compare known prices'),
        note('Enter prices you already know. This does not look up any listings.'),
        commandRow(field('Item level','number','',v=>{level=v;},{min:1,max:100}),
          field('Base price in Exalted Orbs','number','',v=>{basePrice=v;},{min:0,step:'any'}),
          field('Finishing estimate in Exalted Orbs','number','',v=>{craftCost=v;},{min:0,step:'any'}),
          button('Use these prices',async()=>{
            const l=Number(level),b=checkedPrice(basePrice),c=checkedPrice(craftCost);
            if(!Number.isInteger(l)||l<state.base.itemLevel||l>100||b===null||c===null){notify('Enter a usable level and both prices.');return;}
            state.manualLevels=[...list(state.manualLevels).filter(r=>r.itemLevel!==l),{itemLevel:l,basePrice:b,craftCost:c}].slice(-8);
            state.levels=await verifiedLevels();render(false);
          })),
      ]);
      return [header('Which item level?',()=>show('kind')),note(state.base.name),comparison,
        ...list(state.levels).slice(0,3).map(r=>button(r.title+' - '+r.itemLevel+
          (number(r.worthPayingUpToForBase)?' - up to '+cost(r.worthPayingUpToForBase)+' for the base':''),
          async()=>{
            if(state.item&&state.item.itemLevel!==r.itemLevel){state.item=null;state.raw='';state.pendingLord=null;}
            state.level=r.itemLevel;await findStats('');show('goals');
          })),
        !state.levels.some(r=>number(r.worthPayingUpToForBase))?note('A price comparison for these levels is not available yet.'):null,
        button('Other bases',()=>otherBases())];
    }
    function render(focus=true){
      const target=$('craft-v2-screen');
      if(!target)return;
      switch(state.screen){
        case 'start':setChildren(target,...startScreen().filter(Boolean));break;
        case 'class':setChildren(target,header(state.group,()=>show('start')),
          ...list(state.classes).slice(state.classPage.page*8,state.classPage.page*8+8).map(c=>button(c,()=>chooseClass(c))),
          ...[paging(state.classPage,page=>chooseGroup(state.group,page))].filter(Boolean),
          ...(!state.classes?.length?[note('No bases available for this group.')]:[]));break;
        case 'kind':setChildren(target,...[header('What kind of base?',()=>show('class')),
          ...list(state.modes?.rows).map((r,i)=>el('div',null,{class:'craft-v2-panel'},[
            button(r.name,()=>chooseBase(r)), i===0&&state.modes?.page===0?
              note('Suggested first: '+r.name+' needs the lowest item level in this set.'):null,
          ])),paging(state.modes||{},page=>chooseClass(state.itemClass,page))].filter(Boolean));break;
        case 'base':setChildren(target,...[header('Other bases',()=>show('level')),
          ...list(state.more?.rows).map(r=>button(r.name,()=>chooseBase(r))),paging(state.more||{},otherBases)].filter(Boolean));break;
        case 'level':setChildren(target,...levelScreen().filter(Boolean));break;
        case 'goals':setChildren(target,...goalScreen().filter(Boolean));break;
        case 'limits':setChildren(target,...limitsScreen().filter(Boolean));break;
        case 'plans':setChildren(target,...plansScreen().filter(Boolean));break;
        case 'step':setChildren(target,...stepScreen().filter(Boolean));break;
        case 'practice':setChildren(target,...practice().filter(Boolean));break;
        case 'shopping':setChildren(target,...shopping().filter(Boolean));break;
      }
      if(state.confirming)target.append(el('section',null,{role:'alertdialog','aria-label':'Confirm a different item',class:'craft-v2-panel'},[
        note('This looks like a different item. Track it instead?'),
        button('Yes, track this item',()=>acceptPaste(state.confirming.item,state.confirming.raw)),
        button('No, go back',()=>{state.confirming=null;notify('Kept the previous item.');render(false);})]));
      if(focus&&state.active)target.querySelector?.('.craft-v2-title')?.focus?.({preventScroll:true});
      priceStatus();
    }
    function init(){
      const shell=$('tab-craft');
      $('craft-v2-reset')?.addEventListener('click',async()=>{
        state.pasteRev++;await cancel();state.base=null;state.item=null;state.raw='';state.goals=[];state.pending=null;
        state.budget=null;state.basePrice=null;state.finPrice=null;state.prices={};state.bans=new Set();state.presets={};state.spent=0;
        state.shortList=null;state.pendingLord=null;state.pendingUpgrade=null;state.goalModIds={};state.priceRevision++;
        state.bestAsked=false;state.choice=null;state.confirming=null;state.editor=false;notify('');show('start');
      });
      $('craft-v2-price-status')?.addEventListener('click',()=>refreshPrices().catch(()=>notify(WORDS.OFFLINE)));
      shell?.addEventListener('paste',async event=>{
        if(!state.active||shell.classList.contains('hidden'))return;
        const raw=event.clipboardData?.getData('text/plain');
        if(typeof raw!=='string'||!/(?:Item Class|Rarity):/.test(raw))return;
        event.preventDefault();
        try{await loadPaste(raw);}catch{notify(WORDS.SHORT_TEXT);}
      });
      shell?.addEventListener('keydown',event=>{
        if(event.key!=='Enter'||event.ctrlKey||event.altKey||event.shiftKey||event.metaKey||
            ['BUTTON','A','TEXTAREA','SUMMARY','SELECT'].includes(event.target?.tagName))return;
        const primary=$('craft-v2-screen')?.querySelector?.('.craft-v2-primary');
        if(primary){event.preventDefault();primary.click();}
      });
      state.progressOff=craftApi?.onProgressV2?.(acceptProgress);
      render(false);
    }
    async function onHotkeyCapture(payload){
      state.active=true;
      if(typeof payload?.hotkey==='string'&&payload.hotkey.trim())state.captureKey=payload.hotkey.trim();
      const raw=typeof payload?.itemText==='string'?payload.itemText:'';
      if(!raw.trim()){
        const msg=payload?.clipboardRestoreFailed?'No item found, and your previous clipboard could not be restored.':
          payload?.copyStatus==='not-focused'?'Focus Path of Exile 2, hover an item, and press '+state.captureKey+'.':
          payload?.copyStatus==='clipboard-recovery-pending'?'Your previous clipboard is still being restored. Wait a moment, then try again.':WORDS.NO_ITEM;
        notify(msg);
        render(false);
        return;
      }
      await loadPaste(raw);
      if(payload?.clipboardRestoreFailed) notify('Item captured, but your previous clipboard could not be restored.');
    }
    function onTabOpened(){
      state.active=true;
      const cached=acceptSnapshot(getStored(SNAPSHOT));
      if(state.market?.league!==sourceKey())state.market=cached;
      if(state.market&&Date.now()/1000-state.market.hour>3*3600)notify(WORDS.OLD_PRICE);
      if(state.market?.patchChanged)notify(WORDS.PATCH);
      render();
    }
    function onHidden(){
      state.active=false;
    }
    return {init,onTabOpened,onHidden,onHotkeyCapture};
  }
  window.createGuidedCraftHelper=createGuidedCraftHelper;
  window.CRAFT_GUIDED_COPY=Object.freeze({words:WORDS,disclosure:DISCLOSURE,footer:FOOT,wordsFor});
})();
