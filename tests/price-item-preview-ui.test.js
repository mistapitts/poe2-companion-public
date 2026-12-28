require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const renderer=fs.readFileSync(path.join(__dirname,'../overlay/renderer/app.js'),'utf8').replace(/\r\n/g,'\n');
const section=(a,b)=>{
  const start=renderer.indexOf(a), end=renderer.indexOf(b,start+a.length);
  assert.ok(start>=0&&end>start,a);
  return renderer.slice(start,end);
};
const fixtureUrl='https://www.pathofexile.com/trade2/search/poe2/Standard/fixture';
const otherOfficial='https://pathofexile2.com/trade/search/poe2/Standard/local_token';
const fixtureId='explicit.stat_1';
const defaultItem={itemClass:'Rings', rarity:'Rare', baseType:'Gold Ring', name:'Fixture',mods:[{tradeStatId:fixtureId,text:'+45 to maximum Life'}]};
const preview={
  itemClass:'Rings',name:'Fixture first',baseType:'Gold Ring',rarity:'rare',ilvl:70,sockets:{total:2,filled:1},
  explicitMods:[{text:'Literal <strong> item text',matchState:'matched',matchLabel:'45 is enough'},
    {text:'+28% to Fire Resistance',matchState:'partial',matchLabel:'28 below 30'}],
  alignment:{matchedCount:1,totalCriteria:2,missingLabels:['30% fire resistance']},
};
const row={previewItem:preview,amount:10,currency:'exalted',isInstantBuyout:true,goldFee:2,seller:'Fixture seller',sellerTradeUrl:fixtureUrl};
const quote=(more={})=>({available:true,confidence:{level:'green',label:'Good match'},band:{fastSellEx:8,fairMarketEx:10,patientAskEx:15},
  evidence:{totalFound:21,opened:10,good:8,sellers:8,checkedAtMs:1},
  searchedStatIds:[fixtureId],searchedFloors:{[fixtureId]:{min:40,max:55}},queryMeta:{tradeUrl:fixtureUrl},
  comparables:[{...row,tradeUrl:fixtureUrl}],...more});

function smallDom() {
  let focused=null;
  const nodes=new Map();
  class El {
    constructor(tag='div',id='') {
      this.tagName=tag.toUpperCase(); this.id=id; this.nodeType=1; this.children=[]; this.events={}; this.dataset={}; this.style={};
      this.attrs={}; this.className=''; this.open=true; this.checked=false; this.value=''; this.connected=true;
      this.rect={left:390,top:220,right:430,bottom:250,width:40,height:30};
      const list=()=>this.className.split(/\s+/).filter(Boolean);
      this.classList={
        contains:name=>list().includes(name),
        add:(...names)=>{this.className=[...new Set([...list(),...names])].join(' ');},
        remove:(...names)=>{this.className=list().filter(name=>!names.includes(name)).join(' ');},
        toggle:(name,enabled)=>{this.classList[enabled===undefined ? (list().includes(name)?'remove':'add') : enabled?'add':'remove'](name);},
      };
    }
    get isConnected() { return this.connected && (!this.parentNode || this.parentNode.isConnected); }
    get textContent() { return (this.text || '') + this.children.map(el=>el.textContent).join(''); }
    set textContent(value) { for (const child of this.children) child.connected=false; this.children=[]; this.text=String(value); }
    set innerHTML(value) { assert.equal(this.id,'price-ninja-banner','Trade listing and preview must use DOM text');
      this.html=String(value); }
    appendChild(child) { child.parentNode=this; this.children.push(child); return child; }
    setAttribute(k,v) { this.attrs[k]=String(v); }
    getBoundingClientRect() { return this.rect; }
    contains(target) { return this===target || this.children.some(el=>el.contains(target)); }
    focus() { focused=this; }
    matches(selector) {
      if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
      if (selector.startsWith('#')) return this.id===selector.slice(1);
      if (selector.startsWith('input[type=')) return this.tagName==='INPUT' && this.type==='checkbox' && this.dataset.modIdx!==undefined;
      return this.tagName===selector.toUpperCase();
    }
    closest(selector) {
      const checks=selector.split(',').map(part=>part.trim());
      for(let el=this;el;el=el.parentNode) if(checks.some(check=>el.matches(check))) return el;
      return null;
    }
    querySelectorAll(selector) { return this.children.flatMap(el=>[...(el.matches(selector)?[el]:[]),...el.querySelectorAll(selector)]); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type,handler) { (this.events[type] ||= []).push(handler); }
    async emit(type,init={}) {
      const e={target:this,currentTarget:this,preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},...init};
      for(const fn of this.events[type]||[]) await fn(e);
      if(this['on'+type]) await this['on'+type](e);
      return e;
    }
  }
  const get=id=>{
    if(!nodes.has(id))nodes.set(id,new El('div',id));
    return nodes.get(id);
  };
  const doc=new El('document');
  doc.createElement=tag=>new El(tag);
  Object.defineProperty(doc,'activeElement',{get:()=>focused});
  return {doc,get,El};
}

function harness() {
  const {doc,get,El}=smallDom();
  const window=new El('window');
  window.innerWidth=480; window.innerHeight=330;
  get('tab-price').rect={left:15,top:10,right:460,bottom:315,width:445,height:305};
  get('price-item-preview').className='poe-item-preview hidden';
  get('feedback-review-modal').className='hidden';
  get('price-item-preview').rect={left:0,top:0,right:250,bottom:180,width:250,height:180};
  get('price-league-select').value='Standard';
  get('price-online-only').checked=true;
  const state={hubSettings:null,parsedItem:{...defaultItem},priceRawText:'Fixture copy',
    priceRequests:new AbortController(),priceParseSeq:1,priceSearchSeq:0,priceAutoSeq:0,priceSaleEntries:new Map(),modalOpen:true};
  const calls=[],opened=[],copied=[],toasts=[];
  let closed=0, now=0, serial=0, responder;
  const timers=new Map();
  const context={state,window,document:doc,$:get,URL,AbortController,
    setTimeout(fn,delay){ timers.set(++serial,{fn,at:now+delay}); return serial; },
    clearTimeout(id){ timers.delete(id); },showToast:(...args)=>toasts.push(args),
    openModal(){},closeModal(){closed++;state.modalOpen=false;},
    api:{openTradeUrl(url){opened.push(url);}},
    async copyText(text){copied.push(text);return true;},
    async localFetch(route,opts){calls.push({route,method:opts.method,body:JSON.parse(opts.body||'{}')});
      assert.equal(typeof responder,'function','Only synthetic local responses are allowed'); return responder(route);},
    safeAutoTradeUrl:()=>null,formatCurrencyRateDisplay:()=> '12 Ex',formatTrendBadge:()=> '',
    escapeHtml:text=>String(text).replace(/[<>]/g,''),renderAutoCharacterStrip(){},renderSettingsEditors(){},
    fillField:(id,value)=>{get(id).checked=value;},fillSlimMode(){},fillTradeBrowsers(){},fillHotkeyFields(){},
  };
  const run=code=>vm.runInContext(code,context);
  vm.createContext(context);
  run(section('function safeOfficialPriceTradeUrl(', 'async function ensureLeaguesDropdown('));
  run(section('async function runTradeSearch()', '// CUSTOM REGEX FILTER CREATOR'));
  run(section('function renderNinjaPrice(', 'function showItemModsNote('));
  run(section('function fillSettingsForm()', 'async function populateSettingsForm()'));
  run(section('  // Price Check events', "  $('build-goal-mode-select')?.addEventListener"));
  const escapeStart=renderer.lastIndexOf("  document.addEventListener('keydown'",renderer.indexOf('if (closePriceItemPreviewIfPinned())'));
  run(renderer.slice(escapeStart,renderer.indexOf("  $('open-tutorial-btn').addEventListener",escapeStart)));
  return {get,El,doc,state,run,calls,opened,copied,toasts,
    closed:()=>closed,respond(fn){responder=fn;},
    tick(ms){const stop=now+ms; for(;;) {
      const due=[...timers].filter(([,job])=>job.at<=stop).sort((a,b)=>a[1].at-b[1].at)[0];
      if (!due) break;
      now=due[1].at;timers.delete(due[0]);due[1].fn();
    } now=stop;},
    render(price=quote()){context.quote=price;run("renderAutoPriceResult(quote, {}, 'Standard')");},
  };
}

test('both lists expose the same preview: 120 ms hover intent, 150 ms leave, and clamped placement',async()=>{
  const h=harness();
  h.render();
  const auto=h.get('price-auto-comps').children[0];
  const card=h.get('price-item-preview');
  assert.equal(auto.tabIndex,0);
  await auto.emit('mouseenter');
  h.tick(119);
  assert.ok(card.classList.contains('hidden'));
  h.tick(1);
  assert.ok(!card.classList.contains('hidden'));
  assert.equal(card.style.left,'132px');
  assert.equal(card.style.top,'32px');
  assert.equal(card.querySelectorAll('.match-exact').length,1);
  assert.equal(card.querySelectorAll('.match-partial').length,1);
  assert.match(card.textContent,/Literal <strong> item text/);
  assert.equal(card.querySelectorAll('strong').some(node=>node.textContent.includes('Literal')),false);
  await auto.emit('mouseleave');
  h.tick(149);
  assert.ok(!card.classList.contains('hidden'));
  await card.emit('mouseenter');
  h.tick(5);
  assert.ok(!card.classList.contains('hidden'));
  await card.emit('mouseleave');
  h.tick(150);
  assert.ok(card.classList.contains('hidden'));
  assert.deepEqual(h.calls,[]);

  h.respond(()=>({ok:true,total:1,listings:[row],tradeUrl:fixtureUrl,
    priceSummary:{fastSellEx:8,likelyPriceEx:10,patientAskEx:15,sampleSize:1,totalFound:1}}));
  await h.get('price-search-btn').emit('click');
  assert.equal(h.calls[0].body.options.onlineMode,'securable');
  assert.match(h.get('price-summary-bar').textContent,/Price to beat: 8 Ex.*Likely price: 10 Ex/);
  const manual=h.get('price-listings').children[0];
  assert.match(manual.textContent,/2 Gold fee/);
  await manual.emit('focusin');
  h.tick(120);
  assert.match(card.textContent,/Fixture first/);
  assert.equal(h.calls.length,1);
});

test('pin, replace, close and Escape affect the preview before the overlay',async()=>{
  const h=harness();
  h.render(quote({comparables:[{...row,tradeUrl:fixtureUrl},{...row,tradeUrl:otherOfficial,previewItem:{...preview,name:'Second fixture'}}]}));
  const card=h.get('price-item-preview');
  const [first,second]=h.get('price-auto-comps').children;
  await first.emit('click',{target:first.querySelector('.preview-pin-btn'),detail:0});
  assert.ok(card.classList.contains('pinned') && first.classList.contains('preview-active'));
  const copy=card.querySelectorAll('button').find(button=>button.textContent==='Copy Item Text');
  await copy.emit('click');
  assert.match(h.copied[0],/Item Class: Rings\nRarity: Rare/);
  await second.emit('click');
  assert.match(card.textContent,/Second fixture/);
  assert.ok(!first.classList.contains('preview-active') && second.classList.contains('preview-active'));
  await second.emit('click');
  assert.ok(card.classList.contains('hidden'));
  await first.emit('click');
  await card.querySelectorAll('button').at(-1).emit('click');
  assert.ok(card.classList.contains('hidden'));
  await first.emit('click');
  const e=await h.doc.emit('keydown',{key:'Escape'});
  assert.ok(e.prevented && e.stopped && card.classList.contains('hidden'));
  assert.equal(h.closed(),0);
  await h.doc.emit('keydown',{key:'Escape'});
  assert.equal(h.closed(),1);
  await first.emit('click');
  h.run('startPriceLookup()');
  assert.ok(card.classList.contains('hidden'));
  assert.deepEqual(h.opened,[]);
});

test('checked modifiers match the Auto search and always-open filters preserve player edits',async()=>{
  const h=harness();
  const form=h.get('price-mods-list');
  const row=form.appendChild(new h.El('div'));
  row.className='mod-row';
  const check=row.appendChild(new h.El('input'));
  check.type='checkbox';check.dataset.modIdx='0';
  const min=row.appendChild(new h.El('input'));min.className='mod-min';
  const max=row.appendChild(new h.El('input'));max.className='mod-max';
  const details=h.get('price-manual-details');
  details.open=false;
  h.render();
  assert.equal(details.open,true);
  assert.equal(check.checked,true);
  assert.equal(Number(min.value),40);
  assert.equal(Number(max.value),55);
  assert.match(h.get('price-auto-disclosure').textContent,/Evidence: 21 matches, 10 opened, 8 good, 8 sellers/);
  await details.emit('input');
  check.checked=false;
  min.value='65';
  h.render(quote({confidence:{level:'amber',label:'Rough price'}}));
  assert.equal(check.checked,false);
  assert.equal(min.value,'65');
  assert.equal(details.open,true);
  const event=await h.get('price-manual-summary').emit('click');
  assert.ok(event.prevented);
});

test('explicit wider and anoint actions use one local request per click and ignore stale results',async()=>{
  const h=harness();
  const estimate=quote({anointInfo:{canCheckAnoint:true,notable:'Fixture Notable',note:'Not included'}});
  h.render(estimate);
  h.respond(route=>route.endsWith('/wider') ? {ok:true,autoPrice:{...estimate,widerDescription:'Reduced one optional condition',
    widerComparison:quote({band:{displayFair:'13 Ex'}})}} :
    {ok:true,anointCheck:{applied:false,reason:'Not enough matching anoints'}});
  await h.get('price-auto-wider-btn').emit('click');
  assert.match(h.get('price-auto-wider-wrap').textContent,/original estimate unchanged/);
  assert.equal(h.get('price-auto-fair-exalted').textContent,'10');
  await h.get('price-auto-anoint-btn').emit('click');
  assert.equal(h.calls[1].body.notable,'Fixture Notable');
  assert.match(h.get('price-auto-anoint-note').textContent,/Not enough matching anoints/);
  assert.deepEqual(h.calls.map(call=>call.route),['/api/trade/auto-price/wider','/api/trade/auto-price/anoint']);

  let complete;
  h.respond(()=>new Promise(resolve=>{complete=resolve;}));
  const pending=h.get('price-auto-wider-btn').emit('click');
  assert.equal(h.get('price-auto-wider-btn').disabled,true);
  await h.get('price-auto-wider-btn').emit('click');
  assert.equal(h.calls.length,3);
  h.run('startPriceLookup(); clearAutoPriceCard()');
  complete({ok:true,autoPrice:estimate});
  await pending;
  assert.ok(h.get('price-auto-card').classList.contains('hidden'));
});

test('unique and tablet banners distinguish listing count, ignored traits and lower bounds',()=>{
  const h=harness();
  h.state.parsedItem={...defaultItem,rarity:'Unique',cultivated:true,unidentified:true};
  h.run("renderNinjaPrice({category:'UniqueAccessories',listingCount:12,uniqueTraits:{isChoiceUnique:true,ignoredTraits:['Extra socket']}})");
  const banner=h.get('price-ninja-banner');
  assert.match(banner.html,/Cheapest version/);
  assert.match(banner.textContent,/12 listings.*thin sample/);
  assert.match(banner.textContent,/Extra socket.*Cultivated.*gamble/);
  h.run("renderNinjaPrice({category:'PrecursorTablets',volume:25})");
  assert.match(banner.html,/at least 12 Ex/);
  assert.doesNotMatch(banner.textContent,/thin sample/);
});

test('boot-time null settings are safe and only exact official search hosts are opened',async()=>{
  const h=harness();
  assert.equal(h.state.hubSettings,null);
  h.run('fillSettingsForm()');
  assert.equal(h.get('set-trade-browser-only').checked,false);
  h.render(quote({browserOnly:true,queryMeta:{tradeUrl:otherOfficial}}));
  assert.match(h.get('price-auto-status').textContent,/Use the trade website only on this PC.*is on/);
  assert.ok(h.get('price-auto-wider-btn').classList.contains('hidden'));
  h.run("openOfficialPriceTradeUrl('https://example.invalid/trade/search/poe2/Standard/fixture')");
  h.run("openOfficialPriceTradeUrl('https://pathofexile2.com/news')");
  assert.deepEqual(h.opened,[]);
  await h.get('price-auto-open-btn').emit('click');
  assert.deepEqual(h.opened,[otherOfficial]);
  assert.deepEqual(h.calls,[]);
});

test('local sale logging is opt-in and sends no listing text, seller or item copy',async()=>{
  const h=harness();
  h.render();
  assert.deepEqual(h.calls,[]);
  h.respond(route=>({ok:true,entry:{id:'sl_fixture00',status:route.endsWith('fixture00')?'sold':'listed'},
    summary:{totalGreen:50,aboutRight:39}}));
  const bar=h.get('price-auto-salelog-bar');
  const listed=bar.querySelectorAll('button').find(btn=>btn.textContent==='I listed this');
  await listed.emit('click');
  const body=h.calls[0].body;
  assert.deepEqual(Object.keys(body).sort(),['baseType','confidenceLevel','currency','itemClass','likelyPriceEx','listedPriceEx','rarity'].sort());
  assert.equal(body.listedPriceEx,10);
  assert.match(bar.textContent,/Green was about right 39 of 50 times/);
  await bar.querySelectorAll('button').find(btn=>btn.textContent==='Sold').emit('click');
  assert.deepEqual(h.calls.map(call=>call.method),['POST','PATCH']);
});
