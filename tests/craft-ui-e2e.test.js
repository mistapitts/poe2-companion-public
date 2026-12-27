'use strict';

require('./helpers/isolated-env');

const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../overlay/renderer/craft-helper.js'),'utf8');
class Node{
  constructor(tag){this.tagName=tag.toUpperCase();this.nodes=[];this.attrs={};this.events={};this.value='';
    this.classList={contains:name=>String(this.attrs.class||'').split(' ').includes(name)};}
  get textContent(){return this.nodes.map(n=>typeof n==='string'?n:n.textContent).join(' ');}
  set textContent(value){this.nodes=value===null||value===''?[]:[String(value)];}
  append(node){assert.ok(node instanceof Node);this.nodes.push(node);}
  replaceChildren(...nodes){this.nodes=[];for(const n of nodes)this.append(n);}
  setAttribute(name,v){this.attrs[name]=String(v);}
  addEventListener(name,fn){(this.events[name] ||= []).push(fn);}
  querySelector(selector){return walk(this).find(n=>selector.startsWith('.')?
    n.classList.contains(selector.slice(1)):n.tagName===selector.toUpperCase());}
  focus(){}
  async fire(name, opt={}){for(const handler of this.events[name]||[])await handler({target:this,preventDefault(){},...opt});}
  click(){return this.fire('click');}
  set innerHTML(_value){throw Error('Markup injection');}
}
const walk=node=>[node,...node.nodes.filter(x=>x instanceof Node).flatMap(walk)];
const step={click:{use:'Greater Exalted Orb',cost:2,omens:['Omen of Greater Exaltation']},
  chance:{kept:.3,basis:'community'},if_miss:[{share:.7,next:'Start over',worth:2}],
  worth:2,sell_above:2,buy_below:37,stop:false,flags:['U1']};
const risk={middle_half:[13,55],half_below:29,one_in_ten_above:90,insideBudgetPct:60,expectedBases:12,
  materialCounts:{'Exalted Orb':{usePct:99,median:3,p90:11},'Omen of Whittling':{usePct:20,median:1,p90:2}},
  practiceRun:{average:{cost:28,steps:[{click:'Exalted Orb',total:1}]},unlucky:{cost:91,steps:[]}}};
const base={id:'base',name:'Warmonger Bow',pool:'pool',itemClass:'Bows',itemLevel:65,limits:[3,3]};
const stat={id:'damage',side:'prefix',label:'Damage',rows:[{id:'roll',level:20,text:'25% increased damage',value:25}]};
const RAW='Item Class: Bows\nRarity: Normal\nFIXTURE <img src=x>\nItem Level: 65';
const docFor=(name='Warmonger Bow',ownerKey='')=>({ok:true,item:{baseId:'base',pool:'pool',itemClass:'Bows',
  name,itemLevel:65,rarity:'Normal',limits:[3,3],ownerKey,observed:[{id:'roll',side:'prefix',group:'damage',level:20,label:'25% increased damage'}]}});

function makeUi({paste=()=>docFor(),initial={},feed=true,stepReply}={}){
  const map=new Map(), shell=new Node('section'), screen=new Node('div');
  map.set('tab-craft',shell);map.set('craft-v2-screen',screen);
  for(const id of ['craft-v2-status','craft-v2-reset','craft-v2-price-status'])map.set(id,new Node(id.endsWith('status')?'p':'button'));
  const document={createElement:t=>new Node(t),getElementById:id=>map.get(id)||
    walk(screen).find(n=>n.attrs.id===id)};
  const storage=new Map(Object.entries(initial)), copies=[], commands=[];
  let reads=0, requested=null, progress;
  const win={};
  vm.runInNewContext(source,{window:win,console});
  const session=win.createGuidedCraftHelper({document,
    storage:{getItem:id=>storage.get(id),setItem:(id,value)=>storage.set(id,value)},
    readClipboard:async()=>{reads++;return RAW;},
    copyClipboard:async s=>copies.push(s),
    getLeague:()=> 'Test League',
    getCraftPriceSnapshot:feed?async data=>{
      commands.push(['rate',data]);
      return {league:'Test League',source:'GGG Currency Exchange',
        hour:Math.floor(Date.now()/3600000)*3600-3600,quotes:{'Exalted Orb':{buy:1,units:300}}};
    }:undefined,
    craftApi:{
      async catalogV2(x){
        const rows=x.mode==='classes'?['Bows']:x.mode==='goals'?[stat]:[base];
        return {ok:true,rows,page:0,pages:1};
      },
      async pasteV2(raw){commands.push(['paste',raw]);return paste(raw);},
      async planV2(input){commands.push(['plan',input]);requested=input;return {ok:true,step,risk,refining:false};},
      async stepV2(input){commands.push(['step',input]);return stepReply?.(input)??{ok:true,step:{...step,click:{...step.click,use:'Chaos Orb'}}};},
      async variantV2(input){commands.push(['variant',input]);return {ok:true,result:input.kind==='shorter'?{average:10,bans:['Divine Orb']}:
        { plans:[{kind:'overall',title:'Best overall value',step,risk},
          {kind:'safe',title:'Safest for your budget',step:{...step,click:{use:'Orb of Augmentation'}},risk:{...risk,insideBudgetPct:80}},
          {kind:'higher',title:'Higher ceiling',step:{...step,click:{use:'Exalted Orb'}},risk}],
          stashRegex:['warmonger bow'] }};},
      async cancelV2(){commands.push(['cancel']);return {ok:true};},
      async weightsGet(){commands.push(['weights-get']);return {ok:true,weights:{roll:1}};},
      async weightsSet(input){commands.push(['weights-set',input]);return {ok:true};},
      async openCraftOfExile(input){commands.push(['details-link',input]);return {ok:true};},
      async modifiersLinkV2(input){commands.push(['base-link',input]);return {ok:true};},
      onProgressV2(fn){progress=fn;return ()=>{};},
    }});
  const buttons=()=>walk(screen).filter(n=>n.tagName==='BUTTON');
  const choose=label=>{const b=buttons().find(n=>n.textContent===label);assert.ok(b,label+' not available: '+screen.textContent);return b.click();};
  const field=(label,value)=>{
    const found=walk(screen).find(n=>n.tagName==='LABEL'&&n.textContent.startsWith(label));
    assert.ok(found,label);
    const input=walk(found).find(n=>n.tagName==='INPUT');
    input.value=value;
    return input.fire('input');
  };
  session.init();session.onTabOpened();
  return {map,shell,screen,choose,field,buttons,session,storage,copies,commands,reads:()=>reads,
    current:()=>requested,progress,copy:win.CRAFT_GUIDED_COPY};
}
async function chooseGoals(ui){
  await ui.choose('Two hands');
  await ui.choose('Bows');
  await ui.choose('Warmonger Bow');
  await ui.choose('Lowest that can work - 65');
  await ui.choose('Starter 25');
  await ui.choose('Next');
  await ui.field('Budget in Exalted Orbs','40');
  await ui.field('Price of one new base','2');
}

test('guided catalog through three plan cards, step, practice and median shopping',async()=>{
  const ui=makeUi();
  await chooseGoals(ui);
  assert.equal(ui.commands.filter(r=>r[0]==='rate').length,0);
  await ui.map.get('craft-v2-price-status').click();
  assert.equal(ui.commands.filter(r=>r[0]==='rate').length,1);
  assert.equal(ui.commands.find(r=>r[0]==='rate')[1].manualAction,true);
  await ui.choose('Find a plan');
  assert.match(ui.screen.textContent,/Usually 13 to 55 Ex/);
  assert.equal(ui.current().prices['Exalted Orb'].buy,1);
  await ui.choose('Compare safer and stronger plans');
  assert.match(ui.screen.textContent,/Safest for 40 Ex.*Higher ceiling/);
  await ui.choose('Watch a practice run');
  assert.match(ui.screen.textContent,/Unlucky/);
  await ui.choose('Back');
  await ui.choose('Start');
  assert.equal(walk(ui.screen).find(x=>x.attrs.id==='craft-v2-compact-card').nodes.length,3);
  assert.match(ui.screen.textContent,/Roughly 3 in 10.*Switch off every other Omen/);
  await ui.choose('Shopping list');
  assert.match(ui.screen.textContent,/buy only when needed/);
  await ui.choose('Copy search text');
  assert.deepEqual(ui.copies,['warmonger bow']);
  assert.ok(ui.copies[0].length<=250);
});

test('one manual paste call, F3 hotkey capture makes zero extra clipboard reads, and text remains inert',async()=>{
  const ui=makeUi({paste:()=>docFor('<img src=x onerror=alert(1)>')});
  await ui.shell.fire('keydown',{key:'F3'});
  assert.equal(ui.reads(),0);
  assert.match(ui.screen.textContent,/Pressing F3 while hovering/);
  await ui.choose("Paste the item I'm holding");
  assert.equal(ui.reads(),1);
  assert.match(ui.screen.textContent,/<img src=x onerror=alert\(1\)>/);
  assert.equal(walk(ui.screen).some(n=>n.tagName==='IMG'),false);
  assert.ok([...ui.storage.values()].every(x=>!x.includes('FIXTURE')));
  await ui.session.onHotkeyCapture({itemText:RAW,copyStatus:'copied',hotkey:'F3'});
  assert.equal(ui.reads(),1);
});

test('a different locked fingerprint asks before changing the working item',async()=>{
  let index=0;
  const ui=makeUi({paste:()=>docFor('Warmonger Bow',index++?'locked fixture':'')});
  await ui.choose("Paste the item I'm holding");
  await ui.shell.fire('paste',{clipboardData:{getData:()=>RAW}});
  assert.match(ui.screen.textContent,/Track it instead/);
  await ui.choose('No, go back');
  assert.doesNotMatch(ui.screen.textContent,/Track it instead/);
  assert.equal(ui.commands.filter(x=>x[0]==='step').length,0);
});

test('after a changed copy the step follows it, details exposes local save only on click',async()=>{
  let index=0;
  const ui=makeUi({paste:()=>{
    const r=docFor();
    if(index++)r.item.observed.push({id:'other',side:'suffix',level:4,label:'16% faster'});
    return r;
  }});
  await ui.choose("Paste the item I'm holding");
  await ui.choose('Starter 25');
  await ui.choose('Next');
  await ui.field('Price of one new base','2');
  await ui.map.get('craft-v2-price-status').click();
  await ui.choose('Find a plan');
  await ui.choose('Start');
  await ui.choose('Paste result');
  assert.match(ui.screen.textContent,/Chaos Orb/);
  assert.equal(ui.reads(),2);
  await ui.choose('Details');
  await ui.choose('Load saved numbers');
  await ui.field('25% increased damage','1.25');
  await ui.choose('Save');
  assert.equal(ui.commands.find(x=>x[0]==='weights-set')[1].manualAction,true);
  assert.equal(ui.commands.some(x=>x[0]==='details-link'),false);
});

test('stale worker reply is ignored after New craft and resume has no paste',async()=>{
  const ui=makeUi();
  await chooseGoals(ui);
  await ui.map.get('craft-v2-price-status').click();
  await ui.choose('Find a plan');
  const id=ui.current().clientRequestId;
  await ui.map.get('craft-v2-reset').click();
  ui.progress({clientRequestId:id,ok:true,step:{click:{use:'STALE'}}});
  ui.session.onTabOpened();
  assert.match(ui.screen.textContent,/Carry on with/);
  assert.doesNotMatch(ui.screen.textContent,/STALE/);
  assert.ok([...ui.storage.values()].every(x=>!x.includes('rawText')&&!x.includes('FIXTURE')));
});

test('offline no-trade mode never submits market quotes',async()=>{
  const ui=makeUi({feed:false});
  await chooseGoals(ui);
  await ui.choose('No trade (solo self-found)');
  await ui.choose('Find a plan');
  assert.match(ui.map.get('craft-v2-status').textContent,/No market prices were used/);
  assert.equal(ui.commands.filter(x=>x[0]==='plan').length,0);
});

test('R1-7/8/12: hidden Craft session resumes a confirmed roll and Back then Start uses the new step',async()=>{
  let copies=0;
  const ui=makeUi({
    paste:()=>{
      const out=docFor();
      if(copies++)out.item.observed.push({id:'gain',group:'damage',side:'prefix',level:35,label:'35% increased damage'});
      return out;
    },
    stepReply:()=>({ok:true,step:{click:{use:'Finished',cost:0,omens:[]},chance:{kept:0},stop:false}}),
  });
  await ui.choose("Paste the item I'm holding");
  await ui.choose('Starter 25');await ui.choose('Next');await ui.field('Price of one new base','2');
  await ui.map.get('craft-v2-price-status').click();
  await ui.choose('Find a plan');await ui.choose('Start');
  const oldRequest=ui.current().clientRequestId;
  const oldCancels=ui.commands.filter(([kind])=>kind==='cancel').length;
  const line=walk(ui.screen).find(n=>n.attrs.id==='craft-v2-compact-card').nodes[0];
  assert.match(line.textContent,/Greater Exalted Orb \+ Omen of Greater Exaltation/);
  ui.session.onHidden();
  ui.session.onTabOpened();
  assert.match(ui.screen.textContent,/Greater Exalted Orb/);
  await ui.session.onHotkeyCapture({itemText:RAW,copyStatus:'copied'});
  assert.equal(ui.reads(),1,'F3 capture must add no extra clipboard read');
  assert.equal(ui.commands.filter(([kind])=>kind==='step').length,1);
  assert.equal(ui.commands.filter(([kind])=>kind==='cancel').length,oldCancels);
  assert.match(ui.screen.textContent,/Finished/);
  assert.match(ui.screen.textContent,/Spent on confirmed changes: 2 Ex/);
  ui.progress({clientRequestId:oldRequest,ok:true,step});
  await ui.choose('Back');await ui.choose('Start');
  assert.match(ui.screen.textContent,/Finished/);
  assert.doesNotMatch(ui.screen.textContent,/Greater Exalted Orb/);
});
