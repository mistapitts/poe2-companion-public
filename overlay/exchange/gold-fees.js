'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const CORE_FEES=Object.freeze({exalted:120,chaos:160,divine:800,annul:1000});
const ALIAS=Object.freeze({
  'exalted-orb':'exalted','chaos-orb':'chaos','divine-orb':'divine','orb-of-annulment':'annul','annulment':'annul',
  'regal-orb':'regal','vaal-orb':'vaal','orb-of-alchemy':'alch','orb-of-chance':'chance',
  'orb-of-transmutation':'transmute','orb-of-augmentation':'aug',augment:'aug','mirror-of-kalandra':'mirror',
  artificers:'artificers-orb','greater-exalted':'greater-exalted-orb',
  'gemcutters-prism':'gcp','glassblowers-bauble':'bauble','arcanists-etcher':'etcher',
  'armourers-scrap':'scrap','blacksmiths-whetstone':'whetstone','scroll-of-wisdom':'wisdom',
  'lesser-jeweller-orb':'lesser-jewellers-orb','greater-jeweller-orb':'greater-jewellers-orb',
  'perfect-jeweller-orb':'perfect-jewellers-orb',
});
const LIMIT=256*1024;
const UNKNOWN=Object.freeze({known:false,feePerUnit:null,prompt:'Gold fee: enter from game'});
function goldItemId(value){
  if(value&&typeof value==='object')value=value.id??value.name;
  if(typeof value!=='string'||value.length>140||!/^[\p{L}\p{N}.'\u2019 _()-]+$/u.test(value))return null;
  const id=value.toLowerCase().trim().replace(/['\u2019()]/g,'').replace(/[\s_]+/g,'-');
  if(!/^[a-z0-9][a-z0-9.-]{0,119}$/.test(id))return null;
  return Object.hasOwn(ALIAS,id)?ALIAS[id]:id;
}
const validFee=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000;
function localFile(file){
  if(typeof file!=='string'||!path.isAbsolute(file)||/^(?:\\\\|\/\/)/.test(file))throw new TypeError('Use an absolute local file.');
  return file;
}
function createGoldFeeStore(filePath,{now=Date.now}={}){
  const file=localFile(filePath);
  function load(){
    let info;
    try{info=fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')return Object.create(null);throw error;}
    if(!info.isFile()||info.size>LIMIT)throw new Error('The local Gold fee file is unavailable.');
    const parsed=JSON.parse(fs.readFileSync(file,'utf8'));
    if(parsed?.schema!==1||!parsed.fees||typeof parsed.fees!=='object'||Array.isArray(parsed.fees))
      throw new Error('The local Gold fee file could not be read.');
    const canonical=Object.create(null);
    // Old builds may have put a valid fee under a display name. Resolve it
    // without writing during reads, and never let learned values beat user edits.
    for(const [name,entry] of Object.entries(parsed.fees)){
      const id=goldItemId(name);
      if(!id||!['user','fill'].includes(entry?.source)||!validFee(entry.feePerUnit))continue;
      const before=canonical[id],newer=(Date.parse(entry.at)||0)-(Date.parse(before?.at)||0);
      if(!before||entry.source==='user'&&before.source!=='user'||
         entry.source===before.source&&(newer>0||newer===0&&name===id))canonical[id]=entry;
    }
    return canonical;
  }
  function store(fees){
    const payload=JSON.stringify({schema:1,fees});
    if(Buffer.byteLength(payload)>LIMIT)throw new Error('The local Gold fee file is full.');
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const temp=file+'.'+randomUUID()+'.tmp';
    let created=false;
    try{
      const fd=fs.openSync(temp,'wx',0o600);created=true;
      try{fs.writeFileSync(fd,payload);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      fs.renameSync(temp,file);
    }finally{if(created)try{fs.unlinkSync(temp);}catch{}}
  }
  const from=(id,fees)=>{
    const saved=fees[id];
    if(['user','fill'].includes(saved?.source)&&validFee(saved.feePerUnit))
      return {known:true,id,feePerUnit:saved.feePerUnit,source:saved.source};
    return Object.hasOwn(CORE_FEES,id)?{known:true,id,feePerUnit:CORE_FEES[id],source:'bundled'}:{...UNKNOWN};
  };
  return {
    getFee(itemOrCurrency){const id=goldItemId(itemOrCurrency);return id?from(id,load()):{...UNKNOWN};},
    setFee(itemOrCurrency,feePerUnit,source='user'){
      const id=goldItemId(itemOrCurrency);
      if(!id||!validFee(feePerUnit)||!['user','fill'].includes(source))throw new TypeError('Enter a checked Gold fee.');
      const fees=load();
      if(source==='fill'&&fees[id]?.source==='user')return from(id,fees);
      fees[id]={feePerUnit,source,at:new Date(now()).toISOString()};
      store(fees);return from(id,fees);
    },
    computeOrderGold({receiveId,receiveUnits}={}){
      const fee=this.getFee(receiveId);
      if(!fee.known||!Number.isSafeInteger(receiveUnits)||receiveUnits<1||!Number.isSafeInteger(receiveUnits*fee.feePerUnit))
        return {...UNKNOWN,gold:null};
      return {...fee,gold:receiveUnits*fee.feePerUnit};
    },
    listKnownFees(){
      const fees=load();
      return [...new Set([...Object.keys(CORE_FEES),...Object.keys(fees).filter(id=>goldItemId(id)===id)])].sort()
        .map(id=>from(id,fees)).filter(x=>x.known);
    },
  };
}
module.exports={CORE_FEES,goldItemId,createGoldFeeStore};
