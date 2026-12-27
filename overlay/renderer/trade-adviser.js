'use strict';
(function(){
  const CHECK='Hold Alt over the market ratio in game before placing your order.';
  const FOOT="This product isn't affiliated with or endorsed by Grinding Gear Games in any way.";
  const VIEWS=[['sell','Sell'],['buy','Buy'],['market','Check Market'],['log','My Trade Log']];
  const DEFAULT={currencyBudgetDiv:null,goldBudget:null,holdTime:'can_wait',risk:'careful',
    patchPausedUntilIso:null,customDigestUrl:null,sourceMode:'standalone'};
  const n=Number.isFinite;
  const fmt=x=>n(x)?new Intl.NumberFormat('en-US',x!==0&&Math.abs(x)<.1?{maximumSignificantDigits:4}:{maximumFractionDigits:2}).format(x):'Not known';
  const text=x=>typeof x==='string'?x:'';
  const list=x=>Array.isArray(x)?x:[];
  const denominations=Object.freeze({divine:'Divine',chaos:'Chaos',exalted:'Exalted'});
  const currency=x=>Object.hasOwn(denominations,x)?denominations[x]:text(x);
  const parseNum=x=>typeof x==='string'&&x.trim()&&Number.isFinite(Number(x))?Number(x):null;
  const dateText=x=>n(Date.parse(x))?new Date(x).toISOString().replace('T',' ').slice(0,16)+' UTC':'Not known';
  const lines=(doc,tag)=>doc.createElement(tag);

  function createTradeAdviser({document,api,getLeague=()=> 'Conquerors of Wraeclast',now=Date.now,saveLocalExport}={}){
    const tab=document.getElementById('tab-trade-adviser');
    const target=document.getElementById('trade-adviser-screen'),status=document.getElementById('trade-adviser-status');
    const state={view:'sell',active:false,slim:false,revision:0,busy:false,market:null,advice:null,loot:null,
      catalog:[],prefs:{...DEFAULT},draft:null,form:{},lootMode:false,watch:[],alerts:[],orders:[],stats:null,
      orderDraft:null,explanations:Object.create(null),exportText:null,message:'',currentLeague:null,
      completedLimit:200,marketItem:null,comparison:null,leagueComparison:null,recheck:null,refreshLeague:false,
      draftDirty:false,draftFields:new Set(),priceHour:null,priceKey:null};
    let fieldCount=0,ageTimer=null;
    const league=()=>text(getLeague()).trim()||'Conquerors of Wraeclast';
    const sameLeague=(a,b)=>text(a).trim().toLowerCase()===text(b).trim().toLowerCase();
    const fresh=row=>!!row&&(!row.league||sameLeague(row.league,league()))&&
      (!row.expiresAt||Date.parse(row.expiresAt)>now())&&
      (!row.hourIso||now()-Date.parse(row.hourIso)<=7200000);
    function ageText(result){
      const at=Date.parse(result.hourIso);
      return n(at)?'Prices to '+new Date(at).toISOString().slice(11,16)+' UTC, '+
        Number((Math.max(0,now()-at)/3600000).toFixed(1))+'h old.':text(result.ageText);
    }
    function clearAgeTimer(){
      if(ageTimer!==null&&typeof clearTimeout==='function')clearTimeout(ageTimer);
      ageTimer=null;
    }
    function watchAge(){
      clearAgeTimer();
      if(typeof setTimeout!=='function'||!state.active)return;
      const cards=[state.advice,...list(state.loot?.listable),state.orderDraft].filter(r=>r?.expiresAt&&fresh(r));
      if(!cards.length)return;
      const next=Math.min(...cards.map(c=>Date.parse(c.expiresAt)-now()));
      ageTimer=setTimeout(()=>{ageTimer=null;render();},Math.max(1,next));
    }
    function dropExpired(){
      let dropped=false;
      if(state.advice?.strong&&!fresh(state.advice)){state.advice=null;dropped=true;}
      if(state.loot?.listable){
        const valid=state.loot.listable.filter(fresh);
        if(valid.length!==state.loot.listable.length){state.loot={...state.loot,listable:valid};dropped=true;}
      }
      if(state.orderDraft?.callId&&!fresh(state.orderDraft)){state.orderDraft=null;dropped=true;}
      if(dropped)tell('That advice has expired or is for a different league. Check prices again.');
    }
    function dom(tag,label,attrs={},children=[]){
      const node=lines(document,tag);
      if(label!=null)node.textContent=String(label);
      for(const [key,value] of Object.entries(attrs))if(value!=null)node.setAttribute(key,String(value));
      for(const child of children)if(child)node.append(child);
      return node;
    }
    function tell(message){
      state.message=text(message);
      if(status)status.textContent=state.message;
    }
    function action(label,fn,attrs={}){
      const button=dom('button',label,{type:'button',...attrs});
      button.addEventListener('click',async()=>{
        try{await fn();}catch{if(state.active)tell('That action did not finish. Try again.');}
      });
      return button;
    }
    const group=(...children)=>dom('div',null,{class:'ta-row'},children);
    const box=(...children)=>dom('section',null,{class:'ta-box'},children);
    const note=(value,cls)=>dom('p',value,cls?{class:cls}:{});
    const line=(label,value)=>value?dom('p',null,{},[dom('strong',label+': '),dom('span',value)]):null;
    function field(label,key,store=state.form,options={}){
      const {type='text',choices,limit,placeholder,datalist,required=false}=options;
      const name='ta-field-'+(++fieldCount);
      const control=dom(choices?'select':type==='area'?'textarea':'input',null,{id:name,name,
        ...(type==='area'?{rows:4}:choices?{}:{type}),
        ...(limit?{maxlength:limit}:{}),...(placeholder?{placeholder}:{}),
        ...(datalist?{list:datalist}:{}),...(required?{required:''}:{}),
        ...(type==='number'?{min:options.min??'0',step:options.step??'1'}:{})},
      choices?.map(([v,t])=>dom('option',t,{value:v})));
      control.value=store[key]??'';
      const change=()=>{
        store[key]=control.value;
        if(store===state.draft){state.draftFields.add(key);state.draftDirty=true;}
      };
      control.addEventListener('input',change);control.addEventListener('change',change);
      return dom('label',label,{class:'ta-field',for:name},[control]);
    }
    function form(children,submitText,run){
      const button=dom('button',submitText,{type:'submit',...(state.busy?{'aria-disabled':'true'}:{})});
      const element=dom('form',null,{class:'ta-form'},[...children,button]);
      element.addEventListener('submit',async event=>{
        event.preventDefault();
        try{await run();}catch{if(state.active)tell('That action did not finish. Try again.');}
      });
      return element;
    }
    function resetResults(){
      state.advice=null;state.loot=null;state.explanations=Object.create(null);
    }
    function resetPane(){
      state.revision++;state.busy=false;state.exportText=null;
    }
    async function request(method,input,{message='Checking...',error=true,exclusive=true,keepOnSwitch=false}={}){
      if(!state.active||typeof api?.[method]!=='function'||exclusive&&state.busy)return null;
      if(!sameLeague(state.currentLeague,league())){void onLeagueChanged();return null;}
      const rev=state.revision,startLeague=league();
      if(exclusive)state.busy=true;
      if(message)tell(message);
      try{
        const args=Array.isArray(input)?input:input===undefined?[]:[input];
        const reply=await api[method](...args);
        if(!keepOnSwitch&&(!state.active||state.revision!==rev||league()!==startLeague))return null;
        if(error&&!reply?.ok){
          if(state.active&&state.revision===rev&&league()===startLeague)
            tell(text(reply?.error)||text(reply?.summary)||'No recent exchange data right now.');
          return null;
        }
        if(message&&state.active&&state.revision===rev)tell('');
        return reply??null;
      }catch{
        if(state.active&&state.revision===rev&&league()===startLeague)tell('Trade Adviser could not finish that request.');
        return null;
      }finally{if(exclusive&&state.revision===rev)state.busy=false;}
    }
    function draftPrefs(){
      if(!state.draft)state.draft={...state.prefs};
      return state.draft;
    }
    function acceptPrefs(prefs){
      state.prefs=prefs;
      if(!state.draftDirty){state.draft=null;return;}
      // Merge only fields the player actually edited. A late startup or
      // save reply must not replace in-progress input or saved limits.
      const draft=state.draft;
      const edited=Object.fromEntries([...state.draftFields].map(k=>[k,draft[k]]));
      Object.assign(draft,prefs,edited);
    }
    async function writePrefs(){
      const draft=draftPrefs();
      const submitted=Object.fromEntries([...state.draftFields].map(k=>[k,draft[k]]));
      const patch={...submitted};
      for(const k of ['currencyBudgetDiv','goldBudget'])
        if(Object.hasOwn(patch,k))patch[k]=parseNum(String(patch[k]??''));
      if(Object.hasOwn(patch,'customDigestUrl'))patch.customDigestUrl=text(patch.customDigestUrl).trim()||null;
      const out=await request('savePrefs',patch,{message:'Saving on this PC...',exclusive:false,keepOnSwitch:true});
      if(!out)return;
      for(const [key,value] of Object.entries(submitted))if(state.draft?.[key]===value)state.draftFields.delete(key);
      state.draftDirty=state.draftFields.size>0;
      acceptPrefs(out.prefs);state.catalog=[];state.market=null;
      clearPriceAdvice();
      if(state.active){tell('Saved on this PC.');render();}
    }
    async function pauseForPatch(){
      const out=await request('savePrefs',{patchPausedUntilIso:new Date(now()+86400000).toISOString()},{message:'Saving on this PC...',exclusive:false,keepOnSwitch:true});
      if(!out)return;
      acceptPrefs(out.prefs);clearPriceAdvice();
      if(state.active){
        tell('Advice paused on this PC.');render();
        if(state.view==='market'&&!state.busy)await openMarket();
      }
    }
    const opt=(a,b,c,d)=>[[a,b],[c,d]];
    function settings(){
      const draft=draftPrefs();
      const pause=Date.parse(state.prefs.patchPausedUntilIso);
      return box(group(field('Currency budget (Divine)','currencyBudgetDiv',draft,{type:'number',step:'any',placeholder:'No limit'}),
        field('Gold budget','goldBudget',draft,{type:'number',placeholder:'No limit'}),
        field('Holding time','holdTime',draft,{choices:opt('today','Today','can_wait','Can wait')}),
        field('Risk','risk',draft,{choices:opt('careful','Careful','balanced','Balanced')}),
        action('Save settings',()=>writePrefs())),
        note('Careful suggests smaller lots. Neither setting changes the safety checks or turns on flip calls.'),
        n(pause)&&pause>now()?note('Advice paused until '+dateText(state.prefs.patchPausedUntilIso)+'.','ta-warning'):null,
        action('Game patched today: pause advice 24h',pauseForPatch),
        dom('details',null,{class:'ta-details'},[dom('summary','Price source'),
          note('The default uses the official finished-hour feed. An optional public feed is for price checks only.'),
          group(field('Price source','sourceMode',draft,{choices:[['standalone','Official feed'],['custom','Optional public feed']]}),
            field('Public HTTPS feed address','customDigestUrl',draft,{limit:420}),action('Save price source',()=>writePrefs()))]));
    }
    function clearPriceAdvice(){
      const had=!!(state.advice||state.loot||state.orderDraft?.callId);
      resetResults();state.leagueComparison=null;state.comparison=null;
      if(state.orderDraft?.callId){
        state.orderDraft={...state.orderDraft,callId:null,checkedHour:null,digestKey:null,advisedCurrency:null,advisedRatio:null};
      }
      return had;
    }
    function syncDigest(hour,key,unavailable=false){
      const had=state.advice?.checkedHour??state.loot?.checkedHour??state.orderDraft?.checkedHour??state.priceHour;
      const hadKey=state.advice?.digestKey??state.loot?.digestKey??state.orderDraft?.digestKey??state.priceKey;
      const changed=unavailable||(hour!==null&&had!==null&&hour!==had)||(key!==null&&hadKey!==null&&key!==hadKey);
      const cleared=changed&&clearPriceAdvice();
      if(unavailable){state.priceHour=null;state.priceKey=null;}
      else{
        if(hour!==null)state.priceHour=hour;
        if(key!==null)state.priceKey=key;
      }
      return cleared;
    }
    function applyPriceReceipt(reply,sameView=true){
      const hour=Number.isSafeInteger(reply?.hour)?reply.hour:null;
      const key=typeof reply?.digestKey==='string'?reply.digestKey:null;
      const cleared=syncDigest(hour,key,reply?.ok!==true);
      state.catalog=reply?.ok?list(reply.catalog):[];
      if(!state.active)return;
      if(cleared)tell('Prices updated — click Check to refresh your recommendation.');
      else if(sameView){
        if(!reply?.ok)tell(text(reply?.error)||'No recent exchange data right now.');
        else if(reply.hourIso)tell('Prices to '+dateText(reply.hourIso)+'.');
      }
      render();
    }
    async function readMarket({forceRefresh=true,message='Checking...'}={}){
      if(!state.active||state.busy||typeof api?.getDigest!=='function')return null;
      const rev=state.revision,startLeague=league();
      const reply=await request('getDigest',{league:startLeague,forceRefresh},{error:false,message,keepOnSwitch:true});
      if(reply&&sameLeague(startLeague,league()))applyPriceReceipt(reply,rev===state.revision);
      return reply;
    }
    function catalogOptions(){
      return dom('datalist',null,{id:'ta-catalog-items'},state.catalog.slice(0,5000).map(item=>dom('option',null,{value:item.name})));
    }
    async function checkTrade(){
      resetResults();state.leagueComparison=null;render();
      const qty=parseNum(String(state.form.qty??''));
      const side=state.view;
      if(!text(state.form.item).trim()||!Number.isSafeInteger(qty)||qty<1){
        tell('Enter an exchange item and a whole-number quantity.');render();return;
      }
      const reply=await request('adviseTrade',{league:league(),side,item:text(state.form.item).trim(),qty},{error:false});
      if(!reply)return;
      syncDigest(Number.isSafeInteger(reply.checkedHour)?reply.checkedHour:null,
        typeof reply.digestKey==='string'?reply.digestKey:null,!reply.ok&&!reply.item);
      state.advice=reply;
      if(!reply.ok&&!reply.strong)tell(text(reply.error)||text(reply.summary)||'No recent exchange data right now.');
      render();
    }
    async function checkLoot(){
      resetResults();state.leagueComparison=null;render();
      const rawText=text(state.form.loot);
      if(!rawText.trim()){tell('Paste the items you want to check.');render();return;}
      const reply=await request('adviseLootBatch',{league:league(),rawText},{error:false});
      if(reply){
        syncDigest(Number.isSafeInteger(reply.checkedHour)?reply.checkedHour:null,
          typeof reply.digestKey==='string'?reply.digestKey:null,!reply.ok);
        if(!reply.ok){tell(text(reply.error)||'No recent exchange data right now.');render();return;}
        state.loot=reply;render();
      }
    }
    async function submitQuery(){
      const rawText=text(state.form.query);
      const reply=await request('parseQuery',{rawText,league:league()},{error:false});
      if(!reply)return;
      syncDigest(Number.isSafeInteger(reply.hour)?reply.hour:null,
        typeof reply.digestKey==='string'?reply.digestKey:null,reply.unavailable===true);
      if(!reply.ok){tell(text(reply.error)||'Try "sell 5 Omen of Whittling" or "check market".');render();return;}
      const q=reply.query;
      if(q.intent==='check'){
        const selected=q.holding??q;
        state.marketItem=selected.itemId?{item:selected.itemId,qty:selected.qty??1}:null;
        state.comparison=null;
        await setView('market');
        if(q.goldCaution)tell('Low Gold? Set a Gold budget to compare what you can afford. Nothing has been traded.');
      }else{
        resetPane();state.view=q.intent;state.form.qty=String(q.qty);state.form.item=q.itemId;state.lootMode=false;
        await checkTrade();
      }
    }
    function optionText(o){
      return o.gold?.known?fmt(o.gold.gold)+' Gold':'Gold fee: enter from game';
    }
    function displayOptions(result,actionable){
      const checkedPrice=o=>fmt(o.historicalUnitsPerItem)+' per item (past trades)'+
        (!actionable&&result.requestedQty>1&&n(o.historicalUnitsPerItem)?
          '; about '+fmt(o.historicalUnitsPerItem*result.requestedQty)+' for '+result.requestedQty:'');
      const cells=(values,tag)=>dom('tr',null,{},values.map(v=>dom(tag,v,tag==='th'?{scope:'col'}:{})));
      return dom('details',null,{class:'ta-details'},[dom('summary','More Trader Details'),
        dom('div',null,{class:'ta-table-wrap'},[dom('table',null,{'aria-label':'Currency comparison'},[
          dom('thead',null,{},[cells(['Currency','Checked price','Gold','Divine traded an hour','Value per 1M Gold'],'th')]),
          dom('tbody',null,{},list(result.options).map(o=>cells([o.name||currency(o.currency),
            actionable&&o.ratio?o.ratio:checkedPrice(o),
            actionable&&o.ratio?optionText(o):'Not an order',
            fmt(o.hourlyDivVol),actionable?fmt(o.valuePerMillionGold):'Not shown'],'td'))),
        ])]),
        result.data?note('Price changes: 1h '+fmt(result.data.move1hPct)+'%, 6h '+fmt(result.data.move6hPct)+
          '%, 24h '+fmt(result.data.move24hPct)+'%, 7d '+fmt(result.data.move7dPct)+'%.'):null,
        result.data?.possiblyTruncated?note('Some exchange markets may be missing.'):null,
        actionable&&result.callId?action('Explain in plain words',async()=>{
          const reply=await request('explainDeterministic',result.callId,{message:''});
          if(reply&&fresh(result)){state.explanations[result.callId]=text(reply.text);render();}
        }):null,
        actionable&&result.callId&&state.explanations[result.callId]?note(state.explanations[result.callId]):null]);
    }
    function prefillOrder(result){
      const b=result.best, item=result.item;
      if(!b||!item||!fresh(result)){render();return;}
      const sell=result.side==='sell';
      state.orderDraft={callId:result.callId,expiresAt:result.expiresAt,hourIso:result.hourIso,checkedHour:result.checkedHour,
        digestKey:result.digestKey??state.priceKey,league:league(),side:result.side,item:item.id,qty:String(b.itemQty),
        payCurrency:sell?item.id:b.currency,payAmount:String(sell?b.itemQty:b.currencyAmount),
        receiveCurrency:sell?b.currency:item.id,receiveAmount:String(sell?b.currencyAmount:b.itemQty),goldCharged:'',notes:''};
      return setView('log');
    }
    function fin(x,unit=''){
      return n(x)?fmt(x)+unit:'Not known';
    }
    function card(result){
      if(!result)return null;
      const best=result.best;
      const strong=result.strong===true&&best&&fresh(result);
      const header=result.item?(result.side==='sell'?'SELL ':'BUY ')+result.requestedQty+' \u00d7 '+result.item.name:'Trade advice';
      const checks=list(result.warnings).map(w=>dom('li',w.text));
      const blockedSell=result.side==='sell'&&!best?list(result.options).find(o=>o.overGoldBudget&&o.gold?.known&&(o.gold.source==='user'||o.gold.source==='fill')):null;
      const goldTarget=result.side==='sell'?(best?.currency??blockedSell?.currency):result.item?.id;
      const fee=result.side==='sell'?(best?.gold??blockedSell?.gold):result.itemGoldFee??best?.gold;
      const editable=fee?.known&&(fee.source==='user'||fee.source==='fill');
      const missing=strong&&!best.gold?.known||result.side==='buy'&&result.goldFeeMissing===true;
      const makeFeeForm=(targetId,initial)=>{
        const goldInput={gold:initial!==null&&initial!==undefined?String(initial):''};
        return form([field('Gold per unit received','gold',goldInput,{type:'number',required:true})],
          'Save fee on this PC',async()=>{
            const value=parseNum(String(goldInput.gold??''));
            if(!Number.isSafeInteger(value)||value<0){tell('Enter the whole Gold fee shown in game.');return;}
            const reply=await request('setGoldFee',[targetId,value],{message:'Saving on this PC...',exclusive:false,keepOnSwitch:true});
            if(reply){clearPriceAdvice();if(state.active){tell('Gold fee saved. Check prices again to use it.');render();}}
          });
      };
      const goldEditor=(missing||editable)&&goldTarget?makeFeeForm(goldTarget,editable?fee.feePerUnit:null):null;
      const extraBlockedEditors=result.side==='sell'?list(result.options)
        .filter(o=>o.currency!==goldTarget&&o.overGoldBudget&&o.gold?.known&&(o.gold.source==='user'||o.gold.source==='fill'))
        .map(o=>dom('details',null,{class:'ta-details'},[dom('summary','Edit '+currency(o.currency)+' fee'),makeFeeForm(o.currency,o.gold.feePerUnit)])):[];
      const alternatives=strong?list(result.options).filter(o=>o.currency!==best.currency):[];
      return box(dom('h3',header),ageText(result)?note(ageText(result),'ta-age'):null,
        checks.length?dom('ul',null,{class:'ta-warning','aria-label':'Market warnings'},checks):null,
        dom('p',strong?(result.side==='sell'?'Ask for ':'Pay with ')+currency(best.currency).toUpperCase()+
          ' \u2014 '+best.ratio+' \u2014 '+optionText(best):result.strong?'This checked advice has expired. Check again.':
          text(result.summary)||text(result.error)||'No strong advice for this item right now.',{class:'ta-primary-result'}),
        ...alternatives.map(o=>note((o.eligible&&o.ratio?'Or ':'Avoid ')+currency(o.currency).toUpperCase()+
          (o.eligible&&o.ratio?' \u2014 '+o.ratio+' \u2014 '+optionText(o):' \u2014 not suitable for these limits.'))),
        goldEditor?(editable?dom('details',null,{class:'ta-details'},[dom('summary','Edit fee'),goldEditor]):
          box(note('Gold fee: enter from game'),goldEditor)):null,
        ...extraBlockedEditors,
        line('Why',strong?result.why:null),
        line('Wait',strong?result.wait?.summary:null),
        line('Risk',n(result.risk?.hourlyMove90Pct)?'Price moves were at most '+fmt(result.risk.hourlyMove90Pct)+'% in 9 out of 10 observed hours.':null),
        line('Changes',strong&&n(result.changes?.oneUnitLessDivine)?'One currency unit less is about '+fmt(result.changes.oneUnitLessDivine)+
          ' Divine at these rates.'+(result.changes.changesBest?' Another currency would then be better for the same size.':''):null),
        line('Check',CHECK),
        strong?action('Log this order',()=>prefillOrder(result)):null,
        list(result.options).length?displayOptions(result,!!strong):null);
    }
    function lootCards(){
      const l=state.loot;
      if(!l)return null;
      const basket=(label,rows,body)=>box(dom('h3',label),...(rows.length?rows.map(body):[note('None.')]));
      return dom('div',null,{},[
        basket('Worth Listing',list(l.listable),card),
        basket('Not Worth Listing',list(l.notWorthListing),r=>box(
          note((r.item?.name??'Item')+': '+(r.reason||'No strong advice.')),
          ...list(r.warnings).filter(w=>w.text&&w.text!==r.reason).map(w=>note(w.text,'ta-warning')))),
        basket('Not on the Currency Exchange',list(l.notOnExchange),r=>note(r.name+': '+r.reason)),
      ]);
    }
    function trading(){
      const loot=state.view==='sell'&&state.lootMode;
      return [group(action('Load exchange prices',()=>readMarket()),
        state.view==='sell'?action('Paste Loot Stack',()=>{state.lootMode=!state.lootMode;resetResults();render();},{'aria-pressed':loot}):null),
        loot?form([field('Paste copied items or lines such as 5x Omen of Whittling','loot',state.form,{type:'area',limit:24000})],
          'Check these items',checkLoot):
          form([field('Exchange item','item',state.form,{limit:140,datalist:'ta-catalog-items',required:true}),
            field('Quantity','qty',state.form,{type:'number',required:true})],state.view==='sell'?'Check sale':'Check purchase',checkTrade),
        catalogOptions(),loot?lootCards():card(state.advice?.side===state.view?state.advice:null),
        state.leagueComparison?.item&&state.leagueComparison.side===state.view?
          box(dom('h3','Checked prices: '+state.leagueComparison.item.name),
            note('Past prices only. Check again for advice.'),
            ...list(state.leagueComparison.warnings).map(w=>note(w.text,'ta-warning')),
            displayOptions(state.leagueComparison,false)):null];
    }
    async function openMarket(){
      const ref=state.revision;
      await readMarket({forceRefresh:false,message:'Checking the market...'});
      if(!state.active||ref!==state.revision)return;
      const result=await request('getOpportunities',{league:league()},{message:''});
      if(!result)return;
      state.market=result;
      const saved=await request('listHoldings',undefined,{message:''});
      if(saved)state.watch=list(saved.rows);
      if(!state.active||ref!==state.revision)return;
      const held=await request('evaluateHoldings',{league:league()},{message:''});
      if(held)state.alerts=list(held.alerts);
      if(state.active&&ref===state.revision){
        if(state.marketItem)await compareItem(state.marketItem);
        if(state.active&&ref===state.revision)render();
      }
    }
    async function compareItem(input){
      const rev=state.revision,start=league();
      const r=await request('adviseTrade',{...input,side:'sell',league:league(),priceCheckOnly:true},{message:'',error:false});
      if(state.active&&rev===state.revision&&sameLeague(start,league()))state.comparison=r??null;
    }
    function marketView(){
      const r=state.market;
      return [box(dom('h3','No strong plays right now.'),
        r?.unavailable?note('No recent exchange data right now.'):null,
        r&&!r.unavailable?note(fmt(r.checked)+' liquid items checked at '+dateText(r.hourIso)+
          '. '+fmt(r.paperGapCount)+' price gaps on paper. Next update: '+dateText(r.nextUpdateUtc)+'.'):null,
        note('Flip calls stay off until real logged fills prove they work.'),
        r?.exDrift7dPct<-10?note('Exalted lost '+fmt(-r.exDrift7dPct)+'% against Divine in the last seven days.','ta-warning'):null,
        action('Check prices again',openMarket)),
        state.comparison?.item?box(dom('h3','Checked prices: '+state.comparison.requestedQty+' × '+state.comparison.item.name),
          ageText(state.comparison)?note(ageText(state.comparison),'ta-age'):null,
          note('Past prices only. No order was suggested or placed.'),
          ...list(state.comparison.warnings).map(w=>note(w.text,'ta-warning')),
          displayOptions(state.comparison,false)):state.marketItem?note('No checked price for that item in this league.'):null,
        box(dom('h3','My Holdings'),
          note('This list stays on this PC. It never places orders.'),
          form([field('Held exchange item','holding',state.form,{limit:140,datalist:'ta-catalog-items',required:true}),
            field('Hold until (optional, local time)','holdUntil',state.form,{type:'datetime-local'})],
          'Add holding',async()=>{
            const at=Date.parse(state.form.holdUntil||'');
            const out=await request('saveHolding',{league:league(),item:state.form.holding,holdUntil:n(at)?new Date(at).toISOString():null});
            if(out){state.watch=list(out.rows);state.form.holding='';await openMarket();}
          }),
          catalogOptions(),
          ...state.watch.filter(h=>text(h.league).toLowerCase()===league().toLowerCase()).map(h=>group(
            note(h.name+(h.holdUntil?' \u2014 hold until '+dateText(h.holdUntil):'')),
            action('Remove holding',async()=>{
              const result=await request('removeHolding',h.id,{message:'Saving on this PC...'});
              if(result){state.watch=list(result.rows);state.alerts=state.alerts.filter(a=>a.item!==h.item);render();}
            },{'aria-label':'Remove holding '+h.name}))),
          ...state.alerts.map(a=>box(dom('h4','Exit alert: '+a.name),...list(a.reasons).map(x=>note(x.text)),note(a.wait?.summary))))];
    }
    async function loadLog(){
      const ref=state.revision;
      const orders=await request('listOrders',undefined,{message:'Reading the local log...'});
      if(orders)state.orders=list(orders.orders);
      const stats=await request('getStats',undefined,{message:''});
      if(stats)state.stats=stats.stats;
      if(state.active&&ref===state.revision)render();
    }
    async function exportLog(format){
      const result=await request('exportFillLog',format,{message:'Preparing the local export...'});
      if(!result)return;
      if(typeof saveLocalExport==='function'&&await saveLocalExport(result))tell('Local export is ready.');
      else{state.exportText=result.text;tell('Your export is shown below. It has not been sent anywhere.');render();}
    }
    function orderForm(){
      const order=state.orderDraft??={side:'sell',item:'',qty:'',payCurrency:'',payAmount:'',receiveCurrency:'',receiveAmount:'',goldCharged:'',notes:''};
      return form([
        field('Order type','side',order,{choices:opt('sell','Sell','buy','Buy')}),
        field('Item','item',order,{required:true,limit:140}),
        field('Quantity','qty',order,{type:'number',required:true}),
        field('What you paid','payCurrency',order,{required:true,limit:140}),
        field('Amount paid','payAmount',order,{type:'number',required:true}),
        field('What you asked to receive','receiveCurrency',order,{required:true,limit:140}),
        field('Amount requested','receiveAmount',order,{type:'number',required:true}),
        field('Gold charged (optional)','goldCharged',order,{type:'number'}),
        field('Local note (optional)','notes',order,{limit:600}),
      ],'Save placed order',async()=>{
        if(order.callId&&!fresh(order)){render();return;}
        const draftRef=order;
        const out=await request('logOrder',{...order,league:league(),qty:parseNum(order.qty),payAmount:parseNum(order.payAmount),
          receiveAmount:parseNum(order.receiveAmount),goldCharged:parseNum(order.goldCharged)},{keepOnSwitch:true});
        if(out){
          if(state.orderDraft===draftRef)state.orderDraft=null;
          if(state.active){
            tell('Order saved on this PC.');
            if(state.view==='log')await loadLog();
            else render();
          }
        }
      });
    }
    function orderRecord(order){
      const edit={filledQty:String(order.filledQty??0),goldCharged:'',actualNetDivine:'',holdDivineBaseline:''};
      async function mark(status){
        const params={id:order.id,status,filledQty:status==='filled'?order.qty:parseNum(edit.filledQty),
          goldCharged:parseNum(edit.goldCharged),actualNetDivine:parseNum(edit.actualNetDivine),holdDivineBaseline:parseNum(edit.holdDivineBaseline)};
        const out=await request('updateOrderStatus',params,{message:'Saving on this PC...',keepOnSwitch:true});
        if(out){
          if(out.goldFeeUpdated)clearPriceAdvice();
          if(state.active){
            if(state.view==='log')await loadLog();
            else render();
          }
        }
      }
      return box(dom('h4',order.item),note(currency(order.payCurrency)+' '+order.payAmount+' for '+
        currency(order.receiveCurrency)+' '+order.receiveAmount+' \u2014 '+order.status),order.notes?note(order.notes):null,
        ['open','partial'].includes(order.status)?dom('details',null,{class:'ta-details'},[dom('summary','Record the result'),
          group(field('Number filled so far','filledQty',edit,{type:'number'}),field('Gold actually charged','goldCharged',edit,{type:'number'}),
            field('Actual net Divine (optional)','actualNetDivine',edit,{type:'number',step:'any',min:'-1000000000'}),
            field('Divine if you did nothing (optional)','holdDivineBaseline',edit,{type:'number',step:'any'})),
          group(action('Mark Filled',()=>mark('filled')),action('Mark Partial',()=>mark('partial')),action('Mark Cancelled',()=>mark('cancelled')))])
          :null);
    }
    function logView(){
      const stats=state.stats,p=stats?.calibrationProgress;
      const open=state.orders.filter(o=>['open','partial'].includes(o.status)).reverse();
      const done=state.orders.filter(o=>!['open','partial'].includes(o.status)).reverse();
      return [box(dom('h3','My Trade Log'),note('Record orders you already placed in game. This log stays on this PC.'),
        state.orderDraft?note('Check these amounts against the order you placed. Nothing has been placed for you.'):null,
        orderForm()),
        stats?box(dom('h3','Your results'),
          note((p?.completedFills??0)+' / 100 logged fills'),
          dom('progress',null,{value:Math.min(100,p?.completedFills??0),max:100,'aria-label':'Logged fills toward 100'}),
          line('Orders filled',fin(stats.filledPct,'%')),line('Typical hours to fill',fin(stats.medianHoursToFill)),
          line('Recorded Gold spent',fin(stats.totalGoldSpent,' Gold')),
          stats.goldUnknownOrders?note(stats.goldUnknownOrders+' orders have no recorded Gold fee.'):null,
          line('Actual Divine difference vs. doing nothing',fin(stats.actualNetDivineVsHolding,' Divine')),
          line('Divine difference per 1M Gold',fin(stats.divinePerMillionGold,' Divine')),
          group(action('Export JSON',()=>exportLog('json')),action('Export CSV',()=>exportLog('csv'))),
          state.exportText!==null?dom('pre',state.exportText,{class:'ta-export',tabindex:'0','aria-label':'Local export text'}):null):null,
        ...open.map(orderRecord),...done.slice(0,state.completedLimit).map(orderRecord),
        done.length>state.completedLimit?action('Show older completed',()=>{state.completedLimit+=200;render();}):null];
    }
    async function setView(next){
      resetPane();
      state.view=next;tell('');render();
      target?.querySelector?.('[data-ta-view-heading]')?.focus?.();
      if(next==='market')await openMarket();
      if(next==='log')await loadLog();
    }
    function render(){
      if(!target||!state.active)return;
      dropExpired();
      const heading=VIEWS.find(([name])=>name===state.view)?.[1]||'Sell';
      target.replaceChildren(
        dom('h2','What do you want to do: Sell, Buy, or Check Market?'),
        note('League: '+league(),'ta-age'),
        dom('nav',null,{'aria-label':'Trade Adviser sections',class:'ta-row'},VIEWS.map(([id,label])=>
          action(label,()=>setView(id),{'aria-pressed':state.view===id}))),
        form([field('Ask a quick question','query',state.form,{limit:300,placeholder:'Sell 5 Omen of Whittling'})],'Ask',submitQuery),
        settings(),dom('h2',heading,{tabindex:'-1','data-ta-view-heading':''}),
        ...(state.view==='market'?marketView():state.view==='log'?logView():trading()).filter(Boolean)
      );
      watchAge();
    }
    function init(){if(status)status.textContent='';}
    function setLeague(){
      const next=league(),previous=state.currentLeague;
      if(sameLeague(previous,next))return false;
      state.currentLeague=next;
      if(previous===null)return false;
      const before=state.advice??state.leagueComparison;
      if(before?.item&&before.side===state.view)state.recheck={item:before.item.id,qty:before.requestedQty,side:before.side};
      resetPane();resetResults();state.orderDraft=null;state.leagueComparison=null;
      state.market=null;state.comparison=null;state.catalog=[];state.alerts=[];state.priceHour=null;
      state.refreshLeague=true;
      return true;
    }
    async function refreshForLeague(){
      state.refreshLeague=false;
      if(state.view==='market')await openMarket();
      else {
        const rev=state.revision,input=state.recheck;
        state.recheck=null;
        await readMarket();
        if(input&&rev===state.revision){
          const r=await request('adviseTrade',{...input,league:league(),priceCheckOnly:true},{message:'',error:false});
          if(r&&rev===state.revision){state.leagueComparison=r;render();}
        }
      }
    }
    async function onLeagueChanged(){
      if(!setLeague()||!state.active)return;
      tell('League changed. Checking prices for '+league()+'.');render();
      await refreshForLeague();
    }
    async function onTabOpened(){
      if(!tab||!target)return;
      if(state.active){await onLeagueChanged();render();return;}
      setLeague();state.active=true;render();
      const out=await request('getPrefs',undefined,{message:''});
      if(!state.active)return;
      if(out){acceptPrefs(out.prefs);render();}
      if(state.refreshLeague)await refreshForLeague();
      else if(state.view==='market')await openMarket();
      else if(state.advice||state.loot||state.orderDraft?.callId)await readMarket({forceRefresh:false,message:''});
      if(state.view==='log')await loadLog();
    }
    function onHidden(){
      state.active=false;resetPane();clearAgeTimer();
      delete state.form.loot;delete state.form.query;
      state.orders=[];state.stats=null;
      target?.replaceChildren();tell('');
    }
    function onSlimModeChanged(slim){
      state.slim=slim===true;
      tab?.classList.toggle('ta-slim',state.slim);
    }
    return {init,onTabOpened,onHidden,onSlimModeChanged,onLeagueChanged};
  }
  window.createTradeAdviser=createTradeAdviser;
  window.POE2_TRADE_ADVISER_COPY=Object.freeze({check:CHECK,footer:FOOT});
})();
