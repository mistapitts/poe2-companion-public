'use strict';

require('./helpers/isolated-env');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createFillLog,csvCell}=require('../overlay/exchange/fill-log');
const {createGoldFeeStore}=require('../overlay/exchange/gold-fees');
const at=Date.UTC(2026,11,27,18,5);
const base={side:'sell',item:'Omen of Whittling',qty:5,payCurrency:'Omen of Whittling',payAmount:5,
  receiveCurrency:'Divine Orb',receiveAmount:19,advisedCurrency:'Divine Orb',advisedRatio:'5 for 19 Divine'};
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chapter8-fill-fixture-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  let now=at;
  const tick=()=>now;
  const fees=createGoldFeeStore(path.join(dir,'exchange-gold-fees.json'),{now:tick});
  const log=createFillLog({userData:dir,goldFees:fees,now:tick});
  return {dir,log,fees,later:(ms)=>{now+=ms;}};
}
test('local JSONL appends revisions, enforces terminal state, and calibrates only full fills',t=>{
  const {dir,log,fees,later}=fixture(t);
  const file=path.join(dir,'exchange-fill-log.jsonl');
  const order=log.logOrder({...base,holdDivineBaseline:16,notes:'Test note'});
  const initial=fs.readFileSync(file,'utf8');
  later(3600000);
  log.updateOrderStatus(order.id,{status:'partial',filledQty:2,goldCharged:15200});
  assert.equal(fees.getFee('divine').source,'bundled');
  assert.throws(()=>log.updateOrderStatus(order.id,{status:'partial',filledQty:1}));
  later(3600000);
  log.updateOrderStatus(order.id,{status:'filled',filledQty:5,goldCharged:15200,actualNetDivine:18});
  assert.throws(()=>log.updateOrderStatus(order.id,{status:'cancelled',filledQty:5}));
  assert.equal(fs.readFileSync(file,'utf8').startsWith(initial),true);
  assert.equal(fs.readFileSync(file,'utf8').trim().split('\n').length,3);
  assert.equal(fees.getFee('divine').source,'fill');
  assert.equal(fees.getFee('divine').feePerUnit,800);
  assert.equal(log.getStats().medianHoursToFill,2);
  assert.equal(log.getStats().actualNetDivineVsHolding,2);
  assert.deepEqual(log.getStats().calibrationProgress,{completedFills:1,target:100,pct:1});
});
test('a cancelled fill keeps recorded Gold but never invents net Divine or learns a fee',t=>{
  const {log,fees}=fixture(t);
  const o=log.logOrder(base);
  log.updateOrderStatus(o.id,{status:'cancelled',filledQty:1,goldCharged:15200});
  const totals=log.getStats();
  assert.equal(totals.filledOrders,0);assert.equal(totals.actualNetDivineVsHolding,null);
  assert.equal(totals.totalGoldSpent,15200);assert.equal(fees.getFee('divine').source,'bundled');
});
test('local CSV neutralizes spreadsheet formulas and safely keeps quotes and commas',t=>{
  const {log}=fixture(t);
  log.logOrder({...base,notes:'\t=HYPERLINK("made up","fixture")'});
  const csv=log.exportData('csv');
  assert.match(csv,/"'=HYPERLINK\(""made up"",""fixture""\)"/);
  for(const expr of ["'literal",'=1+1','+1','-1','@row','\tcell','\rcell','  =2'])assert.ok(csvCell(expr).startsWith("\"'"));
  assert.equal(JSON.parse(log.exportData('json')).length,1);
  assert.throws(()=>log.exportData('remote'));
});
test('call audit is append-only, records no notes, cannot change a past call',t=>{
  const {log,dir}=fixture(t);
  const file=path.join(dir,'exchange-call-audit.jsonl');
  const receipt={id:'mock1',checkedHour:Math.floor(at/3600000)*3600-3600,item:base.item,
    side:'sell',qty:5,currency:'divine',currencyAmount:19,expiresAt:new Date(at+3600000).toISOString(),notes:'Not part of audit'};
  log.recordCall(receipt);
  const before=fs.readFileSync(file,'utf8');
  assert.throws(()=>log.recordCall({...receipt,currencyAmount:99}));
  log.recordCall({...receipt,id:'mock2'});
  assert.equal(fs.readFileSync(file,'utf8').startsWith(before),true);
  assert.equal(log.listCalls()[0].currencyAmount,19);
  assert.equal(log.listCalls()[0].notes,undefined);
});

test('only the unfinished tail of either local journal is ignored and repaired on the next append',t=>{
  const {dir,log}=fixture(t);
  const orders=path.join(dir,'exchange-fill-log.jsonl');
  const audit=path.join(dir,'exchange-call-audit.jsonl');
  const receipt={id:'crash-first',checkedHour:Math.floor(at/3600000)*3600-3600,item:base.item,
    side:'sell',qty:5,currency:'divine',currencyAmount:19,expiresAt:new Date(at+3600000).toISOString()};
  log.logOrder(base);log.recordCall(receipt);
  const before=fs.readFileSync(orders,'utf8'),beforeAudit=fs.readFileSync(audit,'utf8');
  fs.appendFileSync(orders,'{"v":1,"kind":"ord');
  fs.appendFileSync(audit,'{"v":1,"kind":"cal\n');
  assert.equal(log.listOrders().length,1);assert.equal(log.listCalls().length,1);
  log.logOrder(base);log.recordCall({...receipt,id:'crash-second'});
  assert.ok(fs.readFileSync(orders,'utf8').startsWith(before));assert.ok(fs.readFileSync(audit,'utf8').startsWith(beforeAudit));
  assert.equal(log.listOrders().length,2);assert.equal(log.listCalls().length,2);
  const clean=fs.readFileSync(orders,'utf8');
  fs.writeFileSync(orders,clean.replace('\n','\n{"v":\n'));
  assert.throws(()=>log.listOrders());
  assert.throws(()=>log.logOrder(base));
  fs.writeFileSync(orders,clean+'x'.repeat(8193));
  assert.throws(()=>log.listOrders(),/too large/i);
});

test('journal repair truncates through a non-append handle before its next append',t=>{
  const {dir,log}=fixture(t);
  const filename=path.join(dir,'exchange-fill-log.jsonl');
  log.logOrder(base);
  const committed=fs.statSync(filename).size;
  fs.appendFileSync(filename,'{"v":1,"kind":"or');
  const open=fs.openSync,truncate=fs.ftruncateSync,flags=new Map();
  let repairs=0;
  t.mock.method(fs,'openSync',(file,options,...extra)=>{
    const fd=open(file,options,...extra);
    if(file===filename)flags.set(fd,options);
    return fd;
  });
  t.mock.method(fs,'ftruncateSync',(fd,size)=>{
    repairs++;
    assert.equal((flags.get(fd)&fs.constants.O_APPEND),0);
    assert.ok(flags.get(fd)&fs.constants.O_RDWR);
    assert.equal(size,committed);
    return truncate(fd,size);
  });
  log.logOrder(base);
  assert.equal(repairs,1);assert.equal(log.listOrders().length,2);
});
test('audit deduplication caches unchanged versions across 120 calls and notices external edits',t=>{
  const {dir,log}=fixture(t),file=path.join(dir,'exchange-call-audit.jsonl');
  const record={checkedHour:Math.floor(at/3600000)*3600-3600,item:base.item,
    side:'sell',qty:5,currency:'divine',currencyAmount:19,expiresAt:new Date(at+3600000).toISOString()};
  log.recordCall({...record,id:'seed'});
  const again=createFillLog({userData:dir,now:()=>at});
  const read=fs.readFileSync;
  let reads=0;
  t.mock.method(fs,'readFileSync',(filename,...args)=>{
    if(filename===file)reads++;
    return read(filename,...args);
  });
  for(let i=0;i<120;i++)again.recordCall({...record,id:'lot-'+i});
  assert.equal(reads,1,'no repeated full audit read per successful append');
  fs.appendFileSync(file,JSON.stringify({v:1,kind:'call',call:{...record,id:'external'}})+'\n');
  assert.throws(()=>again.recordCall({...record,id:'external'}),/already recorded/i);
  assert.equal(reads,2);
  assert.throws(()=>again.recordCall({...record,id:'lot-0'}),/already recorded/i);
  assert.equal(reads,2);
});
test('ordinary orbs use the same learned Gold key as recommendations',t=>{
  const {log,fees}=fixture(t);
  const row=log.logOrder({side:'buy',item:'Orb of Alchemy',qty:5,payCurrency:'Exalted Orb',payAmount:2,
    receiveCurrency:'Orb of Alchemy',receiveAmount:5});
  log.updateOrderStatus(row.id,{status:'filled',filledQty:5,goldCharged:450});
  assert.equal(fees.getFee('alch').feePerUnit,90);
  assert.equal(fees.getFee('Orb of Alchemy').id,'alch');
  for(const [display,id] of [['Vaal Orb','vaal'],['Regal Orb','regal'],['Orb of Chance','chance'],
    ['Gemcutter\'s Prism','gcp'],["Blacksmith's Whetstone",'whetstone']]){
    fees.setFee(display,21);
    assert.equal(fees.getFee(id).feePerUnit,21);
  }
});
